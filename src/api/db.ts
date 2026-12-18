import { MongoClient, type Db, type Collection, type Document } from "mongodb";

let client: MongoClient | null = null;
let dbInstance: Db | null = null;

export function getMongoUri(): string {
  const mode = process.env.APP_MODE ?? "demo";
  if (mode === "demo" && process.env.MONGODB_DEMO_URI) {
    return process.env.MONGODB_DEMO_URI;
  }
  return process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27018/farmwise_demo?replicaSet=rs0";
}

export async function connectDb(): Promise<{ client: MongoClient; db: Db }> {
  if (client && dbInstance) {
    return { client, db: dbInstance };
  }
  const uri = getMongoUri();
  client = new MongoClient(uri, {
    serverSelectionTimeoutMS: 5000,
  });
  await client.connect();
  dbInstance = client.db();
  await ensureIndexes(dbInstance);
  return { client, db: dbInstance };
}

export function getDb(): Db {
  if (!dbInstance) {
    throw new Error("Database not connected");
  }
  return dbInstance;
}

export function getClient(): MongoClient {
  if (!client) {
    throw new Error("MongoClient not connected");
  }
  return client;
}

export function col<T extends Document = Document>(name: string): Collection<T> {
  return getDb().collection<T>(name);
}

export async function ensureIndexes(db: Db): Promise<void> {
  await Promise.all([
    db.collection("users").createIndex({ contact: 1 }, { unique: true }),
    db.collection("sessions").createIndex({ tokenHash: 1 }, { unique: true }),
    db.collection("sessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("fields").createIndex({ ownerId: 1, villageCode: 1 }),
    db.collection("soilEvidence").createIndex({ fieldId: 1, observedAt: -1 }),
    db.collection("soilReports").createIndex({ ownerId: 1, fieldId: 1, testDate: -1 }),
    db.collection("plans").createIndex({ ownerId: 1, fieldId: 1 }),
    db.collection("aiConversations").createIndex({ userId: 1, fieldId: 1, updatedAt: -1 }),
    db.collection("cropRules").createIndex({ ruleKey: 1, version: 1 }, { unique: true }),
    db.collection("assets").createIndex({ publicLocation: "2dsphere" }),
    db.collection("assets").createIndex({ ownerId: 1, moderationState: 1 }),
    db.collection("assets").createIndex({ listingType: 1, saleStatus: 1, category: 1, createdAt: -1 }),
    db.collection("saleOffers").createIndex({ listingId: 1, sellerId: 1, createdAt: -1 }),
    db.collection("saleOffers").createIndex({ listingId: 1, buyerId: 1, createdAt: -1 }),
    db.collection("pendingMedia").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("pendingMedia").createIndex({ ownerId: 1, listingId: 1 }),
    db.collection("slots").createIndex({ assetId: 1, localDate: 1 }, { unique: true }),
    db.collection("bookings").createIndex({ renterId: 1, state: 1 }),
    db.collection("bookings").createIndex({ renterId: 1, fieldId: 1, planId: 1, state: 1 }),
    db.collection("bookings").createIndex({ ownerId: 1, state: 1 }),
    db.collection("requests").createIndex({ actorId: 1, action: 1, idempotencyKey: 1 }, { unique: true }),
    db.collection("jobs").createIndex({ status: 1, nextRunAt: 1 }),
    db.collection("rentalGps").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("rentalDestinations").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("rentalHandoverCodes").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("audit").createIndex({ createdAt: -1 }),
  ]);
}

export async function closeDb(): Promise<void> {
  if (client) {
    await client.close();
    client = null;
    dbInstance = null;
  }
}
