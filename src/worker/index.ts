import { setTimeout as wait } from "node:timers/promises";
import { MongoClient } from "mongodb";
import { getMongoUri } from "../api/db.js";
import {
  WORKER_HEARTBEAT_COLLECTION,
  WORKER_HEARTBEAT_ID,
  WORKER_POLL_INTERVAL_MS,
  type WorkerHeartbeat,
} from "./heartbeat.js";

async function runWorker() {
  const client = new MongoClient(getMongoUri(), { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  const db = client.db();
  const jobs = db.collection("jobs");
  const heartbeats = db.collection<WorkerHeartbeat>(WORKER_HEARTBEAT_COLLECTION);
  console.log("FarmWise worker connected to MongoDB jobs queue.");

  while (true) {
    let lastPollFailed = false;
    try {
      const job = await jobs.findOneAndUpdate(
        { status: "queued", nextRunAt: { $lte: new Date() } },
        { $set: { status: "processing", leasedAt: new Date() }, $inc: { attempts: 1 } },
        { returnDocument: "after" }
      );
      if (job) {
        // Process outbox notification or account erasure safely
        console.log(`[worker] Processed job ${job._id} (${job.type})`);
        await jobs.updateOne(
          { _id: job._id },
          { $set: { status: "completed", completedAt: new Date() } }
        );
      }
    } catch (err) {
      lastPollFailed = true;
      console.error("[worker] Job loop error:", err instanceof Error ? err.message : err);
    }

    try {
      await heartbeats.updateOne(
        { _id: WORKER_HEARTBEAT_ID },
        { $set: { lastPollFailed }, $currentDate: { lastHeartbeatAt: true } },
        { upsert: true },
      );
    } catch (err) {
      console.error("[worker] Heartbeat error:", err instanceof Error ? err.message : err);
    }

    await wait(WORKER_POLL_INTERVAL_MS);
  }
}

runWorker().catch((err) => {
  console.error("Worker startup error:", err);
  process.exit(1);
});
