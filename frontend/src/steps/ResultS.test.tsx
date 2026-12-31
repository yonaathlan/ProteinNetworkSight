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
let mockStateOverrides: any = null;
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
        ...(mockStateOverrides ?? {}),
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

describe("ResultS Sprint 6 Patient Cohort & Drug Sandbox", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    capturedGraphProps = null;

    mockGetGraphOfVector.mockResolvedValue({
      missingNodes: [],
      alternatives: [],
      graphData: {
        nodes: [
          { id: "EGFR", size: 4.0, isActive: true, drug: [101] },
          { id: "BRAF", size: 3.0, isActive: true, drug: [102] },
          { id: "MAPK1", size: 2.0, isActive: true },
        ],
        links: [{ source: "EGFR", target: "MAPK1", score: 0.9 }],
        drugs: {
          101: { drug_id: 101, drug_name: "Afatinib", targets: ["EGFR"] },
          102: { drug_id: 102, drug_name: "Vemurafenib", targets: ["BRAF"] },
        },
      },
    });

    mockGetSuperposedGraph.mockResolvedValue({
      missingNodes: [],
      alternatives: [],
      graphData: {
        nodes: [
          {
            id: "EGFR",
            size: 4.0,
            isActive: true,
            drug: [101],
            vectorValues: {
              V1: { value: -3.5, sign: -1, isActive: true },
              V2: { value: 4.2, sign: 1, isActive: true },
            },
          },
          {
            id: "BRAF",
            size: 3.0,
            isActive: true,
            drug: [102],
            vectorValues: {
              V1: { value: -2.0, sign: -1, isActive: true },
            },
          },
          {
            id: "MAPK1",
            size: 2.0,
            isActive: true,
            vectorValues: {
              V2: { value: 2.0, sign: 1, isActive: true },
            },
          },
        ],
        links: [{ source: "EGFR", target: "MAPK1", score: 0.9 }],
        drugs: {
          101: { drug_id: 101, drug_name: "Afatinib", targets: ["EGFR"] },
          102: { drug_id: 102, drug_name: "Vemurafenib", targets: ["BRAF"] },
        },
      },
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    mockStateOverrides = null;
  });

  test("uploads cohort CSV, filters/selects patient into Superpose, analyzes drug groups, and toggles sandbox", async () => {
    const fetchMock = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) : {};

      if (urlStr.endsWith("/cohort/barcodes") && body.patients) {
        return {
          ok: true,
          json: async () => ({
            mode: "cohort",
            errorLimit: 2.17667696445674,
            processes: ["V1", "V2"],
            patientCount: 2,
            distinctBarcodeCount: 2,
            patients: [
              {
                patientId: "Pat_1",
                barcode: "V1-|V2+",
                isSteadyState: false,
                activeVectors: ["V1", "V2"],
                lambdas: { V1: -3.5, V2: 4.2 },
                activeProcessLambdas: { V1: -3.5, V2: 4.2 },
                activeProcesses: [],
                cacheHit: false,
              },
              {
                patientId: "Pat_2",
                barcode: "STEADY_STATE",
                isSteadyState: true,
                activeVectors: [],
                lambdas: { V1: 0.5, V2: -1.0 },
                activeProcessLambdas: {},
                activeProcesses: [],
                cacheHit: false,
              },
            ],
            barcodeSummary: [
              {
                barcode: "V1-|V2+",
                isSteadyState: false,
                patientCount: 1,
                patientIds: ["Pat_1"],
                activeVectors: ["V1", "V2"],
              },
              {
                barcode: "STEADY_STATE",
                isSteadyState: true,
                patientCount: 1,
                patientIds: ["Pat_2"],
                activeVectors: [],
              },
            ],
            cacheStats: { hits: 0, misses: 2, size: 2, maxsize: 4096 },
          }),
        } as Response;
      }

      if (urlStr.endsWith("/cohort/barcodes") && body.lambdas) {
        return {
          ok: true,
          json: async () => ({
            mode: "single_patient",
            errorLimit: 2.17667696445674,
            patientId: body.patient_id ?? "Pat_1",
            barcode: "V1-|V2+",
            isSteadyState: false,
            activeVectors: ["V1", "V2"],
            lambdas: { V1: -3.5, V2: 4.2 },
            activeProcessLambdas: { V1: -3.5, V2: 4.2 },
            activeProcesses: [],
            cacheHit: true,
            cacheStats: { hits: 1, misses: 2, size: 2, maxsize: 4096 },
          }),
        } as Response;
      }

      if (urlStr.endsWith("/drugs/groups")) {
        return {
          ok: true,
          json: async () => ({
            params: {
              propagation_mode: "binary_hop",
              gamma: null,
              min_impact: null,
              max_hops: 1,
              tolerance_pct: 10,
            },
            nodeCount: 3,
            activeNodeCount: 3,
            drugGroups: [
              {
                groupId: "dual_egfr_her2",
                label: "Dual EGFR/HER2 Inhibitor",
                drugCount: 1,
                memberDrugCount: 2,
                isDualInhibitor: true,
                targetIds: ["EGFR"],
                mainTargetCount: 1,
                signedFinalScoreSum: 2.5,
                soloCollapseScore: 85.0,
                soloActiveBlockedCount: 2,
                soloActiveBlockedPct: 66.7,
                drugs: [
                  {
                    drug_id: 101,
                    drug_name: "Afatinib",
                    FDA: true,
                    EMA: true,
                    DrugBank_ID: "DB08916",
                  },
                ],
              },
            ],
            minimalCombination: {
              groupIds: ["dual_egfr_her2"],
              drugCount: 1,
              targetIds: ["EGFR"],
              mainTargetCount: 1,
              signedFinalScoreSum: 2.5,
              collapseScore: 85.0,
              maxCollapseScore: 90.0,
              tolerancePct: 10,
              thresholdCollapseScore: 80.0,
              activeBlockedCount: 2,
              totalActiveCount: 3,
              activeBlockedPct: 66.7,
              impactedCount: 2,
              solver: "exhaustive",
            },
          }),
        } as Response;
      }

      if (urlStr.endsWith("/drugs/sandbox")) {
        return {
          ok: true,
          json: async () => ({
            selectedGroupIds: body.selected_group_ids ?? [],
            selectedDrugIds: [],
            seeds: ["EGFR"],
            params: {
              propagation_mode: "binary_hop",
              gamma: null,
              min_impact: null,
              max_hops: 1,
            },
            collapseScore: 85.0,
            activeBlockedCount: 2,
            totalActiveCount: 3,
            activeBlockedPct: 66.7,
            impactedCount: 2,
            totalActiveWeight: 10,
            impactedWeight: 8.5,
            mainTargetCount: 1,
            signedFinalScoreSum: 2.5,
            hops: {},
            impactedByNode: {
              EGFR: {
                id: "EGFR",
                hop: 0,
                impact: 1,
                weight: 4,
                isActive: true,
                path: [{ node: "EGFR", edgeScore: null }],
              },
            },
          }),
        } as Response;
      }

      throw new Error(`Unexpected fetch URL: ${urlStr}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<Result step={5} goNextStep={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("cytoscape-graph")).toBeInTheDocument();
    });

    // 1. Upload L-matrix CSV
    const csvFile = new File(
      ["PatientID,V1,V2\nPat_1,-3.5,4.2\nPat_2,0.5,-1.0\n"],
      "cohort.csv",
      { type: "text/csv" }
    );
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Upload Patient Cohort"), {
        target: { files: [csvFile] },
      });
    });

    await waitFor(() => {
      expect(screen.getByText("Patients: 2")).toBeInTheDocument();
      expect(screen.getByText("Pat_1")).toBeInTheDocument();
      expect(screen.getByText("Pat_2")).toBeInTheDocument();
    });

    // 2. Filter by search & barcode select
    fireEvent.change(screen.getByLabelText("Search patients or barcodes"), {
      target: { value: "Pat_1" },
    });
    expect(screen.getByText("Pat_1")).toBeInTheDocument();
    expect(screen.queryByText("Pat_2")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search patients or barcodes"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByLabelText("Filter by barcode"), {
      target: { value: "STEADY_STATE" },
    });
    expect(screen.queryByText("Pat_1")).not.toBeInTheDocument();
    expect(screen.getByText("Pat_2")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter by barcode"), {
      target: { value: "ALL" },
    });

    // 3. Select Pat_1 -> invokes /cohort/barcodes single-patient mode & applies to Superpose
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Pat_1/i }));
    });

    await waitFor(() => {
      expect(mockGetSuperposedGraph).toHaveBeenCalledWith(
        ["V1", "V2"],
        expect.any(Object),
        expect.any(Object),
        expect.any(Object),
        0.4,
        false,
        expect.any(Function),
        expect.any(Function),
        true,
        expect.objectContaining({ V1: -3.5, V2: 4.2 })
      );
    });

    // 4. Analyze drug groups -> displays minimal combination card
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Analyze Drug Groups" }));
    });

    await waitFor(() => {
      expect(
        screen.getByText(/Minimal Combination: 1 drug group\(s\)/i)
      ).toBeInTheDocument();
    });

    // 5. Toggle drug group checkbox -> invokes /drugs/sandbox & updates Cytoscape impactResult
    await act(async () => {
      fireEvent.click(
        screen.getByLabelText("Toggle drug group Dual EGFR/HER2 Inhibitor")
      );
    });

    await waitFor(() => {
      expect(screen.getByText(/Sandbox %w:/i)).toBeInTheDocument();
      expect(capturedGraphProps.impactResult?.collapseScore).toBe(85.0);
      expect(capturedGraphProps.impactResult?.activeBlockedCount).toBe(2);
    });
  });

  test("auto-maps L/P/J process barcodes to G-prefixed headers, activates Superpose + vector buttons + signed lambdas, and keeps graph rendered when toggling Superpose OFF", async () => {
    mockStateOverrides = {
      vectorsHeaders: ["G1", "G3", "G11"],
      thresholds: {
        G1: { pos: 0.1, neg: -0.1 },
        G3: { pos: 0.1, neg: -0.1 },
        G11: { pos: 0.1, neg: -0.1 },
      },
      tooManyModal: { G1: 0, G3: 0, G11: 0 },
    };

    const fetchMock = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) : {};

      if (urlStr.endsWith("/cohort/barcodes") && body.patients) {
        return {
          ok: true,
          json: async () => ({
            mode: "cohort",
            errorLimit: 2.17667696445674,
            processes: ["L1", "L3", "L11"],
            patientCount: 1,
            distinctBarcodeCount: 1,
            patients: [
              {
                patientId: "Pat_L",
                barcode: "L3-|L11+",
                isSteadyState: false,
                activeVectors: ["L3", "L11"],
                lambdas: { L1: 0.2, L3: -3.5, L11: 4.2 },
                activeProcessLambdas: { L3: -3.5, L11: 4.2 },
                activeProcesses: [],
                cacheHit: false,
              },
            ],
            barcodeSummary: [
              {
                barcode: "L3-|L11+",
                isSteadyState: false,
                patientCount: 1,
                patientIds: ["Pat_L"],
                activeVectors: ["L3", "L11"],
              },
            ],
            cacheStats: { hits: 0, misses: 1, size: 1, maxsize: 4096 },
          }),
        } as Response;
      }

      if (urlStr.endsWith("/cohort/barcodes") && body.lambdas) {
        return {
          ok: true,
          json: async () => ({
            mode: "single_patient",
            errorLimit: 2.17667696445674,
            patientId: "Pat_L",
            barcode: "L3-|L11+",
            isSteadyState: false,
            activeVectors: ["L3", "L11"],
            lambdas: { L1: 0.2, L3: -3.5, L11: 4.2 },
            activeProcessLambdas: { L3: -3.5, L11: 4.2 },
            activeProcesses: [],
            cacheHit: true,
            cacheStats: { hits: 1, misses: 1, size: 1, maxsize: 4096 },
          }),
        } as Response;
      }

      throw new Error(`Unexpected fetch URL: ${urlStr}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<Result step={5} goNextStep={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("cytoscape-graph")).toBeInTheDocument();
    });

    const csvFile = new File(
      ["PatientID,L1,L3,L11\nPat_L,0.2,-3.5,4.2\n"],
      "cohort_l.csv",
      { type: "text/csv" }
    );
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Upload Patient Cohort"), {
        target: { files: [csvFile] },
      });
    });

    await waitFor(() => {
      expect(screen.getByText("Pat_L")).toBeInTheDocument();
    });

    // Verify PatientDrugSandbox sent generic process_to_vector mapping to backend
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/cohort\/barcodes$/),
      expect.objectContaining({
        body: expect.stringContaining('"process_to_vector":{"L1":"G1","L3":"G3","L11":"G11"}'),
      })
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Pat_L/i }));
    });

    await waitFor(() => {
      expect(mockGetSuperposedGraph).toHaveBeenCalledWith(
        ["G3", "G11"],
        expect.any(Object),
        expect.any(Object),
        expect.any(Object),
        0.4,
        false,
        expect.any(Function),
        expect.any(Function),
        true,
        expect.objectContaining({ G3: -3.5, G11: 4.2 })
      );
    });

    // Superpose mode and matching vector buttons are active with exact signed lambdas
    expect(screen.getByRole("button", { name: /Superpose/i })).toHaveClass("active-btn");
    expect(screen.getByRole("button", { name: /G3/i })).toHaveClass("active-btn");
    expect(screen.getByRole("button", { name: /G11/i })).toHaveClass("active-btn");
    expect((screen.getByLabelText("Lambda for G3") as HTMLInputElement).value).toBe("-3.5");
    expect((screen.getByLabelText("Lambda for G11") as HTMLInputElement).value).toBe("4.2");
    expect(capturedGraphProps.unanimousLayoutEnabled).toBe(true);

    // Toggle Superpose OFF with Unanimous Layout ON -> switches back to single vector G3 and renders graph
    mockGetGraphOfVector.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Superpose/i }));
    });

    await waitFor(() => {
      expect(mockGetGraphOfVector).toHaveBeenCalledWith(
        "G3",
        expect.any(Object),
        0.4,
        false,
        expect.any(Function),
        expect.any(Function),
        "none",
        undefined,
        true,
        -3.5
      );
      expect(screen.getByTestId("cytoscape-graph")).toBeInTheDocument();
      expect(capturedGraphProps.clickedVector).toBe("G3");
      expect(capturedGraphProps.unanimousLayoutEnabled).toBe(true);
      expect(capturedGraphProps.graphData.nodes.length).toBeGreaterThan(0);
    });
  });

  test("clicking patient after cohort upload with backend-mapped G lambdas (L3/L11 -> G3/G11) keeps processes and lambdas consistent without HTTP 400", async () => {
    mockStateOverrides = {
      vectorsHeaders: ["G1", "G3", "G11"],
      thresholds: {
        G1: { pos: 0.1, neg: -0.1 },
        G3: { pos: 0.1, neg: -0.1 },
        G11: { pos: 0.1, neg: -0.1 },
      },
      tooManyModal: { G1: 0, G3: 0, G11: 0 },
    };

    const singlePatientRequests: Array<Record<string, unknown>> = [];
    const fetchMock = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) : {};

      if (urlStr.endsWith("/cohort/barcodes") && body.patients) {
        return {
          ok: true,
          json: async () => ({
            mode: "cohort",
            errorLimit: 2.17667696445674,
            processes: ["L1", "L3", "L11"],
            patientCount: 1,
            distinctBarcodeCount: 1,
            patients: [
              {
                patientId: "Pat_L",
                barcode: "L3-|L11+",
                isSteadyState: false,
                activeVectors: ["G3", "G11"],
                lambdas: { G1: 0.2, G3: -3.5, G11: 4.2 },
                activeProcessLambdas: { G3: -3.5, G11: 4.2 },
                activeProcesses: [
                  {
                    process: "L3",
                    vector: "G3",
                    sign: "-",
                    canonicalLambda: -1.0,
                    lambda: -3.5,
                    absLambda: 3.5,
                  },
                  {
                    process: "L11",
                    vector: "G11",
                    sign: "+",
                    canonicalLambda: 1.0,
                    lambda: 4.2,
                    absLambda: 4.2,
                  },
                ],
                cacheHit: false,
              },
            ],
            barcodeSummary: [
              {
                barcode: "L3-|L11+",
                isSteadyState: false,
                patientCount: 1,
                patientIds: ["Pat_L"],
                activeVectors: ["G3", "G11"],
              },
            ],
            cacheStats: { hits: 0, misses: 1, size: 1, maxsize: 4096 },
          }),
        } as Response;
      }

      if (urlStr.endsWith("/cohort/barcodes") && body.lambdas) {
        singlePatientRequests.push(body);
        const declared = new Set<string>(Array.isArray(body.processes) ? body.processes : []);
        const lambdaKeys = Object.keys(body.lambdas);
        if (declared.size > 0 && lambdaKeys.some((k) => !declared.has(k))) {
          return {
            ok: false,
            status: 400,
            json: async () => ({
              error: "lambdas contains processes outside declared 'processes'",
            }),
          } as Response;
        }
        return {
          ok: true,
          json: async () => ({
            mode: "single_patient",
            errorLimit: 2.17667696445674,
            patientId: "Pat_L",
            barcode: "L3-|L11+",
            isSteadyState: false,
            activeVectors: ["G3", "G11"],
            lambdas: { G1: 0.2, G3: -3.5, G11: 4.2 },
            activeProcessLambdas: { G3: -3.5, G11: 4.2 },
            activeProcesses: [],
            cacheHit: true,
            cacheStats: { hits: 1, misses: 1, size: 1, maxsize: 4096 },
          }),
        } as Response;
      }

      throw new Error(`Unexpected fetch URL: ${urlStr}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<Result step={5} goNextStep={jest.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("cytoscape-graph")).toBeInTheDocument();
    });

    const csvFile = new File(
      ["PatientID,L1,L3,L11\nPat_L,0.2,-3.5,4.2\n"],
      "cohort_l_mapped.csv",
      { type: "text/csv" }
    );
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Upload Patient Cohort"), {
        target: { files: [csvFile] },
      });
    });

    await waitFor(() => {
      expect(screen.getByText("Pat_L")).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Pat_L/i }));
    });

    await waitFor(() => {
      expect(mockGetSuperposedGraph).toHaveBeenCalledWith(
        ["G3", "G11"],
        expect.any(Object),
        expect.any(Object),
        expect.any(Object),
        0.4,
        false,
        expect.any(Function),
        expect.any(Function),
        true,
        expect.objectContaining({ G3: -3.5, G11: 4.2 })
      );
    });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(singlePatientRequests).toHaveLength(1);
    expect(singlePatientRequests[0]).toMatchObject({
      patient_id: "Pat_L",
      processes: ["L1", "L3", "L11"],
      lambdas: { L1: 0.2, L3: -3.5, L11: 4.2 },
      process_to_vector: { L1: "G1", L3: "G3", L11: "G11" },
    });
  });
});
