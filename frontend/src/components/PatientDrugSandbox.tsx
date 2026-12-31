import React, { FC, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ICustomGraphData } from "../@types/graphs";
import {
  CohortBarcodesResponse,
  DrugGroupsResponse,
  DrugSandboxResponse,
  PatientBarcodeInfo,
  PropagationMode,
  SinglePatientBarcodeResponse,
} from "../@types/drugSandbox";
import {
  buildProcessToVectorMap,
  buildSinglePatientBarcodePayload,
  DEFAULT_ERROR_LIMIT,
  fetchDrugGroups,
  parseLMatrixFile,
  resolveCohortBarcodes,
  simulateDrugSandbox,
} from "../common/drugSandbox";
import { hasOwn, isSafeKey, safeGet, safeSet } from "../common/safeObject";

export interface PatientDrugSandboxProps {
  graphData: ICustomGraphData;
  vectorsHeaders?: string[];
  processToVector?: Record<string, string>;
  propagationMode: PropagationMode;
  maxHops: number;
  activeSteadyStateBanner: string | null;
  onApplyPatientBarcode: (
    res: SinglePatientBarcodeResponse,
    processToVector?: Record<string, string>
  ) => void;
  onApplySandboxImpact: (res: DrugSandboxResponse) => void;
}

function dedupeSafeKeys(items: string[] | undefined): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (isSafeKey(item) && item.trim() !== "" && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

const PatientDrugSandbox: FC<PatientDrugSandboxProps> = ({
  graphData,
  vectorsHeaders,
  processToVector,
  propagationMode,
  maxHops,
  activeSteadyStateBanner,
  onApplyPatientBarcode,
  onApplySandboxImpact,
}) => {
  const [errorLimitInput, setErrorLimitInput] = useState<string>(
    String(DEFAULT_ERROR_LIMIT)
  );
  const [cohort, setCohort] = useState<CohortBarcodesResponse | null>(null);
  const [rawProcesses, setRawProcesses] = useState<string[]>([]);
  const [manualProcessMap, setManualProcessMap] = useState<
    Record<string, string>
  >(() => Object.create(null));
  const [mappingExpanded, setMappingExpanded] = useState<boolean>(false);
  const [cohortLoading, setCohortLoading] = useState<boolean>(false);
  const [cohortError, setCohortError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [barcodeFilter, setBarcodeFilter] = useState<string>("ALL");
  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(
    null
  );
  const [selectedPatientRes, setSelectedPatientRes] =
    useState<SinglePatientBarcodeResponse | null>(null);

  const [drugGroupsResult, setDrugGroupsResult] =
    useState<DrugGroupsResponse | null>(null);
  const [drugGroupsLoading, setDrugGroupsLoading] = useState<boolean>(false);
  const [drugGroupsError, setDrugGroupsError] = useState<string | null>(null);

  const [selectedGroupIds, setSelectedGroupIds] = useState<string[]>([]);
  const [sandboxResult, setSandboxResult] =
    useState<DrugSandboxResponse | null>(null);
  const [sandboxLoading, setSandboxLoading] = useState<boolean>(false);
  const [sandboxError, setSandboxError] = useState<string | null>(null);

  const cohortAbortRef = useRef<AbortController | null>(null);
  const cohortSeqRef = useRef<number>(0);
  const rawPatientsRef = useRef<Record<string, Record<string, number>> | null>(
    null
  );
  const patientAbortRef = useRef<AbortController | null>(null);
  const patientSeqRef = useRef<number>(0);
  const groupsAbortRef = useRef<AbortController | null>(null);
  const groupsSeqRef = useRef<number>(0);
  const sandboxAbortRef = useRef<AbortController | null>(null);
  const sandboxSeqRef = useRef<number>(0);

  const parseErrorLimit = useCallback((): number => {
    const num = Number(errorLimitInput.trim());
    if (!Number.isFinite(num) || num <= 0) {
      throw new Error("Error limit must be a positive finite number.");
    }
    return num;
  }, [errorLimitInput]);

  // Clear stale drug groups and sandbox state whenever graphData changes
  useEffect(() => {
    if (groupsAbortRef.current) {
      groupsAbortRef.current.abort();
      groupsAbortRef.current = null;
    }
    groupsSeqRef.current += 1;
    if (sandboxAbortRef.current) {
      sandboxAbortRef.current.abort();
      sandboxAbortRef.current = null;
    }
    sandboxSeqRef.current += 1;

    setDrugGroupsResult(null);
    setDrugGroupsLoading(false);
    setDrugGroupsError(null);
    setSelectedGroupIds([]);
    setSandboxResult(null);
    setSandboxLoading(false);
    setSandboxError(null);
  }, [graphData]);

  useEffect(() => {
    return () => {
      cohortAbortRef.current?.abort();
      patientAbortRef.current?.abort();
      groupsAbortRef.current?.abort();
      sandboxAbortRef.current?.abort();
    };
  }, []);

  const availableVectors = useMemo(
    () => dedupeSafeKeys(vectorsHeaders),
    [vectorsHeaders]
  );

  const cohortProcesses = useMemo(
    () =>
      dedupeSafeKeys(
        rawProcesses.length > 0 ? rawProcesses : (cohort?.processes ?? [])
      ),
    [cohort, rawProcesses]
  );

  const autoProcessToVector = useMemo(
    () =>
      buildProcessToVectorMap(
        cohortProcesses,
        availableVectors,
        processToVector
      ),
    [cohortProcesses, availableVectors, processToVector]
  );

  const computeMappingState = useCallback(
    (overrides: Record<string, string>) => {
      const selected: Record<string, string> = Object.create(null);
      const targetToProcesses = new Map<string, string[]>();

      for (const proc of cohortProcesses) {
        let target = "";
        if (hasOwn(overrides, proc)) {
          const overrideVal = overrides[proc];
          if (
            overrideVal === "" ||
            (isSafeKey(overrideVal) && availableVectors.includes(overrideVal))
          ) {
            target = overrideVal;
          } else {
            target = safeGet(autoProcessToVector, proc) ?? "";
          }
        } else {
          target = safeGet(autoProcessToVector, proc) ?? "";
        }

        safeSet(selected, proc, target);
        if (target !== "") {
          const list = targetToProcesses.get(target);
          if (list) {
            list.push(proc);
          } else {
            targetToProcesses.set(target, [proc]);
          }
        }
      }

      const collisions: Array<{ target: string; processes: string[] }> = [];
      const collidingTargets = new Set<string>();
      targetToProcesses.forEach((procs, target) => {
        if (procs.length > 1) {
          collisions.push({ target, processes: procs });
          collidingTargets.add(target);
        }
      });

      // Fail closed: pass explicit empty strings for colliding or unmapped targets
      // so unmapped selections never fall back to auto-mapping when another process is overridden.
      const safeExplicit: Record<string, string> = Object.create(null);
      for (const proc of cohortProcesses) {
        const target = safeGet(selected, proc) ?? "";
        const safeTarget =
          target !== "" && collidingTargets.has(target) ? "" : target;
        safeSet(safeExplicit, proc, safeTarget);
      }

      const activeMap = buildProcessToVectorMap(
        cohortProcesses,
        availableVectors,
        safeExplicit
      );

      return {
        selected,
        collisions,
        collidingTargets,
        hasCollisions: collisions.length > 0,
        safeExplicit,
        activeMap,
      };
    },
    [cohortProcesses, availableVectors, autoProcessToVector]
  );

  const mappingState = useMemo(
    () => computeMappingState(manualProcessMap),
    [computeMappingState, manualProcessMap]
  );

  const handleCohortFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;

    if (cohortAbortRef.current) {
      cohortAbortRef.current.abort();
    }
    const controller = new AbortController();
    cohortAbortRef.current = controller;
    const seq = ++cohortSeqRef.current;

    setCohortLoading(true);
    setCohortError(null);

    try {
      const parsedErrorLimit = parseErrorLimit();
      const parsed = await parseLMatrixFile(file);
      if (controller.signal.aborted || cohortSeqRef.current !== seq) return;

      const resolvedMap = buildProcessToVectorMap(
        parsed.processes,
        availableVectors,
        processToVector
      );
      const res = await resolveCohortBarcodes<CohortBarcodesResponse>(
        {
          patients: parsed.patients,
          processes: parsed.processes,
          error_limit: parsedErrorLimit,
          ...(Object.keys(resolvedMap).length > 0
            ? { process_to_vector: resolvedMap }
            : {}),
        },
        controller.signal
      );
      if (controller.signal.aborted || cohortSeqRef.current !== seq) return;

      rawPatientsRef.current = parsed.patients;
      setRawProcesses(parsed.processes);
      setManualProcessMap(Object.create(null));
      setMappingExpanded(false);
      setCohort(res);
      setBarcodeFilter("ALL");
      setSearchQuery("");
      setSelectedPatientId(null);
      setSelectedPatientRes(null);
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      if (cohortSeqRef.current !== seq) return;
      setCohortError(
        err instanceof Error ? err.message : "Failed to load patient cohort."
      );
    } finally {
      if (cohortSeqRef.current === seq) {
        setCohortLoading(false);
      }
    }
  };

  const resolveAndApplyPatient = async (
    patient: PatientBarcodeInfo,
    explicitMap: Record<string, string>
  ) => {
    if (patientAbortRef.current) {
      patientAbortRef.current.abort();
    }
    const controller = new AbortController();
    patientAbortRef.current = controller;
    const seq = ++patientSeqRef.current;

    setSelectedPatientId(patient.patientId);
    setCohortError(null);

    try {
      const parsedErrorLimit = parseErrorLimit();
      const rawPatientLambdas =
        rawPatientsRef.current &&
        isSafeKey(patient.patientId) &&
        hasOwn(rawPatientsRef.current, patient.patientId)
          ? rawPatientsRef.current[patient.patientId]
          : undefined;
      const { request, appliedProcessToVector } =
        buildSinglePatientBarcodePayload({
          patientId: patient.patientId,
          patientLambdas: patient.lambdas,
          rawPatientLambdas,
          cohortProcesses,
          vectorsHeaders: availableVectors,
          explicitProcessToVector: explicitMap,
          errorLimit: parsedErrorLimit,
        });
      const res = await resolveCohortBarcodes<SinglePatientBarcodeResponse>(
        request,
        controller.signal
      );
      if (controller.signal.aborted || patientSeqRef.current !== seq) return;

      setSelectedPatientRes(res);
      onApplyPatientBarcode(
        res,
        Object.keys(appliedProcessToVector).length > 0
          ? appliedProcessToVector
          : undefined
      );
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      if (patientSeqRef.current !== seq) return;
      setCohortError(
        err instanceof Error ? err.message : "Failed to resolve patient barcode."
      );
    }
  };

  const handleSelectPatient = async (patient: PatientBarcodeInfo) => {
    if (mappingState.hasCollisions) {
      setCohortError(
        "Resolve duplicate process-to-vector mappings before applying a patient."
      );
      return;
    }
    await resolveAndApplyPatient(patient, mappingState.safeExplicit);
  };

  const applyMappingOverrides = (nextOverrides: Record<string, string>) => {
    setManualProcessMap(nextOverrides);

    const nextState = computeMappingState(nextOverrides);
    if (nextState.hasCollisions) {
      if (patientAbortRef.current) {
        patientAbortRef.current.abort();
        patientAbortRef.current = null;
      }
      patientSeqRef.current += 1;
      return;
    }

    if (selectedPatientId && cohort) {
      const selectedPatient = cohort.patients.find(
        (p) => p.patientId === selectedPatientId
      );
      if (selectedPatient) {
        void resolveAndApplyPatient(selectedPatient, nextState.safeExplicit);
      }
    }
  };

  const handleProcessMappingChange = (proc: string, nextTarget: string) => {
    if (!isSafeKey(proc)) return;
    if (
      nextTarget !== "" &&
      (!isSafeKey(nextTarget) || !availableVectors.includes(nextTarget))
    ) {
      return;
    }

    const nextOverrides: Record<string, string> = Object.create(null);
    for (const k of Object.keys(manualProcessMap)) {
      if (isSafeKey(k)) {
        safeSet(nextOverrides, k, manualProcessMap[k]);
      }
    }
    safeSet(nextOverrides, proc, nextTarget);
    applyMappingOverrides(nextOverrides);
  };

  const handleResetProcessMappings = () => {
    applyMappingOverrides(Object.create(null));
  };

  const filteredPatients = useMemo(() => {
    if (!cohort) return [];
    const query = searchQuery.trim().toLowerCase();
    return cohort.patients.filter((p) => {
      if (barcodeFilter !== "ALL" && p.barcode !== barcodeFilter) {
        return false;
      }
      if (!query) return true;
      return (
        p.patientId.toLowerCase().includes(query) ||
        p.barcode.toLowerCase().includes(query)
      );
    });
  }, [cohort, searchQuery, barcodeFilter]);

  const barcodeOptions = useMemo(() => {
    if (!cohort) return [];
    return cohort.barcodeSummary
      .map((item) => item.barcode)
      .filter((bc) => bc !== "STEADY_STATE");
  }, [cohort]);

  const handleAnalyzeDrugGroups = async () => {
    if (groupsAbortRef.current) {
      groupsAbortRef.current.abort();
    }
    const controller = new AbortController();
    groupsAbortRef.current = controller;
    const seq = ++groupsSeqRef.current;

    setDrugGroupsLoading(true);
    setDrugGroupsError(null);

    try {
      const res = await fetchDrugGroups(
        graphData,
        {
          propagation_mode: propagationMode,
          max_hops: maxHops,
          tolerance_pct: 10,
        },
        controller.signal
      );
      if (controller.signal.aborted || groupsSeqRef.current !== seq) return;

      setDrugGroupsResult(res);
      setSelectedGroupIds([]);
      setSandboxResult(null);
      setSandboxError(null);
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      if (groupsSeqRef.current !== seq) return;
      setDrugGroupsError(
        err instanceof Error ? err.message : "Failed to analyze drug groups."
      );
    } finally {
      if (groupsSeqRef.current === seq) {
        setDrugGroupsLoading(false);
      }
    }
  };

  const runSandboxSimulation = async (nextGroupIds: string[]) => {
    if (sandboxAbortRef.current) {
      sandboxAbortRef.current.abort();
    }
    const controller = new AbortController();
    sandboxAbortRef.current = controller;
    const seq = ++sandboxSeqRef.current;

    setSelectedGroupIds(nextGroupIds);
    setSandboxLoading(true);
    setSandboxError(null);

    try {
      const res = await simulateDrugSandbox(
        graphData,
        nextGroupIds,
        {
          propagation_mode: propagationMode,
          max_hops: maxHops,
        },
        controller.signal
      );
      if (controller.signal.aborted || sandboxSeqRef.current !== seq) return;

      setSandboxResult(res);
      onApplySandboxImpact(res);
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      if (sandboxSeqRef.current !== seq) return;
      setSandboxError(
        err instanceof Error ? err.message : "Failed to simulate drug sandbox."
      );
    } finally {
      if (sandboxSeqRef.current === seq) {
        setSandboxLoading(false);
      }
    }
  };

  const handleToggleDrugGroup = (groupId: string) => {
    const nextGroupIds = selectedGroupIds.includes(groupId)
      ? selectedGroupIds.filter((id) => id !== groupId)
      : [...selectedGroupIds, groupId];
    runSandboxSimulation(nextGroupIds);
  };

  const handleApplyMinimalCombination = () => {
    const minIds = drugGroupsResult?.minimalCombination?.groupIds ?? [];
    runSandboxSimulation([...minIds]);
  };

  const minCombo = drugGroupsResult?.minimalCombination ?? null;

  return (
    <div className="sandbox-panel-content">
      <section className="sandbox-section">
        <h4 className="sandbox-section-title">Patient Cohort L-Matrix</h4>
        <div className="sandbox-field-row">
          <label className="sandbox-label">
            Cohort File (.csv/.tsv/.xlsx)
            <input
              type="file"
              accept=".csv,.tsv,.xlsx"
              aria-label="Upload Patient Cohort"
              onChange={handleCohortFileChange}
              disabled={cohortLoading}
            />
          </label>
        </div>
        <div className="sandbox-field-row">
          <label className="sandbox-label-inline">
            Error Limit:
            <input
              type="number"
              step="any"
              aria-label="Error Limit"
              className="sandbox-number-input"
              value={errorLimitInput}
              onChange={(e) => setErrorLimitInput(e.target.value)}
            />
          </label>
        </div>
        {cohortLoading && (
          <p className="sandbox-status-text">Resolving patient barcodes...</p>
        )}
        {cohortError && (
          <div className="sandbox-error" role="alert">
            {cohortError}
          </div>
        )}
        {activeSteadyStateBanner && (
          <div className="sandbox-steady-banner" role="status">
            {activeSteadyStateBanner}
          </div>
        )}
        {cohort && (
          <div className="sandbox-cohort-browser">
            <div className="sandbox-summary-badges">
              <span>Patients: {cohort.patientCount}</span>
              <span>Barcodes: {cohort.distinctBarcodeCount}</span>
              <span>
                Cache: {cohort.cacheStats.hits} hits / {cohort.cacheStats.misses} misses
              </span>
            </div>
            {cohortProcesses.length > 0 && (
              <div className="sandbox-mapping-section">
                <button
                  type="button"
                  className="sandbox-mapping-toggle"
                  aria-expanded={mappingExpanded}
                  onClick={() => setMappingExpanded((prev) => !prev)}
                >
                  <span>
                    Vector Mapping ({Object.keys(mappingState.activeMap).length}/
                    {cohortProcesses.length})
                  </span>
                  <span>{mappingExpanded ? "\u25B2" : "\u25BC"}</span>
                </button>
                {mappingState.hasCollisions && (
                  <div className="sandbox-warning" role="alert">
                    Duplicate target vector mapping:{" "}
                    {mappingState.collisions
                      .map((c) => `${c.target} (${c.processes.join(", ")})`)
                      .join("; ")}
                    . Each cohort process must map to a unique graph vector.
                  </div>
                )}
                {mappingExpanded && (
                  <div className="sandbox-mapping-list">
                    {cohortProcesses.map((proc) => {
                      const currentTarget =
                        safeGet(mappingState.selected, proc) ?? "";
                      const isColliding =
                        currentTarget !== "" &&
                        mappingState.collidingTargets.has(currentTarget);
                      return (
                        <label key={proc} className="sandbox-mapping-row">
                          <span className="sandbox-mapping-process">
                            {proc}
                          </span>
                          <select
                            aria-label={`Vector mapping for ${proc}`}
                            className={
                              isColliding
                                ? "sandbox-select-input sandbox-mapping-select-collision"
                                : "sandbox-select-input"
                            }
                            aria-invalid={isColliding}
                            value={currentTarget}
                            onChange={(e) =>
                              handleProcessMappingChange(proc, e.target.value)
                            }
                          >
                            <option value="">(Auto / Unmapped)</option>
                            {availableVectors.map((vec) => (
                              <option key={vec} value={vec}>
                                {vec}
                              </option>
                            ))}
                          </select>
                        </label>
                      );
                    })}
                    {Object.keys(manualProcessMap).length > 0 && (
                      <button
                        type="button"
                        className="sandbox-mapping-reset-btn"
                        onClick={handleResetProcessMappings}
                      >
                        Reset to Auto
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            {selectedPatientRes && (
              <div className="sandbox-selected-patient-meta">
                Active: <strong>{selectedPatientRes.patientId}</strong> (
                {selectedPatientRes.barcode})
              </div>
            )}
            <div className="sandbox-filter-controls">
              <input
                type="text"
                aria-label="Search patients or barcodes"
                className="sandbox-search-input"
                placeholder="Search patients or barcodes..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              <select
                aria-label="Filter by barcode"
                className="sandbox-select-input"
                value={barcodeFilter}
                onChange={(e) => setBarcodeFilter(e.target.value)}
              >
                <option value="ALL">All Barcodes</option>
                <option value="STEADY_STATE">STEADY_STATE</option>
                {barcodeOptions.map((bc) => (
                  <option key={bc} value={bc}>
                    {bc}
                  </option>
                ))}
              </select>
            </div>
            <div className="sandbox-patient-list" role="list">
              {filteredPatients.length === 0 ? (
                <p className="sandbox-empty-text">No matching patients.</p>
              ) : (
                filteredPatients.map((p) => {
                  const isSelected = selectedPatientId === p.patientId;
                  return (
                    <button
                      key={p.patientId}
                      type="button"
                      className={
                        isSelected
                          ? "sandbox-patient-row sandbox-patient-row-active"
                          : "sandbox-patient-row"
                      }
                      disabled={mappingState.hasCollisions}
                      onClick={() => handleSelectPatient(p)}
                    >
                      <span className="sandbox-patient-id">{p.patientId}</span>
                      <span
                        className={
                          p.isSteadyState
                            ? "sandbox-barcode-badge sandbox-barcode-steady"
                            : "sandbox-barcode-badge"
                        }
                      >
                        {p.barcode}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}
      </section>

      <section className="sandbox-section">
        <div className="sandbox-section-header">
          <h4 className="sandbox-section-title">Drug Groups &amp; Sandbox</h4>
          <button
            type="button"
            className="sandbox-analyze-btn"
            disabled={drugGroupsLoading || graphData.nodes.length === 0}
            onClick={handleAnalyzeDrugGroups}
          >
            {drugGroupsLoading ? "Analyzing..." : "Analyze Drug Groups"}
          </button>
        </div>

        {drugGroupsError && (
          <div className="sandbox-error" role="alert">
            {drugGroupsError}
          </div>
        )}
        {sandboxError && (
          <div className="sandbox-error" role="alert">
            {sandboxError}
          </div>
        )}

        {minCombo && (
          <div className="sandbox-minimal-card">
            <div className="sandbox-minimal-header">
              <strong>
                Minimal Combination: {minCombo.drugCount} drug group(s)
              </strong>
              <span className="sandbox-solver-badge">{minCombo.solver}</span>
            </div>
            <div className="sandbox-minimal-metrics">
              <div>
                %w: <strong>{minCombo.collapseScore.toFixed(1)}%</strong> vs max{" "}
                {minCombo.maxCollapseScore.toFixed(1)}% (TOL ={" "}
                {minCombo.tolerancePct}%)
              </div>
              <div>
                Active Blocked:{" "}
                <strong>
                  {minCombo.activeBlockedCount}/{minCombo.totalActiveCount} (
                  {minCombo.activeBlockedPct.toFixed(1)}%)
                </strong>
              </div>
              <div>
                Main Targets: <strong>{minCombo.mainTargetCount}</strong> | Final
                Score Sum:{" "}
                <strong>{minCombo.signedFinalScoreSum.toFixed(2)}</strong>
              </div>
            </div>
            <button
              type="button"
              className="sandbox-apply-btn"
              disabled={minCombo.groupIds.length === 0 || sandboxLoading}
              onClick={handleApplyMinimalCombination}
            >
              Apply Minimal Combination
            </button>
          </div>
        )}

        {sandboxResult && (
          <div className="sandbox-live-readout">
            <div>
              Sandbox %w:{" "}
              <strong>{sandboxResult.collapseScore.toFixed(1)}%</strong>
            </div>
            <div>
              Active Blocked:{" "}
              <strong>
                {sandboxResult.activeBlockedCount}/
                {sandboxResult.totalActiveCount} (
                {sandboxResult.activeBlockedPct.toFixed(1)}%)
              </strong>
            </div>
          </div>
        )}

        {drugGroupsResult && (
          <div className="sandbox-drug-group-list">
            {drugGroupsResult.drugGroups.length === 0 ? (
              <p className="sandbox-empty-text">
                No druggable groups mapped to active nodes.
              </p>
            ) : (
              drugGroupsResult.drugGroups.map((grp) => {
                const checked = selectedGroupIds.includes(grp.groupId);
                return (
                  <label key={grp.groupId} className="sandbox-drug-group-item">
                    <div className="sandbox-drug-group-top">
                      <input
                        type="checkbox"
                        aria-label={`Toggle drug group ${grp.label}`}
                        checked={checked}
                        disabled={sandboxLoading}
                        onChange={() => handleToggleDrugGroup(grp.groupId)}
                      />
                      <span className="sandbox-drug-group-label">
                        {grp.label}
                      </span>
                      {grp.isDualInhibitor && (
                        <span className="sandbox-dual-badge">1 drug</span>
                      )}
                      <span className="sandbox-solo-badge">
                        {grp.soloCollapseScore.toFixed(1)}%
                      </span>
                    </div>
                    <div className="sandbox-drug-group-meta">
                      <span>
                        Drugs: {grp.drugs.map((d) => d.drug_name).join(", ")}
                      </span>
                      <span>Targets: {grp.targetIds.join(", ")}</span>
                    </div>
                  </label>
                );
              })
            )}
          </div>
        )}
      </section>
    </div>
  );
};

export default PatientDrugSandbox;
