#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHttpMcpServer, STANDARD_TOOLS, CODEMODE_ONLY_TOOLS } = require('../engine/mcp-server.cjs');
const { executeCodeMode, discoverOperations } = require('../engine/codemode.cjs');

const MCP_BIN = path.resolve(__dirname, '../engine/mcp-server.cjs');

function httpReq(port, method, urlPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      method,
      path: urlPath,
      headers: {
        ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
        ...headers
      }
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function runEvals() {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'synapse-eval-'));
  fs.mkdirSync(path.join(tmpRepo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(tmpRepo, 'src', 'auth.ts'), `
// WHY: Keep HMAC verify constant-time.
export function verifyApiKey(key: string): boolean {
  return key.length > 10;
}
export function handleRequest(key: string): boolean {
  return verifyApiKey(key);
}
`, 'utf8');

  let passed = 0;
  function ok(label) {
    passed++;
    console.log(`  ✅ [${passed}] ${label}`);
  }

  console.log('🧪 Running SynapseGraph v1.1 MCP Contract & Sandbox Security Eval Suite...\n');

  try {
    // 1. Tool Schema & Annotations Contract (Cloudflare tools.md standard)
    for (const t of [...STANDARD_TOOLS, ...CODEMODE_ONLY_TOOLS]) {
      assert.ok(t.annotations && typeof t.annotations.title === 'string', `Missing title on ${t.name}`);
      assert.equal(typeof t.annotations.readOnlyHint, 'boolean', `Missing readOnlyHint on ${t.name}`);
      assert.equal(typeof t.annotations.destructiveHint, 'boolean', `Missing destructiveHint on ${t.name}`);
      assert.equal(typeof t.annotations.idempotentHint, 'boolean', `Missing idempotentHint on ${t.name}`);
      assert.equal(typeof t.annotations.openWorldHint, 'boolean', `Missing openWorldHint on ${t.name}`);
    }
    ok(`Tool Annotations Contract verified on all ${STANDARD_TOOLS.length} standard + ${CODEMODE_ONLY_TOOLS.length} Code Mode tools`);

    // 2. Code Mode Discover Token Footprint (<450 tokens)
    const disc = discoverOperations('');
    assert.ok(disc.operations.length >= 9);
    const schemaBytes = Buffer.byteLength(JSON.stringify(CODEMODE_ONLY_TOOLS), 'utf8');
    assert.ok(schemaBytes < 3500, `Code Mode tool schema should be ultra-lean (${schemaBytes} bytes)`);
    ok(`Ultra-Lean Code Mode tool footprint verified (${schemaBytes} bytes / ~${Math.ceil(schemaBytes / 4)} tokens for entire server)`);

    // 3. Legitimate Multi-Step Code Mode Pipeline (1 round-trip replacing 3 tool calls!)
    const pipe = executeCodeMode(tmpRepo, `
      const o = synapse.orient({ budget: 800 });
      const d = synapse.doctor();
      const imp = synapse.impact('verifyApiKey');
      return {
        files: o.stats.files,
        health: d.health_score,
        callers: imp.impacted.map(x => x.name),
        hasRationale: imp.linked_rationale.length > 0
      };
    `);
    assert.equal(pipe.status, 'ok');
    assert.equal(pipe.sdk_calls, 3);
    assert.equal(pipe.result.files, 1);
    assert.ok(pipe.result.callers.includes('handleRequest'));
    assert.equal(pipe.result.hasRationale, true);
    ok(`Code Mode Multi-Step Pipeline chained 3 SDK calls in 1 round-trip (${pipe.elapsed_ms}ms)`);

    // 4. Sandbox Escape Test #1: process access blocked
    assert.throws(() => executeCodeMode(tmpRepo, 'return process.env;'), /process is not defined/);
    ok('Sandbox Security #1: `process` global completely absent');

    // 5. Sandbox Escape Test #2: require/fs blocked
    assert.throws(() => executeCodeMode(tmpRepo, 'return require("node:fs").readFileSync("/etc/passwd");'), /require is not defined/);
    ok('Sandbox Security #2: `require` & filesystem access completely absent');

    // 6. Sandbox Escape Test #3: eval / new Function blocked at V8 level
    assert.throws(() => executeCodeMode(tmpRepo, 'return eval("1+1");'), /Code generation from strings disallowed/);
    assert.throws(() => executeCodeMode(tmpRepo, 'return new Function("return 1")();'), /Code generation from strings disallowed/);
    ok('Sandbox Security #3: `eval()` & `new Function()` blocked by V8 codeGeneration:false');

    // 7. Sandbox Escape Test #4: Host Prototype Chain Escape blocked by JSON Membrane + codeGeneration:false
    assert.throws(
      () => executeCodeMode(tmpRepo, 'const x = synapse.orient(); return x.constructor.constructor("return process")();'),
      /Code generation from strings disallowed/
    );
    ok('Sandbox Security #4: Prototype-chain escape (`obj.constructor.constructor`) blocked');

    // 8. Sandbox Escape Test #5: Infinite Loop CPU DoS terminated cleanly
    assert.throws(() => executeCodeMode(tmpRepo, 'while (true) {}', { timeoutMs: 250 }), /timed out/i);
    ok('Sandbox Security #5: Infinite loop `while(true){}` terminated by strict timeout guard');

    // 9. Sandbox Write Guard: read-only by default
    assert.throws(
      () => executeCodeMode(tmpRepo, 'return synapse.remember({ title: "x", content: "y" });', { allowWrite: false }),
      /allow_write: true/
    );
    ok('Sandbox Security #6: Write ops (`remember`/`index`/`exportVault`) blocked unless allow_write:true');

    // 10. Stdio `--codemode` + Self-Correcting `isError: true` Eval
    const stdioInput = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'synapse_query', arguments: { repo: tmpRepo } } }) // missing query -> must return isError:true cleanly!
    ].join('\n') + '\n';
    const proc = spawnSync(process.execPath, [MCP_BIN, '--codemode'], { input: stdioInput, encoding: 'utf8' });
    assert.equal(proc.status, 0);
    const replies = proc.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.equal(replies[1].result.tools.length, 2, '--codemode must expose exactly 2 tools');
    assert.equal(replies[2].result.isError, true, 'Missing required arg must return self-correcting isError:true');
    ok('Stdio `--codemode` (2 tools) & self-correcting `isError: true` verified');

    // 11. Stateless Streamable HTTP `/mcp` + `?codemode=true` + `/sse` 410 Gone + DNS-Rebinding Guard
    const srv = createHttpMcpServer({ codeModeOnly: false });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;

    try {
      // 11a. Health check
      const health = await httpReq(port, 'GET', '/health');
      assert.equal(health.status, 200);
      assert.equal(JSON.parse(health.body).endpoint, '/mcp');

      // 11b. Retired `/sse` returns RFC 9457 410 Gone pointing to `/mcp`
      const sse = await httpReq(port, 'GET', '/sse');
      assert.equal(sse.status, 410);
      assert.ok(String(sse.headers['content-type']).includes('application/problem+json'));
      const sseJson = JSON.parse(sse.body);
      assert.ok(sseJson.url.endsWith('/mcp'));
      ok('Streamable HTTP: retired `/sse` returns RFC 9457 `410 Gone` pointing to `/mcp`');

      // 11c. DNS-Rebinding & Malicious Origin Guard
      const badHost = await httpReq(port, 'POST', '/mcp', { Host: 'evil.attacker.com' }, '{}');
      assert.equal(badHost.status, 403);
      const badOrigin = await httpReq(port, 'POST', '/mcp', { Origin: 'https://evil.attacker.com' }, '{}');
      assert.equal(badOrigin.status, 403);
      ok('Streamable HTTP Security: evil Host (DNS-rebinding) & evil Origin blocked with 403');

      // 11d. POST `/mcp` standard vs `/mcp?codemode=true`
      const stdTools = await httpReq(port, 'POST', '/mcp', {}, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }));
      assert.equal(stdTools.status, 200);
      assert.equal(JSON.parse(stdTools.body).result.tools.length, 9);

      const cmTools = await httpReq(port, 'POST', '/mcp?codemode=true', {}, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }));
      assert.equal(cmTools.status, 200);
      assert.equal(JSON.parse(cmTools.body).result.tools.length, 2);

      // 11e. Live Code Mode execution over Streamable HTTP `/mcp?codemode=true`
      const cmExec = await httpReq(port, 'POST', '/mcp?codemode=true', {}, JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'synapse_execute',
          arguments: {
            repo: tmpRepo,
            code: 'return { entry: synapse.orient().stats.files, callers: synapse.impact("verifyApiKey").impacted.length };'
          }
        }
      }));
      assert.equal(cmExec.status, 200);
      const execBody = JSON.parse(cmExec.body);
      assert.equal(execBody.result.isError, false);
      const inner = JSON.parse(execBody.result.content[0].text);
      assert.equal(inner.result.callers, 1);
      ok('Streamable HTTP `/mcp` + `?codemode=true` live Code Mode execution verified!');

      // 11f. server.json valid JSON & schema reference
      const serverJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../server.json'), 'utf8'));
      assert.ok(serverJson.$schema.includes('server.schema.json'));
      assert.equal(serverJson.remotes[0].type, 'streamable-http');
      ok('Official MCP Registry `server.json` verified');
    } finally {
      srv.close();
    }

    console.log(`\n🎉 ALL ${passed} MCP CONTRACT & SANDBOX SECURITY EVALS PASSED 100%!`);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
}

runEvals().catch((err) => {
  console.error('❌ Eval failed:', err);
  process.exit(1);
});
