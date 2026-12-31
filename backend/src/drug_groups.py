"""Database-free drug grouping (alias/phosphosite/upstream/dual-inhibitor) and minimal combination solver."""

from __future__ import annotations

import hashlib
import itertools
import math
import re
from collections import deque

import networkx as nx

from src.graph_data import _parse_finite_float
from src.impact_engine import (
    build_impact_graph,
    simulate_impact_on_graph,
    validate_impact_params,
    validate_propagation_mode,
)
from src.optimizer import extract_node_drugs

DEFAULT_PROTEIN_ALIASES: dict[str, str] = {
    "HER2": "ERBB2",
    "HER3": "ERBB3",
    "HER4": "ERBB4",
    "ERBB1": "EGFR",
    "ERK1": "MAPK3",
    "ERK2": "MAPK1",
    "MEK1": "MAP2K1",
    "MEK2": "MAP2K2",
    "P38": "MAPK14",
    "PDK1": "PDPK1",
    "CRAF": "RAF1",
    "VEGFR1": "FLT1",
    "VEGFR2": "KDR",
    "VEGFR3": "FLT4",
}

DEFAULT_DUAL_INHIBITOR_RULES: list[dict] = [
    {
        "group_key": "dual_egfr_her2",
        "label": "Dual EGFR/HER2 Inhibitor",
        "drug_names": [
            "afatinib",
            "lapatinib",
            "neratinib",
            "dacomitinib",
            "tucatinib",
        ],
        "required_targets": ["EGFR", "ERBB2"],
        "min_matched_targets": 2,
    },
    {
        "group_key": "dual_braf_mek",
        "label": "Dual RAF/MEK Inhibitor",
        "drug_names": ["avutometinib"],
        "required_targets": ["BRAF", "MAP2K1"],
        "min_matched_targets": 2,
    },
]

DEFAULT_COLLAPSE_TOLERANCE_PCT: float = 10.0
MAX_DRUGS_PER_REQUEST: int = 5000
MAX_TARGETS_PER_DRUG: int = 500
MAX_UPSTREAM_EDGES: int = 10_000
MAX_UPSTREAM_TOKENS: int = 25_000
MAX_DUAL_INHIBITOR_RULES: int = 100
MAX_RULE_DRUG_NAMES: int = 500
MAX_RULE_REQUIRED_TARGETS: int = 100
MAX_EXACT_GROUP_COUNT: int = 18
MAX_EXACT_GROUP_SEARCH_EVALS: int = 5000
MAX_TOTAL_DRUG_GROUP_EVALS: int = 10_000


def _consume_drug_group_eval_budget(eval_budget: dict[str, int]) -> None:
    """Enforce the shared per-request evaluation budget across all drug-group phases."""
    max_total_evals = MAX_TOTAL_DRUG_GROUP_EVALS
    if eval_budget["evals"] >= max_total_evals:
        raise ValueError(
            f"Drug group evaluation exceeds maximum allowed evaluations of {max_total_evals}"
        )
    eval_budget["evals"] += 1

_PHOSPHOSITE_SUFFIX_RE = re.compile(
    r"(?:[_@-](?:p)?[STY]\d+|\((?:p)?[STY]\d+\))$",
    re.IGNORECASE,
)
_PAREN_ANNOTATION_RE = re.compile(r"^([^\s()]+)\(([^()]+)\)$")


def _strip_phosphosite_and_annotation(raw: str) -> list[str]:
    """Extract normalized uppercase base symbol tokens from phosphosite/STRING annotations."""
    if not isinstance(raw, str):
        return []
    cleaned = raw.strip()
    if not cleaned:
        return []

    candidates: list[str] = [cleaned.upper()]
    queue: deque[str] = deque([cleaned])
    seen_raw: set[str] = set()
    while queue:
        cur = queue.popleft().strip()
        if not cur or cur in seen_raw:
            continue
        seen_raw.add(cur)
        candidates.append(cur.upper())

        stripped_phospho = _PHOSPHOSITE_SUFFIX_RE.sub("", cur).strip()
        if stripped_phospho and stripped_phospho != cur:
            queue.append(stripped_phospho)

        paren_match = _PAREN_ANNOTATION_RE.match(cur)
        if paren_match:
            outer_tok = paren_match.group(1).strip()
            inner_tok = paren_match.group(2).strip()
            if outer_tok:
                queue.append(outer_tok)
            if inner_tok:
                queue.append(inner_tok)

    return list(dict.fromkeys(tok for tok in candidates if tok))


def _expand_symbol_tokens(raw: str, alias_map: dict[str, str]) -> list[str]:
    """Expand a raw protein symbol via phosphosite stripping and canonical aliases."""
    tokens = _strip_phosphosite_and_annotation(raw)
    expanded: list[str] = []
    for tok in tokens:
        expanded.append(tok)
        aliased = alias_map.get(tok)
        if aliased:
            expanded.append(aliased)
    return list(dict.fromkeys(expanded))


def _validate_protein_aliases(raw_aliases) -> dict[str, str]:
    """Merge default protein aliases with validated optional per-request aliases."""
    merged = dict(DEFAULT_PROTEIN_ALIASES)
    if raw_aliases is None:
        return merged
    if not isinstance(raw_aliases, dict):
        raise ValueError("protein_aliases must be a JSON object")
    if len(raw_aliases) > MAX_DRUGS_PER_REQUEST:
        raise ValueError("protein_aliases exceeds maximum allowed size")
    for raw_k, raw_v in raw_aliases.items():
        if not isinstance(raw_k, str) or "\x00" in raw_k or not raw_k.strip():
            raise ValueError("protein_aliases keys must be non-empty strings")
        if not isinstance(raw_v, str) or "\x00" in raw_v or not raw_v.strip():
            raise ValueError("protein_aliases values must be non-empty strings")
        merged[raw_k.strip().upper()] = raw_v.strip().upper()
    return merged


def _validate_upstream_map(raw_upstream) -> dict[str, list[str]]:
    """Validate optional upstream_symbol -> list[target_symbols] mapping."""
    if raw_upstream is None:
        return {}
    if not isinstance(raw_upstream, dict):
        raise ValueError("upstream_map must be a JSON object")
    if len(raw_upstream) > MAX_DRUGS_PER_REQUEST:
        raise ValueError("upstream_map exceeds maximum allowed size")
    max_edges = MAX_UPSTREAM_EDGES
    max_tokens = MAX_UPSTREAM_TOKENS
    total_edges = 0
    total_tokens = 0
    validated: dict[str, list[str]] = {}
    for raw_k, raw_targets in raw_upstream.items():
        if not isinstance(raw_k, str) or "\x00" in raw_k or not raw_k.strip():
            raise ValueError("upstream_map keys must be non-empty strings")
        if not isinstance(raw_targets, list):
            raise ValueError(f"upstream_map['{raw_k}'] must be a list of strings")
        clean_k = raw_k.strip()
        total_tokens += len(_strip_phosphosite_and_annotation(clean_k))
        if total_tokens > max_tokens:
            raise ValueError(
                f"upstream_map exceeds maximum allowed token count of {max_tokens}"
            )
        clean_targets: list[str] = []
        for item in raw_targets:
            if not isinstance(item, str) or "\x00" in item or not item.strip():
                raise ValueError(
                    f"upstream_map['{raw_k}'] entries must be non-empty strings"
                )
            total_edges += 1
            if total_edges > max_edges:
                raise ValueError(
                    f"upstream_map exceeds maximum allowed edge count of {max_edges}"
                )
            clean_item = item.strip()
            total_tokens += len(_strip_phosphosite_and_annotation(clean_item))
            if total_tokens > max_tokens:
                raise ValueError(
                    f"upstream_map exceeds maximum allowed token count of {max_tokens}"
                )
            clean_targets.append(clean_item)
        validated[clean_k] = clean_targets
    return validated


def _validate_dual_inhibitor_rules(raw_rules) -> list[dict]:
    """Validate optional dual/multi-target inhibitor rule definitions."""
    if raw_rules is None:
        return [dict(rule) for rule in DEFAULT_DUAL_INHIBITOR_RULES]
    if not isinstance(raw_rules, list):
        raise ValueError("dual_inhibitor_rules must be a list of rule objects")
    max_rules = MAX_DUAL_INHIBITOR_RULES
    max_drug_names = MAX_RULE_DRUG_NAMES
    max_req_targets = MAX_RULE_REQUIRED_TARGETS
    if len(raw_rules) > max_rules:
        raise ValueError(
            f"dual_inhibitor_rules exceeds maximum allowed length of {max_rules}"
        )
    validated: list[dict] = []
    for idx, rule in enumerate(raw_rules):
        if not isinstance(rule, dict):
            raise ValueError(f"dual_inhibitor_rules[{idx}] must be a JSON object")
        group_key = rule.get("group_key")
        label = rule.get("label")
        drug_names = rule.get("drug_names")
        required_targets = rule.get("required_targets")
        min_matched = rule.get("min_matched_targets", 2)
        if not isinstance(group_key, str) or "\x00" in group_key or not group_key.strip():
            raise ValueError(f"dual_inhibitor_rules[{idx}].group_key must be a non-empty string")
        if not isinstance(label, str) or "\x00" in label or not label.strip():
            raise ValueError(f"dual_inhibitor_rules[{idx}].label must be a non-empty string")
        if not isinstance(drug_names, list):
            raise ValueError(
                f"dual_inhibitor_rules[{idx}].drug_names must be a list of non-empty strings"
            )
        if len(drug_names) > max_drug_names:
            raise ValueError(
                f"dual_inhibitor_rules[{idx}].drug_names exceeds maximum allowed length of {max_drug_names}"
            )
        if not all(isinstance(n, str) and "\x00" not in n and n.strip() for n in drug_names):
            raise ValueError(
                f"dual_inhibitor_rules[{idx}].drug_names must be a list of non-empty strings"
            )
        if not isinstance(required_targets, list) or len(required_targets) == 0:
            raise ValueError(
                f"dual_inhibitor_rules[{idx}].required_targets must be a non-empty list of strings"
            )
        if len(required_targets) > max_req_targets:
            raise ValueError(
                f"dual_inhibitor_rules[{idx}].required_targets exceeds maximum allowed length of {max_req_targets}"
            )
        if not all(isinstance(t, str) and "\x00" not in t and t.strip() for t in required_targets):
            raise ValueError(
                f"dual_inhibitor_rules[{idx}].required_targets must be a non-empty list of strings"
            )
        if isinstance(min_matched, bool) or not isinstance(min_matched, int) or min_matched < 1:
            raise ValueError(
                f"dual_inhibitor_rules[{idx}].min_matched_targets must be a positive integer"
            )
        validated.append(
            {
                "group_key": group_key.strip(),
                "label": label.strip(),
                "drug_names": [n.strip().lower() for n in drug_names],
                "required_targets": [t.strip() for t in required_targets],
                "min_matched_targets": min_matched,
            }
        )
    return validated


def _validate_drugs_map(raw_drugs) -> dict[int, dict]:
    """Validate drugs dictionary keyed by integer or integer-string drug_id."""
    if raw_drugs is None:
        return {}
    if not isinstance(raw_drugs, dict):
        raise ValueError("drugs must be a JSON object")
    if len(raw_drugs) > MAX_DRUGS_PER_REQUEST:
        raise ValueError(
            f"drugs exceeds maximum allowed entries of {MAX_DRUGS_PER_REQUEST}"
        )
    validated: dict[int, dict] = {}
    for raw_id, info in raw_drugs.items():
        if isinstance(raw_id, bool):
            raise ValueError("drug_id keys must be integers")
        if isinstance(raw_id, int):
            drug_id = raw_id
        elif isinstance(raw_id, str) and raw_id.strip():
            try:
                drug_id = int(raw_id.strip())
            except ValueError as exc:
                raise ValueError(f"Invalid drug_id key '{raw_id}'") from exc
        else:
            raise ValueError(f"Invalid drug_id key '{raw_id}'")

        if not isinstance(info, dict):
            raise ValueError(f"drugs['{drug_id}'] must be a JSON object")
        targets = info.get("targets")
        if targets is not None:
            if not isinstance(targets, list):
                raise ValueError(
                    f"drugs['{drug_id}'].targets must be a list of strings"
                )
            max_targets_per_drug = MAX_TARGETS_PER_DRUG
            if len(targets) > max_targets_per_drug:
                raise ValueError(
                    f"drugs['{drug_id}'].targets exceeds maximum allowed length of {max_targets_per_drug}"
                )
            if not all(isinstance(t, str) and "\x00" not in t for t in targets):
                raise ValueError(
                    f"drugs['{drug_id}'].targets must be a list of strings"
                )
        validated[drug_id] = info
    return validated


def _build_active_symbol_index(
    nodes: list[dict],
    alias_map: dict[str, str],
    upstream_map: dict[str, list[str]],
) -> tuple[dict[str, set[str]], set[str]]:
    """
    Build symbol -> active node IDs index using only active nodes, aliases, and upstream_map.
    """
    symbol_index: dict[str, set[str]] = {}
    active_node_ids: set[str] = set()
    seen_nodes: set[str] = set()

    for node in nodes:
        nid = node["id"]
        if nid in seen_nodes:
            continue
        seen_nodes.add(nid)
        is_active = True if ("isActive" not in node or node["isActive"] is None) else bool(node["isActive"])
        if not is_active:
            continue
        active_node_ids.add(nid)

        raw_labels = [nid]
        string_name = node.get("string_name")
        if isinstance(string_name, str) and string_name.strip():
            raw_labels.append(string_name)

        for label in raw_labels:
            for tok in _expand_symbol_tokens(label, alias_map):
                symbol_index.setdefault(tok, set()).add(nid)

    if upstream_map:
        # Build token-level upstream adjacency so cyclic/chained upstream maps resolve safely
        max_adj_tokens = MAX_UPSTREAM_TOKENS
        adj: dict[str, list[str]] = {}
        adj_seen: dict[str, set[str]] = {}
        adj_edge_count = 0
        for up_sym, downstream_syms in upstream_map.items():
            up_tokens = _expand_symbol_tokens(up_sym, alias_map)
            for down_sym in downstream_syms:
                down_tokens = _expand_symbol_tokens(down_sym, alias_map)
                for up_tok in up_tokens:
                    seen_targets = adj_seen.setdefault(up_tok, set())
                    target_list = adj.setdefault(up_tok, [])
                    for down_tok in down_tokens:
                        if down_tok not in seen_targets:
                            adj_edge_count += 1
                            if adj_edge_count > max_adj_tokens:
                                raise ValueError(
                                    f"upstream_map expanded token edges exceed maximum of {max_adj_tokens}"
                                )
                            seen_targets.add(down_tok)
                            target_list.append(down_tok)

        for up_tok in list(adj.keys()):
            visited: set[str] = {up_tok}
            queue: deque[str] = deque()
            for nxt in adj.get(up_tok, ()):
                if nxt not in visited:
                    visited.add(nxt)
                    queue.append(nxt)
            resolved_ids: set[str] = set()
            while queue:
                cur_tok = queue.popleft()
                if cur_tok in symbol_index:
                    resolved_ids.update(symbol_index[cur_tok])
                for nxt in adj.get(cur_tok, ()):
                    if nxt not in visited:
                        visited.add(nxt)
                        queue.append(nxt)
            if resolved_ids:
                symbol_index.setdefault(up_tok, set()).update(resolved_ids)

    return symbol_index, active_node_ids


def compute_node_final_score(node: dict, graph: nx.Graph | None = None) -> float:
    """Compute signed Final Score matching frontend/src/common/scores.ts."""
    if not isinstance(node, dict):
        raise ValueError("Each node must be a JSON object")
    nid = node.get("id", "<unknown>")

    signed_comp: float
    if node.get("signedSum") is not None:
        signed_comp = _parse_finite_float(node["signedSum"], f"node '{nid}' signedSum")
    elif isinstance(node.get("vectorValues"), dict) and len(node["vectorValues"]) > 0:
        total = 0.0
        has_entry = False
        for vec_name, entry in node["vectorValues"].items():
            if isinstance(entry, dict) and entry.get("value") is not None:
                total += _parse_finite_float(
                    entry["value"], f"node '{nid}' vectorValues['{vec_name}'].value"
                )
                has_entry = True
        if has_entry:
            signed_comp = total
        else:
            signed_comp = (
                _parse_finite_float(node["size"], f"node '{nid}' size")
                if node.get("size") is not None
                else 0.0
            )
    else:
        signed_comp = (
            _parse_finite_float(node["size"], f"node '{nid}' size")
            if node.get("size") is not None
            else 0.0
        )

    links_weights: float
    if node.get("linksWeights") is not None:
        links_weights = _parse_finite_float(
            node["linksWeights"], f"node '{nid}' linksWeights"
        )
    elif graph is not None and nid in graph:
        links_weights = sum(
            float(graph[nid][nbr]["weight"]) for nbr in graph.neighbors(nid)
        )
    else:
        links_weights = 0.0

    return (links_weights + signed_comp) / 2.0


def build_drug_groups(
    nodes: list[dict],
    drugs_map: dict | None,
    *,
    node_drugs: dict[str, list[int]] | None = None,
    protein_aliases: dict[str, str] | None = None,
    upstream_map: dict[str, list[str]] | None = None,
    dual_inhibitor_rules: list[dict] | None = None,
) -> list[dict]:
    """Build deterministic drug groups merging identical gcov targets and configured dual inhibitors."""
    validated_drugs = _validate_drugs_map(drugs_map)
    alias_map = _validate_protein_aliases(protein_aliases)
    clean_upstream = _validate_upstream_map(upstream_map)
    rules = _validate_dual_inhibitor_rules(dual_inhibitor_rules)
    resolved_node_drugs = extract_node_drugs(nodes) if node_drugs is None else node_drugs

    symbol_index, active_node_ids = _build_active_symbol_index(
        nodes, alias_map, clean_upstream
    )

    drug_to_active_nodes: dict[int, set[str]] = {}
    for nid in active_node_ids:
        for did in resolved_node_drugs.get(nid, ()):
            drug_to_active_nodes.setdefault(did, set()).add(nid)

    all_drug_ids = sorted(set(validated_drugs.keys()) | set(drug_to_active_nodes.keys()))
    if len(all_drug_ids) > MAX_DRUGS_PER_REQUEST:
        raise ValueError(
            f"Total drug count {len(all_drug_ids)} exceeds maximum of {MAX_DRUGS_PER_REQUEST}"
        )

    grouped_buckets: dict[tuple, dict] = {}
    for drug_id in all_drug_ids:
        d_info = validated_drugs.get(drug_id, {})
        raw_name = d_info.get("drug_name")
        drug_name = (
            str(raw_name).strip()
            if isinstance(raw_name, str) and raw_name.strip()
            else f"Drug {drug_id}"
        )

        gcov: set[str] = set(drug_to_active_nodes.get(drug_id, ()))
        for raw_target in d_info.get("targets") or ():
            for tok in _expand_symbol_tokens(raw_target, alias_map):
                if tok in symbol_index:
                    gcov.update(symbol_index[tok])

        if not gcov:
            continue

        matched_rule: dict | None = None
        norm_drug_name = drug_name.lower()
        for rule in rules:
            if norm_drug_name not in rule["drug_names"]:
                continue
            matched_req = 0
            for req_target in rule["required_targets"]:
                req_tokens = _expand_symbol_tokens(req_target, alias_map)
                if any((symbol_index.get(tok, set()) & gcov) for tok in req_tokens):
                    matched_req += 1
            if matched_req >= rule["min_matched_targets"]:
                matched_rule = rule
                break

        if matched_rule is not None:
            merge_signature: tuple = ("rule", matched_rule["group_key"])
        else:
            merge_signature = ("cov", tuple(sorted(gcov)))

        if merge_signature not in grouped_buckets:
            grouped_buckets[merge_signature] = {
                "matched_rule": matched_rule,
                "gcov": set(gcov),
                "drugs": [],
            }
        else:
            grouped_buckets[merge_signature]["gcov"].update(gcov)

        grouped_buckets[merge_signature]["drugs"].append(
            {
                "drug_id": int(drug_id),
                "drug_name": drug_name,
                "FDA": bool(d_info.get("FDA", False)),
                "EMA": bool(d_info.get("EMA", False)),
                "DrugBank_ID": str(d_info.get("DrugBank_ID") or ""),
            }
        )

    groups: list[dict] = []
    for bucket in grouped_buckets.values():
        target_ids = sorted(bucket["gcov"])
        member_drugs = sorted(
            bucket["drugs"],
            key=lambda item: (item["drug_name"].lower(), item["drug_id"]),
        )
        matched_rule = bucket["matched_rule"]
        if matched_rule is not None:
            group_id = matched_rule["group_key"]
            label = matched_rule["label"]
        else:
            digest = hashlib.sha1("|".join(target_ids).encode("utf-8")).hexdigest()[:10]
            group_id = f"grp_{digest}"
            preview = ", ".join(d["drug_name"] for d in member_drugs[:3])
            if len(member_drugs) > 3:
                preview += f" (+{len(member_drugs) - 3})"
            label = preview

        groups.append(
            {
                "groupId": group_id,
                "label": label,
                "drugCount": 1,
                "memberDrugCount": len(member_drugs),
                "isDualInhibitor": bool(matched_rule) or len(target_ids) >= 2,
                "targetIds": target_ids,
                "drugs": member_drugs,
            }
        )

    groups.sort(key=lambda g: g["groupId"])
    return groups


def solve_minimal_drug_combination(
    graph: nx.Graph,
    node_weights: dict[str, float],
    node_final_scores: dict[str, float],
    drug_groups: list[dict],
    *,
    propagation_mode: str = "binary_hop",
    gamma: float = 0.7,
    min_impact: float = 0.15,
    max_hops: int = 1,
    tolerance_pct: float = DEFAULT_COLLAPSE_TOLERANCE_PCT,
    eval_budget: dict[str, int] | None = None,
    sim_memo: dict[tuple[str, ...], dict] | None = None,
) -> dict:
    """
    Find the minimum number of drug groups achieving collapseScore >= max_%w - tolerance_pct.

    Reads ``MAX_EXACT_GROUP_SEARCH_EVALS`` at runtime so tests can deterministically
    exercise partial-level budget exhaustion. When a size level completes all
    combinations (including when its final combination lands exactly on the budget),
    that level is treated as complete; ``solver='greedy_fallback'`` is triggered only
    when combinations remain unexamined or ``len(drug_groups) > MAX_EXACT_GROUP_COUNT``.
    """
    tol = _parse_finite_float(tolerance_pct, "tolerance_pct")
    if tol < 0.0 or tol > 100.0:
        raise ValueError("tolerance_pct must be between 0.0 and 100.0")

    total_active_count = sum(
        1 for nid in node_weights if graph.nodes[nid].get("is_active", True)
    )
    if not drug_groups:
        return {
            "groupIds": [],
            "drugCount": 0,
            "targetIds": [],
            "mainTargetCount": 0,
            "signedFinalScoreSum": 0.0,
            "collapseScore": 0.0,
            "maxCollapseScore": 0.0,
            "tolerancePct": tol,
            "thresholdCollapseScore": 0.0,
            "activeBlockedCount": 0,
            "totalActiveCount": total_active_count,
            "activeBlockedPct": 0.0,
            "impactedCount": 0,
            "solver": "none",
        }

    if eval_budget is None:
        eval_budget = {"evals": 0}
    if sim_memo is None:
        sim_memo = {}

    def _simulate_cached(seeds_key: tuple[str, ...]) -> dict:
        if seeds_key not in sim_memo:
            _consume_drug_group_eval_budget(eval_budget)
            sim_memo[seeds_key] = simulate_impact_on_graph(
                graph,
                node_weights,
                list(seeds_key),
                propagation_mode=propagation_mode,
                gamma=gamma,
                min_impact=min_impact,
                max_hops=max_hops,
                include_details=False,
            )
        return sim_memo[seeds_key]

    all_seeds = sorted({tid for grp in drug_groups for tid in grp["targetIds"]})
    max_res = _simulate_cached(tuple(all_seeds))
    max_w = float(max_res["collapseScore"])
    threshold_w = max(0.0, max_w - tol)

    max_exact_evals = MAX_EXACT_GROUP_SEARCH_EVALS
    exact_eval_count = 0

    def _seeds_for(group_indices: tuple[int, ...] | list[int]) -> tuple[str, ...]:
        return tuple(
            sorted(
                {tid for idx in group_indices for tid in drug_groups[idx]["targetIds"]}
            )
        )

    def _rank_key(
        group_indices: tuple[int, ...] | list[int],
        seeds_key: tuple[str, ...],
        sim_res: dict,
    ) -> tuple:
        main_target_count = len(seeds_key)
        signed_score_sum = sum(node_final_scores.get(tid, 0.0) for tid in seeds_key)
        collapse_score = float(sim_res["collapseScore"])
        active_blocked_pct = float(sim_res["activeBlockedPct"])
        sorted_group_ids = tuple(
            sorted(drug_groups[idx]["groupId"] for idx in group_indices)
        )
        return (
            -main_target_count,
            -round(signed_score_sum, 9),
            -round(collapse_score, 9),
            -round(active_blocked_pct, 9),
            sorted_group_ids,
        )

    n_groups = len(drug_groups)
    chosen_indices: list[int] | None = None
    solver = "exhaustive"

    if n_groups <= MAX_EXACT_GROUP_COUNT:
        budget_exhausted = False
        for m in range(1, n_groups + 1):
            if math.comb(n_groups, m) > (max_exact_evals - exact_eval_count):
                # Even if some combos share seeds, verify cleanly during iteration only if
                # remaining budget > 0; if 0 budget remains at start of level m, abort immediately.
                if exact_eval_count >= max_exact_evals:
                    budget_exhausted = True
                    break

            best_rank: tuple | None = None
            best_combo: tuple[int, ...] | None = None
            for combo in itertools.combinations(range(n_groups), m):
                seeds_key = _seeds_for(combo)
                if seeds_key not in sim_memo:
                    if exact_eval_count >= max_exact_evals:
                        budget_exhausted = True
                        break
                    exact_eval_count += 1
                    sim_res = _simulate_cached(seeds_key)
                else:
                    sim_res = sim_memo[seeds_key]

                if float(sim_res["collapseScore"]) >= threshold_w - 1e-9:
                    rank = _rank_key(combo, seeds_key, sim_res)
                    if best_rank is None or rank < best_rank:
                        best_rank = rank
                        best_combo = combo

            if budget_exhausted:
                break
            if best_combo is not None:
                chosen_indices = list(best_combo)
                break

        if chosen_indices is None:
            solver = "greedy_fallback"
    else:
        solver = "greedy_fallback"

    if chosen_indices is None:
        solver = "greedy_fallback"
        selected: list[int] = []
        selected_set: set[int] = set()
        current_w = 0.0

        while len(selected) < n_groups and (
            not selected or current_w < threshold_w - 1e-9
        ):
            best_next_idx: int | None = None
            best_step_key: tuple | None = None
            best_next_w = current_w

            for idx in range(n_groups):
                if idx in selected_set:
                    continue
                cand = selected + [idx]
                seeds_key = _seeds_for(cand)
                sim_res = _simulate_cached(seeds_key)
                next_w = float(sim_res["collapseScore"])
                marginal_gain = max(0.0, next_w - current_w)
                signed_sum = sum(node_final_scores.get(tid, 0.0) for tid in seeds_key)
                step_key = (
                    -round(marginal_gain, 9),
                    -len(seeds_key),
                    -round(signed_sum, 9),
                    -round(next_w, 9),
                    drug_groups[idx]["groupId"],
                )
                if best_step_key is None or step_key < best_step_key:
                    best_step_key = step_key
                    best_next_idx = idx
                    best_next_w = next_w

            if best_next_idx is None:
                break
            selected.append(best_next_idx)
            selected_set.add(best_next_idx)
            current_w = best_next_w

        # Backward pruning of redundant groups
        for pos in range(len(selected) - 1, -1, -1):
            if len(selected) <= 1:
                break
            cand = selected[:pos] + selected[pos + 1 :]
            seeds_key = _seeds_for(cand)
            sim_res = _simulate_cached(seeds_key)
            if float(sim_res["collapseScore"]) >= threshold_w - 1e-9:
                selected = cand

        chosen_indices = selected

    winning_seeds = list(_seeds_for(chosen_indices))
    _consume_drug_group_eval_budget(eval_budget)
    final_sim = simulate_impact_on_graph(
        graph,
        node_weights,
        winning_seeds,
        propagation_mode=propagation_mode,
        gamma=gamma,
        min_impact=min_impact,
        max_hops=max_hops,
        include_details=True,
    )
    winning_group_ids = sorted(drug_groups[idx]["groupId"] for idx in chosen_indices)
    signed_final_score_sum = round(
        sum(node_final_scores.get(tid, 0.0) for tid in winning_seeds),
        6,
    )

    return {
        "groupIds": winning_group_ids,
        "drugCount": len(winning_group_ids),
        "targetIds": winning_seeds,
        "mainTargetCount": len(winning_seeds),
        "signedFinalScoreSum": signed_final_score_sum,
        "collapseScore": final_sim["collapseScore"],
        "maxCollapseScore": round(max_w, 6),
        "tolerancePct": tol,
        "thresholdCollapseScore": round(threshold_w, 6),
        "activeBlockedCount": final_sim["activeBlockedCount"],
        "totalActiveCount": final_sim["totalActiveCount"],
        "activeBlockedPct": final_sim["activeBlockedPct"],
        "impactedCount": final_sim["impactedCount"],
        "solver": solver,
    }


def _validate_graph_and_params(payload: dict):
    """Shared validation for analyze_drug_groups and simulate_drug_sandbox."""
    if not isinstance(payload, dict):
        raise ValueError("Request payload must be a JSON object")

    if "damping" in payload and payload["damping"] is not None:
        damping = _parse_finite_float(payload["damping"], "damping")
        if damping < 0.0 or damping > 1.0:
            raise ValueError("damping must be between 0.0 and 1.0")
        if "gamma" in payload and payload["gamma"] is not None:
            gamma_val = _parse_finite_float(payload["gamma"], "gamma")
            if gamma_val != damping:
                raise ValueError("Conflicting 'gamma' and 'damping' values supplied")
        effective_payload = dict(payload)
        effective_payload["gamma"] = damping
    else:
        effective_payload = payload

    gamma, min_impact, max_hops = validate_impact_params(effective_payload)
    propagation_mode = validate_propagation_mode(effective_payload)

    nodes = payload.get("nodes")
    links = payload.get("links", [])
    graph, node_weights = build_impact_graph(nodes, links)

    active_node_count = sum(
        1 for nid in node_weights if graph.nodes[nid].get("is_active", True)
    )
    if active_node_count == 0:
        raise ValueError("Graph must contain at least one active node")

    node_drugs = extract_node_drugs(nodes)
    node_final_scores: dict[str, float] = {}
    seen_ids: set[str] = set()
    for node in nodes:
        nid = node["id"]
        if nid in seen_ids:
            continue
        seen_ids.add(nid)
        node_final_scores[nid] = compute_node_final_score(node, graph=graph)

    drug_groups = build_drug_groups(
        nodes,
        payload.get("drugs"),
        node_drugs=node_drugs,
        protein_aliases=payload.get("protein_aliases"),
        upstream_map=payload.get("upstream_map"),
        dual_inhibitor_rules=payload.get("dual_inhibitor_rules"),
    )

    return (
        graph,
        node_weights,
        active_node_count,
        node_final_scores,
        drug_groups,
        propagation_mode,
        gamma,
        min_impact,
        max_hops,
    )


def analyze_drug_groups(payload: dict) -> dict:
    """Analyze drug groups, solo coverage metrics, and minimal drug combination."""
    (
        graph,
        node_weights,
        active_node_count,
        node_final_scores,
        drug_groups,
        propagation_mode,
        gamma,
        min_impact,
        max_hops,
    ) = _validate_graph_and_params(payload)

    raw_tol = payload.get("tolerance_pct", payload.get("tolerancePct"))
    if (
        "tolerance_pct" in payload
        and payload["tolerance_pct"] is not None
        and "tolerancePct" in payload
        and payload["tolerancePct"] is not None
        and payload["tolerance_pct"] != payload["tolerancePct"]
    ):
        raise ValueError("Conflicting 'tolerance_pct' and 'tolerancePct' values supplied")
    tolerance_pct = (
        DEFAULT_COLLAPSE_TOLERANCE_PCT
        if raw_tol is None
        else _parse_finite_float(raw_tol, "tolerance_pct")
    )
    if tolerance_pct < 0.0 or tolerance_pct > 100.0:
        raise ValueError("tolerance_pct must be between 0.0 and 100.0")

    raw_compute_min = payload.get("compute_minimal", payload.get("computeMinimal"))
    if raw_compute_min is None:
        compute_minimal = True
    elif not isinstance(raw_compute_min, bool):
        raise ValueError("compute_minimal must be a boolean")
    else:
        compute_minimal = raw_compute_min

    eval_budget: dict[str, int] = {"evals": 0}
    sim_memo: dict[tuple[str, ...], dict] = {}

    enriched_groups: list[dict] = []
    for grp in drug_groups:
        target_ids = grp["targetIds"]
        seeds_key = tuple(sorted(target_ids))
        if seeds_key not in sim_memo:
            _consume_drug_group_eval_budget(eval_budget)
            sim_memo[seeds_key] = simulate_impact_on_graph(
                graph,
                node_weights,
                list(seeds_key),
                propagation_mode=propagation_mode,
                gamma=gamma,
                min_impact=min_impact,
                max_hops=max_hops,
                include_details=False,
            )
        solo_sim = sim_memo[seeds_key]
        enriched = dict(grp)
        enriched["mainTargetCount"] = len(target_ids)
        enriched["signedFinalScoreSum"] = round(
            sum(node_final_scores.get(tid, 0.0) for tid in target_ids),
            6,
        )
        enriched["soloCollapseScore"] = solo_sim["collapseScore"]
        enriched["soloActiveBlockedCount"] = solo_sim["activeBlockedCount"]
        enriched["soloActiveBlockedPct"] = solo_sim["activeBlockedPct"]
        enriched_groups.append(enriched)

    minimal_combination = (
        solve_minimal_drug_combination(
            graph,
            node_weights,
            node_final_scores,
            enriched_groups,
            propagation_mode=propagation_mode,
            gamma=gamma,
            min_impact=min_impact,
            max_hops=max_hops,
            tolerance_pct=tolerance_pct,
            eval_budget=eval_budget,
            sim_memo=sim_memo,
        )
        if compute_minimal
        else None
    )

    return {
        "params": {
            "propagation_mode": propagation_mode,
            "gamma": gamma if propagation_mode == "decay" else None,
            "min_impact": min_impact if propagation_mode == "decay" else None,
            "max_hops": max_hops,
            "tolerance_pct": tolerance_pct,
        },
        "nodeCount": len(node_weights),
        "activeNodeCount": active_node_count,
        "drugGroups": enriched_groups,
        "minimalCombination": minimal_combination,
    }


def simulate_drug_sandbox(payload: dict) -> dict:
    """Simulate toggling a subset of drug groups and/or drug IDs in real time."""
    (
        graph,
        node_weights,
        active_node_count,
        node_final_scores,
        drug_groups,
        propagation_mode,
        gamma,
        min_impact,
        max_hops,
    ) = _validate_graph_and_params(payload)

    has_snake_groups = "selected_group_ids" in payload and payload["selected_group_ids"] is not None
    has_camel_groups = "selectedGroupIds" in payload and payload["selectedGroupIds"] is not None
    if (
        has_snake_groups
        and has_camel_groups
        and payload["selected_group_ids"] != payload["selectedGroupIds"]
    ):
        raise ValueError("Conflicting 'selected_group_ids' and 'selectedGroupIds' values")
    raw_group_ids = (
        payload["selected_group_ids"]
        if has_snake_groups
        else (payload["selectedGroupIds"] if has_camel_groups else [])
    )
    if not isinstance(raw_group_ids, list):
        raise ValueError("selected_group_ids must be a list of strings")

    group_by_id = {grp["groupId"]: grp for grp in drug_groups}
    selected_group_ids: list[str] = []
    for gid in raw_group_ids:
        if not isinstance(gid, str) or not gid.strip():
            raise ValueError("Each selected_group_id must be a non-empty string")
        if gid not in group_by_id:
            raise ValueError(f"Unknown drug group '{gid}'")
        if gid not in selected_group_ids:
            selected_group_ids.append(gid)

    has_snake_drugs = "selected_drug_ids" in payload and payload["selected_drug_ids"] is not None
    has_camel_drugs = "selectedDrugIds" in payload and payload["selectedDrugIds"] is not None
    if (
        has_snake_drugs
        and has_camel_drugs
        and payload["selected_drug_ids"] != payload["selectedDrugIds"]
    ):
        raise ValueError("Conflicting 'selected_drug_ids' and 'selectedDrugIds' values")
    raw_drug_ids = (
        payload["selected_drug_ids"]
        if has_snake_drugs
        else (payload["selectedDrugIds"] if has_camel_drugs else [])
    )
    if not isinstance(raw_drug_ids, list):
        raise ValueError("selected_drug_ids must be a list of integers")

    drug_to_group_targets: dict[int, list[str]] = {}
    for grp in drug_groups:
        for member in grp["drugs"]:
            drug_to_group_targets[member["drug_id"]] = grp["targetIds"]

    selected_drug_ids: list[int] = []
    for did in raw_drug_ids:
        if isinstance(did, bool) or not isinstance(did, int):
            raise ValueError("Each selected_drug_id must be an integer")
        if did not in drug_to_group_targets:
            raise ValueError(f"Unknown drug_id '{did}'")
        if did not in selected_drug_ids:
            selected_drug_ids.append(did)

    seeds_set: set[str] = set()
    for gid in selected_group_ids:
        seeds_set.update(group_by_id[gid]["targetIds"])
    for did in selected_drug_ids:
        seeds_set.update(drug_to_group_targets[did])
    seeds = sorted(seeds_set)

    main_target_count = len(seeds)
    signed_final_score_sum = round(
        sum(node_final_scores.get(tid, 0.0) for tid in seeds),
        6,
    )

    if not seeds:
        total_active_weight = sum(node_weights.values())
        return {
            "selectedGroupIds": selected_group_ids,
            "selectedDrugIds": selected_drug_ids,
            "seeds": [],
            "params": {
                "propagation_mode": propagation_mode,
                "gamma": gamma if propagation_mode == "decay" else None,
                "min_impact": min_impact if propagation_mode == "decay" else None,
                "max_hops": max_hops,
            },
            "collapseScore": 0.0,
            "activeBlockedCount": 0,
            "totalActiveCount": active_node_count,
            "activeBlockedPct": 0.0,
            "impactedCount": 0,
            "totalActiveWeight": round(total_active_weight, 6),
            "impactedWeight": 0.0,
            "mainTargetCount": 0,
            "signedFinalScoreSum": 0.0,
            "hops": {},
            "impactedByNode": {},
        }

    sim_res = simulate_impact_on_graph(
        graph,
        node_weights,
        seeds,
        propagation_mode=propagation_mode,
        gamma=gamma,
        min_impact=min_impact,
        max_hops=max_hops,
        include_details=True,
    )
    return {
        "selectedGroupIds": selected_group_ids,
        "selectedDrugIds": selected_drug_ids,
        **sim_res,
        "mainTargetCount": main_target_count,
        "signedFinalScoreSum": signed_final_score_sum,
    }
