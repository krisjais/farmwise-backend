import crypto from "node:crypto";
import type { ClientSession, Document } from "mongodb";
import { col } from "../db.js";
import { readCoordinates, straightLineKm, type Coordinates } from "../../domain/transport.js";
import { routeBetween } from "../../providers/routing.js";

export type TrackingLeg = "delivery" | "collection";
export type TrackingStatus = "pending" | "prepared" | "scheduled" | "started" | "en_route" | "arrived" | "handed_over" | "paused";
export const GPS_FRESH_MS = 30_000;
export const GPS_RETENTION_MS = 5 * 60_000;
export const SHARE_MS = 3 * 60 * 60_000;
const DAY = 86_400_000;

export class TrackingError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

export function availableLegs(booking: Document): TrackingLeg[] {
  switch (booking.transport?.mode) {
    case "delivery_collection": return ["delivery", "collection"];
    case "delivery_only": return ["delivery"];
    case "collection_only": return ["collection"];
    default: return [];
  }
}

export function canTrackLeg(booking: Document, leg: TrackingLeg) {
  return availableLegs(booking).includes(leg) && booking.state === (leg === "delivery" ? "CONFIRMED" : "ACTIVE");
}

export async function findParticipantBooking(id: string, userId: string, session?: ClientSession) {
  return col("bookings").findOne({ _id: id as any, $or: [{ renterId: userId }, { ownerId: userId }] }, { session });
}

export function trackingCursor(booking: Document, leg: TrackingLeg) {
  return `${booking.version}.${booking.tracking?.[leg]?.revision ?? 0}`;
}

type Destination = { coordinates: Coordinates; name: string };
export async function readDestination(booking: Document, session?: ClientSession): Promise<Destination | null> {
  const fixed = await col("rentalDestinations").findOne({ _id: booking._id, expiresAt: { $gt: new Date() } }, { session });
  if (fixed) return { coordinates: fixed.coordinates, name: fixed.name };
  if (!booking.fieldId) return null;
  const field = await col("fields").findOne({ _id: booking.fieldId, ownerId: booking.renterId }, { session });
  const coordinates = readCoordinates(field?.privatePoint);
  return coordinates ? { coordinates, name: String(field?.name ?? "") } : null;
}

export async function saveDestination(booking: Document, destination: Destination, session: ClientSession) {
  const until = Date.parse(`${booking.endDate}T00:00:00.000Z`);
  const expiresAt = new Date(Math.max(Date.now(), Number.isFinite(until) ? until : 0) + 7 * DAY);
  await col("rentalDestinations").updateOne(
    { _id: booking._id },
    { $setOnInsert: { ...destination, expiresAt } },
    { session, upsert: true },
  );
}

export async function eraseTrackingLocation(id: Document["_id"], session: ClientSession) {
  await col("rentalGps").deleteMany({ bookingId: String(id) }, { session });
  await col("rentalHandoverCodes").deleteMany({ bookingId: String(id) }, { session });
}

export function handoverHash(code: string, nonce: string) {
  return crypto.scryptSync(code, nonce, 32).toString("hex");
}

const routeCache = new Map<string, { expiresAt: number; result: ReturnType<typeof routeBetween> }>();
export function trackingRoute(from: Coordinates, to: Coordinates) {
  const key = `${from.map((n) => n.toFixed(4)).join(",")}:${to.join(",")}`;
  const cached = routeCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.result;
  if (routeCache.size >= 300) routeCache.delete(routeCache.keys().next().value!);
  const result = routeBetween(from, to);
  routeCache.set(key, { result, expiresAt: Date.now() + 20_000 });
  return result;
}

export async function trackingSnapshot(booking: Document, leg: TrackingLeg, userId: string, includeRoute = true) {
  const managed = booking.tracking?.[leg];
  const current = canTrackLeg(booking, leg);
  const operator = String(booking.ownerId) === userId;
  const active = current && ["started", "en_route"].includes(managed?.status) && managed.shareUntil > new Date();
  const point = active ? await col("rentalGps").findOne({
    _id: `${booking._id}:${leg}` as any, runId: managed.runId, expiresAt: { $gt: new Date() },
  }) : null;
  const fresh = point && Date.now() - point.receivedAt.getTime() <= GPS_FRESH_MS;
  const destination = current ? await readDestination(booking) : null;
  const road = fresh && destination && includeRoute ? await trackingRoute(point.coordinates, destination.coordinates) : null;
  let visible = current;
  // A slow route response must not resurrect coordinates after cancellation or stopping.
  if (active) {
    const latest = await findParticipantBooking(String(booking._id), userId);
    visible = Boolean(latest && canTrackLeg(latest, leg) && latest.tracking?.[leg]?.runId === managed.runId &&
      ["started", "en_route"].includes(latest.tracking?.[leg]?.status) && latest.tracking[leg].shareUntil > new Date());
    if (!visible && latest) return trackingSnapshot(latest, leg, userId, false);
  }
  const location = visible && point ? point : null;
  return {
    bookingId: String(booking._id), equipment: String(booking.assetTitle), bookingState: String(booking.state),
    role: operator ? "operator" : "renter", leg, legs: availableLegs(booking), enabled: current,
    demo: process.env.APP_MODE === "demo", status: active || !["started", "en_route"].includes(managed?.status)
      ? (managed?.status as TrackingStatus | undefined) ?? "pending" : "paused",
    sharing: visible && Boolean(active), runId: operator && visible && active ? String(managed.runId) : null,
    shareUntil: operator && visible && active ? managed.shareUntil as Date : null,
    gps: !visible || !active ? "off" : fresh ? "live" : point || managed.lastSignalAt ? "stale" : "waiting",
    destination: visible ? destination : null,
    vehicle: location ? { coordinates: location.coordinates, accuracyM: location.accuracyM } : null,
    lastUpdateAt: location?.receivedAt ?? managed?.lastSignalAt ?? null,
    remainingKm: visible && fresh && destination && location
      ? Math.round((road?.distanceKm ?? straightLineKm(location.coordinates, destination.coordinates)) * 10) / 10 : null,
    distanceKind: visible && fresh && destination && location ? road ? "road" : "straight_line" : null,
    etaMinutes: visible && fresh ? road?.minutes ?? null : null,
    path: visible && fresh ? road?.path ?? null : null,
    scheduledAt: managed?.scheduledAt ?? null,
    events: (managed?.events ?? []) as { status: TrackingStatus; at: Date }[],
    totalPaise: booking.eligibility?.totalPaise ?? null, payablePaise: booking.eligibility?.cashDuePaise ?? null,
    startDate: booking.startDate, endDate: booking.endDate, cursor: trackingCursor(booking, leg),
  };
}
