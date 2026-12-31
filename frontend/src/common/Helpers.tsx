import { GraphDataMem, ICustomGraphData } from "../@types/graphs";
import { makePostRequest } from "../common/PostRequest";
import { set, getMany } from "idb-keyval";
import {
  INamesStringMap,
  threshMap,
  Missing,
  MissingItem,
  NormalizationMethod,
  NormalizationParams,
  NormalizationParamsSignature,
} from "../@types/global";
import { MAX_NODES_PER_GRAPH, NO_STRING_ID } from "../Constants";
import {
  filterIndicesByThreshold,
  getNormalizationSignature,
  isNormalizationSignatureEqual,
  recoverRawValue,
} from "./normalization";
import { getSuperpositionKey } from "./superposition";
import { hasOwn, isSafeKey, safeGet, safeSet } from "./safeObject";

export const isGraphMemValuesValid = (
  graphData: ICustomGraphData | null,
  memThresholds: threshMap | undefined,
  selectedThresholds: threshMap,
  missingNodes: { orgName: string; value: number }[],
  namesStringMap: INamesStringMap,
  memScoreThreshold?: number,
  selectedScoreThreshold?: number,
  memNormalizationParams?: NormalizationParamsSignature,
  selectedNormalizationParams?: NormalizationParamsSignature,
  memLambdaMode?: boolean,
  selectedLambdaMode?: boolean,
  memLambdaVal?: number,
  selectedLambdaVal?: number,
  memCacheVersion?: number,
  expectedCacheVersion?: number
): boolean => {
  if (!graphData || !memThresholds) return false;
  if (
    expectedCacheVersion !== undefined &&
    memCacheVersion !== undefined &&
    memCacheVersion !== expectedCacheVersion
  ) {
    return false;
  }
  if (
    memThresholds.pos !== selectedThresholds.pos ||
    memThresholds.neg !== selectedThresholds.neg
  ) {
    return false;
  }
  if (
    selectedScoreThreshold !== undefined &&
    memScoreThreshold !== selectedScoreThreshold
  ) {
    return false;
  }
  if (
    selectedNormalizationParams !== undefined &&
    !isNormalizationSignatureEqual(
      memNormalizationParams,
      selectedNormalizationParams
    )
  ) {
    return false;
  }
  if (selectedLambdaMode !== undefined) {
    if (Boolean(memLambdaMode) !== selectedLambdaMode) {
      return false;
    }
    if (selectedLambdaMode) {
      if (
        expectedCacheVersion !== undefined &&
        memCacheVersion !== expectedCacheVersion
      ) {
        return false;
      }
      const memLam =
        memLambdaVal !== undefined && Number.isFinite(memLambdaVal)
          ? memLambdaVal
          : 1.0;
      const selLam =
        selectedLambdaVal !== undefined && Number.isFinite(selectedLambdaVal)
          ? selectedLambdaVal
          : 1.0;
      if (memLam !== selLam) {
        return false;
      }
    }
  }

  for (const missingNode of missingNodes) {
    if (safeGet(namesStringMap, missingNode.orgName)?.stringId !== NO_STRING_ID) {
      return false;
    }
  }

  for (const node of graphData.nodes) {
    if (safeGet(namesStringMap, node.id)?.stringId === NO_STRING_ID) {
      return false;
    }
  }
  return true;
};

export async function getGraphOfVector(
  header: string,
  thresholds: threshMap,
  scoreThreshold: number,
  ignoreMissing: boolean,
  handleData: (jsonString: string) => void,
  handleError?: (error: string) => void,
  normalization: NormalizationMethod = "none",
  normalizationParams?: NormalizationParams,
  lambdaMode: boolean = false,
  lambdaVal: number = 1.0
): Promise<GraphDataMem | number> {
  const effectiveLambda = Number.isFinite(lambdaVal) ? lambdaVal : 1.0;
  const [val, namesStringMap, suggestionsObj] = await getMany([
    header + "_graph",
    "namesStringMap",
    "suggestionsObj",
  ]);

  const selectedNormSig = getNormalizationSignature(
    normalization,
    normalizationParams
  );

  if (
    val &&
    isGraphMemValuesValid(
      val.graphData,
      val.thresholds,
      thresholds,
      val.missingNodes,
      namesStringMap as INamesStringMap,
      val.scoreThreshold,
      scoreThreshold,
      val.normalizationParams,
      selectedNormSig,
      val.lambdaMode,
      lambdaMode,
      val.lambdaVal,
      effectiveLambda,
      val.cacheVersion,
      2
    )
  ) {
    return {
      graphData: val.graphData as ICustomGraphData,
      missingNodes: val.missingNodes as Missing,
      alternatives: val.alternatives as [string, string][],
    };
  }

  const [values_arr, ids_arr] = (await getMany([
    header + "_data",
    "proteinsNames",
  ])) as [Float64Array | number[] | undefined, string[] | undefined];

  if (
    !values_arr ||
    typeof values_arr.length !== "number" ||
    !Array.isArray(ids_arr) ||
    !namesStringMap ||
    typeof namesStringMap !== "object"
  ) {
    handleError?.("Missing required vector or protein data in IndexedDB.");
    return { graphData: null, missingNodes: [], alternatives: [] };
  }

  const idsList: number[] = [];
  const stringNames: string[] = [];
  const proteins: string[] = [];
  const missing: Missing = [];
  const alternatives: [string, string][] = [];
  const clean_values_map: { [key: string]: number } = Object.create(null);

  const passingIndices = filterIndicesByThreshold(values_arr, thresholds);
  const seen = new Set<string>();
  const nameMap = namesStringMap as INamesStringMap;

  for (let k = 0; k < passingIndices.length; k++) {
    const idx = passingIndices[k];
    if (idx < 0 || idx >= ids_arr.length || idx >= values_arr.length) {
      continue;
    }
    const orgName = ids_arr[idx];
    const value = values_arr[idx];
    if (!Number.isFinite(value) || !isSafeKey(orgName) || seen.has(orgName)) {
      continue;
    }
    const nameInfo = safeGet(nameMap, orgName);
    if (!nameInfo) {
      continue;
    }
    seen.add(orgName);

    const { stringName, stringId } = nameInfo;
    if (stringId === NO_STRING_ID) {
      missing.push({ orgName, value } as MissingItem);
    } else {
      const altMatchMap = suggestionsObj?.alternative_match as
        | { [key: string]: { [key: string]: number } }
        | undefined;
      const suggestions = safeGet(altMatchMap, orgName);
      if (suggestions && Object.keys(suggestions)[0] == stringName) {
        alternatives.push([orgName, stringName]);
      }
      idsList.push(stringId);
      stringNames.push(stringName);
      proteins.push(orgName);
      safeSet(clean_values_map, orgName, value);
    }
  }

  if (idsList.length > MAX_NODES_PER_GRAPH && !ignoreMissing) {
    return idsList.length;
  }

  try {
    await set(header + "_graph", {
      graphData: null,
      thresholds: { ...thresholds } as threshMap,
      scoreThreshold,
      normalization,
      normalizationParams: selectedNormSig,
      lambdaMode,
      lambdaVal: effectiveLambda,
      cacheVersion: 2,
      missingNodes: missing,
      alternatives,
    });
  } catch (err) {
    handleError?.(err instanceof Error ? err.message : String(err));
    return { graphData: null, missingNodes: missing, alternatives };
  }

  const body: {
    values_map: { [key: string]: number };
    thresh_pos: number;
    thresh_neg: number;
    score_thresh: number;
    proteins: string[];
    ids: number[];
    string_names: string[];
    lambda_mode: boolean;
    lambda?: number;
  } = {
    values_map: clean_values_map,
    thresh_pos: thresholds.pos,
    thresh_neg: thresholds.neg,
    score_thresh: scoreThreshold,
    proteins,
    ids: idsList,
    string_names: stringNames,
    lambda_mode: lambdaMode,
  };
  if (lambdaMode) {
    body.lambda = effectiveLambda;
  }

  makePostRequest(JSON.stringify(body), "graphs", handleData, handleError);
  return { graphData: null, missingNodes: missing, alternatives };
}

export async function getSuperposedGraph(
  vectors: string[],
  thresholdsMap: { [vector: string]: threshMap },
  normalizationMap: { [vector: string]: NormalizationMethod },
  normalizationParamsMap: { [vector: string]: NormalizationParams },
  scoreThreshold: number,
  ignoreMissing: boolean,
  handleData: (jsonString: string) => void,
  handleError?: (error: string) => void,
  lambdaMode: boolean = false,
  lambdasMap: { [vector: string]: number } = {}
): Promise<GraphDataMem | number> {
  const uniqueVectors = Array.from(new Set(vectors)).filter(isSafeKey);
  const cacheKey = getSuperpositionKey(uniqueVectors);

  const selectedNormSigs: { [v: string]: NormalizationParamsSignature } =
    Object.create(null);
  for (const v of uniqueVectors) {
    safeSet(
      selectedNormSigs,
      v,
      getNormalizationSignature(
        safeGet(normalizationMap, v) ?? "none",
        safeGet(normalizationParamsMap, v)
      )
    );
  }

  const [cachedVal, initialNameMap] = await getMany([
    cacheKey + "_graph",
    "namesStringMap",
  ]);

  const isCachedValid = (): boolean => {
    if (!cachedVal || !cachedVal.graphData) return false;
    if (
      cachedVal.cacheVersion !== undefined &&
      cachedVal.cacheVersion !== 2
    ) {
      return false;
    }
    if (lambdaMode && cachedVal.cacheVersion !== 2) return false;
    if (cachedVal.scoreThreshold !== scoreThreshold) return false;
    if (Boolean(cachedVal.lambdaMode) !== lambdaMode) return false;
    if (Object.keys(cachedVal.thresholds ?? {}).length !== uniqueVectors.length) {
      return false;
    }
    for (const v of uniqueVectors) {
      const memThresh = safeGet(
        cachedVal.thresholds as Record<string, threshMap> | undefined,
        v
      );
      const selThresh = safeGet(thresholdsMap, v);
      if (!memThresh || !selThresh || memThresh.pos !== selThresh.pos || memThresh.neg !== selThresh.neg) {
        return false;
      }
      if (
        (safeGet(
          cachedVal.normalization as Record<string, NormalizationMethod> | undefined,
          v
        ) ?? "none") !== (safeGet(normalizationMap, v) ?? "none")
      ) {
        return false;
      }
      if (
        !isNormalizationSignatureEqual(
          safeGet(
            cachedVal.normalizationParams as
              | Record<string, NormalizationParamsSignature>
              | undefined,
            v
          ),
          safeGet(selectedNormSigs, v)
        )
      ) {
        return false;
      }
      if (lambdaMode) {
        const rawSelLam = safeGet(lambdasMap, v);
        const selLam =
          rawSelLam !== undefined && Number.isFinite(rawSelLam)
            ? rawSelLam
            : 1.0;
        const rawMemLam = safeGet(
          cachedVal.lambdas as Record<string, number> | undefined,
          v
        );
        const memLam =
          rawMemLam !== undefined && Number.isFinite(rawMemLam)
            ? rawMemLam
            : 1.0;
        if (memLam !== selLam) {
          return false;
        }
      }
    }
    const nameMap = initialNameMap as INamesStringMap;
    for (const missingNode of cachedVal.missingNodes ?? []) {
      if (safeGet(nameMap, missingNode.orgName)?.stringId !== NO_STRING_ID) {
        return false;
      }
    }
    for (const node of cachedVal.graphData.nodes ?? []) {
      if (safeGet(nameMap, node.id)?.stringId === NO_STRING_ID) {
        return false;
      }
    }
    return true;
  };

  if (isCachedValid()) {
    return {
      graphData: cachedVal.graphData as ICustomGraphData,
      missingNodes: cachedVal.missingNodes as Missing,
      alternatives: cachedVal.alternatives as [string, string][],
    };
  }

  const fetched = await getMany([
    ...uniqueVectors.map((v) => v + "_data"),
    "proteinsNames",
    "namesStringMap",
    "suggestionsObj",
  ]);

  const vecCount = uniqueVectors.length;
  const proteinsNames = fetched[vecCount] as string[] | undefined;
  const namesStringMap = fetched[vecCount + 1] as INamesStringMap | undefined;
  const suggestionsObj = fetched[vecCount + 2];

  const hasAnyVectorData = uniqueVectors.some((_, vi) => {
    const arr = fetched[vi] as Float64Array | number[] | undefined;
    return Boolean(arr && typeof arr.length === "number");
  });
  if (
    !hasAnyVectorData ||
    !Array.isArray(proteinsNames) ||
    !namesStringMap ||
    typeof namesStringMap !== "object"
  ) {
    handleError?.("Missing required superposition data in IndexedDB.");
    return { graphData: null, missingNodes: [], alternatives: [] };
  }

  const passingByProtein = new Map<
    string,
    { triggeredVectors: string[]; values: { [v: string]: number } }
  >();

  for (let vi = 0; vi < vecCount; vi++) {
    const v = uniqueVectors[vi];
    const dataArr = fetched[vi] as Float64Array | number[] | undefined;
    const thresh = safeGet(thresholdsMap, v);
    if (!dataArr || typeof dataArr.length !== "number" || !thresh) continue;

    const passingIndices = filterIndicesByThreshold(dataArr, thresh);
    for (let k = 0; k < passingIndices.length; k++) {
      const idx = passingIndices[k];
      if (idx < 0 || idx >= proteinsNames.length || idx >= dataArr.length) {
        continue;
      }
      const orgName = proteinsNames[idx];
      const val = dataArr[idx];
      if (!Number.isFinite(val) || !isSafeKey(orgName) || !hasOwn(namesStringMap, orgName)) continue;

      let entry = passingByProtein.get(orgName);
      if (!entry) {
        const valuesObj: { [v: string]: number } = Object.create(null);
        safeSet(valuesObj, v, val);
        entry = { triggeredVectors: [v], values: valuesObj };
        passingByProtein.set(orgName, entry);
      } else if (!hasOwn(entry.values, v)) {
        entry.triggeredVectors.push(v);
        safeSet(entry.values, v, val);
      }
    }
  }

  const idsList: number[] = [];
  const stringNames: string[] = [];
  const proteins: string[] = [];
  const missing: Missing = [];
  const alternatives: [string, string][] = [];

  const vectorsPayload: {
    [v: string]: {
      values_map: { [orgName: string]: number };
      thresh_pos: number;
      thresh_neg: number;
      lambda?: number;
    };
  } = Object.create(null);
  const rawValuesPayload: { [v: string]: { [orgName: string]: number } } =
    Object.create(null);
  const cachedThresholds: { [v: string]: threshMap } = Object.create(null);
  const cachedNorms: { [v: string]: NormalizationMethod } = Object.create(null);
  const cachedLambdas: { [v: string]: number } = Object.create(null);

  for (const v of uniqueVectors) {
    const vThresh = safeGet(thresholdsMap, v);
    if (!vThresh) continue;
    const rawLam = safeGet(lambdasMap, v);
    const effLam = rawLam !== undefined && Number.isFinite(rawLam) ? rawLam : 1.0;
    const vecEntry: {
      values_map: { [orgName: string]: number };
      thresh_pos: number;
      thresh_neg: number;
      lambda?: number;
    } = {
      values_map: Object.create(null),
      thresh_pos: vThresh.pos,
      thresh_neg: vThresh.neg,
    };
    if (lambdaMode) {
      vecEntry.lambda = effLam;
    }
    safeSet(vectorsPayload, v, vecEntry);
    safeSet(rawValuesPayload, v, Object.create(null));
    safeSet(cachedThresholds, v, { ...vThresh });
    safeSet(cachedNorms, v, safeGet(normalizationMap, v) ?? "none");
    safeSet(cachedLambdas, v, effLam);
  }

  passingByProtein.forEach((entry, orgName) => {
    const nameInfo = safeGet(namesStringMap, orgName);
    if (!nameInfo) return;
    const { stringName, stringId } = nameInfo;
    if (stringId === NO_STRING_ID) {
      const firstVec = entry.triggeredVectors[0];
      missing.push({
        orgName,
        value: safeGet(entry.values, firstVec) ?? 0,
        vectors: entry.triggeredVectors,
      });
      return;
    }

    const altMatchMap = suggestionsObj?.alternative_match as
      | { [key: string]: { [key: string]: number } }
      | undefined;
    const suggestions = safeGet(altMatchMap, orgName);
    if (suggestions && Object.keys(suggestions)[0] == stringName) {
      alternatives.push([orgName, stringName]);
    }

    idsList.push(stringId);
    stringNames.push(stringName);
    proteins.push(orgName);

    for (let i = 0; i < entry.triggeredVectors.length; i++) {
      const v = entry.triggeredVectors[i];
      const normVal = safeGet(entry.values, v);
      if (normVal === undefined) continue;
      const vecCfg = safeGet(vectorsPayload, v);
      if (vecCfg) {
        safeSet(vecCfg.values_map, orgName, normVal);
      }
      const rawMap = safeGet(rawValuesPayload, v);
      if (rawMap) {
        safeSet(
          rawMap,
          orgName,
          recoverRawValue(normVal, safeGet(normalizationParamsMap, v))
        );
      }
    }
  });

  if (idsList.length > MAX_NODES_PER_GRAPH && !ignoreMissing) {
    return idsList.length;
  }

  try {
    await set(cacheKey + "_graph", {
      graphData: null,
      thresholds: cachedThresholds,
      scoreThreshold,
      normalization: cachedNorms,
      normalizationParams: selectedNormSigs,
      lambdaMode,
      lambdas: cachedLambdas,
      cacheVersion: 2,
      missingNodes: missing,
      alternatives,
    });
  } catch (err) {
    handleError?.(err instanceof Error ? err.message : String(err));
    return { graphData: null, missingNodes: missing, alternatives };
  }

  const body = {
    selected_vectors: uniqueVectors,
    vectors: vectorsPayload,
    raw_values: rawValuesPayload,
    score_thresh: scoreThreshold,
    lambda_mode: lambdaMode,
    proteins,
    ids: idsList,
    string_names: stringNames,
  };

  makePostRequest(JSON.stringify(body), "superpose", handleData, handleError);
  return { graphData: null, missingNodes: missing, alternatives };
}

export const getMod = (name: string) => {
  const parts = name.split("_");
  return parts.length > 1 ? "_" + parts[parts.length - 1] : "";
};
