'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const {
  isClaudeUrl,
  hasNetguard,
  openSafeExternal,
  claudeLoginEnvLines,
  claudeInstallProxyEnv,
} = require('../src/netguard-browser');
const { createWebChatManager } = require('../src/web-chats');

function makeTempHome({ withNetguard = true, openGate = true, nodeTz = 'America/Los_Angeles' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ng-browser-'));
  if (withNetguard) {
    const ngDir = path.join(dir, '.config/claude-netguard');
    const logsDir = path.join(ngDir, 'logs');
    const binDir = path.join(dir, '.local/bin');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    const chromeBin = path.join(binDir, 'chrome-claude');
    fs.writeFileSync(chromeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(ngDir, 'netguard.env'), `NODE_TZ="${nodeTz}"\nEXPECTED_LOC="US"\n`, { mode: 0o600 });
    fs.writeFileSync(path.join(logsDir, 'state.json'), JSON.stringify({ ts:new Date().toISOString(), status: openGate ? 'OPEN' : 'CLOSED' }));
  }
  return dir;
}

test('isClaudeUrl matches Claude/Anthropic domains and rejects lookalikes or unsafe schemes', () => {
  for (const good of [
    'https://claude.ai/login',
    'https://console.anthropic.com/oauth/authorize',
    'https://claude.com/product/overview',
    'http://docs.claude.com/',
  ]) {
    assert.equal(isClaudeUrl(good), true, good);
  }
  for (const bad of [
    'https://evilclaude.ai/',
    'https://claude.ai.attacker.example/',
    'https://chatgpt.com/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    '',
    null,
  ]) {
    assert.equal(isClaudeUrl(bad), false, String(bad));
  }
});

test('openSafeExternal intercepts Claude URLs to chrome-claude when NetGuard exists and delegates non-Claude URLs', async () => {
  const home = makeTempHome({ withNetguard: true });
  try {
    const spawned = [];
    const external = [];
    const shell = { openExternal: async (u) => external.push(u) };
    const spawnImpl = (cmd, args, opts) => {
      spawned.push({ cmd, args, opts });
      const child = new EventEmitter();
      child.unref = () => {};
      process.nextTick(() => child.emit('spawn'));
      return child;
    };

    await openSafeExternal('https://claude.ai/oauth/authorize?code=1', { shell, home, spawnImpl });
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].cmd, path.join(home, '.local/bin/chrome-claude'));
    assert.deepEqual(spawned[0].args, ['https://claude.ai/oauth/authorize?code=1']);
    assert.equal(spawned[0].opts.detached, true);
    assert.deepEqual(external, []);

    await openSafeExternal('https://open.bigmodel.cn/', { shell, home, spawnImpl });
    assert.equal(spawned.length, 1);
    assert.deepEqual(external, ['https://open.bigmodel.cn/']);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('openSafeExternal refuses protected sites when NetGuard is absent', async () => {
  const home = makeTempHome({ withNetguard: false });
  try {
    const external = [];
    const shell = { openExternal: async (u) => external.push(u) };
    await assert.rejects(openSafeExternal('https://claude.ai/new', { shell, home }), /隔离浏览器/);
    assert.deepEqual(external, []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('claudeLoginEnvLines and claudeInstallProxyEnv emit NetGuard proxy, shim, BROWSER, and TZ', () => {
  const home = makeTempHome({ withNetguard: true, openGate: true, nodeTz: 'America/Phoenix' });
  try {
    assert.equal(hasNetguard(home), true);
    const lines = claudeLoginEnvLines(home);
    assert.ok(lines.some((l) => l.includes('shim-bin:$PATH')));
    assert.ok(lines.includes('export BROWSER="$HOME/.local/bin/chrome-claude"'));
    assert.ok(lines.includes('export TZ="America/Phoenix"'));
    assert.ok(lines.includes('export DISABLE_AUTOUPDATER="1"'));
    assert.deepEqual(claudeInstallProxyEnv(home).HTTPS_PROXY, 'http://127.0.0.1:17890');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }

  const closedHome = makeTempHome({ withNetguard: true, openGate: false });
  try {
    assert.throws(()=>claudeInstallProxyEnv(closedHome),/保护/);
    fs.writeFileSync(path.join(closedHome,'.config/claude-netguard/logs/state.json'), JSON.stringify({status:'OPEN',ts:'2000-01-01'}));
    assert.throws(()=>claudeInstallProxyEnv(closedHome),/过期/);
  } finally {
    fs.rmSync(closedHome, { recursive: true, force: true });
  }
});

test('web-chats routes Claude card to isolated external launcher when NetGuard home is enabled', async () => {
  const home = makeTempHome({ withNetguard: true });
  try {
    const created = [];
    const routed = [];
    class Window extends EventEmitter {
      constructor(opts) { super(); this.opts = opts; this.webContents = { setWebRTCIPHandlingPolicy(){}, setUserAgent() {}, setWindowOpenHandler() {}, on() {} }; created.push(this); }
      async loadURL() {}
    }
    let config = {};
    const manager = createWebChatManager({
      BrowserWindow: Window,
      screen: { getPrimaryDisplay: () => ({ workArea: { width: 1200, height: 800 } }) },
      shell: { openExternal: async () => {} },
      getConfig: () => config,
      saveConfig: async (patch) => { config = { ...config, ...patch }; },
      backgroundColor: () => '#ffffff',
      userAgent: () => 'UA',
      home,
      preparePartition: async name => ({name}),
      spawnImpl: (_bin, [url]) => {
        routed.push(url);
        const child = new EventEmitter();
        child.unref = () => {};
        process.nextTick(() => child.emit('spawn'));
        return child;
      },
    });

    await manager.open('claude');
    assert.deepEqual(routed, ['https://claude.ai/new']);
    assert.equal(created.length, 0);

    await manager.open('chatgpt');
    assert.equal(created.length, 1);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
