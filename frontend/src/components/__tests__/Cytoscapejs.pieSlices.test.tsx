import React, { createRef } from "react";
import { act, render, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import type cytoscape from "cytoscape";
import { ICustomGraphData, ICustomNode } from "../../@types/graphs";
import { supportedSettings } from "../../common/GraphSettings";

jest.mock("idb-keyval", () => ({
  get: () => Promise.resolve(undefined),
  set: () => Promise.resolve(),
  keys: () => Promise.resolve([]),
}));

jest.mock("file-saver", () => ({
  saveAs: jest.fn(),
}));

jest.mock("little-state-machine", () => ({
  useStateMachine: () => ({
    state: {
      fileName: "pie_slices_test.csv",
      organism: { value: 9606, label: "Human" },
    },
    actions: {
      updateShowError: jest.fn(),
    },
  }),
}));

jest.mock("../Panel", () => () => null);
jest.mock("../ContextMenu", () => () => null);

let latestCy: cytoscape.Core | null = null;

jest.mock(
  "react-cytoscapejs",
  () => {
    const ReactLib = require("react");
    const cytoscapeLib = require("cytoscape");

    return class MockCytoscapeComponent extends ReactLib.Component<any> {
      private _cy: any = null;

      componentDidMount() {
        const cy = cytoscapeLib({
          headless: true,
          styleEnabled: true,
          elements: this.props.elements ?? [],
          style: this.props.stylesheet ?? [],
        });
        this._cy = cy;
        latestCy = cy;
        if (this.props.layout) {
          cy.layout(this.props.layout).run();
        }
        this.props.cy?.(cy);
      }

      componentDidUpdate(prevProps: any) {
        if (!this._cy || this._cy.destroyed()) return;
        if (
          prevProps.elements !== this.props.elements &&
          Array.isArray(this.props.elements)
        ) {
          this._cy.elements().remove();
          this._cy.add(this.props.elements);
        }
        if (prevProps.stylesheet !== this.props.stylesheet) {
          this._cy.style(this.props.stylesheet ?? []);
        }
        if (prevProps.layout !== this.props.layout && this.props.layout) {
          this._cy.layout(this.props.layout).run();
        }
        this.props.cy?.(this._cy);
      }

      componentWillUnmount() {
        this._cy?.destroy();
      }

      render() {
        return ReactLib.createElement("div", {
          "data-testid": "cytoscape-canvas",
        });
      }
    };
  },
  { virtual: true }
);

import CytoscapejsComponentself, {
  buildSeparatedPieAndBorderData,
} from "../Cytoscapejs";

const makeNode = (
  id: string,
  activeVectors: string[] | undefined,
  signs: number[],
  signConsensus?: "positive" | "negative" | "mixed"
): ICustomNode => {
  const vectorValues: Record<string, { value: number; sign: 1 | -1 | 0 }> = {};
  (activeVectors ?? []).forEach((vec, idx) => {
    const sign = (signs[idx] ?? 1) >= 0 ? 1 : -1;
    vectorValues[vec] = { value: sign * (idx + 1), sign };
  });

  return {
    id,
    string_name: id,
    info: "",
    color: "#0047AB",
    size: 2,
    drug: [],
    links: [],
    linksWeights: 0,
    activeVectors,
    overlapCount: activeVectors?.length ?? 0,
    signConsensus,
    vectorValues: activeVectors ? vectorValues : undefined,
  } as ICustomNode;
};

describe("Cytoscapejs superposed pie slice visual separation", () => {
  beforeEach(() => {
    latestCy = null;
  });

  test("keeps activeVectors.length <= 1 as solid circles and preserves borders", () => {
    const noVectorNode = makeNode("NO_VEC", undefined, []);
    const noVecPie = buildSeparatedPieAndBorderData(
      noVectorNode,
      "#0047AB",
      "#ff0000"
    );
    expect(noVecPie.pieSize).toBe("0%");
    expect(noVecPie.borderWidth).toBe(0);
    for (let i = 1; i <= 16; i++) {
      expect(noVecPie[`pie${i}Size`]).toBe(0);
    }

    const singleVectorNode = makeNode("ONE_VEC", ["G1"], [1], "positive");
    const singlePie = buildSeparatedPieAndBorderData(
      singleVectorNode,
      "#0047AB",
      "#ff0000"
    );
    expect(singlePie.pieSize).toBe("0%");
    expect(singlePie.borderWidth).toBe(1);
    expect(singlePie.borderStyle).toBe("solid");
    expect(singlePie.borderColor).toBe("#ffffff");
    for (let i = 1; i <= 16; i++) {
      expect(singlePie[`pie${i}Size`]).toBe(0);
    }
  });

  test("renders distinct adjacent shades and radial dividers for same-sign superposed nodes (k = 2..8)", () => {
    for (const k of [2, 3, 4, 5, 7, 8]) {
      const vectors = Array.from({ length: k }, (_, i) => `G${i + 1}`);
      const signs = Array.from({ length: k }, () => 1);
      const node = makeNode(`POS_${k}`, vectors, signs, "positive");

      const pie = buildSeparatedPieAndBorderData(node, "#0047AB", "#ff0000");
      expect(pie.pieSize).toBe("100%");
      expect(pie.borderWidth).toBe(3);
      expect(pie.borderStyle).toBe("solid");
      expect(pie.borderColor).toBe("#111827");

      const sliceColors: string[] = [];
      let totalPercent = 0;
      for (let i = 0; i < k; i++) {
        const sliceSlot = i * 2 + 1;
        const dividerSlot = i * 2 + 2;
        const sliceSize = Number(pie[`pie${sliceSlot}Size`]);
        const dividerSize = Number(pie[`pie${dividerSlot}Size`]);
        expect(sliceSize).toBeGreaterThan(0);
        expect(dividerSize).toBe(1.5);
        expect(pie[`pie${dividerSlot}Color`]).toBe("#ffffff");
        sliceColors.push(String(pie[`pie${sliceSlot}Color`]).toLowerCase());
        totalPercent += sliceSize + dividerSize;
      }

      expect(totalPercent).toBeLessThanOrEqual(100);
      expect(totalPercent).toBeGreaterThan(99.9);

      // Every adjacent pair around the circle (including wrap-around k-1 -> 0) must differ
      for (let i = 0; i < k; i++) {
        expect(sliceColors[i]).not.toBe(sliceColors[(i + 1) % k]);
      }
    }
  });

  test("supports k = 9..16 superposed slices without exceeding 16 slots while keeping adjacent shades distinct", () => {
    for (const k of [9, 10, 13, 16]) {
      const vectors = Array.from({ length: k }, (_, i) => `G${i + 1}`);
      const signs = Array.from({ length: k }, () => -1);
      const node = makeNode(`NEG_${k}`, vectors, signs, "negative");

      const pie = buildSeparatedPieAndBorderData(node, "#0047AB", "#ff0000");
      expect(pie.pieSize).toBe("100%");
      expect(pie.borderWidth).toBe(3);
      expect(pie.borderStyle).toBe("solid");
      expect(pie.borderColor).toBe("#111827");

      const sliceColors: string[] = [];
      let totalPercent = 0;
      for (let i = 0; i < k; i++) {
        const size = Number(pie[`pie${i + 1}Size`]);
        expect(size).toBeGreaterThan(0);
        sliceColors.push(String(pie[`pie${i + 1}Color`]).toLowerCase());
        totalPercent += size;
      }
      for (let i = k + 1; i <= 16; i++) {
        expect(pie[`pie${i}Size`]).toBe(0);
      }

      expect(totalPercent).toBeLessThanOrEqual(100);
      expect(totalPercent).toBeGreaterThan(99.9);

      for (let i = 0; i < k; i++) {
        expect(sliceColors[i]).not.toBe(sliceColors[(i + 1) % k]);
      }
    }
  });

  test("handles black and near-white base colors without collapsing adjacent slice shades", () => {
    const node = makeNode("MONO", ["G1", "G2", "G3"], [1, 1, -1], "mixed");
    const pie = buildSeparatedPieAndBorderData(node, "#000000", "#ffffff");
    expect(pie.pie1Color).not.toBe(pie.pie3Color);
    expect(String(pie.pie5Color).toLowerCase()).not.toBe("#ffffff");
    expect(pie.borderWidth).toBe(4);
    expect(pie.borderStyle).toBe("dashed");
    expect(pie.borderColor).toBe("#f9931f");
  });

  test("Cytoscapejs renders separated pie styles on superposed nodes and updates them on applyNodeColor", async () => {
    const graphData: ICustomGraphData = {
      nodes: [
        makeNode("SINGLE", ["G1"], [1], "positive"),
        makeNode("SAME_SIGN_3", ["G1", "G2", "G3"], [1, 1, 1], "positive"),
        makeNode("MIXED_2", ["G1", "G2"], [1, -1], "mixed"),
      ],
      links: [],
      drugs: {},
    };

    const cyComponentRef = createRef<any>();
    const { unmount } = render(
      <CytoscapejsComponentself
        ref={cyComponentRef}
        graphData={graphData}
        clickedVector="G1||G2||G3"
        alertLoading={jest.fn()}
      />
    );

    await waitFor(() => {
      expect(latestCy).not.toBeNull();
      expect(latestCy!.nodes().length).toBe(3);
    });

    const singleCyNode = latestCy!.getElementById("SINGLE");
    expect(singleCyNode.data("pieSize")).toBe("0%");
    expect(singleCyNode.style("pie-size")).toBe("0%");
    expect(singleCyNode.data("borderStyle")).toBe("solid");
    expect(singleCyNode.data("borderColor")).toBe("#ffffff");

    const sameSignCyNode = latestCy!.getElementById("SAME_SIGN_3");
    expect(sameSignCyNode.data("pieSize")).toBe("100%");
    expect(sameSignCyNode.style("pie-size")).toBe("100%");
    expect(sameSignCyNode.data("borderWidth")).toBe(3);
    expect(sameSignCyNode.data("borderStyle")).toBe("solid");
    expect(sameSignCyNode.data("borderColor")).toBe("#111827");

    // 3 slices + 3 white dividers in slots 1..6
    const c1 = sameSignCyNode.data("pie1Color");
    const c2 = sameSignCyNode.data("pie3Color");
    const c3 = sameSignCyNode.data("pie5Color");
    expect(c1).not.toBe(c2);
    expect(c2).not.toBe(c3);
    expect(c3).not.toBe(c1);
    expect(sameSignCyNode.data("pie2Color")).toBe("#ffffff");
    expect(sameSignCyNode.data("pie4Color")).toBe("#ffffff");
    expect(sameSignCyNode.data("pie6Color")).toBe("#ffffff");
    expect(sameSignCyNode.data("pie2Size")).toBe(1.5);

    const mixedCyNode = latestCy!.getElementById("MIXED_2");
    expect(mixedCyNode.data("pieSize")).toBe("100%");
    expect(mixedCyNode.data("borderWidth")).toBe(4);
    expect(mixedCyNode.data("borderStyle")).toBe("dashed");
    expect(mixedCyNode.data("borderColor")).toBe("#f9931f");

    // Changing positive color via component imperative handle preserves slice separation
    act(() => {
      cyComponentRef.current.applyNodeColor("pos", supportedSettings.nodeColors.green);
    });

    const updatedC1 = sameSignCyNode.data("pie1Color");
    const updatedC2 = sameSignCyNode.data("pie3Color");
    const updatedC3 = sameSignCyNode.data("pie5Color");
    expect(updatedC1.toLowerCase()).toBe(supportedSettings.nodeColors.green);
    expect(updatedC1).not.toBe(updatedC2);
    expect(updatedC2).not.toBe(updatedC3);
    expect(updatedC3).not.toBe(updatedC1);
    expect(sameSignCyNode.data("pie2Color")).toBe("#ffffff");
    expect(mixedCyNode.data("borderStyle")).toBe("dashed");
    expect(mixedCyNode.data("borderColor")).toBe("#f9931f");

    unmount();
  });
});
