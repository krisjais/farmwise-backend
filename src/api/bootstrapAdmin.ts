import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { closeDb, col, connectDb } from "./db.js";
import { hashPassword, normalizeContact } from "./middleware/auth.js";

for (const envPath of [path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "backend/.env")]) {
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envPath);
    break;
  }
}

/**
 * One-time live-admin bootstrap. This touches only the selected admin user;
 * it does not clear or reseed any collections.
 *
 * Required environment:
 *   ADMIN_EMAIL
 *   ADMIN_PASSWORD (at least 12 characters)
 * Optional:
 *   ADMIN_NAME
 */
async function bootstrapAdmin(): Promise<void> {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  const name = process.env.ADMIN_NAME?.trim() || "FarmWise Administrator";

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Set ADMIN_EMAIL to a valid email address.");
  }
  if (!password || password.length < 12) {
    throw new Error("Set ADMIN_PASSWORD to a password of at least 12 characters.");
  }

  await connectDb();
  const users = col("users");
  const existing = await users.findOne({ $or: [{ email }, { contact: normalizeContact(email) }] });
  const now = new Date();

  if (existing) {
    const roles = new Set(Array.isArray(existing.roles) ? existing.roles.map(String) : []);
    roles.add("admin");
    roles.add("reviewer");
    await users.updateOne(
      { _id: existing._id },
      {
        $set: {
          email,
          name: existing.name || name,
          roles: [...roles],
          passwordHash: hashPassword(password),
          isDemo: false,
          updatedAt: now,
        },
      }
    );
    console.log(`Admin access updated for ${email}.`);
    return;
  }

  await users.insertOne({
    _id: `u_admin_${crypto.randomBytes(8).toString("hex")}`,
    name,
    email,
    contact: normalizeContact(email),
    passwordHash: hashPassword(password),
    roles: ["admin", "reviewer"],
    locale: "en-IN",
    isDemo: false,
    createdAt: now,
  } as any);
  console.log(`Live admin account created for ${email}.`);
}

bootstrapAdmin()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Admin bootstrap failed.");
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
