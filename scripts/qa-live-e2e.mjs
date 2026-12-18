// Live E2E QA against a running FarmWise backend.
// Creates a temporary QA user and fields, checks real API responses, and removes its own data.
// Usage: cd backend && node scripts/qa-live-e2e.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MongoClient } from "mongodb";

const RESULTS_PATH = path.join(os.tmpdir(), "farmwise-e2e-results.json");

const API = process.env.FARMWISE_API ?? "http://127.0.0.1:4000/api/v1";
const RUN_ID = Date.now();
const QA_CONTACT = `qa.e2e.${RUN_ID}@farmwise.test`;
const QA_PASSWORD = `QaPass!${RUN_ID}`;

const LOCATIONS = [
  { id: "lasalgaon", label: "Lasalgaon, Nashik", q: "Lasalgaon", villageCode: "551405", taluka: "Niphad", district: "Nashik", lat: 20.1427, lon: 74.2378, crop: "Onion", compare: ["onion"] },
  { id: "niphad", label: "Niphad, Nashik", q: "Niphad", villageCode: "551368", taluka: "Niphad", district: "Nashik", lat: 20.0794, lon: 74.1093, crop: "Grapes", compare: ["grapes"] },
  { id: "pune", label: "Pune", q: "Pune", villageCode: "251530", taluka: "Pune City", district: "Pune", lat: 18.5196, lon: 73.8554, crop: "Vegetables", compare: ["vegetables"] },
  { id: "raver", label: "Raver, Jalgaon", q: "Raver", villageCode: "251287", taluka: "Raver", district: "Jalgaon", lat: 21.2476, lon: 76.0351, crop: "Banana", compare: ["banana"] },
  { id: "katol", label: "Katol, Nagpur", q: "Katol", villageCode: "251341", taluka: "Katol", district: "Nagpur", lat: 21.2739, lon: 78.5858, crop: "Orange", compare: ["orange"] },
  { id: "sangola", label: "Sangola, Solapur", q: "Sangola", villageCode: "944187", taluka: "Sangole", district: "Solapur", lat: 17.4395, lon: 75.1938, crop: "Pomegranate", compare: ["pomegranate"] },
  { id: "mahabaleshwar", label: "Mahabaleshwar, Satara", q: "Mahabaleshwar", villageCode: "251584", taluka: "Mahabaleshwar", district: "Satara", lat: 17.9232, lon: 73.6586, crop: "Strawberry", compare: ["strawberry"] },
  { id: "shirol", label: "Shirol, Kolhapur", q: "Shirol", villageCode: "567330", taluka: "Shirol", district: "Kolhapur", lat: 16.7353, lon: 74.6025, crop: "Sugarcane", compare: ["sugarcane"] },
  { id: "ratnagiri", label: "Ratnagiri", q: "Ratnagiri", villageCode: "251605", taluka: "Ratnagiri", district: "Ratnagiri", lat: 16.9915, lon: 73.3102, crop: "Mango", compare: ["mango"] },
  { id: "gondia", label: "Gondia", q: "Gondia", villageCode: "251371", taluka: "Gondiya", district: "Gondia", lat: 21.4603, lon: 80.1921, crop: "Rice", compare: ["rice"] },
  { id: "yavatmal", label: "Yavatmal", q: "Yavatmal", villageCode: "251386", taluka: "Yavatmal", district: "Yavatmal", lat: 20.3932, lon: 78.1320, crop: "Cotton", compare: ["cotton", "soybean"] },
  { id: "latur", label: "Latur", q: "Latur", villageCode: "251561", taluka: "Latur", district: "Latur", lat: 18.3972, lon: 76.5678, crop: "Soybean", compare: ["soybean", "pulses"] },
  { id: "gholwad", label: "Gholwad, Dahanu", q: "Gholwad", villageCode: "551583", taluka: "Dahanu", district: "Palghar", lat: 20.0846, lon: 72.7284, crop: "Chikoo", compare: ["chikoo"] },
  { id: "sangli", label: "Sangli", q: "Sangli", villageCode: "251639", taluka: "Miraj", district: "Sangli", lat: 16.8544, lon: 74.5642, crop: "Grapes", compare: ["grapes"] },
  { id: "bidkin", label: "Bidkin, Chhatrapati Sambhajinagar", q: "Bidkin", villageCode: "549458", legacyVillageCode: "548301", taluka: "Paithan", district: "Chhatrapati Sambhajinagar", lat: 19.7045, lon: 75.3006, crop: "Rice", compare: ["rice", "onion", "soybean"] },
];

const out = {
  runId: RUN_ID,
  startedAt: new Date().toISOString(),
  api: API,
  qaUserId: null,
  assistantStatus: null,
  locations: [],
  crossCutting: {},
  globalChecks: [],
  cleanup: null,
};

function record(list, id, ok, detail) {
  list.push({ id, ok: Boolean(ok), detail });
}

function num(v, digits = 2) {
  return typeof v === "number" && Number.isFinite(v) ? Number(v.toFixed(digits)) : v;
}

async function api(path, opts = {}, token) {
  const headers = {};
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API}${path}`, {
    method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
    headers: { ...headers, ...(opts.headers ?? {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(opts.timeoutMs ?? 30000),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

function istDate(offsetDays = 0) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offsetDays * 86400000));
}

async function directWeather(lat, lon) {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}` +
    `&timezone=Asia%2FKolkata&forecast_days=7&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
    if (!res.ok) return { ok: false, status: res.status };
    const j = await res.json();
    return { ok: true, current: j.current, time: j.current?.time };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

async function directSoil(lat, lon) {
  const url =
    `https://rest.isric.org/soilgrids/v2.0/properties/query?lon=${lon.toFixed(4)}&lat=${lat.toFixed(4)}` +
    `&property=phh2o&property=soc&property=clay&property=sand&property=silt&property=nitrogen&property=cec&property=bdod&depth=0-5cm&value=mean`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return { ok: false, status: res.status };
    const j = await res.json();
    const layers = j?.properties?.layers ?? [];
    const raw = {};
    for (const l of layers) raw[l.name] = l?.depths?.[0]?.values?.mean ?? null;
    const conv = {
      ph: raw.phh2o != null ? Number((raw.phh2o / 10).toFixed(2)) : null,
      clayPct: raw.clay != null ? Number((raw.clay / 10).toFixed(2)) : null,
      sandPct: raw.sand != null ? Number((raw.sand / 10).toFixed(2)) : null,
      siltPct: raw.silt != null ? Number((raw.silt / 10).toFixed(2)) : null,
      organicCarbonGkg: raw.soc != null ? Number((raw.soc / 10).toFixed(2)) : null,
      totalNitrogenGkg: raw.nitrogen != null ? Number((raw.nitrogen / 100).toFixed(2)) : null,
      bulkDensityKgDm3: raw.bdod != null ? Number((raw.bdod / 100).toFixed(2)) : null,
      cecCmolKg: raw.cec != null ? Number((raw.cec / 10).toFixed(2)) : null,
    };
    return { ok: true, raw, conv };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

function haversineKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

async function registerQaUser() {
  // Register a real (non-demo) QA farmer; registration returns a bearer token.
  const res = await api("/auth/register", {
    body: { name: "QA E2E Bot", contact: QA_CONTACT, password: QA_PASSWORD, role: "farmer", locale: "en-IN" },
  });
  if (res.status !== 201 || !res.json?.user?.sessionToken) {
    throw new Error(`QA registration failed: ${res.status} ${JSON.stringify(res.json)}`);
  }
  out.qaUserId = res.json.user.id;
  return res.json.user.sessionToken;
}

async function cleanup(token) {
  const envText = fs.readFileSync(new URL("../.env", import.meta.url), "utf8");
  const envVal = (key) => {
    const m = envText.match(new RegExp(`^${key}=(.*)$`, "m"));
    return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
  };
  const appMode = envVal("APP_MODE") || "demo";
  const uri = appMode === "demo" && envVal("MONGODB_DEMO_URI") ? envVal("MONGODB_DEMO_URI") : envVal("MONGODB_URI");
  if (!uri) throw new Error("Mongo URI missing from backend/.env");
  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = client.db();
    const uid = out.qaUserId;
    const fields = await db.collection("fields").find({ ownerId: uid }).project({ _id: 1, villageCode: 1 }).toArray();
    const fieldIds = fields.map((f) => String(f._id));
    const plans = await db.collection("plans").find({ ownerId: uid }).project({ _id: 1 }).toArray();
    const planIds = plans.map((p) => String(p._id));
    const del = {};
    del.users = (await db.collection("users").deleteMany({ _id: uid })).deletedCount;
    del.sessions = (await db.collection("sessions").deleteMany({ userId: uid })).deletedCount;
    del.audit = (await db.collection("audit").deleteMany({ actorId: uid })).deletedCount;
    del.fields = (await db.collection("fields").deleteMany({ ownerId: uid })).deletedCount;
    del.plans = (await db.collection("plans").deleteMany({ ownerId: uid })).deletedCount;
    del.planVersions = (await db.collection("planVersions").deleteMany({ planId: { $in: planIds } })).deletedCount;
    del.soilEvidence = (await db.collection("soilEvidence").deleteMany({ fieldId: { $in: fieldIds } })).deletedCount;
    del.soilReports = (await db.collection("soilReports").deleteMany({ ownerId: uid })).deletedCount;
    del.aiConversations = (await db.collection("aiConversations").deleteMany({ userId: uid })).deletedCount;
    del.bookings = (await db.collection("bookings").deleteMany({ renterId: uid })).deletedCount;
    out.cleanup = { fieldsFound: fieldIds.length, deleted: del, logoutStatus: null };
  } finally {
    await client.close();
  }
}

async function safeStep(label, fn) {
  try {
    return await fn();
  } catch (e) {
    return { __error: `${label}: ${e?.message ?? e}` };
  }
}

function saveResults() {
  out.finishedAt = out.finishedAt ?? undefined;
  fs.writeFileSync(RESULTS_PATH, JSON.stringify(out, null, 2));
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function main() {
  console.error("[e2e] registering QA user");
  const token = await registerQaUser();

  const statusRes = await api("/assistant/status", {}, token);
  out.assistantStatus = { status: statusRes.status, body: statusRes.json };

  console.error("[e2e] prefetching direct Open-Meteo and SoilGrids samples in parallel");
  const directWeatherSamples = await mapLimit(LOCATIONS, 5, async (loc) => directWeather(loc.lat, loc.lon));
  // Probe ISRIC once first. If the public service is down/throttling, do not hammer it 15 times.
  const soilProbe = await directSoil(LOCATIONS[0].lat, LOCATIONS[0].lon);
  let directSoilSamples;
  if (soilProbe.ok) {
    directSoilSamples = [soilProbe, ...(await mapLimit(LOCATIONS.slice(1), 2, async (loc) => directSoil(loc.lat, loc.lon)))];
  } else {
    directSoilSamples = LOCATIONS.map((loc, i) => (i === 0 ? soilProbe : { ok: false, error: `probe failed: ${soilProbe.error ?? soilProbe.status}` }));
  }
  const weatherSampleById = new Map(LOCATIONS.map((l, i) => [l.id, directWeatherSamples[i]]));
  const soilSampleById = new Map(LOCATIONS.map((l, i) => [l.id, directSoilSamples[i]]));
  out.directSamples = {
    weather: LOCATIONS.map((l, i) => ({ id: l.id, ok: directWeatherSamples[i].ok, tempC: directWeatherSamples[i].current?.temperature_2m ?? null, humidityPct: directWeatherSamples[i].current?.relative_humidity_2m ?? null, time: directWeatherSamples[i].time ?? null, error: directWeatherSamples[i].error ?? null })),
    soil: LOCATIONS.map((l, i) => ({ id: l.id, ok: directSoilSamples[i].ok, ph: directSoilSamples[i].conv?.ph ?? null, error: directSoilSamples[i].error ?? null })),
  };
  saveResults();

  for (const loc of LOCATIONS) {
    console.error(`[e2e] location ${loc.id}`);
    const checks = [];
    const data = {
      id: loc.id,
      label: loc.label,
      referenceCrop: loc.crop,
      referenceCompare: loc.compare,
      expected: { villageCode: loc.villageCode, legacyVillageCode: loc.legacyVillageCode, taluka: loc.taluka, district: loc.district, lat: loc.lat, lon: loc.lon },
      checks,
    };
    out.locations.push(data);

    // 1. Location search
    const search = await safeStep("search", async () => api(`/locations?q=${encodeURIComponent(loc.q)}`));
    const villages = search?.json?.villages ?? [];
    data.searchStatus = search?.status;
    data.searchCount = villages.length;
    data.searchDirectoryReleaseDate = search?.json?.directoryReleaseDate;
    const matchPrimary = villages.find((v) => v.villageCode === loc.villageCode);
    const matchLegacy = loc.legacyVillageCode ? villages.find((v) => v.villageCode === loc.legacyVillageCode) : null;
    const v = matchPrimary ?? matchLegacy;
    data.matchedVillage = v ? { villageCode: v.villageCode, nameEn: v.nameEn, talukaNameEn: v.talukaNameEn, districtNameEn: v.districtNameEn, centroid: v.centroid, recordType: v.recordType, source: v.source } : null;
    record(checks, "location_search", Boolean(matchPrimary) || Boolean(matchLegacy), {
      status: search?.status,
      query: loc.q,
      count: villages.length,
      matched: v ? { code: v.villageCode, name: v.nameEn, taluka: v.talukaNameEn, district: v.districtNameEn } : null,
      note: matchLegacy && !matchPrimary ? "legacy pilot village code matched" : undefined,
    });
    record(checks, "administrative_fields", Boolean(v) && v.districtNameEn === loc.district && (v.talukaNameEn ?? "").toLowerCase().includes(loc.taluka.toLowerCase().split(" ")[0]), {
      expected: { taluka: loc.taluka, district: loc.district },
      actual: v ? { taluka: v.talukaNameEn, district: v.districtNameEn, state: v.stateNameEn, lgdReleaseDate: v.lgdReleaseDate, source: v.source } : null,
    });
    const coordErrKm = v?.centroid ? haversineKm({ lat: loc.lat, lon: loc.lon }, v.centroid) : null;
    record(checks, "coordinates", coordErrKm !== null && coordErrKm < 2.0, {
      expected: { lat: loc.lat, lon: loc.lon },
      actual: v?.centroid ?? null,
      errorKm: coordErrKm === null ? null : num(coordErrKm, 3),
    });

    // 2. Coordinate resolve (mode omitted on purpose to test schema default used by clients)
    const resolve = await safeStep("resolve", async () => api("/locations/resolve", { body: { lat: loc.lat, lon: loc.lon } }));
    const cands = resolve?.json?.candidates ?? [];
    const top = cands[0];
    data.resolve = { status: resolve?.status, valid: resolve?.json?.valid, top: top ? { villageCode: top.villageCode, nameEn: top.nameEn, talukaNameEn: top.talukaNameEn, districtNameEn: top.districtNameEn, distanceKm: top.distanceKm, centroid: top.centroid } : null, candidateCount: cands.length };
    const topMatches = Boolean(top) && (top.villageCode === loc.villageCode || top.villageCode === loc.legacyVillageCode || (top.districtNameEn === loc.district && haversineKm({ lat: loc.lat, lon: loc.lon }, top.centroid) < 2));
    record(checks, "map_resolve", resolve?.status === 200 && resolve?.json?.valid === true && topMatches, data.resolve);

    // 3. Create field at verified pin
    const create = await safeStep("createField", async () =>
      api(
        "/fields",
        {
          body: {
            name: `QA ${loc.id} field`,
            villageCode: loc.villageCode,
            area: 1,
            areaUnit: "acre",
            season: "kharif",
            waterSource: "Unknown (QA test)",
            waterReliability: "unknown",
            drainage: "unknown",
            plannedCrop: loc.crop,
            savePin: true,
            point: { lat: loc.lat, lon: loc.lon },
          },
        },
        token
      )
    );
    if (create?.status !== 201) {
      data.field = null;
      record(checks, "field_create", false, { status: create?.status, body: create?.json ?? create });
      continue;
    }
    const field = create.json.field;
    const raster = create.json.soilLookup;
    data.field = { id: field.id, villageCode: field.villageCode, districtCode: field.districtCode, hasSavedPin: field.hasSavedPin, version: field.version, village: field.village?.nameEn, taluka: field.village?.talukaNameEn, district: field.village?.districtNameEn };
    record(checks, "field_create", field.villageCode === loc.villageCode && field.hasSavedPin === true, { status: 201, field: data.field });
    data.soilCreate = raster
      ? {
          status: raster.status,
          value: raster.value,
          unit: raster.unit,
          depthCm: raster.depthCm,
          resolutionM: raster.resolutionM,
          datasetVersion: raster.datasetVersion,
          source: raster.source,
          classification: raster.provenance?.classification,
          freshness: raster.provenance?.freshness,
          additionalProperties: raster.additionalProperties ?? null,
          requiresConfirmation: raster.needsFieldConfirmation,
        }
      : null;

    // Direct SoilGrids comparison (prefetched in parallel)
    const soilDirect = soilSampleById.get(loc.id) ?? { ok: false, error: "not fetched" };
    data.soilDirect = soilDirect.ok ? { ph: soilDirect.conv.ph, raw: soilDirect.raw, conv: soilDirect.conv } : { error: soilDirect.error ?? soilDirect.status };
    const soilPhDelta = soilDirect.ok && typeof raster?.value === "number" && typeof soilDirect.conv.ph === "number" ? Math.abs(raster.value - soilDirect.conv.ph) : null;
    const addl = raster?.additionalProperties;
    const soilValuesMatch =
      soilDirect.ok &&
      soilPhDelta !== null &&
      soilPhDelta < 0.15 &&
      ["clayPct", "sandPct", "siltPct", "organicCarbonGkg", "totalNitrogenGkg", "bulkDensityKgDm3", "cecCmolKg"].every(
        (k) => addl && addl[k] !== null && typeof addl[k] === "number" && soilDirect.conv[k] !== null && Math.abs(addl[k] - soilDirect.conv[k]) < 0.15
      );
    record(checks, "soilgrids_live", soilValuesMatch, {
      expectedSoilGrids: soilDirect.ok ? soilDirect.conv : null,
      api: data.soilCreate,
      phDelta: soilPhDelta === null ? null : num(soilPhDelta, 3),
      units: raster?.unit,
      depthCm: raster?.depthCm,
      resolutionM: raster?.resolutionM,
      note: addl?.note ?? null,
      textureClass: addl?.textureClass ?? null,
    });

    if (raster?.status !== "OK") {
      record(
        checks,
        "soil_unavailable_honest",
        raster?.status === "PROVIDER_UNAVAILABLE" && raster?.value === null && raster?.needsFieldConfirmation === true && raster?.provenance?.classification === "unavailable",
        { status: raster?.status, value: raster?.value, classification: raster?.provenance?.classification, freshness: raster?.provenance?.freshness, datasetVersion: raster?.datasetVersion, note: raster?.provenance?.uncertainty ?? null }
      );
    }

    // 4. Dashboard snapshot
    const refresh = loc.id === "lasalgaon" ? "?refreshWeather=1" : "";
    const dashRes = await api(`/fields/${field.id}/dashboard${refresh}`, {}, token, 45000);
    if (dashRes.status !== 200) {
      record(checks, "dashboard", false, { status: dashRes.status, body: dashRes.json });
      continue;
    }
    const d = dashRes.json;
    data.dashboard = {
      generatedAt: d.generatedAt,
      field: d.field,
      weatherStatus: d.weather?.data?.sourceStatus,
      weatherFreshness: d.weather?.data?.freshness,
      weatherRetrievedAt: d.weather?.data?.retrievedAt,
      weatherObservedAt: d.weather?.data?.observedAt,
      weatherCurrent: d.weather?.data?.current ?? null,
      weatherRows: d.weather?.data?.rows?.length ?? 0,
      weatherWarning: d.weather?.data?.warning ?? null,
      weatherLimitation: d.weather?.data?.limitationNote ?? null,
      weatherArea: d.weather?.data?.areaLabel ?? null,
      weatherProvider: d.weather?.data?.provider ?? null,
      weatherSource: d.weather?.data?.source ?? null,
      weatherMeta: d.weather?.metadata ?? null,
      soilMapEstimate: d.soil?.mapEstimate ?? null,
      soilConfirmedReading: d.soil?.confirmedReading ?? null,
      soilMeta: d.soil?.metadata ?? null,
      soilNeedsSoilTest: d.soil?.needsSoilTest,
      crops: (d.crops?.items ?? []).map((c) => ({
        cropId: c.cropId,
        status: c.status,
        waterRequirement: c.waterRequirement,
        sowingWindow: c.sowingWindow,
        durationDays: c.durationDays,
        recommendedVariety: c.recommendedVariety,
        primaryReason: c.primaryReason,
        missingInputs: c.missingInputs,
        unansweredQuestion: c.unansweredQuestion,
        sourceAttribution: c.sourceAttribution,
        ruleVersion: c.ruleVersion,
      })),
      cropsMeta: d.crops?.metadata ?? null,
      mandi: {
        observations: d.earnings?.mandi?.observations ?? [],
        note: d.earnings?.mandi?.note ?? null,
        source: d.earnings?.mandi?.source ?? null,
        freshness: d.earnings?.mandi?.freshness ?? null,
      },
      equipmentItems: (d.equipment?.items ?? []).map((e) => ({ id: e.id, title: e.title, category: e.category, villageName: e.villageName, distanceKm: e.distanceKm, totalPaise: e.totalPaise, deliveryPaise: e.deliveryPaise, availableToday: e.availableToday })),
      equipmentMeta: d.equipment?.metadata ?? null,
      prioritisedNextStep: d.prioritisedNextStep ?? null,
      verifiedFactsCount: d.verifiedFacts?.length ?? 0,
      dashboardVersion: d.dashboardVersion,
    };

    // 5. Live weather accuracy check (direct Open-Meteo sample prefetched for all locations)
    const wDirect = weatherSampleById.get(loc.id) ?? null;
    if (wDirect) {
      data.weatherDirect = wDirect.ok ? { tempC: wDirect.current?.temperature_2m, humidityPct: wDirect.current?.relative_humidity_2m, windKmh: wDirect.current?.wind_speed_10m, time: wDirect.time } : { error: wDirect.error ?? wDirect.status };
    }
    const cur = d.weather?.data?.current;
    const weatherFresh = d.weather?.data && ["live", "cached"].includes(d.weather.data.sourceStatus) && cur && typeof cur.tempC === "number" && typeof cur.humidityPct === "number";
    const weatherWithin =
      wDirect && wDirect.ok
        ? Math.abs(cur.tempC - wDirect.current.temperature_2m) <= 1.0 && Math.abs(cur.humidityPct - wDirect.current.relative_humidity_2m) <= 5
        : null;
    record(checks, "weather_live", Boolean(weatherFresh) && (weatherWithin === null || weatherWithin === true), {
      status: d.weather?.data?.sourceStatus,
      freshness: d.weather?.data?.freshness,
      areaLabel: d.weather?.data?.areaLabel,
      tempC: cur?.tempC,
      humidityPct: cur?.humidityPct,
      conditionLabel: cur?.conditionLabel,
      observedAt: d.weather?.data?.observedAt,
      forecastTime: d.weather?.data?.forecastTime,
      retrievedAt: d.weather?.data?.retrievedAt,
      validUntil: d.weather?.data?.validUntil,
      rows: d.weather?.data?.rows?.length,
      hourlySlots: d.weather?.data?.hourly?.length,
      directOpenMeteo: data.weatherDirect ?? "not sampled",
      withinTolerance: weatherWithin,
      timezone: d.weather?.data?.timezone,
    });
    record(checks, "weather_warning_honesty", d.weather?.data?.warning?.active === false && d.weather?.data?.warning?.confirmedClear === false, {
      warning: d.weather?.data?.warning ?? null,
      limitation: d.weather?.data?.limitationNote ?? null,
    });

    // 6. Soil estimate from dashboard + direct check
    const mapEst = d.soil?.mapEstimate;
    const mapAddl = mapEst?.additionalProperties;
    const dashSoilMatch = soilDirect.ok && typeof mapEst?.value === "number" && typeof soilDirect.conv.ph === "number" && Math.abs(mapEst.value - soilDirect.conv.ph) < 0.15;
    record(checks, "soil_estimate_units", mapEst?.status === "OK" && mapEst?.unit === "pH" && Array.isArray(mapEst?.depthCm) && mapEst.depthCm[0] === 0 && mapEst.depthCm[1] === 5 && mapEst?.resolutionM === 250 && dashSoilMatch, {
      status: mapEst?.status,
      valuePh: mapEst?.value,
      unit: mapEst?.unit,
      depthCm: mapEst?.depthCm,
      resolutionM: mapEst?.resolutionM,
      datasetVersion: mapEst?.datasetVersion,
      additionalProperties: mapAddl ?? null,
      needsSoilTest: d.soil?.needsSoilTest,
      confirmedReading: d.soil?.confirmedReading,
      mapFreshness: mapEst?.provenance?.freshness,
      classification: mapEst?.provenance?.classification,
      directPh: soilDirect.ok ? soilDirect.conv.ph : null,
      note: mapAddl?.note ?? null,
    });

    // 7. Crop recommendations and seasonal suitability
    const cropItems = d.crops?.items ?? [];
    const firstCrop = cropItems[0];
    const isBidkin = loc.id === "bidkin";
    const cropExpected = isBidkin
      ? firstCrop?.cropId === "rice" && firstCrop?.status === "NEEDS_INFO"
      : firstCrop?.status === "OUT_OF_SCOPE" && cropItems.every((c) => c.status === "OUT_OF_SCOPE");
    record(checks, "crop_recommendations", Boolean(firstCrop) && cropExpected && (isBidkin || (d.crops?.metadata?.source ?? "").includes("No approved crop rules")), {
      plannedCrop: field.plannedCrop,
      expectedReferenceCrop: loc.crop,
      statuses: cropItems.map((c) => ({ cropId: c.cropId, status: c.status, source: c.sourceAttribution, ruleVersion: c.ruleVersion })),
      metadataSource: d.crops?.metadata?.source,
      metadataObservedAt: d.crops?.metadata?.observedAt,
      firstCrop: firstCrop ?? null,
      note: isBidkin
        ? "Pilot district rule exists; unknown water/drainage keeps result at NEEDS_INFO (no forced suitability)."
        : "No approved district crop rule for this reference crop/district; engine returns OUT_OF_SCOPE instead of forcing a recommendation.",
    });
    record(checks, "seasonal_suitability_fields", Boolean(firstCrop?.sowingWindow || firstCrop?.waterRequirement || firstCrop?.unansweredQuestion), {
      waterRequirement: firstCrop?.waterRequirement ?? null,
      sowingWindow: firstCrop?.sowingWindow ?? null,
      durationDays: firstCrop?.durationDays ?? null,
      recommendedVariety: firstCrop?.recommendedVariety ?? null,
      unansweredQuestion: firstCrop?.unansweredQuestion ?? null,
      missingInputs: firstCrop?.missingInputs ?? null,
      status: firstCrop?.status ?? null,
    });

    // 8. Water / irrigation requirement signal
    record(checks, "water_irrigation_guidance", d.prioritisedNextStep?.id === "CONFIRM_WATER_SUPPLY" && /irrigation|water/i.test(d.prioritisedNextStep?.question ?? ""), {
      prioritisedNextStep: d.prioritisedNextStep ?? null,
      cropWaterRequirement: firstCrop?.waterRequirement ?? null,
      missingInputs: firstCrop?.missingInputs ?? null,
    });

    // 9. Mandi prices and strict district mapping
    const mandiObs = d.earnings?.mandi?.observations ?? [];
    const wrongDistrict = mandiObs.filter((o) => !String(o.district ?? "").toLowerCase().includes(loc.district.toLowerCase()));
    const mandiConsistent = wrongDistrict.length === 0 && (mandiObs.length === 0 ? /No current mandi record|No matching mandi price/i.test(d.earnings?.mandi?.note ?? "") : true);
    record(checks, "mandi_prices_mapping", mandiConsistent, {
      district: loc.district,
      cropIdQuery: d.earnings?.mandi?.observations?.[0]?.cropId ?? null,
      observations: mandiObs.map((o) => ({ cropId: o.cropId, commodity: o.commodity, district: o.district, market: o.market, arrivalDate: o.arrivalDate, modalPricePaise: o.modalPricePaise, isDemoData: o.isDemoData, sourceStatus: o.sourceStatus })),
      note: d.earnings?.mandi?.note ?? null,
      source: d.earnings?.mandi?.source ?? null,
      wrongDistrictCount: wrongDistrict.length,
      strictQueryCheck: null,
    });
    const strictMandi = await api(`/markets/prices?cropId=${encodeURIComponent(firstCrop?.cropId ?? loc.crop)}&district=${encodeURIComponent(loc.district)}`);
    data.mandiDirectQuery = { status: strictMandi.status, observations: strictMandi.json?.observations ?? [], note: strictMandi.json?.note ?? null, source: strictMandi.json?.source ?? null };
    const directObs = strictMandi.json?.observations ?? [];
    record(checks, "mandi_direct_query", strictMandi.status === 200 && directObs.every((o) => String(o.district).toLowerCase().includes(loc.district.toLowerCase())), data.mandiDirectQuery);

    // 10. Equipment availability & distance within 50 km
    const assets = await api(`/assets?fieldId=${field.id}&radiusKm=50`, {}, token);
    const assetList = assets.json?.assets ?? [];
    data.equipment = {
      status: assets.status,
      radiusKm: 50,
      count: assetList.length,
      referenceField: assets.json?.referenceField ?? null,
      items: assetList.slice(0, 5).map((a) => ({
        id: a.id,
        title: a.title,
        category: a.category,
        villageName: a.villageName,
        distanceKm: a.distanceKm,
        roadDistanceKm: a.roadDistanceKm,
        deliveryEtaMinutes: a.deliveryEtaMinutes,
        transportModes: a.transportModes,
        totalPaise: a.eligibility?.totalPaise,
        eligible: a.eligibility?.eligible,
        transport: a.transport,
        reservedDates: a.reservedDates ?? null,
      })),
    };
    record(checks, "equipment_nearby", assets.status === 200 && assetList.every((a) => a.distanceKm === null || a.distanceKm <= 50.01), {
      radiusKm: 50,
      count: assetList.length,
      nearest: data.equipment.items[0] ?? null,
      note: assetList.length === 0 ? "No published/eligible equipment within 50 km of this location in the current demo directory." : undefined,
    });

    // 11. Soil testing centres
    const centres = await api(`/soil-centres?fieldId=${field.id}`, {}, token);
    const cList = centres.json?.centres ?? [];
    data.soilCentres = {
      status: centres.status,
      hasSavedPin: centres.json?.hasSavedPin,
      locationBasis: centres.json?.locationBasis,
      centres: cList.map((c) => ({ name: c.name, district: c.district, distanceKm: c.distanceKm, distanceBasis: c.distanceBasis ?? null, source: c.source ?? null, address: c.address ?? null, phone: c.phone ?? null })),
      samplingGuidePresent: Boolean(centres.json?.samplingGuide),
    };
    const nearestCentre = cList
      .filter((c) => typeof c.distanceKm === "number")
      .sort((a, b) => a.distanceKm - b.distanceKm)[0];
    record(checks, "soil_testing_centres", centres.status === 200 && cList.length > 0 && centres.json?.hasSavedPin === true && Boolean(nearestCentre), {
      count: cList.length,
      hasSavedPin: centres.json?.hasSavedPin,
      locationBasis: centres.json?.locationBasis,
      nearest: nearestCentre ? { name: nearestCentre.name, district: nearestCentre.district, distanceKm: nearestCentre.distanceKm, source: nearestCentre.source ?? null } : null,
      note: loc.id === "bidkin" ? "Pilot district has local centres." : "Directory currently lists 3 centres (CS Nagar/Jalna); distance is honest but coverage outside pilot is limited.",
    });

    // 12. Budget & profit calculation with clearly-labelled QA assumptions
    const plan = await api(
      "/plans",
      {
        body: {
          fieldId: field.id,
          cropId: firstCrop?.cropId ?? loc.id,
          name: `QA test budget - ${loc.id} (assumption test)`,
          expectedSaleableQuintals: 20,
          expectedPricePerQuintalPaise: 250000,
          costLines: [
            { id: "qa_seed", category: "seed", label: "QA assumption - seed", amountPaise: 1200000, active: true },
            { id: "qa_labour", category: "labour", label: "QA assumption - labour", amountPaise: 800000, active: true },
            { id: "qa_irrigation", category: "irrigation", label: "QA assumption - irrigation", amountPaise: 400000, active: true },
            { id: "qa_equipment", category: "equipment_estimate", label: "QA assumption - equipment", amountPaise: 500000, active: true },
          ],
        },
      },
      token
    );
    const planDoc = plan.json?.plan;
    const base = planDoc?.scenarios?.base;
    const planOk =
      plan.status === 201 &&
      base?.revenuePaise === 5000000 &&
      base?.totalCostPaise === 2900000 &&
      base?.netPaise === 2100000 &&
      base?.breakEvenPerQuintalPaise === 145000 &&
      base?.roiPct === 72.4 &&
      Boolean(planDoc?.scenarios?.priceDrop20 && planDoc?.scenarios?.yieldDrop20 && planDoc?.scenarios?.bothDrop20);
    data.budget = {
      status: plan.status,
      planId: planDoc?.id ?? null,
      cropId: planDoc?.cropId ?? null,
      assumptions: { expectedSaleableQuintals: 20, expectedPricePerQuintalPaise: 250000, totalCostsPaise: 2900000, note: "Clearly labelled QA arithmetic test, not agronomic advice" },
      base: base
        ? {
            revenuePaise: base.revenuePaise,
            totalCostPaise: base.totalCostPaise,
            netPaise: base.netPaise,
            roiPct: base.roiPct,
            breakEvenPerQuintalPaise: base.breakEvenPerQuintalPaise,
            isLoss: base.isLoss,
          }
        : null,
      scenarios: planDoc?.scenarios
        ? {
            priceDrop20NetPaise: planDoc.scenarios.priceDrop20?.netPaise,
            yieldDrop20NetPaise: planDoc.scenarios.yieldDrop20?.netPaise,
            bothDrop20NetPaise: planDoc.scenarios.bothDrop20?.netPaise,
          }
        : null,
    };
    record(checks, "budget_profit", planOk, data.budget);
    data.planId = planDoc?.id ?? null;

    // Dashboard must now show the saved plan + plan verdict
    const dashAfterPlan = await api(`/fields/${field.id}/dashboard`, {}, token, 45000);
    const planSummary = dashAfterPlan.json?.earnings?.plan;
    record(checks, "dashboard_budget_sync", planSummary?.id === planDoc?.id && planSummary?.projectedNetPaise === 2100000 && planSummary?.breakEvenPerQuintalPaise === 145000, {
      planId: planSummary?.id ?? null,
      totalCostPaise: planSummary?.totalCostPaise ?? null,
      projectedNetPaise: planSummary?.projectedNetPaise ?? null,
      breakEvenPerQuintalPaise: planSummary?.breakEvenPerQuintalPaise ?? null,
      isLoss: planSummary?.isLoss ?? null,
    });

    // 13. Crop comparison for reference crop(s)
    const comp = await api(
      "/comparisons",
      { body: { fieldId: field.id, season: "kharif", cropIds: loc.compare, locale: "en-IN" } },
      token
    );
    data.comparison = {
      status: comp.status,
      results: (comp.json?.results ?? []).map((r) => ({ cropId: r.cropId, status: r.status, limitingFactor: r.limitingFactor, sourceAttribution: r.sourceAttribution, nextQuestion: r.nextQuestions?.[0] ?? null })),
    };
    const compResults = comp.json?.results ?? [];
    const compOk =
      comp.status === 200 &&
      compResults.length === loc.compare.length &&
      compResults.every((r) => (isBidkin ? ["NEEDS_INFO", "SUITABLE", "CONDITIONAL"].includes(r.status) : r.status === "OUT_OF_SCOPE"));
    record(checks, "crop_comparison", compOk, data.comparison);

    // 14. Save a scenario (cache/version check)
    if (data.planId) {
      const scen = await api(`/plans/${data.planId}/scenarios`, { body: { expectedPricePerQuintalPaise: 260000 } }, token);
      data.scenarioUpdate = { status: scen.status, version: scen.json?.plan?.version ?? null, baseNetPaise: scen.json?.plan?.scenarios?.base?.netPaise ?? null };
      record(checks, "budget_scenario_update", scen.status === 200 && scen.json?.plan?.version === 2 && scen.json?.plan?.scenarios?.base?.netPaise === 2300000, data.scenarioUpdate);
    }

    // 15. MOTI AI (local_summary on all; Gemini auto on two pilot locations; stay under 20/min/user limit)
    const askPayload = {
      message: `What is the current weather and soil pH for my field, and what should I do next for ${loc.crop}?`,
      language: "en-IN",
      fieldId: field.id,
      mode: "local_summary",
    };
    const ask = await api("/assistant/ask", { body: askPayload, timeoutMs: 30000 }, token);
    const turn = ask.json?.turn;
    data.motiLocal = {
      status: ask.status,
      providerMode: turn?.providerMode ?? null,
      text: turn?.text ?? null,
      citations: (turn?.citations ?? []).map((c) => ({ sourceId: c.sourceId, label: c.label, sourceName: c.sourceName ?? null })),
      followUpQuestion: turn?.followUpQuestion ?? null,
      conversationId: ask.json?.conversationId ?? null,
      error: ask.json?.error ?? null,
    };
    record(checks, "moti_local", ask.status === 200 && Boolean(turn?.text && turn.text.length > 40) && (turn?.citations?.length ?? 0) > 0, data.motiLocal);
    if (ask.json?.conversationId) {
      const conv = await api(`/assistant/conversations?fieldId=${field.id}`, {}, token);
      data.motiConversation = { status: conv.status, messages: conv.json?.conversation?.messages?.length ?? 0 };
      record(checks, "moti_conversation", conv.status === 200 && (conv.json?.conversation?.messages?.length ?? 0) >= 2, data.motiConversation);
    }

    // 16. Farm Buddy live update data from general dashboard
    const gen = await api(`/dashboard/general?villageCode=${encodeURIComponent(loc.villageCode)}`);
    data.generalDashboard = {
      status: gen.status,
      village: gen.json?.village?.nameEn ?? null,
      weatherStatus: gen.json?.weather?.sourceStatus ?? null,
      weatherTempC: gen.json?.weather?.current?.tempC ?? null,
      cropRulesCount: gen.json?.cropRulesCount ?? null,
      equipmentCount: gen.json?.equipment?.length ?? 0,
      mandiObsCount: gen.json?.mandi?.observations?.length ?? 0,
    };
    record(checks, "farm_buddy_data", gen.status === 200 && gen.json?.village?.villageCode === loc.villageCode && gen.json?.weather && typeof gen.json?.weather?.current?.tempC === "number", data.generalDashboard);

    // 17. Transport quote is tested once at Bidkin below; mark placeholder for locations without nearby equipment.
    if (loc.id === "bidkin") {
      data.transport = await testTransport(token, field.id);
      // Push transport result into this location's checks.
      checks.push(data.transport.check);
    }
    saveResults();
  }

  // Gemini provider check on Lasalgaon and Bidkin fields (2 calls, parallel)
  console.error("[e2e] MOTI Gemini checks");
  const geminiTargets = ["lasalgaon", "bidkin"]
    .map((id) => out.locations.find((l) => l.id === id))
    .filter((l) => l?.field?.id);
  const geminiResults = await Promise.all(
    geminiTargets.map(async (locData) => {
      const ask = await api(
        "/assistant/ask",
        {
          body: {
            message: "Should I irrigate today? Use only my field weather, soil and crop facts.",
            language: "en-IN",
            fieldId: locData.field.id,
            mode: "auto",
          },
          timeoutMs: 35000,
        },
        token
      );
      const turn = ask.json?.turn;
      return {
        location: locData.id,
        status: ask.status,
        providerMode: turn?.providerMode ?? null,
        text: (turn?.text ?? ask.json?.fallback?.text ?? "").slice(0, 900),
        citations: (turn?.citations ?? []).map((c) => c.sourceId),
        error: ask.json?.error ?? null,
      };
    })
  );
  for (const item of geminiResults) {
    const locData = out.locations.find((l) => l.id === item.location);
    locData?.checks.push({
      id: "moti_auto_gemini",
      ok: item.status === 200 && item.providerMode === "gemini" && Boolean(item.text && item.text.length > 40),
      detail: item,
    });
  }
  out.crossCutting.motiAuto = geminiResults;
  saveResults();
  console.error("[e2e] cross-cutting checks");

  // Cross-cutting tests
  const cc = out.crossCutting;

  // Weather cache behavior on Lasalgaon
  const las = out.locations.find((l) => l.id === "lasalgaon");
  if (las?.field?.id) {
    const first = await api(`/fields/${las.field.id}/dashboard?refreshWeather=1`, {}, token, 45000);
    const second = await api(`/fields/${las.field.id}/dashboard`, {}, token, 45000);
    const third = await api(`/fields/${las.field.id}/dashboard?refreshWeather=1`, {}, token, 45000);
    cc.weatherCache = {
      first: { status: first.status, sourceStatus: first.json?.weather?.data?.sourceStatus, freshness: first.json?.weather?.data?.freshness, retrievedAt: first.json?.weather?.data?.retrievedAt },
      second: { status: second.status, sourceStatus: second.json?.weather?.data?.sourceStatus, freshness: second.json?.weather?.data?.freshness, retrievedAt: second.json?.weather?.data?.retrievedAt },
      third: { status: third.status, sourceStatus: third.json?.weather?.data?.sourceStatus, freshness: third.json?.weather?.data?.freshness, retrievedAt: third.json?.weather?.data?.retrievedAt },
    };
    record(out.globalChecks, "weather_cache_lifecycle", first.json?.weather?.data?.sourceStatus === "live" && second.json?.weather?.data?.sourceStatus === "cached" && second.json?.weather?.data?.freshness === "cached" && third.json?.weather?.data?.sourceStatus === "live", cc.weatherCache);
  }

  // Location switching + cache invalidation on Bidkin field
  const bid = out.locations.find((l) => l.id === "bidkin");
  if (bid?.field?.id) {
    const patch = await api(
      `/fields/${bid.field.id}`,
      { method: "PATCH", body: { version: bid.field.version, villageCode: "551405" } },
      token
    );
    const soilAfter = await api(`/fields/${bid.field.id}/soil`, {}, token, 45000);
    const plansAfter = await api(`/plans?fieldId=${bid.field.id}`, {}, token);
    const dashAfter = await api(`/fields/${bid.field.id}/dashboard`, {}, token, 45000);
    const directLas = await directSoil(20.1427, 74.2378);
    const mapRows = (soilAfter.json?.evidence ?? []).filter((e) => e.sourceKind === "map_estimate");
    const newPh = soilAfter.json?.mapEstimate?.value;
    const lasPh = directLas.ok ? directLas.conv.ph : null;
    cc.locationSwitch = {
      patchStatus: patch.status,
      fieldAfter: patch.json?.field ? { villageCode: patch.json.field.villageCode, districtCode: patch.json.field.districtCode, hasSavedPin: patch.json.field.hasSavedPin, version: patch.json.field.version } : patch.json,
      soilAfter: {
        status: soilAfter.status,
        mapEstimatePh: newPh,
        mapEstimateArea: soilAfter.json?.mapEstimate?.provenance?.geographicCoverage ?? null,
        directLasalgaonPh: lasPh,
        storedMapEstimateRows: mapRows.length,
        storedMapEstimateValues: mapRows.map((e) => e.value),
      },
      plansAfter: {
        status: plansAfter.status,
        plans: (plansAfter.json?.plans ?? []).map((p) => ({ id: p.id, needsRefresh: p.needsRefresh, version: p.version })),
      },
      dashboardAfter: dashAfter.status === 200
        ? {
            villageCode: dashAfter.json?.field?.villageCode,
            villageName: dashAfter.json?.field?.villageName,
            districtName: dashAfter.json?.field?.districtName,
            weatherArea: dashAfter.json?.weather?.data?.areaLabel,
            soilPh: dashAfter.json?.soil?.mapEstimate?.value,
            cropItems: (dashAfter.json?.crops?.items ?? []).map((c) => ({ cropId: c.cropId, status: c.status })),
            cropsMetaSource: dashAfter.json?.crops?.metadata?.source,
          }
        : { status: dashAfter.status },
    };
    const ls = cc.locationSwitch;
    record(
      out.globalChecks,
      "location_switch_invalidation",
      ls.patchStatus === 200 &&
        ls.fieldAfter?.villageCode === "551405" &&
        ls.fieldAfter?.districtCode === "MH-NSK" &&
        ls.fieldAfter?.hasSavedPin === false &&
        ls.plansAfter?.plans?.some((p) => p.needsRefresh === true) &&
        ls.dashboardAfter?.villageCode === "551405" &&
        ls.dashboardAfter?.weatherArea?.includes("Lasalgaon") &&
        ls.dashboardAfter?.cropItems?.length === 1 &&
        ls.dashboardAfter?.cropItems?.[0]?.status === "OUT_OF_SCOPE" &&
        ls.dashboardAfter?.cropsMetaSource === "No approved crop rules for this district",
      ls
    );
    record(
      out.globalChecks,
      "location_switch_soil_refresh",
      ls.soilAfter?.storedMapEstimateRows === 1 &&
        lasPh !== null &&
        typeof ls.soilAfter?.storedMapEstimateValues?.[0] === "number" &&
        Math.abs(ls.soilAfter.storedMapEstimateValues[0] - lasPh) < 0.15 &&
        typeof ls.soilAfter?.mapEstimatePh === "number" &&
        Math.abs(ls.soilAfter.mapEstimatePh - lasPh) < 0.15 &&
        typeof ls.dashboardAfter?.soilPh === "number" &&
        Math.abs(ls.dashboardAfter.soilPh - lasPh) < 0.15,
      ls.soilAfter
    );
  }

  // Weather cache hit at village endpoint (new location not yet visited? use Pune already visited; check second call cached)
  const w1 = await api("/weather?villageCode=251530");
  const w2 = await api("/weather?villageCode=251530");
  cc.weatherVillageCache = {
    first: { status: w1.status, sourceStatus: w1.json?.sourceStatus, areaLabel: w1.json?.areaLabel, tempC: w1.json?.current?.tempC },
    second: { status: w2.status, sourceStatus: w2.json?.sourceStatus, areaLabel: w2.json?.areaLabel, tempC: w2.json?.current?.tempC },
  };
  record(out.globalChecks, "weather_village_cache", w1.status === 200 && w2.status === 200 && ["live", "cached"].includes(w1.json?.sourceStatus) && w2.json?.sourceStatus === "cached", cc.weatherVillageCache);

  // API failures / validation / missing data
  cc.failures = {};
  const addFailure = async (key, fn, expectStatus, expectCode, extraCheck) => {
    const r = await fn();
    const ok = r.status === expectStatus && (!expectCode || r.json?.error?.code === expectCode) && (!extraCheck || extraCheck(r));
    cc.failures[key] = { ok, status: r.status, code: r.json?.error?.code ?? null, message: r.json?.error?.message ?? null };
    record(out.globalChecks, `api_failure_${key}`, ok, cc.failures[key]);
  };
  await addFailure("resolve_outside_maharashtra", () => api("/locations/resolve", { body: { lat: 28.6139, lon: 77.209 } }), 422, "OUT_OF_PILOT_REGION");
  await addFailure("resolve_invalid_lat", () => api("/locations/resolve", { body: { lat: 999, lon: 74 } }), 422, "VALIDATION_ERROR");
  await addFailure("weather_unknown_village", () => api("/weather?villageCode=doesnotexist"), 404, "INVALID_VILLAGE");
  await addFailure("weather_outside_coords", () => api("/weather?lat=28.61&lon=77.20"), 422, "OUT_OF_PILOT_REGION");
  await addFailure("weather_invalid_lat", () => api("/weather?lat=abc&lon=74"), 422, "VALIDATION_ERROR");
  await addFailure("fields_without_auth", () => api("/fields"), 401, "UNAUTHORIZED");
  await addFailure("field_invalid_village", () => api("/fields", { body: { name: "QA bad village", villageCode: "000000", area: 1, areaUnit: "acre", season: "kharif", waterSource: "Rain", waterReliability: "unknown", drainage: "unknown" } }, token), 422, "INVALID_VILLAGE");
  await addFailure("field_negative_area", () => api("/fields", { body: { name: "QA bad area", villageCode: "548101", area: -1, areaUnit: "acre", season: "kharif", waterSource: "Rain", waterReliability: "unknown", drainage: "unknown" } }, token), 422, "VALIDATION_ERROR");
  await addFailure("comparison_empty_crops", () => api("/comparisons", { body: { fieldId: "guest_preview", season: "kharif", cropIds: [] } }), 422, "VALIDATION_ERROR");
  await addFailure("mandi_unknown_crop", () => api("/markets/prices?cropId=not-a-crop&district=Nashik"), 200, null, (r) => (r.json?.observations ?? []).length === 0 && /No current mandi record/i.test(r.json?.note ?? ""));
  await addFailure("soil_centres_missing_field", () => api("/soil-centres?fieldId=f_missing_qa", {}, token), 404, "NOT_FOUND");
  await addFailure("assistant_missing_question", () => api("/assistant/ask", { body: { fieldId: "x", message: "" } }, token), 422, "VALIDATION_ERROR");

  // Mandi cross-district regression: Gondia rice must NOT return Chhatrapati Sambhajinagar sample
  const gondiaRice = await api("/markets/prices?cropId=rice&district=Gondia");
  cc.mandiCrossDistrict = {
    status: gondiaRice.status,
    observations: gondiaRice.json?.observations ?? [],
    note: gondiaRice.json?.note ?? null,
    source: gondiaRice.json?.source ?? null,
  };
  record(out.globalChecks, "mandi_no_cross_district_leak", gondiaRice.status === 200 && (gondiaRice.json?.observations ?? []).length === 0 && /Gondia/i.test(gondiaRice.json?.note ?? ""), cc.mandiCrossDistrict);

  // Pilot sample mandi still available for reference
  const pilotMandi = await api("/markets/prices?cropId=rice&district=Chhatrapati%20Sambhajinagar");
  cc.pilotMandi = {
    status: pilotMandi.status,
    count: pilotMandi.json?.observations?.length ?? 0,
    observations: (pilotMandi.json?.observations ?? []).map((o) => ({ cropId: o.cropId, commodity: o.commodity, district: o.district, market: o.market, arrivalDate: o.arrivalDate, modalPricePaise: o.modalPricePaise, isDemoData: o.isDemoData })),
    note: pilotMandi.json?.note ?? null,
  };
  record(out.globalChecks, "pilot_mandi_preserved", pilotMandi.status === 200 && (pilotMandi.json?.observations ?? []).some((o) => o.district === "Chhatrapati Sambhajinagar" && o.cropId === "rice"), cc.pilotMandi);

  // No-pin field: soil centre village-centroid fallback
  const noPin = await api(
    "/fields",
    { body: { name: "QA no pin field", villageCode: "551405", area: 1, areaUnit: "acre", season: "kharif", waterSource: "Rain", waterReliability: "unknown", drainage: "unknown", plannedCrop: "Onion", savePin: false } },
    token
  );
  if (noPin.status === 201) {
    const nf = noPin.json.field;
    const c = await api(`/soil-centres?fieldId=${nf.id}`, {}, token);
    const nearest = (c.json?.centres ?? []).filter((x) => typeof x.distanceKm === "number").sort((a, b) => a.distanceKm - b.distanceKm)[0];
    cc.soilCentreNoPin = {
      fieldId: nf.id,
      hasSavedPin: nf.hasSavedPin,
      status: c.status,
      responseHasSavedPin: c.json?.hasSavedPin,
      locationBasis: c.json?.locationBasis,
      nearest: nearest ? { name: nearest.name, district: nearest.district, distanceKm: nearest.distanceKm } : null,
    };
    record(out.globalChecks, "soil_centres_village_fallback", c.status === 200 && nf.hasSavedPin === false && c.json?.hasSavedPin === false && String(c.json?.locationBasis ?? "").includes("Village centroid") && Boolean(nearest) && nearest.distanceKm < 200, cc.soilCentreNoPin);
    // Missing data dashboard: no pin and no confirmed soil -> map estimate from village centroid, needsSoilTest true
    const nfDash = await api(`/fields/${nf.id}/dashboard`, {}, token, 45000);
    cc.noPinDashboard = nfDash.status === 200
      ? {
          soilStatus: nfDash.json?.soil?.mapEstimate?.status,
          soilPh: nfDash.json?.soil?.mapEstimate?.value,
          needsSoilTest: nfDash.json?.soil?.needsSoilTest,
          hasSavedPin: nfDash.json?.field?.hasSavedPin,
          crops: (nfDash.json?.crops?.items ?? []).map((x) => ({ cropId: x.cropId, status: x.status })),
        }
      : { status: nfDash.status };
    const nfSoilStatus = nfDash.json?.soil?.mapEstimate?.status;
    record(out.globalChecks, "no_pin_dashboard_missing_data", nfDash.status === 200 && nfDash.json?.field?.hasSavedPin === false && ["OK", "PROVIDER_UNAVAILABLE"].includes(nfSoilStatus) && nfDash.json?.soil?.needsSoilTest === true, cc.noPinDashboard);
  } else {
    record(out.globalChecks, "no_pin_field_create", false, { status: noPin.status, body: noPin.json });
  }

  // Version conflict (stale update rejected)
  if (bid?.field?.id) {
    const conflict = await api(`/fields/${bid.field.id}`, { method: "PATCH", body: { version: 1, name: "stale write" } }, token);
    cc.versionConflict = { status: conflict.status, code: conflict.json?.error?.code ?? null };
    record(out.globalChecks, "field_version_conflict", conflict.status === 409 && conflict.json?.error?.code === "VERSION_CONFLICT", cc.versionConflict);
  }

  // Logout session test (after all authenticated checks)
  const logout = await api("/auth/session", { method: "DELETE" }, token);
  cc.logoutStatus = logout.status;
  const afterLogout = await api("/fields", {}, token);
  cc.afterLogoutFields = { status: afterLogout.status, code: afterLogout.json?.error?.code ?? null };
  record(out.globalChecks, "logout_invalidates_session", logout.status === 200 && afterLogout.status === 401, cc.afterLogoutFields);
}

async function testTransport(token, bidkinFieldId) {
  const assetsRes = await api(`/assets?fieldId=${bidkinFieldId}&radiusKm=50`, {}, token);
  const assets = assetsRes.json?.assets ?? [];
  const candidates = assets.filter((a) => a.eligibility?.eligible && a.transport && (a.transportModes?.length ?? 0) > 0);
  // Prefer an asset that actually offers delivery so transport charges (not only self-pickup) are verified.
  const chosen = candidates.find((a) => (a.transportModes ?? []).some((m) => m !== "self_pickup")) ?? candidates[0] ?? assets[0] ?? null;
  if (!chosen) {
    return { chosen: null, check: { id: "transport_charges", ok: false, detail: { assets: 0 } } };
  }
  // Try delivery-only first (usually cheapest paid transport); fall back to other offered modes.
  const preferredModes = ["delivery_only", "delivery_collection", "collection_only", "self_pickup"];
  const offeredModes = preferredModes.filter((m) => (chosen.transportModes ?? []).includes(m));
  let mode = offeredModes[0] ?? "self_pickup";
  let quote = await api(
    `/assets/${chosen.id}/quote`,
    { body: { startDate: istDate(12), endDate: istDate(13), fieldId: bidkinFieldId, transportMode: mode } },
    token
  );
  for (const nextMode of offeredModes.slice(1)) {
    if (quote.status === 200 || quote.json?.error?.code !== "ASSET_NOT_ELIGIBLE") break;
    mode = nextMode;
    quote = await api(
      `/assets/${chosen.id}/quote`,
      { body: { startDate: istDate(12), endDate: istDate(13), fieldId: bidkinFieldId, transportMode: mode } },
      token
    );
  }
  const q = quote.json?.quote;
  const ok =
    quote.status === 200 &&
    Boolean(q) &&
    q.transport &&
    typeof q.transport.deliveryPaise === "number" &&
    typeof q.transport.pricingBasis === "string" &&
    q.eligibility?.eligible === true &&
    typeof q.eligibility?.totalPaise === "number" &&
    (mode === "self_pickup" || q.transport.deliveryPaise > 0);
  return {
    chosen: { id: chosen.id, title: chosen.title, villageName: chosen.villageName, distanceKm: chosen.distanceKm, roadDistanceKm: chosen.roadDistanceKm, transportModes: chosen.transportModes, transportPolicy: chosen.transportPolicy },
    mode,
    status: quote.status,
    error: quote.json?.error ?? null,
    quote: q
      ? {
          id: q.id,
          distanceKm: q.distanceKm,
          roadDistanceKm: q.roadDistanceKm,
          transport: q.transport,
          charges: q.charges,
          eligibility: q.eligibility,
        }
      : null,
    check: {
      id: "transport_charges",
      ok,
      detail: {
        status: quote.status,
        asset: chosen.title,
        mode,
        pricingBasis: q?.transport?.pricingBasis ?? null,
        deliveryPaise: q?.transport?.deliveryPaise ?? null,
        collectionPaise: q?.transport?.collectionPaise ?? null,
        totalPaise: q?.eligibility?.totalPaise ?? null,
        cashDuePaise: q?.eligibility?.cashDuePaise ?? null,
        refundableDepositPaise: q?.eligibility?.refundableDepositPaise ?? null,
        savingsPaise: q?.eligibility?.savingPaise ?? null,
        etaMinutes: q?.transport?.deliveryEtaMinutes ?? null,
        distanceKm: q?.distanceKm ?? null,
        roadDistanceKm: q?.roadDistanceKm ?? null,
        error: quote.json?.error ?? null,
      },
    },
  };
}

let exitCode = 0;
try {
  await main();
} catch (e) {
  exitCode = 1;
  out.fatalError = String(e?.stack ?? e);
} finally {
  try {
    if (out.qaUserId) {
      await cleanup();
      out.cleanup.logoutStatus = out.crossCutting.logoutStatus ?? null;
    }
  } catch (e) {
    out.cleanupError = String(e?.stack ?? e);
    exitCode = 1;
  }
  out.finishedAt = new Date().toISOString();
  saveResults();
  const totalLocChecks = out.locations.reduce((n, l) => n + l.checks.length, 0);
  const failedLocChecks = out.locations.flatMap((l) => l.checks.filter((c) => !c.ok).map((c) => `${l.id}/${c.id}`));
  const failedGlobal = out.globalChecks.filter((c) => !c.ok).map((c) => c.id);
  console.log(JSON.stringify({
    runId: out.runId,
    locations: out.locations.length,
    locationChecks: { total: totalLocChecks, failed: failedLocChecks },
    globalChecks: { total: out.globalChecks.length, failed: failedGlobal },
    cleanup: out.cleanup ?? null,
    fatalError: out.fatalError ?? null,
  }, null, 2));
}
process.exit(exitCode);
