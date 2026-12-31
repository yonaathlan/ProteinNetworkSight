import type { ICustomNode } from "./graphs";

export type PropagationMode = "decay" | "binary_hop";

export interface ImpactPathStep {
  node: string;
  edgeScore: number | null;
}

export interface ImpactedNodeResult {
  id: string;
  hop: number;
  impact: number;
  weight: number;
  isActive?: boolean;
  path: ImpactPathStep[];
}

export interface ImpactParams {
  propagation_mode?: PropagationMode;
  gamma: number | null;
  min_impact: number | null;
  max_hops: number;
}

export interface ImpactRequestPayload {
  nodes: Array<{
    id: string;
    size?: number;
    overlapCount?: number;
    activeVectors?: string[];
    vectorValues?: ICustomNode["vectorValues"];
    isActive?: boolean;
  }>;
  links: Array<{
    source: string;
    target: string;
    score: number;
  }>;
  seeds: string[];
  propagation_mode?: PropagationMode;
  gamma?: number;
  min_impact?: number;
  max_hops?: number;
}

export interface ImpactResponse {
  seeds: string[];
  params: ImpactParams;
  collapseScore: number;
  impactedCount: number;
  activeBlockedCount?: number;
  totalActiveCount?: number;
  activeBlockedPct?: number;
  totalActiveWeight: number;
  impactedWeight: number;
  hops: { [hop: string]: ImpactedNodeResult[] };
  impactedByNode: { [nodeId: string]: ImpactedNodeResult };
}
