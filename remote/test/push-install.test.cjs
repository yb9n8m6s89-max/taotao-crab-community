'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const crypto = require('node:crypto');
const {EventEmitter} = require('node:events');
const {execFileSync, spawnSync} = require('node:child_process');
const serverDir = path.join(__dirname, '../server');

function temporary(t) {
  const root = fs.realpathSync(os.tmpdir());
  const allowed = fs.realpathSync(process.env.CD_TEST_TMP || os.tmpdir());
  assert.ok(root === allowed || root.startsWith(allowed + path.sep), 'TMPDIR must be isolated');
  const dir = fs.mkdtempSync(path.join(root, 'push-reliability-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return dir;
}
function fixture(t) {
  const dir = temporary(t), pending = [], module = {exports: {}};
  const ecdh = crypto.createECDH('prime256v1');
  const keys = {p256dh: ecdh.generateKeys().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url')};
  class Clock extends Date { static now() { return 1234567890000; } }
  const https = {request(url, options, callback) {
    assert.equal(new URL(url).origin, 'https://fcm.googleapis.com');
    const request = new EventEmitter();
    request.end = () => pending.push(status => {
      const response = new EventEmitter(); response.statusCode = status;
      callback(response); response.emit('end');
    });
    request.destroy = error => request.emit('error', error);
    return request;
  }};
  vm.runInNewContext(fs.readFileSync(path.join(serverDir, 'push.js'), 'utf8'), {
    module, Buffer, URL, process:{env:{}}, Date: Clock, require: name => name === 'https' ? https : require(name),
  }, {filename: 'push.js'});
  const push = module.exports.createPush({dataDir: dir});
  const sub = name => ({endpoint: 'https://fcm.googleapis.com/' + name, keys});
  const saved = () => JSON.parse(fs.readFileSync(path.join(dir, 'push-subs.json'), 'utf8'));
  return {dir, pending, push, sub, saved};
}

test('B17 expired push cleanup preserves a subscription added during the request', async t => {
  const f = fixture(t); f.push.subscribe(f.sub('gone'));
  const sending = f.push.send({title: 'fixture'});
  f.push.subscribe(f.sub('new')); f.pending[0](410);
  await sending;
  assert.deepEqual(f.saved().map(s => s.endpoint), [f.sub('new').endpoint]);
});
test('B17 expired push cleanup does not resurrect a concurrently removed subscription', async t => {
  const f = fixture(t); f.push.subscribe(f.sub('gone')); f.push.subscribe(f.sub('removed'));
  const sending = f.push.send({title: 'fixture'});
  f.push.unsubscribe(f.sub('removed').endpoint); f.pending[0](410); f.pending[1](201);
  await sending;
  assert.deepEqual(f.saved().map(s => s.endpoint), []);
});
test('B17 old 410 response cannot delete a same-millisecond renewal of the same endpoint', async t => {
  const f = fixture(t); f.push.subscribe(f.sub('renewed'));
  const sending = f.push.send({title: 'fixture'});
  f.push.subscribe(f.sub('renewed')); f.pending[0](410);
  const result = await sending;
  assert.equal(f.saved().length, 1);
  assert.equal(result.removed, 0, 'only subscriptions actually removed from the latest state count');
});
test('B19 malformed persisted push endpoint is reported without throwing or networking', async t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.dir, 'push-subs.json'), JSON.stringify([{endpoint: 'not a URL', keys: f.sub('x').keys}]));
  const result = await f.push.send({title: 'fixture'});
  assert.equal(result.sent, 0); assert.equal(result.total, 1); assert.equal(f.pending.length, 0);
});
test('B20 installer runtime copy contains every server-local dependency and lockfile', t => {
  const dir = temporary(t), destination = path.join(dir, 'server'); fs.mkdirSync(destination);
  const script = fs.readFileSync(path.join(serverDir, 'install.sh'), 'utf8');
  const copy = script.match(/^install -m 644 .*"\$APP_DIR\/server\/"$/m);
  assert.ok(copy, 'installer must have an explicit runtime copy command');
  // Execute only the file-copy command, never the installer, npm, user management or systemd.
  execFileSync('/bin/bash', ['-euc', copy[0]], {env: {...process.env, SRC_DIR: serverDir, APP_DIR: dir}});
  const copyWeb = script.match(/^  cp -a .*"\$APP_DIR\/web\/"$/m);
  assert.ok(copyWeb, 'installer must retain its full public webpage copy');
  fs.mkdirSync(path.join(dir, 'web'));
  execFileSync('/bin/bash', ['-euc', copyWeb[0]], {env: {...process.env, SRC_DIR: serverDir, APP_DIR: dir}});
  assert.ok(fs.existsSync(path.join(dir, 'web', 'transport.js')), 'missing shared transport codec');
  for (const name of ['server.js', 'push.js', 'monitor.js', 'atomic-file.js', 'package.json', 'package-lock.json']) {
    assert.ok(fs.existsSync(path.join(destination, name)), 'missing runtime file: ' + name);
  }
  for (const name of fs.readdirSync(destination).filter(n => n.endsWith('.js'))) {
    const copied = fs.readFileSync(path.join(destination, name), 'utf8');
    for (const match of copied.matchAll(/require\(['"](\.\.?\/[^'"]+)['"]\)/g)) {
      assert.ok(fs.existsSync(path.join(destination, match[1].endsWith('.json')?match[1]:match[1]+'.js')), name + ' has an undeployed local dependency');
    }
  }
});
test('D14 installer requires the public transport codec before any system changes', t => {
  const dir = temporary(t), source = path.join(dir, 'server'), web = path.join(dir, 'web');
  fs.mkdirSync(source);
  for (const name of ['server.js', 'push.js', 'monitor.js', 'atomic-file.js', 'package.json', 'package-lock.json', 'taotao-crab.service']) {
    fs.writeFileSync(path.join(source, name), 'synthetic fixture');
  }
  const script = fs.readFileSync(path.join(serverDir, 'install.sh'), 'utf8');
  const start = script.indexOf('for f in server.js'), end = script.indexOf("echo '==> 1/5");
  assert.ok(start >= 0 && end > start, 'preflight must precede user/directory/service changes');
  // Run only read-only preflight checks. Stub systemctl discovery; never invoke the installer.
  const preflight = 'NODE_BIN=/bin/sh\nsystemctl() { return 1; }\n' + script.slice(start, end);
  const check = () => spawnSync('/bin/bash', ['-euc', preflight], {env: {...process.env, SRC_DIR: source}, encoding: 'utf8'});
  for (const state of ['missing-web', 'missing-codec', 'directory-codec']) {
    if (state === 'missing-codec') fs.mkdirSync(web);
    if (state === 'directory-codec') fs.mkdirSync(path.join(web, 'transport.js'));
    const result = check();
    assert.equal(result.status, 1, state + ' must stop in preflight');
    assert.match(result.stderr, /transport\.js/);
  }
  fs.rmdirSync(path.join(web, 'transport.js'));
  fs.writeFileSync(path.join(web, 'transport.js'), 'synthetic public codec');
  const complete = check();
  assert.equal(complete.status, 0, complete.stderr);
});
