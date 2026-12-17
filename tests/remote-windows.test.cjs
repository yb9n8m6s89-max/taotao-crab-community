'use strict';
const test=require('node:test'),assert=require('node:assert/strict');const {EventEmitter}=require('node:events');
const {createRemoteWindows}=require('../src/remote-windows');
function fixture(){
  const windows=[],sessions=new Map(),sent=[],timers=[];
  const win=id=>{const wc=new EventEmitter();Object.assign(wc,{id,dead:false,loading:false,isDestroyed(){return this.dead;},isLoading(){return this.loading;},send:(ch,msg)=>sent.push({id,ch,msg})});const w={webContents:wc,isDestroyed:()=>wc.dead};windows.push(w);return w;};
  const a=win(1),b=win(2);let active=b;
  const api=createRemoteWindows({getWindows:()=>windows.filter(w=>!w.isDestroyed()),getSessions:()=>sessions,activeWindow:()=>active,createWindow:()=>win(3),send:m=>sent.push({remote:m}),setTimer:(fn,ms)=>{timers.push(fn);fn.ms=ms;return fn;},clearTimer:()=>{}});
  return {api,windows,sessions,sent,timers,a,b};
}
test('额度：active process identity overrides a stale renderer name but idle model selections survive',()=>{
  const f=fixture();f.api.update(f.a.webContents,{convs:[{key:'run',modelRef:'ext:wrong/m'},{key:'idle',modelRef:'ext:next/m'}]});
  f.sessions.set('run',{convKey:'run',opts:{model:'ext:actual/m'},busy:true,permissions:new Map()});
  f.sessions.set('idle',{convKey:'idle',opts:{model:'ext:prior/m'},busy:false,permissions:new Map()});
  const cs=f.api.snapshot().convs;assert.equal(cs.find(c=>c.key==='run').modelRef,'ext:actual/m');assert.equal(cs.find(c=>c.key==='idle').modelRef,'ext:next/m');
});
test('B10 commands target the conversation owner instead of the focused window',()=>{
  const f=fixture();f.sessions.set('key',{convKey:'key',sessionId:'sid',owner:f.a.webContents,opts:{cwd:'/a'},busy:true,permissions:new Map()});
  for(const t of ['send','interrupt','permission','open'])f.api.deliver({t,convKey:'key'});
  assert.deepEqual(f.sent.map(m=>m.id),[1,1,1,1]);
  f.api.update(f.a.webContents,{t:'state',convs:[{key:'unsent'}],sessions:[]});f.api.deliver({t:'send',convKey:'unsent'});assert.equal(f.sent.at(-1).id,1);
});
test('B10 snapshots aggregate windows and retain a running session whose window closed',()=>{
  const f=fixture();f.api.update(f.a.webContents,{t:'state',workspace:'/a',convs:[{key:'one',running:true}],sessions:[{id:'sa',cwd:'/a'}]});
  assert.equal(f.api.snapshot().complete,false);
  f.api.update(f.b.webContents,{t:'state',workspace:'/b',convs:[{key:'two',running:false}],sessions:[{id:'sb',cwd:'/b'}]});
  let state=f.api.snapshot();assert.equal(state.complete,true);assert.equal(state.convs.length,2);assert.equal(state.sessions.length,2);assert.equal(state.workspace,'/b');
  f.sessions.set('one',{convKey:'one',sessionId:'sa',owner:f.a.webContents,opts:{cwd:'/a'},busy:true,permissions:new Map([['permit',{}]])});
  f.a.webContents.dead=true;f.api.remove(1);state=f.api.snapshot();assert.ok(state.convs.some(c=>c.key==='one' && c.running && c.perms.includes('permit')));
});
test('B21 delayed dispatch to a closed window returns an error without touching destroyed contents',()=>{
  const f=fixture();f.b.webContents.loading=true;
  f.api.deliver({t:'send',from:'phone',reqId:'pending'});f.b.webContents.emit('did-finish-load');f.b.webContents.dead=true;f.timers.find(fn=>fn.ms===800)();
  assert.equal(f.sent.some(x=>x.id===2),false);assert.equal(f.sent.at(-1).remote.ok,false);assert.equal(f.sent.at(-1).remote.reqId,'pending');
});
test('B21 closing before did-finish-load replies exactly once and clears deferred listeners',()=>{
  const f=fixture();f.b.webContents.loading=true;f.api.deliver({t:'send',from:'phone',reqId:'closed-before-load'});
  f.b.webContents.dead=true;f.b.webContents.emit('destroyed');
  assert.equal(f.sent.length,1);assert.equal(f.sent[0].remote.ok,false);assert.equal(f.b.webContents.listenerCount('did-finish-load'),0);
  for(const timer of f.timers)timer();assert.equal(f.sent.length,1);
});

test('D5 deletion can detect another open view without confusing equal ids in another workspace',()=>{
  const f=fixture();
  f.api.update(f.a.webContents,{convs:[{key:'one',sessionId:'same',cwd:'/a'}]});
  f.api.update(f.b.webContents,{convs:[{key:'two',sessionId:'same',cwd:'/b'}]});
  assert.equal(f.api.sessionViewCount('/a','same'),1);
  f.api.update(f.b.webContents,{convs:[{key:'two',sessionId:'same',cwd:'/a'}]});
  assert.equal(f.api.sessionViewCount('/a','same'),2);
  f.a.webContents.dead=true;assert.equal(f.api.sessionViewCount('/a','same'),1);
});
test('13B an empty conversation remains routed to its owner after focus changes',()=>{
 const f=fixture();f.api.update(f.a.webContents,{active:'other',convs:[{key:'empty-a',cwd:'/safe',title:'新对话'},{key:'other',cwd:'/safe'}]});f.api.update(f.b.webContents,{active:'b',convs:[{key:'b',cwd:'/safe'}]});
 f.api.deliver({t:'open',convKey:'empty-a',cwd:'/safe',from:'phone',reqId:'fixture'});assert.equal(f.sent.at(-1).id,1);assert.equal(f.sent.at(-1).msg.convKey,'empty-a');
});
