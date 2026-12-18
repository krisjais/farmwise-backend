import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Document } from "mongodb";
import {
  clearWeatherCache,
  computePeakRainWindow,
  fetchSevenDayWeather,
  formatHourInterval,
  getMandiPrices,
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

  it("maps Pimpri Raja accurately to Aurangabad Taluka in Chhatrapati Sambhajinagar", () => {
    const matches = searchVillages("Pimpri Raja");
    assert.equal(matches.length, 1);
    assert.equal(matches[0].talukaNameEn, "Aurangabad");
    assert.equal(matches[0].districtNameEn, "Chhatrapati Sambhajinagar");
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

async function signIn(api: string, userId: string) {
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
      for (const userId of ["u_meera", "u_reviewer"]) {
        const response = await fetch(`${api}/admin/overview`, { headers: { Cookie: await signIn(api, userId) } });
        assert.equal(response.status, 403);
        assert.equal(await readErrorCode(response), "FORBIDDEN");
      }

      const adminCookie = await signIn(api, "u_admin");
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

describe("User registration & password login API", () => {
  it("validates register and login payloads", async (t) => {
    const api = await startTestApi(t);
    const badReg = await fetch(`${api}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "A", contact: "x", password: "123" }),
    });
    assert.equal(badReg.status, 422);
    assert.equal(await readErrorCode(badReg), "VALIDATION_ERROR");

    const badLogin = await fetch(`${api}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contact: "", password: "" }),
    });
    assert.equal(badLogin.status, 422);
    assert.equal(await readErrorCode(badLogin), "VALIDATION_ERROR");
  });

  it("registers a new user, rejects duplicates, and signs in with password", {
    skip: mongoTestUri ? false : "Set FARMWISE_TEST_MONGODB_URI to run the MongoDB integration test.",
  }, async (t) => {
    const uri = new URL(mongoTestUri!);
    uri.pathname = `/farmwise_auth_${randomUUID().replaceAll("-", "")}`;
    process.env.APP_MODE = "demo";
    process.env.MONGODB_DEMO_URI = uri.toString();

    const { connectDb, closeDb } = await import("../db.js");
    t.after(closeDb);
    const { db } = await connectDb();
    try {
      const api = await startTestApi(t);
      const regRes = await fetch(`${api}/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Ramesh Pawar",
          contact: "9876543210",
          password: "SecretPassword123",
          role: "farmer",
          locale: "mr-IN",
        }),
      });
      assert.equal(regRes.status, 201);
      const regBody = await regRes.json() as { user: { name: string; roles: string[] } };
      assert.equal(regBody.user.name, "Ramesh Pawar");
      assert.deepEqual(regBody.user.roles, ["farmer"]);
      assert.ok(regRes.headers.getSetCookie()[0]?.includes("fw_session="));

      const dupRes = await fetch(`${api}/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Ramesh Duplicate",
          contact: "+919876543210",
          password: "SecretPassword123",
          role: "farmer",
        }),
      });
      assert.equal(dupRes.status, 409);
      assert.equal(await readErrorCode(dupRes), "ACCOUNT_EXISTS");

      const wrongPw = await fetch(`${api}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contact: "9876543210", password: "wrong" }),
      });
      assert.equal(wrongPw.status, 401);
      assert.equal(await readErrorCode(wrongPw), "INVALID_CREDENTIALS");

      const okLogin = await fetch(`${api}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contact: "+919876543210", password: "SecretPassword123" }),
      });
      assert.equal(okLogin.status, 200);
      const okBody = await okLogin.json() as { user: { name: string; roles: string[] } };
      assert.equal(okBody.user.name, "Ramesh Pawar");
    } finally {
      await db.dropDatabase();
    }
  });
});

it("enforces changes to owner and reviewer access for existing sessions", {
  skip: mongoTestUri ? false : "Set FARMWISE_TEST_MONGODB_URI to run the MongoDB integration test.",
}, async (t) => {
  const uri = new URL(mongoTestUri!);
  uri.pathname = `/farmwise_test_${randomUUID().replaceAll("-", "")}`;
  process.env.APP_MODE = "demo";
  process.env.MONGODB_DEMO_URI = uri.toString();
  const { connectDb, closeDb } = await import("../db.js");
  const { db } = await connectDb();
  t.after(closeDb);

  try {
    const hello = await db.command({ hello: 1 });
    if (!hello.setName) {
      t.skip("Access edits use MongoDB replica set transactions.");
      return;
    }
    await db.collection<Document & { _id: string }>("users").insertMany([
      { _id: "u_meera", name: "Fixture Farmer", contact: "farmer@example.test", roles: ["farmer"], isDemo: true },
      { _id: "u_reviewer", name: "Fixture Reviewer", contact: "reviewer@example.test", roles: ["reviewer"], isDemo: true },
      { _id: "u_admin", name: "Fixture Admin", contact: "admin@example.test", roles: ["admin"], isDemo: true },
    ]);
    await db.collection<Document & { _id: string }>("bookings").insertOne({
      _id: "fixture_booking", renterId: "u_meera", ownerId: "u_suresh", state: "CONFIRMED", version: 1, history: [],
    });

    const api = await startTestApi(t);
    const farmer = await signIn(api, "u_meera");
    const reviewer = await signIn(api, "u_reviewer");
    const admin = await signIn(api, "u_admin");
    const write = (path: string, cookie: string, body: unknown, method = "POST") => fetch(`${api}${path}`, {
      method,
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const change = (cookie: string, roles: string[], expectedRoles: string[] = [], account = "u_meera") =>
      write(`/admin/users/${account}/roles`, cookie, { roles, expectedRoles, reason: "Demo access review" }, "PATCH");
    const listEquipment = (cookie: string) => write("/assets", cookie, { title: "Fixture listing", baseRatePaise: 25_000 });
    const reviewQueue = (cookie: string) => fetch(`${api}/review/queue`, { headers: { Cookie: cookie } });

    assert.equal((await change("", ["owner"])).status, 401);
    assert.equal((await change(farmer, ["owner"])).status, 403);
    assert.equal((await change(reviewer, ["owner"])).status, 403);
    assert.equal((await change(admin, ["admin"])).status, 422);
    assert.equal((await change(admin, ["owner"], [], "u_admin")).status, 403);
    assert.equal((await listEquipment(farmer)).status, 403);
    assert.equal((await listEquipment(admin)).status, 403);
    assert.equal((await reviewQueue(farmer)).status, 403);

    assert.equal((await change(admin, ["owner", "reviewer"])).status, 200);
    assert.equal((await change(admin, ["owner", "reviewer"])).status, 200);
    assert.equal((await change(admin, ["reviewer"])).status, 409);
    const listing = await listEquipment(farmer);
    assert.equal(listing.status, 201);
    const { asset: { id: listingId } } = await listing.json() as { asset: { id: string } };
    assert.equal((await reviewQueue(farmer)).status, 200);
    assert.equal((await write(`/review/assets/${listingId}/decision`, farmer, { decision: "held", reason: "Reviewer check" })).status, 404);
    assert.equal((await write(`/review/assets/${listingId}/decision`, reviewer, { decision: "held", reason: "Reviewer check" })).status, 200);

    const disputePath = "/bookings/fixture_booking/disputes";
    assert.equal((await write(disputePath, reviewer, { reason: "Booking issue" })).status, 404);
    assert.equal((await write(disputePath, farmer, { reason: "Delivery issue" })).status, 201);
    assert.equal((await write(disputePath, farmer, { reason: "Delivery issue" })).status, 409);
    const restricted = await (await reviewQueue(reviewer)).json() as { disputes: unknown[]; auditLogs: { action: string }[] };
    assert.deepEqual(restricted.disputes, []);
    assert.ok(restricted.auditLogs.every((entry) => entry.action !== "user_roles_updated"));

    const dashboardResponse = await fetch(`${api}/admin/dashboard`, { headers: { Cookie: admin } });
    assert.equal(dashboardResponse.status, 200);
    const dashboard = await dashboardResponse.json() as { disputes: { reason: string }[] };
    assert.equal(dashboard.disputes[0].reason, "Delivery issue");
    assert.equal("fields" in dashboard, false);
    assert.equal("plans" in dashboard, false);

    assert.equal((await change(admin, [], ["owner", "reviewer"])).status, 200);
    assert.equal((await listEquipment(farmer)).status, 403);
    assert.equal((await reviewQueue(farmer)).status, 403);
    const me = await (await fetch(`${api}/me`, { headers: { Cookie: farmer } })).json() as { user: { roles: string[] } };
    assert.deepEqual(me.user.roles, ["farmer"]);
    const bookingsResponse = await fetch(`${api}/bookings`, { headers: { Cookie: farmer } });
    const { bookings } = await bookingsResponse.json() as { bookings: { id: string }[] };
    assert.equal(bookings[0].id, "fixture_booking");

    const events = await db.collection("audit").find({ action: "user_roles_updated" }).sort({ _id: 1 }).toArray();
    assert.equal(events.length, 2);
    assert.deepEqual(events.map(({ actorId, targetId, roles }) => ({ actorId, targetId, roles })), [
      { actorId: "u_admin", targetId: "u_meera", roles: ["owner", "reviewer"] },
      { actorId: "u_admin", targetId: "u_meera", roles: [] },
    ]);
  } finally {
    await db.dropDatabase();
  }
});

describe("Weather, Mandi & Production Safety Guards", () => {
  it("formats 3 to 4 pm peak rain interval consistently", () => {
    const { endIso, intervalLabel } = formatHourInterval("2026-12-15T15:00");
    assert.equal(endIso, "2026-12-15T16:00");
    assert.equal(intervalLabel, "3 to 4 pm");
    const peak = computePeakRainWindow([
      {
        timeIso: "2026-12-15T14:00",
        endIso: "2026-12-15T15:00",
        intervalLabel: "2 to 3 pm",
        tempC: 28,
        feelsLikeC: null,
        humidityPct: null,
        windSpeedKmh: null,
        rainProbabilityPct: 20,
        precipitationMm: 0,
        weatherCode: 2,
        conditionLabel: "Partly cloudy",
      },
      {
        timeIso: "2026-12-15T15:00",
        endIso: "2026-12-15T16:00",
        intervalLabel: "3 to 4 pm",
        tempC: 27,
        feelsLikeC: null,
        humidityPct: null,
        windSpeedKmh: null,
        rainProbabilityPct: 60,
        precipitationMm: 1.2,
        weatherCode: 61,
        conditionLabel: "Rain",
      },
    ]);
    assert.equal(peak.probabilityPct, 60);
    assert.equal(peak.summaryText, "Rain chance peaks at 60% from 3 to 4 pm.");
  });

  it("never substitutes demo weather or mandi data in production when feeds are offline", async () => {
    const prevMode = process.env.APP_MODE;
    const prevLiveWeather = process.env.ENABLE_LIVE_WEATHER;
    const prevLiveMandi = process.env.ENABLE_LIVE_MANDI;
    clearWeatherCache();
    try {
      process.env.APP_MODE = "production";
      process.env.ENABLE_LIVE_WEATHER = "false";
      process.env.ENABLE_LIVE_MANDI = "false";

      const w = await fetchSevenDayWeather(19.95, 75.30, "Phulambri, Chhatrapati Sambhajinagar", { enableLive: false });
      assert.equal(w.sourceStatus, "unavailable");
      assert.equal(w.isDemoData, false);
      assert.equal(w.current.tempC, null);
      assert.deepEqual(w.rows, []);

      const m = getMandiPrices({ cropId: "rice" });
      assert.equal(m.freshness, "unavailable");
      assert.equal(m.isDemoData, false);
      assert.deepEqual(m.observations, []);
    } finally {
      process.env.APP_MODE = prevMode;
      process.env.ENABLE_LIVE_WEATHER = prevLiveWeather;
      process.env.ENABLE_LIVE_MANDI = prevLiveMandi;
      clearWeatherCache();
    }
  });
});

describe("Dashboard Snapshot, Privacy Controls & Ask FarmWise AI", () => {
  it("enforces field ownership, pin privacy, preview-before-save, and multilingual AI answers", {
    skip: mongoTestUri ? false : "Set FARMWISE_TEST_MONGODB_URI to run the MongoDB integration test.",
  }, async (t) => {
    const uri = new URL(mongoTestUri!);
    uri.pathname = `/farmwise_dash_${randomUUID().replaceAll("-", "")}`;
    process.env.APP_MODE = "demo";
    process.env.ENABLE_LIVE_WEATHER = "false";
    process.env.MONGODB_DEMO_URI = uri.toString();
    delete process.env.GEMINI_API_KEY;

    const { connectDb, closeDb } = await import("../db.js");
    t.after(closeDb);
    const { db } = await connectDb();

    try {
      const now = new Date();
      await Promise.all([
        db.collection<Document & { _id: string }>("users").insertMany([
          { _id: "u_meera", name: "Meera Jadhav", contact: "meera@test.local", roles: ["farmer"], locale: "en-IN", isDemo: true },
          { _id: "u_kiran", name: "Kiran Shinde", contact: "kiran@test.local", roles: ["farmer"], locale: "hi-IN", isDemo: true },
        ]),
        db.collection<Document & { _id: string }>("fields").insertMany([
          {
            _id: "f_meera_1",
            ownerId: "u_meera",
            name: "South Bund Plot",
            villageCode: "548101",
            districtCode: "MH-AUR",
            areaAcres: 2,
            areaHectares: 0.8094,
            season: "kharif",
            waterSource: "Borewell",
            waterReliability: "unknown",
            drainage: "moderate",
            previousCrop: "Soybean",
            privatePoint: { type: "Point", coordinates: [75.30, 19.95], accuracyM: 25 },
            version: 1,
            createdAt: now,
            updatedAt: now,
          },
          {
            _id: "f_kiran_1",
            ownerId: "u_kiran",
            name: "East Well Plot",
            villageCode: "548201",
            districtCode: "MH-AUR",
            areaAcres: 3,
            areaHectares: 1.2141,
            season: "kharif",
            waterSource: "Open well",
            waterReliability: "reliable",
            drainage: "well_drained",
            privatePoint: null,
            version: 1,
            createdAt: now,
            updatedAt: now,
          },
        ]),
        db.collection<Document & { _id: string }>("cropRules").insertOne({
          _id: "rule_rice_kharif_v1",
          ruleKey: "aurangabad_rice_kharif",
          version: "1.0.0",
          districtCode: "MH-AUR",
          cropId: "rice",
          cropName: { en: "Rice (Paddy)", hi: "धान", mr: "भात" },
          season: "kharif",
          waterRequirement: "high",
          allowedWaterReliability: ["reliable"],
          disallowedWaterReliability: ["rainfed_only"],
          allowedDrainage: ["moderate", "poor", "well_drained"],
          disallowedDrainage: [],
          phRange: { min: 5.5, max: 7.5 },
          requiresWaterKnown: true,
          requiresDrainageKnown: true,
          requiresSoilPh: true,
          sourceAttribution: "ICAR / VNMKV Kharif Advisory",
          reviewedBy: "Dr. Kulkarni",
          validUntil: "2027-03-31",
          status: "approved",
          careGuidance: { fertilizerNote: "Match Soil Health Card", pestReferral: "Consult KVK" },
        }),
        db.collection<Document & { _id: string }>("plans").insertOne({
          _id: "plan_meera_rice",
          ownerId: "u_meera",
          fieldId: "f_meera_1",
          cropId: "rice",
          name: "Meera Rice Plan",
          areaAcres: 2,
          areaHectares: 0.8094,
          expectedSaleableQuintals: 20,
          expectedPricePerQuintalPaise: 200000,
          costLines: [{ id: "pipe_est", category: "equipment_estimate", label: "Pipe est", amountPaise: 50000, active: true }],
          version: 1,
        }),
        db.collection<Document & { _id: string }>("assets").insertMany([
          {
            _id: "asset_pipes_100m",
            ownerId: "u_kiran",
            ownerName: "Owner",
            title: "100m HDPE Pipe Set",
            category: "pipes",
            villageCode: "548101",
            villageName: "Phulambri, Chhatrapati Sambhajinagar",
            moderationState: "published",
            charges: { baseRatePaise: 25000, chargeableUnits: 1, deliveryPaise: 5000, returnPaise: 0, fuelPaise: 0, operatorPaise: 0, mandatoryFeesPaise: 0, applicableTaxesPaise: 0, refundableDepositPaise: 50000, allCostsKnown: true },
            comparableQuotes: [
              { id: "q1", supplierName: "S1", isOwnerSelfQuote: false, totalPaise: 45000, observedAt: now.toISOString(), verifiedByReviewer: true },
              { id: "q2", supplierName: "S2", isOwnerSelfQuote: false, totalPaise: 50000, observedAt: now.toISOString(), verifiedByReviewer: true },
              { id: "q3", supplierName: "S3", isOwnerSelfQuote: false, totalPaise: 55000, observedAt: now.toISOString(), verifiedByReviewer: true },
            ],
          },
          {
            _id: "asset_pump_5hp",
            ownerId: "u_kiran",
            ownerName: "Owner",
            title: "5 HP Diesel Pump",
            category: "pump",
            villageCode: "548102",
            villageName: "Wadod Bazar, Chhatrapati Sambhajinagar",
            moderationState: "published",
            charges: { baseRatePaise: 45000, chargeableUnits: 1, deliveryPaise: 10000, returnPaise: 0, fuelPaise: 0, operatorPaise: 0, mandatoryFeesPaise: 0, applicableTaxesPaise: 0, refundableDepositPaise: 100000, allCostsKnown: true },
            comparableQuotes: [
              { id: "q4", supplierName: "S1", isOwnerSelfQuote: false, totalPaise: 70000, observedAt: now.toISOString(), verifiedByReviewer: true },
              { id: "q5", supplierName: "S2", isOwnerSelfQuote: false, totalPaise: 75000, observedAt: now.toISOString(), verifiedByReviewer: true },
              { id: "q6", supplierName: "S3", isOwnerSelfQuote: false, totalPaise: 85000, observedAt: now.toISOString(), verifiedByReviewer: true },
            ],
          },
        ]),
      ]);

      const api = await startTestApi(t);
      const meera = await signIn(api, "u_meera");
      const kiran = await signIn(api, "u_kiran");

      // Cross-account dashboard access is denied (404)
      const crossDash = await fetch(`${api}/fields/f_kiran_1/dashboard`, { headers: { Cookie: meera } });
      assert.equal(crossDash.status, 404);

      // Owner dashboard access succeeds with metadata, missing water prioritised step, and zero PII in verifiedFacts
      const dashRes = await fetch(`${api}/fields/f_meera_1/dashboard`, { headers: { Cookie: meera } });
      assert.equal(dashRes.status, 200);
      assert.equal(dashRes.headers.get("cache-control"), "private, no-store");
      const dash = await dashRes.json() as any;
      assert.equal(dash.prioritisedNextStep.id, "CONFIRM_WATER_SUPPLY");
      assert.equal(dash.prioritisedNextStep.question, "Can you rely on irrigation through the season?");
      assert.ok(dash.weather.metadata.retrievedAt);
      const factsJson = JSON.stringify(dash.verifiedFacts);
      assert.equal(factsJson.includes("Meera"), false);
      assert.equal(factsJson.includes("75.30"), false);

      // Preview-edit evaluates reliable water without mutating field version
      const prevRes = await fetch(`${api}/fields/f_meera_1/preview-edit`, {
        method: "POST",
        headers: { Cookie: meera, "Content-Type": "application/json" },
        body: JSON.stringify({ waterReliability: "reliable" }),
      });
      assert.equal(prevRes.status, 200);
      const prevBody = await prevRes.json() as any;
      assert.equal(prevBody.previewCrops[0].cropId, "rice");
      assert.equal(prevBody.previewCrops[0].status, "CONDITIONAL");

      // Default POST /fields does not retain precise coordinates unless savePin=true; DELETE clears pin
      const createVillageOnly = await fetch(`${api}/fields`, {
        method: "POST",
        headers: { Cookie: meera, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Village Only Plot",
          villageCode: "548101",
          area: 1.5,
          areaUnit: "acre",
          season: "kharif",
          waterSource: "Canal",
          waterReliability: "reliable",
          drainage: "moderate",
          point: { lat: 19.95, lon: 75.30, accuracyM: 20 },
        }),
      });
      assert.equal(createVillageOnly.status, 201);
      const createdVillageBody = await createVillageOnly.json() as any;
      assert.equal(createdVillageBody.field.hasSavedPin, false);

      const forgetRes = await fetch(`${api}/fields/f_meera_1/location`, {
        method: "DELETE",
        headers: { Cookie: meera },
      });
      assert.equal(forgetRes.status, 200);
      const forgetBody = await forgetRes.json() as any;
      assert.equal(forgetBody.hasSavedPin, false);

      // Ask FarmWise AI tests (Hinglish, Hindi, Marathi, Savings math, Disease guard, Cross-account isolation)
      const ask = (cookie: string, body: unknown) =>
        fetch(`${api}/assistant/ask`, {
          method: "POST",
          headers: { Cookie: cookie, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });

      const crossAsk = await ask(meera, { fieldId: "f_kiran_1", message: "Aaj baarish hogi?" });
      assert.equal(crossAsk.status, 404);

      // The provider no longer fabricates a demo forecast when live weather is disabled.
      const actualFetch = globalThis.fetch;
      const localNow = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", dateStyle: "short", timeStyle: "short" }).format(now);
      const rainDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(
        new Date(now.getTime() + (Number(localNow.slice(11, 13)) > 15 ? 86_400_000 : 0)),
      );
      process.env.ENABLE_LIVE_WEATHER = "true";
      clearWeatherCache();
      const weatherFixture = t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], options?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.startsWith("https://api.open-meteo.com/")) return Response.json({
          current: { time: `${rainDate}T15:00` },
          daily: { time: [rainDate], temperature_2m_max: [28], temperature_2m_min: [19] },
          hourly: { time: [`${rainDate}T15:00`], precipitation_probability: [60] },
        });
        return actualFetch(input, options);
      });
      const qRain = await ask(meera, { fieldId: "f_meera_1", message: "Aaj baarish hogi?", dashboardVersion: dash.dashboardVersion });
      weatherFixture.mock.restore();
      process.env.ENABLE_LIVE_WEATHER = "false";
      assert.equal(qRain.status, 200);
      const rainBody = await qRain.json() as any;
      assert.equal(rainBody.turn.action.id, "OPEN_HOURLY_FORECAST");
      assert.ok(rainBody.turn.text.includes("60%"));
      assert.ok(rainBody.turn.text.includes("3 to 4 pm"));

      const qSavings = await ask(meera, {
        fieldId: "f_meera_1",
        conversationId: rainBody.conversationId,
        message: "₹300 ka pipe lene se kitna bachega?",
      });
      assert.equal(qSavings.status, 200);
      const savingsBody = await qSavings.json() as any;
      assert.ok(savingsBody.turn.text.includes("₹200"));
      assert.ok(savingsBody.turn.text.includes("40%"));

      // Using Kiran's cookie on Meera's conversationId is rejected
      const crossConv = await ask(kiran, {
        fieldId: "f_kiran_1",
        conversationId: rainBody.conversationId,
        message: "Mujhe paas mein pump chahiye",
      });
      assert.equal(crossConv.status, 404);

      const qPump = await ask(kiran, { fieldId: "f_kiran_1", message: "Mujhe paas mein pump chahiye" });
      assert.equal(qPump.status, 200);
      const pumpBody = await qPump.json() as any;
      assert.equal(pumpBody.turn.action.id, "OPEN_PUMP_RENTALS");

      const qMarathi = await ask(meera, { fieldId: "f_meera_1", language: "mr-IN", message: "माझ्या शेतात भात लावता येईल का?" });
      assert.equal(qMarathi.status, 200);
      const mrBody = await qMarathi.json() as any;
      assert.ok(mrBody.turn.citations.length >= 1);

      const qDisease = await ask(meera, { fieldId: "f_meera_1", message: "Mere dhaan mein keeda laga hai kaunsi pesticide spray karu?" });
      assert.equal(qDisease.status, 200);
      const diseaseBody = await qDisease.json() as any;
      assert.ok(diseaseBody.turn.text.includes("KVK") || diseaseBody.turn.text.includes("NPSS"));
    } finally {
      await db.dropDatabase();
    }
  });
});

describe("Phase 1 Active Farm Context Isolation & Equipment Distance", () => {
  it("requires authentication when requesting distance-scoped assets or field-scoped plans", async (t) => {
    const api = await startTestApi(t);
    const assetsRes = await fetch(`${api}/assets?fieldId=f_meera_1`);
    assert.equal(assetsRes.status, 401);
    assert.equal(await readErrorCode(assetsRes), "UNAUTHENTICATED");

    const plansRes = await fetch(`${api}/plans?fieldId=f_meera_1`);
    assert.equal(plansRes.status, 401);
  });

  it("isolates plans and rejects cross-user fieldId on /assets when MongoDB is available", {
    skip: mongoTestUri ? false : "Set FARMWISE_TEST_MONGODB_URI to run the MongoDB integration test.",
  }, async (t) => {
    const uri = new URL(mongoTestUri!);
    uri.pathname = `/farmwise_phase1_${randomUUID().replaceAll("-", "")}`;
    process.env.APP_MODE = "demo";
    process.env.MONGODB_DEMO_URI = uri.toString();

    const { connectDb, closeDb } = await import("../db.js");
    const { seedDatabase } = await import("../seed.js");
    const { db } = await connectDb();
    t.after(closeDb);

    try {
      await seedDatabase();
      const api = await startTestApi(t);
      const loginMeera = await fetch(`${api}/auth/demo-login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: "u_meera" }),
      });
      assert.equal(loginMeera.status, 200);
      const meeraCookie = loginMeera.headers.getSetCookie()[0].split(";")[0];

      // Cross-user fieldId on /assets must be rejected with 404
      const crossAssetRes = await fetch(`${api}/assets?fieldId=f_kiran_1`, {
        headers: { Cookie: meeraCookie },
      });
      assert.equal(crossAssetRes.status, 404);

      // Owned fieldId returns straight-line distanceKm and demo listing flag
      const ownedAssetRes = await fetch(`${api}/assets?fieldId=f_meera_1`, {
        headers: { Cookie: meeraCookie },
      });
      assert.equal(ownedAssetRes.status, 200);
      const ownedBody = (await ownedAssetRes.json()) as {
        assets: Array<{ distanceKm: number | null; distanceKind: string | null; isDemoListing: boolean }>;
      };
      assert.ok(ownedBody.assets.length > 0);
      assert.equal(ownedBody.assets[0].distanceKind, "straight_line_km");
      assert.equal(typeof ownedBody.assets[0].distanceKm, "number");
      assert.equal(ownedBody.assets[0].isDemoListing, true);

      // Field-scoped plans return only plans matching fieldId
      const nonMatchingPlans = await fetch(`${api}/plans?fieldId=f_nonexistent`, {
        headers: { Cookie: meeraCookie },
      });
      assert.equal(nonMatchingPlans.status, 200);
      const emptyPlansBody = (await nonMatchingPlans.json()) as { plans: unknown[] };
      assert.equal(emptyPlansBody.plans.length, 0);
    } finally {
      await db.dropDatabase();
    }
  });
});

it("isolates live delivery and collection and erases stopped GPS positions", {
  skip: mongoTestUri ? false : "Set FARMWISE_TEST_MONGODB_URI to run the MongoDB integration test.",
}, async (t) => {
  const uri = new URL(mongoTestUri!);
  uri.pathname = `/farmwise_tracking_${randomUUID().replaceAll("-", "")}`;
  process.env.APP_MODE = "demo";
  process.env.MONGODB_DEMO_URI = uri.toString();
  const previousRouting = process.env.RENTAL_OSRM_URL;
  delete process.env.RENTAL_OSRM_URL;
  const { connectDb, closeDb } = await import("../db.js");
  const { db } = await connectDb();
  t.after(closeDb);
  t.after(() => { if (previousRouting !== undefined) process.env.RENTAL_OSRM_URL = previousRouting; });
  try {
    if (!(await db.command({ hello: 1 })).setName) { t.skip("Tracking requires a replica set."); return; }
    const users = db.collection<Document & { _id: string }>("users");
    await users.insertMany(["u_meera", "u_suresh", "u_kiran"].map((id) => ({
      _id: id, name: id, contact: `${id}@example.test`, roles: id === "u_suresh" ? ["owner"] : ["farmer"], isDemo: true,
    })));
    const farmCoordinates = [75.30137, 19.95128];
    await db.collection<Document & { _id: string }>("fields").insertOne({
      _id: "tracking-field", name: "Field A", ownerId: "u_meera", privatePoint: { type: "Point", coordinates: farmCoordinates },
    });
    const bookings = db.collection<Document & { _id: string }>("bookings");
    const booking = { ownerId: "u_suresh", renterId: "u_meera", fieldId: "tracking-field", assetTitle: "Water pump", version: 1,
      startDate: "2030-07-08", endDate: "2030-07-10", transport: { mode: "delivery_collection" }, eligibility: { totalPaise: 12000, cashDuePaise: 15000 } };
    await bookings.insertMany([{ ...booking, _id: "track-a", state: "REQUESTED" }, { ...booking, _id: "track-b", renterId: "u_kiran", state: "CONFIRMED" }]);
    const api = await startTestApi(t);
    const renter = await signIn(api, "u_meera");
    const operator = await signIn(api, "u_suresh");
    const outsider = await signIn(api, "u_kiran");
    const nativeRenter = { Authorization: `Bearer ${renter.split("=")[1]}` };
    const delivery = "/bookings/track-a/tracking/delivery";
    const collection = "/bookings/track-a/tracking/collection";
    const read = (path: string, Cookie: string) => fetch(api + path, { headers: { Cookie } });
    const post = (path: string, Cookie: string, body: Document) => fetch(api + path, {
      method: "POST", headers: { Cookie, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const action = (path: string, cookie: string, body: Document) => post(`${path}/actions`, cookie, body);
    async function json(response: Response, expected = 200): Promise<Document> {
      assert.equal(response.status, expected, await response.clone().text());
      return await response.json() as Document;
    }
    assert.equal((await fetch(api + delivery)).status, 401);
    assert.equal((await read(delivery, outsider)).status, 404);
    assert.equal((await read("/bookings/track-b/tracking/delivery", renter)).status, 404);
    const requested = await json(await read(delivery, renter));
    assert.equal(requested.enabled, false);
    assert.equal(requested.destination, null);
    assert.equal((await action(delivery, operator, { action: "prepare" })).status, 409);
    await bookings.updateOne({ _id: "track-a" }, { $set: { state: "CONFIRMED" }, $inc: { version: 1 } });
    assert.equal((await action(delivery, renter, { action: "prepare" })).status, 403);
    assert.equal((await action(delivery, operator, { action: "start", consent: true })).status, 409);
    assert.equal((await json(await action(delivery, operator, { action: "prepare" }))).status, "prepared");
    assert.equal((await action(delivery, operator, { action: "start", consent: false })).status, 422);
    const started = await json(await action(delivery, operator, { action: "start", consent: true }));
    assert.deepEqual(started.destination.coordinates, farmCoordinates);
    assert.ok(started.runId);
    assert.equal(started.gps, "waiting");
    const point = { runId: started.runId, capturedAt: Date.now(), latitude: 19.94, longitude: 75.31, accuracyM: 8 };
    assert.equal((await post(`${delivery}/location`, renter, point)).status, 403);
    assert.equal((await post(`${delivery}/location`, operator, { ...point, latitude: 191 })).status, 422);
    const waiting = fetch(`${api}${delivery}?after=${started.cursor}`, { headers: nativeRenter });
    assert.equal((await post(`${delivery}/location`, operator, point)).status, 204);
    const live = await json(await waiting);
    assert.equal(live.status, "en_route");
    assert.equal(live.gps, "live");
    assert.equal(live.runId, null);
    assert.deepEqual(live.vehicle.coordinates, [75.31, 19.94]);
    assert.equal(live.distanceKind, "straight_line");
    assert.equal(live.etaMinutes, null);
    assert.equal((await json(await read(collection, renter))).vehicle, null);
    assert.equal((await json(await read("/delivery-notifications", outsider))).updates.length, 0);
    const { updates } = await json(await read("/delivery-notifications", renter));
    assert.equal(updates[0].status, "en_route");
    assert.equal(updates[0].vehicle, undefined);
    const gps = db.collection<Document & { _id: string }>("rentalGps");
    await gps.updateOne({ _id: "track-a:delivery" }, { $set: { receivedAt: new Date(Date.now() - 45_000) } });
    assert.equal((await json(await read(delivery, renter))).gps, "stale");
    assert.equal((await json(await action(delivery, operator, { action: "stop" }))).status, "paused");
    assert.equal(await gps.countDocuments(), 0);
    assert.equal((await post(`${delivery}/location`, operator, { ...point, capturedAt: Date.now() })).status, 409);
    const resumed = await json(await action(delivery, operator, { action: "start", consent: true }));
    assert.notEqual(resumed.runId, started.runId);
    assert.equal((await json(await action(delivery, operator, { action: "arrive" }))).status, "arrived");
    assert.equal((await post(`${delivery}/code`, operator, {})).status, 403);
    const { code } = await json(await post(`${delivery}/code`, renter, {}));
    assert.equal((await action(delivery, operator, { action: "confirm", code: code === "000000" ? "111111" : "000000" })).status, 422);
    const handedOver = await json(await action(delivery, operator, { action: "confirm", code }));
    assert.equal(handedOver.bookingState, "ACTIVE");
    assert.equal(handedOver.destination, null);
    assert.equal(await db.collection("rentalHandoverCodes").countDocuments(), 0);
    assert.equal((await json(await action(collection, operator, { action: "schedule", scheduledAt: new Date(Date.now() + 60_000).toISOString() }))).status, "scheduled");
    const pickup = await json(await action(collection, operator, { action: "start", consent: true }));
    assert.equal((await post(`${collection}/location`, operator, { ...point, runId: pickup.runId, capturedAt: Date.now() })).status, 204);
    assert.equal((await json(await action(collection, operator, { action: "arrive" }))).vehicle, null);
    assert.equal((await json(await action(collection, renter, { action: "confirm" }))).status, "handed_over");
    assert.equal(await gps.countDocuments(), 0);
  } finally { await db.dropDatabase(); }
});

it("uses one hyperlocal price through discovery, quotes, booking, slot races and the budget", {
  skip: mongoTestUri ? false : "Set FARMWISE_TEST_MONGODB_URI to run the MongoDB integration test.",
}, async (t) => {
  const uri = new URL(mongoTestUri!);
  uri.pathname = `/farmwise_hyperlocal_${randomUUID().replaceAll("-", "")}`;
  process.env.APP_MODE = "demo";
  process.env.MONGODB_DEMO_URI = uri.toString();
  const previousRouting = process.env.RENTAL_OSRM_URL;
  delete process.env.RENTAL_OSRM_URL;
  const { connectDb, closeDb } = await import("../db.js");
  const { db } = await connectDb();
  t.after(closeDb);
  t.after(() => {
    if (previousRouting === undefined) delete process.env.RENTAL_OSRM_URL; else process.env.RENTAL_OSRM_URL = previousRouting;
  });
  try {
    if (!(await db.command({ hello: 1 })).setName) { t.skip("Rental reservations require a replica set."); return; }
    const users = [
      { _id: "u_meera", roles: ["farmer"] }, { _id: "u_kiran", roles: ["farmer"] }, { _id: "u_suresh", roles: ["farmer", "owner"] },
    ];
    await db.collection<Document & { _id: string }>("users").insertMany(users.map((user) =>
      ({ ...user, name: user._id, contact: user._id + "@example.test", locale: "en-IN", isDemo: true })));
    await db.collection<Document & { _id: string }>("fields").insertMany([
      { _id: "first-field", name: "Field A", ownerId: "u_meera", areaAcres: 2, privatePoint: { type: "Point", coordinates: [75.30, 19.95] } },
      { _id: "second-field", name: "Field B", ownerId: "u_kiran", areaAcres: 2, privatePoint: { type: "Point", coordinates: [75.30, 19.95] } },
      { _id: "no-pin", name: "Unpinned", ownerId: "u_meera", areaAcres: 2 },
    ]);
    const rates = { baseRatePaise: 10_000, chargeableUnits: 1, deliveryPaise: 400, returnPaise: 300, fuelPaise: 1000, operatorPaise: 3000, mandatoryFeesPaise: 500, applicableTaxesPaise: 250, refundableDepositPaise: 5000, allCostsKnown: true };
    const policy = { modes: ["delivery_collection", "delivery_only", "collection_only", "self_pickup"], maxDeliveryRadiusKm: 10, deliveryBasePaise: 1000, deliveryPerKmPaise: 500, collectionBasePaise: 800, collectionPerKmPaise: 300 };
    const comparableQuotes = [70_000, 80_000, 90_000].map((totalPaise, index) => ({ id: String(index), supplierName: "Supplier " + index, isOwnerSelfQuote: false, verifiedByReviewer: true, totalPaise, observedAt: new Date().toISOString() }));
    const assets = [
      { _id: "nearby", lon: 75.32, transportPolicy: policy },
      { _id: "outside-owner-limit", lon: 75.34, transportPolicy: { ...policy, modes: ["delivery_collection"], maxDeliveryRadiusKm: 1 } },
      { _id: "second-band", lon: 75.366 },
      { _id: "within-15", lon: 75.408 },
      { _id: "within-25", lon: 75.49 },
      { _id: "within-50", lon: 75.66 },
      { _id: "outside-50", lon: 75.82 },
    ];
    await db.collection<Document & { _id: string }>("assets").insertMany(assets.map(({ lon, ...item }) => ({
      ...item, ownerId: "u_suresh", ownerName: "Owner", title: item._id, category: "pump", villageName: "Test Village",
      publicLocation: { type: "Point", coordinates: [lon, 19.95] }, moderationState: "published",
      termsVersion: 1, version: 1, charges: rates, comparableQuotes,
    })));
    await db.collection<Document & { _id: string }>("plans").insertOne({
      _id: "first-plan", ownerId: "u_meera", fieldId: "first-field", cropId: "rice", name: "Test Plan",
      areaAcres: 2, areaHectares: 0.81, expectedSaleableQuintals: 20, expectedPricePerQuintalPaise: 200_000,
      costLines: [{ id: "estimate", category: "equipment_estimate", label: "Pump estimate", active: true, amountPaise: 50_000 }],
      version: 1, updatedAt: new Date(),
    });

    const api = await startTestApi(t);
    const first = await signIn(api, "u_meera");
    const second = await signIn(api, "u_kiran");
    const owner = await signIn(api, "u_suresh");
    async function read(path: string, cookie = first) {
      return fetch(api + path, { headers: { Cookie: cookie } });
    }
    function write(path: string, cookie: string, data: object, key?: string) {
      return fetch(api + path, { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) }, body: JSON.stringify(data) });
    }
    async function json(response: Response, status = 200) {
      assert.equal(response.status, status, await response.clone().text());
      return await response.json() as Document;
    }
    const discovery = "/assets?fieldId=first-field&category=pump";
    const dates = { startDate: "2030-07-08", endDate: "2030-07-10" };
    const search = await json(await read(discovery));
    const bearer = first.slice(first.indexOf("=") + 1);
    const appSearch = await json(await fetch(api + discovery, { headers: { Authorization: `Bearer ${bearer}` } }));
    assert.deepEqual(appSearch.assets.map((asset: Document) => asset.id), search.assets.map((asset: Document) => asset.id));
    assert.equal(search.radiusKm, 10);
    assert.deepEqual(search.assets.map((asset: Document) => [asset.id, asset.distanceBand]), [["nearby", "0–5 km"], ["second-band", "5–10 km"]]);
    for (const [radius, listing] of [[15, "within-15"], [25, "within-25"], [50, "within-50"]]) {
      const expanded = await json(await read(discovery + "&radiusKm=" + radius));
      assert.equal(expanded.assets.at(-1).id, listing);
    }
    assert.equal((await read(discovery, second)).status, 404);
    assert.equal((await json(await read("/assets?fieldId=no-pin"))).referenceField.locationKind, "missing_farm_pin");
    assert.equal((await json(await read(discovery + "&maxPayablePaise=19749"))).assets.length, 0);
    assert.equal((await json(await read(discovery + "&transportMode=self_pickup&maxPayablePaise=19750"))).assets[0].id, "nearby");
    assert.equal((await write("/assets/nearby/quote", first, { fieldId: "first-field", startDate: "2030-02-30", endDate: "2030-03-02" })).status, 422);
    assert.equal((await write("/assets/outside-owner-limit/quote", first, { ...dates, fieldId: "first-field" })).status, 422);
    const fallback = await json(await write("/assets/nearby/quote", first, { ...dates, fieldId: "first-field", transportMode: "delivery_collection" }));
    assert.equal(fallback.quote.transport.pricingBasis, "straight_line");
    assert.equal(fallback.quote.transport.deliveryEtaMinutes, null);

    const routing = createServer((_request, response) => {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ code: "Ok", distances: [[0, 3800], [3200, 0]], durations: [[0, 420], [360, 0]] }));
    }).listen(0, "127.0.0.1");
    t.after(() => new Promise<void>((resolve) => { routing.close(() => resolve()); }));
    await once(routing, "listening");
    process.env.RENTAL_OSRM_URL = `http://127.0.0.1:${(routing.address() as AddressInfo).port}`;
    const { quote } = await json(await write("/assets/nearby/quote", first, { ...dates, fieldId: "first-field", transportMode: "delivery_collection" }));
    const { quote: competitor } = await json(await write("/assets/nearby/quote", second, { ...dates, fieldId: "second-field", transportMode: "delivery_only" }));
    assert.equal(quote.transport.pricingBasis, "road");
    assert.equal(quote.roadDistanceKm, 3.2);
    assert.equal(quote.transport.deliveryEtaMinutes, 6);
    assert.equal(quote.charges.chargeableUnits, 2);
    assert.equal(quote.charges.deliveryPaise, 2600);
    assert.equal(quote.charges.returnPaise, 1940);
    assert.equal(quote.eligibility.totalPaise, 29_290);
    assert.equal(quote.eligibility.cashDuePaise, 34_290);
    assert.equal(competitor.eligibility.totalPaise, 27_350);
    const collection = (await json(await write("/assets/nearby/quote", first, { ...dates, fieldId: "first-field", transportMode: "collection_only" }))).quote;
    assert.equal(collection.roadDistanceKm, 3.8);
    assert.equal(collection.charges.deliveryPaise, 0);
    assert.equal(collection.eligibility.totalPaise, 26_690);
    delete process.env.RENTAL_OSRM_URL;

    const request = { quoteId: quote.id, planId: "first-plan", replaceLineId: "estimate", termsVersion: quote.termsVersion, consentAccepted: true };
    const [one, duplicate] = await Promise.all([write("/bookings", first, request, "same-key"), write("/bookings", first, request, "same-key")]);
    const { booking } = await json(one, 201);
    assert.equal((await json(duplicate, 201)).booking.id, booking.id);
    assert.equal(await db.collection("bookings").countDocuments({ renterId: "u_meera" }), 1);
    const { booking: otherBooking } = await json(await write("/bookings", second, {
      quoteId: competitor.id, termsVersion: competitor.termsVersion, consentAccepted: true,
    }, "competitor"), 201);
    const act = (id: string, action: string, expectedVersion: number, cookie = owner) =>
      write(`/bookings/${id}/actions`, cookie, { action, expectedVersion });
    const [won, lost] = await Promise.all([act(booking.id, "accept", 1), act(otherBooking.id, "accept", 1)]);
    assert.deepEqual([won.status, lost.status].sort(), [200, 409]);

    // Force the linked booking through confirmation if the other renter won the race.
    if (lost.status === 200) {
      assert.equal((await act(otherBooking.id, "cancel", 2, second)).status, 200);
      assert.equal((await act(booking.id, "accept", 1)).status, 200);
    }
    const booked = await json(await read("/plans?fieldId=first-field"));
    assert.equal(booked.plans[0].costLines.find((line: Document) => line.linkedBookingId === booking.id).amountPaise, 29_290);
    assert.equal(booked.plans[0].costLines.find((line: Document) => line.id === "estimate").active, false);
    assert.equal((await act(booking.id, "cancel", 1, first)).status, 409);
    assert.equal(await db.collection("slots").countDocuments({ bookingId: booking.id }), 2);
    assert.equal((await json(await read(discovery + "&startDate=2030-07-08&endDate=2030-07-10"))).assets.some((asset: Document) => asset.id === "nearby"), false);
    assert.equal((await act(booking.id, "cancel", 2, first)).status, 200);
    const restored = await json(await read("/plans?fieldId=first-field"));
    assert.deepEqual(restored.plans[0].costLines.map((line: Document) => [line.id, line.active]), [["estimate", true]]);
    assert.equal(await db.collection("slots").countDocuments({ bookingId: booking.id }), 0);

    const noPlanDates = { startDate: "2030-07-10", endDate: "2030-07-11" };
    const pickup = (await json(await write("/assets/nearby/quote", second, { ...noPlanDates, fieldId: "second-field", transportMode: "self_pickup" }))).quote;
    assert.equal(pickup.eligibility.totalPaise, 14_750);
    assert.equal(pickup.charges.deliveryPaise + pickup.charges.returnPaise, 0);
    const unlinked = (await json(await write("/bookings", second, { quoteId: pickup.id, termsVersion: 1, consentAccepted: true }, "pickup"), 201)).booking;
    assert.equal((await act(unlinked.id, "accept", 1)).status, 200);
    assert.equal((await json(await read("/plans?fieldId=second-field", second))).unassignedRentals[0].amountPaise, 14_750);
    const assigned = (await json(await write("/plans", second, { fieldId: "second-field", cropId: "rice", name: "New Plan", expectedSaleableQuintals: 20, expectedPricePerQuintalPaise: 200_000, costLines: [] }), 201)).plan;
    assert.equal(assigned.costLines[0].amountPaise, 14_750);
    assert.deepEqual((await json(await read("/plans?fieldId=second-field", second))).unassignedRentals, []);
    const moti = await json(await write("/assistant/ask", second, {
      fieldId: "second-field", message: "Show my booking status", language: "en-IN", mode: "local_summary",
    }));
    assert.match(moti.turn.text, /nearby.*confirmed/i);
    assert.equal(moti.turn.action.href, "/bookings");
    const legacy = (await json(await write("/assets/second-band/quote", second, noPlanDates))).quote;
    assert.equal(legacy.transport.pricingBasis, "fixed");
    assert.equal(legacy.charges.deliveryPaise, 400);
    const mobileListing = await json(await write("/assets", owner, {
      title: "Mobile pipe set", category: "pipes", villageCode: "548101",
      baseRatePaise: 15_000, refundableDepositPaise: 3000, allCostsKnown: true,
      transportPolicy: { ...policy, modes: ["collection_only", "self_pickup"] },
    }), 201);
    assert.equal(mobileListing.asset.publicLocation.type, "Point");
    assert.deepEqual(mobileListing.asset.transportPolicy.modes, ["collection_only", "self_pickup"]);
  } finally {
    await db.dropDatabase();
  }
});

describe("Phase 5 Agentic MOTI API & Soil Testing Centre Discovery", {
  skip: mongoTestUri ? false : "Set FARMWISE_TEST_MONGODB_URI to run the MongoDB integration test.",
}, () => {
  it("plans safe validated agent actions, rejects cross-user access, and serves verified Maharashtra soil centres", async (t) => {
    const uri = new URL(mongoTestUri!);
    uri.pathname = `/farmwise_test_${randomUUID().replaceAll("-", "")}`;
    process.env.APP_MODE = "demo";
    process.env.MONGODB_DEMO_URI = uri.toString();

    const { connectDb, closeDb } = await import("../db.js");
    t.after(closeDb);
    const { db } = await connectDb();
    try {
      await db.collection<Document & { _id: string }>("users").insertMany([
        { _id: "u_meera", name: "Farmer A", contact: "farmera@example.test", roles: ["farmer"], isDemo: true, locale: "hi-IN" },
        { _id: "u_kiran", name: "Farmer B", contact: "farmerb@example.test", roles: ["farmer"], isDemo: true, locale: "en-IN" },
      ]);
      const api = await startTestApi(t);
      const cookieA = await signIn(api, "u_meera");
      const cookieB = await signIn(api, "u_kiran");

      const fieldARes = await fetch(`${api}/fields`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookieA,
          "idempotency-key": "agent-field-a",
        },
        body: JSON.stringify({
          name: "Bidkin Agent Plot",
          villageCode: "548101",
          area: 2,
          areaUnit: "acre",
          season: "kharif",
          waterSource: "borewell",
          waterReliability: "moderate",
          drainage: "moderate",
          plannedCrop: "soybean",
          savePin: true,
          point: { lat: 19.728, lon: 75.344 },
        }),
      });
      assert.equal(fieldARes.status, 201);
      const { field: fieldA } = (await fieldARes.json()) as { field: { id: string } };

      const fieldBRes = await fetch(`${api}/fields`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookieB,
          "idempotency-key": "agent-field-b",
        },
        body: JSON.stringify({
          name: "Farmer B Private Plot",
          villageCode: "548101",
          area: 1,
          areaUnit: "acre",
          season: "kharif",
          waterSource: "monsoon",
          waterReliability: "rainfed_only",
          drainage: "well_drained",
          plannedCrop: "cotton",
          savePin: true,
          point: { lat: 19.728, lon: 75.344 },
        }),
      });
      assert.equal(fieldBRes.status, 201);
      const { field: fieldB } = (await fieldBRes.json()) as { field: { id: string } };

      // 1. Soil Testing Centre endpoints (public + field-scoped + cross-user 404)
      const pubCentresRes = await fetch(`${api}/soil-centres/public?villageCode=invalid`);
      assert.equal(pubCentresRes.status, 200);
      const pubCentres = (await pubCentresRes.json()) as {
        hasSavedPin: boolean;
        officialShcPortal: string;
        centres: Array<{ id: string }>;
      };
      assert.equal(pubCentres.hasSavedPin, false);
      assert.equal(pubCentres.officialShcPortal, "https://soilhealth.dac.gov.in/");
      assert.ok(pubCentres.centres.length >= 3);

      const authCentresRes = await fetch(
        `${api}/soil-centres?fieldId=${encodeURIComponent(fieldA.id)}`,
        { headers: { cookie: cookieA } }
      );
      assert.equal(authCentresRes.status, 200);
      const authCentres = (await authCentresRes.json()) as {
        hasSavedPin: boolean;
        centres: Array<{ distanceKm: number | null }>;
      };
      assert.equal(authCentres.hasSavedPin, true);
      assert.ok(authCentres.centres[0].distanceKm !== null);

      const crossCentresRes = await fetch(
        `${api}/soil-centres?fieldId=${encodeURIComponent(fieldB.id)}`,
        { headers: { cookie: cookieA } }
      );
      assert.equal(crossCentresRes.status, 404);

      const askAgent = async (message: string, interactionMode: "agent" | "assistant" = "agent") => {
        const res = await fetch(`${api}/assistant/ask`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: cookieA },
          body: JSON.stringify({
            fieldId: fieldA.id,
            message,
            language: "hi-IN",
            mode: "local_summary",
            interactionMode,
          }),
        });
        assert.equal(res.status, 200);
        return (await res.json()) as {
          turn: {
            interactionMode: string;
            agentActions: Array<{ type: string; screenId?: string; category?: string; radiusKm?: string; locale?: string; operation?: string }>;
          };
        };
      };

      // 2. Soil testing navigation intent
      const soilCmd = await askAgent("Mujhe mitti test karwani hai");
      assert.equal(soilCmd.turn.interactionMode, "agent");
      assert.ok(soilCmd.turn.agentActions.some((a) => a.type === "NAVIGATE" && a.screenId === "soil_centres"));

      // 3. 10 km tractor rental intent
      const tractorCmd = await askAgent("Mere khet ke 10 km andar tractor dikhao");
      assert.ok(tractorCmd.turn.agentActions.some((a) => a.type === "NAVIGATE" && a.screenId === "rentals"));
      assert.ok(
        tractorCmd.turn.agentActions.some(
          (a) => a.type === "APPLY_RENTAL_FILTER" && a.category === "tractor" && a.radiusKm === "10"
        )
      );

      // 4. Language switch command
      const langCmd = await askAgent("Hindi mein badlo");
      assert.ok(langCmd.turn.agentActions.some((a) => a.type === "CHANGE_LANGUAGE" && a.locale === "hi-IN"));

      // 5. Mutating action confirmation gate (no silent booking)
      const bookCmd = await askAgent("Book tractor for tomorrow");
      assert.ok(
        bookCmd.turn.agentActions.some(
          (a) => a.type === "REQUEST_CONFIRMATION" && a.operation === "create_booking"
        )
      );

      // 6. Assistant mode omits automatic UI navigation actions
      const assistantRes = await askAgent("Mujhe mitti test karwani hai", "assistant");
      assert.equal(assistantRes.turn.interactionMode, "assistant");
      assert.equal(assistantRes.turn.agentActions.length, 0);

      // 7. /assistant/validate-actions strips unauthorized & malicious payloads
      const validateRes = await fetch(`${api}/assistant/validate-actions`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({
          fieldId: fieldA.id,
          actions: [
            { type: "NAVIGATE", screenId: "evil_script", url: "javascript:alert(1)" },
            { type: "OPEN_TRACKING", bookingId: "unauthorized_booking_id" },
            { type: "NAVIGATE", screenId: "soil_centres", fieldId: fieldA.id },
          ],
        }),
      });
      assert.equal(validateRes.status, 200);
      const validated = (await validateRes.json()) as {
        actions: Array<{ type: string; screenId?: string }>;
      };
      assert.equal(validated.actions.length, 1);
      assert.equal(validated.actions[0].screenId, "soil_centres");

      const crossValidateRes = await fetch(`${api}/assistant/validate-actions`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({ fieldId: fieldB.id, actions: [] }),
      });
      assert.equal(crossValidateRes.status, 404);

      // 8. Publishing a sale listing must never break /assets rental discovery and radiusKm=5 works
      const saleCreateRes = await fetch(`${api}/sales`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({
          title: "Used Power Sprayer",
          category: "sprayer",
          condition: "good",
          description: "Well maintained power sprayer used for two seasons.",
          pricePaise: 1200000,
          negotiable: true,
          villageCode: "548101",
          transportModes: ["self_pickup"],
        }),
      });
      assert.equal(saleCreateRes.status, 201);
      const createdSale = (await saleCreateRes.json()) as { listing: { id: string } };

      for (const rKm of [5, 10]) {
        const rentalRes = await fetch(
          `${api}/assets?fieldId=${encodeURIComponent(fieldA.id)}&radiusKm=${rKm}`,
          { headers: { cookie: cookieA } }
        );
        assert.equal(rentalRes.status, 200);
        const rentalBody = (await rentalRes.json()) as { assets: Array<{ id: string }> };
        assert.ok(!rentalBody.assets.some((a) => a.id === createdSale.listing.id));
      }
    } finally {
      await db.dropDatabase();
    }
  });
});
