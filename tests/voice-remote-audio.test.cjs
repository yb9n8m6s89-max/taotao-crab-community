'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),zlib=require('node:zlib'),fs=require('node:fs'),path=require('node:path');
const filename=path.join(__dirname,'../src/voice/remote-audio.js'),uuid=()=>crypto.randomUUID(),tick=()=>new Promise(r=>setImmediate(r));
test('desktop TTS snapshots current computer voice without exposing or changing desktop settings',async t=>{
  const desktop={engine:'edge',voice:'zh-CN-XiaoxiaoNeural',fallbackVoice:'Tingting',rate:1.5,volume:.8};
  const h=fixture(t,{options:{getDesktopPreferences:()=>desktop,getServices:()=>{throw Error('Edge needs no configured service');}}}),requestId=uuid();
  await h.run('audio-tts-start',{requestId,engine:'desktop',text:'电脑合成手机播放。',rate:1.1,volume:.4});
  assert.equal(h.calls.find(x=>x[0]==='tts-start')[2].engine,'desktop');
  assert.equal(h.api.getPreferences(h.owner).engine,'edge');assert.equal(h.api.getPreferences(h.owner).voice,'zh-CN-XiaoxiaoNeural');
  assert.equal(h.api.getPreferences(h.owner).volume,.4);assert.equal(desktop.volume,.8);
  desktop.voice='new voice';assert.equal(h.api.getPreferences(h.owner).voice,'zh-CN-XiaoxiaoNeural');
  for(const extra of [{serviceId:'fixture'},{voice:'system'}])assert.throws(()=>h.api.parseInput('audio-tts-start',{requestId:uuid(),engine:'desktop',text:'拒绝混用',rate:1,volume:1,...extra}),{code:'VOICE_REQUEST_INVALID'});
});
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
test('phone direct Mac speech bypasses online services but keeps private routing, WAV bounds and request identity',async t=>{
  const wav=Buffer.alloc(40000,7),h=fixture(t,{options:{getServices:()=>{throw Error('must not read services');}},online:{startSynthesis:async(o,input)=>(h.calls.push(['tts-start',o,input]),{mime:'audio/wav',spokenText:input.text}),readSynthesis:async()=>({done:true,engine:'mac',audio:{bytes:wav,mime:'audio/wav'}})}}),requestId=uuid();
  const start=await h.run('audio-tts-start',{requestId,engine:'mac',text:'电脑本机声音。',rate:1.2,volume:.5});assert.equal(start.mime,'audio/wav');assert.deepEqual(h.calls.find(x=>x[0]==='tts-start')[2],{requestId,engine:'mac',text:'电脑本机声音。'});assert.equal(h.api.getPreferences(h.owner).rate,1.2);
  for(let seq=0;seq<2;seq++){assert.equal((await h.run('audio-tts-read',{requestId,seq})).compression,'gzip');assert.equal(h.binary.at(-1).header.to,h.identity.from);assert.ok(zlib.gunzipSync(h.binary.at(-1).bytes).length<=32768);}
  assert.equal((await h.run('audio-tts-read',{requestId,seq:2})).engine,'mac');assert.ok(wav.every(x=>x===0));await assert.rejects(h.run('audio-tts-start',{requestId,engine:'mac',text:'重发。',rate:1,volume:1}),{code:'VOICE_AUDIO_REUSED'});
});
test('phone TTS fastResponse is strictly boolean and direct Mac cannot contain online fields',async t=>{
  const h=fixture(t),base={requestId:uuid(),text:'测试。',rate:1,volume:1};for(const input of [{...base,engine:'mac',serviceId:'fixture'},{...base,engine:'mac',voice:'system'},{...base,serviceId:'fixture',engine:'online'},{...base,serviceId:'fixture',fastResponse:1}])assert.throws(()=>h.api.parseInput('audio-tts-start',input),{code:'VOICE_REQUEST_INVALID'});
  await h.run('audio-tts-start',{...base,serviceId:'fixture',fastResponse:true});assert.equal(h.calls.find(x=>x[0]==='tts-start')[2].fastResponse,true);
});
for(const cleanup of ['closeOwner','cancelAll','dispose'])test(`phone ${cleanup} awaits core cleanup after its own terminal audio job was released`,async t=>{
  const gate=deferred(),h=fixture(t),requestId=uuid();t.after(()=>gate.resolve());await h.run('audio-tts-start',{requestId,serviceId:'fixture',text:'已结束播放。',rate:1,volume:1});assert.equal((await h.run('audio-tts-read',{requestId,seq:0})).done,true);h.online.closeOwner=()=>gate.promise;
  let settled=false;const pending=(cleanup==='closeOwner'?h.api.closeOwner(h.owner):h.api[cleanup]()).then(()=>settled=true);await tick();try{assert.equal(settled,false);}finally{gate.resolve();await pending;}
  if(cleanup==='cancelAll')await assert.rejects(h.run('audio-tts-start',{requestId,serviceId:'fixture',text:'不能重做。',rate:1,volume:1}),{code:'VOICE_AUDIO_REUSED'});
});
test('phone cancellation of a released request waits only for its matching core drain',async t=>{
  const gate=deferred(),h=fixture(t),old=uuid(),next=uuid();t.after(()=>gate.resolve());await h.run('audio-tts-start',{requestId:old,serviceId:'fixture',text:'旧音频。',rate:1,volume:1});await h.run('audio-tts-read',{requestId:old,seq:0});await h.run('audio-tts-start',{requestId:next,engine:'mac',text:'新音频。',rate:1,volume:1});h.online.cancel=async(owner,input)=>{assert.equal(owner,h.owner);assert.equal(input.requestId,old);await gate.promise;return {cancelled:true};};
  let settled=false;const pending=h.run('audio-cancel',{requestId:old}).then(value=>(settled=true,value));await tick();try{assert.equal(settled,false);assert.equal(h.calls.some(x=>x[0]==='close'),false);}finally{gate.resolve();}assert.equal((await pending).cancelled,true);assert.equal((await h.run('audio-tts-read',{requestId:next,seq:0})).done,true);
});
function fixture(t,extra={}){
  assert.ok(fs.existsSync(filename),'remote audio adapter exists');const calls=[],sent=[],binary=[],owner='phone:fixture',owners=new Set([owner,'phone:two','phone:three']);let now=1,timer=0;
  const timers=new Map(),identity={voiceId:uuid(),agentEpoch:uuid(),from:'phone-route',source:'a'.repeat(64),sessionToken:'b'.repeat(64)};
  const route=(who=owner,reqId=uuid())=>{if(!owners.has(who))throw Error('revoked');return {owner:who,reqId,voiceId:identity.voiceId,agentEpoch:identity.agentEpoch,from:identity.from,assertCurrent:()=>{if(!owners.has(who))throw Error('revoked');}};};
  const services=[{id:'fixture',vendor:'qwen',enabled:true,region:'cn-beijing',workspaceId:'private-workspace',auth:{mode:'api-key',apiKey:'fixture-private-key'},ttsModel:'qwen-audio-3.1-tts-flash',clonedVoices:[]}];
  const online={startRecognition:async(o,input)=>(calls.push(['asr-start',o,input]),{requestId:input.requestId,phase:'listening'}),pushRecognition:async(o,input)=>(calls.push(['push',o,{...input,bytes:Buffer.from(input.bytes)}]),{requestId:input.requestId,seq:input.seq,accepted:true}),
    finishRecognition:async(o,input)=>(calls.push(['finish',o,input]),{requestId:input.requestId,text:'完成',fallback:true}),startSynthesis:async(o,input)=>(calls.push(['tts-start',o,input]),{requestId:input.requestId,mime:'audio/mpeg',spokenText:input.text}),
    readSynthesis:async(o,input)=>(calls.push(['read',o,input]),{requestId:input.requestId,seq:input.seq,done:true,engine:'qwen',voice:'system',spokenText:'测试'}),listVoices:async()=>[{id:'system',name:'中文',locale:'zh-CN',gender:'unknown',engine:'qwen',kind:'system'}],
    cancel:async(o,input)=>(calls.push(['cancel',o,input]),{cancelled:false}),closeOwner:async o=>(calls.push(['close',o]),{closed:true}),...extra.online};
  const api=require(filename).createRemoteAudio({online,getServices:()=>services,getSecrets:()=>['fixture-private-key'],authorize:header=>{if(header.source!==identity.source||header.sessionToken!==identity.sessionToken||header.from!==identity.from||header.voiceId!==identity.voiceId||header.agentEpoch!==identity.agentEpoch)throw Error('identity');return route(owner,header.reqId);},
    getRoute:route,send:m=>(sent.push(m),true),sendBinary:(header,payload)=>(binary.push({header,bytes:Buffer.from(payload)}),true),assertStartAllowed(){},now:()=>now,
    setTimer:(fn,ms)=>{const id=++timer;timers.set(id,{fn,at:now+ms});return id;},clearTimer:id=>timers.delete(id),...extra.options});t.after(()=>api.dispose());
  const run=(action,input={},who=owner)=>api.run(who,action,api.parseInput(action,input),route(who));
  const header=(requestId,seq,raw,options={})=>({t:'voice_audio',version:1,kind:'asr',reqId:uuid(),...identity,requestId,seq,rawBytes:raw.length,compression:'gzip',codec:'pcm_s16le',sampleRate:16000,channels:1,last:false,...options});
  const chunk=(requestId,seq,raw,options={})=>api.dispatchBinary(header(requestId,seq,raw,options),zlib.gzipSync(raw));
  return {api,run,online,services,calls,sent,binary,owner,owners,identity,route,header,chunk,advance:async ms=>{now+=ms;for(const[id,task]of [...timers])if(task.at<=now){timers.delete(id);task.fn();}await tick();}};
}
test('mobile services and voices expose only ready public choices without account metadata',async t=>{
  const h=fixture(t);h.services.push({...h.services[0],id:'disabled',enabled:false});h.online.listVoices=async()=>[{id:'system',name:'中文',engine:'qwen',locale:'zh-CN',gender:'unknown',kind:'system'},
    {id:'unapproved',name:'未激活',kind:'clone',billingMode:'postpay',activated:false,activationConfirmed:false},{id:'approved',name:'已确认',kind:'clone',billingMode:'postpay',activated:false,activationConfirmed:true,locale:'zh-CN',engine:'doubao',gender:'unknown'}];
  const result=await h.run('audio-services');assert.equal(result.items.length,1);assert.deepEqual(Object.keys(result.items[0]).sort(),['id','vendor','region','name','canAsr','canTts'].sort());assert.doesNotMatch(JSON.stringify(result),/private|workspace|auth|clone/);
  const voices=await h.run('audio-voices',{serviceId:'fixture'});assert.deepEqual(voices.items.map(x=>x.id),['system','approved']);assert.equal(voices.nextOffset,null);assert.equal(voices.items[1].billingMode,undefined);
});
test('ASR requires identity and order before decompression and accepts full final boundaries without an empty block',async t=>{
  const h=fixture(t),requestId=uuid(),raw=Buffer.alloc(6400,3);await h.run('audio-asr-start',{requestId,serviceId:'fixture'});
  const bad=await h.api.dispatchBinary(h.header(requestId,0,raw,{sessionToken:'c'.repeat(64)}),Buffer.from('not gzip'));assert.equal(bad.ok,false);assert.equal(h.calls.filter(x=>x[0]==='push').length,0);
  assert.equal((await h.chunk(requestId,1,raw)).ok,false);assert.equal((await h.chunk(requestId,0,raw)).ok,true);assert.deepEqual(h.calls.find(x=>x[0]==='push')[2].bytes,raw);
  const done=await h.run('audio-asr-finish',{requestId,lastSeq:0});assert.equal(done.text,'完成');assert.equal(done.fallback,true);
});
test('short final PCM seals the stream; no ordinary tiny/odd/extra or duplicate blocks are accepted',async t=>{
  const h=fixture(t),requestId=uuid();await h.run('audio-asr-start',{requestId,serviceId:'fixture'});
  assert.equal((await h.chunk(requestId,0,Buffer.alloc(2))).ok,false);assert.equal((await h.chunk(requestId,0,Buffer.alloc(3),{last:true})).ok,false);
  assert.equal((await h.chunk(requestId,0,Buffer.alloc(2),{last:true})).ok,true);assert.equal((await h.chunk(requestId,1,Buffer.alloc(3200))).ok,false);assert.equal((await h.chunk(requestId,0,Buffer.alloc(2),{last:true})).ok,false);
  await assert.rejects(h.run('audio-asr-finish',{requestId,lastSeq:1}));assert.equal((await h.run('audio-asr-finish',{requestId,lastSeq:0})).text,'完成');
});
test('GZIP CRC/length/bomb failures cancel the own stream and never push partial PCM',async t=>{
  for(const kind of ['crc','truncated','bomb','length']){const h=fixture(t),requestId=uuid(),raw=Buffer.alloc(3200);await h.run('audio-asr-start',{requestId,serviceId:'fixture'});let compressed=zlib.gzipSync(kind==='bomb'?Buffer.alloc(128*1024):raw);
    if(kind==='crc')compressed[compressed.length-8]^=1;if(kind==='truncated')compressed=compressed.subarray(0,compressed.length-3);
    const ack=await h.api.dispatchBinary(h.header(requestId,0,raw,{...(kind==='length'?{rawBytes:3202}:{})}),compressed);assert.equal(ack.ok,false,kind);assert.equal(h.calls.filter(x=>x[0]==='push').length,0);await tick();assert.ok(h.calls.some(x=>x[0]==='close'));
  }
});
test('one outstanding chunk cannot be bypassed by finish or a concurrent decompression',async t=>{
  const gate=deferred(),h=fixture(t,{online:{pushRecognition:()=>gate.promise}}),requestId=uuid(),raw=Buffer.alloc(3200);await h.run('audio-asr-start',{requestId,serviceId:'fixture'});const first=h.chunk(requestId,0,raw);await tick();
  assert.equal((await h.chunk(requestId,0,raw)).ok,false);await assert.rejects(h.run('audio-asr-finish',{requestId,lastSeq:0}));gate.resolve({requestId,seq:0,accepted:true});assert.equal((await first).ok,true);
});
test('audio request IDs cannot be reused after finish/cancel, across ASR/TTS, or with a new control request',async t=>{
  const h=fixture(t),requestId=uuid();await h.run('audio-asr-start',{requestId,serviceId:'fixture'});await h.run('audio-cancel',{requestId});
  await assert.rejects(h.run('audio-asr-start',{requestId,serviceId:'fixture'}));await assert.rejects(h.run('audio-tts-start',{requestId,serviceId:'fixture',text:'重发',rate:1,volume:1}));assert.equal(h.calls.filter(x=>x[0].endsWith('start')).length,1);
});
test('global two jobs, owner single job and shared configuration gate apply before paid starts',async t=>{
  let allowed=true;const h=fixture(t,{options:{assertStartAllowed:()=>{if(!allowed)throw Error('saving');}}});await h.run('audio-asr-start',{requestId:uuid(),serviceId:'fixture'});
  await assert.rejects(h.run('audio-asr-start',{requestId:uuid(),serviceId:'fixture'}));await h.run('audio-asr-start',{requestId:uuid(),serviceId:'fixture'},'phone:two');
  await assert.rejects(h.run('audio-asr-start',{requestId:uuid(),serviceId:'fixture'},'phone:three'));await h.api.cancelAll();allowed=false;
  await assert.rejects(h.run('audio-asr-start',{requestId:uuid(),serviceId:'fixture'}));assert.equal(h.calls.filter(x=>x[0]==='asr-start').length,2);
});
test('TTS uses owner-only preferences and sends binary before metadata without ever serializing bytes',async t=>{
  const h=fixture(t),requestId=uuid(),mp3=Uint8Array.from([73,68,51,1]);h.online.readSynthesis=async(_o,input)=>input.seq===0?{done:false,bytes:mp3,mime:'audio/mpeg'}:{done:true,engine:'qwen',voice:'system',spokenText:'测试',usage:{characters:2,secret:'private'}};
  await h.run('audio-tts-start',{requestId,serviceId:'fixture',text:'测试',rate:1.5,volume:.4,voice:'system'});assert.equal(h.api.getPreferences(h.owner).rate,1.5);assert.equal(h.api.getPreferences(h.owner).volume,.4);assert.equal(h.api.getPreferences('phone:two').rate,1);
  const result=await h.run('audio-tts-read',{requestId,seq:0});assert.equal(h.binary.length,1);assert.equal(result.binary,true);assert.equal(result.done,false);assert.equal(result.bytes,undefined);assert.equal(h.binary[0].header.to,h.identity.from);assert.equal(h.binary[0].header.sessionToken,undefined);assert.deepEqual(h.binary[0].bytes,Buffer.from([73,68,51,1]));
  const final=await h.run('audio-tts-read',{requestId,seq:1});assert.equal(final.done,true);assert.deepEqual(final.usage,{characters:2});
});
test('Mac fallback WAV stays owned through gzip delivery and only then reports final completion',async t=>{
  const wav=Buffer.alloc(70000,3),h=fixture(t,{online:{readSynthesis:async()=>({done:true,fallback:true,audio:{bytes:wav,mime:'audio/wav'},engine:'mac',voice:'Tingting',spokenText:'备用'})}}),requestId=uuid();
  await h.run('audio-tts-start',{requestId,serviceId:'fixture',text:'备用',rate:1,volume:1});let received=[];
  for(let seq=0;seq<3;seq++){const out=await h.run('audio-tts-read',{requestId,seq});assert.equal(out.done,false);assert.equal(out.compression,'gzip');const packet=h.binary.at(-1);assert.ok(packet.bytes.length<=65536);received.push(zlib.gunzipSync(packet.bytes));await assert.rejects(h.run('audio-asr-start',{requestId:uuid(),serviceId:'fixture'}));}
  assert.deepEqual(Buffer.concat(received),Buffer.alloc(70000,3));const last=await h.run('audio-tts-read',{requestId,seq:3});assert.equal(last.done,true);assert.equal(last.fallback,true);assert.equal(last.audio,undefined);assert.ok(wav.every(x=>x===0));
  await h.run('audio-asr-start',{requestId:uuid(),serviceId:'fixture'});
});
test('canceling buffered fallback clears remaining bytes and a late cancel cannot terminate a new job',async t=>{
  const wav=Buffer.alloc(70000,4),h=fixture(t,{online:{readSynthesis:async()=>({done:true,audio:{bytes:wav,mime:'audio/wav'},fallback:true})}}),requestId=uuid();
  await h.run('audio-tts-start',{requestId,serviceId:'fixture',text:'备用',rate:1,volume:1});await h.run('audio-tts-read',{requestId,seq:0});await h.run('audio-cancel',{requestId});assert.ok(wav.every(x=>x===0));const next=uuid();await h.run('audio-asr-start',{requestId:next,serviceId:'fixture'});
  assert.equal((await h.run('audio-cancel',{requestId})).cancelled,false);assert.equal((await h.chunk(next,0,Buffer.alloc(3200))).ok,true);
});
test('disconnect while decompression is pending drops late bytes and awaits cleanup',async t=>{
  const gate=deferred(),h=fixture(t,{options:{gunzip:()=>gate.promise}}),requestId=uuid();await h.run('audio-asr-start',{requestId,serviceId:'fixture'});const pending=h.chunk(requestId,0,Buffer.alloc(3200));await tick();h.owners.delete(h.owner);let closed=false;
  const cleanup=h.api.closeOwner(h.owner).then(()=>closed=true);await tick();assert.equal(closed,false);const data=Buffer.alloc(3200,7);gate.resolve(data);await cleanup;await pending;assert.equal(h.calls.some(x=>x[0]==='push'),false);assert.ok(data.every(x=>x===0));assert.equal(h.sent.length,0);
});
test('slow chunks time out, idle jobs expire, and original task absolute duration is not extended by progress',async t=>{
  const gate=deferred(),h=fixture(t,{online:{pushRecognition:()=>gate.promise,closeOwner:async()=>gate.resolve({accepted:true})}}),requestId=uuid();await h.run('audio-asr-start',{requestId,serviceId:'fixture'});const pending=h.chunk(requestId,0,Buffer.alloc(3200));await tick();await h.advance(15000);assert.equal((await pending).ok,false);
  const h2=fixture(t);await h2.run('audio-asr-start',{requestId:uuid(),serviceId:'fixture'});await h2.advance(30000);assert.ok(h2.calls.some(x=>x[0]==='close'));
});
test('ASR text routes only the active request and never emits private exception contents',async t=>{
  const h=fixture(t),requestId=uuid();await h.run('audio-asr-start',{requestId,serviceId:'fixture'});h.api.publish(h.owner,{requestId,text:'fixture-private-key',final:false});assert.equal(h.sent[0].t,'voice_audio_text');assert.doesNotMatch(JSON.stringify(h.sent),/fixture-private-key|sessionToken|source/);
  await h.run('audio-cancel',{requestId});const count=h.sent.length;h.api.publish(h.owner,{requestId,text:'迟到',final:true});assert.equal(h.sent.length,count);
});
test('ASR finishing replaces recording deadlines with a separate 120 second completion window',async t=>{
  const gate=deferred(),h=fixture(t,{online:{finishRecognition:()=>gate.promise,closeOwner:async()=>gate.resolve({text:'取消'})}}),requestId=uuid();await h.run('audio-asr-start',{requestId,serviceId:'fixture'});
  for(let seq=0;seq<10;seq++){await h.advance(29000);assert.equal((await h.chunk(requestId,seq,Buffer.alloc(3200))).ok,true);}
  const result=h.run('audio-asr-finish',{requestId,lastSeq:9});result.catch(()=>{});await tick();await h.advance(60000);
  gate.resolve({text:'完成长录音'});assert.equal((await result).text,'完成长录音');
});
test('ASR completion expires at 120 seconds while active recording still expires at 300 seconds',async t=>{
  const gate=deferred(),h=fixture(t,{online:{finishRecognition:()=>gate.promise,closeOwner:async()=>gate.resolve({text:'迟到'})}}),requestId=uuid();await h.run('audio-asr-start',{requestId,serviceId:'fixture'});await h.chunk(requestId,0,Buffer.alloc(3200));
  let settled=false;const pending=h.run('audio-asr-finish',{requestId,lastSeq:0});pending.finally(()=>{settled=true;}).catch(()=>{});await tick();await h.advance(119999);assert.equal(settled,false);await h.advance(1);await assert.rejects(pending,{code:'VOICE_AUDIO_TIMEOUT'});
  const h2=fixture(t),id=uuid();await h2.run('audio-asr-start',{requestId:id,serviceId:'fixture'});for(let seq=0;seq<10;seq++){await h2.advance(29000);assert.equal((await h2.chunk(id,seq,Buffer.alloc(3200))).ok,true);}await h2.advance(10000);assert.equal((await h2.chunk(id,10,Buffer.alloc(3200))).ok,false);assert.ok(h2.calls.some(x=>x[0]==='close'));
});
test('real phone authorization and online core carry PCM/text and MP3 once across the adapter',async t=>{
  const {createRemoteVoice}=require('../src/voice/remote'),{createOnlineAudio}=require('../src/voice/online-audio'),{createRemoteAudio}=require('../src/voice/remote-audio');
  const sent=[],frames=[],pcm=[],states=new Map(),epoch=uuid(),services=[{id:'fixture',vendor:'qwen',enabled:true,region:'cn-beijing',auth:{mode:'api-key',apiKey:'synthetic-remote-secret'},clonedVoices:[]}];let remote,adapter,recognitions=0,syntheses=0,partial;
  const controller={start:owner=>{const value={id:uuid(),cwd:'/safe',modelKey:'ext:fixture/chat',phase:'idle',permissionMode:'default',updatedAt:1,selectedPaths:[],messages:[],plan:null};states.set(owner,value);return value;},end:owner=>states.delete(owner),getState:owner=>states.get(owner)};
  const online=createOnlineAudio({getServices:()=>services,getPreferences:owner=>adapter.getPreferences(owner),providers:{qwen:{listVoices:async()=>[{id:'system',name:'测试',locale:'zh-CN',gender:'unknown'}],
    openRecognition:async({onText})=>{recognitions++;partial=onText;return {pushAudio:async bytes=>pcm.push(Buffer.from(bytes)),finish:async()=>({text:'完整识别'}),cancel:async()=>{}};},
    synthesize:async({rate,onAudio})=>{syntheses++;assert.equal(rate,1.25);await onAudio(Uint8Array.from([73,68,51,5]));return {usage:{characters:2}};}}},getSecrets:()=>['synthetic-remote-secret'],onText:(owner,event)=>adapter.publish(owner,event)});
  remote=createRemoteVoice({controller,getContext:()=>({agentEpoch:epoch}),authorizeWorkspace:cwd=>cwd==='/safe',send:message=>sent.push(message),audio:{parseInput:(...args)=>adapter.parseInput(...args),run:(...args)=>adapter.run(...args),onClose:owner=>adapter.closeOwner(owner),publicError:error=>adapter.publicError(error)}});
  adapter=createRemoteAudio({online,getServices:()=>services,getSecrets:()=>['synthetic-remote-secret'],authorize:header=>remote.authorize(header),getRoute:(...args)=>remote.route(...args),send:message=>sent.push(message),sendBinary:(header,bytes)=>(frames.push({header,bytes:Buffer.from(bytes)}),true),assertStartAllowed(){}});
  t.after(async()=>{await remote.dispose();await adapter.dispose();await online.dispose();});const identity={voiceId:uuid(),sessionToken:'a'.repeat(64),source:'b'.repeat(64),from:'phone-route',agentEpoch:epoch};const control=(action,input,reqId=uuid())=>remote.dispatch({t:'voice',...identity,reqId,action,input});
  assert.equal((await control('start',{cwd:'/safe'})).ok,true);const requestId=uuid(),start=uuid();assert.equal((await control('audio-asr-start',{requestId,serviceId:'fixture'},start)).ok,true);assert.equal((await control('audio-asr-start',{requestId,serviceId:'fixture'},start)).ok,true);assert.equal(recognitions,1);
  const raw=Buffer.alloc(6400,7),header={t:'voice_audio',version:1,kind:'asr',...identity,reqId:uuid(),requestId,seq:0,rawBytes:raw.length,compression:'gzip',codec:'pcm_s16le',sampleRate:16000,channels:1,last:false};
  assert.equal((await adapter.dispatchBinary({...header,source:'c'.repeat(64)},zlib.gzipSync(raw))).ok,false);assert.equal(pcm.length,0);assert.equal((await adapter.dispatchBinary(header,zlib.gzipSync(raw))).ok,true);assert.deepEqual(pcm[0],raw);partial({text:'即时识别',final:false});assert.equal(sent.at(-1).t,'voice_audio_text');
  assert.equal((await control('audio-asr-finish',{requestId,lastSeq:0})).result.text,'完整识别');assert.equal((await control('audio-asr-start',{requestId,serviceId:'fixture'})).code,'VOICE_AUDIO_REUSED');
  const ttsId=uuid();assert.equal((await control('audio-tts-start',{requestId:ttsId,serviceId:'fixture',text:'测试',rate:1.25,volume:.5})).ok,true);const readId=uuid(),read=await control('audio-tts-read',{requestId:ttsId,seq:0},readId);assert.equal(read.result.binary,true);assert.equal(frames[0].header.reqId,readId);assert.deepEqual(frames[0].bytes,Buffer.from([73,68,51,5]));assert.equal((await control('audio-tts-read',{requestId:ttsId,seq:1})).result.done,true);assert.equal(syntheses,1);
  assert.doesNotMatch(JSON.stringify([...sent,...frames.map(x=>x.header)]),/synthetic-remote-secret|sessionToken|source|auth/);
  const active=uuid();assert.equal((await control('audio-asr-start',{requestId:active,serviceId:'fixture'})).ok,true);await remote.disconnect(identity);assert.equal((await control('audio-asr-finish',{requestId:active,lastSeq:0})).ok,false);
});
test('used audio IDs stay bounded until the voice closes, without evicting prior IDs',async t=>{
  const h=fixture(t),first=uuid();for(let n=0;n<256;n++){const requestId=n?uuid():first;await h.run('audio-asr-start',{requestId,serviceId:'fixture'});await h.run('audio-cancel',{requestId});}
  await assert.rejects(h.run('audio-asr-start',{requestId:uuid(),serviceId:'fixture'}),{code:'VOICE_AUDIO_LIMIT'});await assert.rejects(h.run('audio-asr-start',{requestId:first,serviceId:'fixture'}),{code:'VOICE_AUDIO_REUSED'});assert.equal(h.calls.filter(x=>x[0]==='asr-start').length,256);
});
test('failed binary delivery cancels and clears bytes instead of acknowledging a nonexistent TTS packet',async t=>{
  const mp3=Buffer.from([73,68,51]),h=fixture(t,{online:{readSynthesis:async()=>({done:false,bytes:mp3,mime:'audio/mpeg'})},options:{sendBinary:()=>false}}),requestId=uuid();await h.run('audio-tts-start',{requestId,serviceId:'fixture',text:'断线',rate:1,volume:1});
  await assert.rejects(h.run('audio-tts-read',{requestId,seq:0}),{code:'VOICE_ONLINE_FAILED'});await tick();assert.ok(mp3.every(x=>x===0));assert.ok(h.calls.some(x=>x[0]==='close'));
});
test('real browser audio client, voice client, codec, authorized adapter and core interoperate offline',async t=>{
  const {createRemoteVoiceClient}=require('../remote/web/voice-client'),{create:createPhoneAudio}=require('../remote/web/voice-audio-client'),codec=require('../remote/web/transport');
  const {createRemoteVoice}=require('../src/voice/remote'),{createOnlineAudio}=require('../src/voice/online-audio'),{createRemoteAudio}=require('../src/voice/remote-audio');
  const source='c'.repeat(64),from='phone-loopback',agentEpoch=uuid(),states=new Map(),pcm=[],plays=[],wireFrames=[],partial=[],notices=[],services=[{id:'fixture',vendor:'qwen',enabled:true,region:'cn-beijing',auth:{mode:'api-key',apiKey:'synthetic-in-memory-secret'},clonedVoices:[]}];
  let desktopEngine='edge';const localCalls=[];
  let client,remote,adapter,asrText,synthMode='online',asrCalls=0,ttsCalls=0,whisperCalls=0;
  const controller={start:owner=>{const s={id:uuid(),cwd:'/safe',modelKey:'ext:fixture/chat',phase:'idle',permissionMode:'default',updatedAt:1,selectedPaths:[],messages:[],plan:null};states.set(owner,s);return s;},getState:owner=>states.get(owner),end:owner=>states.delete(owner)};
  const core=createOnlineAudio({getServices:()=>services,getPreferences:owner=>adapter.getPreferences(owner),getSecrets:()=>['synthetic-in-memory-secret'],onText:(owner,value)=>adapter.publish(owner,value),providers:{qwen:{
    listVoices:async()=>[{id:'system',name:'测试音色',locale:'zh-CN',gender:'unknown'}],openRecognition:async options=>{asrCalls++;asrText=options.onText;return {pushAudio:async bytes=>{pcm.push(Buffer.from(bytes));asrText({text:'测试录音',final:false});},finish:async()=>{throw Error('synthetic upstream unavailable');},cancel:async()=>{}};},
    synthesize:async({onAudio})=>{ttsCalls++;if(synthMode==='fallback')throw Error('synthetic upstream unavailable');await onAudio(Uint8Array.from([73,68,51,1]));await onAudio(Uint8Array.from([2,3]));return {usage:{characters:2}};}}},
    whisper:{transcribe:async({audio})=>{whisperCalls++;assert.deepEqual(audio.subarray(44),Buffer.alloc(7000,9));return '完整离线补转';}},localAudio:{synthesize:async input=>{localCalls.push(input);return input.engine==='edge'?{bytes:Buffer.alloc(70000,8),mime:'audio/mpeg',engine:'edge',voice:input.voice}:{bytes:Buffer.alloc(70000,6),mime:'audio/wav',engine:'mac',voice:input.voice};}}});
  const down=message=>{client.receive(JSON.parse(JSON.stringify(message)));return true;};
  remote=createRemoteVoice({controller,getContext:()=>({agentEpoch}),authorizeWorkspace:cwd=>cwd==='/safe',send:down,audio:{parseInput:(...a)=>adapter.parseInput(...a),run:(...a)=>adapter.run(...a),onClose:owner=>adapter.closeOwner(owner),publicError:e=>adapter.publicError(e)}});
  adapter=createRemoteAudio({online:core,getDesktopPreferences:()=>({engine:desktopEngine,voice:'current-desktop-voice',fallbackVoice:'fallback',ttsServiceId:'fixture'}),getServices:()=>services,getSecrets:()=>['synthetic-in-memory-secret'],authorize:header=>remote.authorize(header),getRoute:(...a)=>remote.route(...a),send:down,
    sendBinary:(header,bytes)=>{const frame=codec.encodeFrame(header,bytes);wireFrames.push(codec.decodeFrame(frame).header);return client.receiveBinary(codec.decodeFrame(frame));},assertStartAllowed(){}});
  client=createRemoteVoiceClient({getContext:()=>({agentEpoch,authContext:'d'.repeat(64)}),canSend:()=>true,canSendAudio:()=>true,canDesktopTts:()=>true,uuid,randomToken:()=> 'e'.repeat(64),
    send:message=>{void remote.dispatch({...JSON.parse(JSON.stringify(message)),source,from});return true;},sendBinary:(header,bytes)=>{const frame=codec.decodeFrame(codec.encodeFrame(header,bytes));wireFrames.push(frame.header);void adapter.dispatchBinary({...frame.header,source,from},frame.payload);return true;}});
  const phone=createPhoneAudio({client,onNotice:value=>notices.push(value),media:{supportsStream:()=>false,openStream:()=>{throw Error('fixture uses buffered playback');},play:async options=>{plays.push({mime:options.mime,bytes:Buffer.from(options.bytes)});options.onStart?.();},cancelMicrophone(){},stopPlayback(){}}});
  t.after(async()=>{await phone.dispose();client.dispose();await remote.dispose();await adapter.dispose();await core.dispose();});await client.start({cwd:'/safe'});const available=await client.request('audio-services');assert.equal(available.items[0].id,'fixture');
  const recording=await phone.startRecognition({serviceId:'fixture',onPartial:value=>partial.push(value)});recording.onChunk(new Uint8Array(7000).fill(9));const result=await phone.finishRecognition({rms:.2,durationMs:218.75});assert.equal(result.text,'完整离线补转');assert.equal(result.fallback,true);assert.equal(asrCalls,1);assert.equal(whisperCalls,1);assert.deepEqual(Buffer.concat(pcm),Buffer.alloc(7000,9));assert.ok(partial.length);
  let started=0;await phone.speakSentence({serviceId:'fixture',text:'测试',rate:1.25,volume:.6,onStart:()=>started++});assert.deepEqual(plays[0].bytes,Buffer.from([73,68,51,1,2,3]));assert.equal(plays[0].mime,'audio/mpeg');assert.equal(started,1);
  synthMode='fallback';const fallback=await phone.speakSentence({serviceId:'fixture',text:'备用',rate:1,volume:.6});assert.equal(fallback.fallback,true);assert.equal(plays[1].mime,'audio/wav');assert.deepEqual(plays[1].bytes,Buffer.alloc(70000,6));assert.equal(ttsCalls,2);
  assert.deepEqual(wireFrames.filter(h=>h.kind==='asr').map(h=>[h.seq,h.rawBytes,h.last]),[[0,6400,false],[1,600,true]]);assert.deepEqual(wireFrames.filter(h=>h.mime==='audio/wav').map(h=>h.rawBytes),[32768,32768,4464]);assert.doesNotMatch(JSON.stringify(wireFrames),/synthetic-in-memory-secret/);
  for(const engine of ['edge','mac']){desktopEngine=engine;const result=await phone.speakSentence({engine:'desktop',text:'当前电脑声音',rate:1,volume:.6});assert.equal(result.engine,engine);assert.equal(plays.at(-1).mime,engine==='edge'?'audio/mpeg':'audio/wav');assert.equal(plays.at(-1).bytes.length,70000);assert.equal(localCalls.at(-1).voice,'current-desktop-voice');}
  await client.end();
});
test('13B phone sees only supported public capabilities and local Whisper without secrets',async t=>{
  const h=fixture(t,{options:{localAsrAvailable:()=>true}});h.services.push({id:'tencent-fixture',vendor:'tencent',enabled:true,auth:{mode:'tencent-secret',secretId:'SYNTHETIC-ID',secretKey:'SYNTHETIC-SECRET'},asrModel:'16k_zh',ttsModel:'',ttsVoice:''},{id:'minimax-fixture',vendor:'minimax',enabled:true,auth:{mode:'api-key',apiKey:'SYNTHETIC-KEY'},region:'cn',asrModel:'',ttsModel:'speech-2.8-hd',ttsVoice:'fixture'});
  const result=await h.run('audio-services'),whisper=result.items.find(v=>v.id==='phone-whisper-local'),tencent=result.items.find(v=>v.id==='tencent-fixture'),minimax=result.items.find(v=>v.id==='minimax-fixture');
  assert.equal(whisper.canAsr,true);assert.equal(whisper.canTts,false);assert.equal(tencent.canTts,false);assert.equal(minimax.canAsr,false);assert.doesNotMatch(JSON.stringify(result),/SYNTHETIC|secretId|secretKey|auth|baseUrl/);
  await assert.rejects(h.run('audio-asr-start',{requestId:uuid(),serviceId:'minimax-fixture'}),{code:'VOICE_SERVICE_UNAVAILABLE'});
  await assert.rejects(h.run('audio-voices',{serviceId:'tencent-fixture'}),{code:'VOICE_SERVICE_UNAVAILABLE'});
});
test('13B service identifiers containing a configured secret are not exposed to the phone',async t=>{
  const h=fixture(t);h.services.push({...h.services[0],id:'fixture-private-key'});const result=await h.run('audio-services');assert.equal(result.items.some(v=>v.id==='fixture-private-key'),false);
});
test('13B chosen local Whisper is not reported as a failed online fallback across consecutive turns',async t=>{
  const h=fixture(t,{options:{localAsrAvailable:()=>true},online:{startRecognition:async(_o,input)=>({requestId:input.requestId,phase:'listening',fallback:true}),pushRecognition:async(_o,input)=>({requestId:input.requestId,seq:input.seq,accepted:true,fallback:true}),finishRecognition:async(_o,input)=>({requestId:input.requestId,text:'识别成功',fallback:true})}});
  for(let i=0;i<2;i++){const id=uuid(),start=await h.run('audio-asr-start',{requestId:id,serviceId:'phone-whisper-local'});assert.equal(start.fallback,false);
    const pushed=await h.chunk(id,0,Buffer.alloc(3200));assert.equal(pushed.result.fallback,undefined);const end=await h.run('audio-asr-finish',{requestId:id,lastSeq:0});assert.equal(end.text,'识别成功');assert.equal(end.fallback,false);}
});
