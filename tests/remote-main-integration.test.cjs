'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {EventEmitter}=require('node:events'),{createRequire}=require('node:module');
const main=path.resolve(__dirname,'../src/main.js'),source=fs.readFileSync(main,'utf8');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tt-remote-main-')),a=path.join(dir,'a'),b=path.join(dir,'b');fs.mkdirSync(a);fs.mkdirSync(b);t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const handlers={},sent=[],forward=[],uploads=[],sessions=new Map(),wc=new EventEmitter();Object.assign(wc,{id:1,isDestroyed:()=>false,isLoading:()=>false,send:(channel,m)=>forward.push(m)});const window={webContents:wc,isDestroyed:()=>false};let options;
 const config={currentWorkspace:a,workspaces:[a,b],titles:{},pinned:[],schedules:[],remote:{enabled:true}};
 const context={chatgptSnapshot:{models:[]},require:createRequire(main),process:{env:{CD_DATA_DIR:path.join(dir,'data')}},path,fs,os,console,quitting:false,config,DATA_DIR:path.join(dir,'data'),IGNORE_DIRS:new Set(),sessions,
  liveWindows:()=>[window],activeWindow:()=>window,createWindow:()=>window,handle:(name,fn)=>handlers[name]=fn,
  createRemoteFiles:require('../src/remote-files').createRemoteFiles,providerQuota:{snapshot:s=>s,get:()=>Promise.reject(Error('unused'))},BrowserWindow:{fromWebContents:()=>window},broadcast(){},
  listSessions:async cwd=>[{id:'history',title:path.basename(cwd),mtime:1,pinned:false}],atomicWriteJson(){},validConfig:()=>true,CONFIG_FILE:path.join(dir,'config'),
  helpersStore:{loadHelpers:()=>({})},titlePrompt:s=>s,titleSecrets:()=>[],runningSchedules:new Set(),runSchedule:async()=>({ok:true,convKey:'schedule'}),
  createDownloads:require('../src/remote-download').createDownloads,
  createUploads:()=>({reset:()=>uploads.push('reset'),handle:(m,p)=>uploads.push({m,p})}),
  createRemote:o=>{options=o;return {send:m=>sent.push(m),refresh(){},online:()=>true};},
  powerSaveBlocker:{isStarted:()=>false,start:()=>1,stop(){}},setTimeout,clearTimeout,setInterval:()=>({unref(){}}),app:{getVersion:()=> 'fixture'},Notification:{isSupported:()=>false}};
 vm.createContext(context);
 const section=source.slice(source.indexOf('let remote = null;'),source.indexOf("handle('app:info'"));
 vm.runInContext(section+'\nstartRemote();',context);
 handlers['remote:out']({sender:wc},{t:'state',workspace:a,convs:[],sessions:[]});
 t.after(()=>vm.runInContext('remoteBroker.dispose()',context));
 const state=()=>sent.findLast(m=>m.t==='state');
 const command=(extra={})=>({t:'send',reqId:'first',from:'phone',source:'a'.repeat(64),opId:'op-main-test',...state().operations,text:'hello',cwd:a,...extra});
 return {dir,a,b,config,handlers,sent,forward,uploads,sessions,wc,window,context,options,state,command};
}
test('D11 main routes a reconnect to the original receipt and cannot be completed by a different window',async t=>{
 const f=fixture(t),m=f.command(),first=f.options.onCommand(m);await new Promise(r=>setImmediate(r));const delivered=f.forward.at(-1);assert.equal(delivered.opId,m.opId);assert.notEqual(delivered.reqId,m.reqId);
 f.handlers['remote:out']({sender:{}},{t:'ack',to:m.from,reqId:delivered.reqId,ok:true});
 await f.options.onCommand({...m,reqId:'retry',from:'phone-reconnected'});assert.equal(f.sent.at(-1).status,'pending');
 f.handlers['remote:out']({sender:f.wc},{t:'ack',to:m.from,reqId:delivered.reqId,ok:true,convKey:'new-chat'});await first;
 await f.options.onCommand({...m,reqId:'final',from:'phone-reconnected'});assert.equal(f.forward.length,1);assert.equal(f.sent.at(-1).convKey,'new-chat');assert.equal(f.sent.at(-1).to,'phone-reconnected');
});
test('D3 main rejects workspace/known conversation mismatches and publishes only configured workspaces',async t=>{
 const f=fixture(t);f.handlers['remote:out']({sender:f.wc},{t:'state',convs:[{key:'chat-a',cwd:f.a}],sessions:[]});
 assert.equal(f.state().workspaces.length,2);assert.equal(f.state().capabilities.management,1);
 await f.options.onCommand(f.command({convKey:'chat-a',cwd:f.b}));assert.equal(f.sent.at(-1).ok,false);assert.equal(f.forward.length,0);
 await f.options.onCommand({t:'sessions',from:'phone',reqId:'history-b',cwd:f.b});assert.equal(f.sent.at(-1).sessions[0].cwd,f.b);assert.equal(f.config.currentWorkspace,f.a);
});
test('D11 main rejects stale turn interrupts and replays completed commands before validating live state',async t=>{
 const f=fixture(t),s={convKey:'chat',sessionId:'history',opts:{cwd:f.a},busy:true,turnId:1,generation:0,permissions:new Map(),owner:f.wc};f.sessions.set('chat',s);
 f.handlers['remote:out']({sender:f.wc},{t:'state',convs:[{key:'chat',cwd:f.a,running:true}],sessions:[]});
 const runId=f.state().convs[0].runId,m=f.command({t:'interrupt',convKey:'chat',runId});
 const first=f.options.onCommand(m);await new Promise(r=>setImmediate(r));const delivered=f.forward.at(-1);s.turnId++;
 f.handlers['remote:out']({sender:f.wc},{t:'ack',to:m.from,reqId:delivered.reqId,ok:true});await first;await f.options.onCommand(m);assert.equal(f.forward.length,1);assert.equal(f.sent.at(-1).ok,true);
 await f.options.onCommand({...m,opId:'op-another-interrupt'});assert.equal(f.sent.at(-1).ok,false);assert.equal(f.forward.length,1);
});
test('D13 transient disconnect retains uploads, explicit remote shutdown resets them, and binary stays separate',t=>{
 const f=fixture(t);f.options.onStatus({state:'error',error:'fixture disconnect'});assert.equal(f.uploads.length,0);
 const payload=new Uint8Array([0,255]);f.options.onCommand({t:'upload',source:'a'.repeat(64)},payload);assert.equal(f.uploads[0].p,payload);
 f.options.onStatus({state:'off'});assert.equal(f.uploads.at(-1),'reset');
});
test('legacy remote commands receive a main-owned epoch and revocation blocks queued delivery',async t=>{
 const f=fixture(t);f.options.onCommand({t:'new',from:'phone',reqId:'legacy',_remoteEpoch:'forged'});
 assert.equal(f.forward.at(-1)._remoteEpoch,f.state().operations.agentEpoch);
 f.wc.isLoading=()=>true;const delayed=f.options.onCommand(f.command({t:'new',opId:'pending-after-close'}));await Promise.resolve();
 vm.runInContext('config.remote.enabled=false;remoteBroker.dispose();operationLedger.invalidate();',f.context);
 f.wc.emit('did-finish-load');await delayed;await new Promise(r=>setTimeout(r,850));assert.equal(f.forward.length,1);
});

test('stage3 ownerless running sessions preserve phone question answers and reject changed retries',async t=>{
 const f=fixture(t),responses=[],input={questions:[{question:'主题？',options:[{label:'深色'}]}]};
 const s={convKey:'question-chat',sessionId:'question-session',opts:{cwd:f.a},busy:true,turnId:1,generation:0,permissions:new Map([['question',{tool_name:'AskUserQuestion',input}]]),owner:null,respondPermission:async(id,response)=>{responses.push(response);s.permissions.delete(id);}};
 f.sessions.set(s.convKey,s);vm.runInContext('publishRemoteState()',f.context);
 const m=f.command({t:'permission',convKey:s.convKey,requestId:'question',allow:true,answers:{'主题？':'深色'}});
 await f.options.onCommand(m);assert.equal(f.sent.at(-1).ok,true);
 assert.deepEqual(JSON.parse(JSON.stringify(responses[0])),{behavior:'allow',updatedInput:{...input,answers:{'主题？':'深色'}}});
 await f.options.onCommand({...m,reqId:'changed',answers:{'主题？':'浅色'}});assert.equal(f.sent.at(-1).ok,false);assert.equal(f.sent.at(-1).status,'conflict');assert.equal(responses.length,1);
});
test('stage3 ownerless plan decisions match desktop feedback and execution mode',async t=>{
 const f=fixture(t),responses=[],s={convKey:'plan-chat',sessionId:'plan-session',opts:{cwd:f.a},busy:true,turnId:1,generation:0,owner:null,permissions:new Map(),respondPermission:async(id,response)=>{responses.push(response);s.permissions.delete(id);}};
 f.sessions.set(s.convKey,s);
 for(const [id,tool,allow] of [['skip','AskUserQuestion',false],['revise','ExitPlanMode',false],['execute','ExitPlanMode',true]]){
  s.permissions.set(id,{tool_name:tool,input:{plan:'执行计划'}});vm.runInContext('publishRemoteState()',f.context);
  await f.options.onCommand(f.command({t:'permission',convKey:s.convKey,requestId:id,allow,opId:'stage3-'+id}));assert.equal(f.sent.at(-1).ok,true);
 }
 assert.equal(responses[0].message,'用户跳过了这个问题');assert.equal(responses[1].message,'用户希望继续完善计划，暂不执行');assert.equal(responses[2].updatedInput.plan,'执行计划');assert.equal(f.context.config.permissionMode,'acceptEdits');
});
test('stage3 ownerless question validation and failed writes retain a retryable request',async t=>{
 const f=fixture(t),responses=[],s={convKey:'retry-chat',sessionId:'retry-session',opts:{cwd:f.a},busy:true,turnId:1,generation:0,owner:null,permissions:new Map([['question',{tool_name:'AskUserQuestion',input:{questions:[{question:'主题？'}]}}]]),respondPermission:async(id,response)=>{responses.push(response);throw Error('写入失败');}};
 f.sessions.set(s.convKey,s);vm.runInContext('publishRemoteState()',f.context);
 let i=0;
 for(const answers of [undefined,null,[],{'未知问题':'x'},{'主题？':3}]){
  await f.options.onCommand(f.command({t:'permission',convKey:s.convKey,requestId:'question',allow:true,answers,opId:'invalid-question-'+i++}));
  assert.equal(f.sent.at(-1).ok,false);assert.equal(responses.length,0);assert.equal(s.permissions.has('question'),true);
 }
 await f.options.onCommand(f.command({t:'permission',convKey:s.convKey,requestId:'question',allow:true,answers:{'主题？':'深色'},opId:'failed-question-write'}));
 assert.equal(f.sent.at(-1).ok,false);assert.match(f.sent.at(-1).error,/写入失败/);assert.equal(s.permissions.has('question'),true);
 s.respondPermission=async(id,response)=>{responses.push(response);s.permissions.delete(id);};
 await f.options.onCommand(f.command({t:'permission',convKey:s.convKey,requestId:'question',allow:true,answers:{'主题？':'深色'},opId:'retry-question-write'}));
 assert.equal(f.sent.at(-1).ok,true);assert.equal(responses.at(-1).updatedInput.answers['主题？'],'深色');
});
