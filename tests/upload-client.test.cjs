'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {createUploads}=require('../src/remote-upload');
let createBinaryUploadClient;try{({createBinaryUploadClient}=require('../remote/web/upload-client'));}catch{}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(fn){for(let i=0;i<5000;i++){if(fn())return;await new Promise(resolve=>setTimeout(resolve,1));}assert.fail('upload did not reach expected state');}
function fixture(t){
  assert.equal(typeof createBinaryUploadClient,'function','binary client must be implemented');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'upload-client-'));let online=true,epoch='epoch-client',window='window-client',authContext='1'.repeat(64),serial=0,time=1000,filter=(m)=>m,intercept=null;
  const pending=new Map(),calls=[],timers=new Map();
  const backend=createUploads({rootDir:path.join(dir,'files'),tempDir:path.join(dir,'partial'),getOperationContext:()=>({agentEpoch:epoch,opWindow:window,retryMs:120000}),now:()=>time,send:ack=>{
    const cb=pending.get(ack.reqId);if(!cb)return;pending.delete(ack.reqId);const result=filter(ack);if(result)queueMicrotask(()=>cb(null,result));
  }});
  function send(type,fields,cb,payload){const reqId='req-'+(++serial);pending.set(reqId,cb);calls.push({type,...fields,payload});const rejected=intercept?.({type,reqId,fields,payload});if(rejected){queueMicrotask(()=>cb(null,rejected));return reqId;}backend.handle({t:type,from:'phone',source:'e'.repeat(64),reqId,...fields},payload);return reqId;}
  const client=createBinaryUploadClient({canSend:()=>online,context:()=>({agentEpoch:epoch,opWindow:window,retryMs:120000,authContext}),crypto:crypto.webcrypto,now:()=>time,
    request:(type,fields,cb)=>send(type,fields,cb),requestBinary:(header,bytes,cb)=>send('upload',header,cb,bytes),cancelRequest:id=>pending.delete(id),
    setTimer:(fn,ms)=>{const id=++serial;timers.set(id,{fn,at:time+ms});return id;},clearTimer:id=>timers.delete(id),onChange:()=>{}});
  const attachment=(data=Buffer.alloc(524289,27))=>{const file=new File([data],'same.bin',{type:'application/octet-stream'});return {file,name:file.name,size:file.size,status:'queued'};};
  t.after(async()=>{await backend.reset();fs.rmSync(dir,{recursive:true,force:true});});
  return {client,attachment,calls,backend,dir,pending,timers,setFilter:fn=>filter=fn,setIntercept:fn=>intercept=fn,setOnline:v=>online=v,setEpoch:v=>epoch=v,setWindow:v=>window=v,setAuth:v=>authContext=v,
    advance:ms=>{time+=ms;for(const [id,timer]of [...timers])if(timer.at<=time){timers.delete(id);timer.fn();}}};
}
test('binary client sends sequential raw blocks and completes against the real receiver',async t=>{
  const f=fixture(t),a=f.attachment();f.client.start(a);await until(()=>a.status==='done');
  assert.deepEqual(fs.readFileSync(a.path),Buffer.alloc(524289,27));assert.deepEqual(f.calls.map(m=>m.type),['upload_init','upload','upload']);assert.equal(a.file,null);
  assert.equal(f.calls.some(m=>m.data!==undefined),false);assert.equal(JSON.stringify(a).includes('resumeToken'),false);
});
test('lost init ACK resumes through status with the original File and token',async t=>{
  const f=fixture(t),a=f.attachment(),file=a.file;f.setFilter(m=>m.nextSeq===0?null:m);f.client.start(a);await until(()=>f.calls.length===1);
  f.client.pause(a,'offline');assert.equal(a.status,'paused');assert.equal(a.file,file);
  f.setFilter(m=>m);f.client.resume(a);await until(()=>a.status==='done');assert.equal(f.calls.filter(m=>m.type==='upload_init').length,1);
  assert.equal(f.calls[1].type,'upload_status');assert.equal(f.calls[1].resumeToken,f.calls[0].resumeToken);
});
test('lost middle ACK advances only after local pending chain matches server progress',async t=>{
  const f=fixture(t),a=f.attachment();let dropped=false;f.setFilter(m=>{if(m.nextSeq===1){dropped=true;return null;}return m;});f.client.start(a);await until(()=>dropped);
  f.client.pause(a,'offline');f.setFilter(m=>m);f.client.resume(a);await until(()=>a.status==='done');
  assert.deepEqual(f.calls.filter(m=>m.type==='upload').map(m=>m.offset),[0,524288]);
});
test('lost final ACK uses completion cache and never initializes or publishes a second file',async t=>{
  const f=fixture(t),a=f.attachment(Buffer.from('end'));let dropped=false;f.setFilter(m=>{if(m.done){dropped=true;return null;}return m;});f.client.start(a);await until(()=>dropped);
  f.client.pause(a,'offline');f.setFilter(m=>m);f.client.resume(a);await until(()=>a.status==='done');
  assert.equal(f.calls.filter(m=>m.type==='upload_init').length,1);assert.equal(f.calls.filter(m=>m.type==='upload').length,1);assert.equal(fs.readFileSync(a.path,'utf8'),'end');
});
test('a foreign prefix or impossible progress fails without sending another block',async t=>{
  const f=fixture(t),a=f.attachment();f.setFilter(m=>m.nextSeq===1?{...m,prefixHash:'0'.repeat(64)}:m);f.client.start(a);await until(()=>a.status==='failed');
  assert.equal(f.calls.filter(m=>m.type==='upload').length,1);assert.match(a.error,/校验|进度/);assert.ok(a.file);
});
test('same-name replacement File and changed epoch cannot resume old upload',async t=>{
  const f=fixture(t),a=f.attachment();f.setFilter(()=>null);f.client.start(a);await until(()=>f.calls.length===1);f.client.pause(a,'offline');a.file=new File([Buffer.alloc(a.size)],a.name);
  f.client.resume(a);assert.equal(a.status,'failed');assert.equal(f.calls.length,1);
  const b=f.attachment();f.client.start(b);await until(()=>f.calls.length===2);f.client.pause(b,'offline');f.setEpoch('epoch-new');f.client.resume(b);assert.equal(b.status,'failed');assert.equal(f.calls.length,2);
});
test('missing upload never automatically reinitializes and retry stops after two minutes',async t=>{
  const f=fixture(t),a=f.attachment();f.setFilter(()=>null);f.client.start(a);await until(()=>f.calls.length===1);f.client.pause(a,'offline');f.backend.reset();f.setFilter(m=>m);f.client.resume(a);await until(()=>a.status==='failed');
  assert.equal(f.calls.filter(m=>m.type==='upload_init').length,1);
  const b=f.attachment();f.client.start(b);await until(()=>b.status==='done'||f.calls.filter(m=>m.type==='upload_init').length===2);f.client.pause(b,'offline');f.setOnline(false);f.advance(120001);assert.equal(b.status,'failed');
});
test('cancel during asynchronous File read cannot send a late binary block',async t=>{
  const f=fixture(t);let release;const original=new File(['x'],'delay.bin');const file={name:original.name,size:1,type:'application/octet-stream',slice:()=>({arrayBuffer:()=>new Promise(resolve=>{release=resolve;})})};
  const a={file,name:file.name,size:1,status:'queued'};f.client.start(a);await until(()=>release);f.client.cancel(a);release(new Uint8Array([120]).buffer);await tick();await tick();
  assert.equal(f.calls.filter(m=>m.type==='upload').length,0);assert.equal(f.calls.filter(m=>m.type==='upload_cancel').length,1);
});
test('missing fresh context waits for reconnect instead of falsely reporting a restart',async t=>{
  const f=fixture(t),a=f.attachment();f.setFilter(()=>null);f.client.start(a);await until(()=>f.calls.length===1);f.client.pause(a,'offline');
  f.setOnline(false);f.setEpoch(undefined);f.client.resume(a);assert.equal(a.status,'paused');assert.equal(f.calls.length,1);
  f.setEpoch('epoch-client');f.setOnline(true);f.setFilter(m=>m);f.client.resume(a);await until(()=>a.status==='done');
});
test('retry budget expires even while a status request has not answered',async t=>{
  const f=fixture(t),a=f.attachment();f.setFilter(()=>null);f.client.start(a);await until(()=>f.calls.length===1);
  f.client.pause(a,'offline');f.client.resume(a);assert.equal(f.calls.at(-1).type,'upload_status');
  f.advance(120001);assert.equal(a.status,'failed');assert.ok(a.file);
});
test('pending disk IO is queried later and does not restart or resend confirmed bytes',async t=>{
  const f=fixture(t),a=f.attachment();let dropped=false;
  f.setFilter(m=>{if(m.nextSeq===1){dropped=true;return null;}return m;});f.client.start(a);await until(()=>dropped);f.client.pause(a,'offline');
  f.setFilter(m=>({...m,ok:false,code:'pending'}));f.client.resume(a);await tick();assert.equal(a.status,'paused');assert.equal(f.calls.at(-1).type,'upload_status');
  f.setFilter(m=>m);f.advance(8000);await until(()=>a.status==='done');assert.deepEqual(f.calls.filter(m=>m.type==='upload').map(m=>m.offset),[0,524288]);
});
test('changed or missing login context stops old resume without sending its token to the new login',async t=>{
  for(const next of ['2'.repeat(64),undefined]){
    const f=fixture(t),a=f.attachment(),file=a.file;f.setFilter(()=>null);f.client.start(a);await until(()=>f.calls.length===1);f.client.pause(a,'offline');f.setAuth(next);f.client.resume(a);
    assert.equal(a.status,'failed');assert.equal(a.unknown,true);assert.equal(a.file,file);assert.equal(f.calls.length,1);
    f.client.cancel(a);assert.equal(f.calls.length,1);
  }
});
test('explicit authentication change drops timers and never automatically reinitializes',async t=>{
  const f=fixture(t),a=f.attachment(),file=a.file;f.setFilter(()=>null);f.client.start(a);await until(()=>f.calls.length===1);f.client.pause(a,'offline');
  assert.equal(typeof f.client.authenticationChanged,'function');f.client.authenticationChanged(a,'登录已改变，请核对电脑');f.setAuth('2'.repeat(64));f.client.resume(a);f.advance(120001);
  assert.equal(a.file,file);assert.equal(a.status,'failed');assert.equal(f.calls.length,1);assert.equal(f.timers.size,0);
  f.client.start(a);await until(()=>f.calls.length===2);assert.equal(f.calls[1].type,'upload_init');assert.notEqual(f.calls[1].id,f.calls[0].id);assert.notEqual(f.calls[1].resumeToken,f.calls[0].resumeToken);
});
function busyReply({type,reqId,fields}){return {t:'upload_ack',reqId,id:fields.id,...(type==='upload'?{seq:fields.seq}:{}),ok:false,status:'busy',code:'busy',error:'中转忙碌，请稍后重试'};}
test('F3 a busy init pauses, replays the same init identity and never treats it as accepted progress',async t=>{
  const f=fixture(t),a=f.attachment();let rejects=1;
  f.setIntercept(input=>input.type==='upload_init'&&rejects-->0?busyReply(input):null);
  f.client.start(a);await until(()=>a.status==='paused');
  assert.equal(a.received,0);assert.equal(a.status,'paused');assert.match(a.error,/忙碌/);
  assert.equal(f.calls.filter(m=>m.type==='upload_init').length,1);
  f.advance(1000);await until(()=>a.status==='done');
  const inits=f.calls.filter(m=>m.type==='upload_init');
  assert.equal(inits.length,2);assert.equal(inits[1].id,inits[0].id);assert.equal(inits[1].resumeToken,inits[0].resumeToken);
  assert.deepEqual(fs.readFileSync(a.path),Buffer.alloc(524289,27));
});
test('F3 a busy chunk is retried from confirmed progress instead of being counted as written',async t=>{
  const f=fixture(t),a=f.attachment();let rejects=1;
  f.setIntercept(input=>input.type==='upload'&&input.fields.seq===0&&rejects-->0?busyReply(input):null);
  f.client.start(a);await until(()=>a.status==='paused');
  assert.equal(a.received,0,'a rejected block must not advance received');
  assert.equal(f.calls.filter(m=>m.type==='upload').length,1);
  f.advance(1000);await until(()=>a.status==='done');
  assert.deepEqual(f.calls.filter(m=>m.type==='upload').map(m=>m.offset),[0,0,524288]);
  assert.deepEqual(fs.readFileSync(a.path),Buffer.alloc(524289,27));
});
test('F3 a busy status query pauses within the retry budget and then resumes the original upload',async t=>{
  const f=fixture(t),a=f.attachment();let dropped=false,rejects=1;
  f.setFilter(m=>{if(m.nextSeq===1){dropped=true;return null;}return m;});
  f.client.start(a);await until(()=>dropped);f.client.pause(a,'offline');f.setFilter(m=>m);
  f.setIntercept(input=>input.type==='upload_status'&&rejects-->0?busyReply(input):null);
  f.client.resume(a);await until(()=>a.status==='paused');assert.equal(f.calls.at(-1).type,'upload_status');
  f.advance(2000);await until(()=>a.status==='done');
  assert.equal(f.calls.filter(m=>m.type==='upload_status').length,2);
  assert.deepEqual(f.calls.filter(m=>m.type==='upload').map(m=>m.offset),[0,524288]);
});
test('F3 a foreign busy acknowledgement fails closed and never schedules a replay',async t=>{
  const f=fixture(t),a=f.attachment();f.setIntercept(input=>input.type==='upload_init'?{...busyReply(input),id:'foreign-id'}:null);
  f.client.start(a);await until(()=>a.status==='failed');
  assert.match(a.error,/身份/);assert.equal(f.calls.length,1);assert.equal(f.timers.size,0);
});
test('F3 continuous busy in one retry window is capped by count without advancing the clock',async t=>{
  const f=fixture(t),a=f.attachment();f.setIntercept(input=>input.type==='upload_init'?busyReply(input):null);
  f.client.start(a);await until(()=>a.status==='paused');
  const calls=f.calls.length;
  for(let i=0;i<12&&a.status==='paused';i++){f.client.resume(a);await tick();}
  assert.equal(a.status,'failed');assert.match(a.error,/持续忙碌|次数/);assert.equal(a.received,0);
  assert.equal(f.calls.length,calls+8,'only eight busy retries are allowed in the same window');
  assert.equal(f.timers.size,0);
});
test('F3 a busy status after a lost init ACK keeps the original init identity and never creates a second upload',async t=>{
  const f=fixture(t),a=f.attachment();let dropped=false,rejects=1;
  f.setFilter(m=>{if(!dropped&&m.nextSeq===0&&m.seq===undefined){dropped=true;return null;}return m;});
  f.client.start(a);await until(()=>dropped);f.client.pause(a,'offline');f.setFilter(m=>m);
  f.setIntercept(input=>input.type==='upload_status'&&rejects-->0?busyReply(input):null);
  f.client.resume(a);await until(()=>a.status==='paused');
  assert.equal(f.calls.filter(m=>m.type==='upload_init').length,1);
  assert.equal(f.calls.filter(m=>m.type==='upload_status').length,1);
  f.advance(2000);await until(()=>a.status==='done');
  const inits=f.calls.filter(m=>m.type==='upload_init');
  assert.equal(inits.length,1);assert.equal(f.calls.filter(m=>m.type==='upload_status').length,2);
  assert.deepEqual(fs.readFileSync(a.path),Buffer.alloc(524289,27));
});
test('F3 persistent busy retries are bounded by count and time, and cancel or disconnect cannot revive them',async t=>{
  const f=fixture(t),a=f.attachment();f.setIntercept(input=>input.type==='upload_init'?busyReply(input):null);
  f.client.start(a);await until(()=>a.status==='paused');
  for(let i=0;i<20&&a.status==='paused';i++)f.advance(8000);
  assert.equal(a.status,'failed');assert.match(a.error,/忙碌|次数|暂停/);assert.ok(f.calls.length<=13);
  const b=f.attachment();f.client.start(b);await until(()=>b.status==='paused');f.client.cancel(b);const count=f.calls.length;f.advance(60000);
  assert.equal(b.status,'cancelled');assert.equal(f.calls.length,count);
  const c=f.attachment();f.client.start(c);await until(()=>c.status==='paused');f.setOnline(false);f.advance(8000);f.setOnline(true);f.setIntercept(null);f.advance(8000);await until(()=>c.status==='done');
});
