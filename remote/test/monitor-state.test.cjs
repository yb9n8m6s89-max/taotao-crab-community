'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');

const tempRoot = fs.realpathSync(process.env.CD_TEST_TMP || os.tmpdir());
const serverDir = path.join(__dirname, '..', 'server');
const source = fs.readFileSync(path.join(serverDir, 'monitor.js'), 'utf8');
const sourceMain = source.slice(0, source.lastIndexOf("if (process.argv[2] === '--dry-run')"));
const now = Date.now();
const problem = {'fixture:service': 'Synthetic outage'};
const previous = {'fixture:service': {since: now - 60000, notified: now, text: problem['fixture:service']}};

function fixture(t, options = {}) {
  const temporary = fs.realpathSync(os.tmpdir());
  assert.ok(temporary === tempRoot || temporary.startsWith(tempRoot + path.sep), 'TMPDIR must be isolated under the repair directory');
  const dir = fs.mkdtempSync(path.join(temporary, 'monitor-state-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'state', 'state.json');
  const notices = [], logs = [];
  const mockFs = Object.create(fs);
  if (options.failPublish) mockFs.renameSync = (from, to) => {
    if (to === file) throw Object.assign(new Error('Synthetic publish failure'), {code: 'EIO'});
    return fs.renameSync(from, to);
  };
  function localRequire(name) {
    if (name === 'fs' || name === 'node:fs') return mockFs;
    if (name === 'child_process' || name === 'node:child_process') return {execFileSync: () => {throw new Error('Real system inspection is forbidden');}};
    if (name === './push') return {createPush: () => ({send: async () => options.directResult || {sent: 0, total: 0}})};
    if (name.startsWith('./')) {
      const module = {exports: {}};
      vm.runInNewContext(fs.readFileSync(path.join(serverDir, name + '.js'), 'utf8'), {require: localRequire, module, structuredClone, Buffer}, {filename: name});
      return module.exports;
    }
    return require(name);
  }
  const context = {
    require: localRequire,
    process: {env: {TT_DATA_DIR: path.join(dir, 'data'), TT_MONITOR_STATE: file}, argv: []},
    console: {log: (...args) => logs.push(args.join(' ')), warn: (...args) => logs.push(args.join(' '))},
    fakeCheck: () => options.problems || problem,
    fakeNotify: async msg => {notices.push(msg); return 'fixture';},
    fetch: async () => {notices.push('relay'); return {ok: true, json: async () => options.relayResult || {ok: true, sent: 0, total: 0}};},
    AbortSignal,
  };
  vm.runInNewContext(sourceMain + '\ncheck = fakeCheck;' + (options.realNotify ? '' : 'notify = fakeNotify;') + '\nglobalThis.runMonitor = main;', context, {filename: 'monitor.js'});
  function write(destination, value) {
    fs.mkdirSync(path.dirname(destination), {recursive: true});
    fs.writeFileSync(destination, typeof value === 'string' ? value : JSON.stringify(value));
  }
  return {file, notices, logs, write, run: context.runMonitor};
}

test('B5 monitor recovers damaged state from a valid backup without repeating an alert', async t => {
  const f = fixture(t);
  f.write(f.file, '{interrupted');
  f.write(f.file + '.bak', previous);
  await f.run();
  assert.equal(f.notices.length, 0, 'a recovered notified timestamp must suppress the duplicate alert');
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')), previous);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file + '.bak', 'utf8')), previous, 'the damaged primary must not overwrite a good backup');
  assert.ok(f.logs.some(line => /损坏|恢复/.test(line)), 'recovery must be visible in the monitor log');
});

test('B18 zero deliveries do not record an alert and the next run retries', async t => {
  const f = fixture(t, {realNotify: true, relayResult: {ok: true, sent: 0, total: 2}, directResult: {sent: 0, total: 2}});
  f.write(f.file, {});
  await f.run().catch(() => {});
  const state = JSON.parse(fs.readFileSync(f.file, 'utf8'));
  assert.ok(!state['fixture:service']?.notified, 'failed delivery must not advance notified');
  await f.run().catch(() => {});
  assert.equal(f.notices.length, 2, 'the next monitor run must retry');
});
test('B18 zero subscriptions are not a successful notification', async t => {
  const f = fixture(t, {realNotify: true}); f.write(f.file, {});
  await f.run().catch(() => {});
  assert.ok(!JSON.parse(fs.readFileSync(f.file, 'utf8'))['fixture:service']?.notified);
});
test('B18 failed recovery notification keeps the old incident for a later retry', async t => {
  const f = fixture(t, {realNotify: true, problems: {}}); f.write(f.file, previous);
  await f.run().catch(() => {});
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')), previous);
  await f.run().catch(() => {});
  assert.equal(f.notices.length, 2);
});
test('B18 successful direct fallback records delivery and suppresses the next duplicate', async t => {
  const f = fixture(t, {realNotify: true, directResult: {sent: 1, total: 2}});
  await f.run(); await f.run();
  assert.equal(f.notices.length, 1);
  assert.ok(JSON.parse(fs.readFileSync(f.file, 'utf8'))['fixture:service'].notified > 0);
});

test('B5 monitor recovers missing or structurally invalid state from its valid backup', async t => {
  for (const invalid of [undefined, 'null', '[]', '{"fixture:service":{"notified":"bad"}}']) {
    const f = fixture(t);
    if (invalid !== undefined) f.write(f.file, invalid);
    f.write(f.file + '.bak', previous);
    await f.run();
    assert.equal(f.notices.length, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')), previous);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.file + '.bak', 'utf8')), previous);
  }
});

test('B5 monitor interrupted publication preserves the complete primary and valid backup', async t => {
  const f = fixture(t, {failPublish: true});
  const old = {};
  f.write(f.file, old);
  await assert.rejects(f.run, /Synthetic publish failure/);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')), old);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file + '.bak', 'utf8')), old);
  assert.deepEqual(fs.readdirSync(path.dirname(f.file)).sort(), ['state.json', 'state.json.bak']);
});

test('B5 monitor first write and subsequent backup use private file permissions', async t => {
  const f = fixture(t);
  await f.run();
  assert.equal(f.notices.length, 1);
  assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(f.file)).mode & 0o777, 0o700);
  await f.run();
  assert.equal(f.notices.length, 1);
  assert.equal(fs.statSync(f.file + '.bak').mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')), JSON.parse(fs.readFileSync(f.file + '.bak', 'utf8')));
});
