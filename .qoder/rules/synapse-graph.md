# SynapseGraph — Always-On AI Agent Rules

Use **SynapseGraph** (`engine/cli.cjs` or MCP `engine/mcp-server.cjs`) before raw grep or bulk file reads:
1. `orient --repo . --budget 1800` — PageRank AST-skeleton RepoMap + communities + hotspots + pitfalls.
2. `query "<terms>" --repo . --focus <files>` — Quad-Signal Hybrid Search ($0 LLM).
3. `impact <target>` or `impact --git-diff` — Tri-Layer Blast-Radius + ADRs + Pitfalls + Honest Uncertainty Marker.
4. `remember --kind pitfall|decision --key <area:slug> --title "..." --content "..."` — Episodic memory with `state_key` supersession.
5. `doctor` & `export --format all` — Drift Radar, Tarjan Import Cycles, Obsidian Vault (`.canvas` + `.base`), Offline HTML Dashboard.
