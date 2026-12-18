import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  clearMandiCache,
  clearSoilCache,
  clearWeatherCache,
  computePeakRainWindow,
  convertSoilGridsValue,
  fetchMandiPrices,
  fetchSevenDayWeather,
  fetchSoilProfile,
  formatHourInterval,
  getMandiPrices,
  getVillageByCode,
  importMandiDataset,
  isValidCoordinatePair,
  lookupSoilGridsPh,
  normalizeCropId,
  resolveMaharashtraLocation,
  searchVillages,
  wmoWeatherLabel,
  type HourlyForecastRow,
} from "../index.js";
import { routeBetween, roadRoutesToField } from "../routing.js";
import { retrieveAgriKnowledge } from "../../api/services/agriKnowledge.js";

function safeRestore(mock: { mock: { restore: () => void } }) {
  try {
    mock.mock.restore();
  } catch {
    // already restored
  }
}

describe("Weather provider units, cache and warnings", () => {
  it("maps every WMO weather code group to a readable label", () => {
    assert.equal(wmoWeatherLabel(null), "Unavailable");
    assert.equal(wmoWeatherLabel(undefined), "Unavailable");
    assert.equal(wmoWeatherLabel(Number.NaN), "Unavailable");
    assert.equal(wmoWeatherLabel(0), "Clear sky");
    assert.equal(wmoWeatherLabel(1), "Partly cloudy");
    assert.equal(wmoWeatherLabel(2), "Partly cloudy");
    assert.equal(wmoWeatherLabel(3), "Overcast");
    assert.equal(wmoWeatherLabel(45), "Fog");
    assert.equal(wmoWeatherLabel(48), "Fog");
    assert.equal(wmoWeatherLabel(51), "Drizzle");
    assert.equal(wmoWeatherLabel(57), "Drizzle");
    assert.equal(wmoWeatherLabel(61), "Rain");
    assert.equal(wmoWeatherLabel(67), "Rain");
    assert.equal(wmoWeatherLabel(80), "Rain showers");
    assert.equal(wmoWeatherLabel(82), "Rain showers");
    assert.equal(wmoWeatherLabel(95), "Thunderstorm");
    assert.equal(wmoWeatherLabel(99), "Thunderstorm");
    assert.equal(wmoWeatherLabel(20), "Mixed clouds");
  });

  it("formats hourly intervals including noon and midnight rollover", () => {
    assert.deepEqual(formatHourInterval("2026-12-15T15:00"), {
      endIso: "2026-12-15T16:00",
      intervalLabel: "3 to 4 pm",
    });
    assert.deepEqual(formatHourInterval("2026-12-15T12:00"), {
      endIso: "2026-12-15T13:00",
      intervalLabel: "12 to 1 pm",
    });
    assert.deepEqual(formatHourInterval("2026-12-15T00:00"), {
      endIso: "2026-12-15T01:00",
      intervalLabel: "12 to 1 am",
    });
    assert.deepEqual(formatHourInterval("2026-12-15T23:00"), {
      endIso: "2026-12-16T00:00",
      intervalLabel: "11 pm to 12 am",
    });
    assert.deepEqual(formatHourInterval("2026-12-15T11:00"), {
      endIso: "2026-12-15T12:00",
      intervalLabel: "11 am to 12 pm",
    });
    assert.deepEqual(formatHourInterval("not-an-iso"), {
      endIso: "not-an-iso",
      intervalLabel: "not-an-iso",
    });
  });

  it("computes peak rain windows for empty, dry and rainy hours", () => {
    const row = (time: string, pct: number | null): HourlyForecastRow => ({
      timeIso: time,
      endIso: time,
      intervalLabel: time,
      tempC: 25,
      feelsLikeC: null,
      humidityPct: null,
      windSpeedKmh: null,
      rainProbabilityPct: pct,
      precipitationMm: 0,
      weatherCode: 0,
      conditionLabel: "Clear sky",
    });
    assert.equal(computePeakRainWindow([]).probabilityPct, null);
    assert.match(computePeakRainWindow([row("a", null)]).summaryText, /unavailable/);

    const dry = computePeakRainWindow([row("2026-12-15T10:00", 0), row("2026-12-15T11:00", 0)]);
    assert.equal(dry.probabilityPct, 0);
    assert.equal(dry.intervalLabel, "next 24 hours");
    assert.equal(dry.startIso, "2026-12-15T10:00");
    assert.equal(dry.endIso, "2026-12-15T11:00");
    assert.match(dry.summaryText, /0% over the next 24 hours/);

    const peak = computePeakRainWindow([
      row("2026-12-15T10:00", 40),
      row("2026-12-15T11:00", 80),
      row("2026-12-15T12:00", 80),
    ]);
    assert.equal(peak.probabilityPct, 80);
    assert.equal(peak.startIso, "2026-12-15T11:00");
    assert.equal(peak.intervalLabel, "2026-12-15T11:00");
  });

  function mockOpenMeteo(t: TestContext, payload: unknown) {
    return t.mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify(payload), { status: 200 })
    );
  }

  const samplePayload = {
    current: {
      time: "2026-12-15T15:00",
      temperature_2m: 28,
      apparent_temperature: 27,
      relative_humidity_2m: 55,
      wind_speed_10m: 12,
      weather_code: 61,
    },
    daily: {
      time: ["2026-12-15"],
      temperature_2m_max: [29],
      temperature_2m_min: [18],
      precipitation_sum: [4.2],
      precipitation_probability_max: [70],
      sunrise: ["2026-12-15T06:50"],
      sunset: ["2026-12-15T17:50"],
      et0_fao_evapotranspiration: [3.1],
    },
    hourly: {
      time: ["2026-12-15T15:00"],
      temperature_2m: [28],
      apparent_temperature: [27],
      relative_humidity_2m: [55],
      wind_speed_10m: [12],
      precipitation_probability: [60],
      precipitation: [1.2],
      weather_code: [61],
    },
  };

  it("normalizes a live Open-Meteo response and caches it with honest fallback", async (t) => {
    clearWeatherCache();
    const prevImd = process.env.IMD_CREDENTIAL_REF;
    delete process.env.IMD_CREDENTIAL_REF;
    const nowMs = Date.parse("2026-12-15T09:30:00Z");
    const firstFetch = mockOpenMeteo(t, samplePayload);
    try {
      const live = await fetchSevenDayWeather(19.12, 75.12, "Area A", { enableLive: true, nowMs });
      assert.equal(live.sourceStatus, "live");
      assert.equal(live.freshness, "live");
      assert.equal(live.isDemoData, false);
      assert.equal(live.expired, false);
      assert.equal(live.current.tempC, 28);
      assert.equal(live.current.conditionLabel, "Rain");
      assert.equal(live.rows.length, 1);
      assert.equal(live.rows[0].precipitationMm, 4.2);
      assert.equal(live.hourly.length, 1);
      assert.equal(live.hourly[0].intervalLabel, "3 to 4 pm");
      assert.equal(live.peakRainWindow.probabilityPct, 60);
      assert.equal(live.peakRainWindow.summaryText, "Rain chance peaks at 60% from 3 to 4 pm.");
      assert.match(live.validInterval ?? "", /2026-12-15T15:00 to 2026-12-15T16:00 IST/);
      assert.equal(live.warning.active, false);
      assert.equal(live.warning.confirmedClear, false);
      assert.equal(live.warning.severity, "unavailable");
      assert.equal(live.observedAt, "2026-12-15T15:00");
      firstFetch.mock.restore();

      // Within the 30-minute cache window, fetch is not called again.
      const secondFetch = t.mock.method(globalThis, "fetch", async () => {
        throw new Error("should not fetch");
      });
      const cached = await fetchSevenDayWeather(19.12, 75.12, "Area A2", { enableLive: true, nowMs: nowMs + 60_000 });
      assert.equal(cached.sourceStatus, "cached");
      assert.equal(cached.areaLabel, "Area A");
      secondFetch.mock.restore();

      // Force refresh fails but uses the still-valid 6-hour cache.
      const failing = t.mock.method(globalThis, "fetch", async () => {
        throw new Error("network down");
      });
      const fallback = await fetchSevenDayWeather(19.12, 75.12, "Area A", {
        enableLive: true, nowMs: nowMs + 60_000, forceRefresh: true,
      });
      assert.equal(fallback.sourceStatus, "cached");
      assert.equal(fallback.freshness, "cached");
      assert.equal(fallback.isDemoData, false);
      assert.equal(fallback.expired, false);
      failing.mock.restore();

      // Beyond the 6-hour validity window with a failed refresh -> explicit unavailable.
      const expiredFetch = t.mock.method(globalThis, "fetch", async () => {
        throw new Error("network down");
      });
      const unavailable = await fetchSevenDayWeather(19.12, 75.12, "Area A", {
        enableLive: true, nowMs: nowMs + 7 * 60 * 60 * 1000, forceRefresh: true,
      });
      assert.equal(unavailable.sourceStatus, "unavailable");
      assert.equal(unavailable.freshness, "unavailable");
      assert.equal(unavailable.isDemoData, false);
      assert.equal(unavailable.current.tempC, null);
      assert.deepEqual(unavailable.rows, []);
      assert.equal(unavailable.warning.severity, "unavailable");
      expiredFetch.mock.restore();
    } finally {
      safeRestore(firstFetch);
      if (prevImd !== undefined) process.env.IMD_CREDENTIAL_REF = prevImd;
      clearWeatherCache();
    }
  });

  it("reports a connected IMD warning feed and handles non-OK/malformed payloads as unavailable", async (t) => {
    clearWeatherCache();
    const prevImd = process.env.IMD_CREDENTIAL_REF;
    process.env.IMD_CREDENTIAL_REF = "demo-ref";
    const okFetch = mockOpenMeteo(t, samplePayload);
    try {
      const res = await fetchSevenDayWeather(19.13, 75.13, "Area B", {
        enableLive: true, nowMs: Date.parse("2026-12-15T09:30:00Z"),
      });
      assert.equal(res.warning.confirmedClear, true);
      assert.equal(res.warning.severity, "none");
      assert.match(res.warning.source, /IMD/);
      okFetch.mock.restore();

      const badFetch = mockOpenMeteo(t, { daily: { time: [] } });
      const malformed = await fetchSevenDayWeather(19.14, 75.14, "Area C", {
        enableLive: true, nowMs: Date.parse("2026-12-15T09:30:00Z"),
      });
      assert.equal(malformed.sourceStatus, "unavailable");
      badFetch.mock.restore();
    } finally {
      safeRestore(okFetch);
      if (prevImd === undefined) delete process.env.IMD_CREDENTIAL_REF;
      else process.env.IMD_CREDENTIAL_REF = prevImd;
      clearWeatherCache();
    }
  });
});

describe("Mandi provider normalization, filtering and live adapter", () => {
  it("normalizes crop names in English, Marathi and Hindi", () => {
    assert.equal(normalizeCropId("Soyabean"), "soybean");
    assert.equal(normalizeCropId("सोयाबीन"), "soybean");
    assert.equal(normalizeCropId("Onion"), "onion");
    assert.equal(normalizeCropId("कांदा"), "onion");
    assert.equal(normalizeCropId("Paddy(Dhan)"), "rice");
    assert.equal(normalizeCropId("भात"), "rice");
    assert.equal(normalizeCropId("Cotton"), "cotton");
    assert.equal(normalizeCropId("कापूस"), "cotton");
    assert.equal(normalizeCropId("  Wheat "), "wheat");
    assert.equal(normalizeCropId(null), undefined);
  });

  it("filters demo prices by crop, market and district without substitution", () => {
    const prevMode = process.env.APP_MODE;
    process.env.APP_MODE = "demo";
    try {
      clearMandiCache();
      const soy = getMandiPrices({ cropId: "Soyabean", district: "Sambhajinagar" });
      assert.equal(soy.freshness, "historical");
      assert.equal(soy.requestedCropId, "soybean");
      assert.ok(soy.observations.length > 0);
      assert.ok(soy.observations.every((o) => o.cropId === "soybean"));
      assert.equal(soy.provenance.value, Math.round(soy.observations[0].modalPricePaise / 100));

      const market = getMandiPrices({ cropId: "onion", market: "Lasalgaon" });
      assert.equal(market.observations.length, 1);
      assert.equal(market.observations[0].cropId, "onion");

      const missingMarket = getMandiPrices({ cropId: "onion", market: "Nowhere" });
      assert.equal(missingMarket.freshness, "unavailable");
      assert.deepEqual(missingMarket.observations, []);
      assert.equal(missingMarket.isDemoData, true);

      const missingCrop = getMandiPrices({ cropId: "wheat" });
      assert.equal(missingCrop.freshness, "unavailable");
      assert.match(missingCrop.note, /No current mandi record found for wheat/);
    } finally {
      clearMandiCache();
      process.env.APP_MODE = prevMode;
    }
  });

  it("marks imported datasets as imported and normalizes their commodity", () => {
    const prevMode = process.env.APP_MODE;
    process.env.APP_MODE = "production";
    try {
      clearMandiCache();
      importMandiDataset([
        {
          id: "imp_1",
          market: "Latur APMC",
          district: "Latur",
          commodity: "Paddy(Dhan)",
          cropId: "",
          variety: "Indrayani",
          grade: "FAQ",
          arrivalDate: "2026-12-15",
          minPricePaise: 190000,
          modalPricePaise: 205000,
          maxPricePaise: 220000,
          unit: "quintal",
          sourceStatus: "sample",
          sourceName: "AGMARKNET CSV",
          isHistorical: true,
          isDemoData: true,
        },
      ]);
      const res = getMandiPrices({ cropId: "rice" });
      assert.equal(res.freshness, "imported");
      assert.equal(res.isDemoData, false);
      assert.equal(res.observations.length, 1);
      assert.equal(res.observations[0].cropId, "rice");
      assert.equal(res.observations[0].sourceStatus, "imported");
      assert.equal(res.provenance.classification, "cached_provider");
      assert.equal(res.observedAt, "2026-12-15");
    } finally {
      clearMandiCache();
      process.env.APP_MODE = prevMode;
    }
  });

  it("fetches live OGD data with timeout-safe parsing, caches it, and falls back honestly", async (t) => {
    const prev = {
      mode: process.env.APP_MODE,
      live: process.env.ENABLE_LIVE_MANDI,
      key: process.env.OGD_API_KEY,
    };
    process.env.APP_MODE = "production";
    process.env.ENABLE_LIVE_MANDI = "true";
    process.env.OGD_API_KEY = "test-key";
    clearMandiCache();
    let calls = 0;
    const fetchMock = t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0]) => {
      calls++;
      const url = String(input);
      assert.match(url, /api\.data\.gov\.in/);
      assert.match(url, /filters%5Bcommodity%5D=Soyabean|filters\[commodity\]=Soyabean|commodity=Soyabean/);
      return Response.json({
        records: [
          {
            state: "Maharashtra", district: "Chhatrapati Sambhajinagar", market: "Aurangabad APMC",
            commodity: "Soyabean", variety: "JS-335", grade: "FAQ", arrival_date: "2026-12-15",
            min_price: "4200", max_price: "4700", modal_price: "4500",
          },
          {
            state: "Maharashtra", district: "Chhatrapati Sambhajinagar", market: "Aurangabad APMC",
            commodity: "Onion", variety: "Red", grade: "FAQ", arrival_date: "2026-12-15",
            min_price: "1400", max_price: "2000", modal_price: "1800",
          },
          { commodity: "Soyabean", market: "Bad", modal_price: "0" },
        ],
      });
    });
    try {
      const live = await fetchMandiPrices({ cropId: "soybean", district: "Sambhajinagar" });
      assert.equal(live.freshness, "live");
      assert.equal(live.isDemoData, false);
      assert.equal(live.observations.length, 1);
      assert.equal(live.observations[0].modalPricePaise, 450000);
      assert.equal(live.observations[0].minPricePaise, 420000);
      assert.equal(live.provenance.classification, "live_provider");
      assert.equal(live.source, "AGMARKNET / data.gov.in (Live)");
      assert.match(live.validInterval, /Arrival date 2026-12-15/);

      const cached = await fetchMandiPrices({ cropId: "soybean", district: "Sambhajinagar" });
      assert.equal(cached.freshness, "cached");
      assert.equal(cached.provenance.classification, "cached_provider");
      assert.equal(calls, 1);

      fetchMock.mock.restore();
      const failing = t.mock.method(globalThis, "fetch", async () => {
        calls++;
        throw new Error("feed down");
      });
      const fallback = await fetchMandiPrices({ cropId: "soybean", district: "Sambhajinagar", forceRefresh: true });
      assert.equal(fallback.freshness, "unavailable");
      assert.deepEqual(fallback.observations, []);
      assert.equal(fallback.isDemoData, false);
      assert.equal(calls, 3);
      failing.mock.restore();
    } finally {
      safeRestore(fetchMock);
      clearMandiCache();
      if (prev.mode === undefined) delete process.env.APP_MODE; else process.env.APP_MODE = prev.mode;
      if (prev.live === undefined) delete process.env.ENABLE_LIVE_MANDI; else process.env.ENABLE_LIVE_MANDI = prev.live;
      if (prev.key === undefined) delete process.env.OGD_API_KEY; else process.env.OGD_API_KEY = prev.key;
    }
  });
});

describe("SoilGrids conversions, coverage and live adapter", () => {
  it("converts every supported SoilGrids property and handles NoData sentinels", () => {
    assert.equal(convertSoilGridsValue("phh2o", 70), 7);
    assert.equal(convertSoilGridsValue("soc", 64), 6.4);
    assert.equal(convertSoilGridsValue("clay", 382), 38.2);
    assert.equal(convertSoilGridsValue("sand", 245), 24.5);
    assert.equal(convertSoilGridsValue("silt", 373), 37.3);
    assert.equal(convertSoilGridsValue("cec", 340), 34);
    assert.equal(convertSoilGridsValue("nitrogen", 72), 0.72);
    assert.equal(convertSoilGridsValue("bdod", 134), 1.34);
    assert.equal(convertSoilGridsValue("phh2o", -32768), null);
    assert.equal(convertSoilGridsValue("phh2o", null), null);
    assert.equal(convertSoilGridsValue("phh2o", undefined), null);
    assert.equal(convertSoilGridsValue("phh2o", Number.NaN), null);
  });

  it("validates coordinate pairs and resolves pilot, no-coverage and invalid lookups", () => {
    assert.equal(isValidCoordinatePair(19.95, 75.3), true);
    assert.equal(isValidCoordinatePair(-90, 180), true);
    assert.equal(isValidCoordinatePair(91, 75.3), false);
    assert.equal(isValidCoordinatePair(19.95, 181), false);
    assert.equal(isValidCoordinatePair(Number.NaN, 75.3), false);

    const pilot = lookupSoilGridsPh(19.8, 75.0);
    assert.equal(pilot.status, "OK");
    assert.equal(pilot.value, 7.4);
    assert.equal(pilot.rawValue, 74);
    assert.equal(pilot.additionalProperties?.clayPct, 42);

    const outside = lookupSoilGridsPh(28.6, 77.2);
    assert.equal(outside.status, "NO_COVERAGE");
    assert.equal(outside.value, null);
    assert.equal(outside.provenance.classification, "unavailable");

    const noCoverage = lookupSoilGridsPh(19.88, 75.34);
    assert.equal(noCoverage.status, "NO_COVERAGE");
    assert.equal(noCoverage.rawValue, -32768);
    assert.deepEqual(noCoverage.pixelInfo, { pixel: 294, line: 350 });
  });

  it("prefers a live SoilGrids REST result, caches it, and falls back cleanly", async (t) => {
    const prevLive = process.env.ENABLE_LIVE_SOILGRIDS;
    process.env.ENABLE_LIVE_SOILGRIDS = "true";
    clearSoilCache();
    let calls = 0;
    const liveMock = t.mock.method(globalThis, "fetch", async () => {
      calls++;
      return Response.json({
        properties: {
          layers: [
            { name: "phh2o", depths: [{ values: { mean: 65 } }] },
            { name: "clay", depths: [{ values: { mean: 400 } }] },
            { name: "sand", depths: [{ values: { mean: 220 } }] },
            { name: "silt", depths: [{ values: { mean: 380 } }] },
            { name: "soc", depths: [{ values: { mean: 55 } }] },
            { name: "nitrogen", depths: [{ values: { mean: 60 } }] },
          ],
        },
      });
    });
    try {
      const live = await fetchSoilProfile(19.81, 75.01, { enableLive: true });
      assert.equal(live.status, "OK");
      assert.equal(live.value, 6.5);
      assert.equal(live.provenance.classification, "regional_map_estimate");
      assert.equal(live.provenance.freshness, "live");
      assert.equal(live.additionalProperties?.clayPct, 40);
      assert.equal(live.additionalProperties?.sandPct, 22);
      assert.equal(live.additionalProperties?.organicCarbonGkg, 5.5);
      assert.equal(live.additionalProperties?.totalNitrogenGkg, 0.6);
      assert.equal(calls, 1);

      liveMock.mock.restore();
      const noFetch = t.mock.method(globalThis, "fetch", async () => {
        throw new Error("should not fetch");
      });
      const cached = await fetchSoilProfile(19.81, 75.01, { enableLive: true });
      assert.equal(cached.provenance.classification, "cached_provider");
      assert.equal(cached.provenance.freshness, "cached");
      assert.equal(cached.value, 6.5);
      noFetch.mock.restore();

      const fail = t.mock.method(globalThis, "fetch", async () => {
        throw new Error("provider down");
      });
      const pilotFallback = await fetchSoilProfile(19.82, 75.02, { enableLive: true, forceRefresh: true });
      assert.equal(pilotFallback.status, "OK");
      assert.equal(pilotFallback.value, 7.4);

      const unavailable = await fetchSoilProfile(28.5, 77.5, { enableLive: true, forceRefresh: true });
      assert.equal(unavailable.status, "PROVIDER_UNAVAILABLE");
      assert.equal(unavailable.value, null);
      assert.match(unavailable.provenance.uncertainty ?? "", /unavailable or paused/);
      fail.mock.restore();
    } finally {
      safeRestore(liveMock);
      clearSoilCache();
      if (prevLive === undefined) delete process.env.ENABLE_LIVE_SOILGRIDS;
      else process.env.ENABLE_LIVE_SOILGRIDS = prevLive;
    }
  });

  it("returns INVALID_COORDINATES before any provider lookup", async () => {
    const res = await fetchSoilProfile(91, 75.3, { enableLive: true });
    assert.equal(res.status, "INVALID_COORDINATES");
    assert.equal(res.value, null);
    assert.equal(res.provenance.classification, "unavailable");
  });
});

describe("LGD village search and location resolution", () => {
  it("searches by English/Hindi/Marathi name, code, taluka and district", () => {
    assert.equal(searchVillages().length, 20);
    assert.equal(searchVillages("Pimpri Raja")[0].villageCode, "548201");
    assert.equal(searchVillages("548101")[0].nameEn, "Phulambri");
    assert.equal(searchVillages("फुलंब्री")[0].villageCode, "548101");
    assert.equal(searchVillages(undefined, "TL-AUR").length, 2);
    assert.equal(searchVillages("Chhatrapati Sambhajinagar").length, 6);
    assert.equal(searchVillages("unknown-place").length, 0);
    assert.equal(getVillageByCode("548301")?.nameEn, "Bidkin");
    assert.equal(getVillageByCode("missing"), undefined);
  });

  it("resolves valid coordinates to the three nearest villages in GeoJSON order", () => {
    const res = resolveMaharashtraLocation(19.95, 75.30);
    assert.equal(res.valid, true);
    assert.equal(res.source, "local_lgd_directory");
    assert.equal(res.candidates.length, 3);
    assert.equal(res.candidates[0].nameEn, "Phulambri");
    assert.equal(res.candidates[0].distanceKm, 0);
    assert.ok(res.candidates[0].distanceKm <= res.candidates[1].distanceKm);
    assert.ok(res.candidates[1].distanceKm <= res.candidates[2].distanceKm);
    assert.deepEqual(res.storedPoint, { type: "Point", coordinates: [75.3, 19.95] });

    const invalid = resolveMaharashtraLocation(75.3, 19.95);
    assert.equal(invalid.valid, false);
    assert.equal(invalid.reason, "OUT_OF_PILOT_REGION");
    assert.deepEqual(invalid.candidates, []);
  });
});

describe("OSRM routing adapter validation and caching", () => {
  const from: [number, number] = [75.30, 19.95];
  const to: [number, number] = [75.32, 19.95];

  it("returns null when OSRM is unconfigured or misconfigured", async () => {
    const prev = process.env.RENTAL_OSRM_URL;
    delete process.env.RENTAL_OSRM_URL;
    try {
      assert.equal(await routeBetween(from, to), null);
      process.env.RENTAL_OSRM_URL = "ftp://example.test/";
      assert.equal(await routeBetween(from, to), null);
      process.env.RENTAL_OSRM_URL = "not a url";
      assert.equal(await routeBetween(from, to), null);
      assert.equal((await roadRoutesToField(from, [to])).size, 0);
    } finally {
      if (prev === undefined) delete process.env.RENTAL_OSRM_URL; else process.env.RENTAL_OSRM_URL = prev;
    }
  });

  it("accepts valid OSRM routes and rejects bad codes, paths and impossible distances", async (t) => {
    const prev = process.env.RENTAL_OSRM_URL;
    process.env.RENTAL_OSRM_URL = "http://osrm.test";
    const responses: unknown[] = [
      { code: "Ok", routes: [{ distance: 3000, duration: 420, geometry: { coordinates: [from, [75.31, 19.95], to] } }] },
      { code: "NoRoute", routes: [] },
      { code: "Ok", routes: [{ distance: 3000, duration: 420, geometry: { coordinates: [from] } }] },
      { code: "Ok", routes: [{ distance: 100, duration: 420, geometry: { coordinates: [from, to] } }] },
    ];
    let calls = 0;
    const mock = t.mock.method(globalThis, "fetch", async () => {
      calls++;
      if (calls <= responses.length) return Response.json(responses[calls - 1]);
      return new Response("server down", { status: 500 });
    });
    try {
      const ok = await routeBetween(from, to);
      assert.ok(ok);
      assert.equal(ok.distanceKm, 3);
      assert.equal(ok.minutes, 7);
      assert.equal(ok.path?.length, 3);
      assert.equal(ok.path?.[0][0], 75.3);
      assert.equal(await routeBetween(from, to), null);
      assert.equal(await routeBetween(from, to), null);
      assert.equal(await routeBetween(from, to), null);
      assert.equal(await routeBetween(from, to), null);
    } finally {
      safeRestore(mock);
      if (prev === undefined) delete process.env.RENTAL_OSRM_URL; else process.env.RENTAL_OSRM_URL = prev;
    }
  });

  it("maps bidirectional table results and serves repeat requests from cache", async (t) => {
    const prev = process.env.RENTAL_OSRM_URL;
    process.env.RENTAL_OSRM_URL = "http://osrm.test/";
    const field: [number, number] = [75.10, 19.10];
    const point: [number, number] = [75.12, 19.10];
    let calls = 0;
    const mock = t.mock.method(globalThis, "fetch", async () => {
      calls++;
      return Response.json({
        code: "Ok",
        distances: [[0, 3800], [3200, 0]],
        durations: [[0, 420], [360, 0]],
      });
    });
    try {
      const routes = await roadRoutesToField(field, [point]);
      const route = routes.get("75.12,19.1");
      assert.ok(route);
      assert.deepEqual(route.delivery, { distanceKm: 3.2, minutes: 6 });
      assert.deepEqual(route.collection, { distanceKm: 3.8, minutes: 7 });
      assert.equal(calls, 1);

      const cached = await roadRoutesToField(field, [point]);
      assert.deepEqual(cached.get("75.12,19.1"), route);
      assert.equal(calls, 1);

      mock.mock.restore();
      const bad = t.mock.method(globalThis, "fetch", async () => new Response("down", { status: 503 }));
      const secondField: [number, number] = [75.11, 19.11];
      assert.equal((await roadRoutesToField(secondField, [[75.13, 19.11]])).size, 0);
      safeRestore(bad);
    } finally {
      safeRestore(mock);
      if (prev === undefined) delete process.env.RENTAL_OSRM_URL; else process.env.RENTAL_OSRM_URL = prev;
    }
  });
});

describe("Knowledge retrieval helpers", () => {
  it("returns at most the requested limit and falls back to the core guide", () => {
    assert.equal(retrieveAgriKnowledge({ query: "soybean drainage", limit: 1 }).length, 1);
    assert.equal(retrieveAgriKnowledge({ query: "zzzz", limit: 2 })[0].id, "icar_shc_12params");
    assert.equal(retrieveAgriKnowledge({ query: "pest spray" })[0].id, "icar_npss_pest_referral");
  });
});
