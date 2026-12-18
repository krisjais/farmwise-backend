import fs from "node:fs";
import path from "node:path";
import express from "express";

if (process.env.NODE_ENV !== "test") {
  for (const envPath of [path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "backend/.env")]) {
    if (fs.existsSync(envPath) && typeof process.loadEnvFile === "function") {
      process.loadEnvFile(envPath);
      break;
    }
  }
}
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { connectDb, getDb } from "./db.js";
import { attachSessionMiddleware, requestIdMiddleware } from "./middleware/auth.js";
import { createAdminRouter } from "./routes/admin.js";
import { assistantRouter } from "./routes/assistant.js";
import { authRouter } from "./routes/auth.js";
import { farmRouter } from "./routes/farm.js";
import { plansRouter } from "./routes/plans.js";
import { rentalsRouter } from "./routes/rentals.js";
import { reportsRouter } from "./routes/reports.js";
import { reviewRouter } from "./routes/review.js";
import { trackingRouter } from "./routes/tracking.js";
import { salesRouter } from "./routes/sales.js";

const ERROR_WINDOW_SECONDS = 300;

export function createApp() {
  const app = express();
  const allowedOrigin = process.env.NEXT_PUBLIC_APP_ORIGIN ?? "http://localhost:3000";
  const errorBuckets = new Map<number, { second: number; count: number }>();

  function readApiStatus() {
    const cutoff = Math.floor(process.uptime()) - ERROR_WINDOW_SECONDS;
    let recentErrors = 0;
    for (const { second, count } of errorBuckets.values()) {
      if (second > cutoff) recentErrors += count;
    }
    return { recentErrors, errorWindowSeconds: ERROR_WINDOW_SECONDS };
  }

  app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
  app.use(
    cors({
      origin: (origin, callback) => {
        if (
          !origin ||
          origin === allowedOrigin ||
          /^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+):(3000|8081|19006)$/.test(origin)
        ) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    })
  );
  app.use("/api/v1", (_req, res, next) => {
    res.once("finish", () => {
      if (res.statusCode >= 500 && res.statusCode < 600) {
        const second = Math.floor(process.uptime());
        const index = second % ERROR_WINDOW_SECONDS;
        const bucket = errorBuckets.get(index);
        if (bucket?.second === second) bucket.count++;
        else errorBuckets.set(index, { second, count: 1 });
      }
    });
    next();
  });
  app.use("/api/v1/reports", express.json({ limit: "8mb" }));
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());
  app.use(requestIdMiddleware);

  // Health checks
  app.get("/api/v1/health/live", (_req, res) => {
    res.json({ status: "ok", mode: process.env.APP_MODE ?? "demo" });
  });

  app.get("/api/v1/health/ready", async (req, res) => {
    try {
      await getDb().command({ ping: 1 });
      res.json({ status: "ready", db: "connected" });
    } catch {
      res.status(503).json({
        error: { code: "DB_UNAVAILABLE", requestId: req.requestId, retryable: true, message: "Database unavailable." },
      });
    }
  });

  app.use(attachSessionMiddleware);
  app.use("/api/v1", createAdminRouter(readApiStatus));
  app.use("/api/v1", authRouter);
  app.use("/api/v1", farmRouter);
  app.use("/api/v1", plansRouter);
  app.use("/api/v1", rentalsRouter);
  app.use("/api/v1", salesRouter);
  app.use("/api/v1", trackingRouter);
  app.use("/api/v1", reportsRouter);
  app.use("/api/v1", reviewRouter);
  app.use("/api/v1", assistantRouter);

  // Global error handler — never leak stack traces
  app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(`[${req.requestId}] API Error:`, err instanceof Error ? err.message : "Unknown error");
    res.status(500).json({
      error: {
        code: "INTERNAL_ERROR",
        requestId: req.requestId,
        retryable: true,
        message: "Something went wrong. Your inputs are preserved; please try again.",
      },
    });
  });

  return app;
}

const port = Number(process.env.PORT ?? 4000);

if (process.env.NODE_ENV !== "test") {
  const host = process.env.HOST ?? "0.0.0.0";
  connectDb()
    .then(() => {
      const app = createApp();
      app.listen(port, host, () => {
        console.log(`FarmWise API listening on http://${host}:${port}`);
      });
    })
    .catch((err) => {
      console.error("Failed to connect to MongoDB:", err);
      process.exit(1);
    });
}
