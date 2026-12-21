import { FC, useEffect, useState } from "react";
import { IGraphBarProps } from "../@types/props";
import "../styles/GraphBar.css";
import "../styles/FileDetails.css";
import { threshMap } from "../@types/global";

const GraphBar: FC<IGraphBarProps> = ({
  openTable,
  setOpenTable,
  nodesNum,
  linksNum,
  missingNodes,
  alternativeNames,
  thresholds,
  setThresholds,
  selectedVectors,
  editingVector,
  onChangeEditingVector,
  unanimousLayout,
  onToggleUnanimousLayout,
}) => {
  const [tempThreashold, setTempThresholds] = useState<threshMap>({
    pos: thresholds.pos,
    neg: thresholds.neg,
  });

  useEffect(() => {
    setTempThresholds({ pos: thresholds.pos, neg: thresholds.neg });
  }, [thresholds.pos, thresholds.neg]);

  const setPos = (posValue: number) => {
    setTempThresholds((curr: threshMap) => {
      return { ...curr, pos: posValue };
    });
  };

  const setNeg = (negValue: number) => {
    setTempThresholds((curr: threshMap) => {
      return { ...curr, neg: negValue };
    });
  };

  const btnSubmitThresholds = () => {
    if (
      !Number.isFinite(tempThreashold.pos) ||
      !Number.isFinite(tempThreashold.neg) ||
      tempThreashold.pos < 0 ||
      tempThreashold.neg > 0
    ) {
      alert("Thresholds must satisfy negative <= 0 <= positive.");
      return;
    }
    if (tempThreashold.pos !== thresholds.pos || tempThreashold.neg !== thresholds.neg) {
      setThresholds(tempThreashold);
    } else {
      alert("no changes detected");
    }
  };

  return (
    <div className="graphbar-container">
      <div className="btns-row">
        <div className="btns-container" style={{ alignItems: "center", gap: "6px" }}>
          <button
            className="btn btn--outline btn--wide"
            onClick={() => setOpenTable(!openTable)}
          >
            {openTable ? "Show as graph" : "Show as Table"}
          </button>
          {onToggleUnanimousLayout && (
            <button
              type="button"
              className={`btn btn--small ${unanimousLayout ? "btn--primary" : "btn--outline"}`}
              style={{ width: "auto", padding: "0 10px", whiteSpace: "nowrap" }}
              onClick={onToggleUnanimousLayout}
            >
              Unanimous Layout: {unanimousLayout ? "ON" : "OFF"}
            </button>
          )}
        </div>
        <div className="graph-info">
          Nodes: {nodesNum}, Links: {linksNum}
          <CollapseSection label="Missing Nodes">
            {missingNodes.map((node) => (
              <div key={node.orgName}>
                {node.vectors?.length
                  ? `${node.orgName} (${node.vectors.join(", ")})`
                  : `${node.orgName}(${Number.isFinite(node.value) ? node.value.toFixed(3) : "N/A"})`}
              </div>
            ))}
          </CollapseSection>
          <CollapseSection label="Nodes Worth Reviewing">
            {alternativeNames.map(([orgName, stringName]) => (
              <div key={orgName}>
                {`${orgName}(${stringName})`}
              </div>
            ))}
          </CollapseSection>
        </div>
        <div className="threashold-row">
          {selectedVectors && selectedVectors.length > 1 && onChangeEditingVector && (
            <select
              aria-label="Vector threshold target"
              value={editingVector ?? selectedVectors[0]}
              onChange={(e) => onChangeEditingVector(e.target.value)}
              className="text-input"
              style={{ width: "auto", height: "38px", marginTop: 0, marginRight: "6px" }}
            >
              {selectedVectors.map((vec) => (
                <option key={vec} value={vec}>
                  {vec}
                </option>
              ))}
            </select>
          )}
          <label className="thresholdTitle" htmlFor="positiveThreshold">P. Threshold: </label>
          <input
            id="positiveThreshold"
            type="number"
            step="any"
            className="text-input"
            min={0}
            value={tempThreashold.pos}
            required
            onChange={(e) => setPos(Number(e.target.value))}
          />
          <label className="thresholdTitle" htmlFor="negativeThreshold">N. Threshold: </label>

          <input
            id="negativeThreshold"
            type="number"
            step="any"
            className="text-input"
            max={0}
            value={tempThreashold.neg}
            required
            onChange={(e) => setNeg(Number(e.target.value))}
          />
          <button
            className="btn btn--gray btn--small"
            onClick={btnSubmitThresholds}
          >
            Submit
          </button>
        </div>
      </div>
    </div>
  );
};

type CollapseSectionProps = {
  label: string;
  children: React.ReactNode;
};

function CollapseSection({ label, children }: CollapseSectionProps) {
  const [open, setOpen] = useState(false);

  return (
    <div style={{ position: "relative", marginLeft: "2px" }}>
      <button
        onClick={() => setOpen(!open)}
        style={{
          background: "transparent",
          border: "none",
          cursor: "pointer",
          fontWeight: "bold",
          display: "flex",
          alignItems: "center",
          gap: 6,
        }}
      >
        {open ? "▼" : "▶"} {label}
      </button>

      {open && (
        <div
          style={{
            position: "absolute",
            top: "100%",
            left: 0,
            width: "fit-content",
            maxHeight: "calc(100vh - 100px)",
            overflowY: "scroll",
            background: "#fff",
            border: "1px solid #ccc",
            borderRadius: 6,
            padding: 10,
            marginTop: 4,
            zIndex: 1000,
            boxShadow: "0 4px 12px rgba(0,0,0,0.15)",
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

export default GraphBar;
