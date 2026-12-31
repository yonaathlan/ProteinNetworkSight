import json
import sys
from pathlib import Path
from unittest.mock import patch

import pytest

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from src.common import configuration  # noqa: E402

with patch.object(configuration.PostgresDB, "init_app", return_value=None):
    import routes  # noqa: E402

from src import impact_engine  # noqa: E402
from src.impact_engine import (  # noqa: E402
    compute_node_weight,
    simulate_impact,
    validate_impact_params,
)


@pytest.fixture
def client():
    routes.app.config["TESTING"] = True
    with routes.app.test_client() as test_client:
        yield test_client


def test_linear_cascade():
    nodes = [{"id": "A"}, {"id": "B"}, {"id": "C"}]
    links = [
        {"source": "A", "target": "B", "score": 0.9},
        {"source": "B", "target": "C", "score": 0.8},
    ]
    res = simulate_impact(
        nodes, links, ["A"], propagation_mode="decay", gamma=0.7, min_impact=0.1, max_hops=3
    )

    assert res["seeds"] == ["A"]
    assert res["impactedCount"] == 3
    by_node = res["impactedByNode"]
    assert by_node["A"]["hop"] == 0
    assert by_node["A"]["impact"] == pytest.approx(1.0)
    assert by_node["A"]["path"] == [{"node": "A", "edgeScore": None}]

    expected_b = round(1.0 * 0.9 * 0.7, 6)
    expected_c = round((1.0 * 0.9 * 0.7) * 0.8 * 0.7, 6)
    assert by_node["B"]["hop"] == 1
    assert by_node["B"]["impact"] == pytest.approx(expected_b)
    assert by_node["B"]["path"] == [
        {"node": "A", "edgeScore": None},
        {"node": "B", "edgeScore": 0.9},
    ]

    assert by_node["C"]["hop"] == 2
    assert by_node["C"]["impact"] == pytest.approx(expected_c)
    assert by_node["C"]["path"] == [
        {"node": "A", "edgeScore": None},
        {"node": "B", "edgeScore": 0.9},
        {"node": "C", "edgeScore": 0.8},
    ]

    assert list(res["hops"].keys()) == ["1", "2"]
    assert [n["id"] for n in res["hops"]["1"]] == ["B"]
    assert [n["id"] for n in res["hops"]["2"]] == ["C"]


def test_cycles_terminate_and_forbid_revisiting_seed_or_path_nodes():
    nodes = [{"id": "A"}, {"id": "B"}, {"id": "C"}]
    links = [
        {"source": "A", "target": "B", "score": 0.9},
        {"source": "B", "target": "C", "score": 0.8},
        {"source": "C", "target": "A", "score": 0.4},
    ]
    res = simulate_impact(
        nodes, links, ["A"], propagation_mode="decay", gamma=0.7, min_impact=0.05, max_hops=5
    )

    by_node = res["impactedByNode"]
    assert by_node["A"]["hop"] == 0
    assert by_node["A"]["impact"] == pytest.approx(1.0)
    assert by_node["B"]["hop"] == 1
    assert by_node["C"]["hop"] == 2
    assert by_node["C"]["impact"] == pytest.approx(round(0.9 * 0.7 * 0.8 * 0.7, 6))
    for entry in by_node.values():
        path_nodes = [step["node"] for step in entry["path"]]
        assert len(path_nodes) == len(set(path_nodes))


def test_multiple_paths_strongest_wins_and_frontier_path_consistency():
    nodes = [{"id": "A"}, {"id": "B"}, {"id": "C"}, {"id": "D"}]
    links = [
        {"source": "A", "target": "C", "score": 0.3},
        {"source": "A", "target": "B", "score": 0.95},
        {"source": "B", "target": "C", "score": 0.95},
        {"source": "C", "target": "D", "score": 0.95},
    ]

    res_2 = simulate_impact(
        nodes, links, ["A"], propagation_mode="decay", gamma=0.7, min_impact=0.10, max_hops=2
    )
    by_node_2 = res_2["impactedByNode"]
    assert by_node_2["C"]["hop"] == 2
    assert by_node_2["C"]["impact"] == pytest.approx(round(0.95 * 0.7 * 0.95 * 0.7, 6))
    assert [s["node"] for s in by_node_2["C"]["path"]] == ["A", "B", "C"]

    # At max_hops=2, D is reached from hop-1 C (0.3 * 0.7 = 0.21), so path matches hop 2 length
    assert by_node_2["D"]["hop"] == 2
    assert by_node_2["D"]["impact"] == pytest.approx(round(0.3 * 0.7 * 0.95 * 0.7, 6))
    assert [s["node"] for s in by_node_2["D"]["path"]] == ["A", "C", "D"]
    assert len(by_node_2["D"]["path"]) == by_node_2["D"]["hop"] + 1

    res_3 = simulate_impact(
        nodes, links, ["A"], propagation_mode="decay", gamma=0.7, min_impact=0.10, max_hops=3
    )
    by_node_3 = res_3["impactedByNode"]
    assert by_node_3["D"]["hop"] == 3
    assert by_node_3["D"]["impact"] == pytest.approx(
        round((0.95 * 0.7 * 0.95 * 0.7) * 0.95 * 0.7, 6)
    )
    assert [s["node"] for s in by_node_3["D"]["path"]] == ["A", "B", "C", "D"]
    assert len(by_node_3["D"]["path"]) == by_node_3["D"]["hop"] + 1


def test_gamma_min_impact_and_max_hops_cutoff():
    nodes = [{"id": "A"}, {"id": "B"}, {"id": "C"}, {"id": "D"}]
    links = [
        {"source": "A", "target": "B", "score": 0.9},
        {"source": "B", "target": "C", "score": 0.5},
        {"source": "C", "target": "D", "score": 0.9},
    ]
    # B = 0.9 * 0.7 = 0.63; C = 0.63 * 0.5 * 0.7 = 0.2205; D = 0.2205 * 0.9 * 0.7 = 0.138915
    res_thresh = simulate_impact(
        nodes, links, ["A"], propagation_mode="decay", gamma=0.7, min_impact=0.20, max_hops=5
    )
    assert set(res_thresh["impactedByNode"].keys()) == {"A", "B", "C"}
    assert "3" not in res_thresh["hops"]
    assert res_thresh["impactedWeight"] == pytest.approx(round(1.0 + 0.63 + 0.2205, 6))

    res_hops = simulate_impact(
        nodes, links, ["A"], propagation_mode="decay", gamma=0.7, min_impact=0.05, max_hops=1
    )
    assert set(res_hops["impactedByNode"].keys()) == {"A", "B"}
    assert list(res_hops["hops"].keys()) == ["1"]


def test_superposition_weighted_collapse_score():
    links = [
        {"source": "HUB", "target": "LEAF1", "score": 0.9},
        {"source": "HUB", "target": "LEAF2", "score": 0.9},
    ]
    low_overlap_nodes = [
        {"id": "HUB", "size": 1.0, "overlapCount": 1},
        {"id": "LEAF1", "size": 1.0, "overlapCount": 1},
        {"id": "LEAF2", "size": 1.0, "overlapCount": 1},
    ]
    high_overlap_nodes = [
        {"id": "HUB", "size": 1.0, "overlapCount": 3},
        {
            "id": "LEAF1",
            "size": 1.0,
            "vectorValues": {"V1": {"value": 1, "sign": 1}, "V2": {"value": 1, "sign": 1}, "V3": {"value": 1, "sign": 1}},
        },
        {"id": "LEAF2", "size": 1.0, "overlapCount": 1},
    ]

    res_low = simulate_impact(
        low_overlap_nodes, links, ["LEAF2"], propagation_mode="decay", gamma=0.7, min_impact=0.1, max_hops=3
    )
    res_high_leaf = simulate_impact(
        high_overlap_nodes, links, ["LEAF2"], propagation_mode="decay", gamma=0.7, min_impact=0.1, max_hops=3
    )
    res_high_hub = simulate_impact(
        high_overlap_nodes, links, ["HUB"], propagation_mode="decay", gamma=0.7, min_impact=0.1, max_hops=3
    )

    assert res_low["totalActiveWeight"] == pytest.approx(3.0)
    assert res_high_hub["totalActiveWeight"] == pytest.approx(7.0)
    assert res_high_hub["impactedWeight"] > res_low["impactedWeight"]
    assert res_high_hub["collapseScore"] > res_high_leaf["collapseScore"]


def test_multiple_seeds_max_impact():
    nodes = [{"id": "S1"}, {"id": "S2"}, {"id": "X"}, {"id": "Y"}]
    links = [
        {"source": "S1", "target": "X", "score": 0.4},
        {"source": "S2", "target": "X", "score": 0.9},
        {"source": "X", "target": "Y", "score": 0.8},
    ]
    res = simulate_impact(
        nodes, links, ["S1", "S2", "S1"], propagation_mode="decay", gamma=0.7, min_impact=0.1, max_hops=3
    )

    assert res["seeds"] == ["S1", "S2"]
    by_node = res["impactedByNode"]
    assert by_node["S1"]["hop"] == 0 and by_node["S1"]["impact"] == pytest.approx(1.0)
    assert by_node["S2"]["hop"] == 0 and by_node["S2"]["impact"] == pytest.approx(1.0)
    assert by_node["X"]["impact"] == pytest.approx(round(0.9 * 0.7, 6))
    assert by_node["X"]["path"][0]["node"] == "S2"
    assert by_node["Y"]["hop"] == 2
    assert by_node["Y"]["impact"] == pytest.approx(round(0.9 * 0.7 * 0.8 * 0.7, 6))


def test_duplicate_node_ids_keep_first():
    nodes = [
        {"id": "A", "size": 2.0, "overlapCount": 1},
        {"id": "A", "size": 99.0, "overlapCount": 5},
        {"id": "B", "size": 1.0},
    ]
    links = [{"source": "A", "target": "B", "score": 0.8}]
    res = simulate_impact(
        nodes, links, ["A"], propagation_mode="decay", gamma=0.7, min_impact=0.1, max_hops=2
    )

    assert res["impactedByNode"]["A"]["weight"] == pytest.approx(2.0)
    assert res["totalActiveWeight"] == pytest.approx(3.0)


def test_api_impact_success_without_db(client):
    payload = {
        "nodes": [{"id": "TP53", "size": 2.0}, {"id": "MDM2", "size": 1.5}],
        "links": [{"source": "TP53", "target": "MDM2", "score": 0.9}],
        "seeds": ["TP53"],
        "propagation_mode": "decay",
        "gamma": 0.7,
        "min_impact": 0.15,
        "max_hops": 3,
    }
    with patch.object(routes.pgdb, "get_connection", side_effect=AssertionError("DB should not be called")):
        resp = client.post("/api/impact", json=payload)

    assert resp.status_code == 200
    body = json.loads(resp.data)
    for key in (
        "seeds",
        "params",
        "collapseScore",
        "impactedCount",
        "totalActiveWeight",
        "impactedWeight",
        "hops",
        "impactedByNode",
    ):
        assert key in body
    assert body["seeds"] == ["TP53"]
    assert body["impactedCount"] == 2


def test_api_impact_400_validation_suite(client):
    base_nodes = [{"id": "A"}, {"id": "B"}]
    base_links = [{"source": "A", "target": "B", "score": 0.8}]

    # Non-JSON / non-object body
    resp = client.post("/api/impact", data="not json", content_type="text/plain")
    assert resp.status_code == 400
    resp = client.post("/api/impact", json=["A", "B"])
    assert resp.status_code == 400

    # Missing or empty nodes
    assert client.post("/api/impact", json={"seeds": ["A"]}).status_code == 400
    assert client.post("/api/impact", json={"nodes": [], "seeds": ["A"]}).status_code == 400

    # Missing or empty seeds
    assert client.post("/api/impact", json={"nodes": base_nodes}).status_code == 400
    assert client.post("/api/impact", json={"nodes": base_nodes, "seeds": []}).status_code == 400

    # Unknown seed ID
    assert (
        client.post(
            "/api/impact",
            json={"nodes": base_nodes, "links": base_links, "seeds": ["UNKNOWN"]},
        ).status_code
        == 400
    )

    # Invalid gamma
    for bad_gamma in (-0.1, 1.1, True, "bad"):
        assert (
            client.post(
                "/api/impact",
                json={"nodes": base_nodes, "links": base_links, "seeds": ["A"], "gamma": bad_gamma},
            ).status_code
            == 400
        )
    for raw_bad in (
        '{"nodes":[{"id":"A"}],"links":[],"seeds":["A"],"gamma":NaN}',
        '{"nodes":[{"id":"A"}],"links":[],"seeds":["A"],"gamma":Infinity}',
    ):
        assert client.post("/api/impact", data=raw_bad, content_type="application/json").status_code == 400
    for non_finite in (float("nan"), float("inf")):
        with pytest.raises(ValueError):
            validate_impact_params({"gamma": non_finite})

    # Invalid min_impact
    for bad_min in (0, -0.1, 1.1, True, "bad"):
        assert (
            client.post(
                "/api/impact",
                json={"nodes": base_nodes, "links": base_links, "seeds": ["A"], "min_impact": bad_min},
            ).status_code
            == 400
        )
    for raw_bad in (
        '{"nodes":[{"id":"A"}],"links":[],"seeds":["A"],"min_impact":NaN}',
        '{"nodes":[{"id":"A"}],"links":[],"seeds":["A"],"min_impact":Infinity}',
    ):
        assert client.post("/api/impact", data=raw_bad, content_type="application/json").status_code == 400
    for non_finite in (float("nan"), float("inf")):
        with pytest.raises(ValueError):
            validate_impact_params({"min_impact": non_finite})

    # Invalid max_hops
    for bad_hops in (0, -1, 11, 1.5, True, "3"):
        assert (
            client.post(
                "/api/impact",
                json={"nodes": base_nodes, "links": base_links, "seeds": ["A"], "max_hops": bad_hops},
            ).status_code
            == 400
        )

    # Invalid link score
    for bad_link in (
        {"source": "A", "target": "B", "score": -0.1},
        {"source": "A", "target": "B", "score": 1.1},
        {"source": "A", "target": "B"},
    ):
        assert (
            client.post(
                "/api/impact",
                json={"nodes": base_nodes, "links": [bad_link], "seeds": ["A"]},
            ).status_code
            == 400
        )
    for non_finite in (float("nan"), float("inf")):
        with pytest.raises(ValueError):
            simulate_impact(base_nodes, [{"source": "A", "target": "B", "score": non_finite}], ["A"])


def test_api_impact_nodes_exceed_max_limit(client, monkeypatch):
    monkeypatch.setattr(impact_engine, "MAX_NODES_PER_IMPACT_REQUEST", 2)
    resp = client.post(
        "/api/impact",
        json={
            "nodes": [{"id": "A"}, {"id": "B"}, {"id": "C"}],
            "links": [],
            "seeds": ["A"],
        },
    )
    assert resp.status_code == 400
    assert "exceeds maximum" in json.loads(resp.data)["error"]


def test_api_impact_400_non_finite_computed_weights_and_totals(client):
    with pytest.raises(ValueError, match="finite"):
        compute_node_weight({"id": "A", "size": 1e308, "overlapCount": 2})

    overflow_node_resp = client.post(
        "/api/impact",
        json={
            "nodes": [{"id": "A", "size": 1e308, "overlapCount": 2}],
            "links": [],
            "seeds": ["A"],
        },
    )
    assert overflow_node_resp.status_code == 400
    assert "finite" in json.loads(overflow_node_resp.data)["error"]

    overflow_sum_resp = client.post(
        "/api/impact",
        json={
            "nodes": [
                {"id": "A", "weight": 1e308},
                {"id": "B", "weight": 1e308},
            ],
            "links": [{"source": "A", "target": "B", "score": 0.9}],
            "seeds": ["A"],
        },
    )
    assert overflow_sum_resp.status_code == 400
    assert "finite" in json.loads(overflow_sum_resp.data)["error"]


def test_api_impact_edge_visit_budget_exceeded(client, monkeypatch):
    assert impact_engine.MAX_EDGE_VISITS == 500_000
    monkeypatch.setattr(impact_engine, "MAX_EDGE_VISITS", 3)

    payload = {
        "nodes": [{"id": "A"}, {"id": "B"}, {"id": "C"}, {"id": "D"}],
        "links": [
            {"source": "A", "target": "B", "score": 0.9},
            {"source": "A", "target": "C", "score": 0.9},
            {"source": "B", "target": "D", "score": 0.9},
            {"source": "C", "target": "D", "score": 0.9},
        ],
        "seeds": ["A"],
        "propagation_mode": "decay",
        "gamma": 0.7,
        "min_impact": 0.1,
        "max_hops": 3,
    }
    resp = client.post("/api/impact", json=payload)
    assert resp.status_code == 400
    assert "edge visits" in json.loads(resp.data)["error"]


def test_weaker_later_hop_path_is_pruned_deterministically():
    nodes = [{"id": "A"}, {"id": "B"}, {"id": "C"}, {"id": "D"}]
    links = [
        {"source": "A", "target": "C", "score": 0.95},
        {"source": "A", "target": "B", "score": 0.95},
        {"source": "B", "target": "C", "score": 0.3},
        {"source": "C", "target": "D", "score": 0.95},
    ]
    res = simulate_impact(
        nodes, links, ["A"], propagation_mode="decay", gamma=0.7, min_impact=0.05, max_hops=4
    )
    by_node = res["impactedByNode"]
    assert by_node["C"]["hop"] == 1
    assert [s["node"] for s in by_node["C"]["path"]] == ["A", "C"]
    assert by_node["D"]["hop"] == 2
    assert [s["node"] for s in by_node["D"]["path"]] == ["A", "C", "D"]


def test_impact_defaults_binary_hop_one_hop(client):
    nodes = [{"id": "A"}, {"id": "B"}, {"id": "C"}]
    links = [
        {"source": "A", "target": "B", "score": 0.05},
        {"source": "B", "target": "C", "score": 0.9},
    ]

    res = simulate_impact(nodes, links, ["A"])
    assert res["params"] == {
        "propagation_mode": "binary_hop",
        "gamma": None,
        "min_impact": None,
        "max_hops": 1,
    }
    assert set(res["impactedByNode"].keys()) == {"A", "B"}
    assert res["impactedByNode"]["B"]["impact"] == pytest.approx(1.0)

    with patch.object(routes.pgdb, "get_connection", side_effect=AssertionError("DB should not be called")):
        resp = client.post("/api/impact", json={"nodes": nodes, "links": links, "seeds": ["A"]})
    assert resp.status_code == 200
    body = json.loads(resp.data)
    assert body["params"]["propagation_mode"] == "binary_hop"
    assert body["params"]["max_hops"] == 1
    assert set(body["impactedByNode"].keys()) == {"A", "B"}

    # Explicit 'decay' mode remains selectable
    decay_res = simulate_impact(nodes, links, ["A"], propagation_mode="decay")
    assert decay_res["params"]["propagation_mode"] == "decay"
    assert decay_res["params"]["max_hops"] == 1
    assert set(decay_res["impactedByNode"].keys()) == {"A"}


def test_inactive_nodes_coverage_seed_guard_and_hop_propagation():
    # A (active, w=2) -- B (inactive, w=3) -- C (active, w=5)
    nodes = [
        {"id": "A", "size": 2.0, "isActive": True},
        {"id": "B", "size": 3.0, "isActive": False},
        {"id": "C", "size": 5.0, "isActive": True},
    ]
    links = [
        {"source": "A", "target": "B", "score": 0.9},
        {"source": "B", "target": "C", "score": 0.9},
    ]

    # Inactive node cannot be selected as a blocking seed
    with pytest.raises(ValueError, match="Inactive node 'B'"):
        simulate_impact(nodes, links, ["B"])

    # Invalid isActive type rejected
    with pytest.raises(ValueError, match="isActive must be a boolean"):
        simulate_impact([{"id": "A", "isActive": "yes"}], [], ["A"])

    # max_hops=1 binary_hop: B receives impact for %w, totalActiveWeight includes B
    res_hop1 = simulate_impact(nodes, links, ["A"], propagation_mode="binary_hop", max_hops=1)
    assert res_hop1["totalActiveWeight"] == pytest.approx(10.0)
    assert res_hop1["impactedWeight"] == pytest.approx(5.0)
    assert res_hop1["collapseScore"] == pytest.approx(50.0)
    assert res_hop1["activeBlockedCount"] == 1
    assert res_hop1["totalActiveCount"] == 2
    assert res_hop1["activeBlockedPct"] == pytest.approx(50.0)
    assert res_hop1["impactedByNode"]["A"]["isActive"] is True
    assert res_hop1["impactedByNode"]["B"]["isActive"] is False

    # max_hops > 1: B receives impact for %w but does NOT propagate further to C
    res_hop2_bin = simulate_impact(nodes, links, ["A"], propagation_mode="binary_hop", max_hops=2)
    assert set(res_hop2_bin["impactedByNode"].keys()) == {"A", "B"}
    assert "C" not in res_hop2_bin["impactedByNode"]
    assert res_hop2_bin["activeBlockedCount"] == 1
    assert res_hop2_bin["activeBlockedPct"] == pytest.approx(50.0)

    # Same barrier holds in decay mode
    res_hop2_decay = simulate_impact(
        nodes, links, ["A"], propagation_mode="decay", gamma=0.7, min_impact=0.1, max_hops=2
    )
    assert set(res_hop2_decay["impactedByNode"].keys()) == {"A", "B"}
    assert "C" not in res_hop2_decay["impactedByNode"]
    assert res_hop2_decay["impactedWeight"] == pytest.approx(2.0 + 3.0 * (0.9 * 0.7))
    assert res_hop2_decay["activeBlockedCount"] == 1
    assert res_hop2_decay["totalActiveCount"] == 2
    assert res_hop2_decay["activeBlockedPct"] == pytest.approx(50.0)
