import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { ICustomGraphData } from "../@types/graphs";

let lastGridProps: any = null;

jest.mock("ag-grid-react", () => ({
  AgGridReact: (props: any) => {
    lastGridProps = props;
    return (
      <div data-testid="ag-grid-mock">
        {(props.rowData ?? []).map((row: any, idx: number) => (
          <div key={idx} data-testid={`row-${row["Original Name"]}`}>
            {JSON.stringify(row)}
          </div>
        ))}
      </div>
    );
  },
}));

jest.mock("little-state-machine", () => ({
  useStateMachine: () => ({
    state: { sortTable: [] },
    actions: { updateSortTable: jest.fn() },
  }),
}));

import TableComponent from "./Table";

describe("TableComponent split scores and CSV export", () => {
  beforeEach(() => {
    lastGridProps = null;
  });

  test("renders Protein Deviation Score and signed Final Score columns and exports both in CSV", async () => {
    const graphData: ICustomGraphData = {
      nodes: [
        {
          id: "P_CANCEL",
          string_name: "P_CANCEL",
          info: "",
          color: "#f9931f",
          size: 0.8,
          drug: [],
          links: [],
          linksWeights: 1.0,
          signedSum: 0.2,
          absSum: 1.4,
          overlapCount: 2,
          signConsensus: "mixed",
          activeVectors: ["V1", "V2"],
          vectorValues: {
            V1: { value: 0.8, rawValue: 0.8, sign: 1 },
            V2: { value: -0.6, rawValue: -0.6, sign: -1 },
          },
        },
      ],
      links: [],
      drugs: {},
    };

    const capturedBlobs: Blob[] = [];
    (global.URL as any).createObjectURL = jest.fn((blob: Blob) => {
      capturedBlobs.push(blob);
      return "blob:csv-url";
    });
    (global.URL as any).revokeObjectURL = jest.fn();
    const clickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    render(
      <TableComponent
        data={graphData}
        clickedVector="V1||V2"
        selectedVectors={["V1", "V2"]}
      />
    );

    const fields = lastGridProps.columnDefs.map((c: any) => c.field);
    expect(fields).toContain("Protein Deviation Score");
    expect(fields).toContain("Final Score");
    expect(fields).toContain("Signed Sum");
    const deviationIdx = fields.indexOf("Protein Deviation Score");
    const finalIdx = fields.indexOf("Final Score");
    const signedSumIdx = fields.indexOf("Signed Sum");
    expect(Math.abs(signedSumIdx - finalIdx)).toBe(1);
    expect(finalIdx).toBe(deviationIdx + 1);

    const row = lastGridProps.rowData[0];
    expect(row["Protein Deviation Score"]).toBe(1.2);
    expect(row["Final Score"]).toBe(0.6);
    expect(row["Signed Sum"]).toBe(0.2);

    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(capturedBlobs).toHaveLength(1);
    const csvText = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsText(capturedBlobs[0]);
    });
    const [headerLine, dataLine] = csvText.trim().split("\n");
    expect(headerLine).toContain("Protein Deviation Score");
    expect(headerLine).toContain("Final Score");
    expect(headerLine).toContain("Signed Sum");
    expect(dataLine).toContain("1.2");
    expect(dataLine).toContain("0.6");
    expect(dataLine).toContain("0.2");

    clickSpy.mockRestore();
  });

  test("handles exact +/- cancellation (signedSum === 0 while finalScore === linksWeights / 2) in grid and CSV export", async () => {
    const graphData: ICustomGraphData = {
      nodes: [
        {
          id: "P_EXACT_CANCEL",
          string_name: "P_EXACT_CANCEL",
          info: "",
          color: "#f9931f",
          size: 0.8,
          drug: [],
          links: [],
          linksWeights: 1.4,
          signedSum: 0,
          absSum: 1.6,
          overlapCount: 2,
          signConsensus: "mixed",
          activeVectors: ["V1", "V2"],
          vectorValues: {
            V1: { value: 0.8, rawValue: 0.8, sign: 1 },
            V2: { value: -0.8, rawValue: -0.8, sign: -1 },
          },
        },
        {
          id: "P_NEG_SINGLE",
          string_name: "P_NEG_SINGLE",
          info: "",
          color: "#0047ab",
          size: -0.8,
          drug: [],
          links: [],
          linksWeights: 1.2,
        },
      ],
      links: [],
      drugs: {},
    };

    const capturedBlobs: Blob[] = [];
    (global.URL as any).createObjectURL = jest.fn((blob: Blob) => {
      capturedBlobs.push(blob);
      return "blob:csv-url";
    });
    (global.URL as any).revokeObjectURL = jest.fn();
    const clickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    render(
      <TableComponent
        data={graphData}
        clickedVector="V1||V2"
        selectedVectors={["V1", "V2"]}
      />
    );

    const cancelRow = lastGridProps.rowData[0];
    expect(cancelRow["Protein Deviation Score"]).toBe(1.5);
    expect(cancelRow["Final Score"]).toBe(0.7);
    expect(cancelRow["Signed Sum"]).toBe(0);

    const negRow = lastGridProps.rowData[1];
    expect(negRow["Protein Deviation Score"]).toBe(1);
    expect(negRow["Final Score"]).toBe(0.2);
    expect(negRow["Signed Sum"]).toBe(-0.8);

    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(capturedBlobs).toHaveLength(1);
    const csvText = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsText(capturedBlobs[0]);
    });
    const [headerLine, cancelLine, negLine] = csvText.trim().split("\n");
    const headers = headerLine.split(",").map((h) => h.replace(/^"|"$/g, ""));
    const signedSumColIdx = headers.indexOf("Signed Sum");
    const finalScoreColIdx = headers.indexOf("Final Score");
    expect(signedSumColIdx).toBeGreaterThan(-1);
    expect(finalScoreColIdx).toBeGreaterThan(-1);

    const cancelCells = cancelLine.split(",");
    expect(cancelCells[finalScoreColIdx]).toBe('"0.7"');
    expect(cancelCells[signedSumColIdx]).toBe('"0"');

    // Formula-safe CSV export neutralizes leading '-' on negative Signed Sum
    const negCells = negLine.split(",");
    expect(negCells[signedSumColIdx]).toBe(`"'-0.8"`);

    clickSpy.mockRestore();
  });

  test("preserves null for non-finite Signed Sum inputs in grid and exports empty CSV cells without coercing to 0", async () => {
    const graphData: ICustomGraphData = {
      nodes: [
        {
          id: "P_NAN_SIZE",
          string_name: "P_NAN_SIZE",
          info: "",
          color: "#f9931f",
          size: NaN,
          signedSum: NaN,
          drug: [],
          links: [],
          linksWeights: 1.0,
        },
        {
          id: "P_POS_INF",
          string_name: "P_POS_INF",
          info: "",
          color: "#f9931f",
          size: Infinity,
          signedSum: Infinity,
          drug: [],
          links: [],
          linksWeights: 1.0,
        },
        {
          id: "P_NEG_INF",
          string_name: "P_NEG_INF",
          info: "",
          color: "#0047ab",
          size: -Infinity,
          signedSum: -Infinity,
          drug: [],
          links: [],
          linksWeights: -Infinity,
        },
        {
          id: "P_NONFINITE_LINKS",
          string_name: "P_NONFINITE_LINKS",
          info: "",
          color: "#f9931f",
          size: 0.8,
          drug: [],
          links: [],
          linksWeights: NaN,
        },
      ],
      links: [],
      drugs: {},
    };

    const capturedBlobs: Blob[] = [];
    (global.URL as any).createObjectURL = jest.fn((blob: Blob) => {
      capturedBlobs.push(blob);
      return "blob:csv-url";
    });
    (global.URL as any).revokeObjectURL = jest.fn();
    const clickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    render(
      <TableComponent
        data={graphData}
        clickedVector="V1||V2"
        selectedVectors={["V1", "V2"]}
      />
    );

    expect(lastGridProps.rowData[0]["Signed Sum"]).toBeNull();
    expect(lastGridProps.rowData[1]["Signed Sum"]).toBeNull();
    expect(lastGridProps.rowData[2]["Signed Sum"]).toBeNull();
    expect(lastGridProps.rowData[3]["Signed Sum"]).toBe(0.8);
    expect(lastGridProps.rowData[3]["Final Score"]).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(capturedBlobs).toHaveLength(1);
    const csvText = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsText(capturedBlobs[0]);
    });
    const [headerLine, nanLine, posInfLine, negInfLine, nonFiniteLinksLine] =
      csvText.trim().split("\n");
    const headers = headerLine.split(",").map((h) => h.replace(/^"|"$/g, ""));
    const signedSumColIdx = headers.indexOf("Signed Sum");
    const finalScoreColIdx = headers.indexOf("Final Score");
    expect(signedSumColIdx).toBeGreaterThan(-1);
    expect(finalScoreColIdx).toBeGreaterThan(-1);

    expect(nanLine.split(",")[signedSumColIdx]).toBe('""');
    expect(posInfLine.split(",")[signedSumColIdx]).toBe('""');
    expect(negInfLine.split(",")[signedSumColIdx]).toBe('""');
    expect(nonFiniteLinksLine.split(",")[signedSumColIdx]).toBe('"0.8"');
    expect(nonFiniteLinksLine.split(",")[finalScoreColIdx]).toBe('"0"');

    clickSpy.mockRestore();
  });
});
