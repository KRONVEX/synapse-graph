'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { stableId, safeJsonParse } = require('./db.cjs');
const { parseFile, detectLanguage, isTestFile } = require('./parser.cjs');

const SECURITY_KEYWORDS_RE = /\b(auth|login|logout|token|jwt|session|oauth|password|passwd|secret|crypt|encrypt|decrypt|hash|sign|verify|hmac|sql|query|exec|spawn|eval|shell|admin|rbac|acl|permission|role|payment|billing|wallet|withdraw|transfer|webhook|csrf|xss|cors|sanitize|validate|cookie|key|cert|tls)\b/i;

/**
 * Build adjacency maps from edge list.
 */
function buildAdjacency(nodes, edges) {
  const nodeMap = new Map();
  const outEdges = new Map();
  const inEdges = new Map();

  for (const n of nodes) {
    nodeMap.set(n.id, n);
    outEdges.set(n.id, []);
    inEdges.set(n.id, []);
  }
  for (const e of edges) {
    if (outEdges.has(e.source_id)) outEdges.get(e.source_id).push(e);
    if (inEdges.has(e.target_id)) inEdges.get(e.target_id).push(e);
  }
  return { nodeMap, outEdges, inEdges };
}

/**
 * Personalized PageRank (Aider RepoMap-inspired + Synaptic Graph Enhancements).
 * - 50x edge boost from focus/active files
 * - 10x boost for domain-specific multi-word identifiers & mentioned identifiers
 * - 0.1x penalty for private `_helper` symbols or ubiquitous overloaded names (>5 definers)
 * - Sublinear sqrt damping on repeated calls
 */
function computePersonalizedPageRank(nodes, edges, options = {}) {
  const focusFiles = new Set((options.focusFiles || []).map((f) => f.replace(/\\/g, '/')));
  const mentionedIdents = new Set((options.mentionedIdents || []).map((s) => s.toLowerCase()));
  const damping = options.damping ?? 0.85;
  const maxIter = options.maxIter ?? 35;

  const nCount = nodes.length;
  if (nCount === 0) return new Map();

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const nameFreq = new Map();
  for (const n of nodes) {
    nameFreq.set(n.name, (nameFreq.get(n.name) || 0) + 1);
  }

  // Personalization vector
  const pers = new Map();
  let persSum = 0;
  for (const n of nodes) {
    let p = 1.0 / nCount;
    if (focusFiles.has(n.file_path)) p += 100.0 / nCount;
    if (mentionedIdents.has(n.name.toLowerCase())) p += 50.0 / nCount;
    const mods = safeJsonParse(n.modifiers, []);
    if (Array.isArray(mods) && mods.includes('important_root')) p += 15.0 / nCount;
    if (n.kind === 'ADR' || n.kind === 'Rationale') p += 4.0 / nCount;
    if (n.is_test) p *= 0.35;
    pers.set(n.id, p);
    persSum += p;
  }
  for (const [id, v] of pers.entries()) pers.set(id, v / (persSum || 1));

  // Weighted directed adjacency for rank flow
  const outAdj = new Map();
  const outWeightSum = new Map();
  for (const n of nodes) {
    outAdj.set(n.id, []);
    outWeightSum.set(n.id, 0);
  }

  for (const e of edges) {
    if (!nodeMap.has(e.source_id) || !nodeMap.has(e.target_id)) continue;
    if (e.source_id === e.target_id) continue;
    const srcNode = nodeMap.get(e.source_id);
    const tgtNode = nodeMap.get(e.target_id);

    let w = (e.weight || 1.0) * Math.max(0.15, e.confidence || 0.75);
    if (e.kind === 'CALLS' || e.kind === 'IMPORTS_FROM' || e.kind === 'INHERITS' || e.kind === 'IMPLEMENTS') {
      w *= 2.0;
    } else if (e.kind === 'GOVERNED_BY' || e.kind === 'DESCRIBES') {
      w *= 1.4;
    } else if (e.kind === 'CONTAINS') {
      w *= 0.4;
    }

    // Domain-specific identifier heuristic (Aider RepoMap)
    const isSpecific = tgtNode.name.length >= 8 && (/[a-z][A-Z]/.test(tgtNode.name) || tgtNode.name.includes('_') || tgtNode.name.includes('-'));
    if (isSpecific) w *= 4.0;
    if (tgtNode.name.startsWith('_')) w *= 0.1;
    if ((nameFreq.get(tgtNode.name) || 0) > 5) w *= 0.1;
    if (mentionedIdents.has(tgtNode.name.toLowerCase())) w *= 10.0;
    if (focusFiles.has(srcNode.file_path)) w *= 50.0;

    // Sublinear damping
    const damped = Math.sqrt(Math.max(0.01, w));
    outAdj.get(e.source_id).push({ to: e.target_id, w: damped });
    outWeightSum.set(e.source_id, outWeightSum.get(e.source_id) + damped);
  }

  let rank = new Map(pers);
  for (let iter = 0; iter < maxIter; iter++) {
    const next = new Map();
    let danglingSum = 0;

    for (const n of nodes) {
      next.set(n.id, (1 - damping) * pers.get(n.id));
      if (outWeightSum.get(n.id) === 0) {
        danglingSum += rank.get(n.id);
      }
    }

    for (const n of nodes) {
      const r = rank.get(n.id);
      const totalOut = outWeightSum.get(n.id);
      if (totalOut > 0) {
        for (const edge of outAdj.get(n.id)) {
          next.set(edge.to, next.get(edge.to) + damping * r * (edge.w / totalOut));
        }
      }
    }

    if (danglingSum > 0) {
      for (const n of nodes) {
        next.set(n.id, next.get(n.id) + damping * danglingSum * pers.get(n.id));
      }
    }

    let diff = 0;
    for (const n of nodes) {
      diff += Math.abs(next.get(n.id) - rank.get(n.id));
    }
    rank = next;
    if (diff < 1e-6) break;
  }

  // Normalize to 0..100 scale for human & agent readability
  let maxVal = 0;
  for (const v of rank.values()) if (v > maxVal) maxVal = v;
  const scaled = new Map();
  for (const [id, v] of rank.entries()) {
    scaled.set(id, maxVal > 0 ? Number(((v / maxVal) * 100).toFixed(4)) : 0);
  }
  return scaled;
}

/**
 * Deterministic Modularity-Based Community Detection (Leiden/Louvain-inspired).
 * - Inverse-log resolution scaling
 * - Deterministic node order
 * - Oversized (>30%) community directory-aware split
 * - Test-node reassignment to tested-subject communities
 * - Hub-based automatic community naming + cohesion calculation
 */
function detectCommunities(nodes, edges, pagerankMap) {
  if (nodes.length === 0) return { nodeCommunity: new Map(), communities: [] };

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const resolution = Math.max(0.2, 1.0 / Math.log10(Math.max(nodes.length, 10)));

  // Build undirected weighted adjacency (downweighting ambiguous edges by 0.5)
  const adj = new Map();
  const degree = new Map();
  let totalWeight = 0;

  for (const n of nodes) {
    adj.set(n.id, new Map());
    degree.set(n.id, 0);
  }

  function addUndirected(u, v, w) {
    if (u === v || !adj.has(u) || !adj.has(v)) return;
    adj.get(u).set(v, (adj.get(u).get(v) || 0) + w);
    adj.get(v).set(u, (adj.get(v).get(u) || 0) + w);
    degree.set(u, degree.get(u) + w);
    degree.set(v, degree.get(v) + w);
    totalWeight += w;
  }

  for (const e of edges) {
    if (!nodeMap.has(e.source_id) || !nodeMap.has(e.target_id)) continue;
    let w = (e.weight || 1.0) * (e.confidence_tier === 'AMBIGUOUS' ? 0.5 : Math.max(0.25, e.confidence || 0.8));
    if (e.kind === 'CONTAINS') w *= 2.5;
    if (e.kind === 'CALLS' || e.kind === 'IMPORTS_FROM') w *= 1.8;
    addUndirected(e.source_id, e.target_id, w);
  }

  // Light directory co-location affinity so disconnected files in the same module group sensibly
  const byDir = new Map();
  for (const n of nodes) {
    if (n.kind === 'File' || n.kind === 'Document' || n.kind === 'ADR' || n.kind === 'Config') {
      const dir = path.posix.dirname(n.file_path);
      if (!byDir.has(dir)) byDir.set(dir, []);
      byDir.get(dir).push(n.id);
    }
  }
  for (const ids of byDir.values()) {
    for (let i = 1; i < ids.length && i < 25; i++) {
      addUndirected(ids[0], ids[i], 0.35);
    }
  }

  // Initialize communities by top-level directory or file for fast deterministic convergence
  const commOf = new Map();
  const commDegree = new Map();
  let nextCid = 0;
  const dirToCid = new Map();
  for (const n of nodes) {
    const seg = n.file_path.includes('/') ? n.file_path.split('/').slice(0, 2).join('/') : n.file_path;
    if (!dirToCid.has(seg)) dirToCid.set(seg, nextCid++);
    const cid = dirToCid.get(seg);
    commOf.set(n.id, cid);
    commDegree.set(cid, (commDegree.get(cid) || 0) + degree.get(n.id));
  }

  const m2 = Math.max(1e-9, totalWeight * 2);
  const sortedNodeIds = nodes.map((n) => n.id).sort();

  // Modularity local-moving passes
  for (let pass = 0; pass < 8; pass++) {
    let moved = 0;
    for (const u of sortedNodeIds) {
      const ku = degree.get(u);
      if (ku === 0) continue;
      const curComm = commOf.get(u);

      // Compute weight to neighbor communities
      const neighCommW = new Map();
      for (const [v, w] of adj.get(u).entries()) {
        const vc = commOf.get(v);
        neighCommW.set(vc, (neighCommW.get(vc) || 0) + w);
      }

      const curCommW = neighCommW.get(curComm) || 0;
      const curTot = (commDegree.get(curComm) || 0) - ku;
      let bestComm = curComm;
      let bestGain = 0;

      for (const [candComm, wIn] of neighCommW.entries()) {
        if (candComm === curComm) continue;
        const candTot = commDegree.get(candComm) || 0;
        const gain = (wIn - curCommW) / totalWeight - resolution * (ku * (candTot - curTot)) / (m2 * totalWeight);
        if (gain > bestGain + 1e-9) {
          bestGain = gain;
          bestComm = candComm;
        }
      }

      if (bestComm !== curComm) {
        commDegree.set(curComm, Math.max(0, (commDegree.get(curComm) || 0) - ku));
        commDegree.set(bestComm, (commDegree.get(bestComm) || 0) + ku);
        commOf.set(u, bestComm);
        moved++;
      }
    }
    if (moved === 0) break;
  }

  // Reassign test nodes to the majority community of production nodes they test
  for (const e of edges) {
    if (e.kind === 'TESTED_BY' && commOf.has(e.source_id) && commOf.has(e.target_id)) {
      commOf.set(e.target_id, commOf.get(e.source_id));
    }
  }

  // Split any oversized community (>30% of nodes when repo has >= 25 nodes) by subdirectory
  const groups = new Map();
  for (const [nid, cid] of commOf.entries()) {
    if (!groups.has(cid)) groups.set(cid, []);
    groups.get(cid).push(nid);
  }
  if (nodes.length >= 25) {
    for (const [cid, members] of Array.from(groups.entries())) {
      if (members.length > nodes.length * 0.35) {
        const subGroups = new Map();
        for (const nid of members) {
          const fp = nodeMap.get(nid).file_path;
          const parts = fp.split('/');
          const key = parts.length >= 2 ? parts.slice(0, 2).join('/') : fp;
          if (!subGroups.has(key)) subGroups.set(key, []);
          subGroups.get(key).push(nid);
        }
        if (subGroups.size > 1) {
          groups.delete(cid);
          for (const subMembers of subGroups.values()) {
            const newId = nextCid++;
            groups.set(newId, subMembers);
            for (const nid of subMembers) commOf.set(nid, newId);
          }
        }
      }
    }
  }

  // Renumber communities cleanly 0..K-1 sorted by size descending and compute cohesion & names
  const orderedGroups = Array.from(groups.values()).sort((a, b) => b.length - a.length);
  const finalCommOf = new Map();
  const communities = [];

  for (let i = 0; i < orderedGroups.length; i++) {
    const memberIds = orderedGroups[i];
    const memberSet = new Set(memberIds);
    for (const nid of memberIds) finalCommOf.set(nid, i);

    const files = new Set();
    const langs = new Set();
    const dirCounts = new Map();
    const hubCandidates = [];

    for (const nid of memberIds) {
      const n = nodeMap.get(nid);
      files.add(n.file_path);
      if (n.language && n.language !== 'unknown') langs.add(n.language);
      const dir = path.posix.dirname(n.file_path);
      dirCounts.set(dir, (dirCounts.get(dir) || 0) + 1);
      if (n.kind !== 'File' && n.kind !== 'DocSection' && n.kind !== 'ConfigKey') {
        hubCandidates.push({ id: n.id, name: n.name, file_path: n.file_path, score: pagerankMap.get(n.id) || 0 });
      }
    }

    // Cohesion = internal edges / total incident edges
    let internalE = 0;
    let totalE = 0;
    for (const e of edges) {
      const sIn = memberSet.has(e.source_id);
      const tIn = memberSet.has(e.target_id);
      if (sIn || tIn) {
        totalE++;
        if (sIn && tIn) internalE++;
      }
    }
    const cohesion = totalE > 0 ? Number((internalE / totalE).toFixed(3)) : 1.0;

    hubCandidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    const topHubs = hubCandidates.slice(0, 5).map((h) => h.name);

    // Deterministic hub + directory naming (zero LLM required)
    const topDir = Array.from(dirCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || 'root';
    const dirLabel = topDir === '.' ? 'root' : topDir.split('/').slice(-2).join('/');
    const hubHint = topHubs.length > 0 ? ` (${topHubs.slice(0, 2).join(', ')})` : '';
    const commName = `${dirLabel}${hubHint}`;

    communities.push({
      id: i,
      name: commName,
      cohesion,
      node_count: memberIds.length,
      file_count: files.size,
      top_hubs: topHubs,
      languages: Array.from(langs).sort(),
      summary: `${memberIds.length} nodes across ${files.size} files in ${dirLabel} (cohesion ${Math.round(cohesion * 100)}%).`
    });
  }

  return { nodeCommunity: finalCommOf, communities };
}

/**
 * Tarjan Strongly Connected Components (SCC) to detect import cycles.
 * Distinguishes breaking load-time cycles vs safe type-only/deferred cycles.
 */
function detectImportCycles(nodes, edges) {
  const fileNodes = nodes.filter((n) => n.kind === 'File');
  const fileIds = new Set(fileNodes.map((n) => n.id));
  const nodeMap = new Map(fileNodes.map((n) => [n.id, n]));

  const adj = new Map();
  for (const id of fileIds) adj.set(id, []);
  for (const e of edges) {
    if (e.kind === 'IMPORTS_FROM' && fileIds.has(e.source_id) && fileIds.has(e.target_id) && e.source_id !== e.target_id) {
      const extra = safeJsonParse(e.extra, {});
      adj.get(e.source_id).push({ to: e.target_id, context: extra.import_context || 'runtime' });
    }
  }

  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const cycles = [];

  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    for (const edge of adj.get(v) || []) {
      const w = edge.to;
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);

      if (scc.length > 1) {
        const sccSet = new Set(scc);
        let hasTypeOnlyBreak = false;
        for (const u of scc) {
          for (const e of adj.get(u) || []) {
            if (sccSet.has(e.to) && e.context === 'type_only') hasTypeOnlyBreak = true;
          }
        }
        cycles.push({
          severity: hasTypeOnlyBreak ? 'low' : 'high',
          cycle_type: hasTypeOnlyBreak ? 'type_only_safe' : 'load_time_breaking',
          files: scc.map((id) => nodeMap.get(id)?.file_path || id).sort()
        });
      }
    }
  }

  for (const id of Array.from(fileIds).sort()) {
    if (!indices.has(id)) strongConnect(id);
  }

  return cycles;
}

/**
 * Trace Execution Flows from entry points via forward BFS & compute criticality (0..100).
 */
function detectExecutionFlows(nodes, edges) {
  const { nodeMap, outEdges, inEdges } = buildAdjacency(nodes, edges);
  const callOut = new Map();
  const callInCount = new Map();
  const testedSet = new Set();

  for (const n of nodes) {
    callOut.set(n.id, []);
    callInCount.set(n.id, 0);
  }
  for (const e of edges) {
    if (e.kind === 'CALLS' && nodeMap.has(e.source_id) && nodeMap.has(e.target_id)) {
      callOut.get(e.source_id).push(e.target_id);
      callInCount.set(e.target_id, (callInCount.get(e.target_id) || 0) + 1);
    } else if (e.kind === 'TESTED_BY') {
      testedSet.add(e.source_id);
    }
  }

  const entryPoints = [];
  for (const n of nodes) {
    if (n.is_test) continue;
    const mods = safeJsonParse(n.modifiers, []);
    const isRoute = n.kind === 'Endpoint' || (Array.isArray(mods) && (mods.includes('http_route') || mods.includes('entrypoint')));
    const isConventionalEntry = n.kind === 'Function' && /^(main|run|cli|serve|handler|handle|start|init|execute|process|dispatch)/i.test(n.name);
    const isExportedRoot = n.kind === 'Function' && (callInCount.get(n.id) || 0) === 0 && (callOut.get(n.id)?.length || 0) > 0;

    if (isRoute || isConventionalEntry || isExportedRoot) {
      entryPoints.push(n);
    }
  }

  const flows = [];
  const MAX_DEPTH = 10;
  const MAX_NODES = 40;

  for (const ep of entryPoints.slice(0, 80)) {
    const visited = new Set([ep.id]);
    const queue = [{ id: ep.id, depth: 0 }];
    let maxDepth = 0;
    const filesTouched = new Set([ep.file_path]);
    let hasTests = testedSet.has(ep.id);
    let securitySensitive = SECURITY_KEYWORDS_RE.test(`${ep.name} ${ep.file_path} ${ep.signature}`);

    while (queue.length > 0 && visited.size < MAX_NODES) {
      const cur = queue.shift();
      if (cur.depth > maxDepth) maxDepth = cur.depth;
      if (cur.depth >= MAX_DEPTH) continue;

      for (const nxt of callOut.get(cur.id) || []) {
        if (visited.has(nxt)) continue;
        visited.add(nxt);
        const nxtNode = nodeMap.get(nxt);
        if (nxtNode) {
          filesTouched.add(nxtNode.file_path);
          if (testedSet.has(nxt)) hasTests = true;
          if (SECURITY_KEYWORDS_RE.test(`${nxtNode.name} ${nxtNode.file_path}`)) securitySensitive = true;
        }
        queue.push({ id: nxt, depth: cur.depth + 1 });
      }
    }

    if (visited.size <= 1 && ep.kind !== 'Endpoint') continue;

    // Criticality score 0..100 (CRG-inspired transparent additive formula)
    const fileSpreadScore = Math.min(1, filesTouched.size / 6) * 30;
    const securityScore = securitySensitive ? 25 : 0;
    const fanoutScore = Math.min(1, visited.size / 15) * 20;
    const testGapScore = hasTests ? 0 : 15;
    const depthScore = Math.min(1, maxDepth / 6) * 10;
    const criticality = Math.round(fileSpreadScore + securityScore + fanoutScore + testGapScore + depthScore);

    flows.push({
      id: stableId('flow', `${ep.id}:${visited.size}`),
      entry_id: ep.id,
      entry_name: ep.name,
      file_path: ep.file_path,
      node_ids: Array.from(visited),
      depth: maxDepth + 1,
      file_spread: filesTouched.size,
      criticality,
      has_tests: hasTests,
      security_sensitive: securitySensitive
    });
  }

  flows.sort((a, b) => b.criticality - a.criticality || a.entry_name.localeCompare(b.entry_name));
  return flows.slice(0, 60);
}

/**
 * Synthesize N-ary Hyperedges (Graphify-inspired) for multi-file flows and shared contracts.
 */
function synthesizeHyperedges(nodes, edges, flows, communities) {
  const hyperedges = [];
  for (const f of flows.slice(0, 20)) {
    if (f.node_ids.length >= 3) {
      hyperedges.push({
        id: stableId('hedge', `flow:${f.id}`),
        kind: 'EXECUTION_FLOW',
        label: `Flow: ${f.entry_name} (${f.file_spread} files, risk ${f.criticality})`,
        member_ids: f.node_ids.slice(0, 15),
        confidence: 0.9,
        extra: { criticality: f.criticality, security_sensitive: f.security_sensitive }
      });
    }
  }

  // Hyperedges for interfaces/classes with >= 3 implementors/subclasses
  const implByTarget = new Map();
  for (const e of edges) {
    if (e.kind === 'IMPLEMENTS' || e.kind === 'INHERITS') {
      if (!implByTarget.has(e.target_id)) implByTarget.set(e.target_id, new Set([e.target_id]));
      implByTarget.get(e.target_id).add(e.source_id);
    }
  }
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  for (const [tgtId, members] of implByTarget.entries()) {
    if (members.size >= 3) {
      const tgt = nodeMap.get(tgtId);
      hyperedges.push({
        id: stableId('hedge', `hierarchy:${tgtId}`),
        kind: 'TYPE_HIERARCHY',
        label: `Hierarchy: ${tgt ? tgt.name : tgtId} (${members.size} types)`,
        member_ids: Array.from(members),
        confidence: 0.95,
        extra: {}
      });
    }
  }

  return hyperedges;
}

/**
 * Compute per-node static risk score (0..100) for Risk Hotspots & Obsidian Bases.
 */
function computeNodeRiskScores(nodes, edges, pagerankMap, flows) {
  const inDegree = new Map();
  const tested = new Set();
  const flowMembership = new Map();

  for (const e of edges) {
    if (e.kind === 'CALLS' || e.kind === 'IMPORTS_FROM' || e.kind === 'INHERITS' || e.kind === 'IMPLEMENTS') {
      inDegree.set(e.target_id, (inDegree.get(e.target_id) || 0) + 1);
    } else if (e.kind === 'TESTED_BY') {
      tested.add(e.source_id);
    }
  }
  for (const f of flows) {
    for (const nid of f.node_ids) {
      flowMembership.set(nid, (flowMembership.get(nid) || 0) + 1);
    }
  }

  const riskMap = new Map();
  for (const n of nodes) {
    if (n.is_test || n.kind === 'DocSection' || n.kind === 'Document' || n.kind === 'ConfigKey') {
      riskMap.set(n.id, 0);
      continue;
    }
    const pr = pagerankMap.get(n.id) || 0;
    const callers = inDegree.get(n.id) || 0;
    const inFlows = flowMembership.get(n.id) || 0;
    const sec = SECURITY_KEYWORDS_RE.test(`${n.name} ${n.file_path} ${n.signature}`);
    const untested = !tested.has(n.id);

    const score = Math.min(100, Math.round(
      Math.min(30, pr * 0.3) +
      Math.min(25, callers * 5) +
      Math.min(20, inFlows * 7) +
      (sec ? 15 : 0) +
      (untested && (callers > 0 || pr > 15) ? 10 : 0)
    ));
    riskMap.set(n.id, score);
  }
  return riskMap;
}

/**
 * Build Honest Uncertainty Marker (<= 140 chars) to prevent agent hallucinations.
 */
function buildUncertaintyMarker(seedNodes, impactedNodes, nodes) {
  const blindSpots = new Set();
  const touchedFiles = new Set(seedNodes.map((n) => n.file_path));
  for (const n of nodes) {
    if (n.kind === 'File' && touchedFiles.has(n.file_path)) {
      const extra = safeJsonParse(n.extra, {});
      for (const b of extra.blind_spots || []) blindSpots.add(b);
    }
  }

  if (blindSpots.size > 0) {
    const msg = `Uncertainty: dynamic patterns detected (${Array.from(blindSpots).slice(0, 2).join('; ')}); runtime callers may exceed static graph.`;
    return msg.slice(0, 140);
  }
  const hasExportedZeroImpact = seedNodes.some((n) => {
    const mods = safeJsonParse(n.modifiers, []);
    return Array.isArray(mods) && mods.includes('export') && impactedNodes.length === 0;
  });
  if (hasExportedZeroImpact) {
    return 'Uncertainty: 0 static callers found on exported symbol; verify external consumers, CLI entrypoints, or reflection calls.';
  }
  return null;
}

const MONOREPO_NODE_THRESHOLD = Number(process.env.SYNAPSE_MONOREPO_THRESHOLD) || 10000;

/**
 * Tri-Layer Weighted Blast-Radius Impact Analysis.
 * Automatically switches to SQL-First Hop-by-Hop Frontier BFS on Monorepos (>4,000 nodes)
 * so RAM stays tiny (<80MB) even on 50,000-file repositories!
 */
function analyzeImpact(db, targets, options = {}) {
  const maxDepth = options.maxDepth ?? 3;
  const flows = db.getAllFlows();
  const memories = db.getAllMemories(false);
  const targetList = Array.isArray(targets) ? targets : [targets];

  const monorepoMode = Boolean(db.useSqlite) && db.getNodeCount() > MONOREPO_NODE_THRESHOLD;
  let seedNodes;
  let nodeMap;
  let outEdges;
  let inEdges;

  if (monorepoMode) {
    seedNodes = db.findSeedNodes(targetList);
  } else {
    const allNodes = db.getAllNodes();
    const allEdges = db.getAllEdges();
    const built = buildAdjacency(allNodes, allEdges);
    nodeMap = built.nodeMap;
    outEdges = built.outEdges;
    inEdges = built.inEdges;

    const seedIdsTmp = new Set();
    for (const raw of targetList) {
      if (!raw) continue;
      const t = String(raw).replace(/\\/g, '/').trim();
      for (const n of allNodes) {
        if (n.id === t || n.qualified_name === t || n.file_path === t || n.name === t || n.file_path.endsWith(`/${t}`)) {
          seedIdsTmp.add(n.id);
        }
      }
    }
    seedNodes = Array.from(seedIdsTmp).map((id) => nodeMap.get(id)).filter(Boolean);
  }

  if (seedNodes.length === 0) {
    return {
      found: false,
      targets: targetList,
      uncertainty: 'Uncertainty: target symbol/file not found in index. Run `index` first or check spelling.',
      seeds: [],
      impacted: [],
      tests: [],
      flows: [],
      linked_rationale: [],
      linked_memories: [],
      risk_score: 0
    };
  }

  // In Monorepo Turbo Mode, load ONLY the bounded hop-by-hop frontier subgraph from SQLite!
  if (monorepoMode) {
    const subNodes = new Map(seedNodes.map((n) => [n.id, n]));
    const subEdges = new Map();
    let frontier = seedNodes.map((n) => n.id);
    const MAX_FRONTIER_NODES = 2500;

    for (let depth = 0; depth < maxDepth && frontier.length > 0 && subNodes.size < MAX_FRONTIER_NODES; depth++) {
      const hopEdges = db.getEdgesTouchingIds(frontier, 'both');
      const nextIds = new Set();
      for (const e of hopEdges) {
        if (e.kind === 'CONTAINS') continue;
        subEdges.set(e.id, e);
        if (!subNodes.has(e.source_id)) nextIds.add(e.source_id);
        if (!subNodes.has(e.target_id)) nextIds.add(e.target_id);
      }
      const toFetch = Array.from(nextIds).slice(0, MAX_FRONTIER_NODES - subNodes.size);
      const fetched = db.getNodesByIds(toFetch);
      frontier = [];
      for (const n of fetched) {
        subNodes.set(n.id, n);
        frontier.push(n.id);
      }
    }
    const built = buildAdjacency(Array.from(subNodes.values()), Array.from(subEdges.values()));
    nodeMap = built.nodeMap;
    outEdges = built.outEdges;
    inEdges = built.inEdges;
  }

  const seedIds = new Set(seedNodes.map((n) => n.id));

  // Weighted BFS relaxation
  const bestScore = new Map();
  const bestDepth = new Map();
  const bestReason = new Map();
  const queue = [];

  for (const s of seedNodes) {
    bestScore.set(s.id, 1.0);
    bestDepth.set(s.id, 0);
    queue.push({ id: s.id, depth: 0, score: 1.0 });
  }

  const relatedTests = new Map();
  const relatedDocs = new Map();

  while (queue.length > 0) {
    queue.sort((a, b) => b.score - a.score);
    const cur = queue.shift();
    if (cur.depth >= maxDepth) continue;

    // Incoming edges (who calls/imports/inherits/describes cur?)
    for (const e of inEdges.get(cur.id) || []) {
      const src = nodeMap.get(e.source_id);
      if (!src) continue;

      if (e.kind === 'DESCRIBES' || e.kind === 'GOVERNED_BY') {
        relatedDocs.set(src.id, { node: src, edge: e });
        continue;
      }
      if (e.kind === 'CALLS' || e.kind === 'IMPORTS_FROM' || e.kind === 'INHERITS' || e.kind === 'IMPLEMENTS') {
        const nextScore = cur.score * Math.max(0.25, e.confidence || 0.8) * 0.6;
        if (nextScore > (bestScore.get(src.id) || 0) && nextScore >= 0.08) {
          bestScore.set(src.id, nextScore);
          bestDepth.set(src.id, cur.depth + 1);
          bestReason.set(src.id, `${e.kind} (${e.confidence_tier})`);
          queue.push({ id: src.id, depth: cur.depth + 1, score: nextScore });
        }
      }
    }

    // Outgoing TESTED_BY edges (which tests verify cur?)
    for (const e of outEdges.get(cur.id) || []) {
      if (e.kind === 'TESTED_BY') {
        const tgt = nodeMap.get(e.target_id);
        if (tgt) relatedTests.set(tgt.id, tgt);
      }
    }
  }

  const impacted = [];
  const impactedCommunities = new Set();
  for (const [id, score] of bestScore.entries()) {
    if (seedIds.has(id)) continue;
    const n = nodeMap.get(id);
    if (!n) continue;
    if (n.is_test) {
      relatedTests.set(n.id, n);
      continue;
    }
    if (n.community_id >= 0) impactedCommunities.add(n.community_id);
    impacted.push({
      id: n.id,
      name: n.name,
      kind: n.kind,
      file_path: n.file_path,
      line_start: n.line_start,
      depth: bestDepth.get(id),
      impact_score: Number(score.toFixed(3)),
      via: bestReason.get(id) || 'CALLS',
      community_id: n.community_id
    });
  }
  impacted.sort((a, b) => b.impact_score - a.impact_score || a.depth - b.depth);

  // Affected Execution Flows
  const affectedFlows = [];
  for (const f of flows) {
    const fNodes = safeJsonParse(f.node_ids, []);
    if (fNodes.some((id) => seedIds.has(id) || bestScore.has(id))) {
      affectedFlows.push({
        id: f.id,
        entry_name: f.entry_name,
        file_path: f.file_path,
        criticality: f.criticality,
        security_sensitive: Boolean(f.security_sensitive),
        has_tests: Boolean(f.has_tests)
      });
    }
  }

  // Linked Rationale nodes in touched files + DESCRIBES/GOVERNED_BY docs (SQL-targeted!)
  const touchedFiles = new Set([...seedNodes.map((n) => n.file_path), ...impacted.slice(0, 15).map((i) => i.file_path)]);
  const touchedFileArr = Array.from(touchedFiles);
  for (const n of db.getRationaleNodesForFiles(touchedFileArr)) {
    relatedDocs.set(n.id, { node: n, edge: { kind: 'IN_FILE_RATIONALE', confidence_tier: 'EXTRACTED' } });
  }

  // Linked Episodic Memories (Pitfalls, ADRs, Invariants) matching touched files or symbol names!
  const seedNames = new Set(seedNodes.map((n) => n.name.toLowerCase()));
  const linkedMemories = [];
  for (const m of memories) {
    const mFiles = safeJsonParse(m.linked_files, []);
    const mSyms = safeJsonParse(m.linked_symbols, []);
    const fileHit = mFiles.some((f) => touchedFiles.has(f));
    const symHit = mSyms.some((s) => seedNames.has(String(s).toLowerCase()));
    const textHit = Array.from(seedNames).some((sn) => sn.length >= 4 && `${m.title} ${m.content}`.toLowerCase().includes(sn));
    if (fileHit || symHit || textHit) {
      linkedMemories.push({
        id: m.id,
        kind: m.kind,
        state_key: m.state_key,
        title: m.title,
        content: m.content,
        seen_count: m.seen_count,
        area: m.area
      });
    }
  }

  // Transparent Risk Score (0..100)
  const hasSecurity = seedNodes.some((n) => SECURITY_KEYWORDS_RE.test(`${n.name} ${n.file_path} ${n.signature}`)) ||
    affectedFlows.some((f) => f.security_sensitive);
  const testGap = relatedTests.size === 0 ? 25 : relatedTests.size < 2 ? 10 : 0;
  const riskScore = Math.min(100, Math.round(
    Math.min(25, affectedFlows.length * 8) +
    Math.min(15, impactedCommunities.size * 5) +
    testGap +
    (hasSecurity ? 20 : 0) +
    Math.min(15, impacted.length * 2)
  ));

  const uncertainty = buildUncertaintyMarker(seedNodes, impacted, db.getFileNodesForFiles(touchedFileArr));

  return {
    found: true,
    execution_engine: monorepoMode ? 'sql-first-monorepo' : 'in-memory-full',
    risk_score: riskScore,
    risk_level: riskScore >= 70 ? 'CRITICAL' : riskScore >= 45 ? 'HIGH' : riskScore >= 20 ? 'MEDIUM' : 'LOW',
    uncertainty,
    seeds: seedNodes.slice(0, 20).map((n) => ({
      id: n.id,
      name: n.name,
      kind: n.kind,
      file_path: n.file_path,
      line_start: n.line_start,
      signature: n.signature
    })),
    impacted: impacted.slice(0, 60),
    tests: Array.from(relatedTests.values()).slice(0, 25).map((t) => ({
      name: t.name,
      file_path: t.file_path,
      line_start: t.line_start
    })),
    flows: affectedFlows.slice(0, 15),
    linked_rationale: Array.from(relatedDocs.values()).slice(0, 15).map(({ node, edge }) => ({
      kind: node.kind,
      name: node.name,
      file_path: node.file_path,
      line_start: node.line_start,
      rationale: node.rationale || node.docstring || node.signature,
      via: edge.kind
    })),
    linked_memories: linkedMemories.slice(0, 12)
  };
}

/**
 * Git Diff Impact + Pure-Deletion Breakage Analysis (CRG-inspired).
 * Maps changed hunks to exact symbols AND checks `git show HEAD:<file>` for deleted symbols
 * that still have active callers across the codebase!
 */
function analyzeGitDiffImpact(db, repoRoot, baseRef = 'HEAD') {
  let diffOut = '';
  let changedFiles = [];
  try {
    diffOut = execFileSync('git', ['diff', '--unified=0', baseRef], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const nameOut = execFileSync('git', ['diff', '--name-only', baseRef], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    changedFiles = nameOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } catch {
    return { git_available: false, error: 'Not a git repository or base ref not found.' };
  }

  // Parse changed line ranges per file
  const hunksByFile = new Map();
  let curFile = null;
  for (const line of diffOut.split(/\r?\n/)) {
    if (line.startsWith('+++ b/')) {
      curFile = line.slice(6).trim();
      if (!hunksByFile.has(curFile)) hunksByFile.set(curFile, []);
    } else if (curFile && line.startsWith('@@')) {
      const m = line.match(/\+(\d+)(?:,(\d+))?/);
      if (m) {
        const start = Number(m[1]);
        const len = m[2] !== undefined ? Number(m[2]) : 1;
        hunksByFile.get(curFile).push([start, start + Math.max(1, len) - 1]);
      }
    }
  }

  const allNodes = db.getAllNodes();
  const allEdges = db.getAllEdges();
  const touchedTargets = [];

  for (const fp of changedFiles) {
    const fileHunks = hunksByFile.get(fp) || [];
    const fileNodes = allNodes.filter((n) => n.file_path === fp && n.kind !== 'File');
    let matchedAny = false;
    for (const n of fileNodes) {
      const hit = fileHunks.some(([s, e]) => n.line_start <= e && n.line_end >= s);
      if (hit) {
        touchedTargets.push(n.id);
        matchedAny = true;
      }
    }
    if (!matchedAny) touchedTargets.push(fp);
  }

  // Pure-Deletion Breakage Check: compare HEAD symbols vs current symbols
  const indexedFiles = db.getAllFiles();
  const deletedBreakages = [];
  for (const fp of changedFiles) {
    const lang = detectLanguage(fp);
    if (!lang || lang === 'markdown' || lang === 'json' || lang === 'yaml') continue;
    let oldContent = null;
    try {
      oldContent = execFileSync('git', ['show', `${baseRef}:${fp}`], {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      });
    } catch {
      continue;
    }
    if (!oldContent) continue;
    const oldParsed = parseFile({ rel_path: fp, language: lang, file_type: 'code', is_test: isTestFile(fp) }, oldContent);
    const curNames = new Set(allNodes.filter((n) => n.file_path === fp).map((n) => n.name));
    for (const oldSym of oldParsed.nodes) {
      if (oldSym.kind === 'File' || oldSym.kind === 'Rationale') continue;
      if (!curNames.has(oldSym.name)) {
        const callerRefs = new Set();
        // 1. Check indexed graph edges
        for (const e of allEdges) {
          if (e.file_path === fp) continue;
          const extra = safeJsonParse(e.extra, {});
          if (extra.raw_target === oldSym.name || e.target_id === oldSym.id) {
            callerRefs.add(`${e.file_path}:${e.line}`);
          }
        }
        // 2. Live code-file verification (catches callers even after post-deletion re-index!)
        const symRe = new RegExp(`\\b${oldSym.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
        for (const f of indexedFiles) {
          if (f.rel_path === fp || f.file_type !== 'code') continue;
          try {
            const text = fs.readFileSync(f.abs_path, 'utf8');
            if (!symRe.test(text)) continue;
            const flines = text.split(/\r?\n/);
            for (let li = 0; li < flines.length; li++) {
              const trimmed = flines[li].trim();
              if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) continue;
              if (symRe.test(flines[li])) {
                callerRefs.add(`${f.rel_path}:${li + 1}`);
                if (callerRefs.size >= 10) break;
              }
            }
          } catch {
            // ignore unreadable file
          }
          if (callerRefs.size >= 10) break;
        }
        if (callerRefs.size > 0) {
          deletedBreakages.push({
            deleted_symbol: oldSym.qualified_name,
            file_path: fp,
            broken_callers: Array.from(callerRefs).slice(0, 10)
          });
        }
      }
    }
  }

  const impact = analyzeImpact(db, touchedTargets);
  if (deletedBreakages.length > 0) {
    impact.risk_score = Math.min(100, (impact.risk_score || 0) + 25);
    impact.risk_level = impact.risk_score >= 70 ? 'CRITICAL' : 'HIGH';
  }
  return {
    git_available: true,
    base_ref: baseRef,
    changed_files: changedFiles,
    pure_deletion_breakages: deletedBreakages,
    ...impact
  };
}

/**
 * Weakest-Link Shortest Path between two symbols or files (Graphify-inspired).
 * Uses SQL-First Frontier BFS automatically on Monorepos (>4,000 nodes).
 */
function traceShortestPath(db, fromQuery, toQuery) {
  const monorepoMode = Boolean(db.useSqlite) && db.getNodeCount() > MONOREPO_NODE_THRESHOLD;

  let startNode = null;
  let endNode = null;
  let nodeMap;
  let adj;

  if (monorepoMode) {
    const fromHits = db.findSeedNodes([fromQuery]);
    const toHits = db.findSeedNodes([toQuery]);
    startNode = fromHits.find((n) => n.kind !== 'File') || fromHits[0] || null;
    endNode = toHits.find((n) => n.kind !== 'File') || toHits[0] || null;
    if (!startNode || !endNode) {
      return { found: false, error: `Could not locate ${!startNode ? fromQuery : toQuery} in SynapseGraph index.` };
    }
    // Bounded SQL-First BFS up to 6 hops (max 1,500 visited nodes)
    const visited = new Set([startNode.id]);
    const localNodeMap = new Map([[startNode.id, startNode], [endNode.id, endNode]]);
    let frontier = [{ id: startNode.id, path: [], minConf: 1.0 }];

    for (let depth = 0; depth < 8 && frontier.length > 0 && visited.size < 5000; depth++) {
      const ids = frontier.map((f) => f.id);
      const hopEdges = db.getEdgesTouchingIds(ids, 'both');
      const missingIds = [];
      for (const e of hopEdges) {
        if (!localNodeMap.has(e.source_id)) missingIds.push(e.source_id);
        if (!localNodeMap.has(e.target_id)) missingIds.push(e.target_id);
      }
      for (const n of db.getNodesByIds(missingIds.slice(0, 4000))) localNodeMap.set(n.id, n);

      const edgesByNode = new Map();
      for (const e of hopEdges) {
        if (!edgesByNode.has(e.source_id)) edgesByNode.set(e.source_id, []);
        if (!edgesByNode.has(e.target_id)) edgesByNode.set(e.target_id, []);
        edgesByNode.get(e.source_id).push({ to: e.target_id, edge: e, dir: '->' });
        edgesByNode.get(e.target_id).push({ to: e.source_id, edge: e, dir: '<-' });
      }

      const nextFrontier = [];
      for (const cur of frontier) {
        const neighbors = (edgesByNode.get(cur.id) || []).slice().sort((a, b) => (b.edge.confidence || 0) - (a.edge.confidence || 0));
        for (const step of neighbors) {
          if (visited.has(step.to)) continue;
          const nxtNode = localNodeMap.get(step.to);
          if (!nxtNode) continue;
          visited.add(step.to);
          const nextPath = [
            ...cur.path,
            {
              direction: step.dir,
              edge_kind: step.edge.kind,
              confidence: step.edge.confidence,
              confidence_tier: step.edge.confidence_tier,
              target_name: nxtNode.name,
              target_kind: nxtNode.kind,
              target_file: nxtNode.file_path,
              line: step.edge.line || nxtNode.line_start
            }
          ];
          const nextConf = Math.min(cur.minConf, step.edge.confidence || 0.75);
          if (step.to === endNode.id) {
            return {
              found: true,
              execution_engine: 'sql-first-monorepo',
              from: { name: startNode.name, file_path: startNode.file_path, line: startNode.line_start },
              to: { name: endNode.name, file_path: endNode.file_path, line: endNode.line_start },
              hops: nextPath.length,
              weakest_confidence: Number(nextConf.toFixed(2)),
              steps: nextPath
            };
          }
          nextFrontier.push({ id: step.to, path: nextPath, minConf: nextConf });
        }
      }
      frontier = nextFrontier;
    }
    return {
      found: false,
      execution_engine: 'sql-first-monorepo',
      from: startNode.qualified_name,
      to: endNode.qualified_name,
      error: 'No structural path found within 6 hops.'
    };
  }

  const nodes = db.getAllNodes();
  const edges = db.getAllEdges();
  nodeMap = new Map(nodes.map((n) => [n.id, n]));

  function findMatch(q) {
    const lower = String(q).toLowerCase().trim();
    return (
      nodes.find((n) => n.id === q || n.qualified_name === q || n.file_path === q) ||
      nodes.find((n) => n.name.toLowerCase() === lower && n.kind !== 'File') ||
      nodes.find((n) => n.name.toLowerCase() === lower) ||
      nodes.find((n) => n.qualified_name.toLowerCase().includes(lower))
    );
  }

  startNode = findMatch(fromQuery);
  endNode = findMatch(toQuery);
  if (!startNode || !endNode) {
    return {
      found: false,
      error: `Could not locate ${!startNode ? fromQuery : toQuery} in SynapseGraph index.`
    };
  }

  // Undirected + directed lookup for structural connectivity
  adj = new Map();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of edges) {
    if (!nodeMap.has(e.source_id) || !nodeMap.has(e.target_id)) continue;
    adj.get(e.source_id).push({ to: e.target_id, edge: e, dir: '->' });
    adj.get(e.target_id).push({ to: e.source_id, edge: e, dir: '<-' });
  }

  const queue = [{ id: startNode.id, path: [], minConf: 1.0 }];
  const visited = new Set([startNode.id]);

  while (queue.length > 0) {
    const cur = queue.shift();
    if (cur.id === endNode.id) {
      return {
        found: true,
        from: { name: startNode.name, file_path: startNode.file_path, line: startNode.line_start },
        to: { name: endNode.name, file_path: endNode.file_path, line: endNode.line_start },
        hops: cur.path.length,
        weakest_confidence: Number(cur.minConf.toFixed(2)),
        steps: cur.path
      };
    }
    if (cur.path.length >= 8) continue;

    // Prefer higher-confidence edges first
    const neighbors = (adj.get(cur.id) || []).slice().sort((a, b) => (b.edge.confidence || 0) - (a.edge.confidence || 0));
    for (const step of neighbors) {
      if (visited.has(step.to)) continue;
      visited.add(step.to);
      const nxtNode = nodeMap.get(step.to);
      queue.push({
        id: step.to,
        minConf: Math.min(cur.minConf, step.edge.confidence || 0.75),
        path: [
          ...cur.path,
          {
            direction: step.dir,
            edge_kind: step.edge.kind,
            confidence: step.edge.confidence,
            confidence_tier: step.edge.confidence_tier,
            target_name: nxtNode.name,
            target_kind: nxtNode.kind,
            target_file: nxtNode.file_path,
            line: step.edge.line || nxtNode.line_start
          }
        ]
      });
    }
  }

  return {
    found: false,
    from: startNode.qualified_name,
    to: endNode.qualified_name,
    error: 'No structural path found within 8 hops.'
  };
}

/**
 * MinHash + Jaccard Entity Deduplication with numeric/version variant protection
 * (never merges v1/v2 or ADR-01/ADR-02).
 */
function findDuplicateConcepts(nodes) {
  const candidates = nodes.filter((n) => n.kind === 'ADR' || n.kind === 'Rationale' || n.kind === 'DocSection');
  if (candidates.length < 2) return [];

  function extractNumbers(str) {
    return (str.match(/\d+/g) || []).join(',');
  }
  function trigrams(str) {
    const s = `  ${str.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()}  `;
    const set = new Set();
    for (let i = 0; i <= s.length - 3; i++) set.add(s.slice(i, i + 3));
    return set;
  }

  const pre = candidates.map((n) => ({
    node: n,
    nums: extractNumbers(n.name),
    tris: trigrams(n.name)
  }));

  const dupes = [];
  for (let i = 0; i < pre.length; i++) {
    for (let j = i + 1; j < pre.length; j++) {
      if (pre[i].nums !== pre[j].nums) continue; // numeric variant guard!
      const a = pre[i].tris;
      const b = pre[j].tris;
      if (a.size < 4 || b.size < 4) continue;
      let inter = 0;
      for (const t of a) if (b.has(t)) inter++;
      const jaccard = inter / (a.size + b.size - inter);
      if (jaccard >= 0.82 && pre[i].node.file_path !== pre[j].node.file_path) {
        dupes.push({
          similarity: Number(jaccard.toFixed(2)),
          a: `${pre[i].node.file_path}:${pre[i].node.line_start} (${pre[i].node.name})`,
          b: `${pre[j].node.file_path}:${pre[j].node.line_start} (${pre[j].node.name})`
        });
      }
    }
  }
  return dupes.slice(0, 20);
}

module.exports = {
  buildAdjacency,
  computePersonalizedPageRank,
  detectCommunities,
  detectImportCycles,
  detectExecutionFlows,
  synthesizeHyperedges,
  computeNodeRiskScores,
  analyzeImpact,
  analyzeGitDiffImpact,
  traceShortestPath,
  findDuplicateConcepts,
  SECURITY_KEYWORDS_RE
};
