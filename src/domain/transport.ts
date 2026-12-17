import { z } from "zod";
import type { RentalChargeBreakdown } from "./rental.js";

export const DEFAULT_RENTAL_RADIUS_KM = 10;
export const transportModes = ["delivery_collection", "delivery_only", "collection_only", "self_pickup"] as const;
export const TransportModeSchema = z.enum(transportModes);
export type TransportMode = z.infer<typeof TransportModeSchema>;
export type Coordinates = [longitude: number, latitude: number];

const money = z.number().int().min(0).max(10_000_000);
export const TransportPolicySchema = z.object({
  modes: z.array(TransportModeSchema).min(1).max(transportModes.length).refine((modes) => new Set(modes).size === modes.length),
  maxDeliveryRadiusKm: z.number().positive().max(50),
  deliveryBasePaise: money,
  deliveryPerKmPaise: money,
  collectionBasePaise: money,
  collectionPerKmPaise: money,
  equipmentWeightKg: z.number().positive().max(100_000).optional(),
  equipmentSize: z.string().trim().min(1).max(80).optional(),
  equipmentQuantity: z.number().int().positive().max(10000).optional(),
  vehicle: z.enum(["light_goods", "utility", "flatbed", "heavy_carrier", "owner_arranged"]).optional(),
});
export type TransportPolicy = z.infer<typeof TransportPolicySchema>;

export interface RouteLeg {
  distanceKm: number;
  minutes: number;
}

export interface RoadRoute {
  delivery: RouteLeg | null;
  collection: RouteLeg | null;
}

export interface TransportQuote {
  mode: TransportMode;
  maxDeliveryRadiusKm: number | null;
  pricingBasis: "fixed" | "road" | "straight_line" | "self_pickup";
  deliveryPaise: number;
  collectionPaise: number;
  deliveryDistanceKm: number | null;
  collectionDistanceKm: number | null;
  deliveryEtaMinutes: number | null;
  collectionEtaMinutes: number | null;
  details?: Pick<TransportPolicy, "equipmentWeightKg" | "equipmentSize" | "equipmentQuantity" | "vehicle">;
}

export function readCoordinates(point: unknown): Coordinates | null {
  if (!point || typeof point !== "object" || !("coordinates" in point)) return null;
  const coordinates = point.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length !== 2) return null;
  const [lon, lat] = coordinates;
  return typeof lon === "number" && typeof lat === "number" && Math.abs(lon) <= 180 && Math.abs(lat) <= 90
    ? [lon, lat]
    : null;
}

export function straightLineKm(from: Coordinates, to: Coordinates): number {
  // The same spherical radius MongoDB uses for GeoJSON distances.
  const radians = Math.PI / 180;
  const a = Math.sin((to[1] - from[1]) * radians / 2) ** 2 +
    Math.cos(from[1] * radians) * Math.cos(to[1] * radians) * Math.sin((to[0] - from[0]) * radians / 2) ** 2;
  return 6378.137 * 2 * Math.asin(Math.sqrt(Math.min(1, a)));
}

export function priceTransport(
  charges: RentalChargeBreakdown,
  policy: TransportPolicy | null,
  mode: TransportMode,
  distanceKm: number | null,
  route: RoadRoute | null,
): TransportQuote | null {
  if (!(policy?.modes ?? ["delivery_collection"]).includes(mode)) return null;
  const delivery = mode === "delivery_collection" || mode === "delivery_only";
  const collection = mode === "delivery_collection" || mode === "collection_only";
  const assisted = delivery || collection;
  const outboundKm = delivery ? route?.delivery?.distanceKm ?? distanceKm : null;
  const inboundKm = collection ? route?.collection?.distanceKm ?? distanceKm : null;
  if (policy && assisted && (distanceKm === null ||
    Math.max(distanceKm, outboundKm ?? 0, inboundKm ?? 0) > policy.maxDeliveryRadiusKm)) return null;

  const pricingBasis = !assisted ? "self_pickup" : !policy ? "fixed"
    : (!delivery || route?.delivery) && (!collection || route?.collection) ? "road" : "straight_line";
  // Use one disclosed pricing basis for both legs when routing only has one direction.
  const billableOutbound = pricingBasis === "road" ? outboundKm : distanceKm;
  const billableInbound = pricingBasis === "road" ? inboundKm : distanceKm;
  return {
    mode,
    maxDeliveryRadiusKm: policy?.maxDeliveryRadiusKm ?? null,
    pricingBasis,
    deliveryPaise: !delivery ? 0 : policy
      ? policy.deliveryBasePaise + Math.round(policy.deliveryPerKmPaise * (billableOutbound ?? 0))
      : charges.deliveryPaise,
    collectionPaise: !collection ? 0 : policy
      ? policy.collectionBasePaise + Math.round(policy.collectionPerKmPaise * (billableInbound ?? 0))
      : charges.returnPaise,
    deliveryDistanceKm: outboundKm,
    collectionDistanceKm: inboundKm,
    deliveryEtaMinutes: delivery ? route?.delivery?.minutes ?? null : null,
    collectionEtaMinutes: collection ? route?.collection?.minutes ?? null : null,
    details: policy ? { equipmentWeightKg: policy.equipmentWeightKg, equipmentSize: policy.equipmentSize,
      equipmentQuantity: policy.equipmentQuantity, vehicle: policy.vehicle } : undefined,
  };
}

export function indianLocalDate(date = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(date);
}
