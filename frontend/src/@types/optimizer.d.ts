import type { ICustomNode } from "./graphs";
import type { PropagationMode } from "./impact";

export interface OptimizerOptions {
  propagation_mode?: PropagationMode;
  max_targets?: number;
  excluded_ids?: string[];
  gamma?: number;
  min_impact?: number;
  max_hops?: number;
}

export interface OptimizerRequestPayload {
  nodes: Array<{
    id: string;
    size?: number;
    overlapCount?: number;
    activeVectors?: string[];
    vectorValues?: ICustomNode["vectorValues"];
    drug: number[];
    isActive?: boolean;
  }>;
  links: Array<{
    source: string;
    target: string;
    score: number;
  }>;
  propagation_mode?: PropagationMode;
  max_targets?: number;
  excluded_ids?: string[];
  gamma?: number;
  min_impact?: number;
  max_hops?: number;
}

export interface OptimizerTargetEntry {
  id: string;
  weight: number;
  drugCount: number;
  drugIds: number[];
  soloCollapseScore: number;
  marginalCollapsePct: number;
}

export type OptimizerSolverName = "branch_and_bound" | "celf_greedy" | "none";

export interface OptimizerModeResult {
  targets: OptimizerTargetEntry[];
  targetIds: string[];
  targetCount: number;
  collapseScore: number;
  impactedWeight: number;
  impactedCount: number;
  activeBlockedCount?: number;
  activeBlockedPct?: number;
  solver: OptimizerSolverName;
}

export type DroppedTargetReason = "excluded" | "no_drug" | "reprioritized";

export interface DroppedKeyTarget {
  id: string;
  reason: DroppedTargetReason;
  drugCount: number;
  marginalCollapsePct: number;
  soloCollapseScore: number;
  weight: number;
}

export interface DruggabilityGap {
  collapseScoreDelta: number;
  targetCountDelta: number;
  droppedKeyTargets: DroppedKeyTarget[];
}

export interface OptimizerParams {
  propagation_mode: PropagationMode;
  gamma: number | null;
  min_impact: number | null;
  max_hops: number;
  max_targets: number;
  excluded_ids: string[];
}

export interface OptimizerResponse {
  params: OptimizerParams;
  totalActiveWeight: number;
  nodeCount: number;
  activeNodeCount?: number;
  inactiveNodeCount?: number;
  druggableNodeCount: number;
  unconstrained: OptimizerModeResult;
  druggableConstrained: OptimizerModeResult;
  druggabilityGap: DruggabilityGap;
}
