'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { DEFAULT_ROLES, mergeRoles, sanitizeRole } = require('../src/group-chat/roles');
const { createGroupChatStore } = require('../src/group-chat/store');
const { createGroupChatOrchestrator, parseGroupPlan } = require('../src/group-chat/orchestrator');

function makeTempDir(t) {
  const root = fs.mkdtempSync(path.join(process.env.CD_TEST_TMP || os.tmpdir(), 'group-chat-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function fileCheck(cwd, relative) {
  fs.writeFileSync(path.join(cwd,'delivery.test.cjs'),
    "const {readFileSync} = require('node:fs');\n" +
    "require('node:test')('expected file has content', () => require('node:assert/strict').ok(readFileSync(" + JSON.stringify(relative) + ").length));\n");
}

test('roles provides group and library presets and supports custom overrides + reset', (t) => {
  assert.ok(DEFAULT_ROLES.some(r => r.id === 'crab-assortment' && r.prompt.includes('盈亏平衡价')));
  const roles = mergeRoles([
    { id: 'ceo-pm', name: '老板特助', prompt: '自定义CEO提示词' },
    { id: 'tiktok-ops', name: '短视频运营', badge: '运营', prompt: '写爆款脚本' },
  ]);
  assert.equal(roles.length, DEFAULT_ROLES.length + 1);
  assert.equal(roles.find((r) => r.id === 'ceo-pm').name, '老板特助');
  assert.equal(roles.find((r) => r.id === 'tiktok-ops').builtin, false);
  assert.equal(sanitizeRole({ id: 'Ab Cd!', name: '测试角色', prompt: '说明' }).id, 'ab-cd');

  const dir = makeTempDir(t);
  const store = createGroupChatStore(dir);
  store.saveRole({ id: 'custom-qa', name: '专项审计', badge: '审计', prompt: '只看安全漏洞' });
  assert.equal(store.listRoles().length, DEFAULT_ROLES.length + 1);
  store.resetRoles();
  assert.equal(store.listRoles().length, DEFAULT_ROLES.length);
});

test('parseGroupPlan extracts structured tasks cleanly and handles non-plan replies', () => {
  const members = [
    { id: 'm1', name: 'Claude', engineType:'claude', roleId: 'ceo-pm', roleName: 'CEO', engineLabel: 'claude', canGenerateImage: false },
    { id: 'm2', name: 'Codex', engineType:'agent', roleId: 'fullstack-dev', roleName: '全栈开发', engineLabel: 'codex', canGenerateImage: true },
  ];
  const plain = parseGroupPlan('纯文字讨论结论', members);
  assert.equal(plain.plan, null);
  assert.equal(plain.cleanText, '纯文字讨论结论');

  const raw = [
    '方案已定：',
    '```group-plan-json',
    JSON.stringify({
      summary: '开发官网并配图',
      tasks: [
        { id: 't1', memberId: 'm2', title: '生成官网Logo', kind: 'image', prompt: '画一个极简螃蟹Logo', outputPath: 'assets/logo.png' },
        { id: 't2', memberId: 'm2', title: '编写首页HTML', kind: 'code', prompt: '创建 index.html 并引入 logo' },
      ],
    }),
    '```',
  ].join('\n');
  const parsed = parseGroupPlan(raw, members);
  assert.equal(parsed.cleanText, '方案已定：');
  assert.deepEqual(parsed.plan.tasks.map(t=>t.kind), ['image','code','verify','review']);
  assert.equal(parsed.plan.tasks[2].memberId,'m2');
  assert.equal(parsed.plan.tasks[3].memberId,'m1');
  assert.equal(parsed.plan.tasks[0].kind, 'image');
  assert.equal(parsed.plan.tasks[0].outputPath, 'assets/logo.png');
  assert.equal(parsed.plan.tasks[1].kind, 'code');
});

test('group orchestrator coordinates discussion, plan card execution, @mention, and stop abort', {skip:process.platform!=='darwin' && 'requires the macOS sandbox runner'}, async (t) => {
  const dir = makeTempDir(t);
  const store = createGroupChatStore(dir);
  const workDir = path.join(dir, 'workspace');
  fs.mkdirSync(workDir, { recursive: true });
  fileCheck(workDir,'index.html');

  const group = store.createGroup({
    name: '产品上线突击队', saveClaudeQuota:false,
    cwd: workDir,
    executionMode: 'confirm',
    rounds: 1,
    members: [
      { id: 'm-ceo', name: 'Claude CEO', engineType: 'claude', engineId: 'claude', engineLabel: 'Claude', roleId: 'ceo-pm', roleName: 'CEO / 产品经理', isLeader: true },
      { id: 'm-codex', name: 'Codex', engineType: 'agent', engineId: 'codex', engineLabel: 'Codex', roleId: 'fullstack-dev', roleName: '全栈开发 & 生图', canWrite: true, canGenerateImage: true },
      { id: 'm-copy', name: 'Kimi 文案', engineType: 'model', engineId: 'moonshot/kimi', engineLabel: 'Kimi', roleId: 'copywriter', roleName: '文案策划', canWrite: false },
      { id: 'm-img', name: 'Agnes 美术', engineType: 'image', engineId: 'agnes/flux', engineLabel: 'Agnes', roleId: 'visual-designer', roleName: '视觉生图', canWrite: false, canGenerateImage: true },
    ],
  });

  const calls = [];
  const events = [];
  let claudePhase = 0;

  const orchestrator = createGroupChatOrchestrator({
    store,
    loadHelpers: () => ({
      agents: { codex: { enabled: true, model: 'gpt-5.6-luna' } },
      providers: [{ id: 'moonshot', name: 'Moonshot', baseUrl: 'https://api.moonshot.cn/v1', apiKey: 'dummy', models: [{ id: 'kimi', kind: 'chat', enabled: true }] }],
    }),
    webSearch: async ({ query }) => [{ title: '最新趋势', url: 'https://example.com/trend', snippet: `关于 ${query} 的参考` }],
    runClaudeTurn: async ({ prompt }) => {
      calls.push({ engine: 'claude', prompt });
      if (prompt.includes('【任务标题】审核交付结果')) return {text:'已查看实际页面与验证记录\nREVIEW_PASS'};
      claudePhase++;
      if (claudePhase === 1) return { text: '开场：我们要做极简落地页，请 Codex 和 Kimi 分别给建议。' };
      if (claudePhase === 2) {
        return {
          text: [
            '各位意见很好，最终方案如下：',
            '```group-plan-json',
            JSON.stringify({
              summary: 'Codex 画图并写页面，Kimi 写宣传语',
              tasks: [
                { id: 't1', memberId: 'm-codex', title: '绘制官网主视觉图', kind: 'image', prompt: '绘制科技感蓝紫配色主图', outputPath: 'assets/hero.png' },
                { id: 't2', memberId: 'm-codex', title: '编写首页代码', kind: 'code', prompt: '写 index.html', outputPath: 'index.html' },
              ],
            }),
            '```',
          ].join('\n'),
        };
      }
      return { text: '验收汇总：主图和首页代码均已完成。' };
    },
    runAgentTask: async ({ agent, readOnly, prompt, cwd }) => {
      calls.push({ engine: agent, readOnly });
      if (prompt.includes('【任务标题】运行交付验证')) {
        assert.ok(fs.existsSync(path.join(cwd,'index.html')));
        return {text:'已验证 HTML 文件\nVERIFY_PASS'};
      }
      if (!readOnly) fs.writeFileSync(path.join(cwd,'index.html'),'<h1>Crab</h1>');
      return { text: readOnly ? '建议用单文件 HTML，方便直接部署。' : 'index.html 已写入工作区。' };
    },
    runChatModel: async ({ engineId, prompt }) => {
      calls.push({ engine: engineId, prompt });
      return { text: '建议主打文案：三分钟打造个人专属 AI 团队。' };
    },
    generateImage: async ({ outputPath, cwd }) => {
      const abs = path.join(cwd, outputPath);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, Buffer.from('PNGDATA'));
      calls.push({ engine: 'generateImage', outputPath });
      return { text: '已生成主视觉图', artifacts: [{ type: 'image', path: abs, relPath: outputPath }] };
    },
    broadcast: (ev) => events.push(ev),
  });

  // 1. Engine listing
  const engines = orchestrator.listAvailableEngines();
  assert.ok(engines.some((e) => e.engineId === 'claude'));
  assert.ok(engines.some((e) => e.engineId === 'codex' && e.canGenerateImage));
  assert.ok(engines.some((e) => e.engineId === 'moonshot/kimi'));

  // 2. Full discussion -> Plan card
  const sendRes = await orchestrator.sendMessage({ groupId: group.id, text: '我要上线一个小螃蟹介绍官网' });
  assert.equal(sendRes.ok, true);
  assert.ok(sendRes.planMessageId);
  const msgsAfterDiscuss = store.listMessages(group.id);
  const planMsg = msgsAfterDiscuss.find((m) => m.id === sendRes.planMessageId);
  assert.equal(planMsg.kind, 'plan');
  assert.equal(planMsg.plan.tasks.length, 4);
  // Codex discussed in readOnly=true mode
  assert.equal(calls.find((c) => c.engine === 'codex').readOnly, true);

  // 3. Approve plan & execute
  const execRes = await orchestrator.executePlan({ groupId: group.id, messageId: planMsg.id });
  assert.equal(execRes.ok, true);
  const msgsAfterExec = store.listMessages(group.id);
  const updatedPlanMsg = msgsAfterExec.find((m) => m.id === planMsg.id);
  assert.equal(updatedPlanMsg.plan.status, 'done');
  assert.ok(fs.existsSync(path.join(workDir, 'assets/hero.png')));
  assert.ok(events.some((e) => e.type === 'idle'));

  // 4. Direct @mention targets only the mentioned member + search context injected for models
  const callsBefore = calls.length;
  await orchestrator.sendMessage({ groupId: group.id, text: '@Kimi 单独再改一句标题', mentionIds: ['m-copy'] });
  assert.equal(calls.length - callsBefore, 1);
  assert.equal(calls.at(-1).engine, 'moonshot/kimi');
  assert.ok(calls.at(-1).prompt.includes('最新趋势'));

  // 5. Direct @mention on image member invokes generateImage cleanly
  await orchestrator.sendMessage({ groupId: group.id, text: '@Agnes 画一张极简图标', mentionIds: ['m-img'] });
  assert.equal(calls.at(-1).engine, 'generateImage');
});

test('group orchestrator stops cleanly when stopGroup is triggered', async (t) => {
  const dir = makeTempDir(t);
  const store = createGroupChatStore(dir);
  const group = store.createGroup({
    name: '中断测试群',
    members: [
      { id: 'm1', name: 'Claude', engineType: 'claude', engineId: 'claude', roleId: 'ceo-pm', isLeader: true },
      { id: 'm2', name: 'DeepSeek', engineType: 'model', engineId: 'ds/chat', roleId: 'architect' },
    ],
  });

  const orchestrator = createGroupChatOrchestrator({
    store,
    loadHelpers: () => ({ agents: {}, providers: [] }),
    runClaudeTurn: () => new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 5000)),
    runChatModel: async () => ({ text: 'ok' }),
  });

  const p = orchestrator.sendMessage({ groupId: group.id, text: '测试停止' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(orchestrator.isRunning(group.id), true);
  assert.equal(orchestrator.stopGroup(group.id), true);
  const res = await p;
  assert.equal(res.aborted, true);
});

// ---- UI 回归：弹窗层级 / 可复制 / 品牌 logo / 工作区不存在 ----
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const zOf = (css, selector) => {
  const esc = selector.replace(/[.#[\]-]/g, (c) => '\\' + c);
  const m = css.match(new RegExp('(^|\\n)\\s*' + esc + '\\s*\\{[^}]*?z-index:\\s*(\\d+)'));
  assert.ok(m, 'z-index not found for ' + selector);
  return Number(m[2]);
};

test('modals and lightbox render above full-screen group chat / web chat views (新建群聊弹窗不再被盖住)', () => {
  const styles = read('src/renderer/styles.css');
  const modal = zOf(styles, '.modal-mask');
  const lightbox = zOf(styles, '.lightbox');
  const toastZ = zOf(styles, '#toast-root');
  const group = zOf(read('src/renderer/group-chat.css'), '#group-chat-view');
  const web = zOf(read('src/renderer/web-chat-nav.css'), '#web-chat-nav');
  const providers = zOf(styles, '#provider-directory');
  assert.ok(modal > group && modal > web && modal > providers, `modal ${modal} must beat views ${group}/${web}/${providers}`);
  assert.ok(lightbox > modal, 'lightbox above modal');
  assert.ok(toastZ > lightbox, 'toast stays on top');
});

test('group chat text is selectable and every message has a copy button', () => {
  const css = read('src/renderer/group-chat.css');
  assert.match(css, /#group-chat-view\s*\{[^}]*user-select:\s*text/);
  assert.match(css, /\.gc-msg-body\s*\{[^}]*user-select:\s*text/);
  const js = read('src/renderer/group-chat.js');
  assert.match(js, /class:\s*'gc-copy'/);
  assert.match(js, /api\.copy\(/);
});

function loadGroupChatInternals() {
  const vm = require('node:vm');
  const src = read('src/renderer/group-chat.js');
  const logos = {};
  const sandbox = { window: { LOGOS: { claude: '<svg/>', codex: '<svg/>', zhipu: '<svg/>', cursor: '<svg/>', gemini: '<svg/>', deepseek: '<svg/>', codebuddy: '<svg/>', ...logos } }, document: null };
  // 只取纯函数：el 依赖 document，用最小桩
  const attrs = [];
  sandbox.document = { createElement: () => { const n = { attrs: {}, style: {}, children: [], setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {}, append(...c) { this.children.push(...c); } }; attrs.push(n); return n; } };
  vm.createContext(sandbox);
  const body = src.replace(/^\(\(\) => \{/, '').replace(/\}\)\(\);\s*$/, '');
  vm.runInContext(body + '\n;globalThis.__gc = { el, brandOf };', sandbox);
  return sandbox.__gc;
}

test('el() treats boolean attributes correctly (批准方案按钮不会被 disabled="false" 锁死)', () => {
  const { el } = loadGroupChatInternals();
  assert.equal('disabled' in el('button', { disabled: false }).attrs, false);
  assert.equal(el('button', { disabled: true }).attrs.disabled, '');
});

test('each member resolves to its own brand logo', () => {
  const { brandOf } = loadGroupChatInternals();
  assert.equal(brandOf({ engineType: 'claude', engineId: 'claude' }), 'claude');
  assert.equal(brandOf({ engineType: 'agent', engineId: 'codex' }), 'codex');
  assert.equal(brandOf({ engineType: 'agent', engineId: 'zcode' }), 'zhipu');
  assert.equal(brandOf({ engineType: 'agent', engineId: 'cursor' }), 'cursor');
  assert.equal(brandOf({ engineType: 'agent', engineId: 'agy' }), 'antigravity');
  assert.equal(brandOf({ engineType: 'agent', engineId: 'codebuddy' }), 'codebuddy');
  assert.equal(brandOf({ engineType: 'model', engineId: 'deepseek/deepseek-v4' }), 'deepseek');
  assert.equal(brandOf({ engineType: 'image', engineId: 'agnes/agnes-3.0-flash' }), 'agnes');
});

test('group runners create/validate workspace instead of failing with misleading spawn ENOENT', () => {
  const main = read('src/main.js');
  assert.match(main, /function ensureGroupWorkDir\(cwd\)/);
  assert.equal((main.match(/const workDir = ensureGroupWorkDir\(cwd\);/g) || []).length, 3);
  assert.doesNotMatch(main, /const workDir = path\.resolve\(cwd \|\| DEFAULT_WORKSPACE\);/);
  assert.match(read('src/renderer/app.js'), /class: 'select',\s*\n\s*style: \{ width: 'auto', minWidth: '210px' \}/);
});

test('a failed verification stops delivery and retry skips completed work', {skip:process.platform!=='darwin' && 'requires the macOS sandbox runner'}, async t => {
  const dir = makeTempDir(t);
  const store = createGroupChatStore(dir);
  const cwd = path.join(dir,'workspace');
  fs.mkdirSync(cwd); fileCheck(cwd,'file.txt');
  const group = store.createGroup({ cwd, members: [{id:'dev',engineType:'agent',engineId:'codex',canWrite:true}] });
  const tasks = ['code','verify','review'].map(kind => ({kind, id:kind, title:kind, prompt:kind, memberId:'dev', status:'pending'}));
  const message = store.appendMessage(group.id, {role:'leader',plan:{status:'proposed',tasks}});
  let verify = false;
  const calls = [];
  const runner = createGroupChatOrchestrator({store, loadHelpers:()=>({}), runAgentTask:async ({prompt,readOnly}) => {
    if (!prompt.includes('【任务标题】')) return {text:'总结'};
    const kind = /【任务标题】(\w+)/.exec(prompt)[1];
    calls.push(kind);
    if (kind === 'verify') return {text:verify ? '1 test passed\nVERIFY_PASS' : '1 test failed'};
    if (kind === 'review') {
      assert.equal(readOnly,true);
      assert.ok(prompt.includes('1 test passed'));
      return {text:'Reviewed output and test result\nREVIEW_PASS'};
    }
    fs.writeFileSync(path.join(cwd,'file.txt'),'data');
    return {text:'file written'};
  }});
  const run = () => runner.executePlan({groupId:group.id,messageId:message.id});
  assert.equal((await run()).ok,false);
  assert.equal(store.listMessages(group.id)[0].plan.status,'partial');
  assert.deepEqual(calls,['code','verify']);
  verify = true;
  assert.equal((await run()).ok,true);
  await run();
  assert.deepEqual(calls,['code','verify','verify','review']);
});

test('a silent contributor and an unavailable chair leave visible errors without losing other replies', async t => {
  const store = createGroupChatStore(makeTempDir(t));
  const group = store.createGroup({members: [
    {id:'chair', engineType:'agent', engineId:'chair', isLeader:true},
    {id:'quiet', engineType:'agent', engineId:'quiet'},
    {id:'last', engineType:'agent', engineId:'last'},
  ]});
  const runner = createGroupChatOrchestrator({store, loadHelpers:()=>({}), runAgentTask:async ({agent, prompt}) => {
    if (agent === 'chair' && prompt.includes('【老板原始指令】')) throw Error('offline chair');
    if (agent === 'quiet') return {text:'   '};
    return {text:'Reply from ' + agent};
  }});
  const result = await runner.sendMessage({groupId:group.id,text:'Local fixture'});
  assert.equal(result.ok,false);
  const messages = store.listMessages(group.id);
  assert.ok(messages.some(m=>m.memberId==='quiet' && m.kind==='error'));
  assert.ok(messages.some(m=>m.memberId==='last' && m.text==='Reply from last'));
  assert.ok(messages.some(m=>m.memberId==='chair' && m.kind==='error' && m.text.includes('offline chair')));
});

test('a missing final report stays retryable without running completed tasks twice', async t => {
  const store = createGroupChatStore(makeTempDir(t));
  const group = store.createGroup({members:[{id:'chair',engineType:'agent',engineId:'chair',isLeader:true}]});
  const card = store.appendMessage(group.id,{role:'leader',plan:{status:'proposed',tasks:[
    {id:'t',kind:'text',memberId:'chair',title:'Write',prompt:'Write a line',status:'pending'},
  ]}});
  let jobs = 0, reports = 0;
  const runner = createGroupChatOrchestrator({store,loadHelpers:()=>({}),runAgentTask:async ({prompt})=>{
    if (prompt.includes('【任务标题】') && !prompt.includes('最终验收总结')) {jobs++;return {text:'written'};}
    return {text:++reports===1?'':'reviewed'};
  }});
  const execute = () => runner.executePlan({groupId:group.id,messageId:card.id});
  assert.equal((await execute()).ok,false);
  assert.equal(store.listMessages(group.id)[0].plan.status,'partial');
  assert.equal(store.listMessages(group.id).at(-1).kind,'error');
  assert.equal((await execute()).ok,true);
  assert.equal(store.listMessages(group.id).at(-1).text,'reviewed');
  assert.equal(jobs,1);
});

test('declared code output must be a regular file in the workspace before delivery', {skip:process.platform!=='darwin' && 'requires the macOS sandbox runner'}, async t => {
  const dir = makeTempDir(t), cwd = path.join(dir, 'project'), store = createGroupChatStore(dir);
  fs.mkdirSync(cwd); fs.mkdirSync(path.join(cwd,'src')); fileCheck(cwd,'src/hello.txt');
  fs.writeFileSync(path.join(dir,'outside.txt'),'fixture');
  fs.symlinkSync(path.join(dir,'outside.txt'),path.join(cwd,'linked'));
  fs.symlinkSync(path.join(dir,'absent.txt'),path.join(cwd,'dangling'));
  fs.symlinkSync(dir,path.join(cwd,'outside-dir'));
  const group = store.createGroup({cwd,members:[
    {id:'builder',engineType:'agent',engineId:'build',canWrite:true},
    {id:'auditor',engineType:'agent',engineId:'audit',canWrite:false},
  ]});
  for (const outputPath of ['src/hello.txt','missing.txt','../outside.txt',path.join(cwd,'absolute.txt'),'linked','dangling','outside-dir/outside.txt','created-link','src']) {
    const card=store.appendMessage(group.id,{role:'leader',plan:{status:'proposed',tasks:[
      {id:'build',kind:'code',title:'build',prompt:'build',memberId:'builder',outputPath,status:'pending'},
    ]}});
    const calls=[];
    const runner=createGroupChatOrchestrator({store,loadHelpers:()=>({}),runAgentTask:async ({agent,prompt})=>{
      if (prompt.includes('最终验收总结')) {calls.push('summary');return {text:'交付成功'};}
      if (prompt.includes('【任务标题】运行交付验证')) {calls.push('verify');return {text:'本地测试通过\nVERIFY_PASS'};}
      if (prompt.includes('【任务标题】审核交付结果')) {calls.push('review');assert.equal(agent,'audit');return {text:'文件已核对\nREVIEW_PASS'};}
      calls.push('code');
      if(outputPath==='src/hello.txt')fs.writeFileSync(path.join(cwd,outputPath),'hello');
      if(outputPath==='created-link')fs.symlinkSync(path.join(dir,'outside.txt'),path.join(cwd,outputPath));
      return {text:'我已经写好了'};
    }});
    const result=await runner.executePlan({groupId:group.id,messageId:card.id});
    const messages=store.listMessages(group.id);
    const plan=messages.find(m=>m.id===card.id).plan;
    if(outputPath==='src/hello.txt'){
      assert.equal(result.ok,true);
      assert.deepEqual(calls,['code','verify','review','summary']);
      assert.deepEqual(plan.tasks.map(task=>task.kind),['code','verify','review']);
      assert.deepEqual(plan.tasks[0].artifacts,[{type:'file',path:fs.realpathSync(path.join(cwd,outputPath)),relPath:outputPath}]);
      assert.deepEqual(messages.find(m=>m.kind==='execution').artifacts,plan.tasks[0].artifacts);
    }else{
      assert.equal(result.ok,false,outputPath);
      assert.equal(plan.status,'partial');
      assert.equal(plan.tasks[0].status,'error');
      assert.deepEqual(calls,['missing.txt','created-link'].includes(outputPath)?['code']:[]);
      assert.doesNotMatch(messages.at(-1).text,/交付成功/);
    }
  }
});

test('pending legacy code plan replaces stale and text-only check assignees, and rechecks missing output before retry', {skip:process.platform!=='darwin' && 'requires the macOS sandbox runner'}, async t => {
  const dataDir=makeTempDir(t), cwd=path.join(dataDir,'workspace'), store=createGroupChatStore(dataDir);
  fs.mkdirSync(cwd); fileCheck(cwd,'deliver.txt');
  const group=store.createGroup({cwd,members:[
    {id:'dev',engineType:'agent',engineId:'dev',canWrite:true},
    {id:'qa',engineType:'agent',engineId:'qa',canWrite:false},
    {id:'writer',engineType:'model',engineId:'fixture/writer'},
  ]});
  const card=store.appendMessage(group.id,{role:'leader',plan:{status:'partial',tasks:[
    {id:'code',kind:'code',memberId:'dev',status:'done',title:'code',prompt:'code',outputPath:'deliver.txt'},
    {id:'verify',kind:'verify',memberId:'writer',status:'pending',title:'verify',prompt:'verify'},
    {id:'review',kind:'review',memberId:'removed',status:'pending',title:'review',prompt:'review'},
  ]}});
  const calls=[];let dropOnReview=true;
  const runner=createGroupChatOrchestrator({store,loadHelpers:()=>({}),runAgentTask:async({agent,prompt})=>{
    if(prompt.includes('最终验收总结')){calls.push('summary');return {text:'已交付'};}
    const kind=/【任务标题】(\w+)/.exec(prompt)[1];calls.push(kind);
    if(kind==='code'){fs.writeFileSync(path.join(cwd,'deliver.txt'),'ok');return {text:'written'};}
    if(kind==='verify'){assert.equal(agent,'dev');return {text:'one test passed\nVERIFY_PASS'};}
    assert.equal(agent,'qa');if(dropOnReview)fs.unlinkSync(path.join(cwd,'deliver.txt'));
    return {text:'review complete\nREVIEW_PASS'};
  }});
  const execute=()=>runner.executePlan({groupId:group.id,messageId:card.id});
  const plan=()=>store.listMessages(group.id).find(m=>m.id===card.id).plan;
  assert.equal((await execute()).ok,false);assert.deepEqual(calls,[]);
  assert.deepEqual(plan().tasks.map(t=>t.memberId),['dev','dev','qa']);
  assert.equal((await execute()).ok,false);assert.deepEqual(calls,['code','verify','review']);
  assert.deepEqual(plan().tasks.map(t=>t.status),['error','pending','pending']);
  store.updateMessage(group.id,card.id,m=>{
    for (const t of m.plan.tasks.slice(1)) t.status='done';
    return m;
  });
  dropOnReview=false;
  assert.equal((await execute()).ok,true);assert.deepEqual(calls.slice(3),['code','verify','review','summary']);
});
