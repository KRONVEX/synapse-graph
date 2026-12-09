'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { sha256, stableId, tokenizeIdentifier } = require('./db.cjs');

const IGNORED_DIRS = new Set([
  '.git', '.hg', '.svn', 'node_modules', '.synapse', '.code-review-graph', 'graphify-out',
  'dist', 'build', 'out', 'target', 'coverage', '.next', '.nuxt', '.svelte-kit',
  '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.venv', 'venv', 'env',
  '.idea', '.vscode', '.gradle', '.dart_tool', 'vendor', 'Pods', 'bin', 'obj', '.cache',
  '.turbo', '.parcel-cache', 'storybook-static', 'bower_components'
]);

const EXT_TO_LANG = {
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
  '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript', '.tsx': 'typescript',
  '.py': 'python', '.pyi': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.kt': 'kotlin', '.kts': 'kotlin',
  '.c': 'c', '.h': 'c',
  '.cpp': 'cpp', '.cc': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp', '.hh': 'cpp',
  '.cs': 'csharp',
  '.php': 'php',
  '.rb': 'ruby',
  '.swift': 'swift',
  '.dart': 'dart',
  '.sh': 'bash', '.bash': 'bash', '.zsh': 'bash',
  '.sql': 'sql',
  '.graphql': 'graphql', '.gql': 'graphql',
  '.prisma': 'prisma',
  '.tf': 'terraform', '.hcl': 'terraform',
  '.md': 'markdown', '.mdx': 'markdown', '.rst': 'markdown', '.txt': 'markdown',
  '.json': 'json',
  '.yaml': 'yaml', '.yml': 'yaml',
  '.toml': 'toml',
  '.vue': 'javascript', '.svelte': 'javascript', '.astro': 'javascript'
};

const DOC_LANGS = new Set(['markdown']);
const CONFIG_LANGS = new Set(['json', 'yaml', 'toml', 'terraform']);

const IMPORTANT_ROOT_FILES = new Set([
  'README.md', 'AGENTS.md', 'CLAUDE.md', 'SKILL.md', 'ARCHITECTURE.md', 'SECURITY.md',
  'package.json', 'tsconfig.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'pom.xml',
  'build.gradle', 'Dockerfile', 'docker-compose.yml', 'docker-compose.yaml', 'Makefile',
  'schema.prisma', 'openapi.yaml', 'openapi.json'
]);

const TEST_PATH_RE = /(^|\/)(test|tests|__tests__|spec|specs|e2e|integration)(\/|$)|\.(test|spec)\.[^.]+$|_test\.[^.]+$/i;

const KEYWORD_STOP = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'new', 'throw', 'typeof', 'instanceof',
  'void', 'delete', 'await', 'async', 'yield', 'super', 'this', 'self', 'cls', 'true', 'false',
  'null', 'none', 'nil', 'undefined', 'and', 'or', 'not', 'in', 'is', 'as', 'from', 'import',
  'export', 'default', 'class', 'function', 'def', 'fn', 'func', 'var', 'let', 'const', 'val',
  'pub', 'public', 'private', 'protected', 'static', 'final', 'override', 'struct', 'enum',
  'interface', 'type', 'impl', 'trait', 'package', 'module', 'namespace', 'using', 'try',
  'except', 'finally', 'else', 'elif', 'match', 'case', 'break', 'continue', 'pass', 'raise',
  'print', 'println', 'console', 'log', 'len', 'str', 'int', 'float', 'bool', 'dict', 'list',
  'set', 'tuple', 'range', 'map', 'filter', 'reduce', 'push', 'pop', 'shift', 'slice', 'join',
  'split', 'trim', 'replace', 'includes', 'indexOf', 'keys', 'values', 'entries', 'assign',
  'stringify', 'parse', 'require', 'resolve', 'reject', 'then', 'catch', 'format', 'error',
  'warn', 'info', 'debug', 'assert', 'expect', 'describe', 'it', 'test', 'ok', 'err', 'some',
  'make', 'append', 'close', 'open', 'read', 'write', 'get', 'has', 'add', 'remove', 'clear'
]);

function normalizeRelPath(repoRoot, absPath) {
  return path.relative(repoRoot, absPath).split(path.sep).join('/');
}

function detectLanguage(relPath) {
  const base = path.basename(relPath);
  if (base === 'Dockerfile' || base.startsWith('Dockerfile.')) return 'yaml';
  if (base === 'Makefile') return 'bash';
  const ext = path.extname(relPath).toLowerCase();
  return EXT_TO_LANG[ext] || null;
}

function isTestFile(relPath) {
  return TEST_PATH_RE.test(relPath);
}

function discoverFiles(repoRoot, options = {}) {
  const maxFileBytes = options.maxFileBytes || 2 * 1024 * 1024;
  const maxFiles = options.maxFiles || 100000;
  const results = [];

  function walk(dir) {
    if (results.length >= maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (results.length >= maxFiles) return;
      if (ent.isDirectory()) {
        if (IGNORED_DIRS.has(ent.name)) continue;
        if (ent.name.startsWith('.') && ent.name !== '.github' && ent.name !== '.claude-plugin') continue;
        walk(path.join(dir, ent.name));
      } else if (ent.isFile()) {
        const absPath = path.join(dir, ent.name);
        const relPath = normalizeRelPath(repoRoot, absPath);
        const lang = detectLanguage(relPath);
        if (!lang) continue;
        if (relPath.endsWith('.min.js') || relPath.endsWith('.min.css') || relPath.endsWith('package-lock.json') || relPath.endsWith('yarn.lock') || relPath.endsWith('pnpm-lock.yaml')) {
          continue;
        }
        let stat;
        try {
          stat = fs.statSync(absPath);
        } catch {
          continue;
        }
        if (stat.size > maxFileBytes) continue;
        results.push({
          rel_path: relPath,
          abs_path: absPath,
          language: lang,
          file_type: DOC_LANGS.has(lang) ? 'document' : CONFIG_LANGS.has(lang) ? 'config' : 'code',
          mtime_ms: Math.floor(stat.mtimeMs),
          size_bytes: stat.size,
          is_test: isTestFile(relPath)
        });
      }
    }
  }

  walk(repoRoot);
  return results;
}

/**
 * Compute approximate block end line using brace/indent tracking.
 */
function findBlockEndLine(lines, startIdx, lang) {
  const maxScan = Math.min(lines.length - 1, startIdx + 220);
  if (lang === 'python' || lang === 'yaml') {
    const baseIndent = (lines[startIdx].match(/^(\s*)/) || ['', ''])[1].length;
    let endIdx = startIdx;
    for (let i = startIdx + 1; i <= maxScan; i++) {
      const line = lines[i];
      if (!line.trim() || line.trim().startsWith('#')) continue;
      const indent = (line.match(/^(\s*)/) || ['', ''])[1].length;
      if (indent <= baseIndent) break;
      endIdx = i;
    }
    return endIdx + 1;
  }

  // Brace-delimited languages
  let depth = 0;
  let seenOpen = false;
  for (let i = startIdx; i <= maxScan; i++) {
    const clean = lines[i].replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '').replace(/\/\/.*$/, '');
    for (const ch of clean) {
      if (ch === '{') {
        depth++;
        seenOpen = true;
      } else if (ch === '}') {
        depth--;
        if (seenOpen && depth <= 0) return i + 1;
      }
    }
    if (!seenOpen && i > startIdx + 3 && /;\s*$/.test(clean)) {
      return i + 1;
    }
  }
  return Math.min(lines.length, startIdx + 15);
}

/**
 * Extract immediately preceding doc comment and any #WHY / #NOTE / #INVARIANT / #SECURITY rationale.
 */
function extractLeadingDocsAndRationale(lines, startIdx) {
  const docLines = [];
  const rationales = [];
  for (let i = startIdx - 1; i >= Math.max(0, startIdx - 14); i--) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      if (docLines.length > 0) break;
      continue;
    }
    if (/^(\/\/|\/\*|\*|#|"""|'''|@)/.test(trimmed)) {
      if (trimmed.startsWith('@')) continue; // skip decorators when scanning comments above
      const cleaned = trimmed
        .replace(/^\/\*\*?/, '')
        .replace(/\*\/$/, '')
        .replace(/^\*\s?/, '')
        .replace(/^\/\/\/?\s?/, '')
        .replace(/^#+\s?/, '')
        .trim();
      if (cleaned) {
        docLines.unshift(cleaned);
        if (/^(WHY|NOTE|INVARIANT|SECURITY|RATIONALE|DECISION|WARNING)\s*:/i.test(cleaned)) {
          rationales.unshift(cleaned);
        }
      }
    } else {
      break;
    }
  }
  return {
    docstring: docLines.slice(0, 6).join(' ').slice(0, 420),
    rationale: rationales.join(' | ').slice(0, 420)
  };
}

/**
 * Detect dynamic / static-analysis blind spots in a source file for Honest Uncertainty Markers.
 */
function detectDynamicPatterns(content, lang) {
  const blindSpots = [];
  if (lang === 'python' && /\b(getattr|setattr|importlib\.import_module|__import__|globals\(\)\[|eval\(|exec\()/.test(content)) {
    blindSpots.push('Python dynamic dispatch (getattr/importlib/eval)');
  }
  if ((lang === 'javascript' || lang === 'typescript') && /(\[[^\]]+\]\s*\(|new Function\(|eval\(|Proxy\(|require\([^'"`])/.test(content)) {
    blindSpots.push('JS/TS dynamic property call or dynamic require()');
  }
  if (lang === 'java' && /\b(Class\.forName|getDeclaredMethod|Proxy\.newProxyInstance|@Autowired)\b/.test(content)) {
    blindSpots.push('Java reflection or Spring DI wiring');
  }
  if (lang === 'php' && /\b(call_user_func|app\(|resolve\(|__call)\b/.test(content)) {
    blindSpots.push('PHP dynamic call or container DI');
  }
  if (lang === 'go' && /\breflect\.(ValueOf|TypeOf)\b/.test(content)) {
    blindSpots.push('Go reflection or implicit interface dispatch');
  }
  return blindSpots;
}

/**
 * Extract symbols, imports, calls, routes, rationale nodes, and references from code files.
 */
function parseCodeFile(fileRec, content) {
  const relPath = fileRec.rel_path;
  const lang = fileRec.language;
  const lines = content.split(/\r?\n/);
  const nodes = [];
  const edges = [];

  const fileNodeId = stableId('file', relPath);
  const blindSpots = detectDynamicPatterns(content, lang);

  nodes.push({
    id: fileNodeId,
    qualified_name: relPath,
    kind: 'File',
    name: path.basename(relPath),
    file_path: relPath,
    line_start: 1,
    line_end: lines.length,
    language: lang,
    parent_name: path.dirname(relPath) === '.' ? '' : path.dirname(relPath),
    signature: `${lang} file (${lines.length} lines)`,
    docstring: '',
    rationale: '',
    modifiers: IMPORTANT_ROOT_FILES.has(path.basename(relPath)) ? ['important_root'] : [],
    is_test: fileRec.is_test,
    extra: { blind_spots: blindSpots }
  });

  const definedSymbols = [];
  const seenQual = new Map();
  let currentClass = null;
  let currentClassEnd = -1;

  function addSymbol(kind, name, lineIdx, signature, modifiers = [], parentOverride = null, extra = {}) {
    if (!name || KEYWORD_STOP.has(name) || name.length < 2) return null;
    const lineStart = lineIdx + 1;
    const lineEnd = kind === 'Endpoint' || kind === 'Rationale' ? lineStart : findBlockEndLine(lines, lineIdx, lang);
    const parentName = parentOverride !== null
      ? parentOverride
      : (currentClass && lineStart > currentClass.line_start && lineStart <= currentClassEnd ? currentClass.name : '');
    const baseQual = parentName ? `${relPath}::${parentName}.${name}` : `${relPath}::${name}`;
    const count = (seenQual.get(baseQual) || 0) + 1;
    seenQual.set(baseQual, count);
    const qualifiedName = count > 1 ? `${baseQual}:S${sha256(signature).slice(0, 8)}` : baseQual;
    const id = stableId('sym', qualifiedName);
    const { docstring, rationale } = kind === 'Rationale'
      ? { docstring: '', rationale: signature }
      : extractLeadingDocsAndRationale(lines, lineIdx);

    const isTestSym = fileRec.is_test || /^(test_|Test|it_|spec_)/.test(name) || modifiers.includes('test');
    const symKind = isTestSym && kind === 'Function' ? 'Test' : kind;

    const node = {
      id,
      qualified_name: qualifiedName,
      kind: symKind,
      name,
      file_path: relPath,
      line_start: lineStart,
      line_end: lineEnd,
      language: lang,
      parent_name: parentName,
      signature: signature.trim().slice(0, 220),
      docstring,
      rationale,
      modifiers,
      is_test: isTestSym,
      extra
    };
    nodes.push(node);
    definedSymbols.push(node);

    // File CONTAINS Symbol
    edges.push({
      id: stableId('edge', `${fileNodeId}:CONTAINS:${id}`),
      kind: 'CONTAINS',
      source_id: parentName && currentClass ? currentClass.id : fileNodeId,
      target_id: id,
      file_path: relPath,
      line: lineStart,
      confidence: 1.0,
      confidence_tier: 'EXTRACTED',
      resolution: 'direct',
      weight: 0.5,
      extra: {}
    });

    if (kind === 'Class' || kind === 'Interface' || kind === 'Struct' || kind === 'Trait') {
      currentClass = node;
      currentClassEnd = lineEnd;
    }
    return node;
  }

  function addImportEdge(specifier, lineNum, importContext = 'runtime') {
    if (!specifier) return;
    const cleanSpec = specifier.trim().replace(/^['"`]|['"`]$/g, '');
    if (!cleanSpec) return;
    edges.push({
      id: stableId('edge', `${fileNodeId}:IMPORTS_FROM:${cleanSpec}:${lineNum}`),
      kind: 'IMPORTS_FROM',
      source_id: fileNodeId,
      target_id: `UNRESOLVED_IMPORT::${cleanSpec}`,
      file_path: relPath,
      line: lineNum,
      confidence: 0.9,
      confidence_tier: 'INFERRED',
      resolution: 'unresolved',
      weight: importContext === 'type_only' ? 0.35 : 1.0,
      extra: { raw_specifier: cleanSpec, import_context: importContext }
    });
  }

  function addInheritanceEdge(childId, baseName, kind, lineNum) {
    if (!baseName || baseName.length < 2) return;
    const clean = baseName.replace(/<.*>/g, '').trim().split('.').pop();
    if (!clean || KEYWORD_STOP.has(clean.toLowerCase())) return;
    edges.push({
      id: stableId('edge', `${childId}:${kind}:${clean}:${lineNum}`),
      kind,
      source_id: childId,
      target_id: `UNRESOLVED_SYM::${clean}`,
      file_path: relPath,
      line: lineNum,
      confidence: 0.85,
      confidence_tier: 'INFERRED',
      resolution: 'unresolved',
      weight: 1.2,
      extra: { raw_target: clean }
    });
  }

  // Pass 1: Line-oriented structural extraction
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const lineNum = i + 1;
    if (!trimmed) continue;

    if (currentClass && lineNum > currentClassEnd) {
      currentClass = null;
      currentClassEnd = -1;
    }

    // Extract explicit #WHY / // WHY / // INVARIANT / // SECURITY rationale nodes
    const ratMatch = trimmed.match(/^(?:\/\/|#|\*)\s*(WHY|INVARIANT|SECURITY|DECISION|ADR)\s*:\s*(.{8,})/i);
    if (ratMatch) {
      const rKind = ratMatch[1].toUpperCase();
      const rText = ratMatch[2].trim();
      const rName = `${rKind}: ${rText.slice(0, 64)}`;
      addSymbol('Rationale', rName, i, `${rKind}: ${rText}`, [rKind.toLowerCase()], '');
      continue;
    }

    // JavaScript / TypeScript
    if (lang === 'javascript' || lang === 'typescript') {
      // Imports
      const impFrom = trimmed.match(/^import\s+(type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/);
      if (impFrom) {
        addImportEdge(impFrom[2], lineNum, impFrom[1] ? 'type_only' : 'runtime');
        continue;
      }
      const reqMatch = trimmed.match(/require\s*\(\s*['"]([^'"]+)['"]\s*\)/);
      if (reqMatch) {
        addImportEdge(reqMatch[1], lineNum, 'runtime');
      }

      // Routes (Express / Fastify / Hono)
      const routeMatch = trimmed.match(/\b(?:app|router|server|fastify)\.(get|post|put|delete|patch|use)\s*\(\s*['"`]([^'"`]+)['"`]/i);
      if (routeMatch) {
        const ep = addSymbol('Endpoint', `${routeMatch[1].toUpperCase()} ${routeMatch[2]}`, i, trimmed, ['http_route', routeMatch[1].toLowerCase()], '');
        if (ep) ep.extra.route_path = routeMatch[2];
      }

      // Class / Interface / Type / Enum
      const clsMatch = trimmed.match(/^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(class|interface|enum)\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+([A-Za-z_$][\w$.]*))?(?:\s+implements\s+([A-Za-z0-9_$,\s.]+))?/);
      if (clsMatch) {
        const kind = clsMatch[1] === 'class' ? 'Class' : clsMatch[1] === 'interface' ? 'Interface' : 'Type';
        const mods = [];
        if (/^export\b/.test(trimmed)) mods.push('export');
        const node = addSymbol(kind, clsMatch[2], i, trimmed, mods, '');
        if (node && clsMatch[3]) addInheritanceEdge(node.id, clsMatch[3], 'INHERITS', lineNum);
        if (node && clsMatch[4]) {
          for (const iface of clsMatch[4].split(',')) addInheritanceEdge(node.id, iface.trim(), 'IMPLEMENTS', lineNum);
        }
        continue;
      }

      const typeAlias = trimmed.match(/^(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]+>)?\s*=/);
      if (typeAlias) {
        addSymbol('Type', typeAlias[1], i, trimmed, /^export\b/.test(trimmed) ? ['export'] : [], '');
        continue;
      }

      // Function declarations
      const fnMatch = trimmed.match(/^(?:export\s+)?(?:default\s+)?(async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/);
      if (fnMatch) {
        const mods = [];
        if (/^export\b/.test(trimmed)) mods.push('export');
        if (fnMatch[1]) mods.push('async');
        addSymbol('Function', fnMatch[2], i, trimmed, mods);
        continue;
      }

      // Const/let arrow or function expression
      const arrowMatch = trimmed.match(/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/);
      if (arrowMatch) {
        const mods = [];
        if (/^export\b/.test(trimmed)) mods.push('export');
        if (arrowMatch[2]) mods.push('async');
        addSymbol('Function', arrowMatch[1], i, trimmed, mods);
        continue;
      }

      // Class methods
      if (currentClass) {
        const methMatch = trimmed.match(/^(?:public\s+|private\s+|protected\s+|static\s+|readonly\s+|override\s+|async\s+|get\s+|set\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]+>)?\s*\([^)]*\)\s*(?::[^{]+)?\{/);
        if (methMatch && !KEYWORD_STOP.has(methMatch[1]) && methMatch[1] !== 'constructor') {
          addSymbol('Function', methMatch[1], i, trimmed, ['method']);
        }
      }
      continue;
    }

    // Python
    if (lang === 'python') {
      const pyImp = trimmed.match(/^(?:from\s+([\w.]+)\s+import\s+(.+)|import\s+([\w.,\s]+))/);
      if (pyImp) {
        const mod = pyImp[1] || pyImp[3].split(',')[0].trim().split(/\s+/)[0];
        addImportEdge(mod, lineNum, 'runtime');
        continue;
      }
      const pyRoute = trimmed.match(/^@(?:app|router|bp|api)\.(get|post|put|delete|patch|route)\s*\(\s*['"]([^'"]+)['"]/i);
      if (pyRoute) {
        addSymbol('Endpoint', `${pyRoute[1].toUpperCase()} ${pyRoute[2]}`, i, trimmed, ['http_route'], '');
        continue;
      }
      const pyCls = trimmed.match(/^class\s+([A-Za-z_]\w*)(?:\s*\(([^)]+)\))?\s*:/);
      if (pyCls) {
        const node = addSymbol('Class', pyCls[1], i, trimmed, [], '');
        if (node && pyCls[2]) {
          for (const base of pyCls[2].split(',')) addInheritanceEdge(node.id, base.trim(), 'INHERITS', lineNum);
        }
        continue;
      }
      const pyDef = trimmed.match(/^(async\s+)?def\s+([A-Za-z_]\w*)\s*\(/);
      if (pyDef) {
        const mods = pyDef[1] ? ['async'] : [];
        if (i > 0 && /^@(?:app|router|mcp\.tool|tool|pytest)/.test(lines[i - 1].trim())) {
          mods.push('entrypoint');
        }
        addSymbol('Function', pyDef[2], i, trimmed, mods);
      }
      continue;
    }

    // Go
    if (lang === 'go') {
      const goImp = trimmed.match(/^(?:import\s+)?(?:[A-Za-z_]\w*\s+)?"([^"]+)"/);
      if (goImp && (trimmed.startsWith('import') || (i > 0 && /import\s*\(/.test(lines.slice(Math.max(0, i - 15), i).join('\n'))))) {
        addImportEdge(goImp[1], lineNum, 'runtime');
        continue;
      }
      const goType = trimmed.match(/^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/);
      if (goType) {
        addSymbol(goType[2] === 'interface' ? 'Interface' : 'Struct', goType[1], i, trimmed, [], '');
        continue;
      }
      const goFn = trimmed.match(/^func\s+(?:\(\s*\w+\s+\*?([A-Za-z_]\w*)\s*\)\s+)?([A-Za-z_]\w*)\s*\(/);
      if (goFn) {
        addSymbol('Function', goFn[2], i, trimmed, goFn[1] ? ['method'] : [], goFn[1] || '');
      }
      continue;
    }

    // Rust
    if (lang === 'rust') {
      const rsUse = trimmed.match(/^(?:pub\s+)?use\s+([\w:]+(?:crate|super|self)?[\w:]*)/);
      if (rsUse) {
        addImportEdge(rsUse[1], lineNum, 'runtime');
        continue;
      }
      const rsType = trimmed.match(/^(?:pub(?:\([^)]+\))?\s+)?(struct|enum|trait)\s+([A-Za-z_]\w*)/);
      if (rsType) {
        const k = rsType[1] === 'trait' ? 'Interface' : rsType[1] === 'struct' ? 'Struct' : 'Type';
        addSymbol(k, rsType[2], i, trimmed, /^pub\b/.test(trimmed) ? ['export'] : [], '');
        continue;
      }
      const rsFn = trimmed.match(/^(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)\s*(?:<[^>]+>)?\s*\(/);
      if (rsFn) {
        const mods = [];
        if (/^pub\b/.test(trimmed)) mods.push('export');
        if (/\basync\b/.test(trimmed)) mods.push('async');
        if (i > 0 && /#\[test\]/.test(lines[i - 1])) mods.push('test');
        addSymbol('Function', rsFn[1], i, trimmed, mods);
      }
      continue;
    }

    // Java / Kotlin / C# / PHP / Swift / Dart / Ruby
    if (['java', 'kotlin', 'csharp', 'php', 'swift', 'dart', 'ruby'].includes(lang)) {
      const imp = trimmed.match(/^(?:import|using|use|require|require_relative)\s+['"]?([A-Za-z0-9_./\\:-]+)['"]?/);
      if (imp) {
        addImportEdge(imp[1], lineNum, 'runtime');
        continue;
      }
      const ep = trimmed.match(/^@(?:GetMapping|PostMapping|PutMapping|DeleteMapping|RequestMapping|HttpGet|HttpPost)\s*\(\s*['"]([^'"]+)['"]/);
      if (ep) {
        addSymbol('Endpoint', ep[1], i, trimmed, ['http_route'], '');
        continue;
      }
      const cls = trimmed.match(/^(?:public\s+|private\s+|protected\s+|internal\s+|abstract\s+|final\s+|sealed\s+|data\s+|open\s+)*(class|interface|record|enum|trait|protocol)\s+([A-Za-z_]\w*)(?:\s*(?::|extends)\s+([A-Za-z_][\w.]*))?/);
      if (cls) {
        const k = (cls[1] === 'interface' || cls[1] === 'protocol' || cls[1] === 'trait') ? 'Interface' : 'Class';
        const node = addSymbol(k, cls[2], i, trimmed, [], '');
        if (node && cls[3]) addInheritanceEdge(node.id, cls[3], 'INHERITS', lineNum);
        continue;
      }
      const fn = trimmed.match(/^(?:public\s+|private\s+|protected\s+|internal\s+|static\s+|override\s+|async\s+|suspend\s+|virtual\s+|final\s+)*(?:fun|func|function|def|[\w<>\[\]?]+)\s+([A-Za-z_]\w*)\s*\([^)]*\)/);
      if (fn && !KEYWORD_STOP.has(fn[1])) {
        addSymbol('Function', fn[1], i, trimmed, []);
      }
      continue;
    }

    // C / C++
    if (lang === 'c' || lang === 'cpp') {
      const inc = trimmed.match(/^#include\s+[<"]([^>"]+)[>"]/);
      if (inc) {
        addImportEdge(inc[1], lineNum, 'runtime');
        continue;
      }
      const cCls = trimmed.match(/^(?:class|struct)\s+([A-Za-z_]\w*)/);
      if (cCls && !trimmed.endsWith(';')) {
        addSymbol('Struct', cCls[1], i, trimmed, [], '');
        continue;
      }
      const cFn = trimmed.match(/^(?:static\s+|inline\s+|virtual\s+|extern\s+)*[\w:*&<>]+\s+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const\s*)?\{/);
      if (cFn && !KEYWORD_STOP.has(cFn[1])) {
        addSymbol('Function', cFn[1], i, trimmed, []);
      }
      continue;
    }

    // SQL / GraphQL / Prisma / Bash
    if (lang === 'sql') {
      const tbl = trimmed.match(/^CREATE\s+(?:OR\s+REPLACE\s+)?(TABLE|VIEW|FUNCTION|PROCEDURE)\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([A-Za-z_][\w.]*)[`"']?/i);
      if (tbl) {
        addSymbol(tbl[1].toUpperCase() === 'TABLE' ? 'Schema' : 'Function', tbl[2], i, trimmed, ['sql'], '');
      }
    } else if (lang === 'graphql' || lang === 'prisma') {
      const gq = trimmed.match(/^(?:type|input|interface|model|enum)\s+([A-Za-z_]\w*)/);
      if (gq) addSymbol('Schema', gq[1], i, trimmed, [lang], '');
    } else if (lang === 'bash') {
      const sh = trimmed.match(/^(?:function\s+)?([A-Za-z_]\w*)\s*\(\)\s*\{/);
      if (sh) addSymbol('Function', sh[1], i, trimmed, ['shell'], '');
    }
  }

  // Pass 2: Extract call-site edges scoped to enclosing symbol (or file)
  const sortedSyms = definedSymbols
    .filter((s) => s.kind === 'Function' || s.kind === 'Test' || s.kind === 'Class')
    .sort((a, b) => (a.line_end - a.line_start) - (b.line_end - b.line_start));

  function enclosingOwner(lineNum) {
    for (const s of sortedSyms) {
      if (lineNum >= s.line_start && lineNum <= s.line_end) return s;
    }
    return null;
  }

  const callRe = /\b([A-Za-z_][A-Za-z0-9_]{2,})\s*\(/g;
  const seenCalls = new Set();

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) continue;
    // Strip strings to prevent false calls inside string literals
    const codeOnly = raw.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*$/, '');
    const owner = enclosingOwner(lineNum);
    const sourceId = owner ? owner.id : fileNodeId;

    callRe.lastIndex = 0;
    let m;
    while ((m = callRe.exec(codeOnly)) !== null) {
      const callee = m[1];
      if (KEYWORD_STOP.has(callee) || KEYWORD_STOP.has(callee.toLowerCase())) continue;
      if (owner && callee === owner.name && lineNum === owner.line_start) continue; // skip own declaration
      const callKey = `${sourceId}::${callee}`;
      if (seenCalls.has(callKey)) continue;
      seenCalls.add(callKey);

      edges.push({
        id: stableId('edge', `${sourceId}:CALLS:${callee}:${lineNum}`),
        kind: 'CALLS',
        source_id: sourceId,
        target_id: `UNRESOLVED_SYM::${callee}`,
        file_path: relPath,
        line: lineNum,
        confidence: 0.75,
        confidence_tier: 'INFERRED',
        resolution: 'unresolved',
        weight: 1.0,
        extra: { raw_target: callee }
      });
    }
  }

  return { nodes, edges, chunks: [] };
}

/**
 * Parse Markdown / ADR / RFC documents using:
 * - LightRAG-inspired H1 > H2 > H3 Breadcrumb Context Injection
 * - Cognee-inspired Paragraph-Anchored Chunk Hashing
 * - Obsidian [[wikilink]] & code symbol cross-referencing
 */
function parseDocFile(fileRec, content) {
  const relPath = fileRec.rel_path;
  const lines = content.split(/\r?\n/);
  const nodes = [];
  const edges = [];
  const chunks = [];

  const isAdr = /(^|\/)(adr|adrs|decisions|rfc|rfcs|architecture)(\/|$)|^ADR[-_ ]?\d+/i.test(relPath) || /^#\s+ADR[-_ ]?\d+/im.test(content);
  const fileNodeId = stableId('doc', relPath);

  nodes.push({
    id: fileNodeId,
    qualified_name: relPath,
    kind: isAdr ? 'ADR' : 'Document',
    name: path.basename(relPath),
    file_path: relPath,
    line_start: 1,
    line_end: lines.length,
    language: 'markdown',
    parent_name: path.dirname(relPath) === '.' ? '' : path.dirname(relPath),
    signature: isAdr ? `Architecture Decision Record (${lines.length} lines)` : `Markdown Document (${lines.length} lines)`,
    docstring: '',
    rationale: isAdr ? 'Architectural decision document' : '',
    modifiers: isAdr ? ['adr'] : ['doc'],
    is_test: false,
    extra: { is_adr: isAdr }
  });

  const headingStack = [];
  let buf = [];
  let bufStart = 1;
  let currentHeading = path.basename(relPath);
  let chunkIndex = 0;

  function flushChunk(endLine) {
    const text = buf.join('\n').trim();
    if (text.length < 24) {
      buf = [];
      return;
    }
    const breadcrumbs = headingStack.map((h) => h.text).join(' > ') || path.basename(relPath);
    const contentHash = sha256(`${breadcrumbs}\n${text}`);
    const chunkId = stableId('chunk', `${relPath}:${chunkIndex}:${contentHash.slice(0, 10)}`);

    // Extract code identifiers inside backticks `SymbolName` and Obsidian [[wikilinks]]
    const mentioned = new Set();
    const backtickRe = /`([A-Za-z_][A-Za-z0-9_./:-]{2,64})`/g;
    let bm;
    while ((bm = backtickRe.exec(text)) !== null) {
      const sym = bm[1].replace(/\(\)$/, '');
      if (!KEYWORD_STOP.has(sym.toLowerCase())) mentioned.add(sym);
    }

    const wikiRe = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
    let wm;
    while ((wm = wikiRe.exec(text)) !== null) {
      const target = wm[1].trim();
      if (target) {
        edges.push({
          id: stableId('edge', `${fileNodeId}:LINKS_TO:${target}:${bufStart}`),
          kind: 'LINKS_TO',
          source_id: fileNodeId,
          target_id: `UNRESOLVED_DOC::${target}`,
          file_path: relPath,
          line: bufStart,
          confidence: 0.9,
          confidence_tier: 'INFERRED',
          resolution: 'unresolved',
          weight: 0.8,
          extra: { raw_target: target }
        });
      }
    }

    const mentionedArr = Array.from(mentioned).slice(0, 30);
    chunks.push({
      id: chunkId,
      file_path: relPath,
      chunk_index: chunkIndex++,
      breadcrumbs,
      heading: currentHeading,
      content: text.slice(0, 2400),
      content_hash: contentHash,
      line_start: bufStart,
      line_end: endLine,
      mentioned_symbols: mentionedArr,
      is_adr: isAdr
    });

    // Create section node for key headings
    if (headingStack.length > 0 && headingStack.length <= 3) {
      const secQual = `${relPath}#${breadcrumbs}`;
      const secId = stableId('sec', secQual);
      nodes.push({
        id: secId,
        qualified_name: secQual,
        kind: isAdr ? 'ADR' : 'DocSection',
        name: currentHeading,
        file_path: relPath,
        line_start: bufStart,
        line_end: endLine,
        language: 'markdown',
        parent_name: path.basename(relPath),
        signature: breadcrumbs,
        docstring: text.slice(0, 260).replace(/\s+/g, ' '),
        rationale: isAdr ? text.slice(0, 300).replace(/\s+/g, ' ') : '',
        modifiers: isAdr ? ['adr'] : ['section'],
        is_test: false,
        extra: { breadcrumbs }
      });
      edges.push({
        id: stableId('edge', `${fileNodeId}:CONTAINS:${secId}`),
        kind: 'CONTAINS',
        source_id: fileNodeId,
        target_id: secId,
        file_path: relPath,
        line: bufStart,
        confidence: 1.0,
        confidence_tier: 'EXTRACTED',
        resolution: 'direct',
        weight: 0.5,
        extra: {}
      });
      for (const sym of mentionedArr) {
        const cleanSym = sym.includes('/') ? sym : sym.split('.').pop();
        edges.push({
          id: stableId('edge', `${secId}:DESCRIBES:${cleanSym}`),
          kind: isAdr ? 'GOVERNED_BY' : 'DESCRIBES',
          source_id: secId,
          target_id: `UNRESOLVED_SYM::${cleanSym}`,
          file_path: relPath,
          line: bufStart,
          confidence: 0.75,
          confidence_tier: 'INFERRED',
          resolution: 'unresolved',
          weight: 0.9,
          extra: { raw_target: sym }
        });
      }
    }

    buf = [];
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hMatch = line.match(/^(#{1,4})\s+(.+)/);
    if (hMatch) {
      flushChunk(i);
      const level = hMatch[1].length;
      const text = hMatch[2].replace(/\s+#+$/, '').trim();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, text });
      currentHeading = text;
      bufStart = i + 1;
      buf = [line];
    } else {
      if (buf.length === 0) bufStart = i + 1;
      buf.push(line);
      if (buf.join('\n').length >= 1600 && line.trim() === '') {
        flushChunk(i + 1);
      }
    }
  }
  flushChunk(lines.length);

  return { nodes, edges, chunks };
}

/**
 * Value-free structural config parser (JSON / YAML / TOML / Terraform).
 * Discards secret values while preserving structural keys & dependencies.
 */
function parseConfigFile(fileRec, content) {
  const relPath = fileRec.rel_path;
  const lang = fileRec.language;
  const lines = content.split(/\r?\n/);
  const nodes = [];
  const edges = [];

  const fileNodeId = stableId('cfg', relPath);
  nodes.push({
    id: fileNodeId,
    qualified_name: relPath,
    kind: 'Config',
    name: path.basename(relPath),
    file_path: relPath,
    line_start: 1,
    line_end: lines.length,
    language: lang,
    parent_name: path.dirname(relPath) === '.' ? '' : path.dirname(relPath),
    signature: `${lang} config (${lines.length} lines)`,
    docstring: '',
    rationale: '',
    modifiers: IMPORTANT_ROOT_FILES.has(path.basename(relPath)) ? ['important_root'] : ['config'],
    is_test: false,
    extra: {}
  });

  if (path.basename(relPath) === 'package.json') {
    try {
      const pkg = JSON.parse(content);
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      for (const depName of Object.keys(deps).slice(0, 60)) {
        edges.push({
          id: stableId('edge', `${fileNodeId}:DEPENDS_ON:${depName}`),
          kind: 'DEPENDS_ON',
          source_id: fileNodeId,
          target_id: `EXTERNAL_PKG::${depName}`,
          file_path: relPath,
          line: 1,
          confidence: 1.0,
          confidence_tier: 'EXTRACTED',
          resolution: 'external',
          weight: 0.4,
          extra: { package: depName }
        });
      }
      if (pkg.scripts && typeof pkg.scripts === 'object') {
        for (const scriptName of Object.keys(pkg.scripts)) {
          const sid = stableId('sym', `${relPath}::script:${scriptName}`);
          nodes.push({
            id: sid,
            qualified_name: `${relPath}::script:${scriptName}`,
            kind: 'ConfigKey',
            name: `npm:${scriptName}`,
            file_path: relPath,
            line_start: 1,
            line_end: 1,
            language: 'json',
            parent_name: 'package.json',
            signature: `script "${scriptName}"`,
            docstring: '',
            rationale: '',
            modifiers: ['script'],
            is_test: scriptName.includes('test'),
            extra: {}
          });
        }
      }
    } catch {
      // ignore malformed JSON
    }
  } else if (lang === 'terraform') {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^(resource|module|data)\s+"([^"]+)"(?:\s+"([^"]+)")?/);
      if (m) {
        const name = m[3] ? `${m[2]}.${m[3]}` : m[2];
        const sid = stableId('sym', `${relPath}::${name}`);
        nodes.push({
          id: sid,
          qualified_name: `${relPath}::${name}`,
          kind: 'Schema',
          name,
          file_path: relPath,
          line_start: i + 1,
          line_end: i + 1,
          language: 'terraform',
          parent_name: m[1],
          signature: lines[i].trim().slice(0, 180),
          docstring: '',
          rationale: '',
          modifiers: [m[1]],
          is_test: false,
          extra: {}
        });
      }
    }
  } else if (lang === 'yaml') {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^([A-Za-z_][A-Za-z0-9_.-]{1,48}):\s*$/);
      if (m) {
        const sid = stableId('sym', `${relPath}::${m[1]}`);
        nodes.push({
          id: sid,
          qualified_name: `${relPath}::${m[1]}`,
          kind: 'ConfigKey',
          name: m[1],
          file_path: relPath,
          line_start: i + 1,
          line_end: i + 1,
          language: 'yaml',
          parent_name: path.basename(relPath),
          signature: `${m[1]}:`,
          docstring: '',
          rationale: '',
          modifiers: ['yaml_key'],
          is_test: false,
          extra: {}
        });
      }
    }
  }

  return { nodes, edges, chunks: [] };
}

function parseFile(fileRec, content) {
  if (fileRec.file_type === 'document') return parseDocFile(fileRec, content);
  if (fileRec.file_type === 'config') return parseConfigFile(fileRec, content);
  return parseCodeFile(fileRec, content);
}

/**
 * Post-extraction cross-file edge resolver:
 * Resolves UNRESOLVED_IMPORT, UNRESOLVED_SYM, UNRESOLVED_DOC targets with explicit 4-tier confidence.
 */
function resolveAllEdges(nodes, rawEdges) {
  const fileNodeByPath = new Map();
  const fileNodeByStem = new Map();
  const symNodesByName = new Map();
  const docNodeByStem = new Map();

  for (const n of nodes) {
    if (n.kind === 'File' || n.kind === 'Document' || n.kind === 'ADR' || n.kind === 'Config') {
      fileNodeByPath.set(n.file_path, n);
      const noExt = n.file_path.replace(/\.[^/.]+$/, '');
      fileNodeByPath.set(noExt, n);
      const baseNoExt = path.basename(n.file_path).replace(/\.[^/.]+$/, '').toLowerCase();
      if (!fileNodeByStem.has(baseNoExt)) fileNodeByStem.set(baseNoExt, []);
      fileNodeByStem.get(baseNoExt).push(n);
      if (n.kind === 'Document' || n.kind === 'ADR') {
        docNodeByStem.set(baseNoExt, n);
      }
    } else if (n.kind !== 'Rationale' && n.kind !== 'DocSection') {
      if (!symNodesByName.has(n.name)) symNodesByName.set(n.name, []);
      symNodesByName.get(n.name).push(n);
    }
  }

  function resolveRelativeImport(fromFile, rawSpec) {
    if (rawSpec.startsWith('.')) {
      const baseDir = path.posix.dirname(fromFile);
      const joined = path.posix.normalize(path.posix.join(baseDir, rawSpec));
      const candidates = [
        joined,
        `${joined}.ts`, `${joined}.tsx`, `${joined}.js`, `${joined}.jsx`,
        `${joined}.cjs`, `${joined}.mjs`, `${joined}.py`,
        `${joined}/index.ts`, `${joined}/index.js`, `${joined}/index.cjs`, `${joined}/__init__.py`
      ];
      for (const c of candidates) {
        if (fileNodeByPath.has(c)) return { target: fileNodeByPath.get(c), confidence: 1.0, tier: 'EXTRACTED', resolution: 'direct' };
      }
    }
    // Dotted Python/Java/Go package suffix match
    const slashSpec = rawSpec.replace(/\./g, '/').replace(/^@[^/]+\//, '');
    for (const [p, node] of fileNodeByPath.entries()) {
      if (p === slashSpec || p.endsWith(`/${slashSpec}`)) {
        return { target: node, confidence: 0.85, tier: 'INFERRED', resolution: 'direct' };
      }
    }
    const lastSeg = rawSpec.split(/[/.:\\]/).filter(Boolean).pop();
    if (lastSeg) {
      const stemMatches = fileNodeByStem.get(lastSeg.toLowerCase()) || [];
      if (stemMatches.length === 1) {
        return { target: stemMatches[0], confidence: 0.75, tier: 'INFERRED', resolution: 'direct' };
      }
    }
    return null;
  }

  // Track which files each file imports to disambiguate symbol calls accurately
  const importedFilesBySourceFile = new Map();
  const resolvedEdges = [];

  // Pass A: resolve imports first
  for (const e of rawEdges) {
    if (e.kind === 'IMPORTS_FROM' && e.target_id.startsWith('UNRESOLVED_IMPORT::')) {
      const spec = e.target_id.slice('UNRESOLVED_IMPORT::'.length);
      const match = resolveRelativeImport(e.file_path, spec);
      if (match) {
        if (!importedFilesBySourceFile.has(e.file_path)) importedFilesBySourceFile.set(e.file_path, new Set());
        importedFilesBySourceFile.get(e.file_path).add(match.target.file_path);
        resolvedEdges.push({
          ...e,
          target_id: match.target.id,
          confidence: match.confidence,
          confidence_tier: match.tier,
          resolution: match.resolution
        });
      } else {
        resolvedEdges.push({
          ...e,
          confidence: 0.2,
          confidence_tier: 'UNRESOLVED',
          resolution: 'external'
        });
      }
    } else if (e.kind !== 'CALLS' && e.kind !== 'INHERITS' && e.kind !== 'IMPLEMENTS' && e.kind !== 'DESCRIBES' && e.kind !== 'GOVERNED_BY' && e.kind !== 'LINKS_TO') {
      resolvedEdges.push(e);
    }
  }

  // Pass B: resolve symbol calls, inheritance, doc mentions, wikilinks
  for (const e of rawEdges) {
    if (e.kind === 'IMPORTS_FROM') continue;
    if (!e.target_id.startsWith('UNRESOLVED_')) continue;

    if (e.target_id.startsWith('UNRESOLVED_DOC::')) {
      const docStem = e.target_id.slice('UNRESOLVED_DOC::'.length).replace(/\.md$/i, '').toLowerCase();
      const targetDoc = docNodeByStem.get(docStem);
      if (targetDoc) {
        resolvedEdges.push({ ...e, target_id: targetDoc.id, confidence: 0.95, confidence_tier: 'EXTRACTED', resolution: 'direct' });
      }
      continue;
    }

    if (e.target_id.startsWith('UNRESOLVED_SYM::')) {
      const symName = e.target_id.slice('UNRESOLVED_SYM::'.length);
      const candidates = symNodesByName.get(symName) || [];
      if (candidates.length === 0) {
        // Also check file path match for doc mentions like `engine/db.cjs`
        if (fileNodeByPath.has(symName)) {
          const fn = fileNodeByPath.get(symName);
          resolvedEdges.push({ ...e, target_id: fn.id, confidence: 0.9, confidence_tier: 'INFERRED', resolution: 'direct' });
        }
        continue;
      }

      if (candidates.length === 1) {
        const tgt = candidates[0];
        if (tgt.id === e.source_id) continue;
        const isTestEdge = e.kind === 'CALLS' && isTestFile(e.file_path) && !tgt.is_test;
        resolvedEdges.push({
          ...e,
          kind: isTestEdge ? 'TESTED_BY' : e.kind,
          source_id: isTestEdge ? tgt.id : e.source_id,
          target_id: isTestEdge ? e.source_id : tgt.id,
          confidence: 0.95,
          confidence_tier: 'EXTRACTED',
          resolution: 'direct'
        });
        continue;
      }

      // Disambiguate using same-file first, then imported files!
      const sameFile = candidates.filter((c) => c.file_path === e.file_path && c.id !== e.source_id);
      if (sameFile.length === 1) {
        resolvedEdges.push({ ...e, target_id: sameFile[0].id, confidence: 0.95, confidence_tier: 'EXTRACTED', resolution: 'direct' });
        continue;
      }

      const importedSet = importedFilesBySourceFile.get(e.file_path) || new Set();
      const importedMatches = candidates.filter((c) => importedSet.has(c.file_path) && c.id !== e.source_id);
      if (importedMatches.length === 1) {
        const tgt = importedMatches[0];
        const isTestEdge = e.kind === 'CALLS' && isTestFile(e.file_path) && !tgt.is_test;
        resolvedEdges.push({
          ...e,
          kind: isTestEdge ? 'TESTED_BY' : e.kind,
          source_id: isTestEdge ? tgt.id : e.source_id,
          target_id: isTestEdge ? e.source_id : tgt.id,
          confidence: 0.85,
          confidence_tier: 'INFERRED',
          resolution: 'direct'
        });
        continue;
      }

      // Ambiguous multi-target: link to top non-test candidate with AMBIGUOUS tier (0.25) & record alternates
      const nonTest = candidates.filter((c) => !c.is_test && c.id !== e.source_id);
      const pool = nonTest.length > 0 ? nonTest : candidates.filter((c) => c.id !== e.source_id);
      if (pool.length > 0 && pool.length <= 6) {
        const chosen = pool[0];
        resolvedEdges.push({
          ...e,
          target_id: chosen.id,
          confidence: 0.25,
          confidence_tier: 'AMBIGUOUS',
          resolution: 'ambiguous',
          weight: 0.3,
          extra: {
            ...(typeof e.extra === 'object' ? e.extra : {}),
            ambiguous_targets: pool.slice(0, 5).map((p) => p.qualified_name)
          }
        });
      }
    }
  }

  return resolvedEdges;
}

/**
 * Render an Aider-inspired minimal AST skeleton for a file showing only selected
 * lines of interest (signatures + parent class scope) with bodies collapsed to `⋮`.
 */
function renderFileSkeleton(absPath, selectedNodes, maxLineLen = 110) {
  let content;
  try {
    content = fs.readFileSync(absPath, 'utf8');
  } catch {
    return '';
  }
  const lines = content.split(/\r?\n/);
  const wanted = new Set();
  for (const n of selectedNodes) {
    if (n.line_start >= 1 && n.line_start <= lines.length) {
      wanted.add(n.line_start);
      // Include one continuation line if signature spans multiple lines
      if (lines[n.line_start - 1] && /\($/.test(lines[n.line_start - 1].trim()) && n.line_start < lines.length) {
        wanted.add(n.line_start + 1);
      }
    }
  }
  const sortedLines = Array.from(wanted).sort((a, b) => a - b);
  if (sortedLines.length === 0) return '';

  const out = [];
  let prev = 0;
  for (const ln of sortedLines) {
    if (prev > 0 && ln > prev + 1) out.push('│⋮');
    const text = lines[ln - 1].slice(0, maxLineLen);
    out.push(`│${String(ln).padStart(4, ' ')}: ${text}`);
    prev = ln;
  }
  return out.join('\n');
}

module.exports = {
  IGNORED_DIRS,
  IMPORTANT_ROOT_FILES,
  discoverFiles,
  parseFile,
  resolveAllEdges,
  renderFileSkeleton,
  detectLanguage,
  isTestFile,
  tokenizeIdentifier
};
