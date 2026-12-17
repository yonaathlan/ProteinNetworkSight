import { ICustomGraphData } from "../@types/graphs";
import { ImpactResponse } from "../@types/impact";
import {
  buildImpactPayload,
  formatPropagationPath,
  getActiveCascadeEdgePairs,
  getImpactNodeClass,
  simulateImpact,
  toCanonicalEdgeKey,
} from "./impact";

describe("impact utilities and API helper", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  test("buildImpactPayload normalizes string and object link endpoints and preserves superposition metadata", () => {
    const graphData: ICustomGraphData = {
      nodes: [
        {
          id: "TP53",
          string_name: "TP53",
          info: "",
          color: "#0047AB",
          size: 2.5,
          drug: [],
          links: ["MDM2"],
          linksWeights: 0.9,
          overlapCount: 3,
          activeVectors: ["V1", "V2", "V3"],
          vectorValues: {
            V1: { value: 1.2, sign: 1 },
            V2: { value: 0.9, sign: 1 },
            V3: { value: -0.5, sign: -1 },
          },
        },
        {
          id: "MDM2",
          string_name: "MDM2",
          info: "",
          color: "#ff0000",
          size: -1.2,
          drug: [],
          links: ["TP53"],
          linksWeights: 0.9,
        },
      ],
      links: [
        {
          source: { id: "TP53" },
          target: "MDM2",
          score: 0.95,
        },
      ],
      drugs: {},
    };

    const payload = buildImpactPayload(graphData, ["TP53"], {
      gamma: 0.8,
      min_impact: 0.2,
      max_hops: 4,
    });

    expect(payload).toEqual({
      nodes: [
        {
          id: "TP53",
          size: 2.5,
          overlapCount: 3,
          activeVectors: ["V1", "V2", "V3"],
          vectorValues: {
            V1: { value: 1.2, sign: 1 },
            V2: { value: 0.9, sign: 1 },
            V3: { value: -0.5, sign: -1 },
          },
        },
        {
          id: "MDM2",
          size: -1.2,
        },
      ],
      links: [{ source: "TP53", target: "MDM2", score: 0.95 }],
      seeds: ["TP53"],
      gamma: 0.8,
      min_impact: 0.2,
      max_hops: 4,
    });
  });

  test("simulateImpact handles 200 success, backend error JSON, network error, and AbortSignal", async () => {
    const graphData: ICustomGraphData = {
      nodes: [
        {
          id: "A",
          string_name: "A",
          info: "",
          color: "#0047AB",
          size: 1,
          drug: [],
          links: [],
          linksWeights: 0,
        },
      ],
      links: [],
      drugs: {},
    };

    const mockResponse: ImpactResponse = {
      seeds: ["A"],
      params: { gamma: 0.7, min_impact: 0.15, max_hops: 3 },
      collapseScore: 100,
      impactedCount: 1,
      totalActiveWeight: 1,
      impactedWeight: 1,
      hops: {},
      impactedByNode: {
        A: {
          id: "A",
          hop: 0,
          impact: 1,
          weight: 1,
          path: [{ node: "A", edgeScore: null }],
        },
      },
    };

    const controller = new AbortController();
    const fetchMock = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => mockResponse,
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await simulateImpact(
      graphData,
      ["A"],
      undefined,
      controller.signal
    );
    expect(result).toEqual(mockResponse);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/impact$/),
      expect.objectContaining({
        method: "POST",
        mode: "cors",
        signal: controller.signal,
      })
    );

    // Backend JSON error
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({ error: "Unknown seed node 'Z'" }),
    });
    await expect(simulateImpact(graphData, ["Z"])).rejects.toThrow(
      "Unknown seed node 'Z'"
    );

    // Network failure
    fetchMock.mockRejectedValueOnce(new Error("Network down"));
    await expect(simulateImpact(graphData, ["A"])).rejects.toThrow(
      "Network down"
    );
  });

  test("formatPropagationPath formats step chain with rounded edge scores", () => {
    expect(
      formatPropagationPath([
        { node: "A", edgeScore: null },
        { node: "B", edgeScore: 0.9 },
        { node: "C", edgeScore: 0.85 },
      ])
    ).toBe("A --(0.90)--> B --(0.85)--> C");
  });

  test("getImpactNodeClass classifies hops and guards prototype keys", () => {
    const impactResult: ImpactResponse = {
      seeds: ["S"],
      params: { gamma: 0.7, min_impact: 0.15, max_hops: 3 },
      collapseScore: 50,
      impactedCount: 5,
      totalActiveWeight: 6,
      impactedWeight: 3,
      hops: {},
      impactedByNode: {
        S: { id: "S", hop: 0, impact: 1, weight: 1, path: [{ node: "S", edgeScore: null }] },
        H1: { id: "H1", hop: 1, impact: 0.7, weight: 1, path: [{ node: "S", edgeScore: null }, { node: "H1", edgeScore: 1 }] },
        H2: { id: "H2", hop: 2, impact: 0.49, weight: 1, path: [{ node: "S", edgeScore: null }, { node: "H1", edgeScore: 1 }, { node: "H2", edgeScore: 1 }] },
        H3: { id: "H3", hop: 3, impact: 0.34, weight: 1, path: [{ node: "S", edgeScore: null }, { node: "H1", edgeScore: 1 }, { node: "H2", edgeScore: 1 }, { node: "H3", edgeScore: 1 }] },
        H4: { id: "H4", hop: 4, impact: 0.24, weight: 1, path: [] },
      },
    };

    expect(getImpactNodeClass("S", impactResult)).toBe("cascade-seed");
    expect(getImpactNodeClass("H1", impactResult)).toBe("cascade-hop-1");
    expect(getImpactNodeClass("H2", impactResult)).toBe("cascade-hop-2");
    expect(getImpactNodeClass("H3", impactResult)).toBe("cascade-hop-3");
    expect(getImpactNodeClass("H4", impactResult)).toBe("cascade-hop-3");
    expect(getImpactNodeClass("UNIMPACTED", impactResult)).toBe("cascade-dimmed");
    expect(getImpactNodeClass("__proto__", impactResult)).toBe("cascade-dimmed");
    expect(getImpactNodeClass("constructor", impactResult)).toBe("cascade-dimmed");

    const activeEdges = getActiveCascadeEdgePairs(impactResult);
    expect(activeEdges.has(toCanonicalEdgeKey("H1", "S"))).toBe(true);
    expect(activeEdges.has(toCanonicalEdgeKey("H2", "H1"))).toBe(true);
  });
});
