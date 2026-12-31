import React from "react";
import { render, fireEvent, waitFor, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { Drug_Info, ICustomGraphData } from "../../@types/graphs";

// -------------------- Shared Mock State & Spies --------------------
let mockState: any = {};
const mockActions = {
  updateIsLoading: jest.fn(),
  updateShowError: jest.fn(),
  updateThresholds: jest.fn(),
  updateTooManyModal: jest.fn(),
  updateSortTable: jest.fn(),
};

const mockIdbGet = jest.fn();
const mockIdbGetMany = jest.fn();
const mockIdbSetMany = jest.fn();
const mockIdbUpdate = jest.fn();

const mockGetGraphOfVector = jest.fn();
const mockGetGraphBlob = jest.fn();
const mockZipFile = jest.fn();
const mockZipGenerateAsync = jest.fn();
const mockAoaToSheet = jest.fn();
const mockBookNew = jest.fn();
const mockBookAppendSheet = jest.fn();
const mockXlsxWrite = jest.fn();

let mockLatestAgGridProps: any = null;
const mockCapturedTooManyModalProps: any[] = [];

// -------------------- Module Mocks (Offline & Deterministic) --------------------
jest.mock("little-state-machine", () => ({
  useStateMachine: () => ({
    state: mockState,
    actions: mockActions,
  }),
}));

jest.mock("idb-keyval", () => ({
  get: (...args: any[]) => mockIdbGet(...args),
  getMany: (...args: any[]) => mockIdbGetMany(...args),
  setMany: (...args: any[]) => mockIdbSetMany(...args),
  update: (...args: any[]) => mockIdbUpdate(...args),
}));

jest.mock("../../common/Helpers", () => {
  const actual = jest.requireActual("../../common/Helpers");
  return {
    ...actual,
    getGraphOfVector: (...args: any[]) => mockGetGraphOfVector(...args),
  };
});

jest.mock("react-windowed-select", () => {
  const ReactLib = require("react");
  return function MockWindowedSelect(props: any) {
    return ReactLib.createElement(
      "div",
      { "data-testid": props.id || "windowed-select" },
      props.value?.label || ""
    );
  };
});

jest.mock("jszip", () => {
  return class MockJSZip {
    file(...args: any[]) {
      return mockZipFile(...args);
    }
    generateAsync(...args: any[]) {
      return mockZipGenerateAsync(...args);
    }
  };
});

jest.mock("xlsx", () => ({
  utils: {
    book_new: (...args: any[]) => mockBookNew(...args),
    aoa_to_sheet: (...args: any[]) => mockAoaToSheet(...args),
    book_append_sheet: (...args: any[]) => mockBookAppendSheet(...args),
  },
  write: (...args: any[]) => mockXlsxWrite(...args),
}));

jest.mock("ag-grid-react", () => {
  const ReactLib = require("react");
  return {
    AgGridReact: ReactLib.forwardRef((props: any, _ref: any) => {
      mockLatestAgGridProps = props;
      return ReactLib.createElement("div", { "data-testid": "mock-ag-grid" });
    }),
  };
});

jest.mock("@fortawesome/react-fontawesome", () => {
  const ReactLib = require("react");
  return {
    FontAwesomeIcon: () =>
      ReactLib.createElement("span", { "data-testid": "fa-icon" }),
  };
});

jest.mock("../tooManyPopUp", () => {
  const ReactLib = require("react");
  return function MockTooManyModal(props: any) {
    mockCapturedTooManyModalProps.push(props);
    return ReactLib.createElement(
      "div",
      { "data-testid": "too-many-modal" },
      props.clickedVector
    );
  };
});

jest.mock("../Cytoscapejs", () => {
  const ReactLib = require("react");
  return ReactLib.forwardRef((props: any, ref: any) => {
    const alertLoadingRef = ReactLib.useRef(props.alertLoading);
    alertLoadingRef.current = props.alertLoading;

    const triggerNext = () => {
      Promise.resolve().then(() => alertLoadingRef.current?.());
    };

    ReactLib.useImperativeHandle(ref, () => ({
      layoutRender: jest.fn(() => triggerNext()),
      applyNodeColor: jest.fn(),
      applyOpacity: jest.fn(),
      applyNodeSize: jest.fn(),
      applyLayout: jest.fn(() => triggerNext()),
      getGraphBlob: (type: any) => mockGetGraphBlob(type),
      stopLayout: jest.fn(),
      fetchData: jest.fn(),
    }));

    ReactLib.useEffect(() => {
      triggerNext();
    }, []);

    return ReactLib.createElement("div", { "data-testid": "mock-cytoscape" });
  });
});

// -------------------- Components Under Test --------------------
import SaveGraphs from "../SaveGraphs";
import SaveData from "../SaveData";
import DrugDetailModal from "../DrugDetailModal";
import ContextMenu from "../ContextMenu";
import GraphBar from "../../bars/GraphBar";
import TableComponent from "../Table";

// -------------------- Helpers --------------------
const makeBaseState = (overrides: Record<string, any> = {}) => ({
  fileName: "test_dataset.csv",
  idHeader: "Protein",
  vectorsPrefix: "Vec",
  headers: ["VecA", "VecB"],
  organism: { label: "Homo sapiens", value: 9606 },
  scoreThreshold: 0.4,
  vectorsHeaders: ["VecA", "VecB"],
  vectorsLastLayout: [],
  isLoading: false,
  isSetSuggestions: true,
  isSetNamesMap: true,
  showError: false,
  thresholds: {
    VecA: { pos: 0.2, neg: -0.2 },
    VecB: { pos: 0.3, neg: -0.3 },
  },
  tooManyModal: { VecA: 0, VecB: 0 },
  sortTable: [],
  normalization: {},
  normalizationParams: {},
  zeroVarianceVectors: [],
  ...overrides,
});

const sampleDrug = (overrides: Partial<Drug_Info> = {}): Drug_Info => ({
  drug_id: 1,
  drug_name: "Aspirin",
  EMA: true,
  FDA: true,
  EN: false,
  WHO: true,
  Generic: true,
  Year: 1999,
  Other: "",
  DrugBank_ID: "DB00945",
  ChEMBL: "25",
  ATC: "N02BA01",
  Indications: "Pain relief",
  targets: ["TP53", "BRCA1"],
  ...overrides,
});

const emptyGraphData: ICustomGraphData = {
  nodes: [],
  links: [],
  drugs: {},
};

beforeEach(() => {
  jest.clearAllMocks();
  mockLatestAgGridProps = null;
  mockCapturedTooManyModalProps.length = 0;
  mockState = makeBaseState();

  mockIdbGet.mockResolvedValue(undefined);
  mockIdbGetMany.mockResolvedValue([]);
  mockIdbSetMany.mockResolvedValue(undefined);
  mockIdbUpdate.mockResolvedValue(undefined);
  mockZipGenerateAsync.mockResolvedValue(new Blob(["zip-bytes"]));
  mockBookNew.mockReturnValue({});
  mockAoaToSheet.mockImplementation((aoa: any) => ({ aoa }));
  mockXlsxWrite.mockReturnValue(new Uint8Array([1, 2, 3]));
  mockGetGraphBlob.mockImplementation((type: any) =>
    type ? new Blob([`blob-${type}`]) : null
  );

  (global.URL as any).createObjectURL = jest.fn(() => "blob:mock-url");
  (global.URL as any).revokeObjectURL = jest.fn();
  jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

// ============================================================================
// BUG-29: SaveGraphs
// ============================================================================
describe("BUG-29: SaveGraphs", () => {
  test("does not crash on mount when state.vectorsHeaders is empty", () => {
    mockState = makeBaseState({
      vectorsHeaders: [],
      thresholds: {},
    });

    expect(() => render(<SaveGraphs />)).not.toThrow();
  });

  test("looks up thresholds by vector key string instead of numeric graphIdxRef", async () => {
    const accessedKeys: (string | symbol)[] = [];
    const thresholdsProxy = new Proxy(
      {
        VecA: { pos: 0.25, neg: -0.25 },
      },
      {
        get(target: any, prop) {
          accessedKeys.push(prop);
          return target[prop];
        },
      }
    );

    mockState = makeBaseState({
      vectorsHeaders: ["VecA"],
      thresholds: thresholdsProxy,
      isLoading: false,
      tooManyModal: { VecA: 600 },
    });

    mockGetGraphOfVector.mockResolvedValue({
      graphData: emptyGraphData,
      missingNodes: [],
      alternatives: [],
    });

    const ref = React.createRef<any>();
    const { findByText, rerender } = render(<SaveGraphs ref={ref} />);
    await findByText("VecA:");

    mockState = makeBaseState({
      vectorsHeaders: ["VecA"],
      thresholds: thresholdsProxy,
      isLoading: true,
      tooManyModal: { VecA: 600 },
    });
    rerender(<SaveGraphs ref={ref} />);

    await act(async () => {
      await ref.current.getFormData();
    });

    await waitFor(() => {
      expect(mockGetGraphOfVector).toHaveBeenCalledTimes(1);
    });

    // Must never index state.thresholds with numeric index "0"
    expect(accessedKeys).not.toContain("0");
    // TooManyModal must not receive undefined thresholds
    const lastModalProps =
      mockCapturedTooManyModalProps[mockCapturedTooManyModalProps.length - 1];
    expect(lastModalProps?.thresholds).toEqual({ pos: 0.25, neg: -0.25 });
  });

  test("resumes batch build when index 0 triggers TooManyModal and thresholds update", async () => {
    mockState = makeBaseState({
      vectorsHeaders: ["VecA", "VecB"],
      thresholds: {
        VecA: { pos: 0.1, neg: -0.1 },
        VecB: { pos: 0.2, neg: -0.2 },
      },
      tooManyModal: { VecA: 0, VecB: 0 },
    });

    // First call (index 0) triggers TooManyModal by returning node count > 500
    mockGetGraphOfVector.mockResolvedValueOnce(650).mockResolvedValueOnce({
      graphData: emptyGraphData,
      missingNodes: [],
      alternatives: [],
    });

    const ref = React.createRef<any>();
    const { rerender } = render(<SaveGraphs ref={ref} />);

    await act(async () => {
      await ref.current.getFormData();
    });

    expect(mockGetGraphOfVector).toHaveBeenCalledTimes(1);

    // User updates thresholds in TooManyModal -> state.thresholds reference changes
    mockState = makeBaseState({
      vectorsHeaders: ["VecA", "VecB"],
      thresholds: {
        VecA: { pos: 0.5, neg: -0.5 },
        VecB: { pos: 0.2, neg: -0.2 },
      },
      tooManyModal: { VecA: -1, VecB: 0 },
    });

    rerender(<SaveGraphs ref={ref} />);

    await waitFor(() => {
      expect(mockGetGraphOfVector).toHaveBeenCalledTimes(2);
    });
  });

  test("does not overwrite graph fileType with null when Apply-All is clicked untouched", async () => {
    mockState = makeBaseState({
      vectorsHeaders: ["VecA"],
      thresholds: { VecA: { pos: 0.2, neg: -0.2 } },
      tooManyModal: { VecA: 0 },
      isLoading: false,
    });

    mockGetGraphOfVector.mockResolvedValue({
      graphData: emptyGraphData,
      missingNodes: [],
      alternatives: [],
    });

    const ref = React.createRef<any>();
    const { findByText, getAllByText, rerender } = render(<SaveGraphs ref={ref} />);

    // Wait for initial getData() to populate graphsStatus in DOM
    await findByText("VecA:");

    // Click the untouched "Apply" button for File Type (last Apply-All option)
    const applyButtons = getAllByText("Apply");
    fireEvent.click(applyButtons[applyButtons.length - 1]);

    // Switch to loading state so InvisibleComponent mounts Cytoscapejs mock
    mockState = { ...mockState, isLoading: true };
    rerender(<SaveGraphs ref={ref} />);

    await act(async () => {
      await ref.current.getFormData();
    });

    await waitFor(() => {
      expect(mockGetGraphBlob).toHaveBeenCalled();
    });

    // File type must remain valid ("png"), not undefined/null
    expect(mockGetGraphBlob).toHaveBeenCalledWith("png");
    await waitFor(() => {
      expect(mockZipFile).toHaveBeenCalled();
    });
    const [filename, blob] = mockZipFile.mock.calls[0];
    expect(filename).toBe("VecA.png");
    expect(blob).toBeInstanceOf(Blob);
  });
});

// ============================================================================
// BUG-30: SaveData
// ============================================================================
describe("BUG-30: SaveData", () => {
  test("does not crash when suggestionsObj is absent from IndexedDB", async () => {
    mockIdbGetMany.mockResolvedValueOnce([
      undefined,
      {
        TP53: { stringName: "other", stringId: -1 },
      },
    ]);

    const { findByText } = render(<SaveData />);

    // Unmatched protein should still be listed even without suggestionsObj
    await expect(findByText("TP53")).resolves.toBeInTheDocument();
  });

  test("aligns exported Sheet1 and Sheet2 columns with state.vectorsHeaders when state.headers differs", async () => {
    mockState = makeBaseState({
      idHeader: "Protein",
      headers: ["Protein", "VecB", "VecA"],
      vectorsHeaders: ["VecA", "VecB"],
      thresholds: {
        VecB: { pos: 0.9, neg: -0.9 },
        VecA: { pos: 0.1, neg: -0.1 },
      },
    });

    mockIdbGetMany.mockImplementation((keys: string[]) => {
      if (keys[0] === "suggestionsObj") {
        return Promise.resolve([
          { alternative_match: {}, no_match: [] },
          { P1: { stringName: "STR_P1", stringId: 101 } },
        ]);
      }
      if (keys[0] === "namesStringMap") {
        return Promise.resolve([
          { P1: { stringName: "STR_P1", stringId: 101 } },
          ["P1"],
        ]);
      }
      const dataMap: Record<string, any[]> = {
        Protein_data: ["P1"],
        VecA_data: [1.11],
        VecB_data: [2.22],
      };
      return Promise.resolve(keys.map((k) => dataMap[k]));
    });

    const ref = React.createRef<any>();
    render(<SaveData ref={ref} />);

    await waitFor(() => {
      expect(mockIdbGetMany).toHaveBeenCalledWith([
        "suggestionsObj",
        "namesStringMap",
      ]);
    });

    await act(async () => {
      await ref.current.getFormData();
    });

    const sheet1Aoa = mockAoaToSheet.mock.calls[0][0];
    const sheet2Aoa = mockAoaToSheet.mock.calls[1][0];

    // Sheet1 header is [Protein, STRING Name, STRING ID, VecA, VecB]
    expect(sheet1Aoa[0]).toEqual([
      "Protein",
      "STRING Name",
      "STRING ID",
      "VecA",
      "VecB",
    ]);
    // Data row must align VecA=1.11, VecB=2.22 (no extra Protein_data column or swapped order)
    expect(sheet1Aoa[1]).toEqual(["P1", "STR_P1", "101", 1.11, 2.22]);

    // Sheet2 thresholds must align with vectorsHeaders [VecA, VecB]
    expect(sheet2Aoa[1]).toEqual(["Positive Threshold", "0.1", "0.9"]);
    expect(sheet2Aoa[2]).toEqual(["Negative Threshold", "-0.1", "-0.9"]);
  });

  test("keeps isLoading true while initial getData() is still pending", () => {
    let resolveGetMany!: (val: any) => void;
    mockIdbGetMany.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveGetMany = resolve;
      })
    );

    render(<SaveData />);

    expect(mockActions.updateIsLoading).toHaveBeenCalledWith({
      isLoading: true,
    });
    // Must NOT toggle isLoading off synchronously before getData finishes
    expect(mockActions.updateIsLoading).not.toHaveBeenCalledWith({
      isLoading: false,
    });

    resolveGetMany([{ alternative_match: {}, no_match: [] }, {}]);
  });

  test("resets isLoading to false in finally when getFormData fails", async () => {
    mockIdbGetMany
      .mockResolvedValueOnce([{ alternative_match: {}, no_match: [] }, {}])
      .mockRejectedValueOnce(new Error("IDB read failure"));

    const ref = React.createRef<any>();
    render(<SaveData ref={ref} />);

    await waitFor(() => {
      expect(mockIdbGetMany).toHaveBeenCalledTimes(1);
    });
    mockActions.updateIsLoading.mockClear();

    await expect(ref.current.getFormData()).rejects.toThrow("IDB read failure");
    expect(mockActions.updateIsLoading).toHaveBeenCalledWith({
      isLoading: false,
    });
  });

  test("handles empty header data in columnsToRows without hitting -Infinity crash", async () => {
    mockState = makeBaseState({
      headers: ["VecA"],
      vectorsHeaders: ["VecA"],
    });

    mockIdbGetMany
      .mockResolvedValueOnce([
        { alternative_match: {}, no_match: [] },
        { P1: { stringName: "STR_P1", stringId: 101 } },
      ])
      // All header data missing -> columns filtered to [] -> Math.max(...[]) = -Infinity
      .mockResolvedValueOnce([undefined])
      .mockResolvedValueOnce([
        { P1: { stringName: "STR_P1", stringId: 101 } },
        ["P1"],
      ]);

    const ref = React.createRef<any>();
    render(<SaveData ref={ref} />);

    await waitFor(() => {
      expect(mockIdbGetMany).toHaveBeenCalledTimes(1);
    });

    await expect(ref.current.getFormData()).resolves.toBeUndefined();
  });
});

// ============================================================================
// BUG-21: DrugDetailModal
// ============================================================================
describe("BUG-21: DrugDetailModal", () => {
  test("replaces rowData instead of duplicating rows when data prop updates", () => {
    const drug1 = sampleDrug({ drug_id: 1, drug_name: "DrugOne" });
    const drug2 = sampleDrug({ drug_id: 2, drug_name: "DrugTwo" });

    const { rerender } = render(
      <DrugDetailModal data={[drug1]} main_target="TP53" exitModal={jest.fn()} />
    );

    expect(mockLatestAgGridProps.rowData).toHaveLength(1);

    rerender(
      <DrugDetailModal data={[drug2]} main_target="TP53" exitModal={jest.fn()} />
    );

    expect(mockLatestAgGridProps.rowData).toHaveLength(1);
    expect(mockLatestAgGridProps.rowData[0]["Drug Name"]).toBe("DrugTwo");
  });

  test("does not mutate React rowData state across repeated Download clicks", () => {
    const capturedBlobs: string[] = [];
    const OriginalBlob = global.Blob;
    jest.spyOn(global, "Blob").mockImplementation((parts?: any[], opts?: any) => {
      capturedBlobs.push(String(parts?.[0] ?? ""));
      return new OriginalBlob(parts, opts);
    });

    const { getByText } = render(
      <DrugDetailModal
        data={[sampleDrug({ targets: ["TP53", "BRCA1"] })]}
        main_target="TP53"
        exitModal={jest.fn()}
      />
    );

    const downloadBtn = getByText("Download");
    fireEvent.click(downloadBtn);
    fireEvent.click(downloadBtn);

    expect(capturedBlobs).toHaveLength(2);
    // Repeated clicks must produce identical CSV without accumulating extra quotes
    expect(capturedBlobs[1]).toBe(capturedBlobs[0]);
    // In-state rowData must remain unmutated
    expect(mockLatestAgGridProps.rowData[0]["Targets in Network"]).toBe(
      "TP53, BRCA1"
    );
  });

  test("quotes CSV cells containing commas (Indications and Drug Name)", () => {
    const capturedBlobs: string[] = [];
    const OriginalBlob = global.Blob;
    jest.spyOn(global, "Blob").mockImplementation((parts?: any[], opts?: any) => {
      capturedBlobs.push(String(parts?.[0] ?? ""));
      return new OriginalBlob(parts, opts);
    });

    const { getByText } = render(
      <DrugDetailModal
        data={[
          sampleDrug({
            drug_name: "Aspirin, buffered",
            Indications: "Breast cancer, ovarian cancer",
          }),
        ]}
        main_target="TP53"
        exitModal={jest.fn()}
      />
    );

    fireEvent.click(getByText("Download"));

    const csv = capturedBlobs[0];
    expect(csv).toContain('"Aspirin, buffered"');
    expect(csv).toContain('"Breast cancer, ovarian cancer"');
  });
});

// ============================================================================
// BUG-22: ContextMenu
// ============================================================================
describe("BUG-22: ContextMenu", () => {
  test("does not mutate position.y prop directly and updates rendered top style when flipping up", () => {
    Object.defineProperty(window, "innerHeight", {
      writable: true,
      configurable: true,
      value: 600,
    });

    jest
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        x: 100,
        y: 550,
        top: 550,
        left: 100,
        right: 220,
        bottom: 750,
        width: 120,
        height: 200,
        toJSON: () => {},
      } as DOMRect);

    const position = { x: 100, y: 550 };
    const { container } = render(
      <ContextMenu
        position={position}
        depth={0}
        items={[{ label: "Action", icon: "star" as any }]}
      />
    );

    const menuEl = container.querySelector(".custom-context-menu") as HTMLElement;
    // Must not mutate caller's prop object
    expect(position.y).toBe(550);
    // Must re-render with flipped top position (550 - 200 = 350px)
    expect(menuEl.style.top).toBe("350px");
  });

  test("does not trigger setState during render via getPos(index) when opening a submenu", () => {
    Object.defineProperty(window, "innerHeight", {
      writable: true,
      configurable: true,
      value: 800,
    });

    jest
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        x: 10,
        y: 10,
        top: 10,
        left: 10,
        right: 150,
        bottom: 40,
        width: 140,
        height: 30,
        toJSON: () => {},
      } as DOMRect);

    let commitCount = 0;
    const getElementByIdSpy = jest.spyOn(document, "getElementById");

    const { getByText } = render(
      <React.Profiler
        id="context-menu"
        onRender={() => {
          commitCount += 1;
        }}
      >
        <ContextMenu
          position={{ x: 10, y: 10 }}
          depth={0}
          items={[
            {
              label: "Layout",
              icon: "star" as any,
              submenu: [{ label: "Circle", icon: "star" as any }],
            },
          ]}
        />
      </React.Profiler>
    );

    commitCount = 0;
    getElementByIdSpy.mockClear();

    fireEvent.mouseEnter(getByText("Layout"));

    const menuItemLookups = getElementByIdSpy.mock.calls.filter(
      ([id]) => id === "menuItem0_0"
    ).length;

    // A render-phase setSubMenuXPos causes React to discard and re-run render synchronously,
    // invoking getPos(0) twice within a single commit (menuItemLookups === 2 while commitCount === 1).
    expect(menuItemLookups).toBeLessThanOrEqual(commitCount);
  });
});

// ============================================================================
// BUG-23: GraphBar
// ============================================================================
describe("BUG-23: GraphBar", () => {
  const baseGraphBarProps = {
    openTable: false,
    setOpenTable: jest.fn(),
    nodesNum: 5,
    linksNum: 4,
    missingNodes: [],
    alternativeNames: [] as [string, string][],
    thresholds: { pos: 0.2, neg: -0.2 },
    setThresholds: jest.fn(),
  };

  test("does not throw when a missingNode has undefined value", () => {
    expect(() =>
      render(
        <GraphBar
          {...baseGraphBarProps}
          missingNodes={[{ orgName: "TP53", value: undefined as any }]}
        />
      )
    ).not.toThrow();
  });

  test("renders CollapseSection as a JSX component rather than invoking it as a plain function", () => {
    const { getByText } = render(<GraphBar {...baseGraphBarProps} />);
    const missingNodesBtn = getByText(/Missing Nodes/);

    // Walk up the React fiber tree from the button to its nearest function component owner
    const fiberKey = Object.keys(missingNodesBtn).find((k) =>
      k.startsWith("__reactFiber$")
    );
    expect(fiberKey).toBeDefined();

    let fiber = (missingNodesBtn as any)[fiberKey!];
    while (fiber && typeof fiber.type !== "function") {
      fiber = fiber.return;
    }

    // When invoked as <CollapseSection />, the owning component is CollapseSection, not GraphBar
    expect(fiber?.type?.name).toBe("CollapseSection");
  });
});

// ============================================================================
// BUG-32: Table
// ============================================================================
describe("BUG-32: Table", () => {
  test("registers every string cellRenderer referenced in columnDefs (including expandableCell)", () => {
    const graphData: ICustomGraphData = {
      nodes: [
        {
          id: "TP53",
          string_name: "TP53",
          info: "",
          color: "#0047AB",
          size: 0.8,
          drug: [1, 2],
          links: ["BRCA1"],
          linksWeights: 0.5,
        },
      ],
      links: [],
      drugs: {},
    };

    render(<TableComponent data={graphData} clickedVector="VecA" />);

    const registeredComponents = mockLatestAgGridProps.components || {};
    const stringRenderers = (mockLatestAgGridProps.columnDefs || [])
      .map((col: any) => col.cellRenderer)
      .filter((r: any) => typeof r === "string");

    for (const rendererName of stringRenderers) {
      expect(registeredComponents).toHaveProperty(rendererName);
    }
  });

  test("computes signed Final Score as size/2 and Protein Deviation Score as |size|/2 for isolated nodes with linksWeights === 0 and non-zero size", () => {
    const graphData: ICustomGraphData = {
      nodes: [
        {
          id: "ISOLATED_NODE",
          string_name: "ISOLATED_NODE",
          info: "",
          color: "#ff0000",
          size: -0.8,
          drug: [],
          links: [],
          linksWeights: 0,
        },
      ],
      links: [],
      drugs: {},
    };

    render(<TableComponent data={graphData} clickedVector="VecA" />);

    expect(mockLatestAgGridProps.rowData).toHaveLength(1);
    expect(mockLatestAgGridProps.rowData[0]["Final Score"]).toBe(-0.4);
    expect(mockLatestAgGridProps.rowData[0]["Protein Deviation Score"]).toBe(
      0.4
    );
  });
});

// ============================================================================
// Branch C2 Security Hardening Regressions
// ============================================================================
describe("Branch C2 Security Hardening", () => {
  const captureCreatedAnchors = () => {
    const anchors: HTMLAnchorElement[] = [];
    const origCreateElement = document.createElement.bind(document);
    jest
      .spyOn(document, "createElement")
      .mockImplementation(((tagName: string, options?: any) => {
        const el = origCreateElement(tagName, options);
        if (tagName.toLowerCase() === "a") {
          anchors.push(el as HTMLAnchorElement);
        }
        return el;
      }) as typeof document.createElement);
    return anchors;
  };

  test("SaveGraphs sanitizes ZIP entry filenames (Zip Slip) and download filename", async () => {
    const anchors = captureCreatedAnchors();
    mockState = makeBaseState({
      fileName: "secret/my\\dataset.csv",
      vectorsHeaders: ["../../etc/passwd", "dir\\evil"],
      thresholds: {
        "../../etc/passwd": { pos: 0.2, neg: -0.2 },
        "dir\\evil": { pos: 0.3, neg: -0.3 },
      },
      tooManyModal: {},
      isLoading: false,
    });

    mockGetGraphOfVector.mockResolvedValue({
      graphData: emptyGraphData,
      missingNodes: [],
      alternatives: [],
    });

    const ref = React.createRef<any>();
    const { findByText, rerender } = render(<SaveGraphs ref={ref} />);
    await findByText("dir\\evil:");

    mockState = { ...mockState, isLoading: true };
    rerender(<SaveGraphs ref={ref} />);

    await act(async () => {
      await ref.current.getFormData();
    });

    await waitFor(() => {
      expect(mockZipFile).toHaveBeenCalledTimes(2);
    });

    const zipFilenames = mockZipFile.mock.calls.map(([name]) => name);
    for (const name of zipFilenames) {
      expect(name).not.toContain("..");
      expect(name).not.toContain("/");
      expect(name).not.toContain("\\");
    }
    expect(zipFilenames).toEqual(["______etc_passwd.png", "dir_evil.png"]);

    await waitFor(() => {
      expect((global.URL as any).revokeObjectURL).toHaveBeenCalledWith("blob:mock-url");
    });
    expect(anchors[0]?.download).toBe("secret_my_dataset_graphs.zip");
  });

  test("SaveGraphs guards __proto__ and constructor keys on plain objects", async () => {
    const normalization = JSON.parse('{"__proto__": "zscore", "VecA": "minmax"}');
    const normalizationParams = JSON.parse(
      '{"__proto__": {"method": "zscore"}, "VecA": {"method": "minmax"}}'
    );
    mockState = makeBaseState({
      vectorsHeaders: ["__proto__", "constructor", "VecA"],
      thresholds: { VecA: { pos: 0.2, neg: -0.2 } },
      tooManyModal: {},
      normalization,
      normalizationParams,
    });

    mockGetGraphOfVector.mockResolvedValue({
      graphData: emptyGraphData,
      missingNodes: [],
      alternatives: [],
    });

    const ref = React.createRef<any>();
    const { findByText, rerender } = render(<SaveGraphs ref={ref} />);
    await findByText("VecA:");

    mockState = { ...mockState, isLoading: true };
    rerender(<SaveGraphs ref={ref} />);

    await act(async () => {
      await ref.current.getFormData();
    });

    await waitFor(() => {
      expect(mockGetGraphOfVector).toHaveBeenCalled();
    });

    expect((Object.prototype as any).Layout).toBeUndefined();
    expect((Object.prototype as any).fileType).toBeUndefined();
    // First call is for "__proto__": safeGet must return "none" / undefined instead of Object.prototype
    expect(mockGetGraphOfVector.mock.calls[0][6]).toBe("none");
    expect(mockGetGraphOfVector.mock.calls[0][7]).toBeUndefined();
  });

  test("SaveData neutralizes formula-injection triggers in Sheet1/2/3 while preserving numbers and sanitizing filename", async () => {
    const anchors = captureCreatedAnchors();
    mockState = makeBaseState({
      fileName: "evil\\path/export.csv",
      idHeader: '=HYPERLINK("http://evil")',
      vectorsPrefix: "+cmd",
      organism: { label: "@SUM(1,1)", value: 9606 },
      vectorsHeaders: ["=EVIL_VEC", "\tTAB_VEC", "\rCR_VEC"],
      thresholds: {
        "=EVIL_VEC": { pos: 0.5, neg: -0.5 },
        "\tTAB_VEC": { pos: "=1+1" as any, neg: "-cmd|calc" as any },
        "\rCR_VEC": { pos: 0.1, neg: -0.1 },
      },
    });

    mockIdbGetMany.mockImplementation((keys: string[]) => {
      if (keys[0] === "suggestionsObj") {
        return Promise.resolve([
          { alternative_match: {}, no_match: [] },
          { "=CMD|calc": { stringName: "-EVIL_STR", stringId: 101 } },
        ]);
      }
      if (keys[0] === "namesStringMap") {
        return Promise.resolve([
          { "=CMD|calc": { stringName: "-EVIL_STR", stringId: 101 } },
          ["=CMD|calc"],
        ]);
      }
      const dataMap: Record<string, any[]> = {
        "=EVIL_VEC_data": [1.25],
        "\tTAB_VEC_data": [-2.5],
        "\rCR_VEC_data": ["@formula"],
      };
      return Promise.resolve(keys.map((k) => dataMap[k]));
    });

    const ref = React.createRef<any>();
    render(<SaveData ref={ref} />);

    await waitFor(() => {
      expect(mockIdbGetMany).toHaveBeenCalledWith([
        "suggestionsObj",
        "namesStringMap",
      ]);
    });

    await act(async () => {
      await ref.current.getFormData();
    });

    const sheet1Aoa = mockAoaToSheet.mock.calls[0][0];
    const sheet2Aoa = mockAoaToSheet.mock.calls[1][0];
    const sheet3Aoa = mockAoaToSheet.mock.calls[2][0];

    expect(sheet1Aoa[0]).toEqual([
      '\'=HYPERLINK("http://evil")',
      "STRING Name",
      "STRING ID",
      "'=EVIL_VEC",
      "'\tTAB_VEC",
      "'\rCR_VEC",
    ]);
    expect(sheet1Aoa[1]).toEqual([
      "'=CMD|calc",
      "'-EVIL_STR",
      "101",
      1.25,
      -2.5,
      "'@formula",
    ]);
    expect(typeof sheet1Aoa[1][3]).toBe("number");
    expect(typeof sheet1Aoa[1][4]).toBe("number");

    expect(sheet2Aoa[0]).toEqual([
      "Threshold\\Header",
      "'=EVIL_VEC",
      "'\tTAB_VEC",
      "'\rCR_VEC",
    ]);
    expect(sheet2Aoa[1]).toEqual(["Positive Threshold", "0.5", "'=1+1", "0.1"]);
    expect(sheet2Aoa[2]).toEqual(["Negative Threshold", "-0.5", "'-cmd|calc", "-0.1"]);

    expect(sheet3Aoa[1]).toEqual(["Organism", "'@SUM(1,1)", "9606"]);
    expect(sheet3Aoa[2]).toEqual(["Numeric Column Prefix", "'+cmd"]);
    expect(sheet3Aoa[3]).toEqual(["Names Column", '\'=HYPERLINK("http://evil")']);

    expect(anchors[0]?.download).toBe("evil_path_export.xlsx");
    expect((global.URL as any).revokeObjectURL).toHaveBeenCalledWith("blob:mock-url");
  });

  test("SaveData skips __proto__ and constructor keys in getData and applyAll", async () => {
    const namesStringMap = JSON.parse(
      '{"__proto__": {"stringName": "Polluted", "stringId": -1}, "constructor": {"stringName": "Ctor", "stringId": 200}, "TP53": {"stringName": "TP53", "stringId": -1}}'
    );
    mockIdbGetMany.mockResolvedValueOnce([
      { alternative_match: {}, no_match: ["constructor"] },
      namesStringMap,
    ]);

    const { findByText, getByText, queryByText } = render(<SaveData />);
    await findByText("TP53");

    expect(queryByText("__proto__")).toBeNull();
    expect(queryByText("constructor")).toBeNull();

    fireEvent.click(getByText("Remove All"));

    expect((Object.prototype as any).accepted).toBeUndefined();
    expect((Object.prototype as any).string_name).toBeUndefined();
  });

  test("DrugDetailModal sanitizes download filename and revokes object URL even if click throws", () => {
    const anchors = captureCreatedAnchors();
    const clickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {
        throw new Error("click blocked");
      });
    const onWindowError = (e: Event) => e.preventDefault();
    window.addEventListener("error", onWindowError);

    try {
      const { getByText } = render(
        <DrugDetailModal
          data={[sampleDrug()]}
          main_target="../../evil/TP53"
          exitModal={jest.fn()}
        />
      );

      fireEvent.click(getByText("Download"));
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(anchors[0]?.download).toBe("drugs_targeting_______evil_TP53.csv");
      expect((global.URL as any).revokeObjectURL).toHaveBeenCalledWith("blob:mock-url");
    } finally {
      window.removeEventListener("error", onWindowError);
    }
  });
});
