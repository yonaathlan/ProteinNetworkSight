const mockIdbStore = new Map<string, any>();
let mockSetImpl: (key: string, val: any) => Promise<void> = (
  key: string,
  val: any
) => {
  mockIdbStore.set(key, val);
  return Promise.resolve();
};

jest.mock("idb-keyval", () => ({
  get: (key: string) => Promise.resolve(mockIdbStore.get(key)),
  set: (key: string, val: any) => mockSetImpl(key, val),
  getMany: (keys: string[]) =>
    Promise.resolve(keys.map((k) => mockIdbStore.get(k))),
  update: (key: string, updater: (v: any) => any) => {
    const next = updater(mockIdbStore.get(key));
    mockIdbStore.set(key, next);
    return Promise.resolve();
  },
  keys: () => Promise.resolve(Array.from(mockIdbStore.keys())),
}));

const mockMakePostRequest = jest.fn();
jest.mock("../PostRequest", () => ({
  makePostRequest: (...args: any[]) => mockMakePostRequest(...args),
}));

import {
  baseDownloadAllGraphSetting,
  copySettings,
} from "../GraphSettings";
import { getGraphOfVector, getSuperposedGraph } from "../Helpers";
import { makeGetRequest } from "../GetRequest";
import { parseDelimitedText } from "../ingestion";
import { computeNormalizationParams } from "../normalization";

describe("Branch C1 common bugs reproduction (BUG-11, BUG-12, BUG-13, BUG-14)", () => {
  beforeEach(() => {
    mockIdbStore.clear();
    mockMakePostRequest.mockReset();
    mockSetImpl = (key: string, val: any) => {
      mockIdbStore.set(key, val);
      return Promise.resolve();
    };
  });

  test("BUG-11: copySettings(settings, true) must clone Layout.options without sharing the base array reference", () => {
    const originalLen = baseDownloadAllGraphSetting.Layout.options.length;
    const cloned = copySettings(baseDownloadAllGraphSetting, true);

    try {
      expect(cloned.Layout.options).not.toBe(
        baseDownloadAllGraphSetting.Layout.options
      );

      cloned.Layout.options.push({ label: "PRESET", value: "preset" });
      expect(baseDownloadAllGraphSetting.Layout.options.length).toBe(
        originalLen
      );
      expect(
        baseDownloadAllGraphSetting.Layout.options.some(
          (opt) => opt.value === "preset"
        )
      ).toBe(false);
    } finally {
      // Restore shared constant if the buggy implementation mutated it
      baseDownloadAllGraphSetting.Layout.options.length = originalLen;
    }
  });

  test("BUG-12a: getGraphOfVector must handle missing IndexedDB vector/protein data gracefully without throwing TypeError", async () => {
    // G1_data and proteinsNames are absent from IndexedDB (e.g. evicted/cleared)
    mockIdbStore.set("namesStringMap", {
      TP53: { stringId: 101, stringName: "TP53" },
    });
    const handleData = jest.fn();
    const handleError = jest.fn();

    await expect(
      getGraphOfVector(
        "G1",
        { pos: 0.5, neg: -0.5 },
        0.4,
        false,
        handleData,
        handleError
      )
    ).resolves.toBeDefined();
    expect(mockMakePostRequest).not.toHaveBeenCalled();
  });

  test("BUG-12b: getGraphOfVector and getSuperposedGraph must await IDB set() before invoking makePostRequest", async () => {
    mockIdbStore.set("proteinsNames", ["TP53"]);
    mockIdbStore.set("G1_data", new Float64Array([1.5]));
    mockIdbStore.set("namesStringMap", {
      TP53: { stringId: 101, stringName: "TP53" },
    });
    mockIdbStore.set("suggestionsObj", { alternative_match: {} });

    let resolveSet!: () => void;
    mockSetImpl = (key: string, val: any) =>
      new Promise<void>((resolve) => {
        resolveSet = () => {
          mockIdbStore.set(key, val);
          resolve();
        };
      });

    const singlePromise = getGraphOfVector(
      "G1",
      { pos: 0.5, neg: -0.5 },
      0.4,
      false,
      jest.fn(),
      jest.fn(),
      "none"
    );

    // Flush microtasks so getMany resolves and set() is invoked
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // makePostRequest must NOT fire before set("G1_graph", ...) resolves
    expect(mockMakePostRequest).not.toHaveBeenCalled();

    resolveSet();
    await singlePromise;
    expect(mockMakePostRequest).toHaveBeenCalledTimes(1);

    // Same ordering guarantee for getSuperposedGraph
    mockMakePostRequest.mockClear();
    mockIdbStore.set("G2_data", new Float64Array([2.0]));
    let resolveSupSet!: () => void;
    mockSetImpl = (key: string, val: any) =>
      new Promise<void>((resolve) => {
        resolveSupSet = () => {
          mockIdbStore.set(key, val);
          resolve();
        };
      });

    const pNone = computeNormalizationParams([1.5], "none");
    const supPromise = getSuperposedGraph(
      ["G1", "G2"],
      { G1: { pos: 0.5, neg: -0.5 }, G2: { pos: 0.5, neg: -0.5 } },
      { G1: "none", G2: "none" },
      { G1: pNone, G2: pNone },
      0.4,
      false,
      jest.fn(),
      jest.fn()
    );

    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(mockMakePostRequest).not.toHaveBeenCalled();

    resolveSupSet();
    await supPromise;
    expect(mockMakePostRequest).toHaveBeenCalledTimes(1);
  });

  test("BUG-13: makeGetRequest must check response.ok and invoke handleError on HTTP 500 JSON responses", async () => {
    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: "Database unavailable" }),
    }) as any;

    try {
      const handleJsonString = jest.fn();
      const handleError = jest.fn();

      makeGetRequest("organism", handleJsonString, handleError);

      await new Promise((r) => setTimeout(r, 0));

      expect(handleJsonString).not.toHaveBeenCalled();
      expect(handleError).toHaveBeenCalledTimes(1);
    } finally {
      global.fetch = originalFetch;
    }
  });

  test("BUG-14: parseDelimitedText must respect RFC-4180 quoted fields containing commas", () => {
    const csv = 'UID,G1,G2\n"Protein A, isoform 1",0.45,-0.12\n';
    const parsed = parseDelimitedText(csv, ",");

    expect(parsed).toEqual([
      ["UID", "G1", "G2"],
      ["Protein A, isoform 1", "0.45", "-0.12"],
    ]);
  });
});
