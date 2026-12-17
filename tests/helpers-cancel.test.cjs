'use strict';
// 工具取消回归：notifications/cancelled 必须按 request ID 只中止对应请求，
// 普通助手/Codex 画图/图片视频的提交、下载和轮询都不能在取消后继续写目标文件
// 或换备用服务继续扣费。全部使用隔离临时目录和本地假助手/假 HTTP 服务。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const SERVER = path.resolve(__dirname, '../src/helpers/mcp-server.js');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check, timeout = 12000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (check()) return; await sleep(20); }
  assert.ok(check(), 'condition did not complete before deadline');
}

function fixture(t, helpers, { runScript, codexScript } = {}) {
  const dir = fs.mkdtempSync(path.join(process.env.CD_TEST_TMP || os.tmpdir(), 'helpers-cancel-'));
  const cwd = path.join(dir, 'workspace');
  const home = path.join(dir, 'home');
  const data = path.join(dir, 'data');
  const tmp = path.join(dir, 'tmp');
  for (const p of [cwd, home, data, tmp]) fs.mkdirSync(p);
  const pids = path.join(dir, 'pids');
  const scripts = {};
  const writeScript = (name, body) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, '#!' + process.execPath + '\n' + body, { mode: 0o700 });
    scripts[name] = file;
    return file;
  };
  const grandchild = writeScript('fake-grandchild', `
const fs = require('node:fs');
const [pids, task] = process.argv.slice(2);
fs.appendFileSync(pids, JSON.stringify({ pid: process.pid, task }) + '\\n');
process.on('SIGTERM', () => {});
setInterval(() => {}, 1000);
`);
  if (runScript !== undefined) {
    helpers.agents = helpers.agents || {};
    helpers.agents.codebuddy = { enabled: true, model: 'fixture', timeoutMin: 2, path: writeScript('fake-agent', runScript({ pids, grandchild })) };
  }
  if (codexScript !== undefined) {
    helpers.agents = helpers.agents || {};
    helpers.agents.codex = { enabled: true, model: 'fixture', timeoutMin: 2, path: writeScript('fake-codex', codexScript({ pids })) };
  }
  const helpersFile = path.join(dir, 'helpers.json');
  fs.writeFileSync(helpersFile, JSON.stringify(helpers));

  const child = spawn(process.execPath, [SERVER], {
    cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, TMPDIR: tmp,
      CD_WORKSPACE: cwd, CD_HELPER_DATA_DIR: data, CD_HELPERS_FILE: helpersFile,
      NODE_DISABLE_COMPILE_CACHE: '1',
    },
  });
  let buf = '', stderr = '';
  const replies = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    let at;
    while ((at = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, at); buf = buf.slice(at + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg && Object.hasOwn(msg, 'id') && msg.id !== null) replies.set(msg.id, msg);
    }
  });
  child.stderr.on('data', (d) => { stderr += d; });
  child.stdin.on('error', () => {});
  const records = () => {
    if (!fs.existsSync(pids)) return [];
    const lines = fs.readFileSync(pids, 'utf8').trim().split('\n').filter(Boolean);
    return lines.flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  };
  t.after(async () => {
    for (const record of records()) {
      try { process.kill(-record.pid, 'SIGKILL'); } catch {}
      try { process.kill(record.pid, 'SIGKILL'); } catch {}
    }
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    if (child.exitCode === null && child.signalCode === null) {
      try { await once(child, 'exit'); } catch {}
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  return {
    dir, cwd, child, scripts,
    records,
    recordsFor: (tag) => records().filter((r) => String(r.task || '').includes(tag)),
    stderr: () => stderr,
    send(msg) { child.stdin.write(JSON.stringify(msg) + '\n'); },
    call(id, name, args) { this.send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }); },
    cancel(requestId) { this.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } }); },
    async waitFor(id, timeout) { await until(() => replies.has(id), timeout); return replies.get(id); },
  };
}

const runAgentScript = ({ pids, grandchild }) => `
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const task = process.argv[process.argv.indexOf('-p') + 1] || '';
fs.appendFileSync(${JSON.stringify(pids)}, JSON.stringify({ pid: process.pid, task }) + '\\n');
process.on('SIGTERM', () => {});
spawn(process.execPath, [${JSON.stringify(grandchild)}, ${JSON.stringify(pids)}, task], { stdio: 'inherit' });
const out = /OUT:(.+)$/.exec(task);
if (out) setTimeout(() => { fs.writeFileSync(out[1].trim(), 'written after start'); process.exit(0); }, task.includes('SLOW') ? 1500 : 800);
setInterval(() => {}, 1000);
`;

test('cancelling one run_agent kills only its process group and never writes its file afterwards', async (t) => {
  const f = fixture(t, { enabled: true, providers: [], agents: {} }, { runScript: runAgentScript });
  const slow = path.join(f.cwd, 'slow.txt');
  const fast = path.join(f.cwd, 'fast.txt');
  f.call(1, 'run_agent', { agent: 'codebuddy', task: 'SLOW OUT:' + slow, read_only: false });
  f.call(2, 'run_agent', { agent: 'codebuddy', task: 'FAST OUT:' + fast, read_only: false });
  await until(() => f.recordsFor('SLOW').length === 2 && f.recordsFor('FAST').length === 2);
  f.cancel(1);

  const cancelled = await f.waitFor(1, 15000);
  assert.equal(cancelled.result.isError, true);
  assert.match(cancelled.result.content[0].text, /取消/);
  const other = await f.waitFor(2, 15000);
  assert.equal(other.result.isError, false, JSON.stringify(other.result));
  assert.equal(fs.readFileSync(fast, 'utf8'), 'written after start');

  // 慢任务原本 1.5 秒后写文件；等过这个时间再确认它确实没落盘。
  await sleep(1700);
  assert.equal(fs.existsSync(slow), false);
  await until(() => f.recordsFor('SLOW').every((r) => !alive(r.pid)));
  assert.equal(f.recordsFor('FAST').length, 2);
});

const codexScript = ({ pids }) => `
const fs = require('node:fs');
const task = process.argv[process.argv.length - 1] || '';
fs.appendFileSync(${JSON.stringify(pids)}, JSON.stringify({ pid: process.pid, task: 'CODEX ' + task }) + '\\n');
process.on('SIGTERM', () => {});
const out = /保存为文件：(.+)/.exec(task);
if (out) setTimeout(() => fs.writeFileSync(out[1].trim(), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])), 1500);
setInterval(() => {}, 1000);
`;

test('cancelled Codex image generation does not publish or fall back to a billed image model', async (t) => {
  let imageRequests = 0;
  const api = http.createServer((req, res) => {
    imageRequests++;
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end('{"error":"must not be called"}');
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(async () => { api.closeAllConnections(); await new Promise((resolve) => api.close(resolve)); });
  const f = fixture(t, {
    enabled: true,
    providers: [{
      id: 'image-fixture', name: 'fixture', protocol: 'openai', apiKey: '',
      baseUrl: 'http://127.0.0.1:' + api.address().port + '/v1',
      models: [{ id: 'image-model', kind: 'image', enabled: true }],
    }],
    agents: {},
  }, { codexScript });
  const out = path.join(f.cwd, 'assets', 'logo.png');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, 'existing target');
  f.call(3, 'generate_image', { prompt: 'fixture image', output_path: 'assets/logo.png' });
  await until(() => f.recordsFor('CODEX').length === 1);
  f.cancel(3);
  const reply = await f.waitFor(3, 15000);
  assert.equal(reply.result.isError, true);
  assert.match(reply.result.content[0].text, /取消/);
  assert.equal(fs.readFileSync(out, 'utf8'), 'existing target');
  assert.equal(imageRequests, 0);
  assert.deepEqual(fs.readdirSync(path.join(f.cwd, 'assets')).filter((n) => n.startsWith('.cd-media-')), []);
  await until(() => f.recordsFor('CODEX').every((r) => !alive(r.pid)));
});

for (const action of ['cancel','disconnect']) test(action+' during image download preserves the target and cleans temporary files', async (t) => {
  let generations = 0, downloads = 0;
  const api = http.createServer((req, res) => {
    if (req.url === '/v1/images/generations') {
      generations++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ url: 'http://127.0.0.1:' + api.address().port + '/slow.png' }] }));
      return;
    }
    if (req.url === '/slow.png') {
      downloads++;
      res.writeHead(200, { 'content-type': 'image/png' });
      res.write(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      return; // 故意不结束响应，让下载停在取消前
    }
    res.writeHead(404); res.end();
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(async () => { api.closeAllConnections(); await new Promise((resolve) => api.close(resolve)); });
  const f = fixture(t, {
    enabled: true,
    providers: [{
      id: 'image-fixture', name: 'fixture', protocol: 'openai', apiKey: '',
      baseUrl: 'http://127.0.0.1:' + api.address().port + '/v1',
      models: [{ id: 'image-model', kind: 'image', enabled: true }],
    }],
    agents: {},
  });
  const out = path.join(f.cwd, 'assets', 'logo.png');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, 'existing target');
  f.call(4, 'generate_image', { prompt: 'fixture image', output_path: 'assets/logo.png', model: 'image-model' });
  await until(() => downloads === 1);
  if (action === 'disconnect') {
    const exited = once(f.child,'exit');
    f.child.stdin.end();
    assert.equal((await exited)[0],0);
  } else {
    f.cancel(4);
    const reply = await f.waitFor(4, 15000);
    assert.equal(reply.result.isError, true);
    assert.match(reply.result.content[0].text, /取消/);
  }
  assert.equal(fs.readFileSync(out, 'utf8'), 'existing target');
  assert.equal(generations, 1, '取消后不得重发 b64/url 备用请求');
  assert.equal(downloads, 1);
  assert.deepEqual(fs.readdirSync(path.join(f.cwd, 'assets')).filter((n) => n.startsWith('.cd-media-')), []);
});

test('cancelled video task stops polling and never downloads or replaces the target', async (t) => {
  let submits = 0, polls = 0, downloads = 0;
  const api = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/videos') {
      submits++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ video_id: 'task-1' }));
      return;
    }
    if (req.url.startsWith('/agnesapi')) {
      polls++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'succeeded', url: 'http://127.0.0.1:' + api.address().port + '/slow.mp4' }));
      return;
    }
    if (req.url === '/slow.mp4') { downloads++; res.writeHead(200); res.end('video'); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(async () => { api.closeAllConnections(); await new Promise((resolve) => api.close(resolve)); });
  const f = fixture(t, {
    enabled: true,
    providers: [{
      id: 'video-fixture', name: 'fixture', protocol: 'openai', apiKey: '', videoApi: 'agnes',
      baseUrl: 'http://127.0.0.1:' + api.address().port + '/v1',
      models: [{ id: 'video-model', kind: 'video', enabled: true }],
    }],
    agents: {},
  });
  const out = path.join(f.cwd, 'assets', 'intro.mp4');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, 'existing target');
  f.call(5, 'generate_video', { prompt: 'fixture video', output_path: 'assets/intro.mp4', model: 'video-model' });
  await until(() => submits === 1);
  // 此时已提交成功，代码正在第一次 5 秒轮询等待；取消应让等待立即结束。
  await sleep(50);
  f.cancel(5);
  const reply = await f.waitFor(5, 15000);
  assert.equal(reply.result.isError, true);
  assert.match(reply.result.content[0].text, /取消/);
  assert.equal(polls, 0);
  assert.equal(downloads, 0);
  assert.equal(fs.readFileSync(out, 'utf8'), 'existing target');
});

test('a cancellation for an unknown request id does not cancel a running tool', async (t) => {
  const f = fixture(t, { enabled: true, providers: [], agents: {} }, { runScript: runAgentScript });
  const out = path.join(f.cwd, 'kept.txt');
  f.call(6, 'run_agent', { agent: 'codebuddy', task: 'FAST OUT:' + out, read_only: false });
  await until(() => f.recordsFor('FAST').length === 2);
  f.cancel(999);
  const reply = await f.waitFor(6, 15000);
  assert.equal(reply.result.isError, false, JSON.stringify(reply.result));
  assert.equal(fs.readFileSync(out, 'utf8'), 'written after start');
});
