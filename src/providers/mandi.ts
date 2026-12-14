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
  sourceStatus: "live" | "imported" | "sample";
  sourceName: string;
  isHistorical: boolean;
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
    sourceName: "AGMARKNET / OGD Pilot Extract",
    isHistorical: false,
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
    sourceName: "AGMARKNET / OGD Pilot Extract",
    isHistorical: false,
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
    sourceName: "AGMARKNET / OGD Pilot Extract",
    isHistorical: false,
  },
];

export function getMandiPrices(filter?: { cropId?: string; market?: string }): {
  observations: MandiPriceObservation[];
  note: string;
} {
  let rows = SAMPLE_MANDI_OBSERVATIONS;
  if (filter?.cropId) {
    rows = rows.filter((r) => r.cropId === filter.cropId);
  }
  if (filter?.market) {
    const m = filter.market.toLowerCase();
    rows = rows.filter((r) => r.market.toLowerCase().includes(m));
  }
  return {
    observations: rows,
    note: "Mandi modal prices describe a past arrival period, not a guaranteed harvest sale price.",
  };
}
