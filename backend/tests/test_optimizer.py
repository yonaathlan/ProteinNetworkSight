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
from src import optimizer  # noqa: E402
from src.impact_engine import simulate_impact  # noqa: E402
from src.optimizer import optimize_targets  # noqa: E402


@pytest.fixture
def client():
    routes.app.config["TESTING"] = True
    with routes.app.test_client() as test_client:
        yield test_client


def test_binary_hop_and_decay_modes_on_simulate_impact_and_api_impact(client):
    nodes = [
        {"id": "A", "size": 1.0},
        {"id": "B", "size": 1.0},
        {"id": "C", "size": 1.0},
        {"id": "D", "size": 1.0},
    ]
    # Weak edge weights (< min_impact) still propagate in binary_hop within max_hops
    links = [
        {"source": "A", "target": "B", "score": 0.05},
        {"source": "B", "target": "C", "score": 0.05},
        {"source": "C", "target": "D", "score": 0.99},
    ]

    # Default propagation_mode is binary_hop, so weak edge weights propagate within max_hops=2
    res_default = simulate_impact(nodes, links, ["A"], gamma=0.7, min_impact=0.15, max_hops=2)
    assert res_default["params"]["propagation_mode"] == "binary_hop"
    assert res_default["params"]["gamma"] is None
    assert res_default["params"]["min_impact"] is None
    assert res_default["params"]["max_hops"] == 2
    assert set(res_default["impactedByNode"].keys()) == {"A", "B", "C"}

    # Explicit decay stops at A because 0.05 * 0.7 = 0.035 < 0.15
    res_decay = simulate_impact(
        nodes, links, ["A"], propagation_mode="decay", gamma=0.7, min_impact=0.15, max_hops=2
    )
    assert res_decay["params"]["propagation_mode"] == "decay"
    assert res_decay["params"]["gamma"] == pytest.approx(0.7)
    assert res_decay["params"]["min_impact"] == pytest.approx(0.15)
    assert set(res_decay["impactedByNode"].keys()) == {"A"}

    # binary_hop ignores gamma and min_impact, bounds strictly by max_hops=2
    res_bin = simulate_impact(
        nodes,
        links,
        ["A"],
        gamma=0.1,
        min_impact=0.99,
        max_hops=2,
        propagation_mode="binary_hop",
    )
    assert res_bin["params"] == {
        "propagation_mode": "binary_hop",
        "gamma": None,
        "min_impact": None,
        "max_hops": 2,
    }
    assert set(res_bin["impactedByNode"].keys()) == {"A", "B", "C"}
    assert "D" not in res_bin["impactedByNode"]
    assert res_bin["impactedByNode"]["B"]["impact"] == pytest.approx(1.0)
    assert res_bin["impactedByNode"]["C"]["impact"] == pytest.approx(1.0)
    assert res_bin["collapseScore"] == pytest.approx(75.0)

    with patch.object(routes.pgdb, "get_connection", side_effect=AssertionError("DB should not be called")):
        api_resp = client.post(
            "/api/impact",
            json={
                "nodes": nodes,
                "links": links,
                "seeds": ["A"],
                "propagation_mode": "binary_hop",
                "gamma": 0.1,
                "min_impact": 0.99,
                "max_hops": 2,
            },
        )
    assert api_resp.status_code == 200
    api_body = json.loads(api_resp.data)
    assert api_body["params"]["propagation_mode"] == "binary_hop"
    assert api_body["impactedCount"] == 3
    assert api_body["collapseScore"] == pytest.approx(75.0)


def test_optimizer_delegates_to_impact_engine_single_build(monkeypatch):
    build_calls = []
    sim_calls = []
    real_build = optimizer.build_impact_graph
    real_sim = optimizer.simulate_impact_on_graph

    def spy_build(nodes, links):
        build_calls.append((len(nodes), len(links)))
        return real_build(nodes, links)

    def spy_sim(graph, node_weights, seeds, **kwargs):
        sim_calls.append((tuple(seeds), kwargs))
        return real_sim(graph, node_weights, seeds, **kwargs)

    monkeypatch.setattr(optimizer, "build_impact_graph", spy_build)
    monkeypatch.setattr(optimizer, "simulate_impact_on_graph", spy_sim)

    payload = {
        "nodes": [
            {"id": "P1", "size": 2.0, "drug": [101]},
            {"id": "P2", "size": 1.0, "drug": []},
            {"id": "P3", "size": 1.0, "drug": [102]},
        ],
        "links": [
            {"source": "P1", "target": "P2", "score": 0.9},
            {"source": "P2", "target": "P3", "score": 0.8},
        ],
        "propagation_mode": "binary_hop",
        "gamma": 0.55,
        "min_impact": 0.22,
        "max_hops": 2,
        "max_targets": 1,
    }
    res = optimize_targets(payload)
    assert res["params"]["propagation_mode"] == "binary_hop"
    assert len(build_calls) == 1
    assert len(sim_calls) > 0
    for _, kwargs in sim_calls:
        assert kwargs["propagation_mode"] == "binary_hop"
        assert kwargs["gamma"] == pytest.approx(0.55)
        assert kwargs["min_impact"] == pytest.approx(0.22)
        assert kwargs["max_hops"] == 2
        assert kwargs["include_details"] is False


def test_unconstrained_vs_druggable_constrained_and_zero_druggable():
    # Hub H is undruggable and reaches all leaves; leaves L1, L2 are druggable
    payload = {
        "nodes": [
            {"id": "H", "size": 3.0, "drug": []},
            {"id": "L1", "size": 1.0, "drug": [10]},
            {"id": "L2", "size": 1.0, "drug": [11]},
            {"id": "L3", "size": 1.0, "drug": []},
        ],
        "links": [
            {"source": "H", "target": "L1", "score": 0.9},
            {"source": "H", "target": "L2", "score": 0.9},
            {"source": "H", "target": "L3", "score": 0.9},
        ],
        "propagation_mode": "decay",
        "gamma": 0.7,
        "min_impact": 0.15,
        "max_hops": 2,
        "max_targets": 1,
    }
    res = optimize_targets(payload)

    assert res["unconstrained"]["targetIds"] == ["H"]
    assert res["unconstrained"]["solver"] == "branch_and_bound"
    assert res["druggableConstrained"]["targetIds"] == ["L1"]
    assert res["druggableConstrained"]["collapseScore"] < res["unconstrained"]["collapseScore"]
    assert res["druggabilityGap"]["collapseScoreDelta"] == pytest.approx(
        round(
            res["unconstrained"]["collapseScore"]
            - res["druggableConstrained"]["collapseScore"],
            6,
        )
    )
    assert res["druggabilityGap"]["droppedKeyTargets"][0]["id"] == "H"
    assert res["druggabilityGap"]["droppedKeyTargets"][0]["reason"] == "no_drug"

    # Zero druggable nodes handled cleanly without error
    no_drug_payload = {
        "nodes": [
            {"id": "A", "size": 2.0, "drug": []},
            {"id": "B", "size": 1.0},
        ],
        "links": [{"source": "A", "target": "B", "score": 0.8}],
        "max_targets": 2,
    }
    no_drug_res = optimize_targets(no_drug_payload)
    assert no_drug_res["druggableNodeCount"] == 0
    assert no_drug_res["druggableConstrained"]["targetIds"] == []
    assert no_drug_res["druggableConstrained"]["collapseScore"] == 0.0
    assert no_drug_res["druggableConstrained"]["solver"] == "none"


def test_excluded_ids_all_excluded_and_druggability_gap():
    payload = {
        "nodes": [
            {"id": "HUB", "size": 4.0, "drug": []},
            {"id": "D1", "size": 2.0, "drug": [1]},
            {"id": "D2", "size": 1.0, "drug": [2]},
            {"id": "LEAF", "size": 1.0, "drug": []},
        ],
        "links": [
            {"source": "HUB", "target": "LEAF", "score": 0.9},
            {"source": "D1", "target": "LEAF", "score": 0.5},
            {"source": "D2", "target": "LEAF", "score": 0.4},
        ],
        "propagation_mode": "decay",
        "max_targets": 2,
        "excluded_ids": ["D1"],
    }
    res = optimize_targets(payload)
    assert res["unconstrained"]["targetIds"] == ["HUB", "D1"]
    assert res["druggableConstrained"]["targetIds"] == ["D2"]
    assert res["druggabilityGap"]["targetCountDelta"] == 1

    dropped_by_id = {d["id"]: d for d in res["druggabilityGap"]["droppedKeyTargets"]}
    assert dropped_by_id["HUB"]["reason"] == "no_drug"
    assert dropped_by_id["D1"]["reason"] == "excluded"

    # Marginal collapse % entries sum cleanly to total collapseScore
    uncon_marginal_sum = sum(t["marginalCollapsePct"] for t in res["unconstrained"]["targets"])
    assert uncon_marginal_sum == pytest.approx(res["unconstrained"]["collapseScore"], abs=1e-4)

    # All druggable nodes excluded => empty constrained set and delta == unconstrained score
    all_excl_res = optimize_targets(
        {
            **payload,
            "excluded_ids": ["D1", "D2"],
        }
    )
    assert all_excl_res["druggableConstrained"]["targetIds"] == []
    assert all_excl_res["druggableConstrained"]["targetCount"] == 0
    assert all_excl_res["druggableConstrained"]["collapseScore"] == 0.0
    assert all_excl_res["druggableConstrained"]["solver"] == "none"
    assert all_excl_res["druggabilityGap"]["collapseScoreDelta"] == pytest.approx(
        all_excl_res["unconstrained"]["collapseScore"]
    )
    assert all_excl_res["druggabilityGap"]["targetCountDelta"] == all_excl_res["unconstrained"]["targetCount"]


def test_deterministic_tie_breaking_celf_fallback_and_bnb_truncation_label(monkeypatch):
    # Symmetric disconnected pairs: (B1, B2) and (A1, A2) have identical weights
    nodes = [
        {"id": "B1", "size": 2.0, "drug": [1]},
        {"id": "B2", "size": 1.0, "drug": [2]},
        {"id": "A1", "size": 2.0, "drug": [3]},
        {"id": "A2", "size": 1.0, "drug": [4]},
        {"id": "C1", "size": 2.0, "drug": [5]},
        {"id": "C2", "size": 1.0, "drug": [6]},
    ]
    links = [
        {"source": "B1", "target": "B2", "score": 0.9},
        {"source": "A1", "target": "A2", "score": 0.9},
        {"source": "C1", "target": "C2", "score": 0.9},
    ]

    # k == 1 tie-break: A1 < B1 < C1
    res_k1_a = optimize_targets({"nodes": nodes, "links": links, "max_targets": 1})
    res_k1_b = optimize_targets({"nodes": list(reversed(nodes)), "links": links, "max_targets": 1})
    assert res_k1_a["unconstrained"]["targetIds"] == ["A1"]
    assert res_k1_b["unconstrained"]["targetIds"] == ["A1"]
    assert res_k1_a["unconstrained"]["solver"] == "branch_and_bound"

    # k == 2 exact BnB tie-break: ["A1", "B1"]
    res_k2_bnb = optimize_targets({"nodes": nodes, "links": links, "max_targets": 2})
    assert res_k2_bnb["unconstrained"]["targetIds"] == ["A1", "B1"]
    assert res_k2_bnb["unconstrained"]["solver"] == "branch_and_bound"

    # Force CELF fallback via combination/candidate limits
    with monkeypatch.context() as m:
        m.setattr(optimizer, "EXACT_COMBINATION_LIMIT", 0)
        m.setattr(optimizer, "EXACT_BNB_CANDIDATE_LIMIT", 0)
        res_celf = optimize_targets({"nodes": nodes, "links": links, "max_targets": 2})
        assert res_celf["unconstrained"]["targetIds"] == ["A1", "B1"]
        assert res_celf["unconstrained"]["solver"] == "celf_greedy"

    # Truncation by EXACT_BNB_MAX_EVALS marks solver as 'celf_greedy' (not 'branch_and_bound')
    with monkeypatch.context() as m:
        m.setattr(optimizer, "EXACT_BNB_MAX_EVALS", 1)
        res_trunc = optimize_targets({"nodes": nodes, "links": links, "max_targets": 2})
        assert res_trunc["unconstrained"]["solver"] == "celf_greedy"
        assert res_trunc["unconstrained"]["targetIds"] == ["A1", "B1"]


def test_api_optimize_database_free_and_400_validation(client, monkeypatch):
    valid_nodes = [
        {"id": "TP53", "size": 2.0, "drug": [1]},
        {"id": "MDM2", "size": 1.5, "drug": []},
    ]
    valid_links = [{"source": "TP53", "target": "MDM2", "score": 0.9}]

    with patch.object(routes.pgdb, "get_connection", side_effect=AssertionError("DB should not be called")):
        ok_resp = client.post(
            "/api/optimize",
            json={
                "nodes": valid_nodes,
                "links": valid_links,
                "propagation_mode": "decay",
                "max_targets": 2,
                "excluded_ids": [],
            },
        )
    assert ok_resp.status_code == 200
    body = json.loads(ok_resp.data)
    for key in (
        "params",
        "totalActiveWeight",
        "nodeCount",
        "druggableNodeCount",
        "unconstrained",
        "druggableConstrained",
        "druggabilityGap",
    ):
        assert key in body

    # Non-JSON / non-object
    assert client.post("/api/optimize", data="bad", content_type="text/plain").status_code == 400
    assert client.post("/api/optimize", json=["TP53"]).status_code == 400

    # Empty / missing nodes
    assert client.post("/api/optimize", json={"links": []}).status_code == 400
    assert client.post("/api/optimize", json={"nodes": [], "links": []}).status_code == 400

    # Max nodes / links exceeded
    with monkeypatch.context() as m:
        m.setattr(impact_engine, "MAX_NODES_PER_IMPACT_REQUEST", 1)
        assert client.post("/api/optimize", json={"nodes": valid_nodes, "links": []}).status_code == 400
    with monkeypatch.context() as m:
        m.setattr(impact_engine, "MAX_LINKS_PER_IMPACT_REQUEST", 0)
        assert client.post("/api/optimize", json={"nodes": valid_nodes, "links": valid_links}).status_code == 400

    # Non-finite values (NaN, Infinity, 1e308)
    for raw_bad in (
        '{"nodes":[{"id":"A","size":NaN}],"links":[]}',
        '{"nodes":[{"id":"A","weight":Infinity}],"links":[]}',
        '{"nodes":[{"id":"A","size":1.0},{"id":"B","size":1.0}],"links":[{"source":"A","target":"B","score":NaN}]}',
    ):
        assert client.post("/api/optimize", data=raw_bad, content_type="application/json").status_code == 400

    assert (
        client.post(
            "/api/optimize",
            json={"nodes": [{"id": "A", "weight": 1e308}, {"id": "B", "weight": 1e308}], "links": []},
        ).status_code
        == 400
    )

    # Invalid drug field
    for bad_drug in ("123", {"id": 1}, [True], ["1"], [1.5]):
        assert (
            client.post(
                "/api/optimize",
                json={"nodes": [{"id": "A", "drug": bad_drug}], "links": []},
            ).status_code
            == 400
        )

    # Unknown excluded_ids
    assert (
        client.post(
            "/api/optimize",
            json={"nodes": valid_nodes, "links": valid_links, "excluded_ids": ["UNKNOWN"]},
        ).status_code
        == 400
    )

    # Invalid propagation_mode
    for bad_mode in ("invalid", 123, True):
        assert (
            client.post(
                "/api/optimize",
                json={"nodes": valid_nodes, "links": valid_links, "propagation_mode": bad_mode},
            ).status_code
            == 400
        )

    # Invalid max_targets / k
    for bad_k in (0, -1, 501, True, "3", 1.5):
        assert (
            client.post(
                "/api/optimize",
                json={"nodes": valid_nodes, "links": valid_links, "max_targets": bad_k},
            ).status_code
            == 400
        )

    # Conflicting param aliases
    for conflict_payload in (
        {"nodes": valid_nodes, "links": valid_links, "propagation_mode": "decay", "propagationMode": "binary_hop"},
        {"nodes": valid_nodes, "links": valid_links, "max_targets": 2, "k": 3},
        {"nodes": valid_nodes, "links": valid_links, "excluded_ids": ["TP53"], "excludedIds": []},
    ):
        assert client.post("/api/optimize", json=conflict_payload).status_code == 400

    # MAX_EDGE_VISITS budget exceeded
    with monkeypatch.context() as m:
        m.setattr(impact_engine, "MAX_EDGE_VISITS", 1)
        resp = client.post(
            "/api/optimize",
            json={
                "nodes": [{"id": "A"}, {"id": "B"}, {"id": "C"}],
                "links": [
                    {"source": "A", "target": "B", "score": 0.9},
                    {"source": "A", "target": "C", "score": 0.9},
                ],
                "max_hops": 2,
            },
        )
        assert resp.status_code == 400
        assert "edge visits" in json.loads(resp.data)["error"]


def test_bnb_six_node_rounding_up_does_not_prune_root():
    # 6 nodes * 0.33333333 = 1.99999998, which rounds to 2.0 at 6 decimals.
    # CELF greedily picks B first (covers 4: A, B, E, F) and needs 3 targets (A, B, D),
    # whereas the exact minimal full-collapse set is ["A", "D"] (2 targets).
    nodes = [
        {"id": nid, "weight": 0.33333333, "drug": [1]}
        for nid in ("A", "B", "C", "D", "E", "F")
    ]
    links = [
        {"source": "A", "target": "B", "score": 1.0},
        {"source": "A", "target": "C", "score": 1.0},
        {"source": "D", "target": "E", "score": 1.0},
        {"source": "D", "target": "F", "score": 1.0},
        {"source": "B", "target": "E", "score": 1.0},
        {"source": "B", "target": "F", "score": 1.0},
    ]
    res = optimize_targets(
        {
            "nodes": nodes,
            "links": links,
            "propagation_mode": "binary_hop",
            "max_hops": 1,
            "max_targets": 3,
        }
    )
    assert res["totalActiveWeight"] == pytest.approx(2.0)
    assert res["unconstrained"]["solver"] == "branch_and_bound"
    assert res["unconstrained"]["targetIds"] == ["A", "D"]
    assert res["unconstrained"]["targetCount"] == 2
    assert res["unconstrained"]["impactedWeight"] == pytest.approx(2.0)
    assert res["unconstrained"]["collapseScore"] == pytest.approx(100.0)


def test_global_eval_budget_shared_across_modes_and_phases_returns_400(client, monkeypatch):
    nodes = [
        {"id": f"N{i}", "size": 1.0, "drug": [i + 1]}
        for i in range(6)
    ]
    links = [
        {"source": f"N{i}", "target": f"N{i + 1}", "score": 0.5}
        for i in range(5)
    ]

    # 1. Exceeded during solo screening
    with monkeypatch.context() as m:
        m.setattr(optimizer, "MAX_TOTAL_OPTIMIZER_EVALS", 3)
        resp = client.post(
            "/api/optimize",
            json={"nodes": nodes, "links": links, "max_targets": 1},
        )
        assert resp.status_code == 400
        assert "maximum allowed evaluations" in json.loads(resp.data)["error"]

    # 2. Shared across both modes: Mode 1 (k=1) uses 6 solo evals <= 8,
    #    Mode 2 (druggable_constrained) pushes total over 8 -> HTTP 400.
    with monkeypatch.context() as m:
        m.setattr(optimizer, "MAX_TOTAL_OPTIMIZER_EVALS", 8)
        resp = client.post(
            "/api/optimize",
            json={"nodes": nodes, "links": links, "max_targets": 1},
        )
        assert resp.status_code == 400
        assert "maximum allowed evaluations" in json.loads(resp.data)["error"]

    # 3. Bounded CELF phase: solo screening fits (6 <= 10), CELF O(N*k) exceeds 10 -> HTTP 400.
    with monkeypatch.context() as m:
        m.setattr(optimizer, "EXACT_COMBINATION_LIMIT", 0)
        m.setattr(optimizer, "EXACT_BNB_CANDIDATE_LIMIT", 0)
        m.setattr(optimizer, "MAX_TOTAL_OPTIMIZER_EVALS", 10)
        resp = client.post(
            "/api/optimize",
            json={"nodes": nodes, "links": links, "max_targets": 3},
        )
        assert resp.status_code == 400
        assert "maximum allowed evaluations" in json.loads(resp.data)["error"]

    # 4. Bounded Branch-and-Bound / ordering phase -> HTTP 400.
    with monkeypatch.context() as m:
        m.setattr(optimizer, "MAX_TOTAL_OPTIMIZER_EVALS", 15)
        resp = client.post(
            "/api/optimize",
            json={"nodes": nodes, "links": links, "max_targets": 3},
        )
        assert resp.status_code == 400
        assert "maximum allowed evaluations" in json.loads(resp.data)["error"]


def test_math_comb_skipped_when_candidates_large(monkeypatch):
    nodes = [
        {"id": f"P{i:03d}", "size": 1.0, "drug": [1] if i < 2 else []}
        for i in range(80)
    ]
    monkeypatch.setattr(
        optimizer.math,
        "comb",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            AssertionError("math.comb should not be called when candidate count is large")
        ),
    )
    res = optimize_targets({"nodes": nodes, "links": [], "max_targets": 5})
    assert res["unconstrained"]["solver"] == "celf_greedy"
    assert res["unconstrained"]["targetCount"] == 5


def test_optimizer_defaults_and_large_k_budget_safety(monkeypatch):
    nodes = [
        {"id": f"N{i:03d}", "size": float(i + 1), "drug": [i + 1] if i % 2 == 0 else []}
        for i in range(130)
    ]
    eval_calls = 0
    real_consume = optimizer._consume_eval_budget

    def spy_consume(budget):
        nonlocal eval_calls
        real_consume(budget)
        eval_calls = budget["evals"]

    monkeypatch.setattr(optimizer, "_consume_eval_budget", spy_consume)

    res = optimize_targets({"nodes": nodes, "links": []})
    assert res["params"]["propagation_mode"] == "binary_hop"
    assert res["params"]["max_hops"] == 1
    assert res["params"]["max_targets"] == 500
    assert res["unconstrained"]["solver"] == "celf_greedy"
    assert res["unconstrained"]["targetCount"] == 130
    assert res["druggableConstrained"]["targetCount"] == 65
    assert eval_calls <= optimizer.MAX_TOTAL_OPTIMIZER_EVALS


def test_optimizer_connected_500_node_budget_holds(monkeypatch):
    # Connected 500-node graph (hub-connected path) under default k=500
    n_nodes = 500
    nodes = [
        {"id": f"P{i:03d}", "size": 1.0 + (i % 5) * 0.1, "drug": [i + 1] if i % 2 == 0 else []}
        for i in range(n_nodes)
    ]
    links = [
        {"source": f"P{i:03d}", "target": f"P{i + 1:03d}", "score": 0.9}
        for i in range(n_nodes - 1)
    ]
    eval_calls = 0
    real_consume = optimizer._consume_eval_budget

    def spy_consume(budget):
        nonlocal eval_calls
        real_consume(budget)
        eval_calls = budget["evals"]

    monkeypatch.setattr(optimizer, "_consume_eval_budget", spy_consume)

    res = optimize_targets({"nodes": nodes, "links": links})
    assert res["params"]["max_targets"] == 500
    assert res["unconstrained"]["solver"] == "celf_greedy"
    assert res["unconstrained"]["collapseScore"] == pytest.approx(100.0)
    assert eval_calls <= optimizer.MAX_TOTAL_OPTIMIZER_EVALS


def test_optimizer_large_k_near_n_candidates_routes_to_celf(monkeypatch):
    nodes = [
        {"id": f"N{i:03d}", "size": 1.0, "drug": [1]}
        for i in range(100)
    ]
    monkeypatch.setattr(
        optimizer,
        "_run_branch_and_bound",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            AssertionError("_run_branch_and_bound should not be called for large k near n_candidates")
        ),
    )

    res = optimize_targets({"nodes": nodes, "links": [], "max_targets": 99})
    assert res["unconstrained"]["solver"] == "celf_greedy"
    assert res["unconstrained"]["targetCount"] == 99


def test_truncated_bnb_linear_ordering_uses_solo_collapse_not_sorted_ids(monkeypatch):
    # Nodes where lexicographic ID order ('A' < 'B' < 'C' < 'D') differs from soloCollapseScore order
    nodes = [
        {"id": "A", "size": 1.0, "drug": [1]},
        {"id": "B", "size": 2.0, "drug": [2]},
        {"id": "C", "size": 3.0, "drug": [3]},
        {"id": "D", "size": 4.0, "drug": [4]},
    ]
    with monkeypatch.context() as m:
        m.setattr(optimizer, "EXACT_BNB_MAX_EVALS", 1)
        m.setattr(optimizer, "MAX_QUADRATIC_ORDERING_TARGETS", 1)
        res = optimize_targets({"nodes": nodes, "links": [], "max_targets": 3})

    # Truncated BnB emits solver='celf_greedy' and returns sorted IDs ["B", "C", "D"];
    # linear ordering must sort by soloCollapseScore descending -> ["D", "C", "B"].
    assert res["unconstrained"]["solver"] == "celf_greedy"
    assert res["unconstrained"]["targetIds"] == ["D", "C", "B"]


def test_optimizer_excludes_inactive_candidates_yet_retains_in_denominator():
    # Inactive node X has huge weight and a drug, so if eligible it would win.
    # It must be excluded from both unconstrained and druggableConstrained candidates,
    # while remaining in totalActiveWeight denominator.
    payload = {
        "nodes": [
            {"id": "X", "size": 10.0, "drug": [1], "isActive": False},
            {"id": "A", "size": 2.0, "drug": [], "isActive": True},
            {"id": "B", "size": 1.0, "drug": [2], "isActive": True},
        ],
        "links": [
            {"source": "A", "target": "X", "score": 0.9},
        ],
        "max_targets": 1,
    }
    res = optimize_targets(payload)
    assert res["nodeCount"] == 3
    assert res["activeNodeCount"] == 2
    assert res["inactiveNodeCount"] == 1
    assert res["druggableNodeCount"] == 1
    assert res["totalActiveWeight"] == pytest.approx(13.0)

    # Unconstrained picks A (weight 2 + impacts X weight 10 = 12/13)
    assert res["unconstrained"]["targetIds"] == ["A"]
    assert res["unconstrained"]["impactedWeight"] == pytest.approx(12.0)
    assert res["unconstrained"]["collapseScore"] == pytest.approx((12.0 / 13.0) * 100.0, abs=1e-4)
    assert res["unconstrained"]["activeBlockedCount"] == 1
    assert res["unconstrained"]["activeBlockedPct"] == pytest.approx(50.0)

    # Druggable constrained can only pick B (X is inactive)
    assert res["druggableConstrained"]["targetIds"] == ["B"]
    assert res["druggableConstrained"]["activeBlockedCount"] == 1
    assert res["druggableConstrained"]["activeBlockedPct"] == pytest.approx(50.0)

    # All-inactive graph returns empty target sets with solver='none'
    all_inactive = optimize_targets(
        {
            "nodes": [
                {"id": "X1", "size": 2.0, "drug": [1], "isActive": False},
                {"id": "X2", "size": 3.0, "drug": [], "isActive": False},
            ],
            "links": [{"source": "X1", "target": "X2", "score": 0.9}],
            "max_targets": 2,
        }
    )
    assert all_inactive["activeNodeCount"] == 0
    assert all_inactive["inactiveNodeCount"] == 2
    assert all_inactive["totalActiveWeight"] == pytest.approx(5.0)
    assert all_inactive["unconstrained"]["solver"] == "none"
    assert all_inactive["unconstrained"]["targetIds"] == []
    assert all_inactive["unconstrained"]["activeBlockedCount"] == 0
    assert all_inactive["unconstrained"]["activeBlockedPct"] == 0.0
    assert all_inactive["druggableConstrained"]["solver"] == "none"
    assert all_inactive["druggableConstrained"]["activeBlockedCount"] == 0
