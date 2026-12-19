import crypto from "node:crypto";
import { Router, type Response } from "express";
import { z } from "zod";
import { col } from "../db.js";
import {
  extractSessionToken,
  hashPassword,
  hashToken,
  normalizeContact,
  requireAuth,
  verifyPassword,
} from "../middleware/auth.js";
import { LocaleSchema, type UserRole } from "../../domain/index.js";

export const authRouter = Router();

const DemoLoginSchema = z.object({
  userId: z.enum(["u_meera", "u_suresh", "u_kiran", "u_bidkin_owner", "u_reviewer", "u_admin"]),
});

const RegisterSchema = z.object({
  name: z.string().trim().min(2, "Enter your full name (at least 2 characters).").max(80),
  contact: z.string().trim().min(4, "Enter a valid phone number or email address.").max(120),
  password: z.string().min(6, "Password must be at least 6 characters.").max(128),
  role: z.enum(["farmer", "owner"]).default("farmer"),
  locale: LocaleSchema.default("en-IN"),
});

const LoginSchema = z.object({
  contact: z.string().trim().min(3, "Enter your email or phone number.").max(120),
  password: z.string().min(1, "Enter your password.").max(128),
});

function isLiveEnvironment(): boolean {
  return (process.env.APP_MODE ?? "demo") !== "demo";
}

function hasElevatedDemoRole(user: Record<string, unknown>): boolean {
  return Boolean(user.isDemo) && Array.isArray(user.roles) && user.roles.some((role) => role === "admin" || role === "reviewer");
}

async function issueSession(
  res: Response,
  user: Record<string, unknown> & { _id: unknown },
  auditAction: string,
  requestId: string
) {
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
    action: auditAction,
    requestId,
    createdAt: new Date(),
  });

  res.cookie("fw_session", rawToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });

  return {
    id: String(user._id),
    name: String(user.name),
    roles: (user.roles as UserRole[]) ?? ["farmer"],
    locale: (user.locale as string) ?? "en-IN",
    isDemo: Boolean(user.isDemo),
    sessionToken: rawToken,
  };
}

authRouter.post("/auth/register", async (req, res, next) => {
  try {
    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({
        error: {
          code: "VALIDATION_ERROR",
          requestId: req.requestId,
          retryable: false,
          message: parsed.error.issues[0]?.message ?? "Check your sign-up details.",
        },
      });
      return;
    }

    const normalized = normalizeContact(parsed.data.contact);
    const isEmail = normalized.includes("@");
    const existing = await col("users").findOne({
      $or: [{ contact: normalized }, ...(isEmail ? [{ email: normalized }] : [])],
    });
    if (existing) {
      res.status(409).json({
        error: {
          code: "ACCOUNT_EXISTS",
          requestId: req.requestId,
          retryable: false,
          message: "An account with this phone or email already exists. Please sign in instead.",
        },
      });
      return;
    }

    const roles: UserRole[] = parsed.data.role === "owner" ? ["farmer", "owner"] : ["farmer"];
    const userId = `u_${crypto.randomBytes(6).toString("hex")}`;
    const newUser = {
      _id: userId as any,
      name: parsed.data.name,
      contact: normalized,
      ...(isEmail ? { email: normalized } : {}),
      passwordHash: hashPassword(parsed.data.password),
      roles,
      locale: parsed.data.locale,
      isDemo: false,
      createdAt: new Date(),
    };

    await col("users").insertOne(newUser as any);
    const sessionUser = await issueSession(res, newUser, "user_registered", req.requestId);
    res.status(201).json({ user: sessionUser });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/auth/login", async (req, res, next) => {
  try {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({
        error: {
          code: "VALIDATION_ERROR",
          requestId: req.requestId,
          retryable: false,
          message: parsed.error.issues[0]?.message ?? "Enter your login credentials.",
        },
      });
      return;
    }

    const normalized = normalizeContact(parsed.data.contact);
    const user = await col("users").findOne({
      $or: [{ contact: normalized }, { email: normalized }],
    });

    if (!user || typeof user.passwordHash !== "string" || !verifyPassword(parsed.data.password, user.passwordHash)) {
      res.status(401).json({
        error: {
          code: "INVALID_CREDENTIALS",
          requestId: req.requestId,
          retryable: false,
          message: "Incorrect phone/email or password.",
        },
      });
      return;
    }

    if (isLiveEnvironment() && hasElevatedDemoRole(user)) {
      res.status(403).json({
        error: { code: "DEMO_ROLE_RESTRICTED", requestId: req.requestId, retryable: false, message: "Demo administrator and reviewer accounts are disabled on the live environment." },
      });
      return;
    }

    const sessionUser = await issueSession(res, user, "user_login", req.requestId);
    res.json({ user: sessionUser });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/auth/demo-login", async (req, res, next) => {
  try {
    const demoLoginEnabled = (process.env.APP_MODE ?? "demo") === "demo" || process.env.ENABLE_DEMO_LOGINS === "true";
    if (!demoLoginEnabled) {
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
    if (isLiveEnvironment() && ["u_admin", "u_reviewer"].includes(parsed.data.userId)) {
      res.status(403).json({
        error: { code: "DEMO_ROLE_RESTRICTED", requestId: req.requestId, retryable: false, message: "Demo administrator and reviewer accounts are disabled on the live environment." },
      });
      return;
    }
    const user = await col("users").findOne({ _id: parsed.data.userId as any, isDemo: true });
    if (!user) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Demo user not seeded." } });
      return;
    }

    const sessionUser = await issueSession(res, user, "demo_login", req.requestId);
    res.json({ user: sessionUser });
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
    const token = extractSessionToken(req);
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
