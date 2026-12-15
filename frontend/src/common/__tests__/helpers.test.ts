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

const mockMakePostRequest = jest.fn();
jest.mock("../PostRequest", () => ({
  makePostRequest: (...args: any[]) => mockMakePostRequest(...args),
}));

import { NO_STRING_ID, MAX_NODES_PER_GRAPH } from "../../Constants";
import { getGraphOfVector, getSuperposedGraph } from "../Helpers";
import { computeNormalizationParams, applyNormalization, recoverRawValue } from "../normalization";

describe("Helpers.tsx graph fetching & cache invalidation", () => {
  beforeEach(() => {
    mockIdbStore.clear();
    mockMakePostRequest.mockReset();
  });

  test("getGraphOfVector transmits ONLY finite, threshold-passing, STRING-matched proteins", async () => {
    mockIdbStore.set("proteinsNames", [
      "P_POS",
      "P_POS",
      "P_LOW",
      "P_NAN",
      "P_INF",
      "P_MISSING",
      "P_NEG",
    ]);
    mockIdbStore.set(
      "G1_data",
      new Float64Array([1.2, 1.2, 0.05, NaN, Infinity, 2.5, -1.5])
    );
    mockIdbStore.set("namesStringMap", {
      P_POS: { stringId: 101, stringName: "P_POS_STR" },
      P_LOW: { stringId: 102, stringName: "P_LOW_STR" },
      P_NAN: { stringId: 103, stringName: "P_NAN_STR" },
      P_INF: { stringId: 104, stringName: "P_INF_STR" },
      P_MISSING: { stringId: NO_STRING_ID, stringName: "other" },
      P_NEG: { stringId: 105, stringName: "P_NEG_STR" },
    });
    mockIdbStore.set("suggestionsObj", { alternative_match: {} });

    const res = await getGraphOfVector(
      "G1",
      { pos: 0.5, neg: -0.5 },
      0.4,
      false,
      jest.fn(),
      jest.fn(),
      "none"
    );

    expect(typeof res).toBe("object");
    const memRes = res as Exclude<typeof res, number>;
    expect(memRes.missingNodes).toEqual([{ orgName: "P_MISSING", value: 2.5 }]);

    expect(mockMakePostRequest).toHaveBeenCalledTimes(1);
    const [rawBody, route] = mockMakePostRequest.mock.calls[0];
    expect(route).toBe("graphs");
    const body = JSON.parse(rawBody);
    expect(body.proteins).toEqual(["P_POS", "P_NEG"]);
    expect(body.ids).toEqual([101, 105]);
    expect(body.string_names).toEqual(["P_POS_STR", "P_NEG_STR"]);
    expect(body.values_map).toEqual({ P_POS: 1.2, P_NEG: -1.5 });
  });

  test("getGraphOfVector cache hits on match and invalidates on scoreThreshold or normalizationParams change", async () => {
    const params = computeNormalizationParams([1, 2, 3], "zscore");
    const cachedGraph = {
      nodes: [{ id: "P1", string_name: "P1", info: "", color: "#0047AB", size: 1.5, drug: [], links: [], linksWeights: 0 }],
      links: [],
      drugs: {},
    };
    mockIdbStore.set("namesStringMap", { P1: { stringId: 101, stringName: "P1" } });
    mockIdbStore.set("proteinsNames", ["P1"]);
    mockIdbStore.set("G1_data", new Float64Array([1.5]));
    mockIdbStore.set("G1_graph", {
      graphData: cachedGraph,
      thresholds: { pos: 0.5, neg: -0.5 },
      scoreThreshold: 0.4,
      normalization: "zscore",
      normalizationParams: {
        method: params.method,
        maxAbs: params.maxAbs,
        mean: params.mean,
        std: params.std,
      },
      missingNodes: [],
      alternatives: [],
    });

    // Exact match -> cache hit
    const hit = await getGraphOfVector(
      "G1",
      { pos: 0.5, neg: -0.5 },
      0.4,
      false,
      jest.fn(),
      jest.fn(),
      "zscore",
      params
    );
    expect((hit as any).graphData).toEqual(cachedGraph);
    expect(mockMakePostRequest).not.toHaveBeenCalled();

    // Change scoreThreshold -> cache miss
    await getGraphOfVector(
      "G1",
      { pos: 0.5, neg: -0.5 },
      0.7,
      false,
      jest.fn(),
      jest.fn(),
      "zscore",
      params
    );
    expect(mockMakePostRequest).toHaveBeenCalledTimes(1);

    // Change normalizationParams -> cache miss
    mockMakePostRequest.mockClear();
    await getGraphOfVector(
      "G1",
      { pos: 0.5, neg: -0.5 },
      0.4,
      false,
      jest.fn(),
      jest.fn(),
      "zscore",
      { ...params, std: params.std + 1 }
    );
    expect(mockMakePostRequest).toHaveBeenCalledTimes(1);
  });

  test("getSuperposedGraph transmits sparse union payload, recovers raw values, and deduplicates missingNodes", async () => {
    const rawV1 = [10, 10, 0, 10, 0, NaN, -30];
    const rawV2 = [0, -10, 10, -10, 1, Infinity, 10];
    const pV1 = computeNormalizationParams(rawV1, "zscore");
    const pV2 = computeNormalizationParams(rawV2, "minmax");

    mockIdbStore.set("proteinsNames", [
      "P1",
      "P2",
      "P3",
      "P2",
      "P_FAIL",
      "P_BAD",
      "P_NO_STR",
    ]);
    mockIdbStore.set("V1_data", applyNormalization(rawV1, pV1));
    mockIdbStore.set("V2_data", applyNormalization(rawV2, pV2));
    mockIdbStore.set("namesStringMap", {
      P1: { stringId: 1, stringName: "P1_S" },
      P2: { stringId: 2, stringName: "P2_S" },
      P3: { stringId: 3, stringName: "P3_S" },
      P_FAIL: { stringId: 4, stringName: "P_FAIL_S" },
      P_BAD: { stringId: 5, stringName: "P_BAD_S" },
      P_NO_STR: { stringId: NO_STRING_ID, stringName: "other" },
    });
    mockIdbStore.set("suggestionsObj", { alternative_match: {} });

    const thresholdsMap = {
      V1: { pos: 0.5, neg: -0.5 },
      V2: { pos: 0.5, neg: -0.5 },
    };

    const res = await getSuperposedGraph(
      ["V1", "V2"],
      thresholdsMap,
      { V1: "zscore", V2: "minmax" },
      { V1: pV1, V2: pV2 },
      0.4,
      false,
      jest.fn(),
      jest.fn()
    );

    const memRes = res as Exclude<typeof res, number>;
    expect(memRes.missingNodes).toHaveLength(1);
    expect(memRes.missingNodes[0].orgName).toBe("P_NO_STR");
    expect(memRes.missingNodes[0].vectors).toEqual(["V1", "V2"]);

    expect(mockMakePostRequest).toHaveBeenCalledTimes(1);
    const [rawBody, route] = mockMakePostRequest.mock.calls[0];
    expect(route).toBe("superpose");
    const body = JSON.parse(rawBody);

    expect(Object.keys(body.vectors.V1.values_map).sort()).toEqual(["P1", "P2"]);
    expect(Object.keys(body.vectors.V2.values_map).sort()).toEqual(["P2", "P3"]);
    expect(body.proteins).toEqual(["P1", "P2", "P3"]);
    expect(body.ids).toEqual([1, 2, 3]);

    expect(body.raw_values.V1.P1).toBeCloseTo(10, 10);
    expect(body.raw_values.V1.P2).toBeCloseTo(
      recoverRawValue(body.vectors.V1.values_map.P2, pV1),
      10
    );
    expect(body.raw_values.V2.P2).toBeCloseTo(
      recoverRawValue(body.vectors.V2.values_map.P2, pV2),
      10
    );
    expect(body.raw_values.V2.P3).toBeCloseTo(10, 10);
  });

  test("getSuperposedGraph validates cache and enforces MAX_NODES_PER_GRAPH on union", async () => {
    const p1 = computeNormalizationParams([1, 2], "none");
    const cachedGraph = {
      nodes: [{ id: "P1", string_name: "P1", info: "", color: "#0047AB", size: 2, drug: [], links: [], linksWeights: 0 }],
      links: [],
      drugs: {},
    };
    mockIdbStore.set("namesStringMap", { P1: { stringId: 10, stringName: "P1" } });
    mockIdbStore.set("proteinsNames", ["P1"]);
    mockIdbStore.set("V1_data", new Float64Array([2]));
    mockIdbStore.set("V2_data", new Float64Array([2]));
    mockIdbStore.set("V1||V2_graph", {
      graphData: cachedGraph,
      thresholds: { V1: { pos: 0.5, neg: -0.5 }, V2: { pos: 0.5, neg: -0.5 } },
      scoreThreshold: 0.4,
      normalization: { V1: "none", V2: "none" },
      normalizationParams: {
        V1: { method: "none", maxAbs: 1, mean: 0, std: 1 },
        V2: { method: "none", maxAbs: 1, mean: 0, std: 1 },
      },
      missingNodes: [],
      alternatives: [],
    });

    const hit = await getSuperposedGraph(
      ["V2", "V1"],
      { V1: { pos: 0.5, neg: -0.5 }, V2: { pos: 0.5, neg: -0.5 } },
      { V1: "none", V2: "none" },
      { V1: p1, V2: p1 },
      0.4,
      false,
      jest.fn()
    );
    expect((hit as any).graphData).toEqual(cachedGraph);
    expect(mockMakePostRequest).not.toHaveBeenCalled();

    // Change scoreThreshold -> cache miss
    await getSuperposedGraph(
      ["V1", "V2"],
      { V1: { pos: 0.5, neg: -0.5 }, V2: { pos: 0.5, neg: -0.5 } },
      { V1: "none", V2: "none" },
      { V1: p1, V2: p1 },
      0.9,
      false,
      jest.fn()
    );
    expect(mockMakePostRequest).toHaveBeenCalledTimes(1);

    // Exceed MAX_NODES_PER_GRAPH -> returns union count without calling makePostRequest
    mockMakePostRequest.mockClear();
    mockIdbStore.clear();
    const total = MAX_NODES_PER_GRAPH + 5;
    const names: string[] = [];
    const arr1 = new Float64Array(total);
    const arr2 = new Float64Array(total);
    const map: Record<string, { stringId: number; stringName: string }> = {};
    for (let i = 0; i < total; i++) {
      const name = `P_${i}`;
      names.push(name);
      arr1[i] = i % 2 === 0 ? 1 : 0;
      arr2[i] = i % 2 === 1 ? 1 : 0;
      map[name] = { stringId: i + 1, stringName: name };
    }
    mockIdbStore.set("proteinsNames", names);
    mockIdbStore.set("V1_data", arr1);
    mockIdbStore.set("V2_data", arr2);
    mockIdbStore.set("namesStringMap", map);

    const tooMany = await getSuperposedGraph(
      ["V1", "V2"],
      { V1: { pos: 0.5, neg: -0.5 }, V2: { pos: 0.5, neg: -0.5 } },
      { V1: "none", V2: "none" },
      { V1: p1, V2: p1 },
      0.4,
      false,
      jest.fn()
    );
    expect(tooMany).toBe(total);
    expect(mockMakePostRequest).not.toHaveBeenCalled();
  });

  test("blocks prototype-polluting keys ('__proto__', 'constructor', 'prototype') in protein IDs and vector names", async () => {
    mockIdbStore.set("proteinsNames", ["__proto__", "constructor", "prototype", "TP53"]);
    mockIdbStore.set("G1_data", new Float64Array([1.5, 1.5, 1.5, 1.5]));
    mockIdbStore.set("constructor_data", new Float64Array([1.5, 1.5, 1.5, 1.5]));
    mockIdbStore.set("namesStringMap", {
      TP53: { stringId: 101, stringName: "TP53_STR" },
    });
    mockIdbStore.set("suggestionsObj", { alternative_match: {} });

    await getGraphOfVector(
      "G1",
      { pos: 0.5, neg: -0.5 },
      0.4,
      false,
      jest.fn(),
      jest.fn(),
      "none"
    );
    expect(mockMakePostRequest).toHaveBeenCalledTimes(1);
    const singleBody = JSON.parse(mockMakePostRequest.mock.calls[0][0]);
    expect(singleBody.proteins).toEqual(["TP53"]);
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, "TP53")).toBe(false);

    mockMakePostRequest.mockClear();
    const pNone = computeNormalizationParams([1.5], "none");
    await getSuperposedGraph(
      ["G1", "constructor", "__proto__", "prototype"],
      { G1: { pos: 0.5, neg: -0.5 } },
      { G1: "none" },
      { G1: pNone },
      0.4,
      false,
      jest.fn()
    );
    expect(mockMakePostRequest).toHaveBeenCalledTimes(1);
    const supBody = JSON.parse(mockMakePostRequest.mock.calls[0][0]);
    expect(supBody.selected_vectors).toEqual(["G1"]);
    expect(supBody.proteins).toEqual(["TP53"]);
  });
});
