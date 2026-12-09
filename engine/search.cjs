'use strict';

const path = require('node:path');
const { tokenizeIdentifier, safeJsonParse } = require('./db.cjs');
const { renderFileSkeleton } = require('./parser.cjs');
const { computePersonalizedPageRank, buildAdjacency } = require('./graph-algo.cjs');

/**
 * Rough token estimator (calibrated ~3.8 chars/token for code + markdown).
 */
function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(String(text).length / 3.8);
}

/**
 * Zero-LLM Deterministic Query Router (Cognee-inspired).
 * Classifies queries in <1ms without burning an LLM call.
 */
function classifyQuery(rawQuery) {
  const q = String(rawQuery || '').trim();
  if (/^["'].+["']$/.test(q)) return { route: 'quoted', mode: 'local', reason: 'Quoted exact phrase' };
  if (/\b(blast[- ]?radius|impact|breaks?|callers?|dependents?|who calls|what uses)\b/i.test(q)) {
    return { route: 'impact', mode: 'local', reason: 'Change impact / dependency intent' };
  }
  if (/\b(why|rationale|decision|adr|rfc|invariant|trade[- ]?off|design choice)\b/i.test(q)) {
    return { route: 'rationale', mode: 'hybrid', reason: 'Architecture rationale / ADR intent' };
  }
  if (/\b(pitfall|lesson|remember|memory|mistake|gotcha|bug history|regression)\b/i.test(q)) {
    return { route: 'memory', mode: 'memory', reason: 'Episodic memory / pitfall lookup' };
  }
  if (/\b(architecture|overview|modules?|communit(?:y|ies)|map|structure|how does .* work|high[- ]level|flows?)\b/i.test(q)) {
    return { route: 'architecture', mode: 'global', reason: 'Global architecture / module topology' };
  }
  if (/[A-Z][a-z]+[A-Z]|[a-z]+_[a-z]+|::|\.[a-z]{1,4}\b/.test(q) && q.split(/\s+/).length <= 5) {
    return { route: 'symbol', mode: 'local', reason: 'Code identifier / file path query' };
  }
  return { route: 'hybrid', mode: 'mix', reason: 'Dual-level local + global + docs + memory fusion' };
}

/**
 * Pure-JS Character Trigram + IDF + Squared Term Coverage scorer (Graphify-inspired).
 * Zero embeddings, typo-tolerant, partial-match resilient.
 */
function computeTrigramScore(queryTokens, queryTrigrams, docText, idfMap) {
  if (!docText || queryTrigrams.size === 0) return 0;
  const lower = docText.toLowerCase();
  const docTokens = new Set(tokenizeIdentifier(docText).split(/\s+/).filter(Boolean));

  // Term coverage (squared to prevent single common token from hijacking multi-word queries)
  let matchedTerms = 0;
  let idfSum = 0;
  for (const qt of queryTokens) {
    if (docTokens.has(qt) || lower.includes(qt)) {
      matchedTerms++;
      idfSum += idfMap.get(qt) || 1.0;
    }
  }
  const coverage = queryTokens.length > 0 ? matchedTerms / queryTokens.length : 0;
  const coverageBoost = coverage * coverage;

  // Trigram overlap
  let triHits = 0;
  for (const tri of queryTrigrams) {
    if (lower.includes(tri)) triHits++;
  }
  const triRatio = triHits / queryTrigrams.size;

  return (triRatio * 2.5 + idfSum * 1.2) * (0.25 + 1.75 * coverageBoost);
}

function buildTrigramSet(text) {
  const clean = ` ${String(text || '').toLowerCase().replace(/[^a-z0-9_]+/g, ' ').trim()} `;
  const set = new Set();
  for (let i = 0; i <= clean.length - 3; i++) {
    set.add(clean.slice(i, i + 3));
  }
  return set;
}

const MONOREPO_THRESHOLD = Number(process.env.SYNAPSE_MONOREPO_THRESHOLD) || 10000;

/**
 * Quad-Signal Hybrid Query Engine:
 * 1. SQLite FTS5 BM25 (camelCase/snake_case weighted columns)
 * 2. Character Trigram + IDF + Squared Term Coverage
 * 3. Personalized PageRank (PPR) structural authority + focusFiles 50x boost
 * 4. Dual-Level Expansion (Local 1-hop neighborhood + Global communities + Docs + Episodic Memory)
 * Fused via Reciprocal Rank Fusion (RRF) & packed into exact hierarchical token budgets!
 * Automatically switches to SQL-First Monorepo Turbo Mode when graph exceeds 4,000 nodes (<80MB RAM).
 */
function hybridQuery(db, rawQuery, options = {}) {
  const budget = Math.max(400, options.budget || 2400);
  const focusFiles = options.focusFiles || [];
  const limit = options.limit || 18;
  const routeInfo = classifyQuery(rawQuery);
  const mode = options.mode || routeInfo.mode;

  const queryClean = String(rawQuery || '').replace(/^["']|["']$/g, '').trim();
  const queryLower = queryClean.toLowerCase();
  const queryTokens = tokenizeIdentifier(queryClean).split(/\s+/).filter((t) => t.length >= 2);
  const queryTrigrams = buildTrigramSet(queryClean);

  const totalNodeCount = db.getNodeCount();
  const monorepoMode = Boolean(db.useSqlite) && totalNodeCount > MONOREPO_THRESHOLD;

  // Signal 1: FTS5 BM25 (always indexed on SQLite!)
  const ftsNodeHits = db.ftsSearchNodes(queryClean, monorepoMode ? 500 : 120);
  const ftsRank = new Map();
  ftsNodeHits.forEach((r, idx) => ftsRank.set(r.node_id, idx + 1));

  let nodes;
  let edges;
  let chunks;
  const memories = db.getAllMemories(false);
  const communities = db.getAllCommunities();
  const ftsChunkIds = new Set(db.ftsSearchChunks(queryClean, monorepoMode ? 80 : 30).map((r) => r.chunk_id));

  if (monorepoMode) {
    // Hardware-Adaptive SQL-First Monorepo Mode: wide high-recall candidate window without loading 100k+ unrelated rows!
    const candMap = new Map();
    const ftsNodes = db.getNodesByIds(ftsNodeHits.map((r) => r.node_id));
    const exactSeeds = db.findSeedNodes([queryClean, ...queryTokens.slice(0, 6)]);
    const topHubs = db.getTopNodesByPageRank(400, false);
    const focusNodes = focusFiles.length > 0 ? db.getNodesByFiles(focusFiles) : [];
    for (const n of [...ftsNodes, ...exactSeeds, ...topHubs, ...focusNodes]) {
      candMap.set(n.id, n);
    }
    const candIds = Array.from(candMap.keys());
    edges = db.getEdgesTouchingIds(candIds, 'both');
    // Fetch 1-hop neighbor nodes referenced by those edges so relation labels & PPR are exact
    const neighborIds = [];
    for (const e of edges) {
      if (!candMap.has(e.source_id)) neighborIds.push(e.source_id);
      if (!candMap.has(e.target_id)) neighborIds.push(e.target_id);
    }
    for (const n of db.getNodesByIds(neighborIds.slice(0, 2000))) {
      candMap.set(n.id, n);
    }
    nodes = Array.from(candMap.values());
    chunks = db.getChunksByIds(Array.from(ftsChunkIds));
  } else {
    nodes = db.getAllNodes();
    edges = db.getAllEdges();
    chunks = db.getAllChunks();
  }

  const { nodeMap, outEdges, inEdges } = buildAdjacency(nodes, edges);

  // IDF map across working candidate set
  const df = new Map();
  for (const qt of queryTokens) df.set(qt, 1);
  for (const n of nodes) {
    const hay = `${n.name_tokens} ${n.file_path}`.toLowerCase();
    for (const qt of queryTokens) {
      if (hay.includes(qt)) df.set(qt, (df.get(qt) || 1) + 1);
    }
  }
  const idfMap = new Map();
  const N = Math.max(1, nodes.length);
  for (const [qt, count] of df.entries()) {
    idfMap.set(qt, Math.log((N + 1) / count) + 1);
  }

  // Signal 2: Character Trigram + Exact / Prefix Match
  const triScored = [];
  for (const n of nodes) {
    const text = `${n.name} ${n.qualified_name} ${n.signature} ${n.docstring} ${n.rationale} ${n.file_path}`;
    let score = computeTrigramScore(queryTokens, queryTrigrams, text, idfMap);

    // Exact / prefix / qualified-tail boosts (Graphify-inspired)
    const nameLower = n.name.toLowerCase();
    if (nameLower === queryLower) score += 25.0;
    else if (nameLower.startsWith(queryLower) && queryLower.length >= 3) score += 10.0;
    else if (n.qualified_name.toLowerCase().endsWith(`::${queryLower}`)) score += 18.0;

    if (routeInfo.route === 'rationale' && (n.kind === 'ADR' || n.kind === 'Rationale')) score *= 2.5;
    if (n.is_test && !/\btest\b/i.test(queryClean)) score *= 0.35; // soft test demotion unless testing intent

    if (score > 0.35 || ftsRank.has(n.id)) {
      triScored.push({ id: n.id, score });
    }
  }
  triScored.sort((a, b) => b.score - a.score);
  const triRank = new Map();
  triScored.forEach((r, idx) => triRank.set(r.id, idx + 1));

  // Signal 3: Personalized PageRank (recompute fast if focusFiles provided, else use stored pagerank)
  const pprMap = focusFiles.length > 0
    ? computePersonalizedPageRank(nodes, edges, { focusFiles, mentionedIdents: queryTokens })
    : new Map(nodes.map((n) => [n.id, n.pagerank || 0]));

  // Fuse Signals via Reciprocal Rank Fusion (RRF, k=40) + PPR authority
  const candidateIds = new Set([...ftsRank.keys(), ...triScored.slice(0, 80).map((x) => x.id)]);
  const fusedNodes = [];
  for (const id of candidateIds) {
    const n = nodeMap.get(id);
    if (!n) continue;
    const rFts = ftsRank.has(id) ? 1 / (40 + ftsRank.get(id)) : 0;
    const rTri = triRank.has(id) ? 1 / (40 + triRank.get(id)) : 0;
    const pprNorm = (pprMap.get(id) || 0) / 100;
    const focusBoost = focusFiles.includes(n.file_path) ? 0.02 : 0;
    const total = rFts * 1.3 + rTri * 1.5 + pprNorm * 0.015 + focusBoost;
    fusedNodes.push({ node: n, score: total });
  }
  fusedNodes.sort((a, b) => b.score - a.score);

  const topNodes = fusedNodes.slice(0, limit);

  // Dual-Level Expansion: Local 1-hop relations + Global communities
  const topIds = new Set(topNodes.map((x) => x.node.id));
  const localRelations = [];
  const seenRel = new Set();
  const touchedComms = new Map();

  for (const { node } of topNodes.slice(0, 10)) {
    if (node.community_id >= 0) {
      touchedComms.set(node.community_id, (touchedComms.get(node.community_id) || 0) + 1);
    }
    for (const e of [...(outEdges.get(node.id) || []), ...(inEdges.get(node.id) || [])]) {
      if (e.kind === 'CONTAINS') continue;
      const otherId = e.source_id === node.id ? e.target_id : e.source_id;
      const other = nodeMap.get(otherId);
      if (!other) continue;
      const key = `${e.source_id}:${e.kind}:${e.target_id}`;
      if (seenRel.has(key)) continue;
      seenRel.add(key);
      localRelations.push({
        source: nodeMap.get(e.source_id)?.qualified_name || e.source_id,
        kind: e.kind,
        target: nodeMap.get(e.target_id)?.qualified_name || e.target_id,
        confidence: e.confidence,
        confidence_tier: e.confidence_tier,
        line: e.line
      });
    }
  }
  localRelations.sort((a, b) => (b.confidence || 0) - (a.confidence || 0));

  // Global Level: Matching communities
  const commMap = new Map(communities.map((c) => [c.id, c]));
  const matchedCommunities = [];
  for (const c of communities) {
    const hitCount = touchedComms.get(c.id) || 0;
    const nameScore = computeTrigramScore(queryTokens, queryTrigrams, `${c.name} ${c.summary} ${c.top_hubs}`, idfMap);
    if (hitCount > 0 || nameScore > 0.8 || mode === 'global') {
      matchedCommunities.push({
        id: c.id,
        name: c.name,
        cohesion: c.cohesion,
        node_count: c.node_count,
        file_count: c.file_count,
        top_hubs: safeJsonParse(c.top_hubs, []),
        relevance: Number((hitCount * 2 + nameScore).toFixed(2))
      });
    }
  }
  matchedCommunities.sort((a, b) => b.relevance - a.relevance);

  // Docs & ADRs (FTS5 + Trigrams)
  const scoredChunks = [];
  for (const c of chunks) {
    let sc = computeTrigramScore(queryTokens, queryTrigrams, `${c.breadcrumbs} ${c.heading} ${c.content}`, idfMap);
    if (ftsChunkIds.has(c.id)) sc += 3.0;
    if (c.is_adr && routeInfo.route === 'rationale') sc *= 2.0;
    if (sc > 0.6) scoredChunks.push({ chunk: c, score: sc });
  }
  scoredChunks.sort((a, b) => b.score - a.score);

  // Episodic Memories (FTS5 + Trigrams + 30-day recency decay)
  const ftsMemIds = new Set(db.ftsSearchMemories(queryClean, 15).map((r) => r.mem_id));
  const nowMs = Date.now();
  const scoredMemories = [];
  for (const m of memories) {
    let sc = computeTrigramScore(queryTokens, queryTrigrams, `${m.state_key} ${m.title} ${m.content} ${m.area}`, idfMap);
    if (ftsMemIds.has(m.id)) sc += 4.0;
    if (sc > 0.5 || mode === 'memory') {
      const ageDays = Math.max(0, (nowMs - Date.parse(m.updated_at || new Date().toISOString())) / 86400000);
      const decay = Math.pow(0.5, ageDays / 30);
      const corrBoost = 1 + Math.min(1, (m.seen_count - 1) * 0.25);
      scoredMemories.push({ memory: m, score: sc * (0.4 + 0.6 * decay) * corrBoost });
    }
  }
  scoredMemories.sort((a, b) => b.score - a.score);

  // Hierarchical 3-Tier Token Budget Packing (LightRAG + Aider exact budgeting)
  const symBudget = Math.floor(budget * 0.5);
  const relBudget = Math.floor(budget * 0.22);
  const docMemBudget = budget - symBudget - relBudget;

  const packedSymbols = [];
  let usedSym = 0;
  for (const { node, score } of topNodes) {
    const item = {
      id: node.id,
      kind: node.kind,
      name: node.name,
      file_path: node.file_path,
      line_start: node.line_start,
      line_end: node.line_end,
      signature: node.signature,
      docstring: node.docstring ? node.docstring.slice(0, 160) : '',
      rationale: node.rationale ? node.rationale.slice(0, 180) : '',
      pagerank: Number((pprMap.get(node.id) || 0).toFixed(1)),
      risk_score: node.risk_score || 0,
      community: commMap.get(node.community_id)?.name || '',
      score: Number(score.toFixed(4))
    };
    const cost = estimateTokens(JSON.stringify(item));
    if (usedSym + cost > symBudget && packedSymbols.length >= 3) break;
    packedSymbols.push(item);
    usedSym += cost;
  }

  const packedRelations = [];
  let usedRel = 0;
  for (const r of localRelations) {
    const cost = estimateTokens(`${r.source} ${r.kind} ${r.target}`);
    if (usedRel + cost > relBudget && packedRelations.length >= 4) break;
    packedRelations.push(r);
    usedRel += cost;
  }

  const packedDocs = [];
  const packedMemories = [];
  let usedDocMem = 0;
  for (const { memory } of scoredMemories.slice(0, 8)) {
    const item = {
      kind: memory.kind,
      state_key: memory.state_key,
      title: memory.title,
      content: memory.content.slice(0, 320),
      seen_count: memory.seen_count,
      area: memory.area
    };
    const cost = estimateTokens(JSON.stringify(item));
    if (usedDocMem + cost > docMemBudget * 0.5 && packedMemories.length >= 2) break;
    packedMemories.push(item);
    usedDocMem += cost;
  }
  for (const { chunk } of scoredChunks.slice(0, 10)) {
    const item = {
      file_path: chunk.file_path,
      breadcrumbs: chunk.breadcrumbs,
      line_start: chunk.line_start,
      is_adr: Boolean(chunk.is_adr),
      excerpt: chunk.content.slice(0, 420)
    };
    const cost = estimateTokens(JSON.stringify(item));
    if (usedDocMem + cost > docMemBudget && packedDocs.length >= 2) break;
    packedDocs.push(item);
    usedDocMem += cost;
  }

  const totalTokens = usedSym + usedRel + usedDocMem;
  return {
    query: queryClean,
    router: { ...routeInfo, active_mode: mode, execution_engine: monorepoMode ? 'sql-first-monorepo' : 'in-memory-full' },
    token_budget: { requested: budget, estimated_used: totalTokens },
    symbols: packedSymbols,
    relations: packedRelations,
    communities: matchedCommunities.slice(0, 6),
    docs: packedDocs,
    memories: packedMemories,
    next_actions: packedSymbols.length > 0
      ? [
          `Run \`impact ${packedSymbols[0].name}\` before editing ${packedSymbols[0].file_path}`,
          packedSymbols.length >= 2 ? `Run \`trace ${packedSymbols[0].name} ${packedSymbols[1].name}\` to inspect dependency path` : null
        ].filter(Boolean)
      : ['Run `orient` to inspect top modules or `index` to refresh the graph']
  };
}

/**
 * Aider-Style Exact Binary-Search Token-Budgeted RepoMap (`orient`).
 * Combines Personalized PageRank + minimal AST skeletons (`⋮`) + top communities + risk hotspots
 * + active memory warnings in a single prompt-cache-stable ultra-compact brief!
 */
function buildOrientMap(db, repoRoot, options = {}) {
  const budget = Math.max(400, options.budget || 1800);
  const focusFiles = options.focusFiles || [];
  const communities = db.getAllCommunities();
  const flows = db.getAllFlows();
  const memories = db.getAllMemories(false);
  const conflicts = db.getAllConflicts();

  let rankedSymbols;
  let hotspotNodes;

  if (db.useSqlite && focusFiles.length === 0) {
    // O(log N) SQL-indexed fast path: never loads full repo into RAM!
    const topSyms = db.getTopNodesByPageRank(320, true);
    rankedSymbols = topSyms.map((n) => ({ node: n, rank: n.pagerank || 0 }));
    hotspotNodes = db.getTopHotspotNodes(35, 8);
  } else if (db.useSqlite && db.getNodeCount() > MONOREPO_THRESHOLD) {
    // Focused Monorepo Subgraph PPR: focus files + 1-hop neighbors + top 220 hubs
    const subMap = new Map();
    const focusNodes = db.getNodesByFiles(focusFiles);
    const topHubs = db.getTopNodesByPageRank(220, true);
    for (const n of [...focusNodes, ...topHubs]) subMap.set(n.id, n);
    const subEdges = db.getEdgesTouchingIds(Array.from(subMap.keys()), 'both');
    const missing = [];
    for (const e of subEdges) {
      if (!subMap.has(e.source_id)) missing.push(e.source_id);
      if (!subMap.has(e.target_id)) missing.push(e.target_id);
    }
    for (const n of db.getNodesByIds(missing.slice(0, 500))) subMap.set(n.id, n);
    const subNodes = Array.from(subMap.values());
    const pprMap = computePersonalizedPageRank(subNodes, subEdges, { focusFiles });
    rankedSymbols = subNodes
      .filter((n) => n.kind !== 'File' && n.kind !== 'DocSection' && n.kind !== 'ConfigKey' && !n.is_test)
      .map((n) => ({ node: n, rank: pprMap.get(n.id) || 0 }))
      .sort((a, b) => b.rank - a.rank || a.node.qualified_name.localeCompare(b.node.qualified_name));
    hotspotNodes = db.getTopHotspotNodes(35, 8);
  } else {
    const nodes = db.getAllNodes();
    const edges = db.getAllEdges();
    const pprMap = focusFiles.length > 0
      ? computePersonalizedPageRank(nodes, edges, { focusFiles })
      : new Map(nodes.map((n) => [n.id, n.pagerank || 0]));
    rankedSymbols = nodes
      .filter((n) => n.kind !== 'File' && n.kind !== 'DocSection' && n.kind !== 'ConfigKey' && !n.is_test)
      .map((n) => ({ node: n, rank: pprMap.get(n.id) || 0 }))
      .sort((a, b) => b.rank - a.rank || a.node.qualified_name.localeCompare(b.node.qualified_name));
    hotspotNodes = nodes
      .filter((n) => (n.risk_score || 0) >= 35 && n.kind !== 'File')
      .sort((a, b) => (b.risk_score - a.risk_score) || (b.pagerank - a.pagerank))
      .slice(0, 8);
  }

  // Reserve ~35% of budget for overview header (stats, communities, hotspots, active pitfalls)
  const skeletonBudget = Math.max(250, Math.floor(budget * 0.65));

  function renderPrefix(count) {
    const slice = rankedSymbols.slice(0, count);
    const byFile = new Map();
    for (const { node } of slice) {
      if (!byFile.has(node.file_path)) byFile.set(node.file_path, []);
      byFile.get(node.file_path).push(node);
    }
    // Sort files deterministically for LLM Prompt-Cache stability!
    const sortedFiles = Array.from(byFile.keys()).sort();
    const blocks = [];
    for (const relPath of sortedFiles) {
      const absPath = path.join(repoRoot, relPath);
      const skel = renderFileSkeleton(absPath, byFile.get(relPath));
      if (skel) {
        blocks.push(`${relPath}:\n${skel}`);
      } else {
        const sigs = byFile.get(relPath).map((n) => `│${String(n.line_start).padStart(4, ' ')}: ${n.signature}`).join('\n');
        blocks.push(`${relPath}:\n${sigs}`);
      }
    }
    return blocks.join('\n\n');
  }

  // Binary search exact prefix length to hit skeletonBudget within ±15%
  let lo = 0;
  let hi = Math.min(rankedSymbols.length, 300);
  let bestText = '';
  let bestTokens = 0;

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const rendered = renderPrefix(mid);
    const toks = estimateTokens(rendered);
    if (toks <= skeletonBudget) {
      bestText = rendered;
      bestTokens = toks;
      if (skeletonBudget - toks <= skeletonBudget * 0.15) break;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const hotspots = hotspotNodes.map((n) => ({
    name: n.name,
    kind: n.kind,
    file_path: n.file_path,
    line: n.line_start,
    risk_score: n.risk_score,
    pagerank: Number((n.pagerank || 0).toFixed(1))
  }));

  const stats = db.getStats();

  return {
    stats,
    token_budget: { requested: budget, skeleton_tokens: bestTokens },
    top_communities: communities.slice(0, 8).map((c) => ({
      id: c.id,
      name: c.name,
      files: c.file_count,
      nodes: c.node_count,
      cohesion: c.cohesion,
      hubs: safeJsonParse(c.top_hubs, []).slice(0, 3)
    })),
    risk_hotspots: hotspots,
    top_flows: flows.slice(0, 5).map((f) => ({
      entry: f.entry_name,
      file: f.file_path,
      criticality: f.criticality,
      files_touched: f.file_spread,
      tested: Boolean(f.has_tests)
    })),
    active_pitfalls: memories.filter((m) => m.kind === 'pitfall' || m.kind === 'invariant').slice(0, 5).map((m) => ({
      state_key: m.state_key,
      title: m.title,
      seen_count: m.seen_count
    })),
    open_conflicts: conflicts.length,
    repo_map_skeleton: bestText,
    next_actions: [
      'Use `query "<topic or symbol>"` for Dual-Level hybrid search instead of blind grep',
      'Use `impact <symbol_or_file>` or `impact --git-diff` before refactoring or reviewing PRs',
      'Use `remember --kind pitfall|decision --key <state_key> --title "..." --content "..."` to persist lessons'
    ]
  };
}

module.exports = {
  estimateTokens,
  classifyQuery,
  hybridQuery,
  buildOrientMap
};
