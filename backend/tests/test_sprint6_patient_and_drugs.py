import json
import sys
import threading
from pathlib import Path
from unittest.mock import patch

import pytest

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from src.common import configuration  # noqa: E402

with patch.object(configuration.PostgresDB, "init_app", return_value=None):
    import routes  # noqa: E402

from src import drug_groups  # noqa: E402
from src import patient_engine  # noqa: E402
from src.drug_groups import (  # noqa: E402
    analyze_drug_groups,
    build_drug_groups,
    compute_node_final_score,
    simulate_drug_sandbox,
    solve_minimal_drug_combination,
)
from src.impact_engine import build_impact_graph  # noqa: E402
from src.patient_engine import (  # noqa: E402
    BARCODE_CACHE,
    BarcodeCache,
    DEFAULT_ERROR_LIMIT,
    STEADY_STATE_BARCODE,
    compute_barcode,
    parse_barcode_string,
    parse_l_matrix_text,
    resolve_cohort_barcodes_request,
)


@pytest.fixture
def client():
    routes.app.config["TESTING"] = True
    BARCODE_CACHE.clear()
    with patch.object(
        routes.pgdb,
        "get_connection",
        side_effect=AssertionError("Sprint 6 must remain 100% DB-free"),
    ):
        with routes.app.test_client() as test_client:
            yield test_client
    BARCODE_CACHE.clear()


def test_l_matrix_ingestion_and_barcode_threshold_boundaries():
    el = DEFAULT_ERROR_LIMIT
    assert el == pytest.approx(2.17667696445674)

    # Strict inequality |lambda| > EL: exact boundary |lambda| == EL is inactive
    bc, active = compute_barcode(
        {"P10": 3.5, "P2": el, "P1": -2.5, "P3": 2.2},
        error_limit=el,
    )
    assert bc == "P1-|P3+|P10+"
    assert [entry["process"] for entry in active] == ["P1", "P3", "P10"]
    assert [entry["sign"] for entry in active] == ["-", "+", "+"]

    # All |lambda| <= EL produces STEADY_STATE
    ss_bc, ss_active = compute_barcode({"P1": el, "P2": -el, "P3": 0.0}, error_limit=el)
    assert ss_bc == STEADY_STATE_BARCODE
    assert ss_active == []

    # CSV and TSV parsing via pandas/numpy
    csv_text = (
        "PatientID,P1,P2,P3\n"
        f"PatA,-3.0,{el},4.5\n"
        "PatB,0.5,-1.2,2.1\n"
    )
    procs_csv, pts_csv = parse_l_matrix_text(csv_text)
    assert procs_csv == ["P1", "P2", "P3"]
    assert pts_csv["PatA"]["P1"] == pytest.approx(-3.0)
    assert pts_csv["PatB"]["P3"] == pytest.approx(2.1)

    tsv_text = "PatientID\tP1\tP2\tP3\nPatA\t-3.0\t0.1\t4.5\n"
    procs_tsv, pts_tsv = parse_l_matrix_text(tsv_text)
    assert procs_tsv == ["P1", "P2", "P3"]
    assert pts_tsv["PatA"]["P3"] == pytest.approx(4.5)

    # Structured patients dict & list ingestion
    res_dict = resolve_cohort_barcodes_request(
        {"patients": {"PatA": {"P1": -3.0, "P2": el, "P3": 4.5}, "PatB": {"P1": 0.2, "P2": -1.0, "P3": 2.0}}},
        cache=BarcodeCache(),
    )
    assert res_dict["patientCount"] == 2
    assert res_dict["distinctBarcodeCount"] == 2
    by_id = {p["patientId"]: p for p in res_dict["patients"]}
    assert by_id["PatA"]["barcode"] == "P1-|P3+"
    assert by_id["PatB"]["barcode"] == STEADY_STATE_BARCODE
    assert by_id["PatB"]["isSteadyState"] is True

    res_list = resolve_cohort_barcodes_request(
        {
            "patients": [
                {"patientId": "PatA", "lambdas": {"P1": -3.0, "P2": 0.0}},
                {"patient_id": "PatB", "lambdas": {"P1": 0.0, "P2": 0.0}},
            ]
        },
        cache=BarcodeCache(),
    )
    assert res_list["patientCount"] == 2


def test_cache_aside_hits_patient_isolation_and_direct_lookup(client):
    # Cohort with two patients sharing "P1-|P2+" with distinct lambda magnitudes
    resp = client.post(
        "/api/cohort/barcodes",
        json={
            "l_matrix_text": (
                "Patient,P1,P2,P3\n"
                "Pat_1,-3.2,4.1,0.5\n"
                "Pat_2,-8.9,6.4,-0.2\n"
                "Pat_3,0.1,-0.2,0.3\n"
            ),
            "process_to_vector": {"P1": "G1", "P2": "G2", "P3": "G3"},
        },
    )
    assert resp.status_code == 200
    body = json.loads(resp.data)
    assert body["patientCount"] == 3
    assert body["distinctBarcodeCount"] == 2

    p1, p2, p3 = body["patients"]
    assert p1["patientId"] == "Pat_1"
    assert p1["barcode"] == "P1-|P2+"
    assert p1["cacheHit"] is False
    assert p1["lambdas"] == pytest.approx({"G1": -3.2, "G2": 4.1, "G3": 0.5})
    assert p1["activeProcessLambdas"] == pytest.approx({"G1": -3.2, "G2": 4.1})

    # Pat_2 shares "P1-|P2+" -> hits cache, yet retains its own real lambdas
    assert p2["patientId"] == "Pat_2"
    assert p2["barcode"] == "P1-|P2+"
    assert p2["cacheHit"] is True
    assert p2["lambdas"] == pytest.approx({"G1": -8.9, "G2": 6.4, "G3": -0.2})
    assert p2["activeProcessLambdas"] == pytest.approx({"G1": -8.9, "G2": 6.4})

    assert p3["barcode"] == STEADY_STATE_BARCODE
    assert p3["isSteadyState"] is True
    assert p3["cacheHit"] is False

    stats_after_cohort = body["cacheStats"]
    assert stats_after_cohort["hits"] == 1
    assert stats_after_cohort["misses"] == 2

    # Ensure BarcodeCache itself never stores patientId or real patient lambdas
    for cached_val in BARCODE_CACHE._entries.values():
        assert set(cached_val.keys()) == {
            "barcode",
            "isSteadyState",
            "activeVectors",
            "activeProcesses",
            "unitLambdas",
        }
        assert "patientId" not in cached_val
        assert "lambdas" not in cached_val
        assert "activeProcessLambdas" not in cached_val
        for proc_desc in cached_val["activeProcesses"]:
            assert "lambda" not in proc_desc
            assert set(proc_desc.keys()) == {
                "process",
                "vector",
                "sign",
                "canonicalLambda",
            }

    # Direct barcode lookup with reordered tokens after patient resolution hits cache
    # and returns strictly sign-based unit +-1.0 lambdas (never Pat_1 or Pat_2's real lambdas)
    direct_resp = client.post(
        "/api/cohort/barcodes",
        json={
            "barcode": "P2+|P1-",
            "process_to_vector": {"P1": "G1", "P2": "G2", "P3": "G3"},
        },
    )
    assert direct_resp.status_code == 200
    direct_body = json.loads(direct_resp.data)
    assert direct_body["barcode"] == "P1-|P2+"
    assert direct_body["cacheHit"] is True
    assert direct_body["unitLambdas"] == {"G1": -1.0, "G2": 1.0}
    assert direct_body["activeProcessLambdas"] == {"G1": -1.0, "G2": 1.0}
    assert direct_body["lambdas"] == {"G1": -1.0, "G2": 1.0}
    assert direct_body["cacheStats"]["hits"] == 2


def test_process_to_vector_collision_rule_in_unit_lambdas():
    cache = BarcodeCache()
    # Rule: net sign across colliding active processes; 0-sum tie broken by
    # canonically first process (_canonical_process_sort_key).
    p2v_tie = {"P1": "G1", "P2": "G1"}
    r1 = resolve_cohort_barcodes_request(
        {"barcode": "P2+|P1-", "process_to_vector": p2v_tie},
        cache=cache,
    )
    assert r1["barcode"] == "P1-|P2+"
    assert r1["activeVectors"] == ["G1"]
    assert r1["unitLambdas"] == {"G1": -1.0}
    assert r1["activeProcessLambdas"] == {"G1": -1.0}

    # Same canonical key regardless of token order hits cache with identical unitLambdas
    r2 = resolve_cohort_barcodes_request(
        {"barcode": "P1-|P2+", "process_to_vector": p2v_tie},
        cache=cache,
    )
    assert r2["cacheHit"] is True
    assert r2["unitLambdas"] == {"G1": -1.0}

    # Majority positive (P1-, P2+, P3+ -> net +1.0) overrides canonical-first negative P1-
    p2v_maj = {"P1": "G1", "P2": "G1", "P3": "G1"}
    r3 = resolve_cohort_barcodes_request(
        {"barcode": "P3+|P1-|P2+", "process_to_vector": p2v_maj},
        cache=cache,
    )
    assert r3["barcode"] == "P1-|P2+|P3+"
    assert r3["unitLambdas"] == {"G1": 1.0}


def test_barcode_cache_locking_and_thread_safety():
    cache = BarcodeCache(maxsize=64)
    # Pre-seed an unrelated key so another thread can look it up while compute_fn is paused
    cache.put("fp1", "EXISTING+", {
        "barcode": "EXISTING+",
        "isSteadyState": False,
        "activeVectors": ["EXISTING"],
        "activeProcesses": [
            {"process": "EXISTING", "vector": "EXISTING", "sign": "+", "canonicalLambda": 1.0}
        ],
        "unitLambdas": {"EXISTING": 1.0},
    })

    entered_compute = threading.Event()
    release_compute = threading.Event()
    non_blocking_read_ok = threading.Event()

    def slow_compute():
        entered_compute.set()
        assert release_compute.wait(timeout=3.0)
        return {
            "barcode": "P1+",
            "isSteadyState": False,
            "activeVectors": ["P1"],
            "activeProcesses": [
                {"process": "P1", "vector": "P1", "sign": "+", "canonicalLambda": 1.0}
            ],
            "unitLambdas": {"P1": 1.0},
        }

    holder: dict[str, object] = {}

    def worker_miss():
        val, hit = cache.get_or_compute("fp1", "P1+", slow_compute)
        holder["val"] = val
        holder["hit"] = hit

    t = threading.Thread(target=worker_miss)
    t.start()
    assert entered_compute.wait(timeout=2.0)

    # Verify cache.get() and cache.stats() do NOT block while slow_compute runs outside _lock
    def reader():
        got = cache.get("fp1", "EXISTING+")
        st = cache.stats()
        if got is not None and st["size"] == 1:
            non_blocking_read_ok.set()

    t_read = threading.Thread(target=reader)
    t_read.start()
    assert non_blocking_read_ok.wait(timeout=1.5), "Cache lock was held during compute_fn!"
    t_read.join(timeout=2.0)

    release_compute.set()
    t.join(timeout=2.0)
    assert holder["hit"] is False
    assert holder["val"]["barcode"] == "P1+"

    # Concurrent threads hitting and missing across shared keys
    concurrent_cache = BarcodeCache(maxsize=128)
    errors: list[Exception] = []
    results: list[str] = []
    results_lock = threading.Lock()

    def concurrent_worker(idx: int):
        try:
            bc = f"P{idx % 5}+|P{(idx + 1) % 5}-"
            res = resolve_cohort_barcodes_request(
                {"barcode": bc},
                cache=concurrent_cache,
            )
            with results_lock:
                results.append(res["barcode"])
        except Exception as exc:
            errors.append(exc)

    threads = [threading.Thread(target=concurrent_worker, args=(i,)) for i in range(40)]
    for th in threads:
        th.start()
    for th in threads:
        th.join(timeout=5.0)

    assert not errors
    assert len(results) == 40


def test_dual_inhibitor_merging_and_alias_phosphosite_upstream_gcov(client):
    nodes = [
        {"id": "EGFR_pY1068", "string_name": "EGFR(ERBB1)", "size": 3.0, "isActive": True, "drug": [101]},
        {"id": "HER2", "string_name": "ERBB2", "size": 3.0, "isActive": True},
        {"id": "BRAF", "string_name": "BRAF", "size": 2.0, "isActive": True},
        {"id": "INACTIVE_PROT", "string_name": "INACTIVE_PROT", "size": 0.0, "isActive": False, "drug": [999]},
    ]
    links = [
        {"source": "EGFR_pY1068", "target": "BRAF", "score": 0.9},
        {"source": "HER2", "target": "BRAF", "score": 0.9},
    ]
    drugs = {
        "101": {"drug_id": 101, "drug_name": "Afatinib", "FDA": True, "EMA": True, "DrugBank_ID": "DB08916", "targets": ["EGFR_pY1068", "ERBB2"]},
        "102": {"drug_id": 102, "drug_name": "Lapatinib", "FDA": True, "EMA": True, "DrugBank_ID": "DB01259", "targets": ["UPSTREAM_EGF", "HER2_pS473"]},
        "999": {"drug_id": 999, "drug_name": "InactiveOnlyDrug", "targets": ["INACTIVE_PROT"]},
    }

    resp = client.post(
        "/api/drugs/groups",
        json={
            "nodes": nodes,
            "links": links,
            "drugs": drugs,
            "upstream_map": {"UPSTREAM_EGF": ["EGFR"]},
        },
    )
    assert resp.status_code == 200
    body = json.loads(resp.data)

    # Afatinib + Lapatinib merge into 1 Dual EGFR/HER2 Inhibitor group (counting as 1 drug)
    groups = body["drugGroups"]
    assert len(groups) == 1
    grp = groups[0]
    assert grp["groupId"] == "dual_egfr_her2"
    assert grp["drugCount"] == 1
    assert grp["memberDrugCount"] == 2
    assert grp["isDualInhibitor"] is True
    assert grp["targetIds"] == ["EGFR_pY1068", "HER2"]
    assert [d["drug_name"] for d in grp["drugs"]] == ["Afatinib", "Lapatinib"]
    assert body["minimalCombination"]["drugCount"] == 1
    assert body["minimalCombination"]["groupIds"] == ["dual_egfr_her2"]


def test_minimal_combination_tolerance_and_tie_breakers():
    # Graph total weight = 10.0:
    # A (weight 8.2) + B (weight 0.8) + C (weight 1.0)
    # Drug 1 covers A -> %w = 82.0%; Drug 2 covers B -> %w = 8.0%.
    # Combined max %w = 90.0%, TOL = 10.0% => threshold = 80.0%.
    # Size-1 Drug 1 (82.0% >= 80.0%) must be chosen instead of size-2 (90.0%).
    nodes = [
        {"id": "A", "size": 8.2, "isActive": True, "drug": [1]},
        {"id": "B", "size": 0.8, "isActive": True, "drug": [2]},
        {"id": "C", "size": 1.0, "isActive": True},
    ]
    drugs = {
        "1": {"drug_id": 1, "drug_name": "DrugA", "targets": ["A"]},
        "2": {"drug_id": 2, "drug_name": "DrugB", "targets": ["B"]},
    }
    res = analyze_drug_groups(
        {
            "nodes": nodes,
            "links": [],
            "drugs": drugs,
            "tolerance_pct": 10.0,
        }
    )
    min_comb = res["minimalCombination"]
    assert min_comb["solver"] == "exhaustive"
    assert min_comb["drugCount"] == 1
    assert min_comb["maxCollapseScore"] == pytest.approx(90.0)
    assert min_comb["collapseScore"] == pytest.approx(82.0)
    assert min_comb["targetIds"] == ["A"]

    # Tie-breaker (1): more main targets wins when both size-1 groups meet TOL = 10
    # Group 1 covers {T1, T2} (weight 4.2 + 4.2 = 8.4 -> 84%); Group 2 covers {T3} (weight 8.6? wait: keep total=10 -> use hub propagation)
    nodes_tb1 = [
        {"id": "T1", "size": 2.0, "signedSum": 1.0, "linksWeights": 0.0, "isActive": True, "drug": [1]},
        {"id": "T2", "size": 2.0, "signedSum": 1.0, "linksWeights": 0.0, "isActive": True, "drug": [1]},
        {"id": "T3", "size": 4.0, "signedSum": 5.0, "linksWeights": 0.0, "isActive": True, "drug": [2]},
        {"id": "H1", "size": 4.5, "isActive": True},
        {"id": "H2", "size": 0.5, "isActive": True},
    ]
    # Total weight = 13.0. T1+T2 -> H1 (8.5 -> 65.4%); T3 -> H1 (8.5 -> 65.4%); max = 12.5 -> 96.15% -> too big delta.
    # Make T1+T2+H1 = 8.5, T3+H1 = 8.5, T1+T2+T3+H1 = 9.0? Keep T3 weight small and shared hub large!
    nodes_tb1 = [
        {"id": "T1", "size": 0.25, "signedSum": 1.0, "linksWeights": 0.0, "isActive": True, "drug": [1]},
        {"id": "T2", "size": 0.25, "signedSum": 1.0, "linksWeights": 0.0, "isActive": True, "drug": [1]},
        {"id": "T3", "size": 0.5, "signedSum": 5.0, "linksWeights": 0.0, "isActive": True, "drug": [2]},
        {"id": "HUB", "size": 9.0, "isActive": True},
    ]
    links_tb1 = [
        {"source": "T1", "target": "HUB", "score": 0.9},
        {"source": "T2", "target": "HUB", "score": 0.9},
        {"source": "T3", "target": "HUB", "score": 0.9},
    ]
    res_tb1 = analyze_drug_groups(
        {
            "nodes": nodes_tb1,
            "links": links_tb1,
            "drugs": {
                "1": {"drug_id": 1, "drug_name": "TwoTargetDrug", "targets": ["T1", "T2"]},
                "2": {"drug_id": 2, "drug_name": "OneTargetDrug", "targets": ["T3"]},
            },
            "tolerance_pct": 10.0,
        }
    )
    assert res_tb1["minimalCombination"]["drugCount"] == 1
    assert res_tb1["minimalCombination"]["mainTargetCount"] == 2
    assert res_tb1["minimalCombination"]["targetIds"] == ["T1", "T2"]

    # Tie-breaker (2): when mainTargetCount ties (both = 1), higher signed Final Score wins
    nodes_tb2 = [
        {"id": "LOW_FS", "size": 0.5, "signedSum": -2.0, "linksWeights": 0.0, "isActive": True, "drug": [1]},
        {"id": "HIGH_FS", "size": 0.5, "signedSum": 6.0, "linksWeights": 0.0, "isActive": True, "drug": [2]},
        {"id": "HUB", "size": 9.0, "isActive": True},
    ]
    links_tb2 = [
        {"source": "LOW_FS", "target": "HUB", "score": 0.9},
        {"source": "HIGH_FS", "target": "HUB", "score": 0.9},
    ]
    res_tb2 = analyze_drug_groups(
        {
            "nodes": nodes_tb2,
            "links": links_tb2,
            "drugs": {
                "1": {"drug_id": 1, "drug_name": "LowScoreDrug", "targets": ["LOW_FS"]},
                "2": {"drug_id": 2, "drug_name": "HighScoreDrug", "targets": ["HIGH_FS"]},
            },
            "tolerance_pct": 10.0,
        }
    )
    assert res_tb2["minimalCombination"]["drugCount"] == 1
    assert res_tb2["minimalCombination"]["targetIds"] == ["HIGH_FS"]
    assert res_tb2["minimalCombination"]["signedFinalScoreSum"] == pytest.approx(3.0)


def test_greedy_fallback_large_group_count_and_exact_budget_boundaries(monkeypatch):
    # (A) len(drug_groups) > MAX_EXACT_GROUP_COUNT triggers greedy_fallback
    n_large = 20
    nodes_large = [{"id": f"N{i}", "size": 1.0, "isActive": True, "drug": [i + 1]} for i in range(n_large)]
    drugs_large = {str(i + 1): {"drug_id": i + 1, "drug_name": f"D{i}"} for i in range(n_large)}
    res_large = analyze_drug_groups(
        {"nodes": nodes_large, "links": [], "drugs": drugs_large, "tolerance_pct": 10.0}
    )
    assert len(res_large["drugGroups"]) == 20
    assert res_large["minimalCombination"]["solver"] == "greedy_fallback"
    assert res_large["minimalCombination"]["collapseScore"] >= 90.0 - 1e-9

    # (B) Budget boundary: 3 groups -> C(3, 1) = 3, C(3, 2) = 3.
    # If solution is at m = 1 (each group alone only covers 33.3%, combined = 100%, TOL = 10 => needs m = 3?
    # Better: make 1 group cover 90% so m = 1 succeeds on the 3rd eval!)
    nodes_exact = [
        {"id": "G0", "size": 0.5, "isActive": True, "drug": [1]},
        {"id": "G1", "size": 0.5, "isActive": True, "drug": [2]},
        {"id": "G2", "size": 9.0, "isActive": True, "drug": [3]},
    ]
    drugs_exact = {
        "1": {"drug_id": 1, "drug_name": "D1", "targets": ["G0"]},
        "2": {"drug_id": 2, "drug_name": "D2", "targets": ["G1"]},
        "3": {"drug_id": 3, "drug_name": "D3", "targets": ["G2"]},
    }
    graph_ex, weights_ex = build_impact_graph(nodes_exact, [])
    groups_ex = build_drug_groups(nodes_exact, drugs_exact)
    scores_ex = {n["id"]: compute_node_final_score(n, graph_ex) for n in nodes_exact}

    # Final eval of m=1 lands EXACTLY on budget=3 -> level m=1 completed -> solver == "exhaustive"!
    monkeypatch.setattr(drug_groups, "MAX_EXACT_GROUP_SEARCH_EVALS", 3)
    res_on_budget = solve_minimal_drug_combination(
        graph_ex, weights_ex, scores_ex, groups_ex, tolerance_pct=10.0
    )
    assert res_on_budget["solver"] == "exhaustive"
    assert res_on_budget["drugCount"] == 1
    assert res_on_budget["targetIds"] == ["G2"]

    # Budget=2 with 3 groups aborts m=1 before examining the 3rd group -> solver == "greedy_fallback"
    monkeypatch.setattr(drug_groups, "MAX_EXACT_GROUP_SEARCH_EVALS", 2)
    res_partial_m1 = solve_minimal_drug_combination(
        graph_ex, weights_ex, scores_ex, groups_ex, tolerance_pct=10.0
    )
    assert res_partial_m1["solver"] == "greedy_fallback"
    assert res_partial_m1["collapseScore"] >= 90.0 - 1e-9

    # Budget=4 with 4 equal groups needing m=2 (C(4,1)=4 finished with no valid combo,
    # then m=2 hits budget=4 before any uncached m=2 eval) -> solver == "greedy_fallback"
    nodes_m2 = [{"id": f"X{i}", "size": 2.5, "isActive": True, "drug": [i + 1]} for i in range(4)]
    drugs_m2 = {str(i + 1): {"drug_id": i + 1, "drug_name": f"D{i}"} for i in range(4)}
    graph_m2, weights_m2 = build_impact_graph(nodes_m2, [])
    groups_m2 = build_drug_groups(nodes_m2, drugs_m2)
    scores_m2 = {n["id"]: compute_node_final_score(n, graph_m2) for n in nodes_m2}
    monkeypatch.setattr(drug_groups, "MAX_EXACT_GROUP_SEARCH_EVALS", 5)
    res_partial_m2 = solve_minimal_drug_combination(
        graph_m2, weights_m2, scores_m2, groups_m2, tolerance_pct=10.0
    )
    assert res_partial_m2["solver"] == "greedy_fallback"
    assert res_partial_m2["collapseScore"] >= 90.0 - 1e-9


def test_real_time_drug_sandbox_and_http_400_validation(client):
    nodes = [
        {"id": "EGFR", "size": 4.0, "signedSum": 4.0, "linksWeights": 0.9, "isActive": True, "drug": [1]},
        {"id": "BRAF", "size": 3.0, "signedSum": 3.0, "linksWeights": 0.9, "isActive": True, "drug": [2]},
        {"id": "MAPK1", "size": 3.0, "signedSum": 1.0, "linksWeights": 0.9, "isActive": True},
    ]
    links = [
        {"source": "EGFR", "target": "MAPK1", "score": 0.9},
        {"source": "BRAF", "target": "MAPK1", "score": 0.8},
    ]
    drugs = {
        "1": {"drug_id": 1, "drug_name": "Erlotinib", "targets": ["EGFR"]},
        "2": {"drug_id": 2, "drug_name": "Vemurafenib", "targets": ["BRAF"]},
    }

    groups_resp = client.post(
        "/api/drugs/groups",
        json={"nodes": nodes, "links": links, "drugs": drugs},
    )
    assert groups_resp.status_code == 200
    groups_data = json.loads(groups_resp.data)
    g_by_target = {g["targetIds"][0]: g["groupId"] for g in groups_data["drugGroups"]}

    # Toggle group 1 on -> 70% (%w = (4+3)/10 = 70%), 2/3 active blocked
    sb1 = client.post(
        "/api/drugs/sandbox",
        json={
            "nodes": nodes,
            "links": links,
            "drugs": drugs,
            "selected_group_ids": [g_by_target["EGFR"]],
        },
    )
    assert sb1.status_code == 200
    sb1_body = json.loads(sb1.data)
    assert sb1_body["collapseScore"] == pytest.approx(70.0)
    assert sb1_body["activeBlockedCount"] == 2
    assert sb1_body["totalActiveCount"] == 3
    assert sb1_body["activeBlockedPct"] == pytest.approx(66.666667)

    # Toggle both groups on -> 100%, 3/3 active blocked
    sb2 = client.post(
        "/api/drugs/sandbox",
        json={
            "nodes": nodes,
            "links": links,
            "drugs": drugs,
            "selected_group_ids": [g_by_target["EGFR"], g_by_target["BRAF"]],
        },
    )
    assert sb2.status_code == 200
    sb2_body = json.loads(sb2.data)
    assert sb2_body["collapseScore"] == pytest.approx(100.0)
    assert sb2_body["activeBlockedCount"] == 3

    # Empty selection -> 0.0
    sb0 = client.post(
        "/api/drugs/sandbox",
        json={
            "nodes": nodes,
            "links": links,
            "drugs": drugs,
            "selected_group_ids": [],
        },
    )
    assert sb0.status_code == 200
    sb0_body = json.loads(sb0.data)
    assert sb0_body["collapseScore"] == 0.0
    assert sb0_body["activeBlockedCount"] == 0
    assert sb0_body["seeds"] == []

    # ---- HTTP 400 error mapping: /api/cohort/barcodes ----
    bad_cohort_payloads = [
        None,
        [],
        {},
        {"barcode": "P1+", "patients": {"Pat1": {"P1": 3.0}}},
        {"barcode": "P1+", "l_matrix_text": "Patient,P1\nPat1,3.0\n"},
        {"barcode": "P1+", "lambdas": {"P1": 3.0}},
        {"patients": {"Pat1": {"P1": 3.0}}, "lambdas": {"P1": 3.0}},
        {"lambdas": {"P1": float("nan")}},
        {"lambdas": {"P1": True}},
        {"l_matrix_text": "Patient,P1\nPat1,NaN\n"},
        {"l_matrix_text": "Patient,P1\nPat1,Infinity\n"},
        {"l_matrix_text": "Patient,P1\nPat1,1.0\nPat1,2.0\n"},
        {"l_matrix_text": "Patient,P1\nPat1,1.0\n", "error_limit": 0.0},
        {"l_matrix_text": "Patient,P1\nPat1,1.0\n", "error_limit": -1.5},
        {"l_matrix_text": "Patient,P1\nPat1,1.0\n", "error_limit": float("inf")},
        {"barcode": ""},
        {"barcode": "P1+\x00P2-"},
        {"barcode": "P1+|P1-"},
        {"barcode": "BADTOKEN"},
        {"barcode": "P1+", "process_to_vector": ["not_a_dict"]},
        {"barcode": "P1+", "process_to_vector": {"P1": ""}},
        {"barcode": "P1+", "process_to_vector": {"P1": "G1\x00"}},
        {"l_matrix_text": "x" * (patient_engine.MAX_L_MATRIX_TEXT_BYTES + 1)},
    ]
    for bad in bad_cohort_payloads:
        if bad is None or isinstance(bad, list):
            r = client.post("/api/cohort/barcodes", data=json.dumps(bad), content_type="application/json")
        else:
            r = client.post("/api/cohort/barcodes", json=bad)
        assert r.status_code == 400, f"Expected 400 for {bad!r}, got {r.status_code}"

    # Oversized cohort bounds
    many_patients = {f"P{i}": {"X": 1.0} for i in range(patient_engine.MAX_COHORT_PATIENTS + 1)}
    assert client.post("/api/cohort/barcodes", json={"patients": many_patients}).status_code == 400

    many_procs = {f"P{i}": 1.0 for i in range(patient_engine.MAX_COHORT_PROCESSES + 1)}
    assert client.post("/api/cohort/barcodes", json={"patients": {"Pat1": many_procs}}).status_code == 400

    # 5001 patients * 100 procs = 500,100 > MAX_L_MATRIX_CELLS (500,000)
    header_100 = ",".join(["Patient"] + [f"Proc{i}" for i in range(100)])
    row_100 = ",".join(["1.0"] * 100)
    over_cells_text = "\n".join([header_100] + [f"Pat{i},{row_100}" for i in range(5001)])
    assert client.post("/api/cohort/barcodes", json={"l_matrix_text": over_cells_text}).status_code == 400

    # ---- HTTP 400 error mapping: /api/drugs/groups ----
    bad_group_payloads = [
        [],
        {"nodes": nodes, "links": links, "drugs": drugs, "tolerance_pct": -1.0},
        {"nodes": nodes, "links": links, "drugs": drugs, "tolerance_pct": 100.1},
        {"nodes": nodes, "links": links, "drugs": drugs, "tolerance_pct": True},
        {"nodes": nodes, "links": links, "drugs": drugs, "propagation_mode": "invalid_mode"},
        {"nodes": nodes, "links": links, "drugs": drugs, "max_hops": 99},
        {"nodes": nodes, "links": links, "drugs": drugs, "damping": -0.5},
        {"nodes": [{"id": "ONLY_INACTIVE", "isActive": False}], "links": [], "drugs": {}},
        {"nodes": [], "links": [], "drugs": {}},
        {"nodes": nodes, "links": "not_a_list", "drugs": drugs},
        {"nodes": nodes, "links": links, "drugs": "not_a_dict"},
        {"nodes": nodes, "links": links, "drugs": drugs, "protein_aliases": ["bad"]},
        {"nodes": nodes, "links": links, "drugs": drugs, "upstream_map": {"A": "not_a_list"}},
        {"nodes": nodes, "links": links, "drugs": drugs, "dual_inhibitor_rules": "bad"},
    ]
    for bad in bad_group_payloads:
        if isinstance(bad, list):
            r = client.post("/api/drugs/groups", data="[]", content_type="application/json")
        else:
            r = client.post("/api/drugs/groups", json=bad)
        assert r.status_code == 400, f"Expected 400 for /api/drugs/groups {bad!r}"

    # ---- HTTP 400 error mapping: /api/drugs/sandbox ----
    bad_sandbox_payloads = [
        [],
        {"nodes": nodes, "links": links, "drugs": drugs, "selected_group_ids": ["UNKNOWN_GROUP"]},
        {"nodes": nodes, "links": links, "drugs": drugs, "selected_drug_ids": [99999]},
        {"nodes": nodes, "links": links, "drugs": drugs, "propagation_mode": "bad"},
        {"nodes": nodes, "links": links, "drugs": drugs, "max_hops": 0},
        {"nodes": [{"id": "OFF", "isActive": False}], "links": [], "drugs": {}},
    ]
    for bad in bad_sandbox_payloads:
        if isinstance(bad, list):
            r = client.post("/api/drugs/sandbox", data="[]", content_type="application/json")
        else:
            r = client.post("/api/drugs/sandbox", json=bad)
        assert r.status_code == 400, f"Expected 400 for /api/drugs/sandbox {bad!r}"


def test_global_drug_group_eval_budget_across_solo_greedy_and_pruning(client, monkeypatch):
    # 20 independent drug groups -> bypasses exhaustive (> MAX_EXACT_GROUP_COUNT) into greedy
    n_large = 20
    nodes_large = [
        {"id": f"N{i}", "size": 1.0, "isActive": True, "drug": [i + 1]}
        for i in range(n_large)
    ]
    drugs_large = {
        str(i + 1): {"drug_id": i + 1, "drug_name": f"D{i}"}
        for i in range(n_large)
    }
    payload_large = {
        "nodes": nodes_large,
        "links": [],
        "drugs": drugs_large,
        "tolerance_pct": 10.0,
    }

    # (1) Budget exhausted during solo-impact simulation phase -> ValueError / HTTP 400
    monkeypatch.setattr(drug_groups, "MAX_TOTAL_DRUG_GROUP_EVALS", 5)
    with pytest.raises(ValueError, match="maximum allowed evaluations"):
        analyze_drug_groups(payload_large)
    resp_solo = client.post("/api/drugs/groups", json=payload_large)
    assert resp_solo.status_code == 400

    # (2) Budget allows 20 solo evals + max_res (21), then exhausts during greedy phase
    call_count = 0
    orig_sim = drug_groups.simulate_impact_on_graph

    def counted_sim(*args, **kwargs):
        nonlocal call_count
        call_count += 1
        return orig_sim(*args, **kwargs)

    monkeypatch.setattr(drug_groups, "simulate_impact_on_graph", counted_sim)
    monkeypatch.setattr(drug_groups, "MAX_TOTAL_DRUG_GROUP_EVALS", 25)
    with pytest.raises(ValueError, match="maximum allowed evaluations"):
        analyze_drug_groups(payload_large)
    assert call_count == 25
    resp_greedy = client.post("/api/drugs/groups", json=payload_large)
    assert resp_greedy.status_code == 400

    # (3) Budget exhausted during backward pruning phase of greedy_fallback
    monkeypatch.setattr(drug_groups, "simulate_impact_on_graph", orig_sim)
    nodes_prune = [
        {"id": "X0", "size": 1.0, "isActive": True, "drug": [1]},
        {"id": "X1", "size": 3.0, "isActive": True, "drug": [2]},
        {"id": "X2", "size": 3.0, "isActive": True, "drug": [3]},
        {"id": "X3", "size": 3.0, "isActive": True, "drug": [4]},
    ]
    drugs_prune = {
        str(i + 1): {"drug_id": i + 1, "drug_name": f"P{i}"}
        for i in range(4)
    }
    graph_p, weights_p = build_impact_graph(nodes_prune, [])
    groups_p = build_drug_groups(nodes_prune, drugs_prune)
    scores_p = {n["id"]: compute_node_final_score(n, graph_p) for n in nodes_prune}

    monkeypatch.setattr(drug_groups, "MAX_EXACT_GROUP_SEARCH_EVALS", 1)
    # 1 (max_res) + 1 (m=1 abort) + 3 (greedy step 1) + 3 (step 2) + 2 (step 3) = 10 evals;
    # backward pruning attempts an uncached subset on eval #11 and is blocked.
    monkeypatch.setattr(drug_groups, "MAX_TOTAL_DRUG_GROUP_EVALS", 10)
    with pytest.raises(ValueError, match="maximum allowed evaluations"):
        solve_minimal_drug_combination(
            graph_p, weights_p, scores_p, groups_p, tolerance_pct=10.0
        )

    # With budget=13 (10 + 2 pruning evals + 1 final_sim), it completes cleanly
    monkeypatch.setattr(drug_groups, "MAX_TOTAL_DRUG_GROUP_EVALS", 13)
    res_ok = solve_minimal_drug_combination(
        graph_p, weights_p, scores_p, groups_p, tolerance_pct=10.0
    )
    assert res_ok["solver"] == "greedy_fallback"
    assert res_ok["collapseScore"] >= 90.0 - 1e-9


def test_upstream_map_total_edge_and_token_caps(client, monkeypatch):
    nodes = [{"id": "EGFR", "size": 5.0, "isActive": True}]
    drugs = {"1": {"drug_id": 1, "drug_name": "EGFDrug", "targets": ["UP1"]}}

    # Cyclic / chained upstream_map resolves via deque BFS without hanging
    cyclic_groups = build_drug_groups(
        nodes,
        drugs,
        upstream_map={"UP1": ["UP2"], "UP2": ["UP1", "EGFR"]},
    )
    assert len(cyclic_groups) == 1
    assert cyclic_groups[0]["targetIds"] == ["EGFR"]

    # Exceeding MAX_UPSTREAM_EDGES (default limit) -> ValueError / HTTP 400
    over_edges = {"UP1": [f"T{i}" for i in range(drug_groups.MAX_UPSTREAM_EDGES + 1)]}
    with pytest.raises(ValueError, match="edge count"):
        build_drug_groups(nodes, drugs, upstream_map=over_edges)
    resp_edges = client.post(
        "/api/drugs/groups",
        json={"nodes": nodes, "links": [], "drugs": drugs, "upstream_map": over_edges},
    )
    assert resp_edges.status_code == 400

    # Aggregate edges across multiple keys exceeding MAX_UPSTREAM_EDGES
    monkeypatch.setattr(drug_groups, "MAX_UPSTREAM_EDGES", 4)
    multi_key_over = {"U1": ["A", "B"], "U2": ["C", "D", "E"]}
    with pytest.raises(ValueError, match="edge count"):
        build_drug_groups(nodes, drugs, upstream_map=multi_key_over)
    assert (
        client.post(
            "/api/drugs/groups",
            json={"nodes": nodes, "links": [], "drugs": drugs, "upstream_map": multi_key_over},
        ).status_code
        == 400
    )

    # Exceeding MAX_UPSTREAM_TOKENS even when edge count == 1
    monkeypatch.setattr(drug_groups, "MAX_UPSTREAM_EDGES", 100)
    monkeypatch.setattr(drug_groups, "MAX_UPSTREAM_TOKENS", 5)
    token_heavy_map = {"UP1(ALT1)_pY10": ["EGFR(ERBB1)_pY1068"]}
    with pytest.raises(ValueError, match="token count"):
        build_drug_groups(nodes, drugs, upstream_map=token_heavy_map)
    assert (
        client.post(
            "/api/drugs/groups",
            json={"nodes": nodes, "links": [], "drugs": drugs, "upstream_map": token_heavy_map},
        ).status_code
        == 400
    )


def test_drugs_targets_and_dual_inhibitor_rules_length_caps(client):
    nodes = [{"id": "EGFR", "size": 5.0, "isActive": True}]

    # (1) drugs[*].targets exceeding MAX_TARGETS_PER_DRUG
    over_targets_drugs = {
        "1": {
            "drug_id": 1,
            "drug_name": "PromiscuousDrug",
            "targets": [f"T{i}" for i in range(drug_groups.MAX_TARGETS_PER_DRUG + 1)],
        }
    }
    with pytest.raises(ValueError, match="targets exceeds maximum allowed length"):
        build_drug_groups(nodes, over_targets_drugs)
    assert (
        client.post(
            "/api/drugs/groups",
            json={"nodes": nodes, "links": [], "drugs": over_targets_drugs},
        ).status_code
        == 400
    )

    base_drugs = {"1": {"drug_id": 1, "drug_name": "Erlotinib", "targets": ["EGFR"]}}

    # (2) dual_inhibitor_rules exceeding MAX_DUAL_INHIBITOR_RULES
    too_many_rules = [
        {
            "group_key": f"rule_{i}",
            "label": f"Rule {i}",
            "drug_names": ["erlotinib"],
            "required_targets": ["EGFR"],
            "min_matched_targets": 1,
        }
        for i in range(drug_groups.MAX_DUAL_INHIBITOR_RULES + 1)
    ]
    with pytest.raises(ValueError, match="dual_inhibitor_rules exceeds maximum"):
        build_drug_groups(nodes, base_drugs, dual_inhibitor_rules=too_many_rules)
    assert (
        client.post(
            "/api/drugs/groups",
            json={
                "nodes": nodes,
                "links": [],
                "drugs": base_drugs,
                "dual_inhibitor_rules": too_many_rules,
            },
        ).status_code
        == 400
    )

    # (3) dual_inhibitor_rules[*].drug_names exceeding MAX_RULE_DRUG_NAMES
    too_many_drug_names = [
        {
            "group_key": "rule_names",
            "label": "Many Names",
            "drug_names": [f"drug_{i}" for i in range(drug_groups.MAX_RULE_DRUG_NAMES + 1)],
            "required_targets": ["EGFR"],
            "min_matched_targets": 1,
        }
    ]
    with pytest.raises(ValueError, match="drug_names exceeds maximum"):
        build_drug_groups(nodes, base_drugs, dual_inhibitor_rules=too_many_drug_names)
    assert (
        client.post(
            "/api/drugs/groups",
            json={
                "nodes": nodes,
                "links": [],
                "drugs": base_drugs,
                "dual_inhibitor_rules": too_many_drug_names,
            },
        ).status_code
        == 400
    )

    # (4) dual_inhibitor_rules[*].required_targets exceeding MAX_RULE_REQUIRED_TARGETS
    too_many_req_targets = [
        {
            "group_key": "rule_targets",
            "label": "Many Targets",
            "drug_names": ["erlotinib"],
            "required_targets": [
                f"TGT_{i}" for i in range(drug_groups.MAX_RULE_REQUIRED_TARGETS + 1)
            ],
            "min_matched_targets": 1,
        }
    ]
    with pytest.raises(ValueError, match="required_targets exceeds maximum"):
        build_drug_groups(nodes, base_drugs, dual_inhibitor_rules=too_many_req_targets)
    assert (
        client.post(
            "/api/drugs/groups",
            json={
                "nodes": nodes,
                "links": [],
                "drugs": base_drugs,
                "dual_inhibitor_rules": too_many_req_targets,
            },
        ).status_code
        == 400
    )


def test_patient_selection_with_process_to_vector_consistent_namespaces(client):
    p2v = {"L1": "G1", "L3": "G3", "L11": "G11"}
    cohort_resp = client.post(
        "/api/cohort/barcodes",
        json={
            "patients": {"Pat_L": {"L1": 0.2, "L3": -3.5, "L11": 4.2}},
            "processes": ["L1", "L3", "L11"],
            "process_to_vector": p2v,
        },
    )
    assert cohort_resp.status_code == 200
    cohort_body = json.loads(cohort_resp.data)
    assert cohort_body["processes"] == ["L1", "L3", "L11"]
    pat = cohort_body["patients"][0]
    assert pat["lambdas"] == pytest.approx({"G1": 0.2, "G3": -3.5, "G11": 4.2})

    # Selecting patient using consistent raw L-matrix keys and processes hits cache cleanly
    raw_sel = client.post(
        "/api/cohort/barcodes",
        json={
            "patient_id": "Pat_L",
            "lambdas": {"L1": 0.2, "L3": -3.5, "L11": 4.2},
            "processes": ["L1", "L3", "L11"],
            "process_to_vector": p2v,
        },
    )
    assert raw_sel.status_code == 200
    raw_sel_body = json.loads(raw_sel.data)
    assert raw_sel_body["cacheHit"] is True
    assert raw_sel_body["barcode"] == "L3-|L11+"
    assert raw_sel_body["activeVectors"] == ["G3", "G11"]
    assert raw_sel_body["lambdas"] == pytest.approx({"G1": 0.2, "G3": -3.5, "G11": 4.2})

    # Selecting patient with mapped G-keys and consistent G-processes also succeeds
    mapped_sel = client.post(
        "/api/cohort/barcodes",
        json={
            "patient_id": "Pat_L",
            "lambdas": pat["lambdas"],
            "processes": ["G1", "G3", "G11"],
        },
    )
    assert mapped_sel.status_code == 200

    # Mixing mapped G-keys in lambdas with raw L-names in processes still fails validation with HTTP 400
    mixed_sel = client.post(
        "/api/cohort/barcodes",
        json={
            "patient_id": "Pat_L",
            "lambdas": pat["lambdas"],
            "processes": cohort_body["processes"],
            "process_to_vector": p2v,
        },
    )
    assert mixed_sel.status_code == 400
    assert "lambdas contains processes outside declared 'processes'" in json.loads(mixed_sel.data)["error"]

