import { isValidMaharashtraCoord } from "../domain/index.js";

export interface VillageRecord {
  villageCode: string;
  nameEn: string;
  nameHi: string;
  nameMr: string;
  talukaCode: string;
  talukaNameEn: string;
  districtCode: string;
  districtNameEn: string;
  stateNameEn: string;
  centroid: { lat: number; lon: number };
  lgdReleaseDate: string;
}

export const PILOT_VILLAGES: VillageRecord[] = [
  {
    villageCode: "548101",
    nameEn: "Phulambri",
    nameHi: "फुलंब्री",
    nameMr: "फुलंब्री",
    talukaCode: "TL-PHU",
    talukaNameEn: "Phulambri",
    districtCode: "MH-AUR",
    districtNameEn: "Chhatrapati Sambhajinagar",
    stateNameEn: "Maharashtra",
    centroid: { lat: 19.95, lon: 75.30 },
    lgdReleaseDate: "2026-11-01",
  },
  {
    villageCode: "548102",
    nameEn: "Wadod Bazar",
    nameHi: "वडोद बाजार",
    nameMr: "वडोद बाजार",
    talukaCode: "TL-PHU",
    talukaNameEn: "Phulambri",
    districtCode: "MH-AUR",
    districtNameEn: "Chhatrapati Sambhajinagar",
    stateNameEn: "Maharashtra",
    centroid: { lat: 20.08, lon: 75.42 },
    lgdReleaseDate: "2026-11-01",
  },
  {
    villageCode: "548201",
    nameEn: "Pimpri Raja",
    nameHi: "पिंपरी राजा",
    nameMr: "पिंपरी राजा",
    talukaCode: "TL-AUR",
    talukaNameEn: "Aurangabad",
    districtCode: "MH-AUR",
    districtNameEn: "Chhatrapati Sambhajinagar",
    stateNameEn: "Maharashtra",
    centroid: { lat: 19.88, lon: 75.34 },
    lgdReleaseDate: "2026-11-01",
  },
  {
    villageCode: "548301",
    nameEn: "Pimpri Raja",
    nameHi: "पिंपरी राजा",
    nameMr: "पिंपरी राजा",
    talukaCode: "TL-PAI",
    talukaNameEn: "Paithan",
    districtCode: "MH-AUR",
    districtNameEn: "Chhatrapati Sambhajinagar",
    stateNameEn: "Maharashtra",
    centroid: { lat: 19.48, lon: 75.38 },
    lgdReleaseDate: "2026-11-01",
  },
  {
    villageCode: "548401",
    nameEn: "Lasur Station",
    nameHi: "लासुर स्टेशन",
    nameMr: "लासुर स्टेशन",
    talukaCode: "TL-GAN",
    talukaNameEn: "Gangapur",
    districtCode: "MH-AUR",
    districtNameEn: "Chhatrapati Sambhajinagar",
    stateNameEn: "Maharashtra",
    centroid: { lat: 19.93, lon: 74.98 },
    lgdReleaseDate: "2026-11-01",
  },
  {
    villageCode: "548501",
    nameEn: "Karmad",
    nameHi: "करमाड",
    nameMr: "करमाड",
    talukaCode: "TL-AUR",
    talukaNameEn: "Aurangabad",
    districtCode: "MH-AUR",
    districtNameEn: "Chhatrapati Sambhajinagar",
    stateNameEn: "Maharashtra",
    centroid: { lat: 19.87, lon: 75.53 },
    lgdReleaseDate: "2026-11-01",
  },
];

export function searchVillages(query?: string, talukaCode?: string): VillageRecord[] {
  let list = PILOT_VILLAGES;
  if (talukaCode) {
    list = list.filter((v) => v.talukaCode === talukaCode);
  }
  if (query && query.trim().length > 0) {
    const q = query.trim().toLowerCase();
    list = list.filter(
      (v) =>
        v.nameEn.toLowerCase().includes(q) ||
        v.talukaNameEn.toLowerCase().includes(q) ||
        v.districtNameEn.toLowerCase().includes(q) ||
        v.nameHi.includes(q) ||
        v.nameMr.includes(q) ||
        v.villageCode.includes(q)
    );
  }
  return list;
}

export function getVillageByCode(villageCode: string): VillageRecord | undefined {
  return PILOT_VILLAGES.find((v) => v.villageCode === villageCode);
}

export interface LocationResolutionResult {
  valid: boolean;
  reason?: string;
  candidates: Array<VillageRecord & { distanceKm: number }>;
  storedPoint?: { type: "Point"; coordinates: [number, number] };
  source: "local_lgd_directory";
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Number((R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(2));
}

export function resolveMaharashtraLocation(lat: number, lon: number): LocationResolutionResult {
  if (!isValidMaharashtraCoord(lat, lon)) {
    return {
      valid: false,
      reason: "OUT_OF_PILOT_REGION",
      candidates: [],
      source: "local_lgd_directory",
    };
  }

  const ranked = PILOT_VILLAGES.map((v) => ({
    ...v,
    distanceKm: haversineKm(lat, lon, v.centroid.lat, v.centroid.lon),
  }))
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, 3);

  return {
    valid: true,
    candidates: ranked,
    storedPoint: { type: "Point", coordinates: [lon, lat] }, // GeoJSON: [lon, lat]
    source: "local_lgd_directory",
  };
}
