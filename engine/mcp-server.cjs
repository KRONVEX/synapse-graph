#!/usr/bin/env node
'use strict';

const http = require('node:http');
const path = require('node:path');
const {
  runIndex,
  runOrient,
  runQuery,
  runImpact,
  runTrace,
  runRemember,
  runDoctor,
  runExport
} = require('./cli.cjs');
const { discoverOperations, executeCodeMode, CODEMODE_SDK_DOCS } = require('./codemode.cjs');

const SERVER_INFO = {
  name: 'synapse-graph',
  version: '1.1.0'
};

const PROTOCOL_VERSION = '2025-03-26';

const STANDARD_INSTRUCTIONS = `You are connected to SynapseGraph v1.1 — a zero-LLM, sub-100ms Unified Code + Knowledge + Episodic Memory Graph engine stored in a single local SQLite WAL + FTS5 database, enhanced with Cloudflare-style Code Mode sandbox execution.

AGENT QUICK-START PROTOCOL (FOLLOW THIS ORDER):
1. START WITH \`synapse_orient\` on any unfamiliar repo instead of reading dozens of files or blind grepping.
2. USE \`synapse_query\` for single symbol, architecture, ADR, or memory lookups.
3. USE \`synapse_execute\` (Code Mode) whenever you need to CHAIN multiple graph calls, filter/sort hotspots, or aggregate multi-symbol blast-radius in ONE single round-trip (saves 80-95% context tokens!).
4. ALWAYS CALL \`synapse_impact\` BEFORE editing shared code or reviewing a PR (surfaces callers, flows, Risk Score, pure-deletion breakages, linked ADRs #WHY, linked past Pitfalls, and Honest Uncertainty Marker).
5. CALL \`synapse_remember\` AFTER fixing a tricky bug or making an architectural decision so future sessions inherit that knowledge automatically.`;

const CODEMODE_INSTRUCTIONS = `You are connected to SynapseGraph v1.1 in ULTRA-LEAN CODE MODE (2 meta-tools only, <450 token tool footprint).
1. Call \`synapse_discover\` once if you need the typed \`synapse.*\` SDK signatures.
2. Call \`synapse_execute\` with a short JavaScript snippet that chains \`synapse.orient()\`, \`synapse.query()\`, \`synapse.impact()\`, \`synapse.trace()\`, \`synapse.doctor()\`, or \`synapse.memories()\` inside an isolated V8 sandbox and returns ONLY the exact concise result you need!`;

const STANDARD_TOOLS = [
  {
    name: 'synapse_orient',
    description: 'START HERE: Returns an ultra-compact Personalized PageRank AST-skeleton RepoMap, top architectural communities, risk hotspots, critical flows, and active pitfalls inside an exact token budget. Use before raw grep/glob.',
    annotations: { title: 'Orient on Codebase', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Absolute path to repository root (defaults to cwd).' },
        budget: { type: 'integer', description: 'Token budget for the RepoMap brief (default: 1800).', default: 1800 },
        focus_files: { type: 'array', items: { type: 'string' }, description: 'Relative paths of files currently being edited (50x PageRank boost).' }
      }
    }
  },
  {
    name: 'synapse_query',
    description: 'Zero-LLM routed Quad-Signal Hybrid Search (FTS5 BM25 + Character Trigram/IDF + PageRank + Dual-Level Local/Global RRF) across code symbols, ADRs, docs, and episodic memory within a strict token budget.',
    annotations: { title: 'Hybrid Graph Query', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Symbol name, concept, question, ADR topic, or pitfall query.' },
        repo: { type: 'string', description: 'Absolute path to repository root.' },
        mode: { type: 'string', enum: ['local', 'global', 'mix', 'memory'], description: 'Optional override for deterministic router.' },
        budget: { type: 'integer', description: 'Max token budget (default: 2400).', default: 2400 },
        focus_files: { type: 'array', items: { type: 'string' }, description: 'Active files for 50x PageRank personalization.' }
      }
    }
  },
  {
    name: 'synapse_impact',
    description: 'Tri-Layer Blast-Radius & PR Risk Analyzer. Returns weighted callers/dependents, affected execution flows, Risk Score (0-100), pure-deletion breakages, linked ADRs (#WHY), linked past Pitfalls, and Honest Uncertainty Marker. Call BEFORE refactoring or reviewing diffs.',
    annotations: { title: 'Tri-Layer Blast-Radius & PR Risk', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        targets: { type: 'array', items: { type: 'string' }, description: 'Symbol names, qualified names, or relative file paths to analyze.' },
        git_diff: { type: 'boolean', description: 'If true, analyzes current git diff hunks and detects pure-deletion breakages against base ref.', default: false },
        base: { type: 'string', description: 'Git base ref when git_diff is true (default: HEAD).', default: 'HEAD' },
        max_depth: { type: 'integer', description: 'Blast-radius hop depth (1-4, default: 3).', default: 3 },
        repo: { type: 'string', description: 'Absolute path to repository root.' }
      }
    }
  },
  {
    name: 'synapse_trace',
    description: 'Finds the highest-confidence shortest dependency path between any two symbols, files, or docs, reporting the weakest confidence link along the chain.',
    annotations: { title: 'Trace Dependency Path', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      required: ['from', 'to'],
      properties: {
        from: { type: 'string', description: 'Source symbol name or file path.' },
        to: { type: 'string', description: 'Target symbol name or file path.' },
        repo: { type: 'string', description: 'Absolute path to repository root.' }
      }
    }
  },
  {
    name: 'synapse_remember',
    description: 'Persist an architectural decision, pitfall, invariant, or lesson into the repo episodic memory graph with automatic state_key supersession, recurrence counting, code-symbol linking, and FactConflict detection.',
    annotations: { title: 'Persist Episodic Memory', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['pitfall', 'decision', 'lesson', 'invariant', 'preference'], default: 'lesson' },
        state_key: { type: 'string', description: 'Stable key for superseding outdated facts (e.g., pitfall:auth:jwt-clock-skew).' },
        title: { type: 'string', description: 'Short descriptive title.' },
        content: { type: 'string', description: 'Concrete explanation, root cause, invariant, or verified fix.' },
        area: { type: 'string', description: 'Domain/subsystem area (e.g., auth, database, build).' },
        linked_files: { type: 'array', items: { type: 'string' }, description: 'Optional relative file paths.' },
        linked_symbols: { type: 'array', items: { type: 'string' }, description: 'Optional symbol names.' },
        list: { type: 'boolean', description: 'If true, lists active episodic memories instead of writing.', default: false },
        repo: { type: 'string', description: 'Absolute path to repository root.' }
      }
    }
  },
  {
    name: 'synapse_doctor',
    description: 'Runs full Architecture Health Audit: Doc-Code Drift Radar, Tarjan SCC Import Cycles (load-time vs type-only), Untested High-Risk Hotspots, FactConflicts, Duplicate Concepts, and Isolated Dead Symbols.',
    annotations: { title: 'Architecture Health Audit', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Absolute path to repository root.' }
      }
    }
  },
  {
    name: 'synapse_index',
    description: 'Builds or incrementally updates the local .synapse/graph.db SQLite WAL + FTS5 index at $0 LLM cost using SHA-256 change detection.',
    annotations: { title: 'Index Repository Graph', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Absolute path to repository root.' },
        full: { type: 'boolean', description: 'Force complete rebuild instead of incremental SHA-256 sync.', default: false }
      }
    }
  },
  {
    name: 'synapse_export',
    description: 'Exports the unified graph to an Obsidian Vault (Markdown + JSON Canvas 1.0 + Obsidian Bases .base), a zero-CDN Offline Interactive HTML Dashboard, or JSON.',
    annotations: { title: 'Export Obsidian Vault & HTML', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['obsidian', 'html', 'json', 'all'], default: 'all' },
        out: { type: 'string', description: 'Optional custom output directory.' },
        repo: { type: 'string', description: 'Absolute path to repository root.' }
      }
    }
  },
  {
    name: 'synapse_execute',
    description: `CODE MODE POWER-TOOL: Execute a short JavaScript pipeline inside a hardened V8 sandbox (no fs/net/process/eval) with the typed \`synapse\` SDK to chain multiple graph queries, filter hotspots, or aggregate impacts in ONE round-trip. Call \`return <conciseData>;\`.\n\n${CODEMODE_SDK_DOCS}`,
    annotations: { title: 'Code Mode Sandbox Executor', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      required: ['code'],
      properties: {
        code: { type: 'string', description: 'JavaScript function body calling `synapse.*` and ending with `return ...;`' },
        repo: { type: 'string', description: 'Absolute path to repository root.' },
        allow_write: { type: 'boolean', description: 'Set true ONLY when invoking synapse.remember(), synapse.index(), or synapse.exportVault().', default: false },
        timeout_ms: { type: 'integer', description: 'Execution timeout in milliseconds (200-8000, default: 3000).', default: 3000 }
      }
    }
  }
];

const CODEMODE_ONLY_TOOLS = [
  {
    name: 'synapse_discover',
    description: 'Discover available SynapseGraph Code Mode SDK operations (`orient`, `query`, `impact`, `trace`, `doctor`, `memories`, `remember`, `index`, `exportVault`) and their TypeScript signatures in ~280 tokens.',
    annotations: { title: 'Discover Code Mode SDK', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'Optional filter keyword (e.g., impact, memory, export, doctor).' }
      }
    }
  },
  STANDARD_TOOLS.find((t) => t.name === 'synapse_execute')
];

const PROMPTS = [
  {
    name: 'onboard_repo',
    description: 'Rapidly orient on an unfamiliar codebase with <2,000 tokens using SynapseGraph.',
    arguments: [{ name: 'repo', description: 'Repository root path', required: false }]
  },
  {
    name: 'review_pr_impact',
    description: 'Review current git diff with Tri-Layer Blast-Radius, Pure-Deletion check, ADRs, and Pitfalls.',
    arguments: [{ name: 'base', description: 'Git base ref (default HEAD)', required: false }]
  },
  {
    name: 'debug_with_graph',
    description: 'Trace execution flow and check past pitfalls before diagnosing a bug.',
    arguments: [{ name: 'symptom', description: 'Bug symptom or failing symbol', required: true }]
  },
  {
    name: 'capture_lesson',
    description: 'Distill a resolved bug or architectural decision into persistent SynapseGraph memory.',
    arguments: [{ name: 'topic', description: 'Topic or subsystem area', required: true }]
  }
];

const RESOURCES = [
  { uri: 'synapse://orient', name: 'SynapseGraph Orient Brief', mimeType: 'application/json', description: 'Compact PageRank RepoMap, communities, hotspots & active pitfalls.' },
  { uri: 'synapse://hotspots', name: 'SynapseGraph Health & Hotspots', mimeType: 'application/json', description: 'Doc-Code Drift Radar, Import Cycles, Untested Hotspots & FactConflicts.' },
  { uri: 'synapse://memory', name: 'SynapseGraph Episodic Memory', mimeType: 'application/json', description: 'Active pitfalls, architectural decisions, and invariants.' },
  { uri: 'synapse://sdk', name: 'SynapseGraph Code Mode SDK', mimeType: 'text/plain', description: 'Compact TypeScript declaration for synapse_execute sandbox pipelines.' }
];

function getDefaultRepo(args) {
  return path.resolve((args && args.repo) || process.env.SYNAPSE_REPO || process.cwd());
}

function executeTool(name, args = {}) {
  const repo = getDefaultRepo(args);
  switch (name) {
    case 'synapse_discover':
      return discoverOperations(args.topic || '');
    case 'synapse_execute':
      return executeCodeMode(repo, args.code, {
        allowWrite: Boolean(args.allow_write),
        timeoutMs: args.timeout_ms || 3000
      });
    case 'synapse_orient':
      return runOrient(repo, { budget: args.budget || 1800, focusFiles: args.focus_files || [] });
    case 'synapse_query':
      if (!args.query || !String(args.query).trim()) {
        throw new Error('Missing required parameter `query`. Example: { "query": "verifySessionToken" }');
      }
      return runQuery(repo, args.query, {
        mode: args.mode,
        budget: args.budget || 2400,
        focusFiles: args.focus_files || []
      });
    case 'synapse_impact':
      if (!args.git_diff && (!args.targets || args.targets.length === 0)) {
        throw new Error('Provide either `targets: ["symbol_or_file"]` or `git_diff: true`.');
      }
      return runImpact(repo, args.targets || [], {
        gitDiff: Boolean(args.git_diff),
        base: args.base || 'HEAD',
        maxDepth: args.max_depth || 3
      });
    case 'synapse_trace':
      if (!args.from || !args.to) {
        throw new Error('Missing required parameters `from` and `to`. Example: { "from": "handleLogin", "to": "verifyToken" }');
      }
      return runTrace(repo, args.from, args.to);
    case 'synapse_remember':
      return runRemember(repo, {
        list: Boolean(args.list),
        kind: args.kind || 'lesson',
        state_key: args.state_key,
        title: args.title,
        content: args.content,
        area: args.area || 'general',
        linked_files: args.linked_files || [],
        linked_symbols: args.linked_symbols || []
      });
    case 'synapse_doctor':
      return runDoctor(repo);
    case 'synapse_index':
      return runIndex(repo, { full: Boolean(args.full) });
    case 'synapse_export':
      return runExport(repo, { format: args.format || 'all', out: args.out });
    default:
      throw new Error(`Unknown tool "${name}". Call tools/list or synapse_discover to see valid tools.`);
  }
}

/**
 * Stateless request-scoped JSON-RPC 2.0 dispatcher (shared by Stdio & Streamable HTTP `/mcp`).
 * Follows Cloudflare MCP v2 best practices:
 * - Fresh request-scoped dispatch (no cross-request session leakage)
 * - Tool validation/execution errors return structured `{ content, isError: true }` so models self-correct!
 */
function dispatchRpc(msg, options = {}) {
  const codeModeOnly = Boolean(options.codeModeOnly);
  const { id, method, params } = msg || {};

  // JSON-RPC notifications (no id) -> no response body required
  if (id === undefined || id === null) return null;

  try {
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: (params && params.protocolVersion) || PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            prompts: { listChanged: false },
            resources: { subscribe: false, listChanged: false }
          },
          serverInfo: SERVER_INFO,
          instructions: codeModeOnly ? CODEMODE_INSTRUCTIONS : STANDARD_INSTRUCTIONS
        }
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: codeModeOnly ? CODEMODE_ONLY_TOOLS : STANDARD_TOOLS }
      };
    }

    if (method === 'tools/call') {
      const toolName = params && params.name;
      const toolArgs = (params && params.arguments) || {};
      try {
        const data = executeTool(toolName, toolArgs);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
            isError: false
          }
        };
      } catch (toolErr) {
        // Cloudflare MCP best practice: return actionable self-correcting isError: true block
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{
              type: 'text',
              text: JSON.stringify({
                error: toolErr.message || String(toolErr),
                tool: toolName,
                hint: 'Fix the input arguments or call synapse_discover / tools/list for valid parameters.'
              }, null, 2)
            }],
            isError: true
          }
        };
      }
    }

    if (method === 'prompts/list') {
      return { jsonrpc: '2.0', id, result: { prompts: PROMPTS } };
    }

    if (method === 'prompts/get') {
      const pName = params && params.name;
      const pArgs = (params && params.arguments) || {};
      const textMap = {
        onboard_repo: `Call \`synapse_orient\` on ${pArgs.repo || 'the current repository'} first, then inspect top communities and active pitfalls before reading individual source files.`,
        review_pr_impact: `Call \`synapse_impact\` with \`git_diff: true, base: "${pArgs.base || 'HEAD'}"\` to inspect weighted blast-radius, pure-deletion breakages, affected flows, linked ADRs, and past pitfalls.`,
        debug_with_graph: `1) Call \`synapse_query\` for "${pArgs.symptom || ''}". 2) Call \`synapse_impact\` on the candidate symbol to check pitfalls & flows. 3) After verifying the root cause, call \`synapse_remember\` to record the pitfall.`,
        capture_lesson: `Call \`synapse_remember\` with a stable \`state_key\` (e.g., \`pitfall:${pArgs.topic || 'general'}:...\`) summarizing the root cause and verified fix.`
      };
      return {
        jsonrpc: '2.0',
        id,
        result: {
          description: `SynapseGraph workflow prompt: ${pName}`,
          messages: [{ role: 'user', content: { type: 'text', text: textMap[pName] || textMap.onboard_repo } }]
        }
      };
    }

    if (method === 'resources/list') {
      return { jsonrpc: '2.0', id, result: { resources: RESOURCES } };
    }

    if (method === 'resources/read') {
      const uri = params && params.uri;
      const repo = getDefaultRepo({});
      let text;
      let mimeType = 'application/json';
      if (uri === 'synapse://orient') text = JSON.stringify(runOrient(repo, { budget: 1800 }), null, 2);
      else if (uri === 'synapse://hotspots') text = JSON.stringify(runDoctor(repo), null, 2);
      else if (uri === 'synapse://memory') text = JSON.stringify(runRemember(repo, { list: true }), null, 2);
      else if (uri === 'synapse://sdk') { text = CODEMODE_SDK_DOCS; mimeType = 'text/plain'; }
      else throw new Error(`Unknown resource URI: ${uri}`);

      return {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [{ uri, mimeType, text }]
        }
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: err.message || String(err) }
    };
  }
}

/* ---------------- Transport 1: Stdio (NDJSON & Content-Length) ---------------- */

function startStdioServer(options = {}) {
  let useContentLengthFraming = false;
  let buffer = Buffer.alloc(0);

  function sendMessage(obj) {
    if (!obj) return;
    const json = JSON.stringify(obj);
    if (useContentLengthFraming) {
      const byteLen = Buffer.byteLength(json, 'utf8');
      process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  }

  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length > 0) {
      const str = buffer.toString('utf8');
      if (str.startsWith('Content-Length:')) {
        useContentLengthFraming = true;
        const headerEnd = buffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) break;
        const header = buffer.slice(0, headerEnd).toString('utf8');
        const m = header.match(/Content-Length:\s*(\d+)/i);
        if (!m) {
          buffer = buffer.slice(headerEnd + 4);
          continue;
        }
        const len = Number(m[1]);
        const totalNeeded = headerEnd + 4 + len;
        if (buffer.length < totalNeeded) break;
        const body = buffer.slice(headerEnd + 4, totalNeeded).toString('utf8');
        buffer = buffer.slice(totalNeeded);
        try {
          sendMessage(dispatchRpc(JSON.parse(body), options));
        } catch {
          // ignore malformed frame
        }
      } else {
        const nl = buffer.indexOf('\n');
        if (nl === -1) break;
        const line = buffer.slice(0, nl).toString('utf8').trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          sendMessage(dispatchRpc(JSON.parse(line), options));
        } catch {
          // ignore malformed line
        }
      }
    }
  });
}

/* ---------------- Transport 2: Stateless Streamable HTTP `/mcp` (Cloudflare 2026 Pattern) ---------------- */

const LOCALHOST_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function isAllowedHost(hostHeader) {
  if (!hostHeader) return true;
  const hostOnly = String(hostHeader).replace(/:\d+$/, '').toLowerCase();
  return LOCALHOST_HOSTS.has(hostOnly);
}

function isAllowedOrigin(originHeader) {
  if (!originHeader) return true; // non-browser CLI/MCP clients omit Origin
  try {
    const u = new URL(originHeader);
    return LOCALHOST_HOSTS.has(u.hostname.toLowerCase()) || u.hostname.toLowerCase() === 'playground.ai.cloudflare.com';
  } catch {
    return false;
  }
}

function createHttpMcpServer(options = {}) {
  const defaultCodeMode = Boolean(options.codeModeOnly);

  return http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

    // 1. Localhost DNS-rebinding & Origin guard (Cloudflare mcp-app.ts security policy)
    if (!isAllowedHost(req.headers.host)) {
      res.writeHead(403, { 'Content-Type': 'application/problem+json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        type: 'https://datatracker.ietf.org/doc/html/rfc9457',
        title: 'Forbidden Host header',
        status: 403,
        detail: 'Local SynapseGraph MCP HTTP server only accepts localhost / 127.0.0.1 Host headers (DNS-rebinding protection).'
      }));
      return;
    }

    if (!isAllowedOrigin(req.headers.origin)) {
      res.writeHead(403, { 'Content-Type': 'application/problem+json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        type: 'https://datatracker.ietf.org/doc/html/rfc9457',
        title: 'Forbidden Origin header',
        status: 403,
        detail: `Origin "${req.headers.origin}" is not allowed on local SynapseGraph MCP server.`
      }));
      return;
    }

    // 2. Retired `/sse` route -> RFC 9457 410 Gone pointing to `/mcp` (Cloudflare transport-migration.ts)
    if (reqUrl.pathname === '/sse') {
      const replacement = new URL('/mcp', reqUrl).href;
      res.writeHead(410, {
        'Content-Type': 'application/problem+json',
        'Cache-Control': 'no-store',
        Link: `<${replacement}>; rel="alternate"`
      });
      res.end(JSON.stringify({
        type: 'https://modelcontextprotocol.io/specification/2025-03-26/basic/transports',
        title: 'This MCP URL has moved to /mcp',
        status: 410,
        detail: `The /sse URL is retired. Update your MCP client configuration to Stateless Streamable HTTP at ${replacement}.`,
        url: replacement
      }));
      return;
    }

    // 3. Health & discovery endpoint
    if (reqUrl.pathname === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ status: 'ok', server: SERVER_INFO, transport: 'streamable-http', endpoint: '/mcp' }));
      return;
    }

    // 4. Stateless Streamable HTTP `/mcp`
    if (reqUrl.pathname === '/mcp') {
      // Allow per-request `?codemode=true` or `?codemode=false` toggle just like Cloudflare MCP!
      const cmParam = reqUrl.searchParams.get('codemode');
      const codeModeOnly = cmParam === 'true' ? true : cmParam === 'false' ? false : defaultCodeMode;

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': req.headers.origin || '*',
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id'
        });
        res.end();
        return;
      }

      if (req.method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'application/problem+json', Allow: 'POST, OPTIONS' });
        res.end(JSON.stringify({
          title: 'Method Not Allowed',
          status: 405,
          detail: 'Stateless Streamable HTTP MCP endpoint accepts POST JSON-RPC 2.0 requests at /mcp.'
        }));
        return;
      }

      const chunks = [];
      let totalBytes = 0;
      const MAX_BODY = 1024 * 1024;
      req.on('data', (c) => {
        totalBytes += c.length;
        if (totalBytes <= MAX_BODY) chunks.push(c);
      });
      req.on('end', () => {
        if (totalBytes > MAX_BODY) {
          res.writeHead(413, { 'Content-Type': 'application/problem+json' });
          res.end(JSON.stringify({ title: 'Payload Too Large', status: 413 }));
          return;
        }
        const raw = Buffer.concat(chunks).toString('utf8');
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: invalid JSON' } }));
          return;
        }

        const headers = {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store'
        };
        if (req.headers.origin) headers['Access-Control-Allow-Origin'] = req.headers.origin;

        if (Array.isArray(parsed)) {
          const replies = parsed.map((m) => dispatchRpc(m, { codeModeOnly })).filter(Boolean);
          if (replies.length === 0) {
            res.writeHead(202, headers);
            res.end();
          } else {
            res.writeHead(200, headers);
            res.end(JSON.stringify(replies));
          }
        } else {
          const reply = dispatchRpc(parsed, { codeModeOnly });
          if (!reply) {
            res.writeHead(202, headers);
            res.end();
          } else {
            res.writeHead(200, headers);
            res.end(JSON.stringify(reply));
          }
        }
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/problem+json' });
    res.end(JSON.stringify({
      title: 'Not Found',
      status: 404,
      detail: 'Use POST /mcp for Stateless Streamable HTTP MCP requests or GET /health for server status.'
    }));
  });
}

function parseServerFlags(argv) {
  const opts = { http: false, port: 3141, host: '127.0.0.1', codeModeOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--http') opts.http = true;
    else if (a === '--codemode' || a === '--code-mode') opts.codeModeOnly = true;
    else if (a === '--port' && argv[i + 1]) opts.port = Number(argv[++i]) || 3141;
    else if (a === '--host' && argv[i + 1]) opts.host = argv[++i];
    else if (a === '--repo' && argv[i + 1]) process.env.SYNAPSE_REPO = argv[++i];
  }
  return opts;
}

if (require.main === module) {
  const opts = parseServerFlags(process.argv.slice(2));
  if (opts.http) {
    const srv = createHttpMcpServer(opts);
    srv.listen(opts.port, opts.host, () => {
      process.stderr.write(`SynapseGraph MCP Stateless Streamable HTTP listening on http://${opts.host}:${opts.port}/mcp (codemode=${opts.codeModeOnly})\n`);
    });
  } else {
    startStdioServer(opts);
  }
}

module.exports = {
  SERVER_INFO,
  STANDARD_TOOLS,
  CODEMODE_ONLY_TOOLS,
  PROMPTS,
  RESOURCES,
  executeTool,
  dispatchRpc,
  createHttpMcpServer
};
