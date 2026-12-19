import { QUINTAL_TO_KG } from "./units.js";

export interface CostLine {
  id: string;
  category: "seed" | "labour" | "inputs" | "irrigation" | "equipment_estimate" | "equipment_rental" | "transport" | "other";
  label: string;
  amountPaise: number;
  active: boolean;
  isActual?: boolean;
  linkedBookingId?: string;
  replacesLineId?: string;
  isFamilyLabourOrLand?: boolean;
  equipmentCategory?: "tractor" | "pump" | "pipes" | "generator";
}

export interface BudgetScenarioInput {
  areaAcres: number;
  areaHectares: number;
  expectedSaleableQuintals: number;
  expectedPricePerQuintalPaise: number;
  costLines: CostLine[];
}

export interface BudgetCalculationResult {
  saleableKg: number;
  saleableQuintals: number;
  pricePerQuintalPaise: number;
  revenuePaise: number;
  totalCostPaise: number;
  actualCostPaise: number;
  projectedCostPaise: number;
  netPaise: number;
  netPerAcrePaise: number;
  roiPct: number | null;
  isLoss: boolean;
  breakEvenPerQuintalPaise: number | null;
  breakEvenQuintals: number | null;
  breakEvenMessage: string;
  activeCostLinesCount: number;
  omittedCostLinesCount: number;
}

export interface ThreeScenarioComparison {
  conservative: BudgetCalculationResult;
  expected: BudgetCalculationResult;
  optimistic: BudgetCalculationResult;
  disclaimer: string;
}

export interface FourScenarioComparison {
  base: BudgetCalculationResult;
  priceDrop20: BudgetCalculationResult;
  yieldDrop20: BudgetCalculationResult;
  bothDrop20: BudgetCalculationResult;
}

export function calculateBudget(input: BudgetScenarioInput): BudgetCalculationResult {
  if (!Number.isFinite(input.areaAcres) || input.areaAcres <= 0) {
    throw new Error("Area must be positive");
  }
  if (!Number.isFinite(input.expectedSaleableQuintals) || input.expectedSaleableQuintals < 0) {
    throw new Error("Saleable harvest quantity cannot be negative");
  }
  if (!Number.isFinite(input.expectedPricePerQuintalPaise) || input.expectedPricePerQuintalPaise < 0) {
    throw new Error("Expected price cannot be negative");
  }

  for (const line of input.costLines) {
    if (!Number.isFinite(line.amountPaise) || line.amountPaise < 0) {
      throw new Error(`Cost line "${line.label}" cannot be negative`);
    }
  }

  const saleableKg = Math.round(input.expectedSaleableQuintals * QUINTAL_TO_KG);
  const revenuePaise = Math.round(input.expectedSaleableQuintals * input.expectedPricePerQuintalPaise);

  const activeLines = input.costLines.filter((l) => l.active);
  const omittedLines = input.costLines.filter((l) => !l.active);

  const totalCostPaise = activeLines.reduce((sum, line) => sum + line.amountPaise, 0);
  const actualCostPaise = activeLines
    .filter((line) => Boolean(line.isActual) || line.category === "equipment_rental")
    .reduce((sum, line) => sum + line.amountPaise, 0);
  const projectedCostPaise = totalCostPaise - actualCostPaise;
  const netPaise = revenuePaise - totalCostPaise;
  const netPerAcrePaise = Math.round(netPaise / input.areaAcres);
  const roiPct = totalCostPaise > 0 ? Number(((netPaise / totalCostPaise) * 100).toFixed(1)) : null;

  const breakEvenQuintals =
    input.expectedPricePerQuintalPaise > 0
      ? Number((totalCostPaise / input.expectedPricePerQuintalPaise).toFixed(2))
      : totalCostPaise === 0
        ? 0
        : null;

  let breakEvenPerQuintalPaise: number | null = null;
  let breakEvenMessage: string;
  if (saleableKg > 0) {
    breakEvenPerQuintalPaise = Math.ceil((totalCostPaise * QUINTAL_TO_KG) / saleableKg);
    breakEvenMessage = `Minimum selling price needed to cover ₹${(totalCostPaise / 100).toLocaleString("en-IN")} total cost.`;
  } else if (totalCostPaise === 0) {
    breakEvenPerQuintalPaise = 0;
    breakEvenMessage = "Zero harvest and zero cost.";
  } else {
    breakEvenPerQuintalPaise = null;
    breakEvenMessage = "No selling price can cover positive costs when harvest is zero.";
  }

  return {
    saleableKg,
    saleableQuintals: input.expectedSaleableQuintals,
    pricePerQuintalPaise: input.expectedPricePerQuintalPaise,
    revenuePaise,
    totalCostPaise,
    actualCostPaise,
    projectedCostPaise,
    netPaise,
    netPerAcrePaise,
    roiPct,
    isLoss: netPaise < 0,
    breakEvenPerQuintalPaise,
    breakEvenQuintals,
    breakEvenMessage,
    activeCostLinesCount: activeLines.length,
    omittedCostLinesCount: omittedLines.length,
  };
}

export function generateThreeScenarios(input: BudgetScenarioInput): ThreeScenarioComparison {
  const conservative = calculateBudget({
    ...input,
    expectedSaleableQuintals: Number((input.expectedSaleableQuintals * 0.8).toFixed(4)),
    expectedPricePerQuintalPaise: Math.round(input.expectedPricePerQuintalPaise * 0.85),
  });
  const expected = calculateBudget(input);
  const optimistic = calculateBudget({
    ...input,
    expectedSaleableQuintals: Number((input.expectedSaleableQuintals * 1.15).toFixed(4)),
    expectedPricePerQuintalPaise: Math.round(input.expectedPricePerQuintalPaise * 1.1),
  });
  return {
    conservative,
    expected,
    optimistic,
    disclaimer: "Projected profit is an estimate based on your yield and price assumptions, not a guaranteed outcome.",
  };
}

export function generateFourScenarios(input: BudgetScenarioInput): FourScenarioComparison {
  const base = calculateBudget(input);
  const priceDrop20 = calculateBudget({
    ...input,
    expectedPricePerQuintalPaise: Math.round(input.expectedPricePerQuintalPaise * 0.8),
  });
  const yieldDrop20 = calculateBudget({
    ...input,
    expectedSaleableQuintals: Number((input.expectedSaleableQuintals * 0.8).toFixed(4)),
  });
  const bothDrop20 = calculateBudget({
    ...input,
    expectedSaleableQuintals: Number((input.expectedSaleableQuintals * 0.8).toFixed(4)),
    expectedPricePerQuintalPaise: Math.round(input.expectedPricePerQuintalPaise * 0.8),
  });

  return { base, priceDrop20, yieldDrop20, bothDrop20 };
}

export function applyConfirmedRentalToCostLines(
  costLines: CostLine[],
  params: {
    bookingId: string;
    label: string;
    rentalTotalPaise: number;
    replaceLineId?: string;
  }
): { updatedLines: CostLine[]; previousEstimatePaise: number; savedPaise: number } {
  // Prevent duplicate insertion for the same booking
  const existingForBooking = costLines.find((l) => l.linkedBookingId === params.bookingId && l.active);
  if (existingForBooking) {
    return {
      updatedLines: costLines,
      previousEstimatePaise: existingForBooking.amountPaise,
      savedPaise: 0,
    };
  }

  let previousEstimatePaise = 0;
  const updatedLines: CostLine[] = costLines.map((line) => {
    if (params.replaceLineId && line.id === params.replaceLineId && line.active) {
      previousEstimatePaise = line.amountPaise;
      return { ...line, active: false };
    }
    return line;
  });

  updatedLines.push({
    id: `rental_${params.bookingId}`,
    category: "equipment_rental",
    label: params.label,
    amountPaise: params.rentalTotalPaise,
    active: true,
    linkedBookingId: params.bookingId,
    replacesLineId: params.replaceLineId,
  });

  const savedPaise = previousEstimatePaise > 0 ? previousEstimatePaise - params.rentalTotalPaise : 0;
  return { updatedLines, previousEstimatePaise, savedPaise };
}

export function revertCancelledRentalInCostLines(
  costLines: CostLine[],
  bookingId: string
): CostLine[] {
  const rentalLine = costLines.find((l) => l.linkedBookingId === bookingId);
  if (!rentalLine) return costLines;

  return costLines
    .filter((l) => l.linkedBookingId !== bookingId)
    .map((line) => {
      if (rentalLine.replacesLineId && line.id === rentalLine.replacesLineId) {
        return { ...line, active: true };
      }
      return line;
    });
}
