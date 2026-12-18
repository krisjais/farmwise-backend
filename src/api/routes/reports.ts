import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { col } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { findNearbySoilCentres, getVillageByCode, SOIL_SAMPLING_GUIDE } from "../../providers/index.js";
import {
  analyzeSoilReportWithAI,
  buildEmptyDraft,
  extractSoilReportWithVision,
  validateFileSignature,
  type SoilNutrientReading,
} from "../services/soilReport.js";
import { LocaleSchema } from "../../domain/index.js";

export const reportsRouter = Router();

reportsRouter.get("/soil-centres/public", (req, res) => {
  const villageCode = typeof req.query.villageCode === "string" ? req.query.villageCode.trim() : "548101";
  const locale = LocaleSchema.safeParse(req.query.locale).data ?? "en-IN";
  const village = getVillageByCode(villageCode);
  const point = village ? { type: "Point", coordinates: [village.centroid.lon, village.centroid.lat] } : null;
  const info = findNearbySoilCentres(point);
  res.json({
    ...info,
    locationBasis: village ? `Village centroid (${village.nameEn})` : "Unavailable",
    samplingGuide: SOIL_SAMPLING_GUIDE[locale],
  });
});

reportsRouter.get("/soil-centres", requireAuth, async (req, res, next) => {
  try {
    const fieldId = typeof req.query.fieldId === "string" ? req.query.fieldId.trim() : "";
    const locale = req.user!.locale ?? "en-IN";
    let fieldPoint: unknown = null;
    let fieldName: string | null = null;
    let hasSavedPin = false;
    let locationBasis = "Missing farmland pin";
    if (fieldId) {
      const field = await col("fields").findOne({ _id: fieldId as any, ownerId: req.user!.id });
      if (!field) {
        res.status(404).json({
          error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." },
        });
        return;
      }
      fieldPoint = field.privatePoint ?? null;
      fieldName = String(field.name ?? "");
      hasSavedPin = Boolean(field.privatePoint);
      const village = getVillageByCode(String(field.villageCode ?? ""));
      if (hasSavedPin) {
        locationBasis = "Saved farmland pin";
      } else if (village) {
        fieldPoint = { type: "Point", coordinates: [village.centroid.lon, village.centroid.lat] };
        locationBasis = `Village centroid (${village.nameEn})`;
      }
    }
    const info = findNearbySoilCentres(fieldPoint);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      ...info,
      hasSavedPin,
      fieldId: fieldId || null,
      fieldName,
      locationBasis,
      samplingGuide: SOIL_SAMPLING_GUIDE[locale],
    });
  } catch (err) {
    next(err);
  }
});

const ExtractReportSchema = z.object({
  fieldId: z.string().min(1),
  fileName: z.string().trim().min(1).max(160).optional(),
  mimeType: z.enum(["application/pdf", "image/jpeg", "image/jpg", "image/png"]).optional(),
  fileBase64: z.string().optional(),
  manualOnly: z.boolean().optional(),
});

const ConfirmReportSchema = z.object({
  labName: z.string().trim().max(120).nullable().optional(),
  shcNumber: z.string().trim().max(64).nullable().optional(),
  sampleId: z.string().trim().max(64).nullable().optional(),
  sampleCollectionDate: z.string().trim().max(20).nullable().optional(),
  testDate: z.string().trim().max(20).nullable().optional(),
  samplingDepthCm: z.tuple([z.number().min(0), z.number().positive()]).optional(),
  fertilizerGuidance: z.string().trim().max(600).nullable().optional(),
  readings: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      value: z.number().nullable(),
      unit: z.string().max(24),
      referenceRange: z.string().max(64).nullable().optional(),
      labClassification: z.enum(["within_range", "attention", "outside_range", "missing"]),
    })
  ),
});

reportsRouter.get("/reports", requireAuth, async (req, res, next) => {
  try {
    const fieldId = typeof req.query.fieldId === "string" ? req.query.fieldId : undefined;
    const query: Record<string, unknown> = { ownerId: req.user!.id };
    if (fieldId) query.fieldId = fieldId;

    const docs = await col("soilReports")
      .find(query, { projection: { fileBase64: 0 } })
      .sort({ testDate: -1, createdAt: -1 })
      .toArray();

    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      reports: docs.map((d) => ({
        id: String(d._id),
        ...d,
      })),
    });
  } catch (err) {
    next(err);
  }
});

reportsRouter.get("/reports/:id", requireAuth, async (req, res, next) => {
  try {
    const doc = await col("soilReports").findOne({ _id: req.params.id as any });
    if (!doc || String(doc.ownerId) !== req.user!.id) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Soil report not found." } });
      return;
    }
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ report: { id: String(doc._id), ...doc } });
  } catch (err) {
    next(err);
  }
});

reportsRouter.post("/reports/extract", requireAuth, async (req, res, next) => {
  try {
    const parsed = ExtractReportSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Invalid report upload payload." } });
      return;
    }

    const field = await col("fields").findOne({ _id: parsed.data.fieldId as any });
    if (!field || String(field.ownerId) !== req.user!.id) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." } });
      return;
    }

    let extracted;
    let storedMime: string | null = null;
    let storedPreview: string | null = null;

    if (parsed.data.fileBase64 && parsed.data.mimeType && !parsed.data.manualOnly) {
      const cleanB64 = parsed.data.fileBase64.replace(/^data:[^;]+;base64,/, "");
      const buf = Buffer.from(cleanB64, "base64");
      if (!validateFileSignature(buf, parsed.data.mimeType)) {
        res.status(422).json({
          error: {
            code: "INVALID_FILE",
            requestId: req.requestId,
            retryable: false,
            message: "File must be a valid JPEG, PNG, or PDF under 5 MB.",
          },
        });
        return;
      }
      storedMime = parsed.data.mimeType;
      storedPreview = parsed.data.mimeType.startsWith("image/") ? `data:${parsed.data.mimeType};base64,${cleanB64}` : null;
      try {
        extracted = await extractSoilReportWithVision({ fileBuffer: buf, mimeType: parsed.data.mimeType });
      } catch {
        extracted = buildEmptyDraft("OCR extraction failed for this file. Please review and enter the readings manually.");
      }
    } else {
      extracted = buildEmptyDraft();
    }

    const reportId = `rep_${crypto.randomBytes(6).toString("hex")}`;
    const now = new Date();
    const doc = {
      _id: reportId,
      ownerId: req.user!.id,
      fieldId: String(field._id),
      fileName: parsed.data.fileName ?? "Manual Soil Report",
      mimeType: storedMime,
      previewDataUrl: storedPreview,
      status: "draft" as const,
      ...extracted,
      aiAnalyses: [],
      createdAt: now,
      updatedAt: now,
    };

    await col("soilReports").insertOne(doc as any);
    res.status(201).json({ report: { id: reportId, ...doc } });
  } catch (err) {
    next(err);
  }
});

reportsRouter.post("/reports/:id/confirm", requireAuth, async (req, res, next) => {
  try {
    const existing = await col("soilReports").findOne({ _id: req.params.id as any });
    if (!existing || String(existing.ownerId) !== req.user!.id) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Soil report not found." } });
      return;
    }

    const parsed = ConfirmReportSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Invalid soil readings." } });
      return;
    }

    const now = new Date();
    const depth = parsed.data.samplingDepthCm ?? existing.samplingDepthCm ?? [0, 15];
    const testDate = parsed.data.testDate ?? existing.testDate ?? now.toISOString().slice(0, 10);
    const labName = parsed.data.labName ?? existing.labName ?? "Farmer Confirmed Soil Report";

    const updated = await col("soilReports").findOneAndUpdate(
      { _id: existing._id, ownerId: req.user!.id },
      {
        $set: {
          labName,
          shcNumber: parsed.data.shcNumber ?? existing.shcNumber ?? null,
          sampleId: parsed.data.sampleId ?? existing.sampleId ?? null,
          sampleCollectionDate: parsed.data.sampleCollectionDate ?? existing.sampleCollectionDate ?? null,
          testDate,
          samplingDepthCm: depth,
          fertilizerGuidance: parsed.data.fertilizerGuidance ?? existing.fertilizerGuidance ?? null,
          readings: parsed.data.readings,
          status: "confirmed",
          confirmedAt: now,
          updatedAt: now,
        },
      },
      { returnDocument: "after" }
    );

    // Sync confirmed readings into soilEvidence for THIS field only (never transfer to other fields!)
    const propertyMap: Record<string, string> = {
      ph: "ph_water",
      organicCarbon: "organic_carbon",
      nitrogen: "nitrogen",
      phosphorus: "phosphorus",
      potassium: "potassium",
    };

    const evidenceDocs: any[] = [];
    for (const r of parsed.data.readings as SoilNutrientReading[]) {
      const prop = propertyMap[r.key];
      if (prop && r.value !== null && Number.isFinite(r.value)) {
        evidenceDocs.push({
          _id: `se_${crypto.randomBytes(6).toString("hex")}`,
          fieldId: String(existing.fieldId),
          reportId: String(existing._id),
          property: prop,
          value: r.value,
          unit: r.unit,
          depthCm: depth,
          sourceKind: "field_report",
          sourceName: labName,
          observedAt: testDate,
          confirmedByFarmer: true,
          createdAt: now,
        });
      }
    }

    // Replace all evidence for this report, even when all readings were cleared.
    await col("soilEvidence").deleteMany({ reportId: String(existing._id) });
    if (evidenceDocs.length > 0) {
      await col("soilEvidence").insertMany(evidenceDocs);
    }

    res.json({ report: { id: String(updated!._id), ...updated } });
  } catch (err) {
    next(err);
  }
});

reportsRouter.post("/reports/:id/analyze", requireAuth, async (req, res, next) => {
  try {
    const report = await col("soilReports").findOne({ _id: req.params.id as any });
    if (!report || String(report.ownerId) !== req.user!.id) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Soil report not found." } });
      return;
    }

    const field = await col("fields").findOne({ _id: report.fieldId as any, ownerId: req.user!.id });
    if (!field) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Associated field not found." } });
      return;
    }

    const localeParsed = LocaleSchema.safeParse(req.body?.locale ?? req.user!.locale);
    const locale = localeParsed.success ? localeParsed.data : "en-IN";
    const village = getVillageByCode(String(field.villageCode));

    try {
      const analysis = await analyzeSoilReportWithAI({
        report,
        fieldContext: {
          fieldName: String(field.name),
          villageName: village?.nameEn ?? String(field.villageCode),
          talukaName: village?.talukaNameEn ?? "Taluka",
          districtName: village?.districtNameEn ?? "Chhatrapati Sambhajinagar",
          areaAcres: Number(field.areaAcres ?? 1),
          season: String(field.season ?? "kharif"),
          plannedCrop: field.plannedCrop ? String(field.plannedCrop) : null,
          waterReliability: String(field.waterReliability ?? "unknown"),
          drainage: String(field.drainage ?? "unknown"),
        },
        locale,
      });

      const entry = {
        id: `an_${crypto.randomBytes(4).toString("hex")}`,
        locale,
        ...analysis,
      };

      await col("soilReports").updateOne(
        { _id: report._id },
        { $push: { aiAnalyses: entry } as any, $set: { updatedAt: new Date() } }
      );

      res.json({ analysis: entry });
    } catch (err: any) {
      res.status(503).json({
        error: {
          code: err?.code ?? "AI_UNAVAILABLE",
          requestId: req.requestId,
          retryable: true,
          message:
            "FarmWise AI is currently unavailable (check GEMINI_API_KEY). Your confirmed report readings are safely saved below.",
        },
      });
    }
  } catch (err) {
    next(err);
  }
});

reportsRouter.delete("/reports/:id", requireAuth, async (req, res, next) => {
  try {
    const report = await col("soilReports").findOne({ _id: req.params.id as any });
    if (!report || String(report.ownerId) !== req.user!.id) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Soil report not found." } });
      return;
    }
    await col("soilEvidence").deleteMany({ reportId: String(report._id) });
    await col("soilReports").deleteOne({ _id: report._id });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
