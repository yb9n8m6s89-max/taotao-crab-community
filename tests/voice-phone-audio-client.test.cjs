'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),zlib=require('node:zlib'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});promise.catch(()=>{});return {promise,resolve,reject};};
const until=async check=>{for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,2));}assert.fail('Synthetic audio operation did not progress');};
function setup(t,options={}){
  const create=options.create||require('../remote/web/voice-audio-client').create,calls=[],chunks=[],plays=[],streams=[],notices=[],states=[];let textListener,invalidListener;
  const packets=[...(options.packets||[])],identity={voiceId:'fixture-voice',agentEpoch:'fixture-epoch'};
  const client={identity:()=>identity,onAudioText:fn=>(textListener=fn,()=>textListener=null),onInvalidated:fn=>(invalidListener=fn,()=>invalidListener=null),
    request:async(action,input)=>{calls.push({action,input});if(action==='audio-cancel')return {cancelled:true};if(options.request)return options.request(action,input);
      if(action==='audio-asr-finish')return {requestId:input.requestId,text:'完整的合成转写'};
      if(action==='audio-tts-read'){const packet=packets.shift();if(packet instanceof Error)throw packet;return {requestId:input.requestId,seq:input.seq,...packet};}return {requestId:input.requestId};},
    audioChunk:async(input,bytes)=>{chunks.push({input,bytes,copy:Uint8Array.from(bytes)});if(options.chunk)await options.chunk(input,bytes);return {requestId:input.requestId,seq:input.seq,accepted:true};}};
  const media={supportsStream:()=>options.streaming!==false,cancelMicrophone:()=>calls.push({action:'mic-cancel'}),stopPlayback:()=>calls.push({action:'playback-stop'}),
    play:async opts=>{plays.push({options:opts,copy:Uint8Array.from(opts.bytes)});if(options.play)return options.play(opts);opts.onStart?.();},
    openStream:opts=>{const done=deferred(),stream={options:opts,ready:Promise.resolve(),done:done.promise,parts:[],cancelled:0,started:false,
      append:async bytes=>{stream.parts.push(Uint8Array.from(bytes));if(options.append)await options.append(bytes);},end:async()=>{stream.ended=true;if(!options.holdEnd)done.resolve();},cancel:()=>{stream.cancelled++;done.reject(Error('cancelled'));},complete:done.resolve};streams.push(stream);return stream;}};
  const adapter=create({client,media,onNotice:text=>notices.push(text),onState:state=>states.push(state)});t.after(()=>adapter.dispose());
  return {adapter,client,media,calls,chunks,plays,streams,notices,states,partial:event=>textListener?.(event),invalidate:()=>invalidListener?.('固定断开提示')};
}
const mp3=bytes=>({done:false,binary:true,mime:'audio/mpeg',compression:'none',rawBytes:bytes.length,wireBytes:Uint8Array.from(bytes)});
const wav=bytes=>({done:false,binary:true,mime:'audio/wav',compression:'gzip',rawBytes:bytes.length,wireBytes:Uint8Array.from(zlib.gzipSync(bytes))});
test('desktop playback failures retain their specific reason and never authorize a different output',async t=>{
  for(const code of ['VOICE_PLAYBACK_LOCKED','VOICE_PLAYBACK_FAILED','VOICE_MEDIA_UNSUPPORTED']){
    const h=setup(t,{streaming:false,packets:[mp3([1,2,3]),{done:true,engine:'edge'}],play:async()=>{throw Object.assign(Error('private decoder details'),{code});}});
    await assert.rejects(h.adapter.speakSentence({engine:'desktop',text:'播放失败'}),{code});
    assert.equal(h.calls.filter(c=>c.action==='audio-tts-start').length,1);assert.doesNotMatch(h.notices.join(''),/private/);
  }
  const h=setup(t,{request:async()=>{throw Object.assign(Error('private transport details'),{code:'VOICE_REMOTE_TIMEOUT'});}});
  await assert.rejects(h.adapter.speakSentence({engine:'desktop',text:'传输超时'}),{code:'VOICE_AUDIO_TIMEOUT'});
});
function isolated(extra={}){const context={module:{exports:{}},Uint8Array,ArrayBuffer,AbortController,CompressionStream,DecompressionStream,crypto:globalThis.crypto,setTimeout,clearTimeout,setInterval,clearInterval,...extra};vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(__dirname,'../remote/web/voice-audio-client.js'),'utf8'),context);return context.module.exports.create;}
test('ASR aggregates small callbacks to 6400 bytes and sends one short last block without uploading recording.audio',async t=>{
  const h=setup(t),input=await h.adapter.startRecognition({serviceId:'svc'}),part=new Uint8Array(1000).fill(7);
  for(let i=0;i<7;i++)input.onChunk(part);await until(()=>h.chunks.length===1);
  const recording={rms:.2,durationMs:218.75};Object.defineProperty(recording,'audio',{get(){assert.fail('Whole WAV must not be read or uploaded');}});
  const result=await h.adapter.finishRecognition(recording);assert.equal(result.text,'完整的合成转写');assert.equal(result.rms,.2);assert.equal(h.chunks.length,2);assert.deepEqual(h.chunks.map(c=>[c.input.seq,c.input.rawBytes,c.input.last]),[[0,6400,false],[1,600,true]]);
  assert.equal(h.calls.find(c=>c.action==='audio-asr-finish').input.lastSeq,1);for(const chunk of h.chunks){assert.equal(zlib.gunzipSync(chunk.copy).length,chunk.input.rawBytes);assert.ok(chunk.bytes.every(v=>v===0));}assert.ok(part.every(v=>v===7));
});
test('an exact aggregate ends at its last confirmed ordinary block with no empty final frame',async t=>{
  const h=setup(t),input=await h.adapter.startRecognition({serviceId:'svc'});input.onChunk(new Uint8Array(6400));await h.adapter.finishRecognition({rms:.1,durationMs:200});assert.equal(h.chunks.length,1);assert.equal(h.chunks[0].input.last,false);assert.equal(h.calls.find(c=>c.action==='audio-asr-finish').input.lastSeq,0);
});
test('ASR queue pressure stops the microphone and reports failure rather than dropping samples or retrying a whole recording',async t=>{
  const gate=deferred(),h=setup(t,{chunk:()=>gate.promise}),input=await h.adapter.startRecognition({serviceId:'svc'});
  for(let i=0;i<30;i++)input.onChunk(new Uint8Array(6400));await until(()=>h.calls.some(c=>c.action==='mic-cancel'));
  await assert.rejects(h.adapter.finishRecognition({audio:new Uint8Array(100),rms:.1,durationMs:1000}),{code:'VOICE_AUDIO_LIMIT'});gate.resolve();assert.equal(h.calls.some(c=>c.action==='audio-asr-finish'),false);assert.equal(h.calls.filter(c=>c.action==='audio-cancel').length,1);
});
test('lost ASR acknowledgement is fatal for this recording and never invokes a second upload route',async t=>{
  const h=setup(t,{chunk:async()=>{throw Object.assign(Error('private network detail'),{code:'VOICE_REMOTE_UNKNOWN'});}}),input=await h.adapter.startRecognition({serviceId:'svc'});input.onChunk(new Uint8Array(6400));await until(()=>h.calls.some(c=>c.action==='mic-cancel'));
  await assert.rejects(h.adapter.finishRecognition({audio:new Uint8Array(50)}),e=>!e.message.includes('private'));assert.equal(h.chunks.length,1);assert.equal(h.calls.some(c=>c.action==='audio-asr-finish'||c.action==='voiceAudioTranscribe'),false);
});
test('ASR partials match their request and empty recordings cancel without sending finish',async t=>{
  const h=setup(t),partials=[],input=await h.adapter.startRecognition({serviceId:'svc',onPartial:value=>partials.push(value)});
  h.partial({requestId:'other',text:'错误段',final:false});h.partial({requestId:input.requestId,text:'当前段',final:false});assert.equal(partials.length,1);assert.equal(partials[0].text,'当前段');
  await assert.rejects(h.adapter.finishRecognition({rms:0,durationMs:0}));assert.equal(h.calls.some(c=>c.action==='audio-asr-finish'),false);assert.equal(h.calls.filter(c=>c.action==='audio-cancel').length,1);
});
test('MP3 reads wait for append consumption and real playback completion',async t=>{
  const gate=deferred(),h=setup(t,{packets:[mp3([1,2,3]),mp3([4,5]),{done:true}],append:()=>gate.promise,holdEnd:true});let started=0,settled=false;
  const pending=h.adapter.speakSentence({text:'合成测试',serviceId:'svc',rate:1.2,volume:.4,onStart:()=>started++}).then(value=>(settled=true,value));
  await until(()=>h.streams[0]?.parts.length===1);assert.equal(h.calls.filter(c=>c.action==='audio-tts-read').length,1);assert.equal(started,0);h.streams[0].options.onStart();assert.equal(started,1);assert.equal(h.streams[0].options.volume,.4);
  gate.resolve();await until(()=>h.streams[0]?.ended);assert.equal(settled,false);h.streams[0].complete();await pending;assert.deepEqual(h.calls.filter(c=>c.action==='audio-tts-read').map(c=>c.input.seq),[0,1,2]);assert.equal(h.calls.find(c=>c.action==='audio-tts-start').input.rate,1.2);
});
test('WAV gzip chunks are bounded and collected before a single playback',async t=>{
  const h=setup(t,{packets:[wav(new Uint8Array([82,73,70,70])),wav(new Uint8Array([1,2,3,4])),{done:true,fallback:true}]});
  const result=await h.adapter.speakSentence({text:'电脑本机备用',serviceId:'svc',volume:.5});assert.equal(h.streams.length,0);assert.equal(h.plays.length,1);assert.equal(h.plays[0].options.mime,'audio/wav');assert.deepEqual([...h.plays[0].copy],[82,73,70,70,1,2,3,4]);assert.ok(h.plays[0].options.bytes.every(v=>v===0));assert.equal(result.fallback,true);
});
test('gzip expansion or false raw length is rejected without playback or retry',async t=>{
  for(const packet of [{...wav(new Uint8Array(1024*1024)),rawBytes:32768},{...wav(new Uint8Array(16)),rawBytes:18},{...wav(new Uint8Array(16)),wireBytes:new Uint8Array([31,139,8])}]){
    const h=setup(t,{packets:[packet,{done:true}]});await assert.rejects(h.adapter.speakSentence({text:'非法压缩',serviceId:'svc'}));assert.equal(h.plays.length,0);assert.equal(h.streams.length,0);assert.equal(h.calls.filter(c=>c.action==='audio-cancel').length,1);
  }
});
test('partial playback failure never repeats the sentence while pre-playback failure allows explicit system fallback',async t=>{
  const packet=deferred(),h=setup(t,{request:async(action,input)=>{if(action==='audio-tts-start')return {requestId:input.requestId};if(input.seq===0)return {requestId:input.requestId,seq:0,...mp3([1,2,3])};return packet.promise;}});
  const speaking=h.adapter.speakSentence({text:'不要重复',serviceId:'svc'});await until(()=>h.streams.length===1);h.streams[0].options.onStart();packet.reject(Error('private upstream failure'));
  assert.deepEqual(await speaking,{forceLocal:true,interrupted:true,retryCurrent:false});assert.equal(h.plays.length,0);
  const before=setup(t,{request:async()=>{throw Error('private key');}});assert.deepEqual(await before.adapter.speakSentence({text:'尚未播放',serviceId:'svc'}),{forceLocal:true,interrupted:false,retryCurrent:true});assert.ok(!before.notices.join('').includes('private'));
});
test('voice invalidation cancels playback immediately and discards late binary bytes without sending into a new identity',async t=>{
  const read=deferred(),h=setup(t,{request:async(action,input)=>action==='audio-tts-start'?{requestId:input.requestId}:read.promise});
  const speaking=h.adapter.speakSentence({text:'迟到回包',serviceId:'svc'}),rejected=assert.rejects(speaking,{code:'VOICE_AUDIO_CANCELLED'});await until(()=>h.calls.some(c=>c.action==='audio-tts-read'));
  h.invalidate();await rejected;const packet=mp3([1,2,3]);read.resolve({requestId:h.calls[0].input.requestId,seq:0,...packet});await new Promise(r=>setImmediate(r));assert.ok(packet.wireBytes.every(v=>v===0));assert.equal(h.plays.length,0);assert.equal(h.calls.some(c=>c.action==='audio-cancel'),false);
});
test('bounded buffered MP3 playback and eight MiB total limits apply without MSE',async t=>{
  const h=setup(t,{streaming:false,packets:[mp3([1,2]),mp3([3,4]),{done:true}]});await h.adapter.speakSentence({text:'缓冲',serviceId:'svc'});assert.equal(h.streams.length,0);assert.deepEqual([...h.plays[0].copy],[1,2,3,4]);
  const large=setup(t,{streaming:false,packets:[...Array.from({length:129},()=>mp3(new Uint8Array(65536))),{done:true}]});await assert.rejects(large.adapter.speakSentence({text:'超限',serviceId:'svc'}),{code:'VOICE_AUDIO_LIMIT'});assert.equal(large.plays.length,0);
});
test('cancel prevents new overlapping work until the old request is invalidated and valid=false stops active playback',async t=>{
  let valid=true;const h=setup(t,{packets:[mp3([1,2]),{done:true}],holdEnd:true}),speaking=h.adapter.speakSentence({text:'待结束',serviceId:'svc',valid:()=>valid}),rejected=assert.rejects(speaking,{code:'VOICE_AUDIO_CANCELLED'});
  await until(()=>h.streams[0]?.ended);await assert.rejects(h.adapter.startRecognition({serviceId:'svc'}),{code:'VOICE_BUSY'});valid=false;await rejected;assert.ok(h.streams[0].cancelled>0);assert.equal(h.calls.filter(c=>c.action==='audio-cancel').length,1);
});
test('ASR finish receives an independent 120-second deadline after a near-five-minute recording',async t=>{
  let clock=0,next=0;const timers=new Map(),create=isolated({setTimeout:(fn,ms)=>{const id=++next;timers.set(id,{fn,at:clock+ms});return id;},clearTimeout:id=>timers.delete(id),setInterval:()=>0,clearInterval:()=>{}}),gate=deferred();
  const h=setup(t,{create,request:async(action,input)=>action==='audio-asr-finish'?gate.promise:{requestId:input.requestId}}),recording=await h.adapter.startRecognition({serviceId:'svc'});recording.onChunk(new Uint8Array(6400));await until(()=>h.chunks.length===1);clock=299500;
  let settled=false;const finishing=h.adapter.finishRecognition({rms:.1,durationMs:299500});finishing.then(()=>settled=true,()=>settled=true);await until(()=>h.calls.some(c=>c.action==='audio-asr-finish'));
  try{clock=301000;for(const [id,timer]of [...timers])if(timer.at<=clock){timers.delete(id);timer.fn();}await new Promise(r=>setImmediate(r));assert.equal(settled,false,'The recording deadline must not kill pending computer transcription');}
  finally{gate.resolve({text:'完整转写'});}assert.equal((await finishing).text,'完整转写');
});
test('cancel wipes a decompressor result that arrives after its pending read was abandoned',async t=>{
  const gate=deferred();let held;
  class DelayedDecoder{constructor(format){const inner=new DecompressionStream(format),reader=inner.readable.getReader();this.writable=inner.writable;this.readable={getReader:()=>({read:async()=>{const value=await reader.read();if(value.value&&!held){held=value.value;await gate.promise;}return value;},cancel:()=>reader.cancel()})};}}
  const h=setup(t,{create:isolated({DecompressionStream:DelayedDecoder}),packets:[wav(new Uint8Array(1024).fill(7)),{done:true}]}),speaking=h.adapter.speakSentence({text:'迟到解压',serviceId:'svc'}),rejected=assert.rejects(speaking,{code:'VOICE_AUDIO_CANCELLED'});
  await until(()=>held);await h.adapter.cancel();await rejected;gate.resolve();await new Promise(r=>setImmediate(r));assert.ok(held.every(value=>value===0));assert.equal(h.plays.length,0);
});
test('direct Mac mode carries no service or voice and reports its local engine after bounded WAV playback',async t=>{
  const h=setup(t,{packets:[wav(new Uint8Array([82,73,70,70,1,2,3,4])),{done:true,engine:'mac'}]});const result=await h.adapter.speakSentence({text:'没有在线凭据',engine:'mac',rate:1,volume:.7});const start=h.calls.find(c=>c.action==='audio-tts-start');assert.equal(start.input.engine,'mac');assert.equal(Object.hasOwn(start.input,'serviceId'),false);assert.equal(Object.hasOwn(start.input,'voice'),false);assert.equal(result.engine,'mac');assert.equal(h.plays.length,1);
});
test('online fast response is explicit and a Mac fallback receipt identifies the subsequent sentence choice',async t=>{
  const h=setup(t,{packets:[wav(new Uint8Array([82,73,70,70,1,2])),{done:true,fallback:true,engine:'mac'}]});const result=await h.adapter.speakSentence({text:'快速备用',serviceId:'svc',fastResponse:true});assert.equal(h.calls.find(c=>c.action==='audio-tts-start').input.fastResponse,true);assert.equal(result.engine,'mac');assert.equal(result.fallback,true);
});
test('unknown transport and acknowledgement failures never authorize replay of an unstarted sentence',async t=>{
  for(const code of ['VOICE_REMOTE_UNKNOWN','VOICE_REMOTE_TIMEOUT','VOICE_REMOTE_DISCONNECTED']){
    const h=setup(t,{request:async()=>{throw Object.assign(Error('private transport details'),{code});}});
    const result=await h.adapter.speakSentence({text:'这句结果未确认。',serviceId:'svc',fastResponse:true});
    assert.deepEqual(result,{forceLocal:true,interrupted:false,retryCurrent:false});
    assert.equal(h.calls.filter(c=>c.action==='audio-tts-start').length,1);assert.equal(h.calls.filter(c=>c.action==='audio-cancel').length,1);assert.equal(h.plays.length,0);assert.ok(!h.notices.join('').includes('private'));
  }
});
