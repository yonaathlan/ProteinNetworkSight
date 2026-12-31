import sys
from pathlib import Path

import pytest

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from unittest.mock import patch
from src.common import configuration  # noqa: E402
from src.graph_data import clean_data, clean_superposed_data, get_size  # noqa: E402

with patch.object(configuration.PostgresDB, "init_app", return_value=None):
    import routes  # noqa: E402


def test_get_size_full_precision():
    assert get_size(0.004) == pytest.approx(0.004)
    assert get_size(-1.23456) == pytest.approx(-1.23456)


def test_clean_superposed_data_cross_vector_union():
    original_names = ["P1", "P2", "P3"]
    internal_ids = [101, 102, 103]
    string_names = ["P1_STR", "P2_STR", "P3_STR"]
    selected_vectors = ["V1", "V2"]
    vectors = {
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
    }
    raw_values = {
        "V1": {"P1": 2.5, "P2": 4.0},
        "V2": {"P2": -3.0, "P3": -2.0},
    }

    clean_ids, ids_to_nodes = clean_superposed_data(
        original_names,
        internal_ids,
        string_names,
        selected_vectors,
        vectors,
        raw_values,
    )

    assert clean_ids == [101, 102, 103]
    assert len(set(clean_ids)) == 3

    p2_node = ids_to_nodes[102][0]
    assert p2_node.overlapCount == 2
    assert p2_node.signConsensus == "mixed"
    assert p2_node.size == pytest.approx(0.8)
    assert p2_node.activeVectors == ["V1", "V2"]
    assert p2_node.vectorValues["V1"] == {"value": 0.8, "rawValue": 4.0, "sign": 1}
    assert p2_node.vectorValues["V2"] == {"value": -0.6, "rawValue": -3.0, "sign": -1}

    p1_node = ids_to_nodes[101][0]
    assert p1_node.overlapCount == 1
    assert p1_node.signConsensus == "positive"

    p3_node = ids_to_nodes[103][0]
    assert p3_node.overlapCount == 1
    assert p3_node.signConsensus == "negative"


def test_clean_superposed_data_ignores_nan_and_none():
    original_names = ["P_NONE", "P_NAN", "P_INF", "P_OK"]
    internal_ids = [101, 102, 103, 104]
    string_names = ["S1", "S2", "S3", "S4"]
    vectors = {
        "V1": {
            "values_map": {
                "P_NONE": None,
                "P_NAN": float("nan"),
                "P_INF": float("inf"),
                "P_OK": 0.9,
            },
            "thresh_pos": 0.1,
            "thresh_neg": -0.1,
        }
    }

    clean_ids, ids_to_nodes = clean_superposed_data(
        original_names, internal_ids, string_names, ["V1"], vectors
    )

    assert clean_ids == [104]
    assert list(ids_to_nodes.keys()) == [104]
    assert ids_to_nodes[104][0].id == "P_OK"


def test_clean_superposed_data_validates_vectors_and_thresholds():
    base_args = (["P1"], [101], ["S1"])

    # Missing vector from vectors dict
    with pytest.raises(ValueError):
        clean_superposed_data(
            *base_args,
            ["V1", "V2"],
            {"V1": {"values_map": {"P1": 0.5}, "thresh_pos": 0.1, "thresh_neg": -0.1}},
        )

    # thresh_pos < 0
    with pytest.raises(ValueError):
        clean_superposed_data(
            *base_args,
            ["V1"],
            {"V1": {"values_map": {"P1": 0.5}, "thresh_pos": -0.1, "thresh_neg": -0.1}},
        )

    # thresh_neg > 0
    with pytest.raises(ValueError):
        clean_superposed_data(
            *base_args,
            ["V1"],
            {"V1": {"values_map": {"P1": 0.5}, "thresh_pos": 0.1, "thresh_neg": 0.2}},
        )

    # Non-numeric / bool / NaN / Inf / Overflow thresholds
    for bad_thresh in ["abc", True, float("nan"), float("inf"), 10**400]:
        with pytest.raises(ValueError):
            clean_superposed_data(
                *base_args,
                ["V1"],
                {"V1": {"values_map": {"P1": 0.5}, "thresh_pos": bad_thresh, "thresh_neg": -0.1}},
            )
        with pytest.raises(ValueError):
            clean_superposed_data(
                *base_args,
                ["V1"],
                {"V1": {"values_map": {"P1": 0.5}, "thresh_pos": 0.1, "thresh_neg": bad_thresh}},
            )

    # Non-numeric / bool / Overflow values_map entry
    for bad_val in ["not-a-number", True, 10**400]:
        with pytest.raises(ValueError):
            clean_superposed_data(
                *base_args,
                ["V1"],
                {"V1": {"values_map": {"P1": bad_val}, "thresh_pos": 0.1, "thresh_neg": -0.1}},
            )

    # Non-numeric / bool / Overflow raw_values entry raises ValueError
    for bad_raw in ["not-a-number", True, 10**400]:
        with pytest.raises(ValueError):
            clean_superposed_data(
                *base_args,
                ["V1"],
                {"V1": {"values_map": {"P1": 0.5}, "thresh_pos": 0.1, "thresh_neg": -0.1}},
                raw_values={"V1": {"P1": bad_raw}},
            )

    # Non-finite float raw_values entry falls back to raw_num = val
    for non_finite_raw in [float("inf"), float("-inf"), float("nan")]:
        c_ids, nodes_map = clean_superposed_data(
            *base_args,
            ["V1"],
            {"V1": {"values_map": {"P1": 0.5}, "thresh_pos": 0.1, "thresh_neg": -0.1}},
            raw_values={"V1": {"P1": non_finite_raw}},
        )
        assert c_ids == [101]
        assert nodes_map[101][0].vectorValues["V1"]["rawValue"] == pytest.approx(0.5)

    # Invalid / Overflow / Infinity / out-of-int32-range / float ids
    for bad_id in ["abc", True, float("inf"), 10**400, 0, -1, 2147483648, 1.5]:
        with pytest.raises(ValueError):
            clean_superposed_data(
                ["P1"],
                [bad_id],
                ["S1"],
                ["V1"],
                {"V1": {"values_map": {"P1": 0.5}, "thresh_pos": 0.1, "thresh_neg": -0.1}},
            )


def test_clean_data_int32_bounds_dedup_and_validation():
    # Valid boundary IDs (1 and 2147483647) and (OriginalName, id) deduplication
    clean_ids, ids_to_nodes = clean_data(
        ["P1", "P1", "P2"],
        [1, 1, 2147483647],
        ["S1", "S1", "S2"],
        {"P1": 0.5, "P2": -0.5},
        0.1,
        -0.1,
    )
    assert clean_ids == [1, 2147483647]
    assert len(ids_to_nodes[1]) == 1
    assert len(ids_to_nodes[2147483647]) == 1

    # Out-of-range int32 / float / bool IDs rejected
    for bad_id in [0, -1, 2147483648, 1.5, True]:
        with pytest.raises(ValueError):
            clean_data(["P1"], [bad_id], ["S1"], {"P1": 0.5}, 0.1, -0.1)

    # Non-string proteins or string_names rejected
    with pytest.raises(ValueError):
        clean_data([123], [1], ["S1"], {"123": 0.5}, 0.1, -0.1)
    with pytest.raises(ValueError):
        clean_data(["P1"], [1], [None], {"P1": 0.5}, 0.1, -0.1)

    # Invalid threshold signs rejected
    with pytest.raises(ValueError):
        clean_data(["P1"], [1], ["S1"], {"P1": 0.5}, -0.1, -0.1)
    with pytest.raises(ValueError):
        clean_data(["P1"], [1], ["S1"], {"P1": 0.5}, 0.1, 0.1)


def test_clean_superposed_data_signed_size_signed_sum_and_abs_sum():
    original_names = ["P_NEG", "P_MIX_NEG", "P_TIE"]
    internal_ids = [101, 102, 103]
    string_names = ["S1", "S2", "S3"]
    vectors = {
        "V1": {
            "values_map": {"P_NEG": -0.8, "P_MIX_NEG": -0.9, "P_TIE": -0.5},
            "thresh_pos": 0.1,
            "thresh_neg": -0.1,
        },
        "V2": {
            "values_map": {"P_NEG": -0.4, "P_MIX_NEG": 0.5, "P_TIE": 0.5},
            "thresh_pos": 0.1,
            "thresh_neg": -0.1,
        },
    }

    _, ids_to_nodes = clean_superposed_data(
        original_names, internal_ids, string_names, ["V1", "V2"], vectors
    )

    p_neg = ids_to_nodes[101][0]
    assert p_neg.size == pytest.approx(-0.8)
    assert p_neg.signedSum == pytest.approx(-1.2)
    assert p_neg.absSum == pytest.approx(1.2)
    assert p_neg.signConsensus == "negative"
    assert not hasattr(p_neg, "isActive")

    p_mix_neg = ids_to_nodes[102][0]
    assert p_mix_neg.size == pytest.approx(-0.9)
    assert p_mix_neg.signedSum == pytest.approx(-0.4)
    assert p_mix_neg.absSum == pytest.approx(1.4)
    assert p_mix_neg.signConsensus == "mixed"

    # Exact magnitude tie picks positive value via (abs(v), v)
    p_tie = ids_to_nodes[103][0]
    assert p_tie.size == pytest.approx(0.5)
    assert p_tie.signedSum == pytest.approx(0.0)
    assert p_tie.absSum == pytest.approx(1.0)


def test_clean_data_lambda_mode_and_backward_compatibility():
    names = ["P_POS", "P_NEG"]
    ids = [101, 102]
    strs = ["S1", "S2"]
    vals = {"P_POS": 0.8, "P_NEG": -0.4}

    # Default lambda_mode=False omits isActive
    _, default_nodes = clean_data(names, ids, strs, vals, 0.1, -0.1)
    assert not hasattr(default_nodes[101][0], "isActive")
    assert default_nodes[101][0].size == pytest.approx(0.8)
    assert default_nodes[102][0].size == pytest.approx(-0.4)

    # Positive lambda: P_POS active, P_NEG inactive (#9ca3af)
    _, pos_lam_nodes = clean_data(
        names, ids, strs, vals, 0.1, -0.1, lambda_val=0.5, lambda_mode=True
    )
    assert pos_lam_nodes[101][0].size == pytest.approx(0.4)
    assert pos_lam_nodes[101][0].isActive is True
    assert pos_lam_nodes[101][0].color == "#0047AB"
    assert pos_lam_nodes[102][0].size == pytest.approx(-0.2)
    assert pos_lam_nodes[102][0].isActive is False
    assert pos_lam_nodes[102][0].color == "#9ca3af"

    # Negative lambda flips signs: P_NEG becomes positive (active), P_POS becomes negative (inactive)
    _, neg_lam_nodes = clean_data(
        names, ids, strs, vals, 0.1, -0.1, lambda_val=-2.0, lambda_mode=True
    )
    assert neg_lam_nodes[101][0].size == pytest.approx(-1.6)
    assert neg_lam_nodes[101][0].isActive is False
    assert neg_lam_nodes[101][0].color == "#9ca3af"
    assert neg_lam_nodes[102][0].size == pytest.approx(0.8)
    assert neg_lam_nodes[102][0].isActive is True
    assert neg_lam_nodes[102][0].color == "#0047AB"

    # lambda_mode=False ignores lambda_val strictly (does not scale or set isActive)
    _, ignored_lam_nodes = clean_data(
        names, ids, strs, vals, 0.1, -0.1, lambda_val=-2.0, lambda_mode=False
    )
    assert not hasattr(ignored_lam_nodes[101][0], "isActive")
    assert ignored_lam_nodes[101][0].size == pytest.approx(0.8)
    assert ignored_lam_nodes[101][0].color == "#0047AB"
    assert not hasattr(ignored_lam_nodes[102][0], "isActive")
    assert ignored_lam_nodes[102][0].size == pytest.approx(-0.4)
    assert ignored_lam_nodes[102][0].color == "#ff0000"

    # Zero lambda makes all threshold-passing proteins inactive (retained in graph)
    clean_ids_zero, zero_nodes = clean_data(
        names, ids, strs, vals, 0.1, -0.1, lambda_val=0.0, lambda_mode=True
    )
    assert clean_ids_zero == [101, 102]
    assert zero_nodes[101][0].size == pytest.approx(0.0)
    assert zero_nodes[101][0].isActive is False
    assert zero_nodes[101][0].color == "#9ca3af"


def test_clean_superposed_data_lambda_mode():
    names = ["P_MIX", "P_ALL_INACTIVE", "P_CANCEL", "P_NET_NEG"]
    ids = [101, 102, 103, 104]
    strs = ["S1", "S2", "S3", "S4"]
    vectors = {
        "V1": {
            "values_map": {
                "P_MIX": 0.6,
                "P_ALL_INACTIVE": 0.5,
                "P_CANCEL": 0.5,
                "P_NET_NEG": 0.4,
            },
            "thresh_pos": 0.1,
            "thresh_neg": -0.1,
            "lambda": 2.0,
        },
        "V2": {
            "values_map": {
                "P_MIX": -0.5,
                "P_ALL_INACTIVE": -0.4,
                "P_CANCEL": -1.0,
                "P_NET_NEG": -1.3,
            },
            "thresh_pos": 0.1,
            "thresh_neg": -0.1,
            "lambda": 1.0,
        },
    }
    vectors_inactive = {
        "V1": {**vectors["V1"], "lambda": -1.0},
        "V2": vectors["V2"],
    }

    _, nodes_mix = clean_superposed_data(
        ["P_MIX"], [101], ["S1"], ["V1", "V2"], vectors, lambda_mode=True
    )
    n_mix = nodes_mix[101][0]
    assert n_mix.vectorValues["V1"]["value"] == pytest.approx(1.2)
    assert n_mix.vectorValues["V1"]["rawValue"] == pytest.approx(0.6)
    assert n_mix.vectorValues["V1"]["isActive"] is True
    assert n_mix.vectorValues["V1"]["lambda"] == pytest.approx(2.0)
    assert n_mix.vectorValues["V2"]["value"] == pytest.approx(-0.5)
    assert n_mix.vectorValues["V2"]["isActive"] is False
    assert n_mix.isActive is True
    assert n_mix.activeLambdaVectors == ["V1"]
    assert n_mix.size == pytest.approx(1.2)
    assert n_mix.signedSum == pytest.approx(0.7)
    assert n_mix.absSum == pytest.approx(1.7)

    _, nodes_inact = clean_superposed_data(
        names, ids, strs, ["V1", "V2"], vectors_inactive, lambda_mode=True
    )
    n_inact = nodes_inact[102][0]
    assert n_inact.isActive is False
    assert n_inact.activeLambdaVectors == []
    assert n_inact.color == "#9ca3af"

    # Opposing vectors cancelling out to signedSum <= 0 become inactive overall
    # even when one constituent vector is positive/active.
    cancel_vectors = {
        "V1": {
            "values_map": {"P_CANCEL": 0.5, "P_NET_NEG": 0.4},
            "thresh_pos": 0.1,
            "thresh_neg": -0.1,
            "lambda": 1.0,
        },
        "V2": {
            "values_map": {"P_CANCEL": -0.5, "P_NET_NEG": -0.9},
            "thresh_pos": 0.1,
            "thresh_neg": -0.1,
            "lambda": 1.0,
        },
    }
    _, nodes_cancelled = clean_superposed_data(
        ["P_CANCEL", "P_NET_NEG"],
        [103, 104],
        ["S3", "S4"],
        ["V1", "V2"],
        cancel_vectors,
        lambda_mode=True,
    )
    n_cancel = nodes_cancelled[103][0]
    assert n_cancel.signedSum == pytest.approx(0.0)
    assert n_cancel.activeLambdaVectors == ["V1"]
    assert n_cancel.isActive is False
    assert n_cancel.color == "#9ca3af"

    n_net_neg = nodes_cancelled[104][0]
    assert n_net_neg.signedSum == pytest.approx(-0.5)
    assert n_net_neg.activeLambdaVectors == ["V1"]
    assert n_net_neg.isActive is False
    assert n_net_neg.color == "#9ca3af"


def test_superposed_cancelled_node_excluded_from_blocking_and_optimizer_but_kept_in_denominator():
    from src.impact_engine import simulate_impact
    from src.optimizer import optimize_targets

    vectors = {
        "V1": {
            "values_map": {"P_ACT": 0.8, "P_CANCEL": 0.5},
            "thresh_pos": 0.1,
            "thresh_neg": -0.1,
            "lambda": 1.0,
        },
        "V2": {
            "values_map": {"P_ACT": 0.2, "P_CANCEL": -0.5},
            "thresh_pos": 0.1,
            "thresh_neg": -0.1,
            "lambda": 1.0,
        },
    }
    _, ids_to_nodes = clean_superposed_data(
        ["P_ACT", "P_CANCEL"],
        [101, 102],
        ["S1", "S2"],
        ["V1", "V2"],
        vectors,
        lambda_mode=True,
    )
    n_act = ids_to_nodes[101][0]
    n_cancel = ids_to_nodes[102][0]
    assert n_act.isActive is True
    assert n_cancel.isActive is False

    node_dicts = [
        {
            "id": n_act.id,
            "size": n_act.size,
            "overlapCount": n_act.overlapCount,
            "isActive": n_act.isActive,
            "drug": [1],
        },
        {
            "id": n_cancel.id,
            "size": n_cancel.size,
            "overlapCount": n_cancel.overlapCount,
            "isActive": n_cancel.isActive,
            "drug": [2],
        },
    ]
    links = [{"source": "P_ACT", "target": "P_CANCEL", "score": 0.9}]

    # Inactive cancelled node cannot be selected as a blocking seed
    with pytest.raises(ValueError, match="Inactive node 'P_CANCEL'"):
        simulate_impact(node_dicts, links, ["P_CANCEL"])

    # Blocking P_ACT includes P_CANCEL's weight in the %w denominator
    # P_ACT weight = 0.8 * 2 = 1.6; P_CANCEL weight = 0.5 * 2 = 1.0; total = 2.6
    impact_res = simulate_impact(node_dicts, links, ["P_ACT"], propagation_mode="binary_hop", max_hops=1)
    assert impact_res["totalActiveWeight"] == pytest.approx(2.6)
    assert impact_res["impactedWeight"] == pytest.approx(2.6)
    assert impact_res["collapseScore"] == pytest.approx(100.0)
    assert impact_res["activeBlockedCount"] == 1
    assert impact_res["totalActiveCount"] == 1

    # Optimizer excludes P_CANCEL from candidates even though it has a drug,
    # while retaining its weight in totalActiveWeight denominator.
    opt_res = optimize_targets({"nodes": node_dicts, "links": links, "max_targets": 2})
    assert opt_res["activeNodeCount"] == 1
    assert opt_res["inactiveNodeCount"] == 1
    assert opt_res["totalActiveWeight"] == pytest.approx(2.6)
    assert opt_res["unconstrained"]["targetIds"] == ["P_ACT"]
    assert opt_res["druggableConstrained"]["targetIds"] == ["P_ACT"]


def test_lambda_validation_errors_in_functions_and_routes():
    for bad_lam in (float("nan"), float("inf"), True, "abc"):
        with pytest.raises(ValueError):
            clean_data(["P1"], [1], ["S1"], {"P1": 0.5}, 0.1, -0.1, lambda_val=bad_lam)
        with pytest.raises(ValueError):
            clean_superposed_data(
                ["P1"],
                [1],
                ["S1"],
                ["V1"],
                {"V1": {"values_map": {"P1": 0.5}, "thresh_pos": 0.1, "thresh_neg": -0.1, "lambda": bad_lam}},
            )

    with pytest.raises(ValueError):
        clean_data(["P1"], [1], ["S1"], {"P1": 0.5}, 0.1, -0.1, lambda_mode="yes")
    with pytest.raises(ValueError):
        clean_superposed_data(
            ["P1"],
            [1],
            ["S1"],
            ["V1"],
            {"V1": {"values_map": {"P1": 0.5}, "thresh_pos": 0.1, "thresh_neg": -0.1}},
            lambda_mode="yes",
        )

    routes.app.config["TESTING"] = True
    with routes.app.test_client() as client:
        base_graph_payload = {
            "values_map": {"P1": 0.5},
            "thresh_pos": 0.1,
            "thresh_neg": -0.1,
            "score_thresh": 0.4,
            "proteins": ["P1"],
            "string_names": ["S1"],
            "ids": [1],
        }
        assert client.post("/api/graphs", json={**base_graph_payload, "lambda_mode": "bad"}).status_code == 400
        assert client.post("/api/graphs", json={**base_graph_payload, "lambda": True}).status_code == 400
        assert client.post("/api/graphs", json={**base_graph_payload, "lambda": "nan"}).status_code == 400

        base_superpose_payload = {
            "selected_vectors": ["V1"],
            "vectors": {"V1": {"values_map": {"P1": 0.5}, "thresh_pos": 0.1, "thresh_neg": -0.1}},
            "score_thresh": 0.4,
            "proteins": ["P1"],
            "string_names": ["S1"],
            "ids": [1],
        }
        assert client.post("/api/superpose", json={**base_superpose_payload, "lambda_mode": 1}).status_code == 400
        assert (
            client.post(
                "/api/superpose",
                json={
                    **base_superpose_payload,
                    "vectors": {
                        "V1": {
                            "values_map": {"P1": 0.5},
                            "thresh_pos": 0.1,
                            "thresh_neg": -0.1,
                            "lambda": "bad",
                        }
                    },
                },
            ).status_code
            == 400
        )


def test_clean_superposed_data_rejects_non_finite_sums():
    # Individual finite values whose sum overflows to +inf must raise ValueError
    with pytest.raises(ValueError, match="must be finite"):
        clean_superposed_data(
            ["P1"],
            [101],
            ["S1"],
            ["V1", "V2"],
            {
                "V1": {"values_map": {"P1": 1e308}, "thresh_pos": 0.1, "thresh_neg": -0.1},
                "V2": {"values_map": {"P1": 1e308}, "thresh_pos": 0.1, "thresh_neg": -0.1},
            },
        )

    # Opposite-sign large values have finite signed_sum (0.0) but overflowing abs_sum (+inf)
    with pytest.raises(ValueError, match="must be finite"):
        clean_superposed_data(
            ["P1"],
            [101],
            ["S1"],
            ["V1", "V2"],
            {
                "V1": {"values_map": {"P1": 1e308}, "thresh_pos": 0.1, "thresh_neg": -0.1},
                "V2": {"values_map": {"P1": -1e308}, "thresh_pos": 0.1, "thresh_neg": -0.1},
            },
        )
