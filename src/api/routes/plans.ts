import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import {
  CostLineSchema,
  CreatePlanSchema,
  generateFourScenarios,
  normalizeArea,
  type CostLine,
} from "../../domain/index.js";
import { col, getClient } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { rentalExpenseLine, unassignedRentalFilter } from "../services/rentals.js";

export const plansRouter = Router();

plansRouter.get("/plans", requireAuth, async (req, res, next) => {
  try {
    const fieldId = typeof req.query.fieldId === "string" ? req.query.fieldId.trim() : "";
    const filter: Record<string, unknown> = { ownerId: req.user!.id };
    if (fieldId) {
      filter.fieldId = fieldId;
    }
    const docs = await col("plans").find(filter).sort({ updatedAt: -1 }).toArray();
    const plans = docs.map((p) => {
      const scenarios = generateFourScenarios({
        areaAcres: Number(p.areaAcres),
        areaHectares: Number(p.areaHectares),
        expectedSaleableQuintals: Number(p.expectedSaleableQuintals),
        expectedPricePerQuintalPaise: Number(p.expectedPricePerQuintalPaise),
        costLines: p.costLines as CostLine[],
      });
      return {
        id: String(p._id),
        fieldId: p.fieldId,
        cropId: p.cropId,
        name: p.name,
        areaAcres: p.areaAcres,
        areaHectares: p.areaHectares,
        expectedSaleableQuintals: p.expectedSaleableQuintals,
        expectedPricePerQuintalPaise: p.expectedPricePerQuintalPaise,
        costLines: p.costLines,
        version: p.version,
        needsRefresh: Boolean(p.needsRefresh),
        lastRentalNotice: p.lastRentalNotice ?? null,
        scenarios,
      };
    });
    const unassigned = fieldId ? await col("bookings").find(unassignedRentalFilter(req.user!.id, fieldId)).toArray() : [];
    res.json({ plans, unassignedRentals: unassigned.map(rentalExpenseLine) });
  } catch (err) {
    next(err);
  }
});

plansRouter.post("/plans", requireAuth, async (req, res, next) => {
  try {
    const parsed = CreatePlanSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Invalid plan inputs." } });
      return;
    }
    const field = await col("fields").findOne({ _id: parsed.data.fieldId as any, ownerId: req.user!.id });
    if (!field) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Field not found." } });
      return;
    }

    const id = `plan_${crypto.randomBytes(6).toString("hex")}`;
    const { acres, hectares } = normalizeArea(Number(field.areaAcres), "acre");
    const doc = {
      _id: id,
      ownerId: req.user!.id,
      fieldId: parsed.data.fieldId,
      cropId: parsed.data.cropId,
      name: parsed.data.name,
      areaAcres: acres,
      areaHectares: hectares,
      expectedSaleableQuintals: parsed.data.expectedSaleableQuintals,
      expectedPricePerQuintalPaise: parsed.data.expectedPricePerQuintalPaise,
      costLines: parsed.data.costLines.filter((line) => line.category !== "equipment_rental" && !line.linkedBookingId),
      version: 1,
      needsRefresh: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const assignmentFilter = unassignedRentalFilter(req.user!.id, parsed.data.fieldId);
    if (await col("bookings").findOne(assignmentFilter, { projection: { _id: 1 } })) {
      doc.costLines = await getClient().withSession((session) => session.withTransaction(async () => {
        const rentals = await col("bookings").find(assignmentFilter, { session }).toArray();
        const costLines = [...doc.costLines, ...rentals.map(rentalExpenseLine)];
        await col("plans").insertOne({ ...doc, costLines } as any, { session });
        if (rentals.length) {
          await col("bookings").updateMany(
            { ...assignmentFilter, _id: { $in: rentals.map((rental) => rental._id) } },
            { $set: { planId: id }, $inc: { version: 1 } },
            { session },
          );
        }
        return costLines;
      }));
    } else {
      await col("plans").insertOne(doc as any);
    }

    const scenarios = generateFourScenarios({
      areaAcres: acres,
      areaHectares: hectares,
      expectedSaleableQuintals: doc.expectedSaleableQuintals,
      expectedPricePerQuintalPaise: doc.expectedPricePerQuintalPaise,
      costLines: doc.costLines,
    });

    res.status(201).json({ plan: { id, ...doc, scenarios } });
  } catch (err) {
    next(err);
  }
});

plansRouter.post("/plans/:id/scenarios", requireAuth, async (req, res, next) => {
  try {
    const existing = await col("plans").findOne({ _id: req.params.id as any, ownerId: req.user!.id });
    if (!existing) {
      res.status(404).json({ error: { code: "NOT_FOUND", requestId: req.requestId, retryable: false, message: "Plan not found." } });
      return;
    }
    const parsed = z.object({
      expectedSaleableQuintals: z.number().min(0).optional(),
      expectedPricePerQuintalPaise: z.number().int().min(0).optional(),
      costLines: z.array(CostLineSchema).optional(),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: { code: "VALIDATION_ERROR", requestId: req.requestId, retryable: false, message: "Invalid plan scenario inputs." } });
      return;
    }
    const expectedSaleableQuintals = parsed.data.expectedSaleableQuintals ?? Number(existing.expectedSaleableQuintals);
    const expectedPricePerQuintalPaise = parsed.data.expectedPricePerQuintalPaise ?? Number(existing.expectedPricePerQuintalPaise);
    const current = existing.costLines as CostLine[];
    const confirmed = current.filter((line) => line.category === "equipment_rental" && line.linkedBookingId);
    const replaced = new Set(confirmed.map((line) => line.replacesLineId).filter(Boolean));
    const supplied = (parsed.data.costLines ?? current) as CostLine[];
    const costLines = [
      ...supplied.filter((line) => line.category !== "equipment_rental" && !line.linkedBookingId)
        .map((line) => replaced.has(line.id) ? { ...line, active: false } : line),
      ...confirmed,
    ];

    // Save immutable snapshot of previous version
    await col("planVersions").insertOne({
      planId: String(existing._id),
      version: existing.version,
      expectedSaleableQuintals: existing.expectedSaleableQuintals,
      expectedPricePerQuintalPaise: existing.expectedPricePerQuintalPaise,
      costLines: existing.costLines,
      savedAt: new Date(),
    });

    const updated = await col("plans").findOneAndUpdate(
      { _id: existing._id, ownerId: req.user!.id, version: existing.version },
      {
        $set: {
          expectedSaleableQuintals,
          expectedPricePerQuintalPaise,
          costLines,
          needsRefresh: false,
          updatedAt: new Date(),
        },
        $inc: { version: 1 },
      },
      { returnDocument: "after" }
    );
    if (!updated) {
      res.status(409).json({ error: { code: "PLAN_CHANGED", requestId: req.requestId, retryable: true, message: "Reload the budget. A rental or another update changed this plan." } });
      return;
    }

    const scenarios = generateFourScenarios({
      areaAcres: Number(updated!.areaAcres),
      areaHectares: Number(updated!.areaHectares),
      expectedSaleableQuintals,
      expectedPricePerQuintalPaise,
      costLines,
    });

    res.json({ plan: { id: String(updated!._id), ...updated, scenarios } });
  } catch (err) {
    next(err);
  }
});
