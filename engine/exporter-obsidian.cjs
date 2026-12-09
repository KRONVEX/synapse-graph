'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { safeJsonParse } = require('./db.cjs');

/**
 * Deterministic 16-char lowercase hex ID per JSON Canvas Spec 1.0 & obsidian-skills convention.
 */
function canvasHexId(seed) {
  return crypto.createHash('sha256').update(String(seed), 'utf8').digest('hex').slice(0, 16);
}

function safeFileSlug(str) {
  return String(str || 'item')
    .replace(/[<>:"/\\|?*]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 72) || 'item';
}

function yamlEscape(val) {
  const s = String(val ?? '').replace(/\r?\n/g, ' ').trim();
  if (/[:#[\]{},&*!|>'"%@`-]|^\s|\s$/.test(s) || s === '') {
    return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return s;
}

/**
 * Export a full, native Obsidian Vault featuring:
 * 1. Obsidian Flavored Markdown (`[[wikilinks]]`, `![[embeds]]`, YAML frontmatter, Callouts)
 * 2. `ARCHITECTURE.canvas` — valid JSON Canvas Spec 1.0 with auto-laid-out Community Groups, Cards & Labeled Edges
 * 3. Three live Obsidian Bases (`.base`) files: Risk-Hotspots.base, Memory-and-Pitfalls.base, Architecture-Modules.base
 */
function exportObsidianVault(db, repoRoot, vaultDir) {
  const outRoot = path.resolve(vaultDir);
  const dirs = ['Communities', 'Modules', 'Memory', 'Flows'];
  for (const d of dirs) fs.mkdirSync(path.join(outRoot, d), { recursive: true });

  const stats = db.getStats();
  const nodes = db.getAllNodes();
  const edges = db.getAllEdges();
  const communities = db.getAllCommunities();
  const flows = db.getAllFlows();
  const memories = db.getAllMemories(true);
  const conflicts = db.getAllConflicts();
  const repoName = path.basename(repoRoot);

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const testedIds = new Set(edges.filter((e) => e.kind === 'TESTED_BY').map((e) => e.source_id));

  // Group nodes by file_path for Module notes
  const byFile = new Map();
  for (const n of nodes) {
    if (!byFile.has(n.file_path)) byFile.set(n.file_path, []);
    byFile.get(n.file_path).push(n);
  }

  // Build file-level note metadata
  const moduleMeta = new Map();
  const fileNotesWritten = [];
  const allFilePaths = Array.from(byFile.keys()).sort();

  for (const fp of allFilePaths) {
    const fileNodes = byFile.get(fp);
    const fileNode = fileNodes.find((n) => n.kind === 'File' || n.kind === 'Document' || n.kind === 'ADR' || n.kind === 'Config') || fileNodes[0];
    const symbols = fileNodes.filter((n) => n.id !== fileNode.id && n.kind !== 'ConfigKey');
    const maxRisk = fileNodes.reduce((m, n) => Math.max(m, n.risk_score || 0), 0);
    const maxPr = fileNodes.reduce((m, n) => Math.max(m, n.pagerank || 0), 0);
    const hasTests = fileNodes.some((n) => testedIds.has(n.id));
    const commId = fileNode.community_id >= 0 ? fileNode.community_id : 0;
    const noteSlug = safeFileSlug(fp.replace(/\//g, '__'));
    const noteRel = `Modules/${noteSlug}.md`;
    moduleMeta.set(fp, {
      file_path: fp,
      note_rel: noteRel,
      note_link: `Modules/${noteSlug}`,
      title: path.posix.basename(fp),
      language: fileNode.language,
      kind: fileNode.kind,
      community_id: commId,
      risk_score: maxRisk,
      pagerank: Number(maxPr.toFixed(1)),
      symbol_count: symbols.length,
      tested: hasTests,
      is_test: Boolean(fileNode.is_test)
    });
  }

  // Write Community Notes
  const commLinks = new Map();
  for (const c of communities) {
    const cSlug = `C${c.id}-${safeFileSlug(c.name)}`;
    const cRel = `Communities/${cSlug}.md`;
    commLinks.set(c.id, `Communities/${cSlug}`);
    const hubs = safeJsonParse(c.top_hubs, []);
    const langs = safeJsonParse(c.languages, []);
    const commFiles = Array.from(moduleMeta.values()).filter((m) => m.community_id === c.id);

    const md = [
      '---',
      'type: community',
      `community_id: ${c.id}`,
      `title: ${yamlEscape(c.name)}`,
      `cohesion: ${c.cohesion}`,
      `file_count: ${c.file_count}`,
      `node_count: ${c.node_count}`,
      `languages: [${langs.map(yamlEscape).join(', ')}]`,
      'tags: [synapsegraph, community]',
      '---',
      '',
      `# Community C${c.id}: ${c.name}`,
      '',
      `> [!info] Structural Metrics`,
      `> - **Cohesion:** ${Math.round(c.cohesion * 100)}%`,
      `> - **Files:** ${c.file_count} | **Nodes:** ${c.node_count}`,
      `> - **Top Hubs:** ${hubs.map((h) => `\`${h}\``).join(', ') || 'None'}`,
      '',
      '## Modules in this Community',
      ...commFiles.slice(0, 60).map((m) => `- [[${m.note_link}|${m.file_path}]] — Risk **${m.risk_score}**, PR ${m.pagerank}, ${m.symbol_count} symbols`),
      '',
      '---',
      'Back to [[00-MOC-Index|SynapseGraph Index]] | Open [[ARCHITECTURE.canvas]]'
    ].join('\n');

    fs.writeFileSync(path.join(outRoot, cRel), md, 'utf8');
  }

  // Write Module Notes (cap at 250 highest-value files to keep vaults snappy)
  const sortedModules = Array.from(moduleMeta.values())
    .sort((a, b) => (b.pagerank - a.pagerank) || (b.risk_score - a.risk_score) || a.file_path.localeCompare(b.file_path))
    .slice(0, 250);

  for (const mod of sortedModules) {
    const fileNodes = byFile.get(mod.file_path) || [];
    const nodeIds = new Set(fileNodes.map((n) => n.id));
    const outgoingFiles = new Set();
    const incomingFiles = new Set();

    for (const e of edges) {
      if (e.kind === 'CONTAINS') continue;
      if (nodeIds.has(e.source_id)) {
        const tgt = nodeMap.get(e.target_id);
        if (tgt && tgt.file_path !== mod.file_path) outgoingFiles.add(tgt.file_path);
      }
      if (nodeIds.has(e.target_id)) {
        const src = nodeMap.get(e.source_id);
        if (src && src.file_path !== mod.file_path) incomingFiles.add(src.file_path);
      }
    }

    const linkedMems = memories.filter((m) => {
      const lf = safeJsonParse(m.linked_files, []);
      return lf.includes(mod.file_path);
    });

    const commLink = commLinks.get(mod.community_id);
    const md = [
      '---',
      'type: module',
      `file_path: ${yamlEscape(mod.file_path)}`,
      `language: ${yamlEscape(mod.language)}`,
      `node_kind: ${yamlEscape(mod.kind)}`,
      `community_id: ${mod.community_id}`,
      `risk_score: ${mod.risk_score}`,
      `pagerank: ${mod.pagerank}`,
      `symbol_count: ${mod.symbol_count}`,
      `tested: ${mod.tested}`,
      `is_test: ${mod.is_test}`,
      `tags: [synapsegraph, module, ${safeFileSlug(mod.language)}]`,
      '---',
      '',
      `# ${mod.file_path}`,
      '',
      `> [!abstract] Module Profile`,
      `> - **Community:** ${commLink ? `[[${commLink}]]` : `C${mod.community_id}`}`,
      `> - **Risk Score:** ${mod.risk_score}/100 | **PageRank:** ${mod.pagerank} | **Tested:** ${mod.tested ? 'Yes' : 'No'}`,
      '',
      '## Key Symbols',
      ...fileNodes
        .filter((n) => n.kind !== 'File' && n.kind !== 'ConfigKey')
        .slice(0, 40)
        .map((n) => `- **${n.name}** (\`${n.kind}\`, L${n.line_start}-${n.line_end}, Risk ${n.risk_score}) — \`${n.signature.slice(0, 100)}\``),
      '',
      '## Dependencies (Outgoing)',
      ...(outgoingFiles.size > 0
        ? Array.from(outgoingFiles).slice(0, 20).map((f) => {
            const tm = moduleMeta.get(f);
            return tm ? `- [[${tm.note_link}|${f}]]` : `- \`${f}\``;
          })
        : ['- None']),
      '',
      '## Dependents / Callers (Incoming)',
      ...(incomingFiles.size > 0
        ? Array.from(incomingFiles).slice(0, 20).map((f) => {
            const sm = moduleMeta.get(f);
            return sm ? `- [[${sm.note_link}|${f}]]` : `- \`${f}\``;
          })
        : ['- None']),
      ...(linkedMems.length > 0
        ? [
            '',
            '## ⚠️ Linked Episodic Memory & Pitfalls',
            ...linkedMems.map((m) => `> [!warning] ${m.title} (\`${m.state_key}\`)\n> ${m.content.replace(/\n/g, '\n> ')}`)
          ]
        : [])
    ].join('\n');

    fs.writeFileSync(path.join(outRoot, mod.note_rel), md, 'utf8');
    fileNotesWritten.push(mod.note_rel);
  }

  // Write Episodic Memory Notes
  for (const m of memories) {
    const mSlug = safeFileSlug(`${m.kind}-${m.state_key}`);
    const mRel = `Memory/${mSlug}.md`;
    const lf = safeJsonParse(m.linked_files, []);
    const ls = safeJsonParse(m.linked_symbols, []);
    const tags = safeJsonParse(m.tags, []);

    const md = [
      '---',
      'type: memory',
      `memory_kind: ${yamlEscape(m.kind)}`,
      `state_key: ${yamlEscape(m.state_key)}`,
      `title: ${yamlEscape(m.title)}`,
      `area: ${yamlEscape(m.area)}`,
      `status: ${yamlEscape(m.status)}`,
      `seen_count: ${m.seen_count}`,
      `confidence: ${m.confidence}`,
      `updated_at: ${yamlEscape(m.updated_at)}`,
      `tags: [${Array.from(new Set(['synapsegraph', 'memory', ...tags])).map(yamlEscape).join(', ')}]`,
      '---',
      '',
      `# ${m.title}`,
      '',
      `> [!${m.kind === 'pitfall' ? 'danger' : m.kind === 'decision' ? 'tip' : 'note'}] \`${m.state_key}\` (${m.status} · seen ${m.seen_count}x)`,
      `> ${m.content.replace(/\n/g, '\n> ')}`,
      '',
      '## Linked Modules & Symbols',
      ...lf.map((f) => {
        const mod = moduleMeta.get(f);
        return mod ? `- [[${mod.note_link}|${f}]]` : `- \`${f}\``;
      }),
      ...(ls.length > 0 ? [`- Symbols: ${ls.map((s) => `\`${s}\``).join(', ')}`] : [])
    ].join('\n');

    fs.writeFileSync(path.join(outRoot, mRel), md, 'utf8');
  }

  // Write 00-MOC-Index.md (Map of Content)
  const topHotspots = sortedModules.slice().sort((a, b) => b.risk_score - a.risk_score).slice(0, 10);
  const mocLines = [
    '---',
    'type: moc',
    `repo: ${yamlEscape(repoName)}`,
    `generated_at: ${yamlEscape(new Date().toISOString())}`,
    `files: ${stats.files}`,
    `nodes: ${stats.nodes}`,
    `edges: ${stats.edges}`,
    `communities: ${stats.communities}`,
    'tags: [synapsegraph, moc, architecture]',
    '---',
    '',
    `# 🧠 SynapseGraph Knowledge Vault — ${repoName}`,
    '',
    '> [!tip] Live Interactive Views Inside Obsidian',
    '> - Visual Architecture Board: **[[ARCHITECTURE.canvas]]** (JSON Canvas 1.0)',
    '> - Live Database Tables: **[[Risk-Hotspots.base]]** | **[[Architecture-Modules.base]]** | **[[Memory-and-Pitfalls.base]]**',
    '',
    '## Summary Metrics',
    `- **Files Indexed:** ${stats.files} | **Symbols & Nodes:** ${stats.nodes} | **Edges:** ${stats.edges}`,
    `- **Communities:** ${stats.communities} | **Execution Flows:** ${stats.flows} | **Active Memories:** ${stats.active_memories} | **Open Conflicts:** ${conflicts.length}`,
    '',
    '## Architectural Communities',
    ...communities.slice(0, 15).map((c) => `- [[${commLinks.get(c.id)}|C${c.id} ${c.name}]] — ${c.file_count} files, cohesion ${Math.round(c.cohesion * 100)}%`),
    '',
    '## Top Risk Hotspots',
    ...topHotspots.map((m) => `- [[${m.note_link}|${m.file_path}]] — Risk **${m.risk_score}/100**, PageRank ${m.pagerank}, Tested: ${m.tested ? '✅' : '❌'}`),
    ...(conflicts.length > 0
      ? [
          '',
          '## 🚨 Detected Drift & Fact Conflicts',
          ...conflicts.slice(0, 15).map((c) => `> [!warning] ${c.kind} (${c.severity})\n> ${c.description}`)
        ]
      : [])
  ];
  fs.writeFileSync(path.join(outRoot, '00-MOC-Index.md'), mocLines.join('\n'), 'utf8');

  // Generate ARCHITECTURE.canvas (JSON Canvas Spec 1.0)
  const canvasNodes = [];
  const canvasEdges = [];
  const palette = ['1', '2', '3', '4', '5', '6']; // Obsidian Canvas standard colors

  // Header card
  canvasNodes.push({
    id: canvasHexId('synapse-header'),
    type: 'text',
    x: 0,
    y: -260,
    width: 560,
    height: 180,
    color: '5',
    text: `# SynapseGraph Architecture — ${repoName}\n\n- **Files:** ${stats.files} | **Nodes:** ${stats.nodes} | **Edges:** ${stats.edges}\n- **Communities:** ${stats.communities} | **Flows:** ${stats.flows} | **Memories:** ${stats.active_memories}\n- Open [[00-MOC-Index]] or [[Risk-Hotspots.base]] for live tables.`
  });

  const fileCanvasId = new Map();
  const topComms = communities.slice(0, 9);
  const cols = 3;
  const colW = 680;
  const rowH = 540;

  topComms.forEach((c, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const gx = col * colW;
    const gy = row * rowH;
    const commColor = palette[idx % palette.length];
    const commFiles = sortedModules.filter((m) => m.community_id === c.id).slice(0, 6);

    const gWidth = 600;
    const gHeight = Math.max(260, 90 + Math.ceil(commFiles.length / 2) * 140);

    canvasNodes.push({
      id: canvasHexId(`group-c${c.id}`),
      type: 'group',
      x: gx,
      y: gy,
      width: gWidth,
      height: gHeight,
      color: commColor,
      label: `C${c.id}: ${c.name} (${Math.round(c.cohesion * 100)}% cohesion)`
    });

    commFiles.forEach((m, fIdx) => {
      const fCol = fIdx % 2;
      const fRow = Math.floor(fIdx / 2);
      const cid = canvasHexId(`file-${m.file_path}`);
      fileCanvasId.set(m.file_path, cid);
      canvasNodes.push({
        id: cid,
        type: 'file',
        file: m.note_rel,
        x: gx + 24 + fCol * 280,
        y: gy + 56 + fRow * 130,
        width: 260,
        height: 110,
        color: m.risk_score >= 60 ? '1' : m.risk_score >= 35 ? '2' : commColor
      });
    });
  });

  // Connect canvas file nodes with deduplicated cross-file edges
  const seenCanvasEdges = new Set();
  for (const e of edges) {
    if (e.kind !== 'IMPORTS_FROM' && e.kind !== 'CALLS' && e.kind !== 'GOVERNED_BY' && e.kind !== 'DESCRIBES') continue;
    const src = nodeMap.get(e.source_id);
    const tgt = nodeMap.get(e.target_id);
    if (!src || !tgt || src.file_path === tgt.file_path) continue;
    const fromId = fileCanvasId.get(src.file_path);
    const toId = fileCanvasId.get(tgt.file_path);
    if (!fromId || !toId) continue;
    const key = `${fromId}->${toId}:${e.kind}`;
    if (seenCanvasEdges.has(key) || seenCanvasEdges.size >= 80) continue;
    seenCanvasEdges.add(key);

    canvasEdges.push({
      id: canvasHexId(`edge-${key}`),
      fromNode: fromId,
      toNode: toId,
      fromSide: 'right',
      toSide: 'left',
      label: e.kind.toLowerCase(),
      color: e.kind === 'GOVERNED_BY' ? '6' : e.kind === 'CALLS' ? '4' : '5'
    });
  }

  const canvasPath = path.join(outRoot, 'ARCHITECTURE.canvas');
  fs.writeFileSync(canvasPath, JSON.stringify({ nodes: canvasNodes, edges: canvasEdges }, null, 2), 'utf8');

  // Generate 3 Official Obsidian Bases (.base) YAML Files
  const riskBase = `filters:
  and:
    - file.inFolder("Modules")
    - 'type == "module"'
formulas:
  risk_tier: 'if(risk_score >= 70, "CRITICAL", if(risk_score >= 45, "HIGH", if(risk_score >= 20, "MEDIUM", "LOW")))'
  needs_tests: 'if(!tested && risk_score >= 35, "URGENT", "OK")'
properties:
  file_path:
    displayName: Module Path
  risk_score:
    displayName: Risk (0-100)
  pagerank:
    displayName: PageRank
  tested:
    displayName: Tested
  formula.risk_tier:
    displayName: Tier
  formula.needs_tests:
    displayName: Test Gap
views:
  - type: table
    name: High-Risk Hotspots
    order:
      - file.name
      - file_path
      - formula.risk_tier
      - risk_score
      - pagerank
      - tested
      - formula.needs_tests
      - language
    sort:
      - property: risk_score
        direction: DESC
    summaries:
      risk_score: Average
      pagerank: Average
  - type: cards
    name: Untested Priority Cards
    filters:
      and:
        - 'tested == false'
        - 'risk_score >= 30'
`;
  fs.writeFileSync(path.join(outRoot, 'Risk-Hotspots.base'), riskBase, 'utf8');

  const memoryBase = `filters:
  and:
    - file.inFolder("Memory")
    - 'type == "memory"'
formulas:
  priority_signal: 'if(memory_kind == "pitfall" && seen_count >= 2, "RECURRING_PITFALL", memory_kind)'
properties:
  state_key:
    displayName: State Key
  memory_kind:
    displayName: Kind
  area:
    displayName: Area
  status:
    displayName: Status
  seen_count:
    displayName: Seen
  confidence:
    displayName: Confidence
views:
  - type: table
    name: Active Architectural Memory & Pitfalls
    filters:
      and:
        - 'status == "active"'
    order:
      - file.name
      - formula.priority_signal
      - state_key
      - area
      - seen_count
      - confidence
      - updated_at
    sort:
      - property: seen_count
        direction: DESC
  - type: table
    name: Superseded History Audit
    filters:
      and:
        - 'status == "superseded"'
`;
  fs.writeFileSync(path.join(outRoot, 'Memory-and-Pitfalls.base'), memoryBase, 'utf8');

  const archBase = `filters:
  and:
    - file.inFolder("Communities")
    - 'type == "community"'
formulas:
  cohesion_pct: '(cohesion * 100).round(0) + "%"'
properties:
  community_id:
    displayName: ID
  file_count:
    displayName: Files
  node_count:
    displayName: Nodes
  formula.cohesion_pct:
    displayName: Cohesion
views:
  - type: table
    name: Architecture Communities
    order:
      - file.name
      - community_id
      - file_count
      - node_count
      - formula.cohesion_pct
      - languages
    sort:
      - property: node_count
        direction: DESC
    summaries:
      file_count: Sum
      node_count: Sum
`;
  fs.writeFileSync(path.join(outRoot, 'Architecture-Modules.base'), archBase, 'utf8');

  return {
    vault_dir: outRoot,
    moc: path.join(outRoot, '00-MOC-Index.md'),
    canvas: canvasPath,
    bases: [
      path.join(outRoot, 'Risk-Hotspots.base'),
      path.join(outRoot, 'Memory-and-Pitfalls.base'),
      path.join(outRoot, 'Architecture-Modules.base')
    ],
    notes_written: {
      communities: communities.length,
      modules: fileNotesWritten.length,
      memories: memories.length
    },
    canvas_elements: { nodes: canvasNodes.length, edges: canvasEdges.length }
  };
}

module.exports = { exportObsidianVault };
