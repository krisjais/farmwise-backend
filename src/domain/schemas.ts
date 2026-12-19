import { z } from "zod";

export const LocaleSchema = z.enum(["en-IN", "hi-IN", "mr-IN"]);
export type LocaleCode = z.infer<typeof LocaleSchema>;

export const RoleSchema = z.enum(["farmer", "owner", "reviewer", "admin"]);
export type UserRole = z.infer<typeof RoleSchema>;

export const BookingStateSchema = z.enum([
  "REQUESTED",
  "CONFIRMED",
  "DECLINED",
  "EXPIRED",
  "CANCELLED",
  "ACTIVE",
  "RETURNED",
  "COMPLETED",
  "DISPUTED",
]);
export type BookingState = z.infer<typeof BookingStateSchema>;

export const PaymentAckSchema = z.enum([
  "unreported",
  "renter_reported",
  "owner_confirmed",
  "disputed",
]);
export type PaymentAckStatus = z.infer<typeof PaymentAckSchema>;

export const ResolveLocationSchema = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  accuracyM: z.number().min(0).max(100000).optional(),
  mode: z.enum(["pin", "gps"]).default("pin"),
});

export const CreateFieldSchema = z.object({
  name: z.string().trim().min(1).max(80),
  villageCode: z.string().trim().min(1).max(32),
  area: z.number().positive(),
  areaUnit: z.enum(["acre", "ha"]),
  season: z.enum(["kharif", "rabi", "summer"]),
  waterSource: z.string().trim().min(1).max(60),
  waterReliability: z.enum(["reliable", "moderate", "uncertain", "rainfed_only", "unknown"]),
  drainage: z.enum(["well_drained", "moderate", "poor", "waterlogging_prone", "unknown"]),
  budgetPaise: z.number().int().min(0).optional(),
  previousCrop: z.string().trim().max(60).optional(),
  plannedCrop: z.string().trim().max(60).optional(),
  savePin: z.boolean().optional(),
  point: z
    .object({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      accuracyM: z.number().min(0).optional(),
    })
    .optional(),
});

export const UpdateFieldSchema = z.object({
  version: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(80).optional(),
  villageCode: z.string().trim().min(1).max(32).optional(),
  area: z.number().positive().optional(),
  areaUnit: z.enum(["acre", "ha"]).optional(),
  season: z.enum(["kharif", "rabi", "summer"]).optional(),
  waterSource: z.string().trim().min(1).max(60).optional(),
  waterReliability: z.enum(["reliable", "moderate", "uncertain", "rainfed_only", "unknown"]).optional(),
  drainage: z.enum(["well_drained", "moderate", "poor", "waterlogging_prone", "unknown"]).optional(),
  previousCrop: z.string().trim().max(60).nullable().optional(),
  plannedCrop: z.string().trim().max(60).nullable().optional(),
  savePin: z.boolean().optional(),
  forgetLocation: z.boolean().optional(),
  point: z
    .object({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      accuracyM: z.number().min(0).optional(),
    })
    .nullable()
    .optional(),
});

export const AskAssistantSchema = z.object({
  message: z.string().trim().min(1, "Enter a question for FarmWise AI.").max(500, "Keep questions under 500 characters."),
  language: LocaleSchema.optional(),
  fieldId: z.string().trim().min(1).max(64),
  reportId: z.string().trim().min(1).max(80).optional(),
  conversationId: z.string().trim().min(1).max(80).optional(),
  dashboardVersion: z.string().trim().max(120).optional(),
  mode: z.enum(["auto", "local_summary"]).default("auto"),
  interactionMode: z.enum(["assistant", "agent"]).default("agent"),
});

export const CreateSoilTestSchema = z.object({
  property: z.enum(["ph_water", "organic_carbon", "nitrogen", "phosphorus", "potassium"]),
  value: z.number(),
  unit: z.enum(["pH", "g/kg", "pct", "kg/ha", "mg/kg"]),
  depthCm: z.tuple([z.number().min(0), z.number().positive()]),
  testDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  labName: z.string().trim().min(1).max(100),
});

export const CompareCropsSchema = z.object({
  fieldId: z.string().min(1),
  season: z.enum(["kharif", "rabi", "summer"]),
  cropIds: z.array(z.string().min(1)).min(1).max(3),
  locale: LocaleSchema.default("en-IN"),
});

export const CostLineSchema = z.object({
  id: z.string().min(1),
  category: z.enum([
    "seed",
    "labour",
    "inputs",
    "irrigation",
    "equipment_estimate",
    "equipment_rental",
    "transport",
    "other",
  ]),
  label: z.string().trim().min(1).max(120),
  amountPaise: z.number().int().min(0),
  active: z.boolean(),
  isActual: z.boolean().optional(),
  equipmentCategory: z.enum(["tractor", "pump", "pipes", "generator"]).optional(),
  linkedBookingId: z.string().optional(),
  replacesLineId: z.string().optional(),
  isFamilyLabourOrLand: z.boolean().optional(),
});

export const CreatePlanSchema = z.object({
  fieldId: z.string().min(1),
  cropId: z.string().min(1),
  name: z.string().trim().min(1).max(100),
  expectedSaleableQuintals: z.number().min(0),
  expectedPricePerQuintalPaise: z.number().int().min(0),
  costLines: z.array(CostLineSchema),
});

export const CreateBookingSchema = z.object({
  quoteId: z.string().min(1),
  planId: z.string().optional(),
  replaceLineId: z.string().optional(),
  termsVersion: z.number().int().positive(),
  consentAccepted: z.literal(true),
});

export const BookingActionSchema = z.object({
  action: z.enum(["accept", "decline", "cancel", "handover", "return", "payment_renter_reported", "payment_owner_confirmed"]),
  expectedVersion: z.number().int().positive(),
  reason: z.string().trim().max(300).optional(),
});
