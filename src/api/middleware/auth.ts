import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { col } from "../db.js";
import type { UserRole, LocaleCode } from "../../domain/index.js";

export interface SessionUser {
  id: string;
  name: string;
  contact: string;
  roles: UserRole[];
  locale: LocaleCode;
  isDemo: boolean;
}

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      user?: SessionUser;
    }
  }
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, keyHex] = storedHash.split(":");
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, "hex");
  const derived = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

export function normalizeContact(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.includes("@")) {
    return trimmed.toLowerCase();
  }
  const digits = trimmed.replace(/[\s\-()]/g, "");
  if (/^\d{10}$/.test(digits)) {
    return `+91${digits}`;
  }
  return digits;
}

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const id = (req.headers["x-request-id"] as string) || `fw_${crypto.randomBytes(6).toString("hex")}`;
  req.requestId = id;
  res.setHeader("X-Request-Id", id);
  next();
}

export function extractSessionToken(req: Request): string | undefined {
  const cookieToken = req.cookies?.fw_session as string | undefined;
  if (cookieToken) return cookieToken;
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  return undefined;
}

export async function attachSessionMiddleware(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const token = extractSessionToken(req);
    if (!token) {
      next();
      return;
    }
    const tokenHash = hashToken(token);
    const session = await col("sessions").findOne({
      tokenHash,
      revokedAt: { $exists: false },
      expiresAt: { $gt: new Date() },
    });
    if (!session) {
      next();
      return;
    }
    const user = await col("users").findOne({ _id: session.userId });
    if (!user) {
      next();
      return;
    }
    req.user = {
      id: String(user._id),
      name: String(user.name),
      contact: String(user.contact),
      roles: (user.roles as UserRole[]) ?? ["farmer"],
      locale: (user.locale as LocaleCode) ?? "en-IN",
      isDemo: Boolean(user.isDemo),
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({
      error: {
        code: "UNAUTHORIZED",
        requestId: req.requestId,
        retryable: false,
        message: "Sign in to save private plans, add soil tests, or request rentals.",
      },
    });
    return;
  }
  next();
}

export function requireRole(...allowed: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        error: {
          code: "UNAUTHORIZED",
          requestId: req.requestId,
          retryable: false,
          message: "Authentication required.",
        },
      });
      return;
    }
    const elevatedRoleRequested = allowed.includes("admin") || allowed.includes("reviewer");
    if (
      elevatedRoleRequested &&
      req.user.isDemo &&
      (process.env.APP_MODE ?? "demo") !== "demo"
    ) {
      res.status(403).json({
        error: {
          code: "DEMO_ROLE_RESTRICTED",
          requestId: req.requestId,
          retryable: false,
          message: "Demo administrator and reviewer access is disabled on the live environment.",
        },
      });
      return;
    }
    const hasRole = req.user.roles.some((r) => allowed.includes(r));
    if (!hasRole) {
      res.status(403).json({
        error: {
          code: "FORBIDDEN",
          requestId: req.requestId,
          retryable: false,
          message: "You do not have permission for this action.",
        },
      });
      return;
    }
    next();
  };
}
