export interface RentalChargeBreakdown {
  baseRatePaise: number;
  chargeableUnits: number;
  deliveryPaise: number;
  returnPaise: number;
  fuelPaise: number;
  operatorPaise: number;
  mandatoryFeesPaise: number;
  applicableTaxesPaise: number;
  refundableDepositPaise: number;
  allCostsKnown: boolean;
}

export interface BenchmarkQuote {
  id: string;
  supplierName: string; // private to reviewers
  isOwnerSelfQuote: boolean;
  totalPaise: number;
  observedAt: string;
  verifiedByReviewer: boolean;
}

export type EligibilityFailureReason =
  | "INSUFFICIENT_QUOTES"
  | "MISSING_COSTS"
  | "STALE_EVIDENCE"
  | "SELF_SUPPLIED_QUOTE"
  | "INVALID_REFERENCE"
  | "NOT_STRICTLY_LOWER";

export interface RentalEligibilityResult {
  totalPaise: number;
  cashDuePaise: number;
  refundableDepositPaise: number;
  referencePaise: number | null;
  quoteCount: number;
  savingPaise: number;
  savingPct: number;
  eligible: boolean;
  failureReasons: EligibilityFailureReason[];
  explanation: string;
}

export function computeMedianPaise(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export function calculateRentalTotalPaise(charges: RentalChargeBreakdown): number {
  return (
    charges.baseRatePaise * charges.chargeableUnits +
    charges.deliveryPaise +
    charges.returnPaise +
    charges.fuelPaise +
    charges.operatorPaise +
    charges.mandatoryFeesPaise +
    charges.applicableTaxesPaise
  );
}

export function evaluateRentalEligibility(
  charges: RentalChargeBreakdown,
  comparableQuotes: BenchmarkQuote[],
  options?: { now?: Date; maxAgeDays?: number; minQuotes?: number }
): RentalEligibilityResult {
  const now = options?.now ?? new Date();
  const maxAgeDays = options?.maxAgeDays ?? 30;
  const minQuotes = options?.minQuotes ?? 3;

  const totalPaise = calculateRentalTotalPaise(charges);
  const cashDuePaise = totalPaise + charges.refundableDepositPaise;
  const failureReasons: EligibilityFailureReason[] = [];

  if (!charges.allCostsKnown) {
    failureReasons.push("MISSING_COSTS");
  }

  const validIndependentQuotes: BenchmarkQuote[] = [];
  let hadSelfQuote = false;
  let hadStaleQuote = false;

  for (const q of comparableQuotes) {
    if (q.isOwnerSelfQuote) {
      hadSelfQuote = true;
      continue;
    }
    if (!q.verifiedByReviewer) {
      continue;
    }
    const ageMs = now.getTime() - new Date(q.observedAt).getTime();
    const ageDays = ageMs / (1000 * 60 * 60 * 24);
    if (ageDays > maxAgeDays) {
      hadStaleQuote = true;
      continue;
    }
    validIndependentQuotes.push(q);
  }

  if (hadSelfQuote && validIndependentQuotes.length < minQuotes) {
    failureReasons.push("SELF_SUPPLIED_QUOTE");
  }
  if (hadStaleQuote && validIndependentQuotes.length < minQuotes) {
    failureReasons.push("STALE_EVIDENCE");
  }
  if (validIndependentQuotes.length < minQuotes) {
    failureReasons.push("INSUFFICIENT_QUOTES");
  }

  const referencePaise = computeMedianPaise(validIndependentQuotes.map((q) => q.totalPaise));
  if (referencePaise === null || referencePaise <= 0) {
    if (!failureReasons.includes("INSUFFICIENT_QUOTES")) {
      failureReasons.push("INVALID_REFERENCE");
    }
  } else if (totalPaise >= referencePaise) {
    failureReasons.push("NOT_STRICTLY_LOWER");
  }

  const eligible = failureReasons.length === 0 && referencePaise !== null && totalPaise < referencePaise;
  const savingPaise = referencePaise !== null ? referencePaise - totalPaise : 0;
  const savingPct =
    referencePaise !== null && referencePaise > 0
      ? Number(((100 * savingPaise) / referencePaise).toFixed(1))
      : 0;

  let explanation: string;
  if (eligible && referencePaise !== null) {
    explanation = `All-in total ₹${(totalPaise / 100).toLocaleString("en-IN")} is ${savingPct}% (₹${(savingPaise / 100).toLocaleString("en-IN")}) below the local median of ₹${(referencePaise / 100).toLocaleString("en-IN")} across ${validIndependentQuotes.length} independent quotes.`;
  } else if (failureReasons.includes("MISSING_COSTS")) {
    explanation = "All mandatory delivery, operator, fuel, and fee charges must be known before publishing.";
  } else if (failureReasons.includes("INSUFFICIENT_QUOTES")) {
    explanation = `Needs at least ${minQuotes} independent reviewer-verified local quotes within ${maxAgeDays} days (found ${validIndependentQuotes.length}).`;
  } else if (failureReasons.includes("NOT_STRICTLY_LOWER") && referencePaise !== null) {
    explanation = `Total ₹${(totalPaise / 100).toLocaleString("en-IN")} must be strictly lower than the local median of ₹${(referencePaise / 100).toLocaleString("en-IN")}.`;
  } else {
    explanation = "Listing held for reviewer verification.";
  }

  return {
    totalPaise,
    cashDuePaise,
    refundableDepositPaise: charges.refundableDepositPaise,
    referencePaise,
    quoteCount: validIndependentQuotes.length,
    savingPaise,
    savingPct,
    eligible,
    failureReasons,
    explanation,
  };
}
