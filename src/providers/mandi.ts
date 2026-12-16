export interface MandiPriceObservation {
  id: string;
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
  source: string;
  observedAt: string | null;
  validInterval: string;
  retrievedAt: string;
  unit: "INR / quintal";
  freshness: "live" | "imported" | "sample" | "unavailable";
  isDemoData: boolean;
  note: string;
}

const SAMPLE_MANDI_OBSERVATIONS: MandiPriceObservation[] = [
  {
    id: "mandi_rice_aur_1",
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
    sourceName: "AGMARKNET / OGD Pilot Extract (Demo)",
    isHistorical: true,
    isDemoData: true,
  },
  {
    id: "mandi_onion_las_1",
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
    sourceName: "AGMARKNET / OGD Pilot Extract (Demo)",
    isHistorical: true,
    isDemoData: true,
  },
  {
    id: "mandi_soy_aur_1",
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
    sourceName: "AGMARKNET / OGD Pilot Extract (Demo)",
    isHistorical: true,
    isDemoData: true,
  },
];

export function getMandiPrices(filter?: { cropId?: string; market?: string; district?: string }): MandiPricesResponse {
  const retrievedAt = new Date().toISOString();
  const isDemoMode = (process.env.APP_MODE ?? "demo") === "demo";
  const hasLiveFeed = process.env.ENABLE_LIVE_MANDI === "true" && Boolean(process.env.OGD_API_KEY);

  if (!isDemoMode && !hasLiveFeed) {
    return {
      observations: [],
      source: "AGMARKNET / OGD feed (not configured)",
      observedAt: null,
      validInterval: "Unavailable",
      retrievedAt,
      unit: "INR / quintal",
      freshness: "unavailable",
      isDemoData: false,
      note: "Authorised mandi price feed is unavailable right now. Enter your local market quote in Budget assumptions.",
    };
  }

  let rows = SAMPLE_MANDI_OBSERVATIONS;
  if (filter?.cropId) {
    rows = rows.filter((r) => r.cropId === filter.cropId);
  }
  if (filter?.market) {
    const m = filter.market.toLowerCase();
    rows = rows.filter((r) => r.market.toLowerCase().includes(m));
  }
  if (filter?.district) {
    const d = filter.district.toLowerCase();
    const districtMatches = rows.filter((r) => r.district.toLowerCase().includes(d));
    if (districtMatches.length > 0) rows = districtMatches;
  }

  const latestArrival = rows.map((r) => r.arrivalDate).sort().at(-1) ?? null;

  return {
    observations: rows,
    source: "AGMARKNET / OGD Pilot Extract",
    observedAt: latestArrival,
    validInterval: latestArrival ? `Arrival date ${latestArrival}` : "Dated historical import",
    retrievedAt,
    unit: "INR / quintal",
    freshness: "sample",
    isDemoData: isDemoMode,
    note: "Mandi modal prices describe a dated past arrival period, not a guaranteed harvest sale price.",
  };
}
