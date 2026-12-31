import { ICustomLink, ICustomNode } from "../../@types/graphs";
import {
  buildNodePieAndBorderData,
  computeNodeBaseSizeMap,
  getSuperpositionKey,
  resolveUnanimousPositions,
} from "../superposition";

describe("superposition module", () => {
  test("getSuperpositionKey returns canonical sorted key", () => {
    expect(getSuperpositionKey(["G2", "G1"])).toBe("G1||G2");
    expect(getSuperpositionKey(["G1"])).toBe("G1");
  });

  test("computeNodeBaseSizeMap bounds extreme inputs to [24, 72] and handles 150,000 nodes", () => {
    const extremeNodes = [
      { id: "A", size: 0.0001 },
      { id: "B", size: 1e6 },
      { id: "C", size: -500 },
    ] as ICustomNode[];
    const extremeMap = computeNodeBaseSizeMap(extremeNodes);
    expect(extremeMap.get("A")).toBe(24);
    expect(extremeMap.get("B")).toBe(72);
    expect(extremeMap.get("C")!).toBeGreaterThanOrEqual(24);
    expect(extremeMap.get("C")!).toBeLessThanOrEqual(72);

    const uniformNodes = [
      { id: "U1", size: 5 },
      { id: "U2", size: -5 },
    ] as ICustomNode[];
    const uniformMap = computeNodeBaseSizeMap(uniformNodes);
    expect(uniformMap.get("U1")).toBe(48);
    expect(uniformMap.get("U2")).toBe(48);

    const largeNodes: ICustomNode[] = new Array(150_000);
    for (let i = 0; i < 150_000; i++) {
      largeNodes[i] = { id: `N_${i}`, size: i + 1 } as ICustomNode;
    }
    const largeMap = computeNodeBaseSizeMap(largeNodes);
    expect(largeMap.size).toBe(150_000);
    expect(largeMap.get("N_0")).toBe(24);
    expect(largeMap.get("N_149999")).toBe(72);
  });

  test("buildNodePieAndBorderData encodes mixed vs concordant overlap accurately", () => {
    const mixedNode = {
      id: "TP53",
      activeVectors: ["G1", "G2"],
      overlapCount: 2,
      signConsensus: "mixed",
      vectorValues: {
        G1: { value: 1.5, sign: 1 },
        G2: { value: -1.2, sign: -1 },
      },
    } as unknown as ICustomNode;

    const mixedPie = buildNodePieAndBorderData(mixedNode, "#0047AB", "#ff0000");
    expect(mixedPie.pieSize).toBe("100%");
    expect(mixedPie.pie1Size).toBe(50);
    expect(mixedPie.pie2Size).toBe(50);
    expect(mixedPie.pie1Color).toBe("#0047AB");
    expect(mixedPie.pie2Color).toBe("#ff0000");
    expect(mixedPie.borderStyle).toBe("dashed");
    expect(mixedPie.borderColor).toBe("#f9931f");
    expect(mixedPie.borderWidth).toBe(4);

    const concordantNode = {
      id: "MDM2",
      activeVectors: ["G1", "G2"],
      overlapCount: 2,
      signConsensus: "positive",
      vectorValues: {
        G1: { value: 1.5, sign: 1 },
        G2: { value: 2.0, sign: 1 },
      },
    } as unknown as ICustomNode;

    const concordantPie = buildNodePieAndBorderData(
      concordantNode,
      "#0047AB",
      "#ff0000"
    );
    expect(concordantPie.pie1Color).toBe("#0047AB");
    expect(concordantPie.pie2Color).toBe("#0047AB");
    expect(concordantPie.borderStyle).toBe("solid");
    expect(concordantPie.borderColor).toBe("#111827");
    expect(concordantPie.borderWidth).toBe(3);
  });

  test("resolveUnanimousPositions preserves existing coords and places missing nodes deterministically", () => {
    const nodes = [
      { id: "A" },
      { id: "B" },
      { id: "C_LINKED" },
      { id: "D_ISOLATED" },
    ] as ICustomNode[];
    const links = [{ source: "A", target: "C_LINKED" }] as ICustomLink[];
    const saved = {
      A: { x: 100, y: 200 },
      B: { x: 300, y: 400 },
    };

    const res = resolveUnanimousPositions(nodes, links, saved);
    expect(res.hadExisting).toBe(true);
    expect(res.addedMissingCount).toBe(2);
    expect(res.positions.A).toEqual({ x: 100, y: 200 });
    expect(res.positions.B).toEqual({ x: 300, y: 400 });

    expect(res.positions.C_LINKED.x).not.toBe(0);
    expect(res.positions.C_LINKED.y).not.toBe(0);
    expect(Math.hypot(res.positions.C_LINKED.x - 100, res.positions.C_LINKED.y - 200)).toBeCloseTo(120, 5);

    expect(res.positions.D_ISOLATED.x).toBeGreaterThan(300);
    expect(Number.isFinite(res.positions.D_ISOLATED.y)).toBe(true);
  });

  test("resolveUnanimousPositions separates clustered missing nodes and locks known coordinates", () => {
    const nodes = [
      { id: "HUB" },
      { id: "M1" },
      { id: "M2" },
      { id: "M3" },
      { id: "M4" },
      { id: "M5" },
    ] as ICustomNode[];
    const links = [
      { source: "HUB", target: "M1" },
      { source: "HUB", target: "M2" },
      { source: "HUB", target: "M3" },
      { source: "HUB", target: "M4" },
      { source: "HUB", target: "M5" },
    ] as ICustomLink[];
    const saved = { HUB: { x: 250, y: 250 } };

    const res = resolveUnanimousPositions(nodes, links, saved, {
      minNodeSpacing: 120,
    });
    expect(res.positions.HUB).toEqual({ x: 250, y: 250 });

    const ids = nodes.map((n) => n.id);
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const p1 = res.positions[ids[i]];
        const p2 = res.positions[ids[j]];
        expect(Math.hypot(p1.x - p2.x, p1.y - p2.y)).toBeGreaterThanOrEqual(
          119.0
        );
      }
    }
  });

  test("buildNodePieAndBorderData renders gray inactive slices and dashed gray border", () => {
    const partiallyInactiveNode = {
      id: "PARTIAL",
      activeVectors: ["G1", "G2"],
      overlapCount: 2,
      signConsensus: "mixed",
      isActive: true,
      vectorValues: {
        G1: { value: 1.0, sign: 1, isActive: true },
        G2: { value: -0.5, sign: -1, isActive: false },
      },
    } as unknown as ICustomNode;
    const partialPie = buildNodePieAndBorderData(
      partiallyInactiveNode,
      "#0047AB",
      "#ff0000"
    );
    expect(partialPie.pie1Color).toBe("#0047AB");
    expect(partialPie.pie2Color).toBe("#9ca3af");

    const allInactiveNode = {
      id: "INACT",
      activeVectors: ["G1", "G2"],
      overlapCount: 2,
      signConsensus: "negative",
      isActive: false,
      vectorValues: {
        G1: { value: -0.4, sign: -1, isActive: false },
        G2: { value: -0.8, sign: -1, isActive: false },
      },
    } as unknown as ICustomNode;
    const inactivePie = buildNodePieAndBorderData(
      allInactiveNode,
      "#0047AB",
      "#ff0000"
    );
    expect(inactivePie.pie1Color).toBe("#9ca3af");
    expect(inactivePie.pie2Color).toBe("#9ca3af");
    expect(inactivePie.borderColor).toBe("#6b7280");
    expect(inactivePie.borderStyle).toBe("dashed");
    expect(inactivePie.borderWidth).toBe(2);
  });

  test("guards against prototype keys ('__proto__', 'constructor', 'prototype')", () => {
    const nodes = [
      { id: "constructor" },
      { id: "__proto__" },
      { id: "prototype" },
      { id: "TP53" },
    ] as ICustomNode[];
    const saved = { TP53: { x: 50, y: 60 } };
    const res = resolveUnanimousPositions(nodes, [], saved);
    expect(res.hadExisting).toBe(true);
    expect(res.positions.TP53).toEqual({ x: 50, y: 60 });
    expect(Object.prototype.hasOwnProperty.call(res.positions, "constructor")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(res.positions, "prototype")).toBe(false);
    expect(Object.getPrototypeOf(res.positions)).toBeNull();

    const pieNode = {
      id: "TP53",
      activeVectors: ["G1", "constructor"],
      overlapCount: 2,
      signConsensus: "positive",
      vectorValues: {
        G1: { value: 1.5, sign: 1 },
      },
    } as unknown as ICustomNode;
    const pie = buildNodePieAndBorderData(pieNode, "#0047AB", "#ff0000");
    expect(pie.pie1Color).toBe("#0047AB");
    expect(pie.pie2Color).toBe("#0047AB");
  });
});
