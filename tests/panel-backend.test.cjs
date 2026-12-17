// Run with: node tests/panel-backend.test.cjs
// Executes the production handlers in a VM; no Electron app, config or history is loaded.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { pathToFileURL } = require('node:url');

const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
const marker = '// ---------- 右侧面板：本地文件与终端 ----------';
assert(source.includes(marker), 'panel backend section missing');
const section = source.split(marker)[1].split('// ---------- 窗口 ----------')[0];
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'panel-backend-test-')));
const handlers = new Map();
const appEvents = new Map();
const events = [];
const children = new Set();
const wc = {
  id: 1, mainFrame: {}, isDestroyed: () => false,
  send: (channel, event) => events.push({ channel, ...event }),
  getURL: () => 'file:///mock/renderer/index.html',
};
const owner = { webContents: wc, isDestroyed: () => false };
const context = vm.createContext({
  quitting:false,
  require: (name) => {
    if (name === 'node-pty') throw new Error('Exercise the dependency-free fallback');
    return require(name);
  },
  Buffer, URL, TextDecoder, process, setTimeout, clearTimeout, fs, path, os, StringDecoder, pathToFileURL,
  __dirname: '/mock', windows: new Set([owner]), winOf: (e) => e.sender === wc ? owner : null,
  IGNORE_DIRS: new Set(['node_modules', '.git']),
  ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
  app: { on: (name, fn) => appEvents.set(name, fn) },
  loadShellEnv: async () => ({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: scratch, ZDOTDIR: scratch }),
  spawn: (...args) => {
    const child = spawn(...args);
    children.add(child);
    child.once('close', () => children.delete(child));
    return child;
  },
});
vm.runInContext(section, context, { filename: 'main.js:panel' });
const event = { sender: wc, senderFrame: wc.mainFrame };
const call = (name, ...args) => handlers.get(name)(event, ...args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate, description) {
  for (let n = 0; n < 100; n++) {
    const result = predicate();
    if (result) return result;
    await sleep(50);
  }
  throw new Error('Timed out: ' + description);
}
const waitExit = (id) => until(() => events.find((e) => e.id === id && e.type === 'exit'), id);

async function checkFiles() {
  fs.mkdirSync(path.join(scratch, 'nested'));
  fs.mkdirSync(path.join(scratch, 'node_modules'));
  fs.writeFileSync(path.join(scratch, 'hello.txt'), '你好 world');
  fs.writeFileSync(path.join(scratch, 'bad.bin'), Buffer.from([1, 0, 255]));
  fs.writeFileSync(path.join(scratch, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  fs.writeFileSync(path.join(scratch, 'large.txt'), 'x'.repeat(3 * 1024 * 1024));
  fs.symlinkSync(scratch, path.join(scratch, 'loop'));
  const list = await call('fs:listDir', scratch);
  assert(Array.isArray(list));
  assert(!list.some((x) => ['loop', 'node_modules'].includes(x.name)));
  assert(list.find((x) => x.name === 'nested').isDir);
  assert((await call('fs:stat', 'relative')).error);
  assert((await call('fs:stat', path.join(scratch, 'loop'))).error);
  assert((await call('fs:readFile', path.join(scratch, 'loop'))).error);
  assert.equal((await call('fs:readFile', path.join(scratch, 'hello.txt'), { maxBytes: 4 })).text, '你');
  assert((await call('fs:readFile', path.join(scratch, 'bad.bin'))).binary);
  assert((await call('fs:readFile', path.join(scratch, 'pic.svg'))).dataUrl.startsWith('data:image/svg+xml;base64,'));
  const large = await call('fs:readFile', path.join(scratch, 'large.txt'), { maxBytes: 100000000 });
  assert(large.truncated);
  assert.equal(large.text.length, 2 * 1024 * 1024);
  assert((await handlers.get('fs:listDir')({ sender: {}, senderFrame: {} }, scratch)).error);
  assert((await handlers.get('fs:listDir')({ sender: wc, senderFrame: {} }, scratch)).error);
}

async function checkTerminal() {
  if (!fs.existsSync('/bin/zsh')) {
    console.log('SKIP: zsh terminal checks (/bin/zsh is unavailable)');
    return;
  }
  const first = await call('terminal:run', { id: 'cd', command: 'cd nested; printf "hello 世界"', cwd: scratch });
  assert(first.ok);
  assert.equal(first.pty, false);
  const end = await waitExit('cd');
  assert.equal(end.cwd, path.join(scratch, 'nested'));
  assert.equal(end.code, 0);
  assert.equal(events.filter((e) => e.id === 'cd' && e.type === 'data').map((e) => e.data).join(''), 'hello 世界');

  const running = await call('terminal:run', { id: 'stop', command: 'sleep 30 & printf "child=%s\\n" "$!"; wait', cwd: scratch });
  assert(running.ok);
  const childOutput = await until(() => events.find((e) => e.id === 'stop' && e.data?.includes('child=')), 'child pid');
  const childPid = Number(childOutput.data.match(/child=(\d+)/)[1]);
  assert((await call('terminal:run', { id: 'stop', command: 'true', cwd: scratch })).error);
  assert((await call('terminal:stop', 'stop')).ok);
  await waitExit('stop');
  await until(() => {
    try { process.kill(childPid, 0); return false; }
    catch (err) { return err.code === 'ESRCH'; }
  }, 'whole process group to exit');

  await call('terminal:run', { id: 'limit', command: 'head -c 3000000 /dev/zero', cwd: scratch });
  await waitExit('limit');
  const outputBytes = events.filter((e) => e.id === 'limit' && e.type === 'data').reduce((sum, e) => sum + Buffer.byteLength(e.data), 0);
  assert(outputBytes < 2100000);
}

async function checkPendingTerminalStop() {
  context.quitting=true;
  assert.match((await call('terminal:run',{id:'after-quit',command:'true',cwd:scratch})).error,/退出/);
  context.quitting=false;
  for (const mode of ['stop', 'destroy', 'quit']) {
    let releaseStat;
    const statGate = new Promise((resolve) => { releaseStat = resolve; });
    const originalFs = context.fs;
    const originalSpawn = context.spawn;
    const originalDestroyed = wc.isDestroyed;
    let destroyed = false;
    let spawnCalls = 0;
    context.fs = { ...fs, promises: { ...fs.promises, lstat: async (...args) => {
      await statGate;
      return fs.promises.lstat(...args);
    } } };
    context.spawn = () => { spawnCalls++; throw new Error('A stopped pending terminal must never spawn'); };
    wc.isDestroyed = () => destroyed;
    Object.defineProperty(wc, 'id', {
      configurable: true,
      get: () => { if (destroyed) throw new Error('webContents is destroyed'); return 1; },
    });
    let pending;
    try {
      pending = call('terminal:run', { id: 'pending-' + mode, command: 'true', cwd: scratch });
      let stopped;
      if (mode === 'stop') stopped = await call('terminal:stop', 'pending-stop');
      else if(mode==='quit')context.quitting=true;
      else {
        destroyed = true;
        vm.runInContext('stopWindowTerminals(1)', context);
      }
      releaseStat();
      const result = await pending;
      if (mode === 'stop') assert(stopped.ok, 'Stop must find a job that is still validating cwd');
      assert.equal(spawnCalls, 0, 'Stop during stat must prevent process creation');
      assert.equal(result.error, '命令已停止');
      assert.equal(vm.runInContext('terminalJobs.has(1)', context), false, 'Pending job must be removed after cancellation');
    } finally {
      releaseStat();
      if (pending) await pending;
      context.fs = originalFs;
      context.quitting=false;
      context.spawn = originalSpawn;
      wc.isDestroyed = originalDestroyed;
      Object.defineProperty(wc, 'id', { configurable: true, writable: true, value: 1 });
    }
  }
}

async function checkWebviews() {
  const hostHandlers = new Map();
  wc.on = (name, fn) => hostHandlers.set(name, fn);
  wc.getType = () => 'window';
  appEvents.get('web-contents-created')({}, wc);
  let blocked = false;
  const session = {};
  let finishPrepare;
  context.prepareBrowserPartition = partition => {
    assert.equal(partition, 'persist:panel');
    return new Promise(resolve => { finishPrepare = () => resolve(session); });
  };
  const attach = hostHandlers.get('will-attach-webview');
  attach({ preventDefault: () => { blocked = true; } }, {}, {src: 'https://example.com'});
  assert(blocked, 'A guest must not attach while its proxy is unprepared');
  finishPrepare();
  await new Promise(resolve => setImmediate(resolve));
  blocked = false;
  const prefs = { preload: 'bad', preloadURL: 'bad', nodeIntegration: true };
  const params = { src: 'https://example.com', preload: 'bad', partition: 'bad' };
  hostHandlers.get('will-attach-webview')({ preventDefault: () => { blocked = true; } }, prefs, params);
  assert(!blocked);
  assert(!('preload' in prefs));
  assert(!('preloadURL' in prefs));
  assert.equal(prefs.partition, 'persist:panel');
  assert.equal(prefs.session, session);
  assert.equal(params.partition, 'persist:panel');
  assert(prefs.sandbox && prefs.contextIsolation);
  assert.equal(prefs.nodeIntegration, false);
  hostHandlers.get('will-attach-webview')({ preventDefault: () => { blocked = true; } }, {}, { src: 'javascript:alert(1)' });
  assert(blocked);
  const guestHandlers = new Map();
  let openHandler;
  let rtcPolicy;
  let stopped = false;
  appEvents.get('web-contents-created')({}, {
    id: 77, hostWebContents: wc, getType: () => 'webview',
    on: (name, fn) => guestHandlers.set(name, fn),
    setWebRTCIPHandlingPolicy: policy => { rtcPolicy = policy; },
    setWindowOpenHandler: (fn) => { openHandler = fn; }, stop: () => { stopped = true; },
  });
  assert.equal(rtcPolicy, 'disable_non_proxied_udp');
  for (const name of ['will-navigate', 'will-redirect', 'will-frame-navigate']) {
    blocked = false;
    guestHandlers.get(name)({ url: 'javascript:alert(1)', preventDefault: () => { blocked = true; } });
    assert(blocked);
  }
  guestHandlers.get('did-start-navigation')({ url: 'data:text/html,bad' });
  assert(stopped);
  assert.equal(openHandler({ url: 'https://example.com' }).action, 'deny');
  assert(events.some((e) => e.channel === 'panel:navigate' && e.guestId === 77));
  const count = events.length;
  assert.equal(openHandler({ url: 'javascript:alert(1)' }).action, 'deny');
  assert.equal(events.length, count);
}

async function checkDevGuards() {
  // No filesystem/sessions/remote/shortcut dependencies exist in this VM: falling through a guard fails.
  const dev = vm.createContext({ quitting:false,process: { env: { CD_DEV_SCRIPT: 'test', CD_DATA_DIR: scratch } } });
  for (const name of ['migrateLegacyData', 'listSessions', 'loadSession', 'startRemote', 'registerHotkey', 'runSchedule']) {
    const start = source.search(new RegExp('(?:async )?function ' + name + '\\('));
    assert(start >= 0);
    vm.runInContext(source.slice(start, source.indexOf('\n}', start) + 2), dev);
    const result = await vm.runInContext(name + '()', dev);
    if (name === 'listSessions' || name === 'loadSession') assert.equal(result.length, 0);
  }
  const devHandlers = new Map();
  // The source now registers through the shared ownership guard; this isolated
  // check only exercises dev-mode denial (ownership itself is tested separately).
  dev.handle = (name, fn) => devHandlers.set(name, fn);
  for (const name of ['claude:send', 'setup:install', 'setup:login']) {
    const start = source.indexOf("handle('" + name + "'");
    assert(start >= 0);
    vm.runInContext(source.slice(start, source.indexOf('\n});', start) + 4), dev);
    assert((await devHandlers.get(name)({}, {})).error);
  }
}

(async () => {
  try {
    await checkFiles();
    await checkPendingTerminalStop();
    await checkTerminal();
    await checkWebviews();
    await checkDevGuards();
    console.log('PASS: panel file bounds, UTF-8, symlinks, IPC ownership, cwd, process-group stop, output cap, webview policy and dev isolation');
  } finally {
    vm.runInContext('stopWindowTerminals(1)', context);
    for (const child of children) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
    fs.rmSync(scratch, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
