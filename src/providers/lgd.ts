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
  recordType?: "village" | "local_body";
  source?: string;
}

export const LOCATION_DIRECTORY_RELEASE_DATE = "2026-12-15";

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
    villageCode: "549458",
    nameEn: "Bidkin",
    nameHi: "बिडकीन",
    nameMr: "बिडकीन",
    talukaCode: "4141",
    talukaNameEn: "Paithan",
    districtCode: "MH-AUR",
    districtNameEn: "Chhatrapati Sambhajinagar",
    stateNameEn: "Maharashtra",
    centroid: { lat: 19.7045, lon: 75.3006 },
    lgdReleaseDate: "2026-12-15",
    recordType: "village",
    source: "Maha LGD village 549458; coordinates Open-Meteo/OSM",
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
  // Reference locations for the 15-location E2E set. Codes are from the official
  // Maharashtra LGD web service (Maha LGD, 2026-12-15); coordinates are from
  // Open-Meteo geocoding / OpenStreetMap and rounded to 4 decimals.
  {
    villageCode: "551405",
    nameEn: "Lasalgaon",
    nameHi: "लासलगांव",
    nameMr: "लासलगांव",
    talukaCode: "4155",
    talukaNameEn: "Niphad",
    districtCode: "MH-NSK",
    districtNameEn: "Nashik",
    stateNameEn: "Maharashtra",
    centroid: { lat: 20.1427, lon: 74.2378 },
    lgdReleaseDate: "2026-12-15",
    recordType: "village",
    source: "Maha LGD village 551405; coordinates OpenStreetMap",
  },
  {
    villageCode: "551368",
    nameEn: "Niphad",
    nameHi: "निफाड",
    nameMr: "निफाड",
    talukaCode: "4155",
    talukaNameEn: "Niphad",
    districtCode: "MH-NSK",
    districtNameEn: "Nashik",
    stateNameEn: "Maharashtra",
    centroid: { lat: 20.0794, lon: 74.1093 },
    lgdReleaseDate: "2026-12-15",
    recordType: "village",
    source: "Maha LGD village 551368; coordinates Open-Meteo",
  },
  {
    villageCode: "251530",
    nameEn: "Pune",
    nameHi: "पुणे",
    nameMr: "पुणे",
    talukaCode: "4194",
    talukaNameEn: "Pune City",
    districtCode: "MH-PUN",
    districtNameEn: "Pune",
    stateNameEn: "Maharashtra",
    centroid: { lat: 18.5196, lon: 73.8554 },
    lgdReleaseDate: "2026-12-15",
    recordType: "local_body",
    source: "Maha LGD local body Pune (M Corp.) 251530; coordinates Open-Meteo",
  },
  {
    villageCode: "251287",
    nameEn: "Raver",
    nameHi: "रावेर",
    nameMr: "रावेर",
    talukaCode: "3962",
    talukaNameEn: "Raver",
    districtCode: "MH-JLG",
    districtNameEn: "Jalgaon",
    stateNameEn: "Maharashtra",
    centroid: { lat: 21.2476, lon: 76.0351 },
    lgdReleaseDate: "2026-12-15",
    recordType: "local_body",
    source: "Maha LGD local body Raver (M Cl) 251287; coordinates Open-Meteo",
  },
  {
    villageCode: "251341",
    nameEn: "Katol",
    nameHi: "काटोल",
    nameMr: "काटोल",
    talukaCode: "4024",
    talukaNameEn: "Katol",
    districtCode: "MH-NGP",
    districtNameEn: "Nagpur",
    stateNameEn: "Maharashtra",
    centroid: { lat: 21.2739, lon: 78.5858 },
    lgdReleaseDate: "2026-12-15",
    recordType: "local_body",
    source: "Maha LGD local body Katol (M Cl) 251341; coordinates Open-Meteo",
  },
  {
    villageCode: "944187",
    nameEn: "Sangola",
    nameHi: "सांगोला",
    nameMr: "सांगोला",
    talukaCode: "4251",
    talukaNameEn: "Sangole",
    districtCode: "MH-SOL",
    districtNameEn: "Solapur",
    stateNameEn: "Maharashtra",
    centroid: { lat: 17.4395, lon: 75.1938 },
    lgdReleaseDate: "2026-12-15",
    recordType: "village",
    source: "Maha LGD village 944187; coordinates Open-Meteo",
  },
  {
    villageCode: "251584",
    nameEn: "Mahabaleshwar",
    nameHi: "महाबळेश्वर",
    nameMr: "महाबळेश्वर",
    talukaCode: "4255",
    talukaNameEn: "Mahabaleshwar",
    districtCode: "MH-SAT",
    districtNameEn: "Satara",
    stateNameEn: "Maharashtra",
    centroid: { lat: 17.9232, lon: 73.6586 },
    lgdReleaseDate: "2026-12-15",
    recordType: "local_body",
    source: "Maha LGD local body Mahabaleshwar (M Cl) 251584; coordinates Open-Meteo",
  },
  {
    villageCode: "567330",
    nameEn: "Shirol",
    nameHi: "शिरोळ",
    nameMr: "शिरोळ",
    talukaCode: "4286",
    talukaNameEn: "Shirol",
    districtCode: "MH-KOL",
    districtNameEn: "Kolhapur",
    stateNameEn: "Maharashtra",
    centroid: { lat: 16.7353, lon: 74.6025 },
    lgdReleaseDate: "2026-12-15",
    recordType: "village",
    source: "Maha LGD village 567330; coordinates Open-Meteo",
  },
  {
    villageCode: "251605",
    nameEn: "Ratnagiri",
    nameHi: "रत्नागिरी",
    nameMr: "रत्नागिरी",
    talukaCode: "4271",
    talukaNameEn: "Ratnagiri",
    districtCode: "MH-RAT",
    districtNameEn: "Ratnagiri",
    stateNameEn: "Maharashtra",
    centroid: { lat: 16.9915, lon: 73.3102 },
    lgdReleaseDate: "2026-12-15",
    recordType: "local_body",
    source: "Maha LGD local body Ratnagiri (M Cl) 251605; coordinates Open-Meteo",
  },
  {
    villageCode: "251371",
    nameEn: "Gondia",
    nameHi: "गोंदिया",
    nameMr: "गोंदिया",
    talukaCode: "4046",
    talukaNameEn: "Gondiya",
    districtCode: "MH-GON",
    districtNameEn: "Gondia",
    stateNameEn: "Maharashtra",
    centroid: { lat: 21.4603, lon: 80.1921 },
    lgdReleaseDate: "2026-12-15",
    recordType: "local_body",
    source: "Maha LGD local body Gondiya (M Cl) 251371; coordinates Open-Meteo",
  },
  {
    villageCode: "251386",
    nameEn: "Yavatmal",
    nameHi: "यवतमाळ",
    nameMr: "यवतमाळ",
    talukaCode: "4082",
    talukaNameEn: "Yavatmal",
    districtCode: "MH-YAV",
    districtNameEn: "Yavatmal",
    stateNameEn: "Maharashtra",
    centroid: { lat: 20.3932, lon: 78.1320 },
    lgdReleaseDate: "2026-12-15",
    recordType: "local_body",
    source: "Maha LGD local body Yavatmal (M Cl) 251386; coordinates Open-Meteo",
  },
  {
    villageCode: "251561",
    nameEn: "Latur",
    nameHi: "लातूर",
    nameMr: "लातूर",
    talukaCode: "4226",
    talukaNameEn: "Latur",
    districtCode: "MH-LAT",
    districtNameEn: "Latur",
    stateNameEn: "Maharashtra",
    centroid: { lat: 18.3972, lon: 76.5678 },
    lgdReleaseDate: "2026-12-15",
    recordType: "local_body",
    source: "Maha LGD local body Latur (M Corp.) 251561; coordinates Open-Meteo",
  },
  {
    villageCode: "551583",
    nameEn: "Gholwad",
    nameHi: "घोलवड",
    nameMr: "घोलवड",
    talukaCode: "4158",
    talukaNameEn: "Dahanu",
    districtCode: "MH-PAL",
    districtNameEn: "Palghar",
    stateNameEn: "Maharashtra",
    centroid: { lat: 20.0846, lon: 72.7284 },
    lgdReleaseDate: "2026-12-15",
    recordType: "village",
    source: "Maha LGD village 551583; coordinates OpenStreetMap (Gholvad)",
  },
  {
    villageCode: "251639",
    nameEn: "Sangli",
    nameHi: "सांगली",
    nameMr: "सांगली",
    talukaCode: "4302",
    talukaNameEn: "Miraj",
    districtCode: "MH-SAN",
    districtNameEn: "Sangli",
    stateNameEn: "Maharashtra",
    centroid: { lat: 16.8544, lon: 74.5642 },
    lgdReleaseDate: "2026-12-15",
    recordType: "local_body",
    source: "Maha LGD local body Sangli Miraj Kupwad (M Corp.) 251639; coordinates Open-Meteo",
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

// Saved pilot field records used these internal codes before official LGD codes were added.
export const LEGACY_VILLAGE_CODE_ALIASES: Record<string, string> = {
  "548301": "549458",
};

export function getVillageByCode(villageCode: string): VillageRecord | undefined {
  const canonical = LEGACY_VILLAGE_CODE_ALIASES[villageCode] ?? villageCode;
  return PILOT_VILLAGES.find((v) => v.villageCode === canonical);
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
