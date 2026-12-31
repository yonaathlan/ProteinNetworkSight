import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import cytoscape from "cytoscape";
import { ImpactResponse } from "../@types/impact";
import { OptimizerResponse } from "../@types/optimizer";
import { supportedSettings } from "../common/GraphSettings";

jest.mock("idb-keyval", () => ({
  get: () => Promise.resolve(undefined),
  set: () => Promise.resolve(),
  update: () => Promise.resolve(),
  keys: () => Promise.resolve([]),
}));

jest.mock("file-saver", () => ({
  saveAs: jest.fn(),
}));

jest.mock(
  "react-cytoscapejs",
  () => () => null,
  { virtual: true }
);

let capturedGraphProps: any = null;
let capturedGraphBarProps: any = null;
const mockGetGraphOfVector = jest.fn();
const mockSimulateImpact = jest.fn();
const mockOptimizeTargets = jest.fn();

jest.mock("./Cytoscapejs", () => {
  const actual = jest.requireActual("./Cytoscapejs");
  const ReactLib = require("react");
  return {
    ...actual,
    __esModule: true,
    default: ReactLib.forwardRef((props: any, _ref: any) => {
      capturedGraphProps = props;
      return ReactLib.createElement("div", {
        "data-testid": "cytoscape-graph",
      });
    }),
  };
});

jest.mock("../common/Helpers", () => ({
  getMod: () => "",
  getGraphOfVector: (...args: any[]) => mockGetGraphOfVector(...args),
  getSuperposedGraph: jest.fn(),
}));

jest.mock("../common/impact", () => {
  const actual = jest.requireActual("../common/impact");
  return {
    ...actual,
    simulateImpact: (...args: any[]) => mockSimulateImpact(...args),
  };
});

jest.mock("../common/optimizer", () => {
  const actual = jest.requireActual("../common/optimizer");
  return {
    ...actual,
    optimizeTargets: (...args: any[]) => mockOptimizeTargets(...args),
  };
});

jest.mock("../bars/VectorsButtons", () => () => (
  <div data-testid="vectors-buttons" />
));
jest.mock("../bars/GraphBar", () => (props: any) => {
  capturedGraphBarProps = props;
  return <div data-testid="graph-bar" />;
});
jest.mock("../components/Loading", () => () => (
  <div data-testid="loading-component" />
));
jest.mock("../components/Table", () => () => (
  <div data-testid="table-component" />
));
jest.mock("../components/ErrorScreen", () => () => (
  <div data-testid="error-screen" />
));
jest.mock("../components/tooManyPopUp", () => () => (
  <div data-testid="too-many-popup" />
));

jest.mock("little-state-machine", () => {
  const ReactLib = require("react");
  return {
    useStateMachine: () => {
      const [state, setState] = ReactLib.useState({
        fileName: "cascade_test.csv",
        organism: { value: 9606, label: "Human" },
        vectorsHeaders: ["V1"],
        thresholds: { V1: { pos: 0.1, neg: -0.1 } },
        scoreThreshold: 0.4,
        tooManyModal: { V1: 0 },
        isLoading: false,
      });

      const actions = ReactLib.useMemo(
        () => ({
          updateIsLoading: (payload: { isLoading: boolean }) =>
            setState((prev: any) => ({ ...prev, isLoading: payload.isLoading })),
          updateShowError: jest.fn(),
          updateThresholds: (payload: { thresholds: any }) =>
            setState((prev: any) => ({ ...prev, thresholds: payload.thresholds })),
          updateTooManyModal: (payload: { tooManyModal: any }) =>
            setState((prev: any) => ({
              ...prev,
              tooManyModal: payload.tooManyModal,
            })),
          updateImpactResult: (payload: { impactResult: any }) =>
            setState((prev: any) => ({
              ...prev,
              impactResult: payload.impactResult,
            })),
          updateOptimizerResult: (payload: { optimizerResult: any }) =>
            setState((prev: any) => ({
              ...prev,
              optimizerResult: payload.optimizerResult,
            })),
        }),
        []
      );

      return { state, actions };
    },
  };
});

import Result, { mapVectorToHeader } from "../steps/ResultS";
import Panel from "./Panel";
import {
  applyCascadeClassesToCy,
  applyOptimizerClassesToCy,
  buildSeparatedPieAndBorderData,
  CASCADE_STYLES,
  CytoscapeStyle,
  hasValidPresetPositions,
  isViewportShowingNodes,
  OPTIMIZER_STYLES,
  resolveNodeFillColor,
  updateEdgeOpacityInStyles,
} from "./Cytoscapejs";
import { buildNodePieAndBorderData } from "../common/superposition";

describe("Cytoscape cascade visualization and style helpers", () => {
  test("updateEdgeOpacityInStyles updates edge opacity and preserves all cascade styles", () => {
    const initialStyles: CytoscapeStyle[] = [
      { selector: "node", style: { "background-color": "data(color)" } },
      {
        selector: "edge",
        style: {
          "line-color": "data(color)",
          opacity: supportedSettings.opacities.NORMAL,
        },
      },
      ...CASCADE_STYLES,
    ];

    const updated = updateEdgeOpacityInStyles(
      initialStyles,
      supportedSettings.opacities.LOW
    );

    expect(updated[0]).toBe(initialStyles[0]);
    expect(updated[1].selector).toBe("edge");
    expect(updated[1].style.opacity).toBe(supportedSettings.opacities.LOW);
    expect(updated.slice(2).map((s) => s.selector)).toEqual(
      CASCADE_STYLES.map((s) => s.selector)
    );
    expect(updated.length).toBe(2 + CASCADE_STYLES.length);
  });

  test("applyCascadeClassesToCy highlights hops/edges without mutating Sprint 1 pie/border data and clears cleanly", () => {
    const cy = cytoscape({
      headless: true,
      styleEnabled: true,
      elements: [
        {
          data: {
            id: "SEED",
            color: "#f9931f",
            pie1Size: 48.5,
            pie1Color: "#0047AB",
            borderWidth: "3px",
            borderStyle: "dashed",
            borderColor: "#111827",
          },
        },
        { data: { id: "N1", color: "#0047AB" } },
        { data: { id: "N2", color: "#0047AB" } },
        { data: { id: "N3", color: "#0047AB" } },
        { data: { id: "OTHER", color: "#ff0000" } },
        { data: { id: "E_SEED_N1", source: "SEED", target: "N1" } },
        { data: { id: "E_N1_N2", source: "N1", target: "N2" } },
        { data: { id: "E_N2_N3", source: "N2", target: "N3" } },
        { data: { id: "E_OTHER", source: "N1", target: "OTHER" } },
      ],
    });

    const impactResult: ImpactResponse = {
      seeds: ["SEED"],
      params: { gamma: 0.7, min_impact: 0.15, max_hops: 3 },
      collapseScore: 62.5,
      impactedCount: 4,
      totalActiveWeight: 5,
      impactedWeight: 3.125,
      hops: {},
      impactedByNode: {
        SEED: {
          id: "SEED",
          hop: 0,
          impact: 1,
          weight: 1,
          path: [{ node: "SEED", edgeScore: null }],
        },
        N1: {
          id: "N1",
          hop: 1,
          impact: 0.63,
          weight: 1,
          path: [
            { node: "SEED", edgeScore: null },
            { node: "N1", edgeScore: 0.9 },
          ],
        },
        N2: {
          id: "N2",
          hop: 2,
          impact: 0.4,
          weight: 1,
          path: [
            { node: "SEED", edgeScore: null },
            { node: "N1", edgeScore: 0.9 },
            { node: "N2", edgeScore: 0.9 },
          ],
        },
        N3: {
          id: "N3",
          hop: 3,
          impact: 0.25,
          weight: 1,
          path: [
            { node: "SEED", edgeScore: null },
            { node: "N1", edgeScore: 0.9 },
            { node: "N2", edgeScore: 0.9 },
            { node: "N3", edgeScore: 0.9 },
          ],
        },
      },
    };

    applyCascadeClassesToCy(cy, impactResult);

    expect(cy.$("#SEED").hasClass("cascade-seed")).toBe(true);
    expect(cy.$("#N1").hasClass("cascade-hop-1")).toBe(true);
    expect(cy.$("#N2").hasClass("cascade-hop-2")).toBe(true);
    expect(cy.$("#N3").hasClass("cascade-hop-3")).toBe(true);
    expect(cy.$("#OTHER").hasClass("cascade-dimmed")).toBe(true);

    expect(cy.$("#E_SEED_N1").hasClass("cascade-edge-active")).toBe(true);
    expect(cy.$("#E_N1_N2").hasClass("cascade-edge-active")).toBe(true);
    expect(cy.$("#E_N2_N3").hasClass("cascade-edge-active")).toBe(true);
    expect(cy.$("#E_OTHER").hasClass("cascade-edge-dimmed")).toBe(true);

    // Sprint 1 pie and border data remain untouched
    const seedNode = cy.$("#SEED");
    expect(seedNode.data("color")).toBe("#f9931f");
    expect(seedNode.data("pie1Size")).toBe(48.5);
    expect(seedNode.data("pie1Color")).toBe("#0047AB");
    expect(seedNode.data("borderWidth")).toBe("3px");
    expect(seedNode.data("borderStyle")).toBe("dashed");
    expect(seedNode.data("borderColor")).toBe("#111827");

    // Clearing removes all cascade classes
    applyCascadeClassesToCy(cy, null);
    cy.nodes().forEach((n) => {
      expect(n.hasClass("cascade-seed")).toBe(false);
      expect(n.hasClass("cascade-hop-1")).toBe(false);
      expect(n.hasClass("cascade-hop-2")).toBe(false);
      expect(n.hasClass("cascade-hop-3")).toBe(false);
      expect(n.hasClass("cascade-dimmed")).toBe(false);
    });
    cy.edges().forEach((e) => {
      expect(e.hasClass("cascade-edge-active")).toBe(false);
      expect(e.hasClass("cascade-edge-dimmed")).toBe(false);
    });

    cy.destroy();
  });

  test("updateEdgeOpacityInStyles preserves both CASCADE_STYLES and OPTIMIZER_STYLES", () => {
    const initialStyles: CytoscapeStyle[] = [
      { selector: "node", style: { "background-color": "data(color)" } },
      {
        selector: "edge",
        style: {
          "line-color": "data(color)",
          opacity: supportedSettings.opacities.NORMAL,
        },
      },
      ...CASCADE_STYLES,
      ...OPTIMIZER_STYLES,
    ];

    const updated = updateEdgeOpacityInStyles(
      initialStyles,
      supportedSettings.opacities.LOW
    );

    expect(updated[1].style.opacity).toBe(supportedSettings.opacities.LOW);
    expect(updated.slice(2).map((s) => s.selector)).toEqual([
      ...CASCADE_STYLES.map((s) => s.selector),
      ...OPTIMIZER_STYLES.map((s) => s.selector),
    ]);
  });

  test("applyOptimizerClassesToCy and applyCascadeClassesToCy compose cleanly without overwriting each other or Sprint 1 data", () => {
    const cy = cytoscape({
      headless: true,
      styleEnabled: true,
      elements: [
        {
          data: {
            id: "BOTH",
            color: "#f9931f",
            pie1Size: 50,
            pie1Color: "#0047AB",
            borderWidth: "3px",
            borderStyle: "dashed",
            borderColor: "#111827",
          },
        },
        { data: { id: "UNCON", color: "#0047AB" } },
        { data: { id: "DRUG", color: "#0047AB" } },
        { data: { id: "EX", color: "#ff0000" } },
        { data: { id: "E1", source: "BOTH", target: "DRUG" } },
      ],
    });

    const impactResult: ImpactResponse = {
      seeds: ["BOTH"],
      params: { propagation_mode: "decay", gamma: 0.7, min_impact: 0.15, max_hops: 3 },
      collapseScore: 50,
      impactedCount: 2,
      totalActiveWeight: 4,
      impactedWeight: 2,
      hops: {},
      impactedByNode: {
        BOTH: { id: "BOTH", hop: 0, impact: 1, weight: 1, path: [{ node: "BOTH", edgeScore: null }] },
        DRUG: { id: "DRUG", hop: 1, impact: 0.6, weight: 1, path: [{ node: "BOTH", edgeScore: null }, { node: "DRUG", edgeScore: 0.9 }] },
      },
    };

    const optimizerResult: OptimizerResponse = {
      params: {
        propagation_mode: "decay",
        gamma: 0.7,
        min_impact: 0.15,
        max_hops: 3,
        max_targets: 2,
        excluded_ids: ["EX"],
      },
      totalActiveWeight: 4,
      nodeCount: 4,
      druggableNodeCount: 2,
      unconstrained: {
        targets: [],
        targetIds: ["BOTH", "UNCON"],
        targetCount: 2,
        collapseScore: 75,
        impactedWeight: 3,
        impactedCount: 3,
        solver: "branch_and_bound",
      },
      druggableConstrained: {
        targets: [],
        targetIds: ["BOTH", "DRUG"],
        targetCount: 2,
        collapseScore: 65,
        impactedWeight: 2.6,
        impactedCount: 2,
        solver: "branch_and_bound",
      },
      druggabilityGap: {
        collapseScoreDelta: 10,
        targetCountDelta: 0,
        droppedKeyTargets: [],
      },
    };

    applyCascadeClassesToCy(cy, impactResult);
    applyOptimizerClassesToCy(cy, optimizerResult, ["EX"]);

    expect(cy.$("#BOTH").hasClass("cascade-seed")).toBe(true);
    expect(cy.$("#BOTH").hasClass("optimizer-target-both")).toBe(true);
    expect(cy.$("#UNCON").hasClass("cascade-dimmed")).toBe(true);
    expect(cy.$("#UNCON").hasClass("optimizer-target-unconstrained")).toBe(true);
    expect(cy.$("#DRUG").hasClass("cascade-hop-1")).toBe(true);
    expect(cy.$("#DRUG").hasClass("optimizer-target-druggable")).toBe(true);
    expect(cy.$("#EX").hasClass("optimizer-excluded")).toBe(true);

    // Sprint 1 pie/border data remain untouched
    expect(cy.$("#BOTH").data("pie1Size")).toBe(50);
    expect(cy.$("#BOTH").data("borderStyle")).toBe("dashed");

    // Clearing optimizer never clears cascade classes
    applyOptimizerClassesToCy(cy, null, []);
    expect(cy.$("#BOTH").hasClass("cascade-seed")).toBe(true);
    expect(cy.$("#BOTH").hasClass("optimizer-target-both")).toBe(false);

    // Re-apply optimizer and clear cascade: optimizer classes remain intact
    applyOptimizerClassesToCy(cy, optimizerResult, ["EX"]);
    applyCascadeClassesToCy(cy, null);
    expect(cy.$("#BOTH").hasClass("cascade-seed")).toBe(false);
    expect(cy.$("#BOTH").hasClass("optimizer-target-both")).toBe(true);
    expect(cy.$("#EX").hasClass("optimizer-excluded")).toBe(true);

    cy.destroy();
  });
});

describe("ResultS isolated cascade loading and error state", () => {
  test("pending or rejected simulateImpact keeps CytoscapejsComponentself mounted without LoadingComponent or ErrorScreen", async () => {
    let rejectImpact!: (err: Error) => void;

    mockGetGraphOfVector.mockResolvedValue({
      missingNodes: [],
      alternatives: [],
      graphData: {
        nodes: [{ id: "TP53", size: 2 }],
        links: [],
        drugs: {},
      },
    });

    mockSimulateImpact.mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectImpact = reject;
        })
    );

    render(<Result step={3} goNextStep={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("cytoscape-graph")).toBeInTheDocument();
      expect(screen.queryByTestId("loading-component")).not.toBeInTheDocument();
    });

    // Trigger pending cascade simulation
    act(() => {
      capturedGraphProps.onSimulateImpact("TP53");
    });

    expect(screen.getByTestId("cytoscape-graph")).toBeInTheDocument();
    expect(screen.queryByTestId("loading-component")).not.toBeInTheDocument();
    expect(screen.queryByTestId("error-screen")).not.toBeInTheDocument();
    expect(capturedGraphProps.impactLoading).toBe(true);

    // Reject the pending simulation and verify ErrorScreen is not mounted
    await act(async () => {
      rejectImpact(new Error("Impact failed"));
    });

    await waitFor(() => {
      expect(capturedGraphProps.impactLoading).toBe(false);
      expect(capturedGraphProps.impactError).toBe("Impact failed");
    });

    expect(screen.getByTestId("cytoscape-graph")).toBeInTheDocument();
    expect(screen.queryByTestId("loading-component")).not.toBeInTheDocument();
    expect(screen.queryByTestId("error-screen")).not.toBeInTheDocument();
  });

  test("ResultS supports multi-seed simulateImpact, isolated optimizer error/loading, rapid exclude toggles, and clearing optimizer on getGraphData", async () => {
    mockGetGraphOfVector.mockResolvedValue({
      missingNodes: [],
      alternatives: [],
      graphData: {
        nodes: [
          { id: "TP53", size: 2, drug: [1] },
          { id: "MDM2", size: 1.5, drug: [] },
        ],
        links: [{ source: "TP53", target: "MDM2", score: 0.9 }],
        drugs: {},
      },
    });
    mockSimulateImpact.mockResolvedValue({
      seeds: ["TP53", "MDM2"],
      params: { propagation_mode: "binary_hop", gamma: null, min_impact: null, max_hops: 3 },
      collapseScore: 100,
      impactedCount: 2,
      totalActiveWeight: 3.5,
      impactedWeight: 3.5,
      hops: {},
      impactedByNode: {},
    });

    let rejectOptimizer!: (err: Error) => void;
    mockOptimizeTargets.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectOptimizer = reject;
        })
    );

    render(<Result step={3} goNextStep={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("cytoscape-graph")).toBeInTheDocument();
    });

    // Verify new Sprint 4 defaults on optimizer drawer
    expect(
      (screen.getByLabelText("Propagation Mode") as HTMLSelectElement).value
    ).toBe("binary_hop");
    expect(
      (screen.getByLabelText("Max Hops") as HTMLInputElement).value
    ).toBe("1");
    const kInput = screen.getByLabelText("Max Targets (k)") as HTMLInputElement;
    expect(kInput.value).toBe("500");

    // Preset quick-select buttons k = 3 and Max are removed
    expect(screen.queryByRole("button", { name: "k = 3" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Max" })).not.toBeInTheDocument();

    // Clearing k keeps '' while typing, and defaults to current max (500) on blur
    fireEvent.change(kInput, { target: { value: "" } });
    expect(kInput.value).toBe("");
    fireEvent.blur(kInput);
    expect(kInput.value).toBe("500");

    // Invalid/out-of-range values resolve cleanly on blur
    fireEvent.change(kInput, { target: { value: "0" } });
    expect(kInput.value).toBe("0");
    fireEvent.blur(kInput);
    expect(kInput.value).toBe("500");

    fireEvent.change(kInput, { target: { value: "999" } });
    fireEvent.blur(kInput);
    expect(kInput.value).toBe("500");

    // Trigger multi-seed simulateImpact under default binary_hop / max_hops=1
    await act(async () => {
      await capturedGraphProps.onSimulateImpact(["TP53", "MDM2"]);
    });

    expect(mockSimulateImpact).toHaveBeenCalledWith(
      expect.any(Object),
      ["TP53", "MDM2"],
      expect.objectContaining({ propagation_mode: "binary_hop", max_hops: 1 }),
      expect.any(Object)
    );
    expect(capturedGraphProps.blockedSeeds).toEqual(["TP53", "MDM2"]);

    // Cumulative manual blocking: add CDK2, then remove TP53, then remove last seed
    await act(async () => {
      await capturedGraphProps.onAddBlockedSeed("CDK2");
    });
    expect(capturedGraphProps.blockedSeeds).toEqual(["TP53", "MDM2", "CDK2"]);
    expect(mockSimulateImpact).toHaveBeenLastCalledWith(
      expect.any(Object),
      ["TP53", "MDM2", "CDK2"],
      expect.objectContaining({ propagation_mode: "binary_hop", max_hops: 1 }),
      expect.any(Object)
    );

    await act(async () => {
      await capturedGraphProps.onRemoveBlockedSeed("TP53");
    });
    expect(capturedGraphProps.blockedSeeds).toEqual(["MDM2", "CDK2"]);
    expect(mockSimulateImpact).toHaveBeenLastCalledWith(
      expect.any(Object),
      ["MDM2", "CDK2"],
      expect.objectContaining({ propagation_mode: "binary_hop", max_hops: 1 }),
      expect.any(Object)
    );

    await act(async () => {
      await capturedGraphProps.onClearImpact();
    });
    expect(capturedGraphProps.blockedSeeds).toEqual([]);
    expect(capturedGraphProps.impactResult).toBeNull();

    // Trigger pending optimizer request -> stays mounted without LoadingComponent/ErrorScreen
    fireEvent.click(screen.getByText("Run Optimizer"));
    expect(screen.getByTestId("cytoscape-graph")).toBeInTheDocument();
    expect(screen.queryByTestId("loading-component")).not.toBeInTheDocument();
    expect(screen.queryByTestId("error-screen")).not.toBeInTheDocument();
    expect(screen.getByText("Optimizing...")).toBeDisabled();

    await act(async () => {
      rejectOptimizer(new Error("Optimizer failed"));
    });

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Optimizer failed");
    });
    expect(screen.queryByTestId("error-screen")).not.toBeInTheDocument();

    // Now return a valid optimizer result
    const mockOptRes: OptimizerResponse = {
      params: {
        propagation_mode: "binary_hop",
        gamma: null,
        min_impact: null,
        max_hops: 3,
        max_targets: 3,
        excluded_ids: [],
      },
      totalActiveWeight: 3.5,
      nodeCount: 2,
      druggableNodeCount: 1,
      unconstrained: {
        targets: [
          {
            id: "TP53",
            weight: 2,
            drugCount: 1,
            drugIds: [1],
            soloCollapseScore: 100,
            marginalCollapsePct: 100,
          },
        ],
        targetIds: ["TP53"],
        targetCount: 1,
        collapseScore: 100,
        impactedWeight: 3.5,
        impactedCount: 2,
        solver: "branch_and_bound",
      },
      druggableConstrained: {
        targets: [
          {
            id: "TP53",
            weight: 2,
            drugCount: 1,
            drugIds: [1],
            soloCollapseScore: 100,
            marginalCollapsePct: 100,
          },
        ],
        targetIds: ["TP53"],
        targetCount: 1,
        collapseScore: 100,
        impactedWeight: 3.5,
        impactedCount: 2,
        solver: "branch_and_bound",
      },
      druggabilityGap: {
        collapseScoreDelta: 0,
        targetCountDelta: 0,
        droppedKeyTargets: [],
      },
    };
    mockOptimizeTargets.mockResolvedValue(mockOptRes);

    await act(async () => {
      fireEvent.click(screen.getByText("Run Optimizer"));
    });

    await waitFor(() => {
      expect(capturedGraphProps.optimizerResult).toEqual(mockOptRes);
    });

    // Rapid double toggle on TP53 then single toggle on MDM2 without re-render between calls
    await act(async () => {
      capturedGraphProps.onToggleExcludeNode("TP53");
      capturedGraphProps.onToggleExcludeNode("TP53");
      capturedGraphProps.onToggleExcludeNode("MDM2");
    });

    await waitFor(() => {
      expect(capturedGraphProps.excludedIds).toEqual(["MDM2"]);
    });

    // Changing thresholds triggers getGraphData -> handleClearOptimizer(true) resets result & excludedIds
    await act(async () => {
      capturedGraphBarProps.setThresholds({ pos: 0.25, neg: -0.25 });
    });

    await waitFor(() => {
      expect(capturedGraphProps.optimizerResult).toBeNull();
      expect(capturedGraphProps.excludedIds).toEqual([]);
    });
  });

  test("ResultS validates k input on Run Optimizer when cleared or typed without prior blur", async () => {
    mockGetGraphOfVector.mockResolvedValue({
      missingNodes: [],
      alternatives: [],
      graphData: {
        nodes: [
          { id: "TP53", size: 2, drug: [1] },
          { id: "MDM2", size: 1.5, drug: [] },
        ],
        links: [{ source: "TP53", target: "MDM2", score: 0.9 }],
        drugs: {},
      },
    });
    mockOptimizeTargets.mockResolvedValue({
      params: {
        propagation_mode: "binary_hop",
        gamma: null,
        min_impact: null,
        max_hops: 1,
        max_targets: 500,
        excluded_ids: [],
      },
      totalActiveWeight: 3.5,
      nodeCount: 2,
      druggableNodeCount: 1,
      unconstrained: {
        targets: [],
        targetIds: [],
        targetCount: 0,
        collapseScore: 0,
        impactedWeight: 0,
        impactedCount: 0,
        solver: "branch_and_bound",
      },
      druggableConstrained: {
        targets: [],
        targetIds: [],
        targetCount: 0,
        collapseScore: 0,
        impactedWeight: 0,
        impactedCount: 0,
        solver: "branch_and_bound",
      },
      druggabilityGap: {
        collapseScoreDelta: 0,
        targetCountDelta: 0,
        droppedKeyTargets: [],
      },
    });

    render(<Result step={3} goNextStep={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("cytoscape-graph")).toBeInTheDocument();
    });

    const kInput = screen.getByLabelText("Max Targets (k)") as HTMLInputElement;

    // Clear k without blurring and click Run Optimizer -> defaults to 500
    fireEvent.change(kInput, { target: { value: "" } });
    expect(kInput.value).toBe("");

    await act(async () => {
      fireEvent.click(screen.getByText("Run Optimizer"));
    });

    expect(kInput.value).toBe("500");
    expect(mockOptimizeTargets).toHaveBeenLastCalledWith(
      expect.any(Object),
      expect.objectContaining({ max_targets: 500 }),
      expect.any(Object)
    );

    // Enter valid k without blurring and click Run Optimizer -> passes parsed k
    fireEvent.change(kInput, { target: { value: "3" } });
    expect(kInput.value).toBe("3");

    await act(async () => {
      fireEvent.click(screen.getByText("Run Optimizer"));
    });

    expect(kInput.value).toBe("3");
    expect(mockOptimizeTargets).toHaveBeenLastCalledWith(
      expect.any(Object),
      expect.objectContaining({ max_targets: 3 }),
      expect.any(Object)
    );
  });

  test("Panel renders Druggable vs No Drug badge and Exclude/Include toggle callback", () => {
    const onToggle = jest.fn();
    const { rerender } = render(
      <Panel
        node={{
          id: "TP53",
          string_name: "TP53",
          info: "",
          color: "#0047AB",
          size: 2,
          drug: [101, 102],
          links: [],
          linksWeights: 1,
        }}
        drugs={[]}
        organism={{ value: 9606, label: "Human" }}
        onClickClose={jest.fn()}
        excludedIds={[]}
        onToggleExcludeNode={onToggle}
      />
    );

    expect(screen.getByText("Druggable (2)")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Exclude from Optimizer"));
    expect(onToggle).toHaveBeenCalledWith("TP53");

    rerender(
      <Panel
        node={{
          id: "MDM2",
          string_name: "MDM2",
          info: "",
          color: "#ff0000",
          size: -1,
          drug: [],
          links: [],
          linksWeights: 1,
        }}
        drugs={[]}
        organism={{ value: 9606, label: "Human" }}
        onClickClose={jest.fn()}
        excludedIds={["MDM2"]}
        onToggleExcludeNode={onToggle}
      />
    );

    expect(screen.getByText("No Drug")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Include in Optimizer"));
    expect(onToggle).toHaveBeenCalledWith("MDM2");
  });

  test("ResultS supports Lambda Mode toggle/input and guards inactive nodes from blocking", async () => {
    mockGetGraphOfVector.mockResolvedValue({
      missingNodes: [],
      alternatives: [],
      graphData: {
        nodes: [
          { id: "ACT", size: 2.0, isActive: true },
          { id: "INACT", size: -1.0, isActive: false },
        ],
        links: [{ source: "ACT", target: "INACT", score: 0.9 }],
        drugs: {},
      },
    });
    mockSimulateImpact.mockResolvedValue({
      seeds: ["ACT"],
      params: { propagation_mode: "binary_hop", gamma: null, min_impact: null, max_hops: 1 },
      collapseScore: 100,
      impactedCount: 2,
      activeBlockedCount: 1,
      totalActiveCount: 1,
      activeBlockedPct: 100,
      totalActiveWeight: 3,
      impactedWeight: 3,
      hops: {},
      impactedByNode: {},
    });

    render(<Result step={3} goNextStep={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("cytoscape-graph")).toBeInTheDocument();
    });

    // Attempting to block an inactive node is ignored
    await act(async () => {
      await capturedGraphProps.onAddBlockedSeed("INACT");
    });
    expect(capturedGraphProps.blockedSeeds).toEqual([]);
    expect(mockSimulateImpact).not.toHaveBeenCalled();

    // Preview Cascade filters out inactive nodes before running impact
    await act(async () => {
      await capturedGraphProps.onSimulateImpact(["ACT", "INACT"]);
    });
    expect(capturedGraphProps.blockedSeeds).toEqual(["ACT"]);
    expect(mockSimulateImpact).toHaveBeenCalledWith(
      expect.any(Object),
      ["ACT"],
      expect.any(Object),
      expect.any(Object)
    );

    // Changing Lambda input auto-enables Lambda Mode and reloads graph with lambdaVal
    const lambdaInput = screen.getByLabelText("Lambda for V1") as HTMLInputElement;
    const lambdaCheckbox = screen.getByLabelText("Lambda Mode") as HTMLInputElement;
    expect(lambdaCheckbox.checked).toBe(false);
    expect(capturedGraphProps.lambdaMode).toBe(false);

    await act(async () => {
      fireEvent.change(lambdaInput, { target: { value: "-0.5" } });
    });

    await waitFor(() => {
      expect(lambdaCheckbox.checked).toBe(true);
      expect(capturedGraphProps.lambdaMode).toBe(true);
      expect(mockGetGraphOfVector).toHaveBeenLastCalledWith(
        "V1",
        expect.anything(),
        0.4,
        false,
        expect.any(Function),
        expect.any(Function),
        "none",
        undefined,
        true,
        -0.5
      );
    });
  });

  test("Lambda Mode colors active slices black/dark-charcoal and inactive slices light gray; blue/red only when OFF", () => {
    const superposedNode = {
      id: "P1",
      string_name: "P1",
      info: "",
      color: "#f9931f",
      size: 1.0,
      drug: [],
      links: [],
      linksWeights: 0,
      activeVectors: ["V1", "V2", "V3"],
      overlapCount: 3,
      signConsensus: "mixed" as const,
      isActive: true,
      vectorValues: {
        V1: { value: 1.0, sign: 1 as const, isActive: true },
        V2: { value: 0.6, sign: 1 as const, isActive: true },
        V3: { value: -0.4, sign: -1 as const, isActive: false },
      },
    };

    // Lambda Mode OFF: uses blue/red for active correlation/anti-correlation
    const rawPie = buildNodePieAndBorderData(
      {
        ...superposedNode,
        isActive: undefined,
        vectorValues: {
          V1: { value: 1.0, sign: 1 as const },
          V2: { value: 0.6, sign: 1 as const },
          V3: { value: -0.4, sign: -1 as const },
        },
      },
      "#0047AB",
      "#ff0000",
      false
    );
    expect(rawPie.pie1Color).toBe("#0047AB");
    expect(rawPie.pie2Color).toBe("#0047AB");
    expect(rawPie.pie3Color).toBe("#ff0000");

    // Lambda Mode ON: base pie uses #111827 for active slices and #9ca3af for inactive slices
    const lamPie = buildNodePieAndBorderData(
      superposedNode,
      "#0047AB",
      "#ff0000",
      true
    );
    expect(lamPie.pie1Color).toBe("#111827");
    expect(lamPie.pie2Color).toBe("#111827");
    expect(lamPie.pie3Color).toBe("#9ca3af");

    // Separated pie in Lambda Mode ON uses distinct dark charcoal shades for adjacent active slices,
    // preserves #9ca3af for inactive slice, and never emits blue/red.
    const sepLamPie = buildSeparatedPieAndBorderData(
      superposedNode,
      "#0047AB",
      "#ff0000",
      true
    );
    expect(sepLamPie.pie1Color).toBe("#111827");
    expect(sepLamPie.pie3Color).toBe("#1f2937");
    expect(sepLamPie.pie5Color).toBe("#9ca3af");
    const allPieColors = Object.entries(sepLamPie)
      .filter(([k]) => /^pie\d+Color$/.test(k))
      .map(([, v]) => String(v).toLowerCase());
    expect(allPieColors).not.toContain("#0047ab");
    expect(allPieColors).not.toContain("#ff0000");

    // Solid node fill colors: Lambda Mode ON -> #111827 active / #9ca3af inactive;
    // Lambda Mode OFF -> blue/red/mixed.
    expect(
      resolveNodeFillColor(true, true, "positive", true, "#0047AB", "#ff0000")
    ).toBe("#111827");
    expect(
      resolveNodeFillColor(true, true, "mixed", true, "#0047AB", "#ff0000")
    ).toBe("#111827");
    expect(
      resolveNodeFillColor(false, true, "negative", false, "#0047AB", "#ff0000")
    ).toBe("#9ca3af");
    expect(
      resolveNodeFillColor(true, false, "positive", true, "#0047AB", "#ff0000")
    ).toBe("#0047AB");
    expect(
      resolveNodeFillColor(true, false, "negative", false, "#0047AB", "#ff0000")
    ).toBe("#ff0000");
    expect(
      resolveNodeFillColor(true, false, "mixed", true, "#0047AB", "#ff0000")
    ).toBe("#f9931f");
  });

  test("mapVectorToHeader supports exact, L/P/J->G index mapping, and ambiguous multi-header rejection", () => {
    const gHeaders = ["G1", "G2", "G3", "G18"];
    expect(mapVectorToHeader("G3", gHeaders)).toBe("G3");
    expect(mapVectorToHeader("g3", gHeaders)).toBe("G3");
    expect(mapVectorToHeader("L3", gHeaders)).toBe("G3");
    expect(mapVectorToHeader("P3", gHeaders)).toBe("G3");
    expect(mapVectorToHeader("J3", gHeaders)).toBe("G3");
    expect(mapVectorToHeader("L3", ["G3", "V3"])).toBeNull();
    expect(mapVectorToHeader("L3", ["G3", "V3"], { L3: "G3" })).toBe("G3");
  });

  test("hasValidPresetPositions and isViewportShowingNodes guard against empty/stale preset coords and off-screen viewports", () => {
    const nodes = [
      { id: "A", string_name: "A", info: "", color: "#0047AB", size: 1, drug: [], links: [], linksWeights: 0 },
      { id: "B", string_name: "B", info: "", color: "#0047AB", size: 1, drug: [], links: [], linksWeights: 0 },
    ];
    expect(hasValidPresetPositions(nodes, {})).toBe(false);
    expect(hasValidPresetPositions(nodes, { A: { x: 10, y: 20 } })).toBe(false);
    expect(
      hasValidPresetPositions(nodes, {
        A: { x: 10, y: Number.NaN },
        B: { x: 50, y: 60 },
      })
    ).toBe(false);
    expect(
      hasValidPresetPositions(nodes, {
        A: { x: 10, y: 20 },
        B: { x: 50, y: 60 },
      })
    ).toBe(true);

    const cy = cytoscape({
      headless: true,
      styleEnabled: true,
      elements: [
        { data: { id: "A" }, position: { x: 100, y: 100 } },
        { data: { id: "B" }, position: { x: 200, y: 200 } },
      ],
    });
    // Stub positive viewport dimensions in headless mode to exercise extent intersection
    Object.defineProperty(cy, "width", { value: () => 400 });
    Object.defineProperty(cy, "height", { value: () => 400 });

    cy.viewport({ zoom: 1, pan: { x: 5000, y: 5000 } });
    expect(isViewportShowingNodes(cy)).toBe(false);

    cy.fit(undefined, 20);
    expect(isViewportShowingNodes(cy)).toBe(true);

    cy.destroy();
  });
});
