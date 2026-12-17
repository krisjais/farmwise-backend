import crypto from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { TransportModeSchema } from "../../domain/transport.js";
import { col, getClient } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { equipmentPoint, getRentalField } from "../services/rentals.js";
import {
  availableLegs, canTrackLeg, findParticipantBooking, GPS_RETENTION_MS, handoverHash, readDestination, saveDestination,
  SHARE_MS, trackingCursor, TrackingError, trackingRoute, trackingSnapshot, type TrackingStatus,
} from "../services/tracking.js";

export const trackingRouter = Router();
const legSchema = z.enum(["delivery", "collection"]);
const routeParams = z.object({ id: z.string().min(1).max(100), leg: legSchema });
const actions = z.discriminatedUnion("action", [
  z.object({ action: z.literal("prepare") }),
  z.object({ action: z.literal("schedule"), scheduledAt: z.string().datetime() }),
  z.object({ action: z.literal("start"), consent: z.literal(true) }),
  z.object({ action: z.literal("stop") }),
  z.object({ action: z.literal("arrive") }),
  z.object({ action: z.literal("confirm"), code: z.string().regex(/^\d{6}$/).optional() }),
]);
const gpsSchema = z.object({
  runId: z.string().uuid(), latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
  capturedAt: z.number().int().positive(), accuracyM: z.number().positive().max(150),
});

function failure(req: Request, res: Response, next: NextFunction, error: unknown) {
  if (!(error instanceof TrackingError)) return next(error);
  return res.status(error.status).json({ error: {
    code: error.code, message: error.code, requestId: req.requestId, retryable: error.status === 409 || error.status === 429,
  } });
}

function params(req: Request) {
  const result = routeParams.safeParse(req.params);
  if (!result.success) throw new TrackingError(404, "NOT_FOUND");
  return result.data;
}

trackingRouter.get("/delivery-notifications", requireAuth, async (req, res, next) => {
  try {
    const bookings = await col("bookings").find({ renterId: req.user!.id, "tracking": { $exists: true } }, {
      projection: { _id: 1, assetTitle: 1, tracking: 1, state: 1, "transport.mode": 1 },
    }).sort({ updatedAt: -1 }).limit(20).toArray();
    const updates = bookings.flatMap((booking) => availableLegs(booking).flatMap((leg) => {
      const events = (booking.tracking?.[leg]?.events ?? []) as { status: TrackingStatus; at: Date }[];
      return events.slice(-5).map(({ status, at }) => ({ bookingId: String(booking._id), equipment: String(booking.assetTitle),
        leg, status, at, canOpenTracking: canTrackLeg(booking, leg) }));
    })).sort((first, second) => second.at.getTime() - first.at.getTime()).slice(0, 12);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ updates });
  } catch (error) { next(error); }
});

trackingRouter.use("/bookings/:id/tracking", (_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
});

trackingRouter.get("/bookings/:id/tracking/:leg", requireAuth, async (req, res, next) => {
  try {
    const { id, leg } = params(req);
    let booking = await findParticipantBooking(id, req.user!.id);
    if (!booking) throw new TrackingError(404, "NOT_FOUND");
    // Conditional long polling reuses cookie and bearer auth across both clients.
    const deadline = Date.now() + 10_000;
    while (req.query.after === trackingCursor(booking, leg) && Date.now() < deadline && !res.destroyed) {
      await wait(900);
      if (res.destroyed) return;
      booking = await findParticipantBooking(id, req.user!.id);
      if (!booking) throw new TrackingError(404, "NOT_FOUND");
    }
    if (!res.destroyed) res.json(await trackingSnapshot(booking, leg, req.user!.id));
  } catch (error) { failure(req, res, next, error); }
});

trackingRouter.post("/bookings/:id/tracking/:leg/code", requireAuth, async (req, res, next) => {
  try {
    const { id, leg } = params(req);
    const booking = await findParticipantBooking(id, req.user!.id);
    if (!booking) throw new TrackingError(404, "NOT_FOUND");
    if (booking.renterId !== req.user!.id) throw new TrackingError(403, "TRACKING_FORBIDDEN");
    if (!canTrackLeg(booking, leg) || booking.tracking?.[leg]?.status !== "arrived") throw new TrackingError(409, "TRACKING_STATE");
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    const nonce = crypto.randomBytes(16).toString("hex");
    const expiresAt = new Date(Date.now() + 5 * 60_000);
    await col("rentalHandoverCodes").replaceOne({ _id: `${id}:${leg}` as any }, {
      bookingId: id, nonce, digest: handoverHash(code, nonce), expiresAt, bookingVersion: booking.version, attempts: 0,
    }, { upsert: true });
    res.json({ code, expiresAt });
  } catch (error) { failure(req, res, next, error); }
});

trackingRouter.post("/bookings/:id/tracking/:leg/actions", requireAuth, async (req, res, next) => {
  try {
    const { id, leg } = params(req);
    const parsed = actions.safeParse(req.body);
    if (!parsed.success) throw new TrackingError(422, "TRACKING_INPUT");
    const intent = parsed.data;
    const userId = req.user!.id;
    const result = await getClient().withSession((session) => session.withTransaction(async () => {
      const booking = await findParticipantBooking(id, userId, session);
      if (!booking) throw new TrackingError(404, "NOT_FOUND");
      const operator = booking.ownerId === userId;
      if (!operator && intent.action !== "confirm") throw new TrackingError(403, "TRACKING_FORBIDDEN");
      if (!canTrackLeg(booking, leg)) throw new TrackingError(409, "TRACKING_STATE");
      const state = booking.tracking?.[leg];
      const now = new Date();
      const status = state?.status ?? "pending";
      const prefix = `tracking.${leg}`;
      const fields: Record<string, unknown> = { updatedAt: now };
      let target: TrackingStatus;
      if (intent.action === "prepare" && leg === "delivery" && status === "pending") {
        target = "prepared";
      } else if (intent.action === "schedule" && leg === "collection" && ["pending", "scheduled"].includes(status)) {
        const scheduledAt = new Date(intent.scheduledAt);
        if (scheduledAt < now) throw new TrackingError(422, "TRACKING_SCHEDULE");
        fields[`${prefix}.scheduledAt`] = scheduledAt;
        target = "scheduled";
      } else if (intent.action === "start" && (["prepared", "scheduled", "paused"].includes(status) ||
        (["started", "en_route"].includes(status) && state?.shareUntil <= now))) {
        const destination = await readDestination(booking, session);
        if (!destination) throw new TrackingError(422, "FARM_PIN_REQUIRED");
        await saveDestination(booking, destination, session);
        fields[`${prefix}.runId`] = crypto.randomUUID();
        fields[`${prefix}.shareUntil`] = new Date(now.getTime() + SHARE_MS);
        fields[`${prefix}.lastSignalAt`] = null;
        target = "started";
      } else if (intent.action === "stop" && ["started", "en_route", "paused"].includes(status)) {
        target = "paused";
      } else if (intent.action === "arrive" && ["started", "en_route", "paused"].includes(status)) {
        target = "arrived";
      } else if (intent.action === "confirm" && status === "arrived") {
        if (operator) {
          const codeFilter = { _id: `${id}:${leg}` as any, expiresAt: { $gt: now }, attempts: { $lt: 5 }, bookingVersion: booking.version };
          const challenge = await col("rentalHandoverCodes").findOne(codeFilter, { session });
          if (!challenge || !intent.code) throw new TrackingError(422, "TRACKING_CODE_REQUIRED");
          if (!crypto.timingSafeEqual(Buffer.from(challenge.digest, "hex"), Buffer.from(handoverHash(intent.code, challenge.nonce), "hex"))) {
            await col("rentalHandoverCodes").updateOne(codeFilter, { $inc: { attempts: 1 } }, { session });
            return null;
          }
        }
        await col("rentalHandoverCodes").deleteOne({ _id: `${id}:${leg}` as any }, { session });
        if (leg === "delivery") fields.state = "ACTIVE";
        target = "handed_over";
      } else {
        throw new TrackingError(409, "TRACKING_STATE");
      }
      fields[`${prefix}.status`] = target;
      if (target !== "started") {
        fields[`${prefix}.shareUntil`] = null;
        fields[`${prefix}.runId`] = null;
      }
      await col("rentalGps").deleteOne({ _id: `${id}:${leg}` as any }, { session });
      const updated = await col("bookings").findOneAndUpdate({ _id: booking._id, version: booking.version, state: booking.state }, {
        $set: fields,
        $inc: { version: 1, [`${prefix}.revision`]: 1 },
        $push: {
          [`${prefix}.events`]: { $each: [{ status: target, at: now }], $slice: -30 },
          history: { state: fields.state ?? booking.state, actorId: userId, at: now.toISOString(), note: `${leg} ${target}` },
        } as any,
      }, { session, returnDocument: "after" });
      if (!updated) throw new TrackingError(409, "TRACKING_STATE");
      return updated;
    }));
    if (!result) throw new TrackingError(422, "TRACKING_CODE_INVALID");
    res.json(await trackingSnapshot(result, leg, userId, false));
  } catch (error) { failure(req, res, next, error); }
});

trackingRouter.post("/bookings/:id/tracking/:leg/location", requireAuth, async (req, res, next) => {
  try {
    const { id, leg } = params(req);
    const parsed = gpsSchema.safeParse(req.body);
    if (!parsed.success) throw new TrackingError(422, "GPS_INVALID");
    const now = new Date();
    const gps = parsed.data;
    if (gps.capturedAt < now.getTime() - 90_000 || gps.capturedAt > now.getTime() + 15_000) throw new TrackingError(422, "GPS_INVALID");
    await getClient().withSession((session) => session.withTransaction(async () => {
      const booking = await findParticipantBooking(id, req.user!.id, session);
      if (!booking) throw new TrackingError(404, "NOT_FOUND");
      if (booking.ownerId !== req.user!.id) throw new TrackingError(403, "TRACKING_FORBIDDEN");
      const prefix = `tracking.${leg}`;
      const share = booking.tracking?.[leg];
      if (!canTrackLeg(booking, leg) || !["started", "en_route"].includes(share?.status) ||
        share.runId !== gps.runId || !(share.shareUntil > now)) throw new TrackingError(409, "TRACKING_STOPPED");
      const filter = { _id: `${id}:${leg}` as any };
      const old = await col("rentalGps").findOne(filter, { session });
      if (old && (old.capturedAt >= gps.capturedAt || now.getTime() - old.receivedAt.getTime() < 2_500)) return;
      const update = await col("bookings").updateOne(
        { _id: booking._id, state: booking.state, version: booking.version, [`${prefix}.runId`]: gps.runId },
        { $inc: { [`${prefix}.revision`]: 1 }, $set: { [`${prefix}.status`]: "en_route", [`${prefix}.lastSignalAt`]: now },
          ...(share.status === "started" ? { $push: { [`${prefix}.events`]: { $each: [{ status: "en_route", at: now }], $slice: -30 } } as any } : {}) },
        { session },
      );
      if (!update.matchedCount) throw new TrackingError(409, "TRACKING_STOPPED");
      await col("rentalGps").replaceOne(filter, {
        bookingId: id, runId: gps.runId, coordinates: [gps.longitude, gps.latitude],
        accuracyM: gps.accuracyM, capturedAt: gps.capturedAt, receivedAt: now, expiresAt: new Date(now.getTime() + GPS_RETENTION_MS),
      }, { session, upsert: true });
    }));
    res.sendStatus(204);
  } catch (error) { failure(req, res, next, error); }
});

trackingRouter.get("/assets/:id/route-preview", requireAuth, async (req, res, next) => {
  try {
    const fieldId = typeof req.query.fieldId === "string" ? req.query.fieldId : "";
    const [asset, field] = await Promise.all([
      col("assets").findOne({ _id: req.params.id as any, moderationState: "published" }),
      col("fields").findOne({ _id: fieldId as any, ownerId: req.user!.id }),
    ]);
    if (!asset || !field) throw new TrackingError(404, "NOT_FOUND");
    const origin = getRentalField(field).coordinates;
    const point = equipmentPoint(asset);
    const mode = TransportModeSchema.safeParse(req.query.transportMode);
    const outward = mode.success && ["collection_only", "self_pickup"].includes(mode.data);
    const road = origin && point ? await trackingRoute(outward ? origin : point, outward ? point : origin) : null;
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ road });
  } catch (error) { failure(req, res, next, error); }
});
