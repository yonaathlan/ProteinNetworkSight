import React, { createRef } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import * as XLSX from "xlsx";
import { ImpactResponse } from "../@types/impact";
import { OptimizerResponse } from "../@types/optimizer";

const mockXlsxWrite = jest.fn((_wb: any, _opts: any) => new Uint8Array([1, 2, 3]));
jest.mock("xlsx", () => {
  const actual = jest.requireActual("xlsx");
  return {
    ...actual,
    write: (wb: any, opts: any) => mockXlsxWrite(wb, opts),
  };
});

const mockGetMany = jest.fn();
jest.mock("idb-keyval", () => ({
  getMany: (...args: any[]) => mockGetMany(...args),
}));

jest.mock("../bars/FormNavigateBar", () => () => <div data-testid="buttons-bar" />);

let mockMachineState: any = {};
jest.mock("little-state-machine", () => ({
  useStateMachine: () => ({
    state: mockMachineState,
    actions: {
      updateIsLoading: jest.fn(),
      updateShowError: jest.fn(),
    },
  }),
}));

import SaveData, {
  buildImpactSheetRows,
  buildOptimizerSheetRows,
} from "./SaveData";

const sampleImpactResult: ImpactResponse = {
  seeds: ["=TP53", "+MDM2"],
  params: {
    propagation_mode: "binary_hop",
    gamma: null,
    min_impact: null,
    max_hops: 1,
  },
  collapseScore: 75.5,
  impactedCount: 2,
  totalActiveWeight: 4.0,
  impactedWeight: 3.02,
  hops: {},
  impactedByNode: {
    "=TP53": {
      id: "=TP53",
      hop: 0,
      impact: 1,
      weight: 2,
      path: [{ node: "=TP53", edgeScore: null }],
    },
    "-CDKN1A": {
      id: "-CDKN1A",
      hop: 1,
      impact: 1,
      weight: 1.02,
      path: [
        { node: "=TP53", edgeScore: null },
        { node: "-CDKN1A", edgeScore: 0.9 },
      ],
    },
  },
};

const sampleOptimizerResult: OptimizerResponse = {
  params: {
    propagation_mode: "binary_hop",
    gamma: null,
    min_impact: null,
    max_hops: 1,
    max_targets: 500,
    excluded_ids: ["@BAD_EX"],
  },
  totalActiveWeight: 10.0,
  nodeCount: 3,
  druggableNodeCount: 1,
  unconstrained: {
    targets: [
      {
        id: "=HUB",
        weight: 5,
        drugCount: 0,
        drugIds: [],
        soloCollapseScore: 80,
        marginalCollapsePct: 80,
      },
    ],
    targetIds: ["=HUB"],
    targetCount: 1,
    collapseScore: 80,
    impactedWeight: 8,
    impactedCount: 2,
    solver: "branch_and_bound",
  },
  druggableConstrained: {
    targets: [
      {
        id: "+DRUG_T",
        weight: 3,
        drugCount: 2,
        drugIds: [101, 102],
        soloCollapseScore: 50,
        marginalCollapsePct: 50,
      },
    ],
    targetIds: ["+DRUG_T"],
    targetCount: 1,
    collapseScore: 50,
    impactedWeight: 5,
    impactedCount: 1,
    solver: "branch_and_bound",
  },
  druggabilityGap: {
    collapseScoreDelta: 30,
    targetCountDelta: 0,
    droppedKeyTargets: [
      {
        id: "=HUB",
        reason: "no_drug",
        drugCount: 0,
        marginalCollapsePct: 80,
        soloCollapseScore: 80,
        weight: 5,
      },
    ],
  },
};

describe("SaveData Excel export helpers and sheet ordering", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetMany.mockResolvedValue([undefined, undefined]);
    mockMachineState = {
      fileName: "test_run.csv",
      idHeader: "UID",
      vectorsPrefix: "G",
      headers: ["UID", "G1"],
      organism: { label: "Homo sapiens", value: "9606" },
      scoreThreshold: 0.4,
      vectorsHeaders: ["G1"],
      thresholds: { G1: { pos: 0.08, neg: -0.08 } },
      impactResult: sampleImpactResult,
      optimizerResult: sampleOptimizerResult,
    };
  });

  test("buildImpactSheetRows emits summary and sorted impacted nodes with formula neutralization", () => {
    const rows = buildImpactSheetRows(sampleImpactResult);
    expect(rows[0]).toEqual(["Seeds", "'=TP53, +MDM2"]);
    expect(rows[1]).toEqual(["Propagation Mode", "binary_hop"]);
    expect(rows[5]).toEqual(["Collapse Score (%)", 75.5]);

    const headerIdx = rows.findIndex((r) => r[0] === "Node ID");
    expect(headerIdx).toBeGreaterThan(0);
    // Hop 0 comes before Hop 1, and formula-prefixed node IDs & paths are escaped
    expect(rows[headerIdx + 1]).toEqual(["'=TP53", 0, 1, 2, "'=TP53"]);
    expect(rows[headerIdx + 2]).toEqual([
      "'-CDKN1A",
      1,
      1,
      1.02,
      "'=TP53 --(0.90)--> -CDKN1A",
    ]);
  });

  test("buildOptimizerSheetRows emits params, modes, gap, targets, and dropped targets with formula neutralization", () => {
    const rows = buildOptimizerSheetRows(sampleOptimizerResult);
    expect(rows.find((r) => r[0] === "Excluded IDs")).toEqual([
      "Excluded IDs",
      "'@BAD_EX",
    ]);
    expect(
      rows.find((r) => r[0] === "Druggability Gap Collapse Score Delta (%)")
    ).toEqual(["Druggability Gap Collapse Score Delta (%)", 30]);

    const targetsHeaderIdx = rows.findIndex((r) => r[0] === "Mode");
    expect(targetsHeaderIdx).toBeGreaterThan(0);
    expect(rows[targetsHeaderIdx + 1]).toEqual([
      "Unconstrained",
      1,
      "'=HUB",
      5,
      80,
      80,
      0,
      "",
    ]);
    expect(rows[targetsHeaderIdx + 2]).toEqual([
      "Druggable-Constrained",
      1,
      "'+DRUG_T",
      3,
      50,
      50,
      2,
      "101, 102",
    ]);

    const droppedHeaderIdx = rows.findIndex((r) => r[0] === "Dropped Target ID");
    expect(droppedHeaderIdx).toBeGreaterThan(targetsHeaderIdx);
    expect(rows[droppedHeaderIdx + 1]).toEqual([
      "'=HUB",
      "no_drug",
      0,
      80,
      80,
      5,
    ]);
  });

  test("exported XLSX workbook places Impact and Optimizer sheets strictly after Sheet1, Sheet2, Sheet3", async () => {
    const createObjectUrlMock = jest.fn(() => "blob:mock-url");
    const revokeObjectUrlMock = jest.fn();
    (global.URL as any).createObjectURL = createObjectUrlMock;
    (global.URL as any).revokeObjectURL = revokeObjectUrlMock;

    mockGetMany.mockImplementation((keys: string[]) => {
      if (keys.includes("suggestionsObj")) {
        return Promise.resolve([undefined, undefined]);
      }
      if (keys.includes("namesStringMap")) {
        return Promise.resolve([
          { TP53: { stringName: "TP53", stringId: "9606.ENSP1" } },
          ["TP53"],
        ]);
      }
      return Promise.resolve([new Float64Array([1.2])]);
    });

    const ref = createRef<any>();
    render(<SaveData ref={ref} />);

    await waitFor(() => {
      expect(ref.current).toBeTruthy();
    });

    await act(async () => {
      await ref.current.getFormData();
    });

    expect(mockXlsxWrite).toHaveBeenCalledTimes(1);
    const workbook = mockXlsxWrite.mock.calls[0][0] as XLSX.WorkBook;
    expect(workbook.SheetNames).toEqual([
      "Sheet1",
      "Sheet2",
      "Sheet3",
      "Impact",
      "Optimizer",
    ]);
  });

  test("buildImpactSheetRows and buildOptimizerSheetRows emit Active Blocked metrics", () => {
    const impactRows = buildImpactSheetRows({
      ...sampleImpactResult,
      activeBlockedCount: 2,
      totalActiveCount: 3,
      activeBlockedPct: 66.666667,
    });
    expect(impactRows.find((r) => r[0] === "Active Blocked Count")).toEqual([
      "Active Blocked Count",
      2,
    ]);
    expect(impactRows.find((r) => r[0] === "Total Active Nodes")).toEqual([
      "Total Active Nodes",
      3,
    ]);
    expect(impactRows.find((r) => r[0] === "Active Blocked (%)")).toEqual([
      "Active Blocked (%)",
      66.666667,
    ]);

    const optRows = buildOptimizerSheetRows({
      ...sampleOptimizerResult,
      activeNodeCount: 2,
      inactiveNodeCount: 1,
      unconstrained: {
        ...sampleOptimizerResult.unconstrained,
        activeBlockedCount: 2,
        activeBlockedPct: 100,
      },
      druggableConstrained: {
        ...sampleOptimizerResult.druggableConstrained,
        activeBlockedCount: 1,
        activeBlockedPct: 50,
      },
    });
    expect(optRows.find((r) => r[0] === "Active Node Count")).toEqual([
      "Active Node Count",
      2,
    ]);
    expect(optRows.find((r) => r[0] === "Inactive Node Count")).toEqual([
      "Inactive Node Count",
      1,
    ]);
    expect(optRows.find((r) => r[0] === "Unconstrained Active Blocked Count")).toEqual([
      "Unconstrained Active Blocked Count",
      2,
    ]);
    expect(optRows.find((r) => r[0] === "Druggable-Constrained Active Blocked (%)")).toEqual([
      "Druggable-Constrained Active Blocked (%)",
      50,
    ]);
  });

  test("selective export omits unchecked sheets, warns on core sheet uncheck, and guards zero-sheet export", async () => {
    (global.URL as any).createObjectURL = jest.fn(() => "blob:mock-url");
    (global.URL as any).revokeObjectURL = jest.fn();
    mockGetMany.mockImplementation((keys: string[]) => {
      if (keys.includes("suggestionsObj")) {
        return Promise.resolve([undefined, undefined]);
      }
      if (keys.includes("namesStringMap")) {
        return Promise.resolve([
          { TP53: { stringName: "TP53", stringId: "9606.ENSP1" } },
          ["TP53"],
        ]);
      }
      return Promise.resolve([new Float64Array([1.2])]);
    });

    const ref = createRef<any>();
    render(<SaveData ref={ref} />);
    await waitFor(() => expect(ref.current).toBeTruthy());

    // All 5 sheets checked by default; no re-import warning initially
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // Unchecking Sheet2 shows re-import warning
    const sheet2Checkbox = screen.getByLabelText(/Sheet2/i) as HTMLInputElement;
    fireEvent.click(sheet2Checkbox);
    expect(screen.getByRole("alert")).toHaveTextContent(
      /FileUploadS\.tsx reads Sheet1.*Sheet2.*Sheet3/i
    );

    // Unchecking Impact and exporting produces only Sheet1, Sheet3, Optimizer
    fireEvent.click(screen.getByLabelText(/Impact/i));
    await act(async () => {
      await ref.current.getFormData();
    });
    expect(mockXlsxWrite).toHaveBeenCalledTimes(1);
    const wb = mockXlsxWrite.mock.calls[0][0] as XLSX.WorkBook;
    expect(wb.SheetNames).toEqual(["Sheet1", "Sheet3", "Optimizer"]);

    // Uncheck remaining sheets -> zero-sheet guard prevents xlsx.write
    fireEvent.click(screen.getByLabelText(/Sheet1/i));
    fireEvent.click(screen.getByLabelText(/Sheet3/i));
    fireEvent.click(screen.getByLabelText(/Optimizer/i));
    await act(async () => {
      await ref.current.getFormData();
    });
    expect(mockXlsxWrite).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText("Please select at least one sheet to export.")
    ).toBeInTheDocument();
  });

  test("syncs Impact and Optimizer sheet selection when results appear after mount without overriding user uncheck", async () => {
    mockMachineState = {
      ...mockMachineState,
      impactResult: null,
      optimizerResult: null,
    };

    const ref = createRef<any>();
    const { rerender } = render(<SaveData ref={ref} />);
    await waitFor(() => expect(ref.current).toBeTruthy());

    const impactCheckbox = () => screen.getByLabelText(/Impact/i) as HTMLInputElement;
    const optimizerCheckbox = () =>
      screen.getByLabelText(/Optimizer/i) as HTMLInputElement;

    expect(impactCheckbox()).toBeDisabled();
    expect(impactCheckbox()).not.toBeChecked();
    expect(optimizerCheckbox()).toBeDisabled();
    expect(optimizerCheckbox()).not.toBeChecked();

    // Impact appears after mount -> auto-checked
    mockMachineState = {
      ...mockMachineState,
      impactResult: sampleImpactResult,
    };
    rerender(<SaveData ref={ref} />);

    await waitFor(() => {
      expect(impactCheckbox()).toBeEnabled();
      expect(impactCheckbox()).toBeChecked();
    });

    // User explicitly unchecks Impact
    fireEvent.click(impactCheckbox());
    expect(impactCheckbox()).not.toBeChecked();

    // Optimizer appears later -> auto-checked, while Impact stays unchecked
    mockMachineState = {
      ...mockMachineState,
      optimizerResult: sampleOptimizerResult,
    };
    rerender(<SaveData ref={ref} />);

    await waitFor(() => {
      expect(optimizerCheckbox()).toBeEnabled();
      expect(optimizerCheckbox()).toBeChecked();
    });
    expect(impactCheckbox()).not.toBeChecked();
  });
});
