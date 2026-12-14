import crypto from "node:crypto";
import { Router } from "express";
import { evaluateRentalEligibility, type BenchmarkQuote, type RentalChargeBreakdown } from "../../domain/index.js";
import { col } from "../db.js";
import { requireRole } from "../middleware/auth.js";

export const reviewRouter = Router();

reviewRouter.get("/review/queue", requireRole("reviewer", "admin"), async (_req, res, next) => {
  try {
    const [heldAssets, rules, disputes, auditLogs] = await Promise.all([
      col("assets").find({ moderationState: { $in: ["held", "published"] } }).toArray(),
      col("cropRules").find({}).toArray(),
      col("disputes").find({}).sort({ createdAt: -1 }).toArray(),
      col("audit").find({}).sort({ createdAt: -1 }).limit(30).toArray(),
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
    const decision = req.body.decision === "published" ? "published" : "held";
    const reason = String(req.body.reason ?? "Reviewer decision");

    const updated = await col("assets").findOneAndUpdate(
      { _id: req.params.id as any },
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
    const { ruleId, status, reason } = req.body;
    const updated = await col("cropRules").findOneAndUpdate(
      { _id: ruleId },
      { $set: { status: status === "withdrawn" ? "withdrawn" : "approved", reviewedBy: req.user!.name, reviewReason: reason ?? "" } },
      { returnDocument: "after" }
    );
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

reviewRouter.post("/bookings/:id/disputes", async (req, res, next) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: { code: "UNAUTHORIZED", requestId: req.requestId, retryable: false, message: "Sign in required." } });
      return;
    }
    const disputeId = `dsp_${crypto.randomBytes(5).toString("hex")}`;
    await col("disputes").insertOne({
      _id: disputeId as any,
      bookingId: req.params.id,
      openedBy: req.user.id,
      reason: String(req.body.reason ?? "Issue reported"),
      status: "open",
      createdAt: new Date(),
    });
    await col("bookings").updateOne({ _id: req.params.id as any }, { $set: { state: "DISPUTED", updatedAt: new Date() } });
    res.status(201).json({ disputeId });
  } catch (err) {
    next(err);
  }
});
