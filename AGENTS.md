# SynapseGraph — Always-On Agent Rules (`AGENTS.md`)

This repository (or machine) is powered by **SynapseGraph** — a `$0 LLM`, zero-dependency Unified Code, Knowledge, and Episodic Memory Graph engine.

## Mandatory Operating Rules for Every AI Coding Agent

1. **Orient Before Exploring:**
   At the start of any non-trivial task, call `synapse_orient` (MCP) or run `node engine/cli.cjs orient --repo . --budget 1800`. Do NOT blindly read entire directories or spam recursive greps before orienting.
2. **Use Quad-Signal Query for Discovery:**
   For symbol lookups, architectural questions, `#WHY` rationale, ADRs, or past lessons, call `synapse_query` or `node engine/cli.cjs query "<terms>" --repo .`. Pass `--focus <active_files>` whenever editing files so Personalized PageRank boosts direct dependencies by `50x`.
3. **Run Tri-Layer Impact Before Refactoring or PR Review:**
   Before modifying shared functions/classes/schemas or reviewing changes, run `synapse_impact` or `node engine/cli.cjs impact <symbol_or_file> --repo .` (or `impact --git-diff --repo .`).
   - Check `risk_score`, `pure_deletion_breakages`, `flows`, `linked_rationale` (ADRs / `#WHY`), `linked_memories` (past pitfalls), and `uncertainty`.
4. **Capture Institutional Knowledge Automatically:**
   After resolving a tricky bug, uncovering an environment pitfall, or finalizing an architectural choice, persist it via `synapse_remember` or `node engine/cli.cjs remember --kind pitfall|decision|invariant --key <area:slug> --title "..." --content "..." --repo .`.
5. **Audit & Visualize On Demand:**
   - Run `synapse_doctor` to catch Doc-Code Drift, load-time Import Cycles, Untested Hotspots, and Memory Conflicts.
   - Run `synapse_export` to generate a live **Obsidian Vault** (Markdown + `ARCHITECTURE.canvas` + 3 `.base` databases) and an **Offline Interactive HTML Dashboard**.
