import { ICustomGraphData } from "../@types/graphs";
import { OptimizerResponse } from "../@types/optimizer";
import { buildImpactPayload } from "./impact";
import {
  buildOptimizerPayload,
  getOptimizerNodeClasses,
  optimizeTargets,
} from "./optimizer";

describe("optimizer utilities and API helper", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  test("buildOptimizerPayload preserves drug arrays with [] fallback, normalizes links, and forwards options", () => {
    const graphData = {
      nodes: [
        {
          id: "TP53",
          string_name: "TP53",
          info: "",
          color: "#0047AB",
          size: 2.5,
          drug: [101, 202],
          links: ["MDM2"],
          linksWeights: 0.9,
          overlapCount: 2,
          activeVectors: ["V1", "V2"],
        },
        {
          id: "MDM2",
          string_name: "MDM2",
          info: "",
          color: "#ff0000",
          size: -1.2,
          links: ["TP53"],
          linksWeights: 0.9,
        },
      ],
      links: [
        {
          source: { id: "TP53" },
          target: "MDM2",
          score: 0.92,
        },
      ],
      drugs: {},
    } as unknown as ICustomGraphData;

    const payload = buildOptimizerPayload(graphData, {
      propagation_mode: "binary_hop",
      max_targets: 4,
      excluded_ids: ["MDM2"],
      max_hops: 2,
    });

    expect(payload).toEqual({
      nodes: [
        {
          id: "TP53",
          size: 2.5,
          overlapCount: 2,
          activeVectors: ["V1", "V2"],
          drug: [101, 202],
        },
        {
          id: "MDM2",
          size: -1.2,
          drug: [],
        },
      ],
      links: [{ source: "TP53", target: "MDM2", score: 0.92 }],
      propagation_mode: "binary_hop",
      max_targets: 4,
      excluded_ids: ["MDM2"],
      max_hops: 2,
    });

    const impactPayload = buildImpactPayload(graphData, ["TP53"], {
      propagation_mode: "binary_hop",
      max_hops: 2,
    });
    expect(impactPayload.propagation_mode).toBe("binary_hop");
    expect(impactPayload.max_hops).toBe(2);
  });

  test("optimizeTargets handles 200 success, 400 JSON error parsing, network errors, and AbortSignal", async () => {
    const graphData: ICustomGraphData = {
      nodes: [
        {
          id: "A",
          string_name: "A",
          info: "",
          color: "#0047AB",
          size: 1,
          drug: [1],
          links: [],
          linksWeights: 0,
        },
      ],
      links: [],
      drugs: {},
    };

    const mockResponse: OptimizerResponse = {
      params: {
        propagation_mode: "decay",
        gamma: 0.7,
        min_impact: 0.15,
        max_hops: 3,
        max_targets: 3,
        excluded_ids: [],
      },
      totalActiveWeight: 1,
      nodeCount: 1,
      druggableNodeCount: 1,
      unconstrained: {
        targets: [
          {
            id: "A",
            weight: 1,
            drugCount: 1,
            drugIds: [1],
            soloCollapseScore: 100,
            marginalCollapsePct: 100,
          },
        ],
        targetIds: ["A"],
        targetCount: 1,
        collapseScore: 100,
        impactedWeight: 1,
        impactedCount: 1,
        solver: "branch_and_bound",
      },
      druggableConstrained: {
        targets: [
          {
            id: "A",
            weight: 1,
            drugCount: 1,
            drugIds: [1],
            soloCollapseScore: 100,
            marginalCollapsePct: 100,
          },
        ],
        targetIds: ["A"],
        targetCount: 1,
        collapseScore: 100,
        impactedWeight: 1,
        impactedCount: 1,
        solver: "branch_and_bound",
      },
      druggabilityGap: {
        collapseScoreDelta: 0,
        targetCountDelta: 0,
        droppedKeyTargets: [],
      },
    };

    const controller = new AbortController();
    const fetchMock = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => mockResponse,
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await optimizeTargets(
      graphData,
      { max_targets: 3 },
      controller.signal
    );
    expect(result).toEqual(mockResponse);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/optimize$/),
      expect.objectContaining({
        method: "POST",
        mode: "cors",
        signal: controller.signal,
      })
    );

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({ error: "Unknown excluded node 'Z'" }),
    });
    await expect(
      optimizeTargets(graphData, { excluded_ids: ["Z"] })
    ).rejects.toThrow("Unknown excluded node 'Z'");

    fetchMock.mockRejectedValueOnce(new Error("Network failure"));
    await expect(optimizeTargets(graphData)).rejects.toThrow("Network failure");
  });

  test("getOptimizerNodeClasses assigns target and excluded classes cleanly without prototype pollution", () => {
    const optimizerResult: OptimizerResponse = {
      params: {
        propagation_mode: "decay",
        gamma: 0.7,
        min_impact: 0.15,
        max_hops: 3,
        max_targets: 2,
        excluded_ids: ["EX"],
      },
      totalActiveWeight: 10,
      nodeCount: 5,
      druggableNodeCount: 3,
      unconstrained: {
        targets: [],
        targetIds: ["BOTH", "UNCON"],
        targetCount: 2,
        collapseScore: 80,
        impactedWeight: 8,
        impactedCount: 4,
        solver: "branch_and_bound",
      },
      druggableConstrained: {
        targets: [],
        targetIds: ["BOTH", "DRUG"],
        targetCount: 2,
        collapseScore: 70,
        impactedWeight: 7,
        impactedCount: 3,
        solver: "branch_and_bound",
      },
      druggabilityGap: {
        collapseScoreDelta: 10,
        targetCountDelta: 0,
        droppedKeyTargets: [],
      },
    };

    expect(getOptimizerNodeClasses("BOTH", optimizerResult, ["EX"])).toEqual([
      "optimizer-target-both",
    ]);
    expect(getOptimizerNodeClasses("UNCON", optimizerResult, ["EX"])).toEqual([
      "optimizer-target-unconstrained",
    ]);
    expect(getOptimizerNodeClasses("DRUG", optimizerResult, ["EX"])).toEqual([
      "optimizer-target-druggable",
    ]);
    expect(getOptimizerNodeClasses("EX", optimizerResult, ["EX"])).toEqual([
      "optimizer-excluded",
    ]);
    expect(
      getOptimizerNodeClasses("constructor", optimizerResult, ["EX"])
    ).toEqual([]);
    expect(
      getOptimizerNodeClasses("__proto__", optimizerResult, ["__proto__"])
    ).toEqual(["optimizer-excluded"]);
  });
});
