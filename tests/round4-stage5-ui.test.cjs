'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const shots=process.argv.includes('--shots'),shotDir=require('node:path').join(require('node:os').tmpdir(), 'round4-stage5/')+(process.env.CD_R4_BASELINE==='1'?'before':'shots');
const root=path.resolve(__dirname,'..'),temp=process.env.CD_TEST_TMP || require('node:os').tmpdir();
if(!process.versions.electron){
 fs.mkdirSync(temp,{recursive:true});const scratch=fs.mkdtempSync(path.join(temp,'stage5-ui-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),HOME:path.join(scratch,'home'),TMPDIR:scratch,XDG_CACHE_HOME:scratch,CLAUDE_CONFIG_DIR:path.join(scratch,'home','.claude')};fs.mkdirSync(env.HOME);delete env.ELECTRON_RUN_AS_NODE;
 const result=require('node:child_process').spawnSync(require('electron'),[__filename,...(shots?['--shots']:[])],{env,encoding:'utf8',timeout:60000});const line=result.stdout?.split('\n').find(s=>s.startsWith('STAGE5_UI=')),test=require('node:test');
 test('stage5 isolated offline Chromium harness completes',()=>{assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line);});
 for(const item of line?JSON.parse(line.slice(10)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
 const {app,BrowserWindow,session,ipcMain}=require('electron'),scratch=process.env.CD_DATA_DIR;assert.ok(scratch?.startsWith(temp+'/'));assert.equal(process.env.CD_HELPERS_FILE,path.join(scratch,'helpers.json'));for(const key of ['userData','sessionData','crashDumps'])app.setPath(key,path.join(scratch,key));setTimeout(()=>app.exit(1),55000).unref();
 app.whenReady().then(async()=>{session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!/^(data|blob):/.test(d.url)}));const win=new BrowserWindow({show:false,width:1280,height:1000,useContentSize:true,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});ipcMain.handle('s5:shot',async(_e,name)=>{if(!shots)return;assert.match(name,/^[a-z0-9-]+$/);await new Promise(r=>setTimeout(r,200));fs.mkdirSync(shotDir,{recursive:true});fs.writeFileSync(path.join(shotDir,name+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());});try{await win.loadURL('data:text/html,<html><body></body></html>');console.log('STAGE5_UI='+JSON.stringify(await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)},${JSON.stringify(scratch)})`)));app.exit(0);}catch(e){console.error(e);app.exit(1);}});
}
async function checks(root,scratch){
 const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),results=[];
 const tick=()=>new Promise(r=>setTimeout(r,0)),until=async fn=>{for(let n=0;n<100;n++){if(fn())return;await tick();}assert.ok(fn(),'DOM condition');};
 const read=file=>process.env.CD_R4_BASELINE==='1'&&!file.startsWith('node_modules/')?require('node:child_process').execFileSync('git',['show','HEAD:'+file],{cwd:root,encoding:'utf8'}):fs.readFileSync(path.join(root,file),'utf8');
 async function check(name,fn){try{await fn();results.push({name});}catch(e){results.push({name,error:e.stack||String(e)});}}
 function frame(kind){const frame=document.createElement('iframe');frame.style='position:fixed;inset:0;width:100%;height:100%;border:0';document.body.append(frame);const w=frame.contentWindow,html=read(kind==='desktop'?'src/renderer/index.html':'remote/web/index.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi,'').replace(/<link\b[^>]*>/g,'');w.document.open();w.document.write(html);w.document.close();const style=w.document.createElement('style');style.textContent=read('src/renderer/styles.css');w.document.head.append(style);Object.defineProperty(w.crypto,'randomUUID',{value:require('node:crypto').randomUUID});return {w,close:()=>frame.remove()};}
 const load=(w,file)=>w.eval('(function(module,exports,require){\n'+read(file)+'\n}).call(window,undefined,undefined,undefined);');
 async function desktop(name,fn){await check(name,async()=>{const f=frame('desktop'),{w}=f,handlers={},saved=[],sent=[];let helpers={enabled:true,agents:{},providers:[],customAgents:[]};
  const config={model:'sonnet',theme:'light',currentWorkspace:scratch,workspaces:[scratch],pinned:[],titles:{},permissionMode:'default',language:'zh'},api={appActionInvoke:undefined,setConfig:async p=>Object.assign(config,p),getHelpers:async()=>structuredClone(helpers),saveHelpers:async h=>{helpers=structuredClone(h);saved.push(helpers);return structuredClone(helpers);},getProviderPresets:async()=>[],detectAgents:async()=>({}),detectCustomAgents:async()=>({}),getProviderQuota:async id=>({providerId:id,providerName:'DeepSeek',kind:'unsupported'}),remoteStatus:async()=>({state:'off'}),listSessions:async()=>[],listTasks:async()=>[],send:async m=>{sent.push(m);return true;},remoteOut:()=>{},appActionInvalidate:()=>true,appInfo:async()=>({devMode:true,home:scratch}),setupCheck:async()=>({claude:{installed:true,loggedIn:true},node:{installed:true},mcp:{installed:true}})};
  w.api=new Proxy(api,{get:(o,k)=>k in o?o[k]:String(k).startsWith('on')?fn=>{handlers[k]=fn;return()=>{};}:()=>{throw Error('Unexpected API '+String(k));}});w.Panel={toolChanged(){},conversationChanged(){},finishTurn(){},enhance(){},getChanges:()=>[]};
  for(const file of ['src/renderer/i18n/zh.js','src/renderer/i18n/en.js','src/renderer/i18n/index.js','src/renderer/icons.js','src/renderer/logos.js','src/renderer/provider-usable.js','src/renderer/model-effort.js','node_modules/marked/lib/marked.umd.js','node_modules/dompurify/dist/purify.min.js','node_modules/@highlightjs/cdn-assets/highlight.min.js'])load(w,file);
  const source=read('src/renderer/app.js');w.eval(source.slice(0,source.lastIndexOf('  init().catch('))+'window.r4={state,mentionRegistry,sendMessage,renderComposer,autoSetupCheck,openExpertLibrary,openExtensions,openSetup,openOnboarding,openSettings,openCollab,newConversation,makeConv,activate,deleteSession,modelMenu,updateCliInfoUi};})();');const ui=w.r4;Object.assign(ui.state,{config,info:{home:scratch,devMode:true},helpers});
  const button=(text,scope=w.document)=>[...scope.querySelectorAll('button')].find(b=>b.textContent.trim()===text),click=async(text,scope)=>{const b=button(text,scope);assert.ok(b,'button '+text);b.click();await tick();};
  try{await fn({w,ui,api,config,handlers,saved,sent,button,click,getHelpers:()=>helpers,setHelpers:h=>{helpers=h;ui.state.helpers=h;},shot:async name=>{await require('electron').ipcRenderer.invoke('s5:shot',name);}});}finally{f.close();}
 });}



 for(const lang of ['zh','en']) {
  await desktop('settings has a single CLI update card: '+lang,async({w,ui,config,api,shot})=>{
   w.UII18n.setLanguage(lang);config.language=lang;api.cliUpdates=async()=>({current:'2.1.316',phase:'idle'});
   await ui.openSettings();await shot('settings-top-'+lang);w.document.querySelector('[data-cli-updates]').scrollIntoView();await shot('settings-cli-'+lang);assert.equal(w.document.querySelectorAll('[data-cli-updates]').length,1);
  });
  await desktop('a missing CLI is not labeled ready in settings: '+lang,async({w,ui,shot})=>{
   w.UII18n.setLanguage(lang);ui.state.cliUpdates={current:null,phase:'idle'};await ui.openSettings();const card=w.document.querySelector('[data-cli-updates]');card.scrollIntoView();await shot('missing-cli-'+lang);assert.doesNotMatch(card.textContent,lang==='zh'?/已就绪/:/Ready/);assert.match(card.textContent,lang==='zh'?/环境与登录/:/Environment/);
  });
  await desktop('manual model ID ignores IME Enter and rejects duplicates: '+lang,async({w,ui,setHelpers,click,saved,shot})=>{
   w.UII18n.setLanguage(lang);setHelpers({enabled:true,agents:{},providers:[{id:'p',name:'DeepSeek',protocol:'openai',baseUrl:'https://api.deepseek.com',apiKey:'synthetic-not-a-real-key',models:[{id:'deepseek-chat',kind:'chat',enabled:true}]}]});
   await ui.openCollab();await until(()=>w.document.querySelector('.add-model input'));const input=w.document.querySelector('.add-model input');input.value='deepseek-';
   input.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',isComposing:true,keyCode:229,bubbles:true}));await new Promise(r=>setTimeout(r,25));assert.equal(saved.length,0,'composition must not create partial model');
   input.value='deepseek-chat';input.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await new Promise(r=>setTimeout(r,25));assert.equal(w.document.querySelectorAll('.mchip').length,1,'duplicate ID must not create ambiguous models');w.document.querySelector('.prov-card').scrollIntoView();await shot('domestic-models-'+lang);
  });
  await desktop('duplicate manual model ID is rejected without changing its type: '+lang,async({w,ui,setHelpers,click,saved,shot})=>{
   w.UII18n.setLanguage(lang);setHelpers({enabled:true,agents:{},providers:[{id:'p',name:'DeepSeek',protocol:'openai',baseUrl:'https://api.deepseek.com',apiKey:'synthetic-not-a-real-key',models:[{id:'deepseek-chat',kind:'chat',enabled:false}]}]});
   await ui.openCollab();await until(()=>w.document.querySelector('.add-model input'));const input=w.document.querySelector('.add-model input');input.value='deepseek-chat';input.dispatchEvent(new w.Event('input'));await click(w.UII18n.t('添加'),w.document.querySelector('.add-model'));assert.equal(saved.length,0);assert.equal(w.document.querySelectorAll('.mchip').length,1);assert.equal(w.document.querySelector('.mchip').classList.contains('off'),true);w.document.querySelector('.prov-card').scrollIntoView();await shot('duplicate-model-'+lang);
  });
  await desktop('domestic onboarding keeps failed required installation in front: '+lang,async({w,ui,api,click,shot})=>{
   w.UII18n.setLanguage(lang);api.setupCheck=async()=>({node:{name:'Node.js',essential:true,installed:false},claude:{name:'Claude CLI',essential:true,installed:false,loggedIn:false},mcp:{name:'扩展插件',essential:true,installed:false}});api.setupInstall=async()=>({node:{ok:false,error:'安装没有完成。请重试，或按手动下载说明安装。'}});
   ui.openOnboarding();await click(w.UII18n.t('开始了解'));[...w.document.querySelectorAll('.ob-choice')].find(button=>button.textContent.includes(w.UII18n.t('用国产模型 API'))).click();await until(()=>w.document.querySelector('.setup-failure'));await new Promise(r=>setTimeout(r,40));await shot('onboarding-install-failure-'+lang);assert.equal(w.document.querySelectorAll('.modal-mask').length,1,'Failed setup must not be buried under collaboration settings');
  });
  await desktop('successful domestic onboarding opens the visible add-service controls without asking for Claude login: '+lang,async({w,ui,api,click,shot})=>{
   w.UII18n.setLanguage(lang);api.setupCheck=async()=>({node:{installed:true},claude:{installed:true,loggedIn:false},mcp:{installed:true}});api.setupLogin=async()=>assert.fail('domestic users must not need a Claude account');ui.openOnboarding();await click(w.UII18n.t('开始了解'));[...w.document.querySelectorAll('.ob-choice')].find(button=>button.textContent.includes(w.UII18n.t('用国产模型 API'))).click();await until(()=>w.document.querySelector('.prov-list'));await new Promise(r=>setTimeout(r,40));
   const group=w.document.querySelector('.prov-list').closest('.set-group'),box=group.querySelector('.group-head').getBoundingClientRect(),container=w.document.querySelector('.modal-body').getBoundingClientRect();await shot('domestic-first-service-'+lang);assert.ok(box.top>=container.top-1&&box.bottom<=container.bottom-1,'API controls should be visible immediately after choosing domestic API');
  });
  await desktop('domestic chat retries an API failure and shows assistant and collaboration results: '+lang,async({w,ui,api,config,handlers,sent,shot})=>{
   w.UII18n.setLanguage(lang);config.model='ext:p/deepseek-chat';const c=ui.newConversation();api.send=async()=>({error:'HTTP 401'});const input=w.document.querySelector('#input');input.value='本地合成聊天测试';await ui.sendMessage();assert.equal(c.running,false);assert.match(c.thread.textContent,/401/);await shot('desktop-chat-error-'+lang);
   api.send=async m=>{sent.push(m);return true;};input.value='已修正配置，再试一次';await ui.sendMessage();assert.equal(c.running,true);
   handlers.onEvent({convKey:c.key,msg:{type:'assistant',message:{id:'fixture-answer',model:'deepseek-chat',content:[{type:'text',text:'本地合成回复：可以继续聊天。'},{type:'tool_use',id:'fixture-tool',name:'mcp__helpers__ask_model',input:{model:'deepseek-chat',prompt:'本地合成协作任务'}}]}}});
   handlers.onEvent({convKey:c.key,msg:{type:'user',message:{content:[{type:'tool_result',tool_use_id:'fixture-tool',content:'本地合成协作结果'}]}}});
   handlers.onEvent({convKey:c.key,msg:{type:'result',subtype:'success',duration_ms:20,total_cost_usd:0}});assert.equal(c.running,false);assert.match(c.thread.textContent,/本地合成回复/);assert.equal(sent[0].opts.cwd,scratch);assert.equal(c.modelRef,'ext:p/deepseek-chat');await shot('desktop-chat-success-'+lang);
  });
  await desktop('domestic provider, failed connection recovery, MCP, experts and setup: '+lang,async({w,ui,api,setHelpers,click,shot,config})=>{
   w.UII18n.setLanguage(lang);config.language=lang;api.agentModels=async()=>[];
   const st={node:{name:'Node.js',essential:true,installed:false},claude:{name:'Claude CLI',essential:true,installed:false,canLogin:true,loggedIn:false},mcp:{name:'扩展插件',essential:true,installed:false}};
   api.setupCheck=async()=>st;api.setupInstall=async()=>Object.fromEntries(Object.entries(st).map(([k,s])=>[k,{ok:false,error:'安装没有完成。请重试，或按手动下载说明安装。'}]));
   await ui.openSetup(true,{skipClaudeLogin:true,essentialOnly:true});await shot('new-mac-install-failure-'+lang);assert.equal(w.document.querySelectorAll('.setup-failure').length,3);
   w.document.querySelectorAll('.modal-mask').forEach(n=>n.remove());
   setHelpers({enabled:true,agents:{},extensions:{},customMcp:[],providers:[{id:'p',name:'DeepSeek',protocol:'openai',baseUrl:'https://api.deepseek.com',apiKey:'synthetic-not-a-real-key',models:[{id:'deepseek-chat',kind:'chat',enabled:true}]}]});
   api.listModels=async()=>({ok:false,error:'HTTP 401'});await ui.openCollab();await until(()=>w.document.querySelector('.prov-card'));const card=w.document.querySelector('.prov-card');await click(w.UII18n.t('测试'),card);assert.match(card.querySelector('.prov-status').textContent,/401/);assert.equal(card.querySelector('.prov-status').classList.contains('err'),true);card.scrollIntoView();await shot('api-error-'+lang);
   api.listModels=async()=>({ok:true,models:[{id:'deepseek-chat',kind:'chat'}],toolSupport:true});await click(w.UII18n.t('测试'),card);assert.equal(card.querySelector('.prov-status').classList.contains('ok'),true);card.scrollIntoView();await shot('api-recovered-'+lang);
   w.document.querySelectorAll('.modal-mask').forEach(n=>n.remove());await ui.openSettings();const row=[...w.document.querySelectorAll('.set-row')].find(n=>n.querySelector('b')?.textContent===w.UII18n.t('默认模型'));const select=row.querySelector('select');select.value='ext:p/deepseek-chat';select.dispatchEvent(new w.Event('change'));await tick();assert.equal(config.model,'ext:p/deepseek-chat');await shot('default-domestic-'+lang);
   w.document.querySelectorAll('.modal-mask').forEach(n=>n.remove());api.getOfficialMcp=async()=>[];api.getExtensions=async()=>({});await ui.openExtensions();await shot('extensions-'+lang);
   w.document.querySelectorAll('.modal-mask').forEach(n=>n.remove());api.getExpertLibrary=async()=>require(path.join(root,'src/expert-library')).createLibrary(path.join(scratch,'experts-'+lang)).list();await ui.openExpertLibrary();await shot('experts-'+lang);assert.equal(w.document.querySelectorAll('[data-library-id]').length,34);
  });
 }
 return results;
}
