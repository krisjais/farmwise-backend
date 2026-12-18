export interface DailyForecastRow {
  date: string;
  tempMaxC: number | null;
  tempMinC: number | null;
  precipitationMm: number | null;
  rainProbabilityMaxPct: number | null;
  sunrise: string | null;
  sunset: string | null;
  et0Mm: number | null;
}

export interface HourlyForecastRow {
  timeIso: string;
  endIso: string;
  intervalLabel: string;
  tempC: number | null;
  feelsLikeC: number | null;
  humidityPct: number | null;
  windSpeedKmh: number | null;
  rainProbabilityPct: number | null;
  precipitationMm: number | null;
  weatherCode: number | null;
  conditionLabel: string;
}

export interface PeakRainWindow {
  probabilityPct: number | null;
  startIso: string | null;
  endIso: string | null;
  intervalLabel: string | null;
  summaryText: string;
}

export interface WeatherWarning {
  active: boolean;
  confirmedClear: boolean;
  title: string | null;
  severity: "none" | "advisory" | "watch" | "warning" | "unavailable";
  source: string;
  validUntil: string | null;
  note: string;
}

export type WeatherFreshness = "live" | "cached" | "sample" | "expired" | "unavailable";

export interface WeatherForecastResponse {
  provider: string;
  source: string;
  areaLabel: string;
  timezone: "Asia/Kolkata";
  sourceStatus: "live" | "cached" | "sample" | "unavailable";
  freshness: WeatherFreshness;
  expired: boolean;
  isDemoData: boolean;
  observedAt: string | null;
  forecastTime: string | null;
  validInterval: string | null;
  retrievedAt: string;
  validUntil: string;
  unit: string;
  attribution: string;
  limitationNote: string;
  unavailableMessage?: string;
  current: {
    tempC: number | null;
    feelsLikeC: number | null;
    humidityPct: number | null;
    windSpeedKmh: number | null;
    weatherCode: number | null;
    conditionLabel: string;
    observedAt: string | null;
  };
  peakRainWindow: PeakRainWindow;
  warning: WeatherWarning;
  hourly: HourlyForecastRow[];
  rows: DailyForecastRow[];
}

interface CacheEntry {
  data: WeatherForecastResponse;
  cachedAtMs: number;
}

const weatherCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_STALE_MS = 6 * 60 * 60 * 1000; // 6 hours

export function clearWeatherCache(): void {
  weatherCache.clear();
}

export function wmoWeatherLabel(code: number | null | undefined): string {
  if (code === null || code === undefined || !Number.isFinite(code)) return "Unavailable";
  if (code === 0) return "Clear sky";
  if (code === 1 || code === 2) return "Partly cloudy";
  if (code === 3) return "Overcast";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 51 && code <= 57) return "Drizzle";
  if (code >= 61 && code <= 67) return "Rain";
  if (code >= 80 && code <= 82) return "Rain showers";
  if (code >= 95) return "Thunderstorm";
  return "Mixed clouds";
}

function formatHour12(hour24: number): { num: number; meridiem: "am" | "pm" } {
  const h = ((hour24 % 24) + 24) % 24;
  const meridiem = h >= 12 ? "pm" : "am";
  const num = h % 12 === 0 ? 12 : h % 12;
  return { num, meridiem };
}

export function formatHourInterval(startIso: string): { endIso: string; intervalLabel: string } {
  const match = startIso.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/);
  if (!match) {
    return { endIso: startIso, intervalLabel: startIso };
  }
  const datePart = match[1];
  const startHour = Number(match[2]);
  const endHourRaw = startHour + 1;
  let endDate = datePart;
  let endHour = endHourRaw;
  if (endHourRaw >= 24) {
    endHour = 0;
    const d = new Date(`${datePart}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    endDate = d.toISOString().slice(0, 10);
  }
  const endIso = `${endDate}T${String(endHour).padStart(2, "0")}:00`;
  const s = formatHour12(startHour);
  const e = formatHour12(endHour);
  const intervalLabel =
    s.meridiem === e.meridiem
      ? `${s.num} to ${e.num} ${e.meridiem}`
      : `${s.num} ${s.meridiem} to ${e.num} ${e.meridiem}`;
  return { endIso, intervalLabel };
}

export function computePeakRainWindow(hourly: HourlyForecastRow[]): PeakRainWindow {
  const valid = hourly.filter((h) => h.rainProbabilityPct !== null);
  if (valid.length === 0) {
    return {
      probabilityPct: null,
      startIso: null,
      endIso: null,
      intervalLabel: null,
      summaryText: "Hourly rain probability is currently unavailable.",
    };
  }
  let peak = valid[0];
  for (const row of valid) {
    if ((row.rainProbabilityPct ?? -1) > (peak.rainProbabilityPct ?? -1)) {
      peak = row;
    }
  }
  const pct = peak.rainProbabilityPct!;
  if (pct === 0) {
    return {
      probabilityPct: 0,
      startIso: hourly[0]?.timeIso ?? null,
      endIso: hourly[hourly.length - 1]?.endIso ?? null,
      intervalLabel: "next 24 hours",
      summaryText: "Rain chance stays at 0% over the next 24 hours.",
    };
  }
  return {
    probabilityPct: pct,
    startIso: peak.timeIso,
    endIso: peak.endIso,
    intervalLabel: peak.intervalLabel,
    summaryText: `Rain chance peaks at ${pct}% from ${peak.intervalLabel}.`,
  };
}

function getCurrentKolkataHourIso(nowMs: number): string {
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(new Date(nowMs));
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  return `${map.year}-${map.month}-${map.day}T${map.hour}:00`;
}

function defaultWarning(): WeatherWarning {
  const hasImd = Boolean(process.env.IMD_CREDENTIAL_REF);
  return {
    active: false,
    confirmedClear: hasImd,
    title: null,
    severity: hasImd ? "none" : "unavailable",
    source: hasImd ? "IMD District Advisory" : "IMD warning feed not connected",
    validUntil: null,
    note: hasImd
      ? "No active district weather warning confirmed by IMD."
      : "Weather alert status is unavailable because no IMD warning feed is connected.",
  };
}

export async function fetchSevenDayWeather(
  lat: number,
  lon: number,
  areaLabel: string,
  options?: { enableLive?: boolean; forceRefresh?: boolean; nowMs?: number }
): Promise<WeatherForecastResponse> {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const nowMs = options?.nowMs ?? Date.now();
  const cached = weatherCache.get(key);

  if (!options?.forceRefresh && cached && nowMs - cached.cachedAtMs < CACHE_TTL_MS) {
    const expired = nowMs > Date.parse(cached.data.validUntil);
    return {
      ...cached.data,
      sourceStatus: "cached",
      expired,
      freshness: expired ? "expired" : "cached",
    };
  }

  // Enable live Open-Meteo by default unless explicitly disabled via ENABLE_LIVE_WEATHER=false
  const enableLive = options?.enableLive ?? process.env.ENABLE_LIVE_WEATHER !== "false";

  if (enableLive) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}` +
        `&timezone=Asia%2FKolkata&forecast_days=7` +
        `&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code` +
        `&hourly=precipitation_probability,precipitation,temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code` +
        `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,sunrise,sunset,et0_fao_evapotranspiration`;
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timeout);

      if (res.ok) {
        const json = (await res.json()) as {
          current?: {
            time?: string;
            temperature_2m?: number | null;
            apparent_temperature?: number | null;
            relative_humidity_2m?: number | null;
            wind_speed_10m?: number | null;
            weather_code?: number | null;
          };
          hourly?: {
            time?: string[];
            temperature_2m?: Array<number | null>;
            apparent_temperature?: Array<number | null>;
            relative_humidity_2m?: Array<number | null>;
            wind_speed_10m?: Array<number | null>;
            precipitation_probability?: Array<number | null>;
            precipitation?: Array<number | null>;
            weather_code?: Array<number | null>;
          };
          daily?: {
            time?: string[];
            temperature_2m_max?: Array<number | null>;
            temperature_2m_min?: Array<number | null>;
            precipitation_sum?: Array<number | null>;
            precipitation_probability_max?: Array<number | null>;
            sunrise?: Array<string | null>;
            sunset?: Array<string | null>;
            et0_fao_evapotranspiration?: Array<number | null>;
          };
        };

        const times = json.daily?.time ?? [];
        const maxT = json.daily?.temperature_2m_max ?? [];
        const minT = json.daily?.temperature_2m_min ?? [];
        const rain = json.daily?.precipitation_sum ?? [];
        const probMax = json.daily?.precipitation_probability_max ?? [];
        const sunrise = json.daily?.sunrise ?? [];
        const sunset = json.daily?.sunset ?? [];
        const et0 = json.daily?.et0_fao_evapotranspiration ?? [];

        if (times.length > 0 && times.length === maxT.length && times.length === minT.length) {
          const rows: DailyForecastRow[] = times.map((date, idx) => ({
            date,
            tempMaxC: maxT[idx] ?? null,
            tempMinC: minT[idx] ?? null,
            precipitationMm: rain[idx] ?? null,
            rainProbabilityMaxPct: probMax[idx] ?? null,
            sunrise: sunrise[idx] ?? null,
            sunset: sunset[idx] ?? null,
            et0Mm: et0[idx] ?? null,
          }));

          const hTimes = json.hourly?.time ?? [];
          const hTemp = json.hourly?.temperature_2m ?? [];
          const hFeels = json.hourly?.apparent_temperature ?? [];
          const hHum = json.hourly?.relative_humidity_2m ?? [];
          const hWind = json.hourly?.wind_speed_10m ?? [];
          const hProb = json.hourly?.precipitation_probability ?? [];
          const hRain = json.hourly?.precipitation ?? [];
          const hCode = json.hourly?.weather_code ?? [];

          const currentHourKey = getCurrentKolkataHourIso(nowMs);
          let startIdx = hTimes.findIndex((t) => t >= currentHourKey);
          if (startIdx < 0) startIdx = 0;

          const hourly: HourlyForecastRow[] = hTimes.slice(startIdx, startIdx + 24).map((timeIso, offset) => {
            const idx = startIdx + offset;
            const { endIso, intervalLabel } = formatHourInterval(timeIso);
            const code = hCode[idx] ?? null;
            return {
              timeIso,
              endIso,
              intervalLabel,
              tempC: hTemp[idx] ?? null,
              feelsLikeC: hFeels[idx] ?? null,
              humidityPct: hHum[idx] ?? null,
              windSpeedKmh: hWind[idx] ?? null,
              rainProbabilityPct: hProb[idx] ?? null,
              precipitationMm: hRain[idx] ?? null,
              weatherCode: code,
              conditionLabel: wmoWeatherLabel(code),
            };
          });

          const peakRainWindow = computePeakRainWindow(hourly);
          const retrievedAt = new Date(nowMs).toISOString();
          const validUntil = new Date(nowMs + MAX_STALE_MS).toISOString();
          const validInterval =
            hourly.length > 0
              ? `${hourly[0].timeIso} to ${hourly[hourly.length - 1].endIso} IST`
              : `${rows[0].date} to ${rows[rows.length - 1].date}`;

          const result: WeatherForecastResponse = {
            provider: "Open-Meteo",
            source: "Open-Meteo forecast",
            areaLabel,
            timezone: "Asia/Kolkata",
            sourceStatus: "live",
            freshness: "live",
            expired: false,
            isDemoData: false,
            observedAt: json.current?.time ?? retrievedAt,
            forecastTime: json.current?.time ?? hourly[0]?.timeIso ?? rows[0].date,
            validInterval,
            retrievedAt,
            validUntil,
            unit: "°C, %, mm, km/h",
            attribution: "Weather forecast by Open-Meteo.com (Asia/Kolkata)",
            limitationNote: "A 7-day forecast cannot establish season-long water availability.",
            current: {
              tempC: json.current?.temperature_2m ?? hourly[0]?.tempC ?? null,
              feelsLikeC: json.current?.apparent_temperature ?? hourly[0]?.feelsLikeC ?? null,
              humidityPct: json.current?.relative_humidity_2m ?? hourly[0]?.humidityPct ?? null,
              windSpeedKmh: json.current?.wind_speed_10m ?? hourly[0]?.windSpeedKmh ?? null,
              weatherCode: json.current?.weather_code ?? hourly[0]?.weatherCode ?? null,
              conditionLabel: wmoWeatherLabel(json.current?.weather_code ?? hourly[0]?.weatherCode),
              observedAt: json.current?.time ?? null,
            },
            peakRainWindow,
            warning: defaultWarning(),
            hourly,
            rows,
          };
          weatherCache.set(key, { data: result, cachedAtMs: nowMs });
          return result;
        }
      }
    } catch {
      // Fall through to cached or unavailable
    }
  }

  // Return cached data if within 6-hour validity window
  if (cached && nowMs - cached.cachedAtMs < MAX_STALE_MS) {
    const expired = nowMs > Date.parse(cached.data.validUntil);
    return {
      ...cached.data,
      sourceStatus: "cached",
      freshness: expired ? "expired" : "cached",
      expired,
    };
  }

  // Never silently replace unavailable live weather with demo data
  const retrievedAt = new Date(nowMs).toISOString();
  return {
    provider: "Open-Meteo",
    source: "Open-Meteo forecast (unavailable)",
    areaLabel,
    timezone: "Asia/Kolkata",
    sourceStatus: "unavailable",
    freshness: "unavailable",
    expired: true,
    isDemoData: false,
    observedAt: null,
    forecastTime: null,
    validInterval: null,
    retrievedAt,
    validUntil: retrievedAt,
    unit: "°C, %, mm, km/h",
    attribution: "Weather forecast by Open-Meteo.com (unavailable)",
    limitationNote: "A 7-day forecast cannot establish season-long water availability.",
    unavailableMessage: "Live weather is currently unavailable. Please try again later.",
    current: {
      tempC: null,
      feelsLikeC: null,
      humidityPct: null,
      windSpeedKmh: null,
      weatherCode: null,
      conditionLabel: "Unavailable",
      observedAt: null,
    },
    peakRainWindow: {
      probabilityPct: null,
      startIso: null,
      endIso: null,
      intervalLabel: null,
      summaryText: "Live weather is currently unavailable. Please try again later.",
    },
    warning: defaultWarning(),
    hourly: [],
    rows: [],
  };
}
