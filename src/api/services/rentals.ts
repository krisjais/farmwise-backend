import type { Document } from "mongodb";
import { enumerateLocalDates, evaluateRentalEligibility, type BenchmarkQuote, type CostLine, type RentalChargeBreakdown } from "../../domain/index.js";
import {
  DEFAULT_RENTAL_RADIUS_KM, readCoordinates, priceTransport, straightLineKm, TransportPolicySchema,
  type Coordinates, type RoadRoute, type TransportMode,
} from "../../domain/transport.js";
import { roadRoutesToField } from "../../providers/routing.js";
import { getVillageByCode } from "../../providers/lgd.js";
import { col } from "../db.js";

const MAX_RENTAL_DAYS = 90;
const ONE_DAY_MS = 86_400_000;

export function rentalDates(start: unknown, end: unknown): string[] | null {
  if (typeof start !== "string" || typeof end !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return null;
  const startDate = new Date(`${start}T00:00:00.000Z`);
  const endDate = new Date(`${end}T00:00:00.000Z`);
  const days = (endDate.getTime() - startDate.getTime()) / ONE_DAY_MS;
  if (!(days >= 1 && days <= MAX_RENTAL_DAYS) ||
    startDate.toISOString().slice(0, 10) !== start || endDate.toISOString().slice(0, 10) !== end) return null;
  return enumerateLocalDates(start, end);
}

export function getRentalField(field: Document) {
  const saved = readCoordinates(field.privatePoint) ?? readCoordinates(field.coordinates);
  const village = field.villageCode ? getVillageByCode(String(field.villageCode)) : undefined;
  const villageCoords: Coordinates | null = village ? [village.centroid.lon, village.centroid.lat] : null;
  return { id: String(field._id), name: String(field.name ?? ""), coordinates: saved ?? villageCoords };
}

export function getRentalFieldMeta(field: Document) {
  const saved = readCoordinates(field.privatePoint) ?? readCoordinates(field.coordinates);
  const village = field.villageCode ? getVillageByCode(String(field.villageCode)) : undefined;
  return {
    hasSavedPin: Boolean(saved),
    villageName: village?.nameEn ?? null,
  };
}

type RentalField = ReturnType<typeof getRentalField>;
export const confirmedRentalStates = ["CONFIRMED", "ACTIVE", "RETURNED", "COMPLETED"];

export function unassignedRentalFilter(ownerId: string, fieldId: string) {
  return { renterId: ownerId, fieldId, planId: null, state: { $in: confirmedRentalStates } };
}

export function rentalExpenseLine(booking: Document): CostLine {
  return {
    id: `rental_${booking._id}`, linkedBookingId: String(booking._id), active: true,
    category: "equipment_rental", label: `${booking.assetTitle} (Confirmed Rental)`,
    amountPaise: Number(booking.eligibility?.totalPaise ?? 0),
  };
}

export interface DiscoveryOptions {
  field?: RentalField;
  fieldMeta?: { hasSavedPin: boolean; villageName: string | null };
  category?: string;
  includeHeldFor?: string;
  radiusKm?: number;
  dates?: string[];
  availabilityDates?: string[];
  maxPayablePaise?: number;
  transportMode?: TransportMode;
  sortBy?: string;
}

export function rentalSearchFromMessage(message: string): Pick<DiscoveryOptions, "category" | "radiusKm" | "dates" | "transportMode" | "maxPayablePaise"> | undefined {
  if (!/equip|rental|rent|tractor|pipe|pump|generator|kiraya|भाड|किराया|उपकरण|पंप|अवजार/i.test(message)) return undefined;
  const category = /pump|पंप/i.test(message) ? "pump" : /pipe|पाईप|पाइप/i.test(message) ? "pipes"
    : /tractor|ट्रैक्टर|ट्रॅक्टर/i.test(message) ? "tractor" : /generator|जनरेटर/i.test(message) ? "generator" : undefined;
  const radius = message.match(/\b(5|10|15|25|50)\s*(?:km\b|किमी)/i);
  const dates = message.match(/\d{4}-\d{2}-\d{2}/g);
  const maxPrice = message.match(/(?:under|below|up to|max(?:imum)?)\s*(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d{1,2})?)/i);
  return {
    category, radiusKm: radius ? Number(radius[1]) : undefined,
    dates: dates?.length === 2 ? rentalDates(dates[0], dates[1]) ?? undefined : undefined,
    transportMode: /self[ -]?pickup|pick it up/i.test(message) ? "self_pickup"
      : /delivery only/i.test(message) ? "delivery_only"
      : /collection only/i.test(message) ? "collection_only"
      : /delivery and collection|deliver and collect/i.test(message) ? "delivery_collection" : undefined,
    maxPayablePaise: maxPrice && !radius ? Math.round(Number(maxPrice[1].replaceAll(",", "")) * 100) : undefined,
  };
}

export function getTransportPolicy(asset: Document) {
  const parsed = TransportPolicySchema.safeParse(asset.transportPolicy);
  return parsed.success ? parsed.data : null;
}

export function equipmentPoint(asset: Document): Coordinates | null {
  const point = readCoordinates(asset.publicLocation);
  if (point) return [Math.round(point[0] * 100) / 100, Math.round(point[1] * 100) / 100];
  const village = getVillageByCode(String(asset.villageCode ?? ""));
  return village ? [Math.round(village.centroid.lon * 100) / 100, Math.round(village.centroid.lat * 100) / 100] : null;
}

export function rentalOptions(
  asset: Document, days: number, distance: number | null, route: RoadRoute | null, mode?: TransportMode,
) {
  const policy = getTransportPolicy(asset);
  const charges = { ...asset.charges as RentalChargeBreakdown, chargeableUnits: days };
  const benchmarks = (asset.comparableQuotes ?? []) as BenchmarkQuote[];
  const options = (policy?.modes ?? ["delivery_collection"] as const).flatMap((option) => {
    if (mode && mode !== option) return [];
    const transport = priceTransport(charges, policy, option, distance, route);
    if (!transport) return [];
    const pricedCharges = { ...charges, deliveryPaise: transport.deliveryPaise, returnPaise: transport.collectionPaise };
    return [{ transport, charges: pricedCharges, eligibility: evaluateRentalEligibility(pricedCharges, benchmarks) }];
  });
  return options;
}

export async function quoteRental(asset: Document, days: number, field?: RentalField, mode?: TransportMode) {
  const point = equipmentPoint(asset);
  const origin = field?.coordinates;
  const distance = point && origin ? straightLineKm(origin, point) : null;
  const routes = point && origin ? await roadRoutesToField(origin, [point]) : null;
  const route = point ? routes?.get(point.join(",")) ?? null : null;
  const options = rentalOptions(asset, days, distance, route, mode);
  const offer = options.find((option) => option.eligibility.eligible) ?? options[0];
  return { offer, distance, route };
}

export async function discoverRentals(options: DiscoveryOptions = {}) {
  const origin = options.field?.coordinates;
  const radiusKm = options.radiusKm ?? DEFAULT_RENTAL_RADIUS_KM;
  const query: Document = options.includeHeldFor
    ? { listingType: { $ne: "sale" }, $or: [{ moderationState: "published" }, { ownerId: options.includeHeldFor }] }
    : { listingType: { $ne: "sale" }, moderationState: "published" };
  if (options.category && options.category !== "all") query.category = options.category;

  let docs: Document[];
  if (origin) {
    const [indexed, legacy] = await Promise.all([
      col("assets").aggregate([
        { $geoNear: { near: { type: "Point", coordinates: origin }, key: "publicLocation", distanceField: "rentalDistanceM", maxDistance: radiusKm * 1000 + 900, spherical: true, query } },
      ]).toArray(),
      col("assets").find({ ...query, publicLocation: null, villageCode: { $exists: true } }).toArray(),
    ]);
    const recovered = [...indexed, ...legacy].flatMap((asset) => {
      const point = equipmentPoint(asset);
      if (!point) return [];
      const rentalDistanceM = straightLineKm(origin, point) * 1000;
      return rentalDistanceM <= radiusKm * 1000 ? [{ ...asset, rentalDistanceM }] : [];
    });
    docs = recovered.sort((a, b) => a.rentalDistanceM - b.rentalDistanceM);
  } else {
    docs = await col("assets").find(query).toArray();
  }
  const checkedDays = options.availabilityDates ?? options.dates;
  const slots = checkedDays?.length && docs.length
    ? await col("slots").find({ assetId: { $in: docs.map((doc) => String(doc._id)) }, localDate: { $in: checkedDays } }).project({ assetId: 1, localDate: 1 }).toArray()
    : [];
  const reserved = new Map<string, Set<string>>();
  for (const slot of slots) {
    const assetId = String(slot.assetId);
    const dates = reserved.get(assetId) ?? new Set<string>();
    dates.add(String(slot.localDate));
    reserved.set(assetId, dates);
  }
  const eligibleDocs = docs.filter((doc) => !options.dates?.some((date) => reserved.get(String(doc._id))?.has(date)));
  const points = eligibleDocs.map(equipmentPoint).filter((point): point is Coordinates => point !== null);
  const routes = origin ? await roadRoutesToField(origin, points) : null;

  const rows = eligibleDocs.flatMap((asset) => {
    const policy = getTransportPolicy(asset);
    const coordinates = equipmentPoint(asset);
    const distance = typeof asset.rentalDistanceM === "number" ? asset.rentalDistanceM / 1000 : null;
    const route = coordinates ? routes?.get(coordinates.join(",")) ?? null : null;
    const days = options.dates?.length ?? 1;
    const offers = rentalOptions(asset, days, distance, route, options.transportMode);
    const candidates = options.maxPayablePaise === undefined ? [...offers]
      : offers.filter((offer) => offer.eligibility.cashDuePaise <= options.maxPayablePaise!);
    if (options.sortBy === "price") candidates.sort((a, b) => a.eligibility.cashDuePaise - b.eligibility.cashDuePaise);
    const offer = candidates.find((candidate) => candidate.eligibility.eligible) ?? candidates[0];
    if (!offer && (origin || options.transportMode || options.maxPayablePaise !== undefined)) return [];

    // A public catalogue can still show the base rate for a listing that needs a saved farm pin.
    const charges = offer?.charges ?? { ...asset.charges as RentalChargeBreakdown, chargeableUnits: days };
    const eligibility = offer?.eligibility ?? evaluateRentalEligibility(charges, (asset.comparableQuotes ?? []) as BenchmarkQuote[]);
    const id = String(asset._id);
    const roundKm = (km?: number | null) => km == null ? null : Math.round(km * 10) / 10;
    return [{
      id, ownerId: asset.ownerId, ownerName: asset.ownerName, title: asset.title,
      category: asset.category, specs: asset.specs ?? {}, villageCode: asset.villageCode,
      villageName: asset.villageName, photoUrl: asset.photoUrl, moderationState: asset.moderationState,
      termsVersion: asset.termsVersion, charges, eligibility,
      distanceKm: roundKm(distance), distanceKind: distance === null ? null : "straight_line_km" as const,
      distanceBand: distance === null ? null : distance <= 5 ? "0–5 km" : distance <= 10 ? "5–10 km" : "Beyond 10 km",
      roadDistanceKm: roundKm(offer?.transport.mode === "self_pickup" || offer?.transport.mode === "collection_only"
        ? route?.collection?.distanceKm : route?.delivery?.distanceKm),
      deliveryEtaMinutes: offer?.transport.deliveryEtaMinutes ?? null,
      transport: offer?.transport ?? null, transportPolicy: policy,
      transportModes: offers.length ? offers.map((option) => option.transport.mode) : policy?.modes ?? [],
      publicLocation: coordinates ? { type: "Point" as const, coordinates } : null,
      reservedDates: [...(reserved.get(id) ?? [])].sort(),
      isDemoListing: Boolean(asset.isDemoListing) || ["u_suresh", "u_kiran", "u_bidkin_owner"].includes(String(asset.ownerId)) || id.startsWith("asset_demo_"),
    }];
  });

  if (options.sortBy === "price") rows.sort((a, b) => a.eligibility.cashDuePaise - b.eligibility.cashDuePaise);
  if (options.sortBy === "savings") rows.sort((a, b) => b.eligibility.savingPct - a.eligibility.savingPct);
  return {
    assets: rows,
    missingEquipmentLocations: Array.isArray(docs) && options.includeHeldFor
      ? rows.filter((row) => row.ownerId === options.includeHeldFor && !row.publicLocation).length : undefined,
    referenceField: options.field ? {
      ...options.field, distanceKind: origin ? "straight_line_km" : null,
      locationKind: origin
        ? options.fieldMeta?.hasSavedPin === false
          ? "village_centroid"
          : "farmland_pin"
        : "missing_farm_pin",
      ...(options.fieldMeta?.villageName ? { villageName: options.fieldMeta.villageName } : {}),
    } : null,
    radiusKm: origin ? radiusKm : null,
  };
}
