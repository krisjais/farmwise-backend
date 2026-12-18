import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { AskAssistantSchema, sanitizeAgentActions } from "../../domain/index.js";
import { col } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { askFarmWiseAssistant, generateRuleBasedAnswer } from "../services/assistant.js";
import { buildFieldDashboardSnapshot } from "../services/dashboard.js";
import { rentalSearchFromMessage } from "../services/rentals.js";

export const assistantRouter = Router();

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 20;
const rateBuckets = new Map<string, number[]>();

export function clearAssistantRateLimitForTest(): void {
  rateBuckets.clear();
}

function checkRateLimit(userId: string): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const cutoff = now - RATE_WINDOW_MS;
  const recent = (rateBuckets.get(userId) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= RATE_MAX_REQUESTS) {
    const oldest = recent[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - now) / 1000));
    rateBuckets.set(userId, recent);
    return { allowed: false, retryAfterSeconds };
  }
  recent.push(now);
  rateBuckets.set(userId, recent);
  return { allowed: true, retryAfterSeconds: 0 };
}

assistantRouter.get("/assistant/status", requireAuth, async (req, res, next) => {
  try {
    const userDoc = await col("users").findOne({ _id: req.user!.id as any }, { projection: { aiExternalConsent: 1 } });
    const configured = Boolean(process.env.GEMINI_API_KEY?.trim());
    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      externalAiConfigured: configured,
      providerName: configured ? "Gemini" : "Rule-based",
      aiExternalConsent: (userDoc?.aiExternalConsent as "external_ai" | "local_only" | undefined) ?? null,
    });
  } catch (err) {
    next(err);
  }
});

assistantRouter.post("/assistant/validate-actions", requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({
      fieldId: z.string().trim().min(1).max(64),
      actions: z.array(z.unknown()).max(12),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({
        error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "fieldId and actions array are required." },
      });
      return;
    }
    const { fieldId, actions: rawActions } = parsed.data;
    const field = await col("fields").findOne({ _id: fieldId as any, ownerId: req.user!.id });
    if (!field) {
      res.status(404).json({
        error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." },
      });
      return;
    }
    const [reports, bookings] = await Promise.all([
      col("soilReports").find({ ownerId: req.user!.id, fieldId }, { projection: { _id: 1 } }).toArray(),
      col("bookings").find({ $or: [{ renterId: req.user!.id }, { ownerId: req.user!.id }] }, { projection: { _id: 1 } }).toArray(),
    ]);
    const result = sanitizeAgentActions(rawActions, {
      activeFieldId: fieldId,
      authorizedReportIds: new Set(reports.map((r) => String(r._id))),
      authorizedBookingIds: new Set(bookings.map((b) => String(b._id))),
    });
    res.setHeader("Cache-Control", "private, no-store");
    res.json(result);
  } catch (err) {
    next(err);
  }
});

assistantRouter.post("/assistant/consent", requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({ choice: z.enum(["external_ai", "local_only"]) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({
        error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Choose external_ai or local_only." },
      });
      return;
    }
    await col("users").updateOne(
      { _id: req.user!.id as any },
      { $set: { aiExternalConsent: parsed.data.choice, aiConsentUpdatedAt: new Date() } }
    );
    res.json({ ok: true, aiExternalConsent: parsed.data.choice });
  } catch (err) {
    next(err);
  }
});

assistantRouter.post("/assistant/validate-actions", requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({
      fieldId: z.string().trim().min(1).max(64),
      actions: z.array(z.unknown()).max(12),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({
        error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "fieldId and actions array are required." },
      });
      return;
    }
    const { fieldId, actions: rawActions } = parsed.data;
    const field = await col("fields").findOne({ _id: fieldId as any, ownerId: req.user!.id });
    if (!field) {
      res.status(404).json({
        error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." },
      });
      return;
    }
    const [reports, bookings] = await Promise.all([
      col("soilReports").find({ ownerId: req.user!.id, fieldId }, { projection: { _id: 1 } }).toArray(),
      col("bookings").find({ $or: [{ renterId: req.user!.id }, { ownerId: req.user!.id }] }, { projection: { _id: 1 } }).toArray(),
    ]);
    const result = sanitizeAgentActions(rawActions, {
      activeFieldId: fieldId,
      authorizedReportIds: new Set(reports.map((r) => String(r._id))),
      authorizedBookingIds: new Set(bookings.map((b) => String(b._id))),
    });
    res.setHeader("Cache-Control", "private, no-store");
    res.json(result);
  } catch (err) {
    next(err);
  }
});

assistantRouter.get("/assistant/conversations", requireAuth, async (req, res, next) => {
  try {
    const fieldId = typeof req.query.fieldId === "string" ? req.query.fieldId.trim() : "";
    if (!fieldId) {
      res.status(422).json({
        error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "fieldId is required." },
      });
      return;
    }
    const field = await col("fields").findOne({ _id: fieldId as any, ownerId: req.user!.id });
    if (!field) {
      res.status(404).json({
        error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." },
      });
      return;
    }
    const conv = await col("aiConversations").findOne(
      { userId: req.user!.id, fieldId },
      { sort: { updatedAt: -1 } }
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      conversation: conv
        ? {
            id: String(conv._id),
            fieldId: String(conv.fieldId),
            messages: Array.isArray(conv.messages) ? conv.messages : [],
            updatedAt: conv.updatedAt instanceof Date ? conv.updatedAt.toISOString() : null,
          }
        : null,
    });
  } catch (err) {
    next(err);
  }
});

assistantRouter.post("/assistant/validate-actions", requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({
      fieldId: z.string().trim().min(1).max(64),
      actions: z.array(z.unknown()).max(12),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({
        error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "fieldId and actions array are required." },
      });
      return;
    }
    const { fieldId, actions: rawActions } = parsed.data;
    const field = await col("fields").findOne({ _id: fieldId as any, ownerId: req.user!.id });
    if (!field) {
      res.status(404).json({
        error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." },
      });
      return;
    }
    const [reports, bookings] = await Promise.all([
      col("soilReports").find({ ownerId: req.user!.id, fieldId }, { projection: { _id: 1 } }).toArray(),
      col("bookings").find({ $or: [{ renterId: req.user!.id }, { ownerId: req.user!.id }] }, { projection: { _id: 1 } }).toArray(),
    ]);
    const result = sanitizeAgentActions(rawActions, {
      activeFieldId: fieldId,
      authorizedReportIds: new Set(reports.map((r) => String(r._id))),
      authorizedBookingIds: new Set(bookings.map((b) => String(b._id))),
    });
    res.setHeader("Cache-Control", "private, no-store");
    res.json(result);
  } catch (err) {
    next(err);
  }
});

assistantRouter.post("/assistant/ask", requireAuth, async (req, res, next) => {
  try {
    const rate = checkRateLimit(req.user!.id);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      res.status(429).json({
        error: {
          code: "RATE_LIMITED",
          requestId: req.requestId,
          retryable: true,
          message: `Too many questions in one minute. Please wait ${rate.retryAfterSeconds}s.`,
        },
      });
      return;
    }

    const parsed = AskAssistantSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({
        error: {
          code: "VALIDATION_ERROR",
          requestId: req.requestId,
          retryable: false,
          message: parsed.error.issues[0]?.message ?? "Check your question and field.",
        },
      });
      return;
    }

    const { message, language, fieldId, reportId, conversationId, dashboardVersion, mode, interactionMode } = parsed.data;

    // 1. Verify field ownership
    const field = await col("fields").findOne({ _id: fieldId as any });
    if (!field || String(field.ownerId) !== req.user!.id) {
      res.status(404).json({
        error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." },
      });
      return;
    }

    // 1b. Verify report ownership if reportId is attached
    if (reportId) {
      const reportDoc = await col("soilReports").findOne({ _id: reportId as any, ownerId: req.user!.id, fieldId });
      if (!reportDoc) {
        res.status(404).json({
          error: { code: "REPORT_NOT_FOUND", requestId: req.requestId, retryable: false, message: "Soil report not found for this field." },
        });
        return;
      }
    }

    // 2. Verify conversation ownership & matching fieldId if conversationId supplied
    let convDoc: Record<string, any> | null = null;
    if (conversationId) {
      convDoc = await col("aiConversations").findOne({ _id: conversationId as any });
      if (!convDoc || String(convDoc.userId) !== req.user!.id || String(convDoc.fieldId) !== fieldId) {
        res.status(404).json({
          error: {
            code: "CONVERSATION_NOT_FOUND",
            requestId: req.requestId,
            retryable: false,
            message: "Conversation not found for this field.",
          },
        });
        return;
      }
    }

    // 3. Build current verified dashboard snapshot (always fetch fresh weather for weather questions or expired cache)
    const isWeatherQuestion = /(baarish|barish|rain|weather|mausam|havaman|forecast|temp|पाऊस|हवामान|बारिश|मौसम)/i.test(message);
    const rentals = rentalSearchFromMessage(message);
    let snapshot = await buildFieldDashboardSnapshot(req.user!.id, field, { refreshWeather: isWeatherQuestion, rentals });
    if (snapshot.weather.data?.expired) {
      snapshot = await buildFieldDashboardSnapshot(req.user!.id, field, { refreshWeather: true, rentals });
    }
    const snapshotUpdated = Boolean(dashboardVersion && dashboardVersion !== snapshot.dashboardVersion);

    const existingMessages = Array.isArray(convDoc?.messages) ? convDoc.messages : [];
    const recentForPrompt = existingMessages
      .filter((m: any) => m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string")
      .slice(-4)
      .map((m: any) => ({ role: m.role as "user" | "assistant", text: m.text as string }));

    const [userReports, userBookings] = await Promise.all([
      col("soilReports").find({ ownerId: req.user!.id, fieldId }, { projection: { _id: 1 } }).toArray(),
      col("bookings").find({ $or: [{ renterId: req.user!.id }, { ownerId: req.user!.id }] }, { projection: { _id: 1 } }).toArray(),
    ]);
    const authorizedReportIds = new Set(userReports.map((r) => String(r._id)));
    const authorizedBookingIds = new Set(userBookings.map((b) => String(b._id)));

    // 4. Generate answer via Gemini or rule-based verified summary
    let result;
    try {
      result = await askFarmWiseAssistant({
        message,
        preferredLocale: language ?? req.user!.locale,
        mode,
        interactionMode,
        snapshot,
        userId: req.user!.id,
        reportId: reportId ?? null,
        authorizedReportIds,
        authorizedBookingIds,
        recentMessages: recentForPrompt,
      });
    } catch {
      const ruleFallback = generateRuleBasedAnswer(message, language ?? req.user!.locale, snapshot);
      res.status(502).json({
        error: {
          code: "AI_PROVIDER_ERROR",
          requestId: req.requestId,
          retryable: true,
          message: "Ask FarmWise AI could not reach the external AI provider. You can retry or use the rule-based summary.",
        },
        fallback: ruleFallback,
        dashboardVersion: snapshot.dashboardVersion,
        snapshotUpdated,
        refreshedDashboard: snapshotUpdated ? snapshot : null,
      });
      return;
    }

    // 5. Persist user & assistant messages scoped to (userId, fieldId)
    const now = new Date();
    const convId = convDoc ? String(convDoc._id) : `conv_${crypto.randomBytes(6).toString("hex")}`;
    const userTurn = {
      id: `msg_${crypto.randomBytes(5).toString("hex")}`,
      role: "user" as const,
      text: message,
      fieldName: snapshot.field.name,
      villageName: snapshot.field.villageName,
      createdAt: now.toISOString(),
    };
    const assistantTurn = {
      id: `msg_${crypto.randomBytes(5).toString("hex")}`,
      role: "assistant" as const,
      text: result.answer,
      citations: result.citations,
      followUpQuestion: result.followUpQuestion,
      action: result.action,
      providerMode: result.providerMode,
      interactionMode: result.interactionMode ?? interactionMode,
      agentActions: result.agentActions ?? [],
      fieldName: snapshot.field.name,
      villageName: snapshot.field.villageName,
      createdAt: new Date(now.getTime() + 1).toISOString(),
    };

    if (convDoc) {
      await col("aiConversations").updateOne(
        { _id: convDoc._id, userId: req.user!.id, fieldId },
        {
          $push: { messages: { $each: [userTurn, assistantTurn], $slice: -40 } } as any,
          $set: { updatedAt: now },
        }
      );
    } else {
      await col("aiConversations").insertOne({
        _id: convId,
        userId: req.user!.id,
        fieldId,
        messages: [userTurn, assistantTurn],
        createdAt: now,
        updatedAt: now,
      } as any);
    }

    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      conversationId: convId,
      fieldId,
      turn: assistantTurn,
      dashboardVersion: snapshot.dashboardVersion,
      snapshotUpdated,
      refreshedDashboard: snapshotUpdated ? snapshot : null,
    });
  } catch (err) {
    next(err);
  }
});

assistantRouter.post("/assistant/validate-actions", requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({
      fieldId: z.string().trim().min(1).max(64),
      actions: z.array(z.unknown()).max(12),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({
        error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "fieldId and actions array are required." },
      });
      return;
    }
    const { fieldId, actions: rawActions } = parsed.data;
    const field = await col("fields").findOne({ _id: fieldId as any, ownerId: req.user!.id });
    if (!field) {
      res.status(404).json({
        error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." },
      });
      return;
    }
    const [reports, bookings] = await Promise.all([
      col("soilReports").find({ ownerId: req.user!.id, fieldId }, { projection: { _id: 1 } }).toArray(),
      col("bookings").find({ $or: [{ renterId: req.user!.id }, { ownerId: req.user!.id }] }, { projection: { _id: 1 } }).toArray(),
    ]);
    const result = sanitizeAgentActions(rawActions, {
      activeFieldId: fieldId,
      authorizedReportIds: new Set(reports.map((r) => String(r._id))),
      authorizedBookingIds: new Set(bookings.map((b) => String(b._id))),
    });
    res.setHeader("Cache-Control", "private, no-store");
    res.json(result);
  } catch (err) {
    next(err);
  }
});
