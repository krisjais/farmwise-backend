import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  acresToHectares,
  applyConfirmedRentalToCostLines,
  calculateBudget,
  computeMedianPaise,
  createProvenance,
  enumerateLocalDates,
  evaluateCropForField,
  evaluateRentalEligibility,
  formatINR,
  generateFourScenarios,
  generateThreeScenarios,
  hectaresToAcres,
  isValidMaharashtraCoord,
  normalizeArea,
  paiseToRupees,
  revertCancelledRentalInCostLines,
  rupeesToPaise,
  type BenchmarkQuote,
  type CostLine,
  type CropRule,
  type FieldProfileInput,
  type RentalChargeBreakdown,
  type SoilEvidenceItem,
  BookingActionSchema,
  BookingStateSchema,
  CompareCropsSchema,
  CostLineSchema,
  CreateBookingSchema,
  CreateFieldSchema,
  CreatePlanSchema,
  CreateSoilTestSchema,
  LocaleSchema,
  PaymentAckSchema,
  ResolveLocationSchema,
  RoleSchema,
  UpdateFieldSchema,
} from "../index.js";
import {
  DEFAULT_RENTAL_RADIUS_KM,
  indianLocalDate,
  priceTransport,
  readCoordinates,
  straightLineKm,
  type TransportPolicy,
  TransportPolicySchema,
} from "../transport.js";

describe("Units and currency edge cases", () => {
  it("round-trips acres and hectares and normalizes both input units", () => {
    assert.equal(acresToHectares(0.8094), 0.3276);
    assert.equal(hectaresToAcres(0.8094), 2.0001);
    assert.equal(hectaresToAcres(1), 2.4711);
    assert.deepEqual(normalizeArea(2, "acre"), { acres: 2, hectares: 0.8094 });
    assert.deepEqual(normalizeArea(0.8094, "ha"), { acres: 2.0001, hectares: 0.8094 });
  });

  it("rejects non-positive or non-finite areas and non-finite rupee values", () => {
    assert.throws(() => acresToHectares(0), /Area in acres must be positive/);
    assert.throws(() => acresToHectares(Number.NaN), /Area in acres must be positive/);
    assert.throws(() => hectaresToAcres(-1), /Area in hectares must be positive/);
    assert.throws(() => normalizeArea(0, "acre"), /Field area must be greater than zero/);
    assert.throws(() => normalizeArea(-1, "ha"), /Field area must be greater than zero/);
    assert.throws(() => rupeesToPaise(Number.POSITIVE_INFINITY), /Amount must be finite/);
  });

  it("converts rupees to paise and back", () => {
    assert.equal(rupeesToPaise(1234.565), 123457);
    assert.equal(paiseToRupees(123457), 1234.57);
    assert.equal(paiseToRupees(0), 0);
  });

  it("formats positive, negative and paise amounts with Indian grouping", () => {
    assert.equal(formatINR(123456789), "₹12,34,567.89");
    assert.equal(formatINR(100050), "₹1,000.50");
    assert.equal(formatINR(-50), "-₹0.50");
    assert.equal(formatINR(123456), "₹1,234.56", undefined);
    assert.equal(formatINR(123456, { showDecimals: true }), "₹1,234.56");
    assert.equal(formatINR(123400, { showDecimals: false }), "₹1,234");
  });

  it("rejects invalid date ranges and validates Maharashtra bounds", () => {
    assert.throws(() => enumerateLocalDates("2026-12-15", "2026-12-15"), /Invalid half-open date range/);
    assert.throws(() => enumerateLocalDates("2026-12-16", "2026-12-15"), /Invalid half-open date range/);
    assert.throws(() => enumerateLocalDates("not-a-date", "2026-12-15"), /Invalid half-open date range/);
    assert.equal(isValidMaharashtraCoord(19.95, 75.3), true);
    assert.equal(isValidMaharashtraCoord(15.5, 72.5), true);
    assert.equal(isValidMaharashtraCoord(22.2, 81.0), true);
    assert.equal(isValidMaharashtraCoord(15.4, 75.3), false);
    assert.equal(isValidMaharashtraCoord(75.3, 19.95), false);
    assert.equal(isValidMaharashtraCoord(Number.NaN, 75.3), false);
  });
});

describe("Budget edge cases and scenario generation", () => {
  const baseLines: CostLine[] = [
    { id: "seed", category: "seed", label: "Seed", amountPaise: 100000, active: true },
    { id: "off", category: "other", label: "Inactive", amountPaise: 50000, active: false },
    { id: "rent", category: "equipment_rental", label: "Rental", amountPaise: 30000, active: true },
    { id: "actual", category: "other", label: "Paid labour", amountPaise: 20000, active: true, isActual: true },
  ];

  it("computes totals, actual/projected split, ROI and break-even values", () => {
    const res = calculateBudget({
      areaAcres: 2,
      areaHectares: 0.8094,
      expectedSaleableQuintals: 10,
      expectedPricePerQuintalPaise: 200000,
      costLines: baseLines,
    });
    assert.equal(res.saleableKg, 1000);
    assert.equal(res.revenuePaise, 2000000);
    assert.equal(res.totalCostPaise, 150000);
    assert.equal(res.actualCostPaise, 50000);
    assert.equal(res.projectedCostPaise, 100000);
    assert.equal(res.netPaise, 1850000);
    assert.equal(res.netPerAcrePaise, 925000);
    assert.equal(res.roiPct, 1233.3);
    assert.equal(res.breakEvenQuintals, 0.75);
    assert.equal(res.breakEvenPerQuintalPaise, 15000);
    assert.equal(res.activeCostLinesCount, 3);
    assert.equal(res.omittedCostLinesCount, 1);
    assert.equal(res.isLoss, false);
    assert.match(res.breakEvenMessage, /₹1,500 total cost/);
  });

  it("handles zero costs, zero price and zero harvest", () => {
    const zeroCost = calculateBudget({
      areaAcres: 1,
      areaHectares: 0.4047,
      expectedSaleableQuintals: 0,
      expectedPricePerQuintalPaise: 0,
      costLines: [],
    });
    assert.equal(zeroCost.totalCostPaise, 0);
    assert.equal(zeroCost.roiPct, null);
    assert.equal(zeroCost.breakEvenQuintals, 0);
    assert.equal(zeroCost.breakEvenPerQuintalPaise, 0);
    assert.equal(zeroCost.breakEvenMessage, "Zero harvest and zero cost.");
    assert.equal(zeroCost.isLoss, false);

    const positiveCostZeroHarvest = calculateBudget({
      areaAcres: 1,
      areaHectares: 0.4047,
      expectedSaleableQuintals: 0,
      expectedPricePerQuintalPaise: 0,
      costLines: [{ id: "seed", category: "seed", label: "Seed", amountPaise: 1000, active: true }],
    });
    assert.equal(positiveCostZeroHarvest.breakEvenQuintals, null);
    assert.equal(positiveCostZeroHarvest.breakEvenPerQuintalPaise, null);
    assert.equal(positiveCostZeroHarvest.isLoss, true);
    assert.match(positiveCostZeroHarvest.breakEvenMessage, /zero/);

    const zeroPricePositiveCost = calculateBudget({
      areaAcres: 1,
      areaHectares: 0.4047,
      expectedSaleableQuintals: 5,
      expectedPricePerQuintalPaise: 0,
      costLines: [{ id: "seed", category: "seed", label: "Seed", amountPaise: 1000, active: true }],
    });
    assert.equal(zeroPricePositiveCost.breakEvenQuintals, null);
  });

  it("rejects invalid budget inputs", () => {
    const valid = {
      areaAcres: 2,
      areaHectares: 0.8094,
      expectedSaleableQuintals: 10,
      expectedPricePerQuintalPaise: 200000,
      costLines: [],
    };
    assert.throws(() => calculateBudget({ ...valid, areaAcres: 0 }), /Area must be positive/);
    assert.throws(() => calculateBudget({ ...valid, expectedSaleableQuintals: -1 }), /cannot be negative/);
    assert.throws(() => calculateBudget({ ...valid, expectedPricePerQuintalPaise: -1 }), /cannot be negative/);
    assert.throws(
      () => calculateBudget({ ...valid, costLines: [{ id: "x", category: "other", label: "Bad", amountPaise: -1, active: true }] }),
      /cannot be negative/
    );
  });

  it("generates three conservative/expected/optimistic scenarios", () => {
    const three = generateThreeScenarios({
      areaAcres: 2,
      areaHectares: 0.8094,
      expectedSaleableQuintals: 10,
      expectedPricePerQuintalPaise: 200000,
      costLines: [{ id: "seed", category: "seed", label: "Seed", amountPaise: 100000, active: true }],
    });
    assert.equal(three.conservative.revenuePaise, 1360000);
    assert.equal(three.conservative.netPaise, 1260000);
    assert.equal(three.expected.netPaise, 1900000);
    assert.equal(three.optimistic.revenuePaise, 2530000);
    assert.equal(three.optimistic.netPaise, 2430000);
    assert.match(three.disclaimer, /not a guaranteed outcome/);
  });

  it("generates four scenarios and applies/reverts rentals idempotently", () => {
    const four = generateFourScenarios({
      areaAcres: 2,
      areaHectares: 0.8094,
      expectedSaleableQuintals: 20,
      expectedPricePerQuintalPaise: 200000,
      costLines: [{ id: "seed", category: "seed", label: "Seed", amountPaise: 100000, active: true }],
    });
    assert.equal(four.priceDrop20.revenuePaise, 3200000);
    assert.equal(four.yieldDrop20.revenuePaise, 3200000);
    assert.equal(four.bothDrop20.revenuePaise, 2560000);

    const noReplace = applyConfirmedRentalToCostLines(
      [{ id: "seed", category: "seed", label: "Seed", amountPaise: 100000, active: true }],
      { bookingId: "b1", label: "Pump", rentalTotalPaise: 20000 }
    );
    assert.equal(noReplace.previousEstimatePaise, 0);
    assert.equal(noReplace.savedPaise, 0);
    assert.equal(noReplace.updatedLines.length, 2);
    assert.equal(noReplace.updatedLines[1].linkedBookingId, "b1");

    const inactiveReplace = applyConfirmedRentalToCostLines(
      [{ id: "est", category: "equipment_estimate", label: "Est", amountPaise: 50000, active: false }],
      { bookingId: "b2", label: "Pump", rentalTotalPaise: 30000, replaceLineId: "est" }
    );
    assert.equal(inactiveReplace.savedPaise, 0);
    assert.equal(inactiveReplace.previousEstimatePaise, 0);
    assert.equal(inactiveReplace.updatedLines.find((l) => l.id === "est")?.active, false);

    const unchanged = revertCancelledRentalInCostLines(noReplace.updatedLines, "missing");
    assert.equal(unchanged.length, 2);
  });
});

describe("Crop suitability decision rules", () => {
  const rule: CropRule = {
    ruleKey: "aurangabad_rice_kharif",
    version: "1.0.0",
    districtCode: "MH-AUR",
    cropId: "rice",
    cropName: { en: "Rice (Paddy)", hi: "धान", mr: "भात" },
    season: "kharif",
    waterRequirement: "high",
    allowedWaterReliability: ["reliable"],
    disallowedWaterReliability: ["rainfed_only"],
    allowedDrainage: ["moderate", "well_drained"],
    disallowedDrainage: ["waterlogging_prone"],
    phRange: { min: 5.5, max: 7.5 },
    requiresWaterKnown: true,
    requiresDrainageKnown: true,
    requiresSoilPh: true,
    sourceAttribution: "ICAR / VNMKV Kharif Guide",
    reviewedBy: "Dr. Kulkarni",
    validUntil: "2027-03-31",
    careGuidance: { fertilizerNote: "Use Soil Health Card NPK.", pestReferral: "Consult KVK." },
  };
  const baseField: FieldProfileInput = {
    id: "f1",
    districtCode: "MH-AUR",
    season: "kharif",
    waterSource: "Borewell",
    waterReliability: "reliable",
    drainage: "moderate",
    areaAcres: 2,
    areaHectares: 0.8094,
  };
  const labPh = (value: number): SoilEvidenceItem => ({
    id: "ph",
    property: "ph_water",
    value,
    unit: "pH",
    depthCm: [0, 15],
    sourceKind: "field_report",
    sourceName: "KVK Lab",
    observedAt: "2026-12-01",
    confirmedByFarmer: true,
  });
  const mapPh = (value: number): SoilEvidenceItem => ({
    id: "ph_map",
    property: "ph_water",
    value,
    unit: "pH",
    depthCm: [0, 5],
    sourceKind: "map_estimate",
    sourceName: "ISRIC SoilGrids",
    observedAt: "2026-12-01",
    confirmedByFarmer: false,
  });

  it("returns OUT_OF_SCOPE when no rule matches district, crop and season", () => {
    const wrongSeason = evaluateCropForField({ ...baseField, season: "rabi" }, [labPh(6.8)], [rule], "rice");
    assert.equal(wrongSeason.status, "OUT_OF_SCOPE");
    assert.equal(wrongSeason.ruleKey, null);
    assert.equal(wrongSeason.suitabilityLabel, "Insufficient data");
    assert.equal(wrongSeason.reasons[0].code, "NO_APPROVED_RULE");
    assert.deepEqual(wrongSeason.cropName.en, "Rice (Paddy)");

    const unknownCrop = evaluateCropForField(baseField, [labPh(6.8)], [rule], "maize");
    assert.equal(unknownCrop.status, "OUT_OF_SCOPE");
    assert.deepEqual(unknownCrop.cropName, { en: "maize", hi: "maize", mr: "maize" });
  });

  it("returns SUITABLE with high confidence for a confirmed lab pH in range", () => {
    const res = evaluateCropForField(baseField, [labPh(6.8)], [rule], "rice");
    assert.equal(res.status, "SUITABLE");
    assert.equal(res.suitabilityLabel, "Highly suitable");
    assert.equal(res.dataConfidence, "high");
    assert.ok(res.reasons.some((r) => r.code === "WATER_OK"));
    assert.ok(res.reasons.some((r) => r.code === "DRAINAGE_OK"));
    assert.ok(res.reasons.some((r) => r.code === "PH_CONFIRMED_OK"));
    assert.equal(res.sowingWindow, "June–July");
    assert.equal(res.durationDays, "120–135 days");
    assert.equal(res.recommendedVariety, "Indrayani / Phule Samruddhi");
    assert.match(res.sourceAttribution ?? "", /reviewed by Dr\. Kulkarni/);
    assert.equal(res.careGuidance?.pestReferral, "Consult KVK.");
  });

  it("prefers a confirmed lab pH over a map estimate and flags a mapped conflict as NEEDS_INFO", () => {
    const both = evaluateCropForField(baseField, [mapPh(8.2), labPh(7.0)], [rule], "rice");
    assert.equal(both.status, "SUITABLE");
    assert.equal(both.evidenceSummary.soilPh?.sourceKind, "field_report");

    const mapOnlyInRange = evaluateCropForField(baseField, [mapPh(7.0)], [rule], "rice");
    assert.equal(mapOnlyInRange.status, "CONDITIONAL");
    assert.equal(mapOnlyInRange.suitabilityLabel, "Conditionally suitable");
    assert.equal(mapOnlyInRange.dataConfidence, "medium");
    assert.ok(mapOnlyInRange.reasons.some((r) => r.code === "PH_ESTIMATE_OK"));

    const mapConflict = evaluateCropForField(baseField, [mapPh(8.2)], [rule], "rice");
    assert.equal(mapConflict.status, "NEEDS_INFO");
    assert.ok(mapConflict.missingInputs.includes("soil_ph_confirmation"));
    assert.ok(mapConflict.reasons.some((r) => r.code === "PH_MAP_CONFLICT"));
    assert.ok(mapConflict.nextQuestions.some((q) => /Soil Health Card/.test(q)));
  });

  it("returns NEEDS_INFO for missing water, drainage or pH", () => {
    const noWater = evaluateCropForField({ ...baseField, waterReliability: "unknown" }, [labPh(6.8)], [rule], "rice");
    assert.equal(noWater.status, "NEEDS_INFO");
    assert.ok(noWater.missingInputs.includes("water_reliability"));
    assert.ok(noWater.reasons.some((r) => r.code === "WATER_UNKNOWN"));

    const noDrainage = evaluateCropForField({ ...baseField, drainage: "unknown" }, [labPh(6.8)], [rule], "rice");
    assert.equal(noDrainage.status, "NEEDS_INFO");
    assert.ok(noDrainage.missingInputs.includes("drainage"));
    assert.ok(noDrainage.reasons.some((r) => r.code === "DRAINAGE_UNKNOWN"));

    const noPh = evaluateCropForField(baseField, [], [rule], "rice");
    assert.equal(noPh.status, "NEEDS_INFO");
    assert.ok(noPh.missingInputs.includes("soil_ph"));
    assert.ok(noPh.reasons.some((r) => r.code === "PH_MISSING"));
    assert.equal(noPh.dataConfidence, "low");
  });

  it("returns CONDITIONAL and UNSUITABLE for caution and blocker conditions", () => {
    const moderateWater = evaluateCropForField({ ...baseField, waterReliability: "moderate" }, [labPh(6.8)], [rule], "rice");
    assert.equal(moderateWater.status, "CONDITIONAL");
    assert.ok(moderateWater.reasons.some((r) => r.code === "WATER_CAUTION"));
    assert.equal(moderateWater.limitingFactor, "Moderate water availability");

    const rainfed = evaluateCropForField({ ...baseField, waterReliability: "rainfed_only" }, [labPh(6.8)], [rule], "rice");
    assert.equal(rainfed.status, "UNSUITABLE_UNDER_CURRENT_PLAN");
    assert.equal(rainfed.suitabilityLabel, "Unsuitable");
    assert.ok(rainfed.reasons.some((r) => r.code === "WATER_INSUFFICIENT"));

    const waterlogged = evaluateCropForField({ ...baseField, drainage: "waterlogging_prone" }, [labPh(6.8)], [rule], "rice");
    assert.equal(waterlogged.status, "UNSUITABLE_UNDER_CURRENT_PLAN");
    assert.ok(waterlogged.reasons.some((r) => r.code === "DRAINAGE_UNSUITABLE"));

    const labOutOfRange = evaluateCropForField(baseField, [labPh(8.4)], [rule], "rice");
    assert.equal(labOutOfRange.status, "UNSUITABLE_UNDER_CURRENT_PLAN");
    assert.ok(labOutOfRange.reasons.some((r) => r.code === "PH_OUT_OF_RANGE"));
  });

  it("uses caution for unlisted but not disallowed drainage", () => {
    const res = evaluateCropForField(
      { ...baseField, drainage: "poor" },
      [labPh(6.8)],
      [{ ...rule, allowedDrainage: ["well_drained"], disallowedDrainage: ["waterlogging_prone"] }],
      "rice"
    );
    assert.equal(res.status, "CONDITIONAL");
    assert.ok(res.reasons.some((r) => r.code === "DRAINAGE_CAUTION"));
  });
});

describe("Rental benchmark and pricing edge cases", () => {
  const baseCharges: RentalChargeBreakdown = {
    baseRatePaise: 25000,
    chargeableUnits: 1,
    deliveryPaise: 5000,
    returnPaise: 0,
    fuelPaise: 0,
    operatorPaise: 0,
    mandatoryFeesPaise: 0,
    applicableTaxesPaise: 0,
    refundableDepositPaise: 50000,
    allCostsKnown: true,
  };
  const now = new Date("2026-12-10T10:00:00Z");
  const quote = (id: string, totalPaise: number, overrides: Partial<BenchmarkQuote> = {}): BenchmarkQuote => ({
    id,
    supplierName: id,
    isOwnerSelfQuote: false,
    totalPaise,
    observedAt: "2026-12-01T10:00:00Z",
    verifiedByReviewer: true,
    ...overrides,
  });

  it("computes medians for empty, odd and even arrays", () => {
    assert.equal(computeMedianPaise([]), null);
    assert.equal(computeMedianPaise([3]), 3);
    assert.equal(computeMedianPaise([5, 1, 3]), 3);
    assert.equal(computeMedianPaise([10, 20]), 15);
    assert.equal(computeMedianPaise([10, 21]), 16);
  });

  it("requires all costs known and rejects invalid reports", () => {
    const quotes = [quote("a", 45000), quote("b", 50000), quote("c", 55000)];
    const missing = evaluateRentalEligibility({ ...baseCharges, allCostsKnown: false }, quotes, { now });
    assert.equal(missing.eligible, false);
    assert.ok(missing.failureReasons.includes("MISSING_COSTS"));
    assert.match(missing.explanation, /must be known/);
  });

  it("ignores unverified quotes and rejects insufficient or zero references", () => {
    const unverified = [quote("a", 45000, { verifiedByReviewer: false }), quote("b", 50000), quote("c", 55000)];
    const res = evaluateRentalEligibility(baseCharges, unverified, { now });
    assert.equal(res.eligible, false);
    assert.equal(res.quoteCount, 2);
    assert.ok(res.failureReasons.includes("INSUFFICIENT_QUOTES"));
    assert.match(res.explanation, /at least 3 independent/);

    const zeroRef = evaluateRentalEligibility({ ...baseCharges, baseRatePaise: 0, deliveryPaise: 0 }, [
      quote("a", 0),
      quote("b", 0),
      quote("c", 0),
    ], { now });
    assert.equal(zeroRef.eligible, false);
    assert.ok(zeroRef.failureReasons.includes("INVALID_REFERENCE"));
    assert.equal(zeroRef.savingPct, 0);
  });

  it("keeps self-quotes out of the median when three independent quotes exist", () => {
    const quotes = [
      quote("self", 10000, { isOwnerSelfQuote: true }),
      quote("a", 45000),
      quote("b", 50000),
      quote("c", 55000),
    ];
    const res = evaluateRentalEligibility(baseCharges, quotes, { now });
    assert.equal(res.eligible, true);
    assert.equal(res.referencePaise, 50000);
    assert.equal(res.quoteCount, 3);
    assert.ok(!res.failureReasons.includes("SELF_SUPPLIED_QUOTE"));
  });

  it("treats exactly 30-day-old evidence as valid but older evidence as stale", () => {
    const fresh = [quote("a", 45000, { observedAt: "2026-11-10T10:00:00Z" }), quote("b", 50000), quote("c", 55000)];
    assert.equal(evaluateRentalEligibility(baseCharges, fresh, { now }).eligible, true);

    const stale = [quote("a", 45000, { observedAt: "2026-11-09T09:59:59Z" }), quote("b", 50000), quote("c", 55000)];
    const res = evaluateRentalEligibility(baseCharges, stale, { now });
    assert.equal(res.eligible, false);
    assert.equal(res.quoteCount, 2);
    assert.ok(res.failureReasons.includes("STALE_EVIDENCE"));
  });

  it("explains a price that is not strictly lower than the median", () => {
    const quotes = [quote("a", 45000), quote("b", 50000), quote("c", 55000)];
    const res = evaluateRentalEligibility({ ...baseCharges, deliveryPaise: 25000 }, quotes, { now });
    assert.equal(res.totalPaise, 50000);
    assert.equal(res.eligible, false);
    assert.ok(res.failureReasons.includes("NOT_STRICTLY_LOWER"));
    assert.match(res.explanation, /strictly lower/);
    assert.equal(res.cashDuePaise, 100000);
  });
});

describe("Transport pricing, coordinates and dates", () => {
  const baseCharges: RentalChargeBreakdown = {
    baseRatePaise: 25000,
    chargeableUnits: 1,
    deliveryPaise: 5000,
    returnPaise: 700,
    fuelPaise: 0,
    operatorPaise: 0,
    mandatoryFeesPaise: 0,
    applicableTaxesPaise: 0,
    refundableDepositPaise: 50000,
    allCostsKnown: true,
  };
  const policy: TransportPolicy = {
    modes: ["delivery_collection", "delivery_only", "collection_only", "self_pickup"],
    maxDeliveryRadiusKm: 10,
    deliveryBasePaise: 1000,
    deliveryPerKmPaise: 500,
    collectionBasePaise: 800,
    collectionPerKmPaise: 300,
    equipmentWeightKg: 25,
    equipmentSize: "100m bundle",
    equipmentQuantity: 1,
    vehicle: "utility",
  };

  it("reads valid GeoJSON coordinates and rejects malformed points", () => {
    assert.deepEqual(readCoordinates({ type: "Point", coordinates: [75.3, 19.95] }), [75.3, 19.95]);
    assert.equal(readCoordinates({ coordinates: [200, 19.95] }), null);
    assert.equal(readCoordinates({ coordinates: [75.3] }), null);
    assert.equal(readCoordinates(null), null);
    assert.equal(DEFAULT_RENTAL_RADIUS_KM, 10);
  });

  it("computes symmetric straight-line distances", () => {
    const a: [number, number] = [75.30, 19.95];
    const b: [number, number] = [75.32, 19.95];
    assert.equal(straightLineKm(a, a), 0);
    const ab = straightLineKm(a, b);
    assert.ok(ab > 2 && ab < 2.2, `unexpected distance ${ab}`);
    assert.ok(Math.abs(ab - straightLineKm(b, a)) < 1e-9);
  });

  it("falls back to fixed legacy charges when no policy exists", () => {
    const quote = priceTransport(baseCharges, null, "delivery_collection", null, null);
    assert.ok(quote);
    assert.equal(quote.pricingBasis, "fixed");
    assert.equal(quote.deliveryPaise, 5000);
    assert.equal(quote.collectionPaise, 700);
    assert.equal(quote.maxDeliveryRadiusKm, null);
    assert.equal(quote.details, undefined);

    assert.equal(priceTransport(baseCharges, null, "self_pickup", null, null), null);
  });

  it("prices policy modes with straight-line, road and partial-route bases", () => {
    const straight = priceTransport(baseCharges, policy, "delivery_collection", 10, null);
    assert.ok(straight);
    assert.equal(straight.pricingBasis, "straight_line");
    assert.equal(straight.deliveryPaise, 6000);
    assert.equal(straight.collectionPaise, 3800);
    assert.equal(straight.deliveryDistanceKm, 10);
    assert.equal(straight.collectionDistanceKm, 10);
    assert.deepEqual(straight.details, {
      equipmentWeightKg: 25,
      equipmentSize: "100m bundle",
      equipmentQuantity: 1,
      vehicle: "utility",
    });

    const road = priceTransport(baseCharges, policy, "delivery_collection", 6, {
      delivery: { distanceKm: 3, minutes: 8 },
      collection: { distanceKm: 4, minutes: 11 },
    });
    assert.ok(road);
    assert.equal(road.pricingBasis, "road");
    assert.equal(road.deliveryPaise, 2500);
    assert.equal(road.collectionPaise, 2000);
    assert.equal(road.deliveryEtaMinutes, 8);
    assert.equal(road.collectionEtaMinutes, 11);
    assert.equal(road.deliveryDistanceKm, 3);
    assert.equal(road.collectionDistanceKm, 4);

    const partial = priceTransport(baseCharges, policy, "delivery_collection", 6, {
      delivery: { distanceKm: 3, minutes: 8 },
      collection: null,
    });
    assert.ok(partial);
    assert.equal(partial.pricingBasis, "straight_line");
    assert.equal(partial.deliveryPaise, 4000);
    assert.equal(partial.collectionPaise, 2600);
    assert.equal(partial.deliveryDistanceKm, 3);
    assert.equal(partial.collectionDistanceKm, 6);
    assert.equal(partial.deliveryEtaMinutes, 8);
    assert.equal(partial.collectionEtaMinutes, null);
  });

  it("handles single-leg, self-pickup, disabled modes and radius limits", () => {
    const deliveryOnly = priceTransport(baseCharges, policy, "delivery_only", 5, null);
    assert.equal(deliveryOnly?.deliveryPaise, 3500);
    assert.equal(deliveryOnly?.collectionPaise, 0);
    assert.equal(deliveryOnly?.collectionDistanceKm, null);

    const collectionOnly = priceTransport(baseCharges, policy, "collection_only", 5, null);
    assert.equal(collectionOnly?.deliveryPaise, 0);
    assert.equal(collectionOnly?.collectionPaise, 2300);
    assert.equal(collectionOnly?.deliveryDistanceKm, null);

    const pickup = priceTransport(baseCharges, policy, "self_pickup", 5, null);
    assert.equal(pickup?.pricingBasis, "self_pickup");
    assert.equal(pickup?.deliveryPaise, 0);
    assert.equal(pickup?.collectionPaise, 0);
    assert.equal(pickup?.maxDeliveryRadiusKm, 10);

    assert.equal(priceTransport(baseCharges, { ...policy, modes: ["delivery_collection"] }, "self_pickup", 5, null), null);
    assert.equal(priceTransport(baseCharges, policy, "delivery_collection", 11, null), null);
    assert.equal(
      priceTransport(baseCharges, policy, "delivery_collection", 9, {
        delivery: { distanceKm: 12, minutes: 20 },
        collection: { distanceKm: 9, minutes: 15 },
      }),
      null
    );
  });

  it("validates transport policies and formats Indian local dates", () => {
    assert.equal(TransportPolicySchema.safeParse(policy).success, true);
    assert.equal(TransportPolicySchema.safeParse({ ...policy, modes: [] }).success, false);
    assert.equal(TransportPolicySchema.safeParse({ ...policy, modes: ["self_pickup", "self_pickup"] }).success, false);
    assert.equal(TransportPolicySchema.safeParse({ ...policy, deliveryBasePaise: -1 }).success, false);
    assert.equal(TransportPolicySchema.safeParse({ ...policy, maxDeliveryRadiusKm: 51 }).success, false);

    assert.equal(indianLocalDate(new Date("2026-12-31T20:00:00Z")), "2027-01-01");
    assert.equal(indianLocalDate(new Date("2026-12-31T18:30:00Z")), "2027-01-01");
    assert.equal(indianLocalDate(new Date("2026-12-31T18:29:00Z")), "2026-12-31");
  });
});

describe("Zod request schemas and provenance", () => {
  it("accepts valid inputs and trims strings", () => {
    const field = CreateFieldSchema.parse({
      name: "  South Plot  ",
      villageCode: "548101",
      area: 2,
      areaUnit: "acre",
      season: "kharif",
      waterSource: "Borewell",
      waterReliability: "unknown",
      drainage: "moderate",
    });
    assert.equal(field.name, "South Plot");

    assert.equal(UpdateFieldSchema.safeParse({ version: 1, plannedCrop: null }).success, true);
    assert.equal(ResolveLocationSchema.safeParse({ lat: 19.95, lon: 75.3, mode: "gps" }).success, true);
    assert.equal(CreateSoilTestSchema.safeParse({
      property: "ph_water", value: 7.1, unit: "pH", depthCm: [0, 15], testDate: "2026-12-01", labName: "KVK",
    }).success, true);
    assert.equal(CompareCropsSchema.safeParse({ fieldId: "f1", season: "kharif", cropIds: ["rice", "onion"] }).success, true);
    assert.equal(CostLineSchema.safeParse({ id: "seed", category: "seed", label: "Seed", amountPaise: 0, active: true }).success, true);
    assert.equal(CreatePlanSchema.safeParse({
      fieldId: "f1", cropId: "rice", name: "Plan", expectedSaleableQuintals: 0, expectedPricePerQuintalPaise: 0, costLines: [],
    }).success, true);
    assert.equal(CreateBookingSchema.safeParse({ quoteId: "q1", termsVersion: 1, consentAccepted: true }).success, true);
    assert.equal(BookingActionSchema.safeParse({ action: "accept", expectedVersion: 1 }).success, true);
  });

  it("rejects invalid enums, bounds and missing consent", () => {
    assert.equal(CreateFieldSchema.safeParse({
      name: "", villageCode: "548101", area: 0, areaUnit: "acre", season: "kharif",
      waterSource: "Borewell", waterReliability: "unknown", drainage: "moderate",
    }).success, false);
    assert.equal(CreateFieldSchema.safeParse({
      name: "A", villageCode: "548101", area: 1, areaUnit: "acre", season: "monsoon",
      waterSource: "Borewell", waterReliability: "unknown", drainage: "moderate",
    }).success, false);
    assert.equal(UpdateFieldSchema.safeParse({ familySize: 4 }).success, true);
    assert.equal(ResolveLocationSchema.safeParse({ lat: 91, lon: 75.3, mode: "pin" }).success, false);
    assert.equal(ResolveLocationSchema.safeParse({ lat: 19.95, lon: 75.3, mode: "auto" }).success, false);
    assert.equal(CreateSoilTestSchema.safeParse({
      property: "ph_water", value: 7, unit: "pH", depthCm: [0, 0], testDate: "2026-12-01", labName: "KVK",
    }).success, false);
    assert.equal(CreateSoilTestSchema.safeParse({
      property: "ph_water", value: 7, unit: "pH", depthCm: [0, 15], testDate: "01-12-2026", labName: "KVK",
    }).success, false);
    assert.equal(CompareCropsSchema.safeParse({ fieldId: "f1", season: "kharif", cropIds: [] }).success, false);
    assert.equal(CompareCropsSchema.safeParse({ fieldId: "f1", season: "kharif", cropIds: ["a", "b", "c", "d"] }).success, false);
    assert.equal(CostLineSchema.safeParse({ id: "seed", category: "seed", label: "Seed", amountPaise: -1, active: true }).success, false);
    assert.equal(CreatePlanSchema.safeParse({
      fieldId: "f1", cropId: "rice", name: "Plan", expectedSaleableQuintals: 1, expectedPricePerQuintalPaise: -1, costLines: [],
    }).success, false);
    assert.equal(CreateBookingSchema.safeParse({ quoteId: "q1", termsVersion: 1, consentAccepted: false }).success, false);
    assert.equal(BookingActionSchema.safeParse({ action: "teleport", expectedVersion: 1 }).success, false);
    assert.equal(LocaleSchema.safeParse("fr-FR").success, false);
    assert.equal(RoleSchema.safeParse("guest").success, false);
    assert.equal(BookingStateSchema.safeParse("PAID").success, false);
    assert.equal(PaymentAckSchema.safeParse("paid").success, false);
  });

  it("creates provenance with a generated or supplied retrieval timestamp", () => {
    const generated = createProvenance({
      value: 7,
      unit: "pH",
      sourceName: "ISRIC",
      sourceReference: "https://example.test",
      observedAt: null,
      datasetVersion: "v1",
      geographicCoverage: "MH",
      classification: "regional_map_estimate",
      uncertainty: "±0.4",
      freshness: "estimated",
    });
    assert.ok(!Number.isNaN(Date.parse(generated.retrievedAt)));

    const supplied = createProvenance({
      value: null,
      unit: "pH",
      sourceName: "ISRIC",
      sourceReference: "https://example.test",
      observedAt: null,
      retrievedAt: "2026-12-10T00:00:00.000Z",
      datasetVersion: "v1",
      geographicCoverage: "MH",
      classification: "unavailable",
      uncertainty: null,
      freshness: "unavailable",
    });
    assert.equal(supplied.retrievedAt, "2026-12-10T00:00:00.000Z");
  });
});
