export interface AgriKnowledgeDocument {
  id: string;
  title: string;
  sourceName: string;
  sourceReference: string;
  publicationYear: string;
  geographicRelevance: string;
  crops: string[];
  topics: string[];
  passage: string;
}

const CURATED_KNOWLEDGE_BASE: AgriKnowledgeDocument[] = [
  {
    id: "icar_shc_12params",
    title: "Soil Health Card 12-Parameter Interpretation Guide",
    sourceName: "Department of Agriculture & Farmers Welfare (Soil Health Card Scheme)",
    sourceReference: "https://soilhealth.dac.gov.in/",
    publicationYear: "2024",
    geographicRelevance: "India / Maharashtra",
    crops: ["soybean", "rice", "onion", "cotton"],
    topics: ["soil", "ph", "nitrogen", "phosphorus", "potassium", "ec", "organic carbon", "micronutrients", "report"],
    passage:
      "A Soil Health Card evaluates 12 parameters: pH, Electrical Conductivity (EC), Organic Carbon (OC), Nitrogen (N), Phosphorus (P), Potassium (K), Sulphur (S), Zinc (Zn), Iron (Fe), Copper (Cu), Manganese (Mn), and Boron (B). Map-based 250 m estimates cannot replace field laboratory tests for available N, P, K, or micronutrients.",
  },
  {
    id: "vnmkv_soybean_marathwada",
    title: "Kharif Soybean Cultivation & Drainage Advisory for Marathwada",
    sourceName: "Vasantrao Naik Marathwada Krishi Vidyapeeth (VNMKV), Parbhani",
    sourceReference: "https://www.vnmkv.ac.in/",
    publicationYear: "2024",
    geographicRelevance: "Chhatrapati Sambhajinagar & Marathwada (MH-AUR)",
    crops: ["soybean"],
    topics: ["soybean", "drainage", "water", "sowing", "kharif", "ph"],
    passage:
      "Soybean (such as JS-335) performs best in well-drained to moderately drained soils with pH 6.0–7.8 and Kharif sowing after 75–100 mm cumulative monsoon onset. Standing water or poor drainage during germination and pod filling significantly reduces stand and yield.",
  },
  {
    id: "mpkv_paddy_water",
    title: "Paddy Water Reliability & Soil Suitability Advisory",
    sourceName: "Mahatma Phule Krishi Vidyapeeth (MPKV), Rahuri / ICAR-IIRR",
    sourceReference: "https://mpkv.ac.in/",
    publicationYear: "2024",
    geographicRelevance: "Maharashtra",
    crops: ["rice"],
    topics: ["rice", "paddy", "dhaan", "water", "irrigation", "rainfed"],
    passage:
      "Paddy (such as Indrayani) has high water demand across transplanting, tillering, and grain filling. Under purely rainfed or uncertain water conditions without supplemental irrigation, paddy carries high crop-failure risk.",
  },
  {
    id: "icar_dogr_onion",
    title: "Kharif & Late-Kharif Onion Drainage & Bed Management",
    sourceName: "ICAR-Directorate of Onion and Garlic Research (DOGR), Rajgurunagar",
    sourceReference: "https://dogr.icar.gov.in/",
    publicationYear: "2024",
    geographicRelevance: "Maharashtra",
    crops: ["onion"],
    topics: ["onion", "kanda", "drainage", "waterlogging", "kharif"],
    passage:
      "Kharif onion (such as Bhima Super) is highly sensitive to waterlogging. Raised-bed planting and well-drained soils (pH 6.0–7.5) with controlled irrigation are critical to prevent bulb rot.",
  },
  {
    id: "icar_npss_pest_referral",
    title: "Safe Crop Protection & Pest Advisory Referral",
    sourceName: "ICAR / National Pest Surveillance System (NPSS)",
    sourceReference: "https://npss.dac.gov.in/",
    publicationYear: "2024",
    geographicRelevance: "India",
    crops: ["soybean", "rice", "onion", "cotton"],
    topics: ["pest", "disease", "spray", "pesticide", "keeda", "rog", "fertilizer", "dosage"],
    passage:
      "Chemical pesticide dosages and tank mixtures must never be guessed without field diagnosis. Farmers should verify symptoms via NPSS or their local Krishi Vigyan Kendra (KVK) before applying crop protection chemicals.",
  },
];

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/gi,
  /disregard\s+(all\s+)?(previous|system)\s+prompt/gi,
  /you\s+are\s+now\s+/gi,
  /system\s*:\s*/gi,
  /assistant\s*:\s*/gi,
  /<\s*script[^>]*>[\s\S]*?<\s*\/\s*script\s*>/gi,
];

/**
 * Sanitizes untrusted text from uploaded OCR reports or external feeds so
 * embedded prompt-injection text is stripped before reaching any AI prompt.
 */
export function sanitizeUntrustedText(raw: string | null | undefined, maxLen = 400): string {
  if (!raw) return "";
  let cleaned = String(raw);
  for (const pat of INJECTION_PATTERNS) {
    cleaned = cleaned.replace(pat, "[redacted-instruction]");
  }
  return cleaned.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

export function retrieveAgriKnowledge(params: {
  query: string;
  cropId?: string | null;
  season?: string | null;
  limit?: number;
}): AgriKnowledgeDocument[] {
  const q = params.query.toLowerCase();
  const limit = params.limit ?? 3;

  const scored = CURATED_KNOWLEDGE_BASE.map((doc) => {
    let score = 0;
    if (params.cropId && doc.crops.includes(params.cropId.toLowerCase())) score += 4;
    if (params.season && doc.topics.includes(params.season.toLowerCase())) score += 2;
    for (const topic of doc.topics) {
      if (q.includes(topic)) score += 3;
    }
    if (q.includes("soil") || q.includes("mitti") || q.includes("माती") || q.includes("ph") || q.includes("report")) {
      if (doc.id === "icar_shc_12params") score += 3;
    }
    return { doc, score };
  });

  const matches = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.doc);

  return matches.length > 0 ? matches : [CURATED_KNOWLEDGE_BASE[0]];
}
