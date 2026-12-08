## Quick Navigation Index

| Section | Start Line | End Line |
| --- | ---: | ---: |
| **1. Repository Overview & Top-Level Topology** | 39 | 53 |
| **2. Deployment, Networking & CI/CD** | 57 | 84 |
| 2.1 Container & Reverse-Proxy Topology | 59 | 67 |
| 2.2 Compose Environments | 69 | 75 |
| 2.3 Container Images & Nginx Proxy Settings | 77 | 80 |
| 2.4 CI/CD & Operational Workflows | 82 | 84 |
| **3. Backend Architecture (`backend/`)** | 88 | 131 |
| 3.1 Module Inventory | 92 | 104 |
| 3.2 REST API Contract (`backend/routes.py`) | 106 | 115 |
| 3.3 Graph Construction Pipeline (`/api/graphs`) | 117 | 125 |
| 3.4 Notable Backend Observations | 127 | 131 |
| **4. Database Architecture & ETL Pipeline (`DB/`)** | 135 | 220 |
| 4.1 Schema Evolution | 139 | 142 |
| 4.2 Active Tables & Indexes (`DB/Schemas_new/`) | 144 | 213 |
| 4.3 ETL & Maintenance Scripts (`DB/scripts/`) | 215 | 220 |
| **5. Frontend Architecture (`frontend/`)** | 224 | 271 |
| 5.1 Routes & Top-Level Layout (`App.tsx`) | 228 | 233 |
| 5.2 Dual Client-Side State Architecture | 235 | 239 |
| 5.3 Six-Step Analysis Wizard (`components/MainContent.tsx`) | 241 | 257 |
| 5.4 Custom Cytoscape Layout: LCSL (`frontend/src/LCSL_Layout/`) | 259 | 264 |
| 5.5 Notable Frontend Observations | 266 | 271 |
| **6. Python Package, Maintenance Scripts & Legacy Code** | 275 | 282 |
| **7. End-to-End Request & Data Flow** | 286 | 326 |
| **8. Cross-Cutting Architectural Risk & Tech-Debt Summary** | 330 | 339 |

---

# ProteinNetworkSight — Architecture Map

> **Generated in read-only analysis mode.** Existing repository source files were not modified.
> **Paper reference:** Nahor et al., *ProteinNetworkSight: A User-Friendly Platform for Transforming Co-Expression Patterns into Actionable Therapeutic Insights Through Interactive Network Visualization*, Nucleic Acids Research (2026), `https://doi.org/10.1093/nar/gkag477`.

---

## 1. Repository Overview & Top-Level Topology

ProteinNetworkSight (internally also referred to as **MedMolNet**) is a full-stack bioinformatics web platform for uploading protein co-expression / surprisal-analysis tables, resolving protein identifiers against STRING-DB, querying protein–protein interactions (PPI) and cancer drug–protein associations from PostgreSQL, and visualizing/exploring the resulting networks interactively via Cytoscape.js with a custom **LCSL (Layered Cluster Spiral Layout)** algorithm.

| Directory / File | Role | Primary Tech |
| --- | --- | --- |
| `frontend/` | Interactive Single-Page Application (multi-step wizard, Cytoscape.js network explorer, custom LCSL layout, tutorial) | React 18, TypeScript, Create React App, Cytoscape.js, Bootstrap / MUI |
| `backend/` | REST API server handling protein validation, name resolution, PPI + drug graph construction, organism lookup, and session/user lifecycle | Python 3.11, Flask, Flask-CORS, psycopg2, pandas, NumPy |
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
| `backend/routes.py` | Flask app entry point (`0.0.0.0:5000`), CORS config, 6 `/api/*` endpoints, temp-table orchestration | Active |
| `backend/src/common/configuration.py` | `PostgresDB` wrapper around `psycopg2.pool.SimpleConnectionPool`, INI config parser (`DB_CONFIG`, `DB_minconn`, `DB_maxconn`) | Active |
| `backend/src/organism_list.py` | Queries `items.species` (`species_id`, `official_name`) → `Organism(label, value)` list | Active |
| `backend/src/names.py` | Batch protein name resolution against `items.proteins_names` & `items.proteins`; classifies into `perfect_match`, `alternative_match`, `no_match` | Active |
| `backend/src/clean_uid.py` | Normalizes raw protein IDs (uppercasing, stripping post-translational/state suffixes like `-P`, `_CLEAVED`, `_CLONE`, `_ACTIVE`, handling `COMPLEX` Roman numerals) | Active |
| `backend/src/validate.py` | Single protein preferred-name lookup (`items.proteins.preferred_name`) for manual user overrides | Active |
| `backend/src/graph_data.py` | Threshold filtering (`clean_data`), annotation enrichment (`add_info_optimized`), drug target enrichment (`add_drugs_optimized`), PPI edge extraction (`get_pairs_score_optimized`), and Node/Link assembly (`build_Network`) | Active |
| `backend/src/user_register.py`, `delete_user.py`, `batch.bat`, `src/common/cancerdrugsdb.txt` | Legacy stateful session persistence (`users.users_table`) and flat-file TSV drug lookup; superseded by stateless `TEMP TABLE` + PostgreSQL drug tables | Legacy / Unused |
| `backend/web.config` | Windows IIS / `wfastcgi` deployment descriptor | Legacy / Alternative |

### 3.2 REST API Contract (`backend/routes.py`)

| Endpoint | Method | Request Payload (JSON) | Response Payload (JSON) | DB Tables Touched |
| --- | --- | --- | --- | --- |
| `/api/` | `GET` | — | `"Welcome to the backend server."` | None |
| `/api/organism` | `GET` | — | `{ organisms: [{ label, value }] }` | `items.species` |
| `/api/names` | `POST` | `{ org_names: string[], organism: number }` | `{ perfect_match: {name: id}, alternative_match: {name: {sug: id}}, no_match: string[] }` | `items.proteins_names`, `items.proteins` |
| `/api/validate` | `POST` | `{ name: string, organism: number }` | `{ match_id: number \| "id not found" }` | `items.proteins` |
| `/api/graphs` | `POST` | `{ values_map, thresh_pos, thresh_neg, score_thresh, proteins, string_names, ids }` | `{ nodes: Node[], links: Link[], drugs: { [drug_id]: DrugInfo } }` | `TEMP temp_protein_ids`, `items.proteins`, `items.protein_drugs`, `items.drugs_info`, `network.node_node_links` |
| `/api/saveGraphs` | `POST` | `{ headers_data: { [header]: { values_map, thresh_pos, thresh_neg } }, proteins, string_names, ids, score_thresh }` | `{ [header]: { nodes, links, drugs } }` | Same as `/api/graphs` (looped per header on one connection) |

### 3.3 Graph Construction Pipeline (`/api/graphs`)

1. **`clean_data(...)`**: Filters out rows with `internal_id == 0` and values not exceeding thresholds (`value > thresh_pos` for positive, `value < thresh_neg` for negative). Assigns node `color` (`#0047AB` blue for positive, `#ff0000` red for negative) and `size` (`round(value, 2)`). Groups multiple original protein rows sharing the same STRING `protein_id` into `ids_to_nodes[internal_id]`.
2. **Bulk Staging**: Creates a PostgreSQL `TEMP TABLE temp_protein_ids(idx serial, id integer)` and bulk-loads `clean_ids` via `COPY ... FROM STDIN`.
3. **Node Enrichment (`build_Network`)**:
   - `add_info_optimized`: `LEFT JOIN items.proteins` to populate `node.info` (`annotation`).
   - `add_drugs_optimized`: `JOIN items.protein_drugs` then `SELECT ... FROM items.drugs_info WHERE drug_id IN (...)` to attach `drug_id`s to each node and assemble `drug_info` metadata (`drug_name`, `EMA`, `FDA`, `EN`, `WHO`, `Generic`, `Year`, `Other`, `DrugBank_ID`, `ChEMBL`, `ATC`, `Indications`, `targets`).
4. **Edge Extraction**: `get_pairs_score_optimized` self-joins `network.node_node_links` against `temp_protein_ids` twice, filtering `combined_score >= int(float(score_thresh) * 1000)` and deduplicating undirected pairs via `LEAST`/`GREATEST` with `GROUP BY`. Scores are normalized to `[0, 1]` (`combined_score / 1000.0`).
5. **Cleanup**: Drops `temp_protein_ids` and returns serialized `nodes`, `links`, and `drugs`.

### 3.4 Notable Backend Observations
- **Connection pool thread-safety**: `PostgresDB` uses `psycopg2.pool.SimpleConnectionPool` (documented as non-thread-safe in `psycopg2`) rather than `ThreadedConnectionPool`, while Flask serves threaded requests.
- **`/api/saveGraphs` serialization bug**: `routes.py:139` runs `"drugs": [ob.__dict__ for ob in drug_info]`, whereas `add_drugs_optimized` returns a `dict` keyed by `drug_id` (unlike `/api/graphs` which returns `"drugs": drug_info`).
- **Per-protein N+1 queries in `/api/names`**: `cal_string_suggestions` issues separate `get_match_ids` and `get_name_by_id` queries per input protein rather than batching via a temp table or `ANY(%s)`.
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
- Routes:
  - `/` → `HomePage` (`pages/Home.tsx`): Landing page, citation, GitHub link, credits.
  - `/create-network` → `ActionPage` (`pages/Action.tsx`): Initializes `little-state-machine` store (`emptyState`) and renders `MainContent`.
  - `/tutorial` → `Tutorial` (`pages/Tutorial.tsx`): Full user guide, downloadable PDF (`/proteinnetworksight_jce_ac_tutorial.pdf`), example file download, and browser compatibility matrix.

### 5.2 Dual Client-Side State Architecture
| Store | Mechanism | Data Stored |
| --- | --- | --- |
| **Workflow State** | `little-state-machine` (`EmptyState.tsx`, `UpdateActions.tsx`) | `fileName`, `idHeader`, `vectorsPrefix`, `headers`, `organism`, `scoreThreshold`, `vectorsHeaders`, `thresholds`, `tooManyModal`, `sortTable`, `isLoading`, `showError`, `isSetSuggestions`, `isSetNamesMap` |
| **Heavy Data & Cache** | IndexedDB via `idb-keyval` | `json` (parsed rows), `proteinsNames`, `<header>_data` (numeric column arrays), `suggestionsObj`, `namesStringMap`, `<header>_graph` (cached API responses + thresholds + missing/alternative lists), `<header>_layout` (saved node coordinates & visual styles) |

### 5.3 Six-Step Analysis Wizard (`components/MainContent.tsx`)

`MainContent` coordinates 6 steps, pairing each step component (`steps/`) with a contextual side-panel explanation (`explanations/`) and a bottom navigation bar (`bars/FormNavigateBar.tsx` + `bars/StepsBar.tsx`):

1. **Step 1 — Upload (`FileUploadS.tsx`)**: Parses `.xlsx`, `.csv`, `.tsv` via `xlsx`, enforces `MAX_LINES_PER_FILE = 5000`, deduplicates/filters invalid rows, supports built-in example data (`assets/DefualtFile.tsx`), and auto-detects **resumable 3-sheet `.xlsx` exports** (`Sheet1` data with `STRING Name`/`STRING ID`, `Sheet2` thresholds, `Sheet3` metadata).
2. **Step 2 — Parameters (`FileDetailsS.tsx`)**: Collects `idHeader`, `vectorsPrefix`, `scoreThreshold` (default `0.4`), global or per-column thresholds (`thresholdModal.tsx`, default `+0.08` / `-0.08`), and organism (`assets/OrganismFile.tsx` via `react-windowed-select`). Expands semicolon/comma-separated protein aliases while preserving `_mod` suffixes, then writes columnar vectors to IndexedDB.
3. **Step 3 — STRING Suggestions (`SuggestionsS.tsx`)**: Calls `POST /backend/api/names`, displays match statistics, and renders `Switchable.tsx` selectors for `alternative_match` entries.
4. **Step 4 — Unmatched Overrides (`OthersS.tsx` + `ErrorInputText.tsx`)**: Allows toggling and manually entering STRING preferred names for `no_match` proteins, validated live on blur via `POST /backend/api/validate`.
5. **Step 5 — Interactive Exploration (`ResultS.tsx`)**:
   - **Vector Switcher (`bars/VectorsButtons.tsx`)**: Switches between numeric columns (`vectorsHeaders`), fetching via `common/Helpers.ts:getGraphOfVector` (IndexedDB cache-first, then `POST /backend/api/graphs`).
   - **Graph Guard (`components/tooManyPopUp.tsx`)**: Prompts user if filtered node count exceeds `MAX_NODES_PER_GRAPH = 500`.
   - **Toolbar (`bars/GraphBar.tsx`)**: Graph/Table toggle, live node/link counts, collapsible "Missing Nodes" and "Nodes Worth Reviewing" popovers, and per-vector threshold editing.
   - **Network View (`components/Cytoscapejs.tsx`)**: Renders Cytoscape.js with registered plugins (`lcsl`, `fcose`, `cise`, `elk`, `svg`). Supports right-click `ContextMenu.tsx` (9 layouts, 6 edge opacities, 7 node size scales, 6 pos/neg node colors, STRING vs. original label toggle, IndexedDB layout save/load, and SVG/PNG/JSON download). Clicking a node opens `Panel.tsx`, which displays node metrics, queries **UniProt REST API** (`rest.uniprot.org`) on demand, and opens `DrugDetailModal.tsx` (AG Grid with DrugBank & ChEMBL deep links and CSV export).
   - **Table View (`components/Table.tsx`)**: AG Grid displaying Original Name, STRING Name, Node Value, Node Degree, Weighted Node Degree, Drugs, and Final Score (`(linksWeights + |size|) / 2`), with persistent sort state and CSV download.
6. **Step 6 — Export (`SaveResults.tsx`)**:
   - **`SaveData.tsx`**: Interactive review of matched-name replacements and unmatched-row removals; exports a resumable 3-sheet `.xlsx` workbook.
   - **`SaveGraphs.tsx`**: Batch export UI with global "Apply to all" and per-vector settings (layout, node size, colors, opacity, format, "Use Saved when possible"). Drives an invisible offscreen `CytoscapejsComponentself` through a multi-phase state machine (`BuildPhase`) for each vector and packages all rendered blobs into a `<file>_graphs.zip` archive via `JSZip`.

### 5.4 Custom Cytoscape Layout: LCSL (`frontend/src/LCSL_Layout/`)
- **`index.tsx`** registers `cytoscape("layout", "lcsl", CyLayout)`.
- **`cy_layout.tsx`** implements **Layered Cluster Spiral Layout**:
  1. **Greedy Hub Clustering (`calcLayerdClusters`)**: Repeatedly selects the unassigned node with maximum `linksWeights` as cluster `head`, gathers its unassigned 1-hop neighbors, computes neighbor weight mean/std (`getStatistics`), and assigns each neighbor to concentric layer `k >= 1` such that `node.linksWeights + std * k >= head.linksWeights`.
  2. **Adaptive Spacing (`getSpacingFactors`)**: Computes `innerSpacingFactor = maxNodeSize * 1.7` per cluster and `outerSpacingFactor = max(innerSpacing * maxLayerRank * 1.5)` across clusters.
  3. **Polar Spiral Placement (`getPositions`)**: Places cluster centers uniformly around an outer circle of radius `outerSpacingFactor`; places each non-head cluster member at radius `layer.rank * innerSpacingFactor` and angle `2π * sortedRank / (clusterSize - 1)` around its cluster center.

### 5.5 Notable Frontend Observations
- **External font gate on graph mount**: `ResultS.tsx:50-56,177` fetches a Three.js `FontLoader` JSON from `https://threejs.org/examples/fonts/optimer_regular.typeface.json` (remnant of `react-force-graph-3d`) and only renders `<CytoscapejsComponentself>` once `font` is truthy. If that external host is unreachable, the graph canvas will not render.
- **Bundled vs. live organism list**: `FileDetailsS.tsx` uses the static `assets/OrganismFile.tsx` rather than calling `GET /backend/api/organism`.
- **`requestAnimationFrame` patch**: `Cytoscapejs.tsx:410-432` wraps `window.requestAnimationFrame` to cancel queued `cytoscape-cise` animation frames on unmount.
- **`Table.tsx` Drugs column**: Formats `node.drug` numeric IDs rather than resolving `data.drugs[id].drug_name`, and specifies `cellRenderer: "expandableCell"` while registering `twoLineCell`.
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
    FE->>FE: Parse via xlsx, filter duplicates, store rows in IndexedDB
    User->>FE: Step 2: Select ID col, prefix, thresholds, organism
    FE->>FE: Expand aliases, store columnar vectors in IndexedDB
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
    User->>FE: Step 5: View Vector Network
    FE->>NG: POST /backend/api/graphs { values_map, thresholds, score_thresh, proteins, ids, string_names }
    NG->>BE: Proxy -> /api/graphs
    BE->>PG: CREATE TEMP TABLE temp_protein_ids + COPY
    BE->>PG: JOIN items.proteins, items.protein_drugs, items.drugs_info, network.node_node_links
    PG-->>BE: Annotations, drugs, weighted PPI edges
    BE-->>FE: { nodes, links, drugs } (cached in IndexedDB)
    FE->>FE: Render Cytoscape.js (Circle / fCoSE / CiSE / ELK / LCSL) or AG Grid Table
    User->>FE: Click Node -> "Link to UniProt"
    FE->>UP: GET /uniprotkb/search?query=(reviewed:true)...
    UP-->>FE: Primary accession -> opens UniProt entry
    User->>FE: Step 6: Save Data (.xlsx) or Save Graphs (.zip)
    FE->>FE: Export 3-sheet XLSX or offscreen-render Cytoscape blobs into ZIP
```

---

## 8. Cross-Cutting Architectural Risk & Tech-Debt Summary

1. **Production Serving**: Both `frontend/Dockerfile` (`npm start` CRA dev server) and `backend/Dockerfile` (`app.run()` Flask dev server) run development servers rather than production WSGI (`waitress`/`gunicorn`) + static Nginx assets.
2. **Thread-Safety**: `backend/src/common/configuration.py` uses `psycopg2.pool.SimpleConnectionPool` instead of `ThreadedConnectionPool` under threaded Flask execution.
3. **API / Serialization Mismatches**:
   - `POST /api/saveGraphs` (`backend/routes.py:139`) calls `[ob.__dict__ for ob in drug_info]` on a `dict`, which will raise `AttributeError` if invoked (frontend currently avoids this endpoint and calls `/api/graphs` per vector).
   - `Table.tsx` displays raw numeric `drug_id`s instead of resolving `data.drugs[id].drug_name`.
4. **External Runtime Dependency**: `ResultS.tsx` blocks mounting `<CytoscapejsComponentself>` until an unused Three.js font file loads from `threejs.org`.
5. **Missing Index**: `DB/Schemas_new/items/protein_drugs/indexes.sql` is empty; adding an index on `items.protein_drugs(protein_id)` would avoid sequential scans during `add_drugs_optimized`.
6. **Stale CI / Ops Configs**: `.github/workflows/ci.yaml` runs `npm install` / `npm test` inside the Python `backend/` directory; `workflows/CheckServer.yaml` is outside `.github/workflows/` and has a mismatched `needs:` job ID.

