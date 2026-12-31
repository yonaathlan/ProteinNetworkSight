import { ICustomNode } from "../@types/graphs";

export interface NodeScores {
  proteinDeviationScore: number | null;
  finalScore: number | null;
  signedSum: number | null;
}

/**
 * Computes the unsigned Protein Deviation Score (using |value| or sum of
 * |values| in superpose), the signed Final Score (allowing +/- cancellation),
 * and the raw net vector Signed Sum (without abs and without linksWeights).
 */
export function computeNodeScores(
  node:
    | Pick<
        ICustomNode,
        "size" | "linksWeights" | "vectorValues" | "signedSum" | "absSum"
      >
    | null
    | undefined
): NodeScores {
  if (!node) {
    return { proteinDeviationScore: null, finalScore: null, signedSum: null };
  }

  const vectorEntries = node.vectorValues
    ? Object.values(node.vectorValues).filter(
        (entry) => entry && Number.isFinite(entry.value)
      )
    : [];

  let signedComponent: number | null;
  if (node.signedSum !== undefined && Number.isFinite(node.signedSum)) {
    signedComponent = node.signedSum;
  } else if (vectorEntries.length > 0) {
    const summedSigned = vectorEntries.reduce(
      (sum, entry) => sum + entry.value,
      0
    );
    signedComponent = Number.isFinite(summedSigned) ? summedSigned : null;
  } else if (Number.isFinite(node.size)) {
    signedComponent = node.size;
  } else {
    signedComponent = null;
  }

  const signedSum =
    signedComponent !== null && Number.isFinite(signedComponent)
      ? Number(signedComponent.toFixed(3))
      : null;

  if (
    !Number.isFinite(node.linksWeights) ||
    !Number.isFinite(node.size) ||
    signedComponent === null
  ) {
    return { proteinDeviationScore: null, finalScore: null, signedSum };
  }

  let absComponent: number | null;
  if (node.absSum !== undefined && Number.isFinite(node.absSum)) {
    absComponent = node.absSum;
  } else if (vectorEntries.length > 0) {
    const summedAbs = vectorEntries.reduce(
      (sum, entry) => sum + Math.abs(entry.value),
      0
    );
    absComponent = Number.isFinite(summedAbs) ? summedAbs : null;
  } else {
    absComponent = Math.abs(node.size);
  }

  const avgDeviation =
    absComponent !== null ? (node.linksWeights + absComponent) / 2 : null;
  const avgFinal = (node.linksWeights + signedComponent) / 2;

  return {
    proteinDeviationScore:
      avgDeviation !== null && Number.isFinite(avgDeviation)
        ? Number(avgDeviation.toFixed(3))
        : null,
    finalScore: Number.isFinite(avgFinal)
      ? Number(avgFinal.toFixed(3))
      : null,
    signedSum,
  };
}
