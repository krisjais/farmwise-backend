export type CropDecisionStatus =
  | "OUT_OF_SCOPE"
  | "UNSUITABLE_UNDER_CURRENT_PLAN"
  | "NEEDS_INFO"
  | "CONDITIONAL"
  | "SUITABLE";

export type WaterReliability = "reliable" | "moderate" | "uncertain" | "rainfed_only" | "unknown";
export type DrainageQuality = "well_drained" | "moderate" | "poor" | "waterlogging_prone" | "unknown";
export type SeasonType = "kharif" | "rabi" | "summer";

export interface SoilEvidenceItem {
  id: string;
  property: "ph_water" | "organic_carbon" | "clay_pct" | "sand_pct" | "nitrogen" | "phosphorus" | "potassium";
  value: number | null;
  unit: string;
  depthCm: [number, number];
  sourceKind: "field_report" | "local_map" | "map_estimate" | "farmer_input" | "unknown";
  sourceName: string;
  observedAt: string;
  resolutionM?: number;
  uncertainty?: string | null;
  confirmedByFarmer: boolean;
}

export interface FieldProfileInput {
  id: string;
  districtCode: string;
  season: SeasonType;
  waterSource: string;
  waterReliability: WaterReliability;
  drainage: DrainageQuality;
  areaAcres: number;
  areaHectares: number;
  previousCrop?: string;
}

export interface CropRule {
  ruleKey: string;
  version: string;
  districtCode: string;
  cropId: string;
  cropName: { en: string; hi: string; mr: string };
  season: SeasonType;
  waterRequirement: "high" | "medium" | "low";
  allowedWaterReliability: WaterReliability[];
  disallowedWaterReliability: WaterReliability[];
  allowedDrainage: DrainageQuality[];
  disallowedDrainage: DrainageQuality[];
  phRange: { min: number; max: number };
  requiresWaterKnown: boolean;
  requiresDrainageKnown: boolean;
  requiresSoilPh: boolean;
  sourceAttribution: string;
  reviewedBy: string;
  validUntil: string;
  sowingWindow?: string;
  durationDays?: string;
  recommendedVariety?: string;
  careGuidance: {
    fertilizerNote: string;
    pestReferral: string;
  };
}

export interface CropEvaluationReason {
  code: string;
  severity: "blocker" | "missing" | "caution" | "pass";
  criterion: "scope" | "water" | "drainage" | "soil_ph" | "season";
  message: string;
  evidenceSource?: string;
}

export type ScientificSuitabilityLabel =
  | "Highly suitable"
  | "Suitable"
  | "Conditionally suitable"
  | "Unsuitable"
  | "Insufficient data";

export interface CropEvaluationResult {
  cropId: string;
  cropName: { en: string; hi: string; mr: string };
  ruleKey: string | null;
  ruleVersion: string | null;
  status: CropDecisionStatus;
  suitabilityLabel: ScientificSuitabilityLabel;
  dataConfidence: "high" | "medium" | "low";
  waterRequirement: "high" | "medium" | "low" | null;
  sowingWindow: string | null;
  durationDays: string | null;
  recommendedVariety: string | null;
  limitingFactor: string | null;
  reasons: CropEvaluationReason[];
  missingInputs: string[];
  nextQuestions: string[];
  evidenceSummary: {
    soilPh: SoilEvidenceItem | null;
    waterReliability: WaterReliability;
    drainage: DrainageQuality;
    season: SeasonType;
  };
  sourceAttribution: string | null;
  careGuidance: {
    fertilizerNote: string;
    pestReferral: string;
  } | null;
}

export function evaluateCropForField(
  field: FieldProfileInput,
  soilEvidence: SoilEvidenceItem[],
  rules: CropRule[],
  cropId: string
): CropEvaluationResult {
  // 1. Scope check: find approved rule for district, crop, and season
  const matchingRule = rules.find(
    (r) =>
      r.districtCode === field.districtCode &&
      r.cropId === cropId &&
      r.season === field.season
  );

  const phEvidence =
    soilEvidence.find((e) => e.property === "ph_water" && e.sourceKind === "field_report" && e.confirmedByFarmer) ??
    soilEvidence.find((e) => e.property === "ph_water" && e.sourceKind === "local_map") ??
    soilEvidence.find((e) => e.property === "ph_water" && e.sourceKind === "map_estimate") ??
    null;

  const baseEvidence = {
    soilPh: phEvidence,
    waterReliability: field.waterReliability,
    drainage: field.drainage,
    season: field.season,
  };

  if (!matchingRule) {
    const anyCropRule = rules.find((r) => r.cropId === cropId);
    return {
      cropId,
      cropName: anyCropRule?.cropName ?? { en: cropId, hi: cropId, mr: cropId },
      ruleKey: null,
      ruleVersion: null,
      status: "OUT_OF_SCOPE",
      suitabilityLabel: "Insufficient data",
      dataConfidence: "low",
      waterRequirement: null,
      sowingWindow: null,
      durationDays: null,
      recommendedVariety: null,
      limitingFactor: "No approved rule for this district and season",
      reasons: [
        {
          code: "NO_APPROVED_RULE",
          severity: "blocker",
          criterion: "scope",
          message: `No locally reviewed rule exists for ${cropId} in ${field.season} season for this district.`,
        },
      ],
      missingInputs: [],
      nextQuestions: ["Select a reviewed season or ask a local agricultural reviewer to publish a rule."],
      evidenceSummary: baseEvidence,
      sourceAttribution: null,
      careGuidance: null,
    };
  }

  const reasons: CropEvaluationReason[] = [];
  const missingInputs: string[] = [];
  const nextQuestions: string[] = [];
  let hasConfirmedConstraintViolation = false;
  let hasCaution = false;
  let limitingFactor: string | null = null;

  // 2. Check confirmed constraint violations first (Water, Drainage, Confirmed Soil Lab pH)
  if (field.waterReliability !== "unknown") {
    if (matchingRule.disallowedWaterReliability.includes(field.waterReliability)) {
      hasConfirmedConstraintViolation = true;
      limitingFactor = limitingFactor ?? `Water reliability (${field.waterReliability.replace("_", " ")})`;
      reasons.push({
        code: "WATER_INSUFFICIENT",
        severity: "blocker",
        criterion: "water",
        message: `${matchingRule.cropName.en} requires ${matchingRule.waterRequirement} water reliability; field is marked ${field.waterReliability.replace("_", " ")}.`,
        evidenceSource: "Farmer input",
      });
    } else if (!matchingRule.allowedWaterReliability.includes(field.waterReliability)) {
      hasCaution = true;
      limitingFactor = limitingFactor ?? "Moderate water availability";
      reasons.push({
        code: "WATER_CAUTION",
        severity: "caution",
        criterion: "water",
        message: `Water supply is ${field.waterReliability.replace("_", " ")}; supplemental irrigation may be needed during dry spells.`,
        evidenceSource: "Farmer input",
      });
    } else {
      reasons.push({
        code: "WATER_OK",
        severity: "pass",
        criterion: "water",
        message: `Water reliability (${field.waterReliability.replace("_", " ")}) matches ${matchingRule.cropName.en} needs.`,
        evidenceSource: "Farmer input",
      });
    }
  } else if (matchingRule.requiresWaterKnown) {
    missingInputs.push("water_reliability");
    nextQuestions.push(`Will irrigation for ${matchingRule.cropName.en} last through the ${field.season} season?`);
    limitingFactor = limitingFactor ?? "Water reliability unknown";
    reasons.push({
      code: "WATER_UNKNOWN",
      severity: "missing",
      criterion: "water",
      message: "Irrigation reliability is unknown. Confirm whether water will last through the season.",
    });
  }

  if (field.drainage !== "unknown") {
    if (matchingRule.disallowedDrainage.includes(field.drainage)) {
      hasConfirmedConstraintViolation = true;
      limitingFactor = limitingFactor ?? `Drainage (${field.drainage.replace("_", " ")})`;
      reasons.push({
        code: "DRAINAGE_UNSUITABLE",
        severity: "blocker",
        criterion: "drainage",
        message: `${matchingRule.cropName.en} is sensitive to ${field.drainage.replace("_", " ")} soil conditions.`,
        evidenceSource: "Farmer input",
      });
    } else if (!matchingRule.allowedDrainage.includes(field.drainage)) {
      hasCaution = true;
      reasons.push({
        code: "DRAINAGE_CAUTION",
        severity: "caution",
        criterion: "drainage",
        message: `Drainage is ${field.drainage.replace("_", " ")}; ensure field bunds or channels clear excess rainwater.`,
        evidenceSource: "Farmer input",
      });
    } else {
      reasons.push({
        code: "DRAINAGE_OK",
        severity: "pass",
        criterion: "drainage",
        message: `Field drainage (${field.drainage.replace("_", " ")}) fits ${matchingRule.cropName.en}.`,
        evidenceSource: "Farmer input",
      });
    }
  } else if (matchingRule.requiresDrainageKnown) {
    missingInputs.push("drainage");
    nextQuestions.push(`How long does rainwater stand on this field for ${matchingRule.cropName.en}?`);
    limitingFactor = limitingFactor ?? "Drainage unknown";
    reasons.push({
      code: "DRAINAGE_UNKNOWN",
      severity: "missing",
      criterion: "drainage",
      message: "Field drainage is unknown. Tell us how long rainwater stays on the field.",
    });
  }

  // Soil pH check
  if (phEvidence && phEvidence.value !== null) {
    const ph = phEvidence.value;
    const isLabConfirmed = phEvidence.sourceKind === "field_report" && phEvidence.confirmedByFarmer;
    if (ph < matchingRule.phRange.min || ph > matchingRule.phRange.max) {
      if (isLabConfirmed) {
        hasConfirmedConstraintViolation = true;
        limitingFactor = limitingFactor ?? `Soil pH ${ph}`;
        reasons.push({
          code: "PH_OUT_OF_RANGE",
          severity: "blocker",
          criterion: "soil_ph",
          message: `Confirmed soil pH ${ph} is outside the reviewed ${matchingRule.phRange.min}–${matchingRule.phRange.max} range for ${matchingRule.cropName.en}.`,
          evidenceSource: phEvidence.sourceName,
        });
      } else {
        // Unconfirmed map conflict prompts review rather than hard rejection
        hasCaution = true;
        missingInputs.push("soil_ph_confirmation");
        nextQuestions.push(`Map estimates pH ${ph} (outside ${matchingRule.phRange.min}–${matchingRule.phRange.max}). Add a Soil Health Card test to confirm.`);
        limitingFactor = limitingFactor ?? `Mapped pH ${ph} needs lab check`;
        reasons.push({
          code: "PH_MAP_CONFLICT",
          severity: "caution",
          criterion: "soil_ph",
          message: `250 m map estimate shows pH ${ph} (${phEvidence.depthCm[0]}–${phEvidence.depthCm[1]} cm). Confirm with a Soil Health Card before deciding.`,
          evidenceSource: `${phEvidence.sourceName} (map estimate)`,
        });
      }
    } else {
      if (!isLabConfirmed) {
        hasCaution = true;
        reasons.push({
          code: "PH_ESTIMATE_OK",
          severity: "caution",
          criterion: "soil_ph",
          message: `Map estimate pH ${ph} (${phEvidence.depthCm[0]}–${phEvidence.depthCm[1]} cm) is within range, but a field lab test is still recommended.`,
          evidenceSource: `${phEvidence.sourceName} (map estimate)`,
        });
      } else {
        reasons.push({
          code: "PH_CONFIRMED_OK",
          severity: "pass",
          criterion: "soil_ph",
          message: `Confirmed soil pH ${ph} is within ${matchingRule.phRange.min}–${matchingRule.phRange.max}.`,
          evidenceSource: phEvidence.sourceName,
        });
      }
    }
  } else if (matchingRule.requiresSoilPh) {
    missingInputs.push("soil_ph");
    nextQuestions.push("Add a Soil Health Card pH reading (map coverage was unavailable or missing).");
    limitingFactor = limitingFactor ?? "Soil pH unknown";
    reasons.push({
      code: "PH_MISSING",
      severity: "missing",
      criterion: "soil_ph",
      message: "No soil pH report or map coverage is available for this field.",
    });
  }

  let status: CropDecisionStatus;
  if (hasConfirmedConstraintViolation) {
    status = "UNSUITABLE_UNDER_CURRENT_PLAN";
  } else if (missingInputs.length > 0) {
    status = "NEEDS_INFO";
  } else if (hasCaution) {
    status = "CONDITIONAL";
  } else {
    status = "SUITABLE";
  }

  const isLabPh = Boolean(phEvidence && phEvidence.sourceKind === "field_report" && phEvidence.confirmedByFarmer);
  const allCoreKnown = field.waterReliability !== "unknown" && field.drainage !== "unknown" && Boolean(phEvidence && phEvidence.value !== null);

  const suitabilityLabel: ScientificSuitabilityLabel =
    status === "UNSUITABLE_UNDER_CURRENT_PLAN"
      ? "Unsuitable"
      : status === "NEEDS_INFO"
        ? "Insufficient data"
        : status === "CONDITIONAL"
          ? "Conditionally suitable"
          : isLabPh && allCoreKnown
            ? "Highly suitable"
            : "Suitable";

  // Separate data confidence indicator: lab pH alone never marks crop suitability high-confidence if water/drainage is missing
  const dataConfidence: "high" | "medium" | "low" =
    !allCoreKnown || status === "NEEDS_INFO"
      ? "low"
      : isLabPh
        ? "high"
        : "medium";

  return {
    cropId: matchingRule.cropId,
    cropName: matchingRule.cropName,
    ruleKey: matchingRule.ruleKey,
    ruleVersion: matchingRule.version,
    status,
    suitabilityLabel,
    dataConfidence,
    waterRequirement: matchingRule.waterRequirement,
    sowingWindow: matchingRule.sowingWindow ?? (matchingRule.season === "kharif" ? "June–July" : matchingRule.season === "rabi" ? "Oct–Nov" : "Feb–Mar"),
    durationDays: matchingRule.durationDays ?? (matchingRule.cropId === "rice" ? "120–135 days" : matchingRule.cropId === "onion" ? "100–120 days" : "95–105 days"),
    recommendedVariety: matchingRule.recommendedVariety ?? (matchingRule.cropId === "rice" ? "Indrayani / Phule Samruddhi" : matchingRule.cropId === "onion" ? "Bhima Super / N-53" : "JS-335 / MAUS-71"),
    limitingFactor,
    reasons,
    missingInputs,
    nextQuestions,
    evidenceSummary: baseEvidence,
    sourceAttribution: `${matchingRule.sourceAttribution} (reviewed by ${matchingRule.reviewedBy})`,
    careGuidance: matchingRule.careGuidance,
  };
}
