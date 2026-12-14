import express from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { connectDb, getDb } from "./db.js";
import { attachSessionMiddleware, requestIdMiddleware } from "./middleware/auth.js";
import { authRouter } from "./routes/auth.js";
import { farmRouter } from "./routes/farm.js";
import { plansRouter } from "./routes/plans.js";
import { rentalsRouter } from "./routes/rentals.js";
import { reviewRouter } from "./routes/review.js";

export function createApp() {
  const app = express();
  const allowedOrigin = process.env.NEXT_PUBLIC_APP_ORIGIN ?? "http://localhost:3000";

  app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
  app.use(
    cors({
      origin: allowedOrigin,
      credentials: true,
    })
  );
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());
  app.use(requestIdMiddleware);
  app.use(attachSessionMiddleware);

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

  app.use("/api/v1", authRouter);
  app.use("/api/v1", farmRouter);
  app.use("/api/v1", plansRouter);
  app.use("/api/v1", rentalsRouter);
  app.use("/api/v1", reviewRouter);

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
  connectDb()
    .then(() => {
      const app = createApp();
      app.listen(port, "127.0.0.1", () => {
        console.log(`FarmWise API listening on http://127.0.0.1:${port}`);
      });
    })
    .catch((err) => {
      console.error("Failed to connect to MongoDB:", err);
      process.exit(1);
    });
}
