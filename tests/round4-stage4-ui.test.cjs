'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const shots=process.argv.includes('--shots'),shotDir=require('node:path').join(require('node:os').tmpdir(), 'round4-stage4/shots');
const root=path.resolve(__dirname,'..'),temp=process.env.CD_TEST_TMP || require('node:os').tmpdir();
if(!process.versions.electron){
 fs.mkdirSync(temp,{recursive:true});const scratch=fs.mkdtempSync(path.join(temp,'stage4-ui-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),HOME:path.join(scratch,'home'),TMPDIR:scratch,XDG_CACHE_HOME:scratch,CLAUDE_CONFIG_DIR:path.join(scratch,'home','.claude')};fs.mkdirSync(env.HOME);delete env.ELECTRON_RUN_AS_NODE;
 const result=require('node:child_process').spawnSync(require('electron'),[__filename,...(shots?['--shots']:[])],{env,encoding:'utf8',timeout:60000});const line=result.stdout?.split('\n').find(s=>s.startsWith('STAGE4_UI=')),test=require('node:test');
 test('stage4 isolated offline Chromium harness completes',()=>{assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line);});
 for(const item of line?JSON.parse(line.slice(10)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
 const {app,BrowserWindow,session,ipcMain}=require('electron'),scratch=process.env.CD_DATA_DIR;assert.ok(scratch?.startsWith(temp+'/'));assert.equal(process.env.CD_HELPERS_FILE,path.join(scratch,'helpers.json'));for(const key of ['userData','sessionData','crashDumps'])app.setPath(key,path.join(scratch,key));setTimeout(()=>app.exit(1),55000).unref();
 app.whenReady().then(async()=>{session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!/^(data|blob):/.test(d.url)}));const win=new BrowserWindow({show:false,width:1280,height:1000,useContentSize:true,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});ipcMain.handle('s4:shot',async(_e,name)=>{if(!shots)return;assert.match(name,/^[a-z0-9-]+$/);await new Promise(r=>setTimeout(r,200));fs.mkdirSync(shotDir,{recursive:true});fs.writeFileSync(path.join(shotDir,name+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());});try{await win.loadURL('data:text/html,<html><body></body></html>');console.log('STAGE4_UI='+JSON.stringify(await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)},${JSON.stringify(scratch)})`)));app.exit(0);}catch(e){console.error(e);app.exit(1);}});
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
  const source=read('src/renderer/app.js');w.eval(source.slice(0,source.lastIndexOf('  init().catch('))+'window.r4={state,mentionRegistry,openExpertLibrary,openExtensions,openSetup,openOnboarding,openSettings,openCollab,newConversation,makeConv,activate,deleteSession,modelMenu,updateCliInfoUi};})();');const ui=w.r4;Object.assign(ui.state,{config,info:{home:scratch,devMode:true},helpers});
  const button=(text,scope=w.document)=>[...scope.querySelectorAll('button')].find(b=>b.textContent.trim()===text),click=async(text,scope)=>{const b=button(text,scope);assert.ok(b,'button '+text);b.click();await tick();};
  try{await fn({w,ui,api,config,handlers,saved,sent,button,click,getHelpers:()=>helpers,setHelpers:h=>{helpers=h;ui.state.helpers=h;},shot:async name=>{await require('electron').ipcRenderer.invoke('s4:shot',name);}});}finally{f.close();}
 });}


 for(const lang of ['zh','en'])await desktop('expert library categories, search, preview, install, @ and conflict: '+lang,async({w,ui,api,config,click,button,shot})=>{
  const lib=require(path.join(root,'src/expert-library')).createLibrary(path.join(scratch,'config-'+lang));
  api.getExpertLibrary=async()=>lib.list();api.setExpertLibrary=async input=>lib.set(input.id,input.enabled);
  config.language=lang;w.UII18n.setLanguage(lang);await ui.openExpertLibrary();
  const cards=()=>[...w.document.querySelectorAll('[data-library-id]')];assert.equal(cards().length,34);
  w.document.documentElement.dataset.theme='light';await shot('library-'+lang+'-light');w.document.documentElement.dataset.theme='dark';await shot('library-'+lang+'-dark');w.document.documentElement.dataset.theme='light';
  const category=w.document.querySelector('[data-library-category]'),search=w.document.querySelector('[data-library-search]');assert.equal(category.options.length,8);
  category.value='投资分析';category.dispatchEvent(new w.Event('change'));await tick();assert.equal(cards().length,3);assert.match(w.document.querySelector('.expert-library').textContent,lang==='zh'?/不构成投资建议/:/not investment advice/);await shot('investment-'+lang);
  category.value='法律';category.dispatchEvent(new w.Event('change'));await tick();assert.equal(cards().length,4);assert.match(w.document.querySelector('.expert-library').textContent,lang==='zh'?/不替代执业律师/:/not a substitute for a licensed lawyer/);for(const c of cards())assert.ok(c.scrollWidth<=c.clientWidth+1,'card overflows: '+c.scrollWidth+'/'+c.clientWidth);await shot('legal-'+lang);
  category.value='';category.dispatchEvent(new w.Event('change'));search.value=lang==='zh'?'代码审查':'Code reviewer';search.dispatchEvent(new w.Event('input'));await tick();assert.equal(cards().length,1);
  await click(lang==='zh'?'查看说明':'View details',cards()[0]);assert.match(w.document.querySelector('[data-library-preview]').textContent,/工作流程/);await shot('preview-'+lang);
  const masks=w.document.querySelectorAll('.modal-mask');masks[masks.length-1].querySelector('.modal-head button').click();await tick();
  await click(lang==='zh'?'启用':'Enable',cards()[0]);await until(()=>cards()[0].textContent.includes(lang==='zh'?'已启用':'Enabled'));
  const mention=ui.mentionRegistry().find(x=>x.token===w.UII18n.t('代码审查'));assert.ok(mention);assert.match(mention.directive,/crab-review/);assert.ok(structuredClone(mention));await shot('enabled-'+lang);
  await click(lang==='zh'?'停用':'Disable',cards()[0]);await until(()=>cards()[0].textContent.includes(lang==='zh'?'未启用':'Disabled'));assert.ok(!ui.mentionRegistry().some(x=>x.token===w.UII18n.t('代码审查')));
  api.setExpertLibrary=async()=>({ok:false,code:'LIBRARY_CONFLICT'});await click(lang==='zh'?'启用':'Enable',cards()[0]);await until(()=>w.document.querySelector('[role=alert]').textContent.includes(lang==='zh'?'保留':'preserved'));assert.ok(!ui.mentionRegistry().some(x=>x.token===w.UII18n.t('代码审查')));await shot('conflict-'+lang);
  search.value='no-match-xyz';search.dispatchEvent(new w.Event('input'));await tick();assert.equal(cards().length,0);assert.match(w.document.querySelector('.expert-library').textContent,lang==='zh'?/没有匹配/:/No matching/);
  search.value='';search.dispatchEvent(new w.Event('input'));await tick();assert.equal(cards().length,34);
  if(lang==='en'){for(const c of cards()){const summary=c.querySelector('.library-summary');assert.ok(!/[\u3400-\u9fff]/.test(summary.textContent),summary.textContent);}}
  const beforeLanguage=search.value;w.UII18n.setLanguage(lang==='zh'?'en':'zh');await tick();assert.equal(search.value,beforeLanguage);assert.equal(cards().length,34);w.UII18n.setLanguage(lang);await tick();
  const types=w.document.querySelector('[aria-label="'+w.UII18n.t('内容类型')+'"]');types.value='skill';types.dispatchEvent(new w.Event('change'));await tick();assert.equal(cards().length,12);await shot('skills-'+lang);
 });
 await desktop('refresh ownership after a failed install instead of showing stale disabled state',async({w,ui,api,click,button})=>{
  const rootDir=path.join(scratch,'late-conflict'),lib=require(path.join(root,'src/expert-library')).createLibrary(rootDir);
  api.getExpertLibrary=async()=>lib.list();api.setExpertLibrary=async input=>{try{return lib.set(input.id,input.enabled);}catch(e){return {ok:false,code:e.message};}};
  await ui.openExpertLibrary();const item=lib.list()[0],file=path.join(rootDir,item.file);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'late user file');
  const card=()=>w.document.querySelector('[data-library-id="'+item.id+'"]');await click('启用',card());await until(()=>card().textContent.includes('文件冲突，已保留'));assert.ok(button('启用',card()).disabled);assert.equal(fs.readFileSync(file,'utf8'),'late user file');
 });
 await desktop('preserved user native agents and skills remain selectable with @',async({w,ui,api,config})=>{
  const lib=require(path.join(root,'src/expert-library')).createLibrary(path.join(scratch,'user-mentions'));const items=lib.list();
  const agent=items.find(x=>x.id==='crab-review'),skill=items.find(x=>x.id==='crab-translation');
  api.getExpertLibrary=async()=>items.map(x=>({...x,status:[agent.id,skill.id].includes(x.id)?'conflict':'disabled'}));
  config.cliInfo={agents:[agent.id],skills:[skill.id]};await ui.openExpertLibrary();
  const native=ui.mentionRegistry();assert.ok(native.some(x=>x.token===agent.id),'preserved agent @ remains');assert.ok(native.some(x=>x.token===skill.id),'preserved skill @ remains');
  ui.state.expertLibrary=items.map(x=>({...x,status:[agent.id,skill.id].includes(x.id)?'enabled':'disabled'}));
  const owned=ui.mentionRegistry();assert.ok(!owned.some(x=>x.token===agent.id));assert.ok(!owned.some(x=>x.token===skill.id));assert.ok(owned.some(x=>x.token===w.UII18n.t(agent.title)));assert.ok(owned.some(x=>x.token===w.UII18n.t(skill.title)));
 });
 return results;
}
