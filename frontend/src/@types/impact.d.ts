import type { ICustomNode } from "./graphs";

export interface ImpactPathStep {
  node: string;
  edgeScore: number | null;
}

export interface ImpactedNodeResult {
  id: string;
  hop: number;
  impact: number;
  weight: number;
  path: ImpactPathStep[];
}

export interface ImpactParams {
  gamma: number;
  min_impact: number;
  max_hops: number;
}

export interface ImpactRequestPayload {
  nodes: Array<{
    id: string;
    size?: number;
    overlapCount?: number;
    activeVectors?: string[];
    vectorValues?: ICustomNode["vectorValues"];
  }>;
  links: Array<{
    source: string;
    target: string;
    score: number;
  }>;
  seeds: string[];
  gamma?: number;
  min_impact?: number;
  max_hops?: number;
}

export interface ImpactResponse {
  seeds: string[];
  params: ImpactParams;
  collapseScore: number;
  impactedCount: number;
  totalActiveWeight: number;
  impactedWeight: number;
  hops: { [hop: string]: ImpactedNodeResult[] };
  impactedByNode: { [nodeId: string]: ImpactedNodeResult };
}
