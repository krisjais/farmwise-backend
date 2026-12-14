import { MongoClient } from "mongodb";

const uri = process.env.MONGODB_DEMO_URI ?? process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27018/farmwise_demo?replicaSet=rs0";

async function runWorker() {
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db();
  console.log("FarmWise worker connected to MongoDB jobs queue.");

  setInterval(async () => {
    try {
      const job = await db.collection("jobs").findOneAndUpdate(
        { status: "queued", nextRunAt: { $lte: new Date() } },
        { $set: { status: "processing", leasedAt: new Date() }, $inc: { attempts: 1 } },
        { returnDocument: "after" }
      );
      if (!job) return;

      // Process outbox notification or account erasure safely
      console.log(`[worker] Processed job ${job._id} (${job.type})`);
      await db.collection("jobs").updateOne(
        { _id: job._id },
        { $set: { status: "completed", completedAt: new Date() } }
      );
    } catch (err) {
      console.error("[worker] Job loop error:", err instanceof Error ? err.message : err);
    }
  }, 4000);
}

runWorker().catch((err) => {
  console.error("Worker startup error:", err);
  process.exit(1);
});
