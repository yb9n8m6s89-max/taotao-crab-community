'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {createOnlineAudio}=require('../src/voice/online-audio'),{createAudioLease}=require('../src/voice/audio-lease');
const id=()=>crypto.randomUUID(),deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
test('desktop Edge synthesis returns bounded MP3 packets without playing on the computer',async t=>{
  let input;const bytes=new Uint8Array(70000).fill(7),h=setup({options:{getPreferences:()=>({engine:'edge',voice:'zh-CN-XiaoxiaoNeural',fallbackVoice:'Tingting',rate:1.2,volume:.4}),getServices:()=>{throw Error('no online config');},localAudio:{synthesize:async value=>(input=value,{bytes,mime:'audio/mpeg',engine:'edge',voice:value.voice})}}}),requestId=id();t.after(()=>h.audio.dispose());
  await h.audio.startSynthesis('phone:one',{requestId,engine:'desktop',text:'当前电脑声音。'});
  assert.equal(input.engine,'edge');assert.equal(input.voice,'zh-CN-XiaoxiaoNeural');assert.equal(input.volume,1);
  const one=await h.audio.readSynthesis('phone:one',{requestId,seq:0});assert.equal(one.mime,'audio/mpeg');assert.equal(one.bytes.length,65536);one.bytes.fill(0);
  const two=await h.audio.readSynthesis('phone:one',{requestId,seq:1});assert.equal(two.bytes.length,4464);two.bytes.fill(0);
  const done=await h.audio.readSynthesis('phone:one',{requestId,seq:2});assert.equal(done.engine,'edge');assert.equal(done.done,true);assert.ok(bytes.every(x=>x===0));assert.equal(h.leases.size,0);
});
test('cancelling a desktop Edge packet wipes the original and pending bytes before the owner closes',async t=>{
  const bytes=new Uint8Array(70000).fill(9),h=setup({options:{getPreferences:()=>({engine:'edge',rate:1,volume:1}),localAudio:{synthesize:async()=>({bytes,mime:'audio/mpeg',engine:'edge'})}}}),requestId=id();t.after(()=>h.audio.dispose());
  await h.audio.startSynthesis('phone:one',{requestId,engine:'desktop',text:'取消 Edge 音频'});await new Promise(r=>setImmediate(r));
  await h.audio.closeOwner('phone:one');assert.ok(bytes.every(x=>x===0));assert.equal(h.leases.size,0);await assert.rejects(h.audio.readSynthesis('phone:one',{requestId,seq:0}),{code:'VOICE_REQUEST_INVALID'});
});
function speechClock(){let now=0,serial=0;const timers=new Map();return {timers,setTimer:(fn,ms)=>{const id=++serial;timers.set(id,{fn,at:now+ms,ms});return id;},clearTimer:id=>timers.delete(id),advance:async ms=>{now+=ms;for(const[id,task]of [...timers])if(task.at<=now){timers.delete(id);task.fn();}await new Promise(r=>setImmediate(r));}};}
test('explicit Mac speech needs no online configuration or voice lookup and returns one owned WAV',async t=>{
  let localInput;const bytes=Uint8Array.from([82,73,70,70]),h=setup({provider:{listVoices:()=>{throw Error('must not list online voices');}},options:{getServices:()=>{throw Error('must not read services');},localAudio:{synthesize:async input=>(localInput=input,{bytes,mime:'audio/wav',voice:'Tingting'})}}}),requestId=id();t.after(()=>h.audio.dispose());
  const start=await h.audio.startSynthesis('phone:one',{requestId,engine:'mac',text:'朗读 fixture-private-value。'});assert.equal(start.mime,'audio/wav');
  const result=await h.audio.readSynthesis('phone:one',{requestId,seq:0});assert.equal(result.done,true);assert.equal(result.engine,'mac');assert.equal(result.fallback,undefined);assert.deepEqual([...result.audio.bytes],[82,73,70,70]);assert.ok(bytes.every(x=>x===0));assert.equal(localInput.engine,'mac');assert.equal(localInput.signal.aborted,false);assert.doesNotMatch(localInput.text,/fixture-private-value/);assert.equal(h.leases.size,0);
});
test('direct Mac rejects online selectors and invalid fastResponse before claiming audio',async t=>{
  const h=setup();t.after(()=>h.audio.dispose());for(const extra of [{engine:'mac',serviceId:'qwen-fixture'},{engine:'mac',voice:'fixture-voice'},{engine:'online'},{fastResponse:'true'}])await assert.rejects(h.audio.startSynthesis('phone:one',{requestId:id(),text:'测试。',...extra}),{code:'VOICE_REQUEST_INVALID'});assert.equal(h.leases.size,0);assert.deepEqual(h.calls,[]);
});
test('fast speech cancels only the upstream at 2000ms then returns Mac without accepting late bytes',async t=>{
  const clock=speechClock(),gate=deferred();let upstream,localSignal;const late=Uint8Array.from([73,68,51]),h=setup({provider:{synthesize:input=>(upstream=input,gate.promise)},options:{...clock,localAudio:{synthesize:async({signal})=>(localSignal=signal,{bytes:Uint8Array.from([82,73,70,70]),mime:'audio/wav'})}}}),requestId=id();t.after(async()=>{gate.resolve({bytes:late});await h.audio.dispose();});
  await h.audio.startSynthesis('phone:one',{requestId,text:'速度优先。',fastResponse:true});await new Promise(r=>setImmediate(r));assert.ok([...clock.timers.values()].some(x=>x.ms===2000));await clock.advance(1999);assert.equal(upstream.signal.aborted,false);assert.equal(localSignal,undefined);await clock.advance(1);assert.equal(upstream.signal.aborted,true);assert.equal(localSignal.aborted,false);
  const result=await h.audio.readSynthesis('phone:one',{requestId,seq:0});assert.equal(result.fallback,true);assert.equal(result.audio.mime,'audio/wav');await assert.rejects(upstream.onAudio(Uint8Array.from([73,68,51])),{code:'VOICE_AUDIO_CANCELLED'});gate.resolve({bytes:late});await new Promise(r=>setImmediate(r));assert.ok(late.every(x=>x===0));assert.equal(clock.timers.size,0);assert.equal(h.leases.size,0);
});
test('first online bytes revoke the fast deadline even before reader backpressure clears',async t=>{
  const clock=speechClock(),gate=deferred();let upstream;const h=setup({provider:{synthesize:async input=>{upstream=input;await gate.promise;await input.onAudio(Uint8Array.from([73,68,51]));return {}; }},options:clock}),requestId=id();t.after(async()=>{gate.resolve();await h.audio.dispose();});
  await h.audio.startSynthesis('phone:one',{requestId,text:'先收到声音。',fastResponse:true});await clock.advance(1999);gate.resolve();await new Promise(r=>setImmediate(r));await clock.advance(5000);assert.equal(upstream.signal.aborted,false);assert.ok(!clock.timers.values().some(x=>x.ms===2000));assert.equal((await h.audio.readSynthesis('phone:one',{requestId,seq:0})).mime,'audio/mpeg');assert.equal((await h.audio.readSynthesis('phone:one',{requestId,seq:1})).engine,'qwen');assert.ok(!h.calls.includes('mac'));
});
test('default online speech has no fast deadline and cancellation never starts Mac',async t=>{
  for(const fastResponse of [false,true]){const clock=speechClock(),gate=deferred();let upstream;const h=setup({provider:{synthesize:input=>{upstream=input;input.signal.addEventListener('abort',()=>gate.reject(Error('cancelled')),{once:true});return gate.promise;}},options:clock}),requestId=id();t.after(async()=>{gate.resolve({});await h.audio.dispose();});await h.audio.startSynthesis('phone:one',{requestId,text:'取消。',fastResponse});await new Promise(r=>setImmediate(r));assert.equal([...clock.timers.values()].some(x=>x.ms===2000),fastResponse);await h.audio.cancel('phone:one',{requestId});await clock.advance(3000);assert.equal(upstream.signal.aborted,true);assert.ok(!h.calls.includes('mac'));assert.equal(clock.timers.size,0);assert.equal(h.leases.size,0);}
});
test('oversized first online audio is a terminal limit error and cannot retry with Mac',async t=>{
  const h=setup({provider:{synthesize:async({onAudio})=>{await onAudio(new Uint8Array(8*1024*1024+1));return {};}}}),requestId=id();t.after(()=>h.audio.dispose());await h.audio.startSynthesis('phone:one',{requestId,text:'安全上限。',fastResponse:true});const result=await h.audio.readSynthesis('phone:one',{requestId,seq:0});assert.equal(result.code,'VOICE_AUDIO_LIMIT');assert.equal(result.audio,undefined);assert.ok(!h.calls.includes('mac'));
});
test('provider output limit errors cannot silently retry through the local engine',async t=>{
  const h=setup({provider:{synthesize:async()=>{throw Object.assign(Error('private provider limit'),{code:'VOICE_LIMIT'});}}}),requestId=id();t.after(()=>h.audio.dispose());await h.audio.startSynthesis('phone:one',{requestId,text:'安全上限。',fastResponse:true});const result=await h.audio.readSynthesis('phone:one',{requestId,seq:0});assert.equal(result.code,'VOICE_AUDIO_LIMIT');assert.ok(!h.calls.includes('mac'));
});
test('first-byte timeout also revokes late voice preparation before a paid request starts',async t=>{
  const clock=speechClock(),catalog=deferred(),h=setup({provider:{listVoices:()=>catalog.promise},options:clock}),requestId=id();t.after(async()=>{catalog.resolve([{id:'fixture-voice'}]);await h.audio.dispose();});await h.audio.startSynthesis('phone:one',{requestId,text:'准备超时。',fastResponse:true});await clock.advance(2000);
  assert.equal((await h.audio.readSynthesis('phone:one',{requestId,seq:0})).fallback,true);catalog.resolve([{id:'fixture-voice'}]);await new Promise(r=>setImmediate(r));assert.deepEqual(h.calls,['mac']);
});
test('fast speech with a delivered MP3 prefix never restarts the sentence after an upstream failure',async t=>{
  const clock=speechClock(),gate=deferred();let signal;const h=setup({provider:{synthesize:async input=>{signal=input.signal;await input.onAudio(Uint8Array.from([73,68,51]));await gate.promise;throw Error('private failure');}},options:clock}),requestId=id();t.after(async()=>{gate.resolve();await h.audio.dispose();});await h.audio.startSynthesis('phone:one',{requestId,text:'已经播放。',fastResponse:true});assert.equal((await h.audio.readSynthesis('phone:one',{requestId,seq:0})).mime,'audio/mpeg');await clock.advance(2500);assert.equal(signal.aborted,false);gate.resolve();const terminal=await h.audio.readSynthesis('phone:one',{requestId,seq:1});assert.equal(terminal.code,'VOICE_PARTIAL_PLAYBACK');assert.equal(terminal.audio,undefined);assert.ok(!h.calls.includes('mac'));
});
test('canceling direct Mac waits for late local bytes to be zeroed and never publishes them',async t=>{
  const gate=deferred(),bytes=Uint8Array.from([82,73,70,70]);let signal;const h=setup({options:{localAudio:{synthesize:input=>(signal=input.signal,gate.promise)}}}),requestId=id();t.after(async()=>{gate.resolve({bytes,mime:'audio/wav'});await h.audio.dispose();});await h.audio.startSynthesis('phone:one',{requestId,engine:'mac',text:'取消本机。'});let closed=false;const close=h.audio.cancel('phone:one',{requestId}).then(()=>closed=true);await new Promise(r=>setImmediate(r));assert.equal(signal.aborted,true);assert.equal(closed,false);gate.resolve({bytes,mime:'audio/wav'});await close;assert.ok(bytes.every(x=>x===0));assert.equal(h.leases.size,0);await assert.rejects(h.audio.readSynthesis('phone:one',{requestId,seq:0}),{code:'VOICE_REQUEST_INVALID'});
});
for(const cleanup of ['closeOwner','cancelAll','dispose'])test(`${cleanup} still awaits a timed-out upstream after the Mac terminal packet released its playback lease`,async t=>{
  const clock=speechClock(),gate=deferred(),late=Uint8Array.from([73,68,51]),h=setup({provider:{synthesize:()=>gate.promise},options:clock}),requestId=id();t.after(async()=>{gate.resolve({bytes:late});await h.audio.dispose();});
  await h.audio.startSynthesis('phone:one',{requestId,text:'先听本机。',fastResponse:true});await new Promise(r=>setImmediate(r));await clock.advance(2000);assert.equal((await h.audio.readSynthesis('phone:one',{requestId,seq:0})).fallback,true);assert.equal(h.leases.size,0);
  let settled=false;const pending=(cleanup==='closeOwner'?h.audio.closeOwner('phone:one'):h.audio[cleanup]()).then(()=>settled=true);await new Promise(r=>setImmediate(r));assert.equal(settled,false,'aborted upstream remains owned until it actually settles');gate.resolve({bytes:late});await pending;assert.ok(late.every(x=>x===0));
});
test('unsettled online drains are bounded per owner and globally without blocking direct Mac playback',async t=>{
  const clock=speechClock(),gates=[deferred(),deferred(),deferred()];let upstreamCalls=0;const h=setup({provider:{synthesize:()=>gates[upstreamCalls++].promise},options:clock});t.after(async()=>{for(const gate of gates)gate.resolve({});await h.audio.dispose();});
  for(const owner of ['phone:one','phone:two']){const requestId=id();await h.audio.startSynthesis(owner,{requestId,text:'超时。',fastResponse:true});await new Promise(r=>setImmediate(r));await clock.advance(2000);assert.equal((await h.audio.readSynthesis(owner,{requestId,seq:0})).fallback,true);}
  for(const owner of ['phone:one','phone:three'])await assert.rejects(h.audio.startSynthesis(owner,{requestId:id(),text:'不能叠加在线。',fastResponse:true}),{code:'VOICE_BUSY'});assert.equal(upstreamCalls,2);assert.equal(h.leases.size,0);
  const localId=id();await h.audio.startSynthesis('phone:one',{requestId:localId,engine:'mac',text:'仍可本机。'});assert.equal((await h.audio.readSynthesis('phone:one',{requestId:localId,seq:0})).engine,'mac');gates[0].resolve({});await new Promise(r=>setImmediate(r));
  await h.audio.startSynthesis('phone:one',{requestId:id(),text:'清理后恢复在线。'});await new Promise(r=>setImmediate(r));assert.equal(upstreamCalls,3);
});
test('canceling an old upstream drain cannot cancel a newer direct Mac task for the same owner',async t=>{
  const clock=speechClock(),remoteGate=deferred(),localGate=deferred();let localCalls=0,localSignal;const h=setup({provider:{synthesize:()=>remoteGate.promise},options:{...clock,localAudio:{synthesize:input=>{localCalls++;if(localCalls===1)return {bytes:Uint8Array.from([82,73,70,70]),mime:'audio/wav'};localSignal=input.signal;return localGate.promise;}}}}),old=id(),next=id();t.after(async()=>{remoteGate.resolve({});localGate.resolve({bytes:Uint8Array.from([82,73,70,70]),mime:'audio/wav'});await h.audio.dispose();});
  await h.audio.startSynthesis('phone:one',{requestId:old,text:'旧在线。',fastResponse:true});await new Promise(r=>setImmediate(r));await clock.advance(2000);await h.audio.readSynthesis('phone:one',{requestId:old,seq:0});await h.audio.startSynthesis('phone:one',{requestId:next,engine:'mac',text:'新本机。'});
  let settled=false;const cancel=h.audio.cancel('phone:one',{requestId:old}).then(value=>(settled=true,value));await new Promise(r=>setImmediate(r));assert.equal(settled,false);assert.equal(localSignal.aborted,false);remoteGate.resolve({});assert.equal((await cancel).cancelled,true);assert.equal(localSignal.aborted,false);localGate.resolve({bytes:Uint8Array.from([82,73,70,70]),mime:'audio/wav'});assert.equal((await h.audio.readSynthesis('phone:one',{requestId:next,seq:0})).engine,'mac');
});
test('owner-specific preferences keep mobile speech independent of muted desktop settings',async()=>{
  let requestedRate;const h=setup({options:{getPreferences:owner=>owner==='phone:one'?{rate:1.5,volume:1,muted:false,voice:'fixture-voice'}:{rate:1,volume:0,muted:true}},provider:{synthesize:async args=>{requestedRate=args.rate;await args.onAudio(Uint8Array.from([73,68,51]));return {};}}}),requestId=id();
  try{await h.audio.startSynthesis('phone:one',{requestId,serviceId:'qwen-fixture',text:'测试'});await h.audio.readSynthesis('phone:one',{requestId,seq:0});await h.audio.readSynthesis('phone:one',{requestId,seq:1});assert.equal(requestedRate,1.5);await assert.rejects(h.audio.startSynthesis('desktop:1',{requestId:id(),serviceId:'qwen-fixture',text:'测试'}),{code:'VOICE_MUTED'});}finally{await h.audio.dispose();}
});
test('desktop-only cancellation leaves independent phone audio running',async()=>{
  const h=setup(),desktop=id(),phone=id();try{await h.audio.startRecognition('desktop:1',{requestId:desktop});await h.audio.startRecognition('phone:one',{requestId:phone});await h.audio.cancelAll({ownerPrefix:'desktop:'});
    assert.equal((await h.audio.pushRecognition('phone:one',{requestId:phone,seq:0,bytes:new Uint8Array([1,0])})).accepted,true);await assert.rejects(h.audio.pushRecognition('desktop:1',{requestId:desktop,seq:0,bytes:new Uint8Array([1,0])}));}finally{await h.audio.dispose();}
});
function setup(extra={}){
  const calls=[],events=[],leases=createAudioLease(),services=[{id:'qwen-fixture',vendor:'qwen',enabled:true,auth:{mode:'api-key',apiKey:'fixture-private-value'},ttsModel:'qwen-audio-3.1-tts-flash',clonedVoices:[]}];
  let partial;
  const provider={listVoices:()=>[{id:'fixture-voice',kind:'system',name:'测试中文',locale:'zh-CN',gender:'unknown',engine:'qwen'}],
    openRecognition:async options=>{calls.push('asr');partial=options.onText;return {pushAudio:async bytes=>calls.push(['pcm',Buffer.from(bytes)]),finish:async()=>({text:'完整的识别文字',usage:{duration:1}}),cancel:async()=>calls.push('cancel-asr')};},
    synthesize:async options=>{calls.push('tts');await options.onAudio(new Uint8Array([73,68,51,1]));return {bytes:new Uint8Array([73,68,51,1]),mime:'audio/mpeg',engine:'qwen',voice:'fixture-voice',usage:{characters:4}};},...extra.provider};
  const audio=createOnlineAudio({getServices:()=>services,getPreferences:()=>({asrServiceId:'qwen-fixture',ttsServiceId:'qwen-fixture',voice:'fixture-voice',fallbackVoice:'Tingting',rate:1,volume:1,muted:false}),providers:{qwen:provider},claim:leases.claim,
    whisper:{transcribe:async({audio})=>{calls.push(['whisper',Buffer.from(audio)]);return '本机补转完整文字';}},localAudio:{synthesize:async()=>{calls.push('mac');return {bytes:new Uint8Array([82,73,70,70]),mime:'audio/wav',engine:'mac',voice:'Tingting'};}},
    getSecrets:()=>['fixture-private-value'],onText:(_owner,event)=>events.push(event),...extra.options});
  return {audio,calls,events,leases,services,provider,partial:text=>partial({text,final:false})};
}
test('ASR core gives final recognition a fresh 120 second deadline after up to 300 seconds recording',async t=>{
  let now=0,serial=0;const timers=new Map(),gate=deferred(),entered=deferred();let fallbackSignal;
  const h=setup({provider:{openRecognition:async()=>{throw Error('offline');}},options:{setTimer:(fn,ms)=>{const id=++serial;timers.set(id,{fn,at:now+ms});return id;},clearTimer:id=>timers.delete(id),whisper:{transcribe:async({signal})=>{fallbackSignal=signal;entered.resolve();return gate.promise;}}}});t.after(async()=>{gate.resolve('清理');await h.audio.dispose();});const requestId=id();
  await h.audio.startRecognition('phone:one',{requestId});assert.equal([...timers.values()][0].at,300000);now=299000;await h.audio.pushRecognition('phone:one',{requestId,seq:0,bytes:new Uint8Array(3200)});const final=h.audio.finishRecognition('phone:one',{requestId,lastSeq:0});final.catch(()=>{});await entered.promise;
  assert.deepEqual([...timers.values()].map(x=>x.at),[419000]);now+=60000;for(const x of [...timers.values()])if(x.at<=now)x.fn();assert.equal(fallbackSignal.aborted,false);gate.resolve('完整识别');assert.equal((await final).text,'完整识别');assert.equal(timers.size,0);
});
test('ASR core aborts final recognition at its separate 120 second deadline',async t=>{
  const timers=new Map(),gate=deferred();let serial=0,signal;
  const h=setup({provider:{openRecognition:async()=>{throw Error('offline');}},options:{setTimer:(fn,ms)=>{const id=++serial;timers.set(id,{fn,ms});return id;},clearTimer:id=>timers.delete(id),whisper:{transcribe:async input=>{signal=input.signal;signal.addEventListener('abort',()=>gate.reject(Error('cancelled')),{once:true});return gate.promise;}}}});t.after(async()=>{gate.resolve('清理');await h.audio.dispose();});const requestId=id();await h.audio.startRecognition('phone:one',{requestId});await h.audio.pushRecognition('phone:one',{requestId,seq:0,bytes:new Uint8Array(3200)});
  const final=h.audio.finishRecognition('phone:one',{requestId,lastSeq:0});final.catch(()=>{});await new Promise(r=>setImmediate(r));const deadline=[...timers.values()].find(x=>x.ms===120000);assert.ok(deadline);deadline.fn();await assert.rejects(final,{code:'VOICE_AUDIO_CANCELLED'});await h.audio.closeOwner('phone:one');assert.equal(signal.aborted,true);assert.equal(h.leases.size,0);
});
test('unconfigured online services never initiate a request or consume a lease',async()=>{
  const h=setup();h.services[0].enabled=false;await assert.rejects(h.audio.startRecognition('desktop:1',{requestId:id()}),{code:'VOICE_SERVICE_UNAVAILABLE'});assert.equal(h.calls.length,0);assert.equal(h.leases.size,0);
});
test('ASR is owner-bound, sequential, final-only and redacts partial and final output',async()=>{
  const h=setup(),requestId=id();await h.audio.startRecognition('desktop:1',{requestId});
  await assert.rejects(h.audio.pushRecognition('desktop:2',{requestId,seq:0,bytes:new Uint8Array([1,0])}),{code:'VOICE_REQUEST_INVALID'});
  await assert.rejects(h.audio.pushRecognition('desktop:1',{requestId,seq:2,bytes:new Uint8Array([1,0])}),{code:'VOICE_REQUEST_INVALID'});
  await h.audio.pushRecognition('desktop:1',{requestId,seq:0,bytes:new Uint8Array(3200)});h.partial('文本 fixture-private-value 尾部');assert.ok(!JSON.stringify(h.events).includes('fixture-private-value'));
  const result=await h.audio.finishRecognition('desktop:1',{requestId,lastSeq:0});assert.equal(result.text,'完整的识别文字');assert.equal(result.fallback,false);assert.equal(h.leases.size,0);assert.equal(h.calls.filter(x=>x==='asr').length,1);
});
test('failed online ASR retains the entire bounded PCM for one Whisper fallback',async()=>{
  const h=setup({provider:{openRecognition:async()=>{throw Error('fixture-private-value');}}}),requestId=id();const start=await h.audio.startRecognition('desktop:1',{requestId});assert.equal(start.fallback,true);
  await h.audio.pushRecognition('desktop:1',{requestId,seq:0,bytes:new Uint8Array(3200).fill(1)});await h.audio.pushRecognition('desktop:1',{requestId,seq:1,bytes:new Uint8Array(3200).fill(2)});
  const result=await h.audio.finishRecognition('desktop:1',{requestId,lastSeq:1});assert.equal(result.fallback,true);assert.equal(result.text,'本机补转完整文字');const wav=h.calls.find(x=>Array.isArray(x)&&x[0]==='whisper')[1];assert.equal(wav.length,6444);assert.ok(wav.subarray(44,3244).every(x=>x===1));assert.ok(wav.subarray(3244).every(x=>x===2));assert.equal(h.leases.size,0);
});
test('ASR network failure with a synchronous provider cancel still accepts PCM for local fallback',async()=>{
  let pushes=0;const h=setup({provider:{openRecognition:async()=>({pushAudio:async()=>{if(++pushes===2)throw Error('offline');},cancel(){},finish:async()=>{throw Error('must fall back');}})}}),requestId=id();
  await h.audio.startRecognition('desktop:1',{requestId});await h.audio.pushRecognition('desktop:1',{requestId,seq:0,bytes:new Uint8Array(3200).fill(1)});
  assert.equal((await h.audio.pushRecognition('desktop:1',{requestId,seq:1,bytes:new Uint8Array(3200).fill(2)})).fallback,true);
  const result=await h.audio.finishRecognition('desktop:1',{requestId,lastSeq:1});assert.equal(result.fallback,true);assert.equal(h.calls.filter(x=>Array.isArray(x)&&x[0]==='whisper').length,1);
});
test('canceling a slow ASR start closes a late connection without emitting or releasing a newer lease',async()=>{
  const gate=deferred();let closed=0,callback;const h=setup({provider:{openRecognition:options=>{callback=options.onText;return gate.promise;}}}),requestId=id();
  const starting=h.audio.startRecognition('desktop:1',{requestId}),rejected=assert.rejects(starting,{code:'VOICE_AUDIO_CANCELLED'});const closing=h.audio.closeOwner('desktop:1');gate.resolve({cancel:async()=>closed++,pushAudio:async()=>{},finish:async()=>({text:'late'})});await closing;await rejected;callback({text:'旧结果',final:true});assert.equal(h.events.length,0);assert.equal(closed,1);assert.equal(h.leases.size,0);
});
test('cancel during asynchronous ASR cleanup suppresses a final transcript already computed',async()=>{
  const cleanup=deferred(),started=deferred();const h=setup({provider:{openRecognition:async()=>({pushAudio:async()=>{},finish:async()=>({text:'不能返回的旧文字'}),cancel:()=>{started.resolve();return cleanup.promise;}})}}),requestId=id();
  await h.audio.startRecognition('desktop:1',{requestId});await h.audio.pushRecognition('desktop:1',{requestId,seq:0,bytes:new Uint8Array(3200)});
  const final=h.audio.finishRecognition('desktop:1',{requestId,lastSeq:0});await started.promise;const close=h.audio.closeOwner('desktop:1');cleanup.resolve();await assert.rejects(final,{code:'VOICE_AUDIO_CANCELLED'});await close;assert.equal(h.leases.size,0);
});
test('TTS streams bounded ordered packets and returns real terminal usage',async()=>{
  const h=setup(),requestId=id();await h.audio.startSynthesis('desktop:1',{requestId,text:'你好桃桃'});
  const first=await h.audio.readSynthesis('desktop:1',{requestId,seq:0});assert.deepEqual([...first.bytes],[73,68,51,1]);assert.equal(first.done,false);
  const end=await h.audio.readSynthesis('desktop:1',{requestId,seq:1});assert.equal(end.done,true);assert.deepEqual(end.usage,{characters:4});assert.equal(h.leases.size,0);assert.equal(h.calls.includes('mac'),false);
});
test('TTS failure before any audio uses one complete local fallback with explicit mime',async()=>{
  const h=setup({provider:{synthesize:async()=>{throw Error('fixture-private-value');}}}),requestId=id();await h.audio.startSynthesis('desktop:1',{requestId,text:'测试备用声音'});const end=await h.audio.readSynthesis('desktop:1',{requestId,seq:0});assert.equal(end.done,true);assert.equal(end.fallback,true);assert.equal(end.audio.mime,'audio/wav');assert.equal(h.calls.filter(x=>x==='mac').length,1);assert.ok(!JSON.stringify(end).includes('fixture-private-value'));assert.equal(h.leases.size,0);
});
test('TTS failure after delivering audio never silently replays the sentence locally',async()=>{
  const h=setup({provider:{synthesize:async({onAudio})=>{await onAudio(new Uint8Array([73,68,51]));throw Error('remote');}}}),requestId=id();await h.audio.startSynthesis('desktop:1',{requestId,text:'不要重复播放'});
  await h.audio.readSynthesis('desktop:1',{requestId,seq:0});const end=await h.audio.readSynthesis('desktop:1',{requestId,seq:1});assert.equal(end.code,'VOICE_PARTIAL_PLAYBACK');assert.equal(h.calls.includes('mac'),false);assert.equal(h.leases.size,0);
});
test('wrong sequence, unsafe payload, a second job and unauthorized clone activation reject',async()=>{
  const h=setup(),requestId=id();await h.audio.startRecognition('desktop:1',{requestId});await assert.rejects(h.audio.startSynthesis('desktop:1',{requestId:id(),text:'重入'}),{code:'VOICE_BUSY'});
  for(const bytes of [new Uint8Array(3),new Uint8Array(65538),[1,0]])await assert.rejects(h.audio.pushRecognition('desktop:1',{requestId,seq:0,bytes}),{code:'VOICE_REQUEST_INVALID'});
  await h.audio.closeOwner('desktop:1');assert.equal(h.leases.size,0);
});
test('canceling an unread synthesis releases producer buffers, pending reads and lease',async()=>{
  const h=setup(),requestId=id();await h.audio.startSynthesis('desktop:1',{requestId,text:'准备取消'});await h.audio.closeOwner('desktop:1');await assert.rejects(h.audio.readSynthesis('desktop:1',{requestId,seq:0}),{code:'VOICE_REQUEST_INVALID'});assert.equal(h.leases.size,0);await h.audio.dispose();
});
test('request-specific cancellation cannot cancel a newer audio job or another owner',async()=>{
  const h=setup(),old=id(),next=id();await h.audio.startRecognition('desktop:1',{requestId:old});assert.equal((await h.audio.cancel('desktop:1',{requestId:old})).cancelled,true);
  await h.audio.startRecognition('desktop:1',{requestId:next});assert.equal((await h.audio.cancel('desktop:1',{requestId:old})).cancelled,false);assert.equal((await h.audio.cancel('desktop:2',{requestId:next})).cancelled,false);
  await assert.rejects(h.audio.cancel('desktop:1',{requestId:'bad'}),{code:'VOICE_REQUEST_INVALID'});assert.equal(h.leases.size,1);
  assert.equal((await h.audio.pushRecognition('desktop:1',{requestId:next,seq:0,bytes:new Uint8Array(3200)})).accepted,true);await h.audio.cancel('desktop:1',{requestId:next});assert.equal(h.leases.size,0);
});
test('cancel waits for a pending push even if provider cancel throws, keeping the lease until settled',async()=>{
  const pushing=deferred(),started=deferred(),h=setup({provider:{openRecognition:async()=>({pushAudio:()=>{started.resolve();return pushing.promise;},cancel:()=>{throw Error('fixture-private-value');}})}}),requestId=id();
  await h.audio.startRecognition('desktop:1',{requestId});const push=h.audio.pushRecognition('desktop:1',{requestId,seq:0,bytes:new Uint8Array(3200)});push.catch(()=>{});await started.promise;
  let closed=false;const closing=h.audio.closeOwner('desktop:1').finally(()=>{closed=true;});closing.catch(()=>{});await new Promise(r=>setImmediate(r));assert.equal(closed,false);assert.equal(h.leases.size,1);await assert.rejects(h.audio.startRecognition('desktop:1',{requestId:id()}),{code:'VOICE_BUSY'});
  pushing.resolve();await assert.rejects(push,{code:'VOICE_AUDIO_CANCELLED'});await assert.rejects(closing,{code:'VOICE_ONLINE_FAILED'});assert.equal(h.leases.size,0);
});
test('cancel waits for an in-flight final response despite failing provider cleanup',async()=>{
  const finished=deferred(),started=deferred(),h=setup({provider:{openRecognition:async()=>({pushAudio:async()=>{},finish:()=>{started.resolve();return finished.promise;},cancel:()=>{throw Error('fixture-private-value');}})}}),requestId=id();
  await h.audio.startRecognition('desktop:1',{requestId});await h.audio.pushRecognition('desktop:1',{requestId,seq:0,bytes:new Uint8Array(3200)});const final=h.audio.finishRecognition('desktop:1',{requestId,lastSeq:0});final.catch(()=>{});await started.promise;const close=h.audio.closeOwner('desktop:1');close.catch(()=>{});await new Promise(r=>setImmediate(r));assert.equal(h.leases.size,1);finished.resolve({text:'旧结果'});await assert.rejects(final,{code:'VOICE_AUDIO_CANCELLED'});await assert.rejects(close,{code:'VOICE_ONLINE_FAILED'});assert.equal(h.leases.size,0);
});
test('ASR coalesces retained PCM across pages and zeroes each acknowledged network copy',async()=>{
  const copies=[];let count=0;const h=setup({provider:{openRecognition:async()=>({pushAudio:async bytes=>{copies.push(bytes);if(++count===3)throw Error('offline');},cancel:async()=>{}})}}),requestId=id();await h.audio.startRecognition('desktop:1',{requestId});
  for(const [seq,bytes] of [new Uint8Array(65534).fill(1),new Uint8Array(4).fill(2),new Uint8Array(3200).fill(3)].entries())await h.audio.pushRecognition('desktop:1',{requestId,seq,bytes});
  assert.ok(copies.every(bytes=>bytes.every(value=>value===0)),'settled network copies must not retain recording audio');
  const final=await h.audio.finishRecognition('desktop:1',{requestId,lastSeq:2});assert.equal(final.fallback,true);const wav=h.calls.find(v=>Array.isArray(v)&&v[0]==='whisper')[1];assert.equal(wav.length,68782);assert.ok(wav.subarray(44,65578).every(x=>x===1));assert.ok(wav.subarray(65578,65582).every(x=>x===2));assert.ok(wav.subarray(65582).every(x=>x===3));
});
for(const source of ['provider','fallback'])test(`canceling an unread ${source} result zeroes its original audio buffer`,async()=>{
  const bytes=new Uint8Array([73,68,51,1]),returned=deferred();const h=setup({provider:{synthesize:async({onAudio})=>{if(source==='fallback')throw Error('offline');await onAudio(new Uint8Array([73,68,51]));returned.resolve();return {bytes,mime:'audio/mpeg'};}},options:{localAudio:{synthesize:async()=>{returned.resolve();return {bytes,mime:'audio/wav',voice:'Tingting'};}}}}),requestId=id();
  await h.audio.startSynthesis('desktop:1',{requestId,text:'取消前的合成内容'});if(source==='provider')await h.audio.readSynthesis('desktop:1',{requestId,seq:0});await returned.promise;await new Promise(r=>setImmediate(r));await h.audio.closeOwner('desktop:1');assert.ok(bytes.every(x=>x===0));assert.equal(h.leases.size,0);
});
test('a late fallback result after cancellation is zeroed and never handed to a reader',async()=>{
  const gate=deferred(),entered=deferred(),bytes=new Uint8Array([82,73,70,70]),h=setup({provider:{synthesize:async()=>{throw Error('offline');}},options:{localAudio:{synthesize:async()=>{entered.resolve();return gate.promise;}}}}),requestId=id();
  await h.audio.startSynthesis('desktop:1',{requestId,text:'取消迟到音频'});await entered.promise;const close=h.audio.closeOwner('desktop:1');assert.equal(h.leases.size,1);gate.resolve({bytes,mime:'audio/wav',voice:'Tingting'});await close;assert.ok(bytes.every(x=>x===0));await assert.rejects(h.audio.readSynthesis('desktop:1',{requestId,seq:0}),{code:'VOICE_REQUEST_INVALID'});
});
test('voice selection appends only ready saved clones with safe billing metadata',async()=>{
  const h=setup();h.services[0].clonedVoices=[
    {id:'ready-voice',name:'我的声音',status:'ready',targetModel:'target',billingMode:'postpay',billingStatus:'activation-approved',auth:{apiKey:'must-never-return'}},
    {id:'active-voice',name:'已激活声音',status:'ready',targetModel:'target',billingMode:'postpay',billingStatus:'activated'},
    {id:'training-voice',name:'训练中',status:'deploying',targetModel:'target',billingMode:'standard',billingStatus:'unknown'}
  ];const voices=await h.audio.listVoices('qwen-fixture');assert.deepEqual(voices.map(v=>v.id),['fixture-voice','ready-voice','active-voice']);assert.equal(voices[1].kind,'clone');assert.equal(voices[1].activated,false);assert.equal(voices[1].activationConfirmed,true);assert.equal(voices[2].activated,true);assert.equal(voices[2].activationConfirmed,false);assert.equal(voices[1].auth,undefined);assert.doesNotMatch(JSON.stringify(voices),/must-never-return|fixture-private-value/);
});
