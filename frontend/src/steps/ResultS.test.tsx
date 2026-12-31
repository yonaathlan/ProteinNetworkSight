import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";

jest.mock("idb-keyval", () => ({
  get: () => Promise.resolve(undefined),
  set: () => Promise.resolve(),
  update: () => Promise.resolve(),
  keys: () => Promise.resolve([]),
}));

jest.mock("file-saver", () => ({
  saveAs: jest.fn(),
}));

jest.mock("react-cytoscapejs", () => () => null, { virtual: true });

let capturedGraphProps: any = null;
const mockGetGraphOfVector = jest.fn();
const mockGetSuperposedGraph = jest.fn();
const mockSimulateImpact = jest.fn();

jest.mock("../components/Cytoscapejs", () => {
  const ReactLib = require("react");
  return {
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
  getSuperposedGraph: (...args: any[]) => mockGetSuperposedGraph(...args),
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
    optimizeTargets: jest.fn(),
  };
});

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
jest.mock("../components/tooManyPopUp", () => () => null);

jest.mock("little-state-machine", () => {
  const ReactLib = require("react");
  return {
    useStateMachine: () => {
      const [state, setState] = ReactLib.useState({
        fileName: "multi_vec.csv",
        organism: { value: 9606, label: "Human" },
        vectorsHeaders: ["V1", "V2"],
        thresholds: {
          V1: { pos: 0.1, neg: -0.1 },
          V2: { pos: 0.1, neg: -0.1 },
        },
        scoreThreshold: 0.4,
        tooManyModal: { V1: 0, V2: 0 },
        isLoading: false,
        lambdaMode: false,
        lambdas: {},
      });

      const actions = ReactLib.useMemo(
        () => ({
          updateIsLoading: (payload: { isLoading: boolean }) =>
            setState((prev: any) => ({ ...prev, isLoading: payload.isLoading })),
          updateShowError: jest.fn(),
          updateThresholds: jest.fn(),
          updateTooManyModal: jest.fn(),
          updateImpactResult: (payload: { impactResult: any }) =>
            setState((prev: any) => ({
              ...prev,
              impactResult: payload.impactResult,
            })),
          updateOptimizerResult: jest.fn(),
          updateLambdaSettings: (payload: any) =>
            setState((prev: any) => ({ ...prev, ...payload })),
        }),
        []
      );

      return { state, actions };
    },
  };
});

import Result from "./ResultS";

describe("ResultS per-vector blocking, persistence across switches, and Superpose union", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    capturedGraphProps = null;

    mockGetGraphOfVector.mockImplementation((vec: string) => {
      if (vec === "V1") {
        return Promise.resolve({
          missingNodes: [],
          alternatives: [],
          graphData: {
            nodes: [
              { id: "SHARED", size: 2.0, isActive: true },
              { id: "ONLY_V1", size: 1.5, isActive: true },
            ],
            links: [],
            drugs: {},
          },
        });
      }
      return Promise.resolve({
        missingNodes: [],
        alternatives: [],
        graphData: {
          nodes: [
            { id: "SHARED", size: 1.8, isActive: true },
            { id: "ONLY_V2", size: 1.2, isActive: true },
          ],
          links: [],
          drugs: {},
        },
      });
    });

    mockGetSuperposedGraph.mockResolvedValue({
      missingNodes: [],
      alternatives: [],
      graphData: {
        nodes: [
          {
            id: "SHARED",
            size: 2.0,
            isActive: true,
            vectorValues: {
              V1: { value: 2.0, sign: 1, isActive: true },
              V2: { value: 1.8, sign: 1, isActive: true },
            },
          },
          {
            id: "ONLY_V1",
            size: 1.5,
            isActive: true,
            vectorValues: {
              V1: { value: 1.5, sign: 1, isActive: true },
            },
          },
          {
            id: "ONLY_V2",
            size: 1.2,
            isActive: true,
            vectorValues: {
              V2: { value: 1.2, sign: 1, isActive: true },
            },
          },
        ],
        links: [],
        drugs: {},
      },
    });

    mockSimulateImpact.mockImplementation((_g: any, seeds: string[]) =>
      Promise.resolve({
        seeds,
        params: { propagation_mode: "binary_hop", gamma: null, min_impact: null, max_hops: 1 },
        collapseScore: 50,
        impactedCount: seeds.length,
        activeBlockedCount: seeds.length,
        totalActiveCount: 3,
        activeBlockedPct: 50,
        totalActiveWeight: 5,
        impactedWeight: 2.5,
        hops: {},
        impactedByNode: {},
      })
    );
  });

  test("preserves blocks per vector, re-runs on vector switch, and merges union with overlap in Superpose", async () => {
    render(<Result step={3} goNextStep={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("cytoscape-graph")).toBeInTheDocument();
    });

    // Block SHARED and ONLY_V1 in V1
    await act(async () => {
      await capturedGraphProps.onAddBlockedSeed("SHARED");
    });
    await act(async () => {
      await capturedGraphProps.onAddBlockedSeed("ONLY_V1");
    });
    expect(capturedGraphProps.blockedSeeds).toEqual(["SHARED", "ONLY_V1"]);

    // Switch to V2 -> V2 starts with no blocks
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "V2" }));
    });
    await waitFor(() => {
      expect(capturedGraphProps.clickedVector).toBe("V2");
    });
    expect(capturedGraphProps.blockedSeeds).toEqual([]);

    // Block SHARED and ONLY_V2 in V2
    await act(async () => {
      await capturedGraphProps.onAddBlockedSeed("SHARED");
    });
    await act(async () => {
      await capturedGraphProps.onAddBlockedSeed("ONLY_V2");
    });
    expect(capturedGraphProps.blockedSeeds).toEqual(["SHARED", "ONLY_V2"]);

    // Switch back to V1 -> V1 blocks are preserved and automatically simulated!
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "V1" }));
    });
    await waitFor(() => {
      expect(capturedGraphProps.clickedVector).toBe("V1");
      expect(capturedGraphProps.blockedSeeds).toEqual(["SHARED", "ONLY_V1"]);
    });

    // Enter Superpose and select V2 as well -> union of V1 + V2 blocks with SHARED overlap
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Superpose/i }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "V2" }));
    });

    await waitFor(() => {
      expect(capturedGraphProps.selectedVectors).toEqual(["V1", "V2"]);
      expect(capturedGraphProps.blockedSeeds).toEqual([
        "SHARED",
        "ONLY_V1",
        "ONLY_V2",
      ]);
    });

    expect(capturedGraphProps.blockedSeedVectorsMap).toEqual({
      SHARED: ["V1", "V2"],
      ONLY_V1: ["V1"],
      ONLY_V2: ["V2"],
    });
    expect(mockSimulateImpact).toHaveBeenLastCalledWith(
      expect.any(Object),
      ["SHARED", "ONLY_V1", "ONLY_V2"],
      expect.any(Object),
      expect.any(Object)
    );
  });

  test("prunes inactive blocked seeds after lambda change so later seed additions do not resend stale inactive seeds", async () => {
    mockGetGraphOfVector.mockImplementation(
      (
        vec: string,
        _thresh: any,
        _scoreThresh: any,
        _ignoreMissing: any,
        _onJson: any,
        _onErr: any,
        _norm: any,
        _normParams: any,
        lambdaModeArg?: boolean,
        lambdaValArg?: number
      ) => {
        if (vec === "V1") {
          const isNegLambda = Boolean(lambdaModeArg) && lambdaValArg === -1;
          const isZeroLambda = Boolean(lambdaModeArg) && lambdaValArg === 0;
          return Promise.resolve({
            missingNodes: [],
            alternatives: [],
            graphData: {
              nodes: [
                {
                  id: "P_ACTIVE",
                  size: isZeroLambda ? 0 : 2.0,
                  isActive: !isZeroLambda,
                },
                {
                  id: "P_FLIP",
                  size: isNegLambda ? -1.5 : isZeroLambda ? 0 : 1.5,
                  isActive: !isNegLambda && !isZeroLambda,
                },
                {
                  id: "P_NEW",
                  size: 1.0,
                  isActive: true,
                },
              ],
              links: [],
              drugs: {},
            },
          });
        }
        return Promise.resolve({
          missingNodes: [],
          alternatives: [],
          graphData: { nodes: [], links: [], drugs: {} },
        });
      }
    );

    render(<Result step={3} goNextStep={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("cytoscape-graph")).toBeInTheDocument();
    });

    // Block P_ACTIVE and P_FLIP while both are active
    await act(async () => {
      await capturedGraphProps.onAddBlockedSeed("P_ACTIVE");
    });
    await act(async () => {
      await capturedGraphProps.onAddBlockedSeed("P_FLIP");
    });
    expect(capturedGraphProps.blockedSeeds).toEqual(["P_ACTIVE", "P_FLIP"]);

    // Change lambda for V1 to -1 -> P_FLIP becomes inactive and must be pruned
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Lambda for V1"), {
        target: { value: "-1" },
      });
    });

    await waitFor(() => {
      expect(capturedGraphProps.blockedSeeds).toEqual(["P_ACTIVE"]);
    });
    expect(mockSimulateImpact).toHaveBeenLastCalledWith(
      expect.any(Object),
      ["P_ACTIVE"],
      expect.any(Object),
      expect.any(Object)
    );

    // Adding P_NEW later must only send active seeds (no stale P_FLIP)
    await act(async () => {
      await capturedGraphProps.onAddBlockedSeed("P_NEW");
    });
    expect(capturedGraphProps.blockedSeeds).toEqual(["P_ACTIVE", "P_NEW"]);
    expect(mockSimulateImpact).toHaveBeenLastCalledWith(
      expect.any(Object),
      ["P_ACTIVE", "P_NEW"],
      expect.any(Object),
      expect.any(Object)
    );

    // Change lambda for V1 to 0 -> P_ACTIVE also becomes inactive, leaving only P_NEW
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Lambda for V1"), {
        target: { value: "0" },
      });
    });
    await waitFor(() => {
      expect(capturedGraphProps.blockedSeeds).toEqual(["P_NEW"]);
    });
  });
});
