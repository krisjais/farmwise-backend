import crypto from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import {
  BookingActionSchema,
  CreateBookingSchema,
  applyConfirmedRentalToCostLines,
  evaluateRentalEligibility,
  formatINR,
  revertCancelledRentalInCostLines,
  type BenchmarkQuote,
  type CostLine,
  type RentalChargeBreakdown,
} from "../../domain/index.js";
import { getVillageByCode } from "../../providers/index.js";
import { indianLocalDate, TransportModeSchema, TransportPolicySchema } from "../../domain/transport.js";
import { col, getClient } from "../db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { discoverRentals, getRentalField, getRentalFieldMeta, getTransportPolicy, quoteRental, rentalDates } from "../services/rentals.js";
import { eraseTrackingLocation, saveDestination } from "../services/tracking.js";

export const rentalsRouter = Router();

function rentalError(req: Request, res: Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, requestId: req.requestId, retryable: status === 409, message } });
}

rentalsRouter.get("/assets", async (req, res, next) => {
  try {
    const category = typeof req.query.category === "string" ? req.query.category : undefined;
    const fieldId = typeof req.query.fieldId === "string" ? req.query.fieldId.trim() : "";
    const radiusRaw = req.query.radiusKm ?? req.query.maxDistanceKm;
    const radiusKm = Number(radiusRaw);
    const maxPayablePaise = Number(req.query.maxPayablePaise);
    const sortBy = typeof req.query.sortBy === "string" ? req.query.sortBy : undefined;
    const mode = TransportModeSchema.safeParse(req.query.transportMode);
    const hasDates = req.query.startDate !== undefined || req.query.endDate !== undefined;
    const dates = hasDates ? rentalDates(req.query.startDate, req.query.endDate) : undefined;

    if ((hasDates && !dates) ||
      (req.query.transportMode !== undefined && !mode.success) ||
      (req.query.radiusKm !== undefined && ![5, 10, 15, 25, 50].includes(radiusKm)) ||
      (req.query.maxPayablePaise !== undefined && (!Number.isSafeInteger(maxPayablePaise) || maxPayablePaise < 0))) {
      return rentalError(req, res, 422, "VALIDATION_ERROR", "Check the rental dates, radius, transport option, and maximum payable amount.");
    }

    let field;
    let fieldMeta;
    if (fieldId) {
      if (!req.user) return rentalError(req, res, 401, "UNAUTHENTICATED", "Sign in to use your active farm.");
      const record = await col("fields").findOne({ _id: fieldId as any, ownerId: req.user.id });
      if (!record) return rentalError(req, res, 404, "NOT_FOUND", "Selected farm was not found.");
      field = getRentalField(record);
      fieldMeta = getRentalFieldMeta(record);
    }

    const discovery = await discoverRentals({
      field, fieldMeta, category, sortBy, dates: dates ?? undefined,
      radiusKm: Number.isFinite(radiusKm) && radiusKm > 0 ? radiusKm : undefined,
      includeHeldFor: req.query.includeHeld === "true" ? req.user?.id : undefined,
      maxPayablePaise: req.query.maxPayablePaise === undefined ? undefined : maxPayablePaise,
      transportMode: mode.success ? mode.data : undefined,
    });
    if (field) res.setHeader("Cache-Control", "private, no-store");
    res.json(discovery);
  } catch (err) {
    next(err);
  }
});

// Owner creates or updates listing (auto-checks eligibility)
rentalsRouter.post("/assets", requireRole("owner"), async (req, res, next) => {
  try {
    const body = req.body;
    const transportPolicy = TransportPolicySchema.optional().safeParse(body.transportPolicy);
    if (!transportPolicy.success) {
      return rentalError(req, res, 422, "VALIDATION_ERROR", "Check the transport modes, fees, and delivery radius.");
    }
    const requestedVillage = body.villageCode === undefined ? "548101" : String(body.villageCode);
    const village = getVillageByCode(requestedVillage);
    if (!village) {
      return rentalError(req, res, 422, "INVALID_VILLAGE", "Choose a supported pickup village.");
    }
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
    if (transportPolicy.data) {
      const policy = transportPolicy.data;
      const base = policy.modes.map((mode) => ({
        delivery: mode === "delivery_only" || mode === "delivery_collection" ? policy.deliveryBasePaise : 0,
        collection: mode === "collection_only" || mode === "delivery_collection" ? policy.collectionBasePaise : 0,
      })).sort((a, b) => a.delivery + a.collection - b.delivery - b.collection)[0];
      charges.deliveryPaise = base.delivery;
      charges.returnPaise = base.collection;
    }
    if (Object.entries(charges).some(([key, value]) =>
      key !== "allCostsKnown" && (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > 10_000_000)) ||
      charges.chargeableUnits < 1 || charges.chargeableUnits > 90) {
      return rentalError(req, res, 422, "VALIDATION_ERROR", "Enter non-negative equipment charges in paise and valid rental units.");
    }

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
      transportPolicy: transportPolicy.data,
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

const UpdateTransportSchema = z.object({
  expectedTermsVersion: z.number().int().positive(),
  transportPolicy: TransportPolicySchema,
});

rentalsRouter.patch("/assets/:id/location", requireRole("owner"), async (req, res, next) => {
  try {
    const input = z.object({ villageCode: z.string().min(1).max(30), expectedTermsVersion: z.number().int().positive() }).safeParse(req.body);
    const village = input.success ? getVillageByCode(input.data.villageCode) : null;
    if (!input.success || !village) return rentalError(req, res, 422, "EQUIPMENT_LOCATION", "Choose a supported pickup village.");
    const filter = { _id: req.params.id as any, ownerId: req.user!.id };
    const updated = await col("assets").findOneAndUpdate(
      { ...filter, termsVersion: input.data.expectedTermsVersion },
      { $set: {
        villageCode: village.villageCode, villageName: `${village.nameEn}, ${village.districtNameEn}`,
        publicLocation: { type: "Point", coordinates: [village.centroid.lon, village.centroid.lat] },
      }, $inc: { termsVersion: 1, version: 1 } }, { returnDocument: "after" },
    );
    if (updated) return res.json({ id: String(updated._id), termsVersion: updated.termsVersion, villageName: updated.villageName });
    if (await col("assets").findOne(filter, { projection: { _id: 1 } })) return rentalError(req, res, 409, "TERMS_CHANGED", "Refresh the listing before changing its location.");
    return rentalError(req, res, 404, "NOT_FOUND", "Equipment not found.");
  } catch (error) { next(error); }
});

rentalsRouter.patch("/assets/:id/transport", requireRole("owner"), async (req, res, next) => {
  try {
    const parsed = UpdateTransportSchema.safeParse(req.body);
    if (!parsed.success) return rentalError(req, res, 422, "VALIDATION_ERROR", "Check the transport modes, fees, and delivery radius.");
    const filter = { _id: req.params.id as any, ownerId: req.user!.id };
    const updated = await col("assets").findOneAndUpdate(
      { ...filter, termsVersion: parsed.data.expectedTermsVersion },
      { $set: { transportPolicy: parsed.data.transportPolicy }, $inc: { termsVersion: 1, version: 1 } },
      { returnDocument: "after" },
    );
    if (updated) return res.json({ id: String(updated._id), termsVersion: updated.termsVersion, transportPolicy: updated.transportPolicy });
    if (await col("assets").findOne(filter, { projection: { _id: 1 } })) {
      return rentalError(req, res, 409, "TERMS_CHANGED", "Reload the listing before changing its transport terms.");
    }
    return rentalError(req, res, 404, "NOT_FOUND", "Equipment not found.");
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

    const startDate = req.body.startDate ?? indianLocalDate();
    const endDate = req.body.endDate ?? indianLocalDate(new Date(Date.now() + 86_400_000));
    const dates = rentalDates(startDate, endDate);
    const mode = TransportModeSchema.optional().safeParse(req.body.transportMode);
    if (!dates || !mode.success || (req.body.fieldId !== undefined &&
      (typeof req.body.fieldId !== "string" || !req.body.fieldId.trim()))) {
      return rentalError(req, res, 422, "VALIDATION_ERROR", "Choose a valid date range (up to 90 days) and transport option.");
    }
    let field;
    if (req.body.fieldId) {
      const record = await col("fields").findOne({ _id: req.body.fieldId as any, ownerId: req.user!.id });
      if (!record) return rentalError(req, res, 404, "NOT_FOUND", "Selected farm was not found.");
      field = getRentalField(record);
    }
    const policy = getTransportPolicy(asset);
    if (policy && mode.data !== "self_pickup" && !field?.coordinates && !policy.modes.includes("self_pickup")) {
      return rentalError(req, res, 422, "FARM_PIN_REQUIRED", "Save a pin for your active farmland to price delivery.");
    }
    const { offer, distance, route } = await quoteRental(asset, dates.length, field, mode.data);
    if (!offer) {
      return rentalError(req, res, 422, "TRANSPORT_UNAVAILABLE",
        policy && !field?.coordinates && mode.data !== "self_pickup"
          ? "Save a pin for your active farmland to price delivery."
          : "That transport option is unavailable within the equipment owner's delivery radius.");
    }
    const { charges, eligibility, transport } = offer;
    const roadDistance = transport.mode === "self_pickup" || transport.mode === "collection_only"
      ? route?.collection?.distanceKm : route?.delivery?.distanceKm;

    if (!eligibility.eligible || asset.moderationState !== "published") {
      res.status(422).json({
        error: {
          code: "ASSET_NOT_ELIGIBLE",
          requestId: req.requestId,
          retryable: false,
          message: asset.moderationState !== "published" ? "This equipment is currently held for review." : eligibility.explanation,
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
      fieldId: field?.id ?? null,
      transport,
      distanceKm: distance === null ? null : Math.round(distance * 10) / 10,
      roadDistanceKm: roadDistance == null ? null : Math.round(roadDistance * 10) / 10,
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

    const requestFilter = {
      actorId: req.user!.id,
      action: "create_booking",
      idempotencyKey,
    };
    const existingReq = await col("requests").findOne(requestFilter);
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
    if (!asset || asset.moderationState !== "published" || asset.termsVersion !== parsed.data.termsVersion ||
      quote.termsVersion !== parsed.data.termsVersion) {
      res.status(409).json({ error: { code: "TERMS_CHANGED", requestId: req.requestId, retryable: false, message: "Listing terms changed. Please review a new quote." } });
      return;
    }

    let fieldId = quote.fieldId as string | null | undefined;
    if (parsed.data.planId) {
      const plan = await col("plans").findOne({ _id: parsed.data.planId as any, ownerId: req.user!.id });
      if (!plan) {
        res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Season plan not found." } });
        return;
      }
      if (fieldId && fieldId !== plan.fieldId) {
        return rentalError(req, res, 422, "PLAN_FIELD_MISMATCH", "Choose a budget for the farmland used in this quote.");
      }
      fieldId ??= plan.fieldId;
      if (parsed.data.replaceLineId && !(plan.costLines as CostLine[]).some((line) =>
        line.id === parsed.data.replaceLineId && line.category === "equipment_estimate" && line.active)) {
        return rentalError(req, res, 409, "ESTIMATE_CHANGED", "This equipment estimate has changed. Reopen the current budget.");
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
      transport: quote.transport,
      fieldId: fieldId ?? null,
      distanceKm: quote.distanceKm ?? null,
      roadDistanceKm: quote.roadDistanceKm ?? null,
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

    const outcome = { booking: { id: bookingId, ...bookingDoc } };
    try {
      await getClient().withSession((session) => session.withTransaction(async () => {
        await col("requests").insertOne({ ...requestFilter, outcome, createdAt: now }, { session });
        if (await col("slots").findOne({ assetId: String(asset._id), localDate: { $in: quote.localDates } }, { session })) {
          throw Object.assign(new Error("SLOT_TAKEN"), { code: "SLOT_TAKEN" });
        }
        await col("bookings").insertOne(bookingDoc as any, { session });
        if (fieldId && quote.transport && quote.transport.mode !== "self_pickup") {
          const field = await col("fields").findOne({ _id: fieldId as any, ownerId: req.user!.id }, { session });
          if (field) {
            const destination = getRentalField(field);
            if (destination.coordinates) await saveDestination(bookingDoc, { name: destination.name, coordinates: destination.coordinates }, session);
          }
        }
      }));
    } catch (err) {
      if (typeof err === "object" && err && "code" in err && err.code === "SLOT_TAKEN") {
        return rentalError(req, res, 409, "SLOT_TAKEN", "One of these dates was just reserved. Choose new dates.");
      }
      if (typeof err === "object" && err && "code" in err && err.code === 11000) {
        const previous = await col("requests").findOne(requestFilter);
        if (previous) return res.status(201).json(previous.outcome);
      }
      throw err;
    }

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
    if (booking.version !== expectedVersion) {
      return rentalError(req, res, 409, "VERSION_CONFLICT", "Booking state changed. Refresh and try again.");
    }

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
          const listing = await col("assets").findOne({ _id: booking.assetId }, { session });
          if (!listing || listing.moderationState !== "published" || listing.termsVersion !== booking.termsVersion ||
            !evaluateRentalEligibility(booking.charges as RentalChargeBreakdown, (listing.comparableQuotes ?? []) as BenchmarkQuote[]).eligible) {
            throw Object.assign(new Error("TERMS_CHANGED"), { code: "TERMS_CHANGED" });
          }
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
          if (booking.planId || booking.fieldId) {
            const planFilter = booking.planId ? { _id: booking.planId } : { fieldId: booking.fieldId };
            const plan = await col("plans").findOne({ ...planFilter, ownerId: booking.renterId }, { session, sort: { updatedAt: -1 } });
            if (plan) {
              const totalPaise = Number(booking.eligibility?.totalPaise ?? 0);
              const costLines = plan.costLines as CostLine[];
              const replaceLineId = costLines.find((line) =>
                line.id === booking.replaceLineId && line.category === "equipment_estimate" && line.active)?.id;
              const { updatedLines, savedPaise } = applyConfirmedRentalToCostLines(costLines, {
                bookingId: String(booking._id),
                label: `${booking.assetTitle} (Confirmed Rental)`,
                rentalTotalPaise: totalPaise,
                replaceLineId,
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
              if (!booking.planId) {
                const planId = String(plan._id);
                await col("bookings").updateOne({ _id: booking._id }, { $set: { planId } }, { session });
                updatedBooking.planId = planId;
              }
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
        if (err?.code === "TERMS_CHANGED") {
          return rentalError(req, res, 409, "TERMS_CHANGED", "The listing terms or benchmark changed. The renter needs a fresh quote.");
        }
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
      if (!updated) return rentalError(req, res, 409, "VERSION_CONFLICT", "Booking state changed. Refresh and try again.");
      res.json({ booking: { id: String(updated._id), ...updated } });
      return;
    }

    const canCancel = action === "cancel" && (booking.state === "REQUESTED" || booking.state === "CONFIRMED");
    const canReturn = action === "return" && booking.state === "ACTIVE";
    if (canCancel || canReturn) {
      if (canReturn && booking.tracking?.collection && booking.tracking.collection.status !== "handed_over") {
        return rentalError(req, res, 409, "TRACKING_STATE", "Confirm collection handover before marking the equipment returned.");
      }
      const state = canCancel ? "CANCELLED" : "RETURNED";
      const updated = await getClient().withSession((session) => session.withTransaction(async () => {
        const result = await col("bookings").findOneAndUpdate(
          { _id: booking._id, version: expectedVersion, state: booking.state },
          {
            $set: { state, updatedAt: now },
            $inc: { version: 1 },
            $push: { history: { state, actorId: req.user!.id, at: now.toISOString(), note: reason ?? (canCancel ? "Cancelled before handover" : "Equipment returned") } } as any,
          },
          { session, returnDocument: "after" },
        );
        if (!result) return null;
        await col("slots").deleteMany({ bookingId: String(booking._id) }, { session });
        await eraseTrackingLocation(booking._id, session);
        await col("rentalDestinations").deleteOne({ _id: booking._id }, { session });
        if (canCancel && result.planId && booking.state === "CONFIRMED") {
          const plan = await col("plans").findOne({ _id: result.planId, ownerId: booking.renterId }, { session });
          if (plan) {
            await col("plans").updateOne(
              { _id: plan._id },
              {
                $set: {
                  costLines: revertCancelledRentalInCostLines(plan.costLines as CostLine[], String(booking._id)),
                  lastRentalNotice: "Cancelled rental cost removed from your budget.",
                  needsRefresh: true, updatedAt: now,
                },
                $inc: { version: 1 },
              },
              { session },
            );
          }
        }
        return result;
      }));
      if (!updated) return rentalError(req, res, 409, "VERSION_CONFLICT", "Booking state changed. Refresh and try again.");
      res.json({ booking: { id: String(updated._id), ...updated } });
      return;
    }

    if (action === "handover" && booking.state === "CONFIRMED") {
      if (booking.tracking?.delivery) return rentalError(req, res, 409, "TRACKING_STATE", "Confirm handover from the delivery tracking screen.");
      const updated = await col("bookings").findOneAndUpdate(
        { _id: booking._id, version: expectedVersion },
        {
          $set: { state: "ACTIVE", updatedAt: now },
          $inc: { version: 1 },
          $push: { history: { state: "ACTIVE", actorId: req.user!.id, at: now.toISOString(), note: "Equipment handed over" } } as any,
        },
        { returnDocument: "after" }
      );
      if (!updated) return rentalError(req, res, 409, "VERSION_CONFLICT", "Booking state changed. Refresh and try again.");
      res.json({ booking: { id: String(updated._id), ...updated } });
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
      if (!updated) return rentalError(req, res, 409, "VERSION_CONFLICT", "Booking state changed. Refresh and try again.");
      res.json({ booking: { id: String(updated._id), ...updated } });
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
      if (!updated) return rentalError(req, res, 409, "VERSION_CONFLICT", "Booking state changed. Refresh and try again.");
      res.json({ booking: { id: String(updated._id), ...updated } });
      return;
    }

    res.status(409).json({ error: { code: "INVALID_TRANSITION", requestId: req.requestId, retryable: false, message: "Action not allowed in current booking state." } });
  } catch (err) {
    next(err);
  }
});
