import { createProvenance, type DataProvenance } from "../domain/provenance.js";

export interface MandiPriceObservation {
  id: string;
  state?: string;
  market: string;
  district: string;
  commodity: string;
  cropId: string;
  variety: string;
  grade: string;
  arrivalDate: string;
  minPricePaise: number;
  modalPricePaise: number;
  maxPricePaise: number;
  unit: "quintal";
  sourceStatus: "live" | "imported" | "sample" | "unavailable";
  sourceName: string;
  isHistorical: boolean;
  isDemoData: boolean;
}

export interface MandiPricesResponse {
  observations: MandiPriceObservation[];
  requestedCropId: string | null;
  source: string;
  observedAt: string | null;
  validInterval: string;
  retrievedAt: string;
  unit: "INR / quintal";
  freshness: "live" | "imported" | "sample" | "historical" | "unavailable" | "cached";
  isDemoData: boolean;
  note: string;
  provenance: DataProvenance<number | null>;
}

const OGD_RESOURCE_ID = "9ef84268-d588-465a-a308-a864a43d0070";
const OGD_CATALOG_URL =
  "https://data.gov.in/catalog/current-daily-price-various-commodities-various-markets-mandi";

const SAMPLE_MANDI_OBSERVATIONS: MandiPriceObservation[] = [
  {
    id: "mandi_rice_aur_1",
    state: "Maharashtra",
    market: "Chhatrapati Sambhajinagar APMC",
    district: "Chhatrapati Sambhajinagar",
    commodity: "Paddy (Dhan)",
    cropId: "rice",
    variety: "Indrayani / Local",
    grade: "FAQ",
    arrivalDate: "2026-12-09",
    minPricePaise: 185000,
    modalPricePaise: 205000,
    maxPricePaise: 228000,
    unit: "quintal",
    sourceStatus: "sample",
    sourceName: "AGMARKNET / OGD Pilot Extract (Historical Demo)",
    isHistorical: true,
    isDemoData: true,
  },
  {
    id: "mandi_onion_las_1",
    state: "Maharashtra",
    market: "Lasalgaon APMC",
    district: "Nashik",
    commodity: "Onion",
    cropId: "onion",
    variety: "Red Kharif",
    grade: "FAQ",
    arrivalDate: "2026-12-09",
    minPricePaise: 140000,
    modalPricePaise: 195000,
    maxPricePaise: 245000,
    unit: "quintal",
    sourceStatus: "sample",
    sourceName: "AGMARKNET / OGD Pilot Extract (Historical Demo)",
    isHistorical: true,
    isDemoData: true,
  },
  {
    id: "mandi_soy_aur_1",
    state: "Maharashtra",
    market: "Chhatrapati Sambhajinagar APMC",
    district: "Chhatrapati Sambhajinagar",
    commodity: "Soybean",
    cropId: "soybean",
    variety: "JS-335",
    grade: "FAQ",
    arrivalDate: "2026-12-09",
    minPricePaise: 410000,
    modalPricePaise: 445000,
    maxPricePaise: 468000,
    unit: "quintal",
    sourceStatus: "sample",
    sourceName: "AGMARKNET / OGD Pilot Extract (Historical Demo)",
    isHistorical: true,
    isDemoData: true,
  },
  {
    id: "mandi_cotton_jal_1",
    state: "Maharashtra",
    market: "Jalna APMC",
    district: "Jalna",
    commodity: "Cotton",
    cropId: "cotton",
    variety: "Medium Staple",
    grade: "FAQ",
    arrivalDate: "2026-12-09",
    minPricePaise: 660000,
    modalPricePaise: 705000,
    maxPricePaise: 732000,
    unit: "quintal",
    sourceStatus: "sample",
    sourceName: "AGMARKNET / OGD Pilot Extract (Historical Demo)",
    isHistorical: true,
    isDemoData: true,
  },
];

let importedObservations: MandiPriceObservation[] = [];
const mandiCache = new Map<string, { data: MandiPricesResponse; cachedAtMs: number }>();
const MANDI_CACHE_TTL_MS = 30 * 60 * 1000;

export function clearMandiCache(): void {
  mandiCache.clear();
  importedObservations = [];
}

export function importMandiDataset(rows: MandiPriceObservation[]): void {
  importedObservations = rows.map((r) => ({
    ...r,
    cropId: normalizeCropId(r.cropId || r.commodity) ?? r.cropId,
    sourceStatus: "imported",
    isDemoData: false,
  }));
}

export function normalizeCropId(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (lower.includes("soy") || lower.includes("सोयाबीन")) return "soybean";
  if (lower.includes("onion") || lower.includes("kanda") || lower.includes("कांदा") || lower.includes("प्याज")) return "onion";
  if (lower.includes("rice") || lower.includes("paddy") || lower.includes("dhan") || lower.includes("भात") || lower.includes("धान")) return "rice";
  if (lower.includes("cotton") || lower.includes("kapas") || lower.includes("कापूस") || lower.includes("कपास")) return "cotton";
  if (lower.includes("grape") || lower.includes("draksha") || lower.includes("द्राक्ष") || lower.includes("अंगूर")) return "grapes";
  if (lower.includes("banana") || lower.includes("kela") || lower.includes("केळ") || lower.includes("केला")) return "banana";
  if (lower.includes("orange") || lower.includes("santra") || lower.includes("संत्र") || lower.includes("संतरा")) return "orange";
  if (lower.includes("pomegranate") || lower.includes("anar") || lower.includes("डाळिंब") || lower.includes("अनार")) return "pomegranate";
  if (lower.includes("strawberry") || lower.includes("स्ट्रॉबेरी")) return "strawberry";
  if (lower.includes("sugarcane") || lower.includes("ऊस") || lower.includes("गन्ना")) return "sugarcane";
  if (lower.includes("mango") || lower.includes("आंबा") || lower.includes("आम")) return "mango";
  if (lower.includes("chikoo") || lower.includes("chiku") || lower.includes("sapota") || lower.includes("चिकू") || lower.includes("सपोटा")) return "chikoo";
  if (lower.includes("pulse") || lower.includes("tur") || lower.includes("arhar") || lower.includes("gram") || lower.includes("harbhara") || lower.includes("हरभरा") || lower.includes("तूर") || lower.includes("डाळ") || lower.includes("moong") || lower.includes("urad")) return "pulses";
  return raw.trim().toLowerCase();
}

function toOgdCommodityParam(cropId: string): string | null {
  switch (cropId) {
    case "soybean":
      return "Soyabean";
    case "rice":
      return "Paddy(Dhan)(Common)";
    case "onion":
      return "Onion";
    case "cotton":
      return "Cotton";
    default:
      return null;
  }
}

function filterObservations(
  sourceRows: MandiPriceObservation[],
  filter?: { cropId?: string; market?: string; district?: string }
): MandiPriceObservation[] {
  const requestedCropId = normalizeCropId(filter?.cropId) ?? null;
  let rows = sourceRows;
  // Strictly match requested commodity — never substitute another crop's price!
  if (requestedCropId) {
    rows = rows.filter((r) => r.cropId === requestedCropId);
  }
  if (filter?.market) {
    const m = filter.market.toLowerCase();
    rows = rows.filter((r) => r.market.toLowerCase().includes(m));
  }
  if (filter?.district) {
    const d = filter.district.toLowerCase();
    // Never present another district's mandi quote as a local price.
    rows = rows.filter((r) => r.district.toLowerCase().includes(d));
  }
  return rows;
}

export function getMandiPrices(filter?: { cropId?: string; market?: string; district?: string }): MandiPricesResponse {
  const retrievedAt = new Date().toISOString();
  const isDemoMode = (process.env.APP_MODE ?? "demo") === "demo";
  const hasImported = importedObservations.length > 0;
  const requestedCropId = normalizeCropId(filter?.cropId) ?? null;

  if (!isDemoMode && !hasImported) {
    return {
      observations: [],
      requestedCropId,
      source: "AGMARKNET / OGD feed (not configured)",
      observedAt: null,
      validInterval: "Unavailable",
      retrievedAt,
      unit: "INR / quintal",
      freshness: "unavailable",
      isDemoData: false,
      note: "Authorised mandi price feed is unavailable right now. Enter your local market quote in Budget assumptions.",
      provenance: createProvenance({
        value: null,
        unit: "INR / quintal",
        sourceName: "AGMARKNET / data.gov.in",
        sourceReference: OGD_CATALOG_URL,
        observedAt: null,
        retrievedAt,
        datasetVersion: `OGD Resource ${OGD_RESOURCE_ID}`,
        geographicCoverage: filter?.district ?? "Maharashtra",
        classification: "unavailable",
        uncertainty: "No live OGD API key or imported dataset configured.",
        freshness: "unavailable",
      }),
    };
  }

  const baseRows = hasImported ? importedObservations : SAMPLE_MANDI_OBSERVATIONS;
  const rows = filterObservations(baseRows, filter);

  if (rows.length === 0) {
    return {
      observations: [],
      requestedCropId,
      source: hasImported ? "AGMARKNET Imported Government Dataset" : "AGMARKNET / OGD Pilot Extract",
      observedAt: null,
      validInterval: "No matching commodity record",
      retrievedAt,
      unit: "INR / quintal",
      freshness: "unavailable",
      isDemoData: !hasImported && isDemoMode,
      note: requestedCropId
        ? `No current mandi record found for ${requestedCropId}${filter?.district ? ` in ${filter.district}` : ""}. Enter your expected local price in Budget assumptions.`
        : filter?.district
          ? `No matching mandi price records available in ${filter.district}. Enter your expected local price in Budget assumptions.`
          : "No matching mandi price records available.",
      provenance: createProvenance({
        value: null,
        unit: "INR / quintal",
        sourceName: hasImported ? "AGMARKNET Imported Dataset" : "AGMARKNET Pilot Extract",
        sourceReference: OGD_CATALOG_URL,
        observedAt: null,
        retrievedAt,
        datasetVersion: `OGD Resource ${OGD_RESOURCE_ID}`,
        geographicCoverage: filter?.district ?? "Maharashtra",
        classification: "unavailable",
        uncertainty: "No matching commodity observation found.",
        freshness: "unavailable",
      }),
    };
  }

  const latestArrival = rows.map((r) => r.arrivalDate).sort().at(-1) ?? null;
  const modalRupees = Math.round(rows[0].modalPricePaise / 100);

  return {
    observations: rows,
    requestedCropId,
    source: hasImported ? "AGMARKNET Imported Government Dataset" : "AGMARKNET / OGD Pilot Extract (Historical)",
    observedAt: latestArrival,
    validInterval: latestArrival ? `Arrival date ${latestArrival} (historical)` : "Dated historical import",
    retrievedAt,
    unit: "INR / quintal",
    freshness: hasImported ? "imported" : "historical",
    isDemoData: !hasImported && isDemoMode,
    note: "Wholesale mandi observation shown for reference only, not a guaranteed farmer sale price.",
    provenance: createProvenance({
      value: modalRupees,
      unit: "INR / quintal",
      sourceName: rows[0].sourceName,
      sourceReference: OGD_CATALOG_URL,
      observedAt: latestArrival,
      retrievedAt,
      datasetVersion: `OGD Resource ${OGD_RESOURCE_ID}`,
      geographicCoverage: `${rows[0].market}, ${rows[0].district}`,
      classification: hasImported ? "cached_provider" : "historical_demo",
      uncertainty: "Wholesale APMC modal price; actual farmgate realization varies by grade and transport.",
      freshness: hasImported ? "imported" : "historical",
    }),
  };
}

/**
 * Async live AGMARKNET / data.gov.in provider with timeout, bounded retry, caching, and honest fallback.
 */
export async function fetchMandiPrices(filter?: {
  cropId?: string;
  market?: string;
  district?: string;
  state?: string;
  forceRefresh?: boolean;
}): Promise<MandiPricesResponse> {
  const requestedCropId = normalizeCropId(filter?.cropId) ?? null;
  const cacheKey = `${requestedCropId ?? "all"}:${filter?.district ?? ""}:${filter?.market ?? ""}`;
  const cached = mandiCache.get(cacheKey);
  if (!filter?.forceRefresh && cached && Date.now() - cached.cachedAtMs < MANDI_CACHE_TTL_MS) {
    return {
      ...cached.data,
      freshness: "cached",
      provenance: {
        ...cached.data.provenance,
        classification: "cached_provider",
        freshness: "cached",
      },
    };
  }

  const apiKey = process.env.OGD_API_KEY?.trim();
  const enableLive = process.env.ENABLE_LIVE_MANDI === "true" && Boolean(apiKey);

  if (enableLive && apiKey) {
    const params = new URLSearchParams({
      "api-key": apiKey,
      format: "json",
      limit: "20",
      "filters[state]": filter?.state ?? "Maharashtra",
    });
    if (filter?.district) params.set("filters[district]", filter.district);
    if (requestedCropId) {
      const ogdCommodity = toOgdCommodityParam(requestedCropId);
      if (ogdCommodity) params.set("filters[commodity]", ogdCommodity);
    }

    const url = `https://api.data.gov.in/resource/${OGD_RESOURCE_ID}?${params.toString()}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        const res = await fetch(url, { signal: controller.signal });
        clearTimeout(timeout);

        if (res.ok) {
          const json = (await res.json()) as {
            records?: Array<{
              state?: string;
              district?: string;
              market?: string;
              commodity?: string;
              variety?: string;
              grade?: string;
              arrival_date?: string;
              min_price?: string | number;
              max_price?: string | number;
              modal_price?: string | number;
            }>;
          };

          const rawRecords = json.records ?? [];
          const parsed: MandiPriceObservation[] = rawRecords
            .map<MandiPriceObservation | null>((r, idx) => {
              const cropId = normalizeCropId(r.commodity) ?? "";
              const minR = Number(r.min_price);
              const modalR = Number(r.modal_price);
              const maxR = Number(r.max_price);
              if (!cropId || !Number.isFinite(modalR) || modalR <= 0) return null;
              return {
                id: `ogd_${cropId}_${idx}`,
                state: r.state ?? "Maharashtra",
                market: String(r.market ?? "APMC Market"),
                district: String(r.district ?? filter?.district ?? "Maharashtra"),
                commodity: String(r.commodity ?? cropId),
                cropId,
                variety: String(r.variety ?? "FAQ"),
                grade: String(r.grade ?? "FAQ"),
                arrivalDate: String(r.arrival_date ?? new Date().toISOString().slice(0, 10)),
                minPricePaise: Math.round((Number.isFinite(minR) ? minR : modalR) * 100),
                modalPricePaise: Math.round(modalR * 100),
                maxPricePaise: Math.round((Number.isFinite(maxR) ? maxR : modalR) * 100),
                unit: "quintal" as const,
                sourceStatus: "live" as const,
                sourceName: "AGMARKNET / data.gov.in",
                isHistorical: false,
                isDemoData: false,
              };
            })
            .filter((x): x is MandiPriceObservation => x !== null);

          const filtered = filterObservations(parsed, filter);
          if (filtered.length > 0) {
            const retrievedAt = new Date().toISOString();
            const latestArrival = filtered.map((r) => r.arrivalDate).sort().at(-1) ?? null;
            const out: MandiPricesResponse = {
              observations: filtered,
              requestedCropId,
              source: "AGMARKNET / data.gov.in (Live)",
              observedAt: latestArrival,
              validInterval: latestArrival ? `Arrival date ${latestArrival}` : "Latest AGMARKNET report",
              retrievedAt,
              unit: "INR / quintal",
              freshness: "live",
              isDemoData: false,
              note: "Wholesale mandi price from data.gov.in for reference only, not a guaranteed farmer sale price.",
              provenance: createProvenance({
                value: Math.round(filtered[0].modalPricePaise / 100),
                unit: "INR / quintal",
                sourceName: "AGMARKNET / data.gov.in",
                sourceReference: OGD_CATALOG_URL,
                observedAt: latestArrival,
                retrievedAt,
                datasetVersion: `OGD Resource ${OGD_RESOURCE_ID}`,
                geographicCoverage: `${filtered[0].market}, ${filtered[0].district}`,
                classification: "live_provider",
                uncertainty: "Wholesale APMC modal price; farmgate prices depend on quality and transport.",
                freshness: "live",
              }),
            };
            mandiCache.set(cacheKey, { data: out, cachedAtMs: Date.now() });
            return out;
          }
        }
      } catch {
        // Bounded retry on transient error, then fall back cleanly
      }
    }
  }

  return getMandiPrices(filter);
}
