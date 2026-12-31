"""Database-free patient cohort L-matrix ingestion, canonical barcodes, and cache-aside resolver."""

from __future__ import annotations

from collections import OrderedDict
import csv
import hashlib
import io
import json
import math
import re
import threading
from typing import Callable

import numpy as np
import pandas as pd

from src.graph_data import _parse_finite_float

DEFAULT_ERROR_LIMIT: float = 2.17667696445674
STEADY_STATE_BARCODE: str = "STEADY_STATE"
MAX_COHORT_PATIENTS: int = 50_000
MAX_COHORT_PROCESSES: int = 100
MAX_PATIENT_ID_LEN: int = 128
MAX_PROCESS_NAME_LEN: int = 128
MAX_L_MATRIX_CELLS: int = 500_000
MAX_L_MATRIX_TEXT_BYTES: int = 20 * 1024 * 1024
DEFAULT_BARCODE_CACHE_MAXSIZE: int = 4096

_TRAILING_DIGITS_RE = re.compile(r"^([A-Za-z_.-]+?)(\d+)$")
_CACHE_ENTRY_KEYS: tuple[str, ...] = (
    "barcode",
    "isSteadyState",
    "activeVectors",
    "activeProcesses",
    "unitLambdas",
)


def validate_error_limit(raw_el) -> float:
    """Validate and normalize the activity threshold (error_limit > 0)."""
    if raw_el is None:
        return DEFAULT_ERROR_LIMIT
    el = _parse_finite_float(raw_el, "error_limit")
    if el <= 0.0:
        raise ValueError("error_limit must be > 0.0")
    return el


def _canonical_process_sort_key(name: str) -> tuple[str, int, str]:
    """Natural sort key so numbered processes like P2/G2 order before P10/G10."""
    match = _TRAILING_DIGITS_RE.match(name)
    if match:
        prefix, digits = match.group(1), match.group(2)
        return (prefix.lower(), int(digits), name)
    return (name.lower(), -1, name)


def _validate_process_name(name, field_name: str = "process name") -> str:
    """Validate a process identifier, rejecting NUL bytes and barcode token delimiters."""
    if not isinstance(name, str):
        raise ValueError(f"{field_name} must be a string")
    if "\x00" in name:
        raise ValueError(f"{field_name} must not contain NUL bytes")
    trimmed = name.strip()
    if not trimmed:
        raise ValueError(f"{field_name} must be a non-empty string")
    if len(trimmed) > MAX_PROCESS_NAME_LEN:
        raise ValueError(
            f"{field_name} exceeds maximum allowed length of {MAX_PROCESS_NAME_LEN}"
        )
    if "|" in trimmed or trimmed.endswith(("+", "-")):
        raise ValueError(
            f"{field_name} must not contain '|' or end with '+' or '-'"
        )
    return trimmed


def _validate_patient_id(pid) -> str:
    """Validate a patient identifier, rejecting NUL bytes, booleans, floats, and blanks."""
    if pid is None or isinstance(pid, (bool, float)):
        raise ValueError("patient_id must be a non-empty string or integer")
    if isinstance(pid, int):
        pid_str = str(pid)
    elif isinstance(pid, str):
        pid_str = pid
    else:
        raise ValueError("patient_id must be a non-empty string or integer")
    if "\x00" in pid_str:
        raise ValueError("patient_id must not contain NUL bytes")
    trimmed = pid_str.strip()
    if not trimmed:
        raise ValueError("patient_id must be a non-empty string")
    if len(trimmed) > MAX_PATIENT_ID_LEN:
        raise ValueError(
            f"patient_id exceeds maximum allowed length of {MAX_PATIENT_ID_LEN}"
        )
    return trimmed


def validate_process_to_vector(raw_map: dict | None) -> dict[str, str]:
    """Validate an optional process_name -> graph_vector_name mapping."""
    if raw_map is None:
        return {}
    if not isinstance(raw_map, dict):
        raise ValueError("process_to_vector must be a JSON object")
    if len(raw_map) > MAX_COHORT_PROCESSES:
        raise ValueError(
            f"process_to_vector exceeds maximum allowed entries of {MAX_COHORT_PROCESSES}"
        )
    validated: dict[str, str] = {}
    for raw_proc, raw_vec in raw_map.items():
        proc = _validate_process_name(raw_proc, "process_to_vector key")
        if proc in validated:
            raise ValueError(f"Duplicate process key '{proc}' in process_to_vector")
        if not isinstance(raw_vec, str):
            raise ValueError(f"process_to_vector['{proc}'] must be a string")
        if "\x00" in raw_vec:
            raise ValueError(f"process_to_vector['{proc}'] must not contain NUL bytes")
        vec = raw_vec.strip()
        if not vec:
            raise ValueError(f"process_to_vector['{proc}'] must be a non-empty string")
        if len(vec) > MAX_PROCESS_NAME_LEN:
            raise ValueError(
                f"process_to_vector['{proc}'] exceeds maximum allowed length of {MAX_PROCESS_NAME_LEN}"
            )
        validated[proc] = vec
    return validated


def _validate_process_list(raw_processes, field_name: str = "processes") -> list[str]:
    """Validate an explicit list of unique process names."""
    if not isinstance(raw_processes, list) or len(raw_processes) == 0:
        raise ValueError(f"{field_name} must be a non-empty list of process names")
    if len(raw_processes) > MAX_COHORT_PROCESSES:
        raise ValueError(
            f"{field_name} exceeds maximum allowed length of {MAX_COHORT_PROCESSES}"
        )
    seen: set[str] = set()
    cleaned: list[str] = []
    for raw_proc in raw_processes:
        proc = _validate_process_name(raw_proc, f"{field_name} element")
        if proc in seen:
            raise ValueError(f"Duplicate process '{proc}' in {field_name}")
        seen.add(proc)
        cleaned.append(proc)
    return cleaned


def _validate_lambdas_dict(raw_lambdas) -> dict[str, float]:
    """Validate a non-empty process -> finite float lambda dictionary."""
    if not isinstance(raw_lambdas, dict) or len(raw_lambdas) == 0:
        raise ValueError("lambdas must be a non-empty JSON object")
    if len(raw_lambdas) > MAX_COHORT_PROCESSES:
        raise ValueError(
            f"lambdas exceeds maximum allowed entries of {MAX_COHORT_PROCESSES}"
        )
    cleaned: dict[str, float] = {}
    for raw_proc, raw_val in raw_lambdas.items():
        proc = _validate_process_name(raw_proc, "lambdas key")
        if proc in cleaned:
            raise ValueError(f"Duplicate process '{proc}' in lambdas")
        cleaned[proc] = _parse_finite_float(raw_val, f"lambdas['{proc}']")
    return cleaned


def compute_barcode(
    lambdas: dict[str, float],
    error_limit: float = DEFAULT_ERROR_LIMIT,
    process_order: list[str] | None = None,
    process_to_vector: dict[str, str] | None = None,
) -> tuple[str, list[dict]]:
    """Compute a patient's canonical sign barcode and active process descriptors."""
    el = validate_error_limit(error_limit)
    p2v = validate_process_to_vector(process_to_vector)
    clean_lambdas = _validate_lambdas_dict(lambdas)

    if process_order is not None:
        ordered_procs = _validate_process_list(process_order, "process_order")
        if set(ordered_procs) != set(clean_lambdas.keys()):
            raise ValueError(
                "process_order must contain the exact set of processes in lambdas"
            )
    else:
        ordered_procs = sorted(clean_lambdas.keys(), key=_canonical_process_sort_key)

    tokens: list[str] = []
    active_processes: list[dict] = []
    for proc in ordered_procs:
        val = clean_lambdas[proc]
        if abs(val) > el:
            sign = "+" if val > 0.0 else "-"
            vector = p2v.get(proc, proc)
            tokens.append(f"{proc}{sign}")
            active_processes.append(
                {
                    "process": proc,
                    "vector": vector,
                    "sign": sign,
                    "lambda": val,
                    "absLambda": abs(val),
                }
            )

    if not tokens:
        return STEADY_STATE_BARCODE, []
    return "|".join(tokens), active_processes


def parse_barcode_string(
    barcode: str,
    process_to_vector: dict[str, str] | None = None,
) -> tuple[str, list[dict]]:
    """Parse and canonicalize a sign barcode string into patient-independent descriptors."""
    p2v = validate_process_to_vector(process_to_vector)
    if not isinstance(barcode, str):
        raise ValueError("barcode must be a string")
    if "\x00" in barcode:
        raise ValueError("barcode must not contain NUL bytes")
    trimmed = barcode.strip()
    if not trimmed:
        raise ValueError("barcode must be a non-empty string")
    if trimmed == STEADY_STATE_BARCODE:
        return STEADY_STATE_BARCODE, []

    raw_tokens = trimmed.split("|")
    parsed: list[tuple[str, str]] = []
    seen: set[str] = set()
    for raw_token in raw_tokens:
        token = raw_token.strip()
        if len(token) < 2 or token[-1] not in ("+", "-"):
            raise ValueError(f"Malformed barcode token '{raw_token}'")
        proc = _validate_process_name(token[:-1], "barcode process")
        sign = token[-1]
        if proc in seen:
            raise ValueError(f"Duplicate process '{proc}' in barcode")
        seen.add(proc)
        parsed.append((proc, sign))

    parsed.sort(key=lambda item: _canonical_process_sort_key(item[0]))
    canonical_barcode = "|".join(f"{proc}{sign}" for proc, sign in parsed)
    active_processes = [
        {
            "process": proc,
            "vector": p2v.get(proc, proc),
            "sign": sign,
            "canonicalLambda": 1.0 if sign == "+" else -1.0,
        }
        for proc, sign in parsed
    ]
    return canonical_barcode, active_processes


def _compute_unit_lambdas(active_processes: list[dict]) -> dict[str, float]:
    """
    Derive deterministic sign-based unit lambdas (+1.0 or -1.0) per mapped vector.

    Collision rule when multiple active processes map to the same vector key via
    ``process_to_vector``:
      1. Sum ``canonicalLambda`` (+1.0 / -1.0) across all active processes mapped
         to that vector (majority sign wins: net > 0 -> +1.0, net < 0 -> -1.0).
      2. If the net sum is exactly 0.0 (an even split between + and -), break the
         tie using the canonically first active process in
         ``_canonical_process_sort_key`` order.
    Because ``active_processes`` is already ordered canonically, the output is
    always +1.0 or -1.0 and independent of raw input token ordering.
    """
    ordered = sorted(
        active_processes,
        key=lambda item: _canonical_process_sort_key(item["process"]),
    )
    net_by_vec: dict[str, float] = {}
    first_by_vec: dict[str, float] = {}
    for entry in ordered:
        vec = entry["vector"]
        unit_val = float(entry["canonicalLambda"])
        if vec not in first_by_vec:
            first_by_vec[vec] = unit_val
            net_by_vec[vec] = unit_val
        else:
            net_by_vec[vec] += unit_val

    unit_lambdas: dict[str, float] = {}
    for vec, net_val in net_by_vec.items():
        if net_val > 0.0:
            unit_lambdas[vec] = 1.0
        elif net_val < 0.0:
            unit_lambdas[vec] = -1.0
        else:
            unit_lambdas[vec] = first_by_vec[vec]
    return unit_lambdas


def _build_patient_independent_payload(
    canonical_barcode: str,
    parsed_active: list[dict],
) -> dict:
    """Build strictly patient-independent barcode descriptor payload for caching."""
    active_vectors = list(dict.fromkeys(entry["vector"] for entry in parsed_active))
    unit_lambdas = _compute_unit_lambdas(parsed_active)
    return {
        "barcode": canonical_barcode,
        "isSteadyState": canonical_barcode == STEADY_STATE_BARCODE,
        "activeVectors": active_vectors,
        "activeProcesses": [dict(entry) for entry in parsed_active],
        "unitLambdas": unit_lambdas,
    }


def _clone_cached_barcode_entry(entry: dict) -> dict:
    """Return a defensive deep copy of strictly patient-independent cache fields."""
    if not isinstance(entry, dict):
        raise ValueError("Cached barcode payload must be a dict")
    missing = [k for k in _CACHE_ENTRY_KEYS if k not in entry]
    if missing:
        raise ValueError(f"Cached barcode payload missing required keys: {missing}")

    cloned_procs = []
    for item in entry["activeProcesses"]:
        cloned_procs.append(
            {
                "process": str(item["process"]),
                "vector": str(item["vector"]),
                "sign": str(item["sign"]),
                "canonicalLambda": float(item["canonicalLambda"]),
            }
        )
    return {
        "barcode": str(entry["barcode"]),
        "isSteadyState": bool(entry["isSteadyState"]),
        "activeVectors": [str(v) for v in entry["activeVectors"]],
        "activeProcesses": cloned_procs,
        "unitLambdas": {
            str(k): float(v) for k, v in entry["unitLambdas"].items()
        },
    }


class BarcodeCache:
    """Thread-safe LRU cache-aside store for strictly patient-independent barcode payloads."""

    def __init__(self, maxsize: int = DEFAULT_BARCODE_CACHE_MAXSIZE) -> None:
        if isinstance(maxsize, bool) or not isinstance(maxsize, int) or maxsize < 1:
            raise ValueError("maxsize must be a positive integer")
        self._lock = threading.RLock()
        self._entries: OrderedDict[tuple[str, str], dict] = OrderedDict()
        self._maxsize = maxsize
        self._hits = 0
        self._misses = 0

    @staticmethod
    def make_config_fingerprint(
        error_limit: float,
        processes: list[str] | None,
        process_to_vector: dict[str, str],
    ) -> str:
        """Compute deterministic SHA-256 fingerprint for barcode resolution config."""
        payload = json.dumps(
            {
                "el": error_limit,
                "procs": processes or [],
                "p2v": process_to_vector,
            },
            sort_keys=True,
            separators=(",", ":"),
        )
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()

    def get(self, config_fp: str, barcode: str) -> dict | None:
        """Look up a cached barcode entry; returns a defensive copy or None."""
        key = (config_fp, barcode)
        with self._lock:
            if key in self._entries:
                self._entries.move_to_end(key)
                self._hits += 1
                return _clone_cached_barcode_entry(self._entries[key])
            self._misses += 1
            return None

    def put(self, config_fp: str, barcode: str, value: dict) -> None:
        """Insert or update a cached patient-independent barcode entry."""
        key = (config_fp, barcode)
        cloned = _clone_cached_barcode_entry(value)
        with self._lock:
            self._entries[key] = cloned
            self._entries.move_to_end(key)
            while len(self._entries) > self._maxsize:
                self._entries.popitem(last=False)

    def get_or_compute(
        self,
        config_fp: str,
        barcode: str,
        compute_fn: Callable[[], dict],
    ) -> tuple[dict, bool]:
        """
        Resolve cached entry or execute compute_fn strictly outside the lock.

        On a cache miss, executes ``compute_fn()`` without holding ``_lock``, then
        re-acquires ``_lock`` to double-check before inserting so concurrent misses
        remain idempotent and never block cache readers.
        """
        cached = self.get(config_fp, barcode)
        if cached is not None:
            return cached, True

        computed = _clone_cached_barcode_entry(compute_fn())
        key = (config_fp, barcode)
        with self._lock:
            if key in self._entries:
                self._entries.move_to_end(key)
                return _clone_cached_barcode_entry(self._entries[key]), False
            self._entries[key] = computed
            self._entries.move_to_end(key)
            while len(self._entries) > self._maxsize:
                self._entries.popitem(last=False)
            return _clone_cached_barcode_entry(computed), False

    def clear(self) -> None:
        """Reset all cached entries and hit/miss counters."""
        with self._lock:
            self._entries.clear()
            self._hits = 0
            self._misses = 0

    def stats(self) -> dict[str, int]:
        """Return a snapshot of cache hit/miss counters and occupancy."""
        with self._lock:
            return {
                "hits": self._hits,
                "misses": self._misses,
                "size": len(self._entries),
                "maxsize": self._maxsize,
            }


BARCODE_CACHE = BarcodeCache()


def parse_l_matrix_text(
    text: str,
    *,
    delimiter: str | None = None,
    patient_id_col: str | None = None,
) -> tuple[list[str], dict[str, dict[str, float]]]:
    """Parse CSV/TSV L-matrix text with pandas/numpy into validated cohort patient lambdas."""
    if not isinstance(text, str):
        raise ValueError("l_matrix_text must be a string")
    if "\x00" in text:
        raise ValueError("l_matrix_text must not contain NUL bytes")
    if len(text.encode("utf-8")) > MAX_L_MATRIX_TEXT_BYTES:
        raise ValueError(
            f"l_matrix_text exceeds maximum allowed size of {MAX_L_MATRIX_TEXT_BYTES} bytes"
        )
    if not text.strip():
        raise ValueError("l_matrix_text must not be empty")

    first_non_empty = next(
        (line for line in text.splitlines() if line.strip()), ""
    )
    if delimiter is None:
        sep = "\t" if "\t" in first_non_empty else ","
    else:
        if not isinstance(delimiter, str) or len(delimiter) == 0 or "\x00" in delimiter:
            raise ValueError("delimiter must be a non-empty string")
        sep = delimiter

    if patient_id_col is not None and (
        not isinstance(patient_id_col, str)
        or not patient_id_col.strip()
        or "\x00" in patient_id_col
    ):
        raise ValueError("patient_id_col must be a non-empty string")

    header_row = next(csv.reader([first_non_empty], delimiter=sep), [])
    stripped_headers = [h.strip() for h in header_row]
    if len(stripped_headers) < 2:
        raise ValueError(
            "L-matrix must have a patient ID column and at least one process column"
        )
    if any(not h for h in stripped_headers):
        raise ValueError("L-matrix header contains an empty column name")
    if len(set(stripped_headers)) != len(stripped_headers):
        raise ValueError("L-matrix header contains duplicate column names")

    try:
        df = pd.read_csv(
            io.StringIO(text),
            sep=sep,
            dtype=str,
            keep_default_na=False,
        )
    except Exception as exc:
        raise ValueError(f"Malformed L-matrix tabular text: {exc}") from exc

    df.columns = [str(col).strip() for col in df.columns]
    columns = list(df.columns)
    if len(columns) != len(stripped_headers) or len(set(columns)) != len(columns):
        raise ValueError("L-matrix header contains duplicate or mismatched columns")
    if len(df) < 1:
        raise ValueError("L-matrix must contain at least one patient row")
    if len(df) > MAX_COHORT_PATIENTS:
        raise ValueError(
            f"Cohort patient count {len(df)} exceeds maximum of {MAX_COHORT_PATIENTS}"
        )

    if patient_id_col is not None:
        id_col = patient_id_col.strip()
        if id_col not in columns:
            raise ValueError(f"patient_id_col '{id_col}' not found in L-matrix headers")
    else:
        id_col = columns[0]

    raw_process_cols = [col for col in columns if col != id_col]
    process_cols = _validate_process_list(raw_process_cols, "L-matrix process columns")
    total_cells = len(df) * len(process_cols)
    if total_cells > MAX_L_MATRIX_CELLS:
        raise ValueError(
            f"L-matrix cell count {total_cells} exceeds maximum of {MAX_L_MATRIX_CELLS}"
        )

    raw_ids = df[id_col].tolist()
    patient_ids: list[str] = []
    seen_pids: set[str] = set()
    for raw_pid in raw_ids:
        pid = _validate_patient_id(raw_pid)
        if pid in seen_pids:
            raise ValueError(f"Duplicate patient ID '{pid}' in L-matrix")
        seen_pids.add(pid)
        patient_ids.append(pid)

    numeric_columns: dict[str, list[float]] = {}
    for proc in process_cols:
        raw_series = df[proc].astype(str).str.strip()
        if (raw_series == "").any():
            raise ValueError(f"Empty lambda cell found in process column '{proc}'")
        try:
            numeric_series = pd.to_numeric(raw_series, errors="raise")
        except (ValueError, TypeError) as exc:
            raise ValueError(
                f"Non-numeric lambda value found in process column '{proc}'"
            ) from exc
        arr = numeric_series.to_numpy(dtype=float)
        if not np.all(np.isfinite(arr)):
            raise ValueError(
                f"Non-finite lambda value found in process column '{proc}'"
            )
        numeric_columns[proc] = arr.tolist()

    patients: dict[str, dict[str, float]] = {}
    for row_idx, pid in enumerate(patient_ids):
        patients[pid] = {
            proc: float(numeric_columns[proc][row_idx]) for proc in process_cols
        }

    return process_cols, patients


def ingest_cohort_payload(payload: dict) -> tuple[list[str], dict[str, dict[str, float]]]:
    """Ingest a cohort payload from CSV/TSV text, dict of patients, or list of patient records."""
    if not isinstance(payload, dict):
        raise ValueError("Request payload must be a JSON object")

    has_l_text = "l_matrix_text" in payload and payload["l_matrix_text"] is not None
    has_csv_text = "csv_text" in payload and payload["csv_text"] is not None
    has_patients = "patients" in payload and payload["patients"] is not None

    if (has_l_text or has_csv_text) and has_patients:
        raise ValueError(
            "Cannot supply 'patients' together with 'l_matrix_text'/'csv_text'"
        )
    if has_l_text and has_csv_text:
        raise ValueError("Cannot supply both 'l_matrix_text' and 'csv_text'")

    if has_l_text or has_csv_text:
        raw_text = payload["l_matrix_text"] if has_l_text else payload["csv_text"]
        delimiter = payload.get("delimiter")
        patient_id_col = payload.get("patient_id_col", payload.get("patientIdCol"))
        return parse_l_matrix_text(
            raw_text,
            delimiter=delimiter,
            patient_id_col=patient_id_col,
        )

    if not has_patients:
        raise ValueError(
            "Cohort payload must supply 'l_matrix_text', 'csv_text', or 'patients'"
        )

    raw_patients = payload["patients"]
    patients: dict[str, dict[str, float]] = {}
    all_processes: set[str] = set()

    if isinstance(raw_patients, dict):
        if len(raw_patients) == 0:
            raise ValueError("patients must be a non-empty JSON object")
        if len(raw_patients) > MAX_COHORT_PATIENTS:
            raise ValueError(
                f"Cohort patient count {len(raw_patients)} exceeds maximum of {MAX_COHORT_PATIENTS}"
            )
        for raw_pid, raw_lambdas in raw_patients.items():
            pid = _validate_patient_id(raw_pid)
            if pid in patients:
                raise ValueError(f"Duplicate patient ID '{pid}' in cohort")
            clean_lambdas = _validate_lambdas_dict(raw_lambdas)
            all_processes.update(clean_lambdas.keys())
            if len(all_processes) > MAX_COHORT_PROCESSES:
                raise ValueError(
                    f"Cohort process count exceeds maximum of {MAX_COHORT_PROCESSES}"
                )
            patients[pid] = clean_lambdas
    elif isinstance(raw_patients, list):
        if len(raw_patients) == 0:
            raise ValueError("patients must be a non-empty list")
        if len(raw_patients) > MAX_COHORT_PATIENTS:
            raise ValueError(
                f"Cohort patient count {len(raw_patients)} exceeds maximum of {MAX_COHORT_PATIENTS}"
            )
        for idx, item in enumerate(raw_patients):
            if not isinstance(item, dict):
                raise ValueError(f"patients[{idx}] must be a JSON object")
            has_camel = "patientId" in item and item["patientId"] is not None
            has_snake = "patient_id" in item and item["patient_id"] is not None
            if has_camel and has_snake and item["patientId"] != item["patient_id"]:
                raise ValueError(
                    f"Conflicting patientId and patient_id values in patients[{idx}]"
                )
            if not has_camel and not has_snake:
                raise ValueError(f"patients[{idx}] must define patientId or patient_id")
            raw_pid = item["patientId"] if has_camel else item["patient_id"]
            pid = _validate_patient_id(raw_pid)
            if pid in patients:
                raise ValueError(f"Duplicate patient ID '{pid}' in cohort")
            if "lambdas" not in item:
                raise ValueError(f"patients[{idx}] must define 'lambdas'")
            clean_lambdas = _validate_lambdas_dict(item["lambdas"])
            all_processes.update(clean_lambdas.keys())
            if len(all_processes) > MAX_COHORT_PROCESSES:
                raise ValueError(
                    f"Cohort process count exceeds maximum of {MAX_COHORT_PROCESSES}"
                )
            patients[pid] = clean_lambdas
    else:
        raise ValueError("patients must be a JSON object or list of patient objects")

    processes = sorted(all_processes, key=_canonical_process_sort_key)
    total_cells = len(patients) * len(processes)
    if total_cells > MAX_L_MATRIX_CELLS:
        raise ValueError(
            f"Cohort cell count {total_cells} exceeds maximum of {MAX_L_MATRIX_CELLS}"
        )
    return processes, patients


def _aggregate_patient_vector_lambdas(
    clean_lambdas: dict[str, float],
    p2v: dict[str, str],
    error_limit: float,
) -> tuple[dict[str, float], dict[str, float]]:
    """
    Map patient process lambdas onto graph vector keys deterministically.

    When multiple processes map to the same vector key via ``process_to_vector``,
    keeps the value with largest ``abs(lambda)`` (breaking magnitude ties by the
    canonically first process in ``_canonical_process_sort_key`` order). This keeps
    ``lambdas`` and ``activeProcessLambdas`` mutually consistent.
    """
    ordered_procs = sorted(clean_lambdas.keys(), key=_canonical_process_sort_key)
    vec_lambdas: dict[str, float] = {}
    vec_best_mag: dict[str, float] = {}
    active_vec_lambdas: dict[str, float] = {}
    active_best_mag: dict[str, float] = {}

    for proc in ordered_procs:
        val = clean_lambdas[proc]
        vec = p2v.get(proc, proc)
        mag = abs(val)
        if vec not in vec_best_mag or mag > vec_best_mag[vec]:
            vec_best_mag[vec] = mag
            vec_lambdas[vec] = val
        if mag > error_limit:
            if vec not in active_best_mag or mag > active_best_mag[vec]:
                active_best_mag[vec] = mag
                active_vec_lambdas[vec] = val

    return vec_lambdas, active_vec_lambdas


def _build_patient_active_processes(
    cached_active_processes: list[dict],
    clean_lambdas: dict[str, float],
) -> list[dict]:
    """Merge cached patient-independent descriptors with one patient's real lambdas."""
    merged: list[dict] = []
    for entry in cached_active_processes:
        proc = entry["process"]
        real_val = float(clean_lambdas[proc])
        merged.append(
            {
                "process": proc,
                "vector": entry["vector"],
                "sign": entry["sign"],
                "canonicalLambda": float(entry["canonicalLambda"]),
                "lambda": real_val,
                "absLambda": abs(real_val),
            }
        )
    return merged


def _extract_optional_param(payload: dict, snake_key: str, camel_key: str):
    """Extract an optional parameter accepting snake_case or camelCase without conflict."""
    has_snake = snake_key in payload and payload[snake_key] is not None
    has_camel = camel_key in payload and payload[camel_key] is not None
    if has_snake and has_camel and payload[snake_key] != payload[camel_key]:
        raise ValueError(f"Conflicting '{snake_key}' and '{camel_key}' values supplied")
    if has_snake:
        return payload[snake_key]
    if has_camel:
        return payload[camel_key]
    return None


def resolve_cohort_barcodes_request(
    payload: dict,
    cache: BarcodeCache | None = None,
) -> dict:
    """Resolve cohort L-matrix, single-patient lambdas, or direct barcode lookup via cache-aside."""
    if not isinstance(payload, dict):
        raise ValueError("Request payload must be a JSON object")

    active_cache = BARCODE_CACHE if cache is None else cache
    raw_el = _extract_optional_param(payload, "error_limit", "errorLimit")
    error_limit = validate_error_limit(raw_el)
    raw_p2v = _extract_optional_param(payload, "process_to_vector", "processToVector")
    p2v = validate_process_to_vector(raw_p2v)

    explicit_processes: list[str] | None = None
    if "processes" in payload and payload["processes"] is not None:
        explicit_processes = _validate_process_list(payload["processes"], "processes")

    has_cohort = any(
        k in payload and payload[k] is not None
        for k in ("patients", "l_matrix_text", "csv_text")
    )
    has_single = "lambdas" in payload and payload["lambdas"] is not None
    has_barcode = "barcode" in payload and payload["barcode"] is not None

    mode_count = int(has_cohort) + int(has_single) + int(has_barcode)
    if mode_count == 0:
        raise ValueError(
            "Request must specify one mode: 'patients'/'l_matrix_text'/'csv_text', 'lambdas', or 'barcode'"
        )
    if mode_count > 1:
        raise ValueError(
            "Conflicting request modes: supply only one of cohort ('patients'/'l_matrix_text'/'csv_text'), 'lambdas', or 'barcode'"
        )

    config_fp = active_cache.make_config_fingerprint(
        error_limit,
        explicit_processes,
        p2v,
    )

    if has_cohort:
        processes, patients_map = ingest_cohort_payload(payload)
        if explicit_processes is not None:
            expected_procs = set(explicit_processes)
            for pid, p_lambdas in patients_map.items():
                if not set(p_lambdas.keys()).issubset(expected_procs):
                    raise ValueError(
                        f"Patient '{pid}' references processes outside declared 'processes'"
                    )

        patient_records: list[dict] = []
        summary_groups: dict[str, dict] = {}

        for pid, p_lambdas in patients_map.items():
            canonical_barcode, _ = compute_barcode(
                p_lambdas,
                error_limit=error_limit,
                process_order=None,
                process_to_vector=p2v,
            )

            def _compute_for_barcode(cb: str = canonical_barcode) -> dict:
                cb_canon, parsed_active = parse_barcode_string(cb, p2v)
                return _build_patient_independent_payload(cb_canon, parsed_active)

            cached_entry, cache_hit = active_cache.get_or_compute(
                config_fp,
                canonical_barcode,
                _compute_for_barcode,
            )
            vec_lambdas, active_vec_lambdas = _aggregate_patient_vector_lambdas(
                p_lambdas, p2v, error_limit
            )
            patient_active_procs = _build_patient_active_processes(
                cached_entry["activeProcesses"],
                p_lambdas,
            )
            record = {
                "patientId": pid,
                "barcode": cached_entry["barcode"],
                "isSteadyState": cached_entry["isSteadyState"],
                "activeVectors": list(cached_entry["activeVectors"]),
                "lambdas": vec_lambdas,
                "activeProcessLambdas": active_vec_lambdas,
                "activeProcesses": patient_active_procs,
                "cacheHit": cache_hit,
            }
            patient_records.append(record)

            bc_key = cached_entry["barcode"]
            if bc_key not in summary_groups:
                summary_groups[bc_key] = {
                    "barcode": bc_key,
                    "isSteadyState": cached_entry["isSteadyState"],
                    "patientCount": 0,
                    "patientIds": [],
                    "activeVectors": list(cached_entry["activeVectors"]),
                }
            summary_groups[bc_key]["patientCount"] += 1
            summary_groups[bc_key]["patientIds"].append(pid)

        barcode_summary = sorted(
            summary_groups.values(),
            key=lambda item: (-item["patientCount"], item["barcode"]),
        )
        return {
            "mode": "cohort",
            "errorLimit": error_limit,
            "processes": processes,
            "patientCount": len(patient_records),
            "distinctBarcodeCount": len(barcode_summary),
            "patients": patient_records,
            "barcodeSummary": barcode_summary,
            "cacheStats": active_cache.stats(),
        }

    if has_single:
        clean_lambdas = _validate_lambdas_dict(payload["lambdas"])
        if explicit_processes is not None and not set(clean_lambdas.keys()).issubset(
            set(explicit_processes)
        ):
            raise ValueError("lambdas contains processes outside declared 'processes'")
        raw_pid = _extract_optional_param(payload, "patient_id", "patientId")
        patient_id = _validate_patient_id(raw_pid) if raw_pid is not None else None

        canonical_barcode, _ = compute_barcode(
            clean_lambdas,
            error_limit=error_limit,
            process_order=None,
            process_to_vector=p2v,
        )

        def _compute_single() -> dict:
            cb_canon, parsed_active = parse_barcode_string(canonical_barcode, p2v)
            return _build_patient_independent_payload(cb_canon, parsed_active)

        cached_entry, cache_hit = active_cache.get_or_compute(
            config_fp,
            canonical_barcode,
            _compute_single,
        )
        vec_lambdas, active_vec_lambdas = _aggregate_patient_vector_lambdas(
            clean_lambdas, p2v, error_limit
        )
        patient_active_procs = _build_patient_active_processes(
            cached_entry["activeProcesses"],
            clean_lambdas,
        )
        return {
            "mode": "single_patient",
            "errorLimit": error_limit,
            "patientId": patient_id,
            "barcode": cached_entry["barcode"],
            "isSteadyState": cached_entry["isSteadyState"],
            "activeVectors": list(cached_entry["activeVectors"]),
            "lambdas": vec_lambdas,
            "activeProcessLambdas": active_vec_lambdas,
            "activeProcesses": patient_active_procs,
            "cacheHit": cache_hit,
            "cacheStats": active_cache.stats(),
        }

    # Direct barcode lookup mode
    canonical_barcode, parsed_active = parse_barcode_string(payload["barcode"], p2v)
    if explicit_processes is not None:
        declared = set(explicit_processes)
        for entry in parsed_active:
            if entry["process"] not in declared:
                raise ValueError(
                    f"Barcode process '{entry['process']}' is outside declared 'processes'"
                )

    def _compute_direct() -> dict:
        return _build_patient_independent_payload(canonical_barcode, parsed_active)

    cached_entry, cache_hit = active_cache.get_or_compute(
        config_fp,
        canonical_barcode,
        _compute_direct,
    )
    unit_lambdas = dict(cached_entry["unitLambdas"])
    return {
        "mode": "barcode",
        "errorLimit": error_limit,
        "barcode": cached_entry["barcode"],
        "isSteadyState": cached_entry["isSteadyState"],
        "activeVectors": list(cached_entry["activeVectors"]),
        "unitLambdas": dict(unit_lambdas),
        "lambdas": dict(unit_lambdas),
        "activeProcessLambdas": dict(unit_lambdas),
        "activeProcesses": [dict(item) for item in cached_entry["activeProcesses"]],
        "cacheHit": cache_hit,
        "cacheStats": active_cache.stats(),
    }
