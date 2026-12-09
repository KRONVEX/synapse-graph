#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { SynapseDB, sha256 } = require('./db.cjs');
const { discoverFiles, parseFile, resolveAllEdges } = require('./parser.cjs');
const {
  computePersonalizedPageRank,
  detectCommunities,
  detectExecutionFlows,
  synthesizeHyperedges,
  computeNodeRiskScores,
  analyzeImpact,
  analyzeGitDiffImpact,
  traceShortestPath
} = require('./graph-algo.cjs');
const { hybridQuery, buildOrientMap } = require('./search.cjs');
const { rememberEntry, distillCodingTrace, runDoctor } = require('./memory.cjs');

function getGitHead(repoRoot) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Full or Incremental Indexing Pipeline ($0 LLM cost, SHA-256 skip, single SQLite WAL DB).
 */
function runIndex(repoRoot, options = {}) {
  const t0 = Date.now();
  const root = path.resolve(repoRoot);
  const db = new SynapseDB(root, options);
  const forceFull = Boolean(options.full);

  const discovered = discoverFiles(root, options);
  const discoveredMap = new Map(discovered.map((f) => [f.rel_path, f]));
  const existingFiles = db.getAllFiles();
  const existingMap = new Map(existingFiles.map((f) => [f.rel_path, f]));

  let added = 0;
  let updated = 0;
  let skipped = 0;
  let removed = 0;

  // 1. Purge deleted files cleanly via write-ahead anchors
  for (const old of existingFiles) {
    if (!discoveredMap.has(old.rel_path)) {
      db.purgeFile(old.rel_path);
      removed++;
    }
  }

  // 2. Parse new or hash-changed files
  const now = new Date().toISOString();
  for (const f of discovered) {
    let content;
    try {
      content = fs.readFileSync(f.abs_path, 'utf8');
    } catch {
      continue;
    }
    const hash = sha256(content);
    const prev = existingMap.get(f.rel_path);
    if (!forceFull && prev && prev.file_hash === hash) {
      skipped++;
      continue;
    }

    const lineCount = content.split(/\r?\n/).length;
    const fileRec = {
      ...f,
      file_hash: hash,
      line_count: lineCount,
      indexed_at: now
    };
    const { nodes, edges, chunks } = parseFile(fileRec, content);
    db.writeFileExtraction(fileRec, nodes, edges, chunks);
    if (prev) updated++;
    else added++;
  }

  // 3. Post-process graph if anything changed or forced
  const dirty = forceFull || added > 0 || updated > 0 || removed > 0 || db.getAllCommunities().length === 0;
  if (dirty) {
    const allNodes = db.getAllNodes();
    const allEdges = db.getAllEdges();

    // Cross-file edge resolution (imports, calls, inheritance, tests, docs, wikilinks)
    const resolvedEdges = resolveAllEdges(allNodes, allEdges);
    db.replaceResolvedEdges(resolvedEdges);

    // Personalized PageRank
    const prMap = computePersonalizedPageRank(allNodes, resolvedEdges);

    // Communities (Leiden/Louvain modularity)
    const { nodeCommunity, communities } = detectCommunities(allNodes, resolvedEdges, prMap);
    db.replaceCommunities(communities);

    // Execution Flows
    const flows = detectExecutionFlows(allNodes, resolvedEdges);
    db.replaceFlows(flows);

    // Hyperedges
    const hyperedges = synthesizeHyperedges(allNodes, resolvedEdges, flows, communities);
    db.replaceHyperedges(hyperedges);

    // Risk Scores
    const riskMap = computeNodeRiskScores(allNodes, resolvedEdges, prMap, flows);

    // Update node metrics atomically
    const metricUpdates = allNodes.map((n) => ({
      id: n.id,
      pagerank: prMap.get(n.id) || 0,
      community_id: nodeCommunity.get(n.id) ?? -1,
      risk_score: riskMap.get(n.id) || 0
    }));
    db.updateNodeMetrics(metricUpdates);
  }

  db.setMeta('last_indexed_at', now);
  const gitHead = getGitHead(root);
  if (gitHead) db.setMeta('last_git_head', gitHead);
  db.flush();

  const stats = db.getStats();
  db.close();

  return {
    status: 'ok',
    elapsed_ms: Date.now() - t0,
    changes: { added, updated, skipped, removed },
    stats
  };
}

function ensureIndexed(repoRoot, options = {}) {
  const root = path.resolve(repoRoot);
  const db = new SynapseDB(root, options);
  const stats = db.getStats();
  db.close();
  if (stats.files === 0) {
    runIndex(root, options);
  }
}

function runOrient(repoRoot, options = {}) {
  const root = path.resolve(repoRoot);
  ensureIndexed(root, options);
  const db = new SynapseDB(root, options);
  const res = buildOrientMap(db, root, options);
  db.close();
  return res;
}

function runQuery(repoRoot, queryStr, options = {}) {
  const root = path.resolve(repoRoot);
  ensureIndexed(root, options);
  const db = new SynapseDB(root, options);
  const res = hybridQuery(db, queryStr, options);
  db.close();
  return res;
}

function runImpact(repoRoot, targets, options = {}) {
  const root = path.resolve(repoRoot);
  ensureIndexed(root, options);
  const db = new SynapseDB(root, options);
  const res = options.gitDiff
    ? analyzeGitDiffImpact(db, root, options.base || 'HEAD')
    : analyzeImpact(db, targets, options);
  db.close();
  return res;
}

function runTrace(repoRoot, fromSym, toSym, options = {}) {
  const root = path.resolve(repoRoot);
  ensureIndexed(root, options);
  const db = new SynapseDB(root, options);
  const res = traceShortestPath(db, fromSym, toSym);
  db.close();
  return res;
}

function runRemember(repoRoot, payload, options = {}) {
  const root = path.resolve(repoRoot);
  ensureIndexed(root, options);
  const db = new SynapseDB(root, options);
  let res;
  if (payload.list) {
    res = { memories: db.getAllMemories(Boolean(payload.includeSuperseded)) };
  } else if (payload.distillText) {
    res = distillCodingTrace(db, payload.distillText, payload.area || 'workflow');
  } else {
    res = rememberEntry(db, payload);
  }
  db.flush();
  db.close();
  return res;
}

function runDoctorCmd(repoRoot, options = {}) {
  const root = path.resolve(repoRoot);
  ensureIndexed(root, options);
  const db = new SynapseDB(root, options);
  const res = runDoctor(db, root);
  db.flush();
  db.close();
  return res;
}

function runExport(repoRoot, options = {}) {
  const root = path.resolve(repoRoot);
  ensureIndexed(root, options);
  const db = new SynapseDB(root, options);
  const fmt = (options.format || 'all').toLowerCase();
  const outDir = path.resolve(options.out || path.join(root, '.synapse', 'exports'));
  fs.mkdirSync(outDir, { recursive: true });
  const outputs = {};

  if (fmt === 'obsidian' || fmt === 'all') {
    const { exportObsidianVault } = require('./exporter-obsidian.cjs');
    outputs.obsidian = exportObsidianVault(db, root, path.join(outDir, 'obsidian-vault'));
  }
  if (fmt === 'html' || fmt === 'all') {
    const { exportInteractiveHtml } = require('./exporter-html.cjs');
    outputs.html = exportInteractiveHtml(db, root, path.join(outDir, 'synapse-dashboard.html'));
  }
  if (fmt === 'json' || fmt === 'all') {
    const jsonPath = path.join(outDir, 'synapse-graph.json');
    const payload = {
      generated_at: new Date().toISOString(),
      stats: db.getStats(),
      communities: db.getAllCommunities(),
      flows: db.getAllFlows(),
      hyperedges: db.getAllHyperedges(),
      nodes: db.getAllNodes(),
      edges: db.getAllEdges(),
      memories: db.getAllMemories(true),
      conflicts: db.getAllConflicts()
    };
    fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2), 'utf8');
    outputs.json = { path: jsonPath, bytes: fs.statSync(jsonPath).size };
  }

  db.close();
  return { status: 'ok', format: fmt, out_dir: outDir, outputs };
}

/* ---------------- CLI Argument Parsing & Pretty Output ---------------- */

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq !== -1) {
        args[tok.slice(2, eq)] = tok.slice(eq + 1);
      } else {
        const key = tok.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          args[key] = next;
          i++;
        } else {
          args[key] = true;
        }
      }
    } else {
      args._.push(tok);
    }
  }
  return args;
}

function printHelp() {
  console.log(`SynapseGraph CLI — Unified Code, Knowledge & Episodic Memory Graph Engine ($0 LLM, Zero Deps)

Usage:
  node engine/cli.cjs <command> [arguments] [options]

Commands (8 Orthogonal Tools):
  index       Build or incrementally update the SQLite WAL + FTS5 graph (--full, --repo <dir>)
  orient      Ultra-compact PageRank RepoMap + communities + hotspots + active pitfalls (--budget 1800, --focus a.js,b.js)
  query       Zero-LLM routed Dual-Level Quad-Signal hybrid search (<query>, --budget 2400, --mode local|global|mix|memory)
  impact      Tri-Layer Blast-Radius + Risk Score + ADRs + Pitfalls (<symbol|file> OR --git-diff [--base HEAD])
  trace       Weakest-link shortest dependency path between two symbols/files (<from> <to>)
  remember    Store/supersede a pitfall, ADR decision, invariant, or distill a coding log (--kind, --key, --title, --content, --list, --distill-file)
  doctor      Audit Doc-Code Drift, Import Cycles (Tarjan SCC), Untested Hotspots, FactConflicts & Orphans
  export      Generate Obsidian Vault (Markdown + JSON Canvas 1.0 + .base) & Offline HTML Dashboard (--format obsidian|html|json|all, --out <dir>)

Global Flags:
  --repo <path>   Target repository root (defaults to current working directory)
  --json          Output strict machine-readable JSON (ideal for AI agents & CI)
  --help          Show this help
`);
}

function formatOrientMarkdown(res) {
  const lines = [];
  const s = res.stats;
  lines.push(`# SynapseGraph Orient Brief (${s.backend})`);
  lines.push(`Files: **${s.files}** | Nodes: **${s.nodes}** | Edges: **${s.edges}** | Communities: **${s.communities}** | Flows: **${s.flows}** | Active Memories: **${s.active_memories}** | Open Conflicts: **${res.open_conflicts}**\n`);

  if (res.top_communities.length > 0) {
    lines.push('## Top Architectural Communities');
    for (const c of res.top_communities) {
      lines.push(`- **C${c.id} ${c.name}** — ${c.files} files, ${c.nodes} nodes, cohesion ${Math.round(c.cohesion * 100)}% (hubs: ${c.hubs.join(', ') || 'none'})`);
    }
    lines.push('');
  }
  if (res.risk_hotspots.length > 0) {
    lines.push('## Risk Hotspots');
    for (const h of res.risk_hotspots) {
      lines.push(`- **${h.name}** (${h.kind}) \`${h.file_path}:${h.line}\` — Risk **${h.risk_score}/100**, PageRank ${h.pagerank}`);
    }
    lines.push('');
  }
  if (res.active_pitfalls.length > 0) {
    lines.push('## Active Pitfalls & Invariants (Read Before Editing!)');
    for (const p of res.active_pitfalls) {
      lines.push(`- \`[${p.state_key}]\` ${p.title} *(seen ${p.seen_count}x)*`);
    }
    lines.push('');
  }
  if (res.repo_map_skeleton) {
    lines.push(`## PageRank Skeleton RepoMap (~${res.token_budget.skeleton_tokens}/${res.token_budget.requested} tokens)`);
    lines.push('```text');
    lines.push(res.repo_map_skeleton);
    lines.push('```');
  }
  lines.push('\n### Suggested Next Actions');
  for (const a of res.next_actions) lines.push(`- ${a}`);
  return lines.join('\n');
}

function formatQueryMarkdown(res) {
  const lines = [];
  lines.push(`# SynapseGraph Query: "${res.query}"`);
  lines.push(`Router: **${res.router.route}** (mode: \`${res.router.active_mode}\` — ${res.router.reason}) | Tokens: ~${res.token_budget.estimated_used}/${res.token_budget.requested}\n`);

  if (res.symbols.length > 0) {
    lines.push('## Ranked Symbols');
    for (const s of res.symbols) {
      lines.push(`- **${s.name}** (${s.kind}) \`${s.file_path}:${s.line_start}-${s.line_end}\` [PR:${s.pagerank} | Risk:${s.risk_score}]`);
      if (s.signature) lines.push(`  - Signature: \`${s.signature}\``);
      if (s.rationale) lines.push(`  - Rationale: ${s.rationale}`);
    }
    lines.push('');
  }
  if (res.relations.length > 0) {
    lines.push('## Local 1-Hop Relations');
    for (const r of res.relations.slice(0, 15)) {
      lines.push(`- \`${r.source}\` —[**${r.kind}** (${r.confidence_tier})]→ \`${r.target}\``);
    }
    lines.push('');
  }
  if (res.memories.length > 0) {
    lines.push('## Relevant Episodic Memory & Pitfalls');
    for (const m of res.memories) {
      lines.push(`- \`[${m.state_key}]\` **${m.title}** *(seen ${m.seen_count}x)*: ${m.content}`);
    }
    lines.push('');
  }
  if (res.docs.length > 0) {
    lines.push('## Relevant Documentation & ADRs');
    for (const d of res.docs) {
      lines.push(`- **${d.file_path}:${d.line_start}** (${d.breadcrumbs}): ${d.excerpt.replace(/\s+/g, ' ').slice(0, 220)}...`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function formatImpactMarkdown(res) {
  const lines = [];
  lines.push(`# SynapseGraph Tri-Layer Impact Report — Risk: **${res.risk_score}/100 (${res.risk_level || 'LOW'})**`);
  if (res.uncertainty) lines.push(`> ⚠️ ${res.uncertainty}\n`);
  if (res.pure_deletion_breakages && res.pure_deletion_breakages.length > 0) {
    lines.push('## 🚨 Pure-Deletion Breakages Detected!');
    for (const b of res.pure_deletion_breakages) {
      lines.push(`- Deleted \`${b.deleted_symbol}\` still called by: ${b.broken_callers.join(', ')}`);
    }
    lines.push('');
  }
  lines.push(`## Impacted Callers & Dependents (${(res.impacted || []).length})`);
  for (const imp of (res.impacted || []).slice(0, 25)) {
    lines.push(`- [depth ${imp.depth} | score ${imp.impact_score}] **${imp.name}** \`${imp.file_path}:${imp.line_start}\` via ${imp.via}`);
  }
  if ((res.flows || []).length > 0) {
    lines.push('\n## Affected Execution Flows');
    for (const f of res.flows) {
      lines.push(`- **${f.entry_name}** (\`${f.file_path}\`) — criticality ${f.criticality}/100, security: ${f.security_sensitive}, tested: ${f.has_tests}`);
    }
  }
  if ((res.linked_rationale || []).length > 0) {
    lines.push('\n## Linked ADRs & Rationale (#WHY)');
    for (const r of res.linked_rationale) {
      lines.push(`- [${r.kind}] **${r.name}** (\`${r.file_path}:${r.line_start}\`): ${r.rationale}`);
    }
  }
  if ((res.linked_memories || []).length > 0) {
    lines.push('\n## ⚠️ Linked Past Pitfalls & Lessons');
    for (const m of res.linked_memories) {
      lines.push(`- \`[${m.state_key}]\` **${m.title}** *(seen ${m.seen_count}x)*: ${m.content}`);
    }
  }
  if ((res.tests || []).length > 0) {
    lines.push(`\n## Related Tests (${res.tests.length})`);
    for (const t of res.tests.slice(0, 12)) lines.push(`- ${t.name} (\`${t.file_path}:${t.line_start}\`)`);
  }
  return lines.join('\n');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (!cmd || args.help || cmd === 'help') {
    printHelp();
    process.exit(0);
  }

  const repoRoot = path.resolve(args.repo || process.cwd());
  const asJson = Boolean(args.json);

  try {
    let result;
    if (cmd === 'index') {
      result = runIndex(repoRoot, { full: Boolean(args.full) });
      console.log(asJson ? JSON.stringify(result, null, 2) : `✅ Indexed ${repoRoot} in ${result.elapsed_ms}ms (${result.stats.backend})\n   Files: ${result.stats.files} (+${result.changes.added} ~${result.changes.updated} =${result.changes.skipped} -${result.changes.removed})\n   Nodes: ${result.stats.nodes} | Edges: ${result.stats.edges} | Communities: ${result.stats.communities} | Flows: ${result.stats.flows} | Hyperedges: ${result.stats.hyperedges}`);
    } else if (cmd === 'orient') {
      const focusFiles = args.focus ? String(args.focus).split(',').map((s) => s.trim()).filter(Boolean) : [];
      result = runOrient(repoRoot, { budget: args.budget ? Number(args.budget) : 1800, focusFiles });
      console.log(asJson ? JSON.stringify(result, null, 2) : formatOrientMarkdown(result));
    } else if (cmd === 'query') {
      const q = args._.slice(1).join(' ').trim();
      if (!q) throw new Error('Usage: query "<search terms>"');
      const focusFiles = args.focus ? String(args.focus).split(',').map((s) => s.trim()).filter(Boolean) : [];
      result = runQuery(repoRoot, q, {
        budget: args.budget ? Number(args.budget) : 2400,
        mode: args.mode || undefined,
        focusFiles
      });
      console.log(asJson ? JSON.stringify(result, null, 2) : formatQueryMarkdown(result));
    } else if (cmd === 'impact') {
      const targets = args._.slice(1);
      const gitDiff = Boolean(args['git-diff'] || args.gitDiff);
      if (!gitDiff && targets.length === 0) throw new Error('Usage: impact <symbol_or_file> OR impact --git-diff [--base HEAD]');
      result = runImpact(repoRoot, targets, { gitDiff, base: args.base || 'HEAD', maxDepth: args.depth ? Number(args.depth) : 3 });
      console.log(asJson ? JSON.stringify(result, null, 2) : formatImpactMarkdown(result));
    } else if (cmd === 'trace') {
      const [fromSym, toSym] = args._.slice(1);
      if (!fromSym || !toSym) throw new Error('Usage: trace <from_symbol_or_file> <to_symbol_or_file>');
      result = runTrace(repoRoot, fromSym, toSym);
      console.log(asJson ? JSON.stringify(result, null, 2) : JSON.stringify(result, null, 2));
    } else if (cmd === 'remember') {
      if (args.list) {
        result = runRemember(repoRoot, { list: true, includeSuperseded: Boolean(args.all) });
      } else if (args['distill-file']) {
        const txt = fs.readFileSync(path.resolve(args['distill-file']), 'utf8');
        result = runRemember(repoRoot, { distillText: txt, area: args.area || 'workflow' });
      } else {
        result = runRemember(repoRoot, {
          kind: args.kind || 'lesson',
          state_key: args.key || undefined,
          title: args.title || args._[1],
          content: args.content || args._.slice(2).join(' '),
          area: args.area || 'general',
          linked_files: args.files ? String(args.files).split(',').map((s) => s.trim()).filter(Boolean) : [],
          linked_symbols: args.symbols ? String(args.symbols).split(',').map((s) => s.trim()).filter(Boolean) : [],
          tags: args.tags ? String(args.tags).split(',').map((s) => s.trim()).filter(Boolean) : []
        });
      }
      console.log(JSON.stringify(result, null, 2));
    } else if (cmd === 'doctor') {
      result = runDoctorCmd(repoRoot);
      console.log(JSON.stringify(result, null, 2));
    } else if (cmd === 'export') {
      result = runExport(repoRoot, { format: args.format || 'all', out: args.out });
      console.log(JSON.stringify(result, null, 2));
    } else {
      throw new Error(`Unknown command: ${cmd}. Run --help for usage.`);
    }
  } catch (err) {
    console.error(`❌ SynapseGraph error: ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  runIndex,
  runOrient,
  runQuery,
  runImpact,
  runTrace,
  runRemember,
  runDoctor: runDoctorCmd,
  runExport
};
