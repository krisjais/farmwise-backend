export type DataClassification =
  | "laboratory_measurement"
  | "regional_map_estimate"
  | "live_provider"
  | "cached_provider"
  | "farmer_provided"
  | "historical_demo"
  | "unavailable";

export type ProvenanceFreshness =
  | "live"
  | "cached"
  | "updated_today"
  | "imported"
  | "historical"
  | "confirmed"
  | "estimated"
  | "sample"
  | "unavailable"
  | "expired";

export interface DataProvenance<T = number | string | null> {
  value: T;
  unit: string;
  sourceName: string;
  sourceReference: string;
  observedAt: string | null;
  retrievedAt: string;
  datasetVersion: string;
  geographicCoverage: string;
  classification: DataClassification;
  uncertainty: string | null;
  freshness: ProvenanceFreshness;
}

export function createProvenance<T>(
  input: Omit<DataProvenance<T>, "retrievedAt"> & { retrievedAt?: string }
): DataProvenance<T> {
  return {
    ...input,
    retrievedAt: input.retrievedAt ?? new Date().toISOString(),
  };
}
