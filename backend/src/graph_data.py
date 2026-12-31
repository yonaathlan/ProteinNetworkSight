import math
from src.common.configuration import connection
from dataclasses import dataclass
from collections import defaultdict
# import logging
# import concurrent.futures

RED = "#ff0000"
BLUE = "#0047AB"
SCORE_NOT_FOUND = "score not found"
INFO_NOT_FOUND = "info not found"
DRUG_NOT_FOUND = "drug not found"

# ========class definitions =========
@dataclass
class Link:
    source: str
    target: str
    score: float

    def __init__(self, source, target, score) -> None:
        self.source = source
        self.target = target
        self.score = score

    def __repr__(self):
        return "{}({})-{}({})-{}({})\n".format(self.source, type(self.source), self.target, type(self.target), self.score, type(self.score))


@dataclass
class Node:
    def __init__(
        self,
        original_name,
        string_name,
        color,
        size,
        vectorValues=None,
        activeVectors=None,
        overlapCount=None,
        signConsensus=None,
        signedSum=None,
        absSum=None,
        isActive=None,
        activeLambdaVectors=None,
    ) -> None:
        self.id = original_name
        self.string_name = string_name
        self.info = INFO_NOT_FOUND
        self.color = color
        self.size = size
        self.drug = []
        self.links = []
        self.linksWeights = 0
        if vectorValues is not None:
            self.vectorValues = vectorValues
        if activeVectors is not None:
            self.activeVectors = activeVectors
        if overlapCount is not None:
            self.overlapCount = overlapCount
        if signConsensus is not None:
            self.signConsensus = signConsensus
        if signedSum is not None:
            self.signedSum = signedSum
        if absSum is not None:
            self.absSum = absSum
        if isActive is not None:
            self.isActive = isActive
        if activeLambdaVectors is not None:
            self.activeLambdaVectors = activeLambdaVectors

    def __repr__(self):
        return "{}-{}-{}\n".format(self.id, self.string_name, self.size)
    

# ======= validation helpers =========
def _parse_finite_float(val, field_name: str) -> float:
    if val is None or isinstance(val, bool):
        raise ValueError(f"{field_name} must be a finite number")
    try:
        num = float(val)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"{field_name} must be a valid number") from exc
    if not math.isfinite(num):
        raise ValueError(f"{field_name} must be finite")
    return num


def _parse_score_thresh(val) -> float:
    num = _parse_finite_float(val, "score_thresh")
    if num < 0.0 or num > 1.0:
        raise ValueError("score_thresh must be between 0.0 and 1.0")
    return num


def _parse_protein_id(internal_id) -> int:
    if internal_id is None or isinstance(internal_id, (bool, float)):
        raise ValueError("Invalid protein id")
    try:
        parsed_id = int(internal_id)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("Invalid protein id") from exc
    if parsed_id < 1 or parsed_id > 2147483647:
        raise ValueError("Invalid protein id")
    return parsed_id


def _validate_protein_lists(original_names, internal_ids, string_names) -> None:
    if (
        not isinstance(original_names, list)
        or not isinstance(internal_ids, list)
        or not isinstance(string_names, list)
        or not (len(original_names) == len(internal_ids) == len(string_names))
    ):
        raise ValueError("proteins, ids, and string_names must be lists of identical length")
    if not all(isinstance(p, str) for p in original_names) or not all(isinstance(s, str) for s in string_names):
        raise ValueError("proteins and string_names elements must be strings")


def validate_superpose_vectors(
    selected_vectors: list[str],
    vectors: dict[str, dict],
    raw_values: dict[str, dict] | None = None,
) -> list[tuple[str, dict, float, float, float | None]]:
    if not isinstance(selected_vectors, list) or len(selected_vectors) == 0:
        raise ValueError("selected_vectors must be a non-empty list")
    if not isinstance(vectors, dict):
        raise ValueError("vectors must be an object")
    if raw_values is not None and not isinstance(raw_values, dict):
        raise ValueError("raw_values must be an object")

    ordered_vectors = list(dict.fromkeys(selected_vectors))
    validated: list[tuple[str, dict, float, float, float | None]] = []

    for vec in ordered_vectors:
        if not isinstance(vec, str) or not vec or vec not in vectors or not isinstance(vectors[vec], dict):
            raise ValueError(f"Missing or invalid vector config for '{vec}'")
        vec_cfg = vectors[vec]
        values_map = vec_cfg.get("values_map")
        if not isinstance(values_map, dict):
            raise ValueError(f"Vector '{vec}' must define values_map as an object")
        if "thresh_pos" not in vec_cfg or "thresh_neg" not in vec_cfg:
            raise ValueError(f"Vector '{vec}' must define thresh_pos and thresh_neg")
        thresh_pos = _parse_finite_float(vec_cfg["thresh_pos"], f"{vec}.thresh_pos")
        thresh_neg = _parse_finite_float(vec_cfg["thresh_neg"], f"{vec}.thresh_neg")
        if thresh_pos < 0 or thresh_neg > 0:
            raise ValueError(f"Vector '{vec}' must satisfy thresh_pos >= 0 and thresh_neg <= 0")
        raw_lam = vec_cfg.get("lambda")
        lam = _parse_finite_float(raw_lam, f"{vec}.lambda") if raw_lam is not None else None
        if raw_values is not None and vec in raw_values and raw_values[vec] is not None:
            if not isinstance(raw_values[vec], dict):
                raise ValueError(f"raw_values['{vec}'] must be an object")
        validated.append((vec, values_map, thresh_pos, thresh_neg, lam))

    return validated


# ======= data cleaning functions =========
def clean_data(
    original_names,
    internal_ids,
    string_names,
    values_map,
    thresh_pos,
    thresh_neg,
    lambda_val: float | None = None,
    lambda_mode: bool = False,
):
    if not isinstance(lambda_mode, bool):
        raise ValueError("lambda_mode must be a boolean")
    use_lambda = lambda_mode
    lam = _parse_finite_float(lambda_val, "lambda") if lambda_val is not None else 1.0

    _validate_protein_lists(original_names, internal_ids, string_names)
    if not isinstance(values_map, dict):
        raise ValueError("values_map must be an object")

    ids_to_nodes = defaultdict(list)
    seen_proteins: set[str] = set()

    parsed_pos = _parse_finite_float(thresh_pos, "thresh_pos")
    parsed_neg = _parse_finite_float(thresh_neg, "thresh_neg")
    if parsed_pos < 0 or parsed_neg > 0:
        raise ValueError("thresh_pos must be >= 0 and thresh_neg must be <= 0")

    for OriginalName, internal_id, string_name in zip(original_names, internal_ids, string_names):
        parsed_id = _parse_protein_id(internal_id)
        if OriginalName in seen_proteins:
            continue
        seen_proteins.add(OriginalName)

        raw_entry = values_map.get(OriginalName)
        if raw_entry is None:
            continue
        if isinstance(raw_entry, bool):
            raise ValueError(f"Invalid numeric value for '{OriginalName}'")
        try:
            value = float(raw_entry)
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"Invalid numeric value for '{OriginalName}'") from exc
        if not math.isfinite(value):
            continue
        if not isValueOk(value, parsed_pos, parsed_neg):
            continue

        if use_lambda:
            # Scaling node weights by |lambda * value| intentionally shifts
            # relative %w weights when |lambda| is small.
            effective_val = value * lam
            if not math.isfinite(effective_val):
                raise ValueError(f"Lambda-scaled value for '{OriginalName}' must be finite")
            is_active = effective_val > 0.0
            color = get_color(effective_val) if is_active else "#9ca3af"
            size = get_size(effective_val)
            ids_to_nodes[parsed_id].append(
                Node(OriginalName, string_name, color, size, isActive=is_active)
            )
        else:
            color = get_color(value)
            size = get_size(value)
            ids_to_nodes[parsed_id].append(Node(OriginalName, string_name, color, size))

    clean_ids = list(ids_to_nodes.keys())
    return clean_ids, ids_to_nodes


def clean_superposed_data(
    original_names: list[str],
    internal_ids: list[int],
    string_names: list[str],
    selected_vectors: list[str],
    vectors: dict[str, dict],
    raw_values: dict[str, dict] | None = None,
    lambda_mode: bool = False,
) -> tuple[list[int], dict[int, list[Node]]]:
    if not isinstance(lambda_mode, bool):
        raise ValueError("lambda_mode must be a boolean")
    _validate_protein_lists(original_names, internal_ids, string_names)
    validated_vectors = validate_superpose_vectors(selected_vectors, vectors, raw_values)
    any_lambda = lambda_mode or any(lam is not None for *_, lam in validated_vectors)

    ids_to_nodes: dict[int, list[Node]] = defaultdict(list)
    seen_proteins: set[str] = set()

    for OriginalName, internal_id, string_name in zip(original_names, internal_ids, string_names):
        parsed_id = _parse_protein_id(internal_id)
        if OriginalName in seen_proteins:
            continue
        seen_proteins.add(OriginalName)

        vector_values: dict[str, dict] = {}
        active_vectors: list[str] = []

        for vec, values_map, thresh_pos, thresh_neg, lam in validated_vectors:
            if OriginalName not in values_map:
                continue
            raw_entry = values_map[OriginalName]
            if raw_entry is None:
                continue
            if isinstance(raw_entry, bool):
                raise ValueError(f"Invalid numeric value for '{OriginalName}' in vector '{vec}'")
            try:
                val = float(raw_entry)
            except (TypeError, ValueError, OverflowError) as exc:
                raise ValueError(f"Invalid numeric value for '{OriginalName}' in vector '{vec}'") from exc
            if not math.isfinite(val):
                continue
            if not isValueOk(val, thresh_pos, thresh_neg):
                continue

            raw_num = val
            if raw_values is not None:
                vec_raw_map = raw_values.get(vec)
                if vec_raw_map is not None and OriginalName in vec_raw_map:
                    raw_val = vec_raw_map[OriginalName]
                    if raw_val is not None:
                        if isinstance(raw_val, bool):
                            raise ValueError(f"Invalid raw value for '{OriginalName}' in vector '{vec}'")
                        try:
                            parsed_raw = float(raw_val)
                        except (TypeError, ValueError, OverflowError) as exc:
                            raise ValueError(f"Invalid raw value for '{OriginalName}' in vector '{vec}'") from exc
                        if math.isfinite(parsed_raw):
                            raw_num = parsed_raw

            eff_lam = 1.0 if lam is None else lam
            # Scaling node weights by |lambda * value| intentionally shifts
            # relative %w weights when |lambda| is small.
            eff_val = val * eff_lam if any_lambda else val
            if not math.isfinite(eff_val):
                raise ValueError(f"Lambda-scaled value for '{OriginalName}' in vector '{vec}' must be finite")
            vec_active = (eff_val > 0.0) if any_lambda else True
            sign = 1 if eff_val > 0 else (-1 if eff_val < 0 else 0)
            entry = {"value": eff_val, "rawValue": raw_num, "sign": sign}
            if any_lambda:
                entry["isActive"] = vec_active
                entry["lambda"] = eff_lam
            vector_values[vec] = entry
            active_vectors.append(vec)

        if not active_vectors:
            continue

        overlap_count = len(active_vectors)
        signs = {entry["sign"] for entry in vector_values.values() if entry["sign"] != 0}
        if signs == {1}:
            sign_consensus = "positive"
            fallback_color = BLUE
        elif signs == {-1}:
            sign_consensus = "negative"
            fallback_color = RED
        else:
            sign_consensus = "mixed"
            fallback_color = "#f9931f"

        rep_entry = max(
            vector_values.values(),
            key=lambda entry: (abs(entry["value"]), entry["value"]),
        )
        agg_size = rep_entry["value"]
        signed_sum = sum(entry["value"] for entry in vector_values.values())
        abs_sum = sum(abs(entry["value"]) for entry in vector_values.values())
        if not math.isfinite(signed_sum) or not math.isfinite(abs_sum):
            raise ValueError(f"Superposed sum for '{OriginalName}' must be finite")

        active_lambda_vectors = [
            v for v in active_vectors if vector_values[v].get("isActive", True)
        ]
        node_is_active = True
        if any_lambda:
            # Overall node activity in Lambda Mode requires net positive signedSum;
            # opposing vectors that cancel out (signedSum <= 0) become inactive.
            node_is_active = signed_sum > 0.0
            if not node_is_active:
                fallback_color = "#9ca3af"

        node = Node(
            OriginalName,
            string_name,
            fallback_color,
            agg_size,
            vectorValues=vector_values,
            activeVectors=active_vectors,
            overlapCount=overlap_count,
            signConsensus=sign_consensus,
            signedSum=signed_sum,
            absSum=abs_sum,
            isActive=(node_is_active if any_lambda else None),
            activeLambdaVectors=(active_lambda_vectors if any_lambda else None),
        )
        ids_to_nodes[parsed_id].append(node)

    clean_ids = list(ids_to_nodes.keys())
    return clean_ids, ids_to_nodes


# ======== making nodes functions =========
def isValueOk(value, thresh_pos, thresh_neg):
    thresh_pos = _parse_finite_float(thresh_pos, "thresh_pos")
    thresh_neg = _parse_finite_float(thresh_neg, "thresh_neg")
    val = _parse_finite_float(value, "value")

    if val < 0:
        isOk = val < thresh_neg
    else:
        isOk = val > thresh_pos
    return isOk


def isIdOk(value: str):
    return _parse_protein_id(value) > 0

def get_color(value):
    return BLUE if value > 0 else RED

def get_size(value):
    return float(value)

def add_info_optimized(con: connection, ids_to_nodes: dict[str, list[Node]]):
    with con.cursor() as cur:
        sql = """ 
            SELECT t.id, p.annotation
            FROM temp_protein_ids t
            LEFT JOIN items.proteins p ON p.protein_id = t.id
        """
        cur.execute(sql)

        rows = cur.fetchall()

        for id, info in rows:
            if info is None:
                continue
            nodes = ids_to_nodes.get(id, ())
            for node in nodes:
                node.info = info

def add_drugs_optimized(con: connection, ids_to_nodes: dict[str, list[Node]]):
    with con.cursor() as cur:
        sql = """ 
            SELECT t.id, d.drug_id
            FROM items.protein_drugs d
            JOIN temp_protein_ids t ON d.protein_id = t.id
        """
        cur.execute(sql)

        rows = cur.fetchall()

        drug_info = {}
        for p_id, d_id in rows:
            nodes = ids_to_nodes[p_id]
            if d_id not in drug_info:
                drug_info[d_id] = {'targets': []}
            for node in nodes:
                node.drug.append(d_id)
                stringName = "(" + node.string_name + ")" if node.string_name != node.id else ""
                drug_info[d_id]['targets'].append(node.id + stringName)

        if (len(drug_info) == 0):
            return drug_info
        columns = ['drug_id', 'drug_name', 'EMA', 'FDA', 'EN', 'WHO', 'Generic', 'Year', 'Other', 'DrugBank_ID', 'ChEMBL', 'ATC', 'Indications']
        columns_str = ", ".join(columns)
        sql = """ 
            SELECT {}
            FROM items.drugs_info d
            WHERE d.drug_id IN ({})
        """.format(columns_str, ",".join(map(str, drug_info.keys())))

        
        cur.execute(sql)

        rows = cur.fetchall()

        for row in rows:
            d_id = row[0]
            for i in range(1, len(row)):
                drug_info[d_id][columns[i]] = row[i]

        return drug_info

def make_nodes_list_optimized(id_to_nodes: dict[str, list[Node]]):
    nodes_list = []

    for nodes in id_to_nodes.values():
        nodes_list.extend(nodes)

    return nodes_list


# ======== making links functions =========
def get_pairs_score_optimized(con: connection, threshold) -> list[tuple]:
    search_query = """
        SELECT 
            LEAST(l.node_id_a, l.node_id_b) AS id1,
            GREATEST(l.node_id_a, l.node_id_b) AS id2,
            l.combined_score::float / 1000.0 AS score
        FROM network.node_node_links l
        JOIN temp_protein_ids a ON l.node_id_a = a.id
        JOIN temp_protein_ids b ON l.node_id_b = b.id
        WHERE l.combined_score >= %s
        GROUP BY id1, id2, score;
    """

    score_threshold_val = _parse_score_thresh(threshold)
    try:
        scaled_threshold = int(round(score_threshold_val * 1000))
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("score_thresh is out of range") from exc

    with con.cursor() as cur:
        cur.execute(search_query, (scaled_threshold,))
        rows = cur.fetchall()

    return rows

def go_back_to_original_optimized(id_to_nodes: dict[str, list[Node]], string_pairs_scores) -> list[Link]:
    original_pairs_scores = []

    for sid_a, sid_b, score in string_pairs_scores:
        a_match_list = id_to_nodes.get(sid_a, [])
        if sid_a == sid_b:
            pairs = (
                (a, b)
                for i, a in enumerate(a_match_list)
                for b in a_match_list[i + 1:]
            )
        else:
            b_match_list = id_to_nodes.get(sid_b, [])
            pairs = (
                (a, b)
                for a in a_match_list
                for b in b_match_list
            )

        for a, b in pairs:
            if a is b or a.id == b.id:
                continue
            scoreObj = Link(a.id, b.id, score)
            original_pairs_scores.append(scoreObj)

            a.links.append(b.id)
            a.linksWeights += score

            b.links.append(a.id)
            b.linksWeights += score

    return original_pairs_scores

def make_links_list_optimized(con: connection, score_thresh, id_to_nodes):
    string_pairs_scores = get_pairs_score_optimized(con, score_thresh)
    return go_back_to_original_optimized(id_to_nodes, string_pairs_scores)


# ======== main function =========

def build_Network(con, ids_to_nodes, score_thresh):
    add_info_optimized(con, ids_to_nodes)
    drug_info = add_drugs_optimized(con, ids_to_nodes)

    links_list = make_links_list_optimized(con, score_thresh, ids_to_nodes)
    nodes_list = make_nodes_list_optimized(ids_to_nodes)

    return nodes_list, links_list, drug_info
