import { z } from "zod";
import { LocaleSchema } from "./schemas.js";

export const AgentModeSchema = z.enum(["assistant", "agent"]);
export type AgentInteractionMode = z.infer<typeof AgentModeSchema>;

export const AGENT_SCREEN_IDS = [
  "dashboard",
  "farm",
  "soil",
  "soil_report",
  "soil_centres",
  "compare",
  "budget",
  "rentals",
  "bookings",
  "tracking",
  "owner",
  "weather",
] as const;
export type AgentScreenId = (typeof AGENT_SCREEN_IDS)[number];

export const AGENT_MODAL_IDS = [
  "farm_setup",
  "farm_location",
  "soil_upload",
  "quote_modal",
  "farm_selector",
  "voice_settings",
] as const;
export type AgentModalId = (typeof AGENT_MODAL_IDS)[number];

export const AGENT_FORM_IDS = [
  "crop_compare",
  "budget_plan",
  "farm_profile",
  "soil_manual",
] as const;
export type AgentFormId = (typeof AGENT_FORM_IDS)[number];

export const AGENT_TARGET_REGISTRY: Record<string, { screenId: AgentScreenId; label: string }> = {
  dashboard_weather_card: { screenId: "dashboard", label: "Live Weather Card" },
  dashboard_next_action: { screenId: "dashboard", label: "Priority Next Action" },
  dashboard_soil_card: { screenId: "dashboard", label: "Soil Status Card" },
  dashboard_farm_selector: { screenId: "dashboard", label: "Active Farm Selector" },
  farm_location_btn: { screenId: "farm", label: "Set Farm Location" },
  farm_water_select: { screenId: "farm", label: "Irrigation Reliability" },
  farm_soil_centres_link: { screenId: "farm", label: "Find Soil Testing Centre" },
  soil_upload_btn: { screenId: "soil_report", label: "Upload Soil Health Card" },
  soil_manual_form: { screenId: "soil_report", label: "Manual Soil Entry Form" },
  soil_centres_list: { screenId: "soil_centres", label: "Nearby Soil Testing Centres" },
  soil_sampling_steps: { screenId: "soil_centres", label: "Soil Sampling Guide" },
  soil_shc_portal_btn: { screenId: "soil_centres", label: "Official Soil Health Card Portal" },
  compare_season_tabs: { screenId: "compare", label: "Season & Crop Selection" },
  compare_results_list: { screenId: "compare", label: "Crop Suitability Results" },
  budget_plan_form: { screenId: "budget", label: "Budget Cost & Yield Form" },
  budget_break_even: { screenId: "budget", label: "Break-Even Summary" },
  rental_transport_filters: { screenId: "rentals", label: "Transport Filter Pills" },
  rental_distance_filters: { screenId: "rentals", label: "Under 5 km / Under 10 km Filter" },
  rental_view_toggle: { screenId: "rentals", label: "List & Map View Toggle" },
  rental_listings: { screenId: "rentals", label: "Nearby Equipment Listings" },
  bookings_list: { screenId: "bookings", label: "Rental Bookings" },
  tracking_map: { screenId: "tracking", label: "Live Delivery Map" },
  tracking_controls: { screenId: "tracking", label: "Delivery Action Controls" },
  weather_hourly_section: { screenId: "weather", label: "Hourly & 7-Day Forecast" },
};

export const AGENT_SECTION_REGISTRY: Record<string, AgentScreenId> = {
  hourly_forecast: "dashboard",
  soil_evidence: "farm",
  soil_centres: "soil_centres",
  crop_comparison: "compare",
  budget_planner: "budget",
  equipment_discovery: "rentals",
  delivery_tracking: "tracking",
  weather_forecast: "weather",
};

export const SENSITIVE_OPERATIONS = [
  "create_booking",
  "cancel_booking",
  "accept_quote",
  "update_farm",
  "save_budget",
  "upload_document",
  "delete_record",
  "mark_payment",
  "start_tracking_share",
] as const;
export type SensitiveOperation = (typeof SENSITIVE_OPERATIONS)[number];

export const PrefillValuesSchema = z.object({
  cropId: z.enum(["rice", "soybean", "onion", "cotton"]).optional(),
  season: z.enum(["kharif", "rabi", "summer"]).optional(),
  waterReliability: z.enum(["reliable", "moderate", "uncertain", "rainfed_only", "unknown"]).optional(),
  category: z.enum(["all", "tractor", "pump", "pipes", "generator"]).optional(),
  radiusKm: z.enum(["5", "10"]).optional(),
}).strict();

export const AgentActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("NAVIGATE"),
    screenId: z.enum(AGENT_SCREEN_IDS),
    fieldId: z.string().trim().min(1).max(64).optional(),
    reason: z.string().trim().max(180).optional(),
  }).strict(),
  z.object({
    type: z.literal("SCROLL_TO_SECTION"),
    screenId: z.enum(AGENT_SCREEN_IDS),
    sectionId: z.string().trim().min(1).max(64),
  }).strict(),
  z.object({
    type: z.literal("HIGHLIGHT_COMPONENT"),
    screenId: z.enum(AGENT_SCREEN_IDS),
    targetId: z.string().trim().min(1).max(64),
    instruction: z.string().trim().min(1).max(240),
    arrowDirection: z.enum(["up", "down", "left", "right"]).optional(),
  }).strict(),
  z.object({
    type: z.literal("OPEN_MODAL"),
    screenId: z.enum(AGENT_SCREEN_IDS),
    modalId: z.enum(AGENT_MODAL_IDS),
  }).strict(),
  z.object({
    type: z.literal("OPEN_REPORT"),
    reportId: z.string().trim().min(1).max(80),
    fieldId: z.string().trim().min(1).max(64),
  }).strict(),
  z.object({
    type: z.literal("PREFILL_FORM"),
    screenId: z.enum(AGENT_SCREEN_IDS),
    formId: z.enum(AGENT_FORM_IDS),
    values: PrefillValuesSchema,
    requiresReview: z.literal(true).default(true),
  }).strict(),
  z.object({
    type: z.literal("APPLY_RENTAL_FILTER"),
    category: z.enum(["all", "tractor", "pump", "pipes", "generator"]).optional(),
    radiusKm: z.enum(["5", "10"]).default("10"),
    transportMode: z.enum(["delivery_collection", "delivery_only", "collection_only", "self_pickup"]).optional(),
    view: z.enum(["list", "map"]).optional(),
  }).strict(),
  z.object({
    type: z.literal("OPEN_TRACKING"),
    bookingId: z.string().trim().min(1).max(80),
    leg: z.enum(["delivery", "collection"]).default("delivery"),
  }).strict(),
  z.object({
    type: z.literal("CHANGE_LANGUAGE"),
    locale: LocaleSchema,
  }).strict(),
  z.object({
    type: z.literal("OPEN_FARM_SELECTOR"),
    fieldId: z.string().trim().min(1).max(64).optional(),
  }).strict(),
  z.object({
    type: z.literal("SPEAK_RESPONSE"),
    text: z.string().trim().min(1).max(600),
    locale: LocaleSchema,
  }).strict(),
  z.object({
    type: z.literal("REQUEST_CONFIRMATION"),
    operation: z.enum(SENSITIVE_OPERATIONS),
    targetScreenId: z.enum(AGENT_SCREEN_IDS),
    summary: z.string().trim().min(1).max(240),
    requiresExplicitConfirm: z.literal(true),
  }).strict(),
]);

export type AgentAction = z.infer<typeof AgentActionSchema>;

const UNSAFE_TEXT_RE = /(javascript:|data:text\/html|<script|onerror=|onload=|eval\(|Function\(|child_process|http:\/\/|https:\/\/)/i;

export interface ActionValidationContext {
  activeFieldId: string;
  authorizedReportIds?: ReadonlySet<string> | readonly string[];
  authorizedBookingIds?: ReadonlySet<string> | readonly string[];
}

/**
 * Strictly validates and filters candidate agent actions against the approved registry,
 * active farm context, ownership sets, and non-executable safety rules.
 */
export function sanitizeAgentActions(rawActions: unknown, context: ActionValidationContext): {
  actions: AgentAction[];
  rejectedCount: number;
} {
  if (!Array.isArray(rawActions)) {
    return { actions: [], rejectedCount: rawActions == null ? 0 : 1 };
  }
  const accepted: AgentAction[] = [];
  let rejectedCount = 0;

  const authorizedReports = context.authorizedReportIds
    ? context.authorizedReportIds instanceof Set
      ? context.authorizedReportIds
      : new Set(context.authorizedReportIds)
    : undefined;
  const authorizedBookings = context.authorizedBookingIds
    ? context.authorizedBookingIds instanceof Set
      ? context.authorizedBookingIds
      : new Set(context.authorizedBookingIds)
    : undefined;

  for (const item of rawActions.slice(0, 8)) {
    const parsed = AgentActionSchema.safeParse(item);
    if (!parsed.success) {
      rejectedCount += 1;
      continue;
    }
    const action = parsed.data;
    const serialized = JSON.stringify(action);
    if (UNSAFE_TEXT_RE.test(serialized)) {
      rejectedCount += 1;
      continue;
    }

    if (action.type === "HIGHLIGHT_COMPONENT") {
      const reg = AGENT_TARGET_REGISTRY[action.targetId];
      if (!reg || reg.screenId !== action.screenId) {
        rejectedCount += 1;
        continue;
      }
    } else if (action.type === "SCROLL_TO_SECTION") {
      const expectedScreen = AGENT_SECTION_REGISTRY[action.sectionId];
      if (!expectedScreen || expectedScreen !== action.screenId) {
        rejectedCount += 1;
        continue;
      }
    } else if (action.type === "NAVIGATE" && action.fieldId && action.fieldId !== context.activeFieldId) {
      rejectedCount += 1;
      continue;
    } else if (action.type === "OPEN_REPORT") {
      if (action.fieldId !== context.activeFieldId || !authorizedReports?.has(action.reportId)) {
        rejectedCount += 1;
        continue;
      }
    } else if (action.type === "OPEN_TRACKING") {
      if (!authorizedBookings?.has(action.bookingId)) {
        rejectedCount += 1;
        continue;
      }
    }

    accepted.push(action);
  }

  return { actions: accepted, rejectedCount };
}
