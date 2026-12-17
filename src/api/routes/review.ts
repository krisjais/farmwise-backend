import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { evaluateRentalEligibility, type BenchmarkQuote, type RentalChargeBreakdown } from "../../domain/index.js";
import { col, getClient } from "../db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { eraseTrackingLocation } from "../services/tracking.js";

export const reviewRouter = Router();
const decisionReason = z.string().trim().min(3).max(240);
const disputeSchema = z.object({ reason: z.string().trim().min(3).max(500) });
const ruleDecisionSchema = z.object({ ruleId: z.string().min(1).max(120), status: z.enum(["approved", "withdrawn"]), reason: decisionReason });
const assetDecisionSchema = z.object({ decision: z.enum(["published", "held"]), reason: decisionReason });

reviewRouter.get("/review/queue", requireRole("reviewer", "admin"), async (req, res, next) => {
  try {
    const isAdmin = req.user!.roles.includes("admin");
    const [heldAssets, rules, disputes, auditLogs] = await Promise.all([
      col("assets").find({ moderationState: { $in: ["held", "published"] }, ownerId: { $ne: req.user!.id } }).toArray(),
      col("cropRules").find({}).toArray(),
      isAdmin ? col("disputes").find({}).sort({ createdAt: -1 }).toArray() : [],
      col("audit").find({ action: { $in: ["asset_published", "asset_held", "rule_approved", "rule_withdrawn"] } })
        .project({ actorId: 1, action: 1, targetId: 1, createdAt: 1 }).sort({ createdAt: -1 }).limit(30).toArray(),
    ]);

    res.json({
      assets: heldAssets.map((a) => ({
        id: String(a._id),
        title: a.title,
        ownerName: a.ownerName,
        villageName: a.villageName,
        moderationState: a.moderationState,
        charges: a.charges,
        comparableQuotes: a.comparableQuotes, // Visible to reviewers
        eligibility: evaluateRentalEligibility(a.charges as RentalChargeBreakdown, (a.comparableQuotes ?? []) as BenchmarkQuote[]),
      })),
      rules,
      disputes,
      auditLogs,
    });
  } catch (err) {
    next(err);
  }
});

reviewRouter.post("/review/assets/:id/decision", requireRole("reviewer", "admin"), async (req, res, next) => {
  try {
    const parsed = assetDecisionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Choose a listing decision and provide a reason." } });
      return;
    }
    const { decision, reason } = parsed.data;

    const updated = await col("assets").findOneAndUpdate(
      { _id: req.params.id as any, ownerId: { $ne: req.user!.id } },
      { $set: { moderationState: decision, reviewNote: reason, reviewedAt: new Date() } },
      { returnDocument: "after" }
    );
    if (!updated) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Asset not found." } });
      return;
    }

    await col("audit").insertOne({
      actorId: req.user!.id,
      action: `asset_${decision}`,
      targetId: String(updated._id),
      reason,
      requestId: req.requestId,
      createdAt: new Date(),
    });

    res.json({ asset: updated });
  } catch (err) {
    next(err);
  }
});

reviewRouter.post("/review/rules", requireRole("reviewer", "admin"), async (req, res, next) => {
  try {
    const parsed = ruleDecisionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Choose a crop rule decision and provide a reason." } });
      return;
    }
    const { ruleId, status, reason } = parsed.data;
    const updated = await col("cropRules").findOneAndUpdate(
      { _id: ruleId as any },
      { $set: { status, reviewedBy: req.user!.name, reviewReason: reason } },
      { returnDocument: "after" }
    );
    if (!updated) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Crop rule not found." } });
      return;
    }
    await col("audit").insertOne({
      actorId: req.user!.id,
      action: `rule_${status}`,
      targetId: String(ruleId),
      reason: String(reason ?? ""),
      requestId: req.requestId,
      createdAt: new Date(),
    });
    res.json({ rule: updated });
  } catch (err) {
    next(err);
  }
});

reviewRouter.post("/bookings/:id/disputes", requireAuth, async (req, res, next) => {
  try {
    const parsed = disputeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Describe the booking issue in 3 to 500 characters." } });
      return;
    }
    const actorId = req.user!.id;
    const bookingId = req.params.id;
    const bookingFilter = { _id: bookingId as any, $or: [{ renterId: actorId }, { ownerId: actorId }] };
    const disputeId = `dsp_${crypto.randomBytes(5).toString("hex")}`;
    const outcome = await getClient().withSession((session) => session.withTransaction(async () => {
      const now = new Date();
      const booking = await col("bookings").findOneAndUpdate(
        { ...bookingFilter, state: { $ne: "DISPUTED" } },
        {
          $set: { state: "DISPUTED", updatedAt: now },
          $inc: { version: 1 },
          $push: { history: { state: "DISPUTED", actorId, at: now.toISOString(), note: "Dispute reported" } } as any,
        },
        { session, returnDocument: "before" }
      );
      if (!booking) return await col("bookings").findOne(bookingFilter, { session }) ? "conflict" : "missing";
      await eraseTrackingLocation(booking._id, session);
      await col("rentalDestinations").deleteOne({ _id: booking._id }, { session });

      await col("disputes").insertOne({
        _id: disputeId as any,
        bookingId,
        openedBy: actorId,
        reason: parsed.data.reason,
        status: "open",
        createdAt: now,
      }, { session });
      return "created";
    }));
    if (outcome === "missing") {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Booking not found." } });
      return;
    }
    if (outcome === "conflict") {
      res.status(409).json({ error: { code: "DISPUTE_ALREADY_OPEN", requestId: req.requestId, retryable: false, message: "This booking already has an open dispute." } });
      return;
    }
    res.status(201).json({ disputeId });
  } catch (err) {
    next(err);
  }
});
