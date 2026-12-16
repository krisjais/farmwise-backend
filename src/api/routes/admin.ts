import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { evaluateRentalEligibility, type BenchmarkQuote, type RentalChargeBreakdown } from "../../domain/index.js";
import {
  WORKER_HEARTBEAT_COLLECTION,
  WORKER_HEARTBEAT_ID,
  WORKER_HEARTBEAT_TIMEOUT_MS,
  type WorkerHeartbeat,
} from "../../worker/heartbeat.js";
import { col, getClient } from "../db.js";
import { requireRole } from "../middleware/auth.js";

const STALLED_JOB_AGE_MS = 60_000;
const AUDIT_ACTIONS = ["demo_login", "asset_published", "asset_held", "rule_approved", "rule_withdrawn", "user_roles_updated"] as const;
const manageableRoles = ["owner", "reviewer"] as const;
const roleList = z.array(z.enum(manageableRoles)).max(manageableRoles.length)
  .refine((roles) => new Set(roles).size === roles.length);
const accessChangeSchema = z.object({
  expectedRoles: roleList,
  roles: roleList,
  reason: z.string().trim().min(3).max(240),
}).strict();

interface ManagedAccount {
  _id: string | ObjectId;
  roles?: string[];
}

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
      const [users, assets, bookings, disputes, rules, auditLogs] = await Promise.all([
        col("users").find({}).sort({ createdAt: -1 }).limit(50).toArray(),
        col("assets").find({}).sort({ createdAt: -1 }).limit(50).toArray(),
        col("bookings").find({}).sort({ createdAt: -1 }).limit(50).toArray(),
        col("disputes").find({}).sort({ createdAt: -1 }).limit(30).toArray(),
        col("cropRules").find({}).limit(30).toArray(),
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
        auditLogs: auditLogs.map((entry) => ({
          id: String(entry._id),
          actorId: String(entry.actorId ?? "system"),
          action: String(entry.action ?? "event"),
          targetId: entry.targetId ? String(entry.targetId) : null,
          reason: entry.reason ? String(entry.reason) : null,
          previousRoles: Array.isArray(entry.previousRoles) ? entry.previousRoles : undefined,
          roles: Array.isArray(entry.roles) ? entry.roles : undefined,
          createdAt: entry.createdAt instanceof Date ? entry.createdAt.toISOString() : null,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/admin/users/:id/roles", requireRole("admin"), async (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const parsed = accessChangeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Choose owner or reviewer access and enter a reason of 3 to 240 characters." } });
      return;
    }

    const actorId = req.user!.id;
    const targetId = req.params.id;
    const { expectedRoles, roles, reason } = parsed.data;

    try {
      const result = await getClient().withSession((session) => session.withTransaction(async () => {
        const users = col<ManagedAccount>("users");
        const account = await users.findOne({ _id: targetId }, { session, projection: { roles: 1 } })
          ?? (ObjectId.isValid(targetId) ? await users.findOne({ _id: new ObjectId(targetId) }, { session, projection: { roles: 1 } }) : null);

        if (!account) return { kind: "missing" } as const;
        const storedRoles = account.roles ?? ["farmer"];
        if (storedRoles.includes("admin") || String(account._id) === actorId) return { kind: "protected" } as const;

        const current = manageableRoles.filter((role) => storedRoles.includes(role));
        if (current.length === roles.length && current.every((role) => roles.includes(role))) {
          return { kind: "saved", roles: storedRoles } as const;
        }
        if (current.length !== expectedRoles.length || current.some((role) => !expectedRoles.includes(role))) {
          return { kind: "conflict" } as const;
        }

        const updatedRoles = [...storedRoles.filter((role) => role !== "owner" && role !== "reviewer"), ...roles];
        await users.updateOne({ _id: account._id }, { $set: { roles: updatedRoles } }, { session });
        await col("audit").insertOne({
          actorId,
          action: "user_roles_updated",
          targetId: String(account._id),
          previousRoles: current,
          roles,
          reason,
          requestId: req.requestId,
          createdAt: new Date(),
        }, { session });
        return { kind: "saved", roles: updatedRoles } as const;
      }));

      switch (result.kind) {
        case "saved":
          res.json({ roles: result.roles });
          break;
        case "missing":
          res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Account not found." } });
          break;
        case "protected":
          res.status(403).json({ error: { code: "PROTECTED_ACCOUNT", requestId: req.requestId, retryable: false, message: "Administrator accounts are protected." } });
          break;
        case "conflict":
          res.status(409).json({ error: { code: "ACCESS_CONFLICT", requestId: req.requestId, retryable: true, message: "Access changed since you opened the editor. Reopen it to review the latest roles." } });
          break;
      }
    } catch (err) {
      next(err);
    }
  });

  return router;
}
