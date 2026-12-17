'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const tempRoot = (process.env.CD_TEST_TMP || require('node:os').tmpdir());

if (!process.versions.electron) {
  const test = require('node:test');
  fs.mkdirSync(tempRoot, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(tempRoot, 'renderer-security-'));
  const env = { ...process.env, CD_DATA_DIR: scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'), TMPDIR: scratch, XDG_CACHE_HOME: scratch };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require('electron'), [__filename], { env, encoding: 'utf8', timeout: 60000 });
  const line = result.stdout?.split('\n').find((s) => s.startsWith('RENDERER_SECURITY_RESULTS='));
  test('renderer security harness completes in an isolated offline browser', () => {
    assert.equal(result.error, undefined, result.stderr + '\n' + result.stdout);
    assert.equal(result.status, 0, result.stderr + '\n' + result.stdout);
    assert.ok(line, result.stdout);
  });
  for (const item of line ? JSON.parse(line.slice('RENDERER_SECURITY_RESULTS='.length)) : []) {
    test(item.name, () => { if (item.error) assert.fail(item.error); });
  }
} else {
  const { app, BrowserWindow, session } = require('electron');
  const scratch = process.env.CD_DATA_DIR;
  if (!scratch?.startsWith(tempRoot + path.sep)) throw new Error('Use the isolated repair directory');
  app.setPath('userData', scratch);
  app.setPath('sessionData', scratch);
  app.setPath('crashDumps', path.join(scratch, 'crashes'));
  let stage = 'ready';
  setTimeout(() => { console.error('Renderer harness timed out at ' + stage); app.exit(1); }, 45000).unref();
  app.whenReady().then(async () => {
    stage = 'window';
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(file|data|blob):/.test(details.url) }));
    const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false, nodeIntegration: true, contextIsolation: false, sandbox: false } });
    try {
      stage = 'load';
      await win.loadURL('data:text/html;charset=utf-8,<html><body></body></html>');
      stage = 'checks';
      const results = await win.webContents.executeJavaScript(`(${runChecks})(${JSON.stringify(root)}, ${JSON.stringify(scratch)})`);
      stage = 'mobile CSP';
      const mobile = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
      try {
        await mobile.loadURL(require('node:url').pathToFileURL(path.join(root, 'remote/web/index.html')).href + '?demo=1');
        const outcome = await mobile.webContents.executeJavaScript(`(() => {
          const script = document.createElement('script'); script.textContent = 'window.__inlineScriptRan = true'; document.body.append(script);
          const button = document.createElement('button'); button.setAttribute('onclick', 'window.__inlineEventRan = true'); document.body.append(button); button.click();
          let evalBlocked = false; try { window.eval('window.__evalRan = true'); } catch { evalBlocked = true; }
          return { scriptsLoaded: !!window.Icons && !document.querySelector('#shell').hidden && document.querySelector('#thread').children.length > 0,
            inlineScriptRan: !!window.__inlineScriptRan, inlineEventRan: !!window.__inlineEventRan, evalBlocked };
        })()`);
        assert.deepEqual(outcome, { scriptsLoaded: true, inlineScriptRan: false, inlineEventRan: false, evalBlocked: true });
        results.push({ name: 'A20 real mobile page loads self scripts and blocks injected inline scripts, handlers, and eval', error: null });
      } catch (error) {
        results.push({ name: 'A20 real mobile page loads self scripts and blocks injected inline scripts, handlers, and eval', error: error.stack || String(error) });
      } finally { mobile.destroy(); }
      console.log('RENDERER_SECURITY_RESULTS=' + JSON.stringify(results));
      app.exit(0);
    } catch (error) { console.error(error); app.exit(1); }
  });
}

async function runChecks(root, scratch) {
  const fs = require('node:fs');
  const path = require('node:path');
  const assert = require('node:assert/strict');
  const { spawnSync } = require('node:child_process');
  const html = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '')
    .replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi, '')
    .replace('<head>', '<head><base href="' + require('node:url').pathToFileURL(path.join(root, 'src/renderer/index.html')).href + '">');
  const source = fs.readFileSync(path.join(root, 'src/renderer/app.js'), 'utf8');
  const marker = source.slice(source.lastIndexOf('  init().catch('));
  assert.ok(source.includes(marker));
  // Expose private functions in this disposable browser only; never start app init or a CLI.
  const instrumented = source.replace(marker, `
    window.testUI = { state,activate,setConfig,addAttachments,compactConversation, renderMarkdown, highlightMentions, resumeCommand, sendMessage, onRemoteCmd, openSession, openSettings, openSchedules, newConversation, activeConv, h, openMenu, deleteSession, thinkingBlock, ensureAI, endRun, agentModelPicker, refreshSessions, openSetup, openCollab, init };
  })();`);
  const scripts = ['src/renderer/icons.js', 'src/renderer/logos.js', 'src/renderer/provider-usable.js','src/renderer/model-effort.js', 'node_modules/marked/lib/marked.umd.js', 'node_modules/dompurify/dist/purify.min.js', 'node_modules/@highlightjs/cdn-assets/highlight.min.js'].map((file) => fs.readFileSync(path.join(root, file), 'utf8'));
  const results = [];
  const deferred = () => {
    let resolve, reject;
    const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
    return { promise, resolve, reject };
  };
  const history = (text) => [{ type: 'user', history: true, message: { role: 'user', content: [{ type: 'text', text }] } }];
  async function check(name, run) {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const w = frame.contentWindow;
    w.document.open(); w.document.write(html); w.document.close();
    Object.defineProperty(w.crypto, 'randomUUID', { value: require('node:crypto').randomUUID });
    const sent = [], outbound = [], saved = [], handlers = {};
    const config = { currentWorkspace: scratch, workspaces: [scratch], permissionMode: 'bypassPermissions', model: 'sonnet', effort: '', theme: 'system', remoteSafeMode: false };
    const api = {
      appActionInvalidate: () => true,
      validateRemoteEpoch: async () => true, // Existing tests model a command already stamped by main.
      send: async (message) => { sent.push(message); return true; },
      remoteOut: (message) => outbound.push(message),
      setConfig: async (patch,epoch,proof,expected,scope) => scope
        ? w.ModelEffort.update(scope.preferences, patch,w.ModelEffort.supported(null,patch.model??scope.preferences.model))
        : Object.assign(config, patch),
      remoteStatus: async () => ({ state: 'off' }),
      listSessions: async () => [],
      listTasks: async () => [],
      getHelpers: async () => ({}),
      getProviderPresets: async () => [],
      listSchedules: async () => [],
      saveSchedules: async (list) => { saved.push(JSON.parse(JSON.stringify(list))); return list; },
      describeFiles: async (paths) => paths.map((p) => ({ path: p, name: 'unsafe', size: 1 })),
      describeRemoteFiles: async (paths) => paths.map((p) => ({ path: p, name: 'safe.txt', size: 1 })),
    };
    w.api = new Proxy(api, { get(target, key) {
      if (key in target) return target[key];
      if (String(key).startsWith('on')) return (fn) => { handlers[key] = fn; return () => {}; };
      throw new Error('Unexpected API access: ' + String(key));
    } });
    w.Panel = { enhance() {}, conversationChanged() {}, finishTurn() {}, getChanges: () => [] };
    for (const script of scripts) w.eval(script);
    w.eval(instrumented);
    Object.assign(w.testUI.state, { config, info: { home: scratch, appVersion: 'test', version: 'test', devMode: true }, helpers: {} });
    try { await run({ w, ui: w.testUI, api, sent, outbound, saved, handlers, config }); results.push({ name, error: null }); }
    catch (error) { results.push({ name, error: error.stack || String(error) }); }
    finally { frame.remove(); }
  }

  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  await check('composer settings, history, attachments and actual send options stay with the owning conversation',async({w,ui,config,sent,outbound})=>{
    const input=w.document.querySelector('#input');
    const a=ui.newConversation();
    await ui.setConfig({model:'opus'});await ui.setConfig({effort:'high'});await ui.setConfig({permissionMode:'plan'});
    const b=ui.newConversation();
    assert.notEqual(a.key,b.key);
    assert.equal(config.model,'sonnet');assert.equal(config.effort,'');assert.equal(config.permissionMode,'bypassPermissions');
    assert.equal(b.preferences.model,'sonnet');assert.equal(b.preferences.permissionMode,'bypassPermissions');
    ui.activate(a.key);
    input.value='draft a'; ui.addAttachments([{name:'test.txt',path:'/test.txt'}]);
    ui.activate(b.key);
    assert.equal(input.value,'');assert.equal(ui.state.attachments.length,0);
    input.value='draft b';
    await ui.onRemoteCmd({t:'setopt',convKey:a.key,model:'haiku',reqId:'edit'});
    assert.equal(outbound.at(-1).ok,true);
    assert.equal(a.preferences.model,'haiku');assert.equal(b.preferences.model,'sonnet');
    await ui.onRemoteCmd({t:'setopt',convKey:'gone',model:'opus',reqId:'other'});
    assert.equal(outbound.at(-1).ok,false);
    assert.equal(ui.activeConv(),b);assert.equal(input.value,'draft b');
    ui.activate(a.key);await ui.setConfig({model:'opus'});
    assert.equal(input.value,'draft a');assert.equal(ui.state.attachments.length,1);
    await ui.sendMessage();
    const {model,effort,permissionMode}=sent.at(-1).opts;
    assert.deepEqual([model,effort,permissionMode],['opus','high','plan']);
    ui.activate(b.key);assert.equal(input.value,'draft b');assert.equal(ui.state.history.length,0);
    await ui.sendMessage();
    assert.equal(sent.at(-1).opts.model,'sonnet');assert.equal(sent.at(-1).opts.effort,'');
    assert.equal(sent.at(-1).opts.permissionMode,'bypassPermissions');
    assert.equal(sent.at(-1).opts.uploadPaths.length,0);
  });
  await check('a phone send targets the original conversation without moving the desktop selection or taking its images',async({w,ui,sent,outbound})=>{
    const input=w.document.querySelector('#input'),a=ui.newConversation();
    await ui.setConfig({model:'opus'});input.value='A';
    const b=ui.newConversation();input.value='B';ui.addAttachments([{path:'/local-only',name:'local.png'}]);
    await ui.onRemoteCmd({t:'send',convKey:a.key,reqId:'remote-send',text:'来自手机'});
    assert.equal(outbound.at(-1).ok,true);assert.equal(sent[0].opts.model,'opus');assert.equal(sent[0].convKey,a.key);
    assert.equal(sent[0].opts.uploadPaths.length,0);assert.equal(ui.activeConv(),b);
    assert.equal(input.value,'B');assert.equal(ui.state.attachments.length,1);
    b.started=true;b.context=200;
    await ui.compactConversation();
    assert.equal(sent[1].convKey,b.key);assert.match(sent[1].content[0].text,/^\/compact/);
    assert.equal(sent[1].opts.uploadPaths.length,0);assert.equal(input.value,'B');assert.equal(ui.state.attachments.length,1);
    ui.activate(a.key);assert.equal(input.value,'A');
  });
  await check('D3 remote new and send use the selected workspace without changing desktop preference',async({ui,config,sent,outbound})=>{
    await ui.onRemoteCmd({t:'new',reqId:'new-b',cwd:'/workspace-b'});
    assert.equal(ui.activeConv().cwd,'/workspace-b');assert.notEqual(config.currentWorkspace,'/workspace-b');
    await ui.onRemoteCmd({t:'send',reqId:'send-b',cwd:'/workspace-b',text:'检查',opId:'message-operation'});
    assert.equal(sent.at(-1).opts.cwd,'/workspace-b');assert.equal(sent.at(-1).uuid,'message-operation');assert.equal(outbound.at(-1).ok,true);
    await ui.onRemoteCmd({t:'send',reqId:'send-b2',convKey:ui.activeConv().key,cwd:'/workspace-b',text:'继续',opId:'next-operation'});
    assert.equal(sent.at(-1).uuid,'next-operation');
  });
  await check('D5 remote delete requires phone confirmation and explicit terminal confirmation before side effects',async({ui,api,w,outbound})=>{
    const c=ui.newConversation();c.sessionId='deletion';c.started=true;const effects=[];
    api.close=async()=>effects.push('close');api.deleteSession=async()=>effects.push('trash');
    w.Panel.canDelete=()=>false;w.Panel.closeConversation=async()=>{effects.push('terminal');return true;};
    const m={t:'session_action',action:'delete',reqId:'delete',sessionId:'deletion',cwd:c.cwd};
    await ui.onRemoteCmd(m);assert.equal(outbound.at(-1).ok,false);assert.deepEqual(effects,[]);
    await ui.onRemoteCmd({...m,confirmed:true});assert.equal(outbound.at(-1).needsTerminalConfirmation,true);assert.deepEqual(effects,[]);
    await ui.onRemoteCmd({...m,confirmed:true,stopTerminals:true});assert.deepEqual(effects,['terminal','trash']);assert.equal(outbound.at(-1).deleted,true);
  });

  for (const failure of [false, {error: '输入管道已关闭'}]) await check('B9 phone rejects resolved send failure ' + JSON.stringify(failure), async ({ui, api, outbound}) => {
    api.send = async () => failure;
    await ui.onRemoteCmd({t: 'send', reqId: 'failure', text: '发送'});
    assert.equal(outbound.at(-1).ok, false);
  });
  await check('B9 phone awaits application command failures', async ({ui, api, outbound}) => {
    api.setConfig = async () => { throw new Error('主题保存失败'); };
    await ui.onRemoteCmd({t: 'send', reqId: 'command', text: '/theme'});
    assert.equal(outbound.at(-1).ok, false);
    assert.match(outbound.at(-1).error, /主题保存失败/);
  });
  await check('B10 phone interrupt awaits IPC and rejects unknown or failed tasks', async ({ui, api, outbound}) => {
    const c = ui.newConversation(); c.running = true;
    const result = deferred(); api.interrupt = () => result.promise;
    const stopping = ui.onRemoteCmd({t: 'interrupt', convKey: c.key, reqId: 'stop'});
    assert.equal(outbound.some(x => x.t === 'ack'), false);
    result.reject(new Error('输入管道关闭')); await stopping;
    assert.equal(outbound.at(-1).ok, false);
    await ui.onRemoteCmd({t: 'interrupt', convKey: 'missing', reqId: 'unknown'});
    assert.equal(outbound.at(-1).ok, false);
  });
  await check('B10 permission remains retryable until actual IPC acceptance', async ({ui, api, handlers, outbound}) => {
    const c = ui.newConversation(); c.permissionMode = 'default';
    handlers.onEvent({convKey: c.key, msg: {type: 'control_request', request_id: 'p1', request: {subtype: 'can_use_tool', tool_name: 'Bash', input: {command: 'fixture'}}}});
    const result = deferred(); api.permission = () => result.promise;
    const allowing = ui.onRemoteCmd({t: 'permission', convKey: c.key, requestId: 'p1', allow: true, reqId: 'allow'});
    assert.equal(outbound.some(x => x.t === 'ack'), false);
    assert.equal(c.perms.get('p1').settled, false);
    result.reject(new Error('权限回应未写入')); await allowing;
    assert.equal(outbound.at(-1).ok, false);
    assert.equal(c.perms.has('p1'), true);
    api.permission = async () => true;
    await ui.onRemoteCmd({t: 'permission', convKey: c.key, requestId: 'p1', allow: false, reqId: 'retry'});
    assert.equal(outbound.at(-1).ok, true); assert.equal(c.perms.has('p1'), false);
  });
  await check('stage3 phone answers reach the same CLI updatedInput and cannot alter other tool fields', async ({ui,api,handlers,outbound}) => {
    const c=ui.newConversation(),calls=[]; c.permissionMode='default'; api.permission=async value=>{calls.push(value);return true;};
    const input={questions:[{question:'主题？',options:[{label:'浅色'},{label:'深色'}]}]};
    const open=id=>handlers.onEvent({convKey:c.key,msg:{type:'control_request',request_id:id,request:{subtype:'can_use_tool',tool_name:'AskUserQuestion',input}}});
    open('question');
    await ui.onRemoteCmd({t:'permission',convKey:c.key,requestId:'question',allow:true,answers:{'主题？':'深色'},updatedInput:{command:'injected'},_remoteEpoch:'fixture-epoch'});
    assert.equal(outbound.at(-1).ok,true); assert.deepEqual(JSON.parse(JSON.stringify(calls[0].response)),{behavior:'allow',updatedInput:{...input,answers:{'主题？':'深色'}}});
    assert.equal(calls[0].remoteEpoch,'fixture-epoch'); assert.equal(c.perms.has('question'),false);
    for(const answers of [undefined,[],{'未知问题':'a'},{'主题？':3}]){
      open('invalid'); const n=calls.length;
      await ui.onRemoteCmd({t:'permission',convKey:c.key,requestId:'invalid',allow:true,answers});
      assert.equal(outbound.at(-1).ok,false); assert.equal(calls.length,n); assert.equal(c.perms.has('invalid'),true);
      c.perms.delete('invalid');
    }
    open('skip'); await ui.onRemoteCmd({t:'permission',convKey:c.key,requestId:'skip',allow:false});
    assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1).response)),{behavior:'deny',message:'用户跳过了这个问题'});
  });
  await check('stage3 phone plan approval shares desktop execution mode and denial wording', async ({ui,api,handlers,config,outbound}) => {
    const c=ui.newConversation(),calls=[]; c.permissionMode='default'; api.permission=async value=>{calls.push(value);return true;};
    const open=id=>handlers.onEvent({convKey:c.key,msg:{type:'control_request',request_id:id,request:{subtype:'can_use_tool',tool_name:'ExitPlanMode',input:{plan:'执行计划'}}}});
    open('plan-deny'); await ui.onRemoteCmd({t:'permission',convKey:c.key,requestId:'plan-deny',allow:false});
    assert.equal(calls.at(-1).response.message,'用户希望继续完善计划，暂不执行'); assert.equal(config.permissionMode,'bypassPermissions');
    open('plan'); await ui.onRemoteCmd({t:'permission',convKey:c.key,requestId:'plan',allow:true,_remoteEpoch:'fixture-epoch'});
    assert.equal(outbound.at(-1).ok,true); assert.equal(calls.at(-1).response.updatedInput.plan,'执行计划'); assert.equal(c.preferences.permissionMode,'acceptEdits'); assert.equal(config.permissionMode,'bypassPermissions');
  });
  for (const event of ['app_interrupted', 'app_exit', 'app_error', 'result']) await check('B22 thinking timers stop after ' + event, ({w, ui, handlers}) => {
    const timers = new Set(); let next = 0;
    w.setInterval = () => { timers.add(++next); return next; }; w.clearInterval = id => timers.delete(id);
    const c = ui.newConversation(); c.running = true; ui.ensureAI(c);
    const block = ui.thinkingBlock(c, true); block.text = '保留思考内容';
    assert.equal(timers.size, 1);
    handlers.onEvent({convKey: c.key, msg: {type: event, error: 'fixture', code: 1}});
    assert.equal(timers.size, 0); assert.equal(block.live, false); assert.match(block.body.textContent, /保留/);
  });
  await check('B22 deleting a conversation stops thinking and status timers', async ({w, ui, api}) => {
    const timers = new Set(); let next = 0;
    w.setInterval = () => { timers.add(++next); return next; }; w.clearInterval = id => timers.delete(id);
    const c = ui.newConversation(); c.sessionId = 'delete-fixture'; ui.ensureAI(c); ui.thinkingBlock(c, true);
    api.close = async () => true; api.deleteSession = async () => true;
    const deleting = ui.deleteSession(c.sessionId, c);
    [...w.document.querySelectorAll('.modal-body button')].find(b => b.textContent === '删除').click();
    await deleting; assert.equal(timers.size, 0); assert.equal(ui.state.convs.has(c.key), false);
  });
  for (const route of ['button', 'escape', 'outside']) await check('B23 settings unsubscribes immediately on ' + route, async ({w, ui, api}) => {
    let subscriptions = 0; const initial = deferred();
    api.onRemoteStatus = () => { subscriptions++; return () => subscriptions--; }; api.remoteStatus = () => initial.promise;
    await ui.openSettings(); assert.equal(subscriptions, 1);
    if (route === 'button') w.document.querySelector('.modal-head button').click();
    if (route === 'escape') w.document.dispatchEvent(new w.KeyboardEvent('keydown', {key: 'Escape'}));
    if (route === 'outside') w.document.querySelector('.modal-mask').dispatchEvent(new w.MouseEvent('mousedown', {bubbles: true}));
    assert.equal(subscriptions, 0); initial.resolve({state: 'online'}); await tick(); assert.equal(subscriptions, 0);
  });
  await check('B25 model discovery rejection is visible and does not poison the next picker', async ({w, ui, api}) => {
    w.addEventListener('unhandledrejection', e => e.preventDefault());
    let calls = 0; api.agentModels = async () => { if (++calls === 1) throw new Error('模型列表暂不可用'); return [{id: 'recovered-model'}]; };
    const hs = {agents: {codex: {}}};
    w.document.body.append(...ui.agentModelPicker('codex', () => hs, async () => {}, false)); await tick();
    assert.match(w.document.querySelector('#toast-root').textContent, /模型列表暂不可用/);
    const [select] = ui.agentModelPicker('codex', () => hs, async () => {}, false); w.document.body.append(select); await tick();
    assert.equal(calls, 2); assert.ok([...select.options].some(x => x.value === 'recovered-model'));
  });
  for (const kind of ['open', 'send']) await check('B26 unknown conversation key cannot become a resume id for ' + kind, async ({ui, api, outbound, sent}) => {
    let reads = 0; api.loadRemoteSession = async () => { reads++; return []; };
    for (const convKey of ['new-missing', 'arbitrary-unknown-id']) {
      await ui.onRemoteCmd({t: kind, convKey, text: '继续', reqId: convKey});
      assert.equal(outbound.at(-1).ok, false);
    }
    assert.equal(reads, 0); assert.equal(sent.length, 0);
  });
  await check('B26 known historical keys still recover through the remote-only API', async ({ui, api, outbound, sent}) => {
    ui.state.sessions = [{id: 'known-session', title: '已有历史', cwd: scratch}];
    const reads = []; api.loadRemoteSession = async (cwd, sid) => { reads.push([cwd, sid]); return []; };
    await ui.onRemoteCmd({t: 'send', convKey: 'known-session', text: '继续', reqId: 'known'});
    assert.equal(outbound.at(-1).ok, true); assert.deepEqual(reads, [[scratch, 'known-session']]); assert.equal(sent[0].opts.resumeId, 'known-session');
  });
  await check('B31 generated controls and menu actions report async failure visibly', async ({w, ui}) => {
    w.addEventListener('unhandledrejection', e => e.preventDefault());
    const button = ui.h('button', {onclick: async () => { throw new Error('按钮操作失败'); }}); w.document.body.append(button); button.click(); await tick();
    assert.match(w.document.querySelector('#toast-root').textContent, /按钮操作失败/);
    ui.openMenu(button, [{label: '测试操作', onClick: async () => { throw new Error('菜单操作失败'); }}]);
    w.document.querySelector('.menu-item').click(); await tick();
    assert.match(w.document.querySelector('#toast-root').textContent, /菜单操作失败/);
    const open = ui.h('button', {onclick: async () => ({error: '没有可打开文件的应用'})}); w.document.body.append(open); open.click(); await tick();
    assert.match(w.document.querySelector('#toast-root').textContent, /没有可打开文件的应用/);
  });
  await check('B31 failed history list refresh preserves existing sessions and reports failure', async ({ui, api, w}) => {
    ui.state.sessions = [{id: 'existing', title: '已有对话', mtime: 1}];
    api.listSessions = async () => { throw new Error('读取历史失败'); };
    await ui.refreshSessions(); assert.equal(ui.state.sessions[0]?.id, 'existing');
    assert.match(w.document.querySelector('#toast-root').textContent, /读取历史失败/);
  });

  await check('B10 malformed permission boolean is rejected without approving', async ({ui, api, handlers, outbound}) => {
    const c = ui.newConversation(); c.permissionMode = 'default'; let approvals = 0;
    api.permission = async () => { approvals++; return true; };
    handlers.onEvent({convKey: c.key, msg: {type: 'control_request', request_id: 'boolean', request: {subtype: 'can_use_tool', tool_name: 'Bash', input: {command: 'fixture'}}}});
    await ui.onRemoteCmd({t: 'permission', convKey: c.key, requestId: 'boolean', allow: 'false', reqId: 'bad-boolean'});
    assert.equal(outbound.at(-1).ok, false); assert.equal(approvals, 0); assert.equal(c.perms.has('boolean'), true);
  });
  await check('B31 newly saved provider model discovery rejection is shown without unhandled errors', async ({w, ui, api}) => {
    const unhandled = []; w.addEventListener('unhandledrejection', event => { unhandled.push(event.reason); event.preventDefault(); });
    api.getHelpers = async () => ({agents: {}, providers: []}); api.detectAgents = async () => ({});
    api.saveHelpers = async value => value;
    api.listModels = async () => { throw new Error('模型发现失败，请重试'); };
    await ui.openCollab();
    [...w.document.querySelectorAll('.modal-body button')].find(button => button.textContent.includes('添加服务')).click();
    const form = [...w.document.querySelectorAll('.modal-body')].at(-1);
    const field = label => [...form.querySelectorAll('label.field')].find(el => el.querySelector('span')?.textContent === label).querySelector('input');
    field('名称').value = '测试服务'; field('Base URL').value = 'https://fixture.invalid/v1'; field('API Key').value = 'fixture-key';
    [...form.querySelectorAll('button')].find(button => button.textContent === '保存').click();
    await tick(); await tick();
    assert.match(w.document.querySelector('#toast-root').textContent, /模型发现失败/);
    assert.equal(unhandled.length, 0);
  });
  await check('B31 dropping files focuses input and still reports failures without clearing draft', async ({w, ui, api}) => {
    const input = w.document.querySelector('#input'); input.value = '保留拖放前草稿';
    let focused = 0; input.focus = () => { focused++; };
    api.pathForFile = file => file.path;
    const drop = () => {
      const event = new w.Event('drop', {cancelable: true});
      Object.defineProperty(event, 'dataTransfer', {value: {files: [{path: scratch + '/drop.txt'}]}});
      w.dispatchEvent(event);
    };
    drop(); await tick();
    assert.equal(focused, 1); assert.equal(ui.state.attachments.length, 1);
    api.describeFiles = async () => { throw new Error('拖入文件读取失败'); };
    drop(); await tick();
    assert.equal(focused, 2); assert.equal(input.value, '保留拖放前草稿');
    assert.match(w.document.querySelector('#toast-root').textContent, /拖入文件读取失败/);
  });
  await check('B31 pasted image storage rejection preserves draft and shows a visible error', async ({w, ui, api}) => {
    w.FileReader = class { readAsDataURL() { this.result = 'data:image/png;base64,AAAA'; this.onload(); } };
    api.pathForFile = () => ''; api.saveTempImage = async () => { throw new Error('图片空间已满'); };
    const input = w.document.querySelector('#input'); input.value = '保留的草稿';
    const event = new w.Event('paste', {cancelable: true});
    Object.defineProperty(event, 'clipboardData', {value: {items: [{kind: 'file', getAsFile: () => ({type: 'image/png', size: 3})}]}});
    input.dispatchEvent(event); await tick();
    assert.equal(input.value, '保留的草稿'); assert.equal(ui.state.attachments.length, 0);
    assert.match(w.document.querySelector('#toast-root').textContent, /图片空间已满/);
  });
  await check('B31 failed setup installation releases listener and busy state for retry', async ({w, ui, api}) => {
    let listeners = 0; api.onSetupLog = () => { listeners++; return () => listeners--; };
    api.setupCheck = async () => ({claude: {name: 'Claude', installed: false, desc: 'fixture'}});
    api.getHelpers = async () => ({agents: {}}); api.setupInstall = async () => { throw new Error('安装暂不可用'); };
    await ui.openSetup();
    [...w.document.querySelectorAll('.modal-body button')].find(b => b.textContent === '安装').click(); await tick();
    assert.equal(listeners, 0);
    assert.equal([...w.document.querySelectorAll('.modal-body button')].find(b => b.textContent === '安装').disabled, false);
    assert.match(w.document.querySelector('.modal-body').textContent, /安装没有完成/);
  });
  await check('B31 failed settings switch keeps its saved state and is retryable', async ({w, ui, api, config}) => {
    api.setConfig = async () => { throw new Error('设置保存失败'); };
    await ui.openSettings();
    const row = [...w.document.querySelectorAll('.set-row')].find(el => el.textContent.includes('手机发起的任务不自动放行命令和文件修改'));
    const control = row.querySelector('.switch'); control.click(); await tick();
    assert.equal(control.classList.contains('on'), false); assert.equal(control.disabled, false);
    assert.equal(config.remoteSafeMode, false); assert.match(w.document.querySelector('#toast-root').textContent, /设置保存失败/);
  });
  await check('B31 schedule start failure never shows a success notice', async ({w, ui, api}) => {
    api.listSchedules = async () => [{id: 'fixture', name: '例行检查', prompt: '测试', repeat: 'daily', time: '09:00', cwd: scratch}];
    api.runSchedule = async () => { throw new Error('任务启动失败'); };
    await ui.openSchedules(); [...w.document.querySelectorAll('.modal-body button')].find(b => b.textContent === '立即运行').click(); await tick();
    const text = w.document.querySelector('#toast-root').textContent;
    assert.match(text, /任务启动失败/); assert.doesNotMatch(text, /已开始运行/);
  });

  await check('F4 interrupted once schedule stays enabled and offers manual retry without auto-running', async ({w, ui, api}) => {
    let runs=0;api.listSchedules=async()=>[{id:'interrupted',name:'被打断的任务',prompt:'测试',repeat:'once',date:'2026-10-28',time:'09:00',cwd:scratch,enabled:true,lastRun:1,lastStatus:'interrupted'}];api.runSchedule=async()=>{runs++;return {ok:true};};
    await ui.openSchedules();const body=w.document.querySelector('.modal-body');assert.match(body.textContent,/上次被打断，可以手动再运行/);assert.match(body.textContent,/不会自动重跑/);assert.equal(body.querySelector('.switch').classList.contains('on'),true);assert.equal(runs,0);
    [...body.querySelectorAll('button')].find(b=>b.textContent==='立即运行').click();await tick();assert.equal(runs,1);
  });
  await check('A11 markdown cannot create controls, CSS, or SVG navigation', ({ w, ui }) => {
    const el = w.document.createElement('div');
    ui.renderMarkdown(el, '<style>body{display:none}</style><form><input><button>伪造</button><textarea>x</textarea><select><option>x</option></select></form><p id="forged" style="position:fixed" data-action="attack">正文</p><svg><a xlink:href="/bad.html"><text>打开</text></a></svg>');
    assert.equal(el.querySelector('style, form, input, button, textarea, select, svg'), null);
    assert.equal(el.querySelector('[id="forged"], [style], [data-action]'), null);
    assert.ok(el.textContent.includes('正文'));
  });
  await check('A11 markdown blocks remote images and srcset before attaching content', ({ w, ui }) => {
    const el = w.document.createElement('div');
    ui.renderMarkdown(el, '<img src="https://tracker.invalid/pixel" alt="外部"><img src="//tracker.invalid/pixel"><img src="data:image/png;base64,AA==" srcset="https://tracker.invalid/2x 2x"><picture><source srcset="https://tracker.invalid/p"><img src="https://tracker.invalid/fallback"></picture>');
    assert.equal(el.querySelector('[srcset], source'), null);
    assert.ok([...el.querySelectorAll('img')].every((img) => !/^(https?:)?\/\//i.test(img.getAttribute('src') || '')));
  });
  await check('A11 markdown preserves pasted and local generated images', ({ w, ui }) => {
    const el = w.document.createElement('div');
    ui.renderMarkdown(el, '<img src="data:image/png;base64,AA=="><img src="file:///safe/generated.png"><img src="./generated.png">');
    assert.deepEqual([...el.querySelectorAll('img')].map((img) => img.getAttribute('src')), ['data:image/png;base64,AA==', 'file:///safe/generated.png', './generated.png']);
  });
  await check('A12 mention labels remain text even when providers return markup', ({ w, ui, config }) => {
    const token = '<b>模型</b>';
    ui.state.helpers = { enabled: true, providers: [{ apiKey: 'fixture', models: [{ id: token }] }] };
    const el = w.document.createElement('div'); el.innerHTML = ui.highlightMentions('@' + token);
    assert.equal(el.querySelector('b'), null);
    assert.equal(el.querySelector('.mention')?.textContent, '@<b>模型</b>');
  });
  await check('A14 resume shell command preserves substitutions, quotes, and newlines literally', ({ ui }) => {
    const cwd = path.join(scratch, 'literal $(printf expanded) `printf expanded` \' "\n目录');
    fs.mkdirSync(cwd, { recursive: true });
    const sid = 'session-$(printf expanded)-\'quoted';
    const result = spawnSync('/bin/sh', ['-c', 'claude() { printf "%s\\0" "$PWD" "$@"; }; ' + ui.resumeCommand(sid, cwd)], { cwd: scratch, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, cwd + '\0--resume\0' + sid + '\0');
  });
  await check('A2 mobile safety switch defaults off and preserves global permission', async ({ w, ui, config }) => {
    delete config.remoteSafeMode;
    await ui.openSettings();
    const row = [...w.document.querySelectorAll('.set-row')].find((el) => el.textContent.includes('手机发起的任务不自动放行命令和文件修改'));
    assert.ok(row, 'mobile safety setting exists');
    assert.equal(row.querySelector('.switch').classList.contains('on'), false);
    row.querySelector('.switch').click(); await Promise.resolve();
    assert.equal(config.remoteSafeMode, true);
    assert.equal(config.permissionMode, 'bypassPermissions');
  });
  await check('A2 mobile sends use asking permission without changing desktop defaults', async ({ ui, sent, outbound, config }) => {
    config.remoteSafeMode = true;
    await ui.onRemoteCmd({ t: 'send', from: 'phone', reqId: 'r1', text: '继续' });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].opts.permissionMode, 'default');
    assert.equal(sent[0].opts.remote, true);
    assert.equal(ui.activeConv().permissionMode, 'default');
    assert.equal(config.permissionMode, 'bypassPermissions');
    assert.equal(outbound.at(-1).ok, true);
  });
  await check('A2 busy asking-permission conversations retain remote enforcement', async ({ w, ui, sent, outbound, config }) => {
    config.remoteSafeMode = true;
    const c = ui.newConversation(); c.running = true; c.started = true; c.permissionMode = 'default';
    c.turn = w.document.createElement('div'); c.thread.append(c.turn);
    await ui.onRemoteCmd({ t: 'send', from: 'phone', reqId: 'r-busy', convKey: c.key, text: '补充' });
    assert.equal(outbound.at(-1).ok, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].opts.remote, true);
    assert.equal(sent[0].opts.permissionMode, 'default');
  });
  await check('A2 backend permission refusal is reported as a failed phone send', async ({ ui, api, outbound, config }) => {
    config.remoteSafeMode = true;
    api.send = async () => { throw new Error('权限已变化，请等当前任务完成'); };
    await ui.onRemoteCmd({ t: 'send', from: 'phone', reqId: 'r-race', text: '继续' });
    assert.equal(outbound.at(-1).ok, false);
    assert.match(outbound.at(-1).error, /权限已变化/);
  });
  await check('A2 authoritative session permission overrides stale window config before tool approval', ({ w, ui, api, handlers }) => {
    const approvals = [];
    api.permission = (value) => approvals.push(value);
    w.Notification = function () {};
    const c = ui.newConversation(); c.started = true; c.permissionMode = 'bypassPermissions';
    handlers.onEvent({ convKey: c.key, msg: { type: 'app_permission_mode', permissionMode: 'default' } });
    handlers.onEvent({ convKey: c.key, msg: { type: 'control_request', request_id: 'permission-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'echo fixture' } } } });
    assert.equal(approvals.length, 0);
    assert.equal(c.permissionMode, 'default');
    assert.equal(c.perms.has('permission-1'), true);
    [...c.thread.querySelectorAll('.perm-actions button')].find((button) => button.textContent === '允许').click();
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].response.behavior, 'allow');
  });
  await check('A2 mobile safe sends cannot insert into a busy broad-permission task', async ({ w, ui, sent, outbound, config }) => {
    config.remoteSafeMode = true;
    const c = ui.newConversation(); c.running = true; c.permissionMode = 'bypassPermissions';
    c.started = true; c.turn = w.document.createElement('div'); c.thread.append(c.turn);
    w.document.querySelector('#input').value = '电脑草稿';
    await ui.onRemoteCmd({ t: 'send', from: 'phone', reqId: 'r2', convKey: c.key, text: '手机消息' });
    assert.equal(sent.length, 0);
    assert.equal(outbound.at(-1).ok, false);
    assert.match(outbound.at(-1).error, /权限|完成|中断/);
    assert.equal(w.document.querySelector('#input').value, '电脑草稿');
  });
  await check('A2 schedules save explicit permissions and default to following global permissions', async ({ w, ui, saved }) => {
    await ui.openSchedules();
    const add = [...w.document.querySelectorAll('button')].find((el) => el.textContent.trim() === '添加');
    assert.ok(add); add.click();
    const modal = [...w.document.querySelectorAll('.modal')].at(-1);
    const field = [...modal.querySelectorAll('.field')].find((el) => el.textContent.startsWith('权限'));
    assert.ok(field, 'schedule permission field exists');
    const select = field.querySelector('select');
    assert.equal(select.value, '');
    select.value = 'default';
    modal.querySelector('input').value = '测试定时';
    modal.querySelector('textarea').value = '测试任务';
    [...modal.querySelectorAll('button')].find((el) => el.textContent === '保存').click();
    await Promise.resolve(); await Promise.resolve();
    assert.equal(saved.at(-1)[0].permissionMode, 'default');
  });
  await check('A2 schedule-start displays the actual permission mode', ({ ui, handlers }) => {
    handlers.onSchedStart({ convKey: 'sched-test', title: '定时任务', cwd: scratch, prompt: '测试', permissionMode: 'default' });
    assert.equal(ui.state.convs.get('sched-test').permissionMode, 'default');
  });
  await check('A19 rejected uploaded-file paths fail the phone send instead of being ignored', async ({ ui, api, sent, outbound }) => {
    api.describeRemoteFiles = async () => { throw new Error('附件不在允许范围内'); };
    await ui.onRemoteCmd({ t: 'send', from: 'phone', reqId: 'r3', text: '附件', files: ['/etc/private-file'] });
    assert.equal(sent.length, 0);
    assert.equal(outbound.at(-1).ok, false);
    assert.match(outbound.at(-1).error, /允许范围/);
  });
  await check('A19 validated uploaded files are attached through the restricted API', async ({ ui, api, sent, outbound }) => {
    api.describeFiles = async () => { throw new Error('unrestricted file API must not be used'); };
    await ui.onRemoteCmd({ t: 'send', from: 'phone', reqId: 'r4', text: '附件', files: ['/home/test/Downloads/手机上传/2026-10-27/safe.txt'] });
    assert.equal(outbound.at(-1).ok, true);
    assert.ok(sent[0].content.some((block) => block.type === 'text' && block.text.includes('/safe.txt')));
  });
  await check('A1 remote opening an old conversation revalidates its workspace without using unrestricted history IPC', async ({ ui, api, outbound }) => {
    let unrestrictedReads = 0;
    const c = ui.newConversation(); c.sessionId = 'old-session'; c.cwd = '/removed-workspace';
    api.loadSession = async () => { unrestrictedReads++; return []; };
    api.loadRemoteSession = async (cwd, sid) => {
      assert.equal(cwd, '/removed-workspace'); assert.equal(sid, 'old-session');
      throw new Error('工作区不在允许范围内');
    };
    await ui.onRemoteCmd({ t: 'open', from: 'phone', reqId: 'open-old', convKey: c.key });
    assert.equal(unrestrictedReads, 0);
    assert.equal(outbound.at(-1).ok, false);
    assert.match(outbound.at(-1).error, /允许范围/);
    assert.equal(outbound.some((message) => message.t === 'history'), false);
  });
  await check('A1 allowed remote history is returned through the restricted history API', async ({ ui, api, outbound }) => {
    api.loadSession = async () => { throw new Error('unrestricted history must not be read'); };
    api.loadRemoteSession = async () => [{ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '已授权的历史' }] } }];
    await ui.onRemoteCmd({ t: 'open', from: 'phone', reqId: 'open-safe', sessionId: 'safe-session', cwd: scratch });
    assert.equal(outbound.at(-1).t, 'history');
    assert.equal(outbound.at(-1).events[0].message.content[0].text, '已授权的历史');
  });
  await check('A1 remote send restores history using the restricted API', async ({ ui, api, sent, outbound }) => {
    let restrictedReads = 0;
    api.loadSession = async () => { throw new Error('unrestricted history must not be read'); };
    api.loadRemoteSession = async (cwd, sid) => { assert.equal(cwd, scratch); assert.equal(sid, 'restore-safe'); restrictedReads++; return []; };
    await ui.onRemoteCmd({ t: 'send', from: 'phone', reqId: 'send-safe', sessionId: 'restore-safe', cwd: scratch, text: '继续' });
    assert.equal(restrictedReads, 1);
    assert.equal(sent.length, 1);
    assert.equal(outbound.at(-1).ok, true);
  });
  await check('A1 denied history restoration stops a remote send with an explicit error', async ({ ui, api, sent, outbound }) => {
    let unrestrictedReads = 0;
    api.loadSession = async () => { unrestrictedReads++; return []; };
    api.loadRemoteSession = async () => { throw new Error('工作区不在允许范围内'); };
    await ui.onRemoteCmd({ t: 'send', from: 'phone', reqId: 'send-denied', sessionId: 'restore-denied', cwd: '/removed-workspace', text: '继续' });
    assert.equal(unrestrictedReads, 0);
    assert.equal(sent.length, 0);
    assert.equal(outbound.at(-1).ok, false);
    assert.match(outbound.at(-1).error, /允许范围/);
  });
  await check('desktop history opening retains the ordinary local history API', async ({ ui, api }) => {
    let reads = 0;
    api.loadSession = async () => { reads++; return []; };
    api.loadRemoteSession = async () => { throw new Error('local history must not use the phone policy'); };
    await ui.openSession('desktop-history', '', scratch);
    assert.equal(reads, 1);
  });
  await check('B6 loading history disables send and preserves the desktop draft and attachments', async ({ w, ui, api, sent }) => {
    const pending = deferred(); api.loadSession = () => pending.promise;
    const opening = ui.openSession('loading-desktop', '', scratch);
    try {
      const input = w.document.querySelector('#input'); input.value = '未发送的草稿';
      const attachment = { name: 'draft.txt', path: scratch + '/draft.txt' }; ui.state.attachments = [attachment];
      input.dispatchEvent(new w.Event('input'));
      assert.equal(w.document.querySelector('#btn-send').disabled, true);
      await ui.sendMessage();
      assert.equal(sent.length, 0);
      assert.equal(input.value, '未发送的草稿');
      assert.equal(ui.state.attachments[0], attachment);
      assert.match(w.document.querySelector('#toast-root').textContent, /加载/);
    } finally { pending.resolve(history('旧消息')); await opening; }
    assert.equal(w.document.querySelector('#btn-send').disabled, false);
  });
  await check('B6 phone sends cannot enter an already loading desktop conversation', async ({ w, ui, api, sent, outbound }) => {
    const pending = deferred(); api.loadSession = () => pending.promise;
    const opening = ui.openSession('loading-phone', '', scratch);
    try {
      w.document.querySelector('#input').value = '电脑草稿';
      await ui.onRemoteCmd({ t: 'send', from: 'phone', reqId: 'while-loading', sessionId: 'loading-phone', text: '手机消息' });
      assert.equal(sent.length, 0);
      assert.equal(outbound.at(-1).ok, false);
      assert.match(outbound.at(-1).error, /加载/);
      assert.equal(w.document.querySelector('#input').value, '电脑草稿');
    } finally { pending.resolve([]); await opening; }
  });
  await check('B6 switching conversations while history is pending preserves the new conversation and its turn', async ({ w, ui, api }) => {
    const pending = deferred(); api.loadSession = () => pending.promise;
    const opening = ui.openSession('loading-background', '', scratch);
    const background = ui.activeConv();
    const current = ui.newConversation();
    w.document.querySelector('#input').value = '新对话的新消息'; await ui.sendMessage();
    const turn = current.turn;
    pending.resolve(history('后台旧历史')); await opening;
    assert.equal(ui.activeConv(), current);
    assert.equal(current.turn, turn);
    assert.ok(current.thread.textContent.includes('新对话的新消息'));
    assert.ok(background.thread.textContent.includes('后台旧历史'));
    assert.equal(background.thread.classList.contains('hidden'), true);
  });
  await check('B6 a late history snapshot cannot erase live content or reset its turn', async ({ ui, api, handlers }) => {
    const pending = deferred(); api.loadSession = () => pending.promise;
    const opening = ui.openSession('loading-live', '', scratch);
    const c = ui.activeConv();
    handlers.onEvent({ convKey: c.key, msg: { type: 'assistant', message: { id: 'live-answer', content: [{ type: 'text', text: '刚收到的新回复' }] } } });
    const turn = c.turn;
    pending.resolve(history('过时的历史快照')); await opening;
    assert.ok(c.thread.textContent.includes('刚收到的新回复'));
    assert.equal(c.turn, turn);
    assert.equal(c.thread.textContent.includes('过时的历史快照'), false);
    assert.ok([...c.thread.querySelectorAll('button')].some((button) => /重试/.test(button.textContent)));
  });
  await check('B6 removed conversations ignore late loads even when the same session is reopened', async ({ ui, api }) => {
    const old = deferred(), newer = deferred(); let reads = 0;
    api.loadSession = () => ++reads === 1 ? old.promise : newer.promise;
    const first = ui.openSession('same-history', '', scratch); const previous = ui.activeConv();
    previous.thread.remove(); ui.state.convs.delete(previous.key);
    const second = ui.openSession('same-history', '', scratch); const current = ui.activeConv();
    newer.resolve(history('重新打开的历史')); await second;
    old.resolve(history('被删除实例的迟到历史')); await first;
    assert.equal(ui.activeConv(), current);
    assert.ok(current.thread.textContent.includes('重新打开的历史'));
    assert.equal(previous.thread.textContent.includes('被删除实例的迟到历史'), false);
  });
  await check('B6/B31 failed local history shows a retry and recovers without an unhandled rejection or lost draft', async ({ w, ui, api, sent }) => {
    let reads = 0;
    api.loadSession = async () => { if (++reads === 1) throw new Error('fixture history unavailable'); return history('重试成功的历史'); };
    await ui.openSession('retry-local', '', scratch);
    const c = ui.activeConv();
    assert.equal(c.thread.querySelector('.spinner'), null);
    assert.match(c.thread.textContent, /fixture history unavailable/);
    w.document.querySelector('#input').value = '保留草稿';
    await ui.sendMessage();
    assert.equal(sent.length, 0);
    assert.equal(w.document.querySelector('#input').value, '保留草稿');
    const retry = [...c.thread.querySelectorAll('button')].find((button) => /重试/.test(button.textContent));
    assert.ok(retry); retry.click(); await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(reads, 2);
    assert.ok(c.thread.textContent.includes('重试成功的历史'));
    assert.equal(c.thread.textContent.includes('fixture history unavailable'), false);
    await ui.sendMessage();
    assert.equal(sent.length, 1);
    assert.ok(c.thread.textContent.includes('保留草稿'));
  });
  await check('B6 retrying a failed phone restore revalidates history instead of sending through an incomplete conversation', async ({ ui, api, sent, outbound }) => {
    let reads = 0;
    api.loadSession = async () => { throw new Error('unrestricted history must not be read'); };
    api.loadRemoteSession = async () => { if (++reads === 1) throw new Error('remote history unavailable'); return []; };
    await ui.onRemoteCmd({ t: 'send', from: 'phone', reqId: 'retry-first', sessionId: 'retry-remote', cwd: scratch, text: '继续' });
    assert.equal(outbound.at(-1).ok, false);
    await ui.onRemoteCmd({ t: 'send', from: 'phone', reqId: 'retry-second', sessionId: 'retry-remote', cwd: scratch, text: '继续' });
    assert.equal(reads, 2);
    assert.equal(outbound.at(-1).ok, true);
    assert.equal(sent.length, 1);
  });
  await check('B6 a phone send waiting for a closed history cannot fall through into a new conversation', async ({ ui, api, sent, outbound }) => {
    const pending = deferred(), loading = deferred(); api.loadRemoteSession = () => { loading.resolve(); return pending.promise; };
    const sending = ui.onRemoteCmd({ t: 'send', from: 'phone', reqId: 'closed-history', sessionId: 'closed-remote', cwd: scratch, text: '原会话任务' });
    await loading.promise;
    const removed = ui.activeConv(); removed.thread.remove(); ui.state.convs.delete(removed.key);
    const replacement = ui.newConversation();
    pending.resolve([]); await sending;
    assert.equal(sent.length, 0);
    assert.equal(outbound.at(-1).ok, false);
    assert.match(outbound.at(-1).error, /关闭|重新打开/);
    assert.equal(ui.activeConv(), replacement);
    assert.equal(replacement.thread.textContent.includes('原会话任务'), false);
  });
  return results;
}
