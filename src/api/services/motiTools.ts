import { col } from "../db.js";
import type { FieldDashboardSnapshot } from "./dashboard.js";
import { sanitizeUntrustedText } from "./agriKnowledge.js";

export interface MotiToolResult<T> {
  tool: string;
  authorizedFieldId: string;
  data: T;
  provenanceSummary: string;
}

export interface MotiStructuredSoilReport {
  reportId: string;
  status: "draft" | "confirmed";
  labName: string | null;
  testDate: string | null;
  fertilizerGuidance: string | null;
  readings: Array<{
    key: string;
    label: string;
    value: number | null;
    unit: string;
    labClassification: string;
  }>;
}

export function getFarmProfile(snapshot: FieldDashboardSnapshot): MotiToolResult<FieldDashboardSnapshot["field"]> {
  return {
    tool: "getFarmProfile",
    authorizedFieldId: snapshot.field.id,
    data: snapshot.field,
    provenanceSummary: `${snapshot.field.metadata.source} (${snapshot.field.metadata.freshness})`,
  };
}

export function getSoilHealth(snapshot: FieldDashboardSnapshot): MotiToolResult<FieldDashboardSnapshot["soil"]> {
  return {
    tool: "getSoilHealth",
    authorizedFieldId: snapshot.field.id,
    data: snapshot.soil,
    provenanceSummary: `${snapshot.soil.metadata.source} (${snapshot.soil.metadata.freshness})`,
  };
}

export async function getSoilReport(
  userId: string,
  fieldId: string,
  reportId?: string | null
): Promise<MotiToolResult<MotiStructuredSoilReport | null>> {
  const query: Record<string, unknown> = { ownerId: userId, fieldId };
  if (reportId) query._id = reportId;

  const doc = await col("soilReports").findOne(query, { sort: { updatedAt: -1 } });
  if (!doc) {
    return {
      tool: "getSoilReport",
      authorizedFieldId: fieldId,
      data: null,
      provenanceSummary: "No uploaded Soil Health Card found for this field.",
    };
  }

  // Strip personal/identifying numbers (shcNumber, sampleId) before passing to AI context
  return {
    tool: "getSoilReport",
    authorizedFieldId: fieldId,
    data: {
      reportId: String(doc._id),
      status: (doc.status as "draft" | "confirmed") ?? "draft",
      labName: sanitizeUntrustedText(doc.labName as string | null, 120) || null,
      testDate: (doc.testDate as string | null) ?? null,
      fertilizerGuidance: sanitizeUntrustedText(doc.fertilizerGuidance as string | null, 280) || null,
      readings: Array.isArray(doc.readings)
        ? doc.readings.map((r: any) => ({
            key: String(r.key),
            label: String(r.label),
            value: typeof r.value === "number" ? r.value : null,
            unit: String(r.unit ?? ""),
            labClassification: String(r.labClassification ?? "missing"),
          }))
        : [],
    },
    provenanceSummary: `Soil Health Card (${doc.status === "confirmed" ? "Laboratory measurement" : "Draft awaiting farmer confirmation"})`,
  };
}

export function getWeatherForecast(snapshot: FieldDashboardSnapshot): MotiToolResult<FieldDashboardSnapshot["weather"]> {
  return {
    tool: "getWeatherForecast",
    authorizedFieldId: snapshot.field.id,
    data: snapshot.weather,
    provenanceSummary: `${snapshot.weather.metadata.source} (${snapshot.weather.metadata.freshness})`,
  };
}

export function getCropRecommendations(snapshot: FieldDashboardSnapshot): MotiToolResult<FieldDashboardSnapshot["crops"]> {
  return {
    tool: "getCropRecommendations",
    authorizedFieldId: snapshot.field.id,
    data: snapshot.crops,
    provenanceSummary: `${snapshot.crops.metadata.source} (${snapshot.crops.metadata.freshness})`,
  };
}

export function getFarmBudget(snapshot: FieldDashboardSnapshot): MotiToolResult<FieldDashboardSnapshot["earnings"]["plan"]> {
  return {
    tool: "getFarmBudget",
    authorizedFieldId: snapshot.field.id,
    data: snapshot.earnings.plan,
    provenanceSummary: `${snapshot.earnings.metadata.source} (${snapshot.earnings.metadata.freshness})`,
  };
}

export function getMandiPricesFromSnapshot(snapshot: FieldDashboardSnapshot): MotiToolResult<FieldDashboardSnapshot["earnings"]["mandi"]> {
  return {
    tool: "getMandiPrices",
    authorizedFieldId: snapshot.field.id,
    data: snapshot.earnings.mandi,
    provenanceSummary: `${snapshot.earnings.mandi.source} (${snapshot.earnings.mandi.freshness})`,
  };
}

export function getNearbyEquipment(snapshot: FieldDashboardSnapshot): MotiToolResult<FieldDashboardSnapshot["equipment"]> {
  return {
    tool: "getNearbyEquipment",
    authorizedFieldId: snapshot.field.id,
    data: snapshot.equipment,
    provenanceSummary: `${snapshot.equipment.metadata.source} (${snapshot.equipment.metadata.freshness})`,
  };
}

export function getRecommendedNextActions(
  snapshot: FieldDashboardSnapshot
): MotiToolResult<FieldDashboardSnapshot["prioritisedNextStep"]> {
  return {
    tool: "getRecommendedNextActions",
    authorizedFieldId: snapshot.field.id,
    data: snapshot.prioritisedNextStep,
    provenanceSummary: "Deterministic FarmWise prioritization engine",
  };
}

export async function executeMotiTools(params: {
  userId: string;
  snapshot: FieldDashboardSnapshot;
  reportId?: string | null;
}) {
  const { userId, snapshot, reportId } = params;
  const soilReport = await getSoilReport(userId, snapshot.field.id, reportId);
  return {
    farmProfile: getFarmProfile(snapshot),
    soilHealth: getSoilHealth(snapshot),
    soilReport,
    weatherForecast: getWeatherForecast(snapshot),
    cropRecommendations: getCropRecommendations(snapshot),
    farmBudget: getFarmBudget(snapshot),
    mandiPrices: getMandiPricesFromSnapshot(snapshot),
    nearbyEquipment: getNearbyEquipment(snapshot),
    recommendedNextActions: getRecommendedNextActions(snapshot),
  };
}
