'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { safeJsonParse } = require('./db.cjs');

/**
 * Self-Contained Offline Interactive HTML Dashboard Exporter (ZERO external CDN dependencies).
 * Includes:
 * - Interactive Force/Cluster HTML5 Canvas Graph (pan, zoom, drag, search, community filters, risk heatmap)
 * - Pure-SVG Community Architecture Topology Diagram (zero CDN!)
 * - Risk Hotspots, Execution Flows, Episodic Memory & Drift/Conflict Inspector
 */
function exportInteractiveHtml(db, repoRoot, outputFile) {
  const outPath = path.resolve(outputFile);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const stats = db.getStats();
  const allNodes = db.getAllNodes();
  const allEdges = db.getAllEdges();
  const communities = db.getAllCommunities();
  const flows = db.getAllFlows();
  const hyperedges = db.getAllHyperedges();
  const memories = db.getAllMemories(false);
  const conflicts = db.getAllConflicts();
  const repoName = path.basename(repoRoot);

  // Select top 450 highest-value nodes so the browser renders smoothly at 60fps
  const rankedNodes = allNodes
    .slice()
    .sort((a, b) => (b.pagerank - a.pagerank) || (b.risk_score - a.risk_score))
    .slice(0, 450);
  const keepIds = new Set(rankedNodes.map((n) => n.id));

  const visNodes = rankedNodes.map((n) => ({
    id: n.id,
    name: n.name,
    kind: n.kind,
    file: n.file_path,
    line: n.line_start,
    sig: (n.signature || '').slice(0, 140),
    rat: (n.rationale || '').slice(0, 180),
    pr: Number((n.pagerank || 0).toFixed(1)),
    risk: n.risk_score || 0,
    comm: n.community_id ?? 0,
    test: Boolean(n.is_test)
  }));

  const visEdges = allEdges
    .filter((e) => e.kind !== 'CONTAINS' && keepIds.has(e.source_id) && keepIds.has(e.target_id))
    .slice(0, 1400)
    .map((e) => ({
      s: e.source_id,
      t: e.target_id,
      k: e.kind,
      c: e.confidence,
      tier: e.confidence_tier
    }));

  const payload = {
    repoName,
    generatedAt: new Date().toISOString(),
    stats,
    communities: communities.slice(0, 20).map((c) => ({
      id: c.id,
      name: c.name,
      cohesion: c.cohesion,
      files: c.file_count,
      nodes: c.node_count,
      hubs: safeJsonParse(c.top_hubs, []).slice(0, 4)
    })),
    flows: flows.slice(0, 20).map((f) => ({
      entry: f.entry_name,
      file: f.file_path,
      crit: f.criticality,
      files: f.file_spread,
      sec: Boolean(f.security_sensitive),
      tested: Boolean(f.has_tests)
    })),
    hyperedges: hyperedges.slice(0, 20).map((h) => ({
      kind: h.kind,
      label: h.label,
      members: safeJsonParse(h.member_ids, []).filter((id) => keepIds.has(id))
    })),
    memories: memories.slice(0, 40).map((m) => ({
      kind: m.kind,
      key: m.state_key,
      title: m.title,
      content: m.content,
      seen: m.seen_count,
      area: m.area,
      files: safeJsonParse(m.linked_files, [])
    })),
    conflicts: conflicts.slice(0, 30),
    nodes: visNodes,
    edges: visEdges
  };

  // Safe JSON embedding (escape </script>)
  const safeJson = JSON.stringify(payload).replace(/<\//g, '<\\/');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>SynapseGraph Dashboard — ${repoName}</title>
<style>
  :root {
    --bg: #070b14; --panel: #0f172a; --panel-2: #162036; --border: #24324d;
    --text: #e2e8f0; --muted: #94a3b8; --accent: #38bdf8; --violet: #a78bfa;
    --green: #34d399; --amber: #fbbf24; --red: #f87171;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--text); height: 100vh; display: flex; flex-direction: column; overflow: hidden; }
  header { display: flex; align-items: center; justify-content: space-between; padding: 12px 18px; background: linear-gradient(90deg, #0b1222, #131c35); border-bottom: 1px solid var(--border); gap: 12px; flex-wrap: wrap; }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 16px; letter-spacing: 0.2px; }
  .badge { background: rgba(56,189,248,.14); color: var(--accent); border: 1px solid rgba(56,189,248,.35); padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }
  .metrics { display: flex; gap: 12px; font-size: 12px; color: var(--muted); flex-wrap: wrap; }
  .metrics b { color: var(--text); }
  .tabs { display: flex; gap: 6px; }
  .tab { background: var(--panel-2); color: var(--muted); border: 1px solid var(--border); padding: 6px 12px; border-radius: 8px; cursor: pointer; font-size: 12px; font-weight: 600; }
  .tab.active { background: var(--accent); color: #04101d; border-color: var(--accent); }
  main { flex: 1; display: flex; overflow: hidden; position: relative; }
  .view { display: none; width: 100%; height: 100%; }
  .view.active { display: flex; }
  #graph-wrap { flex: 1; position: relative; overflow: hidden; background: radial-gradient(circle at 30% 30%, #0e1930, #070b14 75%); }
  canvas { width: 100%; height: 100%; display: block; cursor: grab; }
  canvas:active { cursor: grabbing; }
  .toolbar { position: absolute; top: 12px; left: 12px; display: flex; gap: 8px; flex-wrap: wrap; z-index: 5; background: rgba(15,23,42,.88); padding: 8px 10px; border-radius: 10px; border: 1px solid var(--border); backdrop-filter: blur(8px); }
  .toolbar input { background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 5px 9px; font-size: 12px; width: 210px; }
  .toolbar button { background: var(--panel-2); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 5px 9px; font-size: 12px; cursor: pointer; }
  .toolbar button.on { border-color: var(--amber); color: var(--amber); }
  aside { width: 340px; background: var(--panel); border-left: 1px solid var(--border); padding: 14px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
  .card { background: var(--panel-2); border: 1px solid var(--border); border-radius: 10px; padding: 12px; }
  .card h3 { font-size: 13px; color: var(--accent); margin-bottom: 6px; }
  .kv { font-size: 12px; color: var(--muted); line-height: 1.55; }
  .kv b { color: var(--text); }
  .pill { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 11px; margin: 2px 4px 2px 0; border: 1px solid var(--border); cursor: pointer; }
  .pill.risk-hi { background: rgba(248,113,113,.15); color: var(--red); border-color: rgba(248,113,113,.4); }
  .pill.risk-med { background: rgba(251,191,36,.15); color: var(--amber); border-color: rgba(251,191,36,.4); }
  .pill.ok { background: rgba(52,211,153,.15); color: var(--green); border-color: rgba(52,211,153,.4); }
  .grid-view { padding: 18px; overflow-y: auto; width: 100%; display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 14px; align-content: start; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { text-align: left; padding: 7px 6px; border-bottom: 1px solid var(--border); }
  th { color: var(--muted); font-weight: 600; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #7dd3fc; }
  .empty { color: var(--muted); font-size: 12px; font-style: italic; }
</style>
</head>
<body>
<header>
  <div class="brand">
    <span>🧠 SynapseGraph</span>
    <span class="badge" id="repo-badge"></span>
    <span class="badge">Offline Zero-CDN</span>
  </div>
  <div class="metrics" id="header-metrics"></div>
  <div class="tabs">
    <button class="tab active" data-tab="graph">Graph Explorer</button>
    <button class="tab" data-tab="hotspots">Risk & Flows</button>
    <button class="tab" data-tab="memory">Memory & Conflicts</button>
    <button class="tab" data-tab="arch">Community Map</button>
  </div>
</header>

<main>
  <section class="view active" id="view-graph">
    <div id="graph-wrap">
      <div class="toolbar">
        <input id="search-box" type="text" placeholder="Search symbol, file, ADR..." />
        <button id="btn-risk">Risk Heatmap</button>
        <button id="btn-hull" class="on">Hyperedge Hulls</button>
        <button id="btn-reset">Reset View</button>
      </div>
      <canvas id="graph-canvas"></canvas>
    </div>
    <aside>
      <div class="card" id="inspector">
        <h3>Node Inspector</h3>
        <p class="empty">Click any node in the graph to inspect its PageRank, Risk Score, Callers, Callees, Rationale (#WHY), and linked Pitfalls.</p>
      </div>
      <div class="card">
        <h3>Communities</h3>
        <div id="comm-pills"></div>
      </div>
    </aside>
  </section>

  <section class="view" id="view-hotspots">
    <div class="grid-view" id="hotspots-grid"></div>
  </section>

  <section class="view" id="view-memory">
    <div class="grid-view" id="memory-grid"></div>
  </section>

  <section class="view" id="view-arch">
    <div class="grid-view" id="arch-grid"></div>
  </section>
</main>

<script>
const DATA = ${safeJson};
const COLORS = ['#38bdf8','#a78bfa','#34d399','#fbbf24','#f472b6','#fb923c','#2dd4bf','#818cf8','#e879f9','#4ade80'];

document.getElementById('repo-badge').textContent = DATA.repoName;
document.getElementById('header-metrics').innerHTML =
  '<span>Files: <b>' + DATA.stats.files + '</b></span>' +
  '<span>Nodes: <b>' + DATA.stats.nodes + '</b></span>' +
  '<span>Edges: <b>' + DATA.stats.edges + '</b></span>' +
  '<span>Communities: <b>' + DATA.stats.communities + '</b></span>' +
  '<span>Flows: <b>' + DATA.stats.flows + '</b></span>' +
  '<span>Memories: <b>' + DATA.stats.active_memories + '</b></span>' +
  '<span>Conflicts: <b>' + DATA.conflicts.length + '</b></span>';

// Tabs
document.querySelectorAll('.tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('view-' + btn.dataset.tab).classList.add('active');
  });
});

// Community pills
let activeComm = null;
let riskMode = false;
let hullMode = true;
let searchTerm = '';

const commWrap = document.getElementById('comm-pills');
const allPill = document.createElement('span');
allPill.className = 'pill ok';
allPill.textContent = 'All (' + DATA.nodes.length + ')';
allPill.onclick = () => { activeComm = null; draw(); };
commWrap.appendChild(allPill);

DATA.communities.forEach(c => {
  const p = document.createElement('span');
  p.className = 'pill';
  p.style.borderColor = COLORS[c.id % COLORS.length];
  p.style.color = COLORS[c.id % COLORS.length];
  p.textContent = 'C' + c.id + ': ' + c.name.slice(0, 26) + ' (' + c.nodes + ')';
  p.onclick = () => { activeComm = (activeComm === c.id ? null : c.id); draw(); };
  commWrap.appendChild(p);
});

// Force / Clustered Layout Engine (zero dependencies)
const canvas = document.getElementById('graph-canvas');
const ctx = canvas.getContext('2d');
let W = 900, H = 640, camX = 0, camY = 0, scale = 1;

function resize() {
  const rect = canvas.parentElement.getBoundingClientRect();
  W = rect.width || 900;
  H = rect.height || 640;
  canvas.width = W * devicePixelRatio;
  canvas.height = H * devicePixelRatio;
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  draw();
}
window.addEventListener('resize', resize);

// Seed positions by community clusters on a ring
const commCount = Math.max(1, DATA.communities.length);
const nodeIdx = new Map();
const nodes = DATA.nodes.map((n, i) => {
  const angle = ((n.comm >= 0 ? n.comm : 0) / commCount) * Math.PI * 2;
  const ringR = Math.min(W, H) * 0.32 + 120;
  const jitterA = (i * 2.39996) % (Math.PI * 2);
  const jitterR = 25 + (i % 17) * 9;
  const obj = {
    ...n,
    x: Math.cos(angle) * ringR + Math.cos(jitterA) * jitterR,
    y: Math.sin(angle) * ringR + Math.sin(jitterA) * jitterR,
    vx: 0, vy: 0,
    r: Math.max(4, Math.min(16, 4.5 + Math.sqrt(n.pr || 1) * 1.15))
  };
  nodeIdx.set(n.id, obj);
  return obj;
});
const edges = DATA.edges.map(e => ({ ...e, src: nodeIdx.get(e.s), tgt: nodeIdx.get(e.t) })).filter(e => e.src && e.tgt);

// Quick 60-step layout settle
for (let step = 0; step < 60; step++) {
  for (const e of edges) {
    const dx = e.tgt.x - e.src.x, dy = e.tgt.y - e.src.y;
    const dist = Math.hypot(dx, dy) || 1;
    const target = e.src.comm === e.tgt.comm ? 65 : 190;
    const f = (dist - target) * 0.015;
    e.src.vx += (dx / dist) * f; e.src.vy += (dy / dist) * f;
    e.tgt.vx -= (dx / dist) * f; e.tgt.vy -= (dy / dist) * f;
  }
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < Math.min(nodes.length, i + 28); j++) {
      const a = nodes[i], b = nodes[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d2 = dx * dx + dy * dy + 80;
      const rep = 420 / d2;
      a.vx -= dx * rep; a.vy -= dy * rep;
      b.vx += dx * rep; b.vy += dy * rep;
    }
    nodes[i].x += nodes[i].vx * 0.35; nodes[i].y += nodes[i].vy * 0.35;
    nodes[i].vx *= 0.72; nodes[i].vy *= 0.72;
  }
}

let selected = null;
function nodeVisible(n) {
  if (activeComm !== null && n.comm !== activeComm) return false;
  if (searchTerm) {
    const hay = (n.name + ' ' + n.file + ' ' + n.sig + ' ' + n.rat).toLowerCase();
    return hay.includes(searchTerm);
  }
  return true;
}

function draw() {
  ctx.clearRect(0, 0, W, H);
  ctx.save();
  ctx.translate(W / 2 + camX, H / 2 + camY);
  ctx.scale(scale, scale);

  // Hyperedge hulls
  if (hullMode) {
    for (const h of DATA.hyperedges) {
      const pts = h.members.map(id => nodeIdx.get(id)).filter(n => n && nodeVisible(n));
      if (pts.length < 3) continue;
      let cx = 0, cy = 0;
      pts.forEach(p => { cx += p.x; cy += p.y; });
      cx /= pts.length; cy /= pts.length;
      let maxR = 24;
      pts.forEach(p => { maxR = Math.max(maxR, Math.hypot(p.x - cx, p.y - cy) + 18); });
      ctx.beginPath();
      ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(167,139,250,0.06)';
      ctx.strokeStyle = 'rgba(167,139,250,0.22)';
      ctx.setLineDash([4, 4]);
      ctx.fill(); ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  // Edges
  for (const e of edges) {
    if (!nodeVisible(e.src) || !nodeVisible(e.tgt)) continue;
    const isSel = selected && (e.src.id === selected.id || e.tgt.id === selected.id);
    ctx.beginPath();
    ctx.moveTo(e.src.x, e.src.y);
    ctx.lineTo(e.tgt.x, e.tgt.y);
    ctx.strokeStyle = isSel ? '#38bdf8' : e.k === 'GOVERNED_BY' ? 'rgba(167,139,250,0.45)' : 'rgba(148,163,184,0.16)';
    ctx.lineWidth = isSel ? 1.8 : 0.8;
    ctx.stroke();
  }

  // Nodes
  for (const n of nodes) {
    if (!nodeVisible(n)) continue;
    let fill = COLORS[(n.comm >= 0 ? n.comm : 0) % COLORS.length];
    if (riskMode) {
      fill = n.risk >= 65 ? '#f87171' : n.risk >= 35 ? '#fbbf24' : '#334155';
    }
    ctx.beginPath();
    ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    if (selected && selected.id === n.id) {
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }
    if (scale > 0.72 || n.pr > 20 || (selected && selected.id === n.id) || searchTerm) {
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '10px ui-sans-serif, system-ui';
      ctx.fillText(n.name.slice(0, 26), n.x + n.r + 3, n.y + 3);
    }
  }
  ctx.restore();
}

function screenToWorld(sx, sy) {
  return { x: (sx - W / 2 - camX) / scale, y: (sy - H / 2 - camY) / scale };
}

let dragging = false, dragNode = null, lastX = 0, lastY = 0;
canvas.addEventListener('mousedown', e => {
  const rect = canvas.getBoundingClientRect();
  const pt = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
  dragNode = nodes.find(n => nodeVisible(n) && Math.hypot(n.x - pt.x, n.y - pt.y) <= n.r + 5) || null;
  if (dragNode) {
    selected = dragNode;
    renderInspector(selected);
    draw();
  } else {
    dragging = true;
  }
  lastX = e.clientX; lastY = e.clientY;
});
window.addEventListener('mousemove', e => {
  if (dragNode) {
    dragNode.x += (e.clientX - lastX) / scale;
    dragNode.y += (e.clientY - lastY) / scale;
    lastX = e.clientX; lastY = e.clientY;
    draw();
  } else if (dragging) {
    camX += e.clientX - lastX; camY += e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    draw();
  }
});
window.addEventListener('mouseup', () => { dragging = false; dragNode = null; });
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  const factor = e.deltaY < 0 ? 1.12 : 0.89;
  scale = Math.max(0.2, Math.min(4.5, scale * factor));
  draw();
}, { passive: false });

document.getElementById('search-box').addEventListener('input', e => { searchTerm = e.target.value.trim().toLowerCase(); draw(); });
document.getElementById('btn-risk').addEventListener('click', e => { riskMode = !riskMode; e.target.classList.toggle('on', riskMode); draw(); });
document.getElementById('btn-hull').addEventListener('click', e => { hullMode = !hullMode; e.target.classList.toggle('on', hullMode); draw(); });
document.getElementById('btn-reset').addEventListener('click', () => { camX = 0; camY = 0; scale = 1; activeComm = null; searchTerm = ''; document.getElementById('search-box').value = ''; draw(); });

function renderInspector(n) {
  const callers = edges.filter(e => e.t === n.id).map(e => e.src.name + ' (' + e.k + ')').slice(0, 8);
  const callees = edges.filter(e => e.s === n.id).map(e => e.tgt.name + ' (' + e.k + ')').slice(0, 8);
  const relMems = DATA.memories.filter(m => m.files.includes(n.file) || m.content.toLowerCase().includes(n.name.toLowerCase()));
  document.getElementById('inspector').innerHTML =
    '<h3>' + n.name + ' <span class="badge">' + n.kind + '</span></h3>' +
    '<div class="kv">' +
      '<div><b>Location:</b> <code>' + n.file + ':' + n.line + '</code></div>' +
      '<div><b>PageRank:</b> ' + n.pr + ' | <b>Risk Score:</b> ' + n.risk + '/100 | <b>Community:</b> C' + n.comm + '</div>' +
      (n.sig ? '<div style="margin-top:6px"><b>Signature:</b><br/><code>' + n.sig.replace(/</g,'&lt;') + '</code></div>' : '') +
      (n.rat ? '<div style="margin-top:6px"><b>Rationale (#WHY):</b> ' + n.rat.replace(/</g,'&lt;') + '</div>' : '') +
      '<div style="margin-top:8px"><b>Incoming (' + callers.length + '):</b> ' + (callers.join(', ') || 'None') + '</div>' +
      '<div style="margin-top:4px"><b>Outgoing (' + callees.length + '):</b> ' + (callees.join(', ') || 'None') + '</div>' +
      (relMems.length ? '<div style="margin-top:8px;color:#fbbf24"><b>Linked Pitfalls/ADRs:</b> ' + relMems.map(m => m.title).join(' | ') + '</div>' : '') +
    '</div>';
}

// Populate Risk & Flows Tab
const hotspots = DATA.nodes.slice().sort((a, b) => b.risk - a.risk).slice(0, 20);
document.getElementById('hotspots-grid').innerHTML =
  '<div class="card"><h3>🔥 Top Risk Hotspots</h3><table><tr><th>Symbol</th><th>Location</th><th>Risk</th><th>PR</th></tr>' +
  hotspots.map(h => '<tr><td><b>' + h.name + '</b></td><td><code>' + h.file + ':' + h.line + '</code></td><td><span class="pill ' + (h.risk >= 60 ? 'risk-hi' : h.risk >= 35 ? 'risk-med' : 'ok') + '">' + h.risk + '</span></td><td>' + h.pr + '</td></tr>').join('') +
  '</table></div>' +
  '<div class="card"><h3>⚡ Critical Execution Flows</h3><table><tr><th>Entrypoint</th><th>Files</th><th>Crit</th><th>Tested</th></tr>' +
  DATA.flows.map(f => '<tr><td><b>' + f.entry + '</b><br/><code>' + f.file + '</code></td><td>' + f.files + '</td><td><span class="pill ' + (f.crit >= 60 ? 'risk-hi' : 'risk-med') + '">' + f.crit + '</span></td><td>' + (f.tested ? '✅' : '❌') + '</td></tr>').join('') +
  '</table></div>';

// Populate Memory & Conflicts Tab
document.getElementById('memory-grid').innerHTML =
  '<div class="card"><h3>🧠 Active Episodic Memory & Pitfalls (' + DATA.memories.length + ')</h3>' +
  (DATA.memories.length ? DATA.memories.map(m => '<div style="margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid #24324d"><span class="pill risk-med">' + m.kind + '</span> <b>' + m.title + '</b> <code>[' + m.key + ']</code> (seen ' + m.seen + 'x)<div class="kv" style="margin-top:4px">' + m.content.replace(/</g,'&lt;') + '</div></div>').join('') : '<p class="empty">No episodic memories saved yet. Use \`remember\` to capture pitfalls and architectural decisions.</p>') +
  '</div>' +
  '<div class="card"><h3>🚨 Drift & Fact Conflicts (' + DATA.conflicts.length + ')</h3>' +
  (DATA.conflicts.length ? DATA.conflicts.map(c => '<div style="margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid #24324d"><span class="pill risk-hi">' + c.kind + '</span> <b>' + c.subject + '</b><div class="kv">' + c.description.replace(/</g,'&lt;') + '</div></div>').join('') : '<p class="empty">Zero conflicts or doc-code drift detected. Architecture is clean!</p>') +
  '</div>';

// Populate Pure-SVG Community Architecture Map Tab (zero CDN!)
const svgW = 860, svgH = Math.max(360, Math.ceil(DATA.communities.length / 3) * 140 + 40);
let svgBoxes = '';
DATA.communities.forEach((c, i) => {
  const x = 24 + (i % 3) * 280;
  const y = 24 + Math.floor(i / 3) * 130;
  const col = COLORS[c.id % COLORS.length];
  svgBoxes += '<g><rect x="' + x + '" y="' + y + '" width="250" height="104" rx="10" fill="#162036" stroke="' + col + '" stroke-width="1.8"/>' +
    '<text x="' + (x + 12) + '" y="' + (y + 26) + '" fill="' + col + '" font-size="13" font-weight="700">C' + c.id + ': ' + c.name.slice(0, 26).replace(/&/g,'&amp;') + '</text>' +
    '<text x="' + (x + 12) + '" y="' + (y + 48) + '" fill="#94a3b8" font-size="11">Files: ' + c.files + ' · Nodes: ' + c.nodes + ' · Cohesion: ' + Math.round(c.cohesion * 100) + '%</text>' +
    '<text x="' + (x + 12) + '" y="' + (y + 72) + '" fill="#e2e8f0" font-size="10">Hubs: ' + (c.hubs.join(', ').slice(0, 34) || '—').replace(/&/g,'&amp;') + '</text></g>';
});
document.getElementById('arch-grid').innerHTML =
  '<div class="card" style="grid-column: 1 / -1"><h3>🗺️ Offline Community Topology Map (Pure SVG)</h3>' +
  '<svg viewBox="0 0 ' + svgW + ' ' + svgH + '" style="width:100%;max-height:540px;background:#070b14;border-radius:8px;border:1px solid #24324d">' + svgBoxes + '</svg></div>';

resize();
</script>
</body>
</html>`;

  fs.writeFileSync(outPath, html, 'utf8');
  return {
    path: outPath,
    bytes: fs.statSync(outPath).size,
    rendered_nodes: visNodes.length,
    rendered_edges: visEdges.length
  };
}

module.exports = { exportInteractiveHtml };
