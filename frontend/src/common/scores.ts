import { ICustomNode } from "../@types/graphs";

export interface NodeScores {
  proteinDeviationScore: number | null;
  finalScore: number | null;
}

/**
 * Computes both the unsigned Protein Deviation Score (using |value| or sum of
 * |values| in superpose) and the signed Final Score (allowing +/- cancellation).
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
  if (
    !node ||
    !Number.isFinite(node.linksWeights) ||
    !Number.isFinite(node.size)
  ) {
    return { proteinDeviationScore: null, finalScore: null };
  }

  const vectorEntries = node.vectorValues
    ? Object.values(node.vectorValues).filter(
        (entry) => entry && Number.isFinite(entry.value)
      )
    : [];

  let absComponent: number;
  if (node.absSum !== undefined && Number.isFinite(node.absSum)) {
    absComponent = node.absSum;
  } else if (vectorEntries.length > 0) {
    absComponent = vectorEntries.reduce(
      (sum, entry) => sum + Math.abs(entry.value),
      0
    );
  } else {
    absComponent = Math.abs(node.size);
  }

  let signedComponent: number;
  if (node.signedSum !== undefined && Number.isFinite(node.signedSum)) {
    signedComponent = node.signedSum;
  } else if (vectorEntries.length > 0) {
    signedComponent = vectorEntries.reduce(
      (sum, entry) => sum + entry.value,
      0
    );
  } else {
    signedComponent = node.size;
  }

  return {
    proteinDeviationScore: Number(
      ((node.linksWeights + absComponent) / 2).toFixed(3)
    ),
    finalScore: Number(((node.linksWeights + signedComponent) / 2).toFixed(3)),
  };
}
