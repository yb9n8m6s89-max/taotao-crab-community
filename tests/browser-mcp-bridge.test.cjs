'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createClaudeWindowBridge } = require('../src/claude-window-bridge');
const { createBrowserMcpBridge, cleanDaemonEnv } = require('../src/browser-mcp-bridge');

function requestRaw({ port, path, method = 'GET', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('browser MCP bridge enforces Bearer token and no-Origin on /mcp/browser', async (t) => {
  const parents = new Map([['k1', { id: 'p1' }]]);
  let proxied = 0;
  const bridge = createClaudeWindowBridge({
    getParent: (k) => parents.get(k),
    submit: async () => ({}),
    proxyBrowser: async (_req, res) => {
      proxied++;
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-123' });
      res.end('{"ok":true}');
    },
  });
  t.after(() => bridge.dispose());
  await bridge.ready;

  const auth = bridge.authFor('k1');
  const url = new URL(auth.CD_CLAUDE_WINDOW_URL);
  const port = Number(url.port);

  // 1. Missing token -> 403
  const r1 = await requestRaw({ port, path: '/mcp/browser', method: 'POST', body: '{}' });
  assert.equal(r1.status, 403);

  // 2. Invalid token -> 403
  const r2 = await requestRaw({
    port,
    path: '/mcp/browser',
    method: 'POST',
    headers: { authorization: 'Bearer ' + 'a'.repeat(64) },
    body: '{}',
  });
  assert.equal(r2.status, 403);

  // 3. Browser Origin header present -> 403
  const r3 = await requestRaw({
    port,
    path: '/mcp/browser',
    method: 'POST',
    headers: { authorization: 'Bearer ' + auth.CD_CLAUDE_WINDOW_TOKEN, origin: 'https://evil.example' },
    body: '{}',
  });
  assert.equal(r3.status, 403);
  assert.equal(proxied, 0);

  // 4. Valid POST & GET -> 200 with mcp-session-id
  const r4 = await requestRaw({
    port,
    path: '/mcp/browser',
    method: 'POST',
    headers: { authorization: 'Bearer ' + auth.CD_CLAUDE_WINDOW_TOKEN, 'content-type': 'application/json' },
    body: '{"jsonrpc":"2.0","id":1,"method":"initialize"}',
  });
  assert.equal(r4.status, 200);
  assert.equal(r4.headers['mcp-session-id'], 'sess-123');
  assert.equal(r4.body, '{"ok":true}');

  const r5 = await requestRaw({
    port,
    path: '/mcp/browser?stream=1',
    method: 'GET',
    headers: { authorization: 'Bearer ' + auth.CD_CLAUDE_WINDOW_TOKEN },
  });
  assert.equal(r5.status, 200);
  assert.equal(proxied, 2);
});

test('createBrowserMcpBridge strips Claude auth/proxy env vars and proxies HTTP requests to upstream', async (t) => {
  const cleaned = cleanDaemonEnv({
    CLAUDE_CODE_OAUTH_TOKEN: 'secret-oauth',
    ANTHROPIC_API_KEY: 'sk-ant',
    ANTHROPIC_AUTH_TOKEN: 'tok',
    ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
    NODE_USE_ENV_PROXY: '1',
    ELECTRON_RUN_AS_NODE: '1',
    HTTP_PROXY: 'http://127.0.0.1:17890',
    HTTPS_PROXY: 'http://127.0.0.1:17890',
    KEEP_ME: 'yes',
  });
  assert.equal(cleaned.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(cleaned.ANTHROPIC_API_KEY, undefined);
  assert.equal(cleaned.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(cleaned.ANTHROPIC_BASE_URL, undefined);
  assert.equal(cleaned.NODE_USE_ENV_PROXY, undefined);
  assert.equal(cleaned.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(cleaned.HTTP_PROXY, undefined);
  assert.equal(cleaned.HTTPS_PROXY, undefined);
  assert.equal(cleaned.KEEP_ME, 'yes');

  // Verify graceful 503 JSON when launch spec is unavailable
  const parents = new Map([['k1', { id: 'p1' }]]);
  const mcpBridge = createBrowserMcpBridge({ getLaunchSpec: () => null });
  const winBridge = createClaudeWindowBridge({
    getParent: (k) => parents.get(k),
    submit: async () => ({}),
    proxyBrowser: (req, res) => mcpBridge.proxy(req, res),
  });
  t.after(async () => {
    await mcpBridge.dispose();
    await winBridge.dispose();
  });
  await winBridge.ready;

  const auth = winBridge.authFor('k1');
  const port = Number(new URL(auth.CD_CLAUDE_WINDOW_URL).port);
  const r = await requestRaw({
    port,
    path: '/mcp/browser',
    method: 'POST',
    headers: { authorization: 'Bearer ' + auth.CD_CLAUDE_WINDOW_TOKEN, 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(r.status, 503);
  assert.match(r.body, /BROWSER_MCP_UNAVAILABLE/);
});
