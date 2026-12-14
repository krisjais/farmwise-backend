import { Router } from "express";
import { evaluateRentalEligibility, type BenchmarkQuote, type RentalChargeBreakdown } from "../../domain/index.js";
import {
  WORKER_HEARTBEAT_COLLECTION,
  WORKER_HEARTBEAT_ID,
  WORKER_HEARTBEAT_TIMEOUT_MS,
  type WorkerHeartbeat,
} from "../../worker/heartbeat.js";
import { col } from "../db.js";
import { requireRole } from "../middleware/auth.js";

const STALLED_JOB_AGE_MS = 60_000;
const AUDIT_ACTIONS = ["demo_login", "asset_published", "asset_held", "rule_approved", "rule_withdrawn"] as const;

type AuditAction = (typeof AUDIT_ACTIONS)[number];

function describeWorker(heartbeat: WorkerHeartbeat | null, checkedAt: Date) {
  if (!heartbeat) {
    return { status: "unknown", lastHeartbeatAt: null } as const;
  }
  const lastHeartbeatAt = heartbeat.lastHeartbeatAt.toISOString();
  if (checkedAt.getTime() - heartbeat.lastHeartbeatAt.getTime() > WORKER_HEARTBEAT_TIMEOUT_MS) {
    return { status: "offline", lastHeartbeatAt } as const;
  }
  return { status: heartbeat.lastPollFailed ? "degraded" : "healthy", lastHeartbeatAt } as const;
}

async function countByStatus(collection: string, statusField: string, status: string) {
  const counts = await col(collection).aggregate<{ total: number; matching: number }>([
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        matching: { $sum: { $cond: [{ $eq: [`$${statusField}`, status] }, 1, 0] } },
      },
    },
  ]).next();
  return counts ?? { total: 0, matching: 0 };
}

async function countJobs(stalledBefore: Date) {
  const statuses = ["queued", "processing", "failed"];
  const counts = await col("jobs").aggregate<{ _id: string; count: number; stalled: number }>([
    { $match: { status: { $in: statuses } } },
    {
      $group: {
        _id: "$status",
        count: { $sum: 1 },
        stalled: { $sum: { $cond: [{ $lt: [{ $ifNull: ["$leasedAt", new Date(0)] }, stalledBefore] }, 1, 0] } },
      },
    },
  ]).toArray();
  const processing = counts.find((status) => status._id === "processing");
  return {
    jobsQueued: counts.find((status) => status._id === "queued")?.count ?? 0,
    jobsProcessing: processing?.count ?? 0,
    jobsFailed: counts.find((status) => status._id === "failed")?.count ?? 0,
    jobsStalled: processing?.stalled ?? 0,
  };
}

export function createAdminRouter(readApiStatus: () => { recentErrors: number; errorWindowSeconds: number }) {
  const router = Router();

  router.get("/admin/overview", requireRole("admin"), async (_req, res, next) => {
    try {
      const stalledBefore = new Date(Date.now() - STALLED_JOB_AGE_MS);
      const [users, fields, plans, listings, bookings, openDisputes, jobs, heartbeat, audit] = await Promise.all([
        col("users").countDocuments(),
        col("fields").countDocuments(),
        col("plans").countDocuments(),
        countByStatus("assets", "moderationState", "held"),
        countByStatus("bookings", "state", "REQUESTED"),
        col("disputes").countDocuments({ status: "open" }),
        countJobs(stalledBefore),
        col<WorkerHeartbeat>(WORKER_HEARTBEAT_COLLECTION).findOne({ _id: WORKER_HEARTBEAT_ID }),
        col("audit")
          .find({ action: { $in: AUDIT_ACTIONS }, createdAt: { $type: "date" } })
          .project<{ _id: unknown; action: AuditAction; createdAt: Date }>({ _id: 1, action: 1, createdAt: 1 })
          .sort({ createdAt: -1 })
          .limit(15)
          .toArray(),
      ]);
      const checkedAt = new Date();

      res.setHeader("Cache-Control", "no-store");
      res.json({
        checkedAt: checkedAt.toISOString(),
        mode: process.env.APP_MODE ?? "demo",
        services: {
          api: { status: "healthy", uptimeSeconds: Math.floor(process.uptime()), ...readApiStatus() },
          database: { status: "connected" },
          worker: describeWorker(heartbeat, checkedAt),
        },
        totals: { users, fields, plans, listings: listings.total, bookings: bookings.total },
        queues: { heldListings: listings.matching, requestedBookings: bookings.matching, openDisputes, ...jobs },
        recentAudit: audit.map((entry) => ({
          id: String(entry._id),
          action: entry.action,
          createdAt: entry.createdAt.toISOString(),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get("/admin/dashboard", requireRole("admin"), async (_req, res, next) => {
    try {
      const [users, assets, bookings, disputes, rules, fields, plans, auditLogs] = await Promise.all([
        col("users").find({}).sort({ createdAt: -1 }).limit(50).toArray(),
        col("assets").find({}).sort({ createdAt: -1 }).limit(50).toArray(),
        col("bookings").find({}).sort({ createdAt: -1 }).limit(50).toArray(),
        col("disputes").find({}).sort({ createdAt: -1 }).limit(30).toArray(),
        col("cropRules").find({}).limit(30).toArray(),
        col("fields").find({}).limit(50).toArray(),
        col("plans").find({}).sort({ createdAt: -1 }).limit(50).toArray(),
        col("audit").find({}).sort({ createdAt: -1 }).limit(40).toArray(),
      ]);

      const assetTitleById = new Map(assets.map((a) => [String(a._id), String(a.title ?? "Equipment")]));
      const userNameById = new Map(users.map((u) => [String(u._id), String(u.name ?? u._id)]));

      res.setHeader("Cache-Control", "no-store");
      res.json({
        users: users.map((u) => ({
          id: String(u._id),
          name: String(u.name ?? ""),
          roles: Array.isArray(u.roles) ? u.roles : [],
          locale: String(u.locale ?? "en-IN"),
          isDemo: Boolean(u.isDemo),
          createdAt: u.createdAt instanceof Date ? u.createdAt.toISOString() : null,
        })),
        assets: assets.map((a) => {
          const eligibility = evaluateRentalEligibility(
            a.charges as RentalChargeBreakdown,
            (a.comparableQuotes ?? []) as BenchmarkQuote[]
          );
          return {
            id: String(a._id),
            title: String(a.title ?? ""),
            category: String(a.category ?? "equipment"),
            ownerName: String(a.ownerName ?? ""),
            villageName: String(a.villageName ?? ""),
            moderationState: String(a.moderationState ?? "held"),
            eligibility: {
              eligible: eligibility.eligible,
              totalPaise: eligibility.totalPaise,
              referencePaise: eligibility.referencePaise,
              savingPct: eligibility.savingPct,
              explanation: eligibility.explanation,
            },
            createdAt: a.createdAt instanceof Date ? a.createdAt.toISOString() : null,
          };
        }),
        bookings: bookings.map((b) => ({
          id: String(b._id),
          assetId: String(b.assetId ?? ""),
          assetTitle: String(b.assetTitle ?? assetTitleById.get(String(b.assetId)) ?? "Rental booking"),
          renterName: userNameById.get(String(b.renterId)) ?? String(b.renterId ?? ""),
          ownerName: userNameById.get(String(b.ownerId)) ?? String(b.ownerId ?? ""),
          state: String(b.state ?? "REQUESTED"),
          startDate: b.startDate ? String(b.startDate) : null,
          endDate: b.endDate ? String(b.endDate) : null,
          totalPaise: Number(b.totalPaise ?? 0),
          createdAt: b.createdAt instanceof Date ? b.createdAt.toISOString() : null,
        })),
        disputes: disputes.map((d) => ({
          id: String(d._id),
          bookingId: String(d.bookingId ?? ""),
          reason: String(d.reason ?? ""),
          status: String(d.status ?? "open"),
          createdAt: d.createdAt instanceof Date ? d.createdAt.toISOString() : null,
        })),
        rules: rules.map((r) => ({
          id: String(r._id),
          ruleKey: String(r.ruleKey ?? ""),
          cropName: typeof r.cropName === "object" && r.cropName ? String((r.cropName as Record<string, unknown>).en ?? r.cropId) : String(r.cropId ?? ""),
          season: String(r.season ?? ""),
          version: String(r.version ?? "1.0.0"),
          status: String(r.status ?? "approved"),
          phRange: r.phRange ?? null,
          reviewedBy: String(r.reviewedBy ?? ""),
        })),
        fields: fields.map((f) => ({
          id: String(f._id),
          name: String(f.name ?? ""),
          villageCode: String(f.villageCode ?? ""),
          areaAcres: Number(f.areaAcres ?? 0),
          season: String(f.season ?? "kharif"),
          waterReliability: String(f.waterReliability ?? "unknown"),
        })),
        plans: plans.map((p) => ({
          id: String(p._id),
          name: String(p.name ?? ""),
          areaAcres: Number(p.areaAcres ?? 0),
          expectedSaleableQuintals: Number(p.expectedSaleableQuintals ?? 0),
          expectedPricePerQuintalPaise: Number(p.expectedPricePerQuintalPaise ?? 0),
          createdAt: p.createdAt instanceof Date ? p.createdAt.toISOString() : null,
        })),
        auditLogs: auditLogs.map((entry) => ({
          id: String(entry._id),
          actorId: String(entry.actorId ?? "system"),
          action: String(entry.action ?? "event"),
          targetId: entry.targetId ? String(entry.targetId) : null,
          reason: entry.reason ? String(entry.reason) : null,
          createdAt: entry.createdAt instanceof Date ? entry.createdAt.toISOString() : null,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
