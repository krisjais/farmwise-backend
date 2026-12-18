import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";

const mongoTestUri = process.env.FARMWISE_TEST_MONGODB_URI;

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

async function setTestDb(prefix: string): Promise<string> {
  const uri = new URL(mongoTestUri!);
  uri.pathname = `/farmwise_${prefix}_${randomUUID().replaceAll("-", "")}`;
  process.env.APP_MODE = "demo";
  process.env.MONGODB_DEMO_URI = uri.toString();
  return uri.toString();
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

describe("Public location, catalog and guest comparison API", () => {
  it("serves public endpoints and guest comparisons", {
    skip: mongoTestUri ? false : "Set FARMWISE_TEST_MONGODB_URI to run the MongoDB integration test.",
  }, async (t) => {
    await setTestDb("public");
    const prevWeather = process.env.ENABLE_LIVE_WEATHER;
    const prevMandi = process.env.ENABLE_LIVE_MANDI;
    process.env.ENABLE_LIVE_WEATHER = "false";
    process.env.ENABLE_LIVE_MANDI = "false";
    const { connectDb, closeDb } = await import("../db.js");
    const { db } = await connectDb();
    t.after(closeDb);
    t.after(() => {
      if (prevWeather === undefined) delete process.env.ENABLE_LIVE_WEATHER; else process.env.ENABLE_LIVE_WEATHER = prevWeather;
      if (prevMandi === undefined) delete process.env.ENABLE_LIVE_MANDI; else process.env.ENABLE_LIVE_MANDI = prevMandi;
    });

    try {
      await db.collection("cropRules").insertMany([
        {
          _id: "rule_rice",  ruleKey: "aur_rice", version: "1.0.0", districtCode: "MH-AUR", cropId: "rice",
          cropName: { en: "Rice", hi: "धान", mr: "भात" }, season: "kharif", waterRequirement: "high",
          allowedWaterReliability: ["reliable"], disallowedWaterReliability: ["rainfed_only"],
          allowedDrainage: ["moderate", "well_drained"], disallowedDrainage: [],
          phRange: { min: 5.5, max: 7.5 }, requiresWaterKnown: true, requiresDrainageKnown: true,
          requiresSoilPh: true, sourceAttribution: "Demo", reviewedBy: "Dr. K", validUntil: "2027-03-31",
          status: "approved", careGuidance: { fertilizerNote: "Use SHC", pestReferral: "KVK" },
        },
      ] as any[]);
      const api = await startTestApi(t);

      const villages = await fetch(`${api}/locations?q=Pimpri`);
      assert.equal(villages.status, 200);
      const villageBody = await villages.json() as { villages: { villageCode: string }[]; directoryReleaseDate: string };
      assert.equal(villageBody.villages.length, 1);
      assert.equal(villageBody.villages[0].villageCode, "548201");
      assert.equal(villageBody.directoryReleaseDate, "2026-12-15");

      const taluka = await fetch(`${api}/locations?talukaCode=TL-AUR`);
      assert.equal(((await taluka.json()) as { villages: unknown[] }).villages.length, 2);

      const badResolve = await fetch(`${api}/locations/resolve`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat: 100, lon: 75.3, mode: "pin" }),
      });
      assert.equal(badResolve.status, 422);
      assert.equal(await readErrorCode(badResolve), "VALIDATION_ERROR");

      const swapped = await fetch(`${api}/locations/resolve`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat: 75.3, lon: 19.95, mode: "gps" }),
      });
      assert.equal(swapped.status, 422);
      assert.equal(await readErrorCode(swapped), "OUT_OF_PILOT_REGION");

      const resolved = await fetch(`${api}/locations/resolve`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat: 19.95, lon: 75.30, mode: "pin" }),
      });
      assert.equal(resolved.status, 200);
      const resolvedBody = await resolved.json() as { valid: boolean; candidates: unknown[] };
      assert.equal(resolvedBody.valid, true);
      assert.equal(resolvedBody.candidates.length, 3);

      const weather = await fetch(`${api}/weather?villageCode=548101`);
      assert.equal(weather.status, 200);
      const weatherBody = await weather.json() as { sourceStatus: string; isDemoData: boolean };
      assert.equal(weatherBody.sourceStatus, "unavailable");
      assert.equal(weatherBody.isDemoData, false);

      const prices = await fetch(`${api}/markets/prices?cropId=rice`);
      assert.equal(prices.status, 200);
      const pricesBody = await prices.json() as { observations: { cropId: string }[] };
      assert.ok(pricesBody.observations.length > 0);
      assert.ok(pricesBody.observations.every((o) => o.cropId === "rice"));

      const rules = await fetch(`${api}/catalog/rules`);
      assert.equal(rules.status, 200);
      assert.equal(((await rules.json()) as { rules: unknown[] }).rules.length, 1);

      const invalidCompare = await fetch(`${api}/comparisons`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fieldId: "guest_1", season: "kharif", cropIds: [] }),
      });
      assert.equal(invalidCompare.status, 422);

      const guestCompare = await fetch(`${api}/comparisons`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fieldId: "guest_demo", season: "kharif", cropIds: ["rice"],
          waterReliability: "reliable", drainage: "moderate",
        }),
      });
      assert.equal(guestCompare.status, 200);
      const compareBody = await guestCompare.json() as {
        comparisonId: string;
        results: { cropId: string; status: string }[];
      };
      assert.match(compareBody.comparisonId, /^cmp_/);
      assert.equal(compareBody.results.length, 1);
      assert.equal(compareBody.results[0].cropId, "rice");

      const missingField = await fetch(`${api}/comparisons`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fieldId: "f_missing", season: "kharif", cropIds: ["rice"] }),
      });
      assert.equal(missingField.status, 404);

      const dash = await fetch(`${api}/dashboard/general?villageCode=548101`);
      assert.equal(dash.status, 200);
      const dashBody = await dash.json() as { village: { villageCode: string }; cropRulesCount: number };
      assert.equal(dashBody.village.villageCode, "548101");
      assert.equal(dashBody.cropRulesCount, 1);
    } finally {
      await db.dropDatabase();
    }
  });
});

describe("Authenticated farm, soil, plan, report and review APIs", () => {
  it("manages sessions, fields, soil tests, plans, reports and reviewer decisions", {
    skip: mongoTestUri ? false : "Set FARMWISE_TEST_MONGODB_URI to run the MongoDB integration test.",
  }, async (t) => {
    await setTestDb("farm");
    const prevGemini = process.env.GEMINI_API_KEY;
    const prevWeather = process.env.ENABLE_LIVE_WEATHER;
    delete process.env.GEMINI_API_KEY;
    process.env.ENABLE_LIVE_WEATHER = "false";
    const { connectDb, closeDb } = await import("../db.js");
    const { seedDatabase } = await import("../seed.js");
    const { db } = await connectDb();
    t.after(closeDb);
    t.after(() => {
      if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
      if (prevWeather === undefined) delete process.env.ENABLE_LIVE_WEATHER; else process.env.ENABLE_LIVE_WEATHER = prevWeather;
    });

    try {
      await seedDatabase();
      const api = await startTestApi(t);
      const meera = await signIn(api, "u_meera");
      const kiran = await signIn(api, "u_kiran");
      const reviewer = await signIn(api, "u_reviewer");
      const admin = await signIn(api, "u_admin");
      const request = (path: string, cookie: string, method = "GET", body?: unknown) =>
        fetch(`${api}${path}`, {
          method,
          headers: { Cookie: cookie, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
      const json = async (res: Response, status = 200) => {
        assert.equal(res.status, status, await res.clone().text());
        return await res.json() as any;
      };

      // Session and profile basics
      const guestMe = await json(await fetch(`${api}/me`));
      assert.equal(guestMe.user, null);
      assert.equal((await request("/me", meera, "PATCH", { locale: "hi-IN" })).status, 200);
      assert.equal((await request("/me", meera, "PATCH", { locale: "xx-XX" })).status, 422);
      const me = await json(await request("/me", meera));
      assert.equal(me.user.locale, "hi-IN");
      const logoutSession = await signIn(api, "u_meera");
      assert.equal((await request("/auth/session", logoutSession, "DELETE")).status, 200);
      assert.equal((await json(await request("/me", logoutSession))).user, null);

      // Fields: list, create, validation, ownership and version conflicts
      const fields = await json(await request("/fields", meera));
      assert.ok(fields.fields.some((f: any) => f.id === "f_meera_1"));
      assert.equal(fields.fields.find((f: any) => f.id === "f_meera_1").hasSavedPin, true);

      const invalidField = await request("/fields", meera, "POST", {
        name: "", villageCode: "548101", area: 0, areaUnit: "acre", season: "kharif",
        waterSource: "Borewell", waterReliability: "unknown", drainage: "moderate",
      });
      assert.equal(invalidField.status, 422);

      const wrongVillage = await request("/fields", meera, "POST", {
        name: "Bad village", villageCode: "000000", area: 1, areaUnit: "acre", season: "kharif",
        waterSource: "Borewell", waterReliability: "unknown", drainage: "moderate",
      });
      assert.equal(wrongVillage.status, 422);
      assert.equal(await readErrorCode(wrongVillage), "INVALID_VILLAGE");

      const createdFieldRes = await request("/fields", meera, "POST", {
        name: "New Plot", villageCode: "548101", area: 1.5, areaUnit: "ha", season: "kharif",
        waterSource: "Canal", waterReliability: "reliable", drainage: "moderate",
        plannedCrop: "onion", savePin: true, point: { lat: 19.95, lon: 75.30, accuracyM: 15 },
      });
      const createdField = (await json(createdFieldRes, 201)).field;
      assert.equal(createdField.areaHectares, 1.5);
      assert.equal(createdField.areaAcres, 3.7066);
      assert.equal(createdField.hasSavedPin, true);
      assert.equal(createdField.village.talukaNameEn, "Phulambri");
      const newFieldId = createdField.id;

      const fieldSoil = await json(await request(`/fields/${newFieldId}/soil`, meera));
      assert.ok(fieldSoil.evidence.some((e: any) => e.property === "ph_water" && e.sourceKind === "map_estimate" && e.value === 7));
      assert.equal(fieldSoil.mapEstimate.status, "OK");

      assert.equal((await request(`/fields/${newFieldId}`, kiran, "PATCH", { name: "Hack" })).status, 404);
      const patched = await json(await request(`/fields/${newFieldId}`, meera, "PATCH", {
        version: 1, name: "Renamed Plot", area: 2, areaUnit: "acre",
      }));
      assert.equal(patched.field.name, "Renamed Plot");
      assert.equal(patched.field.version, 2);
      assert.equal(patched.field.areaAcres, 2);
      const conflict = await request(`/fields/${newFieldId}`, meera, "PATCH", { version: 1, name: "Stale" });
      assert.equal(conflict.status, 409);
      assert.equal(await readErrorCode(conflict), "VERSION_CONFLICT");

      // Soil tests
      const badSoil = await request(`/fields/${newFieldId}/soil-tests`, meera, "POST", {
        property: "ph_water", value: 6.9, unit: "pH", depthCm: [0, 15], testDate: "bad-date", labName: "KVK",
      });
      assert.equal(badSoil.status, 422);
      assert.equal((await request(`/fields/${newFieldId}/soil-tests`, kiran, "POST", {
        property: "ph_water", value: 6.9, unit: "pH", depthCm: [0, 15], testDate: "2026-12-01", labName: "KVK",
      })).status, 404);
      const soilTest = await json(await request(`/fields/${newFieldId}/soil-tests`, meera, "POST", {
        property: "ph_water", value: 6.9, unit: "pH", depthCm: [0, 15], testDate: "2026-12-01", labName: "KVK Lab",
      }), 201);
      assert.equal(soilTest.reading.sourceKind, "field_report");
      assert.equal(soilTest.reading.confirmedByFarmer, true);
      assert.equal(soilTest.reading.value, 6.9);

      const preview = await json(await request(`/fields/${newFieldId}/preview-edit`, meera, "POST", { waterReliability: "rainfed_only" }));
      assert.equal(preview.previewCrops.length, 3);
      assert.ok(preview.previewCrops.some((c: any) => c.cropId === "rice" && c.status === "UNSUITABLE_UNDER_CURRENT_PLAN"));

      const compareOwn = await json(await request("/comparisons", meera, "POST", {
        fieldId: newFieldId, season: "kharif", cropIds: ["rice", "onion", "soybean"],
      }));
      assert.equal(compareOwn.results.length, 3);
      assert.ok(compareOwn.results.some((r: any) => r.cropId === "rice" && r.status === "SUITABLE"));
      assert.ok(compareOwn.results.some((r: any) => r.cropId === "onion" && r.status === "CONDITIONAL"));
      assert.ok(compareOwn.results.some((r: any) => r.cropId === "soybean" && r.status === "SUITABLE"));
      assert.equal((await request("/comparisons", kiran, "POST", {
        fieldId: newFieldId, season: "kharif", cropIds: ["rice"],
      })).status, 404);

      // Plans: creation, ownership, scenario versioning and refresh markers
      const badPlan = await request("/plans", meera, "POST", {
        fieldId: newFieldId, cropId: "rice", name: "Bad", expectedSaleableQuintals: -1,
        expectedPricePerQuintalPaise: 200000, costLines: [],
      });
      assert.equal(badPlan.status, 422);
      assert.equal((await request("/plans", kiran, "POST", {
        fieldId: newFieldId, cropId: "rice", name: "Hijack", expectedSaleableQuintals: 10,
        expectedPricePerQuintalPaise: 200000, costLines: [],
      })).status, 404);

      const createdPlan = (await json(await request("/plans", meera, "POST", {
        fieldId: newFieldId, cropId: "soybean", name: "Soy Plan", expectedSaleableQuintals: 10,
        expectedPricePerQuintalPaise: 450000,
        costLines: [
          { id: "seed", category: "seed", label: "Seed", amountPaise: 100000, active: true },
          { id: "rental_forged", category: "equipment_rental", label: "Forged", amountPaise: 1, active: true, linkedBookingId: "x" },
        ],
      }), 201)).plan;
      assert.equal(createdPlan.costLines.length, 1);
      assert.equal(createdPlan.scenarios.base.netPaise, 4400000);

      const scenarios = (await json(await request(`/plans/${createdPlan.id}/scenarios`, meera, "POST", {
        expectedSaleableQuintals: 16, expectedPricePerQuintalPaise: 160000,
        costLines: [
          { id: "seed", category: "seed", label: "Seed", amountPaise: 120000, active: true },
          { id: "rental_forged", category: "equipment_rental", label: "Forged", amountPaise: 1, active: true, linkedBookingId: "x" },
        ],
      }))).plan;
      assert.equal(scenarios.version, 2);
      assert.equal(scenarios.scenarios.base.revenuePaise, 2560000);
      assert.equal(scenarios.scenarios.base.netPaise, 2440000);
      assert.equal(scenarios.costLines.length, 1);
      const versions = await db.collection("planVersions").find({ planId: createdPlan.id }).toArray();
      assert.equal(versions.length, 1);
      assert.equal(versions[0].version, 1);
      assert.equal((await request(`/plans/${createdPlan.id}/scenarios`, kiran, "POST", {})).status, 404);

      const listedPlans = await json(await request(`/plans?fieldId=${newFieldId}`, meera));
      assert.equal(listedPlans.plans.length, 1);
      assert.equal(listedPlans.plans[0].needsRefresh, false);

      // Field change marks linked plan for refresh
      const updateArea = await json(await request(`/fields/${newFieldId}`, meera, "PATCH", {
        version: 2, area: 3, areaUnit: "acre",
      }));
      assert.equal(updateArea.field.version, 3);
      const refreshed = await json(await request(`/plans?fieldId=${newFieldId}`, meera));
      assert.equal(refreshed.plans[0].needsRefresh, true);

      // Pin deletion
      const forget = await json(await request(`/fields/${newFieldId}/location`, meera, "DELETE"));
      assert.equal(forget.hasSavedPin, false);
      assert.equal((await request(`/fields/${newFieldId}/location`, kiran, "DELETE")).status, 404);

      // Soil reports: manual draft, file validation, confirmation, evidence sync, analysis guard, delete
      const reportField = "f_meera_1";
      assert.equal((await request("/reports/extract", meera, "POST", { fieldId: "f_missing", manualOnly: true })).status, 404);
      assert.equal((await request("/reports/extract", meera, "POST", {
        fieldId: reportField, fileName: "bad.png", mimeType: "image/png", fileBase64: Buffer.from("not-wave").toString("base64"),
      })).status, 422);
      assert.equal(await readErrorCode(await request("/reports/extract", meera, "POST", {
        fieldId: reportField, fileName: "bad.png", mimeType: "image/png", fileBase64: Buffer.from("not-png").toString("base64"),
      })), "INVALID_FILE");

      const pngDraft = (await json(await request("/reports/extract", meera, "POST", {
        fieldId: reportField, fileName: "card.png", mimeType: "image/png",
        fileBase64: `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64")}`,
      }), 201)).report;
      assert.equal(pngDraft.status, "draft");
      assert.equal(pngDraft.mimeType, "image/png");
      assert.match(pngDraft.previewDataUrl, /^data:image\/png;base64,/);
      assert.equal(pngDraft.readings.length, 12);
      assert.ok(pngDraft.extractionWarnings.length > 0);

      const manual = (await json(await request("/reports/extract", meera, "POST", {
        fieldId: reportField, manualOnly: true,
      }), 201)).report;
      assert.equal(manual.fileName, "Manual Soil Report");
      assert.equal(manual.ocrProvider, "manual");

      const reportList = await request("/reports", meera);
      assert.equal(reportList.headers.get("cache-control"), "private, no-store");
      const reportListBody = await json(reportList);
      assert.equal(reportListBody.reports.length, 2);
      assert.equal("fileBase64" in reportListBody.reports[0], false);

      assert.equal((await request(`/reports/${manual.id}`, kiran)).status, 404);
      const reportDetail = await json(await request(`/reports/${manual.id}`, meera));
      assert.equal(reportDetail.report.id, manual.id);

      const confirmPayload = {
        labName: "KVK Soil Lab",
        testDate: "2026-12-10",
        readings: [
          { key: "ph", label: "Soil pH", value: 7.2, unit: "pH", labClassification: "within_range" },
          { key: "nitrogen", label: "Available Nitrogen", value: 240, unit: "kg/ha", labClassification: "attention" },
          { key: "ec", label: "EC", value: null, unit: "dS/m", labClassification: "missing" },
        ],
      };
      assert.equal((await request(`/reports/${manual.id}/confirm`, meera, "POST", { readings: [{ key: "ph" }] })).status, 422);
      assert.equal((await request(`/reports/${manual.id}/confirm`, kiran, "POST", confirmPayload)).status, 404);
      const confirmed = (await json(await request(`/reports/${manual.id}/confirm`, meera, "POST", confirmPayload))).report;
      assert.equal(confirmed.status, "confirmed");
      assert.equal(confirmed.labName, "KVK Soil Lab");
      const evidence = await db.collection("soilEvidence").find({ reportId: manual.id }).toArray();
      assert.equal(evidence.length, 2);
      assert.ok(evidence.some((e) => e.property === "ph_water" && e.value === 7.2 && e.sourceKind === "field_report" && e.confirmedByFarmer === true));
      assert.ok(evidence.some((e) => e.property === "nitrogen" && e.value === 240));
      assert.ok(evidence.every((e) => e.fieldId === reportField));

      // Re-confirm replaces evidence instead of duplicating it
      await json(await request(`/reports/${manual.id}/confirm`, meera, "POST", confirmPayload));
      assert.equal(await db.collection("soilEvidence").countDocuments({ reportId: manual.id }), 2);

      const analyze = await request(`/reports/${manual.id}/analyze`, meera, "POST", { locale: "en-IN" });
      assert.equal(analyze.status, 503);
      assert.equal(await readErrorCode(analyze), "AI_PROVIDER_UNAVAILABLE");
      assert.equal((await request(`/reports/${manual.id}/analyze`, kiran, "POST", {})).status, 404);

      const deleted = await json(await request(`/reports/${manual.id}`, meera, "DELETE"));
      assert.equal(deleted.ok, true);
      assert.equal(await db.collection("soilEvidence").countDocuments({ reportId: manual.id }), 0);
      assert.equal((await request(`/reports/${manual.id}`, meera)).status, 404);

      // Reviewer queue, decisions and audit history
      assert.equal((await request("/review/queue", meera)).status, 403);
      const queue = await json(await request("/review/queue", reviewer));
      assert.ok(queue.assets.length >= 2);
      assert.ok(queue.rules.length >= 3);
      assert.ok(queue.assets.every((a: any) => typeof a.eligibility.eligible === "boolean"));

      assert.equal((await request("/review/assets/asset_pump_5hp/decision", reviewer, "POST", { decision: "held", reason: "ok" })).status, 422);
      assert.equal((await request("/review/assets/missing/decision", reviewer, "POST", { decision: "held", reason: "Reviewer check" })).status, 404);
      const heldDecision = await json(await request("/review/assets/asset_pump_5hp/decision", reviewer, "POST", {
        decision: "held", reason: "Reviewer check",
      }));
      assert.equal(heldDecision.asset.moderationState, "held");
      assert.ok(await db.collection("audit").findOne({ action: "asset_held", targetId: "asset_pump_5hp" }));

      assert.equal((await request("/review/rules", reviewer, "POST", { ruleId: "rule_rice_kharif_v1", status: "active", reason: "Invalid" })).status, 422);
      assert.equal((await request("/review/rules", reviewer, "POST", { ruleId: "missing_rule", status: "withdrawn", reason: "Reviewer check" })).status, 404);
      const withdrawn = await json(await request("/review/rules", reviewer, "POST", {
        ruleId: "rule_rice_kharif_v1", status: "withdrawn", reason: "Awaiting agronomist sign-off",
      }));
      assert.equal(withdrawn.rule.status, "withdrawn");
      assert.equal(withdrawn.rule.reviewedBy, "Dr. Kulkarni (Demo Local Reviewer)");
      const ruleAudit = await db.collection("audit").findOne({ action: "rule_withdrawn", targetId: "rule_rice_kharif_v1" });
      assert.equal(ruleAudit?.reason, "Awaiting agronomist sign-off");

      // Demo login is disabled outside demo mode
      process.env.APP_MODE = "production";
      const disabled = await fetch(`${api}/auth/demo-login`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: "u_meera" }),
      });
      assert.equal(disabled.status, 403);
      assert.equal(await readErrorCode(disabled), "DEMO_DISABLED");
      process.env.APP_MODE = "demo";

      // Account erasure revokes sessions and queues a job
      const erasureCookie = await signIn(api, "u_kiran");
      const erase = await request("/me", erasureCookie, "DELETE");
      assert.equal(erase.status, 202);
      assert.equal((await db.collection("sessions").countDocuments({ userId: "u_kiran", revokedAt: { $exists: true } })) >= 1, true);
      const job = await db.collection("jobs").findOne({ type: "account_erasure", actorId: "u_kiran" });
      assert.equal(job?.status, "queued");

      // Admin endpoints still require admin and do not expose fields/plans in the dashboard payload
      assert.equal((await request("/admin/dashboard", reviewer)).status, 403);
      const dashboard = await json(await request("/admin/dashboard", admin));
      assert.ok(dashboard.users.length >= 5);
      assert.equal("fields" in dashboard, false);
      assert.equal("plans" in dashboard, false);
      // Reviewer's rule withdrawal is visible in admin rule list
      assert.equal(dashboard.rules.find((r: any) => r.id === "rule_rice_kharif_v1")?.status, "withdrawn");
    } finally {
      await db.dropDatabase();
    }
  });
});

describe("Rental listing and booking validation edges", () => {
  it("validates asset listing payloads, self-booking and idempotency requirements", {
    skip: mongoTestUri ? false : "Set FARMWISE_TEST_MONGODB_URI to run the MongoDB integration test.",
  }, async (t) => {
    await setTestDb("rentals");
    const { connectDb, closeDb } = await import("../db.js");
    const { seedDatabase } = await import("../seed.js");
    const { db } = await connectDb();
    t.after(closeDb);
    try {
      await seedDatabase();
      const api = await startTestApi(t);
      const meera = await signIn(api, "u_meera");
      const owner = await signIn(api, "u_suresh");
      const post = (path: string, cookie: string, body: unknown, headers: Record<string, string> = {}) =>
        fetch(`${api}${path}`, {
          method: "POST",
          headers: { Cookie: cookie, "Content-Type": "application/json", ...headers },
          body: JSON.stringify(body),
        });

      assert.equal((await fetch(`${api}/bookings`)).status, 401);
      assert.equal((await fetch(`${api}/bookings`, { headers: { Cookie: meera } })).status, 200);

      // Discovery query validation
      assert.equal((await fetch(`${api}/assets?radiusKm=12`, { headers: { Cookie: meera } })).status, 422);
      assert.equal((await fetch(`${api}/assets?transportMode=teleport`, { headers: { Cookie: meera } })).status, 422);
      assert.equal((await fetch(`${api}/assets?startDate=2030-02-30&endDate=2030-03-02`, { headers: { Cookie: meera } })).status, 422);
      assert.equal((await fetch(`${api}/assets?maxPayablePaise=-1`, { headers: { Cookie: meera } })).status, 422);

      // Listing creation permissions and payload validation
      assert.equal((await post("/assets", meera, { title: "Nope", baseRatePaise: 1000 })).status, 403);
      assert.equal((await post("/assets", owner, {
        title: "Bad fees", category: "pump", baseRatePaise: -1,
      })).status, 422);
      assert.equal((await post("/assets", owner, {
        title: "Bad policy", category: "pump", baseRatePaise: 1000,
        transportPolicy: { modes: [], maxDeliveryRadiusKm: 10, deliveryBasePaise: 0, deliveryPerKmPaise: 0, collectionBasePaise: 0, collectionPerKmPaise: 0 },
      })).status, 422);

      // Quote validation and self-booking rejection
      const badQuote = await post("/assets/asset_pipes_100m/quote", meera, { startDate: "2030-02-30", endDate: "2030-03-02" });
      assert.equal(badQuote.status, 422);
      const selfQuote = await post("/assets/asset_pipes_100m/quote", owner, {});
      assert.equal(selfQuote.status, 422);
      assert.equal(await readErrorCode(selfQuote), "SELF_BOOKING_REJECTED");
      const missingAsset = await post("/assets/missing/quote", meera, {});
      assert.equal(missingAsset.status, 404);

      // Held listing cannot be quoted
      const heldQuote = await post("/assets/asset_pipes_held/quote", meera, {
        startDate: "2030-07-08", endDate: "2030-07-09", fieldId: "f_meera_1",
      });
      assert.equal(heldQuote.status, 422);
      assert.equal(await readErrorCode(heldQuote), "ASSET_NOT_ELIGIBLE");

      // Booking requires idempotency key and valid quote ownership
      assert.equal((await post("/bookings", meera, { quoteId: "x", termsVersion: 1, consentAccepted: true })).status, 422);
      const quoteRes = await post("/assets/asset_pipes_100m/quote", meera, {
        startDate: "2030-07-08", endDate: "2030-07-09", fieldId: "f_meera_1",
      });
      assert.equal(quoteRes.status, 200);
      const quote = (await quoteRes.json() as any).quote;
      assert.equal(quote.eligibility.eligible, true);
      assert.equal(quote.charges.chargeableUnits, 1);
      assert.equal(quote.charges.baseRatePaise, 25000);
      assert.equal(quote.eligibility.referencePaise, 50000);
      assert.equal(
        quote.eligibility.totalPaise,
        25000 + quote.transport.deliveryPaise + quote.transport.collectionPaise
      );
      assert.equal(quote.eligibility.savingPaise, 50000 - quote.eligibility.totalPaise);
      assert.equal(quote.eligibility.cashDuePaise, quote.eligibility.totalPaise + 50000);

      const kiran = await signIn(api, "u_kiran");
      assert.equal((await post("/bookings", kiran, {
        quoteId: quote.id, termsVersion: quote.termsVersion, consentAccepted: true,
      }, { "Idempotency-Key": "kiran-key" })).status, 404);
      assert.equal((await post("/bookings", meera, {
        quoteId: quote.id, termsVersion: 1,
      }, { "Idempotency-Key": "consent-missing-check" })).status, 422);
      assert.equal((await post("/bookings", meera, {
        quoteId: quote.id, termsVersion: 2, consentAccepted: true,
      }, { "Idempotency-Key": "terms-changed" })).status, 409);

      // Booking creation works and owner decline is recorded
      const created = await post("/bookings", meera, {
        quoteId: quote.id, planId: "plan_meera_rice", replaceLineId: "pipe_est",
        termsVersion: quote.termsVersion, consentAccepted: true,
      }, { "Idempotency-Key": "decline-check" });
      assert.equal(created.status, 201, await created.clone().text());
      const booking = (await created.json() as any).booking;
      const declined = await post(`/bookings/${booking.id}/actions`, owner, {
        action: "decline", expectedVersion: 1, reason: "Dates unavailable",
      });
      assert.equal(declined.status, 200);
      const declinedBody = await declined.json() as any;
      assert.equal(declinedBody.booking.state, "DECLINED");
      assert.equal(declinedBody.booking.version, 2);
      // Plan estimate must still be untouched after decline
      const plan = await db.collection("plans").findOne({ _id: "plan_meera_rice" } as any);
      assert.equal((plan?.costLines as any[]).find((l) => l.id === "pipe_est").active, true);
    } finally {
      await db.dropDatabase();
    }
  });
});
