import React from 'react';
import "../styles/FileDetails.css";
import "../styles/ThresholdModal.css";
import { threshMap } from '../@types/global';
import { safeGet } from '../common/safeObject';

interface ThresholdsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (thresholds: Array<Array<number>>) => void;
  length: number;
  headers: Array<String>;
  defaultValues: threshMap;
  initialThresholds?: { [key: string]: threshMap };
}

function buildInitialRows(
  headers: Array<String>,
  defaultValues: threshMap,
  initialThresholds?: { [key: string]: threshMap }
): Array<Array<number>> {
  return headers.map((header) => {
    const existing = safeGet(initialThresholds, String(header));
    if (
      existing &&
      Number.isFinite(existing.pos) &&
      Number.isFinite(existing.neg)
    ) {
      return [existing.pos, existing.neg];
    }
    return [defaultValues.pos, defaultValues.neg];
  });
}

const ThresholdsModal: React.FC<ThresholdsModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  length,
  headers,
  defaultValues,
  initialThresholds,
}) => {
  const [thresholds, setThresholds] = React.useState<Array<Array<number>>>(() =>
    headers.length > 0
      ? buildInitialRows(headers, defaultValues, initialThresholds)
      : Array.from({ length }, () => [defaultValues.pos, defaultValues.neg])
  );
  const [validationError, setValidationError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setThresholds(buildInitialRows(headers, defaultValues, initialThresholds));
    setValidationError(null);
  }, [isOpen, headers, defaultValues.pos, defaultValues.neg, initialThresholds]);

  const modalStyle: React.CSSProperties = {
    display: isOpen ? 'block' : 'none',
    position: 'fixed',
    top: '50%',
    left: '50%',
    transform: 'translate(-50%, -50%)',
    backgroundColor: '#fff',
    height: '80%',
    width: '40%',
    minWidth: 'min(560px, 90vw)',
    padding: '20px', // Increase padding for a larger modal
    borderRadius: '8px', // Add rounded corners if desired
    boxShadow: '0 0 10px rgba(0, 0, 0, 0.3)', // Add a subtle shadow
    zIndex: 1000,
  };

  const handleInputChange = (rowIndex: number, colIndex: number, value: string) => {
    setValidationError(null);
    const parsed = value.trim() === "" ? NaN : Number(value);
    setThresholds((prev) =>
      prev.map((row, idx) =>
        idx === rowIndex
          ? colIndex === 0
            ? [parsed, row[1]]
            : [row[0], parsed]
          : row
      )
    );
  };

  const handleConfirm = () => {
    const activeRows = thresholds.slice(0, headers.length);
    for (let i = 0; i < activeRows.length; i++) {
      const [pos, neg] = activeRows[i];
      if (
        !Number.isFinite(pos) ||
        !Number.isFinite(neg) ||
        pos < 0 ||
        neg > 0 ||
        neg > pos
      ) {
        setValidationError(
          `Invalid thresholds for ${headers[i]}: must be finite and satisfy negative <= 0 <= positive.`
        );
        return;
      }
    }
    onConfirm(activeRows);
  };
  
  const renderInputFields = () => {
    return thresholds.slice(0, headers.length).map((row, rowIndex) => (
      <div key={String(headers[rowIndex]) + "-" + rowIndex} className="vectorWrapper">

        <label className="vectorHeader">Thresholds for {headers[rowIndex]}</label>

        <div className="ThresholdsWrapper">
          <div className="Threshfield">
          <label htmlFor={"positiveThreshold".concat(String(headers[rowIndex]))}>Positive Threshold:</label>
            <input
              id={"positiveThreshold".concat(String(headers[rowIndex]))}
              type="number"
              step="any"
              className="text-input"
              min={0}
              value={Number.isFinite(row[0]) ? row[0] : ""}
              onChange={(e) => handleInputChange(rowIndex, 0, e.target.value)}

            />
          </div>

          <div className="Threshfield">
            <label htmlFor={"negativeThreshold".concat(String(headers[rowIndex]))}>Negative Threshold:</label>
            <input
              id={"negativeThreshold".concat(String(headers[rowIndex]))}
              type="number"
              step="any"
              className="text-input"
              max={0}
              value={Number.isFinite(row[1]) ? row[1] : ""}
              onChange={(e) => handleInputChange(rowIndex, 1, e.target.value)}
            />
          </div>
        </div>
      </div>
    ));
  };
  
  return (
    <div style={modalStyle}>
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%', minHeight: 0 }}>
        <div className="formWrapper">
          {renderInputFields()}
        </div>

        {validationError && <p className="detail-error" style={{ flexShrink: 0, marginTop: '8px' }}>{validationError}</p>}

        {/* Buttons at the bottom */}
          <div style={{ marginTop: '12px', display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: '8px', justifyContent: 'center', alignItems: 'center', flexShrink: 0 }}>
              <button type="button" className="btn btn--outline btn--wide" onClick={onClose}>CANCEL</button>
              <button type="button" className="btn btn--primary btn--wide" onClick={handleConfirm}>CONFIRM</button>
          </div>
      </div>
    </div>
  );
};

export default ThresholdsModal;