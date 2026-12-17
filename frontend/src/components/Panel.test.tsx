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

    const clearBtn = screen.getByRole("button", { name: /Clear Impact/i });
    fireEvent.click(clearBtn);
    expect(onClearImpact).toHaveBeenCalledTimes(1);
  });
});
