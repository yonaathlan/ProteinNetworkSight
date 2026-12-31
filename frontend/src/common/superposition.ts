import { ICustomLink, ICustomNode } from "../@types/graphs";
import { isSafeKey, safeGet, safeSet } from "./safeObject";

export interface NodePieAndBorderData {
  pieSize: string;
  borderWidth: number;
  borderStyle: "solid" | "dashed";
  borderColor: string;
  [key: string]: string | number;
}

/**
 * Returns the canonical cache/storage key for a vector selection.
 * Single vectors keep their own header name; multi-vector selections sort and join with "||".
 */
export function getSuperpositionKey(vectors: string[]): string {
  if (vectors.length === 0) return "";
  if (vectors.length === 1) return vectors[0];
  return vectors.slice().sort().join("||");
}

/**
 * Returns true when two or more vectors are selected for superposition.
 */
export function isSuperposedKey(vectors: string[]): boolean {
  return vectors.length >= 2;
}

/**
 * Computes bounded pixel diameters in [minPx, maxPx] across all nodes using a
 * flat Float64Array loop (never spread arguments) to avoid call-stack overflow.
 */
export function computeNodeBaseSizeMap(
  nodes: ICustomNode[],
  minPx = 24,
  maxPx = 72
): Map<string, number> {
  const sizeMap = new Map<string, number>();
  if (nodes.length === 0) return sizeMap;

  const mags = new Float64Array(nodes.length);
  let minMag = Infinity;
  let maxMag = -Infinity;

  for (let i = 0; i < nodes.length; i++) {
    const rawSize = nodes[i].size;
    const mag = Math.abs(Number.isFinite(rawSize) ? rawSize : 0);
    mags[i] = mag;
    if (mag < minMag) minMag = mag;
    if (mag > maxMag) maxMag = mag;
  }

  if (maxMag === minMag) {
    const midPx = (minPx + maxPx) / 2;
    for (let i = 0; i < nodes.length; i++) {
      sizeMap.set(nodes[i].id, midPx);
    }
    return sizeMap;
  }

  const span = maxMag - minMag;
  const pxSpan = maxPx - minPx;
  for (let i = 0; i < nodes.length; i++) {
    sizeMap.set(nodes[i].id, minPx + ((mags[i] - minMag) / span) * pxSpan);
  }
  return sizeMap;
}

export const LAMBDA_ACTIVE_COLOR = "#111827";
export const LAMBDA_INACTIVE_COLOR = "#9ca3af";

/**
 * Builds native Cytoscape.js pie-1..16 and overlap/consensus border attributes
 * for a single-vector or superposed node.
 */
export function buildNodePieAndBorderData(
  node: ICustomNode,
  posColor: string,
  negColor: string,
  lambdaMode = false
): NodePieAndBorderData {
  const data: NodePieAndBorderData = {
    pieSize: "0%",
    borderWidth: 0,
    borderStyle: "solid",
    borderColor: "#ffffff",
  };

  const defaultSliceColor = lambdaMode ? LAMBDA_ACTIVE_COLOR : posColor;
  for (let i = 1; i <= 16; i++) {
    data[`pie${i}Size`] = 0;
    data[`pie${i}Color`] = defaultSliceColor;
  }

  const activeVectors = node.activeVectors;
  const vectorValues = node.vectorValues;

  if (
    !activeVectors ||
    activeVectors.length === 0 ||
    !vectorValues
  ) {
    if (node.isActive === false) {
      data.borderWidth = 2;
      data.borderStyle = "dashed";
      data.borderColor = "#6b7280";
    }
    return data;
  }

  const orderedVectors =
    activeVectors.length > 16
      ? activeVectors
          .slice()
          .sort(
            (a, b) =>
              Math.abs(safeGet(vectorValues, b)?.value ?? 0) -
              Math.abs(safeGet(vectorValues, a)?.value ?? 0)
          )
          .slice(0, 16)
      : activeVectors;

  const k = orderedVectors.length;
  if (k === 1) {
    if (node.isActive === false) {
      data.borderWidth = 2;
      data.borderStyle = "dashed";
      data.borderColor = "#6b7280";
    } else {
      data.borderWidth = 1;
      data.borderStyle = "solid";
      data.borderColor = "#ffffff";
    }
    return data;
  }

  data.pieSize = "100%";
  const sliceSize = 100 / k;
  for (let i = 0; i < k; i++) {
    const vec = orderedVectors[i];
    const entry = safeGet(vectorValues, vec);
    let sliceColor: string;
    if (lambdaMode) {
      const isSliceInactive = entry
        ? entry.isActive === false ||
          (entry.isActive === undefined && entry.sign <= 0)
        : true;
      sliceColor = isSliceInactive
        ? LAMBDA_INACTIVE_COLOR
        : LAMBDA_ACTIVE_COLOR;
    } else {
      sliceColor =
        entry?.isActive === false
          ? LAMBDA_INACTIVE_COLOR
          : entry && entry.sign < 0
          ? negColor
          : posColor;
    }
    data[`pie${i + 1}Size`] = sliceSize;
    data[`pie${i + 1}Color`] = sliceColor;
  }

  const overlapCount = node.overlapCount ?? k;
  if (node.isActive === false) {
    data.borderWidth = 2;
    data.borderStyle = "dashed";
    data.borderColor = "#6b7280";
  } else if (node.signConsensus === "mixed") {
    data.borderWidth = 4;
    data.borderStyle = "dashed";
    data.borderColor = "#f9931f";
  } else if (overlapCount > 1) {
    data.borderWidth = 3;
    data.borderStyle = "solid";
    data.borderColor = "#111827";
  }

  return data;
}

function getEndpointId(endpoint: any): string {
  if (endpoint && typeof endpoint === "object" && "id" in endpoint) {
    return String(endpoint.id);
  }
  return String(endpoint ?? "");
}

/**
 * Resolves shared Unanimous Layout coordinates from existing saved positions,
 * assigning deterministic neighbor-centroid or outer-ring fallback positions to
 * newly appearing nodes.
 */
export function resolveUnanimousPositions(
  nodes: ICustomNode[],
  links: ICustomLink[],
  savedPositions: Record<string, { x: number; y: number }>,
  options?: {
    minNodeSpacing?: number;
    baseNeighborRadius?: number;
    baseIsolatedRadius?: number;
    maxIterations?: number;
  }
): {
  positions: Record<string, { x: number; y: number }>;
  hadExisting: boolean;
  addedMissingCount: number;
} {
  const minNodeSpacing = options?.minNodeSpacing ?? 120;
  const baseNeighborRadius = options?.baseNeighborRadius ?? 120;
  const baseIsolatedRadius = options?.baseIsolatedRadius ?? 120;
  const maxIterations = options?.maxIterations ?? 40;

  const known: ICustomNode[] = [];
  const missing: ICustomNode[] = [];
  const positions: Record<string, { x: number; y: number }> = Object.create(null);

  if (savedPositions && typeof savedPositions === "object") {
    const savedKeys = Object.keys(savedPositions);
    for (let i = 0; i < savedKeys.length; i++) {
      const key = savedKeys[i];
      if (isSafeKey(key)) {
        const sp = savedPositions[key];
        safeSet(positions, key, sp ? { x: sp.x, y: sp.y } : sp);
      }
    }
  }

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const pos = safeGet(savedPositions, node.id);
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      known.push(node);
    } else {
      missing.push(node);
    }
  }

  if (known.length === 0) {
    return {
      positions: Object.create(null),
      hadExisting: false,
      addedMissingCount: nodes.length,
    };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const knownSet = new Set<string>();

  for (let i = 0; i < known.length; i++) {
    const id = known[i].id;
    knownSet.add(id);
    const p = safeGet(savedPositions, id);
    if (!p) continue;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const adj = new Map<string, string[]>();
  for (let i = 0; i < links.length; i++) {
    const link = links[i];
    const src = getEndpointId(link.source);
    const tgt = getEndpointId(link.target);
    if (!src || !tgt) continue;
    if (!adj.has(src)) adj.set(src, []);
    if (!adj.has(tgt)) adj.set(tgt, []);
    adj.get(src)!.push(tgt);
    adj.get(tgt)!.push(src);
  }

  const midY = (minY + maxY) / 2;
  const goldenAngle = 2.399963;
  let isolatedIdx = 0;

  for (let k = 0; k < missing.length; k++) {
    const node = missing[k];
    const neighbors = adj.get(node.id) ?? [];
    let sumX = 0;
    let sumY = 0;
    let placedCount = 0;

    for (let j = 0; j < neighbors.length; j++) {
      const nb = neighbors[j];
      if (knownSet.has(nb)) {
        const p = safeGet(savedPositions, nb);
        if (!p) continue;
        sumX += p.x;
        sumY += p.y;
        placedCount++;
      }
    }

    const theta = k * goldenAngle;
    if (placedCount > 0) {
      const cx = sumX / placedCount;
      const cy = sumY / placedCount;
      const r = baseNeighborRadius + 24 * Math.sqrt(k);
      safeSet(positions, node.id, {
        x: cx + r * Math.cos(theta),
        y: cy + r * Math.sin(theta),
      });
    } else {
      const r = baseIsolatedRadius + 28 * Math.sqrt(isolatedIdx);
      isolatedIdx++;
      safeSet(positions, node.id, {
        x: maxX + 160 + r * Math.cos(theta),
        y: midY + r * Math.sin(theta),
      });
    }
  }

  const safeMissing = missing.filter((n) => isSafeKey(n.id));
  const safeKnown = known.filter((n) => isSafeKey(n.id));
  const allPlacedIds = [
    ...safeKnown.map((n) => n.id),
    ...safeMissing.map((n) => n.id),
  ];

  for (let iter = 0; iter < maxIterations; iter++) {
    let maxDisp = 0;
    for (let uIdx = 0; uIdx < safeMissing.length; uIdx++) {
      const uId = safeMissing[uIdx].id;
      const posU = safeGet(positions, uId);
      if (!posU) continue;

      for (let vIdx = 0; vIdx < allPlacedIds.length; vIdx++) {
        const vId = allPlacedIds[vIdx];
        if (vId === uId) continue;
        const posV = safeGet(positions, vId);
        if (!posV) continue;

        const dx = posU.x - posV.x;
        const dy = posU.y - posV.y;
        const dist = Math.hypot(dx, dy);
        if (dist < minNodeSpacing) {
          const fallbackAngle = (uIdx + 1) * goldenAngle;
          const ux = dist > 1e-6 ? dx / dist : Math.cos(fallbackAngle);
          const uy = dist > 1e-6 ? dy / dist : Math.sin(fallbackAngle);
          const push = minNodeSpacing - dist;
          if (knownSet.has(vId)) {
            posU.x += ux * push;
            posU.y += uy * push;
            if (push > maxDisp) maxDisp = push;
          } else {
            const halfPush = push * 0.5;
            posU.x += ux * halfPush;
            posU.y += uy * halfPush;
            posV.x -= ux * halfPush;
            posV.y -= uy * halfPush;
            if (halfPush > maxDisp) maxDisp = halfPush;
          }
        }
      }
    }
    if (maxDisp < 0.5) break;
  }

  return {
    positions,
    hadExisting: true,
    addedMissingCount: missing.length,
  };
}
