<div align="center">
  <img src="assets/synapsegraph-banner.svg" alt="SynapseGraph — Unified Code, Knowledge & Episodic Memory Graph" width="100%" />

  <p>
    <img src="https://img.shields.io/badge/Version-1.1.0-38bdf8?style=for-the-badge" alt="Version 1.1.0" />
    <img src="https://img.shields.io/badge/Dependencies-Zero_(Native_Node.js)-34d399?style=for-the-badge" alt="Zero Dependencies" />
    <img src="https://img.shields.io/badge/Indexing_Cost-$0_LLM-a78bfa?style=for-the-badge" alt="$0 LLM Indexing" />
    <img src="https://img.shields.io/badge/MCP-Code_Mode_+_Streamable_HTTP-fbbf24?style=for-the-badge" alt="MCP Code Mode and Streamable HTTP" />
    <img src="https://img.shields.io/badge/Platforms-18+_AI_Agents-f472b6?style=for-the-badge" alt="18+ AI Platforms" />
    <img src="https://img.shields.io/badge/License-MIT-94a3b8?style=for-the-badge" alt="MIT License" />
  </p>

  <h3>One single-file engine that gives every AI coding agent a <strong>Code Graph</strong>, <strong>Knowledge/ADR Graph</strong>, and <strong>Persistent Episodic Memory</strong> — in <code>&lt;100ms</code>, with <code>$0</code> LLM cost and zero external packages.</h3>
</div>

---

## 🔥 Why SynapseGraph Exists

AI coding agents waste **60–85% of their context window** blindly grepping files, re-reading unchanged code, missing hidden callers when refactoring, ignoring architecture decisions (`#WHY` / ADRs), and repeating the exact same bugs across sessions.

Existing graph & RAG tools force painful trade-offs:
- Heavy multi-database stacks (**4 separate DBs + 40+ Python packages + PyTorch**).
- Expensive LLM indexing bills (**1–2 LLM calls per chunk** + another LLM call on every query).
- Bloated MCP servers (**30+ tools** eating thousands of prompt tokens per turn).
- Siloed views (code-only tools blind to ADRs & pitfalls, or prose-only RAG tools blind to call graphs & git diffs).

**SynapseGraph eliminates every one of those compromises.**

| Capability | Traditional GraphRAG | Heavy Memory Stacks | Code-Only Graphs | 🧠 **SynapseGraph** |
| :--- | :---: | :---: | :---: | :---: |
| **External Dependencies** | Postgres / Neo4j / Qdrant | 40+ pkgs, 4 DBs | Python + `igraph` + Torch | **ZERO (`node:sqlite` + FTS5)** |
| **Indexing LLM Cost** | High (`$1–$50+` / repo) | High (LLM per doc) | `$0` (Code only) | **`$0` (Code + Docs + ADRs)** |
| **Cold-Start Latency** | 2–15 seconds | 3–10 seconds | ~1.4 seconds | **`< 80 ms`** |
| **Code + ADRs + Memory Unified** | ❌ | ⚠️ Separate pipelines | ❌ | **✅ Single SQLite WAL DB** |
| **Tri-Layer Blast-Radius + Pure-Deletion** | ❌ | ❌ | ⚠️ Code only | **✅ Code + ADRs + Pitfalls** |
| **Personalized PageRank AST RepoMap** | ❌ | ❌ | ❌ | **✅ Binary-Search Budgeted** |
| **Zero-LLM Query Router + Quad-Signal** | ❌ (LLM per query) | ⚠️ | ⚠️ | **✅ `< 1ms` Router + RRF** |
| **Obsidian Canvas 1.0 + Bases (`.base`)** | ❌ | ❌ | ⚠️ Markdown only | **✅ Vault + `.canvas` + `.base`** |
| **Offline Interactive HTML Dashboard** | ❌ | ❌ | ⚠️ | **✅ Single-File Zero-CDN** |
| **Lean MCP Tool Surface + Code Mode** | None | 4 tools | 30 tools (high overhead) | **✅ 8 Tools + Code Mode (`--codemode`: 2 tools, `<450` tok) + Streamable HTTP `/mcp`** |

---

## 🏗️ Architecture Overview

```mermaid
flowchart TD
    REPO["Source Code (18+ Languages)<br/>Markdown / ADRs / #WHY / Configs"] --> PARSER["Zero-Dep Multi-Language Parser<br/>4-Tier Confidence + H1>H2>H3 Breadcrumbs"]
    GIT["Git Diff & HEAD History<br/>Pure-Deletion Breakage Check"] --> ALGO
    LOGS["Agent Sessions & Fixes<br/>explore / verify / change"] --> MEM["Episodic Memory Engine<br/>state_key Supersession · 30d Decay · FactConflict"]

    PARSER --> DB[("Single Local File<br/>.synapse/graph.db<br/>SQLite WAL + FTS5 BM25")]
    MEM --> DB

    DB --> ALGO["Graph Intelligence Core<br/>Personalized PageRank (50x Focus)<br/>Communities · Tarjan Cycles · Flows · Hyperedges"]
    DB --> SEARCH["Zero-LLM Router + Quad-Signal Fusion<br/>FTS5 BM25 + Trigram/IDF + PPR + Dual-Level RRF<br/>Binary-Search Exact Token Packer"]

    ALGO --> TRI["8 Lean Commands & Native MCP Server<br/>orient · query · impact · trace · remember · doctor · index · export"]
    SEARCH --> TRI
    MEM --> TRI

    TRI --> AGENTS["18+ Vibe Coding Platforms<br/>Antigravity · Claude Code · Cursor · Codex · Windsurf · Gemini CLI · Copilot"]
    TRI --> OBS["Obsidian Vault Exporter<br/>Markdown + JSON Canvas 1.0 + 3 .base Tables"]
    TRI --> HTML["Offline Interactive HTML Dashboard<br/>Canvas Graph + Risk Heatmap + Pure-SVG Map"]
```

---

## ✨ 7 Breakthrough Superpowers

1. **Personalized PageRank RepoMap (`orient`)**: Compresses an entire repository into an exact token budget (`±15%` via Binary Search) with minimal AST skeletons (`⋮`), `50x` active-file dependency boost, and prompt-cache-stable file ordering.
2. **Quad-Signal Hybrid Search Without GPU (`query`)**: A `<1ms` Zero-LLM Query Router automatically picks `local`, `global`, `mix`, or `memory` mode and fuses **SQLite FTS5 BM25** + **Character Trigrams/IDF + Squared Coverage** + **PageRank** + **Dual-Level 1-Hop & Community Expansion** via Reciprocal Rank Fusion.
3. **Tri-Layer Blast-Radius & PR Risk Engine (`impact`)**: Before editing or merging, inspects weighted reverse callers (`0.6^depth`), affected execution flows, transparent Risk Score (`0–100`), **pure-deletion breakages via `git show`**, **linked ADRs / `#WHY` rationale**, **linked past Pitfalls**, and an **Honest Uncertainty Marker** (`<=140 chars`) whenever dynamic dispatch (`getattr`, `eval`, reflection, DI) is present.
4. **Self-Healing Episodic Memory (`remember`)**: Stores `pitfall`, `decision`, `invariant`, and `lesson` nodes with deterministic `state_key` supersession (old truths retire cleanly instead of poisoning context), recurrence counters, 30-day decay, automatic code-symbol linking, and a pure-JS **Coding Trace Distiller** (`--distill-file`).
5. **Doc-Code Drift Radar & Architecture Audit (`doctor`)**: Flags Markdown docs or memories referencing deleted files/symbols, detects **Tarjan SCC circular imports** (distinguishing breaking load-time cycles from safe `type_only` cycles), surfaces untested high-risk hotspots, duplicate concepts (with numeric variant guard so `v1`/`v2` never collide), and contradictory memories (`FactConflict`).
6. **Native Obsidian Power-Export (`export --format obsidian`)**: Generates a complete Obsidian Vault featuring `00-MOC-Index.md`, `[[wikilinks]]`, Callouts, **`ARCHITECTURE.canvas`** (100% compliant **JSON Canvas Spec 1.0** with auto-arranged community groups and color-coded risk cards), and **3 live Obsidian Bases (`.base`)** database views (`Risk-Hotspots.base`, `Memory-and-Pitfalls.base`, `Architecture-Modules.base`).
7. **Zero-CDN Offline HTML Dashboard (`export --format html`)**: A single self-contained HTML file with an interactive pan/zoom/drag force-clustered canvas graph, risk heatmap toggle, hyperedge convex hulls, node inspector (callers, callees, `#WHY`, pitfalls), and pure-SVG community topology map.

---

## 🚀 Installation (Step-by-Step — All 18+ Vibe Coding Platforms)

**Requirement:** Only **Node.js 18+** (`Node.js 22.5+` recommended for built-in native `node:sqlite` + FTS5; older Node versions automatically fall back to the pure-JS atomic store). **No `npm install` required!**

### Step 1: Clone or Download
```bash
git clone https://github.com/your-org/synapse-graph.git
cd synapse-graph
```

### Step 2: One-Command Universal Install

- **Install globally across ALL installed AI coding platforms** (Antigravity, Claude Code, OpenAI Codex, Gemini CLI, Cursor, Windsurf, OpenCode, OpenClaw, Hermes, Devin, Kimi, Continue):
  ```bash
  node scripts/synapse-install.cjs --global
  ```
- **Install into a specific project workspace** (`.agents`, `.claude`, `.cursor`, `.windsurf`, `.github`, `.clinerules`, `.opencode`, `.roo`, `.kiro`, `.qoder`, `.trae`):
  ```bash
  node scripts/synapse-install.cjs --workspace /path/to/your/project
  ```
- **Add automatic Git incremental sync hooks** (`post-commit`, `post-merge`, `post-checkout`):
  ```bash
  node scripts/synapse-install.cjs --workspace /path/to/your/project --git-hooks
  ```

### Step 3: Connect the Native MCP Server (Stdio, Ultra-Lean Code Mode, or Streamable HTTP `/mcp`)
Print your exact machine-ready MCP config JSON:
```bash
node scripts/synapse-install.cjs --print-mcp-config
```
- **Standard Stdio (8 typed tools + `synapse_execute` Code Mode):**
  ```json
  {
    "mcpServers": {
      "synapse-graph": {
        "command": "node",
        "args": ["/absolute/path/to/synapse-graph/engine/mcp-server.cjs"]
      }
    }
  }
  ```
- **Ultra-Lean 2-Tool Code Mode (`<450` token schema footprint — `synapse_discover` + `synapse_execute`):**
  ```json
  {
    "mcpServers": {
      "synapse-graph": {
        "command": "node",
        "args": ["/absolute/path/to/synapse-graph/engine/mcp-server.cjs", "--codemode"]
      }
    }
  }
  ```
- **Stateless Streamable HTTP `/mcp` (2026 MCP standard with localhost DNS-rebinding guard + RFC 9457 `410 Gone` on retired `/sse`):**
  ```bash
  node engine/mcp-server.cjs --http --port 3141
  # Standard:  http://127.0.0.1:3141/mcp
  # Code Mode: http://127.0.0.1:3141/mcp?codemode=true
  ```
- **Run Official MCP Contract & Sandbox Security Evals:**
  ```bash
  node scripts/synapse-eval.cjs
  ```

### Platform-Specific Package Managers
- **Universal Skills CLI:** `npx skills add https://github.com/your-org/synapse-graph --global`
- **Claude Code Marketplace:** `/plugin marketplace add your-org/synapse-graph` → `/plugin install synapse-graph`
- **Gemini CLI Extension:** `gemini extensions install https://github.com/your-org/synapse-graph`

---

## 🛠️ Daily Usage & Live Examples

### 1. Index Any Repository (`$0` LLM, Sub-Second)
```bash
node engine/cli.cjs index --repo /path/to/repo
```
```text
✅ Indexed /path/to/repo in 42ms (sqlite-wal-fts5)
   Files: 64 (+64 ~0 =0 -0)
   Nodes: 418 | Edges: 1,192 | Communities: 7 | Flows: 19 | Hyperedges: 11
```

### 2. Instant Orient RepoMap (`< 1,800` Tokens)
```bash
node engine/cli.cjs orient --repo /path/to/repo --budget 1800 --focus src/auth/jwt.ts
```

### 3. Quad-Signal Hybrid Query
```bash
node engine/cli.cjs query "jwt token refresh race condition" --repo /path/to/repo --budget 2400
```

### 4. Tri-Layer Blast-Radius & PR Diff Review
```bash
# Before refactoring a specific symbol or file
node engine/cli.cjs impact verifySessionToken --repo /path/to/repo

# Full PR / working-tree diff review (includes Pure-Deletion breakage check!)
node engine/cli.cjs impact --git-diff --base HEAD --repo /path/to/repo
```

### 5. Trace Dependency Path (With Weakest Confidence Link)
```bash
node engine/cli.cjs trace handleLogin verifySessionToken --repo /path/to/repo
```

### 6. Persist Institutional Memory & Distill Logs
```bash
# Record a recurring pitfall or architectural decision (auto-supersedes same state_key)
node engine/cli.cjs remember \
  --kind pitfall \
  --key "pitfall:auth:jwt-clock-skew" \
  --area auth \
  --title "Allow 30s clock skew on JWT verification" \
  --content "Edge workers occasionally drift 8-15s behind auth issuer; always pass clockTolerance: 30 in verifySessionToken." \
  --repo /path/to/repo

# Auto-distill pitfalls from a raw terminal/test log
node engine/cli.cjs remember --distill-file ./ci-failure.log --area build --repo /path/to/repo
```

### 7. Architecture Health & Doc-Code Drift Audit
```bash
node engine/cli.cjs doctor --repo /path/to/repo
```

### 8. Export Obsidian Vault (`.canvas` + `.base`) & Offline HTML Dashboard
```bash
node engine/cli.cjs export --format all --repo /path/to/repo
```
Opens directly in:
- **Obsidian**: Open `.synapse/exports/obsidian-vault/` as a Vault → view `00-MOC-Index.md`, `ARCHITECTURE.canvas`, `Risk-Hotspots.base`, `Memory-and-Pitfalls.base`, and `Architecture-Modules.base`.
- **Any Browser (Offline)**: Double-click `.synapse/exports/synapse-dashboard.html`.

---

## 🤝 Contributing & License

Released under the [MIT License](LICENSE). Built to be 100% local-first, zero-telemetry, and dependency-free.
