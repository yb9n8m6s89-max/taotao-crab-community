'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

const { createRendererErrorLogger } = require('../src/voice/renderer-errors');
const { createClaudeSession } = require('../src/claude-session');
const { validConfig } = require('../src/app-config');

test('renderer-errors includes newly added first-party renderer files', () => {
  const lines = [];
  const log = createRendererErrorLogger({ write: (s) => lines.push(s) });
  for (const name of ['app-actions.js', 'chatgpt-account.js', 'model-effort.js', 'provider-usable.js', 'group-chat.js']) {
    log({ level: 'error', sourceId: `file:///Applications/App/Contents/Resources/app/src/renderer/${name}`, lineNumber: 42 });
  }
  assert.deepEqual(lines, [
    '[界面] RENDERER_ERROR app-actions.js:42',
    '[界面] RENDERER_ERROR chatgpt-account.js:42',
    '[界面] RENDERER_ERROR model-effort.js:42',
    '[界面] RENDERER_ERROR provider-usable.js:42',
    '[界面] RENDERER_ERROR group-chat.js:42',
  ]);
});

test('claude-session accepts command_lifecycle without unknown warning and updates lastActivityAt', async () => {
  const unknown = [];
  const events = [];
  let proc = null;
  const fakeSpawn = () => {
    proc = new EventEmitter();
    proc.pid = 99999;
    proc.stdout = new EventEmitter();
    proc.stdout.setEncoding = () => {};
    proc.stderr = new EventEmitter();
    proc.stdin = Object.assign(new EventEmitter(), {
      writable: true,
      destroyed: false,
      write: (_data, cb) => cb && cb(null),
    });
    queueMicrotask(() => proc.emit('spawn'));
    return proc;
  };
  const ClaudeSession = createClaudeSession({
    prepareLaunch: async (opts) => ({ bin: 'claude', args: [], env: {}, cwd: opts.cwd }),
    signature: (o) => String(o.cwd || ''),
    onUnknownType: (t) => unknown.push(t),
    onEvent: (_s, ev) => events.push(ev),
    spawn: fakeSpawn,
    stopProcess: async () => {},
  });

  const s = new ClaudeSession('c1', { cwd: '/tmp' });
  const initialActivity = s.lastActivityAt;
  assert.equal(typeof initialActivity, 'number');
  await new Promise((r) => setTimeout(r, 10));
  await s.send('hello');
  const afterSend = s.lastActivityAt;
  assert.ok(afterSend > initialActivity);

  await new Promise((r) => setTimeout(r, 10));
  proc.stdout.emit('data', JSON.stringify({ type: 'command_lifecycle', status: 'done' }) + '\n');
  assert.deepEqual(unknown, []);
  assert.ok(events.some((e) => e.type === 'command_lifecycle'));
  assert.ok(s.lastActivityAt > afterSend);
});

test('app-config validates browserControlMode values strictly', () => {
  assert.equal(validConfig({ browserControlMode: 'both' }), true);
  assert.equal(validConfig({ browserControlMode: 'builtin' }), true);
  assert.equal(validConfig({ browserControlMode: 'chrome' }), true);
  assert.equal(validConfig({ browserControlMode: 'safari-invalid' }), false);
});

test('main.js includes idle session reaper, alert cooldown, and rate-limited renderer error guard', () => {
  const mainSrc = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
  assert.ok(mainSrc.includes('function reapIdleSessions('));
  assert.ok(mainSrc.includes('lastAlertShown'));
  assert.ok(mainSrc.includes('createRateLimitedRendererLogger'));
  assert.ok(mainSrc.includes('delete env.CLAUDE_CONFIG_DIR;'));
  assert.ok(mainSrc.includes('.config/claude-netguard'));
  assert.ok(mainSrc.includes('sessions.set(convKey, tempParent)'));
  assert.ok(mainSrc.includes("ev.type === 'control_request'"));
  const cssSrc = fs.readFileSync(path.join(__dirname, '../src/renderer/styles.css'), 'utf8');
  assert.ok(!cssSrc.includes('\n.crab .crab-eyes {'));
});
