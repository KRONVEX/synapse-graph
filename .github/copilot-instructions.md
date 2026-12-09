# GitHub Copilot Instructions — SynapseGraph

This workspace uses **SynapseGraph**, a `$0 LLM` zero-dependency Unified Code, Knowledge & Episodic Memory Graph engine.

When answering codebase questions, planning refactors, or reviewing PRs:
1. Start with `synapse_orient` (or `node engine/cli.cjs orient --repo .`) instead of scanning the repo blindly.
2. Use `synapse_query` for dual-level symbol, ADR, and episodic memory lookup.
3. Run `synapse_impact` (or `node engine/cli.cjs impact --git-diff --repo .`) before changing shared interfaces to check Blast-Radius, Execution Flows, Pure-Deletion breakages, ADRs (`#WHY`), and Pitfalls.
4. Record non-obvious bug fixes and design invariants via `synapse_remember`.
