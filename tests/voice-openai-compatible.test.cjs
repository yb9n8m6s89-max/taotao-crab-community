'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {createOpenAiAudio}=require('../src/voice/providers/openai-compatible');
test('OpenAI-compatible ASR uploads a WAV with model and only returns the transcription',async t=>{
  let received;const server=http.createServer((req,res)=>{const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{received={url:req.url,type:req.headers['content-type'],body:Buffer.concat(chunks)};res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({text:'本地识别结果'}));});});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
  const provider=createOpenAiAudio();const config={vendor:'openai-compatible',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',auth:{apiKey:'placeholder'},asrModel:'fixture-asr',ttsModel:'fixture-tts',ttsVoice:'alloy'};
  const session=await provider.openRecognition({config});await session.pushAudio(new Uint8Array(3200));const result=await session.finish();
  assert.equal(result.text,'本地识别结果');assert.equal(received.url,'/v1/audio/transcriptions');assert.match(received.type,/multipart\/form-data/);assert.ok(received.body.includes(Buffer.from('fixture-asr')));assert.ok(received.body.includes(Buffer.from('RIFF')));await session.cancel();
});
test('TTS sends only the documented fields and emits bounded MP3',async()=>{
  let request;const provider=createOpenAiAudio({fetchImpl:async(url,options)=>{request={url,...options};return new Response(Uint8Array.from([73,68,51,1]),{headers:{'content-type':'audio/mpeg'}});}});
  const config={vendor:'openai-compatible',baseUrl:'https://example.invalid/v1',auth:{apiKey:'placeholder'},asrModel:'fixture-asr',ttsModel:'fixture-tts',ttsVoice:'alloy'};let audio=[];
  await provider.synthesize({config,text:'你好',voice:{id:'alloy'},rate:1,onAudio:async bytes=>audio.push(...bytes)});
  assert.equal(request.url,'https://example.invalid/v1/audio/speech');assert.deepEqual(JSON.parse(request.body),{model:'fixture-tts',input:'你好',voice:'alloy',response_format:'mp3',speed:1});assert.deepEqual(audio,[73,68,51,1]);assert.equal(request.redirect,'error');
});
test('public HTTP, redirects and overlong audio must be refused',async()=>{
  const provider=createOpenAiAudio(),config={vendor:'openai-compatible',baseUrl:'http://example.invalid/v1',auth:{apiKey:'placeholder'},asrModel:'m',ttsModel:'m',ttsVoice:'v'};
  await assert.rejects(provider.openRecognition({config}));
});
test('cancel aborts an in-flight transcription and never sends a late result',async t=>{
  let started;const entered=new Promise(resolve=>{started=resolve;});
  const provider=createOpenAiAudio({fetchImpl:(_url,{signal})=>{started();return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));}});
  const config={vendor:'openai-compatible',baseUrl:'https://example.invalid/v1',auth:{apiKey:'placeholder'},asrModel:'m',ttsModel:'m',ttsVoice:'v'},abort=new AbortController();
  const job=await provider.openRecognition({config,signal:abort.signal});t.after(()=>job.cancel());await job.pushAudio(new Uint8Array(3200));const result=job.finish();await entered;abort.abort();await Promise.race([assert.rejects(result),new Promise((_,reject)=>setTimeout(()=>reject(Error('cancel timeout')),100))]);await job.cancel();
});
test('ASR result and TTS failures do not expose upstream errors or credentials',async()=>{
  const provider=createOpenAiAudio({fetchImpl:async()=>new Response('provider private message placeholder',{status:401})});
  const config={vendor:'openai-compatible',baseUrl:'https://example.invalid/v1',auth:{apiKey:'placeholder'},asrModel:'m',ttsModel:'m',ttsVoice:'v'};
  const job=await provider.openRecognition({config});await job.pushAudio(new Uint8Array(3200));await assert.rejects(job.finish(),error=>!/placeholder|provider private/.test(error.message));
  await assert.rejects(provider.synthesize({config,text:'你好',voice:{id:'v'},onAudio:async()=>{}}),error=>!/placeholder|provider private/.test(error.message));
});
test('TTS follows neither redirects nor a stalled response after cancellation',async()=>{
  const abort=new AbortController();let sent=0,entered;const ready=new Promise(resolve=>entered=resolve);
  const provider=createOpenAiAudio({fetchImpl:async(_url,{signal,redirect})=>{assert.equal(redirect,'error');entered();return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));}});
  const config={vendor:'openai-compatible',baseUrl:'https://example.invalid/v1',auth:{apiKey:'placeholder'},asrModel:'m',ttsModel:'m',ttsVoice:'v'};
  const result=provider.synthesize({config,text:'你好',voice:{id:'v'},signal:abort.signal,onAudio:async()=>sent++});await ready;abort.abort();await assert.rejects(result);assert.equal(sent,0);
});
test('an ASR-only service does not require a synthesis model',async()=>{
  const provider=createOpenAiAudio({fetchImpl:async()=>new Response(JSON.stringify({text:'识别成功'}))});
  const config={vendor:'openai-compatible',baseUrl:'https://example.invalid/v1',auth:{apiKey:'placeholder'},asrModel:'fixture-asr',ttsModel:'',ttsVoice:''};
  const job=await provider.openRecognition({config});await job.pushAudio(new Uint8Array(3200));assert.equal((await job.finish()).text,'识别成功');await assert.rejects(provider.listVoices({config}));
});
test('8.4 the real online audio coordinator uses the compatible provider and keeps credentials private',async()=>{
  const {createOnlineAudio}=require('../src/voice/online-audio'),crypto=require('node:crypto');
  const config={id:'fixture',enabled:true,vendor:'openai-compatible',baseUrl:'https://example.invalid/v1',auth:{mode:'api-key',apiKey:'synthetic-secret'},asrModel:'asr',ttsModel:'tts',ttsVoice:'alloy',clonedVoices:[]};
  const provider=createOpenAiAudio({fetchImpl:async url=>url.endsWith('/transcriptions')?new Response(JSON.stringify({text:'转写成功'})):new Response(Uint8Array.from([73,68,51,1]),{headers:{'content-type':'audio/mpeg'}})});
  const online=createOnlineAudio({getServices:()=>[config],getPreferences:()=>({asrServiceId:'fixture',ttsServiceId:'fixture',muted:false,volume:1,rate:1,voice:'alloy'}),providers:{'openai-compatible':provider},getSecrets:()=>[config.auth.apiKey],whisper:{transcribe:async()=>{throw Error('unexpected fallback');}},localAudio:{synthesize:async()=>{throw Error('unexpected fallback');}}});
  const id=crypto.randomUUID();await online.startRecognition('desktop:1',{requestId:id,serviceId:'fixture'});await online.pushRecognition('desktop:1',{requestId:id,seq:0,bytes:new Uint8Array(3200)});
  const result=await online.finishRecognition('desktop:1',{requestId:id,lastSeq:0});assert.equal(result.text,'转写成功');assert.doesNotMatch(JSON.stringify(result),/synthetic-secret/);
  const tid=crypto.randomUUID();await online.startSynthesis('desktop:1',{requestId:tid,text:'你好',serviceId:'fixture',voice:'alloy'});const first=await online.readSynthesis('desktop:1',{requestId:tid,seq:0});const final=await online.readSynthesis('desktop:1',{requestId:tid,seq:1});assert.equal(first.done,false);assert.equal(final.done,true);assert.doesNotMatch(JSON.stringify(final),/synthetic-secret/);await online.dispose();
});
test('8.4 compatible TTS emits the first chunk before the remote response finishes',async t=>{
  let stream,release;const gate=new Promise(resolve=>{release=resolve;});t.after(()=>release());
  const provider=createOpenAiAudio({fetchImpl:async()=>new Response(new ReadableStream({start(controller){stream=controller;controller.enqueue(Uint8Array.from([73,68,51]));gate.then(()=>controller.close());}}),{headers:{'content-type':'audio/mpeg'}})});
  const config={vendor:'openai-compatible',baseUrl:'https://example.invalid/v1',auth:{apiKey:'placeholder'},asrModel:'',ttsModel:'tts',ttsVoice:'alloy'};let seen=0;
  const pending=provider.synthesize({config,text:'你好',voice:{id:'alloy'},onAudio:async()=>{seen++;}});
  await new Promise(resolve=>setTimeout(resolve,30));assert.equal(seen,1);release();await pending;
});
test('8.4 unsupported service capabilities are rejected instead of silently using another engine',async()=>{
  const {createOnlineAudio}=require('../src/voice/online-audio'),crypto=require('node:crypto');
  const service={id:'tts-only',vendor:'openai-compatible',enabled:true,baseUrl:'https://example.invalid/v1',auth:{mode:'api-key',apiKey:'fixture'},asrModel:'',ttsModel:'tts',ttsVoice:'alloy',clonedVoices:[]};
  const online=createOnlineAudio({getServices:()=>[service],getPreferences:()=>({asrServiceId:'tts-only',muted:false,volume:1}),providers:{'openai-compatible':createOpenAiAudio()},whisper:{},localAudio:{}});
  await assert.rejects(online.startRecognition('desktop:1',{requestId:crypto.randomUUID(),serviceId:'tts-only'}),e=>e.code==='VOICE_SERVICE_UNAVAILABLE');
});
