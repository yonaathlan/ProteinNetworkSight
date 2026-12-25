import { threshMap } from "../@types/global";
import { defaultThresholds } from "../Constants";

export interface TailProteinsResult {
  thresholds: threshMap;
  posIndices: number[];
  negIndices: number[];
  selectedIndices: number[];
}

/**
 * Returns true when a vector header denotes the baseline G0 column.
 */
export function isG0Header(header: string): boolean {
  return /^g0$/i.test(header.trim());
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function computeG0PosSentinel(maxVal: number): number {
  return Math.max(
    defaultThresholds.pos,
    maxVal + Math.max(1, Math.abs(maxVal) * 1e-6)
  );
}

/**
 * Finds the index in [minCount - 1, maxCount - 1] with maximum perpendicular
 * distance to the chord between (0, 1) and (m - 1, 0) after min-max normalization.
 */
function geometricElbowIndex(
  curve: ArrayLike<number>,
  minCount: number,
  maxCount: number
): number {
  const m = maxCount;
  if (m <= 2 || curve[0] === curve[m - 1]) {
    return minCount - 1;
  }

  const denom = curve[0] - curve[m - 1];
  const endVal = curve[m - 1];
  let bestIdx = minCount - 1;
  let bestDist = -1;

  for (let i = minCount - 1; i < maxCount; i++) {
    const x = i / (m - 1);
    const y = (curve[i] - endVal) / denom;
    const dist = Math.abs(x + y - 1) / Math.SQRT2;
    if (dist > bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }

  return bestIdx;
}

function computeThresholdsInternal(
  values: ArrayLike<number>,
  is_g0: boolean,
  min_tail_pct: number,
  max_tail_pct: number
): threshMap {
  const finiteValues: number[] = [];
  let maxVal = -Infinity;

  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isFinite(v)) {
      finiteValues.push(v);
      if (v > maxVal) maxVal = v;
    }
  }

  const n = finiteValues.length;
  if (n < 10) {
    return {
      pos: is_g0 && n > 0 ? computeG0PosSentinel(maxVal) : defaultThresholds.pos,
      neg: defaultThresholds.neg,
    };
  }

  finiteValues.sort((a, b) => a - b);

  const minCount = Math.max(1, Math.ceil((min_tail_pct / 100) * n));
  const maxCount = Math.min(
    n,
    Math.max(minCount, Math.floor((max_tail_pct / 100) * n))
  );

  const posCurve = new Float64Array(maxCount);
  const negCurve = new Float64Array(maxCount);
  for (let i = 0; i < maxCount; i++) {
    posCurve[i] = finiteValues[n - 1 - i];
    negCurve[i] = finiteValues[i];
  }

  const posIdx = geometricElbowIndex(posCurve, minCount, maxCount);
  const negIdx = geometricElbowIndex(negCurve, minCount, maxCount);

  const pos = is_g0
    ? computeG0PosSentinel(maxVal)
    : normalizeZero(Math.max(0, posCurve[posIdx]));
  const neg = normalizeZero(Math.min(0, negCurve[negIdx]));

  return { pos, neg };
}

/**
 * Computes positive and negative thresholds via geometric elbow detection.
 */
export function find_tails_geometric(
  values: ArrayLike<number>,
  min_tail_pct = 0.5,
  max_tail_pct = 20.0
): threshMap {
  return computeThresholdsInternal(values, false, min_tail_pct, max_tail_pct);
}

/**
 * Computes per-vector geometric elbow thresholds and returns passing indices.
 */
export function tail_proteins(
  values: ArrayLike<number>,
  is_g0 = false,
  min_tail_pct = 0.5,
  max_tail_pct = 20.0
): TailProteinsResult {
  const thresholds = computeThresholdsInternal(
    values,
    is_g0,
    min_tail_pct,
    max_tail_pct
  );

  const posIndices: number[] = [];
  const negIndices: number[] = [];
  const selectedIndices: number[] = [];

  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (v >= 0 && v > thresholds.pos) {
      posIndices.push(i);
      selectedIndices.push(i);
    } else if (v < 0 && v < thresholds.neg) {
      negIndices.push(i);
      selectedIndices.push(i);
    }
  }

  return { thresholds, posIndices, negIndices, selectedIndices };
}
