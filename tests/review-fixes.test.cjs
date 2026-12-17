'use strict';
// 验收意见 A4/A5/B1/B2/B3 回归（A3 截图在打包后补）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const crypto = require('node:crypto');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (check()) return; await sleep(30); }
  assert.ok(check(), 'condition did not complete before deadline');
}

test('A4：真实接线块在窗口不可见时 show+focus 主窗口，并把确认框挂上去', async () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/main.js'), 'utf8');
  const start = source.indexOf('nativeConfirm:({owner,summary})=>{');
  const blockEnd = source.indexOf(';\n  },', start) + ';\n  }'.length;
  const inner = source.slice(start + 'nativeConfirm:'.length, blockEnd); // ({owner,summary})=>{...}（含收尾 }）
  const fnText = '(async ' + inner + ')';
  const hidden = { isDestroyed: () => false, isVisible: () => false, show: () => { hidden.shown = true; }, focus: () => { hidden.focused = true; } };
  const created = { isDestroyed: () => false, isVisible: () => false, show: () => { created.shown = true; }, focus: () => { created.focused = true; } };
  const boxes = [];
  let language='zh';
  const context = {
    nativeText:(key,params)=>require('../src/ui-language').text(key,language,params),
    voiceWindow: (owner) => owner === 'voice' ? hidden : null,
    activeWindow: () => hidden,
    createWindow: () => created,
    BrowserWindow: { fromWebContents: () => hidden },
    dialog: { showMessageBox: async (win, opts) => { boxes.push({ win, opts }); return { response: 1 }; } },
  };
  const fn = vm.runInNewContext(fnText, context);
  const ok = await fn({ owner: 'voice', summary: '测试' });
  assert.equal(ok, true);
  assert.equal(hidden.shown, true, '主窗口应被 show');
  assert.equal(hidden.focused, true, '主窗口应被 focus');
  assert.equal(boxes[0].win, hidden, '确认框挂在显示出来的主窗口上');
  language='en';await fn({owner:'voice',summary:'Original task'});
  assert.equal(boxes[1].opts.message,'Confirm voice request');
  assert.deepEqual(Array.from(boxes[1].opts.buttons),['Cancel','Confirm']);
  assert.match(boxes[1].opts.detail,/Original task/);
});
test('A4：语音窗可见时直接挂语音窗，不额外开新窗口', async () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/main.js'), 'utf8');
  const start = source.indexOf('nativeConfirm:({owner,summary})=>{');
  const blockEnd = source.indexOf(';\n  },', start) + ';\n  }'.length;
  const inner = source.slice(start + 'nativeConfirm:'.length, blockEnd);
  const fnText = '(async ' + inner + ')';
  const visible = { isDestroyed: () => false, isVisible: () => true, show: () => {}, focus: () => {} };
  const boxes = [];
  const context = {
    nativeText:(key,params)=>require('../src/ui-language').text(key,'zh',params),
    voiceWindow: (owner) => owner === 'voice' ? visible : null,
    activeWindow: () => visible,
    createWindow: () => { throw Error('不应创建新窗口'); },
    BrowserWindow: { fromWebContents: (wc) => wc },
    dialog: { showMessageBox: async (win, opts) => { boxes.push({ win }); return { response: 1 }; } },
  };
  const fn = vm.runInNewContext(fnText, context);
  await fn({ owner: 'voice', summary: '测试' });
  assert.equal(boxes[0].win, visible);
});

// ---------- A5：接续段在 399 条（奇数）时也要触发接续，每段都能读 ----------
test('A5：399 条的接续段再说一句会自动接新段，旧段仍可读', async t => {
  const { createVoiceController } = require('../src/voice/controller');
  const { createVoiceContext } = require('../src/voice/safety');
  const { createPlanStore } = require('../src/voice/plans');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'a5-')));
  const cwd = path.join(root, 'project'), data = path.join(root, 'data');
  fs.mkdirSync(cwd); fs.mkdirSync(data);
  const helpers = { providers: [{ id: 'p', name: 'P', region: 'cn', enabled: true, apiKey: 'k', protocol: 'openai', baseUrl: 'https://m.invalid/v1', models: [{ id: 'chat', kind: 'chat' }] }] };
  const context = createVoiceContext({ home: path.join(root, 'home'), dataDir: data });
  const plans = createPlanStore({ directory: path.join(data, 'plans'), contextPolicy: context });
  const mkTurns = (n) => Array.from({ length: n }, (_, i) => crypto.randomUUID());
  const options = { directory: path.join(data, 'voice-chats'), getHelpers: () => helpers, context, planStore: plans, authorizeWorkspace: v => v, getPermissionMode: () => 'acceptEdits', onState: () => {}, chat: async () => ({ text: '回复' }) };
  let controller = createVoiceController(options);
  const initial = controller.start('one', { cwd, modelKey: 'ext:p/chat' });
  controller.end('one');
  const file = path.join(data, 'voice-chats', initial.id + '.json');
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  // 399 条（奇数，模拟接续段）：marker + 198 对 + 1 条多余 user
  record.messages = [{ id: crypto.randomUUID(), role: 'assistant', text: '接上一段', status: 'complete' }];
  for (let i = 0; i < 198; i++) record.messages.push({ id: crypto.randomUUID(), role: 'user', text: '历史' + i, status: 'complete' }, { id: crypto.randomUUID(), role: 'assistant', text: '回答' + i, status: 'complete' });
  record.messages.push({ id: crypto.randomUUID(), role: 'user', text: '尾巴', status: 'complete' });
  assert.equal(record.messages.length, 398);
  record.messages.push({ id: crypto.randomUUID(), role: 'assistant', text: '回', status: 'complete' });
  assert.equal(record.messages.length, 399);
  fs.writeFileSync(file, JSON.stringify(record));
  controller = createVoiceController(options);
  controller.start('one', { historyId: record.id });
  const state = await controller.send('one', { text: '再说一句', requestId: crypto.randomUUID() });
  // 399+2>400 → 必须接续（旧判断 399<400 会漏，写成 401 条后整段读不出来）
  assert.ok(state.rolledFrom, '399 条时应触发接续');
  controller.end('one');
  // 两段都能被 listHistory 读出来（read() 校验通过）
  const history = createVoiceController(options).listHistory();
  assert.ok(history.some((h) => h.id === record.id), '旧段可读');
  assert.ok(history.some((h) => h.id === state.id), '新段可读');
});

// ---------- B1：不设 CD_DATA_DIR 时，CD_HELPER_DATA_DIR 也能收到待安装请求 ----------
test('B1：只有 CD_HELPER_DATA_DIR（无 CD_DATA_DIR）时待安装请求写到指定目录', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1-'));
  const cwd = path.join(dir, 'workspace'), data = path.join(dir, 'helper-data');
  fs.mkdirSync(cwd, { recursive: true }); fs.mkdirSync(data, { recursive: true });
  const helpers = path.join(dir, 'helpers.json');
  fs.writeFileSync(helpers, JSON.stringify({ enabled: true, providers: [], agents: {}, extensions: {}, customAgents: [{ id: 'custom-523e4567-e89b-42d3-a456-426614174000', name: '没装', command: '/nonexistent/missing-cli', args: ['{task}'], output: 'text', enabled: true }] }));
  const child = spawn(process.execPath, [path.resolve(__dirname, '../src/helpers/mcp-server.js')], {
    cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    // 关键：不设 CD_DATA_DIR，只设 CD_HELPER_DATA_DIR
    env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, CD_WORKSPACE: cwd, CD_HELPER_DATA_DIR: data, CD_HELPERS_FILE: helpers, NODE_DISABLE_COMPILE_CACHE: '1' },
  });
  let buf = '', next = 0;
  const replies = new Map();
  child.stdout.on('data', (d) => { buf += d; let at; while ((at = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, at); buf = buf.slice(at + 1); const msg = JSON.parse(line); replies.set(msg.id, msg); } });
  child.stdin.on('error', () => {});
  t.after(async () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} if (child.exitCode === null) await once(child, 'exit'); fs.rmSync(dir, { recursive: true, force: true }); });
  const id = ++next;
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'run_agent', arguments: { agent: 'custom-523e4567-e89b-42d3-a456-426614174000', task: 'x', read_only: false } } }) + '\n');
  await until(() => replies.has(id), 10000);
  assert.match(replies.get(id).result.content[0].text, /没安装，请在协作中心点「一键安装」/);
  await until(() => fs.existsSync(path.join(data, 'agent-install-requests.json')), 3000);
  const requests = JSON.parse(fs.readFileSync(path.join(data, 'agent-install-requests.json'), 'utf8'));
  // B5：请求里带稳定 id
  assert.equal(requests.at(-1).id, 'custom-523e4567-e89b-42d3-a456-426614174000');
});

// ---------- B2：helpersActive 统计启用中的自定义助手 ----------
test('B2：只配自定义助手（无模型服务、无内置助手）时 helpersActive 也为真', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/main.js'), 'utf8');
  const start = source.indexOf('function helpersActive()');
  const end = source.indexOf('\n}', start) + 2;
  const block = source.slice(start, end);
  const providerUsable = require('../src/renderer/provider-usable').providerUsable;
  const run = (h) => vm.runInNewContext('(' + block + ')()', { helpersStore: { loadHelpers: () => h }, providerUsable });
  assert.equal(run({ enabled: true, providers: [], agents: {}, customAgents: [{ id: 'custom-123e4567-e89b-42d3-a456-426614174000', enabled: true, name: 'x', command: '/bin/echo', args: [] }] }), true);
  assert.equal(run({ enabled: true, providers: [], agents: {}, customAgents: [{ id: 'custom-123e4567-e89b-42d3-a456-426614174000', enabled: false, name: 'x', command: '/bin/echo', args: [] }] }), false);
  assert.equal(run({ enabled: true, providers: [], agents: { zcode: { enabled: true } }, customAgents: [] }), true);
});

// ---------- B3：proxy 与 nativeClaudeEnv 运行时拒绝公网 http ----------
test('B3：代理对公网 http 的上游直接拒绝（含已配密钥的旧配置）', async t => {
  const http = require('node:http');
  const { startProxy } = require('../src/helpers/proxy');
  // 上游根本不会收到请求：公网 http 在代理入口就被拒
  const proxy = await startProxy((id) => id === 'legacy' ? { name: '旧配置', baseUrl: 'http://api.example.com/v1', apiKey: 'legacy-key' } : null);
  t.after(async () => { proxy.server.closeAllConnections(); await new Promise((r) => proxy.server.close(r)); });
  const res = await fetch(`http://127.0.0.1:${proxy.port}/p/${proxy.token}/legacy/v1/messages`, { method: 'POST', body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }) });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /公网地址必须用 https/);
});

test('C13 cancelling a full chat during continuation summary restores the pristine old segment',async t=>{
 const {createVoiceController}=require('../src/voice/controller'),{createVoiceContext}=require('../src/voice/safety'),{createPlanStore}=require('../src/voice/plans');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'c13-')),cwd=path.join(dir,'project'),data=path.join(dir,'data');fs.mkdirSync(cwd);fs.mkdirSync(data);t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const helpers={providers:[{id:'p',enabled:true,apiKey:'fake-test-key',protocol:'openai',baseUrl:'https://fixture.invalid',models:[{id:'chat',kind:'chat'}]}]},context=createVoiceContext({home:path.join(dir,'home'),dataDir:data}),plans=createPlanStore({directory:path.join(data,'plans'),contextPolicy:context});
 let release,entered=false;const waiting=new Promise(r=>release=r),options={directory:path.join(data,'voice'),getHelpers:()=>helpers,context,planStore:plans,authorizeWorkspace:v=>v,chat:async()=>{entered=true;return waiting;}};
 let controller=createVoiceController(options);const initial=controller.start('one',{cwd,modelKey:'ext:p/chat'});controller.end('one');const file=path.join(data,'voice',initial.id+'.json'),record=JSON.parse(fs.readFileSync(file));
 record.messages=Array.from({length:400},(_,i)=>({id:crypto.randomUUID(),role:i%2?'assistant':'user',text:'历史'+i,status:'complete'}));fs.writeFileSync(file,JSON.stringify(record));const before=fs.readFileSync(file,'utf8');
 controller=createVoiceController(options);controller.start('one',{historyId:initial.id});const pending=controller.send('one',{text:'接着说',requestId:crypto.randomUUID()});pending.catch(()=>{});await until(()=>entered);
 assert.doesNotThrow(()=>controller.cancel('one'));assert.equal(controller.getState('one').messages.length,400);assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')).messages,JSON.parse(before).messages);
 release({text:'摘要'});await assert.rejects(pending,{code:'VOICE_CANCELLED'});assert.equal(controller.listHistory().length,1);controller.end('one');
});
