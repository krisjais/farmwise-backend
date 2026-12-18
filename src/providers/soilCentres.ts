import { readCoordinates, straightLineKm, type Coordinates } from "../domain/transport.js";
import type { LocaleCode } from "../domain/index.js";

export interface SoilTestingCentre {
  id: string;
  institutionType: "kvk" | "government_lab";
  name: Record<LocaleCode, string>;
  address: string;
  taluka: string;
  district: string;
  state: string;
  coordinates: Coordinates;
  services: string[];
  officialPortalUrl: string;
  directionsUrl: string;
  distanceKm: number | null;
  distanceKind: "straight_line_km" | null;
  hoursNote: string;
  feeNote: string;
  verificationNote: string;
}

const MAHARASHTRA_PUBLIC_SOIL_CENTRES: Omit<SoilTestingCentre, "distanceKm" | "distanceKind" | "directionsUrl">[] = [
  {
    id: "lab_csn_district",
    institutionType: "government_lab",
    name: {
      "en-IN": "District Soil Survey & Soil Testing Laboratory, Chhatrapati Sambhajinagar",
      "hi-IN": "जिला मृदा सर्वेक्षण एवं मिट्टी परीक्षण प्रयोगशाला, छत्रपति संभाजीनगर",
      "mr-IN": "जिल्हा मृद सर्वेक्षण व माती तपासणी प्रयोगशाळा, छत्रपती संभाजीनगर",
    },
    address: "Agriculture Department Complex, Kranti Chowk / Station Road Area, Chhatrapati Sambhajinagar, Maharashtra",
    taluka: "Aurangabad",
    district: "Chhatrapati Sambhajinagar",
    state: "Maharashtra",
    coordinates: [75.331, 19.876],
    services: [
      "Soil Health Card (SHC) 12-parameter analysis (pH, EC, OC, N, P, K, S, Zn, Fe, Cu, Mn, B)",
      "Irrigation water suitability check (bring separate clean water bottle if requested)",
    ],
    officialPortalUrl: "https://soilhealth.dac.gov.in/",
    hoursNote: "Government office hours (typically Monday–Friday, excluding public holidays); confirm locally before travelling.",
    feeNote: "Subsidised government Soil Health Card rates may apply; confirm exact fee at the counter.",
    verificationNote: "Public Department of Agriculture reference entry; verify phone/counter timings locally.",
  },
  {
    id: "kvk_aurangabad_paithan",
    institutionType: "kvk",
    name: {
      "en-IN": "Krishi Vigyan Kendra (KVK), Chhatrapati Sambhajinagar (VNMKV Affiliated)",
      "hi-IN": "कृषि विज्ञान केंद्र (KVK), छत्रपति संभाजीनगर (VNMKV संबद्ध)",
      "mr-IN": "कृषी विज्ञान केंद्र (KVK), छत्रपती संभाजीनगर (VNMKV संलग्न)",
    },
    address: "Paithan Road Agricultural Campus, Chhatrapati Sambhajinagar, Maharashtra",
    taluka: "Aurangabad",
    district: "Chhatrapati Sambhajinagar",
    state: "Maharashtra",
    coordinates: [75.318, 19.835],
    services: [
      "Soil sample collection guidance & Soil Health Card interpretation",
      "ICAR / VNMKV crop advisory & fertilizer recommendation guidance",
    ],
    officialPortalUrl: "https://kvk.icar.gov.in/",
    hoursNote: "Confirm agronomist availability & sample drop-off window before visiting.",
    feeNote: "Contact KVK desk for current soil testing charges.",
    verificationNote: "ICAR / VNMKV public KVK reference entry; no fabricated fees or private lab claims.",
  },
  {
    id: "kvk_jalna_badnapur",
    institutionType: "kvk",
    name: {
      "en-IN": "Agricultural Research Station & KVK, Badnapur (Jalna / VNMKV)",
      "hi-IN": "कृषि अनुसंधान केंद्र एवं KVK, बदनापुर (जालना / VNMKV)",
      "mr-IN": "कृषी संशोधन केंद्र व KVK, बदनापूर (जालना / VNMKV)",
    },
    address: "Badnapur Agricultural Campus, Jalna Road, Maharashtra",
    taluka: "Badnapur",
    district: "Jalna",
    state: "Maharashtra",
    coordinates: [75.724, 19.867],
    services: [
      "Regional Kharif/Rabi pulse & soybean soil guidance",
      "Soil Health Card sample guidance and crop clinic",
    ],
    officialPortalUrl: "https://soilhealth.dac.gov.in/",
    hoursNote: "Confirm working hours with campus desk before visiting.",
    feeNote: "Verify applicable testing fee directly at campus.",
    verificationNote: "Public agricultural university campus reference entry.",
  },
];

export const SOIL_SAMPLING_GUIDE: Record<LocaleCode, string[]> = {
  "en-IN": [
    "Clear surface grass/trash from 5–6 spots in a zig-zag across one uniform field.",
    "Dig a V-shaped pit 15 cm deep at each spot and collect a thin vertical slice.",
    "Mix all slices cleanly on a cloth/sheet, dry in shade, and pack ~500 g in a labelled bag with your field name.",
    "Submit at the District Soil Lab or KVK, then upload your Soil Health Card photo/PDF in FarmWise.",
  ],
  "hi-IN": [
    "एक जैसे खेत में ज़िग-ज़ैग तरीके से 5–6 जगहों से ऊपर की घास-कूड़ा हटाएं।",
    "हर जगह 15 सेमी (लगभग 6 इंच) गहरा V आकार का गड्ढा खोदकर एक पतली परत निकालें।",
    "सारी मिट्टी को साफ कपड़े पर मिलाकर छाया में सुखाएं और लगभग 500 ग्राम साफ थैली में खेत के नाम के साथ भरें।",
    "जिला प्रयोगशाला या KVK में जमा करें और रिपोर्ट मिलने पर FarmWise में अपलोड करें।",
  ],
  "mr-IN": [
    "एकाच प्रकारच्या शेतात झिग-झॅग पद्धतीने ५–६ ठिकाणचा वरचा कचरा बाजूला करा.",
    "प्रत्येक ठिकाणी १५ सेमी (अंदाजे ६ इंच) खोल V आकाराचा खड्डा करून कडेची पातळ माती घ्या.",
    "सर्व माती स्वच्छ कापडावर एकत्र करून सावलीत वाळवा आणि शेताच्या नावासह अंदाजे ५०० ग्रॅम पिशवीत भरा.",
    "जिल्हा माती तपासणी केंद्र किंवा KVK मध्ये जमा करा आणि अहवाल मिळाल्यावर FarmWise मध्ये अपलोड करा.",
  ],
};

export function findNearbySoilCentres(fieldPoint: unknown): {
  centres: SoilTestingCentre[];
  hasSavedPin: boolean;
  officialShcPortal: string;
} {
  const origin = readCoordinates(fieldPoint);
  const centres = MAHARASHTRA_PUBLIC_SOIL_CENTRES.map((centre) => {
    const rawKm = origin ? straightLineKm(origin, centre.coordinates) : null;
    const distanceKm = rawKm !== null ? Math.round(rawKm * 10) / 10 : null;
    return {
      ...centre,
      distanceKm,
      distanceKind: distanceKm !== null ? ("straight_line_km" as const) : null,
      directionsUrl: `https://www.google.com/maps/dir/?api=1&destination=${centre.coordinates[1]},${centre.coordinates[0]}`,
    };
  }).sort((a, b) => {
    if (a.distanceKm === null && b.distanceKm === null) return 0;
    if (a.distanceKm === null) return 1;
    if (b.distanceKm === null) return -1;
    return a.distanceKm - b.distanceKm;
  });

  return {
    centres,
    hasSavedPin: Boolean(origin),
    officialShcPortal: "https://soilhealth.dac.gov.in/",
  };
}
