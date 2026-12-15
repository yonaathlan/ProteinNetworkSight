import React from "react";
import { act, render, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import type cytoscape from "cytoscape";
import { ICustomGraphData } from "../../@types/graphs";

const mockIdbStore = new Map<string, any>();

jest.mock("idb-keyval", () => ({
  get: (key: string) => Promise.resolve(mockIdbStore.get(key)),
  set: (key: string, val: any) => {
    mockIdbStore.set(key, val);
    return Promise.resolve();
  },
  getMany: (keys: string[]) =>
    Promise.resolve(keys.map((k) => mockIdbStore.get(k))),
  update: (key: string, updater: (v: any) => any) => {
    const next = updater(mockIdbStore.get(key));
    mockIdbStore.set(key, next);
    return Promise.resolve();
  },
  keys: () => Promise.resolve(Array.from(mockIdbStore.keys())),
}));

jest.mock("file-saver", () => ({
  saveAs: jest.fn(),
}));

jest.mock("little-state-machine", () => ({
  useStateMachine: () => ({
    state: {
      fileName: "unanimous_test.csv",
      organism: { value: 9606, label: "Human" },
    },
    actions: {
      updateShowError: jest.fn(),
    },
  }),
}));

jest.mock("../../components/Panel", () => () => null);
jest.mock("../../components/ContextMenu", () => () => null);

interface TrackedCy {
  cy: cytoscape.Core;
  callOrder: string[];
  offSpy: jest.SpyInstance;
}

const mockCyInstances: TrackedCy[] = [];

const mockViewportTestConfig = {
  simulateDefaultZoomDuringPresetRun: false,
};

jest.mock("react-cytoscapejs", () => {
  const ReactLib = require("react");
  const cytoscapeLib = require("cytoscape");

  return class MockCytoscapeComponent extends ReactLib.Component<any> {
    private _cy: any = null;

    componentDidMount() {
      const cy = cytoscapeLib({
        headless: true,
        styleEnabled: true,
        elements: this.props.elements ?? [],
      });
      this._cy = cy;

      const callOrder: string[] = [];
      const origViewport = cy.viewport.bind(cy);
      cy.viewport = (...args: any[]) => {
        if (args.length > 0) {
          callOrder.push("viewport");
        }
        return origViewport(...args);
      };

      const origLayout = cy.layout.bind(cy);
      cy.layout = (opts: any) => {
        const layoutObj = origLayout(opts);
        const origRun = layoutObj.run.bind(layoutObj);
        layoutObj.run = () => {
          callOrder.push(
            `layout.run:${opts?.name}:fit=${String(Boolean(opts?.fit))}`
          );
          if (
            mockViewportTestConfig.simulateDefaultZoomDuringPresetRun &&
            opts?.name === "preset" &&
            !opts?.fit
          ) {
            const origZoom = cy.zoom.bind(cy);
            const origPan = cy.pan.bind(cy);
            cy.zoom = () => 1;
            cy.pan = () => ({ x: 0, y: 0 });
            try {
              return origRun();
            } finally {
              cy.zoom = origZoom;
              cy.pan = origPan;
            }
          }
          return origRun();
        };
        return layoutObj;
      };

      const offSpy = jest.spyOn(cy, "off");
      mockCyInstances.push({ cy, callOrder, offSpy });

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
}, { virtual: true });

import CytoscapejsComponentself from "../../components/Cytoscapejs";

const makeGraphData = (ids: string[]): ICustomGraphData => ({
  nodes: ids.map((id, idx) => ({
    id,
    string_name: id,
    info: "",
    color: "#0047AB",
    size: idx + 1,
    drug: [],
    links: [],
    linksWeights: 0,
  })) as any,
  links:
    ids.length >= 2
      ? ([{ source: ids[0], target: ids[1], score: 0.9 }] as any)
      : [],
  drugs: {},
});

describe("Cytoscapejs Unanimous Layout viewport persistence across remounts", () => {
  beforeEach(() => {
    mockIdbStore.clear();
    mockCyInstances.length = 0;
    mockViewportTestConfig.simulateDefaultZoomDuringPresetRun = false;
  });

  test("persists manual pan/zoom via viewport listener and restores before layout.run() across remounts", async () => {
    const graphV1 = makeGraphData(["TP53", "MDM2"]);
    const graphV2 = makeGraphData(["TP53", "MDM2", "CDKN1A"]);

    // First mount: initial fit
    const firstRender = render(
      <CytoscapejsComponentself
        graphData={graphV1}
        clickedVector="V1"
        unanimousLayoutEnabled={true}
        alertLoading={jest.fn()}
      />
    );

    await waitFor(() => {
      expect(mockCyInstances.length).toBe(1);
      expect(mockIdbStore.get("unanimous_layout")?.positions?.TP53).toBeDefined();
    });

    const firstCy = mockCyInstances[0].cy;

    // Simulate manual user pan/zoom
    act(() => {
      firstCy.zoom(2.5);
      firstCy.pan({ x: 140, y: -75 });
    });

    expect(firstCy.zoom()).toBe(2.5);
    expect(firstCy.pan()).toEqual({ x: 140, y: -75 });

    // Simulate unmount when ResultS enters loading state
    firstRender.unmount();

    // Remount with another vector while Unanimous Layout stays enabled
    const secondRender = render(
      <CytoscapejsComponentself
        graphData={graphV2}
        clickedVector="V2"
        unanimousLayoutEnabled={true}
        alertLoading={jest.fn()}
      />
    );

    await waitFor(() => {
      expect(mockCyInstances.length).toBe(2);
      const calls = mockCyInstances[1].callOrder;
      const viewportIdx = calls.indexOf("viewport");
      expect(viewportIdx).toBeGreaterThan(-1);
      expect(
        calls.indexOf("layout.run:preset:fit=false", viewportIdx)
      ).toBeGreaterThan(viewportIdx);
    });

    const secondCy = mockCyInstances[1].cy;
    expect(secondCy.zoom()).toBe(2.5);
    expect(secondCy.pan()).toEqual({ x: 140, y: -75 });

    // Further manual pan/zoom on the remounted instance must also persist
    act(() => {
      secondCy.zoom(1.75);
      secondCy.pan({ x: -30, y: 90 });
    });

    secondRender.unmount();

    const thirdRender = render(
      <CytoscapejsComponentself
        graphData={graphV1}
        clickedVector="V1"
        unanimousLayoutEnabled={true}
        alertLoading={jest.fn()}
      />
    );

    await waitFor(() => {
      expect(mockCyInstances.length).toBe(3);
      expect(mockCyInstances[2].callOrder).toContain("viewport");
      expect(mockCyInstances[2].callOrder).toContain("layout.run:preset:fit=false");
    });

    const thirdCy = mockCyInstances[2].cy;
    expect(thirdCy.zoom()).toBe(1.75);
    expect(thirdCy.pan()).toEqual({ x: -30, y: 90 });

    thirdRender.unmount();
  });

  test("does not overwrite unanimousSavedViewport during !layout.fit preset restore even if cy zoom/pan reads default during layout.run()", async () => {
    const graphV1 = makeGraphData(["TP53", "MDM2"]);

    const firstRender = render(
      <CytoscapejsComponentself
        graphData={graphV1}
        clickedVector="V1"
        unanimousLayoutEnabled={true}
        alertLoading={jest.fn()}
      />
    );

    await waitFor(() => {
      expect(mockCyInstances.length).toBe(1);
      expect(mockIdbStore.get("unanimous_layout")?.positions?.TP53).toBeDefined();
    });

    act(() => {
      mockCyInstances[0].cy.zoom(3.2);
      mockCyInstances[0].cy.pan({ x: 210, y: -110 });
    });

    firstRender.unmount();

    // Remount: even if layout.run() / stop() temporarily reports default zoom/pan,
    // persistUnanimousPositions() must NOT clobber unanimousSavedViewport.
    mockViewportTestConfig.simulateDefaultZoomDuringPresetRun = true;
    const secondRender = render(
      <CytoscapejsComponentself
        graphData={graphV1}
        clickedVector="V1"
        unanimousLayoutEnabled={true}
        alertLoading={jest.fn()}
      />
    );

    await waitFor(() => {
      expect(mockCyInstances.length).toBe(2);
      const calls = mockCyInstances[1].callOrder;
      const viewportIdx = calls.indexOf("viewport");
      expect(viewportIdx).toBeGreaterThan(-1);
      expect(
        calls.indexOf("layout.run:preset:fit=false", viewportIdx)
      ).toBeGreaterThan(viewportIdx);
    });

    expect(mockCyInstances[1].cy.zoom()).toBe(3.2);
    expect(mockCyInstances[1].cy.pan()).toEqual({ x: 210, y: -110 });

    secondRender.unmount();

    // Third remount proves unanimousSavedViewport was not overwritten during secondRender's stop()
    mockViewportTestConfig.simulateDefaultZoomDuringPresetRun = false;
    const thirdRender = render(
      <CytoscapejsComponentself
        graphData={graphV1}
        clickedVector="V1"
        unanimousLayoutEnabled={true}
        alertLoading={jest.fn()}
      />
    );

    await waitFor(() => {
      expect(mockCyInstances.length).toBe(3);
      const calls = mockCyInstances[2].callOrder;
      const viewportIdx = calls.indexOf("viewport");
      expect(viewportIdx).toBeGreaterThan(-1);
      expect(
        calls.indexOf("layout.run:preset:fit=false", viewportIdx)
      ).toBeGreaterThan(viewportIdx);
    });

    expect(mockCyInstances[2].cy.zoom()).toBe(3.2);
    expect(mockCyInstances[2].cy.pan()).toEqual({ x: 210, y: -110 });

    thirdRender.unmount();
  });

  test("detaches viewport listener when unanimousLayoutEnabled toggles to false", async () => {
    const graphV1 = makeGraphData(["TP53", "MDM2"]);

    const { rerender, unmount } = render(
      <CytoscapejsComponentself
        graphData={graphV1}
        clickedVector="V1"
        unanimousLayoutEnabled={true}
        alertLoading={jest.fn()}
      />
    );

    await waitFor(() => {
      expect(mockCyInstances.length).toBe(1);
      expect(mockIdbStore.get("unanimous_layout")?.positions?.TP53).toBeDefined();
    });

    const { cy, offSpy } = mockCyInstances[0];
    offSpy.mockClear();

    rerender(
      <CytoscapejsComponentself
        graphData={graphV1}
        clickedVector="V1"
        unanimousLayoutEnabled={false}
        alertLoading={jest.fn()}
      />
    );

    await waitFor(() => {
      expect(offSpy).toHaveBeenCalledWith("viewport", expect.any(Function));
    });

    // Pan/zoom while disabled should not carry over if re-enabled
    act(() => {
      cy.zoom(4.0);
      cy.pan({ x: 500, y: 500 });
    });

    unmount();

    const remount = render(
      <CytoscapejsComponentself
        graphData={graphV1}
        clickedVector="V1"
        unanimousLayoutEnabled={true}
        alertLoading={jest.fn()}
      />
    );

    await waitFor(() => {
      expect(mockCyInstances.length).toBe(2);
      expect(mockCyInstances[1].callOrder).toContain("layout.run:preset:fit=true");
    });

    // Fresh fit instead of restoring the disabled-period viewport
    expect(mockCyInstances[1].cy.zoom()).not.toBe(4.0);

    remount.unmount();
  });
});
