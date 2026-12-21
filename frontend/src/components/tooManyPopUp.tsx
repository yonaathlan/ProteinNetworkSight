import { useEffect, useState } from "react";
import { useStateMachine } from "little-state-machine";
import { threshMap } from "../@types/global";
import "../styles/FileDetails.css";
import "../styles/TooManyModal.css";
import { updateThresholds, updateTooManyModal } from "../common/UpdateActions";
import { MAX_NODES_PER_GRAPH } from "../Constants";
import { isSafeKey, safeGet, safeSet } from "../common/safeObject";

const TooManyModal = ({
  clickedVector,
  thresholds,
  specifyVector,
  selectedVectors,
}: {
  clickedVector: string;
  thresholds: threshMap;
  specifyVector: boolean;
  selectedVectors?: string[];
}) => {
  const { state, actions } = useStateMachine({
    updateTooManyModal,
    updateThresholds,
  });

  const initialThresholds = safeGet(state.thresholds, clickedVector) ?? thresholds;
  const [tooManyThresholds, setTooManyThresholds] = useState<threshMap>({
    pos: initialThresholds.pos,
    neg: initialThresholds.neg,
  });
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    const next = safeGet(state.thresholds, clickedVector) ?? thresholds;
    setTooManyThresholds({ pos: next.pos, neg: next.neg });
    setValidationError(null);
  }, [clickedVector, state.thresholds, thresholds]);

  const validateThresholds = (): boolean => {
    if (
      !Number.isFinite(tooManyThresholds.pos) ||
      !Number.isFinite(tooManyThresholds.neg) ||
      tooManyThresholds.pos < 0 ||
      tooManyThresholds.neg > 0 ||
      tooManyThresholds.neg > tooManyThresholds.pos
    ) {
      setValidationError(
        "Thresholds must be finite and satisfy negative <= 0 <= positive."
      );
      return false;
    }
    setValidationError(null);
    return true;
  };

  const applyThresholdUpdates = () => {
    const targets =
      selectedVectors && selectedVectors.length > 0
        ? selectedVectors
        : [clickedVector];
    const nextThresholds: { [key: string]: threshMap } = Object.create(null);
    for (const k of Object.keys(state.thresholds)) {
      if (isSafeKey(k)) {
        safeSet(nextThresholds, k, state.thresholds[k]);
      }
    }
    for (const v of targets) {
      if (isSafeKey(v)) {
        safeSet(nextThresholds, v, { ...tooManyThresholds });
      }
    }
    actions.updateThresholds({ thresholds: nextThresholds });
  };

  const updateModalCount = (val: number) => {
    const nextModal: { [key: string]: number } = Object.create(null);
    for (const k of Object.keys(state.tooManyModal)) {
      if (isSafeKey(k)) {
        safeSet(nextModal, k, state.tooManyModal[k]);
      }
    }
    if (isSafeKey(clickedVector)) {
      safeSet(nextModal, clickedVector, val);
    }
    actions.updateTooManyModal({ tooManyModal: nextModal });
  };

  return (
    <div className="tooManyModal">
      <div className="tooManyModal-content">
        <p>
          {specifyVector
            ? "The graph for " + clickedVector
            : "The requested graph "}
          {" will contain "}
          <b>{safeGet(state.tooManyModal, clickedVector)} nodes</b>. For better
          performance, we recommend adjusting the thresholds to reduce the
          number of nodes.
        </p>
        <p>
          You may still continue, but rendering a large network may affect
          performance.
        </p>
        <br />
        <p>
          Note: This message appears when a graph exceeds {MAX_NODES_PER_GRAPH}{" "}
          nodes. The limit is applied individually to each graph.
        </p>
        <div className="tooManyModal-threshold-row">
          <label className="thresholdTitle" htmlFor="tooManyPositiveThreshold">
            Positive Threshold:{" "}
          </label>
          <input
            id="tooManyPositiveThreshold"
            type="number"
            step="any"
            className="text-input"
            min={0}
            value={Number.isFinite(tooManyThresholds.pos) ? tooManyThresholds.pos : ""}
            required
            onChange={(e) => {
              setValidationError(null);
              setTooManyThresholds({
                ...tooManyThresholds,
                pos: e.target.value.trim() === "" ? NaN : Number(e.target.value),
              });
            }}
          />
          <label className="thresholdTitle" htmlFor="tooManyNegativeThreshold">
            Negative Threshold:{" "}
          </label>

          <input
            id="tooManyNegativeThreshold"
            type="number"
            step="any"
            className="text-input"
            max={0}
            value={Number.isFinite(tooManyThresholds.neg) ? tooManyThresholds.neg : ""}
            required
            onChange={(e) => {
              setValidationError(null);
              setTooManyThresholds({
                ...tooManyThresholds,
                neg: e.target.value.trim() === "" ? NaN : Number(e.target.value),
              });
            }}
          />
        </div>
        {validationError && <p className="detail-error">{validationError}</p>}
        <div
          style={{
            marginTop: "20px",
            display: "flex",
            flexDirection: "row",
            flexWrap: "wrap",
            gap: "8px",
            justifyContent: "center",
            alignItems: "center",
          }}
        >
          <button
            type="button"
            className="btn btn--warning"
            onClick={() => {
              if (!validateThresholds()) return;
              updateModalCount(-1);
              applyThresholdUpdates();
            }}
          >
            CONTINUE ANYWAY
          </button>
          <button
            type="button"
            className="btn btn--outline"
            onClick={() => {
              if (!validateThresholds()) return;
              if (
                thresholds.pos === tooManyThresholds.pos &&
                thresholds.neg === tooManyThresholds.neg
              ) {
                return;
              }
              updateModalCount(0);
              applyThresholdUpdates();
            }}
          >
            UPDATE THRESHOLDS
          </button>
        </div>
      </div>
    </div>
  );
};

export default TooManyModal;
