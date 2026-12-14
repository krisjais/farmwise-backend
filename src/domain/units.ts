export const ACRE_TO_HA = 0.40468564224;
export const QUINTAL_TO_KG = 100;
export const PILOT_TIMEZONE = "Asia/Kolkata";

export function acresToHectares(acres: number): number {
  if (!Number.isFinite(acres) || acres <= 0) {
    throw new Error("Area in acres must be positive");
  }
  return Number((acres * ACRE_TO_HA).toFixed(4));
}

export function hectaresToAcres(ha: number): number {
  if (!Number.isFinite(ha) || ha <= 0) {
    throw new Error("Area in hectares must be positive");
  }
  return Number((ha / ACRE_TO_HA).toFixed(4));
}

export function normalizeArea(area: number, unit: "acre" | "ha"): { acres: number; hectares: number } {
  if (!Number.isFinite(area) || area <= 0) {
    throw new Error("Field area must be greater than zero");
  }
  if (unit === "acre") {
    return { acres: Number(area.toFixed(4)), hectares: acresToHectares(area) };
  }
  return { acres: hectaresToAcres(area), hectares: Number(area.toFixed(4)) };
}

export function rupeesToPaise(rupees: number): number {
  if (!Number.isFinite(rupees)) {
    throw new Error("Amount must be finite");
  }
  return Math.round(rupees * 100);
}

export function paiseToRupees(paise: number): number {
  return paise / 100;
}

export function formatINR(paise: number, options?: { showDecimals?: boolean }): string {
  const rupees = paise / 100;
  const abs = Math.abs(rupees);
  const showDecimals = options?.showDecimals ?? (paise % 100 !== 0);
  const formatted = new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: showDecimals ? 2 : 0,
  }).format(abs);
  return rupees < 0 ? `-₹${formatted}` : `₹${formatted}`;
}

export function enumerateLocalDates(startDate: string, endDate: string): string[] {
  // Half-open [startDate, endDate) in YYYY-MM-DD
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
    throw new Error("Invalid half-open date range [startDate, endDate)");
  }
  const dates: string[] = [];
  const cur = new Date(start);
  while (cur < end) {
    dates.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return dates;
}

export function isValidMaharashtraCoord(lat: number, lon: number): boolean {
  // Maharashtra approximate bounding box: lat 15.6 to 22.1, lon 72.6 to 80.9
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= 15.5 && lat <= 22.2 && lon >= 72.5 && lon <= 81.0;
}
