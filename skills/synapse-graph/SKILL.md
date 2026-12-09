---
name: synapse-graph
description: Unified Codebase, Knowledge, and Episodic Memory Graph engine ($0 LLM, zero dependencies, SQLite WAL + FTS5). Use FIRST when onboarding a codebase, searching symbols/architecture/ADRs, analyzing change blast-radius or PR risk, tracing dependency paths, persisting recurring pitfalls and decisions across sessions, auditing doc-code drift or import cycles, or exporting an Obsidian Vault (JSON Canvas 1.0 + Obsidian Bases .base) and offline HTML dashboard.
version: 1.0.0
license: MIT
---

# SynapseGraph — Canonical Skill Entrypoint

See the full skill instructions in [../../SKILL.md](../../SKILL.md) and engine scripts in `../../engine/cli.cjs` and `../../engine/mcp-server.cjs`.

## Quick Reflex (Graph First, Grep Second)
1. **Orient:** `synapse_orient` or `node engine/cli.cjs orient --repo . --budget 1800`
2. **Query:** `synapse_query` or `node engine/cli.cjs query "<query>" --repo . --budget 2400`
3. **Impact:** `synapse_impact` or `node engine/cli.cjs impact <symbol_or_file> --repo .` (or `impact --git-diff --repo .`)
4. **Trace:** `synapse_trace` or `node engine/cli.cjs trace <from> <to> --repo .`
5. **Remember:** `synapse_remember` or `node engine/cli.cjs remember --kind pitfall|decision --key <area:slug> --title "..." --content "..." --repo .`
6. **Doctor:** `synapse_doctor` or `node engine/cli.cjs doctor --repo .`
7. **Export:** `synapse_export` or `node engine/cli.cjs export --format all --repo .`
