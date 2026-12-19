import fs from "node:fs";
import path from "node:path";
import { connectDb, closeDb } from "./db.js";
import { hashPassword } from "./middleware/auth.js";
import type { CropRule } from "../domain/index.js";
import { PILOT_VILLAGES } from "../providers/index.js";

const mergeDemoData = process.argv.includes("--merge-demo");

function isKnownDemoRecord(collectionName: string, doc: Record<string, any>, existing: Record<string, any>): boolean {
  if (existing.isDemoData === true) return true;
  switch (collectionName) {
    case "users":
      return existing.isDemo === true && existing._id === doc._id;
    case "fields":
      return ["f_meera_1", "f_kiran_1"].includes(String(doc._id)) && existing._id === doc._id && ["u_meera", "u_kiran"].includes(String(existing.ownerId));
    case "soilEvidence":
      return String(doc._id).startsWith("se_meera_") && existing._id === doc._id && String(existing.fieldId) === "f_meera_1";
    case "cropRules":
      return existing._id === doc._id && String(existing.sourceAttribution).includes("Demo Rule") && existing.ruleKey === doc.ruleKey;
    case "plans":
      return ["plan_meera_rice", "plan_kiran_rice"].includes(String(doc._id)) && existing._id === doc._id && ["u_meera", "u_kiran"].includes(String(existing.ownerId));
    case "assets":
      return String(doc._id).startsWith("asset_") && existing._id === doc._id && ["u_suresh", "u_bidkin_owner"].includes(String(existing.ownerId));
    default:
      return false;
  }
}

for (const envPath of [path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "backend/.env")]) {
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envPath);
    break;
  }
}

async function writeSeedDocs(
  collectionName: string,
  docs: Record<string, any>[],
  options: { uniqueByRuleVersion?: boolean; insertOnly?: boolean } = {}
): Promise<void> {
  const collection = (await connectDb()).db.collection(collectionName);
  if (!mergeDemoData) {
    await collection.insertMany(docs);
    return;
  }

  if (!docs.length) return;
  const operations = [];
  for (const doc of docs) {
    const { _id, ...fields } = doc;
    const filter = options.uniqueByRuleVersion
      ? { ruleKey: doc.ruleKey, version: doc.version }
      : { _id };
    const existing = collectionName === "users"
      ? await collection.findOne({ $or: [{ _id }, { email: doc.email }, { contact: doc.contact }] })
      : await collection.findOne(filter);
    if (existing && collectionName === "villages") {
      continue;
    }
    if (existing && collectionName === "users") {
      const matchesDemoAccount = isKnownDemoRecord(collectionName, doc, existing);
      if (!matchesDemoAccount) {
        throw new Error(`Cannot merge demo account ${String(doc.email)}: a non-demo account already uses its ID or contact.`);
      }
    } else if (existing && !isKnownDemoRecord(collectionName, doc, existing)) {
      throw new Error(`Cannot merge demo ${collectionName} record ${String(_id)}: an existing non-demo record conflicts.`);
    }
    operations.push({
      updateOne: {
        filter,
        update: options.insertOnly
          ? { $setOnInsert: { _id, ...fields } }
          : { $set: fields, $setOnInsert: { _id } },
        upsert: true,
      },
    });
  }
  if (operations.length) await collection.bulkWrite(operations);
}

export async function seedDatabase(): Promise<void> {
  const { db } = await connectDb();

  // Clear demo collections cleanly
  const collections = [
    "users",
    "sessions",
    "villages",
    "fields",
    "soilEvidence",
    "cropRules",
    "plans",
    "planVersions",
    "assets",
    "quotes",
    "bookings",
    "slots",
    "disputes",
    "requests",
    "jobs",
    "audit",
  ];
  if (!mergeDemoData) {
    for (const name of collections) {
      await db.collection(name).deleteMany({});
    }
  }

  // 1. Seed Demo Users (isolated demo identities with password login support)
  const demoPasswordHash = hashPassword("FarmWise@123");
  const adminPasswordHash = hashPassword("Admin@123");
  const users = [
    {
      _id: "u_meera",
      name: "Meera Jadhav (Demo Farmer)",
      contact: "+919000000001",
      email: "meera@farmwise.in",
      passwordHash: demoPasswordHash,
      roles: ["farmer"],
      locale: "en-IN",
      isDemo: true,
      createdAt: new Date(),
    },
    {
      _id: "u_suresh",
      name: "Suresh Patil (Demo Owner)",
      contact: "+919000000002",
      email: "suresh@farmwise.in",
      passwordHash: demoPasswordHash,
      roles: ["farmer", "owner"],
      locale: "mr-IN",
      isDemo: true,
      createdAt: new Date(),
    },
    {
      _id: "u_kiran",
      name: "Kiran Shinde (Demo Competing Renter)",
      contact: "+919000000003",
      email: "kiran@farmwise.in",
      passwordHash: demoPasswordHash,
      roles: ["farmer"],
      locale: "hi-IN",
      isDemo: true,
      createdAt: new Date(),
    },
    {
      _id: "u_bidkin_owner",
      name: "Ramesh Pawar (Demo Owner — Bidkin)",
      contact: "+919000000006",
      email: "ramesh@farmwise.in",
      passwordHash: demoPasswordHash,
      roles: ["farmer", "owner"],
      locale: "mr-IN",
      isDemo: true,
      createdAt: new Date(),
    },
    {
      _id: "u_reviewer",
      name: "Dr. Kulkarni (Demo Local Reviewer)",
      contact: "+919000000004",
      email: "reviewer@farmwise.in",
      passwordHash: demoPasswordHash,
      roles: ["reviewer"],
      locale: "en-IN",
      isDemo: true,
      createdAt: new Date(),
    },
    {
      _id: "u_admin",
      name: "Anjali Deshmukh (Demo Admin)",
      contact: "+919000000005",
      email: "admin@farmwise.in",
      passwordHash: adminPasswordHash,
      roles: ["admin", "reviewer"],
      locale: "en-IN",
      isDemo: true,
      createdAt: new Date(),
    },
  ];
  const accountsForTarget = mergeDemoData && (process.env.APP_MODE ?? "demo") !== "demo"
    ? users.filter((user) => !user.roles.includes("admin") && !user.roles.includes("reviewer"))
    : users;
  await writeSeedDocs("users", accountsForTarget as any[]);

  // 2. Seed LGD Villages
  await writeSeedDocs("villages",
    PILOT_VILLAGES.map((v) => ({
      _id: v.villageCode,
      ...v,
      location: { type: "Point", coordinates: [v.centroid.lon, v.centroid.lat] },
    })) as any[],
    { insertOnly: mergeDemoData }
  );

  // 3. Seed Meera's 2-acre Field & Kiran's Field
  await writeSeedDocs("fields", [
    {
      _id: "f_meera_1",
      isDemoData: true,
      ownerId: "u_meera",
      name: "South Bund Plot (2 Acres)",
      villageCode: "548101",
      districtCode: "MH-AUR",
      areaAcres: 2,
      areaHectares: 0.8094,
      season: "kharif",
      waterSource: "Borewell + seasonal nala",
      waterReliability: "uncertain",
      drainage: "moderate",
      budgetPaise: 3000000,
      previousCrop: "Soybean",
      privatePoint: { type: "Point", coordinates: [75.30, 19.95], accuracyM: 25 },
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      _id: "f_kiran_1",
      isDemoData: true,
      ownerId: "u_kiran",
      name: "East Well Plot (3 Acres)",
      villageCode: "548201",
      districtCode: "MH-AUR",
      areaAcres: 3,
      areaHectares: 1.2141,
      season: "kharif",
      waterSource: "Open well",
      waterReliability: "reliable",
      drainage: "well_drained",
      budgetPaise: 4200000,
      previousCrop: "Cotton",
      privatePoint: { type: "Point", coordinates: [75.34, 19.88], accuracyM: 35 },
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ] as any[]);

  // 4. Seed Soil Evidence (distinct map estimate vs field report)
  await writeSeedDocs("soilEvidence", [
    {
      _id: "se_meera_map",
      isDemoData: true,
      fieldId: "f_meera_1",
      property: "ph_water",
      value: 7.0,
      unit: "pH",
      depthCm: [0, 5],
      sourceKind: "map_estimate",
      sourceName: "ISRIC SoilGrids 2.0 (250 m)",
      observedAt: "2026-12-09",
      resolutionM: 250,
      uncertainty: null,
      confirmedByFarmer: false,
    },
  ] as any[]);

  // 5. Seed Reviewed Crop Rules (Rice, Onion, Soybean for Kharif & Rabi)
  const rules: Array<CropRule & { _id: string; status: string; isDemoData?: boolean }> = [
    {
      _id: "rule_rice_kharif_v1",
      isDemoData: true,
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
      sourceAttribution: "ICAR / VNMKV Kharif Advisory (Demo Rule)",
      reviewedBy: "Dr. Kulkarni",
      validUntil: "2027-03-31",
      status: "approved",
      careGuidance: {
        fertilizerNote: "Match basal NPK application to your Soil Health Card report; avoid blanket urea doses.",
        pestReferral: "For stem borer or leaf folder symptoms, consult NPSS or Krishi Vigyan Kendra Chhatrapati Sambhajinagar.",
      },
    },
    {
      _id: "rule_onion_kharif_v1",
      isDemoData: true,
      ruleKey: "aurangabad_onion_kharif",
      version: "1.0.0",
      districtCode: "MH-AUR",
      cropId: "onion",
      cropName: { en: "Onion (Kharif Red)", hi: "प्याज (खरीफ)", mr: "कांदा (खरीप)" },
      season: "kharif",
      waterRequirement: "medium",
      allowedWaterReliability: ["reliable", "moderate"],
      disallowedWaterReliability: ["rainfed_only"],
      allowedDrainage: ["well_drained"],
      disallowedDrainage: ["poor", "waterlogging_prone"],
      phRange: { min: 6.0, max: 7.5 },
      requiresWaterKnown: true,
      requiresDrainageKnown: true,
      requiresSoilPh: true,
      sourceAttribution: "DOGR Rajgurunagar / District Kharif Guide (Demo Rule)",
      reviewedBy: "Dr. Kulkarni",
      validUntil: "2027-03-31",
      status: "approved",
      careGuidance: {
        fertilizerNote: "Split nitrogen applications and ensure sulphur availability based on soil test.",
        pestReferral: "For purple blotch or thrips, use NPSS advisory or visit your nearest taluka agri officer.",
      },
    },
    {
      _id: "rule_soybean_kharif_v1",
      isDemoData: true,
      ruleKey: "aurangabad_soybean_kharif",
      version: "1.0.0",
      districtCode: "MH-AUR",
      cropId: "soybean",
      cropName: { en: "Soybean (JS-335)", hi: "सोयाबीन", mr: "सोयाबीन" },
      season: "kharif",
      waterRequirement: "low",
      allowedWaterReliability: ["reliable", "moderate", "uncertain", "rainfed_only"],
      disallowedWaterReliability: [],
      allowedDrainage: ["well_drained", "moderate"],
      disallowedDrainage: ["waterlogging_prone"],
      phRange: { min: 6.0, max: 7.8 },
      requiresWaterKnown: true,
      requiresDrainageKnown: true,
      requiresSoilPh: true,
      sourceAttribution: "ICAR-IISR / Marathwada Kharif Package (Demo Rule)",
      reviewedBy: "Dr. Kulkarni",
      validUntil: "2027-03-31",
      status: "approved",
      careGuidance: {
        fertilizerNote: "Treat seed with Rhizobium + PSB culture; apply phosphorus per Soil Health Card.",
        pestReferral: "Monitor for girdle beetle and pod borer; follow NPSS threshold guidance.",
      },
    },
  ];
  await writeSeedDocs("cropRules", rules as any[], { uniqueByRuleVersion: true });

  // 6. Seed Meera's Saved Budget Plan (₹29,700 other + ₹500 pipe estimate = ₹30,200)
  await writeSeedDocs("plans", [
    {
      _id: "plan_meera_rice",
      isDemoData: true,
      ownerId: "u_meera",
      fieldId: "f_meera_1",
      cropId: "rice",
      name: "Meera Kharif Rice Plan (2 Acres)",
      areaAcres: 2,
      areaHectares: 0.8094,
      expectedSaleableQuintals: 20,
      expectedPricePerQuintalPaise: 200000,
      costLines: [
        { id: "seed", category: "seed", label: "Paddy seed & nursery", amountPaise: 420000, active: true },
        { id: "labour", category: "labour", label: "Transplanting & weeding labour", amountPaise: 1450000, active: true },
        { id: "inputs", category: "inputs", label: "Fertiliser & micronutrients", amountPaise: 680000, active: true },
        { id: "transport", category: "transport", label: "Mandi transport & bags", amountPaise: 420000, active: true },
        { id: "pipe_est", category: "equipment_estimate", equipmentCategory: "pipes", label: "Irrigation pipe hire (estimated)", amountPaise: 50000, active: true },
      ],
      version: 1,
      needsRefresh: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      _id: "plan_kiran_rice",
      isDemoData: true,
      ownerId: "u_kiran",
      fieldId: "f_kiran_1",
      cropId: "rice",
      name: "Kiran Kharif Plan (3 Acres)",
      areaAcres: 3,
      areaHectares: 1.2141,
      expectedSaleableQuintals: 28,
      expectedPricePerQuintalPaise: 200000,
      costLines: [
        { id: "seed", category: "seed", label: "Paddy seed", amountPaise: 600000, active: true },
        { id: "pipe_est", category: "equipment_estimate", equipmentCategory: "pipes", label: "Irrigation pipe hire (estimated)", amountPaise: 50000, active: true },
      ],
      version: 1,
      needsRefresh: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ] as any[]);

  // 7. Seed Equipment Assets & Local Benchmark Quotes
  const nowIso = new Date().toISOString();
  await writeSeedDocs("assets", [
    {
      _id: "asset_pipes_100m",
      isDemoData: true,
      ownerId: "u_suresh",
      ownerName: "Suresh Patil",
      title: "100m HDPE Irrigation Pipe Set (63 mm)",
      category: "pipes",
      specs: {
        lengthMetres: 100,
        diameterMm: 63,
        pressureRating: "4 kg/cm2",
        condition: "Good — tested couplers",
      },
      villageCode: "548101",
      villageName: "Phulambri, Chhatrapati Sambhajinagar",
      publicLocation: { type: "Point", coordinates: [75.32, 19.96] },
      photoUrl: "/images/equip-pipes.svg",
      transportPolicy: {
        modes: ["delivery_collection", "delivery_only", "self_pickup"],
        maxDeliveryRadiusKm: 15,
        deliveryBasePaise: 3000,
        deliveryPerKmPaise: 800,
        collectionBasePaise: 0,
        collectionPerKmPaise: 0,
        equipmentWeightKg: 35,
        equipmentSize: "100m coiled bundle",
        equipmentQuantity: 1,
        vehicle: "light_goods",
      },
      charges: {
        baseRatePaise: 25000, // ₹250/day
        chargeableUnits: 1,
        unitLabel: "day",
        deliveryPaise: 5000, // ₹50
        returnPaise: 0,
        fuelPaise: 0,
        operatorPaise: 0,
        mandatoryFeesPaise: 0,
        applicableTaxesPaise: 0,
        refundableDepositPaise: 50000, // ₹500 refundable deposit
        allCostsKnown: true,
      },
      comparableQuotes: [
        { id: "q_p_1", supplierName: "Phulambri Agro Hardware", isOwnerSelfQuote: false, totalPaise: 45000, observedAt: nowIso, verifiedByReviewer: true },
        { id: "q_p_2", supplierName: "Krishi Kendra Wadod", isOwnerSelfQuote: false, totalPaise: 50000, observedAt: nowIso, verifiedByReviewer: true },
        { id: "q_p_3", supplierName: "Shree Ganesh Pipes", isOwnerSelfQuote: false, totalPaise: 55000, observedAt: nowIso, verifiedByReviewer: true },
      ],
      moderationState: "published",
      termsVersion: 1,
      version: 1,
      createdAt: new Date(),
    },
    {
      _id: "asset_pump_5hp",
      isDemoData: true,
      ownerId: "u_suresh",
      ownerName: "Suresh Patil",
      title: "5 HP Portable Diesel Water Pump",
      category: "pump",
      specs: {
        horsepower: 5,
        suctionMm: 80,
        condition: "Serviced Nov 2026",
      },
      villageCode: "548102",
      villageName: "Wadod Bazar, Chhatrapati Sambhajinagar",
      publicLocation: { type: "Point", coordinates: [75.42, 20.08] },
      photoUrl: "/images/equip_pump.jpg",
      transportPolicy: {
        modes: ["delivery_collection", "delivery_only", "self_pickup"],
        maxDeliveryRadiusKm: 25,
        deliveryBasePaise: 6000,
        deliveryPerKmPaise: 1000,
        collectionBasePaise: 4000,
        collectionPerKmPaise: 600,
        equipmentWeightKg: 85,
        equipmentSize: "80 mm portable diesel frame",
        equipmentQuantity: 1,
        vehicle: "utility",
      },
      charges: {
        baseRatePaise: 45000, // ₹450/day
        chargeableUnits: 1,
        unitLabel: "day",
        deliveryPaise: 10000, // ₹100
        returnPaise: 0,
        fuelPaise: 0,
        operatorPaise: 0,
        mandatoryFeesPaise: 0,
        applicableTaxesPaise: 0,
        refundableDepositPaise: 100000,
        allCostsKnown: true,
      },
      comparableQuotes: [
        { id: "q_m_1", supplierName: "Wadod Machinery Hire", isOwnerSelfQuote: false, totalPaise: 70000, observedAt: nowIso, verifiedByReviewer: true },
        { id: "q_m_2", supplierName: "Patil Borewell Services", isOwnerSelfQuote: false, totalPaise: 75000, observedAt: nowIso, verifiedByReviewer: true },
        { id: "q_m_3", supplierName: "Aurangabad Pump Depot", isOwnerSelfQuote: false, totalPaise: 85000, observedAt: nowIso, verifiedByReviewer: true },
      ],
      moderationState: "published",
      termsVersion: 1,
      version: 1,
      createdAt: new Date(),
    },
    {
      _id: "asset_tractor_rotavator",
      isDemoData: true,
      ownerId: "u_suresh",
      ownerName: "Suresh Patil",
      title: "35 HP Tractor + 5ft Rotavator",
      category: "tractor",
      specs: {
        horsepower: 35,
        implement: "5 ft Rotavator",
        condition: "Good — operator included",
      },
      villageCode: "548401",
      villageName: "Lasur Station, Chhatrapati Sambhajinagar",
      publicLocation: { type: "Point", coordinates: [74.98, 19.93] },
      photoUrl: "/images/equip-tractor.svg",
      transportPolicy: {
        modes: ["delivery_collection", "delivery_only", "collection_only"],
        maxDeliveryRadiusKm: 45,
        deliveryBasePaise: 8000,
        deliveryPerKmPaise: 800,
        collectionBasePaise: 3000,
        collectionPerKmPaise: 500,
        equipmentWeightKg: 1850,
        equipmentSize: "35 HP Tractor + 5 ft Rotavator",
        equipmentQuantity: 1,
        vehicle: "heavy_carrier",
      },
      charges: {
        baseRatePaise: 110000,
        chargeableUnits: 1,
        unitLabel: "day",
        deliveryPaise: 15000,
        returnPaise: 0,
        fuelPaise: 25000,
        operatorPaise: 30000,
        mandatoryFeesPaise: 0,
        applicableTaxesPaise: 0,
        refundableDepositPaise: 0,
        allCostsKnown: true,
      },
      comparableQuotes: [
        { id: "q_t_1", supplierName: "Lasur Custom Hiring", isOwnerSelfQuote: false, totalPaise: 210000, observedAt: nowIso, verifiedByReviewer: true },
        { id: "q_t_2", supplierName: "Gangapur Agro Rentals", isOwnerSelfQuote: false, totalPaise: 220000, observedAt: nowIso, verifiedByReviewer: true },
        { id: "q_t_3", supplierName: "Marathwada Tractor Co.", isOwnerSelfQuote: false, totalPaise: 240000, observedAt: nowIso, verifiedByReviewer: true },
      ],
      moderationState: "published",
      termsVersion: 1,
      version: 1,
      createdAt: new Date(),
    },
    {
      _id: "asset_pipes_held",
      isDemoData: true,
      ownerId: "u_suresh",
      ownerName: "Suresh Patil",
      title: "100m Pipe Set (High Delivery Fee — Held)",
      category: "pipes",
      specs: {
        lengthMetres: 100,
        diameterMm: 63,
        condition: "Good",
      },
      villageCode: "548101",
      villageName: "Phulambri, Chhatrapati Sambhajinagar",
      publicLocation: { type: "Point", coordinates: [75.32, 19.96] },
      photoUrl: "/images/equip-pipes.svg",
      transportPolicy: {
        modes: ["delivery_collection", "delivery_only", "self_pickup"],
        maxDeliveryRadiusKm: 15,
        deliveryBasePaise: 3000,
        deliveryPerKmPaise: 800,
        collectionBasePaise: 0,
        collectionPerKmPaise: 0,
        equipmentWeightKg: 35,
        equipmentSize: "100m coiled bundle",
        equipmentQuantity: 1,
        vehicle: "light_goods",
      },
      charges: {
        baseRatePaise: 25000,
        chargeableUnits: 1,
        unitLabel: "day",
        deliveryPaise: 30000, // ₹250 + ₹300 = ₹550 > ₹500 median -> HELD!
        returnPaise: 0,
        fuelPaise: 0,
        operatorPaise: 0,
        mandatoryFeesPaise: 0,
        applicableTaxesPaise: 0,
        refundableDepositPaise: 50000,
        allCostsKnown: true,
      },
      comparableQuotes: [
        { id: "q_h_1", supplierName: "Phulambri Agro Hardware", isOwnerSelfQuote: false, totalPaise: 45000, observedAt: nowIso, verifiedByReviewer: true },
        { id: "q_h_2", supplierName: "Krishi Kendra Wadod", isOwnerSelfQuote: false, totalPaise: 50000, observedAt: nowIso, verifiedByReviewer: true },
        { id: "q_h_3", supplierName: "Shree Ganesh Pipes", isOwnerSelfQuote: false, totalPaise: 55000, observedAt: nowIso, verifiedByReviewer: true },
      ],
      moderationState: "held",
      termsVersion: 1,
      version: 1,
      createdAt: new Date(),
    },
    {
      _id: "asset_demo_bidkin_pump",
      isDemoData: true,
      isDemoListing: true,
      ownerId: "u_bidkin_owner",
      ownerName: "Ramesh Pawar",
      title: "5 HP Diesel Water Pump — Bidkin",
      category: "pump",
      specs: { horsepower: 5, fuel: "Diesel", condition: "Serviced and ready" },
      villageCode: "549458",
      villageName: "Bidkin, Chhatrapati Sambhajinagar",
      publicLocation: { type: "Point", coordinates: [75.3015, 19.706] },
      photoUrl: "/images/equip_pump.jpg",
      transportPolicy: {
        modes: ["delivery_collection", "delivery_only", "self_pickup"],
        maxDeliveryRadiusKm: 25,
        deliveryBasePaise: 2500,
        deliveryPerKmPaise: 700,
        collectionBasePaise: 2000,
        collectionPerKmPaise: 600,
        equipmentWeightKg: 75,
        equipmentSize: "5 HP portable pump",
        equipmentQuantity: 1,
        vehicle: "utility",
      },
      charges: {
        baseRatePaise: 35000,
        chargeableUnits: 1,
        unitLabel: "day",
        deliveryPaise: 0,
        returnPaise: 0,
        fuelPaise: 0,
        operatorPaise: 0,
        mandatoryFeesPaise: 0,
        applicableTaxesPaise: 0,
        refundableDepositPaise: 50000,
        allCostsKnown: true,
      },
      comparableQuotes: [
        { id: "q_bidkin_pump_1", supplierName: "Bidkin Pump Hire", isOwnerSelfQuote: false, totalPaise: 45000, observedAt: nowIso, verifiedByReviewer: true },
        { id: "q_bidkin_pump_2", supplierName: "Paithan Farm Services", isOwnerSelfQuote: false, totalPaise: 50000, observedAt: nowIso, verifiedByReviewer: true },
        { id: "q_bidkin_pump_3", supplierName: "Godavari Irrigation Works", isOwnerSelfQuote: false, totalPaise: 55000, observedAt: nowIso, verifiedByReviewer: true },
      ],
      moderationState: "published",
      termsVersion: 1,
      version: 1,
      createdAt: new Date(),
    },
    {
      _id: "asset_demo_bidkin_pipes",
      isDemoData: true,
      isDemoListing: true,
      ownerId: "u_bidkin_owner",
      ownerName: "Ramesh Pawar",
      title: "100m HDPE Irrigation Pipe Set — Bidkin",
      category: "pipes",
      specs: { lengthMetres: 100, diameterMm: 63, condition: "Good — checked couplers" },
      villageCode: "549458",
      villageName: "Bidkin, Chhatrapati Sambhajinagar",
      publicLocation: { type: "Point", coordinates: [75.307, 19.711] },
      photoUrl: "/images/equip-pipes.svg",
      transportPolicy: {
        modes: ["delivery_collection", "delivery_only", "self_pickup"],
        maxDeliveryRadiusKm: 15,
        deliveryBasePaise: 1500,
        deliveryPerKmPaise: 450,
        collectionBasePaise: 1000,
        collectionPerKmPaise: 350,
        equipmentWeightKg: 35,
        equipmentSize: "100m coiled bundle",
        equipmentQuantity: 1,
        vehicle: "light_goods",
      },
      charges: {
        baseRatePaise: 22000,
        chargeableUnits: 1,
        unitLabel: "day",
        deliveryPaise: 0,
        returnPaise: 0,
        fuelPaise: 0,
        operatorPaise: 0,
        mandatoryFeesPaise: 0,
        applicableTaxesPaise: 0,
        refundableDepositPaise: 30000,
        allCostsKnown: true,
      },
      comparableQuotes: [
        { id: "q_bidkin_pipe_1", supplierName: "Bidkin Pipe Centre", isOwnerSelfQuote: false, totalPaise: 30000, observedAt: nowIso, verifiedByReviewer: true },
        { id: "q_bidkin_pipe_2", supplierName: "Paithan Irrigation Supply", isOwnerSelfQuote: false, totalPaise: 35000, observedAt: nowIso, verifiedByReviewer: true },
        { id: "q_bidkin_pipe_3", supplierName: "Kisan Agro Depot", isOwnerSelfQuote: false, totalPaise: 40000, observedAt: nowIso, verifiedByReviewer: true },
      ],
      moderationState: "published",
      termsVersion: 1,
      version: 1,
      createdAt: new Date(),
    },
    {
      _id: "asset_demo_bidkin_tiller",
      isDemoData: true,
      isDemoListing: true,
      ownerId: "u_bidkin_owner",
      ownerName: "Ramesh Pawar",
      title: "7 HP Mini Power Tiller — Bidkin",
      category: "tractor",
      specs: { horsepower: 7, tillingWidthCm: 90, condition: "Good — recently serviced" },
      villageCode: "549458",
      villageName: "Bidkin, Chhatrapati Sambhajinagar",
      publicLocation: { type: "Point", coordinates: [75.321, 19.718] },
      photoUrl: "/images/equip-tractor.svg",
      transportPolicy: {
        modes: ["delivery_collection", "delivery_only", "self_pickup"],
        maxDeliveryRadiusKm: 20,
        deliveryBasePaise: 3000,
        deliveryPerKmPaise: 600,
        collectionBasePaise: 2000,
        collectionPerKmPaise: 500,
        equipmentWeightKg: 120,
        equipmentSize: "7 HP walk-behind tiller",
        equipmentQuantity: 1,
        vehicle: "utility",
      },
      charges: {
        baseRatePaise: 65000,
        chargeableUnits: 1,
        unitLabel: "day",
        deliveryPaise: 0,
        returnPaise: 0,
        fuelPaise: 0,
        operatorPaise: 0,
        mandatoryFeesPaise: 0,
        applicableTaxesPaise: 0,
        refundableDepositPaise: 100000,
        allCostsKnown: true,
      },
      comparableQuotes: [
        { id: "q_bidkin_tiller_1", supplierName: "Bidkin Custom Hiring", isOwnerSelfQuote: false, totalPaise: 85000, observedAt: nowIso, verifiedByReviewer: true },
        { id: "q_bidkin_tiller_2", supplierName: "Paithan Farm Tools", isOwnerSelfQuote: false, totalPaise: 95000, observedAt: nowIso, verifiedByReviewer: true },
        { id: "q_bidkin_tiller_3", supplierName: "Godavari Farm Services", isOwnerSelfQuote: false, totalPaise: 105000, observedAt: nowIso, verifiedByReviewer: true },
      ],
      moderationState: "published",
      termsVersion: 1,
      version: 1,
      createdAt: new Date(),
    },
  ] as any[]);

  console.log(mergeDemoData
    ? "FarmWise demo data merged without deleting existing records. Elevated demo accounts are omitted in live mode."
    : "FarmWise demo database seeded successfully.");
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("seed.ts")) {
  seedDatabase()
    .then(() => closeDb())
    .catch((err) => {
      console.error("Seed error:", err);
      process.exit(1);
    });
}
