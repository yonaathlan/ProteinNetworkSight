import sys
from pathlib import Path

import pytest

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from src.graph_data import clean_data, clean_superposed_data, get_size  # noqa: E402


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
