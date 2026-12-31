import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import Panel from "./Panel";
import { ICustomNode } from "../@types/graphs";
import { ImpactResponse } from "../@types/impact";

jest.mock("./DrugDetailModal", () => () => null);

const mockNode: ICustomNode = {
  id: "TP53",
  string_name: "TP53",
  info: "Tumor protein p53",
  color: "#0047AB",
  size: 2.5,
  drug: [],
  links: ["MDM2"],
  linksWeights: 0.95,
};

const mockOrganism = { value: "9606", label: "Human" };

const mockImpactResult: ImpactResponse = {
  seeds: ["TP53"],
  params: { gamma: 0.7, min_impact: 0.15, max_hops: 3 },
  collapseScore: 68.4,
  impactedCount: 3,
  totalActiveWeight: 5.0,
  impactedWeight: 3.42,
  hops: {
    "1": [
      {
        id: "MDM2",
        hop: 1,
        impact: 0.665,
        weight: 1.5,
        path: [
          { node: "TP53", edgeScore: null },
          { node: "MDM2", edgeScore: 0.95 },
        ],
      },
    ],
    "2": [
      {
        id: "CDKN1A",
        hop: 2,
        impact: 0.382,
        weight: 1.0,
        path: [
          { node: "TP53", edgeScore: null },
          { node: "MDM2", edgeScore: 0.95 },
          { node: "CDKN1A", edgeScore: 0.82 },
        ],
      },
    ],
  },
  impactedByNode: {
    TP53: {
      id: "TP53",
      hop: 0,
      impact: 1.0,
      weight: 2.5,
      path: [{ node: "TP53", edgeScore: null }],
    },
    MDM2: {
      id: "MDM2",
      hop: 1,
      impact: 0.665,
      weight: 1.5,
      path: [
        { node: "TP53", edgeScore: null },
        { node: "MDM2", edgeScore: 0.95 },
      ],
    },
    CDKN1A: {
      id: "CDKN1A",
      hop: 2,
      impact: 0.382,
      weight: 1.0,
      path: [
        { node: "TP53", edgeScore: null },
        { node: "MDM2", edgeScore: 0.95 },
        { node: "CDKN1A", edgeScore: 0.82 },
      ],
    },
  },
};

describe("Panel Cascade Impact Simulation controls and display", () => {
  test("clicking Simulate Block / Impact triggers onSimulateImpact(node.id)", () => {
    const onSimulateImpact = jest.fn();
    render(
      <Panel
        node={mockNode}
        drugs={[]}
        organism={mockOrganism}
        onClickClose={jest.fn()}
        onSimulateImpact={onSimulateImpact}
      />
    );

    const btn = screen.getByRole("button", { name: /Simulate Block \/ Impact/i });
    expect(btn).not.toBeDisabled();
    fireEvent.click(btn);
    expect(onSimulateImpact).toHaveBeenCalledWith("TP53");
  });

  test("impactLoading disables simulate button and shows simulating state without unmounting Panel", () => {
    render(
      <Panel
        node={mockNode}
        drugs={[]}
        organism={mockOrganism}
        onClickClose={jest.fn()}
        impactLoading={true}
        onSimulateImpact={jest.fn()}
      />
    );

    expect(screen.getAllByText("TP53").length).toBeGreaterThanOrEqual(1);
    const btn = screen.getByRole("button", { name: /Simulating\.\.\./i });
    expect(btn).toBeDisabled();
  });

  test("impactError renders inline role=alert message", () => {
    render(
      <Panel
        node={mockNode}
        drugs={[]}
        organism={mockOrganism}
        onClickClose={jest.fn()}
        impactError="Unknown seed node"
        onSimulateImpact={jest.fn()}
        onClearImpact={jest.fn()}
      />
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Unknown seed node");
  });

  test("impactResult renders collapseScore, hop counts, path explanations, and Clear Impact invokes onClearImpact", () => {
    const onClearImpact = jest.fn();
    render(
      <Panel
        node={mockNode}
        drugs={[]}
        organism={mockOrganism}
        onClickClose={jest.fn()}
        impactResult={mockImpactResult}
        onSimulateImpact={jest.fn()}
        onClearImpact={onClearImpact}
      />
    );

    expect(screen.getByText(/68\.4%/)).toBeInTheDocument();
    expect(screen.getByText(/Hop 1: 1/)).toBeInTheDocument();
    expect(screen.getByText(/Hop 2: 1/)).toBeInTheDocument();
    expect(
      screen.getByText(/TP53 --\(0\.95\)--> MDM2 --\(0\.82\)--> CDKN1A/)
    ).toBeInTheDocument();

    const clearBtn = screen.getByRole("button", { name: /Clear All/i });
    fireEvent.click(clearBtn);
    expect(onClearImpact).toHaveBeenCalledTimes(1);
  });

  test("cumulative manual blocking uses onAddBlockedSeed, falls back to onSimulateImpact, renders removable chips, and Clear All invokes onClearImpact", () => {
    const onAddBlockedSeed = jest.fn();
    const onRemoveBlockedSeed = jest.fn();
    const onSimulateImpact = jest.fn();
    const onClearImpact = jest.fn();

    // 1. onAddBlockedSeed supplied without onSimulateImpact keeps button enabled
    const { rerender } = render(
      <Panel
        node={mockNode}
        drugs={[]}
        organism={mockOrganism}
        onClickClose={jest.fn()}
        blockedSeeds={["TP53", "MDM2"]}
        onAddBlockedSeed={onAddBlockedSeed}
        onRemoveBlockedSeed={onRemoveBlockedSeed}
        onClearImpact={onClearImpact}
      />
    );

    const simulateBtn = screen.getByRole("button", {
      name: /Simulate Block \/ Impact/i,
    });
    expect(simulateBtn).toBeEnabled();
    fireEvent.click(simulateBtn);
    expect(onAddBlockedSeed).toHaveBeenCalledWith("TP53");

    const removeMdM2Chip = screen.getByRole("button", {
      name: "Remove blocked seed MDM2",
    });
    expect(removeMdM2Chip).toHaveTextContent("MDM2 ×");
    fireEvent.click(removeMdM2Chip);
    expect(onRemoveBlockedSeed).toHaveBeenCalledWith("MDM2");

    const clearAllBtn = screen.getByRole("button", { name: /Clear All/i });
    fireEvent.click(clearAllBtn);
    expect(onClearImpact).toHaveBeenCalledTimes(1);

    // 2. Falls back to onSimulateImpact when onAddBlockedSeed is omitted
    rerender(
      <Panel
        node={mockNode}
        drugs={[]}
        organism={mockOrganism}
        onClickClose={jest.fn()}
        onSimulateImpact={onSimulateImpact}
      />
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Simulate Block \/ Impact/i })
    );
    expect(onSimulateImpact).toHaveBeenCalledWith("TP53");
  });

  test("renders split Protein Deviation Score vs signed Final Score for single-vector and superpose nodes", () => {
    const negSingleNode: ICustomNode = {
      ...mockNode,
      size: -0.8,
      linksWeights: 1.2,
    };
    const { rerender } = render(
      <Panel
        node={negSingleNode}
        drugs={[]}
        organism={mockOrganism}
        onClickClose={jest.fn()}
      />
    );
    // Protein Deviation: (1.2 + 0.8) / 2 = 1.0 ; Final Score: (1.2 + -0.8) / 2 = 0.2 ; Signed Sum: -0.8
    expect(screen.getByText("Protein Deviation Score:").parentElement).toHaveTextContent("1");
    expect(screen.getByText("Final Score:").parentElement).toHaveTextContent("0.2");
    expect(screen.getByText("Signed Sum:").parentElement).toHaveTextContent("-0.8");

    const superposeCancelNode: ICustomNode = {
      ...mockNode,
      size: 0.8,
      linksWeights: 1.0,
      signedSum: 0.2,
      absSum: 1.4,
      vectorValues: {
        V1: { value: 0.8, rawValue: 0.8, sign: 1 },
        V2: { value: -0.6, rawValue: -0.6, sign: -1 },
      },
    };
    rerender(
      <Panel
        node={superposeCancelNode}
        drugs={[]}
        organism={mockOrganism}
        onClickClose={jest.fn()}
      />
    );
    // Protein Deviation: (1.0 + 1.4) / 2 = 1.2 ; Final Score: (1.0 + 0.2) / 2 = 0.6 ; Signed Sum: 0.2
    expect(screen.getByText("Protein Deviation Score:").parentElement).toHaveTextContent("1.2");
    expect(screen.getByText("Final Score:").parentElement).toHaveTextContent("0.6");
    expect(screen.getByText("Signed Sum:").parentElement).toHaveTextContent("0.2");

    // Exact +/- cancellation: signedSum === 0 while finalScore === linksWeights / 2
    const exactCancelNode: ICustomNode = {
      ...mockNode,
      size: 0.8,
      linksWeights: 1.4,
      signedSum: 0,
      absSum: 1.6,
      vectorValues: {
        V1: { value: 0.8, rawValue: 0.8, sign: 1 },
        V2: { value: -0.8, rawValue: -0.8, sign: -1 },
      },
    };
    rerender(
      <Panel
        node={exactCancelNode}
        drugs={[]}
        organism={mockOrganism}
        onClickClose={jest.fn()}
      />
    );
    expect(screen.getByText("Protein Deviation Score:").parentElement).toHaveTextContent("1.5");
    expect(screen.getByText("Final Score:").parentElement).toHaveTextContent("0.7");
    expect(screen.getByText("Signed Sum:").parentElement).toHaveTextContent("0");

    // Non-finite signedSum omits Signed Sum row
    rerender(
      <Panel
        node={{ ...mockNode, size: NaN, linksWeights: 1.0 }}
        drugs={[]}
        organism={mockOrganism}
        onClickClose={jest.fn()}
      />
    );
    expect(screen.queryByText("Signed Sum:")).not.toBeInTheDocument();
  });

  test("inactive node shows badge, disables Simulate Block / Impact, and Panel renders Active Blocked and overlap seed chips", () => {
    const inactiveNode: ICustomNode = {
      ...mockNode,
      size: -0.4,
      isActive: false,
    };
    render(
      <Panel
        node={inactiveNode}
        drugs={[]}
        organism={mockOrganism}
        onClickClose={jest.fn()}
        onAddBlockedSeed={jest.fn()}
        blockedSeeds={["TP53", "MDM2"]}
        blockedSeedVectorsMap={{
          TP53: ["V1", "V2"],
          MDM2: ["V1"],
        }}
        impactResult={{
          ...mockImpactResult,
          activeBlockedCount: 2,
          totalActiveCount: 4,
          activeBlockedPct: 50.0,
        }}
      />
    );

    expect(screen.getByText("Inactive (λ × value ≤ 0)")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Simulate Block \/ Impact/i })
    ).toBeDisabled();
    expect(screen.getByText(/2 \/ 4 \(50\.0%\)/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Remove blocked seed TP53" })
    ).toHaveTextContent("TP53 (2v: V1, V2) ×");
    expect(
      screen.getByRole("button", { name: "Remove blocked seed MDM2" })
    ).toHaveTextContent("MDM2 ×");
  });
});
