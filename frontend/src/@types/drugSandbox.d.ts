import type { ICustomNode } from "./graphs";
import type {
  ImpactParams,
  ImpactResponse,
  ImpactedNodeResult,
  PropagationMode,
} from "./impact";

export interface ActiveProcessDescriptor {
  process: string;
  vector: string;
  sign: "+" | "-";
  canonicalLambda: number;
  lambda?: number;
  absLambda?: number;
}

export interface PatientBarcodeInfo {
  patientId: string;
  barcode: string;
  isSteadyState: boolean;
  activeVectors: string[];
  lambdas: Record<string, number>;
  activeProcessLambdas: Record<string, number>;
  activeProcesses: ActiveProcessDescriptor[];
  cacheHit: boolean;
}

export interface BarcodeSummaryItem {
  barcode: string;
  isSteadyState: boolean;
  patientCount: number;
  patientIds: string[];
  activeVectors: string[];
}

export interface BarcodeCacheStats {
  hits: number;
  misses: number;
  size: number;
  maxsize: number;
}

export interface CohortBarcodesResponse {
  mode: "cohort";
  errorLimit: number;
  processes: string[];
  patientCount: number;
  distinctBarcodeCount: number;
  patients: PatientBarcodeInfo[];
  barcodeSummary: BarcodeSummaryItem[];
  cacheStats: BarcodeCacheStats;
  processToVector?: Record<string, string>;
  process_to_vector?: Record<string, string>;
}

export interface SinglePatientBarcodeResponse {
  mode: "single_patient";
  errorLimit: number;
  patientId: string | null;
  barcode: string;
  isSteadyState: boolean;
  activeVectors: string[];
  lambdas: Record<string, number>;
  activeProcessLambdas: Record<string, number>;
  activeProcesses: ActiveProcessDescriptor[];
  cacheHit: boolean;
  cacheStats: BarcodeCacheStats;
  processToVector?: Record<string, string>;
  process_to_vector?: Record<string, string>;
}

export interface DirectBarcodeResponse {
  mode: "barcode";
  errorLimit: number;
  barcode: string;
  isSteadyState: boolean;
  activeVectors: string[];
  unitLambdas: Record<string, number>;
  lambdas: Record<string, number>;
  activeProcessLambdas: Record<string, number>;
  activeProcesses: ActiveProcessDescriptor[];
  cacheHit: boolean;
  cacheStats: BarcodeCacheStats;
}

export type ResolveBarcodesResponse =
  | CohortBarcodesResponse
  | SinglePatientBarcodeResponse
  | DirectBarcodeResponse;

export interface ResolveBarcodesRequest {
  l_matrix_text?: string;
  csv_text?: string;
  patients?: Record<string, Record<string, number>> | Array<{
    patientId?: string;
    patient_id?: string;
    lambdas: Record<string, number>;
  }>;
  patient_id?: string;
  lambdas?: Record<string, number>;
  barcode?: string;
  error_limit?: number;
  processes?: string[];
  process_to_vector?: Record<string, string>;
}

export interface DrugMemberInfo {
  drug_id: number;
  drug_name: string;
  FDA: boolean;
  EMA: boolean;
  DrugBank_ID: string;
}

export interface DrugGroupItem {
  groupId: string;
  label: string;
  drugCount: number;
  memberDrugCount: number;
  isDualInhibitor: boolean;
  targetIds: string[];
  mainTargetCount: number;
  signedFinalScoreSum: number;
  soloCollapseScore: number;
  soloActiveBlockedCount: number;
  soloActiveBlockedPct: number;
  drugs: DrugMemberInfo[];
}

export interface MinimalCombinationResult {
  groupIds: string[];
  drugCount: number;
  targetIds: string[];
  mainTargetCount: number;
  signedFinalScoreSum: number;
  collapseScore: number;
  maxCollapseScore: number;
  tolerancePct: number;
  thresholdCollapseScore: number;
  activeBlockedCount: number;
  totalActiveCount: number;
  activeBlockedPct: number;
  impactedCount: number;
  solver: "exhaustive" | "greedy_fallback" | "none";
}

export interface DrugGroupsResponse {
  params: ImpactParams & { tolerance_pct: number };
  nodeCount: number;
  activeNodeCount: number;
  drugGroups: DrugGroupItem[];
  minimalCombination: MinimalCombinationResult | null;
}

export interface DrugSandboxResponse {
  selectedGroupIds: string[];
  selectedDrugIds: number[];
  seeds: string[];
  params: ImpactParams;
  collapseScore: number;
  activeBlockedCount: number;
  totalActiveCount: number;
  activeBlockedPct: number;
  impactedCount: number;
  totalActiveWeight: number;
  impactedWeight: number;
  mainTargetCount: number;
  signedFinalScoreSum: number;
  hops: { [hop: string]: ImpactedNodeResult[] };
  impactedByNode: { [nodeId: string]: ImpactedNodeResult };
}

export interface DrugSandboxNodePayload {
  id: string;
  string_name?: string;
  drug?: number[];
  size?: number;
  overlapCount?: number;
  activeVectors?: string[];
  vectorValues?: ICustomNode["vectorValues"];
  signedSum?: number;
  linksWeights?: number;
  isActive?: boolean;
}

export interface DrugGroupsOptions {
  propagation_mode?: PropagationMode;
  gamma?: number;
  min_impact?: number;
  max_hops?: number;
  tolerance_pct?: number;
  compute_minimal?: boolean;
  protein_aliases?: Record<string, string>;
  upstream_map?: Record<string, string[]>;
}

export interface DrugSandboxOptions {
  propagation_mode?: PropagationMode;
  gamma?: number;
  min_impact?: number;
  max_hops?: number;
  selected_drug_ids?: number[];
  protein_aliases?: Record<string, string>;
  upstream_map?: Record<string, string[]>;
}

export type { ImpactResponse, PropagationMode };
