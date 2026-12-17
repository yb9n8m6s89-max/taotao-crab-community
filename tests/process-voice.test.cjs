'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');const {EventEmitter,once}=require('node:events');
const {stopProcess}=require('../src/process-tree');
const {createVoiceManager}=require('../src/voice-manager');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test('B13 termination kills an owned child and TERM-resistant descendant',async t=>{
  if(process.platform==='win32')return t.skip('POSIX process groups');
  const code=`const {spawn}=require('node:child_process');process.on('SIGTERM',()=>{});const c=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});console.log('ready');setInterval(()=>{},1000)"],{stdio:['ignore','pipe','ignore']});c.stdout.once('data',()=>console.log(c.pid));setInterval(()=>{},1000);`;
  const p=spawn(process.execPath,['-e',code],{detached:true,stdio:['pipe','pipe','pipe']});
  t.after(()=>{try{process.kill(-p.pid,'SIGKILL');}catch{}});
  const [data]=await once(p.stdout,'data');const descendant=Number(data.toString().trim());assert.ok(descendant>0);
  const closed=once(p,'close');await stopProcess(p,{graceMs:80});await closed;
  let alive=true;for(let i=0;i<50;i++){try{process.kill(descendant,0);}catch(e){if(e.code==='ESRCH'){alive=false;break;}}await sleep(20);}
  assert.equal(alive,false,'descendant must exit');
});
function voiceFixture(overrides={}){
  const children=[],stops=[],events=[];
  const manager=createVoiceManager({spawn:()=>{const p=new EventEmitter();p.stdout=new EventEmitter();p.stderr=new EventEmitter();p.stdout.setEncoding=()=>{};p.stdin=new EventEmitter();Object.assign(p.stdin,{writable:true,write:(_s,cb)=>cb?.(),end:()=>{}});children.push(p);return p;},stopProcess:p=>{stops.push(p);return overrides.stopProcess?overrides.stopProcess(p):Promise.resolve();},graceMs:5});
  const wc={id:1,isDestroyed:()=>false,send:(_ch,m)=>events.push(m)};
  return {manager,wc,children,stops,events};
}
test('B13 voice spawn errors are contained and allow a subsequent recording',()=>{
  const f=voiceFixture();f.manager.start(f.wc,'/fixture','zh-CN');f.children[0].emit('error',new Error('fixture speech unavailable'));
  assert.match(f.events[0].message,/fixture/);assert.equal(f.manager.size,0);f.manager.start(f.wc,'/fixture','zh-CN');assert.equal(f.manager.size,1);
  f.children[0].emit('close');assert.equal(f.manager.size,1,'old close cannot remove replacement');f.children[1].emit('close');
});
test('wake microphone lease releases only after the actual speech process cleanup',async()=>{
  let release;const gate=new Promise(r=>release=r),stopped=[];const f=voiceFixture({stopProcess:()=>gate});
  f.manager.start(f.wc,'/fixture','zh-CN',{onStopped:()=>stopped.push('old')});
  f.children[0].emit('error',new Error('fixture'));let closed=false;const closing=f.manager.closeWindow(1).then(()=>closed=true);
  await sleep(1);assert.equal(closed,false);assert.deepEqual(stopped,[]);
  release();await closing;assert.deepEqual(stopped,['old']);f.children[0].emit('close');assert.deepEqual(stopped,['old']);
  f.manager.start(f.wc,'/fixture','zh-CN',{onStopped:()=>stopped.push('new')});f.children[1].emit('close');assert.deepEqual(stopped,['old','new']);
});
test('B13 closing one window stops only its voice process; quit stops all',async()=>{
  const f=voiceFixture();f.manager.start(f.wc,'/fixture','zh-CN');f.manager.start({...f.wc,id:2},'/fixture','zh-CN');
  await f.manager.closeWindow(1);assert.deepEqual(f.stops,[f.children[0]]);assert.equal(f.manager.size,1);
  await f.manager.stopAll();assert.deepEqual(f.stops,f.children);assert.equal(f.manager.size,0);
});
test('B13 voice stop has a bounded fallback when the speech process ignores stdin',async()=>{
  const f=voiceFixture();f.manager.start(f.wc,'/fixture','zh-CN');f.manager.stop(1);await sleep(20);assert.deepEqual(f.stops,f.children);assert.equal(f.manager.size,0);
});
for(const broken of ['closed','callback','throw'])test('B13 voice stop emits a terminal event when stdin fails: '+broken,()=>{
  const f=voiceFixture();f.manager.start(f.wc,'/fixture','zh-CN');const p=f.children[0];
  if(broken==='closed')p.stdin.writable=false;
  if(broken==='callback')p.stdin.write=(_s,cb)=>cb(new Error('fixture EPIPE'));
  if(broken==='throw')p.stdin.write=()=>{throw new Error('fixture write failure');};
  f.manager.stop(1);p.emit('close');assert.equal(f.manager.size,0);assert.equal(f.events.filter(m=>m.type==='error'||m.type==='end').length,1);
});
