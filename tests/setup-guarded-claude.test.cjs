'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createSetup } = require('../src/setup');

function fixture(t, { installed = false, status, statusError = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crab-setup-auth-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const guardedClaudePath = path.join(home, 'claude-taotao');
  if (installed) fs.writeFileSync(guardedClaudePath, '', { mode: 0o700 });
  const calls = [];
  const env = { PATH: '/fixture', ANTHROPIC_BASE_URL: 'https://example.invalid', CLAUDE_CONFIG_DIR: path.join(home, 'candidate') };
  const setup = createSetup({
    dataDir: home, home, guardedClaudePath, getEnv: async () => env,
    findBin: () => assert.fail('unexpected PATH lookup'),
    run: () => assert.fail('unexpected install'),
    execFile(bin, args, { env: childEnv }, callback) {
      calls.push({ bin, args, env: childEnv });
      if (args[0] === '--version') return callback(null, '1.2.3 (Claude Code)');
      callback(statusError ? Error('status failed') : null, status);
    },
  });
  return { setup, home, calls, guardedClaudePath, env };
}

test('fresh protected installation never starts a PATH executable, installer or terminal', async t => {
  const { setup, calls, home } = fixture(t);
  const check = await setup.components.claude.check({});
  assert.equal(check.installed, false);
  assert.equal(check.installBlocked, true);
  const result = await setup.installKeys(['claude']);
  assert.equal(result.claude.ok, false);
  assert.match(result.claude.error, /保护/);
  assert.throws(() => setup.components.claude.login(), /授权窗口/);
  assert.deepEqual(calls, []);
  assert.equal(fs.existsSync(path.join(home, 'login')), false);
});

test('desktop setup on a fresh Mac without the guard refuses the Claude login IPC before opening anything', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crab-fresh-login-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const main = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
  const handlers = new Map();
  const spawned = [];
  const context = vm.createContext({
    gptWorkbench: false, localNetguard: false, guardedLauncher: path.join(home, '.config/claude-netguard/claude-taotao'),
    claudeCliPath: path.join(home, '.config/claude-netguard/claude-taotao'),
    DATA_DIR: home, appPaths: {}, process: {env: {}},
    claudeLoginTestBin: '',
    claudeLogin: {ready: () => ({ok: false, error: '这台电脑缺少 Claude 保护入口，无法打开授权窗口。'}), login: () => assert.fail('must not start login'), cancel: () => ({})},
    BrowserWindow: {fromWebContents: () => null},
    app: {on() {}},
    loadShellEnv: async () => ({PATH: '/fixture'}), findBin: () => assert.fail('unexpected PATH lookup'),
    createSetup: opts => createSetup({...opts, home, execFile: (...args) => spawned.push(args[0])}),
    handle: (name, callback) => handlers.set(name, callback),
  });
  const wiring = main.slice(main.indexOf('const setup = createSetup('), main.indexOf('process.env.CD_MCP_MODULES ='));
  const loginStart = main.indexOf("handle('setup:login'");
  const login = main.slice(loginStart, main.indexOf('// 多开：', loginStart));
  const component = vm.runInContext(wiring + login + '\nsetup.components.claude', context);
  assert.equal((await component.check({})).installBlocked, true);
  await assert.rejects(() => handlers.get('setup:login')({}, 'claude'), /授权窗口/);
  await assert.rejects(() => handlers.get('setup:login')({}, 'claude-test'), /仅在候选版/);
  assert.deepEqual(spawned, []);
  assert.equal(fs.existsSync(path.join(home, 'login')), false);
});

for (const [name, status, statusError, expected] of [
  ['subscription account', '{"loggedIn":true,"authMethod":"claude.ai"}', false, true],
  ['API key only', '{"loggedIn":true,"authMethod":"api_key"}', false, false],
  ['unspecified account type', '{"loggedIn":true}', false, undefined],
  ['unstructured success message', 'logged in', false, undefined],
  ['signed out', '{"loggedIn":false}', true, false],
  ['failed check', 'temporary error', true, undefined],
  ['failed check with stale success output', '{"loggedIn":true}', true, undefined],
]) {
  test('protected setup checks the same launcher as chat: ' + name, async t => {
    const { setup, env, calls, guardedClaudePath } = fixture(t, { installed: true, status, statusError });
    const result = await setup.components.claude.check(env);
    assert.equal(result.loggedIn, expected);
    assert.equal(result.installed, true);
    assert.equal(result.path, guardedClaudePath);
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.equal(call.bin, guardedClaudePath);
      assert.equal(call.env.ANTHROPIC_BASE_URL, undefined);
      assert.equal(call.env.CLAUDE_CONFIG_DIR, env.CLAUDE_CONFIG_DIR);
    }
    assert.ok(env.ANTHROPIC_BASE_URL);
    assert.throws(() => setup.components.claude.login(), /授权窗口/);
  });
}
