# Reference 02: Zero-LLM Routing, Quad-Signal Fusion & Token Budgeting

## 1. Zero-LLM Deterministic Query Router (`classifyQuery`)
Saves a full LLM round-trip on every query by classifying intent in `<1ms`:
- `quoted` (`"exact phrase"`) -> `local` exact symbol/chunk lookup.
- `impact` (`blast-radius`, `callers`, `what breaks`, `dependents`) -> `local` dependency focus.
- `rationale` (`why`, `adr`, `rfc`, `decision`, `invariant`, `tradeoff`) -> `hybrid` with `2.5x` boost on `ADR` and `Rationale` nodes.
- `memory` (`pitfall`, `lesson`, `mistake`, `gotcha`, `regression`) -> `memory`-first search with 30-day recency decay.
- `architecture` (`overview`, `modules`, `communities`, `flows`) -> `global` community topology mode.
- `symbol` (`camelCase`, `snake_case`, `::`, file extension) -> `local` symbol precision mode.
- `hybrid` (default) -> `mix` combining all four signals.

## 2. Quad-Signal Fusion Engine (`hybridQuery`)
Combines 4 orthogonal ranking signals without requiring embeddings or GPU inference:
1. **SQLite FTS5 BM25:** Column-weighted scoring (`name:10, qualified_name:6, name_tokens:5, signature:3, docstring:2, rationale:2.5, file_path:1.5`) over `camelCase`/`snake_case`-split tokens.
2. **Character Trigrams + IDF + Squared Term Coverage:** Tolerates typos and partial symbol fragments while squaring query-term coverage so single generic words never hijack multi-word queries.
3. **Personalized PageRank (PPR):** Structural importance + `50x` focus-file boost.
4. **Dual-Level Expansion:** Merges **Local** (top symbols + 1-hop relations) and **Global** (matching communities + docs + memories) via **Reciprocal Rank Fusion (RRF, `k=40`)**.

## 3. Hierarchical Token Budget & Binary-Search Packing
- **`query`** splits `--budget` (default `2400`) across 3 strict buckets: `50%` symbols, `22%` 1-hop relations, `28%` docs/ADRs/episodic memory.
- **`orient`** runs **Binary Search** over PageRank-sorted symbols to pack minimal AST skeletons (`⋮` collapsed bodies) tightly into `±15%` of `--budget`, sorting output files alphabetically so LLM KV-Cache prefixes remain byte-stable across turns.
