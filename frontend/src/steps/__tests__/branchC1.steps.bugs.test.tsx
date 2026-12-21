import React from "react";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
} from "@testing-library/react";
import "@testing-library/jest-dom";

// --- Shared mock state & spies ---
const mockIdbStore = new Map<string, any>();
let mockGetImpl: (key: string) => Promise<any> = (key) =>
  Promise.resolve(mockIdbStore.get(key));
let mockGetManyImpl: (keys: string[]) => Promise<any[]> = (keys) =>
  Promise.resolve(keys.map((k) => mockIdbStore.get(k)));
let mockSetImpl: (key: string, val: any) => Promise<void> = (key, val) => {
  mockIdbStore.set(key, val);
  return Promise.resolve();
};
let mockSetManyImpl: (entries: [any, any][]) => Promise<void> = (entries) => {
  for (const [k, v] of entries) {
    mockIdbStore.set(k, v);
  }
  return Promise.resolve();
};
let mockUpdateImpl: (key: string, updater: (v: any) => any) => Promise<void> = (
  key,
  updater
) => {
  const next = updater(mockIdbStore.get(key));
  mockIdbStore.set(key, next);
  return Promise.resolve();
};

jest.mock("idb-keyval", () => ({
  get: (key: string) => mockGetImpl(key),
  getMany: (keys: string[]) => mockGetManyImpl(keys),
  set: (key: string, val: any) => mockSetImpl(key, val),
  setMany: (entries: [any, any][]) => mockSetManyImpl(entries),
  update: (key: string, updater: (v: any) => any) =>
    mockUpdateImpl(key, updater),
  clear: () => {
    mockIdbStore.clear();
    return Promise.resolve();
  },
  keys: () => Promise.resolve(Array.from(mockIdbStore.keys())),
}));

const mockMakePostRequest = jest.fn();
jest.mock("../../common/PostRequest", () => ({
  makePostRequest: (...args: any[]) => mockMakePostRequest(...args),
}));

const mockGetGraphOfVector = jest.fn();
const mockGetSuperposedGraph = jest.fn();
jest.mock("../../common/Helpers", () => ({
  getGraphOfVector: (...args: any[]) => mockGetGraphOfVector(...args),
  getSuperposedGraph: (...args: any[]) => mockGetSuperposedGraph(...args),
}));

// --- App route mocks for BUG-10 ---
let mockShouldCrashHome = false;
jest.mock("../../pages/Home", () => () => {
  if (mockShouldCrashHome) {
    throw new Error("Simulated HomePage render crash");
  }
  return <div data-testid="home-page">Home</div>;
});
jest.mock("../../pages/Action", () => () => (
  <div data-testid="action-page">Action</div>
));
jest.mock("../../pages/Tutorial", () => () => (
  <div data-testid="tutorial-page">Tutorial</div>
));
jest.mock("../../bars/Topbar", () => () => <div data-testid="topbar" />);
jest.mock("../../bars/Footer", () => () => <div data-testid="footer" />);

// --- Heavy child component mocks for ResultS (BUG-27) & FileDetailsS (BUG-31) ---
jest.mock("../../bars/VectorsButtons", () => () => (
  <div data-testid="vectors-buttons" />
));
jest.mock("../../bars/GraphBar", () => () => <div data-testid="graph-bar" />);
jest.mock("../../components/Loading", () => () => (
  <div data-testid="loading-component">Loading...</div>
));
jest.mock("../../components/Table", () => () => (
  <div data-testid="table-component" />
));
jest.mock("../../components/ErrorScreen", () => () => (
  <div data-testid="error-screen">Error Screen</div>
));
jest.mock("../../components/tooManyPopUp", () => () => (
  <div data-testid="too-many-popup" />
));
jest.mock("../../components/Cytoscapejs", () => {
  const React = require("react");
  return React.forwardRef((_props: any, _ref: any) => (
    <div data-testid="cytoscape-graph">Cytoscape Graph</div>
  ));
});
jest.mock("react-windowed-select", () => (props: any) => (
  <select
    id={props.id}
    aria-label="Organism"
    value={props.value?.value ?? ""}
    onChange={(e) => {
      const found = (props.options || []).find(
        (o: any) => String(o.value) === e.target.value
      );
      if (found) props.onChange(found);
    }}
  >
    {(props.options || []).slice(0, 5).map((opt: any) => (
      <option key={opt.value} value={opt.value}>
        {opt.label}
      </option>
    ))}
  </select>
));

// --- Configurable little-state-machine mock that runs real reducers and records calls ---
let mockCurrentMachineState: any = {};
const mockMachineActionCalls: Record<string, any[]> = {};

function resetMachineState(overrides: Record<string, any> = {}) {
  mockCurrentMachineState = {
    fileName: "",
    headers: [],
    idHeader: "",
    vectorsPrefix: "",
    vectorsHeaders: [],
    thresholds: {},
    scoreThreshold: 0.4,
    organism: { label: "Homo sapiens", value: 9606 },
    isLoading: false,
    showError: false,
    isSetSuggestions: false,
    isSetNamesMap: false,
    tooManyModal: {},
    normalization: {},
    normalizationParams: {},
    zeroVarianceVectors: [],
    ...overrides,
  };
  for (const k of Object.keys(mockMachineActionCalls)) {
    delete mockMachineActionCalls[k];
  }
}

jest.mock("little-state-machine", () => {
  const React = require("react");
  return {
    useStateMachine: (actionMap: Record<string, Function> = {}) => {
      const [state, setState] = React.useState(() => mockCurrentMachineState);
      const stateRef = React.useRef(state);
      stateRef.current = state;

      const actions = React.useMemo(() => {
        const wrapped: Record<string, Function> = {};
        for (const [name, reducer] of Object.entries(actionMap)) {
          wrapped[name] = (payload: any) => {
            if (!mockMachineActionCalls[name]) mockMachineActionCalls[name] = [];
            mockMachineActionCalls[name].push(payload);
            const next = reducer(mockCurrentMachineState, payload);
            mockCurrentMachineState = next;
            setState(next);
          };
        }
        return wrapped;
      }, []);

      return { state, actions };
    },
  };
});

import App from "../../App";
import OthersS from "../OthersS";
import FileUploadStep from "../FileUploadS";
import Result from "../ResultS";
import SuggestionsS from "../SuggestionsS";
import FileDetailsStep from "../FileDetailsS";
import Switchable from "../../components/Switchable";
import ErrorInputText from "../../components/ErrorInputText";

describe("Branch C1 steps & components bugs reproduction (BUG-10, BUG-25..28, BUG-31, BUG-33, BUG-34)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIdbStore.clear();
    mockShouldCrashHome = false;
    resetMachineState();
    mockGetImpl = (key) => Promise.resolve(mockIdbStore.get(key));
    mockGetManyImpl = (keys) =>
      Promise.resolve(keys.map((k) => mockIdbStore.get(k)));
    mockSetImpl = (key, val) => {
      mockIdbStore.set(key, val);
      return Promise.resolve();
    };
    mockSetManyImpl = (entries) => {
      for (const [k, v] of entries) {
        mockIdbStore.set(k, v);
      }
      return Promise.resolve();
    };
    mockUpdateImpl = (key, updater) => {
      const next = updater(mockIdbStore.get(key));
      mockIdbStore.set(key, next);
      return Promise.resolve();
    };
  });

  test("BUG-10: App must wrap routes in an ErrorBoundary so an uncaught render error shows fallback UI instead of crashing the whole app", () => {
    mockShouldCrashHome = true;
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    try {
      let renderError: unknown = null;
      let container: HTMLElement | null = null;
      try {
        const res = render(<App />);
        container = res.container;
      } catch (err) {
        renderError = err;
      }

      expect(renderError).toBeNull();
      expect(container?.textContent?.trim().length).toBeGreaterThan(0);
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("BUG-25: OthersS must guard missing suggestionsObj before accessing suggestionsObj.no_match and call updateShowError", async () => {
    // suggestionsObj is missing from IndexedDB (e.g. after saved workbook upload)
    mockIdbStore.set("namesStringMap", {
      TP53: { stringId: -1, stringName: "other" },
    });

    const unhandled: any[] = [];
    const onUnhandled = (reason: any) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      render(<OthersS step={4} goNextStep={jest.fn()} />);

      await new Promise((r) => setTimeout(r, 20));

      expect(unhandled).toHaveLength(0);
      expect(mockMachineActionCalls.updateShowError).toEqual([{ showError: true }]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("BUG-26a: FileUploadS 'use example file' button must have type='button' so clicking it does not submit the form and flash 'No file selected.'", () => {
    render(<FileUploadStep step={1} goNextStep={jest.fn()} />);

    const exampleBtn = screen.getByRole("button", {
      name: /use example file/i,
    });
    expect(exampleBtn).toHaveAttribute("type", "button");

    fireEvent.click(exampleBtn);
    expect(screen.queryByText("No file selected.")).not.toBeInTheDocument();
  });

  test("BUG-26b: FileUploadS must NOT advance to Step 2 when a CSV has only a header row and 0 data rows", async () => {
    const goNextStep = jest.fn();
    const { container } = render(
      <FileUploadStep step={1} goNextStep={goNextStep} />
    );

    const fileInput = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const headerOnlyCsv = new File(["UID,G1\n"], "header_only.csv", {
      type: "text/csv",
    });

    fireEvent.change(fileInput, { target: { files: [headerOnlyCsv] } });

    const form = container.querySelector("#form1") as HTMLFormElement;
    fireEvent.submit(form);

    await waitFor(() => {
      expect(
        screen.getByText("File is empty or invalid.")
      ).toBeInTheDocument();
    });

    expect(goNextStep).not.toHaveBeenCalled();
  });

  test("BUG-27: ResultS must catch getGraphOfVector rejection so isLoading does not remain stuck at true", async () => {
    resetMachineState({
      fileName: "test.csv",
      vectorsHeaders: ["G1"],
      thresholds: { G1: { pos: 0.5, neg: -0.5 } },
      scoreThreshold: 0.4,
      tooManyModal: { G1: 0 },
      isLoading: false,
    });

    mockGetGraphOfVector.mockRejectedValueOnce(new Error("IDB read failure"));

    const unhandled: any[] = [];
    const onUnhandled = (reason: any) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      render(<Result step={5} goNextStep={jest.fn()} />);

      await new Promise((r) => setTimeout(r, 20));

      expect(unhandled).toHaveLength(0);
      expect(mockCurrentMachineState.isLoading).toBe(false);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("BUG-28a: SuggestionsS must pass handleError to makePostRequest so isLoading clears on /api/names failure", async () => {
    resetMachineState({
      isSetSuggestions: false,
      organism: { label: "Homo sapiens", value: 9606 },
      isLoading: false,
    });
    mockIdbStore.set("proteinsNames", ["TP53"]);

    mockMakePostRequest.mockImplementation(
      (_body: string, _route: string, _onOk: any, onError?: any) => {
        if (onError) onError("HTTP 500");
      }
    );

    render(<SuggestionsS step={3} goNextStep={jest.fn()} />);

    await waitFor(() => {
      expect(mockMakePostRequest).toHaveBeenCalledTimes(1);
    });

    // 4th argument (handleError) must be provided and clear loading state
    expect(mockMakePostRequest.mock.calls[0][3]).toEqual(expect.any(Function));
    expect(mockCurrentMachineState.isLoading).toBe(false);
  });

  test("BUG-28b: ErrorInputText must pass handleError to makePostRequest so loading clears on /api/validate failure", async () => {
    resetMachineState({
      organism: { label: "Homo sapiens", value: 9606 },
      isLoading: false,
    });

    mockMakePostRequest.mockImplementation(
      (_body: string, _route: string, _onOk: any, onError?: any) => {
        if (onError) onError("Network failure");
      }
    );

    render(<ErrorInputText orgName="PROT1" stringName="TP53" />);

    const input = screen.getByDisplayValue("TP53");
    fireEvent.blur(input);

    expect(mockMakePostRequest).toHaveBeenCalledTimes(1);
    expect(mockMakePostRequest.mock.calls[0][3]).toEqual(expect.any(Function));
    expect(mockCurrentMachineState.isLoading).toBe(false);
  });

  test("BUG-31: FileDetailsS updateFileDetails must reset isSetSuggestions to false when returning to Step 2 and changing identifier/organism", async () => {
    resetMachineState({
      fileName: "test.csv",
      headers: ["UID1", "UID2", "G1"],
      idHeader: "UID1",
      vectorsHeaders: ["G1"],
      thresholds: {},
      scoreThreshold: 0.4,
      organism: { label: "Homo sapiens", value: 9606 },
      isSetSuggestions: true,
    });

    mockIdbStore.set("json", [
      ["TP53", "P04637", 1.2],
      ["MDM2", "Q00987", -0.8],
    ]);

    const goNextStep = jest.fn();
    const { container } = render(
      <FileDetailsStep step={2} goNextStep={goNextStep} />
    );

    const idSelect = container.querySelector("#idHeader") as HTMLSelectElement;
    fireEvent.change(idSelect, { target: { value: "UID2" } });

    const form = container.querySelector("#form2") as HTMLFormElement;
    fireEvent.submit(form);

    await waitFor(() => {
      expect(goNextStep).toHaveBeenCalledTimes(1);
    });

    // Because idHeader changed, stale Step 3 suggestions must be invalidated
    expect(mockCurrentMachineState.isSetSuggestions).toBe(false);
  });

  test("BUG-33: Switchable must preserve orgName, strName, and numeric stringId when names contain colons ':'", () => {
    const setNamesStringMap = jest.fn();
    render(
      <Switchable
        orgName="HLA:A"
        suggestions={{ "HLA:A_MAIN": 12345, "HLA:A_ALT": 67890 }}
        selected="HLA:A_MAIN"
        setNamesStringMap={setNamesStringMap}
      />
    );

    fireEvent.click(screen.getByText("HLA:A_ALT"));

    expect(setNamesStringMap).toHaveBeenCalled();
    const updater = setNamesStringMap.mock.calls[0][0];
    const nextMap = updater({});

    expect(nextMap).toEqual({
      "HLA:A": {
        stringName: "HLA:A_ALT",
        stringId: 67890,
      },
    });
  });

  test("BUG-34: ErrorInputText concurrent validations must not overwrite each other in namesStringMap", async () => {
    resetMachineState({
      organism: { label: "Homo sapiens", value: 9606 },
      isLoading: false,
    });
    mockIdbStore.set("namesStringMap", {});

    // Defer concurrent get("namesStringMap") calls so both read the initial snapshot before either writes
    const pendingReads: Array<() => void> = [];
    mockGetImpl = (key: string) => {
      const snapshot = mockIdbStore.get(key);
      return new Promise((resolve) => {
        pendingReads.push(() => resolve(snapshot));
      });
    };

    const callbacks: Array<(json: string) => void> = [];
    mockMakePostRequest.mockImplementation(
      (_body: string, _route: string, onOk: (json: string) => void) => {
        callbacks.push(onOk);
      }
    );

    render(
      <div>
        <ErrorInputText orgName="PROT_A" stringName="TP53" />
        <ErrorInputText orgName="PROT_B" stringName="EGFR" />
      </div>
    );

    const inputA = screen.getByDisplayValue("TP53");
    const inputB = screen.getByDisplayValue("EGFR");

    fireEvent.blur(inputA);
    fireEvent.blur(inputB);

    expect(callbacks).toHaveLength(2);

    await act(async () => {
      callbacks[0](JSON.stringify({ match_id: 101 }));
      callbacks[1](JSON.stringify({ match_id: 202 }));
      // Resolve both deferred get() reads
      while (pendingReads.length > 0) {
        const fn = pendingReads.shift()!;
        fn();
      }
      await new Promise((r) => setTimeout(r, 10));
    });

    const finalMap = mockIdbStore.get("namesStringMap");
    expect(finalMap).toEqual({
      PROT_A: { stringName: "TP53", stringId: 101 },
      PROT_B: { stringName: "EGFR", stringId: 202 },
    });
  });
});
