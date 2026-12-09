#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const SKILL_NAME = 'synapse-graph';
const PACKAGE_ROOT = path.resolve(__dirname, '..');

function copyRecursive(src, dst) {
  if (!fs.existsSync(src)) return;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const ent of fs.readdirSync(src)) {
      if (ent === '.synapse' || ent === 'node_modules' || ent === '.git') continue;
      copyRecursive(path.join(src, ent), path.join(dst, ent));
    }
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

function installFullSkillCopy(destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const items = ['SKILL.md', 'AGENTS.md', 'README.md', 'LICENSE', 'server.json', 'engine', 'references', 'scripts'];
  for (const item of items) {
    const src = path.join(PACKAGE_ROOT, item);
    if (fs.existsSync(src)) {
      copyRecursive(src, path.join(destDir, item));
    }
  }
}

function writeRuleFile(destFile, content) {
  fs.mkdirSync(path.dirname(destFile), { recursive: true });
  fs.writeFileSync(destFile, content, 'utf8');
}

function buildAlwaysOnRule(mcpServerPath, cliPath) {
  const normMcp = mcpServerPath.replace(/\\/g, '/');
  const normCli = cliPath.replace(/\\/g, '/');
  return `# SynapseGraph — Always-On Codebase, Knowledge & Episodic Memory Protocol

You have **SynapseGraph** installed on this machine (\`$0 LLM\`, zero-dependency SQLite WAL + FTS5 graph engine).

## Mandatory Agent Workflow (Do This BEFORE Raw Grep or Bulk File Reads)
1. **Orient First**: On any unfamiliar codebase or new task, call \`synapse_orient\` (MCP) or run:
   \`node "${normCli}" orient --repo . --budget 1800\`
2. **Quad-Signal Query Instead of Blind Grep**: Call \`synapse_query\` (MCP) or run:
   \`node "${normCli}" query "<symbol or concept>" --repo . --budget 2400\`
3. **Tri-Layer Impact Before Editing / Reviewing**: Before refactoring shared code or reviewing a PR, call \`synapse_impact\` (MCP) or run:
   \`node "${normCli}" impact <symbol_or_file> --repo .\` (or \`impact --git-diff --repo .\`)
   This surfaces weighted callers, execution flows, Risk Score (0-100), pure-deletion breakages, linked ADRs (\`#WHY\`), past Pitfalls, and Honest Uncertainty Markers.
4. **Persist Institutional Memory**: After fixing a non-obvious bug or making an architectural decision, call \`synapse_remember\` or run:
   \`node "${normCli}" remember --kind pitfall|decision --key <area:slug> --title "..." --content "..." --repo .\`
5. **Architecture Health & Visual Exports**:
   - Audit drift/cycles/conflicts: \`node "${normCli}" doctor --repo .\`
   - Export Obsidian Vault (Canvas 1.0 + Bases \`.base\`) & Offline HTML Dashboard: \`node "${normCli}" export --format all --repo .\`

## MCP Server Entrypoint
\`node "${normMcp}"\`
`;
}

function buildCursorMdc(ruleBody) {
  return `---
description: SynapseGraph — Unified Code, Knowledge & Episodic Memory Graph (PageRank RepoMap, Blast-Radius, Obsidian Canvas/Bases & Zero-LLM Hybrid Search)
globs: "**/*"
alwaysApply: true
---

${ruleBody}`;
}

function installGitHooks(repoRoot, cliPath) {
  const hooksDir = path.join(repoRoot, '.git', 'hooks');
  if (!fs.existsSync(hooksDir)) {
    return { installed: false, reason: 'No .git/hooks directory found in target workspace.' };
  }
  const hookScript = `#!/bin/sh
# SynapseGraph automatic incremental graph sync ($0 LLM, <100ms)
node "${cliPath.replace(/\\/g, '/')}" index --repo "${repoRoot.replace(/\\/g, '/')}" >/dev/null 2>&1 &
`;
  const installed = [];
  for (const name of ['post-commit', 'post-merge', 'post-checkout']) {
    const p = path.join(hooksDir, name);
    fs.writeFileSync(p, hookScript, { encoding: 'utf8', mode: 0o755 });
    installed.push(p);
  }
  return { installed: true, hooks: installed };
}

function parseArgs(argv) {
  const args = { global: false, workspace: null, printMcp: false, gitHooks: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--global' || a === '-g') args.global = true;
    else if (a === '--workspace' || a === '-w') args.workspace = argv[++i] || process.cwd();
    else if (a === '--print-mcp-config') args.printMcp = true;
    else if (a === '--git-hooks') args.gitHooks = true;
    else if (a === '--help' || a === '-h') args.help = true;
  }
  if (!args.global && !args.workspace && !args.printMcp) {
    args.workspace = process.cwd();
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`SynapseGraph Universal Vibe-Coding Installer (18+ AI Platforms)

Usage:
  node scripts/synapse-install.cjs --workspace <dir>   Install into a project workspace (.agents, .claude, .cursor, .windsurf, .github, .clinerules, .opencode, .roo, .kiro, .qoder, .trae)
  node scripts/synapse-install.cjs --global            Install globally across all user-level AI agent directories (Antigravity, Claude Code, Codex, Gemini CLI, Cursor, Windsurf, OpenCode, OpenClaw, Hermes, Devin, Kimi, Continue)
  node scripts/synapse-install.cjs --print-mcp-config  Print ready-to-paste MCP server JSON block
  node scripts/synapse-install.cjs --workspace <dir> --git-hooks  Also install post-commit/post-merge incremental index hooks
`);
    process.exit(0);
  }

  const home = os.homedir();
  const globalAntigravityDir = path.join(home, '.gemini', 'config', 'skills', SKILL_NAME);
  const canonicalCli = args.global
    ? path.join(globalAntigravityDir, 'engine', 'cli.cjs')
    : path.join(PACKAGE_ROOT, 'engine', 'cli.cjs');
  const canonicalMcp = args.global
    ? path.join(globalAntigravityDir, 'engine', 'mcp-server.cjs')
    : path.join(PACKAGE_ROOT, 'engine', 'mcp-server.cjs');

  if (args.printMcp) {
    console.log(JSON.stringify({
      mcpServers: {
        'synapse-graph': {
          command: 'node',
          args: [canonicalMcp.replace(/\\/g, '/')]
        }
      }
    }, null, 2));
    return;
  }

  const ruleBody = buildAlwaysOnRule(canonicalMcp, canonicalCli);
  const cursorMdc = buildCursorMdc(ruleBody);
  const report = { mode: [], installed: [], skipped: [] };

  if (args.workspace) {
    const ws = path.resolve(args.workspace);
    report.mode.push(`workspace:${ws}`);
    const wsSkillTargets = [
      path.join(ws, '.agents', 'skills', SKILL_NAME),
      path.join(ws, '.claude', 'skills', SKILL_NAME),
      path.join(ws, '.opencode', 'skills', SKILL_NAME),
      path.join(ws, '.github', 'skills', SKILL_NAME)
    ];
    for (const dst of wsSkillTargets) {
      installFullSkillCopy(dst);
      report.installed.push(dst);
    }

    const wsRuleTargets = [
      { file: path.join(ws, '.cursor', 'rules', `${SKILL_NAME}.mdc`), body: cursorMdc },
      { file: path.join(ws, '.windsurf', 'rules', `${SKILL_NAME}.md`), body: ruleBody },
      { file: path.join(ws, '.clinerules', `${SKILL_NAME}.md`), body: ruleBody },
      { file: path.join(ws, '.roo', 'rules', `${SKILL_NAME}.md`), body: ruleBody },
      { file: path.join(ws, '.kiro', 'steering', `${SKILL_NAME}.md`), body: ruleBody },
      { file: path.join(ws, '.qoder', 'rules', `${SKILL_NAME}.md`), body: ruleBody },
      { file: path.join(ws, '.trae', 'rules', `${SKILL_NAME}.md`), body: ruleBody }
    ];
    for (const r of wsRuleTargets) {
      writeRuleFile(r.file, r.body);
      report.installed.push(r.file);
    }

    if (args.gitHooks) {
      report.git_hooks = installGitHooks(ws, canonicalCli);
    }
  }

  if (args.global) {
    report.mode.push('global');
    const globalSkillTargets = [
      path.join(home, '.gemini', 'config', 'skills', SKILL_NAME),      // Antigravity Global
      path.join(home, '.gemini', 'skills', SKILL_NAME),                // Gemini CLI
      path.join(home, '.claude', 'skills', SKILL_NAME),                // Claude Code
      path.join(home, '.codex', 'skills', SKILL_NAME),                 // OpenAI Codex
      path.join(home, '.agents', 'skills', SKILL_NAME),                // Universal Agent Skills spec
      path.join(home, '.config', 'opencode', 'skills', SKILL_NAME),    // OpenCode
      path.join(home, '.openclaw', 'skills', SKILL_NAME),              // OpenClaw
      path.join(home, '.hermes', 'skills', SKILL_NAME),                // Hermes
      path.join(home, '.devin', 'skills', SKILL_NAME),                 // Devin
      path.join(home, '.kimi', 'skills', SKILL_NAME)                   // Kimi
    ];

    for (const dst of globalSkillTargets) {
      try {
        installFullSkillCopy(dst);
        report.installed.push(dst);
      } catch (err) {
        report.skipped.push({ target: dst, reason: err.message });
      }
    }

    const globalRuleTargets = [
      { file: path.join(home, '.cursor', 'rules', `${SKILL_NAME}.mdc`), body: cursorMdc },
      { file: path.join(home, '.codeium', 'windsurf', 'memories', `${SKILL_NAME}.md`), body: ruleBody },
      { file: path.join(home, '.continue', 'rules', `${SKILL_NAME}.md`), body: ruleBody }
    ];
    for (const r of globalRuleTargets) {
      try {
        writeRuleFile(r.file, r.body);
        report.installed.push(r.file);
      } catch (err) {
        report.skipped.push({ target: r.file, reason: err.message });
      }
    }
  }

  report.mcp_config_snippet = {
    mcpServers: {
      'synapse-graph': {
        command: 'node',
        args: [canonicalMcp.replace(/\\/g, '/')]
      }
    }
  };

  console.log(JSON.stringify(report, null, 2));
}

if (require.main === module) {
  main();
}
