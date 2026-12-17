'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createClaudeSession}=require('../src/claude-session');
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
function fixture(overrides={}) {
  const children=[],events=[],stops=[];
  class Child extends EventEmitter {
    constructor(){super();this.stdout=new EventEmitter();this.stderr=new EventEmitter();this.stdout.setEncoding=()=>{};this.writes=[];this.stdin=new EventEmitter();Object.assign(this.stdin,{writable:true,write:(data,cb)=>{this.writes.push(JSON.parse(data));queueMicrotask(()=>cb?.());return true;},end:()=>{}});}
  }
  const Session=createClaudeSession({prepareLaunch:async()=>({bin:'/fixture',args:[],env:{},cwd:'/fixture'}),signature:o=>o.model||'',onEvent:(s,m)=>events.push(m),notifyDone:()=>{},onRate:()=>{},spawn:()=>{const p=new Child();children.push(p);queueMicrotask(()=>p.emit('spawn'));return p;},stopProcess:p=>{stops.push(p);return Promise.resolve();},...overrides});
  return {s:new Session('fixture',{cwd:'/fixture'}),children,events,stops,Session};
}
test('B7 concurrent send and ensureStarted share one startup and write each message once',async()=>{
  const ready=deferred();let launches=0;const f=fixture({prepareLaunch:async()=>{launches++;await ready.promise;return {bin:'/fixture',args:[],env:{}};}});
  const sends=[f.s.send('first',{}),f.s.send('second',{}),f.s.ensureStarted()];
  await Promise.resolve();ready.resolve();await Promise.all(sends);
  assert.equal(launches,1);assert.equal(f.children.length,1);assert.deepEqual(f.children[0].writes.map(x=>x.message.content),['first','second']);
});
test('B7 stop during async startup cannot launch an orphan and a later send can retry',async()=>{
  const ready=deferred();const f=fixture({prepareLaunch:async()=>{await ready.promise;return {bin:'/fixture',args:[],env:{}};}});
  const sending=f.s.send('cancelled',{});await Promise.resolve();await Promise.resolve();f.s.kill();ready.resolve();
  await assert.rejects(sending,/停止|取消/);assert.equal(f.children.length,0);
  await f.s.send('retry',{});assert.equal(f.children.length,1);
});
test('B7 failed preparation releases the startup lock for an explicit retry',async()=>{
  let calls=0;const f=fixture({prepareLaunch:async()=>{if(++calls===1)throw new Error('fixture launch failed');return {bin:'/fixture',args:[]};}});
  await assert.rejects(f.s.send('first',{}),/fixture/);await f.s.send('second',{});assert.equal(f.children.length,1);
});
test('B8 old output and incomplete lines cannot change the replacement session',async()=>{
  const f=fixture();await f.s.send('first',{});const old=f.children[0];old.stdout.emit('data','{"type":"assistant"');await f.s.kill();await f.s.send('second',{});
  old.stdout.emit('data',',"session_id":"wrong"}\n');old.emit('exit',1,null);old.stderr.emit('data','old error');
  f.children[1].stdout.emit('data','{"type":"system","session_id":"right"}\n');
  assert.equal(f.s.sessionId,'right');assert.equal(f.s.proc,f.children[1]);assert.equal(f.s.stderr,'');assert.equal(f.events.some(x=>x.session_id==='wrong'),false);
});
test('B9 a closed or failing stdin rejects send instead of acknowledging delivery',async()=>{
  const f=fixture();await f.s.ensureStarted();f.children[0].stdin.writable=false;
  await assert.rejects(f.s.send('first',{}),/输入|写入|发送/);
  const g=fixture();await g.s.ensureStarted();g.children[0].stdin.write=(_data,cb)=>queueMicrotask(()=>cb(new Error('fixture EPIPE')));
  await assert.rejects(g.s.send('second',{}),/EPIPE/);
});
test('B13 kill settles outstanding control requests and removes permission requests',async()=>{
  const f=fixture();await f.s.ensureStarted();f.children[0].stdout.emit('data','{"type":"control_request","request_id":"permit","request":{"subtype":"can_use_tool"}}\n');
  const response=f.s.request({subtype:'fixture'},60000);await f.s.kill();assert.equal((await response).subtype,'error');assert.equal(f.s.permissions.size,0);
});
test('B3 stop followed immediately by send switches processes before the stop write acknowledgement',async()=>{
  const timers=[];const f=fixture({setTimer:(fn,ms)=>{const t={fn,ms};timers.push(t);return t;},clearTimer:()=>{}});
  await f.s.send('first',{});const stop=f.s.interrupt();const old=timers.find(t=>t.ms===3000);
  await f.s.send('second',{});await stop;old.fn();
  assert.equal(f.children.length,2);assert.equal(f.stops.length,1);assert.equal(f.s.proc,f.children[1]);assert.equal(f.s.busy,true);
});
test('B8 a late failed automatic control reply cannot report an error against a replacement process',async()=>{
  const f=fixture();await f.s.send('first',{});let finish;
  f.children[0].stdin.write=(_data,cb)=>{finish=cb;};
  f.children[0].stdout.emit('data','{"type":"control_request","request_id":"old-form","request":{"subtype":"elicitation"}}\n');
  await f.s.kill();await f.s.send('second',{});finish(new Error('old EPIPE'));await Promise.resolve();
  assert.equal(f.events.some(m=>m.type==='app_error'),false);assert.equal(f.s.busy,true);assert.equal(f.s.proc,f.children[1]);
});
test('B10 concurrent responses to one permission request write only once',async()=>{
  const f=fixture();await f.s.ensureStarted();f.children[0].stdout.emit('data','{"type":"control_request","request_id":"permit","request":{"subtype":"can_use_tool"}}\n');
  const results=await Promise.allSettled([f.s.respondPermission('permit',{behavior:'allow'}),f.s.respondPermission('permit',{behavior:'allow'})]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.children[0].writes.length,1);
});
test('A2/B7 a safe phone send queued during broad-permission startup cannot reuse that process',async()=>{
  const ready=deferred();const f=fixture({prepareLaunch:async()=>{await ready.promise;return {bin:'/fixture',args:[]};}});
  const desktop=f.s.send('desktop',{permissionMode:'bypassPermissions'});await Promise.resolve();
  const phone=f.s.send('phone',{permissionMode:'default',requiredPermissionMode:'default'});ready.resolve();await desktop;
  await assert.rejects(phone,/权限/);assert.equal(f.children[0].writes.length,1);
  assert.equal(f.events.filter(m=>m.type==='app_permission_mode').at(-1).permissionMode,'bypassPermissions');
});
test('A2 mode announcement reflects the actual process and precedes startup/user input',async()=>{
  const order=[];const f=fixture({onEvent:(_s,m)=>{if(m.type==='app_permission_mode')order.push(m.permissionMode);},prepareLaunch:async()=>{order.push('launch');return {bin:'/fixture',args:[]};}});
  await f.s.send('first',{permissionMode:'default'});assert.deepEqual(order,['default','launch']);
  await f.s.send('second',{permissionMode:'bypassPermissions'});assert.deepEqual(order,['default','launch','default']);
});
test('额度：model identity follows the actual running process when later input selects another provider',async()=>{
  const rate=[];const f=fixture({onRate:(info,s)=>rate.push({info,ref:s.opts.model})});
  await f.s.send('one',{model:'ext:first/vendor/model'});
  f.children[0].stdout.emit('data','{"type":"system","session_id":"rate-fixture"}\n');
  await assert.rejects(f.s.send('insert',{model:'ext:second/other'}),/CRAB_SWITCH_NOT_SENT/);
  assert.equal(f.children[0].writes.length,1);
  assert.deepEqual(f.events.filter(e=>e.type==='app_model_ref').map(e=>e.modelRef),['ext:first/vendor/model']);
  f.children[0].stdout.emit('data','{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}\n');
  assert.equal(rate[0].ref,'ext:first/vendor/model');
  f.children[0].stdout.emit('data','{"type":"result"}\n');
  await f.s.send('next',{model:'ext:second/other'});
  assert.equal(f.events.filter(e=>e.type==='app_model_ref').at(-1).modelRef,'ext:second/other');
});
test('13B revoked phone authorization during final model event cannot write the user message',async()=>{
  let active=true;const f=fixture({onEvent:(_s,event)=>{if(event.type==='app_model_ref')active=false;}});
  await assert.rejects(f.s.send([{type:'text',text:'无害测试'}],{},undefined,()=>{if(!active)throw Error('授权已撤销');}),/授权已撤销/);
  assert.equal(f.children.length,1);assert.equal(f.children[0].writes.length,0);await f.s.kill();
});
test('13B schedule registration runs after the final authorization check and after starting the write',async()=>{
 let allowed=true,registered=0;const rejected=fixture({onEvent:(_s,event)=>{if(event.type==='app_model_ref')allowed=false;}});
 await assert.rejects(rejected.s.send('无害测试',{},undefined,()=>{if(!allowed)throw Error('授权已撤销');},()=>registered++),/授权已撤销/);assert.equal(registered,0);assert.equal(rejected.children[0].writes.length,0);await rejected.s.kill();
 const accepted=fixture();await accepted.s.send('无害测试',{},undefined,()=>{},()=>{assert.equal(accepted.children[0].writes.length,1);registered++;});assert.equal(registered,1);assert.equal(accepted.children[0].writes.length,1);await accepted.s.kill();
});
test('13B schedule start is not recorded if stdin rejects before a write begins',async()=>{
 const f=fixture();await f.s.ensureStarted();let registered=0;f.children[0].stdin.write=()=>{throw Error('fixture write failed');};
 await assert.rejects(f.s.send('无害测试',{},undefined,()=>{},()=>registered++),/fixture write failed/);assert.equal(registered,0);await f.s.kill();
});
test('13B a synchronous cancellation during post-write registration cannot precede the committed write',async()=>{
 const f=fixture();let allowed=true,registered=0;await f.s.send('无害测试',{},undefined,()=>{if(!allowed)throw Error('授权已撤销');},()=>{assert.equal(f.children[0].writes.length,1);allowed=false;registered++;});assert.equal(registered,1);assert.equal(f.children[0].writes.length,1);await f.s.kill();
});
test('13B a synchronous stdin write callback failure does not record a scheduled start',async()=>{
 const f=fixture();await f.s.ensureStarted();let registered=0;f.children[0].stdin.write=(_data,cb)=>{cb(Error('fixture immediate callback failure'));return false;};
 await assert.rejects(f.s.send('无害测试',{},undefined,()=>{},()=>registered++),/immediate callback failure/);assert.equal(registered,0);await f.s.kill();
});
test('13B synchronous write acknowledgement cannot hide a start-registration error',async()=>{
 const f=fixture();await f.s.ensureStarted();f.children[0].stdin.write=(_data,cb)=>{cb();return true;};
 await assert.rejects(f.s.send('无害测试',{},undefined,()=>{},()=>{throw Error('fixture registration failed');}),/registration failed/);await f.s.kill();
});
test('13B synchronous acknowledgement during start registration cannot hide its failure',async()=>{
 const f=fixture();await f.s.ensureStarted();let done;f.children[0].stdin.write=(_data,cb)=>{done=cb;return true;};
 await assert.rejects(f.s.send('无害测试',{},undefined,()=>{},()=>{done();throw Error('fixture reentrant registration failure');}),/reentrant registration failure/);await f.s.kill();
});
test('13B an asynchronous write error after registration remains a failure',async()=>{
 const f=fixture();await f.s.ensureStarted();let registered=0;f.children[0].stdin.write=(_data,cb)=>{queueMicrotask(()=>cb(Error('fixture async write failure')));return true;};
 await assert.rejects(f.s.send('无害测试',{},undefined,()=>{},()=>registered++),/async write failure/);assert.equal(registered,1);await f.s.kill();
});
