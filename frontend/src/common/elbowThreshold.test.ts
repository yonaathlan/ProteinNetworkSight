import {
  find_tails_geometric,
  isG0Header,
  tail_proteins,
} from "./elbowThreshold";

describe("elbowThreshold geometric elbow thresholding", () => {
  test("n < 10 falls back to default thresholds for standard vectors and finite upper sentinel for G0", () => {
    const small = [0.5, -0.4, 0.2, -0.1, 0.05];
    expect(find_tails_geometric(small)).toEqual({ pos: 0.08, neg: -0.08 });

    const g0Small = tail_proteins(small, true);
    expect(g0Small.thresholds.neg).toBe(-0.08);
    expect(Number.isFinite(g0Small.thresholds.pos)).toBe(true);
    expect(g0Small.thresholds.pos).toBeGreaterThan(0.5);
    expect(g0Small.posIndices).toEqual([]);
    expect(g0Small.negIndices).toEqual([1, 3]);
  });

  test("ignores non-finite values (NaN, Infinity, -Infinity) cleanly", () => {
    const vals = [
      NaN,
      Infinity,
      -Infinity,
      ...Array.from({ length: 20 }, (_, i) => (i - 10) * 0.1),
    ];
    const res = tail_proteins(vals);
    expect(Number.isFinite(res.thresholds.pos)).toBe(true);
    expect(Number.isFinite(res.thresholds.neg)).toBe(true);
    expect(res.thresholds.pos).toBeGreaterThanOrEqual(0);
    expect(res.thresholds.neg).toBeLessThanOrEqual(0);
    expect(res.selectedIndices.every((idx) => idx >= 3)).toBe(true);
  });

  test("recovers geometric elbow within 0.5% to 20.0% tail bounds for n = 200", () => {
    const n = 200;
    const values = new Float64Array(n);
    // 10 steep positive outliers (5%), 10 steep negative outliers (5%), 180 near-zero bulk
    for (let i = 0; i < 10; i++) {
      values[i] = 10 - i * 0.7; // 10.0 down to 3.7
    }
    for (let i = 10; i < 190; i++) {
      values[i] = ((i - 100) / 90) * 0.05; // [-0.05, +0.05]
    }
    for (let i = 190; i < 200; i++) {
      values[i] = -10 + (i - 190) * 0.7; // -10.0 up to -3.7
    }

    const res = tail_proteins(values);
    expect(res.thresholds.pos).toBeGreaterThanOrEqual(0.04);
    expect(res.thresholds.pos).toBeLessThan(4.5);
    expect(res.thresholds.neg).toBeLessThanOrEqual(-0.04);
    expect(res.thresholds.neg).toBeGreaterThan(-4.5);

    const minTailCount = Math.max(1, Math.ceil(0.005 * n));
    const maxTailCount = Math.floor(0.2 * n);
    expect(res.posIndices.length).toBeGreaterThanOrEqual(minTailCount);
    expect(res.posIndices.length).toBeLessThanOrEqual(maxTailCount);
    expect(res.negIndices.length).toBeGreaterThanOrEqual(minTailCount);
    expect(res.negIndices.length).toBeLessThanOrEqual(maxTailCount);
  });

  test("handles flat tails and single-sign vectors with finite neg <= 0 <= pos", () => {
    const allPositive = new Float64Array(100).map((_, i) => i + 1);
    const posRes = tail_proteins(allPositive);
    expect(Number.isFinite(posRes.thresholds.pos)).toBe(true);
    expect(Number.isFinite(posRes.thresholds.neg)).toBe(true);
    expect(posRes.thresholds.neg).toBeLessThanOrEqual(0);
    expect(posRes.thresholds.pos).toBeGreaterThanOrEqual(0);
    expect(posRes.negIndices).toEqual([]);

    const allNegative = new Float64Array(100).map((_, i) => -(i + 1));
    const negRes = tail_proteins(allNegative);
    expect(Number.isFinite(negRes.thresholds.pos)).toBe(true);
    expect(Number.isFinite(negRes.thresholds.neg)).toBe(true);
    expect(negRes.thresholds.pos).toBe(0);
    expect(negRes.posIndices).toEqual([]);

    const constant = new Float64Array(50).fill(2.5);
    const flatRes = tail_proteins(constant);
    expect(Number.isFinite(flatRes.thresholds.pos)).toBe(true);
    expect(Number.isFinite(flatRes.thresholds.neg)).toBe(true);
    expect(flatRes.thresholds.neg).toBeLessThanOrEqual(0);
    expect(flatRes.thresholds.pos).toBeGreaterThanOrEqual(0);
  });

  test("isG0Header and is_g0=true suppress positive selections while keeping finite pos > max and non-empty negIndices", () => {
    expect(isG0Header("G0")).toBe(true);
    expect(isG0Header("g0")).toBe(true);
    expect(isG0Header(" g0 ")).toBe(true);
    expect(isG0Header("G1")).toBe(false);
    expect(isG0Header("G00")).toBe(false);

    const n = 100;
    const values = new Float64Array(n);
    for (let i = 0; i < 5; i++) values[i] = 5.0 - i * 0.5;
    for (let i = 5; i < 95; i++) values[i] = ((i - 50) / 45) * 0.02;
    for (let i = 95; i < 100; i++) values[i] = -5.0 + (i - 95) * 0.5;

    const g0Res = tail_proteins(values, isG0Header("g0"));
    expect(Number.isFinite(g0Res.thresholds.pos)).toBe(true);
    expect(g0Res.thresholds.pos).toBeGreaterThan(5.0);
    expect(g0Res.posIndices).toEqual([]);
    expect(g0Res.negIndices.length).toBeGreaterThan(0);
    expect(g0Res.selectedIndices).toEqual(g0Res.negIndices);
  });
});
