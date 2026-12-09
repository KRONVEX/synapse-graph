# Reference 05: MCP Server (Code Mode + Streamable HTTP), Universal Installer & CI

## 1. Zero-Dependency Native MCP Server (`engine/mcp-server.cjs` v1.1.0)
Implements **Model Context Protocol (JSON-RPC 2.0)** with zero npm dependencies and Cloudflare 2026 MCP best practices:
- **Dual Transport:**
  - **Stdio (default):** Auto-detects both newline-delimited JSON and `Content-Length` framing.
  - **Stateless Streamable HTTP (`--http --port 3141`):** Serves `/mcp` (POST JSON-RPC 2.0), `/health`, enforces **localhost Host/Origin DNS-rebinding guards**, and answers retired `/sse` requests with **RFC 9457 `410 Gone` (`application/problem+json`)** naming `/mcp`.
- **Dual Tool Surface (`--codemode` / `?codemode=true`):**
  - **Standard Mode (default):** 8 focused tools + `synapse_execute` (Code Mode sandbox pipeline tool), full MCP annotations (`title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), and self-correcting `{ isError: true }` error payloads.
  - **Ultra-Lean Code Mode (`--codemode` or `/mcp?codemode=true`):** Exposes **2 meta-tools only (`synapse_discover` + `synapse_execute`)** at `<450` tokens total schema footprint!
- **Hardened V8 `node:vm` Sandbox (`engine/codemode.cjs`):**
  - `codeGeneration: { strings: false, wasm: false }` blocks `eval` and `new Function`.
  - Primitive-only JSON membrane eliminates host prototype-chain escapes (`constructor.constructor`).
  - Strict 3s CPU timeout, 25 SDK call cap, 32KB output cap, and read-only by default (`allow_write: true` required for mutations).
- **Official Registry Metadata:** Ships `server.json` conforming to `server.schema.json`.
- **Contract & Security Evals:** Run `node scripts/synapse-eval.cjs` to verify MCP schemas, sandbox escape defenses, timeout enforcement, HTTP `/mcp`, DNS-rebinding blocking, and `/sse` `410 Gone`.

### Quick MCP Registration Snippets
**Standard Stdio:**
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
**Ultra-Lean 2-Tool Code Mode (Stdio):**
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
**Stateless Streamable HTTP (`/mcp`):**
```bash
node engine/mcp-server.cjs --http --port 3141
# Standard URL:  http://127.0.0.1:3141/mcp
# Code Mode URL: http://127.0.0.1:3141/mcp?codemode=true
```

## 2. Universal One-Command Installation (18+ Vibe Coding Platforms)
- **Workspace Install:** `node scripts/synapse-install.cjs --workspace .`
  Installs into `.agents/skills`, `.claude/skills`, `.opencode/skills`, `.github/skills`, `.cursor/rules`, `.windsurf/rules`, `.clinerules`, `.roo/rules`, `.kiro/steering`, `.qoder/rules`, `.trae/rules`.
- **Global Install:** `node scripts/synapse-install.cjs --global`
  Installs globally for Antigravity (`~/.gemini/config/skills/synapse-graph`), Gemini CLI, Claude Code, Codex, OpenCode, OpenClaw, Hermes, Devin, Kimi, Cursor, Windsurf, and Continue.
- **Automatic Git Sync Hooks:** Add `--git-hooks` to install `post-commit`, `post-merge`, and `post-checkout` incremental sync hooks.

## 3. GitHub Actions PR Risk Gate
```yaml
- name: SynapseGraph PR Impact & Drift Gate
  run: |
    node synapse-graph/engine/cli.cjs index --repo .
    node synapse-graph/engine/cli.cjs impact --git-diff --base origin/main --repo . --json > impact.json
    node synapse-graph/engine/cli.cjs doctor --repo . --json > doctor.json
```
