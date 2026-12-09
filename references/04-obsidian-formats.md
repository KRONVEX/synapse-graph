# Reference 04: Native Obsidian Vault, JSON Canvas 1.0 & Bases (.base)

SynapseGraph's `export --format obsidian` (and `--format all`) produces an immediately openable Obsidian Vault conforming strictly to official Obsidian specifications:

## 1. Obsidian Flavored Markdown (`.md`)
- Uses YAML frontmatter properties (`type`, `risk_score`, `pagerank`, `community_id`, `tested`, `state_key`, `status`, `seen_count`, `tags`) so notes are immediately queryable by Obsidian Bases.
- Uses `[[wikilinks]]`, `[[path|alias]]`, and native callouts (`> [!info]`, `> [!warning]`, `> [!danger]`, `> [!tip]`, `> [!abstract]`).
- Root entrypoint: `00-MOC-Index.md`.

## 2. JSON Canvas Spec 1.0 (`ARCHITECTURE.canvas`)
- Valid UTF-8 JSON with top-level `{ "nodes": [...], "edges": [...] }`.
- Every node and edge ID is a deterministic **16-character lowercase hexadecimal string**.
- Top architectural communities render as color-coded `group` containers arranged on a non-overlapping grid.
- Key modules render inside their community group as live `file` nodes linking directly to `Modules/*.md`, colored red (`"1"`) for high risk (`>=60`) or amber (`"2"`) for medium risk (`>=35`).
- Cross-module `CALLS`, `IMPORTS_FROM`, and `GOVERNED_BY` relationships render as labeled directional `edges` with `fromSide` / `toSide` anchors.

## 3. Obsidian Bases (`.base`)
Generates 3 declarative YAML database views over the exported vault:
- `Risk-Hotspots.base` — Table + Priority Cards of high-risk and untested modules with computed `risk_tier` and `needs_tests` formulas and Average summaries.
- `Memory-and-Pitfalls.base` — Active Pitfalls/ADRs table + Superseded History audit view with `priority_signal` formula.
- `Architecture-Modules.base` — Community cohesion table with Sum summaries over files and nodes.
