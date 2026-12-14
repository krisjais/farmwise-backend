import crypto from "node:crypto";
import { Router } from "express";
import {
  CompareCropsSchema,
  CreateFieldSchema,
  CreateSoilTestSchema,
  ResolveLocationSchema,
  evaluateCropForField,
  normalizeArea,
  type CropRule,
  type FieldProfileInput,
  type SoilEvidenceItem,
} from "../../domain/index.js";
import {
  fetchSevenDayWeather,
  getMandiPrices,
  getVillageByCode,
  lookupSoilGridsPh,
  resolveMaharashtraLocation,
  searchVillages,
} from "../../providers/index.js";
import { col } from "../db.js";
import { requireAuth } from "../middleware/auth.js";

export const farmRouter = Router();

farmRouter.get("/locations", (req, res) => {
  const query = typeof req.query.q === "string" ? req.query.q : undefined;
  const talukaCode = typeof req.query.talukaCode === "string" ? req.query.talukaCode : undefined;
  const villages = searchVillages(query, talukaCode);
  res.json({ villages, directoryReleaseDate: "2026-11-01" });
});

farmRouter.post("/locations/resolve", (req, res) => {
  const parsed = ResolveLocationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Invalid coordinates." } });
    return;
  }
  const result = resolveMaharashtraLocation(parsed.data.lat, parsed.data.lon);
  if (!result.valid) {
    res.status(422).json({
      error: {
        code: "OUT_OF_PILOT_REGION",
        requestId: req.requestId,
        retryable: false,
        message: "Coordinates are outside the Maharashtra pilot boundary. Select your village manually.",
      },
    });
    return;
  }
  res.json(result);
});

farmRouter.get("/fields", requireAuth, async (req, res, next) => {
  try {
    const docs = await col("fields").find({ ownerId: req.user!.id }).sort({ updatedAt: -1 }).toArray();
    res.json({
      fields: docs.map((d) => ({
        id: String(d._id),
        name: d.name,
        villageCode: d.villageCode,
        village: getVillageByCode(String(d.villageCode)) ?? null,
        districtCode: d.districtCode,
        areaAcres: d.areaAcres,
        areaHectares: d.areaHectares,
        season: d.season,
        waterSource: d.waterSource,
        waterReliability: d.waterReliability,
        drainage: d.drainage,
        budgetPaise: d.budgetPaise ?? null,
        previousCrop: d.previousCrop ?? null,
        version: d.version,
      })),
    });
  } catch (err) {
    next(err);
  }
});

farmRouter.post("/fields", requireAuth, async (req, res, next) => {
  try {
    const parsed = CreateFieldSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Invalid field details.", details: parsed.error.flatten() } });
      return;
    }
    const village = getVillageByCode(parsed.data.villageCode);
    if (!village) {
      res.status(422).json({ error: { code: "INVALID_VILLAGE", requestId: req.requestId, retryable: false, message: "Select a valid village from the directory." } });
      return;
    }

    const { acres, hectares } = normalizeArea(parsed.data.area, parsed.data.areaUnit);
    const id = `f_${crypto.randomBytes(6).toString("hex")}`;
    const lat = parsed.data.point?.lat ?? village.centroid.lat;
    const lon = parsed.data.point?.lon ?? village.centroid.lon;

    const doc = {
      _id: id,
      ownerId: req.user!.id,
      name: parsed.data.name,
      villageCode: village.villageCode,
      districtCode: village.districtCode,
      areaAcres: acres,
      areaHectares: hectares,
      season: parsed.data.season,
      waterSource: parsed.data.waterSource,
      waterReliability: parsed.data.waterReliability,
      drainage: parsed.data.drainage,
      budgetPaise: parsed.data.budgetPaise ?? null,
      previousCrop: parsed.data.previousCrop ?? null,
      privatePoint: parsed.data.point ? { type: "Point", coordinates: [lon, lat], accuracyM: parsed.data.point.accuracyM ?? null } : null,
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await col("fields").insertOne(doc as any);

    // Attach SoilGrids map estimate if coordinates are available
    const raster = lookupSoilGridsPh(lat, lon);
    if (raster.value !== null) {
      await col("soilEvidence").insertOne({
        _id: `se_${crypto.randomBytes(6).toString("hex")}`,
        fieldId: id,
        property: "ph_water",
        value: raster.value,
        unit: "pH",
        depthCm: raster.depthCm,
        sourceKind: "map_estimate",
        sourceName: raster.datasetVersion,
        observedAt: raster.retrievedAt.slice(0, 10),
        resolutionM: raster.resolutionM,
        uncertainty: raster.uncertainty,
        confirmedByFarmer: false,
      } as any);
    }

    res.status(201).json({
      field: {
        id,
        name: doc.name,
        villageCode: doc.villageCode,
        village,
        districtCode: doc.districtCode,
        areaAcres: acres,
        areaHectares: hectares,
        season: doc.season,
        waterSource: doc.waterSource,
        waterReliability: doc.waterReliability,
        drainage: doc.drainage,
        version: 1,
      },
      soilLookup: raster,
    });
  } catch (err) {
    next(err);
  }
});

farmRouter.patch("/fields/:id", requireAuth, async (req, res, next) => {
  try {
    const field = await col("fields").findOne({ _id: req.params.id as any });
    if (!field || String(field.ownerId) !== req.user!.id) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." } });
      return;
    }
    const expectedVersion = Number(req.body.version ?? field.version);
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (req.body.waterReliability) updates.waterReliability = req.body.waterReliability;
    if (req.body.drainage) updates.drainage = req.body.drainage;
    if (req.body.season) updates.season = req.body.season;
    if (req.body.waterSource) updates.waterSource = req.body.waterSource;

    const result = await col("fields").findOneAndUpdate(
      { _id: field._id, ownerId: req.user!.id, version: expectedVersion },
      { $set: updates, $inc: { version: 1 } },
      { returnDocument: "after" }
    );
    if (!result) {
      res.status(409).json({ error: { code: "VERSION_CONFLICT", requestId: req.requestId, retryable: true, message: "Field was updated elsewhere. Refresh and retry." } });
      return;
    }
    res.json({ field: { id: String(result._id), ...result } });
  } catch (err) {
    next(err);
  }
});

farmRouter.get("/fields/:id/soil", requireAuth, async (req, res, next) => {
  try {
    const field = await col("fields").findOne({ _id: req.params.id as any });
    if (!field || String(field.ownerId) !== req.user!.id) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." } });
      return;
    }
    const evidence = await col("soilEvidence").find({ fieldId: String(field._id) }).sort({ observedAt: -1 }).toArray();
    const village = getVillageByCode(String(field.villageCode));
    const coords = field.privatePoint?.coordinates as [number, number] | undefined;
    const lat = coords ? coords[1] : village?.centroid.lat ?? 19.95;
    const lon = coords ? coords[0] : village?.centroid.lon ?? 75.30;
    const mapLookup = lookupSoilGridsPh(lat, lon);

    res.json({
      fieldId: String(field._id),
      evidence: evidence.map((e) => ({ id: String(e._id), ...e })),
      mapEstimate: mapLookup,
    });
  } catch (err) {
    next(err);
  }
});

farmRouter.post("/fields/:id/soil-tests", requireAuth, async (req, res, next) => {
  try {
    const field = await col("fields").findOne({ _id: req.params.id as any });
    if (!field || String(field.ownerId) !== req.user!.id) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." } });
      return;
    }
    const parsed = CreateSoilTestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Invalid soil test entry." } });
      return;
    }

    const doc = {
      _id: `se_${crypto.randomBytes(6).toString("hex")}`,
      fieldId: String(field._id),
      property: parsed.data.property,
      value: parsed.data.value,
      unit: parsed.data.unit,
      depthCm: parsed.data.depthCm,
      sourceKind: "field_report" as const,
      sourceName: parsed.data.labName,
      observedAt: parsed.data.testDate,
      confirmedByFarmer: true,
      createdAt: new Date(),
    };
    await col("soilEvidence").insertOne(doc as any);
    res.status(201).json({ reading: { id: doc._id, ...doc } });
  } catch (err) {
    next(err);
  }
});

farmRouter.get("/weather", async (req, res) => {
  const villageCode = typeof req.query.villageCode === "string" ? req.query.villageCode : "548101";
  const village = getVillageByCode(villageCode) ?? getVillageByCode("548101")!;
  const forecast = await fetchSevenDayWeather(village.centroid.lat, village.centroid.lon, `${village.nameEn}, ${village.districtNameEn}`);
  res.json(forecast);
});

farmRouter.get("/markets/prices", (req, res) => {
  const cropId = typeof req.query.cropId === "string" ? req.query.cropId : undefined;
  const market = typeof req.query.market === "string" ? req.query.market : undefined;
  res.json(getMandiPrices({ cropId, market }));
});

farmRouter.get("/catalog/rules", async (_req, res, next) => {
  try {
    const rules = await col("cropRules").find({ status: "approved" }).toArray();
    res.json({ rules });
  } catch (err) {
    next(err);
  }
});

farmRouter.post("/comparisons", async (req, res, next) => {
  try {
    const parsed = CompareCropsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Invalid comparison request." } });
      return;
    }
    const rules = (await col("cropRules").find({ status: "approved" }).toArray()) as unknown as CropRule[];

    let fieldInput: FieldProfileInput;
    let soilEvidence: SoilEvidenceItem[] = [];

    if (parsed.data.fieldId.startsWith("guest_")) {
      // Guest quick comparison using passed overrides or defaults
      fieldInput = {
        id: parsed.data.fieldId,
        districtCode: "MH-AUR",
        season: parsed.data.season,
        waterSource: "Borewell",
        waterReliability: req.body.waterReliability ?? "uncertain",
        drainage: req.body.drainage ?? "moderate",
        areaAcres: Number(req.body.areaAcres ?? 2),
        areaHectares: normalizeArea(Number(req.body.areaAcres ?? 2), "acre").hectares,
      };
    } else {
      const field = await col("fields").findOne({ _id: parsed.data.fieldId as any });
      if (!field) {
        res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." } });
        return;
      }
      if (req.user && String(field.ownerId) !== req.user.id) {
        res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." } });
        return;
      }
      fieldInput = {
        id: String(field._id),
        districtCode: String(field.districtCode),
        season: parsed.data.season,
        waterSource: String(field.waterSource),
        waterReliability: field.waterReliability,
        drainage: field.drainage,
        areaAcres: Number(field.areaAcres),
        areaHectares: Number(field.areaHectares),
      };
      const evDocs = await col("soilEvidence").find({ fieldId: String(field._id) }).toArray();
      soilEvidence = evDocs.map((e) => ({
        id: String(e._id),
        property: e.property,
        value: e.value,
        unit: e.unit,
        depthCm: e.depthCm,
        sourceKind: e.sourceKind,
        sourceName: e.sourceName,
        observedAt: e.observedAt,
        resolutionM: e.resolutionM,
        uncertainty: e.uncertainty,
        confirmedByFarmer: Boolean(e.confirmedByFarmer),
      }));
    }

    const results = parsed.data.cropIds.map((cid) => evaluateCropForField(fieldInput, soilEvidence, rules, cid));
    const snapshotId = `cmp_${crypto.randomBytes(6).toString("hex")}`;

    res.json({
      comparisonId: snapshotId,
      fieldId: fieldInput.id,
      season: parsed.data.season,
      evaluatedAt: new Date().toISOString(),
      results,
    });
  } catch (err) {
    next(err);
  }
});
