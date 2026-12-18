// Removes leftover QA users/fields created by qa-live-e2e.mjs (contact prefix qa.e2e.).
import fs from "node:fs";
import { MongoClient } from "mongodb";

const envText = fs.readFileSync(new URL("../.env", import.meta.url), "utf8");
const envVal = (key) => {
  const m = envText.match(new RegExp(`^${key}=(.*)$`, "m"));
  return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
};
const appMode = envVal("APP_MODE") || "demo";
const uri = appMode === "demo" && envVal("MONGODB_DEMO_URI") ? envVal("MONGODB_DEMO_URI") : envVal("MONGODB_URI");
if (!uri) throw new Error("Mongo URI missing");
const client = new MongoClient(uri);
await client.connect();
const db = client.db();
const users = await db.collection("users").find({ contact: { $regex: /^qa\.e2e\./ } }).project({ _id: 1 }).toArray();
const uids = users.map((u) => String(u._id));
const fields = await db.collection("fields").find({ ownerId: { $in: uids } }).project({ _id: 1, name: 1 }).toArray();
const fieldIds = fields.map((f) => String(f._id));
const plans = await db.collection("plans").find({ ownerId: { $in: uids } }).project({ _id: 1 }).toArray();
const planIds = plans.map((p) => String(p._id));
const summary = { uids, fields: fieldIds.length, plans: planIds.length };
if (uids.length) {
  summary.deleted = {
    users: (await db.collection("users").deleteMany({ _id: { $in: uids } })).deletedCount,
    sessions: (await db.collection("sessions").deleteMany({ userId: { $in: uids } })).deletedCount,
    audit: (await db.collection("audit").deleteMany({ actorId: { $in: uids } })).deletedCount,
    fields: (await db.collection("fields").deleteMany({ ownerId: { $in: uids } })).deletedCount,
    plans: (await db.collection("plans").deleteMany({ ownerId: { $in: uids } })).deletedCount,
    planVersions: (await db.collection("planVersions").deleteMany({ planId: { $in: planIds } })).deletedCount,
    soilEvidence: (await db.collection("soilEvidence").deleteMany({ fieldId: { $in: fieldIds } })).deletedCount,
    soilReports: (await db.collection("soilReports").deleteMany({ ownerId: { $in: uids } })).deletedCount,
    aiConversations: (await db.collection("aiConversations").deleteMany({ userId: { $in: uids } })).deletedCount,
    bookings: (await db.collection("bookings").deleteMany({ renterId: { $in: uids } })).deletedCount,
  };
}
console.log(JSON.stringify(summary));
await client.close();
