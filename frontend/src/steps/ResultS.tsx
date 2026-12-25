import React, { FC, useCallback, useEffect, useRef, useState } from "react";
import { GraphDataMem, ICustomGraphData } from "../@types/graphs";
import { ImpactResponse, PropagationMode } from "../@types/impact";
import { DroppedTargetReason, OptimizerModeResult, OptimizerResponse } from "../@types/optimizer";
import VectorsButtons from "../bars/VectorsButtons";
import LoadingComponent from "../components/Loading";
import GraphBar from "../bars/GraphBar";
import TableComponent from "../components/Table";
import { useStateMachine } from "little-state-machine";
import {
  updateImpactResult,
  updateIsLoading,
  updateOptimizerResult,
  updateShowError,
  updateThresholds,
  updateTooManyModal,
} from "../common/UpdateActions";
import "../styles/Result.css";
import ErrorScreen from "../components/ErrorScreen";
import CytoscapejsComponentself from "../components/Cytoscapejs";
import { update } from "idb-keyval";
import { threshMap, Missing } from "../@types/global";
import { graphRef, IStepProps } from "../@types/props";
import TooManyPopUp from "../components/tooManyPopUp";
import { getGraphOfVector, getSuperposedGraph } from "../common/Helpers";
import { getSuperpositionKey } from "../common/superposition";
import { simulateImpact } from "../common/impact";
import { optimizeTargets } from "../common/optimizer";
import { isSafeKey, safeGet, safeSet } from "../common/safeObject";
import { MAX_NODES_PER_GRAPH } from "../Constants";

const Result: FC<IStepProps> = ({ step, goNextStep }) => {
  const { state, actions } = useStateMachine({
    updateIsLoading,
    updateShowError,
    updateThresholds,
    updateTooManyModal,
    updateImpactResult,
    updateOptimizerResult,
  });
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  const [selectedVectors, setSelectedVectors] = useState<string[]>(() =>
    state.vectorsHeaders.length > 0 ? [state.vectorsHeaders[0]] : []
  );
  const [superposeMode, setSuperposeMode] = useState<boolean>(false);
  const [editingVector, setEditingVector] = useState<string>(
    state.vectorsHeaders[0] ?? ""
  );
  const [unanimousLayout, setUnanimousLayout] = useState<boolean>(false);

  const [graphData, setGraphData] = useState<ICustomGraphData>({
    nodes: [],
    links: [],
    drugs: {},
  });

  const [missingNodes, setMissingNodes] = useState<Missing>([]);
  const [alternativeNames, setAlternativeNames] = useState<[string, string][]>(
    []
  );
  const [openTable, setOpenTable] = useState<boolean>(false);

  const activeEditVec = editingVector || selectedVectors[0] || "";
  const initialThresh = safeGet(state.thresholds, activeEditVec);
  const [thresholds, setThresholds] = useState<threshMap>(() => ({
    pos: initialThresh?.pos ?? 0.08,
    neg: initialThresh?.neg ?? -0.08,
  }));

  const [currGraphRef] = useState<graphRef>(
    React.createRef<graphRef>() as graphRef
  );
  const [error, setError] = useState(false);
  const latestRequestKeyRef = useRef<string>("");

  const [impactResult, setImpactResult] = useState<ImpactResponse | null>(null);
  const [impactLoading, setImpactLoading] = useState<boolean>(false);
  const [impactError, setImpactError] = useState<string | null>(null);
  const [blockedSeeds, setBlockedSeeds] = useState<string[]>([]);
  const blockedSeedsRef = useRef<string[]>(blockedSeeds);
  blockedSeedsRef.current = blockedSeeds;
  const impactAbortRef = useRef<AbortController | null>(null);
  const impactRequestSeqRef = useRef<number>(0);

  const [optimizerResult, setOptimizerResult] =
    useState<OptimizerResponse | null>(null);
  const [optimizerLoading, setOptimizerLoading] = useState<boolean>(false);
  const [optimizerError, setOptimizerError] = useState<string | null>(null);
  const [optimizerDrawerOpen, setOptimizerDrawerOpen] =
    useState<boolean>(false);
  const [excludedIds, setExcludedIds] = useState<string[]>([]);
  const [propagationMode, setPropagationMode] =
    useState<PropagationMode>("binary_hop");
  const [maxTargets, setMaxTargets] = useState<number>(MAX_NODES_PER_GRAPH);
  const [maxHops, setMaxHops] = useState<number>(1);

  const optimizerAbortRef = useRef<AbortController | null>(null);
  const optimizerRequestSeqRef = useRef<number>(0);
  const excludedIdsRef = useRef<string[]>(excludedIds);
  const optimizerResultRef = useRef<OptimizerResponse | null>(optimizerResult);
  optimizerResultRef.current = optimizerResult;
  const graphDataRef = useRef<ICustomGraphData>(graphData);
  graphDataRef.current = graphData;
  const propagationModeRef = useRef<PropagationMode>(propagationMode);
  propagationModeRef.current = propagationMode;
  const maxTargetsRef = useRef<number>(maxTargets);
  maxTargetsRef.current = maxTargets;
  const maxHopsRef = useRef<number>(maxHops);
  maxHopsRef.current = maxHops;

  const activeKey = getSuperpositionKey(selectedVectors);
  const activeKeyRef = useRef<string>(activeKey);
  activeKeyRef.current = activeKey;

  const handleClearImpact = useCallback(() => {
    if (impactAbortRef.current) {
      impactAbortRef.current.abort();
      impactAbortRef.current = null;
    }
    impactRequestSeqRef.current += 1;
    blockedSeedsRef.current = [];
    setBlockedSeeds([]);
    setImpactResult(null);
    setImpactLoading(false);
    setImpactError(null);
    actionsRef.current.updateImpactResult({ impactResult: null });
  }, []);

  const handleClearOptimizer = useCallback((resetExcluded = false) => {
    if (optimizerAbortRef.current) {
      optimizerAbortRef.current.abort();
      optimizerAbortRef.current = null;
    }
    optimizerRequestSeqRef.current += 1;
    setOptimizerResult(null);
    setOptimizerLoading(false);
    setOptimizerError(null);
    actionsRef.current.updateOptimizerResult({ optimizerResult: null });
    if (resetExcluded) {
      excludedIdsRef.current = [];
      setExcludedIds([]);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (impactAbortRef.current) {
        impactAbortRef.current.abort();
        impactAbortRef.current = null;
      }
      impactRequestSeqRef.current += 1;
      if (optimizerAbortRef.current) {
        optimizerAbortRef.current.abort();
        optimizerAbortRef.current = null;
      }
      optimizerRequestSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    setSelectedVectors((prev) => {
      const next =
        state.vectorsHeaders.length > 0 ? [state.vectorsHeaders[0]] : [];
      if (
        prev.length === next.length &&
        prev.every((v, idx) => v === next[idx])
      ) {
        return prev;
      }
      return next;
    });
    setSuperposeMode(false);
    setEditingVector(state.vectorsHeaders[0] ?? "");
  }, [state.fileName, state.vectorsHeaders]);

  useEffect(() => {
    if (selectedVectors.length > 0 && !selectedVectors.includes(editingVector)) {
      setEditingVector(selectedVectors[0]);
    }
  }, [selectedVectors, editingVector]);

  useEffect(() => {
    const targetVec = editingVector || selectedVectors[0];
    const targetThresh = targetVec ? safeGet(state.thresholds, targetVec) : undefined;
    if (!targetThresh) return;
    setThresholds({
      pos: targetThresh.pos,
      neg: targetThresh.neg,
    });
  }, [editingVector, selectedVectors, state.thresholds]);

  useEffect(() => {
    if (selectedVectors.length === 0) return;
    getGraphData(selectedVectors);
  }, [selectedVectors, state.thresholds, state.scoreThreshold]);

  const handleError = (err: string) => {
    console.log("error in makePostRequest", err);
    setError(true);
    actions.updateIsLoading({ isLoading: false });
  };

  const getGraphData = (vectors: string[]) => {
    const targetKey = getSuperpositionKey(vectors);
    if (!targetKey) return;

    handleClearImpact();
    handleClearOptimizer(true);
    latestRequestKeyRef.current = targetKey;
    setError(false);
    actions.updateIsLoading({ isLoading: true });

    const handleJsonGraphData = async (jsonString: string) => {
      try {
        const tempGraphData: ICustomGraphData = JSON.parse(jsonString);
        try {
          await update(targetKey + "_graph", (oldValue) => ({
            ...(oldValue && typeof oldValue === "object" ? oldValue : {}),
            graphData: tempGraphData,
          }));
        } catch (idbErr) {
          console.error("Failed to update cached graph in IndexedDB:", idbErr);
        }
        if (latestRequestKeyRef.current !== targetKey) return;
        setGraphData(tempGraphData);
        actions.updateIsLoading({ isLoading: false });
      } catch (err) {
        if (latestRequestKeyRef.current !== targetKey) return;
        handleError(err instanceof Error ? err.message : String(err));
      }
    };

    const ignoreMissing = (safeGet(state.tooManyModal, targetKey) ?? 0) < 0;

    const promise =
      vectors.length === 1
        ? getGraphOfVector(
            vectors[0],
            safeGet(state.thresholds, vectors[0]) ?? thresholds,
            state.scoreThreshold,
            ignoreMissing,
            handleJsonGraphData,
            handleError,
            safeGet(state.normalization, vectors[0]) ?? "none",
            safeGet(state.normalizationParams, vectors[0])
          )
        : getSuperposedGraph(
            vectors,
            state.thresholds,
            state.normalization ?? {},
            state.normalizationParams ?? {},
            state.scoreThreshold,
            ignoreMissing,
            handleJsonGraphData,
            handleError
          );

    promise.then((res) => {
      if (latestRequestKeyRef.current !== targetKey) return;
      if (typeof res === "number") {
        const nextModal: { [key: string]: number } = Object.create(null);
        for (const k of Object.keys(state.tooManyModal)) {
          if (isSafeKey(k)) {
            safeSet(nextModal, k, state.tooManyModal[k]);
          }
        }
        if (isSafeKey(targetKey)) {
          safeSet(nextModal, targetKey, res);
        }
        actions.updateTooManyModal({
          tooManyModal: nextModal,
        });
        return;
      }
      res = res as GraphDataMem;
      setMissingNodes(res.missingNodes);
      setAlternativeNames(res.alternatives);

      if (res.graphData) {
        setGraphData(res.graphData);
        actions.updateIsLoading({ isLoading: false });
      }
    }).catch((err) => {
      console.error("Failed to load graph data:", err);
      if (latestRequestKeyRef.current !== targetKey) return;
      setError(true);
      actions.updateIsLoading({ isLoading: false });
    });
  };

  const handleRunOptimizer = useCallback(
    async (overrideExcludedIds?: string[]) => {
      if (optimizerAbortRef.current) {
        optimizerAbortRef.current.abort();
      }
      const controller = new AbortController();
      optimizerAbortRef.current = controller;
      const seq = ++optimizerRequestSeqRef.current;
      const graphKey = activeKeyRef.current;

      setOptimizerLoading(true);
      setOptimizerError(null);
      setOptimizerDrawerOpen(true);

      try {
        const res = await optimizeTargets(
          graphDataRef.current,
          {
            propagation_mode: propagationModeRef.current,
            max_targets: maxTargetsRef.current,
            max_hops: maxHopsRef.current,
            excluded_ids: overrideExcludedIds ?? excludedIdsRef.current,
          },
          controller.signal
        );
        if (
          controller.signal.aborted ||
          optimizerRequestSeqRef.current !== seq ||
          latestRequestKeyRef.current !== graphKey
        ) {
          return;
        }
        setOptimizerResult(res);
        actionsRef.current.updateOptimizerResult({ optimizerResult: res });
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          return;
        }
        if (
          optimizerRequestSeqRef.current !== seq ||
          latestRequestKeyRef.current !== graphKey
        ) {
          return;
        }
        setOptimizerError(
          err instanceof Error ? err.message : "Failed to optimize targets"
        );
      } finally {
        if (optimizerRequestSeqRef.current === seq) {
          setOptimizerLoading(false);
        }
      }
    },
    []
  );

  const handleToggleExcludeNode = useCallback(
    (nodeId: string) => {
      const prev = excludedIdsRef.current;
      const nextExcluded = prev.includes(nodeId)
        ? prev.filter((id) => id !== nodeId)
        : [...prev, nodeId];
      excludedIdsRef.current = nextExcluded;
      setExcludedIds(nextExcluded);
      if (optimizerResultRef.current) {
        handleRunOptimizer(nextExcluded);
      }
    },
    [handleRunOptimizer]
  );

  const runImpactSimulation = useCallback(async (seeds: string[]) => {
    if (seeds.length === 0) return;

    if (impactAbortRef.current) {
      impactAbortRef.current.abort();
    }
    const controller = new AbortController();
    impactAbortRef.current = controller;
    const seq = ++impactRequestSeqRef.current;
    const graphKey = activeKeyRef.current;

    setImpactLoading(true);
    setImpactError(null);

    try {
      const res = await simulateImpact(
        graphDataRef.current,
        seeds,
        {
          propagation_mode: propagationModeRef.current,
          max_hops: maxHopsRef.current,
        },
        controller.signal
      );
      if (
        controller.signal.aborted ||
        impactRequestSeqRef.current !== seq ||
        latestRequestKeyRef.current !== graphKey
      ) {
        return;
      }
      setImpactResult(res);
      actionsRef.current.updateImpactResult({ impactResult: res });
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      if (
        impactRequestSeqRef.current !== seq ||
        latestRequestKeyRef.current !== graphKey
      ) {
        return;
      }
      setImpactError(
        err instanceof Error ? err.message : "Failed to simulate impact"
      );
    } finally {
      if (impactRequestSeqRef.current === seq) {
        setImpactLoading(false);
      }
    }
  }, []);

  const handleAddBlockedSeed = useCallback(
    (nodeId: string) => {
      const prev = blockedSeedsRef.current;
      const nextSeeds = prev.includes(nodeId) ? prev : [...prev, nodeId];
      blockedSeedsRef.current = nextSeeds;
      setBlockedSeeds(nextSeeds);
      return runImpactSimulation(nextSeeds);
    },
    [runImpactSimulation]
  );

  const handleRemoveBlockedSeed = useCallback(
    (nodeId: string) => {
      const nextSeeds = blockedSeedsRef.current.filter((id) => id !== nodeId);
      if (nextSeeds.length === 0) {
        handleClearImpact();
        return;
      }
      blockedSeedsRef.current = nextSeeds;
      setBlockedSeeds(nextSeeds);
      return runImpactSimulation(nextSeeds);
    },
    [handleClearImpact, runImpactSimulation]
  );

  const handleSimulateImpact = useCallback(
    (seedOrSeeds: string | string[]) => {
      if (Array.isArray(seedOrSeeds)) {
        const nextSeeds = Array.from(new Set(seedOrSeeds));
        if (nextSeeds.length === 0) return;
        blockedSeedsRef.current = nextSeeds;
        setBlockedSeeds(nextSeeds);
        return runImpactSimulation(nextSeeds);
      }
      return handleAddBlockedSeed(seedOrSeeds);
    },
    [handleAddBlockedSeed, runImpactSimulation]
  );

  const handleToggleVector = (vector: string) => {
    currGraphRef.current?.stopLayout();
    if (!superposeMode) {
      setSelectedVectors([vector]);
      setEditingVector(vector);
      return;
    }
    setSelectedVectors((prev) => {
      if (prev.includes(vector)) {
        if (prev.length === 1) return prev;
        return prev.filter((v) => v !== vector);
      }
      return [...prev, vector];
    });
  };

  const handleToggleSuperposeMode = () => {
    currGraphRef.current?.stopLayout();
    setSuperposeMode((prev) => {
      const next = !prev;
      if (!next && selectedVectors.length > 1) {
        setSelectedVectors([selectedVectors[0]]);
      } else if (next) {
        setUnanimousLayout(true);
      }
      return next;
    });
  };

  const handleSelectAllVectors = () => {
    currGraphRef.current?.stopLayout();
    if (state.vectorsHeaders.length > 0) {
      setSelectedVectors([...state.vectorsHeaders]);
    }
  };

  const setOpenTableWrapper = (open: boolean) => {
    currGraphRef.current?.stopLayout();
    setOpenTable(open);
  };

  const setThresholdsWrapper = (nextThresholds: threshMap) => {
    currGraphRef.current?.stopLayout();
    const targetVec = editingVector || selectedVectors[0];
    if (!targetVec || !isSafeKey(targetVec)) return;
    setThresholds(nextThresholds);
    const updatedThresholds: { [key: string]: threshMap } = Object.create(null);
    for (const k of Object.keys(state.thresholds)) {
      if (isSafeKey(k)) {
        safeSet(updatedThresholds, k, state.thresholds[k]);
      }
    }
    safeSet(updatedThresholds, targetVec, {
      pos: nextThresholds.pos,
      neg: nextThresholds.neg,
    });
    actions.updateThresholds({
      thresholds: updatedThresholds,
    });
  };

  return (
    <div className="result-container">
      <div className="vector-bar">
        <VectorsButtons
          vectorsValues={state.vectorsHeaders}
          selectedVectors={selectedVectors}
          superposeMode={superposeMode}
          onToggleVector={handleToggleVector}
          onToggleSuperposeMode={handleToggleSuperposeMode}
          onSelectAll={handleSelectAllVectors}
        />
      </div>
      {state.isLoading ? (
        <LoadingComponent />
      ) : (
        <div className="graph-wrapper">
          <div className="graph-buttons">
            <GraphBar
              openTable={openTable}
              setOpenTable={setOpenTableWrapper}
              nodesNum={graphData.nodes.length}
              linksNum={graphData.links.length}
              missingNodes={missingNodes}
              alternativeNames={alternativeNames}
              thresholds={thresholds}
              setThresholds={setThresholdsWrapper}
              selectedVectors={selectedVectors}
              editingVector={editingVector}
              onChangeEditingVector={setEditingVector}
              unanimousLayout={unanimousLayout}
              onToggleUnanimousLayout={() =>
                setUnanimousLayout((prev) => !prev)
              }
            />
          </div>
          <div className="optimizer-drawer">
            <div className="optimizer-drawer-header">
              <button
                type="button"
                className="optimizer-toggle-btn"
                onClick={() => setOptimizerDrawerOpen((prev) => !prev)}
                aria-expanded={optimizerDrawerOpen}
              >
                Target Optimizer {optimizerDrawerOpen ? "▲" : "▼"}
              </button>
              <label className="optimizer-control">
                Mode:
                <select
                  aria-label="Propagation Mode"
                  value={propagationMode}
                  onChange={(e) =>
                    setPropagationMode(e.target.value as PropagationMode)
                  }
                >
                  <option value="decay">decay</option>
                  <option value="binary_hop">binary_hop</option>
                </select>
              </label>
              <label className="optimizer-control">
                k:
                <input
                  type="number"
                  aria-label="Max Targets (k)"
                  min={1}
                  max={MAX_NODES_PER_GRAPH}
                  value={maxTargets}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    if (Number.isInteger(parsed)) {
                      setMaxTargets(
                        Math.max(1, Math.min(MAX_NODES_PER_GRAPH, parsed))
                      );
                    }
                  }}
                />
              </label>
              <button
                type="button"
                className="optimizer-preset-btn"
                onClick={() => setMaxTargets(3)}
              >
                k = 3
              </button>
              <button
                type="button"
                className="optimizer-preset-btn"
                onClick={() => setMaxTargets(MAX_NODES_PER_GRAPH)}
              >
                Max
              </button>
              <label className="optimizer-control">
                Hops:
                <input
                  type="number"
                  aria-label="Max Hops"
                  min={1}
                  max={10}
                  value={maxHops}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    if (Number.isInteger(parsed)) {
                      setMaxHops(Math.max(1, Math.min(10, parsed)));
                    }
                  }}
                />
              </label>
              <button
                type="button"
                className="optimizer-run-btn"
                disabled={optimizerLoading || graphData.nodes.length === 0}
                onClick={() => handleRunOptimizer()}
              >
                {optimizerLoading ? "Optimizing..." : "Run Optimizer"}
              </button>
              {(optimizerResult !== null ||
                optimizerError !== null ||
                excludedIds.length > 0) && (
                <button
                  type="button"
                  className="optimizer-clear-btn"
                  onClick={() => handleClearOptimizer(true)}
                >
                  Clear
                </button>
              )}
              {excludedIds.length > 0 && (
                <div className="optimizer-excluded-chips">
                  {excludedIds.map((id) => (
                    <button
                      key={id}
                      type="button"
                      className="optimizer-excluded-chip"
                      title={`Include ${id}`}
                      onClick={() => handleToggleExcludeNode(id)}
                    >
                      {id} ×
                    </button>
                  ))}
                </div>
              )}
            </div>
            {optimizerDrawerOpen && (
              <div className="optimizer-drawer-body">
                {optimizerError && (
                  <div className="optimizer-error" role="alert">
                    {optimizerError}
                  </div>
                )}
                {optimizerResult && (
                  <>
                    <div className="optimizer-columns">
                      {(
                        [
                          {
                            title: "Unconstrained Optimal Set",
                            mode: optimizerResult.unconstrained,
                            columnClass: "optimizer-col-unconstrained",
                          },
                          {
                            title: "Druggable-Constrained Optimal Set",
                            mode: optimizerResult.druggableConstrained,
                            columnClass: "optimizer-col-druggable",
                          },
                        ] as Array<{
                          title: string;
                          mode: OptimizerModeResult;
                          columnClass: string;
                        }>
                      ).map(({ title, mode, columnClass }) => (
                        <div
                          key={title}
                          className={`optimizer-column ${columnClass}`}
                        >
                          <div className="optimizer-column-header">
                            <h4>{title}</h4>
                            <button
                              type="button"
                              className="optimizer-preview-btn"
                              disabled={
                                mode.targetIds.length === 0 ||
                                Boolean(impactLoading)
                              }
                              onClick={() =>
                                handleSimulateImpact(mode.targetIds)
                              }
                            >
                              Preview Cascade
                            </button>
                          </div>
                          <p className="optimizer-stats">
                            Collapse:{" "}
                            <strong>{mode.collapseScore.toFixed(1)}%</strong> |{" "}
                            Targets: <strong>{mode.targetCount}</strong> |{" "}
                            Impacted: <strong>{mode.impactedCount}</strong>
                          </p>
                          {mode.targets.length === 0 ? (
                            <p className="optimizer-empty">
                              No eligible targets found.
                            </p>
                          ) : (
                            <table className="optimizer-table">
                              <thead>
                                <tr>
                                  <th>Target</th>
                                  <th>Marginal</th>
                                  <th>Solo</th>
                                  <th>Drugs</th>
                                </tr>
                              </thead>
                              <tbody>
                                {mode.targets.map((t) => (
                                  <tr key={t.id}>
                                    <td>{t.id}</td>
                                    <td>{t.marginalCollapsePct.toFixed(1)}%</td>
                                    <td>{t.soloCollapseScore.toFixed(1)}%</td>
                                    <td>{t.drugCount}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                        </div>
                      ))}
                    </div>
                    <div className="optimizer-gap-panel">
                      <h4>Druggability Gap</h4>
                      <p className="optimizer-stats">
                        Collapse Gap:{" "}
                        <strong>
                          {optimizerResult.druggabilityGap.collapseScoreDelta.toFixed(
                            1
                          )}
                          %
                        </strong>{" "}
                        | Target Count Delta:{" "}
                        <strong>
                          {optimizerResult.druggabilityGap.targetCountDelta}
                        </strong>
                      </p>
                      {optimizerResult.druggabilityGap.droppedKeyTargets
                        .length === 0 ? (
                        <p className="optimizer-empty">
                          No unconstrained targets dropped.
                        </p>
                      ) : (
                        <ul className="optimizer-dropped-list">
                          {optimizerResult.druggabilityGap.droppedKeyTargets.map(
                            (d) => {
                              const reasonLabels: Record<
                                DroppedTargetReason,
                                string
                              > = {
                                no_drug: "No Drug",
                                excluded: "Excluded",
                                reprioritized: "Reprioritized",
                              };
                              return (
                                <li key={d.id}>
                                  <span className="optimizer-dropped-id">
                                    {d.id}
                                  </span>
                                  <span
                                    className={`optimizer-reason-badge optimizer-reason-${d.reason}`}
                                  >
                                    {reasonLabels[d.reason]}
                                  </span>
                                  <span>
                                    ({d.marginalCollapsePct.toFixed(1)}%
                                    marginal)
                                  </span>
                                </li>
                              );
                            }
                          )}
                        </ul>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
          <div className="graph-canvas">
            {error && <ErrorScreen />}
            {!error && openTable && (
              <TableComponent
                data={graphData}
                clickedVector={activeKey}
                selectedVectors={selectedVectors}
              />
            )}
            {!error && !openTable && (
              <CytoscapejsComponentself
                graphData={graphData}
                clickedVector={activeKey}
                selectedVectors={selectedVectors}
                unanimousLayoutEnabled={unanimousLayout}
                alertLoading={() => {}}
                impactResult={impactResult}
                impactLoading={impactLoading}
                impactError={impactError}
                blockedSeeds={blockedSeeds}
                onAddBlockedSeed={handleAddBlockedSeed}
                onRemoveBlockedSeed={handleRemoveBlockedSeed}
                onSimulateImpact={handleSimulateImpact}
                onClearImpact={handleClearImpact}
                optimizerResult={optimizerResult}
                excludedIds={excludedIds}
                onToggleExcludeNode={handleToggleExcludeNode}
                ref={currGraphRef}
              />
            )}
          </div>
        </div>
      )}
      {(safeGet(state.tooManyModal, activeKey) ?? 0) > 0 && (
        <TooManyPopUp
          clickedVector={activeKey}
          thresholds={thresholds}
          selectedVectors={selectedVectors}
          specifyVector={selectedVectors.length > 1}
        />
      )}
    </div>
  );
};

export default Result;
