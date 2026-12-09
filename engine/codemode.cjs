'use strict';

const vm = require('node:vm');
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

/**
 * Compact TypeScript-style SDK specification (~280 tokens total)
 * surfaced to AI agents by `synapse_discover` and `synapse_execute` in Code Mode.
 */
const CODEMODE_SDK_DOCS = `// SynapseGraph Code Mode SDK (sandboxed V8 VM, zero fs/net/process access)
// Write an async or sync JS body that calls \`synapse.*\` and \`return\` ONLY the concise final result.
declare const synapse: {
  orient(opts?: { budget?: number; focusFiles?: string[] }): OrientResult;
  query(q: string, opts?: { mode?: 'local'|'global'|'mix'|'memory'; budget?: number; focusFiles?: string[] }): QueryResult;
  impact(targets: string | string[], opts?: { gitDiff?: boolean; base?: string; maxDepth?: number }): ImpactResult;
  trace(from: string, to: string): TraceResult;
  doctor(): DoctorResult;
  memories(includeSuperseded?: boolean): { memories: MemoryEntry[] };
  // Write methods (require allow_write: true on synapse_execute):
  remember(entry: { kind?: 'pitfall'|'decision'|'lesson'|'invariant'|'preference'; state_key?: string; title: string; content: string; area?: string }): RememberResult;
  index(opts?: { full?: boolean }): IndexResult;
  exportVault(opts?: { format?: 'obsidian'|'html'|'json'|'all'; out?: string }): ExportResult;
};

// Example (single round-trip instead of 5 tool calls):
// const hot = synapse.doctor().untested_hotspots.slice(0, 3);
// return hot.map(h => ({ symbol: h.name, file: h.file_path, risk: h.risk_score, callers: synapse.impact(h.name).impacted.length }));`;

const OPERATION_CATALOG = [
  { name: 'orient', kind: 'read', signature: 'synapse.orient({ budget?, focusFiles? })', summary: 'Personalized PageRank AST-skeleton RepoMap, communities, risk hotspots & active pitfalls.' },
  { name: 'query', kind: 'read', signature: 'synapse.query(q, { mode?, budget?, focusFiles? })', summary: 'Zero-LLM routed Quad-Signal Hybrid Search (FTS5 BM25 + Trigram/IDF + PPR + Dual-Level RRF).' },
  { name: 'impact', kind: 'read', signature: 'synapse.impact(targets, { gitDiff?, base?, maxDepth? })', summary: 'Tri-Layer Blast-Radius + Execution Flows + Risk Score + Pure-Deletion + ADRs + Pitfalls + Uncertainty.' },
  { name: 'trace', kind: 'read', signature: 'synapse.trace(from, to)', summary: 'Highest-confidence shortest dependency path & weakest confidence link between two symbols/files.' },
  { name: 'doctor', kind: 'read', signature: 'synapse.doctor()', summary: 'Doc-Code Drift Radar, Tarjan SCC import cycles, untested hotspots, FactConflicts & orphans.' },
  { name: 'memories', kind: 'read', signature: 'synapse.memories(includeSuperseded?)', summary: 'List active (or all) episodic memories, pitfalls, decisions, and invariants.' },
  { name: 'remember', kind: 'write', signature: 'synapse.remember({ kind, state_key, title, content, area })', summary: 'Persist or supersede an episodic memory entry with automatic code linking & conflict detection.' },
  { name: 'index', kind: 'write', signature: 'synapse.index({ full? })', summary: 'Build or incrementally update .synapse/graph.db ($0 LLM, SHA-256 skip).' },
  { name: 'exportVault', kind: 'write', signature: 'synapse.exportVault({ format?, out? })', summary: 'Export Obsidian Vault (Canvas 1.0 + 3 .base files), Offline HTML Dashboard, or JSON.' }
];

/**
 * Search available SynapseGraph Code Mode SDK operations (~200-350 tokens).
 */
function discoverOperations(topic = '') {
  const q = String(topic || '').trim().toLowerCase();
  const matched = q
    ? OPERATION_CATALOG.filter((op) =>
        `${op.name} ${op.kind} ${op.signature} ${op.summary}`.toLowerCase().includes(q)
      )
    : OPERATION_CATALOG;

  return {
    mode: 'code-mode',
    sdk_reference: CODEMODE_SDK_DOCS,
    operations: matched.length > 0 ? matched : OPERATION_CATALOG,
    limits: {
      timeout_ms: 3000,
      max_sdk_calls: 25,
      max_output_bytes: 32768,
      write_requires_opt_in: true
    }
  };
}

/**
 * Execute a short agent-authored JavaScript snippet inside a hardened V8 `node:vm` sandbox:
 * - `codeGeneration: { strings: false, wasm: false }` blocks `eval` and `new Function` at V8 level.
 * - Primitive-only JSON membrane prevents host prototype-chain escapes (`constructor.constructor`).
 * - Strict CPU timeout (`timeoutMs`) terminates infinite loops (`while (true) {}`).
 * - Call budget (`maxCalls`) and output size cap (`maxBytes`) prevent context flooding.
 * - Read-only by default unless `allowWrite === true`.
 */
function executeCodeMode(repoRoot, code, options = {}) {
  const root = path.resolve(repoRoot);
  const timeoutMs = Math.min(8000, Math.max(200, Number(options.timeoutMs) || 3000));
  const maxCalls = Math.min(50, Math.max(1, Number(options.maxCalls) || 25));
  const maxBytes = Math.min(65536, Math.max(1024, Number(options.maxBytes) || 32768));
  const allowWrite = Boolean(options.allowWrite);

  if (!code || typeof code !== 'string' || !code.trim()) {
    throw new Error('Code Mode requires a non-empty JavaScript `code` string.');
  }
  if (code.length > 16000) {
    throw new Error('Code snippet exceeds 16KB safety limit.');
  }

  let sdkCalls = 0;
  const callLog = [];

  // Host bridge returning ONLY primitive JSON strings across the VM membrane!
  function hostBridge(op, argsJson) {
    sdkCalls++;
    if (sdkCalls > maxCalls) {
      throw new Error(`SDK call budget exceeded (max ${maxCalls} calls per execution).`);
    }
    let args = [];
    try {
      args = argsJson ? JSON.parse(String(argsJson)) : [];
    } catch {
      args = [];
    }
    const opName = String(op);
    callLog.push(opName);

    let res;
    switch (opName) {
      case 'orient': {
        const o = args[0] || {};
        res = runOrient(root, { budget: o.budget || 1800, focusFiles: o.focusFiles || [] });
        break;
      }
      case 'query': {
        const q = String(args[0] || '');
        const o = args[1] || {};
        res = runQuery(root, q, { mode: o.mode, budget: o.budget || 2400, focusFiles: o.focusFiles || [] });
        break;
      }
      case 'impact': {
        const targets = Array.isArray(args[0]) ? args[0] : (args[0] ? [args[0]] : []);
        const o = args[1] || {};
        res = runImpact(root, targets, { gitDiff: Boolean(o.gitDiff), base: o.base || 'HEAD', maxDepth: o.maxDepth || 3 });
        break;
      }
      case 'trace': {
        res = runTrace(root, String(args[0] || ''), String(args[1] || ''));
        break;
      }
      case 'doctor': {
        res = runDoctor(root);
        break;
      }
      case 'memories': {
        res = runRemember(root, { list: true, includeSuperseded: Boolean(args[0]) });
        break;
      }
      case 'remember': {
        if (!allowWrite) throw new Error('Write operation `synapse.remember` blocked (pass allow_write: true to enable).');
        res = runRemember(root, args[0] || {});
        break;
      }
      case 'index': {
        if (!allowWrite) throw new Error('Write operation `synapse.index` blocked (pass allow_write: true to enable).');
        const o = args[0] || {};
        res = runIndex(root, { full: Boolean(o.full) });
        break;
      }
      case 'exportVault': {
        if (!allowWrite) throw new Error('Write operation `synapse.exportVault` blocked (pass allow_write: true to enable).');
        const o = args[0] || {};
        res = runExport(root, { format: o.format || 'all', out: o.out });
        break;
      }
      default:
        throw new Error(`Unknown SynapseGraph SDK operation: ${opName}`);
    }
    return JSON.stringify(res);
  }

  // Null-prototype sandbox: no require, no process, no fs, no fetch, no Buffer, no Function/eval codegen
  const sandbox = Object.create(null);
  const logs = [];
  sandbox.__bridge = hostBridge;
  sandbox.__log = (msg) => {
    if (logs.length < 40) logs.push(String(msg).slice(0, 500));
  };

  const context = vm.createContext(sandbox, {
    name: 'synapse-codemode-sandbox',
    codeGeneration: {
      strings: false,
      wasm: false
    }
  });

  // Construct frozen guest-realm `synapse` SDK inside VM so ALL returned objects live purely in guest realm
  const wrappedScript = `
    'use strict';
    const console = Object.freeze({
      log: (...a) => __log(a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')),
      warn: (...a) => __log('[warn] ' + a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')),
      error: (...a) => __log('[error] ' + a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' '))
    });
    const __invoke = (op, ...args) => JSON.parse(__bridge(op, JSON.stringify(args)));
    const synapse = Object.freeze({
      orient: (opts) => __invoke('orient', opts || {}),
      query: (q, opts) => __invoke('query', q, opts || {}),
      impact: (targets, opts) => __invoke('impact', targets, opts || {}),
      trace: (from, to) => __invoke('trace', from, to),
      doctor: () => __invoke('doctor'),
      memories: (includeSuperseded) => __invoke('memories', Boolean(includeSuperseded)),
      remember: (entry) => __invoke('remember', entry || {}),
      index: (opts) => __invoke('index', opts || {}),
      exportVault: (opts) => __invoke('exportVault', opts || {})
    });
    const __result = (() => {
      ${code}
    })();
    JSON.stringify(__result === undefined ? null : __result);
  `;

  const t0 = Date.now();
  const script = new vm.Script(wrappedScript, { filename: 'synapse-codemode-exec.js' });
  const rawResultJson = script.runInContext(context, {
    timeout: timeoutMs,
    breakOnSigint: true
  });

  const elapsedMs = Date.now() - t0;
  let truncated = false;
  let parsedResult = null;
  if (typeof rawResultJson === 'string') {
    if (Buffer.byteLength(rawResultJson, 'utf8') > maxBytes) {
      truncated = true;
      parsedResult = {
        truncated: true,
        preview: rawResultJson.slice(0, maxBytes),
        hint: 'Result exceeded 32KB cap. Filter or project only needed fields inside your Code Mode script.'
      };
    } else {
      parsedResult = JSON.parse(rawResultJson);
    }
  }

  return {
    status: 'ok',
    elapsed_ms: elapsedMs,
    sdk_calls: sdkCalls,
    operations_invoked: callLog,
    logs,
    truncated,
    result: parsedResult
  };
}

module.exports = {
  CODEMODE_SDK_DOCS,
  OPERATION_CATALOG,
  discoverOperations,
  executeCodeMode
};
