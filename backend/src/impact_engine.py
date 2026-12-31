"""Deterministic, database-free perturbation cascade simulation engine."""

from __future__ import annotations

import math

import networkx as nx

from src.graph_data import _parse_finite_float

DEFAULT_GAMMA: float = 0.7
DEFAULT_MIN_IMPACT: float = 0.15
DEFAULT_MAX_HOPS: int = 1
DEFAULT_PROPAGATION_MODE: str = "binary_hop"
VALID_PROPAGATION_MODES: tuple[str, ...] = ("decay", "binary_hop")
MAX_NODES_PER_IMPACT_REQUEST: int = 100000
MAX_LINKS_PER_IMPACT_REQUEST: int = 1000000
MAX_EDGE_VISITS: int = 500_000


def validate_propagation_mode(payload: dict) -> str:
    """Validate and normalize the propagation_mode parameter from a request dict."""
    if not isinstance(payload, dict):
        raise ValueError("Request payload must be a JSON object")

    mode_keys = [
        k
        for k in ("propagation_mode", "propagationMode")
        if k in payload and payload[k] is not None
    ]
    if not mode_keys:
        return DEFAULT_PROPAGATION_MODE

    raw_modes = [payload[k] for k in mode_keys]
    for mode in raw_modes:
        if not isinstance(mode, str) or mode not in VALID_PROPAGATION_MODES:
            raise ValueError("propagation_mode must be 'decay' or 'binary_hop'")
    if len(set(raw_modes)) > 1:
        raise ValueError("Conflicting propagation_mode parameter values supplied")
    return raw_modes[0]


def validate_impact_params(payload: dict) -> tuple[float, float, int]:
    """Validate and normalize cascade simulation parameters from a request dict."""
    if not isinstance(payload, dict):
        raise ValueError("Request payload must be a JSON object")

    raw_gamma = payload.get("gamma")
    gamma = (
        DEFAULT_GAMMA
        if raw_gamma is None
        else _parse_finite_float(raw_gamma, "gamma")
    )
    if gamma < 0.0 or gamma > 1.0:
        raise ValueError("gamma must be between 0.0 and 1.0")

    min_impact_keys = [
        k
        for k in ("min_impact", "minImpact", "threshold")
        if k in payload and payload[k] is not None
    ]
    if not min_impact_keys:
        min_impact = DEFAULT_MIN_IMPACT
    else:
        parsed_mins = [
            _parse_finite_float(payload[k], "min_impact")
            for k in min_impact_keys
        ]
        if len(set(parsed_mins)) > 1:
            raise ValueError("Conflicting min_impact parameter values supplied")
        min_impact = parsed_mins[0]
    if min_impact <= 0.0 or min_impact > 1.0:
        raise ValueError("min_impact must be in (0.0, 1.0]")

    max_hops_keys = [
        k
        for k in ("max_hops", "maxHops")
        if k in payload and payload[k] is not None
    ]
    if not max_hops_keys:
        max_hops = DEFAULT_MAX_HOPS
    else:
        parsed_hops: list[int] = []
        for k in max_hops_keys:
            raw_hops = payload[k]
            if isinstance(raw_hops, bool) or not isinstance(raw_hops, int):
                raise ValueError("max_hops must be an integer")
            parsed_hops.append(raw_hops)
        if len(set(parsed_hops)) > 1:
            raise ValueError("Conflicting max_hops parameter values supplied")
        max_hops = parsed_hops[0]
    if max_hops < 1 or max_hops > 10:
        raise ValueError("max_hops must be an integer between 1 and 10")

    return gamma, min_impact, max_hops


def _extract_node_active(node: dict) -> bool:
    """Extract and validate optional node.isActive flag (defaults to True)."""
    if "isActive" not in node or node["isActive"] is None:
        return True
    raw_active = node["isActive"]
    if not isinstance(raw_active, bool):
        nid = node.get("id", "<unknown>")
        raise ValueError(f"node '{nid}' isActive must be a boolean")
    return raw_active


def compute_node_weight(node: dict) -> float:
    """Compute a node's deterministic severity weight for collapse scoring."""
    if not isinstance(node, dict):
        raise ValueError("Each node must be a JSON object")
    node_id = node.get("id")
    if not isinstance(node_id, str) or len(node_id.strip()) == 0:
        raise ValueError("Each node must define a non-empty string id")

    if "weight" in node and node["weight"] is not None:
        weight = _parse_finite_float(node["weight"], f"node '{node_id}' weight")
        if weight < 0.0:
            raise ValueError(f"node '{node_id}' weight must be >= 0.0")
        return weight

    # Scaling node weights by |lambda * value| (via node["size"]) intentionally
    # shifts relative %w weights when |lambda| is small.
    base_mag = (
        abs(_parse_finite_float(node["size"], f"node '{node_id}' size"))
        if ("size" in node and node["size"] is not None)
        else 1.0
    )

    if "overlapCount" in node and node["overlapCount"] is not None:
        raw_oc = node["overlapCount"]
        if isinstance(raw_oc, bool) or not isinstance(raw_oc, int):
            raise ValueError(f"node '{node_id}' overlapCount must be an integer")
        if raw_oc < 1:
            raise ValueError(f"node '{node_id}' overlapCount must be >= 1")
        overlap_multiplier = raw_oc
    elif isinstance(node.get("activeVectors"), list) and len(node["activeVectors"]) > 0:
        overlap_multiplier = len(node["activeVectors"])
    elif isinstance(node.get("vectorValues"), dict) and len(node["vectorValues"]) > 0:
        overlap_multiplier = len(node["vectorValues"])
    else:
        overlap_multiplier = 1

    try:
        weight = base_mag * overlap_multiplier
    except OverflowError as exc:
        raise ValueError(f"node '{node_id}' computed weight must be finite") from exc
    if not math.isfinite(weight):
        raise ValueError(f"node '{node_id}' computed weight must be finite")
    return weight


def build_impact_graph(
    nodes: list,
    links: list,
) -> tuple[nx.Graph, dict[str, float]]:
    """Validate subgraph nodes/links and construct an undirected weighted NetworkX graph."""
    if not isinstance(nodes, list) or len(nodes) == 0:
        raise ValueError("nodes must be a non-empty list")
    if len(nodes) > MAX_NODES_PER_IMPACT_REQUEST:
        raise ValueError(
            f"nodes exceeds maximum allowed length of {MAX_NODES_PER_IMPACT_REQUEST}"
        )
    if not isinstance(links, list):
        raise ValueError("links must be a list")
    if len(links) > MAX_LINKS_PER_IMPACT_REQUEST:
        raise ValueError(
            f"links exceeds maximum allowed length of {MAX_LINKS_PER_IMPACT_REQUEST}"
        )

    node_weights: dict[str, float] = {}
    graph = nx.Graph()

    for node in nodes:
        weight = compute_node_weight(node)
        is_active = _extract_node_active(node)
        nid = node["id"]
        if nid in node_weights:
            # Explicitly keep first occurrence on duplicate node IDs.
            continue
        node_weights[nid] = weight
        graph.add_node(nid, weight=weight, is_active=is_active)

    total_active_weight = sum(node_weights.values())
    if not math.isfinite(total_active_weight):
        raise ValueError("totalActiveWeight must be finite")

    for link in links:
        if not isinstance(link, dict):
            raise ValueError("Each link must be a JSON object")
        source = link.get("source")
        target = link.get("target")
        if not isinstance(source, str) or len(source.strip()) == 0:
            raise ValueError("Each link must define a non-empty string source")
        if not isinstance(target, str) or len(target.strip()) == 0:
            raise ValueError("Each link must define a non-empty string target")

        raw_score = link["score"] if "score" in link else link.get("combined_score")
        if raw_score is None:
            raise ValueError("Each link must define a finite score")
        score = _parse_finite_float(raw_score, "link score")
        if score < 0.0 or score > 1.0:
            raise ValueError("link score must be between 0.0 and 1.0")

        if source == target or source not in node_weights or target not in node_weights:
            continue

        if graph.has_edge(source, target):
            if score > graph[source][target]["weight"]:
                graph[source][target]["weight"] = score
        else:
            graph.add_edge(source, target, weight=score)

    return graph, node_weights


def _validate_seeds_for_graph(
    node_weights: dict[str, float],
    seeds: list,
    graph: nx.Graph | None = None,
) -> list[str]:
    """Validate seed node IDs against graph nodes and preserve unique order."""
    if not isinstance(seeds, list) or len(seeds) == 0:
        raise ValueError("seeds must be a non-empty list")

    for seed in seeds:
        if not isinstance(seed, str) or len(seed.strip()) == 0:
            raise ValueError("Each seed must be a non-empty string")
        if seed not in node_weights:
            raise ValueError(f"Unknown seed node '{seed}'")
        if graph is not None and not graph.nodes[seed].get("is_active", True):
            raise ValueError(f"Inactive node '{seed}' cannot be selected as a blocking seed")
    return list(dict.fromkeys(seeds))


def validate_and_build_graph(
    nodes: list,
    links: list,
    seeds: list,
) -> tuple[nx.Graph, dict[str, float], list[str]]:
    """Validate subgraph inputs and construct an undirected weighted NetworkX graph."""
    graph, node_weights = build_impact_graph(nodes, links)
    ordered_seeds = _validate_seeds_for_graph(node_weights, seeds, graph=graph)
    return graph, node_weights, ordered_seeds


def simulate_impact_on_graph(
    graph: nx.Graph,
    node_weights: dict[str, float],
    seeds: list[str],
    *,
    propagation_mode: str = DEFAULT_PROPAGATION_MODE,
    gamma: float = DEFAULT_GAMMA,
    min_impact: float = DEFAULT_MIN_IMPACT,
    max_hops: int = DEFAULT_MAX_HOPS,
    include_details: bool = True,
    propagate_through_inactive: bool = False,
) -> dict:
    """Run deterministic hop-bounded propagation on a pre-built impact graph."""
    gamma, min_impact, max_hops = validate_impact_params(
        {
            "gamma": gamma,
            "min_impact": min_impact,
            "max_hops": max_hops,
        }
    )
    mode = validate_propagation_mode({"propagation_mode": propagation_mode})
    ordered_seeds = _validate_seeds_for_graph(node_weights, seeds, graph=graph)

    seeds_set = set(ordered_seeds)
    best_impact: dict[str, float] = {s: 1.0 for s in ordered_seeds}
    best_hop: dict[str, int] = {s: 0 for s in ordered_seeds}
    best_path: dict[str, list[dict]] = (
        {s: [{"node": s, "edgeScore": None}] for s in ordered_seeds}
        if include_details
        else {}
    )
    frontier: dict[str, tuple[float, frozenset[str], list[dict] | None]] = {
        s: (1.0, frozenset((s,)), best_path[s] if include_details else None)
        for s in ordered_seeds
    }

    edge_visits = 0
    for hop in range(1, max_hops + 1):
        next_frontier: dict[str, tuple[float, frozenset[str], list[dict] | None]] = {}
        for u in sorted(frontier.keys()):
            u_impact, u_path_nodes, u_path = frontier[u]
            for v in sorted(graph.neighbors(u)):
                edge_visits += 1
                if edge_visits > MAX_EDGE_VISITS:
                    raise ValueError(
                        f"Simulation exceeds maximum allowed edge visits of {MAX_EDGE_VISITS}"
                    )
                if v in seeds_set:
                    continue

                if mode == "binary_hop":
                    if v in best_impact:
                        continue
                    best_impact[v] = 1.0
                    best_hop[v] = hop
                    if include_details:
                        w_uv = graph[u][v]["weight"]
                        cand_path = [
                            *u_path,
                            {"node": v, "edgeScore": round(w_uv, 6)},
                        ]
                        best_path[v] = cand_path
                    else:
                        cand_path = None
                    if propagate_through_inactive or graph.nodes[v].get("is_active", True):
                        next_frontier[v] = (1.0, u_path_nodes | {v}, cand_path)
                else:
                    if v in u_path_nodes:
                        continue
                    w_uv = graph[u][v]["weight"]
                    cand = u_impact * w_uv * gamma
                    if cand < min_impact:
                        continue
                    if v not in best_impact or cand > best_impact[v]:
                        best_impact[v] = cand
                        best_hop[v] = hop
                        if include_details:
                            cand_path = [
                                *u_path,
                                {"node": v, "edgeScore": round(w_uv, 6)},
                            ]
                            best_path[v] = cand_path
                        else:
                            cand_path = None
                        if propagate_through_inactive or graph.nodes[v].get("is_active", True):
                            next_frontier[v] = (cand, u_path_nodes | {v}, cand_path)
        if not next_frontier:
            break
        frontier = next_frontier

    total_active_weight = sum(node_weights.values())
    if not math.isfinite(total_active_weight):
        raise ValueError("totalActiveWeight must be finite")
    impacted_weight = sum(
        node_weights[nid] * best_impact[nid] for nid in best_impact
    )
    if not math.isfinite(impacted_weight):
        raise ValueError("impactedWeight must be finite")
    collapse_score = (
        (impacted_weight / total_active_weight) * 100.0
        if total_active_weight > 0.0
        else 0.0
    )
    if not math.isfinite(collapse_score):
        raise ValueError("collapseScore must be finite")

    total_active_count = sum(
        1 for nid in node_weights if graph.nodes[nid].get("is_active", True)
    )
    active_blocked_count = sum(
        1 for nid in best_impact if graph.nodes[nid].get("is_active", True)
    )
    active_blocked_pct = (
        (active_blocked_count / total_active_count) * 100.0
        if total_active_count > 0
        else 0.0
    )

    if include_details:
        impacted_by_node: dict[str, dict] = {}
        hops_grouped: dict[int, list[dict]] = {}
        for nid in best_impact:
            entry = {
                "id": nid,
                "hop": best_hop[nid],
                "impact": round(best_impact[nid], 6),
                "weight": round(node_weights[nid], 6),
                "isActive": bool(graph.nodes[nid].get("is_active", True)),
                "path": best_path[nid],
            }
            impacted_by_node[nid] = entry
            if best_hop[nid] >= 1:
                hops_grouped.setdefault(best_hop[nid], []).append(entry)

        hops = {
            str(hop_num): sorted(
                items, key=lambda item: (-item["impact"], item["id"])
            )
            for hop_num, items in sorted(hops_grouped.items())
        }
    else:
        impacted_by_node = {}
        hops = {}

    return {
        "seeds": ordered_seeds,
        "params": {
            "propagation_mode": mode,
            "gamma": gamma if mode == "decay" else None,
            "min_impact": min_impact if mode == "decay" else None,
            "max_hops": max_hops,
        },
        "collapseScore": round(collapse_score, 6),
        "impactedCount": len(best_impact),
        "activeBlockedCount": active_blocked_count,
        "totalActiveCount": total_active_count,
        "activeBlockedPct": round(active_blocked_pct, 6),
        "totalActiveWeight": round(total_active_weight, 6),
        "impactedWeight": round(impacted_weight, 6),
        "hops": hops,
        "impactedByNode": impacted_by_node,
    }


def simulate_impact(
    nodes: list[dict],
    links: list[dict],
    seeds: list[str],
    gamma: float = DEFAULT_GAMMA,
    min_impact: float = DEFAULT_MIN_IMPACT,
    max_hops: int = DEFAULT_MAX_HOPS,
    propagation_mode: str = DEFAULT_PROPAGATION_MODE,
) -> dict:
    """Run deterministic hop-bounded perturbation propagation."""
    gamma, min_impact, max_hops = validate_impact_params(
        {
            "gamma": gamma,
            "min_impact": min_impact,
            "max_hops": max_hops,
        }
    )
    mode = validate_propagation_mode({"propagation_mode": propagation_mode})
    graph, node_weights = build_impact_graph(nodes, links)
    return simulate_impact_on_graph(
        graph,
        node_weights,
        seeds,
        propagation_mode=mode,
        gamma=gamma,
        min_impact=min_impact,
        max_hops=max_hops,
        include_details=True,
    )
