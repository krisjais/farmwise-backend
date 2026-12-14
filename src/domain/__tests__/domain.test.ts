import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  acresToHectares,
  applyConfirmedRentalToCostLines,
  calculateBudget,
  computeMedianPaise,
  enumerateLocalDates,
  evaluateCropForField,
  evaluateRentalEligibility,
  formatINR,
  generateFourScenarios,
  revertCancelledRentalInCostLines,
  type BenchmarkQuote,
  type CostLine,
  type CropRule,
  type FieldProfileInput,
} from "../index.js";

describe("Unit & Currency Helpers", () => {
  it("converts acres to hectares using exact factor", () => {
    assert.equal(acresToHectares(2), 0.8094);
  });

  it("formats Indian rupee amounts cleanly", () => {
    assert.equal(formatINR(3000000), "₹30,000");
    assert.equal(formatINR(-440000), "-₹4,400");
  });

  it("enumerates half-open [start, end) local dates", () => {
    assert.deepEqual(enumerateLocalDates("2026-12-12", "2026-12-15"), [
      "2026-12-12",
      "2026-12-13",
      "2026-12-14",
    ]);
  });
});

describe("Budget Arithmetic (PRD Meera 2-acre example)", () => {
  const baseLines: CostLine[] = [
    { id: "seed", category: "seed", label: "Seed & nursery", amountPaise: 420000, active: true },
    { id: "labour", category: "labour", label: "Transplanting & weeding labour", amountPaise: 1450000, active: true },
    { id: "inputs", category: "inputs", label: "Fertiliser & micronutrients", amountPaise: 680000, active: true },
    { id: "transport", category: "transport", label: "Mandi transport & bags", amountPaise: 420000, active: true },
    { id: "pipe_est", category: "equipment_estimate", label: "Irrigation pipe hire (estimate)", amountPaise: 50000, active: true },
  ];

  it("replaces ₹500 pipe estimate with ₹300 confirmed rental once and computes 4 scenarios", () => {
    const preRental = calculateBudget({
      areaAcres: 2,
      areaHectares: acresToHectares(2),
      expectedSaleableQuintals: 20,
      expectedPricePerQuintalPaise: 200000,
      costLines: baseLines,
    });
    assert.equal(preRental.totalCostPaise, 3020000); // 29,700 + 500 = 30,200

    // Adjust other costs to 29,700 (already 29,700) and replace 500 with 300:
    const { updatedLines, savedPaise } = applyConfirmedRentalToCostLines(baseLines, {
      bookingId: "b_meera_1",
      label: "100m HDPE Pipe Rental (Confirmed)",
      rentalTotalPaise: 30000,
      replaceLineId: "pipe_est",
    });
    assert.equal(savedPaise, 20000);

    // Repeating same confirmation must not duplicate the ₹300 charge
    const repeat = applyConfirmedRentalToCostLines(updatedLines, {
      bookingId: "b_meera_1",
      label: "100m HDPE Pipe Rental (Confirmed)",
      rentalTotalPaise: 30000,
      replaceLineId: "pipe_est",
    });
    assert.equal(repeat.updatedLines.length, updatedLines.length);

    const scenarios = generateFourScenarios({
      areaAcres: 2,
      areaHectares: acresToHectares(2),
      expectedSaleableQuintals: 20,
      expectedPricePerQuintalPaise: 200000,
      costLines: updatedLines,
    });

    assert.equal(scenarios.base.totalCostPaise, 3000000);
    assert.equal(scenarios.base.revenuePaise, 4000000);
    assert.equal(scenarios.base.netPaise, 1000000);
    assert.equal(scenarios.base.netPerAcrePaise, 500000);
    assert.equal(scenarios.base.breakEvenPerQuintalPaise, 150000);
    assert.equal(scenarios.base.isLoss, false);

    assert.equal(scenarios.priceDrop20.netPaise, 200000);
    assert.equal(scenarios.yieldDrop20.netPaise, 200000);
    assert.equal(scenarios.yieldDrop20.breakEvenPerQuintalPaise, 187500);

    assert.equal(scenarios.bothDrop20.revenuePaise, 2560000);
    assert.equal(scenarios.bothDrop20.netPaise, -440000);
    assert.equal(scenarios.bothDrop20.isLoss, true);

    // Cancellation restores original ₹500 estimate
    const reverted = revertCancelledRentalInCostLines(updatedLines, "b_meera_1");
    const restoredBudget = calculateBudget({
      areaAcres: 2,
      areaHectares: acresToHectares(2),
      expectedSaleableQuintals: 20,
      expectedPricePerQuintalPaise: 200000,
      costLines: reverted,
    });
    assert.equal(restoredBudget.totalCostPaise, 3020000);
  });

  it("handles zero harvest gracefully", () => {
    const res = calculateBudget({
      areaAcres: 2,
      areaHectares: acresToHectares(2),
      expectedSaleableQuintals: 0,
      expectedPricePerQuintalPaise: 200000,
      costLines: baseLines,
    });
    assert.equal(res.revenuePaise, 0);
    assert.equal(res.breakEvenPerQuintalPaise, null);
    assert.equal(res.isLoss, true);
  });
});

describe("Rental Benchmark & Eligibility (TRD Section 10)", () => {
  const now = new Date("2026-12-10T10:00:00Z");
  const quotes: BenchmarkQuote[] = [
    { id: "q1", supplierName: "Supplier A", isOwnerSelfQuote: false, totalPaise: 45000, observedAt: "2026-12-01T10:00:00Z", verifiedByReviewer: true },
    { id: "q2", supplierName: "Supplier B", isOwnerSelfQuote: false, totalPaise: 50000, observedAt: "2026-12-02T10:00:00Z", verifiedByReviewer: true },
    { id: "q3", supplierName: "Supplier C", isOwnerSelfQuote: false, totalPaise: 55000, observedAt: "2026-12-03T10:00:00Z", verifiedByReviewer: true },
  ];

  it("accepts ₹250 + ₹50 = ₹300 against ₹500 median with 40% savings", () => {
    assert.equal(computeMedianPaise([45000, 50000, 55000]), 50000);
    const res = evaluateRentalEligibility(
      {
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
      },
      quotes,
      { now }
    );
    assert.equal(res.eligible, true);
    assert.equal(res.referencePaise, 50000);
    assert.equal(res.totalPaise, 30000);
    assert.equal(res.savingPaise, 20000);
    assert.equal(res.savingPct, 40);
    assert.equal(res.cashDuePaise, 80000);
  });

  it("rejects ₹500 match and ₹250 + ₹300 = ₹550", () => {
    const match500 = evaluateRentalEligibility(
      {
        baseRatePaise: 50000,
        chargeableUnits: 1,
        deliveryPaise: 0,
        returnPaise: 0,
        fuelPaise: 0,
        operatorPaise: 0,
        mandatoryFeesPaise: 0,
        applicableTaxesPaise: 0,
        refundableDepositPaise: 0,
        allCostsKnown: true,
      },
      quotes,
      { now }
    );
    assert.equal(match500.eligible, false);
    assert.ok(match500.failureReasons.includes("NOT_STRICTLY_LOWER"));

    const hiddenDelivery = evaluateRentalEligibility(
      {
        baseRatePaise: 25000,
        chargeableUnits: 1,
        deliveryPaise: 30000,
        returnPaise: 0,
        fuelPaise: 0,
        operatorPaise: 0,
        mandatoryFeesPaise: 0,
        applicableTaxesPaise: 0,
        refundableDepositPaise: 0,
        allCostsKnown: true,
      },
      quotes,
      { now }
    );
    assert.equal(hiddenDelivery.eligible, false);
    assert.equal(hiddenDelivery.totalPaise, 55000);
  });

  it("rejects self-quotes and stale quotes", () => {
    const badQuotes: BenchmarkQuote[] = [
      { id: "q1", supplierName: "Owner Self", isOwnerSelfQuote: true, totalPaise: 60000, observedAt: "2026-12-01T10:00:00Z", verifiedByReviewer: true },
      { id: "q2", supplierName: "Old Quote", isOwnerSelfQuote: false, totalPaise: 50000, observedAt: "2026-10-01T10:00:00Z", verifiedByReviewer: true },
      { id: "q3", supplierName: "Valid", isOwnerSelfQuote: false, totalPaise: 55000, observedAt: "2026-12-03T10:00:00Z", verifiedByReviewer: true },
    ];
    const res = evaluateRentalEligibility(
      {
        baseRatePaise: 25000,
        chargeableUnits: 1,
        deliveryPaise: 5000,
        returnPaise: 0,
        fuelPaise: 0,
        operatorPaise: 0,
        mandatoryFeesPaise: 0,
        applicableTaxesPaise: 0,
        refundableDepositPaise: 0,
        allCostsKnown: true,
      },
      badQuotes,
      { now }
    );
    assert.equal(res.eligible, false);
    assert.ok(res.failureReasons.includes("INSUFFICIENT_QUOTES"));
    assert.ok(res.failureReasons.includes("SELF_SUPPLIED_QUOTE"));
    assert.ok(res.failureReasons.includes("STALE_EVIDENCE"));
  });
});

describe("Crop Rule Evaluation (TRD Section 09)", () => {
  const riceRule: CropRule = {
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
    sourceAttribution: "ICAR / VNMKV Parbhani Kharif Guide (Demo)",
    reviewedBy: "Dr. Kulkarni (Local Reviewer)",
    validUntil: "2027-03-31",
    careGuidance: {
      fertilizerNote: "Apply basal dose according to Soil Health Card NPK levels.",
      pestReferral: "Consult NPSS or local Krishi Vigyan Kendra for leaf folder or stem borer.",
    },
  };

  it("returns NEEDS_INFO when water reliability is unknown", () => {
    const field: FieldProfileInput = {
      id: "f1",
      districtCode: "MH-AUR",
      season: "kharif",
      waterSource: "Borewell",
      waterReliability: "unknown",
      drainage: "moderate",
      areaAcres: 2,
      areaHectares: 0.8094,
    };
    const res = evaluateCropForField(field, [], [riceRule], "rice");
    assert.equal(res.status, "NEEDS_INFO");
    assert.ok(res.missingInputs.includes("water_reliability"));
    assert.ok(res.missingInputs.includes("soil_ph"));
  });

  it("returns UNSUITABLE_UNDER_CURRENT_PLAN when water is rainfed_only", () => {
    const field: FieldProfileInput = {
      id: "f2",
      districtCode: "MH-AUR",
      season: "kharif",
      waterSource: "Rainfed",
      waterReliability: "rainfed_only",
      drainage: "moderate",
      areaAcres: 2,
      areaHectares: 0.8094,
    };
    const res = evaluateCropForField(field, [], [riceRule], "rice");
    assert.equal(res.status, "UNSUITABLE_UNDER_CURRENT_PLAN");
  });
});
