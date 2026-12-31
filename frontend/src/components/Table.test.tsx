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

    const row = lastGridProps.rowData[0];
    expect(row["Protein Deviation Score"]).toBe(1.2);
    expect(row["Final Score"]).toBe(0.6);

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
    expect(dataLine).toContain("1.2");
    expect(dataLine).toContain("0.6");

    clickSpy.mockRestore();
  });
});
