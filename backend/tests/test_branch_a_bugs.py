import json
import sys
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from psycopg2.extensions import (  # noqa: E402
    TRANSACTION_STATUS_ACTIVE,
    TRANSACTION_STATUS_IDLE,
    TRANSACTION_STATUS_INERROR,
    TRANSACTION_STATUS_INTRANS,
    TRANSACTION_STATUS_UNKNOWN,
)

from src.clean_uid import clean_id  # noqa: E402
from src.common.configuration import PostgresDB, pgdb  # noqa: E402
from src.graph_data import (  # noqa: E402
    BLUE,
    INFO_NOT_FOUND,
    Node,
    add_info_optimized,
    clean_data,
    get_pairs_score_optimized,
    go_back_to_original_optimized,
    make_nodes_list_optimized,
)
from src.names import NAME_NOT_FOUND, ProteinNames, init_statistics  # noqa: E402

# Import routes without attempting a live PostgreSQL pool connection.
with patch.object(PostgresDB, "init_app", lambda self, app: setattr(self, "app", app)):
    import routes  # noqa: E402


def _make_mock_connection(fetchall_return=None):
    cur = MagicMock()
    cur.__enter__.return_value = cur
    cur.__exit__.return_value = False
    if fetchall_return is not None:
        cur.fetchall.return_value = fetchall_return

    con = MagicMock()
    con.closed = 0
    con.cursor.return_value = cur
    return con, cur


@contextmanager
def _mock_pgdb_connection(con):
    yield con


# ---------------------------------------------------------------------------
# BUG-01: POST /api/saveGraphs crashes on non-empty drug_info and returns []
#         instead of {} when drug_info is empty.
# ---------------------------------------------------------------------------


def test_bug01_save_graphs_non_empty_drug_info():
    routes.app.config["TESTING"] = False
    client = routes.app.test_client()
    con, _ = _make_mock_connection()

    node = Node("TP53", "TP53", BLUE, 2.0)
    drug_info = {101: {"targets": ["TP53"], "drug_name": "Aspirin"}}

    payload = {
        "headers_data": {
            "vec1": {
                "values_map": {"TP53": 2.0},
                "thresh_pos": 0.5,
                "thresh_neg": -0.5,
            }
        },
        "proteins": ["TP53"],
        "string_names": ["TP53"],
        "ids": [100],
        "score_thresh": 0.4,
    }

    with (
        patch.object(pgdb, "get_connection", return_value=_mock_pgdb_connection(con)),
        patch.object(routes, "build_Network", return_value=([node], [], drug_info)),
    ):
        resp = client.post("/api/saveGraphs", json=payload)

    assert resp.status_code == 200
    body = json.loads(resp.data)
    assert body["vec1"]["drugs"] == {"101": {"targets": ["TP53"], "drug_name": "Aspirin"}}


def test_bug01_save_graphs_empty_drug_info_returns_dict():
    routes.app.config["TESTING"] = False
    client = routes.app.test_client()
    con, _ = _make_mock_connection()

    node = Node("TP53", "TP53", BLUE, 2.0)

    payload = {
        "headers_data": {
            "vec1": {
                "values_map": {"TP53": 2.0},
                "thresh_pos": 0.5,
                "thresh_neg": -0.5,
            }
        },
        "proteins": ["TP53"],
        "string_names": ["TP53"],
        "ids": [100],
        "score_thresh": 0.4,
    }

    with (
        patch.object(pgdb, "get_connection", return_value=_mock_pgdb_connection(con)),
        patch.object(routes, "build_Network", return_value=([node], [], {})),
    ):
        resp = client.post("/api/saveGraphs", json=payload)

    assert resp.status_code == 200
    body = json.loads(resp.data)
    assert isinstance(body["vec1"]["drugs"], dict)
    assert body["vec1"]["drugs"] == {}


# ---------------------------------------------------------------------------
# BUG-02: get_cursor() leaks unclosed cursors; get_cursor()/get_connection()
#         call putconn(con) without close=True when con.closed != 0 or rollback fails.
# ---------------------------------------------------------------------------


def test_bug02_get_cursor_closes_cursor_on_exit():
    db = PostgresDB()
    con, cur = _make_mock_connection()
    pool = MagicMock()
    pool.getconn.return_value = con
    db.pool = pool

    with db.get_cursor() as yielded_cur:
        assert yielded_cur is cur

    cur.close.assert_called_once()


def test_bug02_get_cursor_closes_dead_connection_in_pool():
    db = PostgresDB()
    con, _ = _make_mock_connection()
    con.closed = 1
    pool = MagicMock()
    pool.getconn.return_value = con
    db.pool = pool

    with db.get_cursor():
        pass

    pool.putconn.assert_called_once_with(con, close=True)


def test_bug02_get_cursor_closes_connection_when_rollback_fails():
    db = PostgresDB()
    con, _ = _make_mock_connection()
    con.rollback.side_effect = RuntimeError("broken socket")
    pool = MagicMock()
    pool.getconn.return_value = con
    db.pool = pool

    with pytest.raises(ValueError, match="query failed"):
        with db.get_cursor():
            raise ValueError("query failed")

    pool.putconn.assert_called_once_with(con, close=True)


def test_bug02_get_connection_closes_dead_connection_in_pool():
    db = PostgresDB()
    con, _ = _make_mock_connection()
    con.closed = 1
    pool = MagicMock()
    pool.getconn.return_value = con
    db.pool = pool

    with db.get_connection():
        pass

    pool.putconn.assert_called_once_with(con, close=True)


def test_bug02_get_connection_closes_connection_when_rollback_fails():
    db = PostgresDB()
    con, _ = _make_mock_connection()
    con.rollback.side_effect = RuntimeError("broken socket")
    pool = MagicMock()
    pool.getconn.return_value = con
    db.pool = pool

    with pytest.raises(ValueError, match="query failed"):
        with db.get_connection():
            raise ValueError("query failed")

    pool.putconn.assert_called_once_with(con, close=True)


# ---------------------------------------------------------------------------
# BUG-03: POST /api/names, /api/validate, and /api/saveGraphs return 500
#         (or non-400) instead of 400 on malformed/non-JSON body, missing keys,
#         or invalid numeric values.
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "endpoint,kwargs",
    [
        ("/api/names", {"data": "not-json", "content_type": "text/plain"}),
        ("/api/names", {"json": ["not", "a", "dict"]}),
        ("/api/names", {"json": {}}),
        ("/api/validate", {"data": "not-json", "content_type": "text/plain"}),
        ("/api/validate", {"json": ["not", "a", "dict"]}),
        ("/api/validate", {"json": {"name": "TP53"}}),
        ("/api/saveGraphs", {"data": "not-json", "content_type": "text/plain"}),
        ("/api/saveGraphs", {"json": ["not", "a", "dict"]}),
        ("/api/saveGraphs", {"json": {}}),
    ],
)
def test_bug03_endpoints_return_400_on_malformed_or_missing_payload(endpoint, kwargs):
    routes.app.config["TESTING"] = False
    client = routes.app.test_client()

    resp = client.post(endpoint, **kwargs)
    assert resp.status_code == 400


def test_bug03_save_graphs_returns_400_on_invalid_numeric_values():
    routes.app.config["TESTING"] = False
    client = routes.app.test_client()
    con, _ = _make_mock_connection()

    payload = {
        "headers_data": {
            "vec1": {
                "values_map": {"TP53": "not-a-number"},
                "thresh_pos": "bad",
                "thresh_neg": -0.5,
            }
        },
        "proteins": ["TP53"],
        "string_names": ["TP53"],
        "ids": [100],
        "score_thresh": "invalid",
    }

    with patch.object(pgdb, "get_connection", return_value=_mock_pgdb_connection(con)):
        resp = client.post("/api/saveGraphs", json=payload)

    assert resp.status_code == 400


# ---------------------------------------------------------------------------
# BUG-04: clean_data with duplicate OriginalName mapped to two different IDs
#         produces duplicate Node ids.
# ---------------------------------------------------------------------------


def test_bug04_clean_data_deduplicates_by_original_name():
    _, ids_to_nodes = clean_data(
        original_names=["TP53", "TP53"],
        internal_ids=[100, 200],
        string_names=["TP53_A", "TP53_B"],
        values_map={"TP53": 2.5},
        thresh_pos=1.0,
        thresh_neg=-1.0,
    )

    nodes = make_nodes_list_optimized(ids_to_nodes)
    node_ids = [n.id for n in nodes]
    assert len(node_ids) == len(set(node_ids))
    assert node_ids == ["TP53"]


# ---------------------------------------------------------------------------
# BUG-05: go_back_to_original_optimized with a self-link emits self-loop,
#         double-counts linksWeights, or emits mirrored duplicates.
# ---------------------------------------------------------------------------


def test_bug05_self_link_single_node_no_self_loop_or_double_count():
    node_a = Node("A", "STR_A", BLUE, 1.5)
    id_to_nodes = {100: [node_a]}

    links = go_back_to_original_optimized(id_to_nodes, [(100, 100, 0.8)])

    assert all(link.source != link.target for link in links)
    assert links == []
    assert node_a.links == []
    assert node_a.linksWeights == 0


def test_bug05_self_link_shared_string_id_no_self_loop_or_mirrored_duplicates():
    node_a1 = Node("A1", "STR_A", BLUE, 1.5)
    node_a2 = Node("A2", "STR_A", BLUE, 1.2)
    id_to_nodes = {100: [node_a1, node_a2]}

    links = go_back_to_original_optimized(id_to_nodes, [(100, 100, 0.8)])

    assert all(link.source != link.target for link in links)
    undirected_edges = [frozenset((link.source, link.target)) for link in links]
    assert len(undirected_edges) == len(set(undirected_edges))
    assert node_a1.linksWeights == pytest.approx(0.8)
    assert node_a2.linksWeights == pytest.approx(0.8)


# ---------------------------------------------------------------------------
# BUG-06: add_info_optimized overwrites INFO_NOT_FOUND with None when
#         annotation is NULL.
# ---------------------------------------------------------------------------


def test_bug06_add_info_optimized_preserves_info_not_found_on_null():
    node = Node("TP53", "TP53", BLUE, 1.5)
    assert node.info == INFO_NOT_FOUND

    con, _ = _make_mock_connection(fetchall_return=[(100, None)])
    add_info_optimized(con, {100: [node]})

    assert node.info == INFO_NOT_FOUND


# ---------------------------------------------------------------------------
# BUG-07: get_pairs_score_optimized uses int(score_threshold_val * 1000),
#         truncating IEEE-754 floats slightly below an integer (e.g. 0.7 - 0.4
#         == 0.29999999999999993 -> 299.99999999999994 -> 299 instead of 300)
#         and fractional thresholds like 0.2999 -> 299 instead of 300.
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "score_thresh,expected_scaled",
    [
        (0.7 - 0.4, 300),
        (0.2999, 300),
    ],
)
def test_bug07_get_pairs_score_optimized_rounds_threshold_accurately(score_thresh, expected_scaled):
    con, cur = _make_mock_connection(fetchall_return=[])

    get_pairs_score_optimized(con, score_thresh)

    cur.execute.assert_called_once()
    _, params = cur.execute.call_args[0]
    assert params == (expected_scaled,)


# ---------------------------------------------------------------------------
# BUG-08: clean_uid / complex parser truncates the last character of
#         'COMPLEX_I' and 'COMPLEX_IV'.
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "raw_name,expected",
    [
        ("COMPLEX_I", "COMPLEX I"),
        ("COMPLEX_IV", "COMPLEX IV"),
    ],
)
def test_bug08_clean_id_complex_without_trailing_delimiter(raw_name, expected):
    assert clean_id(raw_name) == expected


# ---------------------------------------------------------------------------
# BUG-09: repr(ProteinNames(...)) raises TypeError, and init_statistics marks
#         a protein with both NAME_NOT_FOUND and a valid candidate as no_match.
# ---------------------------------------------------------------------------


def test_bug09_protein_names_repr_returns_string():
    pn = ProteinNames("TP53", "TP53")
    result = repr(pn)
    assert isinstance(result, str)
    assert "TP53" in result


def test_bug09_init_statistics_preserves_valid_candidate_alongside_name_not_found():
    pn = ProteinNames("P53_ALT", "P53")
    pn.suggested_names = {NAME_NOT_FOUND: 999, "TP53": 100}

    stats = init_statistics([pn])

    assert "P53_ALT" not in stats["no_match"]
    assert "P53_ALT" in stats["alternative_match"]
    assert stats["alternative_match"]["P53_ALT"].get("TP53") == 100


# ---------------------------------------------------------------------------
# Branch A Security Regression Tests
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_organism",
    [
        "abc",
        "1_000",
        "-5",
        "0",
        "1.5",
        "",
        "   ",
        True,
        False,
        9606.0,
        0,
        -1,
        2_147_483_648,
        "2147483648",
        "9606\x00",
        "\x00",
    ],
)
@pytest.mark.parametrize(
    "endpoint,base_payload",
    [
        ("/api/names", {"org_names": ["TP53"]}),
        ("/api/validate", {"name": "TP53"}),
    ],
)
def test_sec_validate_organism_rejects_invalid_values(endpoint, base_payload, bad_organism):
    routes.app.config["TESTING"] = False
    client = routes.app.test_client()
    payload = {**base_payload, "organism": bad_organism}

    resp = client.post(endpoint, json=payload)

    assert resp.status_code == 400


@pytest.mark.parametrize("valid_organism,expected_int", [(1, 1), ("9606", 9606), (2_147_483_647, 2_147_483_647)])
def test_sec_validate_organism_accepts_positive_int32(valid_organism, expected_int):
    routes.app.config["TESTING"] = False
    client = routes.app.test_client()

    with patch.object(routes, "cal_string_id", return_value={"match_id": 100}) as mock_validate:
        resp = client.post("/api/validate", json={"name": "TP53", "organism": valid_organism})

    assert resp.status_code == 200
    mock_validate.assert_called_once_with("TP53", expected_int)


def test_sec_get_connection_catches_base_exception_and_closes_unsafe_conn():
    class CustomBaseExc(BaseException):
        pass

    db = PostgresDB()
    con, _ = _make_mock_connection()
    pool = MagicMock()
    pool.getconn.return_value = con
    db.pool = pool

    with pytest.raises(CustomBaseExc):
        with db.get_connection():
            raise CustomBaseExc("interrupted")

    con.rollback.assert_called_once()
    pool.putconn.assert_called_once_with(con, close=True)


def test_sec_get_connection_closes_active_or_errored_tx_on_base_exception():
    db = PostgresDB()
    con, _ = _make_mock_connection()
    con.get_transaction_status.return_value = TRANSACTION_STATUS_ACTIVE
    pool = MagicMock()
    pool.getconn.return_value = con
    db.pool = pool

    with pytest.raises(KeyboardInterrupt):
        with db.get_connection():
            raise KeyboardInterrupt()

    con.rollback.assert_called_once()
    pool.putconn.assert_called_once_with(con, close=True)


def test_sec_get_connection_reuses_conn_when_inerror_rolls_back_to_idle():
    db = PostgresDB()
    con, _ = _make_mock_connection()
    con.get_transaction_status.side_effect = [
        TRANSACTION_STATUS_INERROR,
        TRANSACTION_STATUS_IDLE,
    ]
    pool = MagicMock()
    pool.getconn.return_value = con
    db.pool = pool

    with pytest.raises(ValueError, match="query error"):
        with db.get_connection():
            raise ValueError("query error")

    con.rollback.assert_called_once()
    pool.putconn.assert_called_once_with(con)


def test_sec_get_connection_closes_when_tx_remains_inerror_after_rollback():
    db = PostgresDB()
    con, _ = _make_mock_connection()
    con.get_transaction_status.side_effect = [
        TRANSACTION_STATUS_INTRANS,
        TRANSACTION_STATUS_UNKNOWN,
    ]
    pool = MagicMock()
    pool.getconn.return_value = con
    db.pool = pool

    with pytest.raises(ValueError, match="query error"):
        with db.get_connection():
            raise ValueError("query error")

    con.rollback.assert_called_once()
    pool.putconn.assert_called_once_with(con, close=True)


def test_sec_names_checks_len_before_element_scan():
    routes.app.config["TESTING"] = False
    client = routes.app.test_client()

    with patch.object(routes, "MAX_PROTEINS_PER_REQUEST", 2):
        resp = client.post(
            "/api/names",
            json={"org_names": [123, 456, 789], "organism": 9606},
        )

    assert resp.status_code == 400
    body = json.loads(resp.data)
    assert "exceeds maximum allowed length" in body["error"]


def test_sec_names_deduplicates_preserving_order():
    routes.app.config["TESTING"] = False
    client = routes.app.test_client()
    expected = {"perfect_match": {"TP53": 1, "EGFR": 2}, "alternative_match": {}, "no_match": []}

    with patch.object(routes, "cal_string_suggestions", return_value=expected) as mock_suggest:
        resp = client.post(
            "/api/names",
            json={"org_names": ["TP53", "EGFR", "TP53", "TP53", "EGFR"], "organism": 9606},
        )

    assert resp.status_code == 200
    mock_suggest.assert_called_once_with(["TP53", "EGFR"], 9606)


@pytest.mark.parametrize(
    "bad_name",
    [
        "TP53\x00",
        "\x00",
        "A" * (routes.MAX_PROTEIN_NAME_LEN + 1),
    ],
)
def test_sec_names_and_validate_reject_nul_and_oversized_names(bad_name):
    routes.app.config["TESTING"] = False
    client = routes.app.test_client()

    resp_names = client.post("/api/names", json={"org_names": ["TP53", bad_name], "organism": 9606})
    resp_validate = client.post("/api/validate", json={"name": bad_name, "organism": 9606})

    assert resp_names.status_code == 400
    assert resp_validate.status_code == 400


def test_sec_save_graphs_checks_len_and_work_budget_before_element_scan():
    routes.app.config["TESTING"] = False
    client = routes.app.test_client()

    with (
        patch.object(routes, "MAX_PROTEINS_PER_REQUEST", 2),
        patch.object(routes, "_validate_protein_lists") as mock_validate_lists,
    ):
        resp = client.post(
            "/api/saveGraphs",
            json={
                "headers_data": {"vec1": {"values_map": {}, "thresh_pos": 1.0, "thresh_neg": -1.0}},
                "proteins": [1, 2, 3],
                "string_names": [1, 2, 3],
                "ids": [1, 2, 3],
                "score_thresh": 0.4,
            },
        )

    assert resp.status_code == 400
    mock_validate_lists.assert_not_called()

    with (
        patch.object(routes, "MAX_SAVE_GRAPHS_WORK", 4),
        patch.object(routes, "_validate_protein_lists") as mock_validate_lists,
    ):
        resp_budget = client.post(
            "/api/saveGraphs",
            json={
                "headers_data": {
                    "vec1": {"values_map": {}, "thresh_pos": 1.0, "thresh_neg": -1.0},
                    "vec2": {"values_map": {}, "thresh_pos": 1.0, "thresh_neg": -1.0},
                },
                "proteins": ["P1", "P2", "P3"],
                "string_names": ["P1", "P2", "P3"],
                "ids": [1, 2, 3],
                "score_thresh": 0.4,
            },
        )

    assert resp_budget.status_code == 400
    mock_validate_lists.assert_not_called()


@pytest.mark.parametrize("bad_id", ["not-an-int", 0, -5, True, 1.5])
def test_sec_save_graphs_empty_headers_data_validates_ids(bad_id):
    routes.app.config["TESTING"] = False
    client = routes.app.test_client()

    resp = client.post(
        "/api/saveGraphs",
        json={
            "headers_data": {},
            "proteins": ["TP53"],
            "string_names": ["TP53"],
            "ids": [bad_id],
            "score_thresh": 0.4,
        },
    )

    assert resp.status_code == 400


def test_sec_save_graphs_does_not_leak_internal_attribute_error():
    routes.app.config["TESTING"] = False
    client = routes.app.test_client()

    payload = {
        "headers_data": {
            "vec1": {
                "values_map": {"TP53": 2.0},
                "thresh_pos": 0.5,
                "thresh_neg": -0.5,
            }
        },
        "proteins": ["TP53"],
        "string_names": ["TP53"],
        "ids": [100],
        "score_thresh": 0.4,
    }

    with patch.object(routes, "clean_data", side_effect=AttributeError("internal secret attr")):
        resp = client.post("/api/saveGraphs", json=payload)

    assert resp.status_code == 500
    assert b"internal secret attr" not in resp.data
