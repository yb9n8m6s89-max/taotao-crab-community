const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),crypto=require('node:crypto');
const {EventEmitter}=require('node:events');
const {isDue}=require('../src/schedule-time');
const source=()=>fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
function body(name){const s=source(),start=s.search(new RegExp('(?:async )?function '+name+'\\('));return s.slice(start,s.indexOf('\n}',start)+2);}
function harness(){
  const timers=[],children=[],events=[],config={schedules:[],permissionMode:'acceptEdits'};
  class Child extends EventEmitter{constructor(){super();this.stdout=new EventEmitter();this.stdout.setEncoding=()=>{};this.stderr=new EventEmitter();this.writes=[];this.signals=[];this.stdin={writable:true,write:(s,cb)=>{this.writes.push(s);queueMicrotask(()=>cb?.());},end:()=>{}};}kill(s){this.signals.push(s);}}
  const ctx={chatgptOwnership:{bind(){},authorize:async()=>{}},gptWorkbench:false,cliUpdates:null,cliGlobalVersion:null,console:{log(){},warn(){},error(){}},process:{env:{}},fs,path,os,crypto,config,helpersVersion:0,loadShellEnv:async()=>({}),findClaude:()=>'/fixture/claude',externalModelEnv:async()=>null,helpersActive:()=>false,writeMcpConfig:()=>null,DELEGATION_PROMPT:'',DELEGATION_EAGER:'',EXTENSIONS_PROMPT:'',notifyDone:()=>{},saveConfig:()=>{},remote:null,broadcast:(ch,msg)=>events.push({ch,msg}),sessions:new Map(),setTimeout:(fn,ms)=>{const t={fn,ms};timers.push(t);return t;},clearTimeout:t=>{if(t)t.cleared=true;},spawn:()=>{const p=new Child();children.push(p);queueMicrotask(()=>p.emit('spawn'));return p;},handle:()=>{}};
  ctx.require=name=>{if(name==='./schedule-outcome')return require('../src/schedule-outcome');if(name!=='./claude-session')throw new Error('Unexpected module');return {createClaudeSession:deps=>require('../src/claude-session').createClaudeSession({...deps,spawn:ctx.spawn,setTimer:ctx.setTimeout,clearTimer:ctx.clearTimeout,stopProcess:p=>{p.kill('SIGTERM');return Promise.resolve();}})};};
  ctx.quitting=false;
  ctx.assertRemoteEpoch=epoch=>assert.equal(epoch,'fixture-epoch');
  ctx.publishTaskState=()=>{}; // Sidebar publication is exercised by desktop-tasks tests.
  const s=source();vm.createContext(ctx);vm.runInContext(s.slice(s.indexOf("const {createClaudeSession}"),s.indexOf('\nfunction notifyDone('))+'\nthis.Session=ClaudeSession;',ctx);
  const start=s.indexOf('const runningSchedules = new Set();'),end=s.indexOf("handle('sched:list'");
  vm.runInContext(s.slice(start,end)+'\nthis.running=runningSchedules;',ctx);
  return {ctx,timers,children,events,config};
}
test('B1 future once schedules wait until their actual time and expired slots do not run',()=>{
  const now=new Date(2026,9,27,10,0);class Clock extends Date{constructor(...a){super(...(a.length?a:[now]));}static now(){return +now;}}
  const calls=[],config={schedules:[{id:'future',enabled:true,prompt:'fixture',repeat:'once',date:'2026-10-27',time:'11:00'},{id:'due',enabled:true,prompt:'fixture',repeat:'once',date:'2026-10-27',time:'09:59'},{id:'old',enabled:true,prompt:'fixture',repeat:'once',date:'2026-10-26',time:'09:00'}]};
  const ctx={quitting:false,Date:Clock,config,isDue,runSchedule:t=>{calls.push(t.id);return Promise.resolve();},console};
  vm.createContext(ctx);vm.runInContext(body('checkSchedules')+'\ncheckSchedules()',ctx);
  assert.deepEqual(calls,['due']);
});
test('B2 legacy migration never deletes or partially copies user data',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'migration-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const old=path.join(dir,'old'),next=path.join(dir,'new');fs.mkdirSync(old);fs.mkdirSync(next);
  fs.writeFileSync(path.join(old,'config.json'),'{}');fs.writeFileSync(path.join(old,'helpers.json'),'fixture');fs.mkdirSync(path.join(old,'history'));fs.writeFileSync(path.join(old,'history','conversation'),'preserve');
  vm.runInNewContext(body('migrateLegacyData')+'\nmigrateLegacyData();',{fs,path,process:{env:{}},DATA_DIR:next,LEGACY_DATA_DIR:old,console:{warn(){},log(){}}});
  assert.equal(fs.readFileSync(path.join(old,'history','conversation'),'utf8'),'preserve');
  const files=fs.readdirSync(next);assert.ok(files.length===0 || fs.existsSync(path.join(next,'history','conversation')),'migration must be complete or not performed');
});
test('B3 an already queued old interrupt fallback cannot kill a subsequent send',async()=>{
  const {ctx,timers,children}=harness(),s=new ctx.Session('fixture',{cwd:'/fixture',permissionMode:'default'});
  await s.send([],{});s.interrupt();const old=timers.find(t=>t.ms===3000);
  await s.send([],{});old.fn();
  assert.deepEqual(children[0].signals,['SIGTERM']);
  assert.equal(children.length,2);assert.equal(children[1].signals.length,0);assert.equal(s.busy,true);
  assert.equal(children[0].writes.length,2,'old process received only the first message and interrupt');
  assert.equal(JSON.parse(children[1].writes[0]).type,'user','new message reaches the fresh process');
});
for(const terminal of ['error','exit','cancel'])test('B4 scheduled '+terminal+' releases the running lock and records failure',async()=>{
  const {ctx,children,config}=harness(),task={id:'task',name:'fixture',prompt:'fixture',enabled:true,repeat:'daily'};config.schedules=[task];
  await ctx.runSchedule(task);assert.ok(ctx.running.has('task'));
  if(terminal==='error')children[0].emit('error',new Error('fixture spawn failure'));
  if(terminal==='exit')children[0].emit('exit',1,null);
  if(terminal==='cancel')await [...ctx.sessions.values()][0].kill();
  assert.equal(ctx.running.has('task'),false);assert.equal(task.lastStatus,'error');
});
test('B4 launch failure cleans lock and is visible in schedule status',async()=>{
  const {ctx,config}=harness(),task={id:'task',name:'fixture',prompt:'fixture',enabled:true};config.schedules=[task];ctx.loadShellEnv=async()=>{throw new Error('fixture environment failure');};
  await ctx.runSchedule(task);assert.equal(ctx.running.has('task'),false);assert.equal(task.lastStatus,'error');assert.match(task.lastSummary,/fixture/);
});
test('B4 completion is recorded once even when an exit follows the result',async()=>{
  const {ctx,children,config}=harness(),task={id:'once',name:'fixture',prompt:'fixture',enabled:true,repeat:'once'};config.schedules=[task];let saved=0;ctx.saveConfig=()=>saved++;
  await ctx.runSchedule(task);
  children[0].stdout.emit('data',JSON.stringify({type:'result',subtype:'success',result:'done',session_id:'fixture-session'})+'\n');
  assert.equal(ctx.running.size,0);assert.equal(task.enabled,false);assert.equal(task.lastStatus,'ok');assert.equal(task.lastSummary,'done');
  const count=saved;children[0].emit('exit',0,null);assert.equal(saved,count);
});
test('F4 quit during a running once schedule keeps it enabled, records the interruption and never auto-reruns',async()=>{
  const {ctx,config}=harness();const now=new Date(),date=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
  const task={id:'once-interrupted',name:'fixture',prompt:'fixture',enabled:true,repeat:'once',date,time:'00:00'};config.schedules=[task];
  assert.equal((await ctx.runSchedule(task)).ok,true);assert.ok(task.lastRun);
  ctx.quitting=true;await [...ctx.sessions.values()][0].kill();
  assert.equal(task.enabled,true);assert.equal(task.lastStatus,'interrupted');assert.match(task.lastSummary,/应用退出|手动再运行/);assert.match(task.lastSummary,/不会自动重跑/);
  assert.equal(isDue(task,new Date(task.lastRun+1000)),false,'the interrupted slot must not be retried automatically');
});
test('F4 a real failure during shutdown stays an error and a completed result wins the quit race',async()=>{
  for(const mode of ['failure','success']){
    const {ctx,children,config}=harness(),task={id:'once-'+mode,name:'fixture',prompt:'fixture',enabled:true,repeat:'once'};config.schedules=[task];
    await ctx.runSchedule(task);ctx.quitting=true;
    if(mode==='failure')children[0].emit('error',new Error('fixture failure'));
    else children[0].stdout.emit('data',JSON.stringify({type:'result',subtype:'success',result:'done'})+'\n');
    assert.equal(task.lastStatus,mode==='failure'?'error':'ok',mode);
    assert.equal(task.enabled,false,mode);
    assert.equal(ctx.running.size,0,mode);
  }
});
test('F4 a manual interrupt outside shutdown keeps the original error semantics',async()=>{
  const {ctx,config}=harness(),task={id:'once-manual-stop',name:'fixture',prompt:'fixture',enabled:true,repeat:'once'};config.schedules=[task];
  await ctx.runSchedule(task);await [...ctx.sessions.values()][0].kill();
  assert.equal(task.lastStatus,'error');assert.equal(task.enabled,false);
});
test('B13 shutdown rejects schedules, new sends, rewind and voice while process cleanup is pending',async()=>{
  const {ctx,children,config}=harness();let commits=0;ctx.managedInstall=true;ctx.appRelease={commit(){commits++;}};let finish,finishVoice,finishAudio,finishNative,finishInterrupt,launcherDisposed=false,quits=0,voices=0;
  ctx.sessions.set('existing',{kill:()=>new Promise(r=>finish=r)});
  ctx.sessions.set('group-stub',{busy:true});
  ctx.groupChatOrchestrator={shutdown(){ctx.groupsStopped=true;}};
  ctx.groupChildren={shutdown:async()=>{ctx.childrenStopped=true;}};
  Object.assign(ctx,{pastedImageMaintenance:{stop:async()=>{}},remoteBroker:{dispose(){}},terminalJobs:new Map(),stopWindowTerminals(){},globalShortcut:{unregisterAll(){}},uploads:null,downloads:null,voices:{stopAll:async()=>{},start:()=>{voices++;return true;}},app:{on:(_name,fn)=>ctx.beforeQuit=fn,quit:()=>quits++},clearInterval(){},scheduleInterval:null,scheduleStartupTimer:null,__dirname:path.join(__dirname,'../src'),sessionOpts:o=>o});
  Object.assign(ctx,{voiceInterrupt:{dispose:()=>new Promise(resolve=>finishInterrupt=resolve)},voiceLauncher:{dispose(){launcherDisposed=true;}},voiceChat:{dispose:()=>new Promise(resolve=>finishVoice=resolve)},
    voiceOnlineIpc:{dispose:async()=>{}},voiceOnline:{dispose:async()=>{}},
    voiceAudio:{dispose:()=>new Promise(resolve=>finishAudio=()=>resolve({closed:true}))},voiceNative:{dispose:()=>new Promise(resolve=>finishNative=resolve)}});
  const code=source();vm.runInContext(code.slice(code.indexOf('let quitCleanupStarted=')),ctx);
  const handlers={};ctx.handle=(name,fn)=>handlers[name]=fn;
  for(const name of ['claude:send','claude:rewind','voice:start']){const start=code.indexOf("handle('"+name+"'");vm.runInContext(code.slice(start,code.indexOf('\n});',start)+4),ctx);}
  ctx.beforeQuit({preventDefault(){}});
  assert.ok(ctx.groupsStopped && ctx.childrenStopped);
  try{
    const task={id:'late',prompt:'fixture',enabled:true};config.schedules=[task];
    const result=await ctx.runSchedule(task);
    const sender={id:1,isDestroyed:()=>false,send(){}};
    const calls=await Promise.allSettled([handlers['claude:send']({sender},{convKey:'late',content:[],opts:{}}),handlers['claude:rewind']({sender},{convKey:'rewind',sessionId:'fixture'})]);
    let voiceDenied=false;try{voiceDenied=await handlers['voice:start']({sender})===false;}catch{voiceDenied=true;}
    assert.equal(result.ok,false);assert.equal(calls.filter(x=>x.status==='rejected').length,2);assert.equal(voiceDenied,true);assert.equal(children.length,0);assert.equal(voices,0);assert.equal(quits,0);
  }finally{
    finish();await new Promise(r=>setImmediate(r));
    try{assert.equal(launcherDisposed,true);assert.equal(quits,0,'wait for independent voice request cleanup too');}
    finally{
      finishVoice();await new Promise(r=>setImmediate(r));assert.equal(quits,0,'wait for pending audio cleanup');
      finishAudio();await new Promise(r=>setImmediate(r));assert.equal(quits,0,'wait for native recognition cleanup');
      finishNative();await new Promise(r=>setImmediate(r));assert.equal(quits,0,'wait for stop-keyword and full-utterance cleanup');
      assert.equal(commits,0);finishInterrupt();await new Promise(r=>setImmediate(r));
    }
  }
  assert.equal(quits,1);assert.equal(commits,1);
});


test('D10 manual remote schedule honors safe mode without changing the saved task and refuses duplicate runs',async()=>{
  const {ctx,config,children}=harness(),task={id:'remote-task',name:'fixture',prompt:'fixture',cwd:'/fixture',permissionMode:'bypassPermissions',enabled:true};
  config.schedules=[task];config.remoteSafeMode=true;
  const result=await ctx.runSchedule(task,true,{remote:true,remoteEpoch:'fixture-epoch'});assert.equal(result.ok,true);assert.ok(result.convKey);
  const session=ctx.sessions.get(result.convKey);assert.equal(session.opts.permissionMode,'default');assert.equal(task.permissionMode,'bypassPermissions');
  assert.equal((await ctx.runSchedule(task,true,{remote:true,remoteEpoch:'fixture-epoch'})).ok,false);assert.equal(children.length,1);
});

test('D11 final interrupt IPC rechecks run identity after a renderer delay',async()=>{
 const handlers={},session={busy:true,turnId:2},calls=[];const ctx={sessions:new Map([['chat',session]]),runIdentity:s=>'run-'+s.turnId,handle:(name,fn)=>handlers[name]=fn};
 session.interrupt=async()=>calls.push('interrupt');const code=source(),start=code.indexOf("handle('claude:interrupt'");
 vm.runInNewContext(code.slice(start,code.indexOf('\n});',start)+4),ctx);
 await assert.rejects(handlers['claude:interrupt'](null,'chat','run-1'));assert.equal(calls.length,0);
 await handlers['claude:interrupt'](null,'chat','run-2');assert.equal(calls.length,1);
});


test('D5 send is rejected while its history is being stopped and moved to trash',async()=>{
 const handlers={},ctx={quitting:false,process:{env:{}},sessions:new Map(),sessionOpts:o=>o,deleteSessionFile:{isDeleting:(cwd,id)=>cwd==='/fixture'&&id==='history'},handle:(name,fn)=>handlers[name]=fn};
 const code=source(),start=code.indexOf("handle('claude:send'");vm.runInNewContext(code.slice(start,code.indexOf('\n});',start)+4),ctx);
 await assert.rejects(handlers['claude:send']({}, {convKey:'another-window',content:[],opts:{cwd:'/fixture',resumeId:'history'}}),/正在删除/);assert.equal(ctx.sessions.size,0);
});
