import {
  applyNormalization,
  computeNormalizationParams,
  computeNormalizationParamsFromColumn,
  filterIndicesByThreshold,
  getNormalizationSignature,
  isNormalizationSignatureEqual,
  isValuePassingThreshold,
  parseNumericCell,
  recoverRawValue,
} from "../normalization";

describe("normalization module", () => {
  test("parseNumericCell handles empty, NA, null, whitespace-trimmed numbers, and zero", () => {
    expect(Number.isNaN(parseNumericCell(""))).toBe(true);
    expect(Number.isNaN(parseNumericCell("NA"))).toBe(true);
    expect(Number.isNaN(parseNumericCell(null))).toBe(true);
    expect(Number.isNaN(parseNumericCell(undefined))).toBe(true);
    expect(Number.isNaN(parseNumericCell(Infinity))).toBe(true);
    expect(parseNumericCell(" -0.25 ")).toBeCloseTo(-0.25);
    expect(parseNumericCell(0)).toBe(0);
  });

  test("pre-expansion stats are invariant to alias row duplication", () => {
    const preExpansionParams = computeNormalizationParams([1, 2, 4], "zscore");
    const preFromCol = computeNormalizationParamsFromColumn(
      [
        ["A;B", 1],
        ["C", 2],
        ["D", 4],
      ],
      1,
      "zscore"
    );
    expect(preFromCol).toEqual(preExpansionParams);

    const expandedNorm = applyNormalization([1, 1, 2, 4], preExpansionParams);
    expect(expandedNorm[0]).toBeCloseTo(expandedNorm[1], 12);
    expect(recoverRawValue(expandedNorm[0], preExpansionParams)).toBeCloseTo(1, 12);
    expect(recoverRawValue(expandedNorm[2], preExpansionParams)).toBeCloseTo(2, 12);
    expect(recoverRawValue(expandedNorm[3], preExpansionParams)).toBeCloseTo(4, 12);

    const skewedPostParams = computeNormalizationParams([1, 1, 2, 4], "zscore");
    expect(skewedPostParams.mean).not.toBeCloseTo(preExpansionParams.mean, 6);
  });

  test("signed min-max preserves sign and zero", () => {
    const raw = [-2, 0, 4];
    const params = computeNormalizationParams(raw, "minmax");
    const norm = applyNormalization(raw, params);

    expect(Array.from(norm)).toEqual([-0.5, 0, 1]);
    expect(recoverRawValue(norm[0], params)).toBeCloseTo(-2, 12);
    expect(recoverRawValue(norm[1], params)).toBeCloseTo(0, 12);
    expect(recoverRawValue(norm[2], params)).toBeCloseTo(4, 12);
  });

  test("zero-variance vectors map to 0 under zscore and recover raw constants in O(1)", () => {
    const constFive = [5, 5, 5];
    const p5 = computeNormalizationParams(constFive, "zscore");
    expect(p5.zeroVariance).toBe(true);
    const n5 = applyNormalization(constFive, p5);
    expect(Array.from(n5)).toEqual([0, 0, 0]);
    expect(recoverRawValue(n5[0], p5)).toBe(5);

    const zeros = [0, 0, 0];
    const p0 = computeNormalizationParams(zeros, "zscore");
    expect(p0.zeroVariance).toBe(true);
    const n0 = applyNormalization(zeros, p0);
    expect(Array.from(n0)).toEqual([0, 0, 0]);
    expect(recoverRawValue(n0[0], p0)).toBe(0);
  });

  test("recoverRawValue round-trips none, minmax, zscore, and NaN", () => {
    const pNone = computeNormalizationParams([3, -7], "none");
    expect(recoverRawValue(3, pNone)).toBe(3);
    expect(Number.isNaN(recoverRawValue(NaN, pNone))).toBe(true);

    const pMinMax = computeNormalizationParams([-8, 4], "minmax");
    expect(recoverRawValue(-1, pMinMax)).toBeCloseTo(-8, 12);
    expect(Number.isNaN(recoverRawValue(NaN, pMinMax))).toBe(true);

    const pZ = computeNormalizationParams([10, 20, 30], "zscore");
    const zNorm = applyNormalization([10, 20, 30], pZ);
    expect(recoverRawValue(zNorm[0], pZ)).toBeCloseTo(10, 12);
    expect(recoverRawValue(zNorm[1], pZ)).toBeCloseTo(20, 12);
    expect(recoverRawValue(zNorm[2], pZ)).toBeCloseTo(30, 12);
    expect(Number.isNaN(recoverRawValue(NaN, pZ))).toBe(true);
  });

  test("normalization signature helpers detect any metadata mismatch", () => {
    const params = computeNormalizationParams([1, 2, 3], "zscore");
    const sig1 = getNormalizationSignature("zscore", params);
    const sig2 = getNormalizationSignature("zscore", { ...params });

    expect(isNormalizationSignatureEqual(sig1, sig2)).toBe(true);
    expect(isNormalizationSignatureEqual(sig1, { ...sig2, method: "minmax" })).toBe(false);
    expect(isNormalizationSignatureEqual(sig1, { ...sig2, maxAbs: 99 })).toBe(false);
    expect(isNormalizationSignatureEqual(sig1, { ...sig2, mean: 99 })).toBe(false);
    expect(isNormalizationSignatureEqual(sig1, { ...sig2, std: 99 })).toBe(false);
    expect(isNormalizationSignatureEqual(getNormalizationSignature("zscore"), sig1)).toBe(false);
  });

  test("isValuePassingThreshold and filterIndicesByThreshold reject NaN and match backend semantics", () => {
    const thresh = { pos: 0.5, neg: -0.5 };
    expect(isValuePassingThreshold(NaN, thresh)).toBe(false);
    expect(isValuePassingThreshold(Infinity, thresh)).toBe(false);
    expect(isValuePassingThreshold(0.5, thresh)).toBe(false);
    expect(isValuePassingThreshold(-0.5, thresh)).toBe(false);
    expect(isValuePassingThreshold(0.51, thresh)).toBe(true);
    expect(isValuePassingThreshold(-0.51, thresh)).toBe(true);

    const vals = new Float64Array([NaN, 0.2, 0.8, -0.5, -0.9, Infinity, 1.2]);
    const idx = filterIndicesByThreshold(vals, thresh);
    expect(idx).toBeInstanceOf(Int32Array);
    expect(Array.from(idx)).toEqual([2, 4, 6]);
  });

  test("1,000,000-element deterministic benchmark & TypedArray memory check", () => {
    const N = 1_000_000;
    const raw = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      raw[i] = i % 10 === 9 ? NaN : (i % 10) - 4;
    }

    const t0 = performance.now();
    const zParams = computeNormalizationParams(raw, "zscore");
    const zNorm = applyNormalization(raw, zParams);
    const zPassing = filterIndicesByThreshold(zNorm, { pos: 1.5, neg: -1.5 });

    const mParams = computeNormalizationParams(raw, "minmax");
    const mNorm = applyNormalization(raw, mParams);
    const mPassing = filterIndicesByThreshold(mNorm, { pos: 0.6, neg: -0.6 });
    const elapsedMs = performance.now() - t0;

    expect(zNorm).toBeInstanceOf(Float64Array);
    expect(zNorm.length).toBe(N);
    expect(zNorm.byteLength).toBe(8_000_000);
    expect(zPassing).toBeInstanceOf(Int32Array);
    expect(zPassing.length).toBe(200_000);

    expect(mPassing).toBeInstanceOf(Int32Array);
    expect(mPassing.length).toBe(400_000);

    expect(Math.abs(zParams.mean)).toBeLessThan(1e-12);
    expect(Math.abs(zParams.std - Math.sqrt(20 / 3))).toBeLessThan(1e-12);
    expect(mParams.maxAbs).toBe(4);

    for (const sampleIdx of [0, 4, 8, 9, 123_450, 999_999]) {
      const recovered = recoverRawValue(zNorm[sampleIdx], zParams);
      if (Number.isNaN(raw[sampleIdx])) {
        expect(Number.isNaN(recovered)).toBe(true);
      } else {
        expect(Math.abs(recovered - raw[sampleIdx])).toBeLessThan(1e-12);
      }
    }

    expect(elapsedMs).toBeLessThan(2000);
  });
});
