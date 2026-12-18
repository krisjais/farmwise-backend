import crypto from "node:crypto";
import { Router } from "express";
import {
  CompareCropsSchema,
  CreateFieldSchema,
  CreateSoilTestSchema,
  ResolveLocationSchema,
  UpdateFieldSchema,
  evaluateCropForField,
  normalizeArea,
  type CropRule,
  type FieldProfileInput,
  type SoilEvidenceItem,
} from "../../domain/index.js";
import {
  fetchMandiPrices,
  fetchSevenDayWeather,
  fetchSoilProfile,
  getVillageByCode,
  isValidCoordinatePair,
  LOCATION_DIRECTORY_RELEASE_DATE,
  normalizeCropId,
  resolveMaharashtraLocation,
  searchVillages,
} from "../../providers/index.js";
import { col } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { buildFieldDashboardSnapshot, buildGeneralDashboardSnapshot } from "../services/dashboard.js";

export const farmRouter = Router();

farmRouter.get("/locations", (req, res) => {
  const query = typeof req.query.q === "string" ? req.query.q : undefined;
  const talukaCode = typeof req.query.talukaCode === "string" ? req.query.talukaCode : undefined;
  const villages = searchVillages(query, talukaCode);
  res.json({ villages, directoryReleaseDate: LOCATION_DIRECTORY_RELEASE_DATE });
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
        plannedCrop: d.plannedCrop ?? null,
        hasSavedPin: Boolean(d.privatePoint),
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
    // Default to village-level location unless the farmer explicitly chose to retain a precise pin
    const retainPin = Boolean(parsed.data.savePin && parsed.data.point);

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
      plannedCrop: parsed.data.plannedCrop ?? null,
      privatePoint: retainPin && parsed.data.point
        ? { type: "Point", coordinates: [parsed.data.point.lon, parsed.data.point.lat], accuracyM: parsed.data.point.accuracyM ?? null }
        : null,
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await col("fields").insertOne(doc as any);

    // Attach SoilGrids map estimate if coordinates are available (live with honest fallback)
    const raster = await fetchSoilProfile(lat, lon);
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
        plannedCrop: doc.plannedCrop,
        hasSavedPin: retainPin,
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
    const parsed = UpdateFieldSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Invalid field update details." } });
      return;
    }

    const expectedVersion = Number(parsed.data.version ?? field.version);
    const villageChanged = Boolean(parsed.data.villageCode && parsed.data.villageCode !== String(field.villageCode));
    const pointSupplied = parsed.data.savePin === true && Boolean(parsed.data.point);
    const pointChanged = pointSupplied || parsed.data.forgetLocation === true || parsed.data.savePin === false;
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (parsed.data.name) updates.name = parsed.data.name;
    if (parsed.data.villageCode) {
      const village = getVillageByCode(parsed.data.villageCode);
      if (!village) {
        res.status(422).json({ error: { code: "INVALID_VILLAGE", requestId: req.requestId, retryable: false, message: "Select a valid village from the directory." } });
        return;
      }
      updates.villageCode = village.villageCode;
      updates.districtCode = village.districtCode;
    }
    if (parsed.data.area !== undefined && !parsed.data.areaUnit) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "areaUnit is required when area is provided." } });
      return;
    }
    if (parsed.data.area !== undefined && parsed.data.areaUnit) {
      const { acres, hectares } = normalizeArea(parsed.data.area, parsed.data.areaUnit);
      updates.areaAcres = acres;
      updates.areaHectares = hectares;
    }
    if (parsed.data.waterReliability) updates.waterReliability = parsed.data.waterReliability;
    if (parsed.data.drainage) updates.drainage = parsed.data.drainage;
    if (parsed.data.season) updates.season = parsed.data.season;
    if (parsed.data.waterSource) updates.waterSource = parsed.data.waterSource;
    if (parsed.data.previousCrop !== undefined) updates.previousCrop = parsed.data.previousCrop;
    if (parsed.data.plannedCrop !== undefined) updates.plannedCrop = parsed.data.plannedCrop;

    if (parsed.data.forgetLocation) {
      updates.privatePoint = null;
    } else if (pointSupplied) {
      updates.privatePoint = {
        type: "Point",
        coordinates: [parsed.data.point!.lon, parsed.data.point!.lat],
        accuracyM: parsed.data.point!.accuracyM ?? null,
      };
    } else if (parsed.data.savePin === false) {
      updates.privatePoint = null;
    }
    // A saved pin belongs to the old village. Clear it when only the village changes.
    if (villageChanged && !pointSupplied) {
      updates.privatePoint = null;
    }

    const result = await col("fields").findOneAndUpdate(
      { _id: field._id, ownerId: req.user!.id, version: expectedVersion },
      { $set: updates, $inc: { version: 1 } },
      { returnDocument: "after" }
    );
    if (!result) {
      res.status(409).json({ error: { code: "VERSION_CONFLICT", requestId: req.requestId, retryable: true, message: "Field was updated elsewhere. Refresh and retry." } });
      return;
    }

    // Invalidate linked financial plans when field area, crop, season, water, drainage, or location changes
    if (
      updates.areaAcres !== undefined ||
      updates.plannedCrop !== undefined ||
      updates.season !== undefined ||
      updates.waterReliability !== undefined ||
      updates.drainage !== undefined ||
      villageChanged ||
      pointChanged
    ) {
      await col("plans").updateMany(
        { fieldId: String(result._id), ownerId: req.user!.id },
        { $set: { needsRefresh: true, updatedAt: new Date() } }
      );
    }

    // Refresh the map estimate so the old location's soil estimate is never shown as current.
    if (villageChanged || pointChanged) {
      await col("soilEvidence").deleteMany({ fieldId: String(result._id), sourceKind: "map_estimate" });
      const newVillage = getVillageByCode(String(result.villageCode));
      const newCoords = result.privatePoint?.coordinates as [number, number] | undefined;
      const newLat = newCoords ? newCoords[1] : newVillage?.centroid.lat;
      const newLon = newCoords ? newCoords[0] : newVillage?.centroid.lon;
      if (newLat !== undefined && newLon !== undefined) {
        const raster = await fetchSoilProfile(newLat, newLon, { forceRefresh: true });
        if (raster.status === "OK" && raster.value !== null) {
          await col("soilEvidence").insertOne({
            _id: `se_${crypto.randomBytes(6).toString("hex")}`,
            fieldId: String(result._id),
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
      }
    }
    res.json({
      field: {
        id: String(result._id),
        name: result.name,
        villageCode: result.villageCode,
        village: getVillageByCode(String(result.villageCode)) ?? null,
        districtCode: result.districtCode,
        areaAcres: result.areaAcres,
        areaHectares: result.areaHectares,
        season: result.season,
        waterSource: result.waterSource,
        waterReliability: result.waterReliability,
        drainage: result.drainage,
        previousCrop: result.previousCrop ?? null,
        plannedCrop: result.plannedCrop ?? null,
        hasSavedPin: Boolean(result.privatePoint),
        version: result.version,
      },
    });
  } catch (err) {
    next(err);
  }
});

farmRouter.delete("/fields/:id/location", requireAuth, async (req, res, next) => {
  try {
    const updated = await col("fields").findOneAndUpdate(
      { _id: req.params.id as any, ownerId: req.user!.id },
      { $set: { privatePoint: null, updatedAt: new Date() }, $inc: { version: 1 } },
      { returnDocument: "after" }
    );
    if (!updated) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." } });
      return;
    }
    // Removing the pin moves the field back to its village centroid: refresh soil estimate and linked plans.
    await col("plans").updateMany(
      { fieldId: String(updated._id), ownerId: req.user!.id },
      { $set: { needsRefresh: true, updatedAt: new Date() } }
    );
    await col("soilEvidence").deleteMany({ fieldId: String(updated._id), sourceKind: "map_estimate" });
    const village = getVillageByCode(String(updated.villageCode));
    if (village) {
      const raster = await fetchSoilProfile(village.centroid.lat, village.centroid.lon, { forceRefresh: true });
      if (raster.status === "OK" && raster.value !== null) {
        await col("soilEvidence").insertOne({
          _id: `se_${crypto.randomBytes(6).toString("hex")}`,
          fieldId: String(updated._id),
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
    }
    res.json({ ok: true, fieldId: String(updated._id), hasSavedPin: false, version: updated.version });
  } catch (err) {
    next(err);
  }
});

farmRouter.post("/fields/:id/preview-edit", requireAuth, async (req, res, next) => {
  try {
    const field = await col("fields").findOne({ _id: req.params.id as any });
    if (!field || String(field.ownerId) !== req.user!.id) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." } });
      return;
    }
    const parsed = UpdateFieldSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Invalid preview update." } });
      return;
    }
    const rules = (await col("cropRules").find({ status: "approved" }).toArray()) as unknown as CropRule[];
    const evDocs = await col("soilEvidence").find({ fieldId: String(field._id) }).toArray();
    const soilEvidence: SoilEvidenceItem[] = evDocs
      .filter((e) => e.sourceKind !== "map_estimate")
      .map((e) => ({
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

    const village = getVillageByCode(String(field.villageCode));
    const coords = field.privatePoint?.coordinates as [number, number] | undefined;
    const lat = coords ? coords[1] : village?.centroid.lat ?? 19.95;
    const lon = coords ? coords[0] : village?.centroid.lon ?? 75.30;
    const mapEst = await fetchSoilProfile(lat, lon);
    if (mapEst.status === "OK" && mapEst.value !== null) {
      soilEvidence.push({
        id: "runtime_soilgrids_est",
        property: "ph_water",
        value: mapEst.value,
        unit: "pH",
        depthCm: mapEst.depthCm,
        sourceKind: "map_estimate",
        sourceName: mapEst.datasetVersion,
        observedAt: mapEst.retrievedAt.slice(0, 10),
        resolutionM: mapEst.resolutionM,
        uncertainty: mapEst.uncertainty,
        confirmedByFarmer: false,
      });
    }

    const baseField: FieldProfileInput = {
      id: String(field._id),
      districtCode: String(field.districtCode),
      season: (parsed.data.season ?? field.season) as FieldProfileInput["season"],
      waterSource: parsed.data.waterSource ?? String(field.waterSource),
      waterReliability: (parsed.data.waterReliability ?? field.waterReliability) as FieldProfileInput["waterReliability"],
      drainage: (parsed.data.drainage ?? field.drainage) as FieldProfileInput["drainage"],
      areaAcres: Number(field.areaAcres),
      areaHectares: Number(field.areaHectares),
    };

    const previewIds: string[] = [];
    const addPreview = (id: string | undefined) => { if (id && !previewIds.includes(id)) previewIds.push(id); };
    addPreview(normalizeCropId(parsed.data.plannedCrop ?? field.plannedCrop));
    for (const r of rules.filter((r) => r.districtCode === baseField.districtCode && r.season === baseField.season)) addPreview(r.cropId);
    for (const r of rules.filter((r) => r.districtCode === baseField.districtCode)) addPreview(r.cropId);
    if (previewIds.length === 0) for (const id of ["rice", "onion", "soybean"]) addPreview(id);
    const previewCrops = previewIds.slice(0, 3).map((cid) =>
      evaluateCropForField(baseField, soilEvidence, rules, cid)
    );
    res.json({
      fieldId: String(field._id),
      proposed: {
        season: baseField.season,
        waterReliability: baseField.waterReliability,
        drainage: baseField.drainage,
      },
      previewCrops,
    });
  } catch (err) {
    next(err);
  }
});

farmRouter.get("/fields/:fieldId/dashboard", requireAuth, async (req, res, next) => {
  try {
    const field = await col("fields").findOne({ _id: req.params.fieldId as any });
    if (!field || String(field.ownerId) !== req.user!.id) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." } });
      return;
    }
    const refreshWeather = req.query.refresh === "true" || req.query.refreshWeather === "true" || req.query.refreshWeather === "1";
    const snapshot = await buildFieldDashboardSnapshot(req.user!.id, field, { refreshWeather });
    res.setHeader("Cache-Control", "private, no-store");
    res.json(snapshot);
  } catch (err) {
    next(err);
  }
});

farmRouter.get("/dashboard/general", async (req, res, next) => {
  try {
    const villageCode = typeof req.query.villageCode === "string" ? req.query.villageCode : undefined;
    const summary = await buildGeneralDashboardSnapshot(villageCode);
    res.json(summary);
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
    const mapLookup = await fetchSoilProfile(lat, lon);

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

farmRouter.get("/weather", async (req, res, next) => {
  try {
    const hasLatLon = typeof req.query.lat === "string" || typeof req.query.lon === "string";
    if (hasLatLon) {
      const lat = Number(req.query.lat);
      const lon = Number(req.query.lon);
      if (!isValidCoordinatePair(lat, lon)) {
        res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Invalid latitude or longitude." } });
        return;
      }
      const resolved = resolveMaharashtraLocation(lat, lon);
      if (!resolved.valid) {
        res.status(422).json({ error: { code: "OUT_OF_PILOT_REGION", requestId: req.requestId, retryable: false, message: "Coordinates are outside the Maharashtra directory area." } });
        return;
      }
      const nearest = resolved.candidates[0];
      const areaLabel = nearest && nearest.distanceKm <= 100
        ? `${nearest.nameEn}, ${nearest.districtNameEn}`
        : `${lat.toFixed(2)}°N, ${lon.toFixed(2)}°E`;
      res.json(await fetchSevenDayWeather(lat, lon, areaLabel));
      return;
    }
    const villageCode = typeof req.query.villageCode === "string" ? req.query.villageCode : "548101";
    const village = getVillageByCode(villageCode);
    if (!village) {
      res.status(404).json({ error: { code: "INVALID_VILLAGE", requestId: req.requestId, retryable: false, message: "Unknown village code. Choose a location from the directory." } });
      return;
    }
    const forecast = await fetchSevenDayWeather(village.centroid.lat, village.centroid.lon, `${village.nameEn}, ${village.districtNameEn}`);
    res.json(forecast);
  } catch (err) {
    next(err);
  }
});

farmRouter.get("/markets/prices", async (req, res, next) => {
  try {
    const cropId = typeof req.query.cropId === "string" ? req.query.cropId : undefined;
    const market = typeof req.query.market === "string" ? req.query.market : undefined;
    const district = typeof req.query.district === "string" ? req.query.district : undefined;
    res.json(await fetchMandiPrices({ cropId, market, district }));
  } catch (err) {
    next(err);
  }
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
      if (!req.user) {
        res.status(401).json({ error: { code: "UNAUTHORIZED", requestId: req.requestId, retryable: false, message: "Sign in to compare crops for a saved field." } });
        return;
      }
      if (String(field.ownerId) !== req.user.id) {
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
