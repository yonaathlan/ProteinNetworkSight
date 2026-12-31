import { computeNodeScores } from "../scores";

describe("computeNodeScores", () => {
  test("computes Protein Deviation Score vs signed Final Score for single-vector nodes", () => {
    expect(computeNodeScores({ size: 2.0, linksWeights: 1.0 })).toEqual({
      proteinDeviationScore: 1.5,
      finalScore: 1.5,
      signedSum: 2.0,
    });

    // Negative single-vector value: |value| for deviation, signed value for Final Score
    expect(computeNodeScores({ size: -0.8, linksWeights: 1.2 })).toEqual({
      proteinDeviationScore: 1.0,
      finalScore: 0.2,
      signedSum: -0.8,
    });
  });

  test("uses signedSum and absSum for superposed nodes including +/- cancellation", () => {
    expect(
      computeNodeScores({
        size: 0.8,
        linksWeights: 1.0,
        signedSum: 0.2,
        absSum: 1.4,
        vectorValues: {
          V1: { value: 0.8, sign: 1 },
          V2: { value: -0.6, sign: -1 },
        },
      })
    ).toEqual({
      proteinDeviationScore: 1.2,
      finalScore: 0.6,
      signedSum: 0.2,
    });

    // Negative consensus preserves negative sign in Final Score
    expect(
      computeNodeScores({
        size: -0.8,
        linksWeights: 0.4,
        signedSum: -1.2,
        absSum: 1.2,
      })
    ).toEqual({
      proteinDeviationScore: 0.8,
      finalScore: -0.4,
      signedSum: -1.2,
    });

    // Exact +/- cancellation: signedSum === 0 while finalScore === linksWeights / 2
    expect(
      computeNodeScores({
        size: 0.8,
        linksWeights: 1.4,
        signedSum: 0,
        absSum: 1.6,
        vectorValues: {
          V1: { value: 0.8, sign: 1 },
          V2: { value: -0.8, sign: -1 },
        },
      })
    ).toEqual({
      proteinDeviationScore: 1.5,
      finalScore: 0.7,
      signedSum: 0,
    });
  });

  test("falls back to vectorValues when signedSum/absSum are absent and guards non-finite inputs", () => {
    expect(
      computeNodeScores({
        size: 0.5,
        linksWeights: 1.0,
        vectorValues: {
          V1: { value: 0.5, sign: 1 },
          V2: { value: -0.5, sign: -1 },
        },
      })
    ).toEqual({
      proteinDeviationScore: 1.0,
      finalScore: 0.5,
      signedSum: 0,
    });

    expect(computeNodeScores({ size: 1.5, linksWeights: NaN })).toEqual({
      proteinDeviationScore: null,
      finalScore: null,
      signedSum: 1.5,
    });

    expect(computeNodeScores({ size: NaN, linksWeights: 1.0 })).toEqual({
      proteinDeviationScore: null,
      finalScore: null,
      signedSum: null,
    });
    expect(computeNodeScores(null)).toEqual({
      proteinDeviationScore: null,
      finalScore: null,
      signedSum: null,
    });
  });
});
