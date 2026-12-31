import { ICustomGraphData } from "../@types/graphs";
import {
  ImpactParams,
  ImpactPathStep,
  ImpactRequestPayload,
  ImpactResponse,
} from "../@types/impact";
import { serverUrl } from "./GeneralCommon";
import { safeGet } from "./safeObject";

function resolveLinkEndpointId(endpoint: unknown): string {
  if (typeof endpoint === "string") return endpoint;
  if (endpoint && typeof endpoint === "object" && "id" in endpoint) {
    const rawId = (endpoint as { id?: unknown }).id;
    return typeof rawId === "string" ? rawId : String(rawId ?? "");
  }
  return String(endpoint ?? "");
}

/**
 * Returns a canonical undirected edge key independent of endpoint order.
 */
export function toCanonicalEdgeKey(u: string, v: string): string {
  return u < v ? `${u}\0${v}` : `${v}\0${u}`;
}

/**
 * Serializes graph links into normalized {source, target, score} request entries.
 */
export function serializeGraphLinks(
  links: ICustomGraphData["links"]
): ImpactRequestPayload["links"] {
  return (links ?? []).map((link) => ({
    source: resolveLinkEndpointId(link.source),
    target: resolveLinkEndpointId(link.target),
    score: link.score ?? 0,
  }));
}

/**
 * Builds the /api/impact request payload from the currently active graph data.
 */
export function buildImpactPayload(
  graphData: ICustomGraphData,
  seeds: string[],
  options?: Partial<ImpactParams>
): ImpactRequestPayload {
  const nodes: ImpactRequestPayload["nodes"] = (graphData.nodes ?? []).map(
    (node) => {
      const entry: ImpactRequestPayload["nodes"][number] = { id: node.id };
      if (node.size !== undefined) entry.size = node.size;
      if (node.overlapCount !== undefined) entry.overlapCount = node.overlapCount;
      if (node.activeVectors !== undefined) {
        entry.activeVectors = node.activeVectors;
      }
      if (node.vectorValues !== undefined) entry.vectorValues = node.vectorValues;
      if (node.isActive !== undefined) entry.isActive = node.isActive;
      return entry;
    }
  );

  const links = serializeGraphLinks(graphData.links ?? []);

  const payload: ImpactRequestPayload = { nodes, links, seeds };
  if (options?.propagation_mode !== undefined) {
    payload.propagation_mode = options.propagation_mode;
  }
  if (options?.gamma !== undefined && options.gamma !== null) {
    payload.gamma = options.gamma;
  }
  if (options?.min_impact !== undefined && options.min_impact !== null) {
    payload.min_impact = options.min_impact;
  }
  if (options?.max_hops !== undefined) payload.max_hops = options.max_hops;
  return payload;
}

/**
 * Executes a perturbation cascade simulation against POST /api/impact.
 */
export async function simulateImpact(
  graphData: ICustomGraphData,
  seeds: string[],
  options?: Partial<ImpactParams>,
  signal?: AbortSignal
): Promise<ImpactResponse> {
  const payload = buildImpactPayload(graphData, seeds, options);
  const response = await fetch(serverUrl + "impact", {
    mode: "cors",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    let errMsg = `Request failed with status ${response.status}`;
    try {
      const errBody = await response.json();
      if (errBody && typeof errBody.error === "string") {
        errMsg = errBody.error;
      }
    } catch {
      // ignore non-JSON error body
    }
    throw new Error(errMsg);
  }

  return (await response.json()) as ImpactResponse;
}

/**
 * Formats a propagation path into a human-readable chain with edge scores.
 */
export function formatPropagationPath(path: ImpactPathStep[]): string {
  if (!Array.isArray(path) || path.length === 0) return "";
  let formatted = path[0].node;
  for (let i = 1; i < path.length; i++) {
    const step = path[i];
    if (step.edgeScore !== null && Number.isFinite(step.edgeScore)) {
      formatted += ` --(${step.edgeScore.toFixed(2)})--> ${step.node}`;
    } else {
      formatted += ` --> ${step.node}`;
    }
  }
  return formatted;
}

/**
 * Maps a node ID to its Cytoscape cascade highlight/dimming class.
 */
export function getImpactNodeClass(
  nodeId: string,
  impactResult: ImpactResponse
): string {
  const entry = safeGet(impactResult.impactedByNode, nodeId);
  if (impactResult.seeds.includes(nodeId) || entry?.hop === 0) {
    return "cascade-seed";
  }
  if (!entry) return "cascade-dimmed";
  if (entry.hop === 1) return "cascade-hop-1";
  if (entry.hop === 2) return "cascade-hop-2";
  if (entry.hop >= 3) return "cascade-hop-3";
  return "cascade-dimmed";
}

/**
 * Collects canonical undirected edge keys for all active propagation path edges.
 */
export function getActiveCascadeEdgePairs(
  impactResult: ImpactResponse
): Set<string> {
  const activePairs = new Set<string>();
  const byNode = impactResult.impactedByNode;
  if (!byNode || typeof byNode !== "object") return activePairs;

  for (const nodeId of Object.keys(byNode)) {
    const entry = safeGet(byNode, nodeId);
    if (!entry || !Array.isArray(entry.path)) continue;
    for (let i = 1; i < entry.path.length; i++) {
      const prevNode = entry.path[i - 1]?.node;
      const currNode = entry.path[i]?.node;
      if (prevNode && currNode) {
        activePairs.add(toCanonicalEdgeKey(prevNode, currNode));
      }
    }
  }

  return activePairs;
}
