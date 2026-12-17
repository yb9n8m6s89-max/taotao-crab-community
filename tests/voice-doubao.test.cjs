'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),{gzipSync}=require('node:zlib');
let createDoubaoAudio;try{({createDoubaoAudio}=require('../src/voice/providers/doubao'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
const config={vendor:'doubao',auth:{mode:'api-key',apiKey:'fixture-speech-credential'},asrResourceId:'volc.seedasr.sauc.duration',ttsModel:'seed-tts-2.0-standard'};
const system={id:'zh_female_vv_uranus_bigtts',kind:'system'};
const tick=()=>new Promise(r=>setImmediate(r));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
function fixture(options={}){
  assert.equal(typeof createDoubaoAudio,'function','Doubao provider factory must be implemented');
  const sockets=[];
  class FakeWS extends EventEmitter{
    constructor(url,options){super();this.url=url;this.options=options;this.readyState=0;this.sent=[];this.bufferedAmount=0;sockets.push(this);}
    open(){this.readyState=1;this.emit('open');}
    send(bytes,callback){this.sent.push(Buffer.from(bytes));if(this.holdSend)this.callbacks.push(callback);else queueMicrotask(()=>callback?.());}
    terminate(){this.readyState=3;this.terminated=true;this.emit('close');}
    message(bytes,binary=true){this.emit('message',bytes,binary);}
  }
  const api=createDoubaoAudio({WebSocketImpl:FakeWS,fetchImpl:async()=>{throw Error('unexpected fake fetch');},connectTimeoutMs:200,idleTimeoutMs:300,maxDurationMs:1000,...options});
  return{api,sockets};
}
function u32(n){const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;}
function asr(body,{final=false,gzip=false,raw=false}={}){
  let bytes=raw?body:Buffer.from(JSON.stringify(body));if(gzip)bytes=gzipSync(bytes);
  return Buffer.concat([Buffer.from([0x11,final?0x93:0x91,gzip?0x11:0x10,0]),Buffer.from(final?[255,255,255,254]:[0,0,0,1]),u32(bytes.length),bytes]);
}
function tts(event,id,body={},audio=false){const bytes=audio?body:Buffer.from(JSON.stringify(body)),s=Buffer.from(id);return Buffer.concat([Buffer.from([0x11,audio?0xb4:0x94,audio?0:0x10,0]),u32(event),u32(s.length),s,u32(bytes.length),bytes]);}
function clientEvent(b){let off=8,id='';if(![1,2].includes(b.readInt32BE(4))){const size=b.readUInt32BE(off);off+=4;id=b.subarray(off,off+size).toString();off+=size;}const size=b.readUInt32BE(off);return{event:b.readInt32BE(4),id,body:JSON.parse(b.subarray(off+4,off+4+size))};}
async function recognition(h,extra={}){const pending=h.api.openRecognition({config,...extra});await tick();const ws=h.sockets.at(-1);ws.open();return{session:await pending,ws};}
async function synthesis(h,extra={}){const pending=h.api.synthesize({config,text:'你好',voice:system,...extra});pending.catch(()=>{});await tick();const ws=h.sockets.at(-1);ws.open();await tick();assert.equal(clientEvent(ws.sent[0]).event,1);ws.message(tts(50,'fixture-connection'));await tick();const start=clientEvent(ws.sent[1]);assert.equal(start.event,100);ws.message(tts(150,start.id));await tick();return{pending,ws,id:start.id,start};}
const noLeak=error=>{assert.ok(error.code.startsWith('VOICE_'));assert.doesNotMatch(error.message,/fixture-speech|upstream-secret|https?:|wss:|stack/);return true;};
function wav(seconds=1){const n=seconds*32000,b=Buffer.alloc(n+44);b.write('RIFF');b.writeUInt32LE(n+36,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n,40);return b;}

// Frames and HTTP fixtures follow docs/voice/doubao-sources.md, sections 3–5.
test('ASR waits for open, sends real PCM format and replaces partials until the final frame',async()=>{
  const h=fixture(),seen=[];const pending=h.api.openRecognition({config,onText:e=>seen.push(e)});await tick();const ws=h.sockets[0];assert.equal(ws.sent.length,0);ws.open();const session=await pending;
  assert.equal(ws.url,'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async');assert.equal(ws.options.headers['X-Api-Key'],config.auth.apiKey);assert.equal(ws.options.perMessageDeflate,false);
  const initial=ws.sent[0],body=JSON.parse(initial.subarray(12));assert.deepEqual(body.audio,{format:'pcm',codec:'raw',rate:16000,bits:16,channel:1});
  await session.pushAudio(Uint8Array.from([1,2,3,4]));assert.equal(ws.sent[1][1],0x21);assert.deepEqual(ws.sent[1].subarray(12),Buffer.from([1,2,3,4]));
  ws.message(asr({result:{text:'你',utterances:[{definite:true}]}}));await tick();assert.deepEqual(seen,[{text:'你',final:false}]);
  let ended=false;const done=session.finish().then(x=>{ended=true;return x;});await tick();assert.equal(ws.sent.at(-1)[1],0x23);assert.ok(ws.sent.at(-1).readInt32BE(4)<0);assert.equal(ended,false);
  ws.message(asr({audio_info:{duration:200},result:{text:'你好'}},{final:true,gzip:true}));assert.deepEqual(await done,{text:'你好',usage:{audioMs:200}});assert.equal(ws.terminated,true);assert.equal(ws.listenerCount('message'),0);
  ws.message(asr({result:{text:'迟到'}}));assert.equal(seen.at(-1).text,'你好');
});
test('ASR legacy authentication uses App-Key while TTS uses App-Id',async()=>{
  const legacy={...config,auth:{mode:'app-token',appId:'fixture-app',accessToken:'fixture-token'}};const h=fixture();const {session,ws}=await recognition(h,{config:legacy});assert.equal(ws.options.headers['X-Api-App-Key'],'fixture-app');assert.equal(ws.options.headers['X-Api-App-Id'],undefined);await session.cancel();
  const s=await synthesis(h,{config:legacy});assert.equal(s.ws.options.headers['X-Api-App-Id'],'fixture-app');assert.equal(s.ws.options.headers['X-Api-App-Key'],undefined);s.ws.message(tts(153,s.id,{message:'upstream-secret'}));await assert.rejects(s.pending,noLeak);
});
test('ASR rejects oversized, odd PCM and total bytes before any extra send',async()=>{
  for(const bytes of [Buffer.alloc(65538),Buffer.alloc(3),Buffer.alloc(6)]){const h=fixture({maxAudioBytes:4});const {session,ws}=await recognition(h);await assert.rejects(session.pushAudio(bytes),e=>e.code==='VOICE_AUDIO_LIMIT');assert.equal(ws.sent.length,1);await session.cancel();}
});
test('ASR send callback is real backpressure and cancellation rejects the pending send',async()=>{
  const h=fixture(),{session,ws}=await recognition(h);ws.holdSend=true;ws.callbacks=[];let sent=false;const pending=session.pushAudio(Buffer.alloc(3200)).then(()=>{sent=true;});pending.catch(()=>{});await tick();assert.equal(sent,false);await session.cancel();await assert.rejects(pending,e=>e.code==='VOICE_CANCELLED');ws.callbacks[0]?.();await tick();assert.equal(ws.terminated,true);
});
test('ASR malformed frames, invalid UTF8, gzip bombs and wrong JSON cannot become text',async()=>{
  const bad=[Buffer.from([0x11,0x91]),asr(Buffer.from([0xff]),{raw:true}),asr(Buffer.alloc(1024*1024+1,65),{raw:true,gzip:true}),asr({result:[]}),Buffer.concat([asr({result:{text:'x'}}),Buffer.from([1])])];
  for(const frame of bad){const h=fixture(),seen=[],{session,ws}=await recognition(h,{onText:x=>seen.push(x)});const done=session.finish();ws.message(frame);await assert.rejects(done,noLeak);assert.deepEqual(seen,[]);assert.equal(ws.terminated,true);}
});
test('ASR redacts credential echoes and partial trailing credential prefixes',async()=>{
  const h=fixture(),seen=[],{session,ws}=await recognition(h,{onText:x=>seen.push(x)});ws.message(asr({result:{text:'内容 fixture-speech-'}}));await tick();assert.doesNotMatch(seen[0].text,/fixture-speech/);const done=session.finish();ws.message(asr({result:{text:'内容 '+config.auth.apiKey}},{final:true}));assert.doesNotMatch((await done).text,/fixture-speech/);
});
test('abort before or during connection and connection timeout clean all sockets',async()=>{
  const h=fixture({connectTimeoutMs:10}),controller=new AbortController();controller.abort();await assert.rejects(h.api.openRecognition({config,signal:controller.signal}),e=>e.code==='VOICE_CANCELLED');assert.equal(h.sockets.length,0);
  const ac=new AbortController(),p=h.api.openRecognition({config,signal:ac.signal});ac.abort();await assert.rejects(p,e=>e.code==='VOICE_CANCELLED');assert.equal(h.sockets[0].terminated,true);
  await assert.rejects(h.api.openRecognition({config}),e=>e.code==='VOICE_TIMEOUT');assert.equal(h.sockets[1].terminated,true);
});
test('idle and absolute timeouts cover an opened ASR session',async()=>{
  for(const limits of [{idleTimeoutMs:10},{idleTimeoutMs:100,maxDurationMs:10}]){const h=fixture(limits),{session}=await recognition(h);await assert.rejects(session.finish(),e=>e.code==='VOICE_TIMEOUT');}
});
test('TTS implements 1→50→100→150→200/102→152 and emits ordered MP3 with safe subtitles',async()=>{
  const h=fixture(),chunks=[],subs=[],{pending,ws,id,start}=await synthesis(h,{onAudio:x=>chunks.push(Buffer.from(x)),onSubtitle:x=>subs.push(x)});
  assert.equal(ws.options.headers['X-Api-Resource-Id'],'seed-tts-2.0');assert.deepEqual(start.body.req_params.audio_params,{format:'mp3',sample_rate:24000,bit_rate:64000,speech_rate:0,loudness_rate:0,enable_subtitle:true});
  assert.deepEqual(ws.sent.slice(2).map(x=>clientEvent(x).event),[200,102]);assert.equal(clientEvent(ws.sent[2]).body.req_params.text,'你好');
  ws.message(tts(352,id,Buffer.from([0xff,0xf3,1,2]),true));ws.message(tts(364,id,{words:[{word:'你',startTime:0,endTime:0.2,secret:'upstream-secret'}]}));ws.message(tts(352,id,Buffer.from([3,4]),true));ws.message(tts(152,id,{usage:{text_words:2},message:'upstream-secret'}));
  const result=await pending;assert.deepEqual([...result.bytes],[255,243,1,2,3,4]);assert.equal(result.mime,'audio/mpeg');assert.equal(result.engine,'doubao');assert.deepEqual(result.usage,{textWords:2});assert.equal(chunks.length,2);assert.deepEqual(subs,[{words:[{word:'你',startTime:0,endTime:0.2}]}]);assert.equal(clientEvent(ws.sent.at(-1)).event,2);assert.equal(ws.terminated,true);
});
test('TTS honors async onAudio before next chunk or finish',async()=>{
  const gate=deferred(),seen=[],h=fixture(),s=await synthesis(h,{onAudio:async x=>{seen.push(x[0]);if(seen.length===1)await gate.promise;}});s.ws.message(tts(352,s.id,Buffer.from([1]),true));s.ws.message(tts(352,s.id,Buffer.from([2]),true));s.ws.message(tts(152,s.id));await tick();assert.deepEqual(seen,[1]);gate.resolve();await s.pending;assert.deepEqual(seen,[1,2]);
});
test('TTS abort while onAudio is stalled cancels the real session and ignores late audio',async()=>{
  const gate=deferred(),ac=new AbortController(),seen=[],h=fixture(),s=await synthesis(h,{signal:ac.signal,onAudio:async x=>{seen.push(x[0]);await gate.promise;}});s.ws.message(tts(352,s.id,Buffer.from([1]),true));await tick();ac.abort();await assert.rejects(s.pending,e=>e.code==='VOICE_CANCELLED');assert.ok(s.ws.sent.some(b=>clientEvent(b).event===101));s.ws.message(tts(352,s.id,Buffer.from([2]),true));gate.reject(Error('upstream-secret'));await tick();assert.deepEqual(seen,[1]);
});
test('TTS bounds total output and queued input while a consumer stalls',async()=>{
  const h=fixture({maxOutputBytes:4}),s=await synthesis(h);s.ws.message(tts(352,s.id,Buffer.alloc(5),true));await assert.rejects(s.pending,e=>e.code==='VOICE_AUDIO_LIMIT');
  const gate=deferred(),q=fixture(),x=await synthesis(q,{onAudio:()=>gate.promise});x.ws.message(tts(352,x.id,Buffer.alloc(65536),true));await tick();for(let i=0;i<20;i++)x.ws.message(tts(352,x.id,Buffer.alloc(65536),true));await assert.rejects(x.pending,e=>e.code==='VOICE_AUDIO_LIMIT');gate.resolve();
});
test('TTS rejects a wrong session, premature finish, vendor failure and callback exception',async()=>{
  for(const mode of ['session','empty','vendor','callback']){const h=fixture(),s=await synthesis(h,{onAudio:()=>{if(mode==='callback')throw Error('upstream-secret');}});if(mode==='session')s.ws.message(tts(352,'wrong',Buffer.from([1]),true));else if(mode==='empty')s.ws.message(tts(152,s.id));else if(mode==='vendor')s.ws.message(tts(153,s.id,{message:'upstream-secret'}));else s.ws.message(tts(352,s.id,Buffer.from([1]),true));await assert.rejects(s.pending,noLeak);}
});
test('untrusted config, wrong system/model and unconfirmed postpaid activation never connect',async()=>{
  const h=fixture();for(const change of [{vendor:'other'},{asrResourceId:'arbitrary'},{auth:{mode:'api-key',apiKey:'x\r\ny'}},{baseUrl:'https://evil.invalid'}])await assert.rejects(h.api.openRecognition({config:{...config,...change}}),noLeak);
  for(const voice of [{id:'invented',kind:'system'},{id:'CrabVoice_fixture1',kind:'clone',targetModel:config.ttsModel,billingMode:'postpay'},{id:'S_fixture',kind:'clone',targetModel:'wrong',billingMode:'prepay'}])await assert.rejects(h.api.synthesize({config,text:'你好',voice}),noLeak);
  assert.equal(h.sockets.length,0);
});
test('verified system catalog is local and TTS is length/volume/model bounded',async()=>{
  const h=fixture(),voices=await h.api.listVoices({config});assert.ok(voices.some(v=>v.id===system.id&&v.name==='Vivi 2.0'&&v.locale==='zh-CN'));assert.ok(voices.every(v=>v.engine==='doubao'&&v.kind==='system'));
  for(const changes of [{text:''},{text:'字'.repeat(601)},{rate:3},{volume:0},{voice:{...system,targetModel:'wrong'}}])await assert.rejects(h.api.synthesize({config,text:'你好',voice:system,...changes}),noLeak);assert.equal(h.sockets.length,0);
});
test('clone create posts only explicit purchased slot and filters official response metadata',async()=>{
  let captured;const h=fixture({fetchImpl:async(url,init)=>{captured={url,init};return Response.json({available_training_times:15,create_time:1772026663000,speaker_id:'S_fixture',speaker_status:[{demo_audio:'https://x.bytespeech.com/private',model_type:5}],status:2,message:'upstream-secret'});}});
  const result=await h.api.createVoice({config,audio:wav(),format:'wav',targetModel:config.ttsModel,speakerId:'S_fixture',billingMode:'prepay'});assert.equal(result.id,'S_fixture');assert.equal(result.status,'ready');assert.equal(result.activated,false);assert.equal(captured.url,'https://openspeech.bytedance.com/api/v3/tts/voice_clone');assert.equal(captured.init.redirect,'error');const body=JSON.parse(captured.init.body);assert.equal(body.speaker_id,'S_fixture');assert.equal(body.audio.format,'wav');assert.equal(body.extra_params,undefined);assert.deepEqual(Buffer.from(body.audio.data,'base64'),wav());assert.doesNotMatch(JSON.stringify(result),/bytespeech|upstream-secret|fixture-speech/);
});
test('postpaid clone uses sentinel plus explicit custom id; query does not activate or synthesize',async()=>{
  const calls=[],h=fixture({fetchImpl:async(url,init)=>{calls.push({url,body:JSON.parse(init.body)});return Response.json({speaker_id:'CrabVoice_fixture1',status:2});}});
  await h.api.createVoice({config,audio:wav(),format:'wav',targetModel:config.ttsModel,billingMode:'postpay',customSpeakerId:'CrabVoice_fixture1'});const r=await h.api.getVoice({config,id:'CrabVoice_fixture1',billingMode:'postpay'});assert.equal(r.activated,false);assert.deepEqual(calls[1].body,{speaker_id:'custom_speaker_id',custom_speaker_id:'CrabVoice_fixture1'});assert.equal(calls[0].body.speaker_id,'custom_speaker_id');assert.equal(h.sockets.length,0);
});
test('clone validates WAV duration and names before fetch and deleting is truly unsupported',async()=>{
  let calls=0;const h=fixture({fetchImpl:()=>{calls++;throw Error();}});for(const change of [{audio:Buffer.from('not wav')},{audio:wav(61)},{billingMode:undefined},{speakerId:undefined},{format:'mp3'}])await assert.rejects(h.api.createVoice({config,audio:wav(),format:'wav',billingMode:'prepay',speakerId:'S_fixture',...change}),noLeak);
  for(const id of ['zh_fake123','S_conflict','CrabVoice_','bad','CrabVoice_ok_tob'])await assert.rejects(h.api.createVoice({config,audio:wav(),format:'wav',billingMode:'postpay',customSpeakerId:id}),noLeak);
  await assert.rejects(h.api.deleteVoice({config,id:'S_fixture'}),e=>e.code==='VOICE_DELETE_UNSUPPORTED');assert.equal(calls,0);
});
test('ambiguous clone creation returns unknown without retry; explicit auth failure stays a fixed error',async()=>{
  for(const mode of ['network','schema','server']){let calls=0;const h=fixture({fetchImpl:async()=>{calls++;if(mode==='network')throw Error('upstream-secret');return mode==='schema'?Response.json({message:'upstream-secret'}):new Response('upstream-secret',{status:503});}});const r=await h.api.createVoice({config,audio:wav(),format:'wav',speakerId:'S_fixture',billingMode:'prepay'});assert.equal(r.status,'unknown');assert.equal(calls,1);assert.doesNotMatch(JSON.stringify(r),/upstream-secret/);}
  const h=fixture({fetchImpl:async()=>new Response('upstream-secret',{status:401})});await assert.rejects(h.api.getVoice({config,id:'S_fixture',billingMode:'prepay'}),noLeak);
});
test('HTTP timeout covers response body and oversized or mismatched query cannot leak data',async()=>{
  const h=fixture({connectTimeoutMs:10,fetchImpl:async()=>new Response(new ReadableStream({start(){}}))});await assert.rejects(h.api.getVoice({config,id:'S_fixture',billingMode:'prepay'}),e=>e.code==='VOICE_TIMEOUT');
  for(const body of [{speaker_id:'S_other',status:2},{speaker_id:'S_fixture',status:99},'x'.repeat(1024*1024+1)]){const x=fixture({fetchImpl:async()=>Response.json(body)});await assert.rejects(x.api.getVoice({config,id:'S_fixture',billingMode:'prepay'}),noLeak);}
});
test('TTS accepts a real final frame queued before clean remote close while playback drains',async()=>{
  const gate=deferred(),h=fixture(),s=await synthesis(h,{onAudio:()=>gate.promise});s.ws.message(tts(352,s.id,Buffer.from([1]),true));await tick();s.ws.message(tts(152,s.id));s.ws.readyState=3;s.ws.emit('close');gate.resolve();assert.deepEqual([...(await s.pending).bytes],[1]);
});
test('a socket close without terminal response fails even after valid partial audio',async()=>{
  const h=fixture(),s=await synthesis(h);s.ws.message(tts(352,s.id,Buffer.from([1]),true));s.ws.readyState=3;s.ws.emit('close');await assert.rejects(s.pending,e=>e.code==='VOICE_PROVIDER_FAILED');
});
test('ordinary playback volume below one-half remains valid without invalid cloud loudness',async()=>{
  const h=fixture(),s=await synthesis(h,{volume:0.2});assert.equal(s.start.body.req_params.audio_params.loudness_rate,0);s.ws.message(tts(352,s.id,Buffer.from([1]),true));s.ws.message(tts(152,s.id));await s.pending;
});
test('TTS callback mutation does not corrupt fallback bytes and failures do not leak callback errors',async()=>{
  const h=fixture(),s=await synthesis(h,{onAudio:b=>b.fill(9)});s.ws.message(tts(352,s.id,Buffer.from([1,2]),true));s.ws.message(tts(152,s.id));assert.deepEqual([...(await s.pending).bytes],[1,2]);
  const x=fixture(),r=await recognition(x,{onText:()=>Promise.reject(Error('upstream-secret'))});const done=r.session.finish();r.ws.message(asr({result:{text:'字'}},{final:true}));await assert.rejects(done,noLeak);
});
test('HTTP cancellation before create does not send, and after dispatch preserves unknown outcome',async()=>{
  let calls=0;const gate=deferred(),h=fixture({fetchImpl:()=>{calls++;return gate.promise;}}),ac=new AbortController();ac.abort();await assert.rejects(h.api.createVoice({config,audio:wav(),format:'wav',speakerId:'S_fixture',billingMode:'prepay',signal:ac.signal}),e=>e.code==='VOICE_CANCELLED');assert.equal(calls,0);
  const live=new AbortController(),pending=h.api.createVoice({config,audio:wav(),format:'wav',speakerId:'S_fixture',billingMode:'prepay',signal:live.signal});await tick();live.abort();assert.equal((await pending).status,'unknown');assert.equal(calls,1);gate.reject(Error('upstream-secret'));await tick();
});
test('explicit clone authorization chooses clone resource without silently requesting demo text',async()=>{
  const h=fixture(),s=await synthesis(h,{voice:{id:'CrabVoice_fixture1',kind:'clone',targetModel:config.ttsModel,billingMode:'postpay',activationConfirmed:true}});assert.equal(s.ws.options.headers['X-Api-Resource-Id'],'seed-icl-2.0');assert.equal(s.start.body.req_params.model,config.ttsModel);assert.equal(s.start.body.req_params.demo_text,undefined);s.ws.message(tts(352,s.id,Buffer.from([1]),true));s.ws.message(tts(152,s.id));await s.pending;
});
test('documented audio-only frames retain binary payload even when serialization nibble is JSON',async()=>{
  // Official V3 frame table and protocols_.py default SerializationBits.JSON.
  const h=fixture(),s=await synthesis(h),frame=tts(352,s.id,Buffer.from([255,243,1]),true);frame[2]=0x10;s.ws.message(frame);s.ws.message(tts(152,s.id,{status_code:20000000}));assert.deepEqual([...(await s.pending).bytes],[255,243,1]);
});
test('subtitles cannot reveal a credential split across words or separate subtitle frames',async()=>{
  const seen=[],h=fixture(),s=await synthesis(h,{onSubtitle:x=>seen.push(x)});s.ws.message(tts(364,s.id,{words:[{word:'fixture-speech-',startTime:0,endTime:0.1}]}));await tick();assert.doesNotMatch(JSON.stringify(seen),/fixture-speech/);s.ws.message(tts(364,s.id,{words:[{word:'credential',startTime:0.1,endTime:0.2}]}));s.ws.message(tts(352,s.id,Buffer.from([1]),true));s.ws.message(tts(152,s.id));await s.pending;assert.doesNotMatch(JSON.stringify(seen),/fixture-speech|credential/);
});
test('a terminal event carrying an explicit failure status is never accepted as success',async()=>{
  const h=fixture(),s=await synthesis(h);s.ws.message(tts(352,s.id,Buffer.from([1]),true));s.ws.message(tts(152,s.id,{status_code:55000000,message:'upstream-secret'}));await assert.rejects(s.pending,noLeak);
  const r=fixture({fetchImpl:async()=>Response.json({speaker_id:'S_fixture',status:2,code:45001109,message:'upstream-secret'})});await assert.rejects(r.api.getVoice({config,id:'S_fixture',billingMode:'prepay'}),noLeak);
});
test('many acknowledged tiny ASR chunks do not retain one unresolved cancellation waiter per chunk',async()=>{
  const pending=new Set(),hook=require('node:async_hooks').createHook({init(id,type){if(type==='PROMISE')pending.add(id);},promiseResolve(id){pending.delete(id);}});hook.enable();let session;
  try{const h=fixture();({session}=await recognition(h));await tick();const before=pending.size;for(let i=0;i<200;i++)await session.pushAudio(Buffer.alloc(2));await tick();assert.ok(pending.size-before<20,`completed chunks retained ${pending.size-before} unresolved promises`);}finally{await session?.cancel();hook.disable();}
});
test('training preview queries the existing clone and downloads only the unique model 5 demo without activation',async()=>{
  const calls=[],downloaded=[],bytes=Uint8Array.from(wav()),url='https://cdn.example/demo?signature=private';
  const h=fixture({fetchImpl:async(endpoint,init)=>{calls.push({endpoint,init});return Response.json({speaker_id:'CrabVoice_fixture1',status:2,speaker_status:[{model_type:4,demo_audio:'https://wrong.example/a'},{model_type:5,demo_audio:url}]});},previewDownload:async(...args)=>(downloaded.push(args),{bytes,mime:'audio/wav'})});
  assert.equal(typeof h.api.previewVoice,'function');const result=await h.api.previewVoice({config,id:'CrabVoice_fixture1',targetModel:config.ttsModel,billingMode:'postpay'});
  assert.equal(calls.length,1);assert.equal(calls[0].endpoint,'https://openspeech.bytedance.com/api/v3/tts/get_voice');assert.deepEqual(JSON.parse(calls[0].init.body),{speaker_id:'custom_speaker_id',custom_speaker_id:'CrabVoice_fixture1'});assert.equal(downloaded[0][0],url);assert.deepEqual(Object.keys(downloaded[0][1]),['signal']);assert.equal(h.sockets.length,0);
  assert.deepEqual(result,{bytes,mime:'audio/wav',engine:'doubao',voice:'CrabVoice_fixture1'});assert.doesNotMatch(JSON.stringify({...result,bytes:undefined}),/demo|https|signature|fixture-speech|activated/);
});
test('training preview rejects invalid clone identity, nonready status, absent or ambiguous demo before downloading',async()=>{
  for(const body of [{speaker_id:'S_other',status:2},{speaker_id:'S_fixture',status:99},{speaker_id:'S_fixture',status:2,code:45000000},...Array.from({length:4},(_,i)=>({speaker_id:'S_fixture',status:[0,1,3,2][i],speaker_status:i===3?[]:[{model_type:5,demo_audio:'https://cdn.example/a'}]})),{speaker_id:'S_fixture',status:2,speaker_status:[{model_type:4,demo_audio:'https://cdn.example/a'}]},{speaker_id:'S_fixture',status:2,speaker_status:[{model_type:5,demo_audio:'https://cdn.example/a'},{model_type:5,demo_audio:'https://cdn.example/b'}]},{speaker_id:'S_fixture',status:2,speaker_status:[{model_type:5,demo_audio:''}]}]){
    let downloads=0;const h=fixture({fetchImpl:async()=>Response.json(body),previewDownload:async()=>{downloads++;return{bytes:wav(),mime:'audio/wav'};}});assert.equal(typeof h.api.previewVoice,'function');await assert.rejects(h.api.previewVoice({config,id:'S_fixture',billingMode:'prepay'}),noLeak);assert.equal(downloads,0);assert.equal(h.sockets.length,0);
  }
});
test('training preview never forwards a credential echoed in a demo URL to its download host',async()=>{
  for(const suffix of [config.auth.apiKey,Array.from(config.auth.apiKey).map(c=>'%'+c.charCodeAt(0).toString(16)).join('')]){
    let downloads=0;const h=fixture({fetchImpl:async()=>Response.json({speaker_id:'S_fixture',status:2,speaker_status:[{model_type:5,demo_audio:'https://cdn.example/'+suffix}]}),previewDownload:async()=>{downloads++;throw Error();}});assert.equal(typeof h.api.previewVoice,'function');await assert.rejects(h.api.previewVoice({config,id:'S_fixture',billingMode:'prepay'}),noLeak);assert.equal(downloads,0);
  }
});
test('cancelled training preview stops promptly and zeroes a late download without changing the clone',async()=>{
  const gate=deferred(),ac=new AbortController(),bytes=Uint8Array.from(wav());let called=0;
  const h=fixture({fetchImpl:async()=>Response.json({speaker_id:'S_fixture',status:4,speaker_status:[{model_type:5,demo_audio:'https://cdn.example/a'}]}),previewDownload:()=>{called++;return gate.promise;}});assert.equal(typeof h.api.previewVoice,'function');const pending=h.api.previewVoice({config,id:'S_fixture',billingMode:'prepay',signal:ac.signal});await tick();assert.equal(called,1);ac.abort();await assert.rejects(pending,e=>e.code==='VOICE_CANCELLED');gate.resolve({bytes,mime:'audio/wav'});await tick();assert.ok(bytes.every(b=>b===0));assert.equal(h.sockets.length,0);
});
test('preview rejects oversized or malformed download DTOs and redacts unexpected failures',async()=>{
  for(const value of [{bytes:Buffer.alloc(8*1024*1024+1),mime:'audio/wav'},{bytes:Buffer.from('x'),mime:'text/html'}]){
    const h=fixture({fetchImpl:async()=>Response.json({speaker_id:'S_fixture',status:2,speaker_status:[{model_type:5,demo_audio:'https://cdn.example/a'}]}),previewDownload:async()=>value});assert.equal(typeof h.api.previewVoice,'function');await assert.rejects(h.api.previewVoice({config,id:'S_fixture',billingMode:'prepay'}),noLeak);assert.ok(value.bytes.every(b=>b===0));
  }
  const h=fixture({fetchImpl:async()=>Response.json({speaker_id:'S_fixture',status:2,speaker_status:[{model_type:5,demo_audio:'https://cdn.example/a'}]}),previewDownload:async()=>{throw Error('upstream-secret https://private');}});assert.equal(typeof h.api.previewVoice,'function');await assert.rejects(h.api.previewVoice({config,id:'S_fixture',billingMode:'prepay'}),noLeak);
});
test('actual preview provider and downloader requery each URL and produce only verified audio bytes',async()=>{
  const {createPreviewDownloader}=require('../src/voice/preview-download'),queries=[],requests=[];
  const download=createPreviewDownloader({lookup:async()=>[{address:'8.8.8.8',family:4}],request:(options,callback)=>{
    requests.push(options);const req=new EventEmitter();req.destroy=()=>{};req.end=()=>queueMicrotask(()=>{const res=new EventEmitter();res.statusCode=200;res.headers={'content-type':'audio/wav'};res.destroy=()=>{};callback(res);res.emit('data',wav());res.emit('end');});return req;
  }});
  const h=fixture({previewDownload:download,fetchImpl:async(url,init)=>{queries.push({url,body:JSON.parse(init.body)});return Response.json({speaker_id:'S_fixture',status:2,speaker_status:[{model_type:5,demo_audio:'https://cdn.example/demo-'+queries.length}]});}});
  for(let i=0;i<2;i++){const result=await h.api.previewVoice({config,id:'S_fixture',billingMode:'prepay'});assert.deepEqual(Buffer.from(result.bytes),wav());assert.equal(result.mime,'audio/wav');assert.equal(result.voice,'S_fixture');assert.equal(requests[i].path,'/demo-'+(i+1));assert.equal(requests[i].headers['X-Api-Key'],undefined);}
  assert.equal(queries.length,2);assert.ok(queries.every(q=>q.url.endsWith('/api/v3/tts/get_voice')));assert.ok(queries.every(q=>Object.keys(q.body).join(',')==='speaker_id'));assert.equal(h.sockets.length,0);
});
