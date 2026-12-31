import { ICustomGraphData } from "../@types/graphs";
import {
  OptimizerOptions,
  OptimizerRequestPayload,
  OptimizerResponse,
} from "../@types/optimizer";
import { serverUrl } from "./GeneralCommon";
import { serializeGraphLinks } from "./impact";

/**
 * Builds the /api/optimize request payload from the currently active graph data.
 */
export function buildOptimizerPayload(
  graphData: ICustomGraphData,
  options?: OptimizerOptions
): OptimizerRequestPayload {
  const nodes: OptimizerRequestPayload["nodes"] = (graphData.nodes ?? []).map(
    (node) => {
      const entry: OptimizerRequestPayload["nodes"][number] = {
        id: node.id,
        drug: Array.isArray(node.drug) ? node.drug : (node.drug ?? []),
      };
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
  const payload: OptimizerRequestPayload = { nodes, links };

  if (options?.propagation_mode !== undefined) {
    payload.propagation_mode = options.propagation_mode;
  }
  if (options?.max_targets !== undefined) {
    payload.max_targets = options.max_targets;
  }
  if (options?.excluded_ids !== undefined) {
    payload.excluded_ids = options.excluded_ids;
  }
  if (options?.gamma !== undefined) payload.gamma = options.gamma;
  if (options?.min_impact !== undefined) payload.min_impact = options.min_impact;
  if (options?.max_hops !== undefined) payload.max_hops = options.max_hops;

  return payload;
}

/**
 * Executes dual-mode target optimization against POST /api/optimize.
 */
export async function optimizeTargets(
  graphData: ICustomGraphData,
  options?: OptimizerOptions,
  signal?: AbortSignal
): Promise<OptimizerResponse> {
  const payload = buildOptimizerPayload(graphData, options);
  const response = await fetch(serverUrl + "optimize", {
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

  return (await response.json()) as OptimizerResponse;
}

/**
 * Maps a node ID to its Cytoscape optimizer highlight/exclusion classes.
 */
export function getOptimizerNodeClasses(
  nodeId: string,
  optimizerResult: OptimizerResponse | null | undefined,
  excludedIds: string[] = []
): string[] {
  const excludedSet = new Set(excludedIds);
  const unconstrainedSet = new Set(
    optimizerResult?.unconstrained?.targetIds ?? []
  );
  const druggableSet = new Set(
    optimizerResult?.druggableConstrained?.targetIds ?? []
  );

  const classes: string[] = [];
  if (excludedSet.has(nodeId)) {
    classes.push("optimizer-excluded");
  }

  const inUnconstrained = unconstrainedSet.has(nodeId);
  const inDruggable = druggableSet.has(nodeId);
  if (inUnconstrained && inDruggable) {
    classes.push("optimizer-target-both");
  } else if (inUnconstrained) {
    classes.push("optimizer-target-unconstrained");
  } else if (inDruggable) {
    classes.push("optimizer-target-druggable");
  }

  return classes;
}
