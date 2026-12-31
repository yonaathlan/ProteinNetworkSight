from flask import Flask, request, jsonify
from src.validate import cal_string_id
from src.graph_data import (
    clean_data,
    clean_superposed_data,
    build_Network,
    _parse_finite_float,
    _parse_protein_id,
    _parse_score_thresh,
    _validate_protein_lists,
    validate_superpose_vectors,
)
from src.organism_list import get_organism_list
from src.names import cal_string_suggestions
from src.impact_engine import (
    simulate_impact,
    validate_impact_params,
    validate_propagation_mode,
)
from src.optimizer import optimize_targets
from src.patient_engine import resolve_cohort_barcodes_request
from src.drug_groups import analyze_drug_groups, simulate_drug_sandbox
from src.common.configuration import pgdb
from flask_cors import CORS, cross_origin
from io import StringIO
import json
import math
# import logging

# logging.basicConfig(
#     level=logging.INFO,
#     format="%(asctime)s | %(levelname)s | %(message)s"
# )

# logging.info("Flask app started")

app = Flask(__name__)
pgdb.init_app(app)
cors = CORS(app, resources={r"/api/": {"origins": "*"}})
app.config['CORS_HEADERS'] = 'Content-Type'
app.config['EXECUTOR_TYPE'] = 'thread'
app.config['EXECUTOR_MAX_WORKERS'] = 6
app.config['MAX_CONTENT_LENGTH'] = 50 * 1024 * 1024

MAX_PROTEINS_PER_REQUEST = 100000
MAX_SELECTED_VECTORS = 100
MAX_PROTEIN_NAME_LEN = 256
MAX_SAVE_GRAPHS_WORK = 500_000

@app.route('/api/', methods=["GET"])
@cross_origin(origin='*',headers=['Content-Type','Authorization'])
def index():
    return 'Welcome to the backend server.'


@app.route("/api/organism", methods=["GET"])
@cross_origin(origin='*',headers=['Content-Type','Authorization'])
def cal_organism_list():
    organism_list = get_organism_list()

    return json.dumps(
        {"organisms":  [ob.__dict__ for ob in organism_list]}
    )


def _parse_json_object():
    request_data = request.get_json(silent=True)
    if not isinstance(request_data, dict):
        return None
    return request_data


def _validate_organism(organism) -> int:
    if organism is None or isinstance(organism, bool) or not isinstance(organism, (int, str)):
        raise ValueError("organism must be a positive 32-bit integer")
    if isinstance(organism, str):
        if "\x00" in organism:
            raise ValueError("organism must not contain NUL bytes")
        if len(organism) > 64:
            raise ValueError("organism must be a positive 32-bit integer")
        stripped = organism.strip()
        if not stripped or not stripped.isascii() or not stripped.isdigit():
            raise ValueError("organism must be a positive 32-bit integer")
        organism = int(stripped)
    if organism < 1 or organism > 2_147_483_647:
        raise ValueError("organism must be between 1 and 2147483647")
    return organism


def _validate_protein_name(name, field_name: str = "name", allow_blank: bool = False) -> str:
    if not isinstance(name, str):
        raise ValueError(f"{field_name} must be a string")
    if len(name) > MAX_PROTEIN_NAME_LEN:
        raise ValueError(f"{field_name} exceeds maximum allowed length of {MAX_PROTEIN_NAME_LEN}")
    if "\x00" in name:
        raise ValueError(f"{field_name} must not contain NUL bytes")
    if not allow_blank and not name.strip():
        raise ValueError(f"{field_name} must be a non-empty string")
    return name


@app.route("/api/names", methods=["POST"])
@cross_origin(origin='*',headers=['Content-Type','Authorization'])
def cal_matching_list():
    request_data = _parse_json_object()
    if request_data is None:
        return jsonify({"error": "Request body must be a JSON object"}), 400

    try:
        org_names = request_data["org_names"]
        organism = _validate_organism(request_data["organism"])
        if not isinstance(org_names, list):
            raise ValueError("org_names must be a list of strings")
        if len(org_names) > MAX_PROTEINS_PER_REQUEST:
            raise ValueError(f"org_names exceeds maximum allowed length of {MAX_PROTEINS_PER_REQUEST}")
        for name in org_names:
            _validate_protein_name(name, field_name="org_names element", allow_blank=True)
    except (KeyError, TypeError, ValueError) as exc:
        return jsonify({"error": str(exc)}), 400

    unique_org_names = list(dict.fromkeys(org_names))
    matching_list = cal_string_suggestions(unique_org_names, organism)

    return json.dumps(matching_list)


@app.route("/api/validate", methods=["POST"])
@cross_origin(origin='*',headers=['Content-Type','Authorization'])
def validate_name():
    request_data = _parse_json_object()
    if request_data is None:
        return jsonify({"error": "Request body must be a JSON object"}), 400

    try:
        name = _validate_protein_name(request_data["name"], field_name="name", allow_blank=False)
        organism = _validate_organism(request_data["organism"])
    except (KeyError, TypeError, ValueError) as exc:
        return jsonify({"error": str(exc)}), 400

    matching_id = cal_string_id(name, organism)

    return json.dumps(matching_id)


@app.route("/api/graphs", methods=["POST"])
@cross_origin(origin='*',headers=['Content-Type','Authorization'])
def cal_graph_data():
    request_data = request.get_json(silent=True)
    if not isinstance(request_data, dict):
        return jsonify({"error": "Request body must be a JSON object"}), 400

    try:
        values_map = request_data["values_map"]
        thresh_pos = request_data["thresh_pos"]
        thresh_neg = request_data["thresh_neg"]
        score_thresh = _parse_score_thresh(request_data["score_thresh"])
        proteins = request_data["proteins"]
        string_names = request_data["string_names"]
        ids = request_data["ids"]
        if (
            not isinstance(values_map, dict)
            or not isinstance(proteins, list)
            or not isinstance(string_names, list)
            or not isinstance(ids, list)
            or not (len(proteins) == len(ids) == len(string_names))
        ):
            raise ValueError("Invalid request payload structure")
        if len(proteins) > MAX_PROTEINS_PER_REQUEST:
            raise ValueError(f"proteins exceeds maximum allowed length of {MAX_PROTEINS_PER_REQUEST}")
        raw_lambda_mode = request_data.get("lambda_mode")
        if raw_lambda_mode is None:
            lambda_mode = False
        elif not isinstance(raw_lambda_mode, bool):
            raise ValueError("lambda_mode must be a boolean")
        else:
            lambda_mode = raw_lambda_mode
        lambda_val = request_data.get("lambda")
        clean_ids, id_to_nodes = clean_data(
            proteins,
            ids,
            string_names,
            values_map,
            thresh_pos,
            thresh_neg,
            lambda_val=lambda_val,
            lambda_mode=lambda_mode,
        )
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        return jsonify({"error": str(exc)}), 400

    if not clean_ids:
        return json.dumps({"nodes": [], "links": [], "drugs": {}}), 200

    with pgdb.get_connection() as con:
        with con.cursor() as cur:
            cur.execute("CREATE TEMP TABLE temp_protein_ids(idx serial, id integer) ON COMMIT DROP")

            buf = StringIO("\n".join(str(id) for id in clean_ids))
            sql = "COPY temp_protein_ids (id) FROM STDIN WITH (FORMAT text);"
            cur.copy_expert(sql, buf)

        nodes_list, links_list, drug_info = build_Network(con, id_to_nodes, score_thresh)
    
    return json.dumps(
        {
            "nodes": [ob.__dict__ for ob in nodes_list],
            "links": [ob.__dict__ for ob in links_list],
            "drugs": drug_info
        }
    )


@app.route("/api/superpose", methods=["POST"])
@cross_origin(origin='*',headers=['Content-Type','Authorization'])
def superpose_graph_data():
    request_data = request.get_json(silent=True)
    if not isinstance(request_data, dict):
        return jsonify({"error": "Request body must be a JSON object"}), 400

    selected_vectors = request_data.get("selected_vectors")
    vectors = request_data.get("vectors")
    raw_values = request_data.get("raw_values")
    proteins = request_data.get("proteins")
    ids = request_data.get("ids")
    string_names = request_data.get("string_names")

    if not isinstance(selected_vectors, list) or len(selected_vectors) == 0 or not all(isinstance(v, str) and v for v in selected_vectors):
        return jsonify({"error": "selected_vectors must be a non-empty list of non-empty strings"}), 400
    if len(selected_vectors) > MAX_SELECTED_VECTORS:
        return jsonify({"error": f"selected_vectors exceeds maximum allowed length of {MAX_SELECTED_VECTORS}"}), 400
    if not isinstance(vectors, dict):
        return jsonify({"error": "vectors must be a JSON object"}), 400
    if raw_values is not None and not isinstance(raw_values, dict):
        return jsonify({"error": "raw_values must be a JSON object"}), 400
    if (
        not isinstance(proteins, list)
        or not isinstance(ids, list)
        or not isinstance(string_names, list)
        or not (len(proteins) == len(ids) == len(string_names))
    ):
        return jsonify({"error": "proteins, ids, and string_names must be lists of identical length"}), 400
    if len(proteins) > MAX_PROTEINS_PER_REQUEST:
        return jsonify({"error": f"proteins exceeds maximum allowed length of {MAX_PROTEINS_PER_REQUEST}"}), 400

    try:
        score_thresh_val = _parse_score_thresh(request_data.get("score_thresh"))
        raw_lambda_mode = request_data.get("lambda_mode")
        if raw_lambda_mode is None:
            lambda_mode = False
        elif not isinstance(raw_lambda_mode, bool):
            raise ValueError("lambda_mode must be a boolean")
        else:
            lambda_mode = raw_lambda_mode
        validate_superpose_vectors(selected_vectors, vectors, raw_values)
        clean_ids, id_to_nodes = clean_superposed_data(
            proteins,
            ids,
            string_names,
            selected_vectors,
            vectors,
            raw_values,
            lambda_mode=lambda_mode,
        )
    except (TypeError, ValueError, OverflowError) as exc:
        return jsonify({"error": str(exc)}), 400

    if not clean_ids:
        return json.dumps({"nodes": [], "links": [], "drugs": {}}), 200

    with pgdb.get_connection() as con:
        with con.cursor() as cur:
            cur.execute("CREATE TEMP TABLE temp_protein_ids(idx serial, id integer) ON COMMIT DROP")

            buf = StringIO("\n".join(str(protein_id) for protein_id in clean_ids))
            sql = "COPY temp_protein_ids (id) FROM STDIN WITH (FORMAT text);"
            cur.copy_expert(sql, buf)

        nodes_list, links_list, drug_info = build_Network(con, id_to_nodes, score_thresh_val)

    return json.dumps(
        {
            "nodes": [ob.__dict__ for ob in nodes_list],
            "links": [ob.__dict__ for ob in links_list],
            "drugs": drug_info,
        }
    )

@app.route("/api/saveGraphs", methods=["POST"])
@cross_origin(origin='*',headers=['Content-Type','Authorization'])
def calc_all_graph_data():
    request_data = _parse_json_object()
    if request_data is None:
        return jsonify({"error": "Request body must be a JSON object"}), 400

    try:
        headers_data = request_data["headers_data"]
        proteins = request_data["proteins"]
        string_names = request_data["string_names"]
        ids = request_data["ids"]
        score_thresh = _parse_score_thresh(request_data["score_thresh"])

        if not isinstance(headers_data, dict):
            raise ValueError("headers_data must be a JSON object")
        if len(headers_data) > MAX_SELECTED_VECTORS:
            raise ValueError(f"headers_data exceeds maximum allowed vectors of {MAX_SELECTED_VECTORS}")
        if (
            not isinstance(proteins, list)
            or not isinstance(ids, list)
            or not isinstance(string_names, list)
            or not (len(proteins) == len(ids) == len(string_names))
        ):
            raise ValueError("proteins, ids, and string_names must be lists of identical length")
        if len(proteins) > MAX_PROTEINS_PER_REQUEST:
            raise ValueError(f"proteins exceeds maximum allowed length of {MAX_PROTEINS_PER_REQUEST}")
        if len(headers_data) * len(proteins) > MAX_SAVE_GRAPHS_WORK:
            raise ValueError(f"headers_data * proteins exceeds maximum work budget of {MAX_SAVE_GRAPHS_WORK}")
        _validate_protein_lists(proteins, ids, string_names)

        if not headers_data:
            for internal_id in ids:
                _parse_protein_id(internal_id)

        cleaned_headers = []
        for key, data in headers_data.items():
            if not isinstance(key, str) or not key:
                raise ValueError("headers_data keys must be non-empty strings")
            if not isinstance(data, dict):
                raise ValueError(f"headers_data['{key}'] must be a JSON object")
            values_map = data["values_map"]
            thresh_pos = data["thresh_pos"]
            thresh_neg = data["thresh_neg"]
            clean_ids, id_to_nodes = clean_data(
                proteins, ids, string_names, values_map, thresh_pos, thresh_neg
            )
            cleaned_headers.append((key, clean_ids, id_to_nodes))
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        return jsonify({"error": str(exc)}), 400

    allGraphs = {}
    if not any(clean_ids for _, clean_ids, _ in cleaned_headers):
        for key, _, _ in cleaned_headers:
            allGraphs[key] = {"nodes": [], "links": [], "drugs": {}}
        return json.dumps(allGraphs)

    with pgdb.get_connection() as con:
        for key, clean_ids, id_to_nodes in cleaned_headers:
            if not clean_ids:
                allGraphs[key] = {"nodes": [], "links": [], "drugs": {}}
                continue

            with con.cursor() as cur:
                cur.execute("CREATE TEMP TABLE temp_protein_ids(idx serial, id integer) ON COMMIT DROP")

                buf = StringIO("\n".join(str(id) for id in clean_ids))
                sql = "COPY temp_protein_ids (id) FROM STDIN WITH (FORMAT text);"
                cur.copy_expert(sql, buf)

            nodes_list, links_list, drug_info = build_Network(con, id_to_nodes, score_thresh)

            with con.cursor() as cur:
                cur.execute("DROP TABLE IF EXISTS temp_protein_ids;")

            allGraphs[key] = {
                "nodes": [ob.__dict__ for ob in nodes_list],
                "links": [ob.__dict__ for ob in links_list],
                "drugs": drug_info,
            }

    return json.dumps(allGraphs)


@app.route("/api/impact", methods=["POST"])
@cross_origin(origin='*', headers=['Content-Type', 'Authorization'])
def simulate_network_impact():
    request_data = request.get_json(silent=True)
    if not isinstance(request_data, dict):
        return jsonify({"error": "Request body must be a JSON object"}), 400

    nodes = request_data.get("nodes")
    links = request_data.get("links", [])
    seeds = request_data.get("seeds")

    try:
        gamma, min_impact, max_hops = validate_impact_params(request_data)
        propagation_mode = validate_propagation_mode(request_data)
        result = simulate_impact(
            nodes,
            links,
            seeds,
            gamma=gamma,
            min_impact=min_impact,
            max_hops=max_hops,
            propagation_mode=propagation_mode,
        )
    except (TypeError, ValueError, OverflowError) as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify(result), 200


@app.route("/api/optimize", methods=["POST"])
@cross_origin(origin='*', headers=['Content-Type', 'Authorization'])
def optimize_network_targets():
    request_data = request.get_json(silent=True)
    if not isinstance(request_data, dict):
        return jsonify({"error": "Request body must be a JSON object"}), 400

    try:
        result = optimize_targets(request_data)
    except (TypeError, ValueError, OverflowError) as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify(result), 200


@app.route("/api/cohort/barcodes", methods=["POST"])
@cross_origin(origin='*', headers=['Content-Type', 'Authorization'])
def resolve_cohort_barcodes():
    request_data = _parse_json_object()
    if request_data is None:
        return jsonify({"error": "Request body must be a JSON object"}), 400

    try:
        result = resolve_cohort_barcodes_request(request_data)
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify(result), 200


@app.route("/api/drugs/groups", methods=["POST"])
@cross_origin(origin='*', headers=['Content-Type', 'Authorization'])
def get_drug_groups():
    request_data = _parse_json_object()
    if request_data is None:
        return jsonify({"error": "Request body must be a JSON object"}), 400

    try:
        result = analyze_drug_groups(request_data)
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify(result), 200


@app.route("/api/drugs/sandbox", methods=["POST"])
@cross_origin(origin='*', headers=['Content-Type', 'Authorization'])
def run_drug_sandbox():
    request_data = _parse_json_object()
    if request_data is None:
        return jsonify({"error": "Request body must be a JSON object"}), 400

    try:
        result = simulate_drug_sandbox(request_data)
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify(result), 200


if __name__ == '__main__':
    app.run(host="0.0.0.0" ,port=5000)
