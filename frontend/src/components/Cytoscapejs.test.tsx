import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import cytoscape from "cytoscape";
import { ImpactResponse } from "../@types/impact";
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
const mockGetGraphOfVector = jest.fn();
const mockSimulateImpact = jest.fn();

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

jest.mock("../bars/VectorsButtons", () => () => (
  <div data-testid="vectors-buttons" />
));
jest.mock("../bars/GraphBar", () => () => <div data-testid="graph-bar" />);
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
        }),
        []
      );

      return { state, actions };
    },
  };
});

import Result from "../steps/ResultS";
import {
  applyCascadeClassesToCy,
  CASCADE_STYLES,
  CytoscapeStyle,
  updateEdgeOpacityInStyles,
} from "./Cytoscapejs";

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
});
