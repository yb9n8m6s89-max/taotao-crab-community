'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),temp=(process.env.CD_TEST_TMP || require('node:os').tmpdir());
if(!process.versions.electron){
  fs.mkdirSync(temp,{recursive:true});const scratch=fs.mkdtempSync(path.join(temp,'c5-ui-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),TMPDIR:scratch,XDG_CACHE_HOME:scratch};delete env.ELECTRON_RUN_AS_NODE;
  const result=require('node:child_process').spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:60000});
  const line=result.stdout?.split('\n').find(s=>s.startsWith('TITLE_RESULTS=')),test=require('node:test');
  test('C5 isolated desktop title harness completes',()=>{assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line);});
  for(const item of line?JSON.parse(line.slice(14)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
  const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_DATA_DIR;
  if(!scratch?.startsWith(temp+'/'))throw Error('isolated data required');app.setPath('userData',scratch);app.setPath('sessionData',scratch);app.setPath('crashDumps',path.join(scratch,'crashes'));
  setTimeout(()=>app.exit(1),50000).unref();
  app.whenReady().then(async()=>{
    session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:!/^(file|data|blob):/.test(details.url)}));
    const win=new BrowserWindow({show:false,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});
    try{await win.loadURL('data:text/html,<html><body></body></html>');const results=await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)},${JSON.stringify(scratch)})`);console.log('TITLE_RESULTS='+JSON.stringify(results));app.exit(0);}catch(error){console.error(error);app.exit(1);}
  });
}
async function checks(root,scratch){
  const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),results=[];
  async function check(name,run){
    const frame=document.createElement('iframe');document.body.append(frame);const w=frame.contentWindow;
    const html=fs.readFileSync(path.join(root,'src/renderer/index.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi,'');w.document.open();w.document.write(html);w.document.close();
    Object.defineProperty(w.crypto,'randomUUID',{value:require('node:crypto').randomUUID});
    const handlers={},sent=[],outbound=[],config={model:'sonnet',currentWorkspace:scratch,workspaces:[scratch],pinned:[],titles:{},permissionMode:'default',theme:'light',openingEnabled:true,openingPrompt:'PRIVATE_OPENING'};
    const api={send:async value=>{sent.push(value);return true;},remoteOut:value=>outbound.push(value),setConfig:async patch=>Object.assign(config,patch),appActionInvalidate:()=>true,listSessions:async()=>[],getProviderQuota:async id=>({providerId:id,kind:'unsupported'})};
    w.api=new Proxy(api,{get:(obj,key)=>key in obj?obj[key]:String(key).startsWith('on')?(fn)=>{handlers[key]=fn;return()=>{};}:()=>{throw Error('Unexpected '+String(key));}});w.Panel={conversationChanged(){},finishTurn(){},enhance(){},getChanges:()=>[]};
    for(const file of ['src/renderer/icons.js','src/renderer/logos.js','src/renderer/model-effort.js','node_modules/marked/lib/marked.umd.js','node_modules/dompurify/dist/purify.min.js','node_modules/@highlightjs/cdn-assets/highlight.min.js','src/renderer/task-history.js'])w.eval(fs.readFileSync(path.join(root,file),'utf8'));
    let source=fs.readFileSync(path.join(root,'src/renderer/app.js'),'utf8');source=source.slice(0,source.lastIndexOf('  init().catch('))+`window.titleUI={state,makeConv,activate,newConversation,sendMessage,handleEvent,pushRemoteState};})();`;
    try{w.eval(source);const ui=w.titleUI;Object.assign(ui.state,{config,helpers:{providers:[]},info:{home:scratch,devMode:true}});await run({w,ui,api,config,handlers,sent,outbound});results.push({name});}catch(e){results.push({name,error:e.stack||String(e)});}finally{frame.remove();}
  }
  await check('C5 both send branches provide only raw title text or attachment names',async({w,ui,sent})=>{
    ui.newConversation();w.document.querySelector('#input').value='整理项目';ui.state.attachments=[{name:'notes.txt',path:'/PRIVATE_PATH/notes.txt'}];await ui.sendMessage();assert.equal(sent[0].titleSeed,'整理项目');assert.match(sent[0].content.at(-1).text,/PRIVATE_OPENING/);assert.match(sent[0].content.at(-1).text,/PRIVATE_PATH/);
    ui.state.attachments=[{name:'图片.png',path:'/PRIVATE_PATH/picture.png'}];await ui.sendMessage();assert.equal(sent[1].titleSeed,'图片.png');assert.ok(!JSON.stringify(sent.map(x=>x.titleSeed)).includes('PRIVATE'));
  });
  await check('C5 title event changes only safe title metadata and remote state',async({w,ui,handlers,outbound})=>{
    const c=ui.makeConv({key:'key',sessionId:'sid',title:'原题'});ui.state.sessions=[{id:'sid',cwd:c.cwd,title:'原题',mtime:Date.now()}];ui.activate(c.key);c.thread.textContent='正文不可改变';c.permissionMode='default';const revision=c.contentRevision;
    handlers.onEvent({convKey:c.key,msg:{type:'app_title',title:'项目 · <img src=x onerror=alert(1)>',sessionId:'sid'}});
    assert.equal(c.contentRevision,revision);assert.equal(c.permissionMode,'default');assert.equal(c.thread.textContent,'正文不可改变');assert.equal(w.document.querySelector('#conv-list img'),null);assert.match(w.document.querySelector('#conv-list').textContent,/<img/);
    ui.pushRemoteState();await new Promise(r=>setTimeout(r,330));assert.equal(outbound.filter(x=>x.t==='state').at(-1).convs.find(x=>x.key==='key').title,c.title);
  });
  await check('C5 a broadcast title finds the matching local session without crossing conversations',async({ui,handlers})=>{
    const a=ui.makeConv({key:'local-a',sessionId:'same',title:'A'}),b=ui.makeConv({key:'local-b',sessionId:'other',title:'B'});
    handlers.onEvent({convKey:'other-window',msg:{type:'app_title',sessionId:'same',title:'项目 · 新标题'}});assert.equal(a.title,'项目 · 新标题');assert.equal(b.title,'B');
    handlers.onEvent({convKey:'missing',msg:{type:'app_title',sessionId:'unknown',title:'禁止串入'}});assert.equal(b.title,'B');
    handlers.onEvent({convKey:'local-b',msg:{type:'app_title',sessionId:'same',title:'错配事件'}});assert.equal(b.title,'B');
  });
  await check('C5 copied session IDs stay isolated by workspace in broadcast and keyed title events',async({ui,handlers})=>{
    const a=ui.makeConv({key:'copy-a',sessionId:'copied-id',cwd:'/work/a',title:'A'}),b=ui.makeConv({key:'copy-b',sessionId:'copied-id',cwd:'/work/b',title:'B'});
    handlers.onEvent({convKey:'other-window',msg:{type:'app_title',sessionId:'copied-id',cwd:'/work/b',title:'B的新标题'}});
    assert.equal(a.title,'A');assert.equal(b.title,'B的新标题');
    handlers.onEvent({convKey:a.key,msg:{type:'app_title',sessionId:'copied-id',cwd:'/work/b',title:'禁止串入'}});assert.equal(a.title,'A');
    handlers.onEvent({convKey:a.key,msg:{type:'app_title',sessionId:'copied-id',title:'兼容旧事件'}});assert.equal(a.title,'兼容旧事件');
  });
  await check('C5 title metadata preserves the current reading position without scrolling',async({w,ui,handlers})=>{
    const c=ui.makeConv({key:'reading',sessionId:'reading-id',title:'原题'});ui.activate(c.key);
    const viewport=w.document.querySelector('#viewport');let position=175,writes=0;
    Object.defineProperties(viewport,{scrollTop:{get:()=>position,set:value=>{writes++;position=value;}},scrollHeight:{value:2000}});ui.state.stick=true;
    handlers.onEvent({convKey:c.key,msg:{type:'app_title',sessionId:c.sessionId,cwd:c.cwd,title:'新标题'}});
    assert.equal(position,175);assert.equal(writes,0);assert.equal(c.title,'新标题');
  });
  await check('C5 handwritten titles and stored overrides always beat generated titles',async({ui,config,handlers})=>{
    const a=ui.makeConv({key:'a',sessionId:'sa',title:'手改A'});a.customTitle=true;config.titles.sb='手改B';const b=ui.makeConv({key:'b',sessionId:'sb',title:'手改B'});
    for(const [key,sid] of [['a','sa'],['b','sb']])handlers.onEvent({convKey:key,msg:{type:'app_title',sessionId:sid,title:'模型标题'}});
    assert.equal(a.title,'手改A');assert.equal(b.title,'手改B');
    const early=ui.makeConv({key:'early',title:'尚未初始化'});config.titles.future='手改C';handlers.onEvent({convKey:'early',msg:{type:'app_title',sessionId:'future',title:'不得覆盖'}});assert.notEqual(early.title,'不得覆盖');
  });
  return results;
}
