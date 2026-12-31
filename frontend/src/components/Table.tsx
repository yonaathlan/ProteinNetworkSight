import { FC, useEffect, useMemo, useRef, useState } from "react";
import { AgGridReact } from "ag-grid-react";
import { SortChangedEvent, GridReadyEvent, ColDef } from "ag-grid-community";
import "ag-grid-community/dist/styles/ag-grid.css";
import "ag-grid-community/dist/styles/ag-theme-alpine.css";
import "../styles/Table.css";
import { ICustomGraphData, ICustomNode } from "../@types/graphs";
import { useStateMachine } from "little-state-machine";
import { updateSortTable } from "../common/UpdateActions";
import {
  formatCsvCell,
  isSafeKey,
  safeGet,
  safeSet,
  sanitizeFilename,
} from "../common/safeObject";
import { computeNodeScores } from "../common/scores";

interface ColumnConfig {
  field: string;
  value: (node: ICustomNode) => string | number | null;
  type: "string" | "number";
  explanation: string;
  cellRenderer?: string;
}

const basePrefixColumns: ColumnConfig[] = [
  {
    field: "Original Name",
    value: (node: ICustomNode) => String(node.id),
    type: "string",
    explanation: "The original name from the file you uploaded",
  },
  {
    field: "STRING Name",
    value: (node: ICustomNode) => node.string_name ?? "",
    type: "string",
    explanation: "The matched name on STRING-db",
  },
];

const baseSuffixColumns: ColumnConfig[] = [
  {
    field: "Node Degree",
    value: (node: ICustomNode) => node.links?.length ?? 0,
    type: "number",
    explanation: "The number of links to other nodes",
  },
  {
    field: "Weighted Node Degree",
    value: (node: ICustomNode) =>
      Number.isFinite(node.linksWeights) ? Number(node.linksWeights.toFixed(3)) : 0,
    type: "number",
    explanation: "The sum of the probability of the node connections",
  },
  {
    field: "Drugs",
    value: (node: ICustomNode) =>
      node.drug?.length
        ? node.drug.map((d) => String(d)).join(", ")
        : "drug not found",
    type: "string",
    explanation: "Drug targeting this node (see more in top bar)",
    cellRenderer: "expandableCell",
  },
  {
    field: "Protein Deviation Score",
    value: (node: ICustomNode) =>
      computeNodeScores(node).proteinDeviationScore ?? 0,
    type: "number",
    explanation:
      "Absolute deviation score: average of weighted node degree and absolute perturbation magnitude (|value| or sum of |values| in superpose).",
  },
  {
    field: "Final Score",
    value: (node: ICustomNode) => computeNodeScores(node).finalScore ?? 0,
    type: "number",
    explanation:
      "Signed final score: average of weighted node degree and signed node value (or signed sum in superpose, allowing +/- cancellation).",
  },
  {
    field: "Signed Sum",
    value: (node: ICustomNode) => {
      const { signedSum } = computeNodeScores(node);
      return signedSum !== null && Number.isFinite(signedSum)
        ? signedSum
        : null;
    },
    type: "number",
    explanation:
      "Raw net vector sum across selected vectors without taking absolute values or adding weighted node degree (equals node value for single-vector nodes).",
  },
];

type DynamicRow = Record<string, string | number | null>;

const TableComponent: FC<{
  data: ICustomGraphData;
  clickedVector: String;
  selectedVectors?: string[];
}> = ({ data, clickedVector, selectedVectors }) => {
  const { state, actions } = useStateMachine({ updateSortTable });
  const [rowData, setRowData] = useState<DynamicRow[]>([]);
  const initialExplanation = "click on a cell to read information about it";
  const [explanation, setExplanation] = useState(initialExplanation);
  const gridRef = useRef<AgGridReact>(null);

  const effectiveVectors = useMemo(
    () =>
      selectedVectors && selectedVectors.length > 0
        ? selectedVectors
        : [String(clickedVector)],
    [selectedVectors, clickedVector]
  );

  const { activeColumns, columnDefs, explanationMap } = useMemo(() => {
    const isSuperposed = effectiveVectors.length >= 2;
    const middleColumns: ColumnConfig[] = isSuperposed
      ? [
          {
            field: "Overlap Count",
            value: (node: ICustomNode) =>
              node.overlapCount ?? node.activeVectors?.length ?? 0,
            type: "number",
            explanation:
              "Number of selected vectors in which this protein passes thresholds",
          },
          {
            field: "Sign Consensus",
            value: (node: ICustomNode) => node.signConsensus ?? "",
            type: "string",
            explanation:
              "Sign agreement across active vectors (positive, negative, or mixed)",
          },
          ...effectiveVectors.filter(isSafeKey).map(
            (vec): ColumnConfig => ({
              field: vec,
              value: (node: ICustomNode) =>
                safeGet(node.vectorValues, vec)?.value ?? null,
              type: "number",
              explanation: `Normalized value for vector ${vec}`,
            })
          ),
        ]
      : [
          {
            field: "Node Value",
            value: (node: ICustomNode) => node.size ?? 0,
            type: "number",
            explanation: "The value from the file you uploaded",
          },
        ];

    const cols = [...basePrefixColumns, ...middleColumns, ...baseSuffixColumns];
    const defs: ColDef[] = cols.map((col) => ({
      field: col.field,
      cellRenderer: col.cellRenderer,
      wrapText: true,
      autoHeight: true,
    }));
    const expMap: Record<string, string> = Object.create(null);
    for (const col of cols) {
      safeSet(expMap, col.field, col.explanation);
    }
    return { activeColumns: cols, columnDefs: defs, explanationMap: expMap };
  }, [effectiveVectors]);

  const updateExplanationText = (cellColumn?: string) => {
    const text = cellColumn ? safeGet(explanationMap, cellColumn) : undefined;
    if (text) {
      setExplanation(text);
    } else {
      setExplanation(initialExplanation);
    }
  };

  useEffect(() => {
    setRowData(
      data.nodes.map((node) => {
        const row: DynamicRow = Object.create(null);
        for (const col of activeColumns) {
          safeSet(row, col.field, col.value(node));
        }
        return row;
      })
    );
  }, [data.nodes, activeColumns]);

  const defaultColDef = {
    sortable: true,
  };

  const onSortChanged = (e: SortChangedEvent) => {
    if (e.columnApi) {
      const sortState = e.columnApi.getColumnState();
      if (sortState !== undefined) {
        actions.updateSortTable({ sortTable: sortState });
      }
    }
  };

  const onGridReady = (e: GridReadyEvent) => {
    e.columnApi.applyColumnState({ state: state.sortTable });
    e.api.sizeColumnsToFit();
  };

  const downloadTable = () => {
    const fields = columnDefs
      .map((c) => c.field)
      .filter((f): f is string => Boolean(f) && isSafeKey(f));
    const headerLine = fields.map((field) => formatCsvCell(field)).join(",");
    const lines = rowData.map((row) =>
      fields.map((field) => formatCsvCell(safeGet(row, field))).join(",")
    );
    const csv = headerLine + "\n" + lines.join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    const safeVectorName = sanitizeFilename(
      String(clickedVector).replace(/\|\|/g, "_")
    );
    link.download = `table_${safeVectorName}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="ag-theme-alpine table-container">
      <div className="Top-Table-Components">
        <div className="DownloadBtnContainer">
          <button
            className="btn btn--outline"
            onClick={() => downloadTable()}
          >
            Download
          </button>
        </div>
        <div className="cell-explanation">{explanation}</div>
      </div>
      <AgGridReact
        ref={gridRef}
        defaultColDef={defaultColDef}
        rowData={rowData}
        columnDefs={columnDefs}
        onSortChanged={onSortChanged}
        onGridReady={onGridReady}
        onCellClicked={(event) => updateExplanationText(event.colDef.field)}
        enableBrowserTooltips={true}
        components={{
          twoLineCell: TwoLineCell,
          expandableCell: ExpandableCell,
        }}
      />
    </div>
  );
};

const ExpandableCell = (props: any) => {
  const [expanded, setExpanded] = useState(false);
  const PREVIEW_LENGTH = 100;
  const text = props.value == null ? "" : String(props.value);

  if (!text || text.length <= PREVIEW_LENGTH) {
    return <span>{text}</span>;
  }

  return (
    <div style={{ whiteSpace: "normal", lineHeight: "1.4", padding: "4px 0" }}>
      <span>{expanded ? text : `${text.slice(0, PREVIEW_LENGTH)}…`}</span>
      <button
        onClick={(e) => {
          e.stopPropagation();
          setExpanded((prev) => !prev);
        }}
        style={{
          marginLeft: 6,
          padding: "1px 6px",
          fontSize: "11px",
          cursor: "pointer",
          border: "1px solid #aaa",
          borderRadius: 3,
          background: "#f5f5f5",
          color: "#333",
          whiteSpace: "nowrap",
        }}
      >
        {expanded ? "Less" : "More"}
      </button>
    </div>
  );
};

const TwoLineCell = (props: any) => {
  return (
    <div className="two-line-cell" title={props.value}>
      {props.value}
    </div>
  );
};

export default TableComponent;
