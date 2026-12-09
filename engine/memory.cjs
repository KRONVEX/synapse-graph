'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { stableId, sha256, safeJsonParse } = require('./db.cjs');
const { detectImportCycles, findDuplicateConcepts } = require('./graph-algo.cjs');

const ALLOWED_KINDS = new Set(['pitfall', 'decision', 'lesson', 'invariant', 'preference']);

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'general';
}

/**
 * Automatically link a memory entry to matching files and code symbols in the live graph.
 */
function autoLinkMemory(db, title, content, explicitFiles = [], explicitSymbols = []) {
  const nodes = db.getAllNodes();
  const files = db.getAllFiles();
  const text = `${title}\n${content}`;
  const textLower = text.toLowerCase();

  const linkedFiles = new Set(explicitFiles.map((f) => String(f).replace(/\\/g, '/')));
  const linkedSymbols = new Set(explicitSymbols.map((s) => String(s)));

  for (const f of files) {
    const base = path.posix.basename(f.rel_path).toLowerCase();
    if (textLower.includes(f.rel_path.toLowerCase()) || (base.length >= 6 && textLower.includes(base))) {
      linkedFiles.add(f.rel_path);
    }
  }

  for (const n of nodes) {
    if (n.kind === 'File' || n.kind === 'DocSection' || n.kind === 'ConfigKey') continue;
    if (n.name.length >= 5 && new RegExp(`\\b${n.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text)) {
      linkedSymbols.add(n.name);
      linkedFiles.add(n.file_path);
    }
  }

  return {
    linked_files: Array.from(linkedFiles).slice(0, 20),
    linked_symbols: Array.from(linkedSymbols).slice(0, 25)
  };
}

/**
 * Detect contradictions across active memories (polarity flips or numeric/port/version mismatches).
 */
function detectMemoryConflicts(db) {
  const active = db.getAllMemories(false);
  const conflicts = [];
  const now = new Date().toISOString();

  const POSITIVE_RE = /\b(always|allow|must|require|use|enable|prefer|keep)\b/gi;
  const NEGATIVE_RE = /\b(never|avoid|do not|don't|forbid|disable|ban|disallow|prohibit|stop using|remove)\b/gi;

  function scorePolarity(title, content) {
    const tPos = (title.match(POSITIVE_RE) || []).length * 2;
    const tNeg = (title.match(NEGATIVE_RE) || []).length * 2;
    const cPos = (content.match(POSITIVE_RE) || []).length;
    const cNeg = (content.match(NEGATIVE_RE) || []).length;
    const pos = tPos + cPos;
    const neg = tNeg + cNeg;
    if (neg > pos && neg >= 2) return -1;
    if (pos > neg && pos >= 2) return 1;
    if (tNeg > 0 && tPos === 0) return -1;
    if (tPos > 0 && tNeg === 0) return 1;
    return 0;
  }

  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i];
      const b = active[j];
      if (a.state_key === b.state_key) continue;

      const symsA = new Set(safeJsonParse(a.linked_symbols, []));
      const symsB = new Set(safeJsonParse(b.linked_symbols, []));
      const sharedSyms = Array.from(symsA).filter((s) => symsB.has(s));

      const sameArea = a.area && b.area && a.area === b.area && a.area !== 'general';
      if (sharedSyms.length === 0 && !sameArea) continue;

      const textA = `${a.title} ${a.content}`;
      const textB = `${b.title} ${b.content}`;

      const polA = scorePolarity(a.title, a.content);
      const polB = scorePolarity(b.title, b.content);

      if (polA !== 0 && polB !== 0 && polA !== polB) {
        // Check token overlap to avoid unrelated rules in the same area
        const wordsA = new Set(textA.toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) || []);
        const wordsB = new Set(textB.toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) || []);
        let overlap = 0;
        for (const w of wordsA) if (wordsB.has(w)) overlap++;
        if (overlap >= 3 || sharedSyms.length > 0) {
          const subject = sharedSyms[0] || a.area;
          conflicts.push({
            id: stableId('conflict', `mem:${a.id}:${b.id}`),
            kind: 'memory_contradiction',
            severity: 'high',
            subject,
            description: `Opposing directives on "${subject}": [${a.state_key}] "${a.title}" vs [${b.state_key}] "${b.title}"`,
            source_a: a.state_key,
            source_b: b.state_key,
            detected_at: now,
            resolved: false
          });
        }
      }
    }
  }
  return conflicts;
}

/**
 * Persist an episodic memory entry with:
 * - Deterministic state_key normalization
 * - Automatic recurrence counting (seen_count++) when identical
 * - Automatic state_key supersession when an updated truth replaces an old one
 * - Automatic Tri-Layer linking to files & symbols
 * - Automatic FactConflict scan
 */
function rememberEntry(db, payload) {
  const kind = ALLOWED_KINDS.has(payload.kind) ? payload.kind : 'lesson';
  const area = slugify(payload.area || 'general');
  const title = String(payload.title || '').trim();
  const content = String(payload.content || '').trim();
  if (!title || !content) {
    throw new Error('Both title and content are required to store a SynapseGraph memory.');
  }

  const stateKey = payload.state_key
    ? String(payload.state_key).trim().toLowerCase()
    : `${kind}:${area}:${slugify(title)}`;

  const now = new Date().toISOString();
  const { linked_files, linked_symbols } = autoLinkMemory(
    db,
    title,
    content,
    payload.linked_files || [],
    payload.linked_symbols || []
  );

  const tags = Array.from(new Set([
    kind,
    area,
    ...(payload.tags || []).map((t) => slugify(t))
  ]));

  const existingActive = db.getAllMemories(false).filter((m) => m.state_key === stateKey);
  const contentSig = sha256(content.toLowerCase().replace(/\s+/g, ' '));

  // If identical active entry exists -> corroborate (increment seen_count)
  for (const prev of existingActive) {
    const prevSig = sha256(prev.content.toLowerCase().replace(/\s+/g, ' '));
    if (prevSig === contentSig) {
      const updated = {
        ...prev,
        seen_count: (prev.seen_count || 1) + 1,
        confidence: Math.min(0.99, Number(((prev.confidence || 0.9) + 0.03).toFixed(2))),
        linked_files,
        linked_symbols,
        tags,
        updated_at: now
      };
      db.upsertMemory(updated);
      return { action: 'corroborated', entry: updated, superseded: [] };
    }
  }

  // Otherwise create new active entry and supersede older active entries with same state_key
  const newId = stableId('mem', `${stateKey}:${now}:${contentSig.slice(0, 8)}`);
  const supersededIds = [];
  for (const prev of existingActive) {
    db.upsertMemory({
      ...prev,
      status: 'superseded',
      superseded_by: newId,
      updated_at: now
    });
    supersededIds.push(prev.id);
  }

  const entry = {
    id: newId,
    kind,
    state_key: stateKey,
    title,
    content,
    area,
    status: 'active',
    superseded_by: '',
    seen_count: 1,
    confidence: payload.confidence ?? 0.9,
    linked_files,
    linked_symbols,
    tags,
    created_at: now,
    updated_at: now
  };
  db.upsertMemory(entry);

  // Refresh conflicts
  const memConflicts = detectMemoryConflicts(db);
  const existingNonMem = db.getAllConflicts().filter((c) => c.kind !== 'memory_contradiction');
  db.replaceConflicts([...existingNonMem, ...memConflicts]);

  return {
    action: supersededIds.length > 0 ? 'superseded_and_created' : 'created',
    entry,
    superseded: supersededIds,
    conflicts_detected: memConflicts.length
  };
}

/**
 * Cognee-inspired pure-JS Coding Trace Distiller.
 * Segments raw agent/terminal logs into `explore` / `verify` / `change` phases,
 * pairs repeated errors with subsequent fixing commands/edits, and mints deterministic `pitfall:` memories.
 */
function distillCodingTrace(db, traceText, area = 'workflow') {
  const lines = String(traceText || '').split(/\r?\n/);
  const events = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let phase = 'explore';
    if (/\b(edit|write|patch|apply|fix|commit|update|replace|refactor)\b/i.test(line)) phase = 'change';
    else if (/\b(test|verify|check|build|lint|assert|exit code|pass|fail|error|exception)\b/i.test(line)) phase = 'verify';

    const errMatch = line.match(/\b(TypeError|ReferenceError|SyntaxError|EPERM|ENOENT|ERR_[A-Z_]+|Error|Exception|FAILED|AssertionError)\b[:\s-]*(.{6,140})/i);
    if (errMatch) {
      events.push({ index: i, phase: 'error', errType: errMatch[1], detail: errMatch[2].trim(), raw: line });
    } else {
      events.push({ index: i, phase, raw: line });
    }
  }

  const distilled = [];
  for (let i = 0; i < events.length; i++) {
    if (events[i].phase !== 'error') continue;
    // Look ahead for a subsequent 'change' or 'pass/fixed' line within 12 events
    let fixLine = null;
    for (let j = i + 1; j < Math.min(events.length, i + 12); j++) {
      if (events[j].phase === 'change' || /\b(fixed|resolved|passed|succeeded|exit code 0)\b/i.test(events[j].raw)) {
        fixLine = events[j].raw;
        break;
      }
    }
    const errSlug = slugify(`${events[i].errType}-${events[i].detail.slice(0, 32)}`);
    const stateKey = `pitfall:${slugify(area)}:${errSlug}`;
    const title = `${events[i].errType}: ${events[i].detail.slice(0, 72)}`;
    const content = fixLine
      ? `Observed error: ${events[i].raw}\nVerified resolution: ${fixLine}`
      : `Observed recurring error during verification: ${events[i].raw}`;

    const res = rememberEntry(db, {
      kind: 'pitfall',
      state_key: stateKey,
      title,
      content,
      area,
      tags: ['distilled', events[i].errType.toLowerCase()]
    });
    distilled.push({ action: res.action, state_key: stateKey, title });
  }

  return { events_scanned: events.length, pitfalls_distilled: distilled.length, items: distilled };
}

/**
 * SynapseGraph Doc-Code Drift Radar + Full Architectural Health Audit (`doctor`).
 */
function runDoctor(db, repoRoot) {
  const nodes = db.getAllNodes();
  const edges = db.getAllEdges();
  const chunks = db.getAllChunks();
  const memories = db.getAllMemories(false);
  const files = db.getAllFiles();
  const now = new Date().toISOString();

  const knownSymbols = new Set(nodes.map((n) => n.name));
  const knownFiles = new Set(files.map((f) => f.rel_path));
  const knownBasenames = new Set(files.map((f) => path.posix.basename(f.rel_path)));

  // 1. Doc-Code Drift Radar: find backticked file paths or code symbols in docs that no longer exist
  const docDrift = [];
  const fileRefRe = /`([A-Za-z0-9_./-]+\.(?:js|cjs|mjs|ts|tsx|py|go|rs|java|kt|cs|php|rb|sql|yaml|yml|json|md))`/g;
  for (const c of chunks) {
    fileRefRe.lastIndex = 0;
    let m;
    while ((m = fileRefRe.exec(c.content)) !== null) {
      const ref = m[1].replace(/^\.\//, '');
      if (ref.includes('*') || ref.includes('<') || ref.startsWith('http')) continue;
      const base = path.posix.basename(ref);
      const existsInRepo = knownFiles.has(ref) || knownBasenames.has(base) || fs.existsSync(path.join(repoRoot, ref));
      if (!existsInRepo) {
        docDrift.push({
          doc_file: c.file_path,
          line: c.line_start,
          breadcrumbs: c.breadcrumbs,
          missing_reference: ref
        });
      }
    }
  }

  // Also check memory entries pointing to deleted files/symbols
  const memoryDrift = [];
  for (const m of memories) {
    const mFiles = safeJsonParse(m.linked_files, []);
    for (const mf of mFiles) {
      if (!knownFiles.has(mf) && !fs.existsSync(path.join(repoRoot, mf))) {
        memoryDrift.push({
          state_key: m.state_key,
          title: m.title,
          missing_file: mf
        });
      }
    }
  }

  // 2. Import Cycles (Tarjan SCC)
  const importCycles = detectImportCycles(nodes, edges);

  // 3. Untested High-Risk Hotspots
  const testedIds = new Set(edges.filter((e) => e.kind === 'TESTED_BY').map((e) => e.source_id));
  const untestedHotspots = nodes
    .filter((n) => !n.is_test && (n.kind === 'Function' || n.kind === 'Class' || n.kind === 'Endpoint') && (n.risk_score || 0) >= 35 && !testedIds.has(n.id))
    .sort((a, b) => (b.risk_score - a.risk_score) || (b.pagerank - a.pagerank))
    .slice(0, 15)
    .map((n) => ({
      name: n.name,
      kind: n.kind,
      file_path: n.file_path,
      line: n.line_start,
      risk_score: n.risk_score,
      pagerank: Number((n.pagerank || 0).toFixed(1))
    }));

  // 4. Isolated / Potentially Dead Production Symbols
  const degree = new Map();
  for (const e of edges) {
    if (e.kind === 'CONTAINS') continue;
    degree.set(e.source_id, (degree.get(e.source_id) || 0) + 1);
    degree.set(e.target_id, (degree.get(e.target_id) || 0) + 1);
  }
  const isolatedSymbols = nodes
    .filter((n) => {
      if (n.is_test || n.kind !== 'Function') return false;
      const mods = safeJsonParse(n.modifiers, []);
      if (Array.isArray(mods) && (mods.includes('export') || mods.includes('entrypoint'))) return false;
      if (/^(main|init|constructor|toString|render|setup|teardown)$/i.test(n.name)) return false;
      return (degree.get(n.id) || 0) === 0;
    })
    .slice(0, 20)
    .map((n) => ({ name: n.name, file_path: n.file_path, line: n.line_start }));

  // 5. Duplicate Concepts across docs/ADRs
  const duplicateConcepts = findDuplicateConcepts(nodes);

  // 6. FactConflicts (Memory contradictions + severe doc drift)
  const memConflicts = detectMemoryConflicts(db);
  const driftConflicts = docDrift.slice(0, 10).map((d) => ({
    id: stableId('conflict', `drift:${d.doc_file}:${d.missing_reference}`),
    kind: 'doc_code_drift',
    severity: 'medium',
    subject: d.missing_reference,
    description: `Document ${d.doc_file}:${d.line} references "${d.missing_reference}" which does not exist in codebase.`,
    source_a: `${d.doc_file}:${d.line}`,
    source_b: 'codebase_index',
    detected_at: now,
    resolved: false
  }));
  const allConflicts = [...memConflicts, ...driftConflicts];
  db.replaceConflicts(allConflicts);

  // Overall Architecture Health Score (0..100)
  const breakingCycles = importCycles.filter((c) => c.cycle_type === 'load_time_breaking').length;
  const penalties =
    breakingCycles * 12 +
    memConflicts.length * 10 +
    Math.min(20, docDrift.length * 3) +
    Math.min(25, untestedHotspots.length * 2) +
    Math.min(10, memoryDrift.length * 4);
  const healthScore = Math.max(0, Math.min(100, 100 - penalties));

  return {
    health_score: healthScore,
    grade: healthScore >= 85 ? 'A' : healthScore >= 70 ? 'B' : healthScore >= 55 ? 'C' : 'D',
    stats: db.getStats(),
    import_cycles: importCycles,
    untested_hotspots: untestedHotspots,
    doc_code_drift: docDrift.slice(0, 20),
    memory_drift: memoryDrift.slice(0, 15),
    memory_conflicts: memConflicts,
    duplicate_concepts: duplicateConcepts,
    isolated_symbols: isolatedSymbols,
    known_symbols_count: knownSymbols.size
  };
}

module.exports = {
  rememberEntry,
  distillCodingTrace,
  detectMemoryConflicts,
  runDoctor,
  slugify
};
