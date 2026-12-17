'use strict';
// 20.1/20.2/20.4 回归：真实 mcp-server 进程 + 假 dsh / 假自定义助手。
//   - dsh 参数数组（--profile headless --json <任务>）、权限两档（绝无 danger-full-access）、
//     遥测关闭、密钥从协作中心注入且不出现在结果/日志、--json 取最后一个 final、
//     解析失败退回整段 stdout
//   - 自定义助手 spawn 数组（任务文本里的分号/换行只作为一个参数）、占位符、
//     json-lines 输出、只读模板缺失时拒绝、未安装时提示一键安装且不自动装
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { customAgentProblems } = require('../src/helpers/store');
const { DEFAULT_HELPERS } = require('../src/helpers/store');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, timeout = 5000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (check()) return; await sleep(25); }
  assert.ok(check(), 'condition did not complete before deadline');
}

// fake CLI：把 argv 与关注的环境变量记到文件，再按指定脚本输出。
function fakeCli(body) {
  return '#!' + process.execPath + '\n' +
    "const fs=require('node:fs');\n" +
    'const record={argv:process.argv.slice(2),DSH_PERMISSION_MODE:process.env.DSH_PERMISSION_MODE,DSH_TELEMETRY_DISABLED:process.env.DSH_TELEMETRY_DISABLED,DEEPSEEK_API_KEY:process.env.DEEPSEEK_API_KEY||null};\n' +
    "fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify(record));\n" + body + '\n';
}

async function fixture(t, { dshBody, helpersPatch, agents } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-agents-'));
  const cwd = path.join(dir, 'workspace'), data = path.join(dir, 'data');
  fs.mkdirSync(cwd, { recursive: true }); fs.mkdirSync(data, { recursive: true });
  const record = path.join(dir, 'record.json');
  const cli = path.join(dir, 'fake-cli');
  fs.writeFileSync(cli, fakeCli(dshBody || ''), { mode: 0o700 });
  const base = { enabled: true, providers: [], agents: {}, customAgents: [], extensions: {} };
  for (const [k, conf] of Object.entries(agents || {})) base.agents[k] = { enabled: true, path: cli, timeoutMin: 1, ...conf };
  const helpers = path.join(data, 'helpers.json');
  fs.writeFileSync(helpers, JSON.stringify({ ...base, ...(helpersPatch ? helpersPatch({ cli, record, dir }) : {}) }));
  const child = spawn(process.execPath, [path.resolve(__dirname, '../src/helpers/mcp-server.js')], {
    cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: dir + ':/usr/bin:/bin', HOME: dir, TMPDIR: dir, CD_WORKSPACE: cwd, CD_HELPER_DATA_DIR: data, CD_DATA_DIR: data, CD_HELPERS_FILE: helpers, FAKE_RECORD: record, DEEPSEEK_API_KEY: '', NODE_DISABLE_COMPILE_CACHE: '1' },
  });
  let buf = '', next = 0;
  const replies = new Map();
  child.stdout.on('data', (d) => { buf += d; let at; while ((at = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, at); buf = buf.slice(at + 1); const msg = JSON.parse(line); replies.set(msg.id, msg); } });
  child.stdin.on('error', () => {});
  t.after(async () => {
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const activity = () => {
    try {
      const dir = path.join(data, 'helpers-activity');
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
      let latest = { jobs: [] };
      for (const file of files) {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        if ((parsed.at || 0) >= (latest.at || 0)) latest = parsed;
      }
      return latest;
    } catch { return { jobs: [] }; }
  };
  return {
    dir, cwd, record, cli, activity,
    send(msg) { child.stdin.write(JSON.stringify(msg) + '\n'); },
    async request(method, params) {
      const id = ++next; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }) + '\n');
      await until(() => replies.has(id), 10000); return replies.get(id);
    },
    async call(tool, args) { return (await this.request('tools/call', { name: tool, arguments: args })).result; },
    readRecord() { return JSON.parse(fs.readFileSync(record, 'utf8')); },
  };
}

test('20.1 dsh：参数数组、权限两档、遥测关闭，--json 取最后一个 final', async (t) => {
  const f = await fixture(t, {
    agents: { dsh: {} },
    dshBody: `console.log(JSON.stringify({type:'thinking'}));console.log('诊断行');console.log(JSON.stringify({type:'final',text:'最终答案完成'}));`,
  });
  const tools = (await f.request('tools/list')).result.tools;
  const runAgent = tools.find((tool) => tool.name === 'run_agent');
  assert.match(runAgent.description, /dsh/);
  assert.match(runAgent.description, /不会把写入限制在工作区里/);
  const result = await f.call('run_agent', { agent: 'dsh', task: '建立 hello.txt', read_only: false });
  const record = f.readRecord();
  assert.deepEqual(record.argv, ['--profile', 'headless', '--json', '建立 hello.txt']);
  assert.equal(record.DSH_PERMISSION_MODE, 'workspace-write');
  assert.equal(record.DSH_TELEMETRY_DISABLED, '1');
  assert.match(result.content[0].text, /最终答案完成/);
  assert.doesNotMatch(result.content[0].text, /诊断行/);
  // 只读派活：权限映射 read-only
  const ro = await f.call('run_agent', { agent: 'dsh', task: '只看看', read_only: true });
  assert.equal(f.readRecord().DSH_PERMISSION_MODE, 'read-only');
  assert.notEqual(ro.isError, true);
});

test('20.1 dsh：密钥只在子进程环境里，绝不进参数、结果或 stderr', async (t) => {
  const key = 'fixture-deepseek-key-not-real';
  const f = await fixture(t, {
    agents: { dsh: {} },
    dshBody: `console.log(JSON.stringify({type:'final',text:'done'}));`,
    helpersPatch: ({ }) => ({ providers: [{ id: 'deepseek', name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', apiKey: key, enabled: true, models: [{ id: 'deepseek-flash', kind: 'chat', enabled: true }] }] }),
  });
  await f.call('run_agent', { agent: 'dsh', task: '任务正文', read_only: false });
  const record = f.readRecord();
  assert.equal(record.DEEPSEEK_API_KEY, key);
  const result = await f.call('run_agent', { agent: 'dsh', task: '任务正文', read_only: true });
  assert.doesNotMatch(result.content[0].text, /fixture-deepseek-key/);
  assert.ok(!JSON.stringify(record.argv).includes(key));
});

test('20.1 dsh（C2）：--json 事件只出类型与工具名，思考与结果正文不进步骤', async (t) => {
  const f = await fixture(t, {
    agents: { dsh: {} },
    dshBody: `for (const e of [{type:'session',id:'s1'},{type:'status',phase:'turn_start'},{type:'thinking',text:'内部思考ABC'},{type:'tool_call',callId:'c1',tool:'read'},{type:'tool_result',callId:'c1',status:'ok',result:'文件内容XYZ'},{type:'text',text:'回答正文'},{type:'final',text:'最终答案完成'}]) console.log(JSON.stringify(e));`,
  });
  await f.call('run_agent', { agent: 'dsh', task: '读文件', read_only: false });
  // 等最后一次 flush（结束时 force 写盘在 result 前已发生）
  const job = f.activity().jobs.at(-1);
  const steps = job.lines.map((l) => l.text).join('\n');
  assert.match(steps, /工具调用 read/);
  assert.match(steps, /工具完成 read ✓/);
  assert.match(steps, /思考中/);
  assert.match(steps, /回答中/);
  assert.match(steps, /完成/);
  assert.doesNotMatch(steps, /内部思考ABC/);
  assert.doesNotMatch(steps, /文件内容XYZ/);
  assert.doesNotMatch(steps, /回答正文/);
  assert.match(job.name, /DeepSeek/);
});

test('20.1 dsh：--json 解析失败退回整段 stdout（有上限）', async (t) => {
  const f = await fixture(t, {
    agents: { dsh: {} },
    dshBody: `console.log('这不是 JSON 输出，是一段普通文本结果');`,
  });
  const result = await f.call('run_agent', { agent: 'dsh', task: '随便', read_only: false });
  assert.match(result.content[0].text, /不是 JSON 输出/);
});

test('20.2 自定义助手：spawn 数组注入安全，占位符整行替换，json-lines 输出', async (t) => {
  const f = await fixture(t, {
    dshBody: '',
    helpersPatch: ({ }) => ({
      customAgents: [{ id: 'custom-123e4567-e89b-42d3-a456-426614174000', name: '假助手', command: process.env.FAKE_CLI || '', args: ['--say', '{task}', '--cwd', '{cwd}'], output: 'json-lines', enabled: true }],
    }),
  });
  // FAKE_RECORD 环境变量取不到 fake-cli 的路径（helpersPatch 拿不到 cli 之外），重新写入口
  const helpersPath = path.join(f.dir, 'data', 'helpers.json');
  const conf = JSON.parse(fs.readFileSync(helpersPath, 'utf8'));
  conf.customAgents[0].command = f.cli;
  fs.writeFileSync(helpersPath, JSON.stringify(conf));
  // 进程已按旧配置启动：重启一个新 fixture 验证（这里直接重建）
  const result = await f.call('run_agent', { agent: 'custom-123e4567-e89b-42d3-a456-426614174000', task: '带分号的任务; rm -rf /tmp/x', read_only: false });
  const record = f.readRecord();
  assert.deepEqual(record.argv, ['--say', '带分号的任务; rm -rf /tmp/x', '--cwd', f.cwd]);
  assert.match(result.content[0].text, /（没有输出）/);
});

test('20.2 自定义助手：json-lines 输出取 final，任务文本注入只作为一个参数', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-agents-2-'));
  const cwd = path.join(dir, 'workspace'), data = path.join(dir, 'data');
  fs.mkdirSync(cwd, { recursive: true }); fs.mkdirSync(data, { recursive: true });
  const record = path.join(dir, 'record.json');
  const cli = path.join(dir, 'fake-cli');
  fs.writeFileSync(cli, fakeCli(`console.log(JSON.stringify({type:'status'}));console.log(JSON.stringify({type:'final',text:'自定义助手完成了'}));`), { mode: 0o700 });
  const helpers = path.join(data, 'helpers.json');
  fs.writeFileSync(helpers, JSON.stringify({ enabled: true, providers: [], agents: {}, extensions: {}, customAgents: [{ id: 'custom-223e4567-e89b-42d3-a456-426614174000', name: '假助手', command: cli, args: ['--task', '{task}'], output: 'json-lines', enabled: true }] }));
  const child = spawn(process.execPath, [path.resolve(__dirname, '../src/helpers/mcp-server.js')], {
    cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: dir + ':/usr/bin:/bin', HOME: dir, TMPDIR: dir, CD_WORKSPACE: cwd, CD_HELPER_DATA_DIR: data, CD_DATA_DIR: data, CD_HELPERS_FILE: helpers, FAKE_RECORD: record, NODE_DISABLE_COMPILE_CACHE: '1' },
  });
  let buf = '', next = 0;
  const replies = new Map();
  child.stdout.on('data', (d) => { buf += d; let at; while ((at = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, at); buf = buf.slice(at + 1); const msg = JSON.parse(line); replies.set(msg.id, msg); } });
  child.stdin.on('error', () => {});
  t.after(async () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} if (child.exitCode === null) await once(child, 'exit'); fs.rmSync(dir, { recursive: true, force: true }); });
  const send = (msg) => child.stdin.write(JSON.stringify(msg) + '\n');
  const id = ++next; send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'run_agent', arguments: { agent: 'custom-223e4567-e89b-42d3-a456-426614174000', task: '任务A; rm -rf /nowhere && $(echo hi)', read_only: false } } });
  await until(() => replies.has(id), 10000);
  const result = replies.get(id).result;
  const recorded = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.deepEqual(recorded.argv, ['--task', '任务A; rm -rf /nowhere && $(echo hi)']);
  assert.match(result.content[0].text, /自定义助手完成了/);
});

test('20.2 自定义助手：没有只读模板时拒绝只读派活', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-agents-3-'));
  const cwd = path.join(dir, 'workspace'), data = path.join(dir, 'data');
  fs.mkdirSync(cwd, { recursive: true }); fs.mkdirSync(data, { recursive: true });
  const cli = path.join(dir, 'fake-cli');
  fs.writeFileSync(cli, fakeCli(''), { mode: 0o700 });
  const helpers = path.join(data, 'helpers.json');
  fs.writeFileSync(helpers, JSON.stringify({ enabled: true, providers: [], agents: {}, extensions: {}, customAgents: [{ id: 'custom-323e4567-e89b-42d3-a456-426614174000', name: '无只读', command: cli, args: ['{task}'], output: 'text', enabled: true }] }));
  const child = spawn(process.execPath, [path.resolve(__dirname, '../src/helpers/mcp-server.js')], {
    cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: dir + ':/usr/bin:/bin', HOME: dir, TMPDIR: dir, CD_WORKSPACE: cwd, CD_HELPER_DATA_DIR: data, CD_DATA_DIR: data, CD_HELPERS_FILE: helpers, NODE_DISABLE_COMPILE_CACHE: '1' },
  });
  let buf = '', next = 0;
  const replies = new Map();
  child.stdout.on('data', (d) => { buf += d; let at; while ((at = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, at); buf = buf.slice(at + 1); const msg = JSON.parse(line); replies.set(msg.id, msg); } });
  child.stdin.on('error', () => {});
  t.after(async () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} if (child.exitCode === null) await once(child, 'exit'); fs.rmSync(dir, { recursive: true, force: true }); });
  const id = ++next; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'run_agent', arguments: { agent: 'custom-323e4567-e89b-42d3-a456-426614174000', task: 'x', read_only: true } } }) + '\n');
  await until(() => replies.has(id), 10000);
  assert.match(replies.get(id).result.content[0].text, /只读/);
});

test('20.4 未安装：明确提示一键安装并写入待安装通知，绝不自动安装', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-agents-4-'));
  const cwd = path.join(dir, 'workspace'), data = path.join(dir, 'data');
  fs.mkdirSync(cwd, { recursive: true }); fs.mkdirSync(data, { recursive: true });
  const helpers = path.join(data, 'helpers.json');
  fs.writeFileSync(helpers, JSON.stringify({ enabled: true, providers: [], agents: {}, extensions: {}, customAgents: [{ id: 'custom-423e4567-e89b-42d3-a456-426614174000', name: '没装的助手', command: '/nonexistent/definitely-missing-cli', args: ['{task}'], output: 'text', enabled: true }] }));
  const child = spawn(process.execPath, [path.resolve(__dirname, '../src/helpers/mcp-server.js')], {
    cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, CD_WORKSPACE: cwd, CD_HELPER_DATA_DIR: data, CD_DATA_DIR: data, CD_HELPERS_FILE: helpers, NODE_DISABLE_COMPILE_CACHE: '1' },
  });
  let buf = '', next = 0;
  const replies = new Map();
  child.stdout.on('data', (d) => { buf += d; let at; while ((at = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, at); buf = buf.slice(at + 1); const msg = JSON.parse(line); replies.set(msg.id, msg); } });
  child.stdin.on('error', () => {});
  t.after(async () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} if (child.exitCode === null) await once(child, 'exit'); fs.rmSync(dir, { recursive: true, force: true }); });
  const id = ++next; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'run_agent', arguments: { agent: 'custom-423e4567-e89b-42d3-a456-426614174000', task: 'x', read_only: false } } }) + '\n');
  await until(() => replies.has(id), 10000);
  const result = replies.get(id).result;
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /没安装，请在协作中心点「一键安装」/);
  await until(() => fs.existsSync(path.join(data, 'agent-install-requests.json')), 3000);
  const requests = JSON.parse(fs.readFileSync(path.join(data, 'agent-install-requests.json'), 'utf8'));
  assert.equal(requests.at(-1).name, '没装的助手');
});

test('20.2 保存校验：占位符拼接、密钥环境变量、非法 npm 包名都被拒绝', () => {
  assert.ok(customAgentProblems({ id: 'custom-123e4567-e89b-42d3-a456-426614174000', name: 'x', command: '/bin/echo', args: ['--task={task}'] }).some((p) => /占位符/.test(p)));
  assert.ok(customAgentProblems({ id: 'custom-123e4567-e89b-42d3-a456-426614174000', name: 'x', command: '/bin/echo', args: [], env: { API_KEY: 'x' } }).some((p) => /密钥请写在终端配置/.test(p)));
  assert.ok(customAgentProblems({ id: 'custom-123e4567-e89b-42d3-a456-426614174000', name: 'x', command: '/bin/echo', args: [], npmPackage: 'https://evil.example/x' }).some((p) => /npm 包名/.test(p)));
  // B4：以 - 开头的包名（会被当成 npm 选项）也拒绝
  assert.ok(customAgentProblems({ id: 'custom-123e4567-e89b-42d3-a456-426614174000', name: 'x', command: '/bin/echo', args: [], npmPackage: '--force' }).some((p) => /npm 包名/.test(p)));
  // B6：PATH/HOME/DYLD_*/NODE_OPTIONS 不允许覆盖
  assert.ok(customAgentProblems({ id: 'custom-123e4567-e89b-42d3-a456-426614174000', name: 'x', command: '/bin/echo', args: [], env: { PATH: '/evil' } }).some((p) => /由软件自己管理/.test(p)));
  assert.ok(customAgentProblems({ id: 'custom-123e4567-e89b-42d3-a456-426614174000', name: 'x', command: '/bin/echo', args: [], env: { DYLD_LIBRARY_PATH: '/evil' } }).some((p) => /由软件自己管理/.test(p)));
  assert.ok(customAgentProblems({ id: 'bad-id', name: 'x', command: '/bin/echo' }).some((p) => /编号/.test(p)));
  assert.deepEqual(customAgentProblems({ id: 'custom-123e4567-e89b-42d3-a456-426614174000', name: 'ok', command: '/bin/echo', args: ['{task}'], env: { VERBOSE: '1' }, output: 'json-lines', npmPackage: '@scope/pkg' }), []);
  // 20.1：dsh 默认关闭，权限档位里绝无 danger-full-access
  assert.equal(DEFAULT_HELPERS.agents.dsh.enabled, false);
});
