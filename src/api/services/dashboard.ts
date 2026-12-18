import crypto from "node:crypto";
import {
  evaluateCropForField,
  evaluateRentalEligibility,
  formatINR,
  generateFourScenarios,
  type BenchmarkQuote,
  type CostLine,
  type CropEvaluationResult,
  type CropRule,
  type FieldProfileInput,
  type RentalChargeBreakdown,
  type SoilEvidenceItem,
} from "../../domain/index.js";
import {
  fetchMandiPrices,
  fetchSevenDayWeather,
  fetchSoilProfile,
  getVillageByCode,
  lookupSoilGridsPh,
  normalizeCropId,
  PILOT_VILLAGES,
  type MandiPricesResponse,
  type WeatherForecastResponse,
} from "../../providers/index.js";
import { col } from "../db.js";
import { discoverRentals, getRentalField, type DiscoveryOptions } from "./rentals.js";
import { indianLocalDate } from "../../domain/transport.js";

export interface SectionMetadata {
  source: string;
  observedAt: string | null;
  forecastTime: string | null;
  validInterval: string | null;
  retrievedAt: string;
  unit: string;
  freshness: "live" | "cached" | "sample" | "imported" | "historical" | "expired" | "unavailable" | "confirmed" | "estimated" | "missing";
  isDemoData: boolean;
  status: "ok" | "partial" | "unavailable";
  errorMessage?: string;
}

export interface VerifiedFact {
  sourceId: string;
  label: string;
  category: "weather" | "field" | "soil" | "crop" | "budget" | "mandi" | "equipment";
  evidenceKind: "forecast" | "farmer_observation" | "map_estimate" | "field_test" | "approved_rule" | "market_quote" | "verified_listing";
  summary: string;
  sourceName: string;
  observedAt: string | null;
  validInterval: string | null;
}

export interface CropCardSummary {
  cropId: string;
  cropName: { en: string; hi: string; mr: string };
  status: CropEvaluationResult["status"];
  suitabilityLabel: CropEvaluationResult["suitabilityLabel"];
  confidence: "high" | "medium" | "low";
  waterRequirement: CropEvaluationResult["waterRequirement"];
  sowingWindow: string | null;
  durationDays: string | null;
  recommendedVariety: string | null;
  primaryReason: string;
  limitingFactor: string | null;
  unansweredQuestion: string | null;
  missingInputs: string[];
  ruleVersion: string | null;
  sourceAttribution: string | null;
}

export interface EquipmentSummaryItem {
  id: string;
  title: string;
  category: string;
  villageCode: string;
  villageName: string;
  sameVillage: boolean;
  distanceKm: number | null;
  roadDistanceKm?: number | null;
  deliveryEtaMinutes?: number | null;
  transport?: Awaited<ReturnType<typeof discoverRentals>>["assets"][number]["transport"];
  cashDuePaise?: number;
  isDemoListing: boolean;
  unitLabel: string;
  totalPaise: number;
  baseRatePaise: number;
  deliveryPaise: number;
  refundableDepositPaise: number;
  referencePaise: number | null;
  savingPaise: number;
  savingPct: number;
  quoteCount: number;
  availableToday: boolean;
  reservedDatesNext7Days: string[];
}

export interface PrioritisedNextStep {
  id: "CONFIRM_WATER_SUPPLY" | "ADD_SOIL_TEST" | "COMPARE_CROPS" | "REVIEW_EQUIPMENT" | "UPDATE_BUDGET";
  title: string;
  question: string;
  reason: string;
  ctaLabel: string;
  ctaHref: string;
  options?: Array<{
    value: "reliable" | "rainfed_only" | "uncertain";
    label: string;
  }>;
}

export interface FieldDashboardSnapshot {
  dashboardVersion: string;
  generatedAt: string;
  mode: string;
  isDemoEnvironment: boolean;
  field: {
    id: string;
    name: string;
    villageCode: string;
    villageName: string;
    talukaName: string;
    districtName: string;
    districtCode: string;
    areaAcres: number;
    areaHectares: number;
    season: "kharif" | "rabi" | "summer";
    plannedCrop: string | null;
    previousCrop: string | null;
    waterSource: string;
    waterReliability: FieldProfileInput["waterReliability"];
    drainage: FieldProfileInput["drainage"];
    hasSavedPin: boolean;
    version: number;
    metadata: SectionMetadata;
  };
  weather: {
    data: WeatherForecastResponse | null;
    metadata: SectionMetadata;
  };
  soil: {
    confirmedReading: SoilEvidenceItem | null;
    mapEstimate: ReturnType<typeof lookupSoilGridsPh> | null;
    evidenceCount: number;
    reportedTestDate: string | null;
    hasCoverage: boolean;
    needsSoilTest: boolean;
    metadata: SectionMetadata;
  };
  crops: {
    items: CropCardSummary[];
    rawResults: CropEvaluationResult[];
    metadata: SectionMetadata;
  };
  earnings: {
    plan: {
      id: string;
      name: string;
      cropId: string;
      version: number;
      totalCostPaise: number;
      projectedNetPaise: number;
      isLoss: boolean;
      breakEvenPerQuintalPaise: number | null;
      expectedSaleableQuintals: number;
      expectedPricePerQuintalPaise: number;
      costLines: CostLine[];
    } | null;
    mandi: MandiPricesResponse;
    metadata: SectionMetadata;
  };
  equipment: {
    items: EquipmentSummaryItem[];
    search?: { radiusKm: number; dates: string[]; transportMode: string | null };
    bookings?: Array<{ id: string; title: string; state: string; startDate: string; endDate: string; totalPaise: number; cashDuePaise: number; transport: EquipmentSummaryItem["transport"] }>;
    metadata: SectionMetadata;
  };
  prioritisedNextStep: PrioritisedNextStep;
  verifiedFacts: VerifiedFact[];
}

function getNextSevenIsoDates(nowMs: number): string[] {
  return Array.from({ length: 7 }, (_, offset) => indianLocalDate(new Date(nowMs + 86_400_000 * offset)));
}

async function readFieldRentalBookings(userId: string, fieldId: string) {
  const plans = await col("plans").find({ ownerId: userId, fieldId }).project({ _id: 1 }).toArray();
  return col("bookings").find({
    renterId: userId,
    $or: [{ fieldId }, { fieldId: null, planId: { $in: plans.map(({ _id }) => String(_id)) } }],
  }).sort({ createdAt: -1 }).limit(10).toArray();
}

function summarizeCropCard(evalRes: CropEvaluationResult): CropCardSummary {
  const primary =
    evalRes.reasons.find((r) => r.severity === "blocker") ??
    evalRes.reasons.find((r) => r.severity === "missing") ??
    evalRes.reasons.find((r) => r.severity === "caution") ??
    evalRes.reasons[0];

  return {
    cropId: evalRes.cropId,
    cropName: evalRes.cropName,
    status: evalRes.status,
    suitabilityLabel: evalRes.suitabilityLabel,
    confidence: evalRes.dataConfidence,
    waterRequirement: evalRes.waterRequirement,
    sowingWindow: evalRes.sowingWindow,
    durationDays: evalRes.durationDays,
    recommendedVariety: evalRes.recommendedVariety,
    primaryReason: primary?.message ?? evalRes.limitingFactor ?? "Evaluated against approved district rules.",
    limitingFactor: evalRes.limitingFactor,
    unansweredQuestion: evalRes.nextQuestions[0] ?? null,
    missingInputs: evalRes.missingInputs,
    ruleVersion: evalRes.ruleVersion,
    sourceAttribution: evalRes.sourceAttribution,
  };
}

function choosePrioritisedNextStep(params: {
  field: FieldProfileInput & { plannedCrop: string | null };
  crops: CropCardSummary[];
  soilHasLab: boolean;
  soilHasCoverage: boolean;
  equipment: EquipmentSummaryItem[];
  hasEstimateLineInPlan: boolean;
}): PrioritisedNextStep {
  const riceCard = params.crops.find((c) => c.cropId === "rice");
  const waterNeedsConfirm =
    params.field.waterReliability === "unknown" ||
    (riceCard && riceCard.missingInputs.includes("water_reliability"));

  if (waterNeedsConfirm) {
    return {
      id: "CONFIRM_WATER_SUPPLY",
      title: "Confirm season water supply",
      question: "Can you rely on irrigation through the season?",
      reason: "Water reliability determines whether paddy or onion fits this field without severe moisture stress.",
      ctaLabel: "Confirm water supply",
      ctaHref: `/farm`,
      options: [
        { value: "reliable", label: "Yes" },
        { value: "rainfed_only", label: "No" },
        { value: "uncertain", label: "Unsure" },
      ],
    };
  }

  if (!params.soilHasLab || !params.soilHasCoverage) {
    return {
      id: "ADD_SOIL_TEST",
      title: "Add a Soil Health Card reading",
      question: params.soilHasCoverage
        ? "Confirm your 250 m soil pH map estimate with a field test"
        : "Soil coverage is unavailable here — add your Soil Health Card pH",
      reason: "A Soil Health Card pH reading confirms soil pH only; complete crop suitability also depends on water reliability, drainage, and nutrients.",
      ctaLabel: "Add a soil test",
      ctaHref: "/farm",
    };
  }

  if (params.hasEstimateLineInPlan && params.equipment.length > 0) {
    const best = params.equipment[0];
    return {
      id: "REVIEW_EQUIPMENT",
      title: `Save ${best.savingPct}% with local ${best.category} rental`,
      question: `Replace your budget estimate with ${best.title} (${formatINR(best.totalPaise)})`,
      reason: `Verified ${formatINR(best.savingPaise)} below the local median of ${formatINR(best.referencePaise ?? 0)}.`,
      ctaLabel: "Browse nearby rentals",
      ctaHref: `/rentals?category=${encodeURIComponent(best.category)}`,
    };
  }

  return {
    id: "COMPARE_CROPS",
    title: "Review Kharif & Rabi crop trade-offs",
    question: "Compare water, drainage and expected net margins across 3 crops",
    reason: "Limiting constraints are shown ahead of price estimates.",
    ctaLabel: "Compare crops",
    ctaHref: "/compare",
  };
}

export async function buildFieldDashboardSnapshot(
  userId: string,
  fieldDoc: Record<string, any>,
  options?: { refreshWeather?: boolean; rentals?: Pick<DiscoveryOptions, "radiusKm" | "dates" | "transportMode" | "category" | "maxPayablePaise"> }
): Promise<FieldDashboardSnapshot> {
  const nowMs = Date.now();
  const generatedAt = new Date(nowMs).toISOString();
  const mode = process.env.APP_MODE ?? "demo";
  const isDemoEnvironment = mode === "demo";

  const fieldId = String(fieldDoc._id);
  const village = getVillageByCode(String(fieldDoc.villageCode)) ?? PILOT_VILLAGES[0];
  const areaLabel = `${village.nameEn}, ${village.districtNameEn}`;

  // Use village centroid for area weather; only use privatePoint for local map lookup if present
  const privateCoords = fieldDoc.privatePoint?.coordinates as [number, number] | undefined;
  const soilLat = privateCoords ? privateCoords[1] : village.centroid.lat;
  const soilLon = privateCoords ? privateCoords[0] : village.centroid.lon;

  const fieldInput: FieldProfileInput = {
    id: fieldId,
    districtCode: String(fieldDoc.districtCode ?? village.districtCode),
    season: (fieldDoc.season ?? "kharif") as FieldProfileInput["season"],
    waterSource: String(fieldDoc.waterSource ?? "Unknown"),
    waterReliability: (fieldDoc.waterReliability ?? "unknown") as FieldProfileInput["waterReliability"],
    drainage: (fieldDoc.drainage ?? "unknown") as FieldProfileInput["drainage"],
    areaAcres: Number(fieldDoc.areaAcres ?? 1),
    areaHectares: Number(fieldDoc.areaHectares ?? 0.4047),
    previousCrop: fieldDoc.previousCrop ? String(fieldDoc.previousCrop) : undefined,
  };
  const plannedCrop = fieldDoc.plannedCrop ? String(fieldDoc.plannedCrop) : fieldDoc.previousCrop ? String(fieldDoc.previousCrop) : null;

  const nextDates = getNextSevenIsoDates(nowMs);

  const [weatherRes, soilDocsRes, reportsRes, rulesRes, plansRes, assetsRes, bookingsRes] = await Promise.allSettled([
    fetchSevenDayWeather(village.centroid.lat, village.centroid.lon, areaLabel, {
      forceRefresh: options?.refreshWeather,
      nowMs,
    }),
    col("soilEvidence").find({ fieldId }).sort({ observedAt: -1 }).toArray(),
    col("soilReports").find({ ownerId: userId, fieldId, status: "confirmed" }).sort({ testDate: -1 }).limit(1).toArray(),
    col("cropRules").find({ status: "approved" }).toArray(),
    col("plans").find({ ownerId: userId }).sort({ updatedAt: -1 }).toArray(),
    discoverRentals({ field: getRentalField(fieldDoc), availabilityDates: options?.rentals?.dates ?? nextDates, ...options?.rentals }),
    readFieldRentalBookings(userId, fieldId),
  ]);

  // 1. Weather Section
  let weatherData: WeatherForecastResponse | null = null;
  let weatherMeta: SectionMetadata;
  if (weatherRes.status === "fulfilled") {
    weatherData = weatherRes.value;
    weatherMeta = {
      source: weatherData.source,
      observedAt: weatherData.observedAt,
      forecastTime: weatherData.forecastTime,
      validInterval: weatherData.validInterval,
      retrievedAt: weatherData.retrievedAt,
      unit: weatherData.unit,
      freshness: weatherData.freshness,
      isDemoData: weatherData.isDemoData,
      status: weatherData.sourceStatus === "unavailable" ? "unavailable" : "ok",
    };
  } else {
    weatherMeta = {
      source: "Open-Meteo",
      observedAt: null,
      forecastTime: null,
      validInterval: null,
      retrievedAt: generatedAt,
      unit: "°C, %, mm",
      freshness: "unavailable",
      isDemoData: false,
      status: "unavailable",
      errorMessage: "Weather service could not be reached.",
    };
  }

  // 2. Soil Evidence Section (keep lab reports from DB; always compute fresh map estimate from current field coordinates)
  const soilDocs = soilDocsRes.status === "fulfilled" ? soilDocsRes.value : [];
  const soilEvidenceItems: SoilEvidenceItem[] = soilDocs
    .filter((e) => e.sourceKind !== "map_estimate")
    .map((e) => ({
      id: String(e._id),
      property: e.property,
      value: e.value ?? null,
      unit: e.unit ?? "pH",
      depthCm: e.depthCm ?? [0, 15],
      sourceKind: e.sourceKind ?? "unknown",
      sourceName: e.sourceName ?? "Soil record",
      observedAt: e.observedAt ?? "",
      resolutionM: e.resolutionM,
      uncertainty: e.uncertainty ?? null,
      confirmedByFarmer: Boolean(e.confirmedByFarmer),
    }));

  const confirmedReading =
    soilEvidenceItems.find((e) => e.property === "ph_water" && e.sourceKind === "field_report" && e.confirmedByFarmer) ?? null;

  const mapEstimate = await fetchSoilProfile(soilLat, soilLon);
  if (mapEstimate.status === "OK" && mapEstimate.value !== null) {
    soilEvidenceItems.push({
      id: "runtime_soilgrids_est",
      property: "ph_water",
      value: mapEstimate.value,
      unit: "pH",
      depthCm: mapEstimate.depthCm,
      sourceKind: "map_estimate",
      sourceName: mapEstimate.datasetVersion,
      observedAt: mapEstimate.retrievedAt.slice(0, 10),
      resolutionM: mapEstimate.resolutionM,
      uncertainty: mapEstimate.uncertainty,
      confirmedByFarmer: false,
    });
  }

  const hasCoverage = Boolean(confirmedReading) || mapEstimate.status === "OK";
  const soilFreshness: SectionMetadata["freshness"] = confirmedReading
    ? "confirmed"
    : mapEstimate.status === "OK"
      ? "estimated"
      : "missing";

  const soilMeta: SectionMetadata = {
    source: confirmedReading ? confirmedReading.sourceName : mapEstimate.datasetVersion,
    observedAt: confirmedReading ? confirmedReading.observedAt : mapEstimate.status === "OK" ? mapEstimate.retrievedAt.slice(0, 10) : null,
    forecastTime: null,
    validInterval: confirmedReading ? "Farmer-confirmed lab test" : "250 m · 0–5 cm map grid",
    retrievedAt: generatedAt,
    unit: "pH",
    freshness: soilFreshness,
    isDemoData: Boolean(fieldDoc.ownerId?.startsWith("u_meera") && !confirmedReading && isDemoEnvironment),
    status: soilDocsRes.status === "fulfilled" ? "ok" : "partial",
  };

  // 3. Crop Comparison Section (planned crop first, then approved district rules; never invent rules)
  const rules = (rulesRes.status === "fulfilled" ? rulesRes.value : []) as unknown as CropRule[];
  const districtRules = rules.filter((r) => r.districtCode === fieldInput.districtCode);
  const orderedCropIds: string[] = [];
  const addCropId = (id: string | undefined) => {
    if (id && !orderedCropIds.includes(id)) orderedCropIds.push(id);
  };
  addCropId(normalizeCropId(plannedCrop));
  for (const rule of districtRules.filter((r) => r.season === fieldInput.season)) addCropId(rule.cropId);
  for (const rule of districtRules) addCropId(rule.cropId);
  if (orderedCropIds.length === 0) for (const id of ["rice", "onion", "soybean"]) addCropId(id);
  const rawCropResults = orderedCropIds.slice(0, 3).map((cid) => evaluateCropForField(fieldInput, soilEvidenceItems, rules, cid));
  const cropCards = rawCropResults.map(summarizeCropCard);
  const cropsMeta: SectionMetadata = {
    source: districtRules[0]?.sourceAttribution ?? "No approved crop rules for this district",
    observedAt: districtRules[0]?.validUntil ?? null,
    forecastTime: null,
    validInterval: `${fieldInput.season} season`,
    retrievedAt: generatedAt,
    unit: "suitability",
    freshness: rulesRes.status === "fulfilled" ? "confirmed" : "unavailable",
    isDemoData: isDemoEnvironment && districtRules.length > 0,
    status: rulesRes.status === "fulfilled" ? "ok" : "unavailable",
  };

  // 4. Saved Plan & Mandi Prices
  const allPlans = plansRes.status === "fulfilled" ? plansRes.value : [];
  const fieldPlan = allPlans.find((p) => String(p.fieldId) === fieldId) ?? null;
  let planSummary: FieldDashboardSnapshot["earnings"]["plan"] = null;
  let hasEstimateLineInPlan = false;

  if (fieldPlan) {
    const costLines = (fieldPlan.costLines ?? []) as CostLine[];
    hasEstimateLineInPlan = costLines.some((l) => l.active && l.category === "equipment_estimate");
    const scenarios = generateFourScenarios({
      areaAcres: Number(fieldPlan.areaAcres ?? fieldInput.areaAcres),
      areaHectares: Number(fieldPlan.areaHectares ?? fieldInput.areaHectares),
      expectedSaleableQuintals: Number(fieldPlan.expectedSaleableQuintals ?? 0),
      expectedPricePerQuintalPaise: Number(fieldPlan.expectedPricePerQuintalPaise ?? 0),
      costLines,
    });
    planSummary = {
      id: String(fieldPlan._id),
      name: String(fieldPlan.name),
      cropId: String(fieldPlan.cropId),
      version: Number(fieldPlan.version ?? 1),
      totalCostPaise: scenarios.base.totalCostPaise,
      projectedNetPaise: scenarios.base.netPaise,
      isLoss: scenarios.base.isLoss,
      breakEvenPerQuintalPaise: scenarios.base.breakEvenPerQuintalPaise,
      expectedSaleableQuintals: Number(fieldPlan.expectedSaleableQuintals ?? 0),
      expectedPricePerQuintalPaise: Number(fieldPlan.expectedPricePerQuintalPaise ?? 0),
      costLines,
    };
  }

  const activeCropId = normalizeCropId(plannedCrop) ?? (fieldPlan ? normalizeCropId(String(fieldPlan.cropId)) : undefined);
  const mandi = await fetchMandiPrices({
    cropId: activeCropId,
    district: village.districtNameEn,
  });

  const earningsMeta: SectionMetadata = {
    source: fieldPlan ? `Saved budget plan v${fieldPlan.version} + ${mandi.source}` : mandi.source,
    observedAt: mandi.observedAt,
    forecastTime: null,
    validInterval: mandi.validInterval,
    retrievedAt: generatedAt,
    unit: "INR (₹) / quintal",
    freshness: fieldPlan ? (mandi.freshness === "unavailable" ? "confirmed" : mandi.freshness) : mandi.freshness,
    isDemoData: isDemoEnvironment && mandi.isDemoData,
    status: plansRes.status === "fulfilled" ? "ok" : "partial",
  };

  // 5. Share the same discovery, prices and slot data with the rental screens and MOTI.
  const equipmentItems: EquipmentSummaryItem[] = (assetsRes.status === "fulfilled"
    ? assetsRes.value.assets : [])
    .filter((asset) => asset.distanceKm !== null && asset.eligibility.eligible && asset.transport)
    .map((asset) => ({
      id: asset.id, title: String(asset.title), category: String(asset.category),
      villageCode: String(asset.villageCode), villageName: String(asset.villageName),
      sameVillage: String(asset.villageCode) === village.villageCode,
      distanceKm: asset.distanceKm, roadDistanceKm: asset.roadDistanceKm,
      deliveryEtaMinutes: asset.deliveryEtaMinutes, transport: asset.transport,
      isDemoListing: asset.isDemoListing, unitLabel: "day",
      totalPaise: asset.eligibility.totalPaise, cashDuePaise: asset.eligibility.cashDuePaise,
      baseRatePaise: asset.charges.baseRatePaise, deliveryPaise: asset.charges.deliveryPaise,
      refundableDepositPaise: asset.eligibility.refundableDepositPaise,
      referencePaise: asset.eligibility.referencePaise, savingPaise: asset.eligibility.savingPaise,
      savingPct: asset.eligibility.savingPct, quoteCount: asset.eligibility.quoteCount,
      availableToday: !asset.reservedDates.includes(nextDates[0]), reservedDatesNext7Days: asset.reservedDates,
    }))
    .slice(0, 12);
  const rentalBookings = bookingsRes.status === "fulfilled" ? bookingsRes.value.map((booking) => ({
    id: String(booking._id), title: String(booking.assetTitle), state: String(booking.state),
    startDate: String(booking.startDate), endDate: String(booking.endDate),
    totalPaise: Number(booking.eligibility?.totalPaise ?? 0),
    cashDuePaise: Number(booking.eligibility?.cashDuePaise ?? booking.eligibility?.totalPaise ?? 0),
    transport: booking.transport ?? null,
  })) : [];

  const equipmentMeta: SectionMetadata = {
    source: "Verified Community Equipment Directory",
    observedAt: generatedAt.slice(0, 10),
    forecastTime: null,
    validInterval: `${nextDates[0]} to ${nextDates[6]}`,
    retrievedAt: generatedAt,
    unit: "INR (₹) / day",
    freshness: assetsRes.status === "fulfilled" ? "live" : "unavailable",
    isDemoData: isDemoEnvironment,
    status: assetsRes.status === "fulfilled" ? "ok" : "unavailable",
  };

  // 6. Prioritised next step
  const prioritisedNextStep = choosePrioritisedNextStep({
    field: { ...fieldInput, plannedCrop },
    crops: cropCards,
    soilHasLab: Boolean(confirmedReading),
    soilHasCoverage: hasCoverage,
    equipment: equipmentItems,
    hasEstimateLineInPlan,
  });

  // 7. Sanitized Verified Facts for Ask FarmWise AI (NO PII, NO coordinates, NO untrusted free text!)
  const verifiedFacts: VerifiedFact[] = [
    {
      sourceId: "field_profile",
      label: "Saved field profile",
      category: "field",
      evidenceKind: "farmer_observation",
      summary: `Village: ${village.nameEn}, ${village.talukaNameEn} Taluka, ${village.districtNameEn}. Area: ${fieldInput.areaAcres} acres (${fieldInput.areaHectares} ha). Season: ${fieldInput.season}. Water source: ${fieldInput.waterSource}. Irrigation reliability: ${fieldInput.waterReliability}. Drainage: ${fieldInput.drainage}.${plannedCrop ? ` Crop noted: ${plannedCrop}.` : ""}`,
      sourceName: "Farmer field record",
      observedAt: fieldDoc.updatedAt instanceof Date ? fieldDoc.updatedAt.toISOString().slice(0, 10) : generatedAt.slice(0, 10),
      validInterval: `${fieldInput.season} season`,
    },
  ];

  if (weatherData && weatherData.sourceStatus !== "unavailable") {
    verifiedFacts.push({
      sourceId: "weather_current",
      label: "Current weather & rain window",
      category: "weather",
      evidenceKind: "forecast",
      summary: `Area: ${weatherData.areaLabel}. Current temp: ${weatherData.current.tempC !== null ? `${weatherData.current.tempC}°C` : "Unknown"} (${weatherData.current.conditionLabel}). ${weatherData.peakRainWindow.summaryText} Today's total rainfall forecast: ${weatherData.rows[0]?.precipitationMm !== null && weatherData.rows[0]?.precipitationMm !== undefined ? `${weatherData.rows[0].precipitationMm} mm` : "Unknown"}. Warning status: ${weatherData.warning.active ? weatherData.warning.title : weatherData.warning.confirmedClear ? "None active (confirmed)" : "Warning feed unavailable"}. Note: ${weatherData.limitationNote}`,
      sourceName: weatherData.source,
      observedAt: weatherData.forecastTime,
      validInterval: weatherData.validInterval,
    });
  } else {
    verifiedFacts.push({
      sourceId: "weather_unavailable",
      label: "Weather status",
      category: "weather",
      evidenceKind: "forecast",
      summary: "Live weather forecast is currently unavailable for this area.",
      sourceName: "Open-Meteo",
      observedAt: null,
      validInterval: null,
    });
  }

  if (confirmedReading) {
    verifiedFacts.push({
      sourceId: "soil_lab",
      label: "Confirmed Soil Health Card test",
      category: "soil",
      evidenceKind: "field_test",
      summary: `Confirmed lab soil pH is ${confirmedReading.value} pH (depth ${confirmedReading.depthCm[0]}–${confirmedReading.depthCm[1]} cm), tested on ${confirmedReading.observedAt} by ${confirmedReading.sourceName}.`,
      sourceName: confirmedReading.sourceName,
      observedAt: confirmedReading.observedAt,
      validInterval: "Field test record",
    });
  } else if (mapEstimate.status === "OK" && mapEstimate.value !== null) {
    verifiedFacts.push({
      sourceId: "soil_map",
      label: "SoilGrids 250 m map estimate",
      category: "soil",
      evidenceKind: "map_estimate",
      summary: `Map estimate (not a lab test): soil pH ${mapEstimate.value} at ${mapEstimate.depthCm[0]}–${mapEstimate.depthCm[1]} cm depth, ${mapEstimate.resolutionM} m scale from ${mapEstimate.datasetVersion}. Field soil test recommended.`,
      sourceName: mapEstimate.datasetVersion,
      observedAt: mapEstimate.retrievedAt.slice(0, 10),
      validInterval: "250 m grid estimate",
    });
  } else {
    verifiedFacts.push({
      sourceId: "soil_missing",
      label: "Soil evidence unknown",
      category: "soil",
      evidenceKind: "farmer_observation",
      summary: "No Soil Health Card test is saved and SoilGrids map coverage is unavailable at this location. Soil pH is unknown; farmer should add a soil test.",
      sourceName: "ISRIC SoilGrids 2.0",
      observedAt: null,
      validInterval: null,
    });
  }

  const latestReport = reportsRes.status === "fulfilled" ? reportsRes.value[0] ?? null : null;
  if (latestReport) {
    const presentReadings = (latestReport.readings ?? [])
      .filter((r: any) => r.value !== null)
      .map((r: any) => `${r.label}: ${r.value} ${r.unit} (${r.labClassification})`)
      .join(", ");
    verifiedFacts.push({
      sourceId: "soil_report_confirmed",
      label: `Confirmed Soil Report (${latestReport.labName ?? "Lab"})`,
      category: "soil",
      evidenceKind: "field_test",
      summary: `Confirmed Soil Health Card / lab report dated ${latestReport.testDate ?? "unknown"} from ${latestReport.labName ?? "Lab"} for ${fieldDoc.name}: ${presentReadings || "no readings"}.${latestReport.fertilizerGuidance ? ` Lab guidance: ${latestReport.fertilizerGuidance}` : ""}`,
      sourceName: String(latestReport.labName ?? "Soil Report"),
      observedAt: String(latestReport.testDate ?? ""),
      validInterval: "Confirmed lab report",
    });
  }

  for (const card of cropCards) {
    verifiedFacts.push({
      sourceId: `crop_${card.cropId}`,
      label: `${card.cropName.en} suitability rule`,
      category: "crop",
      evidenceKind: "approved_rule",
      summary: `${card.cropName.en}: status ${card.status} (${card.confidence} confidence). Reason: ${card.primaryReason}${card.unansweredQuestion ? ` Missing/question: ${card.unansweredQuestion}` : ""}`,
      sourceName: card.sourceAttribution ?? "District Approved Crop Rules",
      observedAt: cropsMeta.observedAt,
      validInterval: `${fieldInput.season} season`,
    });
  }

  if (planSummary) {
    verifiedFacts.push({
      sourceId: "budget_plan",
      label: "Saved season budget",
      category: "budget",
      evidenceKind: "farmer_observation",
      summary: `Saved ${planSummary.cropId} budget plan (v${planSummary.version}): saved costs ${formatINR(planSummary.totalCostPaise)}, expected harvest ${planSummary.expectedSaleableQuintals} quintals at ${formatINR(planSummary.expectedPricePerQuintalPaise)}/qtl, projected ${planSummary.isLoss ? "loss" : "profit"} ${formatINR(Math.abs(planSummary.projectedNetPaise))}, break-even ${planSummary.breakEvenPerQuintalPaise !== null ? `${formatINR(planSummary.breakEvenPerQuintalPaise)}/qtl` : "N/A"}.`,
      sourceName: "Saved farmer budget plan",
      observedAt: generatedAt.slice(0, 10),
      validInterval: `Plan v${planSummary.version}`,
    });
  }

  if (mandi.observations.length > 0) {
    for (const obs of mandi.observations.slice(0, 3)) {
      verifiedFacts.push({
        sourceId: `mandi_${obs.cropId}`,
        label: `${obs.commodity} mandi quote`,
        category: "mandi",
        evidenceKind: "market_quote",
        summary: `${obs.commodity} (${obs.variety}) at ${obs.market}: modal ${formatINR(obs.modalPricePaise)}/quintal (range ${formatINR(obs.minPricePaise)}–${formatINR(obs.maxPricePaise)}), dated ${obs.arrivalDate}. Historical observation, not a guarantee.`,
        sourceName: obs.sourceName,
        observedAt: obs.arrivalDate,
        validInterval: `Arrival ${obs.arrivalDate}`,
      });
    }
  }

  for (const eq of equipmentItems.slice(0, 3)) {
    verifiedFacts.push({
      sourceId: `equipment_${eq.category}`,
      label: `${eq.category} verified rental`,
      category: "equipment",
      evidenceKind: "verified_listing",
      summary: `Category: ${eq.category}. Location: ${eq.villageName}. All-in daily total: ${formatINR(eq.totalPaise)} (base ${formatINR(eq.baseRatePaise)} + delivery ${formatINR(eq.deliveryPaise)}, deposit ${formatINR(eq.refundableDepositPaise)}). Local median benchmark: ${eq.referencePaise ? formatINR(eq.referencePaise) : "N/A"}, saves ${formatINR(eq.savingPaise)} (${eq.savingPct}%). Available today: ${eq.availableToday ? "yes" : "check dates"}.`,
      sourceName: "Verified Community Rental Benchmark",
      observedAt: generatedAt.slice(0, 10),
      validInterval: "Current listing terms",
    });
  }

  const versionDigest = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        fieldId,
        fieldVersion: fieldDoc.version ?? 1,
        weatherTime: weatherData?.forecastTime ?? "none",
        weatherExpired: weatherData?.expired ?? true,
        soilCount: soilEvidenceItems.length,
        soilValue: confirmedReading?.value ?? mapEstimate.value,
        planVersion: planSummary?.version ?? 0,
        equipmentIds: equipmentItems.map((e) => e.id),
      })
    )
    .digest("hex")
    .slice(0, 16);

  return {
    dashboardVersion: versionDigest,
    generatedAt,
    mode,
    isDemoEnvironment,
    field: {
      id: fieldId,
      name: String(fieldDoc.name),
      villageCode: village.villageCode,
      villageName: village.nameEn,
      talukaName: village.talukaNameEn,
      districtName: village.districtNameEn,
      districtCode: village.districtCode,
      areaAcres: fieldInput.areaAcres,
      areaHectares: fieldInput.areaHectares,
      season: fieldInput.season,
      plannedCrop,
      previousCrop: fieldInput.previousCrop ?? null,
      waterSource: fieldInput.waterSource,
      waterReliability: fieldInput.waterReliability,
      drainage: fieldInput.drainage,
      hasSavedPin: Boolean(fieldDoc.privatePoint),
      version: Number(fieldDoc.version ?? 1),
      metadata: {
        source: "Saved field profile",
        observedAt: fieldDoc.updatedAt instanceof Date ? fieldDoc.updatedAt.toISOString().slice(0, 10) : generatedAt.slice(0, 10),
        forecastTime: null,
        validInterval: `${fieldInput.season} season`,
        retrievedAt: generatedAt,
        unit: "acres / ha",
        freshness: "confirmed",
        isDemoData: Boolean(fieldDoc.ownerId?.startsWith("u_meera") && isDemoEnvironment),
        status: "ok",
      },
    },
    weather: { data: weatherData, metadata: weatherMeta },
    soil: {
      confirmedReading,
      mapEstimate,
      evidenceCount: soilEvidenceItems.length,
      reportedTestDate: confirmedReading?.observedAt ?? null,
      hasCoverage,
      needsSoilTest: !confirmedReading,
      metadata: soilMeta,
    },
    crops: { items: cropCards, rawResults: rawCropResults, metadata: cropsMeta },
    earnings: {
      plan: planSummary,
      mandi,
      metadata: earningsMeta,
    },
    equipment: {
      items: equipmentItems,
      bookings: rentalBookings,
      search: { radiusKm: options?.rentals?.radiusKm ?? 10, dates: options?.rentals?.dates ?? [], transportMode: options?.rentals?.transportMode ?? null },
      metadata: equipmentMeta,
    },
    prioritisedNextStep,
    verifiedFacts,
  };
}

export async function buildGeneralDashboardSnapshot(villageCode?: string) {
  const nowMs = Date.now();
  const generatedAt = new Date(nowMs).toISOString();
  const mode = process.env.APP_MODE ?? "demo";
  const isDemoEnvironment = mode === "demo";
  const village = getVillageByCode(villageCode ?? "548101") ?? PILOT_VILLAGES[0];
  const areaLabel = `${village.nameEn}, ${village.districtNameEn}`;

  const [weatherRes, rulesRes, assetsRes] = await Promise.allSettled([
    fetchSevenDayWeather(village.centroid.lat, village.centroid.lon, areaLabel, { nowMs }),
    col("cropRules").find({ status: "approved", districtCode: village.districtCode }).toArray(),
    col("assets").find({ moderationState: "published" }).toArray(),
  ]);

  const weather = weatherRes.status === "fulfilled" ? weatherRes.value : null;
  const mandi = await fetchMandiPrices({ district: village.districtNameEn });
  const rules = (rulesRes.status === "fulfilled" ? rulesRes.value : []) as unknown as CropRule[];

  const assets = (assetsRes.status === "fulfilled" ? assetsRes.value : []).map((a) => {
    const charges = a.charges as RentalChargeBreakdown & { unitLabel?: string };
    const quotes = (a.comparableQuotes ?? []) as BenchmarkQuote[];
    const eligibility = evaluateRentalEligibility(charges, quotes);
    return {
      id: String(a._id),
      title: String(a.title),
      category: String(a.category),
      villageCode: String(a.villageCode),
      villageName: String(a.villageName),
      sameVillage: String(a.villageCode) === village.villageCode,
      unitLabel: charges.unitLabel ?? "day",
      totalPaise: eligibility.totalPaise,
      referencePaise: eligibility.referencePaise,
      savingPaise: eligibility.savingPaise,
      savingPct: eligibility.savingPct,
    };
  });

  return {
    generatedAt,
    mode,
    isDemoEnvironment,
    village,
    weather,
    mandi,
    cropRulesCount: rules.length,
    equipment: assets.slice(0, 4),
  };
}
