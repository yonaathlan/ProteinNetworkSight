import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";

const mockLoad = jest.fn();

jest.mock("three/examples/jsm/loaders/FontLoader", () => ({
  FontLoader: class MockFontLoader {
    load(...args: unknown[]) {
      return mockLoad(...args);
    }
  },
}));

jest.mock("idb-keyval", () => ({
  set: jest.fn(),
  update: jest.fn(),
}));

jest.mock("../../../bars/VectorsButtons", () => () => (
  <div data-testid="vectors-buttons" />
));

jest.mock("../../../bars/GraphBar", () => () => (
  <div data-testid="graph-bar" />
));

jest.mock("../../../components/Loading", () => () => (
  <div data-testid="loading-component" />
));

jest.mock("../../../components/Table", () => () => (
  <div data-testid="table-component" />
));

jest.mock("../../../components/ErrorScreen", () => () => (
  <div data-testid="error-screen" />
));

jest.mock("../../../components/tooManyPopUp", () => () => (
  <div data-testid="too-many-popup" />
));

jest.mock("../../../components/Cytoscapejs", () => {
  const React = require("react");
  return React.forwardRef((_props: any, _ref: any) => (
    <div data-testid="cytoscape-graph">Cytoscape Graph</div>
  ));
});

const mockGetGraphOfVector = jest.fn();
jest.mock("../../../common/Helpers", () => ({
  getGraphOfVector: (...args: any[]) => mockGetGraphOfVector(...args),
}));

jest.mock("little-state-machine", () => {
  const React = require("react");
  return {
    useStateMachine: () => {
      const [state, setState] = React.useState({
        fileName: "example.csv",
        vectorsHeaders: ["G1"],
        thresholds: { G1: { pos: 1, neg: -1 } },
        scoreThreshold: 400,
        tooManyModal: { G1: 0 },
        isLoading: false,
      });

      const actions = React.useMemo(
        () => ({
          updateIsLoading: (payload: { isLoading: boolean }) =>
            setState((prev: any) => ({ ...prev, isLoading: payload.isLoading })),
          updateShowError: jest.fn(),
          updateThresholds: (payload: { thresholds: any }) =>
            setState((prev: any) => ({ ...prev, thresholds: payload.thresholds })),
          updateTooManyModal: (payload: { tooManyModal: any }) =>
            setState((prev: any) => ({ ...prev, tooManyModal: payload.tooManyModal })),
          updateImpactResult: (payload: { impactResult: any }) =>
            setState((prev: any) => ({ ...prev, impactResult: payload.impactResult })),
          updateOptimizerResult: (payload: { optimizerResult: any }) =>
            setState((prev: any) => ({ ...prev, optimizerResult: payload.optimizerResult })),
        }),
        []
      );

      return { state, actions };
    },
  };
});

import Result from "../../../steps/ResultS";

describe("ResultS external FontLoader gate regression (Sprint 0)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetGraphOfVector.mockResolvedValue({
      missingNodes: [],
      alternatives: [],
      graphData: {
        nodes: [{ id: "P04637", name: "TP53", val: 2.5 }],
        links: [],
        drugs: {},
      },
    });
  });

  test("renders CytoscapejsComponentself even when external threejs.org FontLoader fails / is offline", async () => {
    // Simulate offline / failed external font fetch: onError fires (if provided), onLoad never runs.
    mockLoad.mockImplementation(
      (
        _url: string,
        _onLoad?: (font: unknown) => void,
        _onProgress?: (event: unknown) => void,
        onError?: (err: unknown) => void
      ) => {
        if (onError) {
          onError(new Error("Network error: offline"));
        }
      }
    );

    render(<Result step={3} goNextStep={jest.fn()} />);

    // Wait for graph data fetch to finish and loading indicator to disappear.
    await waitFor(() => {
      expect(mockGetGraphOfVector).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("graph-bar")).toBeInTheDocument();
      expect(screen.queryByTestId("loading-component")).not.toBeInTheDocument();
    });

    // Confirm the graph component mounts despite the external threejs.org font failing.
    // BUG: ResultS gates <CytoscapejsComponentself /> behind `&& font`, so it never mounts.
    expect(screen.getByTestId("cytoscape-graph")).toBeInTheDocument();
  });
});
