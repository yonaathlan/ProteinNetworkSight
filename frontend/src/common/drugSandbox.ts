import { read, utils } from "xlsx";
import { ICustomGraphData } from "../@types/graphs";
import { ImpactResponse } from "../@types/impact";
import {
  DrugGroupsOptions,
  DrugGroupsResponse,
  DrugSandboxNodePayload,
  DrugSandboxOptions,
  DrugSandboxResponse,
  ResolveBarcodesRequest,
  ResolveBarcodesResponse,
} from "../@types/drugSandbox";
import { MAX_FILE_SIZE_BYTES } from "../Constants";
import { serverUrl } from "./GeneralCommon";
import { serializeGraphLinks } from "./impact";
import { filterEmptyRows, parseDelimitedText } from "./ingestion";
import { hasOwn, isSafeKey, safeSet } from "./safeObject";

export const DEFAULT_ERROR_LIMIT = 2.17667696445674;

function normalizeProcessToken(rawToken: string): {
  raw: string;
  unsigned: string;
} {
  const raw = rawToken.trim();
  const unsigned = raw.replace(/[+-]+$/, "").trim();
  return { raw, unsigned };
}

function resolveHeaderCaseInsensitive(
  candidate: string,
  vectorsHeaders: string[]
): string | null {
  if (!candidate) return null;
  if (vectorsHeaders.includes(candidate)) return candidate;
  const lower = candidate.toLowerCase();
  const ciMatches = vectorsHeaders.filter((h) => h.toLowerCase() === lower);
  return ciMatches.length === 1 ? ciMatches[0] : null;
}

function extractTrailingInteger(token: string): string | null {
  const match = /^[^\d]*(\d+)$/.exec(token);
  if (!match) return null;
  return match[1].replace(/^0+/, "") || "0";
}

/**
 * Maps a barcode/process token (e.g. "L3", "L3-", "P3", "J3+", "Process_3")
 * to a graph vector header in `vectorsHeaders`:
 * (a) Explicit `processToVector` mapping (if provided and resolves to a header),
 * (b) Exact / case-insensitive match against `vectorsHeaders`,
 * (c) Unique trailing numeric-index match via `/^[^\d]*(\d+)$/` on both token
 *     and vector header (fails closed if 0 or >1 headers share that index).
 */
export function mapProcessToVector(
  rawProcess: string,
  vectorsHeaders: string[],
  processToVector?: Record<string, string>
): string | null {
  if (
    !rawProcess ||
    !Array.isArray(vectorsHeaders) ||
    vectorsHeaders.length === 0
  ) {
    return null;
  }

  const uniqueHeaders = Array.from(new Set(vectorsHeaders));
  const { raw, unsigned } = normalizeProcessToken(rawProcess);
  if (!raw) return null;

  // (a) First honor any explicit process_to_vector mapping if provided
  if (processToVector && typeof processToVector === "object") {
    const candidates = unsigned && unsigned !== raw ? [raw, unsigned] : [raw];
    for (const key of candidates) {
      if (isSafeKey(key) && hasOwn(processToVector, key)) {
        const target = processToVector[key];
        if (typeof target === "string") {
          return resolveHeaderCaseInsensitive(target.trim(), uniqueHeaders);
        }
        return null;
      }
    }
    const lowerCandidates = candidates.map((c) => c.toLowerCase());
    for (const mapKey of Object.keys(processToVector)) {
      if (!isSafeKey(mapKey)) continue;
      if (lowerCandidates.includes(mapKey.toLowerCase())) {
        const target = processToVector[mapKey];
        if (typeof target === "string") {
          return resolveHeaderCaseInsensitive(target.trim(), uniqueHeaders);
        }
        return null;
      }
    }
  }

  // (b) Next try exact / case-insensitive match against vectorsHeaders
  const exactRaw = resolveHeaderCaseInsensitive(raw, uniqueHeaders);
  if (exactRaw) return exactRaw;
  if (unsigned && unsigned !== raw) {
    const exactUnsigned = resolveHeaderCaseInsensitive(unsigned, uniqueHeaders);
    if (exactUnsigned) return exactUnsigned;
  }

  // (c) Fallback to generic trailing numeric-index match if uniquely matched
  const tokenForIndex = unsigned || raw;
  const procIndex = extractTrailingInteger(tokenForIndex);
  if (procIndex === null) return null;

  const indexMatches = uniqueHeaders.filter(
    (header) => extractTrailingInteger(header.trim()) === procIndex
  );
  return indexMatches.length === 1 ? indexMatches[0] : null;
}

/**
 * Builds a fail-closed `process_to_vector` mapping from cohort process headers
 * to graph `vectorsHeaders`. Any process that maps ambiguously (shares a target
 * header with another unmapped process) is omitted.
 */
export function buildProcessToVectorMap(
  processes: string[],
  vectorsHeaders: string[],
  explicitMapping?: Record<string, string>
): Record<string, string> {
  const mapping: Record<string, string> = Object.create(null);
  if (!Array.isArray(processes) || !Array.isArray(vectorsHeaders)) {
    return mapping;
  }

  const candidateByProcess = new Map<string, string>();
  const targetCounts = new Map<string, number>();

  for (const proc of processes) {
    if (!isSafeKey(proc)) continue;
    const mapped = mapProcessToVector(proc, vectorsHeaders, explicitMapping);
    if (mapped) {
      candidateByProcess.set(proc, mapped);
      targetCounts.set(mapped, (targetCounts.get(mapped) ?? 0) + 1);
    }
  }

  candidateByProcess.forEach((target, proc) => {
    const isExplicit =
      explicitMapping !== undefined &&
      isSafeKey(proc) &&
      hasOwn(explicitMapping, proc);
    if (isExplicit || targetCounts.get(target) === 1) {
      safeSet(mapping, proc, target);
    }
  });

  return mapping;
}

export interface BuildSinglePatientPayloadParams {
  patientId: string;
  patientLambdas: Record<string, number>;
  rawPatientLambdas?: Record<string, number> | null;
  cohortProcesses?: string[];
  vectorsHeaders?: string[];
  explicitProcessToVector?: Record<string, string>;
  errorLimit: number;
}

/**
 * Builds a single-patient `POST /api/cohort/barcodes` payload whose `lambdas`
 * keys and `processes` array stay in the same namespace (preferring raw cohort
 * lambdas when available, or deriving `processes` from mapped lambda keys so
 * raw L/P names and mapped G names are never mixed).
 */
export function buildSinglePatientBarcodePayload(
  params: BuildSinglePatientPayloadParams
): {
  request: ResolveBarcodesRequest;
  resolvedMap: Record<string, string>;
  appliedProcessToVector: Record<string, string>;
} {
  const hasRawPatientLambdas =
    Boolean(params.rawPatientLambdas) &&
    Object.keys(params.rawPatientLambdas as Record<string, number>).length > 0;
  const rawSource = hasRawPatientLambdas
    ? (params.rawPatientLambdas as Record<string, number>)
    : params.patientLambdas;

  const cleanLambdas: Record<string, number> = Object.create(null);
  for (const key of Object.keys(rawSource ?? {})) {
    if (!isSafeKey(key)) {
      throw new Error(`Unsafe lambda process key '${key}' is not allowed.`);
    }
    const val = rawSource[key];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      throw new Error(
        `Invalid non-finite lambda value for process '${key}'.`
      );
    }
    safeSet(cleanLambdas, key, val);
  }

  const cohortProcs: string[] = [];
  if (Array.isArray(params.cohortProcesses)) {
    for (const proc of params.cohortProcesses) {
      if (!isSafeKey(proc)) {
        throw new Error(
          `Unsafe cohort process key '${String(proc)}' is not allowed.`
        );
      }
      cohortProcs.push(proc);
    }
  }

  const lambdaKeys = Object.keys(cleanLambdas);
  const cohortSet = new Set(cohortProcs);
  const allLambdaKeysInCohort =
    cohortProcs.length > 0 &&
    lambdaKeys.length > 0 &&
    lambdaKeys.every((k) => cohortSet.has(k));

  const cohortProcessToVector: Record<string, string> =
    cohortProcs.length > 0
      ? buildProcessToVectorMap(
          cohortProcs,
          params.vectorsHeaders ?? [],
          params.explicitProcessToVector
        )
      : Object.create(null);

  if (cohortProcs.length > 0 && lambdaKeys.length > 0 && !allLambdaKeysInCohort) {
    if (hasRawPatientLambdas) {
      const unexpected = lambdaKeys.filter((k) => !cohortSet.has(k));
      throw new Error(
        `Raw patient lambdas contain keys outside cohortProcesses: ${unexpected.join(", ")}.`
      );
    }

    const mappedVectorTargets = new Set(Object.values(cohortProcessToVector));
    const allLambdaKeysInMappedVectors =
      mappedVectorTargets.size > 0 &&
      lambdaKeys.every((k) => mappedVectorTargets.has(k));

    if (!allLambdaKeysInMappedVectors) {
      const unmapped = lambdaKeys.filter(
        (k) => !cohortSet.has(k) && !mappedVectorTargets.has(k)
      );
      const detail =
        unmapped.length > 0
          ? `unmapped keys: ${unmapped.join(", ")}`
          : `mixed cohort and vector keys: ${lambdaKeys.join(", ")}`;
      throw new Error(
        `Patient lambdas cannot mix namespaces or reference keys outside cohortProcesses (${cohortProcs.join(", ")}): ${detail}.`
      );
    }
  }

  const declaredProcesses = allLambdaKeysInCohort
    ? cohortProcs
    : lambdaKeys.length > 0
      ? lambdaKeys
      : undefined;

  const resolvedMap = buildProcessToVectorMap(
    declaredProcesses ?? lambdaKeys,
    params.vectorsHeaders ?? [],
    params.explicitProcessToVector
  );

  const appliedProcessToVector =
    cohortProcs.length > 0 && !allLambdaKeysInCohort
      ? cohortProcessToVector
      : resolvedMap;

  const request: ResolveBarcodesRequest = {
    patient_id: params.patientId,
    lambdas: cleanLambdas,
    error_limit: params.errorLimit,
    ...(declaredProcesses && declaredProcesses.length > 0
      ? { processes: declaredProcesses }
      : {}),
    ...(Object.keys(resolvedMap).length > 0
      ? { process_to_vector: resolvedMap }
      : {}),
  };

  return { request, resolvedMap, appliedProcessToVector };
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read cohort file."));
    reader.onload = (e) => {
      const result = e.target?.result;
      if (typeof result !== "string") {
        reject(new Error("Failed to read cohort file as text."));
        return;
      }
      resolve(result);
    };
    reader.readAsText(file);
  });
}

function readFileAsArrayBuffer(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read Excel cohort file."));
    reader.onload = (e) => {
      const result = e.target?.result;
      if (!(result instanceof ArrayBuffer)) {
        reject(new Error("Failed to read cohort file as binary buffer."));
        return;
      }
      resolve(result);
    };
    reader.readAsArrayBuffer(file);
  });
}

function parseFiniteCellNumber(cell: unknown, context: string): number {
  if (cell === null || cell === undefined || typeof cell === "boolean") {
    throw new Error(`Invalid non-numeric cell at ${context}`);
  }
  if (typeof cell === "number") {
    if (!Number.isFinite(cell)) {
      throw new Error(`Non-finite numeric value at ${context}`);
    }
    return cell;
  }
  if (typeof cell === "string") {
    const trimmed = cell.trim();
    if (trimmed === "") {
      throw new Error(`Empty lambda cell at ${context}`);
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      throw new Error(`Non-finite lambda value '${trimmed}' at ${context}`);
    }
    return parsed;
  }
  throw new Error(`Unsupported cell value at ${context}`);
}

/**
 * Parses a patient cohort L-matrix file (.csv, .tsv, or .xlsx) into validated
 * patient lambda records with prototype-pollution and finite-number checks.
 */
export async function parseLMatrixFile(file: File): Promise<{
  patients: Record<string, Record<string, number>>;
  processes: string[];
}> {
  if (!file) {
    throw new Error("No cohort file provided.");
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    throw new Error(
      `File exceeds maximum size of ${Math.round(MAX_FILE_SIZE_BYTES / (1024 * 1024))} MB.`
    );
  }

  const ext = file.name.split(".").pop()?.toLowerCase();
  if (!ext || !["csv", "tsv", "xlsx"].includes(ext)) {
    throw new Error(
      "Invalid cohort file format. Please upload a .csv, .tsv, or .xlsx file."
    );
  }

  let rawMatrix: unknown[][];
  if (ext === "xlsx") {
    const buf = await readFileAsArrayBuffer(file);
    const workbook = read(new Uint8Array(buf), { type: "array", dense: true });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) {
      throw new Error("Excel workbook contains no sheets.");
    }
    const worksheet = workbook.Sheets[firstSheetName];
    rawMatrix = utils.sheet_to_json(worksheet, {
      header: 1,
      defval: "",
    }) as unknown[][];
  } else {
    const text = await readFileAsText(file);
    const delimiter = ext === "tsv" ? "\t" : ",";
    rawMatrix = parseDelimitedText(text, delimiter);
  }

  const { headers, rows } = filterEmptyRows(rawMatrix);
  if (headers.length < 2) {
    throw new Error(
      "L-matrix must contain a patient ID column and at least one process column."
    );
  }
  if (rows.length < 1) {
    throw new Error("L-matrix must contain at least one patient row.");
  }

  const processes: string[] = [];
  const seenProcesses = new Set<string>();
  for (let colIdx = 1; colIdx < headers.length; colIdx++) {
    const proc = headers[colIdx];
    if (!proc) {
      throw new Error(`Empty process column header at column ${colIdx + 1}.`);
    }
    if (!isSafeKey(proc)) {
      throw new Error(`Unsafe process header '${proc}' is not allowed.`);
    }
    if (seenProcesses.has(proc)) {
      throw new Error(`Duplicate process header '${proc}' in L-matrix.`);
    }
    seenProcesses.add(proc);
    processes.push(proc);
  }

  const patients: Record<string, Record<string, number>> = Object.create(null);
  for (let rowIdx = 0; rowIdx < rows.length; rowIdx++) {
    const row = rows[rowIdx];
    const rawPid =
      row[0] === undefined || row[0] === null ? "" : String(row[0]).trim();
    if (!rawPid) {
      throw new Error(`Empty patient ID at row ${rowIdx + 2}.`);
    }
    if (!isSafeKey(rawPid)) {
      throw new Error(`Unsafe patient ID '${rawPid}' is not allowed.`);
    }
    if (hasOwn(patients, rawPid)) {
      throw new Error(`Duplicate patient ID '${rawPid}' in L-matrix.`);
    }

    const patientLambdas: Record<string, number> = Object.create(null);
    for (let pIdx = 0; pIdx < processes.length; pIdx++) {
      const proc = processes[pIdx];
      const val = parseFiniteCellNumber(
        row[pIdx + 1],
        `patient '${rawPid}', process '${proc}'`
      );
      safeSet(patientLambdas, proc, val);
    }
    safeSet(patients, rawPid, patientLambdas);
  }

  return { patients, processes };
}

function serializeSandboxNodes(
  nodes: ICustomGraphData["nodes"]
): DrugSandboxNodePayload[] {
  return (nodes ?? []).map((node) => {
    const entry: DrugSandboxNodePayload = {
      id: node.id,
      drug: Array.isArray(node.drug) ? node.drug : (node.drug ?? []),
    };
    if (node.string_name !== undefined) entry.string_name = node.string_name;
    if (node.size !== undefined) entry.size = node.size;
    if (node.overlapCount !== undefined) entry.overlapCount = node.overlapCount;
    if (node.activeVectors !== undefined) entry.activeVectors = node.activeVectors;
    if (node.vectorValues !== undefined) entry.vectorValues = node.vectorValues;
    if (node.signedSum !== undefined) entry.signedSum = node.signedSum;
    if (node.linksWeights !== undefined) entry.linksWeights = node.linksWeights;
    if (node.isActive !== undefined) entry.isActive = node.isActive;
    return entry;
  });
}

async function parseErrorResponse(
  response: Response,
  fallbackPrefix: string
): Promise<never> {
  let errMsg = `${fallbackPrefix} (status ${response.status})`;
  try {
    const errBody = await response.json();
    if (errBody && typeof errBody.error === "string") {
      errMsg = errBody.error;
    }
  } catch {
    // ignore non-JSON error body
  }
  throw new Error(errMsg);
}

/**
 * Calls POST /api/cohort/barcodes to resolve a cohort, single patient, or barcode string.
 */
export async function resolveCohortBarcodes<
  T extends ResolveBarcodesResponse = ResolveBarcodesResponse,
>(payload: ResolveBarcodesRequest, signal?: AbortSignal): Promise<T> {
  const response = await fetch(serverUrl + "cohort/barcodes", {
    mode: "cors",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    return parseErrorResponse(response, "Cohort barcode resolution failed");
  }

  return (await response.json()) as T;
}

/**
 * Calls POST /api/drugs/groups to compute grouped drugs and the minimal combination.
 */
export async function fetchDrugGroups(
  graphData: ICustomGraphData,
  options?: DrugGroupsOptions,
  signal?: AbortSignal
): Promise<DrugGroupsResponse> {
  const payload: Record<string, unknown> = {
    nodes: serializeSandboxNodes(graphData.nodes ?? []),
    links: serializeGraphLinks(graphData.links ?? []),
    drugs: graphData.drugs ?? {},
  };

  if (options?.propagation_mode !== undefined) {
    payload.propagation_mode = options.propagation_mode;
  }
  if (options?.gamma !== undefined) payload.gamma = options.gamma;
  if (options?.min_impact !== undefined) payload.min_impact = options.min_impact;
  if (options?.max_hops !== undefined) payload.max_hops = options.max_hops;
  if (options?.tolerance_pct !== undefined) {
    payload.tolerance_pct = options.tolerance_pct;
  }
  if (options?.compute_minimal !== undefined) {
    payload.compute_minimal = options.compute_minimal;
  }
  if (options?.protein_aliases !== undefined) {
    payload.protein_aliases = options.protein_aliases;
  }
  if (options?.upstream_map !== undefined) {
    payload.upstream_map = options.upstream_map;
  }

  const response = await fetch(serverUrl + "drugs/groups", {
    mode: "cors",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    return parseErrorResponse(response, "Drug group analysis failed");
  }

  return (await response.json()) as DrugGroupsResponse;
}

/**
 * Calls POST /api/drugs/sandbox to simulate toggling a subset of drug groups.
 */
export async function simulateDrugSandbox(
  graphData: ICustomGraphData,
  selectedGroupIds: string[],
  options?: DrugSandboxOptions,
  signal?: AbortSignal
): Promise<DrugSandboxResponse> {
  const payload: Record<string, unknown> = {
    nodes: serializeSandboxNodes(graphData.nodes ?? []),
    links: serializeGraphLinks(graphData.links ?? []),
    drugs: graphData.drugs ?? {},
    selected_group_ids: selectedGroupIds,
  };

  if (options?.selected_drug_ids !== undefined) {
    payload.selected_drug_ids = options.selected_drug_ids;
  }
  if (options?.propagation_mode !== undefined) {
    payload.propagation_mode = options.propagation_mode;
  }
  if (options?.gamma !== undefined) payload.gamma = options.gamma;
  if (options?.min_impact !== undefined) payload.min_impact = options.min_impact;
  if (options?.max_hops !== undefined) payload.max_hops = options.max_hops;
  if (options?.protein_aliases !== undefined) {
    payload.protein_aliases = options.protein_aliases;
  }
  if (options?.upstream_map !== undefined) {
    payload.upstream_map = options.upstream_map;
  }

  const response = await fetch(serverUrl + "drugs/sandbox", {
    mode: "cors",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    return parseErrorResponse(response, "Drug sandbox simulation failed");
  }

  return (await response.json()) as DrugSandboxResponse;
}

/**
 * Adapts a DrugSandboxResponse into an ImpactResponse for Cytoscapejs cascade rendering.
 */
export function toImpactResponseFromSandbox(
  res: DrugSandboxResponse
): ImpactResponse {
  return {
    seeds: res.seeds,
    params: res.params,
    collapseScore: res.collapseScore,
    impactedCount: res.impactedCount,
    activeBlockedCount: res.activeBlockedCount,
    totalActiveCount: res.totalActiveCount,
    activeBlockedPct: res.activeBlockedPct,
    totalActiveWeight: res.totalActiveWeight,
    impactedWeight: res.impactedWeight,
    hops: res.hops,
    impactedByNode: res.impactedByNode,
  };
}
