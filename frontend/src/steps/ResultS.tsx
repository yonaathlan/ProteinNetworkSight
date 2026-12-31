import React, { FC, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  updateLambdaSettings,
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
import {
  mapProcessToVector,
  toImpactResponseFromSandbox,
} from "../common/drugSandbox";
import {
  DrugSandboxResponse,
  SinglePatientBarcodeResponse,
} from "../@types/drugSandbox";
import PatientDrugSandbox from "../components/PatientDrugSandbox";
import { hasOwn, isSafeKey, safeGet, safeSet } from "../common/safeObject";
import { MAX_NODES_PER_GRAPH } from "../Constants";

export function mapVectorToHeader(
  rawVector: string,
  vectorsHeaders: string[],
  processToVector?: Record<string, string>
): string | null {
  return mapProcessToVector(rawVector, vectorsHeaders, processToVector);
}

function cloneBlockedByVector(
  source: Record<string, string[]>
): Record<string, string[]> {
  const next: Record<string, string[]> = Object.create(null);
  for (const key of Object.keys(source)) {
    if (isSafeKey(key)) {
      safeSet(next, key, [...(source[key] ?? [])]);
    }
  }
  return next;
}

function deriveBlockedSeeds(
  byVector: Record<string, string[]>,
  vectors: string[]
): string[] {
  if (vectors.length <= 1) {
    const vec = vectors[0];
    return vec && isSafeKey(vec) ? [...(safeGet(byVector, vec) ?? [])] : [];
  }
  const seen = new Set<string>();
  const union: string[] = [];
  for (const v of vectors) {
    if (!isSafeKey(v)) continue;
    const seeds = safeGet(byVector, v) ?? [];
    for (const s of seeds) {
      if (!seen.has(s)) {
        seen.add(s);
        union.push(s);
      }
    }
  }
  return union;
}

function resolveMaxTargets(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return MAX_NODES_PER_GRAPH;
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return MAX_NODES_PER_GRAPH;
  }
  return Math.min(MAX_NODES_PER_GRAPH, parsed);
}

const Result: FC<IStepProps> = ({ step, goNextStep }) => {
  const { state, actions } = useStateMachine({
    updateIsLoading,
    updateShowError,
    updateThresholds,
    updateTooManyModal,
    updateImpactResult,
    updateOptimizerResult,
    updateLambdaSettings,
  });
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  const [selectedVectors, setSelectedVectors] = useState<string[]>(() =>
    state.vectorsHeaders.length > 0 ? [state.vectorsHeaders[0]] : []
  );
  const selectedVectorsRef = useRef<string[]>(selectedVectors);
  selectedVectorsRef.current = selectedVectors;

  const [lambdaMode, setLambdaMode] = useState<boolean>(
    () => state.lambdaMode ?? false
  );
  const [lambdas, setLambdas] = useState<Record<string, number>>(() => {
    const init: Record<string, number> = Object.create(null);
    if (state.lambdas && typeof state.lambdas === "object") {
      for (const k of Object.keys(state.lambdas)) {
        if (isSafeKey(k) && Number.isFinite(state.lambdas[k])) {
          safeSet(init, k, state.lambdas[k]);
        }
      }
    }
    return init;
  });
  const [lambdaDrafts, setLambdaDrafts] = useState<Record<string, string>>(
    () => Object.create(null)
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
  const [blockedSeedsByVector, setBlockedSeedsByVector] = useState<
    Record<string, string[]>
  >(() => Object.create(null));
  const blockedSeedsByVectorRef = useRef<Record<string, string[]>>(
    blockedSeedsByVector
  );
  blockedSeedsByVectorRef.current = blockedSeedsByVector;
  const blockedSeeds = useMemo(
    () => deriveBlockedSeeds(blockedSeedsByVector, selectedVectors),
    [blockedSeedsByVector, selectedVectors]
  );
  const blockedSeedVectorsMap = useMemo(() => {
    const map: Record<string, string[]> = Object.create(null);
    for (const v of selectedVectors) {
      if (!isSafeKey(v)) continue;
      const seeds = safeGet(blockedSeedsByVector, v) ?? [];
      for (const s of seeds) {
        if (!isSafeKey(s)) continue;
        const existing = safeGet(map, s);
        if (existing) {
          if (!existing.includes(v)) existing.push(v);
        } else {
          safeSet(map, s, [v]);
        }
      }
    }
    return map;
  }, [blockedSeedsByVector, selectedVectors]);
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
  const [maxTargetsInput, setMaxTargetsInput] = useState<string>(
    String(MAX_NODES_PER_GRAPH)
  );
  const [maxHops, setMaxHops] = useState<number>(1);
  const [sandboxCollapsed, setSandboxCollapsed] = useState<boolean>(false);
  const [activeSteadyStateBanner, setActiveSteadyStateBanner] = useState<
    string | null
  >(null);

  const optimizerAbortRef = useRef<AbortController | null>(null);
  const optimizerRequestSeqRef = useRef<number>(0);
  const excludedIdsRef = useRef<string[]>(excludedIds);
  const optimizerResultRef = useRef<OptimizerResponse | null>(optimizerResult);
  optimizerResultRef.current = optimizerResult;
  const graphDataRef = useRef<ICustomGraphData>(graphData);
  graphDataRef.current = graphData;
  const propagationModeRef = useRef<PropagationMode>(propagationMode);
  propagationModeRef.current = propagationMode;
  const maxTargetsInputRef = useRef<string>(maxTargetsInput);
  maxTargetsInputRef.current = maxTargetsInput;
  const maxHopsRef = useRef<number>(maxHops);
  maxHopsRef.current = maxHops;

  const activeKey = getSuperpositionKey(selectedVectors);
  const activeKeyRef = useRef<string>(activeKey);
  activeKeyRef.current = activeKey;

  const clearTransientImpact = useCallback(() => {
    if (impactAbortRef.current) {
      impactAbortRef.current.abort();
      impactAbortRef.current = null;
    }
    impactRequestSeqRef.current += 1;
    setImpactResult(null);
    setImpactLoading(false);
    setImpactError(null);
    actionsRef.current.updateImpactResult({ impactResult: null });
  }, []);

  const handleClearImpact = useCallback(() => {
    const nextByVec = cloneBlockedByVector(blockedSeedsByVectorRef.current);
    for (const v of selectedVectorsRef.current) {
      if (isSafeKey(v)) {
        safeSet(nextByVec, v, []);
      }
    }
    blockedSeedsByVectorRef.current = nextByVec;
    setBlockedSeedsByVector(nextByVec);
    clearTransientImpact();
  }, [clearTransientImpact]);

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
  }, [selectedVectors, state.thresholds, state.scoreThreshold, lambdaMode, lambdas]);

  const handleError = (err: string) => {
    console.log("error in makePostRequest", err);
    setError(true);
    actions.updateIsLoading({ isLoading: false });
  };

  const applyLoadedGraphAndSyncImpact = (
    loadedGraphData: ICustomGraphData,
    vectors: string[]
  ) => {
    graphDataRef.current = loadedGraphData;
    setGraphData(loadedGraphData);
    actions.updateIsLoading({ isLoading: false });

    const activeNodeById = new Map<string, ICustomGraphData["nodes"][number]>();
    for (const node of loadedGraphData.nodes ?? []) {
      if (node.isActive !== false) {
        activeNodeById.set(node.id, node);
      }
    }

    const prevByVec = blockedSeedsByVectorRef.current;
    let prunedAny = false;
    const nextByVec = cloneBlockedByVector(prevByVec);
    for (const v of vectors) {
      if (!isSafeKey(v)) continue;
      const prevSeeds = safeGet(prevByVec, v) ?? [];
      const filteredSeeds = prevSeeds.filter((id) => {
        const node = activeNodeById.get(id);
        if (!node) return false;
        if (vectors.length > 1 && node.vectorValues) {
          const entry = safeGet(node.vectorValues, v);
          return Boolean(entry) && entry?.isActive !== false;
        }
        return true;
      });
      if (filteredSeeds.length !== prevSeeds.length) {
        prunedAny = true;
        safeSet(nextByVec, v, filteredSeeds);
      }
    }

    if (prunedAny) {
      blockedSeedsByVectorRef.current = nextByVec;
      setBlockedSeedsByVector(nextByVec);
    }

    const activeViewSeeds = deriveBlockedSeeds(
      prunedAny ? nextByVec : prevByVec,
      vectors
    ).filter((id) => activeNodeById.has(id));
    if (activeViewSeeds.length > 0) {
      runImpactSimulation(activeViewSeeds, loadedGraphData);
    }
  };

  const getGraphData = (vectors: string[]) => {
    const targetKey = getSuperpositionKey(vectors);
    if (!targetKey) return;

    clearTransientImpact();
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
        applyLoadedGraphAndSyncImpact(tempGraphData, vectors);
      } catch (err) {
        if (latestRequestKeyRef.current !== targetKey) return;
        handleError(err instanceof Error ? err.message : String(err));
      }
    };

    const ignoreMissing = (safeGet(state.tooManyModal, targetKey) ?? 0) < 0;
    const singleLambda = safeGet(lambdas, vectors[0]) ?? 1.0;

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
            safeGet(state.normalizationParams, vectors[0]),
            lambdaMode,
            singleLambda
          )
        : getSuperposedGraph(
            vectors,
            state.thresholds,
            state.normalization ?? {},
            state.normalizationParams ?? {},
            state.scoreThreshold,
            ignoreMissing,
            handleJsonGraphData,
            handleError,
            lambdaMode,
            lambdas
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
        applyLoadedGraphAndSyncImpact(res.graphData, vectors);
      }
    }).catch((err) => {
      console.error("Failed to load graph data:", err);
      if (latestRequestKeyRef.current !== targetKey) return;
      setError(true);
      actions.updateIsLoading({ isLoading: false });
    });
  };

  const commitMaxTargetsInput = useCallback((): number => {
    const resolved = resolveMaxTargets(maxTargetsInputRef.current);
    const nextInput = String(resolved);
    if (maxTargetsInputRef.current !== nextInput) {
      maxTargetsInputRef.current = nextInput;
      setMaxTargetsInput(nextInput);
    }
    return resolved;
  }, []);

  const handleRunOptimizer = useCallback(
    async (overrideExcludedIds?: string[]) => {
      const resolvedMaxTargets = commitMaxTargetsInput();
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
            max_targets: resolvedMaxTargets,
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
    [commitMaxTargetsInput]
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

  const runImpactSimulation = useCallback(
    async (seeds: string[], overrideGraphData?: ICustomGraphData) => {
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
          overrideGraphData ?? graphDataRef.current,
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
    },
    []
  );

  const handleAddBlockedSeed = useCallback(
    (nodeId: string) => {
      const matched = graphDataRef.current.nodes.find((n) => n.id === nodeId);
      if (matched && matched.isActive === false) return;

      const vectors = selectedVectorsRef.current;
      const nextByVec = cloneBlockedByVector(blockedSeedsByVectorRef.current);

      if (vectors.length <= 1) {
        const activeVec = vectors[0];
        if (activeVec && isSafeKey(activeVec)) {
          const prevList = safeGet(nextByVec, activeVec) ?? [];
          if (!prevList.includes(nodeId)) {
            safeSet(nextByVec, activeVec, [...prevList, nodeId]);
          }
        }
      } else {
        const targetVectors = matched?.vectorValues
          ? vectors.filter((v) => {
              const entry = safeGet(matched.vectorValues, v);
              return Boolean(entry) && entry?.isActive !== false;
            })
          : vectors;
        for (const v of targetVectors) {
          if (!isSafeKey(v)) continue;
          const prevList = safeGet(nextByVec, v) ?? [];
          if (!prevList.includes(nodeId)) {
            safeSet(nextByVec, v, [...prevList, nodeId]);
          }
        }
      }

      blockedSeedsByVectorRef.current = nextByVec;
      setBlockedSeedsByVector(nextByVec);
      const nextSeeds = deriveBlockedSeeds(nextByVec, vectors);
      return runImpactSimulation(nextSeeds);
    },
    [runImpactSimulation]
  );

  const handleRemoveBlockedSeed = useCallback(
    (nodeId: string) => {
      const vectors = selectedVectorsRef.current;
      const nextByVec = cloneBlockedByVector(blockedSeedsByVectorRef.current);
      for (const v of vectors) {
        if (!isSafeKey(v)) continue;
        const prevList = safeGet(nextByVec, v) ?? [];
        safeSet(
          nextByVec,
          v,
          prevList.filter((id) => id !== nodeId)
        );
      }

      blockedSeedsByVectorRef.current = nextByVec;
      setBlockedSeedsByVector(nextByVec);
      const nextSeeds = deriveBlockedSeeds(nextByVec, vectors);
      if (nextSeeds.length === 0) {
        clearTransientImpact();
        return;
      }
      return runImpactSimulation(nextSeeds);
    },
    [clearTransientImpact, runImpactSimulation]
  );

  const handleSimulateImpact = useCallback(
    (seedOrSeeds: string | string[]) => {
      if (Array.isArray(seedOrSeeds)) {
        const inactiveSet = new Set(
          graphDataRef.current.nodes
            .filter((n) => n.isActive === false)
            .map((n) => n.id)
        );
        const nextSeeds = Array.from(new Set(seedOrSeeds)).filter(
          (id) => !inactiveSet.has(id)
        );
        if (nextSeeds.length === 0) return;

        const vectors = selectedVectorsRef.current;
        const nextByVec = cloneBlockedByVector(blockedSeedsByVectorRef.current);
        for (const v of vectors) {
          if (isSafeKey(v)) {
            safeSet(nextByVec, v, []);
          }
        }
        if (vectors.length <= 1) {
          const activeVec = vectors[0];
          if (activeVec && isSafeKey(activeVec)) {
            safeSet(nextByVec, activeVec, [...nextSeeds]);
          }
        } else {
          for (const seedId of nextSeeds) {
            const matched = graphDataRef.current.nodes.find(
              (n) => n.id === seedId
            );
            const targetVectors = matched?.vectorValues
              ? vectors.filter((v) => {
                  const entry = safeGet(matched.vectorValues, v);
                  return Boolean(entry) && entry?.isActive !== false;
                })
              : vectors;
            for (const v of targetVectors) {
              if (!isSafeKey(v)) continue;
              const prevList = safeGet(nextByVec, v) ?? [];
              if (!prevList.includes(seedId)) {
                safeSet(nextByVec, v, [...prevList, seedId]);
              }
            }
          }
        }

        blockedSeedsByVectorRef.current = nextByVec;
        setBlockedSeedsByVector(nextByVec);
        return runImpactSimulation(nextSeeds);
      }
      return handleAddBlockedSeed(seedOrSeeds);
    },
    [handleAddBlockedSeed, runImpactSimulation]
  );

  const handleApplyPatientBarcode = useCallback(
    (
      res: SinglePatientBarcodeResponse,
      explicitProcessToVector?: Record<string, string>
    ) => {
      currGraphRef.current?.stopLayout();
      const headers = state.vectorsHeaders;
      const mergedLambdas: Record<string, number> = Object.create(null);
      for (const k of Object.keys(lambdas)) {
        if (isSafeKey(k) && Number.isFinite(lambdas[k])) {
          safeSet(mergedLambdas, k, lambdas[k]);
        }
      }

      if (res.isSteadyState) {
        const keepVectors =
          selectedVectorsRef.current.length > 0
            ? selectedVectorsRef.current
            : headers.length > 0
              ? [headers[0]]
              : [];
        for (const vec of keepVectors) {
          if (isSafeKey(vec)) {
            safeSet(mergedLambdas, vec, 0);
          }
        }
        setActiveSteadyStateBanner(
          `STEADY_STATE${res.patientId ? ` (${res.patientId})` : ""}`
        );
        setLambdaMode(true);
        setLambdas(mergedLambdas);
        setSuperposeMode(keepVectors.length > 1);
        actionsRef.current.updateLambdaSettings?.({
          lambdaMode: true,
          lambdas: mergedLambdas,
        });
        return;
      }

      setActiveSteadyStateBanner(null);

      const processToVector: Record<string, string> = Object.create(null);
      for (const sourceMap of [
        res.processToVector,
        res.process_to_vector,
        explicitProcessToVector,
      ]) {
        if (sourceMap && typeof sourceMap === "object") {
          for (const k of Object.keys(sourceMap)) {
            if (isSafeKey(k) && typeof sourceMap[k] === "string") {
              safeSet(processToVector, k, sourceMap[k]);
            }
          }
        }
      }
      const hasExplicitMap = Object.keys(processToVector).length > 0;
      const effectiveMap = hasExplicitMap ? processToVector : undefined;

      const matchedVectors: string[] = [];
      const addMatched = (rawToken: string | undefined) => {
        if (!rawToken) return;
        const mapped = mapVectorToHeader(rawToken, headers, effectiveMap);
        if (mapped && !matchedVectors.includes(mapped)) {
          matchedVectors.push(mapped);
        }
      };

      for (const rawVec of res.activeVectors ?? []) {
        addMatched(rawVec);
      }
      if (matchedVectors.length === 0 && Array.isArray(res.activeProcesses)) {
        for (const proc of res.activeProcesses) {
          addMatched(proc.vector || proc.process);
        }
      }
      if (matchedVectors.length === 0 && res.barcode) {
        for (const token of res.barcode.split("|")) {
          addMatched(token);
        }
      }

      const assignedInBatch = new Set<string>();
      for (const [rawVec, rawVal] of Object.entries(
        res.activeProcessLambdas ?? {}
      )) {
        const mapped = mapVectorToHeader(rawVec, headers, effectiveMap);
        if (mapped && isSafeKey(mapped) && Number.isFinite(rawVal)) {
          safeSet(mergedLambdas, mapped, rawVal);
          assignedInBatch.add(mapped);
        }
      }

      if (Array.isArray(res.activeProcesses)) {
        for (const proc of res.activeProcesses) {
          const mapped =
            mapVectorToHeader(proc.vector, headers, effectiveMap) ??
            mapVectorToHeader(proc.process, headers, effectiveMap);
          if (!mapped || !isSafeKey(mapped) || assignedInBatch.has(mapped)) {
            continue;
          }
          const rawFromLambdas =
            res.lambdas && isSafeKey(proc.process) && hasOwn(res.lambdas, proc.process)
              ? res.lambdas[proc.process]
              : undefined;
          const candidateVal = Number.isFinite(proc.lambda)
            ? proc.lambda
            : Number.isFinite(rawFromLambdas)
              ? rawFromLambdas
              : proc.canonicalLambda;
          if (candidateVal !== undefined && Number.isFinite(candidateVal)) {
            safeSet(mergedLambdas, mapped, candidateVal);
            assignedInBatch.add(mapped);
          }
        }
      }

      if (res.lambdas && typeof res.lambdas === "object") {
        for (const rawVec of res.activeVectors ?? []) {
          const mapped = mapVectorToHeader(rawVec, headers, effectiveMap);
          if (!mapped || !isSafeKey(mapped) || assignedInBatch.has(mapped)) {
            continue;
          }
          if (isSafeKey(rawVec) && hasOwn(res.lambdas, rawVec)) {
            const val = res.lambdas[rawVec];
            if (Number.isFinite(val)) {
              safeSet(mergedLambdas, mapped, val);
              assignedInBatch.add(mapped);
            }
          }
        }
      }

      if (matchedVectors.length === 0) {
        return;
      }

      setSelectedVectors(matchedVectors);
      setSuperposeMode(true);
      setUnanimousLayout(true);
      setLambdaMode(true);
      setLambdas(mergedLambdas);
      actionsRef.current.updateLambdaSettings?.({
        lambdaMode: true,
        lambdas: mergedLambdas,
      });
    },
    [currGraphRef, lambdas, state.vectorsHeaders]
  );

  const handleApplySandboxImpact = useCallback((res: DrugSandboxResponse) => {
    if (impactAbortRef.current) {
      impactAbortRef.current.abort();
      impactAbortRef.current = null;
    }
    impactRequestSeqRef.current += 1;
    setImpactLoading(false);
    setImpactError(null);

    const vectors = selectedVectorsRef.current;
    const nextByVec = cloneBlockedByVector(blockedSeedsByVectorRef.current);
    for (const v of vectors) {
      if (isSafeKey(v)) {
        safeSet(nextByVec, v, []);
      }
    }

    if (res.seeds.length === 0) {
      blockedSeedsByVectorRef.current = nextByVec;
      setBlockedSeedsByVector(nextByVec);
      setImpactResult(null);
      actionsRef.current.updateImpactResult({ impactResult: null });
      return;
    }

    if (vectors.length <= 1) {
      const activeVec = vectors[0];
      if (activeVec && isSafeKey(activeVec)) {
        safeSet(nextByVec, activeVec, [...res.seeds]);
      }
    } else {
      for (const seedId of res.seeds) {
        const matched = graphDataRef.current.nodes.find((n) => n.id === seedId);
        const targetVectors = matched?.vectorValues
          ? vectors.filter((v) => {
              const entry = safeGet(matched.vectorValues, v);
              return Boolean(entry) && entry?.isActive !== false;
            })
          : vectors;
        for (const v of targetVectors) {
          if (!isSafeKey(v)) continue;
          const prevList = safeGet(nextByVec, v) ?? [];
          if (!prevList.includes(seedId)) {
            safeSet(nextByVec, v, [...prevList, seedId]);
          }
        }
      }
    }

    blockedSeedsByVectorRef.current = nextByVec;
    setBlockedSeedsByVector(nextByVec);
    const adapted = toImpactResponseFromSandbox(res);
    setImpactResult(adapted);
    actionsRef.current.updateImpactResult({ impactResult: adapted });
  }, []);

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
    const next = !superposeMode;
    setSuperposeMode(next);
    if (!next && selectedVectors.length > 1) {
      setSelectedVectors([selectedVectors[0]]);
    } else if (next) {
      setUnanimousLayout(true);
    }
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

  const handleToggleLambdaMode = (checked: boolean) => {
    currGraphRef.current?.stopLayout();
    setLambdaMode(checked);
    actionsRef.current.updateLambdaSettings?.({
      lambdaMode: checked,
      lambdas,
    });
  };

  const handleLambdaInputChange = (vec: string, rawValue: string) => {
    if (!isSafeKey(vec)) return;
    setLambdaDrafts((prev) => {
      const next: Record<string, string> = Object.create(null);
      for (const k of Object.keys(prev)) {
        if (isSafeKey(k)) safeSet(next, k, prev[k]);
      }
      safeSet(next, vec, rawValue);
      return next;
    });

    if (rawValue.trim() === "") return;
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) return;

    currGraphRef.current?.stopLayout();
    const nextLambdas: Record<string, number> = Object.create(null);
    for (const k of Object.keys(lambdas)) {
      if (isSafeKey(k)) safeSet(nextLambdas, k, lambdas[k]);
    }
    safeSet(nextLambdas, vec, parsed);
    const nextMode = parsed !== 1.0 ? true : lambdaMode;
    setLambdas(nextLambdas);
    if (nextMode !== lambdaMode) {
      setLambdaMode(nextMode);
    }
    actionsRef.current.updateLambdaSettings?.({
      lambdaMode: nextMode,
      lambdas: nextLambdas,
    });
  };

  const handleLambdaInputBlur = (vec: string) => {
    if (!isSafeKey(vec)) return;
    setLambdaDrafts((prev) => {
      const next: Record<string, string> = Object.create(null);
      for (const k of Object.keys(prev)) {
        if (isSafeKey(k) && k !== vec) safeSet(next, k, prev[k]);
      }
      return next;
    });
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
      <div className="result-workspace">
        <aside
          className={
            sandboxCollapsed
              ? "sandbox-side-panel sandbox-side-panel-collapsed"
              : "sandbox-side-panel"
          }
          aria-label="Patient and Drug Sandbox"
        >
          <div className="sandbox-panel-header">
            {!sandboxCollapsed && (
              <h3 className="sandbox-panel-title">Patient &amp; Drug Sandbox</h3>
            )}
            <button
              type="button"
              className="sandbox-collapse-btn"
              aria-label={
                sandboxCollapsed ? "Expand Sandbox" : "Collapse Sandbox"
              }
              aria-expanded={!sandboxCollapsed}
              onClick={() => setSandboxCollapsed((prev) => !prev)}
            >
              {sandboxCollapsed ? "▶" : "◀"}
            </button>
          </div>
          {!sandboxCollapsed && (
            <PatientDrugSandbox
              graphData={graphData}
              vectorsHeaders={state.vectorsHeaders}
              propagationMode={propagationMode}
              maxHops={maxHops}
              activeSteadyStateBanner={activeSteadyStateBanner}
              onApplyPatientBarcode={handleApplyPatientBarcode}
              onApplySandboxImpact={handleApplySandboxImpact}
            />
          )}
        </aside>
        <div className="result-main-area">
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
          <div
            className="lambda-control-bar"
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: "12px",
              padding: "6px 12px",
              background: "#f8fafc",
              borderBottom: "1px solid #e2e8f0",
              fontSize: "13px",
            }}
          >
            <label style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
              <input
                type="checkbox"
                aria-label="Lambda Mode"
                checked={lambdaMode}
                onChange={(e) => handleToggleLambdaMode(e.target.checked)}
              />
              <span>Lambda Mode</span>
            </label>
            {selectedVectors.filter(isSafeKey).map((vec) => {
              const draft = safeGet(lambdaDrafts, vec);
              const val = safeGet(lambdas, vec) ?? 1.0;
              return (
                <label
                  key={vec}
                  style={{ display: "flex", alignItems: "center", gap: "4px" }}
                >
                  <span>λ ({vec}):</span>
                  <input
                    type="number"
                    step="any"
                    aria-label={`Lambda for ${vec}`}
                    style={{ width: "76px", padding: "2px 6px" }}
                    value={draft !== undefined ? draft : String(val)}
                    onChange={(e) => handleLambdaInputChange(vec, e.target.value)}
                    onBlur={() => handleLambdaInputBlur(vec)}
                  />
                </label>
              );
            })}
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
                  value={maxTargetsInput}
                  onChange={(e) => {
                    const nextValue = e.target.value;
                    maxTargetsInputRef.current = nextValue;
                    setMaxTargetsInput(nextValue);
                  }}
                  onBlur={() => {
                    commitMaxTargetsInput();
                  }}
                />
              </label>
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
                            Collapse (%w):{" "}
                            <strong>{mode.collapseScore.toFixed(1)}%</strong> |{" "}
                            Active Blocked:{" "}
                            <strong>
                              {mode.activeBlockedCount ?? 0}/
                              {optimizerResult.activeNodeCount ??
                                optimizerResult.nodeCount}{" "}
                              ({(mode.activeBlockedPct ?? 0).toFixed(1)}%)
                            </strong>{" "}
                            | Targets: <strong>{mode.targetCount}</strong> |{" "}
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
                lambdaMode={lambdaMode}
                alertLoading={() => {}}
                impactResult={impactResult}
                impactLoading={impactLoading}
                impactError={impactError}
                blockedSeeds={blockedSeeds}
                blockedSeedVectorsMap={blockedSeedVectorsMap}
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
        </div>
      </div>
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
