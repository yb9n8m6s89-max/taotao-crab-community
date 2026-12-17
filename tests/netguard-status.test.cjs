'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { readNetguardStatus, STALE_MS } = require('../src/netguard-status');

test('readNetguardStatus parses OPEN, CLOSED, STALE, missing, and malformed states cleanly', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netguard-status-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');

  assert.equal(readNetguardStatus(file), null);

  fs.writeFileSync(file, '{not-json');
  assert.equal(readNetguardStatus(file), null);

  const now = Date.parse('2026-12-02T22:50:00Z');
  fs.writeFileSync(file, JSON.stringify({
    ts: '2026-12-02T22:49:55Z',
    status: 'OPEN',
    exit_ip: '192.0.2.9',
    loc: 'US',
    colo: 'LAX',
    latency_ms: 820.5,
  }));
  assert.deepEqual(readNetguardStatus(file, now), {
    status: 'OPEN',
    exitIp: '192.0.2.9',
    loc: 'US',
    colo: 'LAX',
    latencyMs: 820.5,
    reason: '',
    ts: '2026-12-02T22:49:55Z',
  });

  // Stale when OPEN timestamp is older than STALE_MS
  assert.equal(readNetguardStatus(file, now + STALE_MS + 1000).status, 'STALE');

  for (const ts of [undefined, 'invalid', new Date(now + 120000).toISOString()]) {
    fs.writeFileSync(file, JSON.stringify({ status: 'OPEN', ts }));
    assert.equal(readNetguardStatus(file, now).status, 'STALE');
  }

  fs.writeFileSync(file, JSON.stringify({
    ts: '2026-12-02T22:49:58Z',
    status: 'CLOSED',
    expected_exit_ip: '192.0.2.9',
    reason: 'timeout:timed out',
  }));
  assert.deepEqual(readNetguardStatus(file, now), {
    status: 'CLOSED',
    exitIp: '192.0.2.9',
    loc: '',
    colo: '',
    latencyMs: null,
    reason: 'timeout:timed out',
    ts: '2026-12-02T22:49:58Z',
  });
});

test('officialSafeMode enforces balanced delegation and safe prompt only on official Claude', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
  const extractConst = (name) => {
    const start = source.indexOf(`const ${name} =`);
    const end = source.indexOf('`;', start) + 2;
    return source.slice(start, end);
  };
  const fn = (name) => {
    const start = source.indexOf('function ' + name + '(');
    return source.slice(start, source.indexOf('\n}', start) + 2);
  };

  const ctx = {
    gptWorkbench: false,
    cliUpdates: null,
    cliGlobalVersion: '2.1.330',
    os,
    path,
    sessions: new Map(),
    loadShellEnv: async () => ({ PATH: '/usr/bin', HOME: '/tmp', ANTHROPIC_BASE_URL: 'https://third-party.invalid' }),
    findClaude: () => '/Users/fixture/.config/claude-netguard/claude-taotao',
    externalModelEnv: async (m) => (m && m.startsWith('ext:') ? { model: 'glm', label: 'GLM', env: {} } : null),
    helpersActive: () => true,
    writeMcpConfig: () => null,
    config: { officialSafeMode: true, delegationMode: 'eager', userName: '', appendSystemPrompt: '' },
    DELEGATION_EAGER: 'EAGER_MARKER',
    DELEGATION_PROMPT: 'BALANCED_MARKER',
    MODEL_CODING_ROUTE: 'ROUTE_MARKER',
    EXTENSIONS_PROMPT: 'EXT_MARKER',
    require: () => ({ nativeLaunchContext: (_b, env, cwd) => ({ env, cwd }) }),
  };
  vm.createContext(ctx);
  vm.runInContext(
    extractConst('OFFICIAL_SAFE_PROMPT') + '\nasync ' + fn('prepareClaudeLaunch'),
    ctx,
  );

  const official = await ctx.prepareClaudeLaunch({ cwd: '/tmp', model: '' }, null, 'c1');
  assert.equal(official.env.ANTHROPIC_BASE_URL, undefined);
  const officialPrompt = official.args[official.args.indexOf('--append-system-prompt') + 1];
  assert.ok(officialPrompt.includes('官方 Claude 安全节奏模式'));
  assert.ok(officialPrompt.includes('BALANCED_MARKER'));
  assert.ok(!officialPrompt.includes('EAGER_MARKER'));

  const ext = await ctx.prepareClaudeLaunch({ cwd: '/tmp', model: 'ext:zhipu/glm-5.3' }, null, 'c2');
  const extPrompt = ext.args[ext.args.indexOf('--append-system-prompt') + 1];
  assert.ok(!extPrompt.includes('官方 Claude 安全节奏模式'));
  assert.ok(extPrompt.includes('EAGER_MARKER'));
});
