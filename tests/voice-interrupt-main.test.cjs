'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),{PassThrough}=require('node:stream'),crypto=require('node:crypto');
const {createInterruptMain}=require('../src/voice/interrupt-main');
const tick=()=>new Promise(r=>setImmediate(r)),deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
function wav(){const b=Buffer.alloc(3244);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(3200,40);for(let i=44;i<b.length;i+=2)b.writeInt16LE(1000,i);return b;}
function fixture(t,options={}){
  const routes=new Map(),children=[],stops=[],events=[],timers=new Map();let epoch=1,dead=false;
  const sender={id:1,mainFrame:{},isDestroyed:()=>dead,send:(channel,data)=>events.push({channel,...data})},event={sender,senderFrame:sender.mainFrame};
  const spawn=(...args)=>{const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.args=args;children.push(child);return child;};
  const api=createInterruptMain({handle:(n,fn)=>routes.set(n,fn),getOwner:()=> 'desktop:1',getSender:id=>id==='desktop:1'?sender:null,getEpoch:()=>epoch,
    workerPath:'/fixture/worker.cjs',runtimeDirectory:'/fixture/runtime',modelDirectory:'/fixture/model',transcribeBin:'/fixture/asr',getWords:()=>['停一下','等一下'],exists:()=>true,
    spawn,stopProcess:async c=>{stops.push(c);},setTimer:fn=>{const id={};timers.set(id,fn);return id;},clearTimer:id=>timers.delete(id),...options});
  t.after(()=>api.dispose());
  return {api,event,children,stops,events,timers,sender,call:(name,input,e=event)=>routes.get('voice-interrupt:'+name)(e,input),setEpoch:v=>epoch=v,setDead:v=>dead=v,
    ready:c=>c.stdout.write('{"type":"ready"}\n'),keyword:(c,word='停一下')=>c.stdout.write(JSON.stringify({type:'keyword',word})+'\n')};
}
test('interrupt IPC rejects foreign frames, extra fields and absent audio before starting work',async t=>{
  let calls=0;const h=fixture(t,{command:async()=>{calls++;}});
  for(const [name,input,event] of [['start',{}, {...h.event,senderFrame:{}}],['start',{owner:'desktop:2'}],['push',{}],['transcribe',{audio:wav()}],['transcribe',{audio:'bad',requestId:crypto.randomUUID()}]]){
    const r=await h.call(name,input,event);assert.ok(r.error);assert.ok(r.code);
  }
  assert.equal(h.children.length,0);assert.equal(calls,0);
});
test('concurrent starts share one worker and stop words never become recognition proofs',async t=>{
  const h=fixture(t),a=h.call('start'),b=h.call('start');assert.equal(h.children.length,1);h.ready(h.children[0]);
  assert.deepEqual(await a,{started:true});assert.deepEqual(await b,{started:true});assert.equal(h.timers.size,0);
  assert.equal((await h.call('push',{chunk:Buffer.alloc(3200)})).accepted,true);
  h.keyword(h.children[0]);await tick();assert.equal(h.stops.length,1);assert.equal(h.api.size,0);
  assert.equal(h.events.at(-1).kind,'keyword');assert.equal(h.events.at(-1).recognitionId,undefined);
  h.keyword(h.children[0]);assert.equal(h.events.filter(e=>e.kind==='keyword').length,1);
});
test('stop before ready rejects its waiter and a cancelled replacement cannot bypass group cleanup',async t=>{
  const gate=deferred();let stopped=0;const h=fixture(t,{stopProcess:async()=>{if(++stopped===1)await gate.promise;}});
  const first=h.call('start'),stop=h.call('stop');assert.ok((await first).error);
  const second=h.call('start'),stop2=h.call('stop');assert.ok((await second).error);
  const third=h.call('start');await tick();assert.equal(h.children.length,1);
  gate.resolve();await Promise.all([stop,stop2]);await tick();assert.equal(h.children.length,2);h.ready(h.children[1]);assert.equal((await third).started,true);
});
test('ready timeout and spawn failure settle cleanly and release bounded pending state',async t=>{
  const h=fixture(t),start=h.call('start');const [timer,fire]=[...h.timers][0];h.timers.delete(timer);fire();assert.ok((await start).error);await tick();assert.equal(h.api.size,0);assert.equal(h.timers.size,0);
  const bad=fixture(t,{spawn:()=>{throw Error('synthetic private process detail');}});assert.equal((await bad.call('start')).code,'VOICE_INTERRUPT_UNAVAILABLE');assert.equal(bad.api.size,0);
});
test('navigation invalidates ready workers and prevents old keyword delivery',async t=>{
  const h=fixture(t),p=h.call('start');h.ready(h.children[0]);await p;h.setEpoch(2);
  assert.equal((await h.call('push',{chunk:Buffer.alloc(4)})).code,'VOICE_OWNER_INVALID');h.keyword(h.children[0]);await tick();assert.equal(h.events.filter(e=>e.kind==='keyword').length,0);assert.equal(h.api.size,0);
});
test('oversized diagnostics and PCM floods stop the worker without returning its content',async t=>{
  const h=fixture(t),p=h.call('start');h.ready(h.children[0]);await p;
  assert.equal((await h.call('push',{chunk:Buffer.alloc(65538)})).code,'VOICE_INTERRUPT_ARGUMENT');
  h.children[0].stderr.write(Buffer.alloc(65537,65));await tick();assert.equal(h.api.size,0);assert.equal(h.events.at(-1).code,'VOICE_INTERRUPT_FAILED');
  const q=h.call('start');h.ready(h.children[1]);await q;const results=[];for(let i=0;i<5;i++)results.push(await h.call('push',{chunk:Buffer.alloc(65536)}));assert.ok(results.some(r=>r.stopped===true));assert.equal(results.at(-1).accepted,false);
});
test('whole-utterance ASR validates and owns WAV bytes, redacts secrets, and wipes only its copy',async t=>{
  let input,secretReads=0;const h=fixture(t,{getSecrets:()=>{secretReads++;return ['synthetic-private-token'];},command:async(_bin,_args,opts)=>{input=opts.input;assert.ok(opts.signal instanceof AbortSignal);return {stdout:Buffer.from('{"text":"synthetic-private-token 继续说"}')};}});
  const audio=wav(),saved=Buffer.from(audio),requestId=crypto.randomUUID(),r=await h.call('transcribe',{audio,requestId});
  assert.equal(r.requestId,requestId);assert.doesNotMatch(r.text,/synthetic-private-token/);assert.equal(secretReads,1);assert.ok(input.every(v=>v===0));assert.deepEqual(audio,saved);
});
test('same-owner transcription cannot overwrite the active cancellation job',async t=>{
  const gate=deferred();let calls=0;const h=fixture(t,{command:async()=>{calls++;await gate.promise;return {stdout:Buffer.from('{"text":"结果"}')};}});
  const first=h.call('transcribe',{audio:wav(),requestId:crypto.randomUUID()});await tick();
  assert.equal((await h.call('transcribe',{audio:wav(),requestId:crypto.randomUUID()})).code,'VOICE_INTERRUPT_FAILED');assert.equal(calls,1);gate.resolve();assert.equal((await first).text,'结果');
});
test('cancel waits for native shutdown, wipes PCM and never starts a fallback',async t=>{
  let input,aborted=false,fallback=0;const gate=deferred();
  const h=fixture(t,{command:async(_b,_a,opts)=>{input=opts.input;opts.signal.addEventListener('abort',()=>aborted=true);await gate.promise;return {stdout:Buffer.from('{"text":"迟到结果"}')};},whisper:{transcribe:async()=>{fallback++;return '不应识别';}}});
  const job=h.call('transcribe',{audio:wav(),requestId:crypto.randomUUID()});await tick();let ended=false;const stop=h.call('stop').then(()=>ended=true);await tick();assert.equal(aborted,true);assert.equal(ended,false);
  gate.resolve();assert.equal((await job).code,'VOICE_AUDIO_CANCELLED');await stop;assert.ok(input.every(v=>v===0));assert.equal(fallback,0);
});
test('cancel before native work starts and stale epochs cannot mint a transcript',async t=>{
  let calls=0;const h=fixture(t,{command:async()=>{calls++;return {stdout:Buffer.from('{"text":"迟到"}')};}});
  const a=h.call('transcribe',{audio:wav(),requestId:crypto.randomUUID()}),stop=h.call('stop');assert.equal((await a).code,'VOICE_AUDIO_CANCELLED');await stop;assert.equal(calls,0);
  const gate=deferred(),stale=fixture(t,{command:async()=>{await gate.promise;return {stdout:Buffer.from('{"text":"旧窗口"}')};}});const b=stale.call('transcribe',{audio:wav(),requestId:crypto.randomUUID()});await tick();stale.setEpoch(2);gate.resolve();assert.equal((await b).code,'VOICE_AUDIO_CANCELLED');
});
test('local Whisper fallback returns the complete utterance and is tried only once',async t=>{
  let fallback=0;const h=fixture(t,{command:async()=>{throw Error('native unavailable');},whisper:{transcribe:async({audio,signal})=>{fallback++;assert.ok(audio.length>44);assert.equal(signal.aborted,false);return '完整的插话';}}});
  const r=await h.call('transcribe',{audio:wav(),requestId:crypto.randomUUID()});assert.equal(r.text,'完整的插话');assert.match(r.notice,/Whisper/);assert.equal(fallback,1);
  const missing=fixture(t,{exists:()=>false,whisper:{transcribe:async()=>{fallback++;throw Object.assign(Error('model absent'),{code:'VOICE_MODEL_REQUIRED'});}}});assert.equal((await missing.call('transcribe',{audio:wav(),requestId:crypto.randomUUID()})).code,'VOICE_MODEL_REQUIRED');assert.equal(fallback,2);
});
