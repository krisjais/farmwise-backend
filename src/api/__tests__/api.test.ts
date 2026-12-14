import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Document } from "mongodb";
import {
  lookupSoilGridsPh,
  resolveMaharashtraLocation,
  searchVillages,
} from "../../providers/index.js";

describe("SoilGrids & LGD Provider Fixtures (TRD Page 6 & Page 4)", () => {
  it("returns 7.0 pH map_estimate for Sample A (75.30 E, 19.95 N)", () => {
    const res = lookupSoilGridsPh(19.95, 75.30);
    assert.equal(res.status, "OK");
    assert.equal(res.value, 7.0);
    assert.equal(res.rawValue, 70);
    assert.equal(res.kind, "map_estimate");
    assert.deepEqual(res.depthCm, [0, 5]);
    assert.equal(res.resolutionM, 250);
    assert.equal(res.needsFieldConfirmation, true);
  });

  it("returns null with NO_COVERAGE for Sample B (75.34 E, 19.88 N)", () => {
    const res = lookupSoilGridsPh(19.88, 75.34);
    assert.equal(res.status, "NO_COVERAGE");
    assert.equal(res.value, null);
    assert.equal(res.rawValue, -32768);
  });

  it("disambiguates duplicate village names by parent taluka", () => {
    const matches = searchVillages("Pimpri Raja");
    assert.equal(matches.length, 2);
    assert.notEqual(matches[0].talukaNameEn, matches[1].talukaNameEn);
  });

  it("rejects out-of-region coordinates", () => {
    const invalid = resolveMaharashtraLocation(75.30, 19.95); // swapped lat/lon!
    assert.equal(invalid.valid, false);
    assert.equal(invalid.reason, "OUT_OF_PILOT_REGION");
  });
});

const mongoTestUri = process.env.FARMWISE_TEST_MONGODB_URI;

interface OverviewResponse {
  mode: string;
  checkedAt: string;
  totals: unknown;
  queues: unknown;
  services: {
    api: { status: string; recentErrors: number };
    database: unknown;
    worker: unknown;
  };
  recentAudit: { id: string; action: string; createdAt: string }[];
}

async function startTestApi(t: TestContext): Promise<string> {
  process.env.NODE_ENV = "test";
  const { createApp } = await import("../index.js");
  const server = createApp().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
}

async function readErrorCode(response: Response) {
  const body = await response.json() as { error: { code: string } };
  return body.error.code;
}

describe("Admin monitoring API", () => {
  it("requires authentication for the overview", async (t) => {
    const api = await startTestApi(t);
    const response = await fetch(`${api}/admin/overview`);
    assert.equal(response.status, 401);
    assert.equal(await readErrorCode(response), "UNAUTHORIZED");
  });

  it("limits the operational snapshot to administrators", {
    skip: mongoTestUri ? false : "Set FARMWISE_TEST_MONGODB_URI to run the MongoDB integration test.",
  }, async (t) => {
    const uri = new URL(mongoTestUri!);
    uri.pathname = `/farmwise_test_${randomUUID().replaceAll("-", "")}`;
    process.env.APP_MODE = "demo";
    process.env.MONGODB_DEMO_URI = uri.toString();

    const { connectDb, closeDb } = await import("../db.js");
    t.after(closeDb);
    const { db } = await connectDb();
    try {
      const recent = new Date();
      const old = new Date(Date.now() - 120_000);
      await Promise.all([
        db.collection<Document & { _id: string }>("users").insertMany([
          { _id: "u_meera", name: "Fixture Farmer", contact: "farmer@example.test", roles: ["farmer"], isDemo: true },
          { _id: "u_reviewer", name: "Fixture Reviewer", contact: "reviewer@example.test", roles: ["reviewer"], isDemo: true },
          { _id: "u_admin", name: "Fixture Admin", contact: "admin@example.test", roles: ["admin"], isDemo: true },
        ]),
        db.collection("fields").insertOne({ ownerId: "u_meera", villageCode: "fixture", coordinates: [75.30, 19.95] }),
        db.collection("plans").insertOne({ ownerId: "u_meera" }),
        db.collection("assets").insertMany([
          { moderationState: "held" }, { moderationState: "published" },
        ]),
        db.collection("bookings").insertMany([{ state: "REQUESTED" }, { state: "DISPUTED" }, { state: "RETURNED" }]),
        db.collection("disputes").insertMany([{ status: "open" }, { status: "closed" }]),
        db.collection("jobs").insertMany([
          { status: "queued" },
          { status: "failed" },
          { status: "processing", leasedAt: old },
          { status: "processing", leasedAt: recent },
          { status: "processing" },
          { status: "completed" },
        ]),
        db.collection<Document & { _id: string }>("audit").insertMany([
          { _id: "review_fixture", action: "asset_held", targetId: "private_asset", reason: "private review note", createdAt: old },
          { _id: "private_fixture", action: "private_event", actorId: "u_admin", createdAt: recent },
        ]),
      ]);

      const api = await startTestApi(t);
      async function signIn(userId: string) {
        const response = await fetch(`${api}/auth/demo-login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ userId }),
        });
        assert.equal(response.status, 200);
        await response.json();
        const session = response.headers.getSetCookie()[0];
        assert.ok(session);
        return session.split(";")[0];
      }

      for (const userId of ["u_meera", "u_reviewer"]) {
        const response = await fetch(`${api}/admin/overview`, { headers: { Cookie: await signIn(userId) } });
        assert.equal(response.status, 403);
        assert.equal(await readErrorCode(response), "FORBIDDEN");
      }

      const adminCookie = await signIn("u_admin");
      const readOverview = () => fetch(`${api}/admin/overview`, { headers: { Cookie: adminCookie } });
      const response = await readOverview();
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const overview = await response.json() as OverviewResponse;
      assert.equal(overview.mode, "demo");
      assert.ok(Number.isFinite(Date.parse(overview.checkedAt)));
      assert.deepEqual(overview.totals, { users: 3, fields: 1, plans: 1, listings: 2, bookings: 3 });
      assert.deepEqual(overview.queues, {
        heldListings: 1, requestedBookings: 1, openDisputes: 1,
        jobsQueued: 1, jobsProcessing: 3, jobsFailed: 1, jobsStalled: 2,
      });
      assert.deepEqual(overview.services.database, { status: "connected" });
      assert.deepEqual(overview.services.worker, { status: "unknown", lastHeartbeatAt: null });
      assert.equal(overview.services.api.status, "healthy");
      assert.equal(overview.services.api.recentErrors, 0);
      assert.deepEqual(overview.recentAudit.map((event) => event.action), [
        "demo_login", "demo_login", "demo_login", "asset_held",
      ]);
      for (const event of overview.recentAudit) {
        assert.deepEqual(Object.keys(event).sort(), ["action", "createdAt", "id"]);
      }
      assert.deepEqual(overview.recentAudit.at(-1), { id: "review_fixture", action: "asset_held", createdAt: old.toISOString() });

      const failedProbe = t.mock.method(db, "command", async () => { throw new Error("Test database probe failure"); });
      try {
        const readiness = await fetch(`${api}/health/ready`);
        assert.equal(readiness.status, 503);
        assert.equal(await readErrorCode(readiness), "DB_UNAVAILABLE");
      } finally {
        failedProbe.mock.restore();
      }
      const updatedResponse = await readOverview();
      assert.equal(updatedResponse.status, 200);
      const updatedOverview = await updatedResponse.json() as OverviewResponse;
      assert.equal(updatedOverview.services.api.recentErrors, 1);

      const heartbeats = db.collection<{ _id: string }>("serviceHeartbeats");
      const workerCases = [
        { status: "healthy", lastPollFailed: false, lastHeartbeatAt: new Date() },
        { status: "degraded", lastPollFailed: true, lastHeartbeatAt: new Date() },
        { status: "offline", lastPollFailed: true, lastHeartbeatAt: old },
      ];
      for (const { status, lastPollFailed, lastHeartbeatAt } of workerCases) {
        await heartbeats.updateOne({ _id: "worker" }, { $set: { lastHeartbeatAt, lastPollFailed } }, { upsert: true });
        const nextResponse = await readOverview();
        assert.equal(nextResponse.status, 200);
        const nextOverview = await nextResponse.json() as OverviewResponse;
        assert.deepEqual(nextOverview.services.worker, { status, lastHeartbeatAt: lastHeartbeatAt.toISOString() });
      }
    } finally {
      await db.dropDatabase();
    }
  });
});
