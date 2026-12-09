'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const SCHEMA_VERSION = 1;

/**
 * Split camelCase, PascalCase, snake_case, kebab-case, and dotted paths
 * into clean lowercase searchable tokens for FTS5 and BM25.
 */
function tokenizeIdentifier(input) {
  if (!input || typeof input !== 'string') return '';
  return input
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .toLowerCase();
}

function sha256(text) {
  return crypto.createHash('sha256').update(text || '', 'utf8').digest('hex');
}

function stableId(prefix, key) {
  const hash = crypto.createHash('sha256').update(`${prefix}:${key}`, 'utf8').digest('hex').slice(0, 16);
  return `${prefix}_${hash}`;
}

function safeJsonParse(raw, fallback = null) {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * Build safe FTS5 MATCH query from user text without syntax crashes.
 */
function buildFtsQuery(rawQuery) {
  const tokens = tokenizeIdentifier(rawQuery)
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 16);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' OR ');
}

/**
 * Unified SynapseGraph Storage Engine.
 * Primary backend: Native Node.js SQLite WAL + FTS5 (`node:sqlite`).
 * Automatic fallback: Pure-JS atomic JSON store for older Node (<22.5) runtimes.
 */
class SynapseDB {
  constructor(repoRoot, options = {}) {
    this.repoRoot = path.resolve(repoRoot);
    this.stateDir = options.stateDir || path.join(this.repoRoot, '.synapse');
    fs.mkdirSync(this.stateDir, { recursive: true });
    this.dbPath = options.dbPath || path.join(this.stateDir, 'graph.db');
    this.jsonPath = path.join(this.stateDir, 'graph.fallback.json');
    this.useSqlite = Boolean(DatabaseSync) && options.forceJson !== true;
    this.db = null;
    this.mem = null;

    if (this.useSqlite) {
      try {
        this._initSqlite();
      } catch {
        this.useSqlite = false;
        this._initJsonFallback();
      }
    } else {
      this._initJsonFallback();
    }
  }

  _initSqlite() {
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = OFF;');
    this.db.exec('PRAGMA temp_store = MEMORY;');
    // Hardware-Adaptive SQLite Memory Tuning (scales automatically with workstation RAM!)
    const totalGb = os.totalmem() / (1024 ** 3);
    const envCacheMb = Number(process.env.SYNAPSE_CACHE_MB);
    const cacheMb = Number.isFinite(envCacheMb) && envCacheMb > 0
      ? envCacheMb
      : (totalGb >= 30 ? 128 : totalGb >= 14 ? 64 : 32);
    const mmapBytes = totalGb >= 30 ? 536870912 : totalGb >= 14 ? 268435456 : 67108864;
    this.db.exec(`PRAGMA cache_size = -${Math.round(cacheMb * 1024)};`);
    this.db.exec(`PRAGMA mmap_size = ${mmapBytes};`);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS metadata (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS files (
        rel_path TEXT PRIMARY KEY,
        abs_path TEXT NOT NULL,
        language TEXT NOT NULL,
        file_type TEXT NOT NULL,
        file_hash TEXT NOT NULL,
        mtime_ms INTEGER NOT NULL,
        size_bytes INTEGER NOT NULL,
        line_count INTEGER NOT NULL,
        is_test INTEGER NOT NULL DEFAULT 0,
        indexed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS nodes (
        id TEXT PRIMARY KEY,
        qualified_name TEXT UNIQUE NOT NULL,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        name_tokens TEXT NOT NULL,
        file_path TEXT NOT NULL,
        line_start INTEGER NOT NULL DEFAULT 1,
        line_end INTEGER NOT NULL DEFAULT 1,
        language TEXT NOT NULL DEFAULT 'unknown',
        parent_name TEXT DEFAULT '',
        signature TEXT DEFAULT '',
        docstring TEXT DEFAULT '',
        rationale TEXT DEFAULT '',
        modifiers TEXT DEFAULT '[]',
        is_test INTEGER NOT NULL DEFAULT 0,
        pagerank REAL NOT NULL DEFAULT 0.0,
        community_id INTEGER NOT NULL DEFAULT -1,
        risk_score REAL NOT NULL DEFAULT 0.0,
        extra TEXT DEFAULT '{}'
      );

      CREATE INDEX IF NOT EXISTS idx_nodes_file ON nodes(file_path);
      CREATE INDEX IF NOT EXISTS idx_nodes_kind ON nodes(kind);
      CREATE INDEX IF NOT EXISTS idx_nodes_name ON nodes(name);
      CREATE INDEX IF NOT EXISTS idx_nodes_comm ON nodes(community_id);
      CREATE INDEX IF NOT EXISTS idx_nodes_pr ON nodes(pagerank DESC);
      CREATE INDEX IF NOT EXISTS idx_nodes_risk ON nodes(risk_score DESC);

      CREATE TABLE IF NOT EXISTS edges (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        source_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        file_path TEXT NOT NULL,
        line INTEGER NOT NULL DEFAULT 0,
        confidence REAL NOT NULL DEFAULT 1.0,
        confidence_tier TEXT NOT NULL DEFAULT 'EXTRACTED',
        resolution TEXT NOT NULL DEFAULT 'direct',
        weight REAL NOT NULL DEFAULT 1.0,
        extra TEXT DEFAULT '{}'
      );

      CREATE INDEX IF NOT EXISTS idx_edges_src ON edges(source_id);
      CREATE INDEX IF NOT EXISTS idx_edges_tgt ON edges(target_id);
      CREATE INDEX IF NOT EXISTS idx_edges_kind ON edges(kind);
      CREATE INDEX IF NOT EXISTS idx_edges_file ON edges(file_path);

      CREATE TABLE IF NOT EXISTS hyperedges (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        member_ids TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0.85,
        extra TEXT DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS communities (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        cohesion REAL NOT NULL DEFAULT 0.0,
        node_count INTEGER NOT NULL DEFAULT 0,
        file_count INTEGER NOT NULL DEFAULT 0,
        top_hubs TEXT DEFAULT '[]',
        languages TEXT DEFAULT '[]',
        summary TEXT DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS execution_flows (
        id TEXT PRIMARY KEY,
        entry_id TEXT NOT NULL,
        entry_name TEXT NOT NULL,
        file_path TEXT NOT NULL,
        node_ids TEXT NOT NULL,
        depth INTEGER NOT NULL DEFAULT 1,
        file_spread INTEGER NOT NULL DEFAULT 1,
        criticality REAL NOT NULL DEFAULT 0.0,
        has_tests INTEGER NOT NULL DEFAULT 0,
        security_sensitive INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS doc_chunks (
        id TEXT PRIMARY KEY,
        file_path TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        breadcrumbs TEXT NOT NULL DEFAULT '',
        heading TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        line_start INTEGER NOT NULL DEFAULT 1,
        line_end INTEGER NOT NULL DEFAULT 1,
        mentioned_symbols TEXT DEFAULT '[]',
        is_adr INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_chunks_file ON doc_chunks(file_path);

      CREATE TABLE IF NOT EXISTS memory_entries (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        state_key TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        area TEXT NOT NULL DEFAULT 'general',
        status TEXT NOT NULL DEFAULT 'active',
        superseded_by TEXT DEFAULT '',
        seen_count INTEGER NOT NULL DEFAULT 1,
        confidence REAL NOT NULL DEFAULT 0.9,
        linked_files TEXT DEFAULT '[]',
        linked_symbols TEXT DEFAULT '[]',
        tags TEXT DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_mem_state ON memory_entries(state_key);
      CREATE INDEX IF NOT EXISTS idx_mem_status ON memory_entries(status);

      CREATE TABLE IF NOT EXISTS fact_conflicts (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        severity TEXT NOT NULL,
        subject TEXT NOT NULL,
        description TEXT NOT NULL,
        source_a TEXT NOT NULL,
        source_b TEXT NOT NULL,
        detected_at TEXT NOT NULL,
        resolved INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS write_anchors (
        file_path TEXT PRIMARY KEY,
        node_ids TEXT NOT NULL,
        edge_ids TEXT NOT NULL,
        chunk_ids TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
        node_id UNINDEXED,
        name,
        qualified_name,
        name_tokens,
        signature,
        docstring,
        rationale,
        file_path
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        chunk_id UNINDEXED,
        breadcrumbs,
        heading,
        content,
        file_path
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        mem_id UNINDEXED,
        state_key,
        title,
        content,
        area,
        tags
      );
    `);

    this.setMeta('schema_version', String(SCHEMA_VERSION));
  }

  _initJsonFallback() {
    if (fs.existsSync(this.jsonPath)) {
      this.mem = safeJsonParse(fs.readFileSync(this.jsonPath, 'utf8'), null);
    }
    if (!this.mem || typeof this.mem !== 'object') {
      this.mem = {
        metadata: { schema_version: String(SCHEMA_VERSION) },
        files: {},
        nodes: {},
        edges: {},
        hyperedges: {},
        communities: {},
        execution_flows: {},
        doc_chunks: {},
        memory_entries: {},
        fact_conflicts: {},
        write_anchors: {}
      };
    }
  }

  flush() {
    if (!this.useSqlite && this.mem) {
      const tmp = `${this.jsonPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.mem), 'utf8');
      fs.renameSync(tmp, this.jsonPath);
    }
  }

  close() {
    this.flush();
    if (this.useSqlite && this.db) {
      this.db.close();
      this.db = null;
    }
  }

  setMeta(key, value) {
    const strVal = typeof value === 'string' ? value : JSON.stringify(value);
    if (this.useSqlite) {
      this.db.prepare('INSERT INTO metadata (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, strVal);
    } else {
      this.mem.metadata[key] = strVal;
    }
  }

  getMeta(key, fallback = null) {
    if (this.useSqlite) {
      const row = this.db.prepare('SELECT value FROM metadata WHERE key = ?').get(key);
      return row ? row.value : fallback;
    }
    return Object.prototype.hasOwnProperty.call(this.mem.metadata, key) ? this.mem.metadata[key] : fallback;
  }

  getAllFiles() {
    if (this.useSqlite) {
      return this.db.prepare('SELECT * FROM files ORDER BY rel_path').all();
    }
    return Object.values(this.mem.files).sort((a, b) => a.rel_path.localeCompare(b.rel_path));
  }

  upsertFile(fileRec) {
    if (this.useSqlite) {
      this.db.prepare(`
        INSERT INTO files (rel_path, abs_path, language, file_type, file_hash, mtime_ms, size_bytes, line_count, is_test, indexed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(rel_path) DO UPDATE SET
          abs_path=excluded.abs_path, language=excluded.language, file_type=excluded.file_type,
          file_hash=excluded.file_hash, mtime_ms=excluded.mtime_ms, size_bytes=excluded.size_bytes,
          line_count=excluded.line_count, is_test=excluded.is_test, indexed_at=excluded.indexed_at
      `).run(
        fileRec.rel_path,
        fileRec.abs_path,
        fileRec.language,
        fileRec.file_type,
        fileRec.file_hash,
        fileRec.mtime_ms,
        fileRec.size_bytes,
        fileRec.line_count,
        fileRec.is_test ? 1 : 0,
        fileRec.indexed_at
      );
    } else {
      this.mem.files[fileRec.rel_path] = { ...fileRec, is_test: fileRec.is_test ? 1 : 0 };
    }
  }

  /**
   * Write-ahead selective purge for a single file (LightRAG-inspired clean deletion).
   */
  purgeFile(relPath) {
    if (this.useSqlite) {
      const nodeRows = this.db.prepare('SELECT id FROM nodes WHERE file_path = ?').all(relPath);
      const delFtsNode = this.db.prepare('DELETE FROM nodes_fts WHERE node_id = ?');
      for (const r of nodeRows) delFtsNode.run(r.id);

      const chunkRows = this.db.prepare('SELECT id FROM doc_chunks WHERE file_path = ?').all(relPath);
      const delFtsChunk = this.db.prepare('DELETE FROM chunks_fts WHERE chunk_id = ?');
      for (const r of chunkRows) delFtsChunk.run(r.id);

      this.db.prepare('DELETE FROM edges WHERE file_path = ?').run(relPath);
      this.db.prepare('DELETE FROM nodes WHERE file_path = ?').run(relPath);
      this.db.prepare('DELETE FROM doc_chunks WHERE file_path = ?').run(relPath);
      this.db.prepare('DELETE FROM files WHERE rel_path = ?').run(relPath);
      this.db.prepare('DELETE FROM write_anchors WHERE file_path = ?').run(relPath);
    } else {
      delete this.mem.files[relPath];
      delete this.mem.write_anchors[relPath];
      for (const [id, n] of Object.entries(this.mem.nodes)) {
        if (n.file_path === relPath) delete this.mem.nodes[id];
      }
      for (const [id, e] of Object.entries(this.mem.edges)) {
        if (e.file_path === relPath) delete this.mem.edges[id];
      }
      for (const [id, c] of Object.entries(this.mem.doc_chunks)) {
        if (c.file_path === relPath) delete this.mem.doc_chunks[id];
      }
    }
  }

  /**
   * Atomically persist a file's extracted nodes, edges, and doc_chunks with write-ahead anchor.
   */
  writeFileExtraction(fileRec, nodes, edges, chunks) {
    const now = new Date().toISOString();
    if (this.useSqlite) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        // Purge old data for this file first
        const oldNodes = this.db.prepare('SELECT id FROM nodes WHERE file_path = ?').all(fileRec.rel_path);
        const delFtsN = this.db.prepare('DELETE FROM nodes_fts WHERE node_id = ?');
        for (const r of oldNodes) delFtsN.run(r.id);

        const oldChunks = this.db.prepare('SELECT id FROM doc_chunks WHERE file_path = ?').all(fileRec.rel_path);
        const delFtsC = this.db.prepare('DELETE FROM chunks_fts WHERE chunk_id = ?');
        for (const r of oldChunks) delFtsC.run(r.id);

        this.db.prepare('DELETE FROM edges WHERE file_path = ?').run(fileRec.rel_path);
        this.db.prepare('DELETE FROM nodes WHERE file_path = ?').run(fileRec.rel_path);
        this.db.prepare('DELETE FROM doc_chunks WHERE file_path = ?').run(fileRec.rel_path);

        this.upsertFile(fileRec);

        const insNode = this.db.prepare(`
          INSERT OR REPLACE INTO nodes (
            id, qualified_name, kind, name, name_tokens, file_path, line_start, line_end,
            language, parent_name, signature, docstring, rationale, modifiers, is_test,
            pagerank, community_id, risk_score, extra
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const insNodeFts = this.db.prepare(`
          INSERT INTO nodes_fts (node_id, name, qualified_name, name_tokens, signature, docstring, rationale, file_path)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);

        for (const n of nodes) {
          const nameTokens = n.name_tokens || tokenizeIdentifier(`${n.name} ${n.parent_name || ''}`);
          insNode.run(
            n.id, n.qualified_name, n.kind, n.name, nameTokens, n.file_path,
            n.line_start || 1, n.line_end || n.line_start || 1, n.language || fileRec.language,
            n.parent_name || '', n.signature || '', n.docstring || '', n.rationale || '',
            JSON.stringify(n.modifiers || []), n.is_test ? 1 : 0,
            n.pagerank || 0, n.community_id ?? -1, n.risk_score || 0, JSON.stringify(n.extra || {})
          );
          insNodeFts.run(
            n.id, n.name, n.qualified_name, nameTokens,
            n.signature || '', n.docstring || '', n.rationale || '', n.file_path
          );
        }

        const insEdge = this.db.prepare(`
          INSERT OR REPLACE INTO edges (
            id, kind, source_id, target_id, file_path, line, confidence, confidence_tier, resolution, weight, extra
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const e of edges) {
          insEdge.run(
            e.id, e.kind, e.source_id, e.target_id, e.file_path,
            e.line || 0, e.confidence ?? 1.0, e.confidence_tier || 'EXTRACTED',
            e.resolution || 'direct', e.weight ?? 1.0, JSON.stringify(e.extra || {})
          );
        }

        const insChunk = this.db.prepare(`
          INSERT OR REPLACE INTO doc_chunks (
            id, file_path, chunk_index, breadcrumbs, heading, content, content_hash,
            line_start, line_end, mentioned_symbols, is_adr
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const insChunkFts = this.db.prepare(`
          INSERT INTO chunks_fts (chunk_id, breadcrumbs, heading, content, file_path)
          VALUES (?, ?, ?, ?, ?)
        `);
        for (const c of chunks) {
          insChunk.run(
            c.id, c.file_path, c.chunk_index, c.breadcrumbs || '', c.heading || '',
            c.content, c.content_hash, c.line_start || 1, c.line_end || 1,
            JSON.stringify(c.mentioned_symbols || []), c.is_adr ? 1 : 0
          );
          insChunkFts.run(c.id, c.breadcrumbs || '', c.heading || '', c.content, c.file_path);
        }

        // Write-ahead attribution anchor
        this.db.prepare(`
          INSERT OR REPLACE INTO write_anchors (file_path, node_ids, edge_ids, chunk_ids, updated_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(
          fileRec.rel_path,
          JSON.stringify(nodes.map((n) => n.id)),
          JSON.stringify(edges.map((e) => e.id)),
          JSON.stringify(chunks.map((c) => c.id)),
          now
        );

        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    } else {
      this.purgeFile(fileRec.rel_path);
      this.upsertFile(fileRec);
      for (const n of nodes) {
        this.mem.nodes[n.id] = {
          ...n,
          name_tokens: n.name_tokens || tokenizeIdentifier(`${n.name} ${n.parent_name || ''}`),
          modifiers: JSON.stringify(n.modifiers || []),
          extra: JSON.stringify(n.extra || {}),
          is_test: n.is_test ? 1 : 0,
          pagerank: n.pagerank || 0,
          community_id: n.community_id ?? -1,
          risk_score: n.risk_score || 0
        };
      }
      for (const e of edges) {
        this.mem.edges[e.id] = { ...e, extra: JSON.stringify(e.extra || {}) };
      }
      for (const c of chunks) {
        this.mem.doc_chunks[c.id] = {
          ...c,
          mentioned_symbols: JSON.stringify(c.mentioned_symbols || []),
          is_adr: c.is_adr ? 1 : 0
        };
      }
      this.mem.write_anchors[fileRec.rel_path] = {
        file_path: fileRec.rel_path,
        node_ids: JSON.stringify(nodes.map((n) => n.id)),
        edge_ids: JSON.stringify(edges.map((e) => e.id)),
        chunk_ids: JSON.stringify(chunks.map((c) => c.id)),
        updated_at: now
      };
    }
  }

  getAllNodes() {
    if (this.useSqlite) {
      return this.db.prepare('SELECT * FROM nodes ORDER BY file_path, line_start, id').all();
    }
    return Object.values(this.mem.nodes).sort((a, b) =>
      a.file_path.localeCompare(b.file_path) || (a.line_start - b.line_start) || a.id.localeCompare(b.id)
    );
  }

  getNodesByFile(relPath) {
    if (this.useSqlite) {
      return this.db.prepare('SELECT * FROM nodes WHERE file_path = ? ORDER BY line_start').all(relPath);
    }
    return Object.values(this.mem.nodes)
      .filter((n) => n.file_path === relPath)
      .sort((a, b) => a.line_start - b.line_start);
  }

  getNodeById(id) {
    if (this.useSqlite) {
      return this.db.prepare('SELECT * FROM nodes WHERE id = ?').get(id) || null;
    }
    return this.mem.nodes[id] || null;
  }

  getNodeCount() {
    if (this.useSqlite) {
      const r = this.db.prepare('SELECT COUNT(*) AS c FROM nodes').get();
      return r ? r.c : 0;
    }
    return Object.keys(this.mem.nodes).length;
  }

  getNodesByIds(ids) {
    const uniq = Array.from(new Set(ids || [])).filter(Boolean);
    if (uniq.length === 0) return [];
    if (!this.useSqlite) {
      return uniq.map((id) => this.mem.nodes[id]).filter(Boolean);
    }
    const out = [];
    const CHUNK = 400;
    for (let i = 0; i < uniq.length; i += CHUNK) {
      const slice = uniq.slice(i, i + CHUNK);
      const placeholders = slice.map(() => '?').join(',');
      const rows = this.db.prepare(`SELECT * FROM nodes WHERE id IN (${placeholders})`).all(...slice);
      out.push(...rows);
    }
    return out;
  }

  getNodesByFiles(filePaths) {
    const uniq = Array.from(new Set(filePaths || [])).filter(Boolean);
    if (uniq.length === 0) return [];
    if (!this.useSqlite) {
      const set = new Set(uniq);
      return Object.values(this.mem.nodes).filter((n) => set.has(n.file_path));
    }
    const out = [];
    const CHUNK = 300;
    for (let i = 0; i < uniq.length; i += CHUNK) {
      const slice = uniq.slice(i, i + CHUNK);
      const placeholders = slice.map(() => '?').join(',');
      out.push(...this.db.prepare(`SELECT * FROM nodes WHERE file_path IN (${placeholders})`).all(...slice));
    }
    return out;
  }

  getTopNodesByPageRank(limit = 320, excludeTests = true) {
    if (this.useSqlite) {
      const where = excludeTests
        ? "WHERE kind NOT IN ('File','DocSection','ConfigKey') AND is_test = 0"
        : "WHERE kind NOT IN ('File','DocSection','ConfigKey')";
      return this.db.prepare(`SELECT * FROM nodes ${where} ORDER BY pagerank DESC, qualified_name ASC LIMIT ?`).all(limit);
    }
    return Object.values(this.mem.nodes)
      .filter((n) => !['File', 'DocSection', 'ConfigKey'].includes(n.kind) && (!excludeTests || !n.is_test))
      .sort((a, b) => (b.pagerank - a.pagerank) || a.qualified_name.localeCompare(b.qualified_name))
      .slice(0, limit);
  }

  getTopHotspotNodes(minRisk = 35, limit = 12) {
    if (this.useSqlite) {
      return this.db.prepare("SELECT * FROM nodes WHERE risk_score >= ? AND kind != 'File' ORDER BY risk_score DESC, pagerank DESC LIMIT ?").all(minRisk, limit);
    }
    return Object.values(this.mem.nodes)
      .filter((n) => (n.risk_score || 0) >= minRisk && n.kind !== 'File')
      .sort((a, b) => (b.risk_score - a.risk_score) || (b.pagerank - a.pagerank))
      .slice(0, limit);
  }

  /**
   * Indexed SQL lookup for seed targets (by id, qualified_name, file_path, exact name, or suffix path).
   */
  findSeedNodes(targets) {
    const targetList = (Array.isArray(targets) ? targets : [targets])
      .filter(Boolean)
      .map((t) => String(t).replace(/\\/g, '/').trim())
      .filter(Boolean);
    if (targetList.length === 0) return [];
    if (!this.useSqlite) {
      const out = new Map();
      for (const t of targetList) {
        for (const n of Object.values(this.mem.nodes)) {
          if (n.id === t || n.qualified_name === t || n.file_path === t || n.name === t || n.file_path.endsWith(`/${t}`)) {
            out.set(n.id, n);
          }
        }
      }
      return Array.from(out.values());
    }
    const found = new Map();
    const stmtExact = this.db.prepare('SELECT * FROM nodes WHERE id = ? OR qualified_name = ? OR file_path = ? OR name = ? LIMIT 80');
    const stmtSuffix = this.db.prepare('SELECT * FROM nodes WHERE file_path LIKE ? LIMIT 40');
    for (const t of targetList) {
      for (const r of stmtExact.all(t, t, t, t)) found.set(r.id, r);
      if (t.includes('/') || t.includes('.')) {
        for (const r of stmtSuffix.all(`%/${t}`)) found.set(r.id, r);
      }
    }
    return Array.from(found.values());
  }

  getEdgesTouchingIds(ids, direction = 'both') {
    const uniq = Array.from(new Set(ids || [])).filter(Boolean);
    if (uniq.length === 0) return [];
    if (!this.useSqlite) {
      const set = new Set(uniq);
      return Object.values(this.mem.edges).filter((e) => {
        if (direction === 'in') return set.has(e.target_id);
        if (direction === 'out') return set.has(e.source_id);
        return set.has(e.source_id) || set.has(e.target_id);
      });
    }
    const seen = new Map();
    const CHUNK = 300;
    for (let i = 0; i < uniq.length; i += CHUNK) {
      const slice = uniq.slice(i, i + CHUNK);
      const ph = slice.map(() => '?').join(',');
      if (direction === 'in' || direction === 'both') {
        for (const e of this.db.prepare(`SELECT * FROM edges WHERE target_id IN (${ph})`).all(...slice)) {
          seen.set(e.id, e);
        }
      }
      if (direction === 'out' || direction === 'both') {
        for (const e of this.db.prepare(`SELECT * FROM edges WHERE source_id IN (${ph})`).all(...slice)) {
          seen.set(e.id, e);
        }
      }
    }
    return Array.from(seen.values());
  }

  getChunksByIds(ids) {
    const uniq = Array.from(new Set(ids || [])).filter(Boolean);
    if (uniq.length === 0) return [];
    if (!this.useSqlite) {
      return uniq.map((id) => this.mem.doc_chunks[id]).filter(Boolean);
    }
    const out = [];
    const CHUNK = 300;
    for (let i = 0; i < uniq.length; i += CHUNK) {
      const slice = uniq.slice(i, i + CHUNK);
      const ph = slice.map(() => '?').join(',');
      out.push(...this.db.prepare(`SELECT * FROM doc_chunks WHERE id IN (${ph})`).all(...slice));
    }
    return out;
  }

  getRationaleNodesForFiles(filePaths) {
    const uniq = Array.from(new Set(filePaths || [])).filter(Boolean);
    if (uniq.length === 0) return [];
    if (!this.useSqlite) {
      const set = new Set(uniq);
      return Object.values(this.mem.nodes).filter((n) => (n.kind === 'Rationale' || n.kind === 'ADR') && set.has(n.file_path));
    }
    const out = [];
    const CHUNK = 300;
    for (let i = 0; i < uniq.length; i += CHUNK) {
      const slice = uniq.slice(i, i + CHUNK);
      const ph = slice.map(() => '?').join(',');
      out.push(...this.db.prepare(`SELECT * FROM nodes WHERE kind IN ('Rationale','ADR') AND file_path IN (${ph})`).all(...slice));
    }
    return out;
  }

  getFileNodesForFiles(filePaths) {
    const uniq = Array.from(new Set(filePaths || [])).filter(Boolean);
    if (uniq.length === 0) return [];
    if (!this.useSqlite) {
      const set = new Set(uniq);
      return Object.values(this.mem.nodes).filter((n) => n.kind === 'File' && set.has(n.file_path));
    }
    const out = [];
    const CHUNK = 300;
    for (let i = 0; i < uniq.length; i += CHUNK) {
      const slice = uniq.slice(i, i + CHUNK);
      const ph = slice.map(() => '?').join(',');
      out.push(...this.db.prepare(`SELECT * FROM nodes WHERE kind = 'File' AND file_path IN (${ph})`).all(...slice));
    }
    return out;
  }

  getAllEdges() {
    if (this.useSqlite) {
      return this.db.prepare('SELECT * FROM edges ORDER BY id').all();
    }
    return Object.values(this.mem.edges).sort((a, b) => a.id.localeCompare(b.id));
  }

  replaceResolvedEdges(edges) {
    if (this.useSqlite) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.exec('DELETE FROM edges;');
        const ins = this.db.prepare(`
          INSERT OR REPLACE INTO edges (
            id, kind, source_id, target_id, file_path, line, confidence, confidence_tier, resolution, weight, extra
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const e of edges) {
          ins.run(
            e.id, e.kind, e.source_id, e.target_id, e.file_path,
            e.line || 0, e.confidence ?? 1.0, e.confidence_tier || 'EXTRACTED',
            e.resolution || 'direct', e.weight ?? 1.0,
            typeof e.extra === 'string' ? e.extra : JSON.stringify(e.extra || {})
          );
        }
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    } else {
      this.mem.edges = {};
      for (const e of edges) {
        this.mem.edges[e.id] = {
          ...e,
          extra: typeof e.extra === 'string' ? e.extra : JSON.stringify(e.extra || {})
        };
      }
    }
  }

  updateNodeMetrics(updates) {
    if (this.useSqlite) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        const stmt = this.db.prepare('UPDATE nodes SET pagerank = ?, community_id = ?, risk_score = ? WHERE id = ?');
        for (const u of updates) {
          stmt.run(u.pagerank ?? 0, u.community_id ?? -1, u.risk_score ?? 0, u.id);
        }
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    } else {
      for (const u of updates) {
        if (this.mem.nodes[u.id]) {
          this.mem.nodes[u.id].pagerank = u.pagerank ?? 0;
          this.mem.nodes[u.id].community_id = u.community_id ?? -1;
          this.mem.nodes[u.id].risk_score = u.risk_score ?? 0;
        }
      }
    }
  }

  replaceCommunities(communities) {
    if (this.useSqlite) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.exec('DELETE FROM communities;');
        const ins = this.db.prepare(`
          INSERT INTO communities (id, name, cohesion, node_count, file_count, top_hubs, languages, summary)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const c of communities) {
          ins.run(
            c.id, c.name, c.cohesion || 0, c.node_count || 0, c.file_count || 0,
            JSON.stringify(c.top_hubs || []), JSON.stringify(c.languages || []), c.summary || ''
          );
        }
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    } else {
      this.mem.communities = {};
      for (const c of communities) {
        this.mem.communities[c.id] = {
          ...c,
          top_hubs: JSON.stringify(c.top_hubs || []),
          languages: JSON.stringify(c.languages || [])
        };
      }
    }
  }

  getAllCommunities() {
    if (this.useSqlite) {
      return this.db.prepare('SELECT * FROM communities ORDER BY node_count DESC, id ASC').all();
    }
    return Object.values(this.mem.communities).sort((a, b) => (b.node_count - a.node_count) || (a.id - b.id));
  }

  replaceFlows(flows) {
    if (this.useSqlite) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.exec('DELETE FROM execution_flows;');
        const ins = this.db.prepare(`
          INSERT INTO execution_flows (id, entry_id, entry_name, file_path, node_ids, depth, file_spread, criticality, has_tests, security_sensitive)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const f of flows) {
          ins.run(
            f.id, f.entry_id, f.entry_name, f.file_path, JSON.stringify(f.node_ids || []),
            f.depth || 1, f.file_spread || 1, f.criticality || 0, f.has_tests ? 1 : 0, f.security_sensitive ? 1 : 0
          );
        }
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    } else {
      this.mem.execution_flows = {};
      for (const f of flows) {
        this.mem.execution_flows[f.id] = {
          ...f,
          node_ids: JSON.stringify(f.node_ids || []),
          has_tests: f.has_tests ? 1 : 0,
          security_sensitive: f.security_sensitive ? 1 : 0
        };
      }
    }
  }

  getAllFlows() {
    if (this.useSqlite) {
      return this.db.prepare('SELECT * FROM execution_flows ORDER BY criticality DESC, id ASC').all();
    }
    return Object.values(this.mem.execution_flows).sort((a, b) => (b.criticality - a.criticality));
  }

  replaceHyperedges(hyperedges) {
    if (this.useSqlite) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.exec('DELETE FROM hyperedges;');
        const ins = this.db.prepare(`
          INSERT INTO hyperedges (id, kind, label, member_ids, confidence, extra)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        for (const h of hyperedges) {
          ins.run(h.id, h.kind, h.label, JSON.stringify(h.member_ids || []), h.confidence ?? 0.85, JSON.stringify(h.extra || {}));
        }
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    } else {
      this.mem.hyperedges = {};
      for (const h of hyperedges) {
        this.mem.hyperedges[h.id] = {
          ...h,
          member_ids: JSON.stringify(h.member_ids || []),
          extra: JSON.stringify(h.extra || {})
        };
      }
    }
  }

  getAllHyperedges() {
    if (this.useSqlite) {
      return this.db.prepare('SELECT * FROM hyperedges ORDER BY id').all();
    }
    return Object.values(this.mem.hyperedges);
  }

  getAllChunks() {
    if (this.useSqlite) {
      return this.db.prepare('SELECT * FROM doc_chunks ORDER BY file_path, chunk_index').all();
    }
    return Object.values(this.mem.doc_chunks).sort((a, b) =>
      a.file_path.localeCompare(b.file_path) || (a.chunk_index - b.chunk_index)
    );
  }

  getChunksByFile(relPath) {
    if (this.useSqlite) {
      return this.db.prepare('SELECT * FROM doc_chunks WHERE file_path = ? ORDER BY chunk_index').all(relPath);
    }
    return Object.values(this.mem.doc_chunks)
      .filter((c) => c.file_path === relPath)
      .sort((a, b) => a.chunk_index - b.chunk_index);
  }

  upsertMemory(entry) {
    if (this.useSqlite) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.prepare('DELETE FROM memory_fts WHERE mem_id = ?').run(entry.id);
        this.db.prepare(`
          INSERT OR REPLACE INTO memory_entries (
            id, kind, state_key, title, content, area, status, superseded_by,
            seen_count, confidence, linked_files, linked_symbols, tags, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          entry.id, entry.kind, entry.state_key, entry.title, entry.content,
          entry.area || 'general', entry.status || 'active', entry.superseded_by || '',
          entry.seen_count || 1, entry.confidence ?? 0.9,
          typeof entry.linked_files === 'string' ? entry.linked_files : JSON.stringify(entry.linked_files || []),
          typeof entry.linked_symbols === 'string' ? entry.linked_symbols : JSON.stringify(entry.linked_symbols || []),
          typeof entry.tags === 'string' ? entry.tags : JSON.stringify(entry.tags || []),
          entry.created_at, entry.updated_at
        );
        const tagsStr = Array.isArray(entry.tags) ? entry.tags.join(' ') : String(entry.tags || '');
        this.db.prepare(`
          INSERT INTO memory_fts (mem_id, state_key, title, content, area, tags)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(entry.id, entry.state_key, entry.title, entry.content, entry.area || 'general', tagsStr);
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    } else {
      this.mem.memory_entries[entry.id] = {
        ...entry,
        linked_files: typeof entry.linked_files === 'string' ? entry.linked_files : JSON.stringify(entry.linked_files || []),
        linked_symbols: typeof entry.linked_symbols === 'string' ? entry.linked_symbols : JSON.stringify(entry.linked_symbols || []),
        tags: typeof entry.tags === 'string' ? entry.tags : JSON.stringify(entry.tags || [])
      };
    }
  }

  getAllMemories(includeSuperseded = false) {
    if (this.useSqlite) {
      const sql = includeSuperseded
        ? 'SELECT * FROM memory_entries ORDER BY updated_at DESC'
        : "SELECT * FROM memory_entries WHERE status = 'active' ORDER BY updated_at DESC";
      return this.db.prepare(sql).all();
    }
    return Object.values(this.mem.memory_entries)
      .filter((m) => includeSuperseded || m.status === 'active')
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  replaceConflicts(conflicts) {
    if (this.useSqlite) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.exec('DELETE FROM fact_conflicts;');
        const ins = this.db.prepare(`
          INSERT OR REPLACE INTO fact_conflicts (id, kind, severity, subject, description, source_a, source_b, detected_at, resolved)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const c of conflicts) {
          ins.run(c.id, c.kind, c.severity, c.subject, c.description, c.source_a, c.source_b, c.detected_at, c.resolved ? 1 : 0);
        }
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    } else {
      this.mem.fact_conflicts = {};
      for (const c of conflicts) {
        this.mem.fact_conflicts[c.id] = { ...c, resolved: c.resolved ? 1 : 0 };
      }
    }
  }

  getAllConflicts() {
    if (this.useSqlite) {
      return this.db.prepare('SELECT * FROM fact_conflicts WHERE resolved = 0 ORDER BY severity DESC, id ASC').all();
    }
    return Object.values(this.mem.fact_conflicts).filter((c) => !c.resolved);
  }

  /**
   * Column-weighted FTS5 BM25 search across nodes.
   * Weights: name(10), qualified_name(6), name_tokens(5), signature(3), docstring(2), rationale(2.5), file_path(1.5)
   */
  ftsSearchNodes(rawQuery, limit = 60) {
    if (!this.useSqlite) return [];
    const q = buildFtsQuery(rawQuery);
    if (!q) return [];
    try {
      const rows = this.db.prepare(`
        SELECT node_id, -bm25(nodes_fts, 10.0, 6.0, 5.0, 3.0, 2.0, 2.5, 1.5) AS score
        FROM nodes_fts
        WHERE nodes_fts MATCH ?
        ORDER BY score DESC
        LIMIT ?
      `).all(q, limit);
      return rows;
    } catch {
      return [];
    }
  }

  ftsSearchChunks(rawQuery, limit = 30) {
    if (!this.useSqlite) return [];
    const q = buildFtsQuery(rawQuery);
    if (!q) return [];
    try {
      return this.db.prepare(`
        SELECT chunk_id, -bm25(chunks_fts, 4.0, 5.0, 2.0, 1.5) AS score
        FROM chunks_fts
        WHERE chunks_fts MATCH ?
        ORDER BY score DESC
        LIMIT ?
      `).all(q, limit);
    } catch {
      return [];
    }
  }

  ftsSearchMemories(rawQuery, limit = 20) {
    if (!this.useSqlite) return [];
    const q = buildFtsQuery(rawQuery);
    if (!q) return [];
    try {
      return this.db.prepare(`
        SELECT mem_id, -bm25(memory_fts, 6.0, 5.0, 2.5, 3.0, 3.0) AS score
        FROM memory_fts
        WHERE memory_fts MATCH ?
        ORDER BY score DESC
        LIMIT ?
      `).all(q, limit);
    } catch {
      return [];
    }
  }

  getStats() {
    if (this.useSqlite) {
      const count = (t, where = '') => {
        const row = this.db.prepare(`SELECT COUNT(*) AS c FROM ${t} ${where}`).get();
        return row ? row.c : 0;
      };
      return {
        backend: 'sqlite-wal-fts5',
        db_path: this.dbPath,
        files: count('files'),
        nodes: count('nodes'),
        edges: count('edges'),
        hyperedges: count('hyperedges'),
        communities: count('communities'),
        flows: count('execution_flows'),
        doc_chunks: count('doc_chunks'),
        active_memories: count('memory_entries', "WHERE status = 'active'"),
        conflicts: count('fact_conflicts', 'WHERE resolved = 0'),
        last_indexed_at: this.getMeta('last_indexed_at', null),
        last_git_head: this.getMeta('last_git_head', null)
      };
    }
    return {
      backend: 'json-fallback',
      db_path: this.jsonPath,
      files: Object.keys(this.mem.files).length,
      nodes: Object.keys(this.mem.nodes).length,
      edges: Object.keys(this.mem.edges).length,
      hyperedges: Object.keys(this.mem.hyperedges).length,
      communities: Object.keys(this.mem.communities).length,
      flows: Object.keys(this.mem.execution_flows).length,
      doc_chunks: Object.keys(this.mem.doc_chunks).length,
      active_memories: Object.values(this.mem.memory_entries).filter((m) => m.status === 'active').length,
      conflicts: Object.values(this.mem.fact_conflicts).filter((c) => !c.resolved).length,
      last_indexed_at: this.getMeta('last_indexed_at', null),
      last_git_head: this.getMeta('last_git_head', null)
    };
  }
}

module.exports = {
  SynapseDB,
  SCHEMA_VERSION,
  tokenizeIdentifier,
  sha256,
  stableId,
  safeJsonParse,
  buildFtsQuery
};
