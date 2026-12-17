'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {createRemoteManagement}=require('../src/remote-management'),{createRemoteWindows}=require('../src/remote-windows'),{createClaudeSession}=require('../src/claude-session');
const deferred=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve:v=>resolve(v)};};
function guard(){let current=true;return {check:()=>{if(!current)throw Error('remote revoked');},revoke:()=>{current=false;}};}
test('revocation while history is loading prevents rename and pin persistence',async()=>{
  for(const action of ['rename','pin']){const g=guard(),ready=deferred();let writes=0;
    const api=createRemoteManagement({getConfig:()=>({workspaces:['/a'],titles:{},pinned:[]}),validateCwd:x=>x,listSessions:()=>ready.promise,saveConfig:()=>writes++,assertCurrent:g.check});
    const pending=api.sessionAction({cwd:'/a',sessionId:'chat',action,title:'late',pinned:true});g.revoke();ready.resolve([{id:'chat'}]);
    await assert.rejects(pending,/revoked/);assert.equal(writes,0);
  }
});
test('revoked queued renderer mutations never reach a newly loaded window',()=>{
  for(const type of ['new','send','permission','interrupt','session_action','setopt']){const g=guard(),wc=new EventEmitter(),sent=[],timers=[];
    Object.assign(wc,{id:1,isDestroyed:()=>false,isLoading:()=>true,send:(_c,m)=>sent.push(m)});const w={webContents:wc,isDestroyed:()=>false};
    const api=createRemoteWindows({getWindows:()=>[w],getSessions:()=>new Map(),activeWindow:()=>w,createWindow:()=>w,send:()=>{},validateCommand:g.check,setTimer:(fn,ms)=>{timers.push({fn,ms});return fn;},clearTimer:()=>{}});
    api.deliver({t:type,reqId:'one'});g.revoke();wc.emit('did-finish-load');timers.find(x=>x.ms===800).fn();assert.equal(sent.length,0);
  }
});
test('revoked schedule requests never start their configured task',async()=>{
  const g=guard();g.revoke();let runs=0;
  const api=createRemoteManagement({getConfig:()=>({workspaces:['/a'],schedules:[{id:'task',cwd:'/a'}]}),validateCwd:x=>x,assertCurrent:g.check,runSchedule:()=>runs++});
  await assert.rejects(api.run({id:'task'}),/revoked/);assert.equal(runs,0);
});
function sessionFixture(prepareLaunch){const children=[],stops=[];
  const Session=createClaudeSession({prepareLaunch,signature:()=>'',stopProcess:p=>{stops.push(p);return Promise.resolve();},spawn:()=>{const p=new EventEmitter();p.stdout=new EventEmitter();p.stdout.setEncoding=()=>{};p.stderr=new EventEmitter();p.writes=[];p.stdin=new EventEmitter();Object.assign(p.stdin,{writable:true,write:(text,cb)=>{p.writes.push(JSON.parse(text));queueMicrotask(()=>cb());}});children.push(p);queueMicrotask(()=>p.emit('spawn'));return p;}});
  return {s:new Session('chat',{cwd:'/fixture'}),children,stops};}
test('revocation after launch preparation never spawns a remote child',async()=>{
  const g=guard(),ready=deferred(),started=deferred(),f=sessionFixture(async()=>{started.resolve();await ready.promise;return {bin:'/fixture',args:[]};});
  const pending=f.s.send('late',{},'id',g.check);await started.promise;g.revoke();ready.resolve();await assert.rejects(pending,/revoked/);assert.equal(f.children.length,0);
  await f.s.send('local');assert.equal(f.children.length,1);assert.equal(f.children[0].writes[0].message.content,'local');
});
test('revoked send waiting behind local startup cannot write or kill the local task',async()=>{
  const g=guard(),ready=deferred(),f=sessionFixture(async()=>{await ready.promise;return {bin:'/fixture',args:[]};});
  const local=f.s.send('local');const remote=f.s.send('remote',{},'remote-id',g.check);g.revoke();ready.resolve();await local;await assert.rejects(remote,/revoked/);
  assert.equal(f.children.length,1);assert.deepEqual(f.children[0].writes.map(m=>m.message.content),['local']);assert.equal(f.stops.length,0);
});
