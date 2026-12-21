import cytoscape from "cytoscape";
import { CyLayout } from "../cy_layout";

describe("BUG-19: CyLayout (LCSL) multi-cluster head tracking and zero linksWeights statistics", () => {
  test("BUG-19a: multi-cluster lcsl layout marks head in addedNodes and produces finite non-NaN positions", () => {
    const cy = cytoscape({
      headless: true,
      elements: [
        // Cluster 0: head H0 with a self-loop edge
        { data: { id: "H0", linksWeights: 10, size: 24 } },
        { data: { id: "e_self", source: "H0", target: "H0" } },
        // Cluster 1: B - C
        { data: { id: "B", linksWeights: 5, size: 24 } },
        { data: { id: "C", linksWeights: 2, size: 24 } },
        { data: { id: "e_bc", source: "B", target: "C" } },
      ],
    });

    try {
      const layout = new (CyLayout as any)({
        name: "lcsl",
        eles: cy.elements(),
        cy,
      });

      const clusters = layout.calcLayerdClusters();
      const { outerSpacingFactor, innerSpacingFactors } =
        layout.getSpacingFactors(clusters);
      const positions = layout.getPositions(
        clusters,
        { x: 0, y: 0 },
        outerSpacingFactor,
        innerSpacingFactors
      );

      // Head H0 must not be re-added as a non-zero layer neighbor of itself
      const cluster0Layer1 = clusters[0].layers.get(1);
      const duplicateHeadInLayer1 =
        cluster0Layer1?.nodes.some((n: any) => n.id() === "H0") ?? false;
      expect(duplicateHeadInLayer1).toBe(false);

      // Every node must have finite coordinates (not NaN from divide-by-zero / index -1)
      for (const id of ["H0", "B", "C"]) {
        expect(positions[id]).toBeDefined();
        expect(Number.isFinite(positions[id].x)).toBe(true);
        expect(Number.isFinite(positions[id].y)).toBe(true);
      }
    } finally {
      cy.destroy();
    }
  });

  test("BUG-19b: getStatistics includes nodes with linksWeights === 0 when computing std", () => {
    const cy = cytoscape({
      headless: true,
      elements: [
        { data: { id: "N0", linksWeights: 0, size: 24 } },
        { data: { id: "N4", linksWeights: 4, size: 24 } },
      ],
    });

    try {
      const layout = new (CyLayout as any)({
        name: "lcsl",
        eles: cy.elements(),
        cy,
      });

      const nodes = cy.nodes().toArray();
      const stats = layout.getStatistics(nodes);

      // Values are [0, 4]: mean = 2, population std = sqrt(((0-2)^2 + (4-2)^2) / 2) = 2
      expect(stats.avg).toBeCloseTo(2, 5);
      expect(stats.std).toBeCloseTo(2, 5);
    } finally {
      cy.destroy();
    }
  });
});
