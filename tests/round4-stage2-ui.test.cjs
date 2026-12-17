'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),temp=process.env.CD_TEST_TMP || require('node:os').tmpdir();
if(!process.versions.electron){
 fs.mkdirSync(temp,{recursive:true});const scratch=fs.mkdtempSync(path.join(temp,'stage2-ui-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),HOME:path.join(scratch,'home'),TMPDIR:scratch,XDG_CACHE_HOME:scratch};fs.mkdirSync(env.HOME);delete env.ELECTRON_RUN_AS_NODE;
 const result=require('node:child_process').spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:60000});const line=result.stdout?.split('\n').find(s=>s.startsWith('STAGE2_UI=')),test=require('node:test');
 test('stage2 isolated offline Chromium harness completes',()=>{assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line);});
 for(const item of line?JSON.parse(line.slice(10)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
 const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_DATA_DIR;assert.ok(scratch?.startsWith(temp+'/'));for(const key of ['userData','sessionData','crashDumps'])app.setPath(key,path.join(scratch,key));setTimeout(()=>app.exit(1),55000).unref();
 app.whenReady().then(async()=>{session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!/^(file|data|blob):/.test(d.url)}));const win=new BrowserWindow({show:false,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});try{await win.loadURL('data:text/html,<html><body></body></html>');console.log('STAGE2_UI='+JSON.stringify(await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)},${JSON.stringify(scratch)})`)));app.exit(0);}catch(e){console.error(e);app.exit(1);}});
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
  const source=read('src/renderer/app.js');w.eval(source.slice(0,source.lastIndexOf('  init().catch('))+'window.r4={state,openSetup,openOnboarding,openSettings,openCollab,newConversation,makeConv,activate,deleteSession,modelMenu};})();');const ui=w.r4;Object.assign(ui.state,{config,info:{home:scratch,devMode:true},helpers});
  const button=(text,scope=w.document)=>[...scope.querySelectorAll('button')].find(b=>b.textContent.trim()===text),click=async(text,scope)=>{const b=button(text,scope);assert.ok(b,'button '+text);b.click();await tick();};
  try{await fn({w,ui,api,config,handlers,saved,sent,button,click,getHelpers:()=>helpers,setHelpers:h=>{helpers=h;ui.state.helpers=h;}});}finally{f.close();}
 });}

 await desktop('stage2 failed install exposes human reason, full diagnostic disclosure, manual link and recheck',async({ui,w,api,click,handlers,button})=>{
  let installed=false;const opened=[],sources={url:'https://nodejs.org/en/download',source:['https://nodejs.org/en/download'],steps:['下载 macOS LTS 安装包，打开后按提示安装，再回到这里重新检测。']};
  api.setupCheck=async()=>({node:{name:'Node.js',desc:'运行扩展和安装各种 CLI 需要它',essential:true,installed,manual:sources}});
  api.setupInstall=async()=>({node:{ok:false,error:'没有写入权限，请检查应用数据目录的权限后重试。',log:'fixture ENOSPC diagnostic',manual:sources}});api.open=async u=>{opened.push(u);return {ok:true};};
  await ui.openSetup(true);assert.ok(w.document.body.textContent.includes('没有写入权限'));assert.ok(button('手动下载'));assert.ok(button('我装好了，重新检测'));w.UII18n.setLanguage('en');assert.ok(button('Manual download'));assert.ok(w.document.body.textContent.includes('Write access was denied'));w.UII18n.setLanguage('zh');assert.ok(w.document.querySelector('details pre')?.textContent.includes('fixture ENOSPC diagnostic'));
  assert.equal(w.document.querySelector('details').open,false);await click('手动下载');assert.deepEqual(opened,[sources.url]);installed=true;await click('我装好了，重新检测');assert.ok(w.document.querySelector('.tag.ok'));assert.ok(!w.document.body.textContent.includes('没有写入权限'));
 });
 await desktop('stage2 rejected install IPC releases busy state and shows manual fallback',async({ui,w,api,button})=>{
  api.setupCheck=async()=>({node:{name:'Node.js',desc:'运行扩展和安装各种 CLI 需要它',essential:true,installed:false,manual:{url:'https://nodejs.org/en/download',source:['https://nodejs.org/en/download'],steps:[]}}});
  api.setupInstall=async()=>{throw Error('IPC fixture failure');};await ui.openSetup(true);assert.equal(button('安装').disabled,false);assert.ok(button('手动下载'));assert.ok(w.document.body.textContent.includes('安装没有完成'));
 });
 await desktop('stage2 selected helper install starts directly and leaves unrelated optional tools untouched',async({ui,api})=>{
  const calls=[];let ready=false;api.agentModels=async()=>[];api.setupCheck=async()=>({node:{installed:true},codex:{name:'Codex',installed:ready,optional:true},gemini:{name:'Gemini CLI',installed:false,optional:true}});
  api.setupInstall=async keys=>{calls.push([...keys]);ready=true;return {codex:{ok:true}};};
  await ui.openSetup(false,{requestedKeys:['codex']});assert.deepEqual(calls,[['codex']]);
 });
 return results;
}
