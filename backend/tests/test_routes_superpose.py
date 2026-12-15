import json
import sys
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

import pytest

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from src.common import configuration  # noqa: E402

with patch.object(configuration.PostgresDB, "init_app", return_value=None):
    import routes  # noqa: E402


class _FakeCursor:
    def __init__(self, state):
        self.state = state

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def execute(self, sql, params=None):
        self.state["last_sql"] = sql
        self.state["last_params"] = params

    def copy_expert(self, sql, buf):
        self.state["copied_ids"] = buf.getvalue()

    def fetchall(self):
        sql = self.state.get("last_sql", "")
        if "FROM temp_protein_ids" in sql and "items.proteins" in sql:
            return self.state.get("info_rows", [])
        if "FROM items.protein_drugs" in sql:
            return self.state.get("drug_rows", [])
        if "FROM items.drugs_info" in sql:
            return self.state.get("drug_info_rows", [])
        if "FROM network.node_node_links" in sql:
            return self.state.get("link_rows", [])
        return []


class _FakeConn:
    def __init__(self, state):
        self.state = state

    def cursor(self):
        return _FakeCursor(self.state)


def _make_mock_pgdb(state):
    @contextmanager
    def _get_connection():
        yield _FakeConn(state)

    return _get_connection


@pytest.fixture
def client():
    routes.app.config["TESTING"] = True
    with routes.app.test_client() as test_client:
        yield test_client


def _base_payload():
    return {
        "selected_vectors": ["V1", "V2"],
        "vectors": {
            "V1": {
                "values_map": {"P1": 0.5, "P2": 0.8},
                "thresh_pos": 0.1,
                "thresh_neg": -0.1,
            },
            "V2": {
                "values_map": {"P2": -0.6, "P3": -0.4},
                "thresh_pos": 0.1,
                "thresh_neg": -0.1,
            },
        },
        "raw_values": {
            "V1": {"P1": 2.0, "P2": 4.0},
            "V2": {"P2": -3.0, "P3": -1.5},
        },
        "score_thresh": 0.4,
        "proteins": ["P1", "P2", "P3"],
        "ids": [101, 102, 103],
        "string_names": ["P1_STR", "P2_STR", "P3_STR"],
    }


def test_superpose_route_builds_cross_vector_links(client):
    state = {
        "info_rows": [(101, "info1"), (102, "info2"), (103, "info3")],
        "drug_rows": [],
        "link_rows": [(101, 103, 0.85)],
    }

    with patch.object(routes.pgdb, "get_connection", side_effect=_make_mock_pgdb(state)):
        resp = client.post("/api/superpose", json=_base_payload())

    assert resp.status_code == 200
    body = json.loads(resp.data)
    assert len(body["nodes"]) == 3
    assert len(body["links"]) == 1
    assert body["links"][0]["source"] == "P1"
    assert body["links"][0]["target"] == "P3"
    assert body["links"][0]["score"] == pytest.approx(0.85)

    p2 = next(n for n in body["nodes"] if n["id"] == "P2")
    assert p2["overlapCount"] == 2
    assert p2["signConsensus"] == "mixed"
    assert p2["activeVectors"] == ["V1", "V2"]

    # Empty passing set returns 200 immediately without touching DB
    empty_payload = _base_payload()
    empty_payload["vectors"]["V1"]["values_map"] = {"P1": 0.01}
    empty_payload["vectors"]["V2"]["values_map"] = {"P3": -0.01}
    with patch.object(routes.pgdb, "get_connection", side_effect=AssertionError("DB should not be called")):
        resp_empty = client.post("/api/superpose", json=empty_payload)

    assert resp_empty.status_code == 200
    assert json.loads(resp_empty.data) == {"nodes": [], "links": [], "drugs": {}}


@pytest.mark.parametrize(
    "mutator",
    [
        lambda p: p.update({"selected_vectors": []}),
        lambda p: p.pop("selected_vectors"),
        lambda p: p.update({"selected_vectors": ["V1", "MISSING_V"]}),
        lambda p: p["vectors"]["V1"].update({"thresh_pos": -0.1}),
        lambda p: p["vectors"]["V1"].update({"thresh_neg": 0.1}),
        lambda p: p["vectors"]["V1"].update({"thresh_pos": "bad"}),
        lambda p: p["vectors"]["V1"].update({"thresh_pos": True}),
        lambda p: p.update({"score_thresh": "bad"}),
        lambda p: p.update({"score_thresh": True}),
        lambda p: p["vectors"]["V1"]["values_map"].update({"P1": "not-a-float"}),
        lambda p: p.update({"proteins": ["P1", "P2"]}),
    ],
)
def test_superpose_route_returns_400_on_invalid_input(client, mutator):
    payload = _base_payload()
    mutator(payload)
    resp = client.post("/api/superpose", json=payload)
    assert resp.status_code == 400
    assert "error" in resp.get_json()


@pytest.mark.parametrize(
    "raw_json",
    [
        # 10**400 and Infinity in score_thresh
        '{"selected_vectors":["V1"],"vectors":{"V1":{"values_map":{"P1":0.5},"thresh_pos":0.1,"thresh_neg":-0.1}},"score_thresh":' + ("1" + "0" * 400) + ',"proteins":["P1"],"ids":[101],"string_names":["S1"]}',
        '{"selected_vectors":["V1"],"vectors":{"V1":{"values_map":{"P1":0.5},"thresh_pos":0.1,"thresh_neg":-0.1}},"score_thresh":Infinity,"proteins":["P1"],"ids":[101],"string_names":["S1"]}',
        '{"selected_vectors":["V1"],"vectors":{"V1":{"values_map":{"P1":0.5},"thresh_pos":0.1,"thresh_neg":-0.1}},"score_thresh":NaN,"proteins":["P1"],"ids":[101],"string_names":["S1"]}',
        # 10**400 and Infinity in thresh_pos / thresh_neg
        '{"selected_vectors":["V1"],"vectors":{"V1":{"values_map":{"P1":0.5},"thresh_pos":' + ("1" + "0" * 400) + ',"thresh_neg":-0.1}},"score_thresh":0.4,"proteins":["P1"],"ids":[101],"string_names":["S1"]}',
        '{"selected_vectors":["V1"],"vectors":{"V1":{"values_map":{"P1":0.5},"thresh_pos":Infinity,"thresh_neg":-0.1}},"score_thresh":0.4,"proteins":["P1"],"ids":[101],"string_names":["S1"]}',
        '{"selected_vectors":["V1"],"vectors":{"V1":{"values_map":{"P1":0.5},"thresh_pos":0.1,"thresh_neg":-' + ("1" + "0" * 400) + '}},"score_thresh":0.4,"proteins":["P1"],"ids":[101],"string_names":["S1"]}',
        '{"selected_vectors":["V1"],"vectors":{"V1":{"values_map":{"P1":0.5},"thresh_pos":0.1,"thresh_neg":-Infinity}},"score_thresh":0.4,"proteins":["P1"],"ids":[101],"string_names":["S1"]}',
        # 10**400 in values_map and raw_values
        '{"selected_vectors":["V1"],"vectors":{"V1":{"values_map":{"P1":' + ("1" + "0" * 400) + '},"thresh_pos":0.1,"thresh_neg":-0.1}},"score_thresh":0.4,"proteins":["P1"],"ids":[101],"string_names":["S1"]}',
        '{"selected_vectors":["V1"],"vectors":{"V1":{"values_map":{"P1":0.5},"thresh_pos":0.1,"thresh_neg":-0.1}},"raw_values":{"V1":{"P1":' + ("1" + "0" * 400) + '}},"score_thresh":0.4,"proteins":["P1"],"ids":[101],"string_names":["S1"]}',
        # 10**400 and Infinity in ids
        '{"selected_vectors":["V1"],"vectors":{"V1":{"values_map":{"P1":0.5},"thresh_pos":0.1,"thresh_neg":-0.1}},"score_thresh":0.4,"proteins":["P1"],"ids":[' + ("1" + "0" * 400) + '],"string_names":["S1"]}',
        '{"selected_vectors":["V1"],"vectors":{"V1":{"values_map":{"P1":0.5},"thresh_pos":0.1,"thresh_neg":-0.1}},"score_thresh":0.4,"proteins":["P1"],"ids":[Infinity],"string_names":["S1"]}',
    ],
)
def test_superpose_route_returns_400_on_overflow_and_non_finite_inputs(client, raw_json):
    resp = client.post("/api/superpose", data=raw_json, content_type="application/json")
    assert resp.status_code == 400
    assert "error" in resp.get_json()


@pytest.mark.parametrize(
    "raw_json",
    [
        '{"selected_vectors":["V1"],"vectors":{"V1":{"values_map":{"P1":0.5},"thresh_pos":0.1,"thresh_neg":-0.1}},"raw_values":{"V1":{"P1":NaN}},"score_thresh":0.4,"proteins":["P1"],"ids":[101],"string_names":["S1"]}',
        '{"selected_vectors":["V1"],"vectors":{"V1":{"values_map":{"P1":0.5},"thresh_pos":0.1,"thresh_neg":-0.1}},"raw_values":{"V1":{"P1":Infinity}},"score_thresh":0.4,"proteins":["P1"],"ids":[101],"string_names":["S1"]}',
    ],
)
def test_superpose_route_non_finite_raw_values_fall_back_to_normalized(client, raw_json):
    state = {"info_rows": [(101, "info1")], "drug_rows": [], "link_rows": []}
    with patch.object(routes.pgdb, "get_connection", side_effect=_make_mock_pgdb(state)):
        resp = client.post("/api/superpose", data=raw_json, content_type="application/json")
    assert resp.status_code == 200
    body = json.loads(resp.data)
    assert body["nodes"][0]["vectorValues"]["V1"]["rawValue"] == pytest.approx(0.5)


@pytest.mark.parametrize("bad_score", [-0.1, 1.1, 400, 1e308])
def test_routes_reject_out_of_range_score_thresh_before_db(client, bad_score):
    with patch.object(routes.pgdb, "get_connection", side_effect=AssertionError("DB must not be opened")):
        sup_payload = _base_payload()
        sup_payload["score_thresh"] = bad_score
        resp_sup = client.post("/api/superpose", json=sup_payload)
        assert resp_sup.status_code == 400
        assert "error" in resp_sup.get_json()

        graph_payload = {
            "values_map": {"P1": 0.5},
            "thresh_pos": 0.1,
            "thresh_neg": -0.1,
            "score_thresh": bad_score,
            "proteins": ["P1"],
            "ids": [101],
            "string_names": ["S1"],
        }
        resp_graph = client.post("/api/graphs", json=graph_payload)
        assert resp_graph.status_code == 400
        assert "error" in resp_graph.get_json()


@pytest.mark.parametrize("bad_id", [0, -5, 2147483648, 1.5, True])
def test_routes_reject_invalid_int32_ids_before_db(client, bad_id):
    with patch.object(routes.pgdb, "get_connection", side_effect=AssertionError("DB must not be opened")):
        sup_payload = _base_payload()
        sup_payload["ids"] = [bad_id, 102, 103]
        resp_sup = client.post("/api/superpose", json=sup_payload)
        assert resp_sup.status_code == 400

        graph_payload = {
            "values_map": {"P1": 0.5},
            "thresh_pos": 0.1,
            "thresh_neg": -0.1,
            "score_thresh": 0.4,
            "proteins": ["P1"],
            "ids": [bad_id],
            "string_names": ["S1"],
        }
        resp_graph = client.post("/api/graphs", json=graph_payload)
        assert resp_graph.status_code == 400


def test_graphs_route_short_circuits_empty_and_enforces_bounds(client):
    with patch.object(routes.pgdb, "get_connection", side_effect=AssertionError("DB must not be opened")):
        resp_empty = client.post(
            "/api/graphs",
            json={
                "values_map": {"P1": 0.01},
                "thresh_pos": 0.1,
                "thresh_neg": -0.1,
                "score_thresh": 0.4,
                "proteins": ["P1"],
                "ids": [101],
                "string_names": ["S1"],
            },
        )
    assert resp_empty.status_code == 200
    assert json.loads(resp_empty.data) == {"nodes": [], "links": [], "drugs": {}}

    assert routes.app.config["MAX_CONTENT_LENGTH"] == 50 * 1024 * 1024

    too_many_vectors = _base_payload()
    too_many_vectors["selected_vectors"] = [f"V{i}" for i in range(routes.MAX_SELECTED_VECTORS + 1)]
    resp_vec = client.post("/api/superpose", json=too_many_vectors)
    assert resp_vec.status_code == 400

    with patch.object(routes, "MAX_PROTEINS_PER_REQUEST", 2):
        resp_prot = client.post("/api/superpose", json=_base_payload())
        assert resp_prot.status_code == 400


def test_postgresdb_get_connection_rolls_back_on_error():
    from unittest.mock import MagicMock

    db = configuration.PostgresDB()
    mock_conn = MagicMock()
    mock_pool = MagicMock()
    mock_pool.getconn.return_value = mock_conn
    db.pool = mock_pool

    with pytest.raises(RuntimeError, match="boom"):
        with db.get_connection() as con:
            assert con is mock_conn
            raise RuntimeError("boom")

    mock_conn.rollback.assert_called_once()
    mock_conn.commit.assert_not_called()
    mock_pool.putconn.assert_called_once_with(mock_conn)


@pytest.mark.parametrize(
    "raw_json",
    [
        '{"values_map":{"P1":0.5},"thresh_pos":0.1,"thresh_neg":-0.1,"score_thresh":Infinity,"proteins":["P1"],"ids":[101],"string_names":["S1"]}',
        '{"values_map":{"P1":0.5},"thresh_pos":' + ("1" + "0" * 400) + ',"thresh_neg":-0.1,"score_thresh":0.4,"proteins":["P1"],"ids":[101],"string_names":["S1"]}',
        '{"values_map":{"P1":' + ("1" + "0" * 400) + '},"thresh_pos":0.1,"thresh_neg":-0.1,"score_thresh":0.4,"proteins":["P1"],"ids":[101],"string_names":["S1"]}',
        '{"values_map":{"P1":0.5},"thresh_pos":0.1,"thresh_neg":-0.1,"score_thresh":0.4,"proteins":["P1"],"ids":[Infinity],"string_names":["S1"]}',
    ],
)
def test_graphs_route_returns_400_on_overflow_and_non_finite_inputs(client, raw_json):
    resp = client.post("/api/graphs", data=raw_json, content_type="application/json")
    assert resp.status_code == 400
    assert "error" in resp.get_json()
