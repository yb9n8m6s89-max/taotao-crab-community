'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const fixture=process.argv.includes('--fixture');
const root=path.resolve(__dirname,'..'),temp=(process.env.CD_TEST_TMP || require('node:os').tmpdir());
if(!process.versions.electron){
  fs.mkdirSync(temp,{recursive:true});const scratch=fs.mkdtempSync(path.join(temp,'mobile-management-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),TMPDIR:scratch,XDG_CACHE_HOME:scratch};delete env.ELECTRON_RUN_AS_NODE;
  if(fixture){const child=require('node:child_process').spawn(require('electron'),[__filename,'--fixture',...(process.argv.includes('--shots')?['--shots']:[])],{env,stdio:'inherit'});child.on('exit',code=>process.exit(code||0));return;}
  const result=require('node:child_process').spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:60000});
  const line=result.stdout?.split('\n').find(s=>s.startsWith('MOBILE_MANAGEMENT=')),test=require('node:test');
  test('D mobile management isolated browser harness completes',()=>{assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line);});
  for(const item of line?JSON.parse(line.slice('MOBILE_MANAGEMENT='.length)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
  const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_DATA_DIR;
  if(!scratch?.startsWith(temp+'/'))throw Error('isolated data required');app.setPath('userData',scratch);app.setPath('sessionData',scratch);app.setPath('crashDumps',path.join(scratch,'crashes'));
  if(!fixture)setTimeout(()=>app.exit(1),50000).unref();app.on('window-all-closed',()=>app.quit());app.whenReady().then(async()=>{
    session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:!/^(file|data|blob):/.test(details.url)}));
    const win=new BrowserWindow({show:fixture,width:430,height:932,useContentSize:true,title:'手机功能离线验收 · 合成数据',webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});
    try{await win.loadURL('data:text/html,<html><body></body></html>');const result=await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)},${fixture})`);console.log('MOBILE_MANAGEMENT='+JSON.stringify(result));if(!fixture)app.exit(0);else {win.show();win.focus();if(process.argv.includes('--shots')){await new Promise(r=>setTimeout(r,500));const folder='/Volumes/缓存盘/Claude/tmp/shots';fs.mkdirSync(folder,{recursive:true});for(const theme of ['light','dark']){await win.webContents.executeJavaScript("document.querySelector('iframe').contentWindow.document.documentElement.dataset.theme='"+theme+"'");await new Promise(r=>setTimeout(r,100));fs.writeFileSync(path.join(folder,'d-mobile-chat-'+theme+'.png'),(await win.webContents.capturePage()).toPNG());await win.webContents.executeJavaScript("document.querySelector('iframe').contentWindow.document.querySelector('#menu').click()");await new Promise(r=>setTimeout(r,250));fs.writeFileSync(path.join(folder,'d-mobile-drawer-'+theme+'.png'),(await win.webContents.capturePage()).toPNG());await win.webContents.executeJavaScript("document.querySelector('iframe').contentWindow.document.querySelector('#phone-schedules').click()");await new Promise(r=>setTimeout(r,180));fs.writeFileSync(path.join(folder,'d-mobile-schedules-'+theme+'.png'),(await win.webContents.capturePage()).toPNG());await win.webContents.executeJavaScript("document.querySelector('iframe').contentWindow.document.querySelector('#management-dialog').close();document.querySelector('iframe').contentWindow.document.querySelector('#drawer').close()");}app.exit(0);}}}catch(error){console.error(error);app.exit(1);}
  });
}
async function checks(root,fixture=false){
  const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),results=[],tick=()=>new Promise(r=>setTimeout(r,0));
  async function check(name,run){
    const frame=document.createElement('iframe');document.body.append(frame);if(fixture){document.body.style.cssText='margin:0;overflow:hidden';frame.style.cssText='width:100vw;height:100vh;border:0;display:block';}const w=frame.contentWindow;
    const html=fs.readFileSync(path.join(root,'remote/web/index.html'),'utf8');w.document.open();w.document.write(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi,''));w.document.close();
    for(const match of html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)){const style=w.document.createElement('style');style.textContent=fs.readFileSync(path.resolve(root,'remote/web',match[1].split(/[?#]/)[0]),'utf8');w.document.head.append(style);}
    const values=new Map(),copied=[],vibrations=[],nodes=[],sent=[];Object.defineProperty(w,'localStorage',{value:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,String(v))}});Object.defineProperty(w.navigator,'vibrate',{value:v=>vibrations.push(v),configurable:true});
    Object.defineProperty(w,'isSecureContext',{value:true});Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async text=>{copied.push(text);if(fixture)require('electron').clipboard.writeText(text);}},configurable:true});w.fetch=()=>Promise.reject(Error('offline fixture'));
    w.AudioContext=class{constructor(){this.state='running';this.currentTime=0;this.destination={};}createOscillator(){const n={frequency:{},connect:()=>n,start(){n.started=true;},stop(){n.stopped=true;},disconnect(){}};nodes.push(n);return n;}createGain(){return {gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}},connect:()=>({})};}};
    try{
      const scriptPaths=[...html.matchAll(/<script\b[^>]*src="([^"]+)"/g)].map(m=>path.resolve(root,'remote/web',m[1].split(/[?#]/)[0]));
      for(const file of scriptPaths){let source=fs.readFileSync(file,'utf8');if(file.endsWith('/app.js'))source=source.slice(0,source.lastIndexOf('  viewport();\n  if (demo)'))+'window.mobileTest={state,createConv,selectConv,handleEvent,markdown,notifyDone,unlockAudio,renderSidebar,renderComposer,receive,newChat,clientId,showShell,userMessage,renderThread,viewport,setTransport(value){connectionV2=value;},setSocket(value){socket=value;}};})();';w.eval('(function(module,exports,require){'+source+'\n})(undefined,undefined,undefined);');}
      const ui=w.mobileTest;ui.setSocket({readyState:1,send:raw=>sent.push(JSON.parse(raw))});ui.state.operationsReady=true;ui.state.authenticated=ui.state.connected=ui.state.online=ui.state.synced=true;const c=ui.createConv({key:'a',sessionId:'s',loaded:true,cwd:'/fixture'});ui.state.convs.set(c.key,c);ui.selectConv(c);
      await run({w,ui,c,values,copied,vibrations,nodes,sent});results.push({name});
    }catch(error){results.push({name,error:error.stack||String(error)});}finally{if(!fixture)frame.remove();}
  }
  function sync(ui,extra={}){ui.setTransport(true);ui.receive({t:'relay',protocol:2,capabilities:['stable-source','binary-upload']});ui.receive({t:'client_ready',protocol:2,clientId:ui.clientId,authContext:'a'.repeat(64)});ui.receive({t:'state',workspace:'/fixture',currentWorkspace:'/fixture',workspaces:[{cwd:'/fixture',name:'当前项目'},{cwd:'/other',name:'另一个项目'}],operations:{agentEpoch:'epoch',opWindow:'window',retryMs:120000},capabilities:{management:1,operations:2,uploads:2,binaryUpload:1},convs:[{key:'a',sessionId:'s',cwd:'/fixture',title:'原题',running:false}],sessions:[],...extra});}
  const response=(ui,req,extra)=>ui.receive({reqId:req.reqId,opId:req.opId,agentEpoch:req.agentEpoch,opWindow:req.opWindow,...extra});
  if(fixture){
    await check('Offline mouse acceptance fixture ready',async({w,ui,c,sent})=>{
      const history=[{id:'s',title:'整理手机验收清单',cwd:'/fixture',mtime:Date.now(),pinned:true},{id:'history-1',title:'图片压缩与附件预览',cwd:'/fixture',mtime:Date.now()-86400000},{id:'history-2',title:'历史第二页 · 核对交付',cwd:'/fixture',mtime:Date.now()-172800000},{id:'other-1',title:'另一个工作区的方案',cwd:'/other',mtime:Date.now()}];
      const jobs=[{id:'hourly',name:'每小时检查进度',cwd:'/fixture',repeat:'hourly',time:'09:00',enabled:true,running:false,lastStatus:'success',lastRun:Date.now()-3600000,lastSummary:'上次检查已完成'},{id:'weekdays',name:'工作日整理清单',cwd:'/other',repeat:'weekdays',time:'18:00',enabled:true,running:false,lastStatus:'error',lastRun:Date.now()-86400000,lastSummary:'上次任务需要再次检查'}];
      function answer(q){
        const base={reqId:q.reqId,opId:q.opId,agentEpoch:q.agentEpoch,opWindow:q.opWindow};let result;
        if(q.t==='sessions'){const list=history.filter(s=>s.cwd===q.cwd);result={t:'sessions',cwd:q.cwd,sessions:q.cursor?list.slice(2):list.slice(0,2),nextCursor:!q.cursor&&list.length>2?'opaque-next':null};}
        else if(q.t==='open')result={t:'history',convKey:q.convKey||'history-'+q.sessionId,sessionId:q.sessionId||'s',cwd:q.cwd,events:[{type:'assistant',message:{id:'offline-'+q.reqId,content:[{type:'text',text:'这是离线合成对话。可以练习工作区、字号、复制和对话管理。\n\n```js\nconst safe = true;\n```'}]}}]};
        else if(q.t==='schedules')result={t:'schedules',items:jobs};
        else if(q.t==='session_action'){const item=history.find(s=>s.id===q.sessionId&&s.cwd===q.cwd);if(item){if(q.action==='rename')item.title=q.title;if(q.action==='pin')item.pinned=q.pinned;if(q.action==='delete')history.splice(history.indexOf(item),1);}result={t:'ack',ok:true};}
        else if(q.t==='schedule_run'){const item=jobs.find(j=>j.id===q.id);if(item){item.lastSummary='离线演示：已确认手动触发';item.lastStatus='success';}result={t:'ack',ok:true};}
        else if(q.t==='new')result={t:'ack',ok:true,convKey:'new-'+q.reqId};
        else if(q.t==='send')result={t:'ack',ok:false,error:'离线验收窗口不会调用真实模型'};
        else if(q.t==='setopt')result={t:'ack',ok:true};
        else if(q.t==='interrupt')result={t:'ack',ok:true};
        else return;
        setTimeout(()=>ui.receive({...base,...result}),100);
      }
      ui.setSocket({readyState:1,send(raw){if(typeof raw!=='string')return;const q=JSON.parse(raw);sent.push(q);answer(q);}});
      c.loaded=false;sync(ui,{options:{current:{model:'claude-sonnet-4-6',permissionMode:'default',effort:'medium'},models:[{id:'claude-sonnet-4-6',name:'Sonnet 4.6'}],perms:[{id:'default',name:'询问权限'}],efforts:[{id:'medium',name:'适中'}]},sessions:history.slice(0,2),convs:[{key:'a',sessionId:'s',cwd:'/fixture',title:history[0].title,running:false},{key:'running',sessionId:'run-s',cwd:'/other',title:'另一个项目的运行任务',running:true,runId:'run-1',phase:'正在核对清单',startedAt:Date.now()}]});
      const running=ui.state.convs.get('running');running.unread=true;ui.showShell();ui.renderSidebar();ui.viewport();
      w.document.documentElement.dataset.theme='light';
    });return results;
  }
  await check('D3 phone labels interrupted jobs as interrupted rather than failed',async({w,ui})=>{
    sync(ui,{agentJobs:[{name:'已停助手',running:false,interrupted:true,exitCode:null,lastAgoSec:1}]});ui.renderComposer();const text=w.document.querySelector('#composer-hint').textContent;assert.match(text,/已中断/);assert.doesNotMatch(text,/出错|可能卡住/);
  });
  await check('D2 phone renders the first two newest jobs rather than the oldest entries',async({w,ui})=>{
    sync(ui,{agentJobs:Array.from({length:8},(_,i)=>({name:'job'+i,running:true,lastAgoSec:0}))});ui.renderComposer();const text=w.document.querySelector('#composer-hint').textContent;assert.match(text,/job0/);assert.match(text,/job1/);assert.doesNotMatch(text,/job6|job7/);
  });
  await check('D1 phone receives completion from activity state without a chat event',async({w,ui})=>{
    const base={t:'state',workspace:'/fixture',currentWorkspace:'/fixture',workspaces:[{cwd:'/fixture',name:'项目'}],operations:{agentEpoch:'epoch',opWindow:'window',retryMs:120000},capabilities:{management:1,operations:2,uploads:2,binaryUpload:1},convs:[{key:'a',sessionId:'s',cwd:'/fixture',title:'任务',running:false}],sessions:[]};
    sync(ui,{...base,agentJobs:[{name:'派活验收',running:true,lastAgoSec:0}]});assert.match(w.document.querySelector('#composer-hint').textContent,/正在干活/);
    ui.receive({...base,agentJobs:[{name:'派活验收',running:false,exitCode:0,lastAgoSec:1}]});assert.match(w.document.querySelector('#composer-hint').textContent,/完成/);assert.doesNotMatch(w.document.querySelector('#composer-hint').textContent,/正在干活|可能卡住/);
  });
  await check('C9 phone age grows locally without another state packet and uses configured stuck threshold',async({w,ui})=>{
    let now=500000;const original=w.Date.now;w.Date.now=()=>now;Object.defineProperty(w.document,'hidden',{get:()=>false,configurable:true});
    try {
      sync(ui,{updatedAt:2000000,stuckAfterSec:60,convs:[{key:'a',sessionId:'s',cwd:'/fixture',title:'任务',running:true,lastMessageAgoSec:1,activitySampleAt:2000000}],agentJobs:[{name:'助手',running:true,lastAgoSec:2,activitySampleAt:2000000}]});
      ui.renderComposer();assert.match(w.document.querySelector('#composer-hint').textContent,/刚收到消息/);
      now+=60000;await new Promise(r=>setTimeout(r,1200));
      const hint=w.document.querySelector('#composer-hint').textContent;assert.match(hint,/61 秒前/);assert.match(hint,/62 秒前/);assert.match(hint,/可能卡住/);
    } finally {w.Date.now=original;}
  });
  await check('D3 selecting a phone workspace preserves the existing draft and keeps desktop workspace unchanged',async({w,ui,c,sent})=>{
    sync(ui);w.document.querySelector('#message').value='项目A草稿';c.draft='项目A草稿';const select=w.document.querySelector('#phone-workspace');select.value='/other';select.dispatchEvent(new w.Event('change'));
    assert.equal(ui.state.workspace,'/fixture');assert.equal(ui.state.active.cwd,'/other');assert.equal(c.draft,'项目A草稿');ui.newChat();assert.equal(sent.at(-1).t,'new');assert.equal(sent.at(-1).cwd,'/other');
  });
  await check('D3 history pages keep cwd and reject stale responses after changing workspace',async({w,ui,sent})=>{
    sync(ui);const old=sent.find(x=>x.t==='sessions');const select=w.document.querySelector('#phone-workspace');select.value='/other';select.dispatchEvent(new w.Event('change'));const current=sent.filter(x=>x.t==='sessions').at(-1);
    response(ui,old,{t:'sessions',cwd:'/fixture',sessions:[{id:'old',title:'不得串入',cwd:'/fixture'}]});assert.doesNotMatch(w.document.querySelector('#sessions').textContent,/不得串入/);
    response(ui,current,{t:'sessions',cwd:'/other',sessions:[{id:'other-1',title:'历史第一页',cwd:'/other'}],nextCursor:'page2'});w.document.querySelector('#load-more-sessions').click();const more=sent.at(-1);assert.equal(more.cursor,'page2');assert.equal(more.cwd,'/other');
    response(ui,more,{t:'sessions',cwd:'/other',sessions:[{id:'other-2',title:'历史第二页',cwd:'/other'}]});assert.match(w.document.querySelector('#sessions').textContent,/历史第一页/);assert.match(w.document.querySelector('#sessions').textContent,/历史第二页/);
  });
  await check('D5 rename and pin send only one session action and render the confirmed title as text',async({w,ui,c,sent})=>{
    sync(ui);w.document.querySelector('#conversations .session-more').click();w.document.querySelector('#session-title-input').value='<img src=x>改名';w.document.querySelector('[data-session-action="rename"]').click();const req=sent.at(-1);assert.equal(req.t,'session_action');assert.equal(req.action,'rename');assert.equal(req.cwd,'/fixture');assert.equal(req.sessionId,'s');assert.equal(req.config,undefined);response(ui,req,{t:'ack',ok:true});assert.equal(c.title,'<img src=x>改名');assert.equal(w.document.querySelector('#conversations img'),null);
    w.document.querySelector('#conversations .session-more').click();w.document.querySelector('[data-session-action="pin"]').click();assert.equal(sent.at(-1).pinned,true);
  });
  await check('D5 deletion requires confirmation and a second explicit confirmation before stopping terminals',async({w,ui,sent})=>{
    sync(ui);w.document.querySelector('#conversations .session-more').click();w.document.querySelector('[data-session-action="delete"]').click();assert.equal(sent.filter(x=>x.t==='session_action').length,0);w.document.querySelector('[data-confirm-delete]').click();const first=sent.at(-1);assert.equal(first.confirmed,true);assert.equal(first.stopTerminals,undefined);
    response(ui,first,{t:'ack',ok:false,needsTerminalConfirmation:true,error:'终端运行中'});assert.match(w.document.querySelector('#management-dialog').textContent,/停止终端/);assert.equal(sent.at(-1),first);w.document.querySelector('[data-confirm-delete]').click();const second=sent.at(-1);assert.equal(second.stopTerminals,true);assert.notEqual(second.reqId,first.reqId);response(ui,second,{t:'ack',ok:true});assert.equal(ui.state.convs.has('a'),false);
  });
  await check('D6 running tasks from other workspaces stay visible with unread badges',async({w,ui})=>{
    sync(ui,{convs:[{key:'a',sessionId:'s',cwd:'/fixture',title:'原题',running:false},{key:'running',sessionId:'rs',cwd:'/other',title:'其他项目进行中',running:true}]});ui.state.convs.get('running').unread=true;ui.renderSidebar();assert.match(w.document.querySelector('#conversations').textContent,/进行中/);assert.match(w.document.querySelector('#conversations').textContent,/其他项目/);assert.equal(w.document.querySelector('#task-count').hidden,false);
  });
  await check('D10 schedules display only safe metadata and manual runs wait for confirmation',async({w,ui,sent})=>{
    sync(ui);w.document.querySelector('#phone-schedules').click();const query=sent.at(-1);assert.equal(query.t,'schedules');response(ui,query,{t:'schedules',items:[{id:'job',name:'检查项目',cwd:'/fixture',repeat:'daily',time:'10:00',enabled:true,running:false,lastStatus:'success',lastSummary:'上次完成',prompt:'PRIVATE_PROMPT'}]});const dialog=w.document.querySelector('#management-dialog');assert.match(dialog.textContent,/上次完成/);assert.doesNotMatch(dialog.textContent,/PRIVATE_PROMPT/);dialog.querySelector('[data-run-schedule="job"]').click();assert.equal(sent.at(-1).t,'schedule_run');assert.equal(sent.at(-1).id,'job');
  });
  await check('F4 phone labels interrupted schedule without starting it automatically',async({w,ui,sent})=>{
    sync(ui);w.document.querySelector('#phone-schedules').click();response(ui,sent.at(-1),{t:'schedules',items:[{id:'interrupted',name:'被打断的任务',cwd:'/fixture',repeat:'once',enabled:true,lastStatus:'interrupted',lastSummary:'上次被打断，可以手动再运行；不会自动重跑。'}]});const dialog=w.document.querySelector('#management-dialog');assert.match(dialog.textContent,/已中断/);assert.match(dialog.textContent,/不会自动重跑/);assert.equal(sent.filter(q=>q.t==='schedule_run').length,0);assert.equal(dialog.querySelector('[data-run-schedule]').disabled,false);
  });
  await check('D3 fresh snapshot metadata merges into loaded history without discarding older pages',async({w,ui,sent})=>{
    sync(ui);const first=sent.find(q=>q.t==='sessions');response(ui,first,{t:'sessions',cwd:'/fixture',sessions:[{id:'old-page',title:'已加载老页',cwd:'/fixture',mtime:1,pinned:true}],nextCursor:'opaque'});
    sync(ui,{sessions:[{id:'old-page',title:'已加载老页已更新',cwd:'/fixture',mtime:1},{id:'new-page',title:'电脑新建对话',cwd:'/fixture',mtime:Date.now()}]});const text=w.document.querySelector('#sessions').textContent;assert.match(text,/已加载老页/);assert.match(text,/电脑新建对话/);assert.match(text,/置顶/);assert.match(text,/已加载老页已更新/);
  });
  await check('D10 hourly and weekday schedules use readable labels',async({w,ui,sent})=>{
    sync(ui);w.document.querySelector('#phone-schedules').click();response(ui,sent.at(-1),{t:'schedules',items:[{id:'hour',name:'每小时任务',cwd:'/fixture',repeat:'hourly',enabled:true},{id:'week',name:'工作日任务',cwd:'/fixture',repeat:'weekdays',enabled:true}]});
    const text=w.document.querySelector('#management-dialog').textContent;assert.match(text,/每小时/);assert.match(text,/工作日/);assert.doesNotMatch(text,/undefined/);
  });
  await check('D8 reading navigation stays in one compact horizontal row',async({w})=>{
    const style=w.getComputedStyle(w.document.querySelector('.reading-actions'));assert.equal(style.flexDirection,'row');assert.equal(style.flexGrow,'0');
  });
  await check('D management mutations stay disabled without reliable-operation negotiation',async({w,ui,sent})=>{
    sync(ui);ui.state.operationsReady=false;w.document.querySelector('#conversations .session-more').click();assert.equal(w.document.querySelector('[data-session-action="rename"]').disabled,true);assert.equal(w.document.querySelector('[data-session-action="delete"]').disabled,true);assert.equal(sent.filter(x=>x.t==='session_action').length,0);
  });
  return results;
}
