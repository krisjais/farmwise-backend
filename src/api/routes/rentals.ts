import crypto from "node:crypto";
import { Router } from "express";
import {
  BookingActionSchema,
  CreateBookingSchema,
  applyConfirmedRentalToCostLines,
  enumerateLocalDates,
  evaluateRentalEligibility,
  formatINR,
  revertCancelledRentalInCostLines,
  type BenchmarkQuote,
  type CostLine,
  type RentalChargeBreakdown,
} from "../../domain/index.js";
import { getVillageByCode } from "../../providers/index.js";
import { col, getClient } from "../db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

export const rentalsRouter = Router();

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
}

// Public search for eligible rental equipment (accepts optional fieldId for distance calculation)
rentalsRouter.get("/assets", async (req, res, next) => {
  try {
    const category = typeof req.query.category === "string" ? req.query.category : undefined;
    const includeHeld = req.query.includeHeld === "true" && Boolean(req.user);
    const fieldId = typeof req.query.fieldId === "string" ? req.query.fieldId.trim() : "";
    const maxDistanceRaw = typeof req.query.maxDistanceKm === "string" ? Number(req.query.maxDistanceKm) : NaN;
    const maxDistanceKm = Number.isFinite(maxDistanceRaw) && maxDistanceRaw > 0 ? maxDistanceRaw : null;
    const sortBy = typeof req.query.sortBy === "string" ? req.query.sortBy : "";

    let refLat: number | null = null;
    let refLon: number | null = null;
    let refFieldName: string | null = null;

    if (fieldId) {
      if (!req.user) {
        res.status(401).json({
          error: { code: "UNAUTHENTICATED", requestId: req.requestId, retryable: false, message: "Sign in to compute distance from your active farm." },
        });
        return;
      }
      const field = await col("fields").findOne({ _id: fieldId as any, ownerId: req.user.id });
      if (!field) {
        res.status(404).json({
          error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Selected farm was not found." },
        });
        return;
      }
      const village = getVillageByCode(String(field.villageCode));
      const pinCoords = field.privatePoint?.coordinates as [number, number] | undefined;
      refLat = pinCoords ? pinCoords[1] : village?.centroid.lat ?? null;
      refLon = pinCoords ? pinCoords[0] : village?.centroid.lon ?? null;
      refFieldName = String(field.name ?? village?.nameEn ?? "");
    }

    const filter: Record<string, unknown> = includeHeld
      ? { $or: [{ moderationState: "published" }, { ownerId: req.user?.id }] }
      : { moderationState: "published" };

    if (category && category !== "all") {
      filter.category = category;
    }

    const docs = await col("assets").find(filter).toArray();
    let assets = docs.map((a) => {
      const charges = a.charges as RentalChargeBreakdown;
      const quotes = (a.comparableQuotes ?? []) as BenchmarkQuote[];
      const eligibility = evaluateRentalEligibility(charges, quotes);
      const assetCoords = a.publicLocation?.coordinates as [number, number] | undefined;
      const distanceKm =
        refLat !== null && refLon !== null && assetCoords
          ? haversineKm(refLat, refLon, assetCoords[1], assetCoords[0])
          : null;
      const isDemoListing =
        Boolean(a.isDemoListing) ||
        a.ownerId === "u_suresh" ||
        a.ownerId === "u_kiran" ||
        String(a._id).startsWith("asset_demo_");

      return {
        id: String(a._id),
        ownerId: a.ownerId,
        ownerName: a.ownerName,
        title: a.title,
        category: a.category,
        specs: a.specs,
        villageCode: a.villageCode,
        villageName: a.villageName,
        photoUrl: a.photoUrl,
        moderationState: a.moderationState,
        termsVersion: a.termsVersion,
        distanceKm,
        distanceKind: distanceKm !== null ? ("straight_line_km" as const) : null,
        isDemoListing,
        charges,
        eligibility: {
          ...eligibility,
          // Keep supplier names private to reviewers!
        },
      };
    });

    if (maxDistanceKm !== null && refLat !== null) {
      assets = assets.filter((a) => a.distanceKm !== null && a.distanceKm <= maxDistanceKm);
    }

    if (sortBy === "distance" || (!sortBy && refLat !== null)) {
      assets.sort((a, b) => (a.distanceKm ?? Number.MAX_SAFE_INTEGER) - (b.distanceKm ?? Number.MAX_SAFE_INTEGER));
    } else if (sortBy === "price") {
      assets.sort((a, b) => a.eligibility.totalPaise - b.eligibility.totalPaise);
    } else if (sortBy === "savings") {
      assets.sort((a, b) => b.eligibility.savingPct - a.eligibility.savingPct);
    }

    res.json({
      assets,
      referenceField: fieldId ? { id: fieldId, name: refFieldName, distanceKind: "straight_line_km" } : null,
    });
  } catch (err) {
    next(err);
  }
});

// Owner creates or updates listing (auto-checks eligibility)
rentalsRouter.post("/assets", requireRole("owner"), async (req, res, next) => {
  try {
    const body = req.body;
    const village = getVillageByCode(String(body.villageCode ?? "548101")) ?? getVillageByCode("548101")!;
    const charges: RentalChargeBreakdown = {
      baseRatePaise: Number(body.baseRatePaise ?? 0),
      chargeableUnits: Number(body.chargeableUnits ?? 1),
      deliveryPaise: Number(body.deliveryPaise ?? 0),
      returnPaise: Number(body.returnPaise ?? 0),
      fuelPaise: Number(body.fuelPaise ?? 0),
      operatorPaise: Number(body.operatorPaise ?? 0),
      mandatoryFeesPaise: Number(body.mandatoryFeesPaise ?? 0),
      applicableTaxesPaise: Number(body.applicableTaxesPaise ?? 0),
      refundableDepositPaise: Number(body.refundableDepositPaise ?? 0),
      allCostsKnown: Boolean(body.allCostsKnown ?? true),
    };

    // Verified demo benchmarks are server-owned. Other listings start without verified evidence.
    const nowIso = new Date().toISOString();
    const defaultQuotes: BenchmarkQuote[] = (process.env.APP_MODE ?? "demo") === "demo" && req.user!.isDemo
      ? [
          { id: "q1", supplierName: "Local Supplier 1", isOwnerSelfQuote: false, totalPaise: 45000, observedAt: nowIso, verifiedByReviewer: true },
          { id: "q2", supplierName: "Local Supplier 2", isOwnerSelfQuote: false, totalPaise: 50000, observedAt: nowIso, verifiedByReviewer: true },
          { id: "q3", supplierName: "Local Supplier 3", isOwnerSelfQuote: false, totalPaise: 55000, observedAt: nowIso, verifiedByReviewer: true },
        ]
      : [];

    const eligibility = evaluateRentalEligibility(charges, defaultQuotes);
    const id = `asset_${crypto.randomBytes(5).toString("hex")}`;

    const doc = {
      _id: id,
      ownerId: req.user!.id,
      ownerName: req.user!.name,
      title: String(body.title ?? "Farm Equipment"),
      category: String(body.category ?? "pipes"),
      specs: body.specs ?? {},
      villageCode: village.villageCode,
      villageName: `${village.nameEn}, ${village.districtNameEn}`,
      publicLocation: { type: "Point", coordinates: [village.centroid.lon, village.centroid.lat] },
      photoUrl: body.photoUrl ?? "/images/equip-pipes.svg",
      charges,
      comparableQuotes: defaultQuotes,
      moderationState: eligibility.eligible ? "published" : "held",
      termsVersion: 1,
      version: 1,
      createdAt: new Date(),
    };

    await col("assets").insertOne(doc as any);
    res.status(201).json({ asset: { id, ...doc, eligibility } });
  } catch (err) {
    next(err);
  }
});

// Generate a quote snapshot for specific dates
rentalsRouter.post("/assets/:id/quote", requireAuth, async (req, res, next) => {
  try {
    const asset = await col("assets").findOne({ _id: req.params.id as any });
    if (!asset) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Equipment not found." } });
      return;
    }
    if (String(asset.ownerId) === req.user!.id) {
      res.status(422).json({ error: { code: "SELF_BOOKING_REJECTED", requestId: req.requestId, retryable: false, message: "You cannot rent your own equipment." } });
      return;
    }

    const startDate = String(req.body.startDate ?? "2026-12-12");
    const endDate = String(req.body.endDate ?? "2026-12-13");
    const dates = enumerateLocalDates(startDate, endDate);
    const units = dates.length;

    const baseCharges = asset.charges as RentalChargeBreakdown;
    const charges: RentalChargeBreakdown = { ...baseCharges, chargeableUnits: units };
    const quotes = (asset.comparableQuotes ?? []) as BenchmarkQuote[];
    const eligibility = evaluateRentalEligibility(charges, quotes);

    if (!eligibility.eligible || asset.moderationState !== "published") {
      res.status(422).json({
        error: {
          code: "ASSET_NOT_ELIGIBLE",
          requestId: req.requestId,
          retryable: false,
          message: eligibility.explanation,
        },
      });
      return;
    }

    // Check if any requested slot is already reserved
    const conflictSlot = await col("slots").findOne({
      assetId: String(asset._id),
      localDate: { $in: dates },
    });
    if (conflictSlot) {
      res.status(409).json({
        error: {
          code: "SLOT_TAKEN",
          requestId: req.requestId,
          retryable: false,
          message: `Date ${conflictSlot.localDate} is already reserved.`,
        },
      });
      return;
    }

    const quoteId = `q_${crypto.randomBytes(6).toString("hex")}`;
    const quoteDoc = {
      _id: quoteId,
      assetId: String(asset._id),
      renterId: req.user!.id,
      ownerId: String(asset.ownerId),
      startDate,
      endDate,
      localDates: dates,
      charges,
      eligibility,
      termsVersion: asset.termsVersion,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      createdAt: new Date(),
    };
    await col("quotes").insertOne(quoteDoc as any);

    res.json({ quote: { id: quoteId, ...quoteDoc } });
  } catch (err) {
    next(err);
  }
});

// List bookings for renter or owner
rentalsRouter.get("/bookings", requireAuth, async (req, res, next) => {
  try {
    const roleFilter = req.query.role === "owner" ? { ownerId: req.user!.id } : req.query.role === "renter" ? { renterId: req.user!.id } : { $or: [{ renterId: req.user!.id }, { ownerId: req.user!.id }] };
    const docs = await col("bookings").find(roleFilter).sort({ createdAt: -1 }).toArray();
    res.json({
      bookings: docs.map((b) => ({
        id: String(b._id),
        ...b,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// Create a booking request (idempotent)
rentalsRouter.post("/bookings", requireAuth, async (req, res, next) => {
  try {
    const idempotencyKey = req.headers["idempotency-key"] as string | undefined;
    if (!idempotencyKey) {
      res.status(422).json({ error: { code: "MISSING_IDEMPOTENCY_KEY", requestId: req.requestId, retryable: false, message: "Idempotency-Key header is required." } });
      return;
    }

    const existingReq = await col("requests").findOne({
      actorId: req.user!.id,
      action: "create_booking",
      idempotencyKey,
    });
    if (existingReq) {
      res.status(201).json(existingReq.outcome);
      return;
    }

    const parsed = CreateBookingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Invalid booking request." } });
      return;
    }

    const quote = await col("quotes").findOne({ _id: parsed.data.quoteId as any, renterId: req.user!.id });
    if (!quote) {
      res.status(404).json({ error: { code: "QUOTE_NOT_FOUND", requestId: req.requestId, retryable: false, message: "Quote not found or expired." } });
      return;
    }
    if (new Date(quote.expiresAt) < new Date()) {
      res.status(409).json({ error: { code: "QUOTE_EXPIRED", requestId: req.requestId, retryable: false, message: "Quote expired. Request a fresh quote." } });
      return;
    }

    const asset = await col("assets").findOne({ _id: quote.assetId });
    if (!asset || asset.termsVersion !== parsed.data.termsVersion) {
      res.status(409).json({ error: { code: "TERMS_CHANGED", requestId: req.requestId, retryable: false, message: "Listing terms changed. Please review a new quote." } });
      return;
    }

    if (parsed.data.planId) {
      const plan = await col("plans").findOne({ _id: parsed.data.planId as any, ownerId: req.user!.id }, { projection: { _id: 1 } });
      if (!plan) {
        res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Season plan not found." } });
        return;
      }
    }

    const bookingId = `bk_${crypto.randomBytes(6).toString("hex")}`;
    const now = new Date();
    const bookingDoc = {
      _id: bookingId,
      assetId: String(asset._id),
      assetTitle: String(asset.title),
      renterId: req.user!.id,
      renterName: req.user!.name,
      ownerId: String(asset.ownerId),
      ownerName: String(asset.ownerName),
      startDate: quote.startDate,
      endDate: quote.endDate,
      localDates: quote.localDates,
      charges: quote.charges,
      eligibility: quote.eligibility,
      planId: parsed.data.planId ?? null,
      replaceLineId: parsed.data.replaceLineId ?? null,
      termsVersion: parsed.data.termsVersion,
      state: "REQUESTED",
      paymentAck: "unreported",
      version: 1,
      history: [{ state: "REQUESTED", actorId: req.user!.id, at: now.toISOString(), note: "Renter submitted request" }],
      createdAt: now,
      updatedAt: now,
    };

    await col("bookings").insertOne(bookingDoc as any);
    const outcome = { booking: { id: bookingId, ...bookingDoc } };
    await col("requests").insertOne({
      actorId: req.user!.id,
      action: "create_booking",
      idempotencyKey,
      outcome,
      createdAt: now,
    });

    res.status(201).json(outcome);
  } catch (err) {
    next(err);
  }
});

// Booking state transitions (atomic acceptance with MongoDB transaction!)
rentalsRouter.post("/bookings/:id/actions", requireAuth, async (req, res, next) => {
  try {
    const parsed = BookingActionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Invalid booking action." } });
      return;
    }

    const booking = await col("bookings").findOne({ _id: req.params.id as any });
    if (!booking) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Booking not found." } });
      return;
    }

    const isOwner = String(booking.ownerId) === req.user!.id;
    const isRenter = String(booking.renterId) === req.user!.id;
    if (!isOwner && !isRenter) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Booking not found." } });
      return;
    }

    const { action, expectedVersion, reason } = parsed.data;
    const now = new Date();

    if (action === "accept") {
      if (!isOwner) {
        res.status(403).json({ error: { code: "FORBIDDEN", requestId: req.requestId, retryable: false, message: "Only the equipment owner can accept." } });
        return;
      }
      if (booking.state !== "REQUESTED") {
        res.status(409).json({ error: { code: "INVALID_STATE", requestId: req.requestId, retryable: false, message: `Booking is already ${booking.state}.` } });
        return;
      }

      const mongoClient = getClient();
      const session = mongoClient.startSession();
      let updatedBooking: any = null;
      let budgetNotice: string | null = null;

      try {
        await session.withTransaction(async () => {
          // 1. Conditionally transition REQUESTED -> CONFIRMED
          const bkRes = await col("bookings").findOneAndUpdate(
            { _id: booking._id, state: "REQUESTED", version: expectedVersion },
            {
              $set: { state: "CONFIRMED", updatedAt: now },
              $inc: { version: 1 },
              $push: {
                history: { state: "CONFIRMED", actorId: req.user!.id, at: now.toISOString(), note: "Owner accepted request" },
              } as any,
            },
            { session, returnDocument: "after" }
          );
          if (!bkRes) {
            throw Object.assign(new Error("VERSION_CONFLICT"), { statusCode: 409, code: "VERSION_CONFLICT" });
          }
          updatedBooking = bkRes;

          // 2. Reserve unique (assetId, localDate) slots atomically
          const slotDocs = (booking.localDates as string[]).map((localDate) => ({
            assetId: booking.assetId,
            localDate,
            bookingId: String(booking._id),
            createdAt: now,
          }));
          try {
            await col("slots").insertMany(slotDocs, { session });
          } catch (err: any) {
            if (err?.code === 11000) {
              throw Object.assign(new Error("SLOT_TAKEN"), { statusCode: 409, code: "SLOT_TAKEN" });
            }
            throw err;
          }

          // 3. Update linked farmer budget plan once
          if (booking.planId) {
            const plan = await col("plans").findOne({ _id: booking.planId, ownerId: booking.renterId }, { session });
            if (plan) {
              const totalPaise = Number(booking.eligibility?.totalPaise ?? 0);
              const { updatedLines, savedPaise } = applyConfirmedRentalToCostLines(plan.costLines as CostLine[], {
                bookingId: String(booking._id),
                label: `${booking.assetTitle} (Confirmed Rental)`,
                rentalTotalPaise: totalPaise,
                replaceLineId: booking.replaceLineId ?? undefined,
              });

              budgetNotice =
                savedPaise > 0
                  ? `Your ${booking.assetTitle} rental saved ${formatINR(savedPaise)} against your estimate.`
                  : `Confirmed rental ${formatINR(totalPaise)} added to your season budget.`;

              await col("plans").updateOne(
                { _id: plan._id },
                {
                  $set: { costLines: updatedLines, lastRentalNotice: budgetNotice, updatedAt: now },
                  $inc: { version: 1 },
                },
                { session }
              );
            }
          }

          // 4. Enqueue notification job in outbox
          await col("jobs").insertOne(
            {
              type: "booking_confirmed_notification",
              bookingId: String(booking._id),
              renterId: booking.renterId,
              ownerId: booking.ownerId,
              status: "queued",
              attempts: 0,
              nextRunAt: now,
              createdAt: now,
            },
            { session }
          );
        });
      } catch (err: any) {
        if (err?.code === "SLOT_TAKEN") {
          res.status(409).json({
            error: {
              code: "SLOT_TAKEN",
              requestId: req.requestId,
              retryable: false,
              message: "These dates are no longer available because another request was confirmed first.",
            },
          });
          return;
        }
        if (err?.code === "VERSION_CONFLICT") {
          res.status(409).json({
            error: {
              code: "VERSION_CONFLICT",
              requestId: req.requestId,
              retryable: true,
              message: "Booking state changed. Refresh and try again.",
            },
          });
          return;
        }
        throw err;
      } finally {
        await session.endSession();
      }

      res.json({ booking: { id: String(updatedBooking._id), ...updatedBooking }, budgetNotice });
      return;
    }

    if (action === "decline" && isOwner && booking.state === "REQUESTED") {
      const updated = await col("bookings").findOneAndUpdate(
        { _id: booking._id, version: expectedVersion },
        {
          $set: { state: "DECLINED", updatedAt: now },
          $inc: { version: 1 },
          $push: { history: { state: "DECLINED", actorId: req.user!.id, at: now.toISOString(), note: reason ?? "Declined by owner" } } as any,
        },
        { returnDocument: "after" }
      );
      res.json({ booking: { id: String(updated!._id), ...updated } });
      return;
    }

    if (action === "cancel" && (isOwner || isRenter) && (booking.state === "REQUESTED" || booking.state === "CONFIRMED")) {
      await col("slots").deleteMany({ bookingId: String(booking._id) });
      if (booking.planId && booking.state === "CONFIRMED") {
        const plan = await col("plans").findOne({ _id: booking.planId, ownerId: booking.renterId });
        if (plan) {
          const reverted = revertCancelledRentalInCostLines(plan.costLines as CostLine[], String(booking._id));
          await col("plans").updateOne(
            { _id: plan._id },
            {
              $set: {
                costLines: reverted,
                lastRentalNotice: `Rental cancelled — original estimate restored.`,
                needsRefresh: true,
                updatedAt: now,
              },
              $inc: { version: 1 },
            }
          );
        }
      }
      const updated = await col("bookings").findOneAndUpdate(
        { _id: booking._id, version: expectedVersion },
        {
          $set: { state: "CANCELLED", updatedAt: now },
          $inc: { version: 1 },
          $push: { history: { state: "CANCELLED", actorId: req.user!.id, at: now.toISOString(), note: reason ?? "Cancelled before handover" } } as any,
        },
        { returnDocument: "after" }
      );
      res.json({ booking: { id: String(updated!._id), ...updated } });
      return;
    }

    if (action === "handover" && booking.state === "CONFIRMED") {
      const updated = await col("bookings").findOneAndUpdate(
        { _id: booking._id, version: expectedVersion },
        {
          $set: { state: "ACTIVE", updatedAt: now },
          $inc: { version: 1 },
          $push: { history: { state: "ACTIVE", actorId: req.user!.id, at: now.toISOString(), note: "Equipment handed over" } } as any,
        },
        { returnDocument: "after" }
      );
      res.json({ booking: { id: String(updated!._id), ...updated } });
      return;
    }

    if (action === "return" && booking.state === "ACTIVE") {
      await col("slots").deleteMany({ bookingId: String(booking._id) });
      const updated = await col("bookings").findOneAndUpdate(
        { _id: booking._id, version: expectedVersion },
        {
          $set: { state: "RETURNED", updatedAt: now },
          $inc: { version: 1 },
          $push: { history: { state: "RETURNED", actorId: req.user!.id, at: now.toISOString(), note: "Equipment returned" } } as any,
        },
        { returnDocument: "after" }
      );
      res.json({ booking: { id: String(updated!._id), ...updated } });
      return;
    }

    if (action === "payment_renter_reported" && isRenter) {
      const updated = await col("bookings").findOneAndUpdate(
        { _id: booking._id, version: expectedVersion },
        {
          $set: { paymentAck: "renter_reported", updatedAt: now },
          $inc: { version: 1 },
          $push: { history: { state: booking.state, actorId: req.user!.id, at: now.toISOString(), note: "Renter reported direct payment" } } as any,
        },
        { returnDocument: "after" }
      );
      res.json({ booking: { id: String(updated!._id), ...updated } });
      return;
    }

    if (action === "payment_owner_confirmed" && isOwner) {
      const nextState = booking.state === "RETURNED" ? "COMPLETED" : booking.state;
      const updated = await col("bookings").findOneAndUpdate(
        { _id: booking._id, version: expectedVersion },
        {
          $set: { paymentAck: "owner_confirmed", state: nextState, updatedAt: now },
          $inc: { version: 1 },
          $push: { history: { state: nextState, actorId: req.user!.id, at: now.toISOString(), note: "Owner confirmed direct payment receipt" } } as any,
        },
        { returnDocument: "after" }
      );
      res.json({ booking: { id: String(updated!._id), ...updated } });
      return;
    }

    res.status(409).json({ error: { code: "INVALID_TRANSITION", requestId: req.requestId, retryable: false, message: "Action not allowed in current booking state." } });
  } catch (err) {
    next(err);
  }
});
