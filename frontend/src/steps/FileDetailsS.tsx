import { FC, useState, useEffect } from "react";
import { useForm } from "react-hook-form";
import { IStepProps } from "../@types/props";
import { useStateMachine } from "little-state-machine";
import {
  updateFileDetails,
  updateIsLoading,
  updateThresholds,
  updateShowError,
  updateTooManyModal,
} from "../common/UpdateActions";
import { OptionType } from "../@types/json";
import WindowedSelect from "react-windowed-select";
import ClipLoader from "react-spinners/ClipLoader";
import { organism } from "../assets/OrganismFile";
import "../styles/FileDetails.css";
import { get, setMany } from "idb-keyval";
import ThresholdsModal from "../components/thresholdModal";
import {
  NormalizationMethod,
  NormalizationParams,
  threshMap,
} from "../@types/global";
import { defaultThresholds, MAX_LINES_PER_FILE } from "../Constants";
import { deduplicateByIdColumn } from "../common/ingestion";
import { isSafeKey, safeGet, safeSet } from "../common/safeObject";
import { isG0Header, tail_proteins } from "../common/elbowThreshold";
import {
  computeNormalizationParamsFromColumn,
  getDefaultThresholdsForMethod,
  normalizeScalar,
  parseNumericCell,
} from "../common/normalization";

type formValues = {
  idHeader: string;
  scoreThreshold: number;
  positiveThreshold: number;
  negativeThreshold: number;
  organism: string;
  thresholds: {};
};

function defaultSelectedFromPrefix(
  headers: string[],
  idHeader: string,
  prefix: string
): string[] {
  const candidates = headers.filter((h) => h !== idHeader);
  if (prefix && prefix.trim() !== "") {
    const matched = candidates.filter((h) => h.startsWith(prefix));
    if (matched.length > 0) return matched;
  }
  return candidates;
}

const FileDetailsStep: FC<IStepProps> = ({ step, goNextStep }) => {
  const { state, actions } = useStateMachine({
    updateFileDetails,
    updateIsLoading,
    updateThresholds,
    updateShowError,
    updateTooManyModal,
  });

  const initialIdHeader = state.headers.includes(state.idHeader)
    ? state.idHeader
    : state.headers[0] ?? "";

  const [selectedOption, setSelectedOption] = useState<OptionType>({
    ...state.organism,
  });
  const [threholdsNotInUse, setThreholdsNotInUse] = useState<boolean>(
    Object.keys(state.thresholds).length !== 0
  );
  const [isModalOpen, setIsModalOpen] = useState(false);

  const [prefixFilter, setPrefixFilter] = useState<string>(
    state.vectorsPrefix ?? ""
  );
  const [selectedVectors, setSelectedVectors] = useState<string[]>(() =>
    state.vectorsHeaders.length > 0
      ? state.vectorsHeaders.filter(
          (h) => state.headers.includes(h) && h !== initialIdHeader
        )
      : defaultSelectedFromPrefix(
          state.headers,
          initialIdHeader,
          state.vectorsPrefix
        )
  );
  const [vectorNorms, setVectorNorms] = useState<{
    [vector: string]: NormalizationMethod;
  }>(() => {
    const init: { [vector: string]: NormalizationMethod } = Object.create(null);
    for (const h of state.headers) {
      if (isSafeKey(h)) {
        safeSet(init, h, safeGet(state.normalization, h) ?? "none");
      }
    }
    return init;
  });
  const [globalNorm, setGlobalNorm] = useState<NormalizationMethod>("none");
  const [vectorError, setVectorError] = useState<string | null>(null);
  const [thresholdError, setThresholdError] = useState<string | null>(null);
  const [isComputingAutoThreshold, setIsComputingAutoThreshold] =
    useState<boolean>(false);
  const [autoElbowCount, setAutoElbowCount] = useState<number | null>(null);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<formValues>({
    defaultValues: {
      idHeader: initialIdHeader,
      scoreThreshold: state.scoreThreshold,
      positiveThreshold: defaultThresholds.pos,
      negativeThreshold: defaultThresholds.neg,
    },
  });

  const watchedIdHeader = watch("idHeader") || initialIdHeader;

  useEffect(() => {
    if (state.headers.length > 0 && !state.headers.includes(watchedIdHeader)) {
      setValue("idHeader", state.headers[0]);
    }
  }, [state.headers, watchedIdHeader, setValue]);

  useEffect(() => {
    setSelectedVectors((prev) => prev.filter((h) => h !== watchedIdHeader));
  }, [watchedIdHeader]);

  const availableVectors = state.headers.filter(
    (h) => h !== watchedIdHeader && isSafeKey(h)
  );

  const openModal = () => {
    if (selectedVectors.length === 0) {
      setVectorError("Please select at least one vector column.");
      return;
    }
    setIsModalOpen(true);
  };

  const closeModal = () => {
    setIsModalOpen(false);
  };

  const collectThresholds = async (thresholds: Array<Array<number>>) => {
    const resultObject: { [key: string]: threshMap } = Object.create(null);
    selectedVectors.forEach((header, index) => {
      if (!isSafeKey(header)) return;
      const pair = thresholds[index] ?? [
        Number(watch("positiveThreshold")),
        Number(watch("negativeThreshold")),
      ];
      safeSet(resultObject, header, { pos: pair[0], neg: pair[1] });
    });
    actions.updateThresholds({ thresholds: resultObject });
    closeModal();
    setThreholdsNotInUse(true);
    return resultObject;
  };

  const handleAutoElbowThresholds = async () => {
    setVectorError(null);
    setThresholdError(null);
    if (selectedVectors.length === 0) {
      setVectorError("Please select at least one vector column.");
      return;
    }

    setIsComputingAutoThreshold(true);
    try {
      const rawProteins = (await get("json")) as any[][] | undefined;
      const headers = state.headers;
      const chosenIdHeader = watch("idHeader") || initialIdHeader;
      const idIndex = headers.indexOf(chosenIdHeader);
      const validRows =
        Array.isArray(rawProteins) && idIndex !== -1
          ? deduplicateByIdColumn(rawProteins, idIndex).validRows
          : null;

      const nextThresholds: { [key: string]: threshMap } = Object.create(null);
      let computedCount = 0;

      for (const header of selectedVectors) {
        if (!isSafeKey(header)) continue;
        const colIdx = headers.indexOf(header);
        if (validRows && colIdx !== -1) {
          const method: NormalizationMethod =
            safeGet(vectorNorms, header) ?? "none";
          const params = computeNormalizationParamsFromColumn(
            validRows,
            colIdx,
            method
          );
          const normValues = new Float64Array(validRows.length);
          for (let i = 0; i < validRows.length; i++) {
            normValues[i] = normalizeScalar(
              parseNumericCell(validRows[i]?.[colIdx]),
              params
            );
          }
          const { thresholds } = tail_proteins(
            normValues,
            isG0Header(header)
          );
          safeSet(nextThresholds, header, thresholds);
          computedCount++;
          continue;
        }

        const cachedColumn = await get(header + "_data");
        if (
          Array.isArray(cachedColumn) ||
          (ArrayBuffer.isView(cachedColumn) && "length" in cachedColumn)
        ) {
          const { thresholds } = tail_proteins(
            cachedColumn as ArrayLike<number>,
            isG0Header(header)
          );
          safeSet(nextThresholds, header, thresholds);
          computedCount++;
        }
      }

      if (computedCount === 0) {
        setThresholdError(
          "Unable to compute auto-elbow thresholds: uploaded vector data is unavailable."
        );
        return;
      }

      actions.updateThresholds({ thresholds: nextThresholds });
      setThreholdsNotInUse(true);
      setAutoElbowCount(computedCount);
    } catch (err) {
      setThresholdError(
        err instanceof Error
          ? err.message
          : "Failed to compute auto-elbow thresholds."
      );
    } finally {
      setIsComputingAutoThreshold(false);
    }
  };

  const toggleVector = (header: string) => {
    setVectorError(null);
    setSelectedVectors((prev) =>
      prev.includes(header)
        ? prev.filter((item) => item !== header)
        : [...prev, header]
    );
  };

  const applyPrefixFilter = () => {
    setVectorError(null);
    const trimmed = prefixFilter.trim();
    const next = trimmed
      ? availableVectors.filter((h) => h.startsWith(trimmed))
      : [...availableVectors];
    setSelectedVectors(next);
  };

  const selectAllVectors = () => {
    setVectorError(null);
    setSelectedVectors([...availableVectors]);
  };

  const clearSelectedVectors = () => {
    setSelectedVectors([]);
  };

  const handleGlobalNormChange = (method: NormalizationMethod) => {
    setGlobalNorm(method);
    setVectorNorms((prev) => {
      const next: { [vector: string]: NormalizationMethod } = Object.create(null);
      for (const k of Object.keys(prev)) {
        if (isSafeKey(k)) {
          safeSet(next, k, prev[k]);
        }
      }
      for (const h of selectedVectors) {
        if (isSafeKey(h)) {
          safeSet(next, h, method);
        }
      }
      return next;
    });
    if (!threholdsNotInUse) {
      const defaults = getDefaultThresholdsForMethod(method);
      setValue("positiveThreshold", defaults.pos);
      setValue("negativeThreshold", defaults.neg);
    }
  };

  const onSubmit = async (data: formValues) => {
    setVectorError(null);
    setThresholdError(null);

    if (selectedVectors.length === 0) {
      setVectorError("Please select at least one vector column.");
      return;
    }

    const scoreThresh = Number(data.scoreThreshold);
    if (!Number.isFinite(scoreThresh) || scoreThresh < 0 || scoreThresh > 1) {
      setThresholdError(
        "STRING score threshold must be a finite number between 0 and 1."
      );
      return;
    }

    const posThresh = Number(data.positiveThreshold);
    const negThresh = Number(data.negativeThreshold);
    if (
      !Number.isFinite(posThresh) ||
      !Number.isFinite(negThresh) ||
      posThresh < 0 ||
      negThresh > 0 ||
      negThresh > posThresh
    ) {
      setThresholdError(
        "Thresholds must be finite and satisfy negative <= 0 <= positive."
      );
      return;
    }

    if (threholdsNotInUse) {
      for (const header of selectedVectors) {
        const manual = safeGet(state.thresholds, header);
        if (manual) {
          if (
            !Number.isFinite(manual.pos) ||
            !Number.isFinite(manual.neg) ||
            manual.pos < 0 ||
            manual.neg > 0 ||
            manual.neg > manual.pos
          ) {
            setThresholdError(
              `Manual thresholds for '${header}' must be finite and satisfy negative <= 0 <= positive.`
            );
            return;
          }
        }
      }
    }

    try {
      actions.updateIsLoading({ isLoading: true });
      const rawProteins = (await get("json")) as any[][];
      const headers = state.headers;
      const chosenIdHeader = data.idHeader || initialIdHeader;
      const idIndex = headers.indexOf(chosenIdHeader);

      if (idIndex === -1 || !Array.isArray(rawProteins)) {
        throw new Error("Invalid ID header or missing uploaded rows.");
      }

      // Validate and deduplicate rows by the selected ID column before expansion
      const { validRows } = deduplicateByIdColumn(rawProteins, idIndex);

      // Expand aliases after pre-expansion normalization stats are collected
      const proteins = normalizeProteins(validRows, idIndex);

      const proteinsNames: string[] = new Array(proteins.length);
      for (let i = 0; i < proteins.length; i++) {
        proteinsNames[i] = String(proteins[i][idIndex]);
      }

      const normParamsMap: { [vector: string]: NormalizationParams } =
        Object.create(null);
      const selectedNormsMap: { [vector: string]: NormalizationMethod } =
        Object.create(null);
      const zeroVarianceVectors: string[] = [];
      const vectorsToStore: [IDBValidKey, Float64Array][] = [];

      for (let vi = 0; vi < selectedVectors.length; vi++) {
        const header = selectedVectors[vi];
        if (!isSafeKey(header)) continue;
        const h = headers.indexOf(header);
        if (h === -1) continue;

        const method: NormalizationMethod =
          safeGet(vectorNorms, header) ?? "none";
        const params = computeNormalizationParamsFromColumn(
          validRows,
          h,
          method
        );
        safeSet(normParamsMap, header, params);
        safeSet(selectedNormsMap, header, method);
        if (params.zeroVariance) {
          zeroVarianceVectors.push(header);
        }

        const expandedNorm = new Float64Array(proteins.length);
        for (let i = 0; i < proteins.length; i++) {
          expandedNorm[i] = normalizeScalar(
            parseNumericCell(proteins[i][h]),
            params
          );
        }
        vectorsToStore.push([header + "_data", expandedNorm]);
      }

      await setMany([["proteinsNames", proteinsNames], ...vectorsToStore]);

      const thresholds: { [key: string]: threshMap } = Object.create(null);
      for (const header of selectedVectors) {
        if (!isSafeKey(header)) continue;
        const manual = threholdsNotInUse
          ? safeGet(state.thresholds, header)
          : undefined;
        if (manual) {
          safeSet(thresholds, header, { ...manual });
        } else {
          safeSet(thresholds, header, { pos: posThresh, neg: negThresh });
        }
      }

      const suggestionsInvalidated =
        chosenIdHeader !== state.idHeader ||
        String(selectedOption.value) !== String(state.organism?.value);

      actions.updateFileDetails({
        idHeader: chosenIdHeader,
        scoreThreshold: scoreThresh,
        organism: selectedOption,
        vectorsHeaders: selectedVectors,
        thresholds,
        normalization: selectedNormsMap,
        normalizationParams: normParamsMap,
        zeroVarianceVectors,
        isSetSuggestions: suggestionsInvalidated ? false : state.isSetSuggestions,
        isSetNamesMap: suggestionsInvalidated ? false : state.isSetNamesMap,
      });

      const nextTooMany: { [key: string]: number } = Object.create(null);
      for (const header of selectedVectors) {
        if (isSafeKey(header)) {
          safeSet(nextTooMany, header, 0);
        }
      }
      actions.updateTooManyModal({
        tooManyModal: nextTooMany,
      });

      actions.updateIsLoading({ isLoading: false });
      goNextStep();
    } catch (err) {
      actions.updateIsLoading({ isLoading: false });
      actions.updateShowError({ showError: true });
      console.error("Upload processing failed", err);
    }
  };

  function normalizeProteins(proteins_raw: any[], nameIndex: number): any[] {
    const normalized: any[] = [];

    for (let i = 0; i < proteins_raw.length; i++) {
      const remaining = MAX_LINES_PER_FILE - normalized.length;
      if (remaining <= 0) {
        throw new Error(
          `Expanded protein rows exceed the maximum limit of ${MAX_LINES_PER_FILE}.`
        );
      }
      const expanded = expandProteinRow(proteins_raw[i], nameIndex, remaining);
      for (let j = 0; j < expanded.length; j++) {
        normalized.push(expanded[j]);
      }
    }

    return normalized;
  }

  function expandProteinRow(
    row: any[],
    nameIndex: number,
    maxAliases: number
  ): any[][] {
    const nameCell = row[nameIndex];
    if (typeof nameCell !== "string") return [row];

    let aliasCount = 1;
    for (let k = 0; k < nameCell.length; k++) {
      const code = nameCell.charCodeAt(k);
      if (code === 59 || code === 44) {
        aliasCount++;
        if (aliasCount > maxAliases) {
          throw new Error(
            `Expanded protein rows exceed the maximum limit of ${MAX_LINES_PER_FILE}.`
          );
        }
      }
    }

    // Split aliases (; or ,)
    const aliases = nameCell.split(/[;,]/);
    if (aliases.length === 1) return [row];

    // Detect modification suffix from the first alias
    let base = aliases[0];
    let mod = "";

    const underscoreIndex = base.indexOf("_");
    if (underscoreIndex !== -1) {
      mod = base.slice(underscoreIndex);
      base = base.slice(0, underscoreIndex);
    }

    // Generate new rows
    const result: any[][] = new Array(aliases.length);

    for (let i = 0; i < aliases.length; i++) {
      const alias = aliases[i].trim();
      const aliasBase = alias.split("_")[0];
      const finalName = mod ? aliasBase + mod : aliasBase;

      const newRow = row.slice(); // shallow copy, fast
      newRow[nameIndex] = finalName;
      result[i] = newRow;
    }

    return result;
  }

  return (
    <form
      id={"form" + step}
      className="file-details-form"
      onSubmit={handleSubmit(onSubmit)}
    >
      <div className="field">
        <label htmlFor="idHeader">
          Identifier column (which represents protein/gene names):
        </label>

        <select
          id="idHeader"
          className="text-input"
          defaultValue={initialIdHeader}
          {...register("idHeader", {
            validate: {
              header: (v) => state.headers.includes(v),
            },
          })}
        >
          {state.headers.map((header) => (
            <option key={header} value={header}>
              {header}
            </option>
          ))}
        </select>

        {errors.idHeader && errors.idHeader.type === "header" && (
          <p className="detail-error">Header don't exist in file!</p>
        )}
      </div>

      <div className="field" style={{ height: "auto" }}>
        <label htmlFor="prefixFilter">
          Vector columns &amp; normalization (optional prefix filter):
        </label>

        <div
          style={{
            display: "flex",
            gap: "8px",
            alignItems: "center",
            marginTop: "4px",
            flexWrap: "wrap",
          }}
        >
          <input
            id="prefixFilter"
            type="text"
            value={prefixFilter}
            onChange={(e) => setPrefixFilter(e.target.value)}
            placeholder="Optional prefix (e.g. G)"
            className="text-input"
            style={{ flex: 1, minWidth: "140px", height: "38px" }}
          />
          <button
            type="button"
            className="btn btn--outline btn--small"
            style={{ width: "auto", padding: "0 10px", margin: 0, height: "38px" }}
            onClick={applyPrefixFilter}
          >
            Apply Prefix
          </button>
          <button
            type="button"
            className="btn btn--outline btn--small"
            style={{ width: "auto", padding: "0 10px", margin: 0, height: "38px" }}
            onClick={selectAllVectors}
          >
            Select All
          </button>
          <button
            type="button"
            className="btn btn--outline btn--small"
            style={{ width: "auto", padding: "0 10px", margin: 0, height: "38px" }}
            onClick={clearSelectedVectors}
          >
            Clear
          </button>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            marginTop: "6px",
          }}
        >
          <label htmlFor="globalNormSelect" style={{ margin: 0 }}>
            Set Normalization for Selected:
          </label>
          <select
            id="globalNormSelect"
            value={globalNorm}
            onChange={(e) =>
              handleGlobalNormChange(e.target.value as NormalizationMethod)
            }
            className="text-input"
            style={{ width: "auto", height: "34px", marginTop: 0 }}
          >
            <option value="none">None (raw)</option>
            <option value="minmax">Signed Min-Max ([-1, 1])</option>
            <option value="zscore">Z-Score</option>
          </select>
        </div>

        <div
          style={{
            maxHeight: "140px",
            overflowY: "auto",
            border: "1px solid #cbd5e1",
            borderRadius: "5px",
            padding: "6px 10px",
            marginTop: "6px",
            background: "#fff",
          }}
        >
          {availableVectors.map((header) => {
            const isChecked = selectedVectors.includes(header);
            return (
              <div
                key={header}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "3px 0",
                }}
              >
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    textTransform: "none",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => toggleVector(header)}
                  />
                  <span>{header}</span>
                </label>
                <select
                  aria-label={`Normalization for ${header}`}
                  value={safeGet(vectorNorms, header) ?? "none"}
                  onChange={(e) => {
                    const nextMethod = e.target.value as NormalizationMethod;
                    setVectorNorms((prev) => {
                      const next: { [vector: string]: NormalizationMethod } =
                        Object.create(null);
                      for (const k of Object.keys(prev)) {
                        if (isSafeKey(k)) {
                          safeSet(next, k, prev[k]);
                        }
                      }
                      safeSet(next, header, nextMethod);
                      return next;
                    });
                  }}
                  style={{ padding: "2px 6px", borderRadius: "4px" }}
                >
                  <option value="none">None</option>
                  <option value="minmax">Min-Max</option>
                  <option value="zscore">Z-Score</option>
                </select>
              </div>
            );
          })}
        </div>

        {vectorError && <p className="detail-error">{vectorError}</p>}
      </div>

      {/* can't validate here */}
      <div className="field">
        <label htmlFor="scoreThreshold">
          INTERACTION “STRING“ SCORE THRESHOLD:
        </label>

        <input
          id="scoreThreshold"
          type="number"
          step="any"
          className="text-input"
          min={0}
          max={1}
          defaultValue={state.scoreThreshold}
          required
          {...register("scoreThreshold")}
        />
      </div>

      <div className="thresholds-container">
        <div className="row-fields">
          <div className="field">
            <label htmlFor="positiveThreshold">Positive Threshold:</label>

            <input
              id="positiveThreshold"
              type="number"
              step="any"
              className="text-input"
              min={0}
              defaultValue={defaultThresholds.pos}
              required
              {...register("positiveThreshold", {
                onChange: () => {
                  setThreholdsNotInUse(false);
                  setAutoElbowCount(null);
                  actions.updateThresholds({ thresholds: {} });
                },
              })}
            />

            {errors.positiveThreshold &&
              errors.positiveThreshold.type === "json" && (
                <p className="detail-error">Minimum one positive node</p>
              )}
          </div>

          <div className="field">
            <label htmlFor="negativeThreshold">Negative Threshold:</label>

            <input
              id="negativeThreshold"
              type="number"
              step="any"
              className="text-input"
              max={0}
              defaultValue={defaultThresholds.neg}
              required
              {...register("negativeThreshold", {
                onChange: () => {
                  setThreholdsNotInUse(false);
                  setAutoElbowCount(null);
                  actions.updateThresholds({ thresholds: {} });
                },
              })}
            />

            {errors.negativeThreshold &&
              errors.negativeThreshold.type === "json" && (
                <p className="detail-error">Minimum one negative node</p>
              )}
          </div>

          <div className="button-container">
            <button
              type="button"
              className="btn btn--outline btn--medium"
              disabled={isComputingAutoThreshold}
              onClick={() => handleAutoElbowThresholds()}
            >
              {isComputingAutoThreshold
                ? "Computing..."
                : "Auto-Threshold (Elbow)"}
            </button>
            <button
              type="button"
              className="btn btn--primary btn--medium"
              onClick={() => openModal()}
            >
              Manual Thresholds
            </button>
          </div>
        </div>
        {thresholdError && <p className="detail-error">{thresholdError}</p>}
        {threholdsNotInUse && (
          <div className="Notice" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px" }}>
            <p style={{ margin: 0 }}>
              {autoElbowCount !== null
                ? `Auto-Threshold (Elbow) computed for ${autoElbowCount} vector(s).`
                : "* Per-vector thresholds are active (Auto-Elbow / Manual)"}
            </p>
            <button
              type="button"
              className="btn btn--outline review-thresholds-btn"
              onClick={() => openModal()}
            >
              Review / Bulk Edit Thresholds
            </button>
          </div>
        )}
      </div>

      {/* no need to validate here */}
      <div className="field">
        <label htmlFor="organism-select">Organism:</label>
        {state.isLoading ? (
          <ClipLoader size={40} color="#217BF4" />
        ) : (
          <WindowedSelect
            className="select"
            value={selectedOption}
            onChange={(option) => {
              setSelectedOption(option as OptionType);
            }}
            windowThreshold={20}
            maxMenuHeight={140}
            options={organism.organisms}
            styles={{
              option: (base) => ({
                ...base,
                fontSize: "15px",
              }),
              control: (base) => ({
                ...base,
                fontSize: "15px",
                hight: "50px",
              }),
            }}
            id="organism-select"
          />
        )}
      </div>

      {isModalOpen && (
        <ThresholdsModal
          isOpen={isModalOpen}
          onClose={closeModal}
          onConfirm={collectThresholds}
          length={selectedVectors.length}
          headers={selectedVectors}
          defaultValues={{
            pos: Number(watch("positiveThreshold")),
            neg: Number(watch("negativeThreshold")),
          }}
          initialThresholds={state.thresholds}
        />
      )}
    </form>
  );
};
export default FileDetailsStep;
