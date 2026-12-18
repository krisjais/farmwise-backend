import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import multer from "multer";
import { col } from "../db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { getVillageByCode } from "../../providers/index.js";
import { CloudinaryConfigurationError, deleteEquipmentImage, uploadEquipmentImage } from "../services/cloudinary.js";

export const salesRouter = Router();
const categories = ["tractor", "pipes", "pump", "generator", "rotavator", "harvester", "sprayer", "plough", "cultivator", "seed_drill", "power_tiller", "trailer", "spare_parts", "other"] as const;
const listingInput = z.object({ title: z.string().trim().min(3).max(100), category: z.enum(categories), brand: z.string().trim().max(60).optional(), model: z.string().trim().max(60).optional(), year: z.number().int().min(1950).max(new Date().getFullYear()).optional(), condition: z.enum(["new", "like_new", "good", "fair", "needs_repair"]), usage: z.string().trim().max(60).optional(), description: z.string().trim().min(10).max(1500), pricePaise: z.number().int().positive().max(500_000_000), negotiable: z.boolean(), quantity: z.number().int().min(1).max(10000).default(1), specs: z.record(z.string(), z.union([z.string().max(120), z.number().finite().min(0)] )).default({}), villageCode: z.string().min(1).max(30), mediaIds: z.array(z.string().uuid()).max(8).default([]), transportModes: z.array(z.enum(["self_pickup", "seller_delivery"])).min(1).max(2), deliveryBasePaise: z.number().int().min(0).max(10_000_000).default(0), deliveryPerKmPaise: z.number().int().min(0).max(10_000_000).default(0) });
const saleError = (res: any, status: number, code: string, message: string) => res.status(status).json({ error: { code, message, retryable: status === 409 } });
const equipmentImageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
const imageSignatures = [
  (file: Buffer) => file.length >= 3 && file[0] === 0xff && file[1] === 0xd8 && file[2] === 0xff,
  (file: Buffer) => file.length >= 8 && file.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  (file: Buffer) => file.length >= 12 && file.toString("ascii", 0, 4) === "RIFF" && file.toString("ascii", 8, 12) === "WEBP",
];

salesRouter.post("/media/equipment", requireRole("owner", "farmer"), (req, res, next) => {
  equipmentImageUpload.single("file")(req, res, (error) => {
    if (error instanceof multer.MulterError) return saleError(res, error.code === "LIMIT_FILE_SIZE" ? 413 : 422, "IMAGE_UPLOAD", "Upload one equipment photo up to 8 MB.");
    if (error) return next(error);
    next();
  });
}, async (req, res, next) => {
  const file = req.file;
  if (!file || !imageSignatures.some((isValid) => isValid(file.buffer))) return saleError(res, 422, "IMAGE_FORMAT", "Choose a valid JPEG, PNG, or WebP image.");
  const mediaId = crypto.randomUUID();
  const ownerScope = crypto.createHash("sha256").update(req.user!.id).digest("hex").slice(0, 20);
  try {
    const uploaded = await uploadEquipmentImage(file.buffer, `${ownerScope}/${mediaId}`);
    try {
      await col<any>("pendingMedia").insertOne({ _id: mediaId, ownerId: req.user!.id, publicId: uploaded.publicId,
        secureUrl: uploaded.secureUrl, bytes: uploaded.bytes, format: uploaded.format,
        createdAt: new Date(), expiresAt: new Date(Date.now() + 24 * 60 * 60_000) });
    } catch (error) {
      await deleteEquipmentImage(uploaded.publicId).catch(() => {});
      throw error;
    }
    res.status(201).json({ media: { id: mediaId, url: uploaded.secureUrl, format: uploaded.format, bytes: uploaded.bytes } });
  } catch (error) {
    if (error instanceof CloudinaryConfigurationError) return saleError(res, 503, "MEDIA_UNAVAILABLE", "Equipment photo uploads are not configured yet.");
    next(error);
  }
});

salesRouter.delete("/media/equipment/:id", requireRole("owner", "farmer"), async (req, res, next) => {
  try {
    const media = await col<any>("pendingMedia").findOne({ _id: req.params.id, ownerId: req.user!.id, listingId: { $exists: false } });
    if (!media) return saleError(res, 404, "NOT_FOUND", "Unattached equipment photo not found.");
    const deleted = await deleteEquipmentImage(media.publicId);
    if (deleted.result !== "ok" && deleted.result !== "not found") return saleError(res, 502, "MEDIA_DELETE_FAILED", "Could not remove this equipment photo.");
    await col<any>("pendingMedia").deleteOne({ _id: media._id, ownerId: req.user!.id, listingId: { $exists: false } });
    res.sendStatus(204);
  } catch (error) {
    if (error instanceof CloudinaryConfigurationError) return saleError(res, 503, "MEDIA_UNAVAILABLE", "Equipment photo storage is not configured.");
    next(error);
  }
});

salesRouter.get("/sales", async (req, res, next) => {
  try {
    const radiusKm = Number(req.query.radiusKm ?? 10);
    const category = req.query.category === undefined ? undefined : z.enum(categories).safeParse(req.query.category);
    const maxPrice = req.query.maxPricePaise === undefined ? undefined : Number(req.query.maxPricePaise);
    if (![10, 15, 25, 50].includes(radiusKm) || (category && !category.success) || (maxPrice !== undefined && (!Number.isSafeInteger(maxPrice) || maxPrice < 0))) return saleError(res, 422, "VALIDATION_ERROR", "Check sale filters and search radius.");
    const fieldId = typeof req.query.fieldId === "string" ? req.query.fieldId : "";
    const field = fieldId && req.user ? await col("fields").findOne({ _id: fieldId as any, ownerId: req.user.id }) : null;
    if (fieldId && !field) return saleError(res, req.user ? 404 : 401, req.user ? "NOT_FOUND" : "UNAUTHENTICATED", "Choose a saved farm to search nearby.");
    const coordinates = field?.privatePoint?.coordinates ?? field?.coordinates;
    const query: Record<string, unknown> = { listingType: "sale", saleStatus: "published", moderationState: "published" };
    if (category?.success) query.category = category.data;
    if (maxPrice !== undefined) query["sale.pricePaise"] = { $lte: maxPrice };
    const assets = await col("assets").find(query).sort({ createdAt: -1 }).limit(100).toArray();
    const results = assets.map((asset) => {
      const point = asset.publicLocation?.coordinates;
      const distanceKm = Array.isArray(point) && Array.isArray(coordinates) ? Math.round(6371 * 2 * Math.asin(Math.sqrt(Math.min(1, Math.sin(((point[1] - coordinates[1]) * Math.PI / 180) / 2) ** 2 + Math.cos(coordinates[1] * Math.PI / 180) * Math.cos(point[1] * Math.PI / 180) * Math.sin(((point[0] - coordinates[0]) * Math.PI / 180) / 2) ** 2))) * 10) / 10 : null;
      if (distanceKm !== null && distanceKm > radiusKm) return null;
      return { id: String(asset._id), ownerId: asset.ownerId, title: asset.title, category: asset.category, specs: asset.specs, villageName: asset.villageName, photoUrl: asset.photoUrl, publicLocation: asset.publicLocation, distanceKm, ...asset.sale, sellerName: asset.ownerName };
    }).filter(Boolean).sort((a: any, b: any) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
    res.setHeader("Cache-Control", field ? "private, no-store" : "no-store");
    res.json({ listings: results, radiusKm, locationKind: coordinates ? "farm_pin" : "missing_farm_pin" });
  } catch (error) { next(error); }
});

salesRouter.post("/sales", requireRole("owner", "farmer"), async (req, res, next) => {
  try {
    const input = listingInput.safeParse(req.body);
    const village = input.success ? getVillageByCode(input.data.villageCode) : null;
    if (!input.success || !village) return saleError(res, 422, "VALIDATION_ERROR", "Complete the equipment details and choose its pickup village.");
    const data = input.data;
    const id = `sale_${crypto.randomBytes(8).toString("hex")}`;
    if (new Set(data.mediaIds).size !== data.mediaIds.length) return saleError(res, 422, "MEDIA_INVALID", "Each photo can only be attached once.");
    const media = data.mediaIds.length ? await col<any>("pendingMedia").find({
      _id: { $in: data.mediaIds }, ownerId: req.user!.id, listingId: { $exists: false }, expiresAt: { $gt: new Date() },
    }).toArray() : [];
    if (media.length !== data.mediaIds.length) return saleError(res, 422, "MEDIA_INVALID", "One or more photos are expired or do not belong to your account.");
    const photoUrls = media.map((item) => item.secureUrl as string);
    const doc = { _id: id, ownerId: req.user!.id, ownerName: req.user!.name, title: data.title, category: data.category, specs: data.specs, villageCode: village.villageCode, villageName: `${village.nameEn}, ${village.districtNameEn}`, publicLocation: { type: "Point", coordinates: [village.centroid.lon, village.centroid.lat] }, photoUrl: photoUrls[0] ?? "/images/equip-pipes.svg", listingType: "sale", saleStatus: "published", moderationState: "published", termsVersion: 1, sale: { brand: data.brand, model: data.model, year: data.year, condition: data.condition, usage: data.usage, description: data.description, pricePaise: data.pricePaise, negotiable: data.negotiable, quantity: data.quantity, photos: photoUrls, transportModes: data.transportModes, deliveryBasePaise: data.deliveryBasePaise, deliveryPerKmPaise: data.deliveryPerKmPaise }, createdAt: new Date() };
    if (data.mediaIds.length) {
      const claimed = await col<any>("pendingMedia").updateMany({ _id: { $in: data.mediaIds }, ownerId: req.user!.id, listingId: { $exists: false }, expiresAt: { $gt: new Date() } }, { $set: { listingId: id }, $unset: { expiresAt: "" } });
      if (claimed.matchedCount !== data.mediaIds.length) {
        await col<any>("pendingMedia").updateMany({ listingId: id }, { $unset: { listingId: "" }, $set: { expiresAt: new Date(Date.now() + 24 * 60 * 60_000) } });
        return saleError(res, 409, "MEDIA_ALREADY_USED", "A photo was just attached to another listing. Upload it again.");
      }
    }
    try { await col("assets").insertOne(doc as any); }
    catch (error) {
      if (data.mediaIds.length) await col<any>("pendingMedia").updateMany({ listingId: id }, { $unset: { listingId: "" }, $set: { expiresAt: new Date(Date.now() + 24 * 60 * 60_000) } });
      throw error;
    }
    res.status(201).json({ listing: { id, ...doc } });
  } catch (error) { next(error); }
});

salesRouter.get("/sales/mine", requireAuth, async (req, res, next) => {
  try {
    const listings = await col("assets").find({ ownerId: req.user!.id, listingType: "sale" }).sort({ createdAt: -1 }).limit(100).toArray();
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ listings: listings.map((listing) => ({ id: String(listing._id), ...listing })) });
  } catch (error) { next(error); }
});

salesRouter.patch("/sales/:id", requireRole("owner", "farmer"), async (req, res, next) => {
  try {
    const input = z.object({ action: z.enum(["update", "reserved", "sold", "pause", "publish", "archive"]), termsVersion: z.number().int().positive(), listing: listingInput.partial().optional() }).safeParse(req.body);
    if (!input.success) return saleError(res, 422, "VALIDATION_ERROR", "Check listing changes.");
    if (input.data.action === "update" && !listingInput.partial().safeParse(input.data.listing).success) return saleError(res, 422, "VALIDATION_ERROR", "Check listing details.");
    const statuses = { reserved: "reserved", sold: "sold", pause: "paused", publish: "published", archive: "archived", update: "published" } as const;
    const updates: Record<string, unknown> = { saleStatus: statuses[input.data.action], updatedAt: new Date() };
    const listing = input.data.listing;
    if (listing) {
      if (listing.title !== undefined) updates.title = listing.title;
      if (listing.category !== undefined) updates.category = listing.category;
      if (listing.specs !== undefined) updates.specs = listing.specs;
      if (listing.villageCode !== undefined) {
        const village = getVillageByCode(listing.villageCode);
        if (!village) return saleError(res, 422, "VALIDATION_ERROR", "Choose a supported pickup village.");
        updates.villageCode = village.villageCode;
        updates.villageName = `${village.nameEn}, ${village.districtNameEn}`;
        updates.publicLocation = { type: "Point", coordinates: [village.centroid.lon, village.centroid.lat] };
      }
      // Sale details live under the nested sale document used by GET /sales.
      for (const key of ["brand", "model", "year", "condition", "usage", "description", "pricePaise", "negotiable", "quantity", "transportModes", "deliveryBasePaise", "deliveryPerKmPaise"] as const) {
        if (listing[key] !== undefined) updates[`sale.${key}`] = listing[key];
      }
    }
    const filter = { _id: req.params.id as any, ownerId: req.user!.id, listingType: "sale", termsVersion: input.data.termsVersion };
    const updated = await col("assets").findOneAndUpdate(filter, { $set: updates, $inc: { termsVersion: 1 } }, { returnDocument: "after" });
    if (!updated) return saleError(res, 409, "LISTING_CHANGED", "Refresh the listing before editing it.");
    res.json({ id: String(updated._id), saleStatus: updated.saleStatus, termsVersion: updated.termsVersion });
  } catch (error) { next(error); }
});

salesRouter.post("/sales/:id/offers", requireAuth, async (req, res, next) => {
  try {
    const input = z.object({ amountPaise: z.number().int().positive().max(500_000_000), message: z.string().trim().max(500).optional() }).safeParse(req.body);
    if (!input.success) return saleError(res, 422, "VALIDATION_ERROR", "Enter a valid offer.");
    const asset = await col("assets").findOne({ _id: req.params.id as any, listingType: "sale", saleStatus: "published", moderationState: "published" });
    if (!asset) return saleError(res, 404, "NOT_FOUND", "This equipment is no longer available.");
    if (asset.ownerId === req.user!.id) return saleError(res, 422, "SELF_OFFER", "You cannot make an offer on your own listing.");
    const id = `offer_${crypto.randomBytes(8).toString("hex")}`;
    await col("saleOffers").insertOne({ _id: id, listingId: req.params.id as any, sellerId: asset.ownerId, buyerId: req.user!.id, amountPaise: input.data.amountPaise, message: input.data.message ?? "", status: "pending", createdAt: new Date() } as any);
    res.status(201).json({ id, status: "pending" });
  } catch (error) { next(error); }
});

salesRouter.get("/sales/:id/offers", requireAuth, async (req, res, next) => {
  try {
    const offers = await col("saleOffers").find({ listingId: req.params.id, $or: [{ buyerId: req.user!.id }, { sellerId: req.user!.id }] }).sort({ createdAt: -1 }).limit(100).toArray();
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ offers: offers.map(({ buyerId, sellerId, ...offer }) => ({ ...offer, role: sellerId === req.user!.id ? "seller" : "buyer" })) });
  } catch (error) { next(error); }
});

salesRouter.patch("/sales/:id/offers/:offerId", requireAuth, async (req, res, next) => {
  try {
    const input = z.object({ action: z.enum(["accept", "reject", "counter"]), amountPaise: z.number().int().positive().max(500_000_000).optional(), message: z.string().trim().max(500).optional() }).safeParse(req.body);
    if (!input.success || (input.data.action === "counter" && !input.data.amountPaise)) return saleError(res, 422, "VALIDATION_ERROR", "Enter a valid response.");
    const offer = await col("saleOffers").findOne({ _id: req.params.offerId as any, listingId: req.params.id as any, $or: [{ buyerId: req.user!.id }, { sellerId: req.user!.id }], status: "pending" });
    if (!offer) return saleError(res, 404, "NOT_FOUND", "Offer not found.");
    const isSeller = offer.sellerId === req.user!.id;
    if (input.data.action !== "counter" && !isSeller) return saleError(res, 403, "FORBIDDEN", "Only the seller can accept or reject this offer.");
    const status = input.data.action === "counter" ? "countered" : input.data.action === "accept" ? "accepted" : "rejected";
    await col("saleOffers").updateOne({ _id: offer._id, status: "pending" }, { $set: { status, ...(input.data.amountPaise ? { counterPaise: input.data.amountPaise } : {}), ...(input.data.message ? { response: input.data.message } : {}), updatedAt: new Date() } });
    res.json({ id: String(offer._id), status });
  } catch (error) { next(error); }
});

