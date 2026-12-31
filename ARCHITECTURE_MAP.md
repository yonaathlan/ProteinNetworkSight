## Quick Navigation Index

| Section | Start Line | End Line |
| --- | ---: | ---: |
| **1. Repository Overview & Top-Level Topology** | 45 | 59 |
| **2. Deployment, Networking & CI/CD** | 63 | 90 |
| 2.1 Container & Reverse-Proxy Topology | 65 | 73 |
| 2.2 Compose Environments | 75 | 81 |
| 2.3 Container Images & Nginx Proxy Settings | 83 | 86 |
| 2.4 CI/CD & Operational Workflows | 88 | 90 |
| **3. Backend Architecture (`backend/`)** | 94 | 205 |
| 3.1 Module Inventory | 98 | 114 |
| 3.2 REST API Contract (`backend/routes.py`) | 116 | 131 |
| 3.3 Graph Construction Pipeline (`/api/graphs` & `/api/superpose`) | 133 | 144 |
| 3.4 Cascading Impact Engine (`backend/src/impact_engine.py` & `POST /api/impact`) | 146 | 159 |
| 3.5 Dual-Mode Target Optimizer (`backend/src/optimizer.py` & `POST /api/optimize`) | 161 | 174 |
| 3.6 Patient Cohort Barcode Engine (`backend/src/patient_engine.py` & `POST /api/cohort/barcodes`) | 176 | 187 |
| 3.7 Drug Grouping & Live Sandbox (`backend/src/drug_groups.py`, `POST /api/drugs/groups` & `POST /api/drugs/sandbox`) | 189 | 200 |
| 3.8 Notable Backend Observations | 202 | 205 |
| **4. Database Architecture & ETL Pipeline (`DB/`)** | 209 | 294 |
| 4.1 Schema Evolution | 213 | 216 |
| 4.2 Active Tables & Indexes (`DB/Schemas_new/`) | 218 | 287 |
| 4.3 ETL & Maintenance Scripts (`DB/scripts/`) | 289 | 294 |
| **5. Frontend Architecture (`frontend/`)** | 298 | 371 |
| 5.1 Routes & Top-Level Layout (`App.tsx`) | 302 | 308 |
| 5.2 Dual Client-Side State Architecture | 310 | 314 |
| 5.3 Six-Step Analysis Wizard (`components/MainContent.tsx`) | 316 | 337 |
| 5.4 Custom Cytoscape Layout: LCSL (`frontend/src/LCSL_Layout/`) | 339 | 344 |
| 5.5 Vector Ingestion, Normalization, Auto-Elbow, Superposition, Unanimous Layout, Cascade Impact, Target Optimizer & Drug Sandbox (`frontend/src/common/`) | 346 | 357 |
| 5.6 Sprint 2, Sprint 3, Sprint 4 & Sprint 6 Frontend Test Coverage | 359 | 365 |
| 5.7 Notable Frontend Observations | 367 | 371 |
| **6. Python Package, Maintenance Scripts & Legacy Code** | 375 | 382 |
| **7. End-to-End Request & Data Flow** | 386 | 430 |
| **8. Cross-Cutting Architectural Risk & Tech-Debt Summary** | 434 | 440 |

---

# ProteinNetworkSight — Architecture Map

> **Generated in read-only analysis mode.** Existing repository source files were not modified.
> **Paper reference:** Nahor et al., *ProteinNetworkSight: A User-Friendly Platform for Transforming Co-Expression Patterns into Actionable Therapeutic Insights Through Interactive Network Visualization*, Nucleic Acids Research (2026), `https://doi.org/10.1093/nar/gkag477`.

---

## 1. Repository Overview & Top-Level Topology

ProteinNetworkSight (internally also referred to as **MedMolNet**) is a full-stack bioinformatics web platform for uploading protein co-expression, surprisal-analysis, or generic numeric vector tables, normalizing and resolving protein identifiers against STRING-DB, querying protein–protein interactions (PPI) and cancer drug–protein associations from PostgreSQL, and visualizing/exploring single-vector or multi-vector superposed networks interactively via Cytoscape.js with multi-slice pie rendering, **Unanimous Layout**, and a custom **LCSL (Layered Cluster Spiral Layout)** algorithm.

| Directory / File | Role | Primary Tech |
| --- | --- | --- |
| `frontend/` | Interactive Single-Page Application (multi-step wizard, generic vector ingestion & normalization, Cytoscape.js single/superposed network explorer with multi-slice pies & Unanimous Layout, custom LCSL layout, tutorial) | React 18, TypeScript, Create React App, Cytoscape.js, Bootstrap / MUI |
| `backend/` | REST API server handling protein validation, name resolution, single-vector & multi-vector superposed PPI + drug graph construction, organism lookup, and session/user lifecycle | Python 3.11, Flask, Flask-CORS, psycopg2, pandas, NumPy |
| `DB/` | PostgreSQL schemas (`items`, `network`), alternative/new schema evolutions, sample datasets, and ETL scripts for STRING-DB & drug databases | PostgreSQL, SQL, Python ETL |
| `nginx/`, `nginx-beta/` | Reverse proxy configurations routing `/` to frontend and `/backend/` + `/api/` to Flask backend | Nginx |
| `docker-compose*.yaml`, `deploy-*.bat` | Container orchestration for local/dev (`docker-compose.yaml`), beta (`docker-compose.beta.yaml`), and production (`docker-compose.prod.yaml`) | Docker Compose |
| `py_package/` | Standalone Python library (`medmolnet`) for programmatic network construction/export | Python (`setuptools` / `pyproject.toml`) |
| `scripts/`, `tools/` | Maintenance utilities (drug DB creation, JSON asset generation, STRING version checking, package scanning) | Python, GitHub Actions YAML |
| `old/` | Legacy prototype scripts (`data.py`, `interactive.py`, `string_api.py`) and sample Excel/HTML outputs | Python |
| `.github/workflows/`, `workflows/` | CI workflow and scheduled server health-check workflow | GitHub Actions |

---

## 2. Deployment, Networking & CI/CD

### 2.1 Container & Reverse-Proxy Topology

```mermaid
flowchart LR
    Client["Browser / User"] -->|HTTP 80 / 8825| Nginx["Nginx Reverse Proxy\n(nginx/ or nginx-beta/)"]
    Nginx -->|"/"| Front["medmolnet-front\n(React CRA dev server :3000)"]
    Nginx -->|"/backend/ or /api/"| Back["medmolnet-back\n(Flask API :5000)"]
    Back -->|"psycopg2 ThreadedConnectionPool\n(host.docker.internal / external host)"| PG[("PostgreSQL\nSTRING-DB + Drug Tables")]
```

### 2.2 Compose Environments

| File | Purpose | Frontend | Backend | Nginx | Notes |
| --- | --- | --- | --- | --- | --- |
| `docker-compose.yaml` | Base / default stack (`deploy-prod.bat`) | `medmolnet-front` (mounts `./frontend/src`) | `medmolnet-back` (mounts `./backend`, `host.docker.internal`) | `nginx` (`80:80`, mounts `./nginx`) | Bridge network `medmolnet-network`; Certbot block commented out |
| `docker-compose.prod.yaml` | Production port-mapped stack | `3654:3000`, `REACT_APP_API_URL=https://proteinnetworksight.jce.ac` | `5654:5000`, `DB_CONFIG=database.prod.ini`, pool `1..20` | `8825:80`, read-only mounts `nginx.conf` & `proxy.conf` | Uses host/external reverse proxy for TLS termination |
| `docker-compose.beta.yaml` | Beta / local-test stack (`deploy-beta.bat`) | `3000:3000`, `REACT_APP_API_URL=http://localhost` | `5000:5000`, `DB_CONFIG=database.example.ini`, pool `1..20` | `80:80`, mounts `./nginx-beta` | Bridge network `medmolnet-beta-network` |

### 2.3 Container Images & Nginx Proxy Settings
- **`frontend/Dockerfile`**: `FROM node AS builder`, runs `npm install --legacy-peer-deps`, builds with `NODE_OPTIONS="--max-old-space-size=4096" npm run build`, and starts via `CMD ["npm", "start"]` on port `3000` (note: serves via CRA dev server rather than static Nginx bundle).
- **`backend/Dockerfile`**: `FROM python:3.11-slim-bookworm`, installs `libpq-dev` and `gcc`, installs `requirements.txt`, exposes `5000`, and starts `CMD ["python", "./routes.py"]`.
- **`nginx/nginx.conf` & `nginx/proxy.conf`**: Proxies `/` → `medmolnet-front:3000` and `/backend/` & `/api/` → `medmolnet-back:5000`; enables WebSocket upgrade headers, 300s proxy timeouts, `client_max_body_size 1024m`, large proxy buffers (`32 4m`), and `proxy_max_temp_file_size 0` for large network payloads. `nginx-beta/nginx.conf` mirrors this for `/backend/` only (no `/api/` alias).

### 2.4 CI/CD & Operational Workflows
- **`.github/workflows/ci.yaml`**: Triggered on push to `main` (Node 14). Runs `npm install` and `npm test -- --passWithNoTests` in both `frontend/` and `backend/` (note: `backend/` is Python, so `npm` commands there are stale/legacy).
- **`workflows/CheckServer.yaml`**: Scheduled daily (`0 20 * * *`) health check against `https://medmolnet.jce.ac` with email alerting on non-200 status (located outside `.github/workflows/`, and references `needs.connect-to-url` while the job is named `healthy-check`).

---

## 3. Backend Architecture (`backend/`)

The backend is a **stateless Flask REST API** (Python 3.11) that resolves protein identifiers against STRING-DB and constructs protein–protein interaction (PPI) + drug-target subgraphs from PostgreSQL.

### 3.1 Module Inventory

| File | Responsibility | Status |
| --- | --- | --- |
| `backend/routes.py` | Flask app entry point (`0.0.0.0:5000`), CORS config, 12 `/api/*` endpoints (including `/api/superpose`, `/api/impact`, `/api/optimize`, `/api/cohort/barcodes`, `/api/drugs/groups`, and `/api/drugs/sandbox`), strict HTTP `400` validation (`_parse_json_object`, `_validate_organism` positive int32 bounds, `_validate_protein_name` max 256 chars / no NUL, `/api/names` dedup, `/api/saveGraphs` dict drug serialization & `MAX_SAVE_GRAPHS_WORK = 500_000` work budget), request payload/size guards (`50 MB`, `100k` proteins, `100` selected vectors), temp-table orchestration | Active |
| `backend/src/common/configuration.py` | `PostgresDB` thread-safe wrapper around `psycopg2.pool.ThreadedConnectionPool`, INI config parser (`DB_CONFIG`, `DB_minconn`, `DB_maxconn`), guaranteed cursor cleanup (`get_cursor()`), and `BaseException` pool-poisoning guards (`_get_transaction_status`, `_is_connection_closed`, rollback + `putconn(con, close=True)` for closed/unsafe connections) | Active |
| `backend/src/organism_list.py` | Queries `items.species` (`species_id`, `official_name`) → `Organism(label, value)` list | Active |
| `backend/src/names.py` | Batch protein name resolution against `items.proteins_names` & `items.proteins`; filters `NAME_NOT_FOUND` entries in `init_statistics` before classifying into `perfect_match`, `alternative_match`, `no_match` | Active |
| `backend/src/clean_uid.py` | Normalizes raw protein IDs (uppercasing, empty-string guard, stripping post-translational/state suffixes like `-P`, `_CLEAVED`, `_CLONE`, `_ACTIVE`, handling `COMPLEX` Roman numerals including missing trailing delimiter / empty numeral) | Active |
| `backend/src/validate.py` | Single protein preferred-name lookup (`items.proteins.preferred_name`) for manual user overrides | Active |
| `backend/src/graph_data.py` | Input validation helpers, single-vector filtering (`clean_data`) & multi-vector superposition aggregation (`validate_superpose_vectors`, `clean_superposed_data`) with `OriginalName` deduplication, strict finite/int32/threshold bounds, strict `lambda_mode` & per-vector `lambda` post-normalization scaling (`math.isfinite` guards on scaled values and `signedSum`/`absSum`, active/inactive classification via `isActive` / `activeLambdaVectors`), annotation enrichment (`add_info_optimized`, preserving `INFO_NOT_FOUND` on `NULL`), drug target enrichment (`add_drugs_optimized`), PPI edge extraction (`get_pairs_score_optimized` with `int(round(score * 1000))` & `go_back_to_original_optimized` self-loop / same-ID upper-triangular deduplication), and Node/Link assembly (`build_Network`) | Active |
| `backend/src/impact_engine.py` | Deterministic, database-free NetworkX perturbation cascade engine (`validate_impact_params`, `validate_propagation_mode`, `_extract_node_active`, `compute_node_weight`, `build_impact_graph`, `validate_and_build_graph`, `simulate_impact_on_graph`, `simulate_impact`) defaulting to `DEFAULT_PROPAGATION_MODE = "binary_hop"`, `DEFAULT_MAX_HOPS = 1`, and `propagate_through_inactive=False` (also supporting `"decay"`), finite-value validation, inactive-seed rejection, edge-visit budget (`MAX_EDGE_VISITS = 500_000`), lazy path construction, and dual superposition-weighted Collapse Score (`%w`) + Active Blocked metrics | Active |
| `backend/src/optimizer.py` | Deterministic, database-free dual-mode target optimizer (`validate_optimizer_params`, `extract_node_drugs`, `optimize_targets`) defaulting to `DEFAULT_MAX_TARGETS = MAX_TARGETS_LIMIT = 500`, filtering candidate pools to active nodes, computing **unconstrained** vs. **druggable-constrained** optimal target sets (exact branch-and-bound with `within_comb_limit` guard + lazy-greedy CELF fallback and O(\|best_set\|) linear prefix ordering fallback), dual `%w` + Active Blocked metrics, **Druggability Gap**, and a global per-request evaluation budget (`MAX_TOTAL_OPTIMIZER_EVALS = 10_000`) | Active |
| `backend/src/patient_engine.py` | Database-free patient cohort L-matrix ingestion (`parse_l_matrix_text`, `ingest_cohort_payload`), `DEFAULT_ERROR_LIMIT = 2.17667696445674`, canonical sign barcodes (`compute_barcode`, `parse_barcode_string`, `STEADY_STATE_BARCODE`), thread-safe LRU `BarcodeCache` (`DEFAULT_BARCODE_CACHE_MAXSIZE = 4096`) storing strictly patient-independent fields with `compute_fn` executed outside `threading.RLock`, and 3-mode resolver (`resolve_cohort_barcodes_request`: `cohort`, `single_patient`, `barcode`) | Active |
| `backend/src/drug_groups.py` | Database-free drug grouping (`build_drug_groups`, `analyze_drug_groups`) merging identical active target sets (`gcov`) via protein aliases, phosphosite stripping & `upstream_map` resolution (`collections.deque` BFS with edge/token/rule length caps), and dual-inhibitor rules; minimal combination solver (`solve_minimal_drug_combination`, `DEFAULT_COLLAPSE_TOLERANCE_PCT = 10.0`, `exhaustive` / `greedy_fallback`, `MAX_TOTAL_DRUG_GROUP_EVALS = 10_000` global budget); and live drug-group toggling (`simulate_drug_sandbox`) | Active |
| `backend/src/user_register.py`, `delete_user.py`, `batch.bat`, `src/common/cancerdrugsdb.txt` | Legacy stateful session persistence (`users.users_table`) and flat-file TSV drug lookup; superseded by stateless `TEMP TABLE` + PostgreSQL drug tables | Legacy / Unused |
| `backend/web.config` | Windows IIS / `wfastcgi` deployment descriptor | Legacy / Alternative |

### 3.2 REST API Contract (`backend/routes.py`)

| Endpoint | Method | Request Payload (JSON) | Response Payload (JSON) | DB Tables Touched |
| --- | --- | --- | --- | --- |
| `/api/` | `GET` | — | `"Welcome to the backend server."` | None |
| `/api/organism` | `GET` | — | `{ organisms: [{ label, value }] }` | `items.species` |
| `/api/names` | `POST` | `{ org_names: string[], organism: number }` | `{ perfect_match: {name: id}, alternative_match: {name: {sug: id}}, no_match: string[] }` | `items.proteins_names`, `items.proteins` |
| `/api/validate` | `POST` | `{ name: string, organism: number }` | `{ match_id: number \| "id not found" }` | `items.proteins` |
| `/api/graphs` | `POST` | `{ values_map, thresh_pos, thresh_neg, score_thresh, proteins, string_names, ids, lambda_mode?: boolean, lambda?: number }` | `{ nodes: Node[], links: Link[], drugs: { [drug_id]: DrugInfo } }` *(nodes include `isActive` when `lambda_mode` is enabled)* | `TEMP temp_protein_ids`, `items.proteins`, `items.protein_drugs`, `items.drugs_info`, `network.node_node_links` |
| `/api/superpose` | `POST` | `{ selected_vectors: string[], vectors: { [vec]: { values_map, thresh_pos, thresh_neg, lambda?: number } }, raw_values?: { [vec]: { [protein]: number } }, score_thresh, proteins, ids, string_names, lambda_mode?: boolean }` | `{ nodes: Node[], links: Link[], drugs: { [drug_id]: DrugInfo } }` (nodes include `vectorValues`, `activeVectors`, `overlapCount`, `signConsensus`, `signedSum`, `absSum`, plus `isActive` & `activeLambdaVectors` in lambda mode) | Same as `/api/graphs` |
| `/api/saveGraphs` | `POST` | `{ headers_data: { [header]: { values_map, thresh_pos, thresh_neg } }, proteins, string_names, ids, score_thresh }` | `{ [header]: { nodes, links, drugs } }` | Same as `/api/graphs` (looped per header on one connection) |
| `/api/impact` | `POST` | `{ nodes: [{ id, size?, weight?, overlapCount?, activeVectors?, vectorValues?, isActive? }], links?: [{ source, target, score \| combined_score }], seeds: string[], propagation_mode?: "decay" \| "binary_hop", gamma?: number, min_impact?: number, max_hops?: number }` *(also accepts `propagationMode`, `minImpact`/`threshold`, and `maxHops` aliases)* | `{ seeds, params: { propagation_mode, gamma, min_impact, max_hops }, collapseScore, impactedCount, activeBlockedCount, totalActiveCount, activeBlockedPct, totalActiveWeight, impactedWeight, hops: { [hop]: ImpactedNodeResult[] }, impactedByNode: { [nodeId]: ImpactedNodeResult } }` | None (database-free in-memory NetworkX simulation) |
| `/api/optimize` | `POST` | `{ nodes: [{ id, size?, weight?, overlapCount?, activeVectors?, vectorValues?, isActive?, drug?: number[] }], links?: [{ source, target, score \| combined_score }], propagation_mode?: "decay" \| "binary_hop", max_targets?: number, excluded_ids?: string[], gamma?: number, min_impact?: number, max_hops?: number }` *(also accepts `propagationMode`, `maxTargets`/`k`, `excludedIds`, `minImpact`/`threshold`, `maxHops` aliases)* | `{ params, totalActiveWeight, nodeCount, activeNodeCount, inactiveNodeCount, druggableNodeCount, unconstrained: OptimizerModeResult, druggableConstrained: OptimizerModeResult, druggabilityGap: { collapseScoreDelta, targetCountDelta, droppedKeyTargets } }` | None (database-free in-memory NetworkX optimization) |
| `/api/cohort/barcodes` | `POST` | One mutually exclusive mode: cohort (`l_matrix_text` / `csv_text` / `patients`), single patient (`lambdas`, optional `patient_id`/`patientId`), or direct `barcode`, plus optional `error_limit`/`errorLimit` (default `2.17667696445674`), `processes`, `process_to_vector`/`processToVector` | Mode-specific JSON (`mode: "cohort" \| "single_patient" \| "barcode"`, `errorLimit`, `barcode`, `isSteadyState`, `activeVectors`, `lambdas`, `activeProcessLambdas`, `activeProcesses`, `barcodeSummary` for cohort, `cacheHit`, `cacheStats`) | None (database-free in-memory L-matrix & LRU cache) |
| `/api/drugs/groups` | `POST` | `{ nodes, links?, drugs?, propagation_mode?, gamma?, damping?, min_impact?, max_hops?, tolerance_pct?, compute_minimal?, protein_aliases?, upstream_map?, dual_inhibitor_rules? }` | `{ params, nodeCount, activeNodeCount, drugGroups: DrugGroupItem[], minimalCombination: MinimalCombinationResult \| null }` | None (database-free in-memory drug grouping & solver) |
| `/api/drugs/sandbox` | `POST` | `{ nodes, links?, drugs?, selected_group_ids?: string[], selected_drug_ids?: number[], propagation_mode?, gamma?, damping?, min_impact?, max_hops?, protein_aliases?, upstream_map?, dual_inhibitor_rules? }` *(also accepts `selectedGroupIds`, `selectedDrugIds`)* | `{ selectedGroupIds, selectedDrugIds, seeds, params, collapseScore, activeBlockedCount, totalActiveCount, activeBlockedPct, impactedCount, totalActiveWeight, impactedWeight, mainTargetCount, signedFinalScoreSum, hops, impactedByNode }` | None (database-free in-memory drug-group impact simulation) |

### 3.3 Graph Construction Pipeline (`/api/graphs` & `/api/superpose`)

1. **Validation & Filtering (`clean_data` / `clean_superposed_data`)**:
   - Strict payload validation (`_parse_finite_float`, `_parse_score_thresh`, `_parse_protein_id`, `_validate_protein_lists`, `validate_superpose_vectors`) rejects malformed/non-finite numbers, booleans, invalid int32 STRING IDs (`[1, 2147483647]`), non-boolean `lambda_mode`, non-finite `lambda`, and out-of-range thresholds (`thresh_pos >= 0`, `thresh_neg <= 0`) with HTTP `400`.
   - **Single-vector (`clean_data`)**: Deduplicates by `OriginalName` (`seen_proteins`), filters values not exceeding thresholds (`value > thresh_pos` for positive, `value < thresh_neg` for negative), and when `lambda_mode=True` applies post-normalization scaling (`effective_val = value * lambda`, guarded by `math.isfinite`), classifying nodes as active (`effective_val > 0`) vs. inactive (`<= 0`, gray `#9ca3af` color, `isActive=False`). Assigns node `color` (`#0047AB` blue for positive, `#ff0000` red for negative when active) and `size` (`float(effective_val)`), and groups rows sharing a STRING `protein_id` into `ids_to_nodes[internal_id]`.
   - **Multi-vector superposition (`clean_superposed_data`)**: Deduplicates by `OriginalName`, evaluates each protein across all `selected_vectors`, applies per-vector post-normalization `lambda` scaling when `lambda_mode` or any per-vector `lambda` is active (`math.isfinite` guarded), records passing vectors in `activeVectors` and `{ value, rawValue, sign, isActive?, lambda? }` entries in `vectorValues`. Computes `overlapCount`, `signConsensus` (`"positive"`, `"negative"`, or `"mixed"` with `#f9931f` fallback color; `#9ca3af` when inactive across all vectors), `activeLambdaVectors`, `isActive`, representative `size` (max by `(|value|, value)`), and `signedSum` / `absSum` (both guarded with `math.isfinite` to prevent overflow).
2. **Bulk Staging**: Short-circuits with empty `{ nodes: [], links: [], drugs: {} }` when no proteins pass. Otherwise creates `TEMP TABLE temp_protein_ids(idx serial, id integer) ON COMMIT DROP` and bulk-loads `clean_ids` via `COPY ... FROM STDIN`.
3. **Node Enrichment (`build_Network`)**:
   - `add_info_optimized`: `LEFT JOIN items.proteins` to populate `node.info` (`annotation`), skipping `NULL` rows so `INFO_NOT_FOUND` is preserved.
   - `add_drugs_optimized`: `JOIN items.protein_drugs` then `SELECT ... FROM items.drugs_info WHERE drug_id IN (...)` to attach `drug_id`s to each node and assemble `drug_info` metadata (`drug_name`, `EMA`, `FDA`, `EN`, `WHO`, `Generic`, `Year`, `Other`, `DrugBank_ID`, `ChEMBL`, `ATC`, `Indications`, `targets`).
4. **Edge Extraction**: `get_pairs_score_optimized` self-joins `network.node_node_links` against `temp_protein_ids` twice, filtering `combined_score >= int(round(score_threshold_val * 1000))` and deduplicating undirected pairs via `LEAST`/`GREATEST` with `GROUP BY`. Scores are normalized to `[0, 1]` (`combined_score / 1000.0`). `go_back_to_original_optimized` emits upper-triangular pairs when `sid_a == sid_b` and skips self-loops (`a is b or a.id == b.id`).
5. **Cleanup**: `temp_protein_ids` is dropped automatically on commit (`ON COMMIT DROP`; `/api/saveGraphs` also explicitly drops it between headers) and serialized `nodes`, `links`, and `drugs` (as a `dict` keyed by `drug_id` across `/api/graphs`, `/api/superpose`, and `/api/saveGraphs`) are returned.

### 3.4 Cascading Impact Engine (`backend/src/impact_engine.py` & `POST /api/impact`)

1. **Finite-Value & Parameter Validation (`validate_impact_params`, `validate_propagation_mode`, `_extract_node_active`, `build_impact_graph`, `validate_and_build_graph`)**:
   - Rejects non-object JSON, missing/empty `nodes` or `seeds`, unknown or inactive seed IDs (`isActive === false`), non-boolean `isActive`, booleans/non-integers, conflicting parameter aliases (`propagation_mode`/`propagationMode`, `min_impact`/`minImpact`/`threshold`, `max_hops`/`maxHops`), and non-finite floats (`NaN`/`Infinity` via `_parse_finite_float`) with HTTP `400`.
   - Enforces bounds: `propagation_mode ∈ {"decay", "binary_hop"}` (**Sprint 4 default:** `DEFAULT_PROPAGATION_MODE = "binary_hop"`), `gamma ∈ [0.0, 1.0]` (default `0.7`), `min_impact ∈ (0.0, 1.0]` (default `0.15`), `max_hops ∈ [1, 10]` (**Sprint 4 default:** `DEFAULT_MAX_HOPS = 1`), link `score`/`combined_score ∈ [0.0, 1.0]`, `MAX_NODES_PER_IMPACT_REQUEST = 100,000`, and `MAX_LINKS_PER_IMPACT_REQUEST = 1,000,000`. Duplicate node IDs retain the first occurrence; parallel edges retain the maximum score; self-loops and dangling links are ignored.
2. **Hop-Bounded Propagation (`simulate_impact_on_graph` & `simulate_impact`)**:
   - Refactored into a reusable graph-builder (`build_impact_graph`) and pre-built graph runner (`simulate_impact_on_graph(..., include_details=True|False, propagate_through_inactive=False)`) so repeated optimizer evaluations skip graph reconstruction and path/hop serialization (`include_details=False`).
   - Builds an undirected weighted `nx.Graph` in memory (no PostgreSQL connection). Starting from `ordered_seeds` at hop `0` (`impact = 1.0`), expands sorted frontiers for `hop = 1..max_hops`: in `"decay"` mode uses `cand = u_impact * w_uv * gamma` (skipping seeds and cycle nodes, pruning `< min_impact`); in `"binary_hop"` mode propagates unit impact (`1.0`) to every unvisited neighbor within `max_hops` regardless of edge weight (returning `gamma: null, min_impact: null` in `params`). With **`propagate_through_inactive=False` (default)**, inactive neighbors (`is_active=False`) are recorded as reached but are not enqueued into `next_frontier` so cascades do not propagate through inactive nodes.
   - **Edge-Visit Budget**: Tracks cumulative neighbor evaluations and aborts with HTTP `400` if `edge_visits > MAX_EDGE_VISITS` (`500_000`).
   - **Lazy Path Construction**: Allocates `cand_path = [*u_path, {"node": v, "edgeScore": round(w_uv, 6)}]` only when `include_details=True` and `cand` strictly improves `best_impact[v]`, avoiding path copies on pruned or dominated edges.
3. **Dual Collapse Score (`%w`) & Active Blocked Metrics (`compute_node_weight`)**:
   - Computes each node's severity weight as explicit `weight` (if supplied, `>= 0`) or `|size| * overlap_multiplier` (derived from `overlapCount`, `len(activeVectors)`, `len(vectorValues)`, or `1`), validating finiteness of every node weight, `totalActiveWeight`, `impactedWeight = Σ node_weights[v] * best_impact[v]`, and `collapseScore = (impactedWeight / totalActiveWeight) * 100` (all rounded to 6 decimal places), alongside active-node blocking metrics (`activeBlockedCount`, `totalActiveCount`, `activeBlockedPct`).
4. **Backend Test Coverage (`backend/tests/test_impact_engine.py`)**:
   - Pytest suite covering linear cascades, cycle termination / simple-path invariants, strongest-path selection and deterministic weaker-path pruning, `gamma`/`min_impact`/`max_hops` cutoffs, superposition-weighted Collapse Score, multi-seed max impact, duplicate node IDs, DB-free `POST /api/impact` 200 contract, HTTP 400 validation (including `NaN`/`Infinity` and non-finite weight/sum overflow), `MAX_NODES_PER_IMPACT_REQUEST`, and `MAX_EDGE_VISITS` budget enforcement.

### 3.5 Dual-Mode Target Optimizer (`backend/src/optimizer.py` & `POST /api/optimize`)

1. **Database-Free Validation & Drug Extraction (`validate_optimizer_params`, `extract_node_drugs`)**:
   - Reuses `build_impact_graph`, `validate_impact_params`, and `validate_propagation_mode` on the active subgraph payload (zero PostgreSQL queries).
   - Validates `max_targets` (`maxTargets`/`k`, integer in `[1, MAX_TARGETS_LIMIT]`; **Sprint 4 default:** `DEFAULT_MAX_TARGETS = MAX_TARGETS_LIMIT = 500`), `excluded_ids` (`excludedIds`, non-empty strings present in `nodes`), and per-node integer `drug` ID lists (first occurrence wins on duplicate node IDs), returning HTTP `400` on invalid or conflicting inputs.
2. **Dual-Mode Solver (`_solve_mode`, `_run_branch_and_bound`, `_run_celf`)**:
   - Runs two independent optimizations on the same pre-built graph over **active nodes only** (`is_active=True`, reporting `activeNodeCount` and `inactiveNodeCount`): **Unconstrained** (all active nodes as candidates) and **Druggable-Constrained** (active nodes with `len(drug) > 0` minus `excluded_ids`), returning dual `%w` (`collapseScore`) and `activeBlockedCount`/`activeBlockedPct` metrics per mode.
   - Uses exact **branch-and-bound** (`solver: "branch_and_bound"`, seeded with a CELF lower bound and bounded by `EXACT_COMBINATION_LIMIT = 2000`, `EXACT_BNB_CANDIDATE_LIMIT = 25`, `EXACT_BNB_MAX_K = 4`, `EXACT_BNB_MAX_EVALS = 3000`) when within exact thresholds — guarded by `within_comb_limit` (`(n_candidates <= 10 or k <= EXACT_BNB_MAX_K)` plus a quadratic pair-count pre-check before `math.comb(n_candidates, k)` to prevent combinatorial blowup at high `k`) — falling back to deterministic **lazy-greedy CELF** (`solver: "celf_greedy"`, or `"none"` when the candidate pool is empty).
   - **Marginal Ordering & Linear Prefix Fallback**: Selected targets are ordered sequentially by marginal collapse contribution (`marginalCollapsePct`) alongside `soloCollapseScore`, `weight`, `drugCount`, and `drugIds`. Uses quadratic greedy marginal ordering when `len(best_set) <= MAX_QUADRATIC_ORDERING_TARGETS` (`25`) and remaining budget allows, otherwise falls back to **O(|best_set|) linear prefix ordering** (preserving CELF selection order when `from_celf`, else sorting by `(-solo_collapse, id)`) within `MAX_TOTAL_OPTIMIZER_EVALS = 10_000`.
   - **Global Evaluation Budget**: A shared `eval_budget` counter enforces `MAX_TOTAL_OPTIMIZER_EVALS = 10_000` across both modes and all solver/ordering phases (`_consume_eval_budget`), aborting with HTTP `400` if exceeded.
3. **Druggability Gap (`optimize_targets`)**:
   - Computes `collapseScoreDelta = unconstrained.collapseScore - druggableConstrained.collapseScore`, `targetCountDelta = unconstrained.targetCount - druggableConstrained.targetCount`, and `droppedKeyTargets` for each unconstrained target absent from `druggableConstrained.targetIds`, tagged with deterministic `reason`: `"excluded"`, `"no_drug"`, or `"reprioritized"`.
4. **Backend Test Coverage (`backend/tests/test_optimizer.py`)**:
   - Pytest suite covering `decay` vs. `binary_hop` propagation on `simulate_impact`/`POST /api/impact` and `POST /api/optimize`, dual-mode unconstrained vs. druggable-constrained optimization, `Druggability Gap` reasons (`no_drug`, `excluded`, `reprioritized`), exact branch-and-bound vs. CELF solver selection, `MAX_TOTAL_OPTIMIZER_EVALS` budget enforcement, and HTTP 400 validation.

### 3.6 Patient Cohort Barcode Engine (`backend/src/patient_engine.py` & `POST /api/cohort/barcodes`)

1. **DB-Free L-Matrix Ingestion (`parse_l_matrix_text`, `ingest_cohort_payload`)**:
   - Ingests cohort data without PostgreSQL access from CSV/TSV text (`l_matrix_text` / `csv_text` via `pandas.read_csv` + `numpy.isfinite`), a `patients` dictionary (`{ patientId: { proc: lambda } }`), or a list of patient objects (`{ patientId | patient_id, lambdas }`).
   - Enforces strict HTTP `400` validation and payload caps: `MAX_COHORT_PATIENTS = 50_000`, `MAX_COHORT_PROCESSES = 100`, `MAX_PATIENT_ID_LEN = 128`, `MAX_PROCESS_NAME_LEN = 128`, `MAX_L_MATRIX_CELLS = 500_000`, `MAX_L_MATRIX_TEXT_BYTES = 20 MB`, rejecting NUL bytes, duplicate headers/patient IDs, empty/non-numeric/non-finite cells, and barcode delimiter characters (`|`, trailing `+`/`-`).
2. **Canonical Sign Barcodes (`compute_barcode`, `parse_barcode_string`, `DEFAULT_ERROR_LIMIT`)**:
   - Classifies each process as active when `|lambda| > error_limit` (`DEFAULT_ERROR_LIMIT = 2.17667696445674`, validated `> 0`), sorting processes naturally (`_canonical_process_sort_key` so `P2`/`G2` precedes `P10`/`G10`) into `"|"`-delimited signed tokens (e.g. `P1+|P3-`) or `STEADY_STATE_BARCODE = "STEADY_STATE"` when no processes exceed `error_limit`.
   - Supports optional `process_to_vector` remapping with deterministic collision rules (`_compute_unit_lambdas` majority-sign / canonical-first tie-break for cached unit lambdas; `_aggregate_patient_vector_lambdas` max `|lambda|` per vector for patient-specific lambdas).
3. **Thread-Safe LRU `BarcodeCache` (`BARCODE_CACHE`, `DEFAULT_BARCODE_CACHE_MAXSIZE = 4096`)**:
   - Keys entries by `(config_fp, canonical_barcode)` where `make_config_fingerprint` hashes `(error_limit, processes, process_to_vector)` via SHA-256.
   - Stores **strictly patient-independent fields** (`barcode`, `isSteadyState`, `activeVectors`, `activeProcesses`, `unitLambdas`) cloned defensively via `_clone_cached_barcode_entry`; real patient `lambda` values are merged outside the cache (`_build_patient_active_processes`).
   - `get_or_compute` checks the cache under `threading.RLock`, releases the lock before executing `compute_fn()`, and re-acquires the lock for idempotent insertion so concurrent misses never block cache readers.

### 3.7 Drug Grouping & Live Sandbox (`backend/src/drug_groups.py`, `POST /api/drugs/groups` & `POST /api/drugs/sandbox`)

1. **Alias, Phosphosite, Upstream & Dual-Inhibitor `gcov` Grouping (`build_drug_groups`, `analyze_drug_groups`)**:
   - Maps drugs strictly onto active graph nodes (`isActive !== false`) by combining `node.drug` associations with symbol expansion over `DEFAULT_PROTEIN_ALIASES` (plus optional `protein_aliases`), iterative phosphosite/parenthetical annotation stripping (`_strip_phosphosite_and_annotation` via `collections.deque` BFS), and transitive `upstream_map` resolution (`_build_active_symbol_index` via cycle-safe `collections.deque` BFS).
   - Enforces strict caps on all inputs: `MAX_DRUGS_PER_REQUEST = 5000`, `MAX_TARGETS_PER_DRUG = 500`, `MAX_UPSTREAM_EDGES = 10_000`, `MAX_UPSTREAM_TOKENS = 25_000`, `MAX_DUAL_INHIBITOR_RULES = 100`, `MAX_RULE_DRUG_NAMES = 500`, `MAX_RULE_REQUIRED_TARGETS = 100`.
   - Merges drugs with identical active target coverage (`gcov`) into a single group (`drugCount = 1`) and groups configured multi-target agents (`DEFAULT_DUAL_INHIBITOR_RULES`, e.g. `dual_egfr_her2`, `dual_braf_mek`, or custom `dual_inhibitor_rules`) into named dual-inhibitor groups; enriches each group with `mainTargetCount`, `signedFinalScoreSum` (via `compute_node_final_score` matching `frontend/src/common/scores.ts`), and solo `%w` / Active Blocked metrics.
2. **Minimal Drug Combination Solver (`solve_minimal_drug_combination`)**:
   - Finds the smallest set of drug groups achieving `collapseScore >= max_%w - tolerance_pct` (`DEFAULT_COLLAPSE_TOLERANCE_PCT = 10.0`, i.e. `TOL = 10`), tie-breaking deterministically by `(-mainTargetCount, -signedFinalScoreSum, -collapseScore, -activeBlockedPct, sortedGroupIds)`.
   - Uses `solver: "exhaustive"` level-by-level combination search when `len(drug_groups) <= MAX_EXACT_GROUP_COUNT` (`18`) within `MAX_EXACT_GROUP_SEARCH_EVALS = 5000`, otherwise falls back to `solver: "greedy_fallback"` (marginal-gain greedy selection followed by backward pruning of redundant groups; `"none"` when no groups exist).
   - Shares a per-request memoization cache (`sim_memo`) and global evaluation budget (`MAX_TOTAL_DRUG_GROUP_EVALS = 10_000`, `_consume_drug_group_eval_budget`) across solo scoring and minimal-combination search, aborting with HTTP `400` if exceeded.
3. **Live Drug-Group Sandbox (`simulate_drug_sandbox` & `POST /api/drugs/sandbox`)**:
   - Accepts toggled `selected_group_ids` and/or `selected_drug_ids`, resolves their union of active target seeds, and runs `simulate_impact_on_graph(..., include_details=True)` in memory, returning real-time `collapseScore`, `activeBlockedCount`/`activeBlockedPct`, `mainTargetCount`, `signedFinalScoreSum`, `hops`, and `impactedByNode` (or a zeroed baseline when no groups are selected).

### 3.8 Notable Backend Observations
- **Hardened Connection Pooling & Validation (Branch A Completed)**: `PostgresDB` now uses `psycopg2.pool.ThreadedConnectionPool` with guaranteed cursor closing and `BaseException` pool-poisoning guards; `/api/saveGraphs` serializes `drugs` as a `dict` and enforces `MAX_SAVE_GRAPHS_WORK = 500_000`; `/api/names` & `/api/validate` enforce int32 organism bounds, protein name length/NUL checks, and deduplication.
- **Per-protein N+1 queries in `/api/names`**: `cal_string_suggestions` still issues separate `get_match_ids` and `get_name_by_id` queries per unique input protein rather than batching via a temp table or `ANY(%s)`.
- **Configuration / Secrets**: Runtime credentials live in `backend/src/common/database.ini` (and `backend/database.ini`), selected via `DB_CONFIG` env var; `database.example.ini` documents the INI schema.

---

## 4. Database Architecture & ETL Pipeline (`DB/`)

The platform relies on an external PostgreSQL database populated from **STRING-DB** SQL dumps (`items_schema`, `network_schema`) and the **Anticancer Fund / TP53 Trust CancerDrugsDB** (`https://data.tp53.org.uk/cancerdrugsdb.txt`).

### 4.1 Schema Evolution
- **`DB/Schemas/`**: Original raw STRING-DB v12 SQL schemas (`items.sql`, `network.sql`).
- **`DB/Schemas_Alternative/`**: Exploratory schema analysis (`new_querys.sql`, `analysis.txt`) evaluating STRING flat-file column layouts (`string_protein_id`, `taxon_id`, `alias`) vs. full SQL dumps.
- **`DB/Schemas_new/`**: **Active production schema** (used by both `backend/` and `DB/scripts/`), organized per table with `config.sql`, `indexes.sql`, and optional `dev_data.csv` snapshots.

### 4.2 Active Tables & Indexes (`DB/Schemas_new/`)

```mermaid
erDiagram
    SPECIES ||--o{ PROTEINS : "species_id"
    SPECIES ||--o{ PROTEINS_NAMES : "species_id"
    PROTEINS ||--o{ PROTEINS_NAMES : "protein_id"
    PROTEINS ||--o{ PROTEIN_DRUGS : "protein_id"
    DRUGS_INFO ||--o{ PROTEIN_DRUGS : "drug_id"
    PROTEINS ||--o{ NODE_NODE_LINKS : "node_id_a / node_id_b"

    SPECIES {
        int species_id
        varchar official_name
        varchar compact_name
        varchar kingdom
        varchar type
        int protein_count
    }
    PROTEINS {
        int protein_id
        varchar protein_external_id
        int species_id
        varchar protein_checksum
        int protein_size
        varchar annotation
        varchar preferred_name
        tsvector annotation_word_vectors
    }
    PROTEINS_NAMES {
        varchar protein_name
        int protein_id
        int species_id
        varchar source
        bool is_preferred_name
    }
    DRUGS_INFO {
        serial drug_id PK
        varchar drug_name
        bool EMA
        bool FDA
        bool EN
        bool WHO
        bool Generic
        int Year
        varchar Other
        varchar DrugBank_ID
        varchar ChEMBL
        varchar ATC
        varchar Indications
    }
    PROTEIN_DRUGS {
        int protein_id
        int drug_id
    }
    NODE_NODE_LINKS {
        int node_id_a
        int node_id_b
        smallint combined_score
    }
```

| Table | Indexes (`indexes.sql`) | Primary Consumer |
| --- | --- | --- |
| `items.species` | *(none)* | `organism_list.py` |
| `items.proteins` | `(protein_id, species_id)`, `(preferred_name, species_id)`, `(protein_id)` | `names.py`, `validate.py`, `graph_data.py` |
| `items.proteins_names` | `(UPPER(protein_name), species_id)` | `names.py` |
| `items.drugs_info` | `drug_id` (`SERIAL PRIMARY KEY`) | `graph_data.py` |
| `items.protein_drugs` | *(none — `indexes.sql` is empty; candidate for `protein_id` index)* | `graph_data.py` |
| `network.node_node_links` | `(node_id_a, node_id_b)`, `(node_id_b, node_id_a)` | `graph_data.py` |

### 4.3 ETL & Maintenance Scripts (`DB/scripts/`)
- **`updateDB_tools.py`**: Core ETL library providing `resilient_gzip_stream` (HTTP Range-resumable `.sql.gz` streaming decompressor with retry/backoff), `proccess_dump_file` (parses PostgreSQL `COPY ... FROM stdin` blocks and projects `keep_columns` in batches), `insert_rows_copy_from_factory`, `reset_tables`, `apply_indexes`, and drug HTML-tag/ID parsing helpers.
- **`rebase_STRING_DB.py`**: Fetches latest STRING version via `https://string-db.org/api/json/version`, truncates/creates `items.proteins`, `items.proteins_names`, `items.species`, `network.node_node_links`, streams `items_schema.v{version}.sql.gz` and `network_schema.v{version}.sql.gz`, and rebuilds indexes.
- **`rebase_drug_DB.py`**: Reads `DB/Schemas_new/items/drugs/sources.yaml`, downloads `cancerdrugsdb.txt`, normalizes boolean approval flags (`EMA`, `FDA`, `EN`, `WHO`, `Generic`) and DrugBank/ChEMBL tags, bulk-loads `items.drugs_info`, joins target gene symbols against `items.proteins.preferred_name` via a temp table, and populates `items.protein_drugs`.
- **`updateDrugTables.py`**: Earlier / WIP script for ingesting `extra` drug sources from `sources.yaml`.
- **`buildDevDB.py`**: Exports a 39-protein *Homo sapiens* (`9606`) subset from production PostgreSQL into `DB/Schemas_new/*/*/dev_data.csv` for lightweight local development.

---

## 5. Frontend Architecture (`frontend/`)

The frontend is a **React 18 + TypeScript** Single-Page Application (Create React App / `react-scripts` 5) using `react-router-dom` v6, `little-state-machine`, `idb-keyval` (IndexedDB), `cytoscape` + `react-cytoscapejs`, `ag-grid-react`, `xlsx`, and `jszip`.

### 5.1 Routes & Top-Level Layout (`App.tsx`)
- Persistent shell: `TopbarComponent` (`bars/Topbar.tsx`) + `FooterComponent` (`bars/Footer.tsx`).
- Top-level `ErrorBoundary` (`components/ErrorBoundary.tsx`) wraps `<Routes>` to trap uncaught React render errors and display a self-contained fallback UI with a reload button.
- Routes:
  - `/` → `HomePage` (`pages/Home.tsx`): Landing page, citation, GitHub link, credits.
  - `/create-network` → `ActionPage` (`pages/Action.tsx`): Initializes `little-state-machine` store (`emptyState`) and renders `MainContent`.
  - `/tutorial` → `Tutorial` (`pages/Tutorial.tsx`): Full user guide, downloadable PDF (`/proteinnetworksight_jce_ac_tutorial.pdf`), example file download, and browser compatibility matrix.

### 5.2 Dual Client-Side State Architecture
| Store | Mechanism | Data Stored |
| --- | --- | --- |
| **Workflow State** | `little-state-machine` (`common/EmptyState.tsx`, `common/UpdateActions.tsx`) | `fileName`, `idHeader`, `vectorsPrefix`, `headers`, `organism`, `scoreThreshold`, `vectorsHeaders`, `vectorsLastLayout`, `thresholds`, `normalization`, `normalizationParams`, `zeroVarianceVectors`, `tooManyModal`, `sortTable`, `isLoading`, `showError`, `isSetSuggestions`, `isSetNamesMap`, **Sprint 4 persisted analysis outputs** (`impactResult`, `optimizerResult`, updated via `updateImpactResult` / `updateOptimizerResult` for Step 6 XLSX export), plus **Sprint 5 lambda settings** (`lambdaMode`, `lambdas`, updated via `updateLambdaSettings`) |
| **Heavy Data & Cache** | IndexedDB via `idb-keyval` | `json` (parsed rows), `proteinsNames`, `<header>_data` (compact normalized `Float64Array` columns), `suggestionsObj`, `namesStringMap`, `<key>_graph` (cached single-vector or sorted `"||"`-joined superposed API responses + thresholds + `scoreThreshold` + `normalizationParams` signature + `lambdaMode`/`lambdaVal`/`lambdas` + `cacheVersion: 2` + missing/alternative lists), `<key>_layout` (per-view saved node coordinates & visual styles), `unanimous_layout` (shared cross-vector node positions & style state) |

### 5.3 Six-Step Analysis Wizard (`components/MainContent.tsx`)

`MainContent` coordinates 6 steps, pairing each step component (`steps/`) with a contextual side-panel explanation (`explanations/`) and a bottom navigation bar (`bars/FormNavigateBar.tsx` + `bars/StepsBar.tsx`). In **Step 5** (`action-page-step5`), the Help explanation drawer is **collapsed by default** (`helpOpen = false`, reset on entering Step 5) into a vertical pull-out **`Help` tab overlay** (`button.help-pullout-tab` toggling `div.explanation-wrapper.explanation-drawer-open` with a `Close` button), maximizing horizontal space for the interactive graph and sandbox workspace:

1. **Step 1 — Upload (`FileUploadS.tsx`)**: Parses `.xlsx` via `xlsx` (`dense: true`) and `.csv`/`.tsv` via `common/ingestion.ts:parseDelimitedText` (single linear pass with RFC-4180 quoted-field support and no regex copies), filters blank rows via `filterEmptyRows`, enforces `MAX_FILE_SIZE_BYTES` and `MAX_LINES_PER_FILE = 5000`, supports built-in example data (`assets/DefualtFile.tsx`), and auto-detects **resumable 3-sheet `.xlsx` exports** (`Sheet1` data with `STRING Name`/`STRING ID` deduplicated via `deduplicateByIdColumn`, `Sheet2` thresholds, `Sheet3` metadata).
2. **Step 2 — Parameters (`FileDetailsS.tsx`)**: Selects `idHeader` from uploaded headers, provides explicit **generic vector column selection** (checkbox list with optional prefix filter, `Select All`, and `Clear`), and configures global or per-vector **normalization** (`none`, signed `minmax` `[-1, 1]`, or `zscore`) alongside `scoreThreshold` (default `0.4`), global or per-vector thresholds (default `+0.08`/`-0.08`, or `+1.5`/`-1.5` for z-score), **Sprint 4 per-G Auto-Threshold (Elbow)** button (computes geometric elbow thresholds per selected vector via `common/elbowThreshold.ts`, with G0 positive sentinel handling, plus a **Sprint 5 `Review / Bulk Edit Thresholds`** shortcut button whenever per-vector thresholds are active), **Manual Thresholds** modal (`components/thresholdModal.tsx` receiving `initialThresholds={state.thresholds}` to pre-populate and edit auto/saved per-vector thresholds with `neg <= 0 <= pos` validation, plus **Sprint 5 bulk edit** inputs `Apply Pos to All` / `Apply Neg to All`), and organism (`assets/OrganismFile.tsx` via `react-windowed-select`). On submit, deduplicates rows by `idHeader` (`deduplicateByIdColumn`), computes pre-expansion single-pass normalization stats (`computeNormalizationParamsFromColumn`), expands semicolon/comma-separated protein aliases while preserving `_mod` suffixes, normalizes each selected vector into a `Float64Array`, and batch-writes `proteinsNames` and `<header>_data` to IndexedDB.
3. **Step 3 — STRING Suggestions (`SuggestionsS.tsx`)**: Calls `POST /backend/api/names` (with IDB/JSON error handling), displays match statistics, and renders `Switchable.tsx` selectors (backed by stable `optionKey` + `Map` lookup via `useMemo`) for `alternative_match` entries.
4. **Step 4 — Unmatched Overrides (`OthersS.tsx` + `ErrorInputText.tsx`)**: Guards missing IndexedDB entries (`OthersS.tsx`) and allows toggling/entering STRING preferred names for `no_match` proteins, validated live on blur via `POST /backend/api/validate` with stale-response sequencing (`requestSeqRef`), inline `requestError` display, and atomic `idb-keyval` `update("namesStringMap", ...)` writes.
5. **Step 5 — Interactive Exploration (`ResultS.tsx`)**:
   - **Vector Switcher, Lambda Control Bar & Superpose Mode (`bars/VectorsButtons.tsx`, `ResultS.tsx`)**: Supports single-vector switching and **Superpose Mode** (multi-vector selection with order badges and an `All` shortcut; enabling Superpose Mode automatically activates Unanimous Layout), plus a **Sprint 5 Lambda Control Bar** (`Lambda Mode` toggle and per-vector `λ (<vec>)` inputs persisted via `updateLambdaSettings`). `ResultS.tsx` tracks `selectedVectors`, `superposeMode`, `editingVector`, `unanimousLayout`, `lambdaMode`, and `lambdas`, guarding against stale async responses via `latestRequestKeyRef` and dispatching via `common/Helpers.tsx:getGraphOfVector` (`POST /backend/api/graphs`) or `getSuperposedGraph` (`POST /backend/api/superpose`), both IndexedDB cache-first with missing-IDB guards and threshold, `scoreThreshold`, `normalizationParams`, `lambdaMode`/`lambda`, and `cacheVersion: 2` signature validation. `ResultS.tsx` also manages isolated cascade simulation state (**Sprint 5 per-vector `blockedSeedsByVector`** with multi-vector union derivation via `deriveBlockedSeeds`, overlap tracking via `blockedSeedVectorsMap`, and automatic missing/inactive-seed pruning in `applyLoadedGraphAndSyncImpact`, `handleAddBlockedSeed`, `handleRemoveBlockedSeed`, `handleSimulateImpact`, `impactResult`, `impactLoading`, `impactError`, `AbortController`, `impactRequestSeqRef`, persisting `impactResult` to `GlobalState`) and isolated **Target Optimizer** state (`optimizerResult`, `optimizerLoading`, `optimizerError`, `optimizerDrawerOpen`, `excludedIds`, `propagationMode` defaulting to `"binary_hop"`, `maxTargets` defaulting to `MAX_NODES_PER_GRAPH = 500`, `maxHops` defaulting to `1`, `AbortController`, `optimizerRequestSeqRef`, persisting `optimizerResult` to `GlobalState`), auto-clearing transient results on graph/vector switches and keeping the graph canvas mounted without triggering global `LoadingComponent` or `ErrorScreen`.
   - **Target Optimizer Comparison Drawer (`ResultS.tsx`)**: Collapsible drawer above the graph canvas exposing `Propagation Mode` (`decay`/`binary_hop`, default `binary_hop`), `k` (`1..500`, default `500`, with `k = 3` and `Max` preset buttons), `Hops` (`1..10`, default `1`), **Run Optimizer** / **Clear**, removable excluded-node chips, side-by-side **Unconstrained Optimal Set** vs. **Druggable-Constrained Optimal Set** target tables (showing dual `Collapse (%w)` + `Active Blocked` stats, marginal %, solo %, drug count, and **Preview Cascade** buttons invoking multi-seed `handleSimulateImpact(mode.targetIds)`), and a **Druggability Gap** panel showing collapse/target deltas and dropped-target reason badges (`No Drug`, `Excluded`, `Reprioritized`).
   - **Patient Cohort & Drug Sandbox (`components/PatientDrugSandbox.tsx` & `ResultS.tsx`)**: Collapsible left-hand workspace panel (`aside.sandbox-side-panel`) integrated into `ResultS.tsx`:
     - **Cohort L-Matrix Upload & Browser**: Uploads `.csv`/`.tsv`/`.xlsx` L-matrices via `parseLMatrixFile` (`common/drugSandbox.ts`), resolves cohort barcodes via `POST /backend/api/cohort/barcodes` with configurable `Error Limit` (`DEFAULT_ERROR_LIMIT = 2.17667696445674`), displays patient/barcode counts and cache hit/miss stats, and provides live text search + barcode dropdown filtering (including `STEADY_STATE`).
     - **Patient Selection into Superpose (`handleApplyPatientBarcode`)**: Clicking a patient resolves their barcode, maps active processes (`P#` → `G#` or direct header match via `mapVectorToHeader`) into `selectedVectors`, enables `lambdaMode` with patient-specific `lambdas`, and automatically activates Superpose Mode + Unanimous Layout when 2+ vectors are active (or displays `activeSteadyStateBanner` with zeroed lambdas for `STEADY_STATE` patients).
     - **Drug Groups, Minimal Combo & Live Toggling (`handleApplySandboxImpact`)**: Calls `POST /backend/api/drugs/groups` (`tolerance_pct: 10`) to render grouped drugs (`1 drug` dual-inhibitor badges, solo `%w`, member drugs/targets) and the **Minimal Combination** summary card (`Apply Minimal Combination` button), and dispatches `POST /backend/api/drugs/sandbox` on every group checkbox toggle, adapting the response via `toImpactResponseFromSandbox` into `impactResult` and `blockedSeedsByVector` for live Cytoscape cascade rendering and Step 6 export (guarded by per-operation `AbortController` + sequence refs and auto-cleared on `graphData` changes).
   - **Graph Guard (`components/tooManyPopUp.tsx`)**: Prompts user if filtered node count exceeds `MAX_NODES_PER_GRAPH = 500` (keyed by canonical `activeKey`).
   - **Toolbar (`bars/GraphBar.tsx`)**: Graph/Table toggle, **Unanimous Layout ON/OFF** toggle, live node/link counts, collapsible "Missing Nodes" (annotated with triggering vectors in superpose mode) and "Nodes Worth Reviewing" popovers, and per-vector threshold editing (with a vector-target dropdown when multiple vectors are active, controlled `tempThreashold` sync, and finite `neg <= 0 <= pos` validation).
   - **Network View (`components/Cytoscapejs.tsx`)**: Renders Cytoscape.js with registered plugins (`lcsl`, `fcose`, `cise`, `elk`, `svg`), guarded against stale async IDB reads via `fetchSeqRef` and `isMountedRef` and cleaning up layouts explicitly via `layoutRef.current.stop()` / `removeAllListeners?.()` / `cy.stop(true, true)` (no global `requestAnimationFrame` monkey-patch). Maps `|size|` to bounded `[24, 72]` px diameters (`computeNodeBaseSizeMap`). For superposed nodes (`activeVectors.length >= 2`), renders **multi-slice pies** via `buildNodePieAndBorderData` + `buildSeparatedPieAndBorderData` across native Cytoscape `pie-1..16` slots with 3-step shade contrast (`SLICE_SHADE_TINTS`), crisp white radial dividers (`1.5%`) when `k <= 8` (`2k <= 16`), inactive slice/node styling (`#9ca3af` gray slices and `2px dashed #6b7280` border when `isActive === false`), and overlap/consensus borders (`4px dashed #f9931f` for `mixed` sign consensus; `3px solid #111827` for consistent multi-vector overlap). When **Unanimous Layout** is enabled, coordinates and viewport zoom/pan are shared and persisted across vector switches in IndexedDB (`unanimous_layout`), using `resolveUnanimousPositions` to place newly appearing nodes deterministically; toggling Unanimous Layout OFF falls back cleanly from `PRESET` to `lastNonPresetLayoutRef` (or `CIRCLE`) when no per-vector saved layout exists. **Cascading Impact Underlay & Optimizer Overlay**: `applyCascadeClassesToCy` toggles `CASCADE_NODE_CLASSES` (`.cascade-seed`, `.cascade-hop-1..3`, `.cascade-dimmed`) and `CASCADE_EDGE_CLASSES` (`.cascade-edge-active`, `.cascade-edge-dimmed`) backed by `CASCADE_STYLES` (`underlay-*`), while `applyOptimizerClassesToCy` toggles `OPTIMIZER_NODE_CLASSES` (`.optimizer-target-unconstrained`, `.optimizer-target-druggable`, `.optimizer-target-both`, `.optimizer-excluded`) backed by `OPTIMIZER_STYLES` (`overlay-*`, bold outlined labels), layering both non-destructively alongside Sprint 1 pie-slices and consensus borders; `updateEdgeOpacityInStyles` updates base edge opacity without dropping `CASCADE_STYLES` or `OPTIMIZER_STYLES`. Supports right-click `ContextMenu.tsx` (`useLayoutEffect` viewport overflow clamping, `zIndex: depth + 1`, 9 layouts, 6 edge opacities, 7 node size scales, 6 pos/neg node colors, STRING vs. original label toggle, IndexedDB layout save/load, and SVG/PNG/JSON download). Clicking a node opens `Panel.tsx` (metrics including split **Protein Deviation Score** vs. signed **Final Score** via `computeNodeScores`, `Inactive (λ × value ≤ 0)` badge when inactive, superposed `Overlap Count` / `Sign Consensus` / per-vector normalized & raw breakdown, on-demand **UniProt REST API** lookup, portal-rendered `DrugDetailModal.tsx` at `z-index: 1100` with DrugBank & ChEMBL deep links and sanitized CSV export, **Target Optimizer** section with `Druggable (N)` / `No Drug` badge, **Exclude from Optimizer** / **Include in Optimizer** toggle via `onToggleExcludeNode`, and optimal-set marginal collapse role summary, and **Cascade Impact Simulation** controls: cumulative **Simulate Block / Impact** disabled for inactive nodes via `onAddBlockedSeed`, removable `.impact-seed-chip` badges with multi-vector overlap counts via `blockedSeedVectorsMap` and `onRemoveBlockedSeed`, **Clear All**, inline `role="alert"` error display, dual **Collapse Score (%w)** + **Active Blocked** metrics and weight/node totals, **Impacted Counts by Hop** breakdown, selected node hop/impact status, and formatted **Propagation Paths**).
   - **Table View (`components/Table.tsx`)**: AG Grid displaying Original Name, STRING Name, either `Node Value` (single vector) or `Overlap Count` + `Sign Consensus` + per-vector normalized value columns (superposed), Node Degree, Weighted Node Degree, Drugs (with both `expandableCell` and `twoLineCell` renderers registered), and split **Protein Deviation Score** (`(linksWeights + absComponent) / 2`) + signed **Final Score** (`(linksWeights + signedComponent) / 2`) via `common/scores.ts:computeNodeScores`, with persistent sort state, prototype-safe row/explanation maps (`Object.create(null)`), and RFC-4180 / CSV-injection-safe download (`common/safeObject.ts`).
6. **Step 6 — Export (`SaveResults.tsx`)**:
   - **`SaveData.tsx`**: Interactive review of matched-name replacements and unmatched-row removals with prototype-pollution guards (`isSafeKey`, `safeGet`, `safeSet`, `Object.create(null)`), `Float64Array` preservation in `columnsToRows` (`ArrayBuffer.isView`), `sanitizeSpreadsheetCell` formula-injection neutralization, and `sanitizeFilename` download hardening. Provides **Sprint 5 Selective Export** checkboxes (`ExportSheetKey`: `Sheet1`, `Sheet2`, `Sheet3`, `Impact`, `Optimizer`), post-mount availability sync (`useEffect` + `userToggledOptionalRef` / `prevAvailabilityRef`) that auto-checks `Impact`/`Optimizer` when results arrive without overriding manual toggles, an inline `role="alert"` **re-import warning** whenever any of `Sheet1`–`Sheet3` is unchecked (since `FileUploadS.tsx` reads them positionally `[0]..[2]`), and a **zero-sheet guard** blocking export if no sheets are selected. Exports selected sheets into `.xlsx`, with `buildImpactSheetRows` and `buildOptimizerSheetRows` including Sprint 5 active-blocked / active-node metrics.
   - **`SaveGraphs.tsx`**: Batch export UI with global "Apply to all" and per-vector settings (layout, node size, colors, opacity, format, "Use Saved when possible") backed by deep-cloned `copySettings` (`common/GraphSettings.tsx`), prototype-pollution guards, and `sanitizeFilename` for both inner graph entries and `<file>_graphs.zip`. Drives an invisible offscreen `CytoscapejsComponentself` through a multi-phase state machine (`BuildPhase`) for each vector and packages all rendered blobs via `JSZip`.

### 5.4 Custom Cytoscape Layout: LCSL (`frontend/src/LCSL_Layout/`)
- **`index.tsx`** registers `cytoscape("layout", "lcsl", CyLayout)`.
- **`cy_layout.tsx`** implements **Layered Cluster Spiral Layout**:
  1. **Greedy Hub Clustering (`calcLayerdClusters`)**: Repeatedly selects the unassigned node with maximum `linksWeights` as cluster `head`, marks `head` and its unassigned 1-hop neighbors in `addedNodes` (`Map<String, boolean>`) to prevent duplicate assignment, computes neighbor weight mean/std (`getStatistics`, guarding empty arrays and non-finite `linksWeights`), and assigns each neighbor to concentric layer `k >= 1` such that `node.linksWeights + std * k >= head.linksWeights`.
  2. **Adaptive Spacing (`getSpacingFactors`)**: Computes `innerSpacingFactor = maxNodeSize * 1.7` per cluster and `outerSpacingFactor = max(innerSpacing * maxLayerRank * 1.5)` across clusters.
  3. **Polar Spiral Placement (`getPositions`)**: Places cluster centers uniformly around an outer circle of radius `outerSpacingFactor`; places each non-head cluster member (guarding `rawIndex !== -1 && denom > 0`) at radius `layer.rank * innerSpacingFactor` and angle `2π * sortedRank / (clusterSize - 1)` around its cluster center.

### 5.5 Vector Ingestion, Normalization, Auto-Elbow, Superposition, Unanimous Layout, Cascade Impact, Target Optimizer & Drug Sandbox (`frontend/src/common/`)
- **`ingestion.ts`**: Single-pass `charCodeAt`/`slice` RFC-4180 CSV/TSV parser (`parseDelimitedText`, supporting quoted fields, escaped `""`, and embedded delimiters/newlines without regex copies), blank-row filter (`filterEmptyRows`), and ID-column validator/deduplicator (`deduplicateByIdColumn`).
- **`normalization.ts`**: Single-pass O(N) normalization statistics (`computeNormalizationParams`, `computeNormalizationParamsFromColumn` using Welford's online algorithm for z-score), `Float64Array` transforms (`applyNormalization`, `normalizeScalar`), O(1) raw-value recovery (`recoverRawValue`), cache-validation signatures (`getNormalizationSignature`, `isNormalizationSignatureEqual`), method-aware default thresholds (`getDefaultThresholdsForMethod`), and zero-allocation `Int32Array` threshold filtering (`filterIndicesByThreshold`).
- **`elbowThreshold.ts`** *(Sprint 4)*: Per-vector geometric elbow threshold detection (`isG0Header`, `find_tails_geometric`, `tail_proteins`) finding maximum perpendicular chord distance on `[min_tail_pct, max_tail_pct]` (`0.5%..20.0%`) sorted tail curves, with a G0 positive sentinel (`computeG0PosSentinel`) for baseline `G0` columns.
- **`scores.ts`** *(Sprint 5)*: `computeNodeScores` splitting node metrics into unsigned **Protein Deviation Score** (`(linksWeights + absComponent) / 2` using `absSum` or sum of `|value|` / `|size|`) and signed **Final Score** (`(linksWeights + signedComponent) / 2` using `signedSum` or sum of signed `value` / `size`).
- **`superposition.ts`**: Canonical superposition cache keys (`getSuperpositionKey`, sorting and joining with `"||"`), flat `Float64Array` bounded node diameter scaling (`computeNodeBaseSizeMap`), native Cytoscape `pie-1..16` & overlap/consensus/inactive border builder (`buildNodePieAndBorderData`, capping to top-16 vectors by `|value|`, gray `#9ca3af` inactive slices & `2px dashed #6b7280` inactive border), and **Unanimous Layout** coordinate resolver (`resolveUnanimousPositions`, placing newly appearing nodes via golden-angle rings around their placed-neighbor centroid at `baseNeighborRadius = 120` or an outer ring at `maxX + 160` with `baseIsolatedRadius = 120` when isolated, followed by a deterministic iterative `minNodeSpacing = 120` repulsion pass up to `maxIterations = 40` that keeps known nodes fixed).
- **`impact.ts`** *(with `@types/impact.d.ts`)*: Cascade API & visualization helpers — `serializeGraphLinks` (shared link endpoint normalizer), `buildImpactPayload` (forwards `size`, `overlapCount`, `activeVectors`, `vectorValues`, `isActive`, and `propagation_mode`), `simulateImpact` (`POST /backend/api/impact` with `AbortSignal` and structured error parsing), `formatPropagationPath` (`A --(0.90)--> B`), `getImpactNodeClass` (hop-to-class mapping with prototype-key safety via `safeGet`), `getActiveCascadeEdgePairs`, and `toCanonicalEdgeKey`.
- **`optimizer.ts`** *(with `@types/optimizer.d.ts`)*: Dual-mode target optimizer types (`OptimizerOptions`, `OptimizerRequestPayload`, `OptimizerModeResult`, `DruggabilityGap`, `OptimizerResponse`) and helpers — `buildOptimizerPayload` (forwards node `drug` arrays with `[]` fallback, `isActive`, superposition metadata, normalized links via `serializeGraphLinks`, and `propagation_mode`/`max_targets`/`excluded_ids`/`max_hops`), `optimizeTargets` (`POST /backend/api/optimize` with `AbortSignal` and structured error parsing), and `getOptimizerNodeClasses` (maps nodes to `.optimizer-excluded` and `.optimizer-target-both` / `.optimizer-target-unconstrained` / `.optimizer-target-druggable`).
- **`drugSandbox.ts`** *(with `@types/drugSandbox.d.ts`, Sprint 6)*: Patient cohort L-matrix parser (`parseLMatrixFile` for `.csv`/`.tsv`/`.xlsx` enforcing `MAX_FILE_SIZE_BYTES`, finite-number validation, duplicate checks, and prototype-pollution `isSafeKey` guards), `DEFAULT_ERROR_LIMIT = 2.17667696445674`, typed API clients (`resolveCohortBarcodes` → `POST /backend/api/cohort/barcodes`, `fetchDrugGroups` → `POST /backend/api/drugs/groups`, `simulateDrugSandbox` → `POST /backend/api/drugs/sandbox` with `AbortSignal` and structured error parsing), and `toImpactResponseFromSandbox` adapter for Cytoscape cascade rendering.
- **`GetRequest.tsx` & `PostRequest.tsx`**: Fetch wrappers with `response.ok` validation and structured JSON `error` message extraction.
- **`GraphSettings.tsx`**: Supported layout/size/opacity/color/file-type registries and deep-cloning `copySettings` helper preventing shared-default mutation across per-vector export configurations.
- **`safeObject.ts`**: Prototype-pollution guards (`isSafeKey`, `hasOwn`, `safeGet`, `safeSet`), CSV formula-injection neutralization (`formatCsvCell`), spreadsheet formula/non-finite sanitization (`sanitizeSpreadsheetCell`), and download filename sanitization (`sanitizeFilename`).

### 5.6 Sprint 2, Sprint 3, Sprint 4 & Sprint 6 Frontend Test Coverage
- **`frontend/src/common/impact.test.ts`**: Unit tests for `buildImpactPayload` (endpoint normalization + superposition metadata), `simulateImpact` (200 response, backend error JSON, network failure, `AbortSignal`), `formatPropagationPath`, `getImpactNodeClass` (including `__proto__`/`constructor` guards), and `getActiveCascadeEdgePairs`.
- **`frontend/src/common/optimizer.test.ts`**: Unit tests for `buildOptimizerPayload`, `optimizeTargets` (`POST /backend/api/optimize`, error handling, `AbortSignal`), and `getOptimizerNodeClasses`.
- **`frontend/src/common/elbowThreshold.test.ts`** *(Sprint 4)*: Unit tests for `isG0Header`, `find_tails_geometric`, and `tail_proteins` (including G0 sentinel and small-sample fallback).
- **`frontend/src/common/drugSandbox.test.ts`** *(Sprint 6)*: Unit tests for `parseLMatrixFile` (CSV/TSV/XLSX parsing, prototype-pollution key rejection, size/finite/duplicate validation) and `toImpactResponseFromSandbox`.
- **`frontend/src/components/Panel.test.tsx`**: Component tests for cumulative `blockedSeeds[]` chips, **Simulate Block / Impact** (`onAddBlockedSeed` / `onSimulateImpact`), loading state disabling without unmounting `Panel`, inline `role="alert"` error rendering, Collapse Score, **Hop breakdown**, formatted propagation paths, and **Clear All** (`onClearImpact`).
- **`frontend/src/components/Cytoscapejs.test.tsx`**: Tests `updateEdgeOpacityInStyles` preserving `CASCADE_STYLES`/`OPTIMIZER_STYLES`, `applyCascadeClassesToCy` toggling cascade node/edge classes while leaving Sprint 1 `pie*` and `border*` data untouched, Unanimous Layout toggle-off fallback, and `ResultS` isolated `impactLoading`/`impactError` state (keeping `CytoscapejsComponentself` mounted without `LoadingComponent` or `ErrorScreen`).

### 5.7 Notable Frontend Observations
- **Hardened Core & Runtime (Branches B, C1, C2, D Completed)**: `ErrorBoundary` wraps `<Routes>`, `window.requestAnimationFrame` monkey-patch was removed, `Table.tsx` registers both `expandableCell` and `twoLineCell`, `DrugDetailModal` renders in a `document.body` portal at `z-index: 1100`, `ThresholdModal` uses flex-scroll layout with `initialThresholds`, and `SaveData`/`SaveGraphs` sanitize filenames, spreadsheet formulas, and prototype keys while preserving `Float64Array` columns.
- **Bundled vs. live organism list**: `FileDetailsS.tsx` uses the static `assets/OrganismFile.tsx` rather than calling `GET /backend/api/organism`.
- **`Table.tsx` Drugs column**: Still formats `node.drug` numeric IDs rather than resolving `data.drugs[id].drug_name`.
- **Unused/legacy frontend artifacts**: `frontend/my-react-app/package.json` (nested CRA stub), `frontend/old/manualSVG_creation.ts`, and `react-force-graph*` / `three` dependencies in `package.json`.

---

## 6. Python Package, Maintenance Scripts & Legacy Code

| Component | Path | Purpose & Relationship |
| --- | --- | --- |
| **`medmolnet` Python Package** | `py_package/src/medmolnet/mmn.py` | Standalone `setuptools` package mirroring the early offline pipeline: calls the public STRING-DB HTTP API (`get_string_ids`, `network`) directly, cleans protein IDs (`clean_id`), writes `prepared_data_table.xlsx` & `network_scores.xlsx`, and generates local PyVis (`net.html`) + DataTables (`table.html`) HTML reports. Independent of the Flask/PostgreSQL web stack. |
| **Maintenance Scripts** | `scripts/` | `createDrugDB.py` (earlier drug loader writing `items.drugs` from `cancerdrugsdb.txt`), `createFileJSON.py` (generates `frontend/src/assets/DefualtFile.tsx` from an Excel example file), `packageScanner.py` (audits `.tsx` imports against `frontend/package-lock.json`), `test.py`. |
| **STRING Version Watcher** | `tools/checkSTRING.py`, `tools/checkVersionChange.yaml` | Polls `https://string-db.org/api/json/version`, compares against `tools/.env` (`DB_VERSION`), and downloads updated STRING tables into `../DB`. Paired with a monthly Jenkins-style pipeline YAML (`checkVersionChange.yaml`). |
| **Legacy Prototype** | `old/` | Pre-web standalone Python scripts (`data.py`, `data_main.py`, `interactive.py`, `interactive_main.py`, `string_api.py`) and sample Excel/HTML outputs (`old/data/`). Superseded by the React + Flask + PostgreSQL platform. |

---

## 7. End-to-End Request & Data Flow

```mermaid
sequenceDiagram
    actor User
    participant FE as Frontend (React + IndexedDB)
    participant NG as Nginx (/backend/api/*)
    participant BE as Backend (Flask routes.py)
    participant PG as PostgreSQL (STRING + Drugs)
    participant UP as UniProt REST API

    User->>FE: Step 1: Upload XLSX/CSV/TSV (or Example / Saved XLSX)
    FE->>FE: Parse via xlsx / ingestion.ts, filter blanks, store rows in IndexedDB
    User->>FE: Step 2: Select ID col, vector cols, normalization, thresholds, organism
    FE->>FE: Deduplicate, compute O(N) norm stats, expand aliases, store Float64Array vectors
    User->>FE: Step 3: Proceed to STRING Suggestions
    FE->>NG: POST /backend/api/names { org_names, organism }
    NG->>BE: Proxy -> /api/names
    BE->>PG: Query items.proteins_names & items.proteins
    PG-->>BE: Candidate protein_ids & preferred_names
    BE-->>FE: { perfect_match, alternative_match, no_match }
    User->>FE: Step 4: Manually validate unmatched protein
    FE->>NG: POST /backend/api/validate { name, organism }
    NG->>BE: Proxy -> /api/validate
    BE->>PG: Lookup items.proteins.preferred_name
    PG-->>BE: protein_id / "id not found"
    BE-->>FE: { match_id }
    User->>FE: Step 5: View Single or Superposed Vector Network
    FE->>NG: POST /backend/api/graphs (1 vector) or /backend/api/superpose (2+ vectors)
    NG->>BE: Proxy -> /api/graphs or /api/superpose
    BE->>PG: CREATE TEMP TABLE temp_protein_ids ON COMMIT DROP + COPY
    BE->>PG: JOIN items.proteins, items.protein_drugs, items.drugs_info, network.node_node_links
    PG-->>BE: Annotations, drugs, weighted PPI edges
    BE-->>FE: { nodes (with pie/consensus metadata), links, drugs } (cached in IndexedDB)
    FE->>FE: Render Cytoscape.js (multi-slice pies, Unanimous Layout, LCSL/fCoSE/CiSE/ELK) or Table
    User->>FE: Step 5 (Optional): Upload Patient L-Matrix, Analyze Drug Groups, or Toggle Sandbox
    FE->>NG: POST /backend/api/cohort/barcodes, /api/drugs/groups, or /api/drugs/sandbox
    NG->>BE: Proxy -> DB-free patient_engine.py / drug_groups.py (LRU BarcodeCache + NetworkX)
    BE-->>FE: Canonical barcodes / drug groups & minimal combo / live sandbox cascade impact
    User->>FE: Click Node -> "Link to UniProt"
    FE->>UP: GET /uniprotkb/search?query=(reviewed:true)...
    UP-->>FE: Primary accession -> opens UniProt entry
    User->>FE: Step 6: Save Data (.xlsx) or Save Graphs (.zip)
    FE->>FE: Export sanitized XLSX (Sheet1-Sheet3 + optional Impact/Optimizer sheets) or offscreen-render Cytoscape blobs into ZIP
```

---

## 8. Cross-Cutting Architectural Risk & Tech-Debt Summary

1. **Production Serving**: Both `frontend/Dockerfile` (`npm start` CRA dev server) and `backend/Dockerfile` (`app.run()` Flask dev server) run development servers rather than production WSGI (`waitress`/`gunicorn`) + static Nginx assets.
2. **N+1 Queries in `/api/names`**: `backend/src/names.py:cal_string_suggestions` issues per-protein queries rather than batching via a temp table or `ANY(%s)` (although duplicate input names are now deduplicated in `routes.py`).
3. **Display Mismatch in Table Drugs Column**: `Table.tsx` still displays raw numeric `drug_id`s instead of resolving `data.drugs[id].drug_name` (the missing `expandableCell` renderer registration and `/api/saveGraphs` dict serialization bug have been resolved).
4. **Missing Index**: `DB/Schemas_new/items/protein_drugs/indexes.sql` is empty; adding an index on `items.protein_drugs(protein_id)` would avoid sequential scans during `add_drugs_optimized`.
5. **Stale CI / Ops Configs**: `.github/workflows/ci.yaml` runs `npm install` / `npm test` inside the Python `backend/` directory; `workflows/CheckServer.yaml` is outside `.github/workflows/` and has a mismatched `needs:` job ID.

