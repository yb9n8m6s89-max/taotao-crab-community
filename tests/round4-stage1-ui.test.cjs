'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),temp=process.env.CD_TEST_TMP || require('node:os').tmpdir();
if(!process.versions.electron){
 fs.mkdirSync(temp,{recursive:true});const scratch=fs.mkdtempSync(path.join(temp,'round4-ui-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),HOME:path.join(scratch,'home'),TMPDIR:scratch,XDG_CACHE_HOME:scratch};fs.mkdirSync(env.HOME);delete env.ELECTRON_RUN_AS_NODE;
 const result=require('node:child_process').spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:60000});const line=result.stdout?.split('\n').find(s=>s.startsWith('ROUND4_UI=')),test=require('node:test');
 test('round4 stage1 isolated offline Chromium harness completes',()=>{assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line);});
 for(const item of line?JSON.parse(line.slice(10)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
 const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_DATA_DIR;assert.ok(scratch?.startsWith(temp+'/'));for(const key of ['userData','sessionData','crashDumps'])app.setPath(key,path.join(scratch,key));setTimeout(()=>app.exit(1),55000).unref();
 app.whenReady().then(async()=>{session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!/^(file|data|blob):/.test(d.url)}));const win=new BrowserWindow({show:false,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});try{await win.loadURL('data:text/html,<html><body></body></html>');console.log('ROUND4_UI='+JSON.stringify(await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)},${JSON.stringify(scratch)})`)));app.exit(0);}catch(e){console.error(e);app.exit(1);}});
}
async function checks(root,scratch){
 const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),results=[];
 const tick=()=>new Promise(r=>setTimeout(r,0)),until=async fn=>{for(let n=0;n<100;n++){if(fn())return;await tick();}assert.ok(fn(),'DOM condition');};
 const read=file=>process.env.CD_R4_BASELINE==='1'&&!file.startsWith('node_modules/')?require('node:child_process').execFileSync('git',['show','HEAD:'+file],{cwd:root,encoding:'utf8'}):fs.readFileSync(path.join(root,file),'utf8');
 async function check(name,fn){try{await fn();results.push({name});}catch(e){results.push({name,error:e.stack||String(e)});}}
 function frame(kind){const frame=document.createElement('iframe');document.body.append(frame);const w=frame.contentWindow,html=read(kind==='desktop'?'src/renderer/index.html':'remote/web/index.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi,'').replace(/<link\b[^>]*>/g,'');w.document.open();w.document.write(html);w.document.close();Object.defineProperty(w.crypto,'randomUUID',{value:require('node:crypto').randomUUID});return {w,close:()=>frame.remove()};}
 const load=(w,file)=>w.eval('(function(module,exports,require){\n'+read(file)+'\n}).call(window,undefined,undefined,undefined);');
 async function desktop(name,fn){await check(name,async()=>{const f=frame('desktop'),{w}=f,handlers={},saved=[],sent=[];let helpers={enabled:true,agents:{},providers:[],customAgents:[]};
  const config={model:'sonnet',theme:'light',currentWorkspace:scratch,workspaces:[scratch],pinned:[],titles:{},permissionMode:'default',language:'zh'},api={setConfig:async p=>Object.assign(config,p),getHelpers:async()=>structuredClone(helpers),saveHelpers:async h=>{helpers=structuredClone(h);saved.push(helpers);return structuredClone(helpers);},getProviderPresets:async()=>[],detectAgents:async()=>({}),detectCustomAgents:async()=>({}),getProviderQuota:async()=>({kind:'unsupported'}),remoteStatus:async()=>({state:'off'}),listSessions:async()=>[],listTasks:async()=>[],send:async m=>{sent.push(m);return true;},remoteOut:()=>{},appActionInvalidate:()=>true,appInfo:async()=>({devMode:true,home:scratch}),setupCheck:async()=>({claude:{installed:true,loggedIn:true},node:{installed:true},mcp:{installed:true}})};
  w.api=new Proxy(api,{get:(o,k)=>k in o?o[k]:String(k).startsWith('on')?fn=>{handlers[k]=fn;return()=>{};}:()=>{throw Error('Unexpected API '+String(k));}});w.Panel={conversationChanged(){},finishTurn(){},enhance(){},getChanges:()=>[]};
  for(const file of ['src/renderer/i18n/zh.js','src/renderer/i18n/en.js','src/renderer/i18n/index.js','src/renderer/icons.js','src/renderer/logos.js','src/renderer/provider-usable.js','src/renderer/model-effort.js','node_modules/marked/lib/marked.umd.js','node_modules/dompurify/dist/purify.min.js','node_modules/@highlightjs/cdn-assets/highlight.min.js'])load(w,file);
  const source=read('src/renderer/app.js');w.eval(source.slice(0,source.lastIndexOf('  init().catch('))+'window.r4={state,openOnboarding,openSettings,openCollab,newConversation,makeConv,activate,deleteSession,modelMenu};})();');const ui=w.r4;Object.assign(ui.state,{config,info:{home:scratch,devMode:true},helpers});
  const button=(text,scope=w.document)=>[...scope.querySelectorAll('button')].find(b=>b.textContent.trim()===text),click=async(text,scope)=>{const b=button(text,scope);assert.ok(b,'button '+text);b.click();await tick();};
  try{await fn({w,ui,api,config,handlers,saved,sent,button,click,getHelpers:()=>helpers,setHelpers:h=>{helpers=h;ui.state.helpers=h;}});}finally{f.close();}
 });}
 await desktop('#2 onboarding makes background inert, traps focus and restores it on close',async({w,ui,api,sent})=>{
  const input=w.document.querySelector('#input');input.focus();input.value='do not send';ui.openOnboarding({fromSettings:true});const mask=w.document.querySelector('#onboarding-root'),card=mask.querySelector('.ob-card');assert.ok(card.contains(w.document.activeElement),'initial focus inside card');assert.ok([...w.document.body.children].filter(n=>n!==mask&&n.contains(input)).every(n=>n.inert),'background inert');
  input.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));await tick();assert.equal(sent.length,0);
  const last=card.querySelector('.ob-next');last.focus();last.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));assert.equal(w.document.activeElement,card.querySelector('.ob-skip'));
  w.document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true}));assert.equal(w.document.activeElement,last);
  card.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await tick();assert.equal(input.inert,false);assert.equal(w.document.activeElement,input);assert.ok(!input.closest('[inert]'));
 });
 await desktop('#7 failed deletion ends renderer running state after main stops the CLI',async({ui,w,api,handlers})=>{
  const c=ui.newConversation();c.sessionId='stopped-delete';c.running=true;const file=path.join(scratch,'stopped-delete.jsonl');fs.writeFileSync(file,'fixture');
  const Session=require(path.join(root,'src/claude-session')).createClaudeSession({prepareLaunch:async()=>{},signature:()=>'',onEvent:(_s,msg)=>handlers.onEvent({convKey:c.key,msg}),stopProcess:async()=>{}}),session=new Session(c.key,{cwd:c.cwd,resumeId:c.sessionId});session.busy=true;session.proc={};const sessions=new Map([[c.key,session]]);
  const remove=require(path.join(root,'src/session-deletion')).createSessionDeletion({resolveFile:()=>file,getSessions:()=>sessions,trashItem:async()=>{throw Error('trash unavailable');}});api.deleteSession=remove;
  await assert.rejects(ui.deleteSession(c.sessionId,c,c.cwd,{actionConfirmed:true}),/trash unavailable/);assert.equal(c.running,false);assert.equal(c.deleting,false);assert.ok(ui.state.convs.has(c.key));assert.equal(fs.readFileSync(file,'utf8'),'fixture');
 });
 await desktop('#8 onboarding IME Enter stays on name page; button Enter advances once',async({w,ui,click})=>{
  ui.openOnboarding({fromSettings:true});await click('开始了解');await click('下一步');const input=w.document.querySelector('.ob-name'),title=()=>w.document.querySelector('.ob-title').textContent;
  input.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true}));assert.equal(title(),'我该怎么称呼你？');
  input.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',keyCode:229,bubbles:true,cancelable:true}));assert.equal(title(),'我该怎么称呼你？');
  const next=w.document.querySelector('.ob-next'),event=new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});next.focus();next.dispatchEvent(event);if(!event.defaultPrevented)next.click();assert.equal(title(),'协作中心：让 AI 带团队');
 });
 await desktop('#4 domestic API onboarding checks and installs essentials without Claude login',async({ui,api,click,w})=>{
  const checks=[],installs=[];let installed=false;api.setupCheck=async()=>{checks.push(1);return {claude:{name:'Claude',installed,loggedIn:false},node:{name:'Node',installed},mcp:{name:'MCP',installed}};};api.setupInstall=async keys=>{installs.push([...keys]);installed=true;return Object.fromEntries(keys.map(k=>[k,{ok:true}]));};api.setupLogin=()=>assert.fail('must not log in');
  ui.openOnboarding({fromSettings:true});await click('开始了解');const choice=[...w.document.querySelectorAll('.ob-choice')].find(b=>b.textContent.includes('用国产模型 API'));choice.click();await until(()=>installs.length);assert.ok(checks.length);assert.deepEqual(installs[0].sort(),['claude','mcp','node']);
 });
 for(const protocol of ['openai','anthropic','gemini','openai-responses','azure-openai'])await desktop('#3 first selected model persists after adding '+protocol,async({ui,api,click,w,saved})=>{
  api.listModels=async()=>({ok:true,models:[{id:'fixture-chat',kind:'chat'}]});await ui.openCollab();await until(()=>[...w.document.querySelectorAll('button')].some(b=>b.textContent==='添加服务'));await click('添加服务');
  const modal=()=>[...w.document.querySelectorAll('.modal')].at(-1),fields=[...modal().querySelectorAll('label.field')];const field=label=>fields.find(f=>f.querySelector('span')?.textContent===label)?.querySelector('input,select');
  field('名称').value='fixture';field('Base URL').value='https://example.invalid/v1';field('API Key').value='synthetic';field('接口协议').value=protocol;
  if(protocol==='azure-openai'){field('Azure 部署名').value='deployment';}
  await click('保存',modal());await until(()=>w.document.querySelector('.remote-models input'));w.document.querySelector('.remote-models input').checked=true;await click('保存',modal());await until(()=>saved.length===2);assert.equal(saved.at(-1).providers[0].models[0]?.id,'fixture-chat');
 });
 await desktop('#5 settings default model contains the same enabled external chat models as composer',async({ui,w,api,setHelpers,config})=>{
  setHelpers({agents:{},providers:[{id:'p',name:'Fixture',protocol:'openai',baseUrl:'https://example.invalid',apiKey:'synthetic',models:[{id:'enabled',kind:'chat'},{id:'off',kind:'chat',enabled:false},{id:'image',kind:'image'}]}]});await ui.openSettings();const row=[...w.document.querySelectorAll('.set-row')].find(r=>r.querySelector('b')?.textContent==='默认模型');assert.ok([...row.querySelectorAll('option')].some(o=>o.value==='ext:p/enabled'));assert.ok(![...row.querySelectorAll('option')].some(o=>o.value==='ext:p/off'));
 });
 await desktop('#10 existing remote error text changes immediately with language',async({ui,w,api})=>{
  api.remoteStatus=async()=>({state:'error',error:'连接超时'});await ui.openSettings();await tick();assert.match(w.document.querySelector('.remote-st').textContent,/连接超时/);w.UII18n.setLanguage('en');assert.match(w.document.querySelector('.remote-st').textContent,/Not connected.*timed out/i);w.UII18n.setLanguage('zh');assert.equal(w.document.querySelector('.remote-st').textContent,'未连接：连接超时');
 });
 async function mobile(name,fn){await check(name,async()=>{const f=frame('mobile'),{w}=f,values=new Map();Object.defineProperty(w,'localStorage',{configurable:true,value:{getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,String(v))}});w.fetch=async()=>new Response('{}',{status:401});w.WebSocket=class{static OPEN=1;static CONNECTING=0;constructor(url){this.url=url;this.readyState=0;}addEventListener(){}close(){}};
  for(const file of [...read('remote/web/index.html').matchAll(/<script\b[^>]*src="([^"?]+)[^"]*"/g)].map(m=>m[1].replace(/^\.\//,'')).filter(n=>n!=='app.js'))load(w,'remote/web/'+file);
  const source=read('remote/web/app.js'),end=source.lastIndexOf('  viewport();\n  if (demo)');w.eval('(function(location){'+source.slice(0,end)+'window.r4={state,startDemo,renderOptionPills,api,connect,pushRegistration,showShell};})();})({pathname:"/custom/crab/",search:"",protocol:"https:",host:"example.invalid"});');
  try{await fn({w,ui:w.r4,values});}finally{f.close();}
 });}
 await mobile('#11 rename validation and offline guard display errors without TypeError',async({w,ui})=>{
  const state=ui.state;state.workspace='/fixture';state.sessions=[{id:'chat',cwd:'/fixture',title:'Chat'}];state.capabilities={management:1};state.connected=state.online=state.synced=true;
  // Use the real management module with DOM helpers, with only its transport replaced.
  let mutable=true;const $=s=>w.document.querySelector(s),h=(tag,attrs={},...children)=>{const n=w.document.createElement(tag);for(const [k,v]of Object.entries(attrs))if(v===false||v==null)continue;else if(k==='text')n.textContent=typeof v==='function'?v():v;else if(k.startsWith('on'))n.addEventListener(k.slice(2),v);else n.setAttribute(k,v);for(const c of children.flat())n.append(c);return n;};
  const m=w.createMobileManagement({$,h,icon:()=>w.document.createElement('i'),state,request:()=>assert.fail('must not send'),canSend:()=>true,canMutate:()=>mutable,toast:()=>{}});m.openActions({id:'chat',cwd:'/fixture',title:'Chat'});const click=()=>[...$('#management-dialog').querySelectorAll('button')].find(b=>b.textContent==='保存标题').click();$('#session-title-input').value='';click();assert.match($('#management-dialog .form-error').textContent,/1–120/);mutable=false;click();assert.match($('#management-dialog .form-error').textContent,/可靠连接/);w.UII18n.setLanguage('en');m.renderSidebar();assert.match($('#sessions').textContent,/Chat/);
 });
 await mobile('#13 login preserves and translates the server reason for 401, 403 and 413',async({w,ui})=>{
  for(const [status,error]of [[401,'尚未设置密码'],[403,'来源不允许'],[413,'请求体太大']]){w.fetch=async()=>({ok:false,status,json:async()=>({error})});w.document.querySelector('#login-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await tick();assert.equal(w.document.querySelector('#login-error').textContent,error);w.UII18n.setLanguage('en');assert.ok(!/[\u4e00-\u9fff]/.test(w.document.querySelector('#login-error').textContent));w.UII18n.setLanguage('zh');}
 });
 await mobile('#15 pill accessible labels and titles follow language while open',async({w,ui})=>{
  ui.startDemo();ui.renderOptionPills();w.UII18n.setLanguage('en');for(const id of ['pill-model','pill-effort','pill-perm']){const b=w.document.getElementById(id);assert.ok(!/[\u4e00-\u9fff]/.test(b.getAttribute('aria-label')),id);assert.equal(b.title,b.getAttribute('aria-label'));}w.UII18n.setLanguage('zh');assert.match(w.document.querySelector('#pill-effort').title,/思考/);
 });
 await mobile('#16 all four demo command descriptions render in English',async({w,ui})=>{
  ui.startDemo();w.UII18n.setLanguage('en');for(const c of ui.state.commands)assert.ok(!/[\u4e00-\u9fff]/.test(w.UII18n.message(c.desc)),c.desc);
 });
 await mobile('#18 API, phone socket and SW registration derive custom page prefix',async({w,ui})=>{
  const seen=[];w.fetch=async url=>{seen.push(url);return {status:200};};await ui.api('session');assert.equal(seen[0],'/custom/crab/api/session');ui.state.authenticated=true;w.WebSocket=class{static OPEN=1;static CONNECTING=0;constructor(url){seen.push(url);this.readyState=0;}addEventListener(){}close(){}};ui.connect();assert.equal(seen[1],'wss://example.invalid/custom/crab/ws/phone');Object.defineProperty(w.navigator,'serviceWorker',{value:{register:(url,opts)=>{seen.push([url,opts.scope]);}},configurable:true});await ui.pushRegistration();assert.deepEqual(seen[2],['/custom/crab/sw.js','/custom/crab/']);
 });
 return results;
}
