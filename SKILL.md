---
name: synapse-graph
description: Unified Codebase, Knowledge, and Episodic Memory Graph engine ($0 LLM, zero dependencies, SQLite WAL + FTS5). Use FIRST when onboarding a codebase, searching symbols/architecture/ADRs, analyzing change blast-radius or PR risk, tracing dependency paths, persisting recurring pitfalls and decisions across sessions, auditing doc-code drift or import cycles, or exporting an Obsidian Vault (JSON Canvas 1.0 + Obsidian Bases .base) and offline HTML dashboard.
version: 1.1.0
license: MIT
compatibility: Antigravity, Claude Code, Cursor, OpenAI Codex, Windsurf, Gemini CLI, GitHub Copilot, OpenCode, Cline, Roo Code, Kiro, Qoder, OpenClaw, Hermes, Devin, Kimi, Trae, Zed
---

# 🧠 SynapseGraph — Agent Onboarding & Operating Manual

> **AGENT SELF-INTRODUCTION (READ FIRST):**
> You have **SynapseGraph** installed locally (`engine/cli.cjs` and MCP server `engine/mcp-server.cjs`).
> SynapseGraph fuses **three live graphs inside a single local SQLite WAL + FTS5 database (`.synapse/graph.db`) at `$0` LLM cost and `<100ms` startup**:
> 1. **Code Graph:** Multi-language symbols, imports, call sites, inheritance, routes, tests, Personalized PageRank (`50x` active-file boost), Communities, Tarjan SCC import cycles, Execution Flows, and AST-skeleton RepoMaps.
> 2. **Knowledge & Rationale Graph:** Markdown/ADR docs with `H1 > H2 > H3` breadcrumbs, `#WHY` / `#INVARIANT` / `#SECURITY` comment nodes, and automatic `DESCRIBES` / `GOVERNED_BY` links to code symbols.
> 3. **Episodic Memory Graph:** Persistent cross-session `pitfall`, `decision`, `invariant`, and `lesson` entries with `state_key` supersession, 30-day decay, recurrence counting, `FactConflict` detection, and a live **Doc-Code Drift Radar**.

---

## ⚡ The Golden Rule: Graph First, Grep Second

**DO NOT** start a coding task by reading 20 files or running broad recursive `grep` / `find` loops.
Instead, follow this 3-step reflex:

1. **Orient in < 2,000 tokens:** Call `synapse_orient` (or `node <skill_dir>/engine/cli.cjs orient --repo .`) to receive the PageRank AST-skeleton RepoMap, architectural communities, risk hotspots, and active pitfalls.
2. **Query with Quad-Signal Fusion:** Call `synapse_query` (or `cli.cjs query "<terms>"`) to search symbols, 1-hop neighbors, communities, ADRs, and pitfalls simultaneously in one call.
3. **Check Tri-Layer Impact Before Editing:** Call `synapse_impact` (or `cli.cjs impact <symbol_or_file>` / `impact --git-diff`) BEFORE refactoring or approving a PR. You immediately see callers, flows, Risk Score (`0–100`), pure-deletion breakages, linked `#WHY` / ADRs, linked past Pitfalls, and an **Honest Uncertainty Marker** whenever dynamic dispatch exists.

---

## 🎯 Command & MCP Decision Matrix (6 Operating Modes)

Always choose the **MCP tool** if `synapse-graph` is connected as an MCP server, or run the **CLI command** via `node <skill_dir>/engine/cli.cjs ...` (add `--json` for strict structured output):

| User Intent / Situation | Mode | MCP Tool | CLI Command |
| :--- | :--- | :--- | :--- |
| "Understand this repo" / starting any new session | **1. Orient** | `synapse_orient` | `node <skill_dir>/engine/cli.cjs orient --repo . --budget 1800` |
| "Where is X implemented?" / "How does Y work?" / "Why did we choose Z?" | **2. Navigate** | `synapse_query` | `node <skill_dir>/engine/cli.cjs query "<query>" --repo . --budget 2400` |
| "How does A connect to B?" / debug cross-module path | **2b. Trace** | `synapse_trace` | `node <skill_dir>/engine/cli.cjs trace <from> <to> --repo .` |
| "Refactor X" / "What breaks if I change Y?" / "Review this PR" | **3. Impact** | `synapse_impact` | `node <skill_dir>/engine/cli.cjs impact <target> --repo .` or `impact --git-diff --repo .` |
| Fixed a tricky bug, hit an environment pitfall, or made an architecture decision | **4. Remember** | `synapse_remember` | `node <skill_dir>/engine/cli.cjs remember --kind pitfall\|decision --key <area:slug> --title "..." --content "..." --repo .` |
| "Audit architecture" / find circular imports, untested risks, stale docs, or conflicts | **5. Doctor** | `synapse_doctor` | `node <skill_dir>/engine/cli.cjs doctor --repo .` |
| "Visualize the codebase" / generate Obsidian Vault, `.canvas`, `.base`, or HTML | **6. Export** | `synapse_export` | `node <skill_dir>/engine/cli.cjs export --format all --repo .` |
| Chain multiple graph queries/filters/impacts in ONE round-trip (Code Mode) | **7. Code Mode** | `synapse_execute` | MCP `synapse_execute` (or launch MCP with `--codemode` for 2-tool ultra-lean mode!) |
| Major branch switch or first-time manual sync | **0. Index** | `synapse_index` | `node <skill_dir>/engine/cli.cjs index --repo .` *(auto-runs if DB missing)* |

---

## 🛡️ Mandatory Guardrails for Agents

1. **Respect `uncertainty` Markers:** When `impact` returns an `uncertainty` warning (e.g., Python `getattr`, JS dynamic property call, Spring DI, or 0 static callers on an exported symbol), **state that uncertainty honestly to the user** and perform targeted verification before declaring a refactor safe.
2. **Never Ignore `linked_memories` or `linked_rationale`:** If `impact` or `orient` surfaces a `pitfall` or `#WHY` / `ADR` linked to the file you are about to edit, obey that invariant or explicitly discuss changing it with the user first.
3. **Always Pass `--focus` When Editing:** When running `orient` or `query` while working on specific files, pass `--focus path/to/a.ts,path/to/b.ts` (`focus_files` in MCP). This activates SynapseGraph's **50x Personalized PageRank boost** on direct dependencies of your active files.
4. **Auto-Distill Resolved Pitfalls:** Whenever a session hits a non-obvious error (build failure, subtle race condition, API quirk, Windows/Linux path trap) and you verify the fix, call `remember` with a stable `state_key` (e.g., `pitfall:auth:refresh-race`) so no future agent repeats the same mistake.
5. **Honor `pure_deletion_breakages`:** In `impact --git-diff`, any entry under `pure_deletion_breakages` means a symbol removed in the diff still has live callers elsewhere in the repository — flag this as a blocking issue.

---

## 📚 Progressive Disclosure Reference Guides

Load a reference file ONLY when working deeply in that specific area:

- [01-graph-and-ranking.md](references/01-graph-and-ranking.md) — Personalized PageRank weights, Community Detection, Tarjan SCC import cycles, Execution Flows, Risk Scoring, and Honest Uncertainty Markers.
- [02-hybrid-retrieval.md](references/02-hybrid-retrieval.md) — Zero-LLM Deterministic Query Router, Quad-Signal Fusion (FTS5 BM25 + Trigram/IDF + PPR + Dual-Level RRF), and Binary-Search Token Budgeting.
- [03-episodic-memory.md](references/03-episodic-memory.md) — Memory schema, `state_key` supersession, 30-day recency decay, Coding Trace Distillation (`explore/verify/change`), `FactConflict` detection, and Doc-Code Drift Radar.
- [04-obsidian-formats.md](references/04-obsidian-formats.md) — Native Obsidian Flavored Markdown (`[[wikilinks]]`, Callouts), JSON Canvas Spec 1.0 (`.canvas`), and Obsidian Bases (`.base`) authoring rules.
- [05-mcp-and-hooks.md](references/05-mcp-and-hooks.md) — Connecting the zero-dependency MCP server across 18+ AI coding platforms, Git hooks, and CI PR Risk Gates.
