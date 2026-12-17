'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),temp=(process.env.CD_TEST_TMP || require('node:os').tmpdir());
const mode=process.argv.includes('--fixture')?'fixture':process.argv.includes('--shots')?'shots':'';
if(!process.versions.electron){
  fs.mkdirSync(temp,{recursive:true});const scratch=fs.mkdtempSync(path.join(temp,'c3-ui-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),TMPDIR:scratch,XDG_CACHE_HOME:scratch};delete env.ELECTRON_RUN_AS_NODE;
  const result=require('node:child_process').spawnSync(require('electron'),[__filename,...(mode?['--'+mode]:[])],{env,encoding:mode==='fixture'?undefined:'utf8',...(mode==='fixture'?{stdio:'inherit'}:{timeout:60000})});
  if(mode==='fixture')process.exit(result.status??1);
  const line=result.stdout?.split('\n').find(s=>s.startsWith('C3_RESULTS='));const test=require('node:test');
  test('C3 isolated desktop harness completes',()=>{assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line);});
  for(const item of line?JSON.parse(line.slice(11)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
  const {app,BrowserWindow,session}=require('electron');const scratch=process.env.CD_DATA_DIR;
  if(!scratch?.startsWith(temp+'/'))throw Error('isolated data required');app.setPath('userData',scratch);app.setPath('sessionData',scratch);app.setPath('crashDumps',path.join(scratch,'crashes'));
  if(mode!=='fixture')setTimeout(()=>app.exit(1),50000).unref();
  app.whenReady().then(async()=>{
    session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:!/^(file|data|blob):/.test(details.url)}));
    const win=new BrowserWindow({show:mode==='fixture',width:1200,height:900,useContentSize:true,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});
    try{
      await win.loadURL('data:text/html,<html><body></body></html>');const results=await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)},${JSON.stringify(scratch)},${JSON.stringify(mode)})`);console.log('C3_RESULTS='+JSON.stringify(results));
      if(mode==='fixture'){win.on('closed',()=>app.quit());return;}
      if(mode==='shots'){await new Promise(r=>setTimeout(r,180));fs.mkdirSync('/Volumes/缓存盘/Claude/tmp/shots',{recursive:true});fs.writeFileSync('/Volumes/缓存盘/Claude/tmp/shots/c3-all-workspaces.png',(await win.webContents.capturePage()).toPNG());}
      app.exit(0);
    }catch(error){console.error(error);app.exit(1);}
  });
}
async function checks(root,scratch,mode){
  const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),results=[];
  const deferred=()=>{let resolve,reject;const promise=new Promise((ok,no)=>{resolve=ok;reject=no;});return{promise,resolve,reject};};
  const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
  async function check(name,run){
    const frame=document.createElement('iframe');frame.style.cssText=mode?'position:fixed;inset:0;width:100%;height:100%;border:0':'width:1200px;height:850px';document.body.append(frame);const w=frame.contentWindow;
    const html=fs.readFileSync(path.join(root,'src/renderer/index.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi,'');w.document.open();w.document.write(html);w.document.close();
    const css=w.document.createElement('style');css.textContent=fs.readFileSync(path.join(root,'src/renderer/styles.css'),'utf8');w.document.head.append(css);
    const handlers={},calls=[],config={model:'sonnet',currentWorkspace:'/a',workspaces:['/a','/b'],pinned:[],titles:{},permissionMode:'default',theme:'light'};
    const api={appActionInvoke:undefined,appActionInvalidate:()=>true,setConfig:async patch=>Object.assign(config,patch),listSessions:async cwd=>[{id:cwd.slice(1),title:'历史 '+cwd,mtime:Date.now()}],listTasks:async()=>[],focusTask:async key=>{calls.push(['focusTask',key]);return true;},loadSession:async(cwd,id)=>{calls.push(['loadSession',cwd,id]);return[];},remoteOut:()=>true,getProviderQuota:async id=>({providerId:id,kind:'unsupported'}),close:async()=>true,deleteSession:async(cwd,id)=>calls.push(['delete',cwd,id])};
    w.api=new Proxy(api,{get:(obj,key)=>key in obj?obj[key]:String(key).startsWith('on')?(fn)=>{handlers[key]=fn;return()=>{};}:()=>{throw Error('Unexpected '+String(key));}});
    w.Panel={conversationChanged(){},finishTurn(){},enhance(){},getChanges:()=>[]};
    for(const file of ['src/renderer/icons.js','src/renderer/logos.js','src/renderer/model-effort.js','node_modules/marked/lib/marked.umd.js','node_modules/dompurify/dist/purify.min.js','node_modules/@highlightjs/cdn-assets/highlight.min.js','src/renderer/task-history.js'])if(fs.existsSync(path.join(root,file)))w.eval(fs.readFileSync(path.join(root,file),'utf8'));
    let source=fs.readFileSync(path.join(root,'src/renderer/app.js'),'utf8');source=source.slice(0,source.lastIndexOf('  init().catch('))+`window.c3UI={state,makeConv,activate,refreshSessions,renderSidebar,focusTaskView,receiveTaskList,setAllWorkspaces,newConversation,applyTheme};})();`;
    try{w.eval(source);const ui=w.c3UI;Object.assign(ui.state,{config,helpers:{providers:[]},info:{home:scratch,devMode:true}});await run({w,ui,api,config,calls,handlers});results.push({name});}catch(e){results.push({name,error:e.stack||String(e)});}finally{if(!mode)frame.remove();}
  }
  if(mode){
    await check('C3 offline sidebar fixture',async({w,ui,api,config})=>{
      config.currentWorkspace='/projects/桃桃的螃蟹';config.workspaces=[config.currentWorkspace,'/projects/资料整理'];
      api.listSessions=async cwd=>[{id:cwd===config.workspaces[0]?'history-a':'history-b',title:cwd===config.workspaces[0]?'修复界面布局':'整理阅读记录',mtime:Date.now()}];
      api.loadSession=async()=>[{type:'user',history:true,uuid:'fixture-user',message:{content:'这是离线任务恢复示例。'}},{type:'assistant',history:true,message:{id:'fixture-answer',content:[{type:'text',text:'示例历史已恢复。没有启动模型或连接真实服务。'}]}}];
      const task={key:'fixture-foreign',sessionId:'fixture-session',cwd:config.workspaces[1],title:'整理项目资料',running:true,modelRef:'sonnet'};
      api.focusTask=async()=>{await ui.focusTaskView({...task,convKey:task.key,restore:true,permissionMode:'default'});return true;};
      ui.applyTheme();ui.newConversation();ui.receiveTaskList([task]);await ui.setAllWorkspaces(true);
      w.document.querySelector('#all-workspaces').addEventListener('change',e=>ui.setAllWorkspaces(e.target.checked));w.document.querySelector('#search').addEventListener('input',()=>ui.renderSidebar());w.document.querySelector('#btn-new').addEventListener('click',ui.newConversation);
      const badge=w.document.createElement('div');badge.textContent='C3 离线界面检查 · 合成任务';badge.style.cssText='position:fixed;bottom:8px;right:10px;background:#252521;color:white;padding:5px 9px;border-radius:6px;z-index:999;font-size:11px';w.document.body.append(badge);
      for(const img of w.document.querySelectorAll('img')){const file=path.resolve(root,'src/renderer',img.getAttribute('src'));if(fs.existsSync(file))img.src='data:image/png;base64,'+fs.readFileSync(file).toString('base64');}
    });return results;
  }
  for(const height of [640,688,850])await check('17 packaged follow-up sidebar keeps selectable conversation rows at '+height+'px',async({w,ui})=>{
    w.frameElement.style.height=height+'px';const card=w.document.querySelector('#usage-card');card.hidden=false;card.innerHTML='<div class="usage-head">本机模拟服务（验收夹具）</div><div class="usage-empty">这家暂不支持查询</div><div class="usage-empty">这家暂不支持查询</div><div class="usage-reset">刚刚更新</div>';
    for(let i=0;i<5;i++)ui.makeConv({key:'layout-'+i,title:'派活对话 '+i,cwd:'/a'});ui.renderSidebar();await tick();const list=w.document.querySelector('#conv-list'),sidebar=w.document.querySelector('#sidebar');assert.ok(list.clientHeight>=104,'conversation list must fit at least two rows');assert.ok(sidebar.scrollHeight<=height+1,'sidebar controls must remain inside viewport');
  });
  await check('unsent conversations retain their own text and attachments',async({w,ui})=>{
    const a=ui.newConversation(),input=w.document.querySelector('#input');
    input.value='first draft';ui.state.attachments=[{name:'a.txt',id:'a'}];
    const b=ui.newConversation();
    assert.notEqual(a.key,b.key);
    assert.equal(input.value,'');assert.equal(ui.state.attachments.length,0);
    assert.ok(w.document.querySelector('#conv-list').textContent.includes('first draft'));
    input.value='second draft';ui.activate(a.key);
    assert.equal(input.value,'first draft');assert.equal(ui.state.attachments[0].name,'a.txt');
    ui.activate(b.key);assert.equal(input.value,'second draft');
  });
  await check('C3 running group includes every workspace and routes foreign tasks through main',async({w,ui,calls})=>{
    ui.receiveTaskList([{key:'foreign',cwd:'/b',title:'异地运行',running:true}]);await ui.refreshSessions();
    const item=[...w.document.querySelectorAll('.conv-item')].find(el=>el.textContent.includes('异地运行'));assert.ok(item);assert.match(item.textContent,/b/);item.click();await tick();assert.deepEqual(calls,[['focusTask','foreign']]);assert.match(w.document.querySelector('#conv-list').textContent,/进行中/);
  });
  await check('C3 all workspace toggle keeps per-item cwd and removes duplicate running rows',async({w,ui,config,calls})=>{
    const c=ui.makeConv({key:'run',sessionId:'b',title:'历史 /b',cwd:'/b'});c.running=true;ui.receiveTaskList([{key:'run',sessionId:'b',cwd:'/b',title:c.title,running:true}]);await ui.setAllWorkspaces(true);
    assert.equal(config.sidebarAllWorkspaces,true);assert.equal([...w.document.querySelectorAll('.conv-item')].filter(x=>x.textContent.includes('历史 /b')).length,1);
    c.running=false;ui.receiveTaskList([]);ui.renderSidebar();const item=[...w.document.querySelectorAll('.conv-item')].find(x=>x.textContent.includes('历史 /b'));item.click();await tick();assert.equal(config.currentWorkspace,'/b');assert.equal(ui.state.active,'run');
  });
  await check('C3 old all-workspace response cannot overwrite a later current-only view',async({ui,api})=>{
    const delayed=deferred();api.listSessions=cwd=>cwd==='/b'?delayed.promise:Promise.resolve([{id:'a',title:'A'}]);const first=ui.setAllWorkspaces(true);await tick();await ui.setAllWorkspaces(false);delayed.resolve([{id:'b',title:'B'}]);await first;assert.equal(ui.state.sessions.some(s=>s.cwd==='/b'),false);
  });
  await check('C3 orphan restoration keeps convKey, queues live events and deduplicates persisted messages',async({ui,api,handlers})=>{
    const delayed=deferred();api.loadSession=()=>delayed.promise;
    const loading=ui.focusTaskView({convKey:'original',sessionId:'sid',cwd:'/b',title:'恢复任务',running:true,restore:true,permissionMode:'default',modelRef:'sonnet'});await tick();
    handlers.onEvent({convKey:'original',msg:{type:'assistant',message:{id:'answer',content:[{type:'text',text:'完整答案'}]}}});handlers.onEvent({convKey:'original',msg:{type:'result',uuid:'end',duration_ms:1,usage:{}}});
    delayed.resolve([{type:'user',history:true,uuid:'user',message:{content:'问题'}},{type:'assistant',history:true,message:{id:'answer',content:[{type:'text',text:'完整答案'}]}}]);await loading;
    const c=ui.state.convs.get('original');assert.ok(c);assert.equal(ui.state.convs.has('sid'),false);assert.equal(c.running,false);assert.equal(c.thread.textContent.split('完整答案').length-1,1);assert.equal(c.restoreQueue,null);
  });
  await check('C3 failed orphan history preserves buffered messages and permits retry',async({ui,api,handlers})=>{
    const delayed=deferred();api.loadSession=()=>delayed.promise;const loading=ui.focusTaskView({convKey:'original',sessionId:'sid',cwd:'/b',running:true,restore:true});await tick();
    handlers.onEvent({convKey:'original',msg:{type:'assistant',message:{id:'new',content:[{type:'text',text:'保留新回复'}]}}});delayed.reject(Error('历史暂不可读'));await loading;
    const c=ui.state.convs.get('original');assert.equal(c.historyLoad,null);assert.match(c.historyError,/历史暂不可读/);assert.match(c.thread.textContent,/保留新回复/);assert.match(c.thread.textContent,/重试/);
  });
  await check('C3 focusing a different task during restoration never steals the new view',async({ui,api})=>{
    const delayed=deferred();api.loadSession=()=>delayed.promise;const first=ui.focusTaskView({convKey:'first',sessionId:'s1',cwd:'/b',running:true,restore:true});await tick();const second=ui.makeConv({key:'second',cwd:'/a'});ui.activate(second.key);delayed.resolve([]);await first;assert.equal(ui.state.active,'second');
  });
  await check('C3 restored permission request keeps the real asking mode before rendering controls',async({ui,api,config,handlers})=>{
    config.permissionMode='bypassPermissions';let approvals=0;api.permission=async()=>{approvals++;};const delayed=deferred();api.loadSession=()=>delayed.promise;
    const loading=ui.focusTaskView({convKey:'original',sessionId:'sid',cwd:'/b',restore:true,running:true,permissionMode:'default'});await tick();
    handlers.onEvent({convKey:'original',msg:{type:'control_request',request_id:'permission',request:{subtype:'can_use_tool',tool_name:'Bash',input:{command:'echo example'}}}});delayed.resolve([]);await loading;
    assert.equal(approvals,0);assert.equal(ui.state.convs.get('original').perms.size,1);
  });
  return results;
}
