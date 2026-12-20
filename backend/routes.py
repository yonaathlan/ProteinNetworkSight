from flask import Flask, request, jsonify
from src.validate import cal_string_id
from src.graph_data import (
    clean_data,
    clean_superposed_data,
    build_Network,
    _parse_finite_float,
    _parse_score_thresh,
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


@app.route("/api/names", methods=["POST"])
@cross_origin(origin='*',headers=['Content-Type','Authorization'])
def cal_matching_list():
    request_data = request.get_json()

    org_names = request_data["org_names"]
    organism = request_data["organism"]

    matching_list = cal_string_suggestions(org_names, organism)

    return json.dumps(matching_list)


@app.route("/api/validate", methods=["POST"])
@cross_origin(origin='*',headers=['Content-Type','Authorization'])
def validate_name():
    request_data = request.get_json()

    name = request_data["name"]
    organism = request_data["organism"]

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
        clean_ids, id_to_nodes = clean_data(proteins, ids, string_names, values_map, thresh_pos, thresh_neg)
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
        validate_superpose_vectors(selected_vectors, vectors, raw_values)
        clean_ids, id_to_nodes = clean_superposed_data(
            proteins,
            ids,
            string_names,
            selected_vectors,
            vectors,
            raw_values,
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
    allGraphs = {}
    request_data = request.get_json()
    headers_data = request_data["headers_data"]

    proteins = request_data["proteins"]
    string_names = request_data["string_names"]
    ids = request_data["ids"]
    score_thresh = request_data["score_thresh"]

    with pgdb.get_connection() as con:

        for key, data in headers_data.items():
            values_map = data["values_map"]
            thresh_pos = data["thresh_pos"]
            thresh_neg = data["thresh_neg"]

            clean_ids, id_to_nodes = clean_data(proteins, ids, string_names, values_map, thresh_pos, thresh_neg)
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
                "drugs": [ob.__dict__ for ob in drug_info]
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


if __name__ == '__main__':
    app.run(host="0.0.0.0" ,port=5000)
