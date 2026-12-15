import { FC } from "react";
import { IVectorsButtonsProp } from "../@types/props";
import "../styles/Button.css";
import "../styles/VectorsButtons.css";

const VectorsButtons: FC<IVectorsButtonsProp> = ({
  vectorsValues,
  selectedVectors,
  superposeMode,
  onToggleVector,
  onToggleSuperposeMode,
  onSelectAll,
}) => {
  const getClassName = (value: string) => {
    let className = "btn btn--gray btn--small";
    if (selectedVectors.includes(value)) {
      className += " active-btn";
    }
    return className;
  };

  return (
    <div className="scroll-row-buttons">
      <button
        type="button"
        className={`btn btn--small ${superposeMode ? "btn--primary active-btn" : "btn--outline"}`}
        style={{ width: "auto", padding: "0 12px" }}
        onClick={onToggleSuperposeMode}
      >
        Superpose
      </button>
      {superposeMode && onSelectAll && (
        <button
          type="button"
          className="btn btn--outline btn--small"
          style={{ width: "auto", padding: "0 10px" }}
          onClick={onSelectAll}
        >
          All
        </button>
      )}
      {vectorsValues.map((value: string) => {
        const orderIndex = selectedVectors.indexOf(value);
        return (
          <button
            key={value}
            className={getClassName(value)}
            type="button"
            style={{ width: "auto", padding: "0 10px", gap: "4px" }}
            onClick={() => onToggleVector(value)}
          >
            <span>{value}</span>
            {superposeMode && orderIndex !== -1 && (
              <span
                style={{
                  fontSize: "10px",
                  background: "#1d4ed8",
                  color: "#fff",
                  borderRadius: "999px",
                  padding: "1px 5px",
                }}
              >
                {orderIndex + 1}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};

export default VectorsButtons;
