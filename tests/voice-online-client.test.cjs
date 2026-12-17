'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const source=require.resolve('../src/renderer/voice-online-client.js');
const {create}=require(source);
test('online and local fallback final text preserve only a valid main recognition proof',async t=>{
  const proof=crypto.randomUUID();
  for(const fallback of [false,true]){
    const h=setup(t,{api:{voiceOnlineAsrStart:async()=>{if(fallback)throw Error('offline');return {};},voiceOnlineAsrFinish:async()=>({text:'确定',recognitionId:proof}),voiceAudioTranscribe:async()=>({text:'确定',recognitionId:proof})}});
    await h.client.startRecognition({});assert.equal((await h.client.finishRecognition({audio:new Uint8Array([1])})).recognitionId,proof);
  }
  const h=setup(t,{api:{voiceOnlineAsrFinish:async()=>({text:'普通聊天',recognitionId:'not-a-proof'})}});await h.client.startRecognition({});assert.equal((await h.client.finishRecognition({audio:new Uint8Array([1])})).recognitionId,undefined);
});
const defer=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});promise.catch(()=>{});return {promise,resolve,reject};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(fn){for(let i=0;i<40;i++){if(fn())return;await tick();}assert.fail('expected asynchronous boundary was not reached');}
function setup(t,{api:overrides={},media:mediaOverrides={},packets=[]}={}){
  const calls=[],notices=[],streams=[],plays=[];let event,removed=0;
  const api={
    onVoiceOnlineEvent(fn){event=fn;return()=>{removed++;event=null;};},
    async voiceOnlineAsrStart(p){calls.push(['start',p]);return {requestId:p.requestId,phase:'listening',fallback:false};},
    async voiceOnlineAsrChunk(p){calls.push(['chunk',p,Array.from(p.bytes)]);return {requestId:p.requestId,seq:p.seq,accepted:true};},
    async voiceOnlineAsrFinish(p){calls.push(['finish',p]);return {requestId:p.requestId,text:'完整文字'};},
    async voiceOnlineCancel(p){calls.push(['cancel',p]);return {closed:true};},
    async voiceAudioCancel(p){calls.push(['local-cancel',p]);return {closed:true};},
    async voiceAudioTranscribe(p){calls.push(['local',p,Array.from(p.audio)]);return {requestId:p.requestId,text:'本机完整文字'};},
    async voiceOnlineTtsStart(p){calls.push(['tts',p]);return {requestId:p.requestId,mime:'audio/mpeg',spokenText:p.text};},
    async voiceOnlineTtsRead(p){calls.push(['read',p]);return {requestId:p.requestId,seq:p.seq,...packets.shift()};},...overrides
  };
  const media={
    supportsStream:()=>true,
    openStream(options){const done=defer(),record={options,chunks:[],ended:false,cancelled:0,started:false,done};streams.push(record);return {
      ready:Promise.resolve(),done:done.promise,get started(){return record.started;},
      async append(bytes){record.chunks.push(Array.from(bytes));if(!record.started){record.started=true;options.onStart?.();}},async end(){record.ended=true;},
      cancel(){record.cancelled++;done.reject(Object.assign(Error('cancelled'),{code:'VOICE_MEDIA_CANCELLED'}));}
    };},
    play(options){const done=defer();plays.push({options,done});options.signal?.addEventListener('abort',()=>done.reject(Error('cancelled')),{once:true});return done.promise;},...mediaOverrides
  };
  const client=create({api,media,onNotice:value=>notices.push(value)});
  t.after(()=>client.dispose());
  return {client,api,calls,notices,streams,plays,emit:value=>event?.(value),get removed(){return removed;}};
}
test('UMD exposes the same factory without Node integration',()=>{
  const context=vm.createContext({crypto,Uint8Array,AbortController,setInterval,clearInterval});vm.runInContext(fs.readFileSync(source,'utf8'),context);
  assert.equal(typeof context.VoiceOnlineClient.create,'function');
});
test('ASR sends one owned PCM chunk at a time and finishes only after the queue drains',async t=>{
  const gate=defer(),sent=[];const h=setup(t,{api:{voiceOnlineAsrChunk(p){sent.push(p);return sent.length===1?gate.promise:Promise.resolve({requestId:p.requestId,seq:p.seq,accepted:true});}}});
  const session=await h.client.startRecognition({serviceId:'test-service'}),a=new Uint8Array([1,0]),b=new Uint8Array([2,0]);
  assert.match(session.requestId,/^[\da-f-]{36}$/);assert.equal(session.onChunk(a),undefined);session.onChunk(b);a.fill(9);
  await until(()=>sent.length===1);assert.deepEqual([...sent[0].bytes],[1,0]);
  const finishing=h.client.finishRecognition({audio:new Uint8Array([4,5,6])});await tick();assert.equal(h.calls.some(c=>c[0]==='finish'),false);
  gate.resolve({requestId:session.requestId,seq:0,accepted:true});assert.equal((await finishing).text,'完整文字');
  assert.deepEqual(sent.map(p=>p.seq),[0,1]);assert.equal(h.calls.find(c=>c[0]==='finish')[1].lastSeq,1);assert.ok(sent.every(p=>p.bytes.every(x=>x===0)));
});
test('only current valid ASR partial events are delivered, and server fallback ACKs keep uploading',async t=>{
  let valid=true;const partials=[];const h=setup(t,{api:{async voiceOnlineAsrChunk(p){h.calls.push(['chunk',p]);return {requestId:p.requestId,seq:p.seq,accepted:true,fallback:true};}}});
  const job=await h.client.startRecognition({valid:()=>valid,onPartial:e=>partials.push(e)});
  h.emit({requestId:crypto.randomUUID(),text:'wrong',final:false});h.emit({requestId:job.requestId,text:'正确',final:false});
  job.onChunk(new Uint8Array([1,0]));await until(()=>h.calls.some(c=>c[0]==='chunk'));job.onChunk(new Uint8Array([2,0]));
  await h.client.finishRecognition({audio:new Uint8Array([1])});assert.equal(h.calls.filter(c=>c[0]==='chunk').length,2);assert.equal(h.calls.some(c=>c[0]==='local'),false);
  valid=false;h.emit({requestId:job.requestId,text:'late',final:true});assert.equal(partials.length,1);assert.equal(partials[0].text,'正确');assert.equal(h.notices.length,1);
});
test('PCM queue overflow cancels that request before exactly one whole-recording local fallback',async t=>{
  const chunk=defer(),cancel=defer();let first;const h=setup(t,{api:{voiceOnlineAsrChunk(p){first=p;return chunk.promise;},voiceOnlineCancel(p){h.calls.push(['cancel',p]);return cancel.promise;}}});
  const session=await h.client.startRecognition({});session.onChunk(new Uint8Array(65536).fill(1));await until(()=>first);
  session.onChunk(new Uint8Array(65536).fill(2));session.onChunk(new Uint8Array([3,0]));session.onChunk(new Uint8Array([4,0]));
  const audio=new Uint8Array([82,73,70,70,1,2,3,4]),finished=h.client.finishRecognition({audio});await tick();assert.equal(h.calls.some(c=>c[0]==='local'),false);
  assert.equal(h.calls.filter(c=>c[0]==='cancel').length,1);assert.equal(h.calls.find(c=>c[0]==='cancel')[1].requestId,session.requestId);assert.ok(first.bytes.every(x=>x===0));
  cancel.resolve({closed:true});assert.equal((await finished).text,'本机完整文字');assert.deepEqual(h.calls.find(c=>c[0]==='local')[2],[82,73,70,70,1,2,3,4]);
  chunk.resolve({accepted:true,seq:0,requestId:session.requestId});await tick();assert.equal(h.calls.filter(c=>c[0]==='local').length,1);assert.equal(h.calls.some(c=>c[0]==='finish'),false);
});
test('ASR IPC failure never leaks upstream errors and never repeats the online start',async t=>{
  const h=setup(t,{api:{voiceOnlineAsrChunk(){throw Error('https://private.example/?key=private-secret');}}});const job=await h.client.startRecognition({});
  assert.doesNotThrow(()=>job.onChunk(new Uint8Array([1,0])));await tick();const result=await h.client.finishRecognition({audio:new Uint8Array([1,2,3])});
  assert.equal(result.fallback,true);assert.equal(h.calls.filter(c=>c[0]==='start').length,1);assert.ok(!JSON.stringify(h.notices).includes('private-secret'));
});
test('cancel rejects a late ASR start and cannot cancel or emit into its successor',async t=>{
  const gate=defer();let first=true;const h=setup(t,{api:{voiceOnlineAsrStart(p){h.calls.push(['start',p]);if(first){first=false;return gate.promise;}return Promise.resolve({requestId:p.requestId,phase:'listening'});}}});
  const starting=h.client.startRecognition({}),rejected=assert.rejects(starting,{code:'VOICE_AUDIO_CANCELLED'});await until(()=>h.calls.some(c=>c[0]==='start'));
  const oldId=h.calls[0][1].requestId;await h.client.cancel();const next=await h.client.startRecognition({});gate.resolve({requestId:oldId,phase:'listening'});await rejected;
  assert.notEqual(next.requestId,oldId);assert.deepEqual(h.calls.filter(c=>c[0]==='cancel').map(c=>c[1].requestId),[oldId]);next.onChunk(new Uint8Array([1,0]));await h.client.finishRecognition({audio:new Uint8Array([1])});
});
test('oversize and odd PCM chunks do not throw from the microphone callback or reach the network',async t=>{
  for(const bytes of [new Uint8Array(65538),new Uint8Array(3)]){const h=setup(t),job=await h.client.startRecognition({});assert.doesNotThrow(()=>job.onChunk(bytes));
    await h.client.finishRecognition({audio:new Uint8Array([1,2])});assert.equal(h.calls.some(c=>c[0]==='chunk'),false);assert.equal(h.calls.filter(c=>c[0]==='local').length,1);}
});
test('TTS appends each MP3 packet before requesting the next and waits for real playback completion',async t=>{
  const append=defer(),done=defer(),events=[];let options;const h=setup(t,{packets:[{done:false,bytes:new Uint8Array([73,68,51]),mime:'audio/mpeg'},{done:true,usage:{characters:2}}],media:{openStream(o){options=o;return {ready:Promise.resolve(),done:done.promise,started:false,append:async bytes=>{events.push([...bytes]);await append.promise;},end:async()=>events.push('end'),cancel:()=>done.reject(Error('cancelled'))};}}});
  let starts=0,settled=false;const speaking=h.client.speakSentence({text:'你好',serviceId:'test-service',voice:'test-voice',volume:.4,onStart:()=>starts++}).then(v=>{settled=true;return v;});
  await until(()=>events.length===1);assert.equal(h.calls.filter(c=>c[0]==='read').length,1);assert.equal(starts,0);options.onStart();assert.equal(starts,1);
  append.resolve();await until(()=>events.includes('end'));assert.equal(settled,false);done.resolve();assert.deepEqual((await speaking).usage,{characters:2});
  assert.deepEqual(h.calls.filter(c=>c[0]==='read').map(c=>c[1].seq),[0,1]);assert.equal(options.volume,.4);
});
test('TTS fast response is an explicit boolean and is omitted for legacy callers',async t=>{
  for(const fastResponse of [undefined,false,true]){
    const h=setup(t,{packets:[{done:false,bytes:new Uint8Array([73,68,51]),mime:'audio/mpeg'},{done:true}]});
    const pending=h.client.speakSentence({text:'你好',...(fastResponse===undefined?{}:{fastResponse})});
    await until(()=>h.streams[0]?.ended);h.streams[0].done.resolve();await pending;
    const payload=h.calls.find(c=>c[0]==='tts')[1];
    assert.equal(Object.hasOwn(payload,'fastResponse'),fastResponse===true);
    if(fastResponse===true)assert.equal(payload.fastResponse,true);
  }
  const h=setup(t);await assert.rejects(h.client.speakSentence({text:'你好',fastResponse:'true'}));
  assert.equal(h.calls.some(c=>c[0]==='tts'),false);
});
test('without MSE the whole bounded MP3 is played once and announced as buffered playback',async t=>{
  const a=new Uint8Array([73,68,51]),b=new Uint8Array([4,5]);const h=setup(t,{packets:[{done:false,bytes:a,mime:'audio/mpeg'},{done:false,bytes:b,mime:'audio/mpeg'},{done:true}],media:{supportsStream:()=>false}});
  let starts=0;const pending=h.client.speakSentence({text:'缓冲播放',onStart:()=>starts++});await until(()=>h.plays.length===1);
  assert.equal(h.streams.length,0);assert.deepEqual([...h.plays[0].options.bytes],[73,68,51,4,5]);assert.equal(starts,0);h.plays[0].options.onStart();assert.equal(starts,1);
  h.plays[0].done.resolve();await pending;assert.ok(a.every(x=>x===0)&&b.every(x=>x===0));assert.ok(h.notices.some(x=>/完整|缓冲/.test(x)));
});
test('whole-sentence Mac fallback plays only when no online bytes were received',async t=>{
  const audio=new Uint8Array([82,73,70,70]);const h=setup(t,{packets:[{done:true,fallback:true,audio:{bytes:audio,mime:'audio/wav'},notice:'raw untrusted notice private-secret'}]});
  const pending=h.client.speakSentence({text:'备用'});await until(()=>h.plays.length===1);assert.equal(h.streams.length,0);assert.equal(h.plays[0].options.mime,'audio/wav');h.plays[0].done.resolve();
  assert.equal((await pending).fallback,true);assert.ok(audio.every(x=>x===0));assert.ok(!JSON.stringify(h.notices).includes('private-secret'));
});
test('partial stream failure never replays the sentence or accepts a late whole-sentence fallback',async t=>{
  for(const end of [{done:true,code:'VOICE_PARTIAL_PLAYBACK',error:'private-secret'},{done:true,fallback:true,audio:{bytes:new Uint8Array([1,2,3]),mime:'audio/wav'}}]){
    const h=setup(t,{packets:[{done:false,bytes:new Uint8Array([73,68,51]),mime:'audio/mpeg'},end]});
    const result=await h.client.speakSentence({text:'不可重播'});assert.deepEqual(result,{forceLocal:true,interrupted:true});assert.equal(h.plays.length,0);assert.equal(h.streams[0].cancelled,1);assert.ok(!JSON.stringify(h.notices).includes('private-secret'));
  }
});
test('cancel stops playback immediately and wipes late IPC bytes without affecting a new job',async t=>{
  const read=defer();let first=true;const h=setup(t,{api:{voiceOnlineTtsRead(p){h.calls.push(['read',p]);if(first){first=false;return read.promise;}return Promise.resolve({requestId:p.requestId,seq:p.seq,done:true,fallback:true,audio:{bytes:new Uint8Array([82,73,70,70]),mime:'audio/wav'}});}}});
  const old=h.client.speakSentence({text:'旧任务'}),rejected=assert.rejects(old,{code:'VOICE_AUDIO_CANCELLED'});await until(()=>h.calls.some(c=>c[0]==='read'));await h.client.cancel();await rejected;
  const next=h.client.speakSentence({text:'新任务'});await until(()=>h.plays.length===1);const late=new Uint8Array([73,68,51]);read.resolve({done:false,bytes:late,mime:'audio/mpeg'});await tick();assert.ok(late.every(x=>x===0));assert.equal(h.plays[0].options.signal.aborted,false);h.plays[0].done.resolve();await next;
});
test('validity loss while playback is active aborts it without waiting for ended',async t=>{
  let valid=true;const h=setup(t,{packets:[{done:false,bytes:new Uint8Array([73,68,51]),mime:'audio/mpeg'},{done:true}]});
  const pending=h.client.speakSentence({text:'过期播放',valid:()=>valid}),rejected=assert.rejects(pending,{code:'VOICE_AUDIO_CANCELLED'});await until(()=>h.streams[0]?.ended);valid=false;
  await new Promise(resolve=>setTimeout(resolve,60));await rejected;assert.equal(h.streams[0].cancelled,1);
});
test('buffered TTS output exceeding 8 MiB is rejected and never played',async t=>{
  const packets=Array.from({length:129},()=>({done:false,bytes:new Uint8Array(65536),mime:'audio/mpeg'}));const h=setup(t,{packets,media:{supportsStream:()=>false}});
  await assert.rejects(h.client.speakSentence({text:'上限'}),e=>!e.message.includes('undefined'));assert.equal(h.plays.length,0);assert.equal(h.calls.filter(c=>c[0]==='cancel').length,1);
});
test('dispose removes the event subscription once and prevents future work',async t=>{
  const h=setup(t);await h.client.dispose();await h.client.dispose();assert.equal(h.removed,1);await assert.rejects(h.client.startRecognition({}),{code:'VOICE_AUDIO_CANCELLED'});assert.equal(h.calls.length,0);
});
test('canceling local fallback uses the same request id and waits for local cleanup',async t=>{
  const transcribe=defer(),cleanup=defer();const h=setup(t,{api:{voiceOnlineAsrStart:async()=>{throw Error('offline');},voiceAudioTranscribe(p){h.calls.push(['local',p]);return transcribe.promise;},voiceAudioCancel(p){h.calls.push(['local-cancel',p]);return cleanup.promise;}}});
  const session=await h.client.startRecognition({}),pending=h.client.finishRecognition({audio:new Uint8Array([1,2])}),rejected=assert.rejects(pending,{code:'VOICE_AUDIO_CANCELLED'});
  await until(()=>h.calls.some(c=>c[0]==='local'));let closed=false;const closing=h.client.cancel().then(()=>closed=true);await tick();assert.equal(closed,false);
  assert.deepEqual(h.calls.find(c=>c[0]==='local-cancel')[1],{requestId:session.requestId});cleanup.resolve({closed:true});await closing;await rejected;
  transcribe.resolve({requestId:session.requestId,text:'late local result'});await tick();
});
test('a rejected remote cancel never starts local fallback while its old lease may remain active',async t=>{
  const h=setup(t,{api:{voiceOnlineAsrStart:async()=>{throw Error('offline');},voiceOnlineCancel:async()=>({error:'private-secret',code:'UNKNOWN'})}});
  await h.client.startRecognition({});await assert.rejects(h.client.finishRecognition({audio:new Uint8Array([1])}),e=>!e.message.includes('private-secret'));assert.equal(h.calls.some(c=>c[0]==='local'),false);
});
test('a failing onPartial or onNotice callback does not leave an unhandled rejection',async t=>{
  let event;const api={onVoiceOnlineEvent(fn){event=fn;return()=>{};},voiceOnlineAsrStart:async p=>({requestId:p.requestId,fallback:true}),voiceOnlineAsrFinish:async p=>({requestId:p.requestId,text:'正文'}),voiceOnlineCancel:async()=>({closed:true})};
  const client=create({api,media:{},onNotice:async()=>{throw Error('consumer');}});t.after(()=>client.dispose());
  const job=await client.startRecognition({onPartial:async()=>{throw Error('consumer');}});event({requestId:job.requestId,text:'文本',final:false});await tick();assert.equal((await client.finishRecognition({})).text,'正文');
});
test('ASR finish failure uses one full recording fallback and does not resubmit finalization',async t=>{
  const h=setup(t,{api:{async voiceOnlineAsrFinish(p){h.calls.push(['finish',p]);return {error:'private-secret',code:'VOICE_ONLINE_FAILED'};}}});
  const session=await h.client.startRecognition({});session.onChunk(new Uint8Array([1,0]));const result=await h.client.finishRecognition({audio:new Uint8Array([82,73,70,70,8])});
  assert.equal(result.fallback,true);assert.equal(h.calls.filter(c=>c[0]==='finish').length,1);assert.equal(h.calls.filter(c=>c[0]==='local').length,1);assert.equal(h.calls.filter(c=>c[0]==='cancel').length,1);
});
test('a stale request starts no online or cancellation IPC',async t=>{
  const h=setup(t);await assert.rejects(h.client.startRecognition({valid:()=>false}),{code:'VOICE_AUDIO_CANCELLED'});await tick();assert.equal(h.calls.length,0);
});
test('TTS before-audio errors remain fixed Chinese and activation errors do not trigger playback',async t=>{
  for(const code of ['VOICE_ACTIVATION_REQUIRED','UNTRUSTED_CODE']){
    const h=setup(t,{packets:[{done:true,error:'private-secret https://secret.invalid',code}]});
    await assert.rejects(h.client.speakSentence({text:'不能偷偷激活'}),e=>!e.message.includes('private-secret')&&(code!=='VOICE_ACTIVATION_REQUIRED'||e.code===code));assert.equal(h.plays.length,0);assert.equal(h.streams.length,0);
  }
});
test('cancel during stream append rejects promptly and stops only that stream',async t=>{
  const append=defer(),done=defer();let cancelled=0,options;const bytes=new Uint8Array([73,68,51]);const h=setup(t,{packets:[{done:false,bytes,mime:'audio/mpeg'}],media:{openStream(o){options=o;return {ready:Promise.resolve(),done:done.promise,append:()=>append.promise,end:async()=>{},cancel(){cancelled++;done.reject(Error('cancel'));}};}}});
  let starts=0;const pending=h.client.speakSentence({text:'待取消',onStart:()=>starts++}),rejected=assert.rejects(pending,{code:'VOICE_AUDIO_CANCELLED'});await until(()=>options);await h.client.cancel();await rejected;
  assert.equal(cancelled,1);assert.ok(bytes.every(x=>x===0));options.onStart();assert.equal(starts,0);append.resolve();
});
test('explicitly muted playback does not create a paid synthesis request',async t=>{
  const h=setup(t);await assert.rejects(h.client.speakSentence({text:'静音',volume:0}),{code:'VOICE_MUTED'});assert.equal(h.calls.length,0);assert.equal(h.plays.length,0);
});
test('an explicit server local-fallback failure does not repeat Whisper transcription',async t=>{
  const h=setup(t,{api:{voiceOnlineAsrStart:async p=>({requestId:p.requestId,fallback:true}),voiceOnlineAsrFinish:async()=>({error:'本机补转失败',code:'VOICE_LOCAL_FALLBACK_FAILED'})}});
  await h.client.startRecognition({});await assert.rejects(h.client.finishRecognition({audio:new Uint8Array([1,2])}),{code:'VOICE_LOCAL_FALLBACK_FAILED'});assert.equal(h.calls.some(c=>c[0]==='local'),false);
});
test('malformed TTS packets fail safely, wipe received bytes and stop the remote request',async t=>{
  const bytes=new Uint8Array([1,2,3]);const h=setup(t,{packets:[{done:false,bytes,mime:'text/html'}]});await assert.rejects(h.client.speakSentence({text:'错误音频'}),{code:'VOICE_REQUEST_INVALID'});
  assert.ok(bytes.every(x=>x===0));assert.equal(h.calls.filter(c=>c[0]==='cancel').length,1);assert.equal(h.plays.length,0);
});
test('a mismatched TTS response is wiped instead of being appended or accepted',async t=>{
  const bytes=new Uint8Array([1,2,3]);const h=setup(t,{packets:[{requestId:crypto.randomUUID(),done:false,bytes,mime:'audio/mpeg'}]});await assert.rejects(h.client.speakSentence({text:'错代音频'}),{code:'VOICE_REQUEST_INVALID'});
  assert.ok(bytes.every(x=>x===0));assert.equal(h.streams.length,0);
});

// Real media + MSE adapters, with only browser devices replaced. No audio or network is opened.
function browserMedia(t,{failSetup=false,holdAppend=false}={}){
  const Media=require('../src/renderer/voice-media'),Stream=require('../src/renderer/voice-stream-source');
  const audios=[],sources=[],contexts=[],errors=[];
  class Source extends EventTarget{
    constructor(){super();this.updating=false;this.buffered={length:0};sources.push(this);}
    appendBuffer(){this.updating=true;if(!holdAppend)queueMicrotask(()=>{this.updating=false;this.dispatchEvent(new Event('updateend'));});}
    abort(){this.updating=false;}
  }
  class MSE extends EventTarget{
    static isTypeSupported(){return true;}
    constructor(){super();this.readyState='closed';}
    addSourceBuffer(){if(failSetup)throw Error('synthetic decoder detail');return new Source();}
    endOfStream(){this.readyState='ended';}
  }
  class Audio extends EventTarget{
    constructor(){super();this.src='';this.currentTime=0;audios.push(this);}
    play(){return Promise.resolve();}pause(){this.paused=true;}load(){}removeAttribute(){this.src='';}
  }
  class Context{
    constructor(){this.destination={};contexts.push(this);}
    node(){return{connect(){},disconnect(){},gain:{value:1},fftSize:1024,frequencyBinCount:512};}
    createMediaElementSource(){return this.node();}createGain(){return this.node();}createAnalyser(){return this.node();}
    resume(){return Promise.resolve();}close(){this.closed=true;return Promise.resolve();}
  }
  const media=Media.create({Audio,AudioContext:Context,Blob,URL:{createObjectURL(value){if(value instanceof MSE)queueMicrotask(()=>{value.readyState='open';value.dispatchEvent(new Event('sourceopen'));});return 'blob:fixture';},revokeObjectURL(){}},
    StreamSource:{isSupported:()=>true,createStreamSource:opts=>Stream.createStreamSource({...opts,MediaSource:MSE})},
    requestAnimationFrame:()=>1,cancelAnimationFrame(){},onError:e=>errors.push(e)});
  t.after(()=>media.dispose());return{media,audios,sources,contexts,errors};
}
test('actual playback failure interrupts a pending network read before its late response',async t=>{
  const browser=browserMedia(t),read=defer();let reads=0,settled=false,result;
  const h=setup(t,{media:browser.media,api:{voiceOnlineTtsRead(p){h.calls.push(['read',p]);return ++reads===1?Promise.resolve({requestId:p.requestId,seq:p.seq,done:false,bytes:new Uint8Array([73,68,51]),mime:'audio/mpeg'}):read.promise;}}});
  const pending=h.client.speakSentence({text:'尚未出声'}).then(value=>{settled=true;result=value;});
  await until(()=>reads===2);browser.audios[0].dispatchEvent(new Event('error'));
  try{
    await tick();await tick();assert.equal(settled,true);assert.deepEqual(result,{forceLocal:true,interrupted:false,retryCurrent:true});
    assert.equal(h.calls.filter(c=>c[0]==='cancel').length,1);assert.equal(browser.contexts[0].closed,true);
    const late=new Uint8Array([1,2,3]);read.resolve({done:false,bytes:late,mime:'audio/mpeg'});await tick();assert.ok(late.every(x=>x===0));
  }finally{await h.client.cancel();await pending.catch(()=>{});read.resolve({done:true});}
});
test('actual MSE error during a pending append requests current-sentence fallback before playback',async t=>{
  const browser=browserMedia(t,{holdAppend:true}),h=setup(t,{media:browser.media,packets:[{done:false,bytes:new Uint8Array([73,68,51]),mime:'audio/mpeg'}]});
  const pending=h.client.speakSentence({text:'尚未开始'});await until(()=>browser.sources[0]?.updating);
  browser.sources[0].dispatchEvent(new Event('error'));
  assert.deepEqual(await pending,{forceLocal:true,interrupted:false,retryCurrent:true});assert.equal(h.calls.filter(c=>c[0]==='read').length,1);assert.equal(h.calls.filter(c=>c[0]==='cancel').length,1);
});
test('MSE setup failure before playing permits one current-sentence local retry',async t=>{
  const browser=browserMedia(t,{failSetup:true}),h=setup(t,{media:browser.media,packets:[{done:false,bytes:new Uint8Array([73,68,51]),mime:'audio/mpeg'}]});
  assert.deepEqual(await h.client.speakSentence({text:'首句'}),{forceLocal:true,interrupted:false,retryCurrent:true});
  assert.equal(browser.errors.length,1);assert.equal(h.calls.filter(c=>c[0]==='cancel').length,1);
});
test('actual playing event prevents replay after a later decoder failure',async t=>{
  const browser=browserMedia(t),read=defer();let reads=0,settled=false,result;
  const h=setup(t,{media:browser.media,api:{voiceOnlineTtsRead(p){return ++reads===1?Promise.resolve({requestId:p.requestId,seq:p.seq,done:false,bytes:new Uint8Array([73,68,51]),mime:'audio/mpeg'}):read.promise;}}});
  const pending=h.client.speakSentence({text:'已播放部分'}).then(value=>{settled=true;result=value;});await until(()=>reads===2);
  browser.audios[0].dispatchEvent(new Event('playing'));browser.audios[0].dispatchEvent(new Event('error'));
  try{await tick();await tick();assert.equal(settled,true);assert.deepEqual(result,{forceLocal:true,interrupted:true});}
  finally{await h.client.cancel();await pending.catch(()=>{});read.resolve({done:true});}
});
test('standalone stream completion failure interrupts an otherwise pending append',async t=>{
  const done=defer(),append=defer();let appending=false,settled=false,result;
  const h=setup(t,{packets:[{done:false,bytes:new Uint8Array([1,2]),mime:'audio/mpeg'}],media:{openStream:()=>({ready:Promise.resolve(),done:done.promise,append(){appending=true;return append.promise;},cancel(){},end:async()=>{}})}});
  const pending=h.client.speakSentence({text:'挂起的缓冲'}).then(value=>{settled=true;result=value;});await until(()=>appending);done.reject(Object.assign(Error(),{code:'VOICE_PLAYBACK_FAILED'}));
  try{await tick();await tick();assert.equal(settled,true);assert.deepEqual(result,{forceLocal:true,interrupted:false,retryCurrent:true});assert.equal(h.calls.filter(c=>c[0]==='cancel').length,1);}
  finally{await h.client.cancel();await pending.catch(()=>{});append.resolve();}
});
test('stream byte-budget violations never request a local replay',async t=>{
  const h=setup(t,{packets:[{done:false,bytes:new Uint8Array([1,2]),mime:'audio/mpeg'}],media:{openStream:()=>({ready:Promise.resolve(),done:defer().promise,append:async()=>{throw Object.assign(Error(),{code:'VOICE_STREAM_LIMIT'});},cancel(){},end:async()=>{}})}});
  await assert.rejects(h.client.speakSentence({text:'上限'}),{code:'VOICE_AUDIO_LIMIT'});assert.equal(h.plays.length,0);
});
test('official audioMs and textWords usage survives safe projection in ASR and TTS',async t=>{
  const h=setup(t,{api:{voiceOnlineAsrFinish:async()=>({text:'正文',usage:{audioMs:1200,textWords:4,private:'hidden'}})}});
  await h.client.startRecognition({});assert.deepEqual((await h.client.finishRecognition({})).usage,{audioMs:1200,textWords:4});
  const k=setup(t,{packets:[{done:true,fallback:true,audio:{bytes:new Uint8Array([82,73,70,70]),mime:'audio/wav'},usage:{audioMs:1100,textWords:3,private:'hidden'}}]});
  const pending=k.client.speakSentence({text:'正文'});await until(()=>k.plays.length);k.plays[0].done.resolve();assert.deepEqual((await pending).usage,{audioMs:1100,textWords:3});
});
test('failed playback wipes late IPC while remote cleanup waits and cannot affect the next sentence',async t=>{
  const done=defer(),read=defer(),closing=defer();let options,reads=0;
  const h=setup(t,{api:{voiceOnlineCancel(p){h.calls.push(['cancel',p]);return closing.promise;},voiceOnlineTtsRead(p){
    reads++;if(reads===1)return Promise.resolve({requestId:p.requestId,done:false,bytes:new Uint8Array([1,2]),mime:'audio/mpeg'});
    if(reads===2)return read.promise;
    return Promise.resolve({requestId:p.requestId,done:true,fallback:true,audio:{bytes:new Uint8Array([82,73,70,70]),mime:'audio/wav'}});
  }},media:{openStream(o){options=o;return{ready:Promise.resolve(),done:done.promise,append:async()=>{},end:async()=>{},cancel(){}};}}});
  const first=h.client.speakSentence({text:'旧句'});await until(()=>reads===2);done.reject(Object.assign(Error(),{code:'VOICE_PLAYBACK_FAILED'}));await until(()=>h.calls.some(c=>c[0]==='cancel'));
  const late=new Uint8Array([3,4]);read.resolve({done:false,bytes:late,mime:'audio/mpeg'});
  try{await tick();assert.ok(late.every(x=>x===0));}
  finally{closing.resolve({closed:true});await first;}
  const next=h.client.speakSentence({text:'新句'});await until(()=>h.plays.length);options.onStart();await tick();
  assert.equal(h.plays[0].options.signal.aborted,false);assert.equal(h.calls.filter(c=>c[0]==='cancel').length,1);h.plays[0].done.resolve();await next;
});
