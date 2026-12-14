export interface DailyForecastRow {
  date: string;
  tempMaxC: number | null;
  tempMinC: number | null;
  precipitationMm: number | null;
}

export interface WeatherForecastResponse {
  provider: string;
  areaLabel: string;
  timezone: "Asia/Kolkata";
  sourceStatus: "live" | "cached" | "sample" | "unavailable";
  retrievedAt: string;
  validUntil: string;
  attribution: string;
  limitationNote: string;
  rows: DailyForecastRow[];
}

interface CacheEntry {
  data: WeatherForecastResponse;
  cachedAtMs: number;
}

const weatherCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const MAX_STALE_MS = 6 * 60 * 60 * 1000; // 6 hours

export async function fetchSevenDayWeather(
  lat: number,
  lon: number,
  areaLabel: string,
  options?: { enableLive?: boolean }
): Promise<WeatherForecastResponse> {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const nowMs = Date.now();
  const cached = weatherCache.get(key);

  if (cached && nowMs - cached.cachedAtMs < CACHE_TTL_MS) {
    return cached.data;
  }

  const enableLive = options?.enableLive ?? process.env.ENABLE_LIVE_WEATHER === "true";

  if (enableLive) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&timezone=Asia%2FKolkata&forecast_days=7&daily=temperature_2m_max,temperature_2m_min,precipitation_sum`;
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timeout);

      if (res.ok) {
        const json = (await res.json()) as {
          daily?: {
            time?: string[];
            temperature_2m_max?: Array<number | null>;
            temperature_2m_min?: Array<number | null>;
            precipitation_sum?: Array<number | null>;
          };
        };

        const times = json.daily?.time ?? [];
        const maxT = json.daily?.temperature_2m_max ?? [];
        const minT = json.daily?.temperature_2m_min ?? [];
        const rain = json.daily?.precipitation_sum ?? [];

        if (times.length > 0 && times.length === maxT.length && times.length === minT.length) {
          const rows: DailyForecastRow[] = times.map((date, idx) => ({
            date,
            tempMaxC: maxT[idx] ?? null,
            tempMinC: minT[idx] ?? null,
            precipitationMm: rain[idx] ?? null, // Never convert missing rainfall to 0
          }));

          const result: WeatherForecastResponse = {
            provider: "Open-Meteo",
            areaLabel,
            timezone: "Asia/Kolkata",
            sourceStatus: "live",
            retrievedAt: new Date(nowMs).toISOString(),
            validUntil: new Date(nowMs + MAX_STALE_MS).toISOString(),
            attribution: "Weather forecast by Open-Meteo.com (non-commercial pilot use)",
            limitationNote: "A 7-day forecast cannot establish full-season water availability.",
            rows,
          };
          weatherCache.set(key, { data: result, cachedAtMs: nowMs });
          return result;
        }
      }
    } catch {
      // Fall through to cached or sample
    }
  }

  if (cached && nowMs - cached.cachedAtMs < MAX_STALE_MS) {
    return {
      ...cached.data,
      sourceStatus: "cached",
    };
  }

  // Honest dated sample fallback
  const today = new Date(nowMs);
  const sampleRows: DailyForecastRow[] = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today);
    d.setUTCDate(d.getUTCDate() + i);
    return {
      date: d.toISOString().slice(0, 10),
      tempMaxC: 31 + (i % 3),
      tempMinC: 18 + (i % 2),
      precipitationMm: i === 2 ? 4.2 : 0.0,
    };
  });

  return {
    provider: "Open-Meteo (Demo Sample)",
    areaLabel,
    timezone: "Asia/Kolkata",
    sourceStatus: "sample",
    retrievedAt: new Date(nowMs).toISOString(),
    validUntil: new Date(nowMs + MAX_STALE_MS).toISOString(),
    attribution: "Sample 7-day weather profile for offline/demo mode",
    limitationNote: "Sample data shown while live forecast is offline. A 7-day forecast cannot establish full-season water availability.",
    rows: sampleRows,
  };
}
