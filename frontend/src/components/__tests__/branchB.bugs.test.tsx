import React, { createRef } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { get, set, keys } from "idb-keyval";
import CytoscapejsComponentself from "../Cytoscapejs";
import Panel from "../Panel";
import { ICustomGraphData, ICustomNode } from "../../@types/graphs";

jest.mock("idb-keyval", () => ({
  get: jest.fn(),
  set: jest.fn(),
  keys: jest.fn(),
}));

jest.mock("file-saver", () => ({
  saveAs: jest.fn(),
}));

jest.mock("little-state-machine", () => ({
  useStateMachine: () => ({
    state: {
      fileName: "test_network.csv",
      organism: { value: 9606, label: "Human" },
    },
    actions: {
      updateShowError: jest.fn(),
    },
  }),
}));

jest.mock("cytoscape-svg", () => jest.fn());
jest.mock("cytoscape-fcose", () => jest.fn());
jest.mock("cytoscape-cise", () => jest.fn());
jest.mock("cytoscape-elk", () => jest.fn());
jest.mock("../../LCSL_Layout/index", () => jest.fn());

interface MockCyInstance {
  handlers: Record<string, Array<{ selector?: string; handler: Function }>>;
  on: jest.Mock;
  off: jest.Mock;
  destroyed: jest.Mock;
  destroy: jest.Mock;
  stop: jest.Mock;
  viewport: jest.Mock;
  zoom: jest.Mock;
  pan: jest.Mock;
  batch: jest.Mock;
  nodes: jest.Mock;
  edges: jest.Mock;
  layout: jest.Mock;
  svg: jest.Mock;
  png: jest.Mock;
  json: jest.Mock;
  trigger: (eventName: string, eventArg?: any, selector?: string) => void;
}

let mockLatestCy: MockCyInstance | null = null;
let mockLatestLayoutProp: any = null;
let mockLayoutHistory: any[] = [];

function mockCreateCy(): MockCyInstance {
  const handlers: Record<
    string,
    Array<{ selector?: string; handler: Function }>
  > = {};

  const mockNodeObj = {
    id: () => "P1",
    position: () => ({ x: 10, y: 20 }),
    data: jest.fn(),
    addClass: jest.fn(),
  };

  const mockNodesCollection = {
    forEach: (cb: (n: any) => void) => [mockNodeObj].forEach(cb),
    map: (cb: (n: any) => any) => [mockNodeObj].map(cb),
    removeClass: jest.fn(),
  };

  const mockEdgesCollection = {
    forEach: jest.fn(),
    removeClass: jest.fn(),
  };

  const cy: MockCyInstance = {
    handlers,
    on: jest.fn((event: string, selectorOrFn: any, maybeFn?: any) => {
      if (!handlers[event]) handlers[event] = [];
      if (typeof selectorOrFn === "function") {
        handlers[event].push({ handler: selectorOrFn });
      } else if (typeof maybeFn === "function") {
        handlers[event].push({ selector: selectorOrFn, handler: maybeFn });
      }
    }),
    off: jest.fn(),
    destroyed: jest.fn(() => false),
    destroy: jest.fn(),
    stop: jest.fn(),
    viewport: jest.fn(),
    zoom: jest.fn(() => 1),
    pan: jest.fn(() => ({ x: 0, y: 0 })),
    batch: jest.fn((fn: Function) => fn()),
    nodes: jest.fn(() => mockNodesCollection),
    edges: jest.fn(() => mockEdgesCollection),
    layout: jest.fn((opts: any) => {
      mockLayoutHistory.push(opts);
      return {
        run: jest.fn(),
        stop: jest.fn(),
        removeAllListeners: jest.fn(),
      };
    }),
    svg: jest.fn(() => "<svg></svg>"),
    png: jest.fn(() => new Blob(["png"], { type: "image/png" })),
    json: jest.fn(() => ({ elements: [] })),
    trigger(eventName: string, eventArg?: any, selector?: string) {
      const list = handlers[eventName] || [];
      for (const entry of list) {
        if (!selector || entry.selector === selector) {
          entry.handler(eventArg);
        }
      }
    },
  };
  return cy;
}

jest.mock("react-cytoscapejs", () => {
  const ReactLib = require("react");
  return class MockCytoscapeComponent extends ReactLib.Component<any> {
    private _cy: MockCyInstance | null = null;

    componentDidMount() {
      mockLatestLayoutProp = this.props.layout;
      this._cy = mockCreateCy();
      mockLatestCy = this._cy;
      this.props.cy?.(this._cy);
    }

    componentDidUpdate() {
      mockLatestLayoutProp = this.props.layout;
    }

    render() {
      return ReactLib.createElement("div", { "data-testid": "mock-cy" });
    }
  };
}, { virtual: true });

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeGraphData(
  overrides: Partial<ICustomGraphData> = {}
): ICustomGraphData {
  return {
    nodes: [
      {
        id: "P1",
        string_name: "STR_P1",
        color: "#0047AB",
        linksWeights: 2,
        size: 1.5,
        info: "Protein 1",
        drug: [101],
        links: ["P2"],
      },
      {
        id: "P2",
        string_name: "STR_P2",
        color: "#ff0000",
        linksWeights: 1,
        size: -1.0,
        info: "Protein 2",
        drug: [],
        links: ["P1"],
      },
    ],
    links: [{ source: "P1", target: "P2", score: 0.9 }],
    drugs: {
      101: {
        drug_id: 101,
        drug_name: "Aspirin",
        DrugBank_ID: "DB00945",
      } as any,
    },
    ...overrides,
  };
}

const mockGet = get as jest.Mock;
const mockSet = set as jest.Mock;
const mockKeys = keys as jest.Mock;

describe("Branch B Frontend Bug Reproductions (BUG-15, BUG-16, BUG-17, BUG-18, BUG-20, BUG-24)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLatestCy = null;
    mockLatestLayoutProp = null;
    mockLayoutHistory = [];
    mockGet.mockResolvedValue(undefined);
    mockSet.mockResolvedValue(undefined);
    mockKeys.mockResolvedValue([]);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  // =========================================================================
  // BUG-15
  // =========================================================================
  test("BUG-15: toggling Unanimous Layout ON -> OFF must not leave layout on 'preset' with positions: false", async () => {
    mockGet.mockImplementation(async (key: string) => {
      if (key === "unanimous_layout") {
        return {
          positions: {
            P1: { x: 100, y: 120 },
            P2: { x: 250, y: 300 },
          },
        };
      }
      return undefined;
    });
    mockKeys.mockResolvedValue([]);

    const graphData = makeGraphData();
    const { rerender } = render(
      <CytoscapejsComponentself
        graphData={graphData}
        clickedVector="V1"
        unanimousLayoutEnabled={true}
        alertLoading={jest.fn()}
      />
    );

    // Wait for Unanimous Layout ON to load preset positions
    await waitFor(() => {
      expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
      expect(mockLatestLayoutProp?.name).toBe("preset");
      expect(mockLatestLayoutProp?.positions).toBeTruthy();
    });

    // Toggle Unanimous Layout OFF on a vector with no saved per-vector layout
    rerender(
      <CytoscapejsComponentself
        graphData={graphData}
        clickedVector="V1"
        unanimousLayoutEnabled={false}
        alertLoading={jest.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
      expect(mockLatestLayoutProp?.positions).toBe(false);
    });

    // Expected: layout should NOT be 'preset' when positions is false
    expect(mockLatestLayoutProp.name).not.toBe("preset");
  });

  // =========================================================================
  // BUG-16
  // =========================================================================
  describe("BUG-16: Cytoscapejs global window.requestAnimationFrame monkey-patch", () => {
    let realRaf: typeof window.requestAnimationFrame;
    let realCaf: typeof window.cancelAnimationFrame;

    beforeEach(() => {
      realRaf = window.requestAnimationFrame;
      realCaf = window.cancelAnimationFrame;
    });

    afterEach(() => {
      window.requestAnimationFrame = realRaf;
      window.cancelAnimationFrame = realCaf;
    });

    test("BUG-16a: overlapping mount/unmount of two instances leaves window.requestAnimationFrame functional", async () => {
      let nextId = 1;
      const pending = new Map<number, FrameRequestCallback>();

      const baseRaf = jest.fn((cb: FrameRequestCallback) => {
        const id = nextId++;
        pending.set(id, cb);
        return id;
      });
      const baseCaf = jest.fn((id: number) => {
        pending.delete(id);
      });

      window.requestAnimationFrame = baseRaf;
      window.cancelAnimationFrame = baseCaf;

      const graphData = makeGraphData();
      const first = render(
        <CytoscapejsComponentself
          graphData={graphData}
          clickedVector="V1"
          alertLoading={jest.fn()}
        />
      );
      const second = render(
        <CytoscapejsComponentself
          graphData={graphData}
          clickedVector="V2"
          alertLoading={jest.fn()}
        />
      );

      // Unmount first, then second (overlapping lifecycles)
      first.unmount();
      second.unmount();

      // After both unmount, window.requestAnimationFrame must still invoke callbacks
      const callbackAfterUnmount = jest.fn();
      window.requestAnimationFrame(callbackAfterUnmount);

      // Flush all queued RAF callbacks
      Array.from(pending.entries()).forEach(([id, cb]) => {
        pending.delete(id);
        cb(16);
      });

      expect(callbackAfterUnmount).toHaveBeenCalledTimes(1);
    });

    test("BUG-16b: unmounting Cytoscapejs must not cancel unrelated global RAF callbacks", async () => {
      let nextId = 1;
      const pending = new Map<number, FrameRequestCallback>();

      const baseRaf = jest.fn((cb: FrameRequestCallback) => {
        const id = nextId++;
        pending.set(id, cb);
        return id;
      });
      const baseCaf = jest.fn((id: number) => {
        pending.delete(id);
      });

      window.requestAnimationFrame = baseRaf;
      window.cancelAnimationFrame = baseCaf;

      const graphData = makeGraphData();
      const { unmount } = render(
        <CytoscapejsComponentself
          graphData={graphData}
          clickedVector="V1"
          alertLoading={jest.fn()}
        />
      );

      // Unrelated component schedules a RAF callback while Cytoscapejs is mounted
      const unrelatedCb = jest.fn();
      window.requestAnimationFrame(unrelatedCb);

      // Unmount Cytoscapejs
      unmount();

      // Flush pending RAF callbacks
      Array.from(pending.entries()).forEach(([id, cb]) => {
        pending.delete(id);
        cb(32);
      });

      expect(unrelatedCb).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // BUG-17
  // =========================================================================
  test("BUG-17: stale async fetchData resolution must not overwrite newer vector layout state", async () => {
    const v1KeysDeferred = createDeferred<string[]>();
    const v2KeysDeferred = createDeferred<string[]>();

    let keysCallCount = 0;
    mockKeys.mockImplementation(() => {
      keysCallCount += 1;
      return keysCallCount === 1
        ? v1KeysDeferred.promise
        : v2KeysDeferred.promise;
    });

    mockGet.mockImplementation(async (key: string) => {
      if (key === "V1_layout") {
        return {
          layout: "circle",
          nodeSize: 1,
          opacity: 0.35,
          color: { pos: "#0047AB", neg: "#ff0000" },
          positions: { P1: { x: 1, y: 1 } },
        };
      }
      if (key === "V2_layout") {
        return {
          layout: "grid",
          nodeSize: 1,
          opacity: 0.35,
          color: { pos: "#0047AB", neg: "#ff0000" },
          positions: { P2: { x: 999, y: 888 } },
        };
      }
      return undefined;
    });

    const graphData = makeGraphData();
    const { rerender } = render(
      <CytoscapejsComponentself
        graphData={graphData}
        clickedVector="V1"
        unanimousLayoutEnabled={false}
        alertLoading={jest.fn()}
      />
    );

    // Rapidly switch to V2 while V1's fetchData is still pending
    rerender(
      <CytoscapejsComponentself
        graphData={graphData}
        clickedVector="V2"
        unanimousLayoutEnabled={false}
        alertLoading={jest.fn()}
      />
    );

    // Resolve V2 first
    await act(async () => {
      v2KeysDeferred.resolve(["V2_layout"]);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(mockLatestLayoutProp?.positions).toEqual({ P2: { x: 999, y: 888 } });
    });

    // Now resolve the stale V1 fetchData
    await act(async () => {
      v1KeysDeferred.resolve(["V1_layout"]);
      await new Promise((r) => setTimeout(r, 0));
    });

    // V2's layout positions must remain intact and NOT be overwritten by stale V1
    expect(mockLatestLayoutProp?.positions).toEqual({ P2: { x: 999, y: 888 } });
  });

  // =========================================================================
  // BUG-18
  // =========================================================================
  describe("BUG-18: null/destroyed cy guards, missing color field, and unawaited IDB save", () => {
    test("BUG-18(1): replaceNames must not throw when component unmounts before namesStringMap resolves", async () => {
      const namesDeferred = createDeferred<any>();
      mockGet.mockImplementation((key: string) => {
        if (key === "namesStringMap") return namesDeferred.promise;
        return Promise.resolve(undefined);
      });

      const unhandled: any[] = [];
      const onUnhandled = (reason: any) => {
        unhandled.push(reason);
      };
      process.on("unhandledRejection", onUnhandled);

      try {
        const { unmount } = render(
          <CytoscapejsComponentself
            graphData={makeGraphData()}
            clickedVector="V1"
            alertLoading={jest.fn()}
          />
        );

        await waitFor(() => {
          expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
          expect(mockLatestCy).not.toBeNull();
        });

        // Open context menu via cxttap
        act(() => {
          mockLatestCy!.trigger("cxttap", {
            stopImmediatePropagation: jest.fn(),
            stopPropagation: jest.fn(),
            preventDefault: jest.fn(),
            originalEvent: { x: 100, y: 100 },
          });
        });

        const showStringNamesItem = await screen.findByText(
          "show STRING names"
        );
        fireEvent.click(showStringNamesItem);

        // Unmount before IDB get("namesStringMap") resolves (sets cyRef.current = null)
        unmount();

        await act(async () => {
          namesDeferred.resolve({ P1: { stringName: "STR_P1" } });
          await new Promise((r) => setTimeout(r, 0));
        });

        expect(unhandled).toHaveLength(0);
      } finally {
        process.removeListener("unhandledRejection", onUnhandled);
      }
    });

    test("BUG-18(2): getGraphBlob must return null and not call export methods on a destroyed cy instance", async () => {
      const ref = createRef<any>();
      render(
        <CytoscapejsComponentself
          ref={ref}
          graphData={makeGraphData()}
          clickedVector="V1"
          alertLoading={jest.fn()}
        />
      );

      await waitFor(() => {
        expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
        expect(mockLatestCy).not.toBeNull();
      });

      mockLatestCy!.destroyed.mockReturnValue(true);

      const blob = ref.current.getGraphBlob("svg");
      expect(mockLatestCy!.svg).not.toHaveBeenCalled();
      expect(blob).toBeNull();
    });

    test("BUG-18(3): applySavedGraph must not throw when saved graphLayout.color is missing", async () => {
      mockGet.mockImplementation(async (key: string) => {
        if (key === "V1_layout") {
          return {
            positions: { P1: { x: 10, y: 20 } },
            layout: "circle",
            nodeSize: 1,
            opacity: 0.35,
            // color intentionally omitted
          };
        }
        return undefined;
      });

      const ref = createRef<any>();
      render(
        <CytoscapejsComponentself
          ref={ref}
          graphData={makeGraphData()}
          clickedVector="V1"
          alertLoading={jest.fn()}
        />
      );

      await waitFor(() => {
        expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
        expect(mockLatestCy).not.toBeNull();
      });

      let caughtError: any = null;
      await act(async () => {
        try {
          await ref.current.applyLayout("preset", true);
        } catch (err) {
          caughtError = err;
        }
      });
      expect(caughtError).toBeNull();
    });

    test("BUG-18(4): saveGraph must await and catch IndexedDB set() rejections", async () => {
      mockSet.mockRejectedValue(new Error("IDB quota exceeded"));

      const unhandled: any[] = [];
      const onUnhandled = (reason: any) => {
        unhandled.push(reason);
      };
      process.on("unhandledRejection", onUnhandled);

      try {
        render(
          <CytoscapejsComponentself
            graphData={makeGraphData()}
            clickedVector="V1"
            alertLoading={jest.fn()}
          />
        );

        await waitFor(() => {
          expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
          expect(mockLatestCy).not.toBeNull();
        });

        act(() => {
          mockLatestCy!.trigger("cxttap", {
            stopImmediatePropagation: jest.fn(),
            stopPropagation: jest.fn(),
            preventDefault: jest.fn(),
            originalEvent: { x: 100, y: 100 },
          });
        });

        const saveItem = await screen.findByText("save");
        fireEvent.click(saveItem);

        await act(async () => {
          await new Promise((r) => setTimeout(r, 0));
        });

        expect(unhandled).toHaveLength(0);
      } finally {
        process.removeListener("unhandledRejection", onUnhandled);
      }
    });
  });

  // =========================================================================
  // BUG-20
  // =========================================================================
  describe("BUG-20: null/undefined drugs map and undefined node.links crashes", () => {
    test("BUG-20a: clicking a node when graphData.drugs is undefined must not throw TypeError", async () => {
      const graphDataNoDrugs = makeGraphData({ drugs: undefined as any });

      render(
        <CytoscapejsComponentself
          graphData={graphDataNoDrugs}
          clickedVector="V1"
          alertLoading={jest.fn()}
        />
      );

      await waitFor(() => {
        expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
        expect(mockLatestCy).not.toBeNull();
      });

      expect(() => {
        act(() => {
          mockLatestCy!.trigger(
            "click",
            { target: { id: () => "P1" } },
            "node"
          );
        });
      }).not.toThrow();
    });

    test("BUG-20b: Panel must not crash when drugs is null/undefined and node.drug is non-empty", () => {
      const node: ICustomNode = {
        id: "P1",
        string_name: "STR_P1",
        color: "#0047AB",
        linksWeights: 2,
        size: 1.5,
        info: "Protein 1",
        drug: [101],
        links: ["P2"],
      };

      expect(() => {
        render(
          <Panel
            node={node}
            drugs={null as any}
            organism={{ value: 9606, label: "Human" }}
            onClickClose={jest.fn()}
          />
        );
      }).not.toThrow();
    });

    test("BUG-20c: Panel must not crash when node.links is undefined", () => {
      const node: ICustomNode = {
        id: "P1",
        string_name: "STR_P1",
        color: "#0047AB",
        linksWeights: 2,
        size: 1.5,
        info: "Protein 1",
        drug: [],
        links: undefined as any,
      };

      expect(() => {
        render(
          <Panel
            node={node}
            drugs={[]}
            organism={{ value: 9606, label: "Human" }}
            onClickClose={jest.fn()}
          />
        );
      }).not.toThrow();
    });
  });

  // =========================================================================
  // BUG-24
  // =========================================================================
  test("BUG-24: applyLayout inside setTimeout must use functional updater to preserve concurrent layout updates", async () => {
    jest.useFakeTimers();

    const realUseState = React.useState;
    let capturedSetLayout: React.Dispatch<React.SetStateAction<any>> | null =
      null;

    jest.spyOn(React, "useState").mockImplementation(((initial?: any) => {
      const result = realUseState(initial);
      if (
        initial &&
        typeof initial === "object" &&
        initial.name === "circle" &&
        initial.padding === 30
      ) {
        capturedSetLayout = result[1];
      }
      return result;
    }) as any);

    render(
      <CytoscapejsComponentself
        graphData={makeGraphData()}
        clickedVector="V1"
        alertLoading={jest.fn()}
      />
    );

    // Flush initial async fetchData
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
    expect(mockLatestCy).not.toBeNull();
    expect(capturedSetLayout).not.toBeNull();

    // Open context menu
    act(() => {
      mockLatestCy!.trigger("cxttap", {
        stopImmediatePropagation: jest.fn(),
        stopPropagation: jest.fn(),
        preventDefault: jest.fn(),
        originalEvent: { x: 100, y: 100 },
      });
    });

    act(() => {
      jest.advanceTimersByTime(10);
    });

    // Open Layout submenu and click "grid" (schedules setTimeout(..., 100))
    const layoutMenuItem = screen.getByText("Layout");
    fireEvent.mouseEnter(layoutMenuItem);
    const gridItem = screen.getByText("grid");
    fireEvent.click(gridItem);

    // Concurrent layout state update happens before the 100ms timeout fires
    act(() => {
      capturedSetLayout!((prev: any) => ({ ...prev, padding: 99 }));
    });

    expect(mockLatestLayoutProp.padding).toBe(99);

    // Fire the 100ms timeout which calls applyLayout("grid", true)
    await act(async () => {
      jest.advanceTimersByTime(150);
      await Promise.resolve();
    });

    expect(mockLatestLayoutProp.name).toBe("grid");
    // Functional updater preserves padding: 99; stale closure reverts it to 30
    expect(mockLatestLayoutProp.padding).toBe(99);
  });
});
