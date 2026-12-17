'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const shots=process.argv.includes('--shots'),shotDir=require('node:path').join(require('node:os').tmpdir(), 'round4-s2b-shots');
const root=path.resolve(__dirname,'..'),temp=process.env.CD_TEST_TMP || require('node:os').tmpdir();
if(!process.versions.electron){
 fs.mkdirSync(temp,{recursive:true});const scratch=fs.mkdtempSync(path.join(temp,'stage2-ui-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),HOME:path.join(scratch,'home'),TMPDIR:scratch,XDG_CACHE_HOME:scratch,CLAUDE_CONFIG_DIR:path.join(scratch,'home','.claude')};fs.mkdirSync(env.HOME);delete env.ELECTRON_RUN_AS_NODE;
 const result=require('node:child_process').spawnSync(require('electron'),[__filename,...(shots?['--shots']:[])],{env,encoding:'utf8',timeout:60000});const line=result.stdout?.split('\n').find(s=>s.startsWith('STAGE2B_UI=')),test=require('node:test');
 test('stage2b isolated offline Chromium harness completes',()=>{assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line);});
 for(const item of line?JSON.parse(line.slice(11)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
 const {app,BrowserWindow,session,ipcMain}=require('electron'),scratch=process.env.CD_DATA_DIR;assert.ok(scratch?.startsWith(temp+'/'));assert.equal(process.env.CD_HELPERS_FILE,path.join(scratch,'helpers.json'));for(const key of ['userData','sessionData','crashDumps'])app.setPath(key,path.join(scratch,key));setTimeout(()=>app.exit(1),55000).unref();
 app.whenReady().then(async()=>{session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!/^(data|blob):/.test(d.url)}));const win=new BrowserWindow({show:false,width:1280,height:1000,useContentSize:true,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});ipcMain.handle('s2b:shot',async(_e,name)=>{if(!shots)return;assert.match(name,/^[a-z0-9-]+$/);await new Promise(r=>setTimeout(r,200));fs.mkdirSync(shotDir,{recursive:true});fs.writeFileSync(path.join(shotDir,name+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());});try{await win.loadURL('data:text/html,<html><body></body></html>');console.log('STAGE2B_UI='+JSON.stringify(await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)},${JSON.stringify(scratch)})`)));app.exit(0);}catch(e){console.error(e);app.exit(1);}});
}
async function checks(root,scratch){
 const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),results=[];
 const tick=()=>new Promise(r=>setTimeout(r,0)),until=async fn=>{for(let n=0;n<100;n++){if(fn())return;await tick();}assert.ok(fn(),'DOM condition');};
 const read=file=>process.env.CD_R4_BASELINE==='1'&&!file.startsWith('node_modules/')?require('node:child_process').execFileSync('git',['show','HEAD:'+file],{cwd:root,encoding:'utf8'}):fs.readFileSync(path.join(root,file),'utf8');
 async function check(name,fn){try{await fn();results.push({name});}catch(e){results.push({name,error:e.stack||String(e)});}}
 function frame(kind){const frame=document.createElement('iframe');frame.style='position:fixed;inset:0;width:100%;height:100%;border:0';document.body.append(frame);const w=frame.contentWindow,html=read(kind==='desktop'?'src/renderer/index.html':'remote/web/index.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi,'').replace(/<link\b[^>]*>/g,'');w.document.open();w.document.write(html);w.document.close();const style=w.document.createElement('style');style.textContent=read('src/renderer/styles.css');w.document.head.append(style);Object.defineProperty(w.crypto,'randomUUID',{value:require('node:crypto').randomUUID});return {w,close:()=>frame.remove()};}
 const load=(w,file)=>w.eval('(function(module,exports,require){\n'+read(file)+'\n}).call(window,undefined,undefined,undefined);');
 async function desktop(name,fn){await check(name,async()=>{const f=frame('desktop'),{w}=f,handlers={},saved=[],sent=[];let helpers={enabled:true,agents:{},providers:[],customAgents:[]};
  const config={model:'sonnet',theme:'light',currentWorkspace:scratch,workspaces:[scratch],pinned:[],titles:{},permissionMode:'default',language:'zh'},api={setConfig:async p=>Object.assign(config,p),getHelpers:async()=>structuredClone(helpers),saveHelpers:async h=>{helpers=structuredClone(h);saved.push(helpers);return structuredClone(helpers);},getProviderPresets:async()=>[],detectAgents:async()=>({}),detectCustomAgents:async()=>({}),getProviderQuota:async()=>({kind:'unsupported'}),remoteStatus:async()=>({state:'off'}),listSessions:async()=>[],listTasks:async()=>[],send:async m=>{sent.push(m);return true;},remoteOut:()=>{},appActionInvalidate:()=>true,appInfo:async()=>({devMode:true,home:scratch}),setupCheck:async()=>({claude:{installed:true,loggedIn:true},node:{installed:true},mcp:{installed:true}})};
  w.api=new Proxy(api,{get:(o,k)=>k in o?o[k]:String(k).startsWith('on')?fn=>{handlers[k]=fn;return()=>{};}:()=>{throw Error('Unexpected API '+String(k));}});w.Panel={conversationChanged(){},finishTurn(){},enhance(){},getChanges:()=>[]};
  for(const file of ['src/renderer/i18n/zh.js','src/renderer/i18n/en.js','src/renderer/i18n/index.js','src/renderer/icons.js','src/renderer/logos.js','src/renderer/provider-usable.js','src/renderer/model-effort.js','node_modules/marked/lib/marked.umd.js','node_modules/dompurify/dist/purify.min.js','node_modules/@highlightjs/cdn-assets/highlight.min.js'])load(w,file);
  const source=read('src/renderer/app.js');w.eval(source.slice(0,source.lastIndexOf('  init().catch('))+'window.r4={state,openFirstSetup,openSetup,openOnboarding,openSettings,openCollab,newConversation,makeConv,activate,deleteSession,modelMenu,updateCliInfoUi};})();');const ui=w.r4;Object.assign(ui.state,{config,info:{home:scratch,devMode:true},helpers});
  const button=(text,scope=w.document)=>[...scope.querySelectorAll('button')].find(b=>b.textContent.trim()===text),click=async(text,scope)=>{const b=button(text,scope);assert.ok(b,'button '+text);b.click();await tick();};
  try{await fn({w,ui,api,config,handlers,saved,sent,button,click,getHelpers:()=>helpers,setHelpers:h=>{helpers=h;ui.state.helpers=h;},shot:async name=>{await require('electron').ipcRenderer.invoke('s2b:shot',name);}});}finally{f.close();}
 });}

 await desktop('VPS relay UI: TOFU confirmation, inspected plan, password and explicit desktop selection',async({w,click,button})=>{
  load(w,'src/vps-dialog.js');
  const actions=[];let picked;
  const invoke=async input=>{
    actions.push(input.action);
    if(input.action==='fingerprint'){assert(!input.password);return {hash:'fixture:123'};}
    if(input.action==='clear')return {};
    assert.equal(input.confirmed,'fixture:123');
    if(input.action==='inspect'){assert(!input.webPassword);return {summary:'fixture'};}
    assert.equal(input.webPassword.length,16);return {summary:'ok',relay:true,url:'wss://example.org/tt/ws/agent'};
  };
  w.openCrabVps({invoke,relay:true,selected:r=>{picked=r.url;},defaults:{host:'192.0.2.2'}});
  const dialog=w.document.querySelector('.vps-panel');
  assert.equal(dialog.querySelector('input').value,'192.0.2.2');
  await click('随机生成强密码',dialog);await click('读取指纹',dialog);
  assert(dialog.textContent.includes('fixture:123'));
  await click('确认指纹并只读检查',dialog);await click('确认部署或升级',dialog);
  assert(!picked);assert(button('复制网页密码',dialog));
  await click('填入远程控制',dialog);await until(()=>!dialog.isConnected);
  assert.equal(picked,'wss://example.org/tt/ws/agent');
  assert.deepEqual(actions,['fingerprint','inspect','apply','clear']);
 });
 await desktop('Beta wizard: isolated toggles, five optional installs and six mandatory checks',async({w,ui,api,click,button,config})=>{
  const steps=[];let ready=false;
  api.guardCheck=async()=>({gate:true,region:true,rtc:true,locked:true,language:ready,timezone:true});
  api.setupInstall=async ([id])=>{steps.push('install:'+id);return {[id]:{ok:true}};};
  api.setupLogin=async id=>{steps.push('login:'+id);return true;};
  api.getProviderPresets=async()=>['zhipu-cn','deepseek','moonshot-cn'].map(id=>({id,name:id}));
  ui.openFirstSetup();await tick();
  const doc=w.document,box=doc.querySelector('.first-setup input[type=checkbox]');
  assert.equal(box.checked,false);box.click();await tick();assert.equal(config.assistantsUseBuiltinProxy,true);
  await click('下一步');await until(()=>doc.querySelectorAll('.first-setup option').length===3);
  const rows=doc.querySelectorAll('.first-setup .set-card .set-row');assert.equal(rows.length,5);
  for(const row of rows){await click('安装',row);await click('登录',row);}
  assert.deepEqual(steps,['codebuddy','codex','agy','cursor','gemini'].flatMap(id=>['install:'+id,'login:'+id]));
  await click('下一步');assert.equal(doc.querySelectorAll('.guard-report>div').length,6);
  assert(button('下一步').disabled);ready=true;await click('重新检查');assert(!button('下一步').disabled);
  await click('下一步');assert(button('登录 Claude'));await click('稍后设置');
  assert.equal(config.onboardingDone,true);
 });
 const source=require(path.join(root,'src/setup-sources.js')).INSTALL_SOURCES;
 const fixture=()=>({
  node:{name:'Node.js',desc:'运行扩展和安装各种 CLI 需要它',essential:true,installed:true,version:'26.7.0'},
  claude:{name:'Claude CLI',desc:'Claude Code 本体；使用国产 API 无需 Claude 账号',essential:true,installed:true,version:'2.1.316',canLogin:true,loggedIn:true},
  mcp:{name:'扩展插件',desc:'电脑控制、Mac 自动化、浏览器控制',essential:true,installed:false,manual:{...source.mcp,command:"npm install --prefix '/fixture/tools/mcp-servers' computer-use-mcp@1.8.0 @steipete/macos-automator-mcp@0.4.7 @playwright/mcp@0.0.83"}},
  zcode:{name:'ZCode',desc:'智谱 GLM 编程套餐（需要先安装 ZCode 桌面版）',optional:true,installed:true},
  chrome:{name:'Google Chrome',desc:'浏览器控制扩展的运行环境',optional:true,installed:true},
  native:{name:'Mac 语音组件',desc:'系统识别、唤醒采集和插话识别',optional:true,installed:false,manual:source.native},
  whisper:{name:'Whisper 引擎',desc:'在本机把录音转成文字',optional:true,installed:true},
  wake:{name:'唤醒运行库和模型',desc:'贾维斯唤醒与停止口令（Apple 芯片、macOS 14 起）',optional:true,installed:false,manual:source.wake}
 });
 const row=(w,key)=>w.document.querySelector(`[data-setup-key="${key}"]`)||[...w.document.querySelectorAll(".ext-card")].find(n=>n.querySelector("b")?.textContent.startsWith(w.UII18n.t(fixture()[key].name)));
 for(const lang of ['zh','en']){
  await desktop('24 one Claude row retains login, update, version and live refresh: '+lang,async({w,ui,api,button,click})=>{
   w.UII18n.setLanguage(lang);api.agentModels=async()=>[];const status=fixture();api.setupCheck=async()=>status;api.setupLogin=async k=>{assert.equal(k,'claude');return {ok:true};};
   ui.state.cliUpdates={current:'2.1.316',phase:'idle'};await ui.openSetup();
   const titles=[...w.document.querySelectorAll('.modal b')].filter(n=>n.textContent.startsWith('Claude CLI'));assert.equal(titles.length,1,'Claude CLI must have one row');
   const cli=row(w,'claude');assert.ok(cli);assert.match(cli.textContent,/2\.1\.316/);assert.ok(button(lang==='zh'?'重新登录':'Sign in again',cli));assert.ok(button(lang==='zh'?'检查更新':'Check for updates',cli));
   const calls=[];api.cliUpdates=async kind=>{calls.push(kind);return {current:'2.1.316',latest:'2.1.317',available:true,phase:'idle'};};
   await click(lang==='zh'?'检查更新':'Check for updates',cli);assert.deepEqual(calls,['check']);assert.match(cli.textContent,/2\.1\.317/);assert.ok(button(lang==='zh'?'重新登录':'Sign in again',cli));
   ui.state.cliUpdates={current:'2.1.317',previous:'2.1.316',phase:'idle',launcherSupportsPin:true};ui.updateCliInfoUi();assert.match(cli.textContent,/2\.1\.317/);assert.doesNotMatch(cli.textContent,/2\.1\.316.*2\.1\.316/);assert.ok(button(lang==='zh'?'退回上一版':'Restore previous version',cli));
  });
  await desktop('25–26 manual instructions open on request, name official links and copy exact command: '+lang,async({w,ui,api,click,button,shot})=>{
   w.UII18n.setLanguage(lang);w.document.documentElement.dataset.theme='dark';api.agentModels=async()=>[];api.setupCheck=async()=>fixture();const opened=[],copied=[];api.open=async u=>{opened.push(u);return {ok:true};};api.copy=async s=>{copied.push(s);return true;};await ui.openSetup();
   assert.equal(w.document.querySelector('.setup-manual'),null,'Uninstalled must not expose commands by default');for(const theme of ['dark','light']){w.document.documentElement.dataset.theme=theme;await shot('default-'+lang+'-'+theme);}w.document.documentElement.dataset.theme='dark';
   await click(lang==='zh'?'手动下载':'Manual download',row(w,'mcp'));const mcp=row(w,'mcp');assert.ok(mcp.querySelector('.setup-manual'));assert.deepEqual(opened,[source.mcp.url]);
   for(const [zh,url]of [['电脑控制',source.mcp.source[0]],['Mac 自动化',source.mcp.source[1]],['浏览器控制',source.mcp.source[2]]]){await click(w.UII18n.t(zh),mcp);assert.equal(opened.at(-1),url);}
   assert.doesNotMatch(mcp.textContent,/官方下载页 [23]|Official download page [23]/);await click(lang==='zh'?'复制命令':'Copy command',mcp);assert.deepEqual(copied,[fixture().mcp.manual.command]);
   assert.ok(!row(w,'native').querySelector('.setup-manual'),'Other instructions remain collapsed');await shot('manual-'+lang);
  });
  await desktop('26 failed install expands recovery, successful retry clears it: '+lang,async({w,ui,api,click,button,shot})=>{
   w.UII18n.setLanguage(lang);w.document.documentElement.dataset.theme='light';api.agentModels=async()=>[];const status=fixture();api.setupCheck=async()=>status;
   api.setupInstall=async()=>({mcp:{ok:false,error:'没有写入权限，请检查应用数据目录的权限后重试。',manual:status.mcp.manual,log:'fixture permission diagnostic'}});
   await ui.openSetup();await click(lang==='zh'?'安装':'Install',row(w,'mcp'));await until(()=>!!row(w,'mcp')?.querySelector('[role="status"]'));const mcp=row(w,'mcp');assert.ok(mcp.querySelector('.setup-manual'));assert.match(mcp.textContent,lang==='zh'?/没有写入权限/:/Write access was denied/);assert.equal(mcp.querySelector('details').open,false);assert.equal(button(lang==='zh'?'安装':'Install',mcp).disabled,false);await shot('failure-'+lang);
   api.setupInstall=async()=>{status.mcp.installed=true;return {mcp:{ok:true}};};await click(lang==='zh'?'安装':'Install',mcp);await until(()=>row(w,'mcp')?.querySelector('.tag.ok'));assert.ok(!row(w,'mcp').querySelector('.setup-manual'));assert.ok(!row(w,'mcp').querySelector('[role="status"]'));
  });
  await desktop('27 required status and optional count have separate severity: '+lang,async({w,ui,api,shot,click})=>{
   w.UII18n.setLanguage(lang);api.agentModels=async()=>[];const status=fixture();status.mcp.installed=true;api.setupCheck=async()=>status;await ui.openSetup();let head=w.document.querySelector('.setup-head');assert.equal(head.classList.contains('needs-required'),false);assert.equal(head.querySelector('.accent'),null);assert.match(head.textContent,lang==='zh'?/必需组件已就绪 ✓ · 可选组件 2 个未安装/:/Required components ready ✓ · 2 optional components not installed/);
   for(const theme of ['dark','light']){w.document.documentElement.dataset.theme=theme;await shot('ready-'+lang+'-'+theme);}
   status.node.installed=false;await click(lang==='zh'?'我装好了，重新检测':'I installed it, check again');head=w.document.querySelector('.setup-head');assert.equal(head.classList.contains('needs-required'),true);assert.match(head.textContent,lang==='zh'?/必需组件 1 个未安装 · 可选组件 2 个未安装/:/1 required component.*2 optional component/);
  });
 }
 await desktop('28 app, browser, voice and CLI icons match their components',async({w,ui,api})=>{
  api.agentModels=async()=>[];api.setupCheck=async()=>fixture();await ui.openSetup();for(const [key,icon]of [['zcode','monitor'],['chrome','globe'],['native','mic'],['wake','mic'],['whisper','mic']]){const expected=w.document.createElement('span');expected.innerHTML=w.Icons[icon];assert.equal(row(w,key)?.querySelector('.ext-icon').innerHTML,expected.innerHTML);}
 });
 return results;
}
