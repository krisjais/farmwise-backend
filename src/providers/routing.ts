import { straightLineKm, type Coordinates, type RoadRoute, type RouteLeg } from "../domain/transport.js";

const CACHE_TTL_MS = 5 * 60_000;
const cache = new Map<string, { route: RoadRoute; expiresAt: number }>();
const BATCH_SIZE = 24;

function readLeg(distance: unknown, duration: unknown, baseline: number): RouteLeg | null {
  if (typeof distance !== "number" || typeof duration !== "number" ||
    !Number.isFinite(distance) || !Number.isFinite(duration) ||
    distance < baseline * 750 || distance < 0 || duration < 0) return null;
  return { distanceKm: Math.max(distance / 1000, baseline), minutes: Math.ceil(duration / 60) };
}

export async function routeBetween(from: Coordinates, to: Coordinates) {
  const configured = process.env.RENTAL_OSRM_URL?.trim();
  if (!configured) return null;
  try {
    const base = new URL(configured.endsWith("/") ? configured : configured + "/");
    if (!["http:", "https:"].includes(base.protocol)) return null;
    const url = new URL(`route/v1/driving/${from.join(",")};${to.join(",")}`, base);
    url.searchParams.set("overview", "simplified");
    url.searchParams.set("geometries", "geojson");
    url.searchParams.set("radiuses", "750;750");
    const response = await fetch(url, { signal: AbortSignal.timeout(2_000), redirect: "error" });
    if (!response.ok) return null;
    const result = await response.json() as { code?: string; routes?: { distance: unknown; duration: unknown; geometry?: { coordinates?: Coordinates[] } }[] };
    const route = result.code === "Ok" ? result.routes?.[0] : undefined;
    const leg = route && readLeg(route.distance, route.duration, straightLineKm(from, to));
    const path = route?.geometry?.coordinates;
    if (!leg || !Array.isArray(path) || path.length < 2 || path.length > 4000 ||
      path.some((p) => !Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90)) return null;
    return { ...leg, path };
  } catch {
    return null;
  }
}

/** Opt-in OSRM Table endpoint. Omit the setting to keep field coordinates on this backend. */
export async function roadRoutesToField(field: Coordinates, equipment: Coordinates[]): Promise<Map<string, RoadRoute>> {
  const results = new Map<string, RoadRoute>();
  const configured = process.env.RENTAL_OSRM_URL?.trim();
  if (!configured || !equipment.length) return results;

  let base: URL;
  try {
    base = new URL(configured.endsWith("/") ? configured : configured + "/");
    if (!["https:", "http:"].includes(base.protocol)) return results;
  } catch {
    return results;
  }
  const points = new Map(equipment.map((point) => [point.join(","), point]));
  const deadline = AbortSignal.timeout(3500);
  const pending = [...points].filter(([key]) => {
    const hit = cache.get(`${base.href}|${field.join(",")}|${key}`);
    if (!hit || hit.expiresAt <= Date.now()) return true;
    results.set(key, hit.route);
    return false;
  });
  for (let index = 0; index < pending.length; index += BATCH_SIZE) {
    const batch = pending.slice(index, index + BATCH_SIZE);
    const url = new URL(`table/v1/driving/${[field, ...batch.map(([, p]) => p)].map((p) => p.join(",")).join(";")}`, base);
    url.searchParams.set("annotations", "distance,duration");
    url.searchParams.set("radiuses", Array(batch.length + 1).fill("750").join(";"));
    try {
      const response = await fetch(url, { signal: AbortSignal.any([deadline, AbortSignal.timeout(1800)]), redirect: "error" });
      if (!response.ok) break;
      const table = await response.json() as { code?: string; distances?: unknown[][]; durations?: unknown[][] };
      if (table.code !== "Ok") break;
      batch.forEach(([key, point], i) => {
        const j = i + 1;
        const baseline = straightLineKm(field, point);
        const route = {
          delivery: readLeg(table.distances?.[j]?.[0], table.durations?.[j]?.[0], baseline),
          collection: readLeg(table.distances?.[0]?.[j], table.durations?.[0]?.[j], baseline),
        };
        if (!route.delivery && !route.collection) return;
        results.set(key, route);
        if (cache.size >= 1000) cache.delete(cache.keys().next().value!);
        cache.set(`${base.href}|${field.join(",")}|${key}`, { route, expiresAt: Date.now() + CACHE_TTL_MS });
      });
    } catch {
      break;
    }
  }
  return results;
}
