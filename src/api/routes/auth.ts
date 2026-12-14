import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { col } from "../db.js";
import { hashToken, requireAuth } from "../middleware/auth.js";
import { LocaleSchema } from "../../domain/index.js";

export const authRouter = Router();

const DemoLoginSchema = z.object({
  userId: z.enum(["u_meera", "u_suresh", "u_kiran", "u_reviewer", "u_admin"]),
});

authRouter.post("/auth/demo-login", async (req, res, next) => {
  try {
    if ((process.env.APP_MODE ?? "demo") !== "demo") {
      res.status(403).json({
        error: { code: "DEMO_DISABLED", requestId: req.requestId, retryable: false, message: "Demo login is disabled outside demo mode." },
      });
      return;
    }
    const parsed = DemoLoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Invalid demo account." } });
      return;
    }
    const user = await col("users").findOne({ _id: parsed.data.userId as any, isDemo: true });
    if (!user) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Demo user not seeded." } });
      return;
    }

    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await col("sessions").insertOne({
      tokenHash,
      userId: user._id,
      createdAt: new Date(),
      expiresAt,
    });

    await col("audit").insertOne({
      actorId: String(user._id),
      action: "demo_login",
      requestId: req.requestId,
      createdAt: new Date(),
    });

    res.cookie("fw_session", rawToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      expires: expiresAt,
    });

    res.json({
      user: {
        id: String(user._id),
        name: user.name,
        roles: user.roles,
        locale: user.locale,
        isDemo: true,
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.get("/me", (req, res) => {
  if (!req.user) {
    res.json({ user: null });
    return;
  }
  res.json({ user: req.user });
});

authRouter.patch("/me", requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({ locale: LocaleSchema.optional() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Invalid preferences." } });
      return;
    }
    if (parsed.data.locale) {
      await col("users").updateOne({ _id: req.user!.id as any }, { $set: { locale: parsed.data.locale } });
    }
    res.json({ ok: true, locale: parsed.data.locale ?? req.user!.locale });
  } catch (err) {
    next(err);
  }
});

authRouter.delete("/auth/session", async (req, res, next) => {
  try {
    const token = req.cookies?.fw_session as string | undefined;
    if (token) {
      await col("sessions").updateOne({ tokenHash: hashToken(token) }, { $set: { revokedAt: new Date() } });
    }
    res.clearCookie("fw_session", { path: "/" });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

authRouter.delete("/me", requireAuth, async (req, res, next) => {
  try {
    await col("sessions").updateMany({ userId: req.user!.id }, { $set: { revokedAt: new Date() } });
    await col("jobs").insertOne({
      type: "account_erasure",
      actorId: req.user!.id,
      status: "queued",
      attempts: 0,
      nextRunAt: new Date(),
      createdAt: new Date(),
    });
    res.clearCookie("fw_session", { path: "/" });
    res.status(202).json({ ok: true, message: "Account erasure queued and active sessions revoked." });
  } catch (err) {
    next(err);
  }
});
