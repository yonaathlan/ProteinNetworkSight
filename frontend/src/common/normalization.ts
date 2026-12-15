import {
  NormalizationMethod,
  NormalizationParams,
  NormalizationParamsSignature,
  threshMap,
} from "../@types/global";
import { defaultThresholds } from "../Constants";

/**
 * Parses a raw cell value into a finite number, returning NaN for empty,
 * non-numeric, or non-finite values.
 */
export function parseNumericCell(cell: unknown): number {
  if (cell === null || cell === undefined) return NaN;
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : NaN;
  const trimmed = String(cell).trim();
  if (trimmed === "") return NaN;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : NaN;
}

function finalizeNormalizationParams(
  method: NormalizationMethod,
  count: number,
  maxAbs: number,
  mean: number,
  m2: number
): NormalizationParams {
  if (method === "minmax") {
    return {
      method: "minmax",
      maxAbs,
      mean: 0,
      std: 1,
      zeroVariance: count === 0 || maxAbs === 0,
    };
  }
  const std = count > 0 ? Math.sqrt(m2 / count) : 0;
  return {
    method: "zscore",
    maxAbs,
    mean,
    std,
    zeroVariance: count === 0 || std === 0,
  };
}

/**
 * Computes normalization parameters in a single O(N) pass without allocating
 * intermediate filtered arrays (Welford's online algorithm for z-score).
 */
export function computeNormalizationParams(
  rawValues: ArrayLike<number>,
  method: NormalizationMethod
): NormalizationParams {
  if (method === "none") {
    return { method: "none", maxAbs: 1, mean: 0, std: 1, zeroVariance: false };
  }

  let count = 0;
  let maxAbs = 0;
  let mean = 0;
  let m2 = 0;
  const len = rawValues.length;

  if (method === "minmax") {
    for (let i = 0; i < len; i++) {
      const v = rawValues[i];
      if (v - v !== 0) continue;
      count++;
      const absV = v < 0 ? -v : v;
      if (absV > maxAbs) maxAbs = absV;
    }
    return finalizeNormalizationParams(method, count, maxAbs, mean, m2);
  }

  for (let i = 0; i < len; i++) {
    const v = rawValues[i];
    if (v - v !== 0) continue;
    count++;
    const absV = v < 0 ? -v : v;
    if (absV > maxAbs) maxAbs = absV;
    const delta = v - mean;
    mean += delta / count;
    m2 += delta * (v - mean);
  }
  return finalizeNormalizationParams(method, count, maxAbs, mean, m2);
}

/**
 * Streams a table column directly through single-pass O(N) statistics without
 * allocating a temporary pre-expansion numeric array.
 */
export function computeNormalizationParamsFromColumn(
  rows: unknown[][],
  colIndex: number,
  method: NormalizationMethod
): NormalizationParams {
  if (method === "none") {
    return { method: "none", maxAbs: 1, mean: 0, std: 1, zeroVariance: false };
  }

  let count = 0;
  let maxAbs = 0;
  let mean = 0;
  let m2 = 0;
  const len = rows.length;

  if (method === "minmax") {
    for (let i = 0; i < len; i++) {
      const v = parseNumericCell(rows[i]?.[colIndex]);
      if (!Number.isFinite(v)) continue;
      count++;
      const absV = v < 0 ? -v : v;
      if (absV > maxAbs) maxAbs = absV;
    }
    return finalizeNormalizationParams(method, count, maxAbs, mean, m2);
  }

  for (let i = 0; i < len; i++) {
    const v = parseNumericCell(rows[i]?.[colIndex]);
    if (!Number.isFinite(v)) continue;
    count++;
    const absV = v < 0 ? -v : v;
    if (absV > maxAbs) maxAbs = absV;
    const delta = v - mean;
    mean += delta / count;
    m2 += delta * (v - mean);
  }
  return finalizeNormalizationParams(method, count, maxAbs, mean, m2);
}

/**
 * Builds a cache-validation signature for normalization parameters.
 * Incomplete metadata returns NaN fields so it never falsely matches a cached entry.
 */
export function getNormalizationSignature(
  method: NormalizationMethod,
  params?: NormalizationParams
): NormalizationParamsSignature {
  if (params && params.method === method) {
    return {
      method: params.method,
      maxAbs: params.maxAbs,
      mean: params.mean,
      std: params.std,
    };
  }
  if (method === "none") {
    return { method: "none", maxAbs: 1, mean: 0, std: 1 };
  }
  return { method, maxAbs: NaN, mean: NaN, std: NaN };
}

/**
 * Compares two normalization parameter signatures for exact cache validity.
 */
export function isNormalizationSignatureEqual(
  a?: NormalizationParamsSignature,
  b?: NormalizationParamsSignature
): boolean {
  return Boolean(
    a &&
      b &&
      a.method === b.method &&
      a.maxAbs === b.maxAbs &&
      a.mean === b.mean &&
      a.std === b.std
  );
}

/**
 * Applies precomputed normalization parameters to a single scalar value.
 */
export function normalizeScalar(
  value: number,
  params: NormalizationParams
): number {
  if (!Number.isFinite(value)) return NaN;
  if (params.method === "none") return value;
  if (params.zeroVariance) return 0;
  if (params.method === "minmax") return value / params.maxAbs;
  return (value - params.mean) / params.std;
}

/**
 * Normalizes an entire numeric sequence into a single compact Float64Array.
 */
export function applyNormalization(
  rawValues: ArrayLike<number>,
  params: NormalizationParams,
  out?: Float64Array
): Float64Array {
  const len = rawValues.length;
  const result = out ?? new Float64Array(len);

  if (params.method === "none") {
    for (let i = 0; i < len; i++) {
      const v = rawValues[i];
      result[i] = v - v === 0 ? v : NaN;
    }
    return result;
  }

  if (params.zeroVariance) {
    for (let i = 0; i < len; i++) {
      const v = rawValues[i];
      result[i] = v - v === 0 ? 0 : NaN;
    }
    return result;
  }

  if (params.method === "minmax") {
    const invMaxAbs = 1 / params.maxAbs;
    for (let i = 0; i < len; i++) {
      const v = rawValues[i];
      result[i] = v - v === 0 ? v * invMaxAbs : NaN;
    }
    return result;
  }

  const mean = params.mean;
  const invStd = 1 / params.std;
  for (let i = 0; i < len; i++) {
    const v = rawValues[i];
    result[i] = v - v === 0 ? (v - mean) * invStd : NaN;
  }
  return result;
}

/**
 * Recovers the original un-normalized value in O(1) using stored parameters.
 */
export function recoverRawValue(
  normValue: number,
  params?: NormalizationParams
): number {
  if (!Number.isFinite(normValue)) return NaN;
  if (!params || params.method === "none") return normValue;
  if (params.method === "minmax") {
    return params.zeroVariance ? 0 : normValue * params.maxAbs;
  }
  return params.zeroVariance ? params.mean : normValue * params.std + params.mean;
}

/**
 * Returns default positive/negative thresholds appropriate for a normalization method.
 */
export function getDefaultThresholdsForMethod(
  method: NormalizationMethod
): threshMap {
  if (method === "zscore") {
    return { pos: 1.5, neg: -1.5 };
  }
  return { ...defaultThresholds };
}

/**
 * Checks whether a value passes thresholds, matching backend isValueOk semantics.
 */
export function isValuePassingThreshold(
  value: number,
  thresh: threshMap
): boolean {
  if (!Number.isFinite(value)) return false;
  return value < 0 ? value < thresh.neg : value > thresh.pos;
}

/**
 * Two-pass exact-sized TypedArray index filter with zero intermediate array allocations.
 */
export function filterIndicesByThreshold(
  values: ArrayLike<number>,
  thresh: threshMap
): Int32Array {
  const len = values.length;
  const pos = thresh.pos;
  const neg = thresh.neg;
  let count = 0;

  for (let i = 0; i < len; i++) {
    const v = values[i];
    if (v - v === 0 && (v < 0 ? v < neg : v > pos)) {
      count++;
    }
  }

  const indices = new Int32Array(count);
  let k = 0;
  for (let i = 0; i < len; i++) {
    const v = values[i];
    if (v - v === 0 && (v < 0 ? v < neg : v > pos)) {
      indices[k++] = i;
    }
  }
  return indices;
}
