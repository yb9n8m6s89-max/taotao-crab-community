'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, timeout = 5000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (check()) return; await sleep(25); }
  assert.ok(check(), 'condition did not complete before deadline');
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function fixture(t, script, timeoutMin = 1) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-runtime-'));
  const cwd = path.join(dir, 'workspace'), home = path.join(dir, 'home'), data = path.join(dir, 'data');
  for (const p of [cwd, home, data]) fs.mkdirSync(p);
  const pids = path.join(dir, 'pids');
  const agent = path.join(dir, 'fake-agent');
  fs.writeFileSync(agent, '#!' + process.execPath + '\n' + script({ dir, cwd, pids }), { mode: 0o700 });
  const helpers = path.join(data, 'helpers.json');
  fs.writeFileSync(helpers, JSON.stringify({ agents: { codebuddy: { enabled: true, model: 'fixture', path: agent, timeoutMin } } }));
  const child = spawn(process.execPath, [path.resolve(__dirname, '../src/helpers/mcp-server.js')], {
    cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: '/Users/fixture/.local/bin:/usr/bin:/bin', HOME: home, TMPDIR: dir, CD_WORKSPACE: cwd, CD_HELPER_DATA_DIR: data, CD_DATA_DIR: data, CD_HELPERS_FILE: helpers, NODE_DISABLE_COMPILE_CACHE: '1' },
  });
  let buf = '', stderr = '', next = 0;
  const replies = new Map();
  child.stdout.on('data', (d) => {
    buf += d;
    let at;
    while ((at = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, at); buf = buf.slice(at + 1); const msg = JSON.parse(line); replies.set(msg.id, msg); }
  });
  child.stderr.on('data', (d) => { stderr += d; });
  child.stdin.on('error', () => {});
  const recordedPids = () => fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').trim().split('\n').filter(Boolean).map(Number) : [];
  t.after(async () => {
    for (const pid of recordedPids()) {
      try { process.kill(-pid, 'SIGKILL'); } catch {}
      try { process.kill(pid, 'SIGKILL'); } catch {}
    }
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    child, dir, cwd, recordedPids, stderr: () => stderr,
    send(msg) { child.stdin.write(JSON.stringify(msg) + '\n'); },
    async request(method, params) {
      const id = ++next; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }) + '\n');
      await until(() => replies.has(id), 10000); return replies.get(id);
    },
    async run() { return (await this.request('tools/call', { name: 'run_agent', arguments: { agent: 'codebuddy', task: 'fixture', read_only: false } })).result; },
  };
}

test('B11 failed helper is an error even after it changed a workspace file', async (t) => {
  const f = await fixture(t, () => `require('node:fs').writeFileSync('changed.txt','changed'); process.exit(3);`);
  const result = await f.run();
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /changed\.txt/);
});

test('B11 a failed helper is never automatically repeated without workspace changes', async (t) => {
  const f = await fixture(t, ({ dir }) => `require('node:fs').appendFileSync(${JSON.stringify(path.join(dir, 'calls'))},'called\\n'); process.exit(4);`);
  const result = await f.run();
  assert.equal(result.isError, true);
  assert.equal(fs.readFileSync(path.join(f.dir, 'calls'), 'utf8'), 'called\n');
});

test('B11 an unavailable helper executable reports an error and keeps MCP alive', async (t) => {
  const f = await fixture(t, () => 'process.exit(0);');
  fs.unlinkSync(path.join(f.dir, 'fake-agent'));
  const result = await f.run();
  assert.equal(result.isError, true);
  // 20.4：命令不存在按「未安装」处理——提示去协作中心一键安装，绝不自动安装。
  assert.match(result.content[0].text, /没安装，请在协作中心点「一键安装」/);
  assert.deepEqual((await f.request('ping')).result, {});
  assert.equal(fs.readdirSync(f.dir).filter((name) => name.startsWith('cd-agent-')).length, 0);
});

const stubbornTree = ({ pids }) => {
  const grandchild = `const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(pids)},process.pid+'\\n');process.on('SIGTERM',()=>{});setInterval(()=>{},1000);`;
  return `const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(pids)},process.pid+'\\n');process.on('SIGTERM',()=>{});require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(grandchild)}],{stdio:'inherit'});setInterval(()=>{},1000);`;
};

test('B12 timeout kills the helper process group including a TERM-resistant grandchild', async (t) => {
  // 联合运行会并行启动多个 Node；先留够孙进程启动时间再触发超时。
  const f = await fixture(t, stubbornTree, 0.08);
  const pending = f.run();
  await until(() => f.recordedPids().length === 2);
  const result = await pending;
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /超时/);
  await until(() => f.recordedPids().every((pid) => !alive(pid)));
});

test('B12 a successfully exited parent does not leave an inherited-pipe grandchild', async (t) => {
  const f = await fixture(t, (args) => stubbornTree(args) + 'setTimeout(()=>process.exit(0),250);');
  const result = await f.run();
  assert.equal(result.isError, false);
  assert.equal(f.recordedPids().length, 2);
  await until(() => f.recordedPids().every((pid) => !alive(pid)));
});

test('B12 timeout is still an error when a TERM handler exits with code zero', async (t) => {
  const f = await fixture(t, () => `process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000);`, 0.015);
  const result = await f.run();
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /超时/);
});

for (const mode of ['stdin', 'SIGTERM', 'SIGINT']) test(`B12 ${mode} shutdown cleans the helper group before exit`, async (t) => {
  const f = await fixture(t, stubbornTree);
  f.send({ jsonrpc: '2.0', id: 90, method: 'tools/call', params: { name: 'run_agent', arguments: { agent: 'codebuddy', task: 'fixture', read_only: false } } });
  await until(() => f.recordedPids().length === 2);
  if (mode === 'stdin') f.child.stdin.end(); else f.child.kill(mode);
  await until(() => f.child.exitCode !== null || f.child.signalCode !== null);
  await until(() => f.recordedPids().every((pid) => !alive(pid)));
});

test('B12 shutdown waits for all concurrent helper groups', async (t) => {
  const f = await fixture(t, stubbornTree);
  for (const id of [90, 91]) f.send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'run_agent', arguments: { agent: 'codebuddy', task: 'fixture', read_only: false } } });
  await until(() => f.recordedPids().length === 4);
  f.child.stdin.end();
  await until(() => f.child.exitCode !== null);
  await until(() => f.recordedPids().every((pid) => !alive(pid)));
});

test('B30 malformed messages return protocol errors without killing the MCP server', async (t) => {
  const f = await fixture(t, () => 'process.exit(0);');
  f.send(null);
  f.send([]);
  for (const params of [undefined, null, [], { name: null }, { name: 'run_agent', arguments: null }, { name: 'run_agent', arguments: [] }, { name: 'run_agent', arguments: 'text' }, { name: 'run_agent', _meta: [] }]) {
    const reply = await f.request('tools/call', params);
    assert.equal(reply.error.code, -32602);
  }
  const ping = await f.request('ping');
  assert.deepEqual(ping.result, {});
  assert.doesNotMatch(f.stderr(), /Unhandled|TypeError/);
});
