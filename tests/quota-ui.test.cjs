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
  const scratch = fs.mkdtempSync(path.join(tempRoot, 'quota-ui-'));
  const env = { ...process.env, CD_DATA_DIR: scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'), TMPDIR: scratch, XDG_CACHE_HOME: scratch };
  delete env.ELECTRON_RUN_AS_NODE;
  const mode = process.argv.includes('--fixture') ? 'fixture' : process.argv.includes('--shots') ? 'shots' : '';
  const result = spawnSync(require('electron'), [__filename, ...(mode ? ['--' + mode] : [])], { env, encoding: mode === 'fixture' ? undefined : 'utf8', stdio: mode === 'fixture' ? 'inherit' : 'pipe', ...(mode === 'fixture' ? {} : {timeout: 100000}) });
  if (mode === 'fixture') process.exit(result.status ?? 1);
  const line = result.stdout?.split('\n').find((s) => s.startsWith('QUOTA_UI_RESULTS='));
  test('quota UI harness completes in an isolated offline browser', () => {
    assert.equal(result.error, undefined, result.stderr + '\n' + result.stdout);
    assert.equal(result.status, 0, result.stderr + '\n' + result.stdout);
    assert.ok(line, result.stdout);
  });
  for (const item of line ? JSON.parse(line.slice('QUOTA_UI_RESULTS='.length)) : []) {
    test(item.name, () => { if (item.error) assert.fail(item.error); });
  }
} else {
  const { app, BrowserWindow, session, ipcMain } = require('electron');
  const mode = process.argv.includes('--fixture') ? 'fixture' : process.argv.includes('--shots') ? 'shots' : '';
  const scratch = process.env.CD_DATA_DIR;
  if (!scratch?.startsWith(tempRoot + path.sep)) throw new Error('Use the isolated repair directory');
  app.setPath('userData', scratch);
  app.setPath('sessionData', scratch);
  app.setPath('crashDumps', path.join(scratch, 'crashes'));
  let stage = 'ready';
  if (mode !== 'fixture') setTimeout(() => { console.error('Quota UI harness timed out at ' + stage); app.exit(1); }, 90000).unref();
  app.whenReady().then(async () => {
    stage = 'window';
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(file|data|blob):/.test(details.url) }));
    const win = new BrowserWindow({ show: mode === 'fixture', width: 1440, height: 1000, useContentSize: true, webPreferences: { backgroundThrottling: false, nodeIntegration: true, contextIsolation: false, sandbox: false } });
    if (mode === 'shots') ipcMain.handle('quota-ui:resize', async (_event, width, height) => { win.setContentSize(width, height); await new Promise(resolve => setTimeout(resolve, 180)); });
    if (mode === 'shots') ipcMain.handle('quota-ui:shot', async (_event, name, width, height) => {
      if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Invalid shot name');
      win.setContentSize(width, height);
      await new Promise(resolve => setTimeout(resolve, 180));
      const directory = '/Volumes/缓存盘/Claude/tmp/shots'; fs.mkdirSync(directory, {recursive:true});
      const file = path.join(directory, 'quota-' + name + '.png');
      fs.writeFileSync(file, (await win.webContents.capturePage()).toPNG());
    });
    try {
      stage = 'load';
      await win.loadURL('data:text/html;charset=utf-8,<html><body></body></html>');
      stage = 'checks';
      const results = await win.webContents.executeJavaScript(`(${runChecks})(${JSON.stringify(root)}, ${JSON.stringify(scratch)}, ${JSON.stringify(mode)})`);
      console.log('QUOTA_UI_RESULTS=' + JSON.stringify(results));
      if (mode === 'fixture') { win.show(); win.on('closed', () => app.quit()); return; }
      app.exit(0);
    } catch (error) { console.error(error); app.exit(1); }
  });
}

async function runChecks(root, scratch, mode) {
  const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
  document.body.style.cssText = 'margin:0;overflow:hidden';
  let keepFrame = false;
  const results = [], deferred = () => { let resolve, reject; const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; }); return {promise, resolve, reject}; };
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const fixtures = [
    {id:'alpha-cn-sub',vendorId:'alpha',vendorName:'甲模型',name:'甲模型国内订阅',region:'cn',plan:'subscription',protocol:'anthropic',baseUrl:'https://alpha.invalid/anthropic',quotaAdapter:'alpha',anthropicAuth:'api-key',consoleUrl:'https://alpha.invalid/usage',models:[{id:'alpha-model',kind:'chat',enabled:true}],navigationLinks:[{kind:'key',label:'创建 API Key',url:'https://alpha.invalid/keys',source:'https://alpha.invalid/docs'}]},
    {id:'alpha-int-pay',vendorId:'alpha',vendorName:'甲模型',name:'甲模型国际按量',region:'intl',plan:'payg',protocol:'anthropic',baseUrl:'https://global.alpha.invalid/anthropic',quotaAdapter:'alpha',consoleUrl:'https://global.alpha.invalid/usage',models:[],navigationLinks:[]},
    {id:'beta-global',vendorId:'beta',vendorName:'乙模型',name:'乙模型',region:'global',plan:'payg',protocol:'openai',baseUrl:'https://beta.invalid/v1',quotaAdapter:'beta',consoleUrl:'https://beta.invalid/usage',models:[],navigationLinks:[]}
  ];
  const providers = [
    {id:'p1',name:'甲模型',region:'cn',plan:'subscription',protocol:'anthropic',baseUrl:'https://alpha.invalid/anthropic',apiKey:'API_KEY_SENTINEL',quotaApiKey:'QUOTA_KEY_SENTINEL',balanceAuth:{accessKeyId:'ACCESS_ID_SENTINEL',secretAccessKey:'SECRET_KEY_SENTINEL'},models:[{id:'same-model',kind:'chat',enabled:true}]},
    {id:'p2',name:'乙模型',region:'intl',plan:'payg',protocol:'anthropic',baseUrl:'https://beta.invalid/anthropic',apiKey:'SECOND_KEY_SENTINEL',models:[{id:'same-model',kind:'chat',enabled:true}]}
  ];
  const quota = (id, extra={}) => ({providerId:id,providerName:id==='p1'?'甲模型':'乙模型',region:id==='p1'?'cn':'intl',title:id==='p1'?'甲模型 · 国内':'乙模型 · 国际',kind:'window',windows:[{label:'5 小时',usedPct:37,resetsAt:1793088000}],balance:null,consoleUrl:'https://alpha.invalid/usage',updatedAt:Date.now(),error:null,...extra});
  async function check(name, run, mobile = false) {
    const base = mobile ? 'remote/web' : 'src/renderer';
    const html = fs.readFileSync(path.join(root,base,'index.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi,'')
      .replace('<head>','<head><base href="'+require('node:url').pathToFileURL(path.join(root,base,'index.html')).href+'">');
    const frame = document.createElement('iframe'); frame.style.cssText=mode ? 'position:fixed;inset:0;width:100%;height:100%;border:0' : 'width:1200px;height:850px'; document.body.append(frame);
    const w = frame.contentWindow; w.document.open(); w.document.write(html); w.document.close();
    for (const link of w.document.querySelectorAll('link[rel="stylesheet"]')) {
      const href=link.getAttribute('href');
      if (!href || /^(?:[a-z]+:|\/\/)/i.test(href)) continue;
      const style=w.document.createElement('style');style.textContent=fs.readFileSync(path.resolve(root,base,href.split(/[?#]/)[0]),'utf8');link.replaceWith(style);
    }
    if (mode) for (const img of w.document.querySelectorAll('img[src]')) {
      const src=img.getAttribute('src');if (!src || /^(?:[a-z]+:|\/\/)/i.test(src)) continue;
      const file=path.resolve(root,base,src);if (fs.existsSync(file)) img.src='data:image/'+(file.endsWith('.svg')?'svg+xml':'png')+';base64,'+fs.readFileSync(file).toString('base64');
    }
    w.fetch = async () => { throw new Error('Unexpected network request'); };
    const calls=[], sent=[], saved=[], opened=[], handlers={};
    const config = {model:'sonnet',currentWorkspace:scratch,workspaces:[scratch],permissionMode:'default',theme:'system',effort:'',pinned:[]};
    const hs = {agents:{},providers:JSON.parse(JSON.stringify(providers))};
    const api = {
      getProviderPresets:async()=>fixtures, getProviderQuota:async(id)=>{calls.push(id);return quota(id);}, openProviderLink:async(url)=>{opened.push(url);return true;},
      chatgptAccount:undefined, getHelpers:async()=>hs, detectAgents:async()=>({}), saveHelpers:async(value)=>{saved.push(JSON.parse(JSON.stringify(value)));return value;},
      setConfig:async(patch,epoch,proof,expected,scope)=>scope ? {...scope.preferences,...patch} : Object.assign(config,patch), appActionInvalidate:()=>true, listSessions:async()=>[], remoteOut:value=>sent.push(value),
      listModels:async()=>({ok:true,models:[]}), loadSession:async()=>[]
    };
    w.api = new Proxy(api,{get(target,key){if(key in target)return target[key];if(String(key).startsWith('on'))return(fn)=>{handlers[key]=fn;return()=>{};};throw new Error('Unexpected API: '+String(key));}});
    w.Panel = {enhance(){},conversationChanged(){},finishTurn(){},getChanges:()=>[]};
    const paths = mobile ? [...fs.readFileSync(path.join(root,'remote/web/index.html'),'utf8').matchAll(/<script\b[^>]*src="([^"]+)"[^>]*>/g)].map(m=>m[1].split(/[?#]/)[0].replace(/^\.\//,'')).filter(file=>file!=='app.js').map(file=>'remote/web/'+file) : ['src/renderer/icons.js','src/renderer/logos.js','src/renderer/provider-usable.js','src/renderer/model-effort.js','src/renderer/workbench.js','src/renderer/chatgpt-account.js','node_modules/marked/lib/marked.umd.js','node_modules/dompurify/dist/purify.min.js','node_modules/@highlightjs/cdn-assets/highlight.min.js'];
    for(const file of paths)w.eval(fs.readFileSync(path.join(root,file),'utf8'));
    let source=fs.readFileSync(path.join(root,base,'app.js'),'utf8');
    if(mobile){
      const marker=source.slice(source.lastIndexOf('  viewport();\n  if (demo)'));
      assert.ok(marker.includes('if (demo)'));
      source=source.replace(marker,`window.quotaUI={state,createConv,selectConv,renderUsage,refreshProviderQuota,receive,request,handleEvent,chooseOption,setSocket(value){socket=value;}};})();`);
    }else{
      source=source.slice(0,source.lastIndexOf('  init().catch('))+`window.quotaUI={state,renderUsage,refreshProviderQuota,newConversation,activate,setConfig,handleEvent,openCollab,openProviderDirectory,makeConv,pushRemoteState,modelMenu,applyTheme,renderComposer,effortMenu,onRemoteCmd,remoteOptions};})();`;
    }
    try {
      w.eval(source); const ui=w.quotaUI;
      if(mobile){
        ui.state.connected=ui.state.online=ui.state.synced=ui.state.authenticated=true;
        ui.state.options={models:[],efforts:[],perms:[],current:{model:'sonnet'}};
        ui.setSocket({readyState:1,send:raw=>sent.push(JSON.parse(raw))});
      }else Object.assign(ui.state,{config,helpers:hs,info:{home:scratch,appVersion:'test',devMode:true}});
      await run({w,ui,api,calls,sent,saved,opened,handlers,config,hs}); results.push({name,error:null});
    }catch(error){results.push({name,error:error.stack||String(error)});}
    finally{if (!keepFrame) frame.remove();}
  }
  if (!mode) {
  await check('desktop and phone enforce the selected model effort, including manual declarations',async({w,ui,api,config,hs,sent})=>{
    const provider=hs.providers[0];
    provider.baseUrl='https://api.deepseek.com/anthropic';
    provider.models=[{id:'deepseek-flash[1m]',kind:'chat'}];
    const ref='ext:p1/deepseek-flash[1m]';
    config.model=ref;
    ui.renderComposer();
    const pill=w.document.querySelector('#pill-effort');
    assert.equal(pill.classList.contains('hidden'),false);
    ui.effortMenu(pill);
    const slider=w.document.querySelector('#menu .wb-track input');
    assert.equal(slider.max,'3');
    const names=[...w.document.querySelectorAll('#menu .wb-tick')].map(x=>x.textContent);
    assert.ok(names.some(s=>s.includes('极限')));
    assert.ok(names.some(s=>s.includes('关闭思考')));
    assert.ok(!names.some(s=>s.includes('超高')));
    assert.deepEqual(Array.from(ui.remoteOptions().efforts,x=>x.id),['','none','low','high','max']);
    api.validateRemoteEpoch=async()=>true;
    const target=ui.newConversation();
    for(const patch of [{effort:'medium',expectedModel:ref},{effort:'max',expectedModel:'opus'}]){
      await ui.onRemoteCmd({t:'setopt',convKey:target.key,_remoteEpoch:'fixture',...patch});assert.equal(sent.at(-1).ok,false);assert.equal(config.effort,'');
    }
    await ui.onRemoteCmd({t:'setopt',convKey:target.key,_remoteEpoch:'fixture',effort:'max',expectedModel:ref});
    assert.equal(sent.at(-1).ok,true);assert.equal(target.preferences.effort,'max');assert.equal(config.effort,'');
    ui.state.chatgptAccount={models:[{id:'catalog-only',supported_reasoning_levels:[{effort:'minimal'},{effort:'xhigh'}]}]};
    target.preferences.model='ext:chatgpt-plan/catalog-only';
    assert.deepEqual(Array.from(ui.remoteOptions().efforts,x=>x.id),['','minimal','xhigh']);
    target.preferences.model=ref;provider.baseUrl='https://fixture.invalid';
    assert.deepEqual(Array.from(ui.remoteOptions().efforts,x=>x.id),['']);
    await ui.openCollab();
    w.document.querySelector('button[title="配置支持的思考档位"]').click();await tick();
    const modal=[...w.document.querySelectorAll('.modal-body')].at(-1);
    const row=[...modal.querySelectorAll('label')].find(l=>l.textContent.endsWith(' · high'));
    row.querySelector('input').click();[...modal.querySelectorAll('button')].find(b=>b.textContent==='保存').click();await tick();
    assert.deepEqual(Array.from(ui.remoteOptions().efforts,x=>x.id),['','high']);
  });
  await check('17.1 collaboration renders Claude window model and live presentation settings without changing other agents',async({w,ui,api,config})=>{
    api.detectAgents=async()=>({'claude-window':'virtual'});api.agentModels=async()=>[{id:'haiku'},{id:'ext:p1/same-model'}];
    await ui.openCollab();await tick();
    const text=w.document.querySelector('.modal-body').textContent;assert.match(text,/Claude 窗口/);assert.match(text,/命令先问/);
    const rows=[...w.document.querySelectorAll('.set-row')],auto=rows.find(n=>n.textContent.includes('派活时自动打开右侧面板')),archive=rows.find(n=>n.textContent.includes('完成后自动归档'));
    assert.ok(auto&&archive);auto.querySelector('.switch').click();await tick();assert.equal(config.delegationAutoOpen,false);archive.querySelector('.switch').click();await tick();assert.equal(config.delegationAutoArchive,true);assert.ok([...w.document.querySelectorAll('button')].some(n=>n.textContent==='查看归档派活'));
  });
  await check('quota desktop switches windows/balance/Claude and never mixes providers',async({w,ui,api,config})=>{
    const c=ui.newConversation(); await ui.setConfig({model:'ext:p1/same-model'});await ui.refreshProviderQuota();
    let text=w.document.querySelector('#usage-card').textContent; assert.match(text,/甲模型/);assert.match(text,/37%/);assert.doesNotMatch(text,/发送一条消息后显示/);
    api.getProviderQuota=async id=>quota(id,{kind:'balance',windows:[],balance:{amount:12.34,currency:'USD'}});
    await ui.setConfig({model:'ext:p2/same-model'});await ui.refreshProviderQuota();
    text=w.document.querySelector('#usage-card').textContent;assert.match(text,/乙模型/);assert.match(text,/12\.34/);assert.match(text,/USD/);assert.doesNotMatch(text,/37%/);
    await ui.setConfig({model:'sonnet'});ui.renderUsage();assert.doesNotMatch(w.document.querySelector('#usage-card').textContent,/乙模型|12\.34/);
  });
  await check('ChatGPT sidebar refresh retrieves fresh usage and shows missing values without a fake zero',async({w,ui,api})=>{
    const forces=[];
    api.getProviderQuota=async(id,force)=>{
      forces.push(force);
      return quota(id,{title:'ChatGPT 套餐额度',kind:force?'window':'unsupported',
        windows:force?[{label:'5 小时',usedPct:12.5}]:[],notice:force?null:'当前授权接口未返回套餐百分比，可在 ChatGPT 用量页查看。'});
    };
    ui.newConversation();await ui.setConfig({model:'ext:chatgpt-plan/gpt'});await ui.refreshProviderQuota();
    const card=w.document.querySelector('#usage-card');
    assert.match(card.textContent,/未返回套餐百分比/);assert.doesNotMatch(card.textContent,/0%|暂不支持查询/);
    [...card.querySelectorAll('button')].find(b=>b.textContent==='刷新').click();await tick();
    assert.deepEqual(forces,[false,true]);assert.match(card.textContent,/12\.5%/);assert.match(card.textContent,/剩余 87\.5%/);
  });
  await check('ChatGPT account shows local CLI usage only on explicit click and labels the separate account',async({w,ui,api})=>{
    let calls=0,reported=false;
    api.codexUsage=async()=>{calls++;return {windows:[{remaining:94,minutes:300}]};};
    api.chatgptAccount=async(action)=>{
      if(action==='refresh')reported=true;
      return {status:'connected',sharing:true,profileId:'fixture',models:[],quota:{providerId:'chatgpt-plan',
        kind:reported?'window':'unsupported',windows:reported?[{label:'5 小时',usedPct:2}]:[],
        ...(reported?{}:{error:'ChatGPT 额度查询失败'})}};
    };
    await ui.openCollab();await tick();
    const section=w.document.querySelector('section[aria-label="ChatGPT"]');
    assert.match(section.textContent,/ChatGPT 额度查询失败/);assert.match(section.textContent,/账号可能.*不同/);assert.equal(calls,0);
    const cli=[...section.querySelectorAll('button')].find(b=>b.textContent==='查询 Codex CLI 额度');
    cli.click();await tick();assert.equal(calls,1);assert.match(cli.closest('.set-row').textContent,/剩余 94%/);
    assert.doesNotMatch(section.querySelectorAll('.set-row')[2].textContent,/94%/);
    [...section.querySelectorAll('button')].find(b=>b.textContent==='刷新模型和额度').click();await tick();
    assert.match(section.textContent,/已使用 2% · 剩余 98%/);assert.doesNotMatch(section.textContent,/Codex CLI|94%/);
  });
  await check('quota desktop actual modelRef survives raw model aliases and busy global selection',async({w,ui})=>{
    const c=ui.newConversation();c.running=true;c.modelRef='ext:p1/same-model';c.model='same-model';
    await ui.setConfig({model:'ext:p2/same-model'});await ui.refreshProviderQuota();assert.match(w.document.querySelector('#usage-card').textContent,/甲模型/);
    const revision=c.contentRevision;ui.handleEvent(c,{type:'app_model_ref',modelRef:'ext:p2/same-model'});await ui.refreshProviderQuota();
    assert.equal(c.modelRef,'ext:p2/same-model');assert.equal(c.contentRevision,revision);assert.match(w.document.querySelector('#usage-card').textContent,/乙模型/);
    const original={unifiedWindows:{five_hour:{utilization:.1}}};ui.state.rate=original;
    ui.handleEvent(c,{type:'rate_limit_event',rate_limit_info:{unifiedWindows:{five_hour:{utilization:.9}}}});assert.equal(ui.state.rate,original);
  });
  await check('quota desktop stale provider response cannot replace current provider',async({w,ui,api})=>{
    const a=deferred(),b=deferred();api.getProviderQuota=id=>id==='p1'?a.promise:b.promise;
    ui.newConversation();await ui.setConfig({model:'ext:p1/same-model'});const one=ui.refreshProviderQuota();
    await ui.setConfig({model:'ext:p2/same-model'});const two=ui.refreshProviderQuota();b.resolve(quota('p2'));await two;a.resolve(quota('p1'));await one;
    assert.match(w.document.querySelector('#usage-card').textContent,/乙模型/);assert.doesNotMatch(w.document.querySelector('#usage-card').textContent,/甲模型/);
  });
  await check('quota desktop failures throttle retries and never show fake zero or stale balance',async({w,ui,api,calls})=>{
    api.getProviderQuota=async id=>{calls.push(id);throw new Error('额度连接失败');};ui.newConversation();await ui.setConfig({model:'ext:p1/same-model'});await ui.refreshProviderQuota();
    for(let i=0;i<5;i++)await ui.refreshProviderQuota();assert.equal(calls.length,1);
    const text=w.document.querySelector('#usage-card').textContent;assert.match(text,/额度连接失败/);assert.doesNotMatch(text,/0%|0\.00/);
  });
  await check('quota desktop unknown currency and unsupported status remain explicit',async({w,ui,api})=>{
    api.getProviderQuota=async id=>quota(id,{kind:'balance',windows:[],balance:{amount:3,currency:null}});ui.newConversation();await ui.setConfig({model:'ext:p1/same-model'});await ui.refreshProviderQuota();
    assert.match(w.document.querySelector('#usage-card').textContent,/单位以控制台为准/);
    api.getProviderQuota=async id=>quota(id,{kind:'unsupported',windows:[],balance:null});await ui.setConfig({model:'ext:p2/same-model'});await ui.refreshProviderQuota();
    const card=w.document.querySelector('#usage-card');assert.match(card.textContent,/暂不支持查询/);assert.ok([...card.querySelectorAll('button')].some(b=>b.textContent.includes('控制台')));
  });
  await check('quota desktop conversation switching keeps the saved modelRef',async({w,ui})=>{
    const first=ui.makeConv({key:'first',sessionId:'s1'}),second=ui.makeConv({key:'second',sessionId:'s2'});first.modelRef='ext:p1/same-model';second.modelRef='ext:p2/same-model';
    ui.activate('first');await ui.refreshProviderQuota();assert.match(w.document.querySelector('#usage-card').textContent,/甲模型/);
    ui.activate('second');await ui.refreshProviderQuota();assert.match(w.document.querySelector('#usage-card').textContent,/乙模型/);
  });
  await check('quota delayed desktop model selection updates only its original conversation',async({ui,api,config})=>{
    const first=ui.makeConv({key:'first',sessionId:'s1'}),second=ui.makeConv({key:'second',sessionId:'s2'});first.modelRef='sonnet';second.modelRef='ext:p2/same-model';ui.activate('first');
    const pending=deferred();api.setConfig=async patch=>{await pending.promise;return Object.assign(config,patch);};
    const selection=ui.setConfig({model:'ext:p1/same-model'});ui.activate('second');pending.resolve();await selection;
    assert.equal(first.modelRef,'ext:p1/same-model');assert.equal(second.modelRef,'ext:p2/same-model');
  });
  await check('20.3 packaged provider form permits a blank local key while rejecting missing public keys and plaintext public URLs',async({w,ui,saved})=>{
    await ui.openCollab();[...w.document.querySelectorAll('button')].find(b=>b.textContent==='编辑').click();const form=[...w.document.querySelectorAll('.modal-body')].at(-1),field=label=>[...form.querySelectorAll('label.field')].find(n=>n.firstElementChild.textContent===label).querySelector('input,select'),save=()=>[...form.querySelectorAll('button')].find(b=>b.textContent==='保存').click();
    field('Base URL').value='https://public.invalid/v1';field('API Key').value='';save();await tick();assert.equal(saved.length,0);
    field('Base URL').value='http://public.invalid/v1';field('API Key').value='synthetic-only';save();await tick();assert.equal(saved.length,0);
    field('Base URL').value='http://127.0.0.1:11434/v1';field('API Key').value='';save();await tick();assert.equal(saved.length,1,'blank local key must save through the actual form');assert.equal(saved[0].providers[0].apiKey,'');
  });
  for(const protocol of ['gemini','openai-responses','azure-openai'])await check('stage 5 actual provider form saves and reopens '+protocol,async({w,ui,hs,saved})=>{
    hs.providers=[];await ui.openCollab();[...w.document.querySelectorAll('button')].find(b=>b.textContent.includes('添加服务')).click();
    let form=[...w.document.querySelectorAll('.modal-body')].at(-1);
    const field=label=>[...form.querySelectorAll('label.field')].find(n=>n.firstElementChild.textContent===label).querySelector('input,select');
    field('名称').value='本地协议测试';field('Base URL').value='http://127.0.0.1:9999';field('API Key').value='';
    const select=field('接口协议');assert.ok([...select.options].some(o=>o.value===protocol));select.value=protocol;select.dispatchEvent(new w.Event('change'));
    if(protocol==='azure-openai'){
      assert.equal(field('Azure 部署名').closest('div').hidden,false);
      [...form.querySelectorAll('button')].find(b=>b.textContent==='保存').click();await tick();assert.equal(saved.length,0);
      field('Azure 部署名').value='deployment';field('Azure api-version').value='2024-10-21';
    }else assert.equal(field('Azure 部署名').closest('div').hidden,true);
    [...form.querySelectorAll('button')].find(b=>b.textContent==='保存').click();await tick();assert.equal(saved.length,1);assert.equal(saved[0].providers[0].protocol,protocol);
    [...w.document.querySelectorAll('button')].find(b=>b.textContent==='编辑').click();form=[...w.document.querySelectorAll('.modal-body')].at(-1);assert.equal(field('接口协议').value,protocol);
    if(protocol==='azure-openai'){assert.equal(field('Azure 部署名').value,'deployment');assert.equal(field('Azure api-version').value,'2024-10-21');}
  });
  await check('quota provider form preserves legacy fields and credentials on unchanged save',async({w,ui,hs,saved})=>{
    hs.providers=[{id:'legacy',name:'旧服务',protocol:'openai',baseUrl:'https://old.invalid/v1',apiKey:'OLD_KEY',models:[{id:'old',kind:'chat'}],customProperty:'keep'}];await ui.openCollab();
    [...w.document.querySelectorAll('button')].find(b=>b.textContent==='编辑').click();const form=[...w.document.querySelectorAll('.modal-body')].at(-1);
    [...form.querySelectorAll('button')].find(b=>b.textContent==='保存').click();await tick();
    const p=saved.at(-1).providers[0];assert.equal(p.protocol,'openai');assert.equal(p.baseUrl,'https://old.invalid/v1');assert.equal(p.customProperty,'keep');assert.equal(p.apiKey,'OLD_KEY');assert.ok(!p.region);assert.ok(!p.plan);assert.equal(p.quotaAdapter||'auto','auto');assert.ok(!Object.hasOwn(p,'consoleUrl'));
  });
  await check('quota provider form rejects invalid console links without saving',async({w,ui,saved})=>{
    await ui.openCollab();[...w.document.querySelectorAll('button')].find(b=>b.textContent==='编辑').click();const form=[...w.document.querySelectorAll('.modal-body')].at(-1);
    [...form.querySelectorAll('label.field')].find(el=>el.firstElementChild.textContent==='控制台地址').querySelector('input').value='javascript:alert(1)';
    [...form.querySelectorAll('button')].find(b=>b.textContent==='保存').click();await tick();assert.equal(saved.length,0);assert.match(w.document.querySelector('#toast-root').textContent,/HTTPS/);assert.ok(form.isConnected);
  });
  await check('quota provider directory is separate, returns to draft and uses dedicated official-link IPC',async({w,ui,opened})=>{
    await ui.openCollab();[...w.document.querySelectorAll('button')].find(b=>b.textContent.includes('添加服务')).click();let form=[...w.document.querySelectorAll('.modal-body')].at(-1);
    const name=[...form.querySelectorAll('label.field')].find(el=>el.firstElementChild.textContent==='名称').querySelector('input');name.value='未保存草稿';
    [...form.querySelectorAll('button')].find(b=>b.textContent.includes('模型厂商')).click();await tick();const page=w.document.querySelector('#provider-directory');assert.ok(page&&!page.hidden);assert.match(page.textContent,/甲模型|国内|国际|订阅|按量/);
    const before=w.location.href;[...page.querySelectorAll('button')].find(b=>b.textContent==='创建 API Key').click();await tick();assert.deepEqual(opened,['https://alpha.invalid/keys']);assert.equal(w.location.href,before);
    [...page.querySelectorAll('button')].find(b=>b.textContent.includes('返回')).click();assert.equal(name.value,'未保存草稿');assert.equal(w.document.querySelector('#modal-root').inert,false);
  });
  await check('quota provider directory adds the exact preset and Escape preserves the form',async({w,ui})=>{
    await ui.openCollab();[...w.document.querySelectorAll('button')].find(b=>b.textContent.includes('添加服务')).click();const form=[...w.document.querySelectorAll('.modal-body')].at(-1);
    [...form.querySelectorAll('button')].find(b=>b.textContent.includes('模型厂商')).click();await tick();
    const page=w.document.querySelector('#provider-directory');page.querySelector('[data-preset-id="alpha-cn-sub"]').click();
    const field=label=>[...form.querySelectorAll('label.field')].find(el=>el.firstElementChild.textContent===label)?.querySelector('input,select');
    assert.equal(field('接口协议').value,'anthropic');assert.equal(field('Base URL').value,'https://alpha.invalid/anthropic');assert.equal(field('地区').value,'cn');assert.equal(field('计费方式').value,'subscription');
    [...form.querySelectorAll('button')].find(b=>b.textContent.includes('模型厂商')).click();await tick();w.document.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    assert.ok(form.isConnected);assert.ok(w.document.querySelector('#provider-directory').hidden);
  });
  await check('quota settings and snapshots never send credential sentinels to phone',async({ui,sent})=>{
    ui.newConversation();await ui.setConfig({model:'ext:p1/same-model'});await ui.refreshProviderQuota();ui.pushRemoteState();await new Promise(resolve=>setTimeout(resolve,330));
    const raw=JSON.stringify(sent);for(const token of ['API_KEY_SENTINEL','QUOTA_KEY_SENTINEL','SECRET_KEY_SENTINEL','ACCESS_ID_SENTINEL'])assert.ok(!raw.includes(token));assert.ok(sent.some(x=>x.t==='state'));
  });
  await check('quota mobile uses current conversation modelRef and hides Claude in external view',async({w,ui})=>{
    const c=ui.createConv({key:'phone',loaded:true,modelRef:'ext:p1/same-model'});ui.state.providerQuotas={p1:quota('p1')};ui.state.usage={five_hour:{pct:99}};ui.selectConv(c);
    const text=w.document.querySelector('#usage').textContent;assert.match(text,/甲模型/);assert.match(text,/37%/);assert.doesNotMatch(text,/99%|Claude 使用额度/);
    c.modelRef='sonnet';ui.renderUsage();assert.match(w.document.querySelector('#usage').textContent,/Claude/);
  },true);
  await check('ChatGPT phone shows both real percentages and keeps missing quota explicit',async({w,ui,sent})=>{
    const id='chatgpt-plan';
    ui.selectConv(ui.createConv({key:'phone',loaded:true,modelRef:'ext:'+id+'/gpt'}));
    const request=sent.find(p=>p.t==='quota');assert.equal(request.providerId,id);
    ui.receive({t:'quota',reqId:request.reqId,providerId:id,quota:quota(id,{title:'ChatGPT 套餐额度',windows:[{label:'5 小时',usedPct:0.25}]})});
    const card=w.document.querySelector('#usage');
    assert.match(card.textContent,/0\.25%/);assert.match(card.textContent,/剩余 99\.75%/);
    ui.state.providerQuotas[id]={providerId:id,kind:'unsupported',notice:'当前授权接口未返回套餐百分比，可在 ChatGPT 用量页查看。'};ui.renderUsage();
    assert.match(card.textContent,/未返回套餐百分比/);assert.doesNotMatch(card.textContent,/%|这家暂不支持查询/);
  },true);
  await check('quota mobile requests only current provider and throttles errors for sixty seconds',async({w,ui,sent})=>{
    const c=ui.createConv({key:'phone',loaded:true,modelRef:'ext:p1/same-model'});ui.selectConv(c);ui.refreshProviderQuota();
    const request=sent.find(p=>p.t==='quota');assert.equal(request.providerId,'p1');
    ui.receive({t:'quota',reqId:request.reqId,providerId:'p1',quota:quota('p1',{kind:'unsupported',windows:[],error:'查询失败'})});
    for(let i=0;i<6;i++)ui.refreshProviderQuota();assert.equal(sent.filter(p=>p.t==='quota').length,1);assert.match(w.document.querySelector('#usage').textContent,/查询失败/);
  },true);
  await check('quota mobile rejects mismatched provider replies and ignores stale view changes',async({w,ui,sent})=>{
    const a=ui.createConv({key:'a',loaded:true,modelRef:'ext:p1/same-model'}),b=ui.createConv({key:'b',loaded:true,modelRef:'ext:p2/same-model'});
    ui.selectConv(a);const first=sent.find(p=>p.t==='quota');ui.receive({t:'quota',reqId:first.reqId,providerId:'p2',quota:quota('p2')});assert.doesNotMatch(w.document.querySelector('#usage').textContent,/乙模型/);
    ui.selectConv(b);const last=sent.filter(p=>p.t==='quota').at(-1);ui.receive({t:'quota',reqId:last.reqId,providerId:'p2',quota:quota('p2')});ui.receive({t:'quota',reqId:first.reqId,providerId:'p1',quota:quota('p1')});
    assert.match(w.document.querySelector('#usage').textContent,/乙模型/);assert.doesNotMatch(w.document.querySelector('#usage').textContent,/甲模型/);
  },true);
  await check('quota mobile balance with unknown currency never invents a currency',async({w,ui})=>{
    ui.state.providerQuotas={p1:quota('p1',{kind:'balance',windows:[],balance:{amount:1.25,currency:null}})};
    ui.selectConv(ui.createConv({key:'a',loaded:true,modelRef:'ext:p1/same-model'}));const text=w.document.querySelector('#usage').textContent;
    assert.match(text,/1\.25/);assert.match(text,/单位以控制台为准/);assert.doesNotMatch(text,/USD|CNY|¥|\$/);
  },true);
  await check('quota mobile confirmed model choice follows later idle desktop model changes',async({ui,sent})=>{
    const c=ui.createConv({key:'phone',loaded:true,modelRef:'sonnet'});ui.state.convs.set(c.key,c);ui.selectConv(c);
    const options={models:[{id:'sonnet',name:'Claude'},{id:'ext:p1/same-model',name:'甲模型'},{id:'ext:p2/same-model',name:'乙模型'}],current:{model:'sonnet'}};ui.state.options=options;
    ui.chooseOption('model','ext:p1/same-model');const choice=sent.find(p=>p.t==='setopt');assert.ok(choice);
    ui.receive({t:'ack',reqId:choice.reqId,ok:true});
    assert.equal(ui.state.options.current.model,'sonnet');assert.equal(c.modelRef,'ext:p1/same-model');
    const state=(modelRef)=>({t:'state',convs:[{key:c.key,running:false,modelRef}],options:{...options,current:{model:modelRef}},providerQuotas:{p1:quota('p1'),p2:quota('p2')}});
    ui.receive(state('ext:p1/same-model'));assert.equal(c.quotaSelection,undefined);
    ui.receive(state('ext:p2/same-model'));assert.equal(c.modelRef,'ext:p2/same-model');
  },true);
  await check('quota mobile model failure clears pending selection and keeps previous model',async({ui,sent})=>{
    const c=ui.createConv({key:'phone',loaded:true,modelRef:'sonnet'});ui.state.convs.set(c.key,c);ui.selectConv(c);
    ui.state.options={models:[{id:'sonnet',name:'Claude'},{id:'ext:p1/same-model',name:'甲模型'}],current:{model:'sonnet'}};
    ui.chooseOption('model','ext:p1/same-model');assert.equal(c.quotaSelection,'ext:p1/same-model');const choice=sent.find(p=>p.t==='setopt');
    ui.receive({t:'ack',reqId:choice.reqId,ok:false,error:'模型切换失败'});assert.equal(c.quotaSelection,undefined);assert.equal(c.modelRef,'sonnet');
  },true);
  }
  if (mode) {
    const shot = async (name, width=1440, height=1000) => {
      if (mode !== 'shots') return;
      await require('electron').ipcRenderer.invoke('quota-ui:shot', name, width, height);
    };
    await check('offline desktop quota and directory fixture', async ({w,ui,api,hs,config}) => {
      const catalog = require(path.join(root,'src/helpers/providers.js')).getProviderPresets();
      api.getProviderPresets = async () => catalog;
      hs.providers = [
        {id:'fixture-zhipu',name:'智谱',region:'cn',plan:'subscription',protocol:'anthropic',baseUrl:'https://fixture.invalid/anthropic',apiKey:'OFFLINE_FIXTURE_KEY',models:[{id:'fixture-glm',kind:'chat',enabled:true}]},
        {id:'fixture-deepseek',name:'DeepSeek',region:'global',plan:'payg',protocol:'anthropic',baseUrl:'https://fixture.invalid/anthropic',apiKey:'OFFLINE_FIXTURE_KEY',models:[{id:'fixture-deepseek',kind:'chat',enabled:true}]},
        {id:'fixture-kimi',name:'Kimi',region:'cn',plan:'payg',protocol:'anthropic',baseUrl:'https://fixture.invalid/anthropic',apiKey:'OFFLINE_FIXTURE_KEY',models:[{id:'fixture-kimi',kind:'chat',enabled:true}]}
      ];
      api.getProviderQuota = async id => ({providerId:id,providerName:hs.providers.find(p=>p.id===id)?.name||id,title:(hs.providers.find(p=>p.id===id)?.name||id)+(id==='fixture-deepseek'?' · 全球':' · 国内'),region:id==='fixture-deepseek'?'global':'cn',kind:id==='fixture-zhipu'?'window':'balance',windows:id==='fixture-zhipu'?[{label:'5 小时',usedPct:24,resetsAt:Math.floor(Date.now()/1000)+8100},{label:'7 天',usedPct:48,resetsAt:Math.floor(Date.now()/1000)+86400*3}]:[],balance:id==='fixture-zhipu'?null:{amount:id==='fixture-deepseek'?27.36:18.5,currency:'CNY'},updatedAt:Date.now(),consoleUrl:'https://docs.bigmodel.cn/',error:null});
      api.openProviderLink = async url => { w.document.querySelector('#toast-root').textContent = '离线检查：官方链接 '+url; return true; };
      const badge=w.document.createElement('div');badge.textContent='离线界面检查 · 合成数据 · 不连接真实服务';badge.style.cssText='position:fixed;right:12px;bottom:8px;z-index:999;background:#34332f;color:white;padding:5px 9px;font-size:11px;border-radius:6px;pointer-events:none';w.document.body.append(badge);
      config.theme='light';ui.newConversation();ui.applyTheme();
      w.document.querySelector('#btn-collab').addEventListener('click',()=>ui.openCollab());
      w.document.querySelector('#pill-model').addEventListener('click',event=>ui.modelMenu(event.currentTarget));
      w.document.querySelector('#btn-new').addEventListener('click',()=>ui.newConversation());
      for(const [id,model] of [['fixture-zhipu','fixture-glm'],['fixture-deepseek','fixture-deepseek'],['fixture-kimi','fixture-kimi']]){
        await ui.setConfig({model:'ext:'+id+'/'+model});ui.renderComposer();await ui.refreshProviderQuota();await shot('desktop-'+id.replace('fixture-',''));
      }
      await ui.openCollab();[...w.document.querySelectorAll('button')].find(b=>b.textContent.includes('添加服务')).click();
      const form=[...w.document.querySelectorAll('.modal-body')].at(-1);[...form.querySelectorAll('button')].find(b=>b.textContent.includes('模型厂商')).click();
      await shot('directory-light');config.theme='dark';ui.applyTheme();await shot('directory-dark');await shot('directory-narrow',780,900);
      [...w.document.querySelectorAll('#provider-directory button')].find(b=>b.textContent.includes('返回')).click();await shot('provider-form-dark',1000,1000);
      if(mode==='fixture')keepFrame=true;
    });
    if(mode==='shots') await check('offline mobile quota fixture',async({w,ui})=>{
      await require('electron').ipcRenderer.invoke('quota-ui:resize',390,844);
      w.document.querySelector('#boot').hidden=true;w.document.querySelector('#login').hidden=true;w.document.querySelector('#shell').hidden=false;
      const c=ui.createConv({key:'fixture-mobile',loaded:true,modelRef:'ext:p1/fixture'});
      ui.state.providerQuotas={p1:quota('p1',{title:'智谱 · 国内 · 订阅',providerName:'智谱',windows:[{label:'5 小时',usedPct:24,resetsAt:Math.floor(Date.now()/1000)+8100},{label:'7 天',usedPct:48,resetsAt:Math.floor(Date.now()/1000)+86400*3}]})};
      ui.selectConv(c);w.document.querySelector('#drawer').showModal();
      const badge=w.document.createElement('div');badge.textContent='离线界面检查 · 合成额度';badge.style.cssText='position:fixed;left:10px;top:8px;z-index:999;background:#34332f;color:white;padding:4px 8px;font-size:10px;pointer-events:none';w.document.querySelector('#drawer').append(badge);
      await shot('mobile-window',390,844);
      ui.state.providerQuotas.p1=quota('p1',{title:'DeepSeek · 全球 · 按量',providerName:'DeepSeek',kind:'balance',windows:[],balance:{amount:27.36,currency:'CNY'}});ui.renderUsage();await shot('mobile-balance',390,844);
    },true);
  }
  return results;
}
