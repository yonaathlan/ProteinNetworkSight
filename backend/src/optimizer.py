"""Deterministic dual-mode protein target optimizer (exact under the bound + CELF)."""

from __future__ import annotations

import heapq
import math

import networkx as nx

from src.impact_engine import (
    build_impact_graph,
    simulate_impact_on_graph,
    validate_impact_params,
    validate_propagation_mode,
)

DEFAULT_MAX_TARGETS: int = 500
MAX_TARGETS_LIMIT: int = 500
EXACT_COMBINATION_LIMIT: int = 2000
EXACT_BNB_CANDIDATE_LIMIT: int = 25
EXACT_BNB_MAX_K: int = 4
EXACT_BNB_MAX_EVALS: int = 3000
MAX_QUADRATIC_ORDERING_TARGETS: int = 25
MAX_TOTAL_OPTIMIZER_EVALS: int = 10_000
GAIN_EPSILON: float = 1e-12
_ROUNDING_SLACK_PER_SLOT: float = 1e-6


def _consume_eval_budget(eval_budget: dict[str, int]) -> None:
    """Enforce the shared per-request evaluation budget across all modes and phases."""
    if eval_budget["evals"] >= MAX_TOTAL_OPTIMIZER_EVALS:
        raise ValueError(
            f"Optimization exceeds maximum allowed evaluations of {MAX_TOTAL_OPTIMIZER_EVALS}"
        )
    eval_budget["evals"] += 1


def validate_optimizer_params(
    payload: dict,
    node_ids: set[str] | dict[str, float],
) -> tuple[str, float, float, int, int, list[str]]:
    """Validate and normalize dual-mode target optimizer request parameters."""
    if not isinstance(payload, dict):
        raise ValueError("Request payload must be a JSON object")

    gamma, min_impact, max_hops = validate_impact_params(payload)
    propagation_mode = validate_propagation_mode(payload)

    max_target_keys = [
        key
        for key in ("max_targets", "maxTargets", "k")
        if key in payload and payload[key] is not None
    ]
    if not max_target_keys:
        max_targets = DEFAULT_MAX_TARGETS
    else:
        parsed_targets: list[int] = []
        for key in max_target_keys:
            raw_val = payload[key]
            if isinstance(raw_val, bool) or not isinstance(raw_val, int):
                raise ValueError(
                    f"max_targets must be an integer between 1 and {MAX_TARGETS_LIMIT}"
                )
            parsed_targets.append(raw_val)
        if len(set(parsed_targets)) > 1:
            raise ValueError("Conflicting max_targets parameter values supplied")
        max_targets = parsed_targets[0]
        if max_targets < 1 or max_targets > MAX_TARGETS_LIMIT:
            raise ValueError(
                f"max_targets must be an integer between 1 and {MAX_TARGETS_LIMIT}"
            )

    excluded_keys = [
        key
        for key in ("excluded_ids", "excludedIds")
        if key in payload and payload[key] is not None
    ]
    if not excluded_keys:
        excluded_ids: list[str] = []
    else:
        deduped_lists: list[tuple[str, ...]] = []
        for key in excluded_keys:
            raw_excluded = payload[key]
            if not isinstance(raw_excluded, list):
                raise ValueError("excluded_ids must be a list of node IDs")
            for eid in raw_excluded:
                if not isinstance(eid, str) or len(eid.strip()) == 0:
                    raise ValueError("Each excluded_id must be a non-empty string")
            deduped_lists.append(tuple(dict.fromkeys(raw_excluded)))
        if len(set(deduped_lists)) > 1:
            raise ValueError("Conflicting excluded_ids parameter values supplied")
        excluded_ids = list(deduped_lists[0])
        for eid in excluded_ids:
            if eid not in node_ids:
                raise ValueError(f"Unknown excluded node '{eid}'")

    return propagation_mode, gamma, min_impact, max_hops, max_targets, excluded_ids


def extract_node_drugs(nodes: list[dict]) -> dict[str, list[int]]:
    """Extract and validate per-node integer drug ID lists (first occurrence wins)."""
    node_drugs: dict[str, list[int]] = {}
    for node in nodes:
        nid = node["id"]
        if nid in node_drugs:
            continue
        raw_drug = node.get("drug")
        if raw_drug is None:
            node_drugs[nid] = []
            continue
        if not isinstance(raw_drug, list):
            raise ValueError(f"node '{nid}' drug must be a list of drug IDs")
        for entry in raw_drug:
            if isinstance(entry, bool) or not isinstance(entry, int):
                raise ValueError(f"node '{nid}' drug entries must be integers")
        node_drugs[nid] = list(raw_drug)
    return node_drugs


def _run_celf(
    candidates: list[str],
    k: int,
    solo_weight: dict[str, float],
    eval_set,
) -> list[str]:
    """Run lazy-greedy CELF target selection with deterministic lexicographic tie-breaking."""
    heap: list[tuple[float, str, int]] = []
    for nid in candidates:
        heapq.heappush(heap, (-round(solo_weight[nid], 12), nid, 0))

    selected: list[str] = []
    current_weight = 0.0
    while len(selected) < k and heap:
        neg_est, nid, last_iter = heapq.heappop(heap)
        if -neg_est <= GAIN_EPSILON:
            break
        if last_iter == len(selected):
            selected.append(nid)
            current_weight = eval_set(selected)[0]
        else:
            next_weight = eval_set(selected + [nid])[0]
            gain = max(0.0, next_weight - current_weight)
            heapq.heappush(heap, (-round(gain, 12), nid, len(selected)))

    return selected


def _run_branch_and_bound(
    candidates: list[str],
    k: int,
    solo_weight: dict[str, float],
    total_active_weight: float,
    eval_set,
) -> tuple[list[str], str]:
    """
    Solve small-k target selection exactly under the propagation model bound.

    Note: In 'decay' mode, simulate_impact_on_graph computes best-path labeling
    subject to max_hops and min_impact pruning. Within that propagation bound,
    branch-and-bound finds the exact optimal minimal subset unless truncated by
    EXACT_BNB_MAX_EVALS (in which case it returns the best valid subset >= CELF
    and reports solver='celf_greedy').
    """
    if all(solo_weight[nid] <= GAIN_EPSILON for nid in candidates):
        return [], "branch_and_bound"

    if k == 1:
        best_nid = min(candidates, key=lambda nid: (-round(solo_weight[nid], 12), nid))
        return [best_nid], "branch_and_bound"

    celf_selected = _run_celf(candidates, k, solo_weight, eval_set)
    if celf_selected:
        best_weight = eval_set(celf_selected)[0]
        best_tuple: tuple[str, ...] = tuple(sorted(celf_selected))
    else:
        best_weight = 0.0
        best_tuple = ()

    ordered = sorted(
        (nid for nid in candidates if solo_weight[nid] > GAIN_EPSILON),
        key=lambda nid: (-round(solo_weight[nid], 12), nid),
    )

    total_active_weight_rounded = round(total_active_weight, 6)
    eval_count = 0
    truncated = False

    def dfs(start_idx: int, chosen: list[str], cur_weight: float) -> None:
        nonlocal best_weight, best_tuple, eval_count, truncated

        cand_tuple = tuple(sorted(chosen))
        r_cur = round(cur_weight, 12)
        r_best = round(best_weight, 12)
        if r_cur > r_best or (
            r_cur == r_best
            and (
                len(cand_tuple) < len(best_tuple)
                or (len(cand_tuple) == len(best_tuple) and cand_tuple < best_tuple)
            )
        ):
            best_weight = cur_weight
            best_tuple = cand_tuple

        if len(chosen) == k or start_idx >= len(ordered):
            return
        if eval_count >= EXACT_BNB_MAX_EVALS:
            truncated = True
            return

        rem_slots = k - len(chosen)
        slack = rem_slots * _ROUNDING_SLACK_PER_SLOT + 1e-9
        optimistic_gain = sum(
            solo_weight[c] for c in ordered[start_idx : start_idx + rem_slots]
        )
        ub = min(total_active_weight_rounded, cur_weight + optimistic_gain + slack)
        r_ub = round(ub, 12)
        r_best = round(best_weight, 12)
        if r_ub < r_best or (r_ub == r_best and len(chosen) >= len(best_tuple)):
            return

        for idx in range(start_idx, len(ordered)):
            if eval_count >= EXACT_BNB_MAX_EVALS:
                truncated = True
                break
            step_optimistic = sum(
                solo_weight[c] for c in ordered[idx : idx + rem_slots]
            )
            step_ub = min(
                total_active_weight_rounded, cur_weight + step_optimistic + slack
            )
            r_step_ub = round(step_ub, 12)
            r_best = round(best_weight, 12)
            if r_step_ub < r_best or (
                r_step_ub == r_best and len(chosen) >= len(best_tuple)
            ):
                break

            cand = ordered[idx]
            next_chosen = chosen + [cand]
            eval_count += 1
            next_weight = eval_set(next_chosen)[0]
            if next_weight > cur_weight + GAIN_EPSILON:
                dfs(idx + 1, next_chosen, next_weight)

    dfs(0, [], 0.0)
    solver = "celf_greedy" if truncated else "branch_and_bound"
    return list(best_tuple), solver


def _solve_mode(
    graph: nx.Graph,
    node_weights: dict[str, float],
    node_drugs: dict[str, list[int]],
    candidates: list[str],
    max_targets: int,
    propagation_mode: str,
    gamma: float,
    min_impact: float,
    max_hops: int,
    eval_budget: dict[str, int] | None = None,
) -> dict:
    """Select an optimal/near-optimal minimal target set for a single candidate pool."""
    sorted_candidates = sorted(candidates)
    if not sorted_candidates:
        return {
            "targets": [],
            "targetIds": [],
            "targetCount": 0,
            "collapseScore": 0.0,
            "impactedWeight": 0.0,
            "impactedCount": 0,
            "activeBlockedCount": 0,
            "activeBlockedPct": 0.0,
            "solver": "none",
        }

    if eval_budget is None:
        eval_budget = {"evals": 0}

    k = min(max_targets, len(sorted_candidates))
    eval_cache: dict[tuple[str, ...], tuple[float, float, int, int, float]] = {}

    def eval_set(
        seed_set: list[str] | tuple[str, ...],
    ) -> tuple[float, float, int, int, float]:
        key = tuple(sorted(dict.fromkeys(seed_set)))
        if key not in eval_cache:
            _consume_eval_budget(eval_budget)
            res = simulate_impact_on_graph(
                graph,
                node_weights,
                list(key),
                propagation_mode=propagation_mode,
                gamma=gamma,
                min_impact=min_impact,
                max_hops=max_hops,
                include_details=False,
            )
            eval_cache[key] = (
                res["impactedWeight"],
                res["collapseScore"],
                res["impactedCount"],
                res["activeBlockedCount"],
                res["activeBlockedPct"],
            )
        return eval_cache[key]

    solo_weight: dict[str, float] = {}
    solo_collapse: dict[str, float] = {}
    for nid in sorted_candidates:
        w, c, _, _, _ = eval_set((nid,))
        solo_weight[nid] = w
        solo_collapse[nid] = c

    total_active_weight = sum(node_weights.values())
    n_candidates = len(sorted_candidates)
    eff_k = min(k, n_candidates - k)
    within_comb_limit = (
        EXACT_COMBINATION_LIMIT >= 1
        and (n_candidates <= 10 or k <= EXACT_BNB_MAX_K)
        and (
            eff_k == 0
            or (eff_k == 1 and n_candidates <= EXACT_COMBINATION_LIMIT)
            or (
                eff_k >= 2
                and n_candidates <= EXACT_COMBINATION_LIMIT
                and n_candidates * (n_candidates - 1) // 2 <= EXACT_COMBINATION_LIMIT
                and math.comb(n_candidates, k) <= EXACT_COMBINATION_LIMIT
            )
        )
    )
    use_bnb = (
        k == 1
        or within_comb_limit
        or (
            n_candidates <= EXACT_BNB_CANDIDATE_LIMIT
            and k <= EXACT_BNB_MAX_K
        )
    )
    if use_bnb:
        best_set, solver = _run_branch_and_bound(
            sorted_candidates,
            k,
            solo_weight,
            total_active_weight,
            eval_set,
        )
        from_celf = False
    else:
        best_set = _run_celf(sorted_candidates, k, solo_weight, eval_set)
        solver = "celf_greedy"
        from_celf = True

    if not best_set:
        return {
            "targets": [],
            "targetIds": [],
            "targetCount": 0,
            "collapseScore": 0.0,
            "impactedWeight": 0.0,
            "impactedCount": 0,
            "activeBlockedCount": 0,
            "activeBlockedPct": 0.0,
            "solver": solver,
        }

    # Order selected targets sequentially by marginal collapse contribution %.
    ordered_targets: list[str] = []
    prev_collapse = 0.0
    target_entries: list[dict] = []

    def append_target(tid: str) -> None:
        nonlocal prev_collapse
        ordered_targets.append(tid)
        prefix_collapse = eval_set(ordered_targets)[1]
        marginal = round(max(0.0, prefix_collapse - prev_collapse), 6)
        prev_collapse = prefix_collapse
        target_entries.append(
            {
                "id": tid,
                "weight": round(node_weights[tid], 6),
                "drugCount": len(node_drugs[tid]),
                "drugIds": list(node_drugs[tid]),
                "soloCollapseScore": round(solo_collapse[tid], 6),
                "marginalCollapsePct": marginal,
            }
        )

    quadratic_cost = len(best_set) * (len(best_set) + 1) // 2
    if (
        len(best_set) <= MAX_QUADRATIC_ORDERING_TARGETS
        and eval_budget["evals"] + quadratic_cost <= MAX_TOTAL_OPTIMIZER_EVALS
    ):
        remaining = sorted(best_set)
        while remaining:
            best_t = min(
                remaining,
                key=lambda t: (
                    -round(eval_set(ordered_targets + [t])[1] - prev_collapse, 12),
                    t,
                ),
            )
            remaining.remove(best_t)
            append_target(best_t)
    else:
        # Branch on where best_set originated (truncated BnB returns sorted IDs
        # even when emitting solver='celf_greedy').
        candidate_order = (
            list(best_set)
            if from_celf
            else sorted(best_set, key=lambda t: (-round(solo_collapse[t], 12), t))
        )
        for tid in candidate_order:
            append_target(tid)

    final_weight, final_collapse, final_count, final_active_blocked, final_active_pct = eval_set(
        ordered_targets
    )
    return {
        "targets": target_entries,
        "targetIds": ordered_targets,
        "targetCount": len(ordered_targets),
        "collapseScore": round(final_collapse, 6),
        "impactedWeight": round(final_weight, 6),
        "impactedCount": final_count,
        "activeBlockedCount": final_active_blocked,
        "activeBlockedPct": round(final_active_pct, 6),
        "solver": solver,
    }


def optimize_targets(payload: dict) -> dict:
    """
    Compute unconstrained vs. druggable-constrained optimal target sets and their
    deterministic Druggability Gap on an active subgraph payload.
    """
    if not isinstance(payload, dict):
        raise ValueError("Request payload must be a JSON object")

    nodes = payload.get("nodes")
    links = payload.get("links", [])

    graph, node_weights = build_impact_graph(nodes, links)
    node_drugs = extract_node_drugs(nodes)
    (
        propagation_mode,
        gamma,
        min_impact,
        max_hops,
        max_targets,
        excluded_ids,
    ) = validate_optimizer_params(payload, node_weights)

    excluded_set = set(excluded_ids)
    all_candidates = [
        nid
        for nid in sorted(node_weights.keys())
        if graph.nodes[nid].get("is_active", True)
    ]
    druggable_nodes = [nid for nid in all_candidates if len(node_drugs[nid]) > 0]
    druggable_candidates = [
        nid for nid in druggable_nodes if nid not in excluded_set
    ]

    eval_budget = {"evals": 0}
    unconstrained = _solve_mode(
        graph,
        node_weights,
        node_drugs,
        all_candidates,
        max_targets,
        propagation_mode,
        gamma,
        min_impact,
        max_hops,
        eval_budget=eval_budget,
    )
    druggable_constrained = _solve_mode(
        graph,
        node_weights,
        node_drugs,
        druggable_candidates,
        max_targets,
        propagation_mode,
        gamma,
        min_impact,
        max_hops,
        eval_budget=eval_budget,
    )

    collapse_score_delta = round(
        unconstrained["collapseScore"] - druggable_constrained["collapseScore"],
        6,
    )
    target_count_delta = (
        unconstrained["targetCount"] - druggable_constrained["targetCount"]
    )
    druggable_target_ids = set(druggable_constrained["targetIds"])

    dropped_key_targets: list[dict] = []
    for target in unconstrained["targets"]:
        tid = target["id"]
        if tid in druggable_target_ids:
            continue
        if tid in excluded_set:
            reason = "excluded"
        elif len(node_drugs[tid]) == 0:
            reason = "no_drug"
        else:
            reason = "reprioritized"
        dropped_key_targets.append(
            {
                "id": tid,
                "reason": reason,
                "drugCount": len(node_drugs[tid]),
                "marginalCollapsePct": target["marginalCollapsePct"],
                "soloCollapseScore": target["soloCollapseScore"],
                "weight": target["weight"],
            }
        )

    total_active_weight = sum(node_weights.values())
    return {
        "params": {
            "propagation_mode": propagation_mode,
            "gamma": gamma if propagation_mode == "decay" else None,
            "min_impact": min_impact if propagation_mode == "decay" else None,
            "max_hops": max_hops,
            "max_targets": max_targets,
            "excluded_ids": excluded_ids,
        },
        "totalActiveWeight": round(total_active_weight, 6),
        "nodeCount": len(node_weights),
        "activeNodeCount": len(all_candidates),
        "inactiveNodeCount": len(node_weights) - len(all_candidates),
        "druggableNodeCount": len(druggable_nodes),
        "unconstrained": unconstrained,
        "druggableConstrained": druggable_constrained,
        "druggabilityGap": {
            "collapseScoreDelta": collapse_score_delta,
            "targetCountDelta": target_count_delta,
            "droppedKeyTargets": dropped_key_targets,
        },
    }
