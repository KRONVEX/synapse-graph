# Reference 01: Graph Algorithms, Ranking & Impact Analysis

## 1. Personalized PageRank (PPR)
Implemented in `engine/graph-algo.cjs` (`computePersonalizedPageRank`):
- **Focus-file edge boost:** Outgoing edges from any file in `focus_files` receive a **50x** weight multiplier, surfacing direct callers/callees and interfaces of the code you are actively editing.
- **Identifier specificity heuristics:**
  - Multi-word identifiers (`len >= 8` with `camelCase`, `snake_case`, or `kebab-case`): `4x` weight.
  - Explicitly mentioned identifiers from query/chat: `10x` weight.
  - Private helpers (`_name`) or overly generic names defined in `>5` places: `0.1x` penalty.
  - Sublinear damping: `Math.sqrt(weight)` prevents repetitive calls inside one file from dominating global architectural centrality.
- **Normalization:** Scores are normalized to `0–100` for clean cross-repo comparisons.

## 2. Deterministic Community Detection
Implemented in `detectCommunities`:
- Modularity-maximizing local moving with inverse-log resolution scaling: `resolution = max(0.2, 1.0 / log10(max(N, 10)))`.
- Deterministic sorted traversal guarantees identical community IDs across runs.
- Oversized communities (`>35%` of nodes on repos with `>=25` nodes) split cleanly by subdirectory.
- Test nodes are reassigned to the community of the production code they test via `TESTED_BY` edges.
- Each community calculates **Cohesion** (`internal_edges / total_incident_edges`) and auto-labels itself from top directory + top PageRank hubs (`$0` LLM cost).

## 3. Tarjan SCC Import Cycles
Implemented in `detectImportCycles`:
- Runs Tarjan's Strongly Connected Components over `IMPORTS_FROM` edges between `File` nodes.
- Classifies cycles as:
  - `load_time_breaking` (`severity: high`) — runtime circular import that can cause `undefined` exports or initialization crashes.
  - `type_only_safe` (`severity: low`) — broken by TypeScript `import type` edges.

## 4. Tri-Layer Weighted Blast-Radius & Risk Score
Implemented in `analyzeImpact` and `analyzeGitDiffImpact`:
- **Direction-aware propagation:** `CALLS`, `IMPORTS_FROM`, `INHERITS`, and `IMPLEMENTS` propagate `target -> source` with `score = prev * confidence * 0.6`.
- **Execution Flow Criticality (0–100):** `30%` file spread + `25%` security sensitivity + `20%` fan-out + `15%` test coverage gap + `10%` call depth.
- **Pure-Deletion Analysis:** On `--git-diff`, compares `git show <base>:<file>` against current symbols to detect **removed symbols that still have live callers**.
- **Tri-Layer Enrichment:** Automatically attaches linked `ADR` / `#WHY` rationale nodes (`DESCRIBES` / `GOVERNED_BY`) and active episodic `memory_entries` (`pitfall` / `invariant`) touching the same files or symbols.
- **Honest Uncertainty Marker (<= 140 chars):** Attached whenever touched files contain dynamic dispatch patterns (`getattr`, `eval`, `obj[key]()`, `Proxy`, Spring DI, Go reflection) or when an exported symbol has 0 static callers.
