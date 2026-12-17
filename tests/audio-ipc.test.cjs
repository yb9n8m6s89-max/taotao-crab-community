'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {createVoiceAudioBridge}=require('../src/voice/audio-ipc');
const {DEFAULT_VOICE_PREFERENCES,validVoicePreferences}=require('../src/voice/preferences');
const {createVoiceHotkey,createPreferenceEffects}=require('../src/voice/surface-main');
const id=()=>crypto.randomUUID();
function wav(){const b=Buffer.alloc(3244);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(3200,40);return b;}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
function fixture(extra={}){
  const handlers=new Map(),events=[],calls=[];let prefs={...DEFAULT_VOICE_PREFERENCES};
  const options={handle:(name,fn)=>handlers.set(name,fn),getOwner:e=>'desktop:'+e.id,getSender:owner=>({send:(channel,value)=>events.push({owner,channel,value})}),
    preferences:{get:()=>({...prefs}),set:patch=>{const next={...prefs,...patch};if(!validVoicePreferences(next))throw Object.assign(Error('bad'),{code:'VOICE_PREFERENCES_INVALID'});prefs=next;return {...prefs};},getWarning:()=>null},
    localAudio:{listVoices:async(engine,{signal})=>{calls.push({kind:'voices',engine,signal});return [{id:'中文声音',name:'中文声音',locale:'zh-CN',gender:'unknown',engine}];},synthesize:async args=>{calls.push({kind:'synthesize',...args});return {bytes:Buffer.from('ID3fixture'),mime:'audio/mpeg',voice:'中文声音',engine:'edge',usedFallback:false,path:'/private/secret',stdout:'secret'};}},
    whisper:{transcribe:async args=>{calls.push({kind:'transcribe',...args});return '合成的识别文字';}},whisperAvailable:()=>true,
    download:{getState:()=>({phase:'idle',bytes:0,total:574041195}),start:async args=>{calls.push({kind:'download',...args});return {phase:'ready',bytes:574041195,total:574041195};},cancel:async()=>{calls.push({kind:'download-cancel'});return {phase:'cancelled',bytes:12,total:574041195};}},
    beforeListen:async owner=>calls.push({kind:'beforeListen',owner}),startRealtime:async(owner,emit)=>{calls.push({kind:'realtime-start',owner,emit});return true;},stopRealtime:async(owner,options)=>{calls.push({kind:'realtime-stop',owner,...options});return {text:'最终文字'};},getSecrets:()=>['synthetic-secret'],isQuitting:()=>false,...extra};
  const bridge=createVoiceAudioBridge({...options,startRealtime:(...args)=>options.startRealtime(...args),stopRealtime:(...args)=>options.stopRealtime(...args)});
  return {handlers,events,calls,options,bridge,invoke:(name,payload,owner=1)=>handlers.get('voice-audio:'+name)({id:owner},payload)};
}
const noLeak=result=>{assert.equal(typeof result.error,'string');assert.match(result.code,/^VOICE_/);assert.doesNotMatch(JSON.stringify(result),/synthetic-secret|\/private\/|https:\/\//);};

test('only fixed audio channels are registered and construction starts no engine or download',()=>{
  const f=fixture();assert.deepEqual([...f.handlers.keys()].sort(),['status','preferences','prepare','voices','synthesize','transcribe','cancel','download','download-cancel','realtime-start','realtime-stop'].map(x=>'voice-audio:'+x).sort());assert.equal(f.calls.length,0);
});
test('status and validated preference updates expose non-secret settings without activating a microphone',async()=>{
  const f=fixture();const status=await f.invoke('status');assert.deepEqual(status.preferences,DEFAULT_VOICE_PREFERENCES);assert.deepEqual(status.audio,{phase:'idle'});assert.equal(status.whisperAvailable,true);assert.equal(status.canCancelDownload,false);
  assert.equal((await f.invoke('preferences',{patch:{autoSend:true,interruptSpeech:true,rate:1.5}})).rate,1.5);assert.equal((await f.invoke('preferences')).autoSend,true);assert.equal(f.calls.length,0);
  noLeak(await f.invoke('preferences',{patch:{apiKey:'synthetic-secret'}}));
});
test('all payload owners, malformed IDs and invalid typed inputs reject before engines run',async()=>{
  const f=fixture();for(const channel of ['status','preferences','voices','synthesize','transcribe','cancel','download','download-cancel','realtime-start','realtime-stop'])noLeak(await f.invoke(channel,{owner:'desktop:2'}));
  for(const [channel,input] of [['voices',{engine:'cloud'}],['voices',[]],['synthesize',{text:'hi',requestId:'x'}],['synthesize',{text:'x'.repeat(16001),requestId:id()}],['synthesize',{text:'hi',requestId:id(),rate:0.1}],['synthesize',{text:'hi',requestId:id(),volume:2}],['synthesize',{text:'hi',requestId:id(),voice:'--bad'}],['transcribe',{audio:new ArrayBuffer(44),requestId:id()}],['transcribe',{audio:new Uint8Array(10*1024*1024+1),requestId:id()}],['transcribe',{audio:new Uint8Array(44),requestId:id()}],['realtime-start',{}],['realtime-stop',{cancel:'yes'}]])noLeak(await f.invoke(channel,input));
  assert.equal(f.calls.length,0);
});
test('voice listing returns bounded sanitized actual entries and never raw diagnostics',async()=>{
  const f=fixture();const list=await f.invoke('voices',{engine:'mac'});assert.deepEqual(list,[{id:'中文声音',name:'中文声音',locale:'zh-CN',gender:'unknown',engine:'mac'}]);
  f.options.localAudio.listVoices=async()=>Array(513).fill({id:'x',name:'x',locale:'zh-CN',gender:'male',engine:'edge'});noLeak(await f.invoke('voices',{engine:'edge'}));
});
test('a pending voice catalog neither claims audio nor blocks recording and synthesis in its owner',async t=>{
  const gate=deferred();let claims=0,releases=0,listSignal;const f=fixture({claim:()=>{claims++;return()=>releases++;}});f.options.localAudio.listVoices=async(_engine,{signal})=>{listSignal=signal;return gate.promise;};t.after(async()=>{gate.resolve([]);await f.bridge.dispose();});
  const listing=f.invoke('voices',{engine:'mac'});await tick();assert.equal(claims,0);assert.equal((await f.invoke('status')).audio.phase,'idle');assert.deepEqual(f.events,[]);
  const requestId=id();assert.equal((await f.invoke('realtime-start',{requestId})).phase,'listening');assert.equal((await f.invoke('cancel',{requestId})).cancelled,true);assert.equal(listSignal.aborted,false);
  assert.equal((await f.invoke('synthesize',{requestId:id(),text:'列表仍在读取。'})).mime,'audio/mpeg');assert.equal(claims,2);assert.equal(releases,2);assert.equal(listSignal.aborted,false);
  gate.resolve([{id:'中文声音',name:'中文声音',locale:'zh-CN',gender:'unknown',engine:'mac'}]);assert.equal((await listing)[0].name,'中文声音');
});
test('metadata allows only one lookup per owner without taking the audio claim or affecting another owner',async t=>{
  const gates=[deferred(),deferred()];let calls=0,claims=0;const f=fixture({claim:()=>{claims++;return()=>{};}});f.options.localAudio.listVoices=()=>gates[calls++].promise;t.after(async()=>{gates.forEach(g=>g.resolve([]));await f.bridge.dispose();});
  const a=f.invoke('voices',{engine:'mac'});await tick();assert.equal((await f.invoke('voices',{engine:'edge'})).code,'VOICE_BUSY');const b=f.invoke('voices',{engine:'mac'},2);await tick();assert.equal(calls,2);assert.equal(claims,0);assert.equal((await f.invoke('cancel')).cancelled,false);
  gates.forEach(g=>g.resolve([]));assert.deepEqual(await a,[]);assert.deepEqual(await b,[]);
});
test('owner close aborts and waits for its metadata then rejects a late catalog without touching another owner',async t=>{
  const gates=[deferred(),deferred()],signals=[];const f=fixture();f.options.localAudio.listVoices=(_engine,{signal})=>(signals.push(signal),gates[signals.length-1].promise);t.after(async()=>{gates.forEach(g=>g.resolve([]));await f.bridge.dispose();});
  const a=f.invoke('voices',{engine:'mac'}),b=f.invoke('voices',{engine:'mac'},2);await tick();let closed=false;const close=f.bridge.closeOwner('desktop:1').then(value=>(closed=true,value));await tick();assert.equal(signals[0].aborted,true);assert.equal(signals[1].aborted,false);assert.equal(closed,false);assert.equal((await f.invoke('voices',{engine:'mac'})).code,'VOICE_AUDIO_CLOSED');
  gates[0].resolve([{id:'迟到声音',name:'迟到声音',locale:'zh-CN',gender:'unknown',engine:'mac'}]);assert.equal((await a).code,'VOICE_AUDIO_CANCELLED');assert.deepEqual(await close,{closed:true});gates[1].resolve([]);assert.deepEqual(await b,[]);assert.deepEqual(f.events,[]);
});
test('dispose cancels every pending metadata lookup and waits for cleanup before returning',async t=>{
  const gates=[deferred(),deferred()],signals=[];const f=fixture();f.options.localAudio.listVoices=(_engine,{signal})=>(signals.push(signal),gates[signals.length-1].promise);t.after(()=>gates.forEach(g=>g.resolve([])));
  const reads=[f.invoke('voices',{engine:'mac'}),f.invoke('voices',{engine:'edge'},2)];await tick();let done=false;const disposal=f.bridge.dispose().then(value=>(done=true,value));await tick();assert.ok(signals.every(s=>s.aborted));assert.equal(done,false);gates[0].resolve([]);await tick();assert.equal(done,false);gates[1].resolve([]);assert.deepEqual(await disposal,{closed:true});for(const read of reads)assert.equal((await read).code,'VOICE_AUDIO_CANCELLED');assert.equal((await f.invoke('voices',{engine:'mac'})).code,'VOICE_AUDIO_CLOSED');
});
test('synthesis redacts secrets and prepares speech before the engine, then returns only bounded audio metadata',async()=>{
  const f=fixture();await f.invoke('preferences',{patch:{engine:'mac',voice:'',fallbackVoice:'',rate:1.5,volume:0.4}});const requestId=id();
  const result=await f.invoke('synthesize',{text:'结论 synthetic-secret。\n```js\nneverSpeak()\n```\n/private/file.txt\n链接 https://fixture.invalid\n最后一句。',requestId});
  const call=f.calls.find(c=>c.kind==='synthesize');assert.doesNotMatch(call.text,/synthetic-secret|neverSpeak|private|https/);assert.equal(result.spokenText,call.text);assert.equal(call.engine,'mac');assert.equal(call.voice,undefined);assert.equal(call.fallbackVoice,undefined);assert.equal(call.rate,1.5);assert.equal(call.volume,0.4);
  assert.equal(result.requestId,requestId);assert.ok(result.bytes instanceof Uint8Array);assert.equal(result.mime,'audio/mpeg');assert.equal(result.fallback,false);assert.equal(result.path,undefined);assert.equal(result.stdout,undefined);
});
test('prepare returns bounded sanitized sentences for actual playback highlighting without an engine call',async()=>{
  const f=fixture(),result=await f.invoke('prepare',{text:'第一句 synthetic-secret。第二句！\n```js\ncode()\n```\n/private/name.txt\nhttps://fixture.invalid'});
  assert.deepEqual(result,{sentences:['第一句 [已隐藏]。','第二句！']});assert.equal(f.calls.length,0);
  const long=await f.invoke('prepare',{text:'很长的结论'.repeat(300)});assert.ok(Array.from(long.sentences.join('')).length<=600);assert.equal(f.calls.length,0);
  noLeak(await f.invoke('prepare',{text:'你好。',owner:'desktop:2'}));noLeak(await f.invoke('prepare',{text:'x'.repeat(16001)}));
});
test('muted settings and speech containing only excluded material do not synthesize empty audio',async()=>{
  const f=fixture();noLeak(await f.invoke('synthesize',{text:'```js\ncodeOnly()\n```',requestId:id()}));assert.equal(f.calls.length,0);
  await f.invoke('preferences',{patch:{muted:true}});const result=await f.invoke('synthesize',{text:'你好。',requestId:id()});assert.equal(result.code,'VOICE_MUTED');assert.equal(f.calls.length,0);
});
test('audio size, mime and metadata are checked before returning bytes',async()=>{
  for(const output of [{bytes:new Uint8Array(8*1024*1024+1),mime:'audio/mpeg',voice:'x',engine:'edge'},{bytes:Buffer.from('ID3'),mime:'text/html',voice:'x',engine:'edge'},{bytes:Buffer.from('ID3'),mime:'audio/mpeg',voice:'/private/synthetic-secret',engine:'cloud'}]){
    const f=fixture();f.options.localAudio.synthesize=async()=>output;noLeak(await f.invoke('synthesize',{text:'你好。',requestId:id()}));
  }
});
test('fallback notices are fixed local text, not arbitrary returned diagnostics',async()=>{
  const f=fixture();f.options.localAudio.synthesize=async()=>({bytes:wav(),mime:'audio/wav',voice:'Tingting',engine:'mac',usedFallback:true,notice:'/private/synthetic-secret'});
  const output=await f.invoke('synthesize',{text:'你好。',requestId:id()});assert.equal(output.fallback,true);assert.equal(output.engine,'mac');assert.doesNotMatch(output.notice,/private|synthetic/);
});
test('synthesis accepts only an explicit boolean fast-response flag and defaults to false',async()=>{
  const f=fixture();for(const fastResponse of ['true',1,null,{},[]])assert.equal((await f.invoke('synthesize',{text:'你好。',requestId:id(),fastResponse})).code,'VOICE_AUDIO_ARGUMENT');
  assert.equal(f.calls.length,0);
  for(const options of [{},{fastResponse:false},{fastResponse:true}]){await f.invoke('synthesize',{text:'你好。',requestId:id(),...options});assert.equal(f.calls.at(-1).fastResponse,options.fastResponse??false);}
});
test('fast-response timeout fallback returns a fixed notice without allowing arbitrary engine diagnostics',async()=>{
  const f=fixture();f.options.localAudio.synthesize=async()=>({bytes:wav(),mime:'audio/wav',voice:'Tingting',engine:'mac',usedFallback:true,fallbackReason:'timeout',notice:'/private/synthetic-secret'});
  const out=await f.invoke('synthesize',{text:'你好。',requestId:id(),fastResponse:true});assert.equal(out.fallback,true);assert.match(out.notice,/2 秒/);assert.doesNotMatch(out.notice,/private|synthetic/);
});
test('transcription validates and owns WAV bytes, and redacts the resulting text',async()=>{
  const gate=deferred(),f=fixture();let received;f.options.whisper.transcribe=async args=>{received=args.audio;await gate.promise;return '文字 synthetic-secret';};
  const audio=wav(),original=Buffer.from(audio),requestId=id(),pending=f.invoke('transcribe',{audio,requestId});audio.fill(0);await tick();assert.deepEqual(Buffer.from(received),original);gate.resolve();
  assert.deepEqual(await pending,{requestId,text:'文字 [已隐藏]'});
});
test('missing Whisper binary fails explicitly without starting a download or another recognition engine',async()=>{
  const f=fixture({whisperAvailable:()=>false});const result=await f.invoke('transcribe',{audio:wav(),requestId:id()});assert.equal(result.code,'VOICE_WHISPER_UNAVAILABLE');assert.equal(f.calls.length,0);
});
test('one audio job per owner is enforced while separate owners use existing engine concurrency',async()=>{
  const gate=deferred(),f=fixture();f.options.localAudio.synthesize=async args=>{f.calls.push({kind:'slow',signal:args.signal});await gate.promise;return {bytes:Buffer.from('ID3'),mime:'audio/mpeg',engine:'edge',voice:'x'};};
  const first=f.invoke('synthesize',{text:'第一句。',requestId:id()});await tick();assert.equal((await f.invoke('synthesize',{text:'同窗口不能重叠。',requestId:id()})).code,'VOICE_BUSY');
  const second=f.invoke('synthesize',{text:'第二句。',requestId:id()},2);await tick();assert.equal(f.calls.length,2);gate.resolve();await Promise.all([first,second]);
});
test('cancel invalidates old results immediately and never cancels the shared model download',async()=>{
  const gate=deferred(),f=fixture();let signal;f.options.localAudio.synthesize=async args=>{signal=args.signal;await gate.promise;return {bytes:Buffer.from('ID3'),mime:'audio/mpeg',engine:'edge',voice:'x'};};
  const pending=f.invoke('synthesize',{text:'等待。',requestId:id()});await tick();assert.equal((await f.invoke('cancel')).cancelled,true);assert.equal(signal.aborted,true);assert.equal(f.calls.filter(c=>c.kind==='download-cancel').length,0);
  gate.resolve();assert.equal((await pending).code,'VOICE_AUDIO_CANCELLED');
});
test('request cancellation ignores an old ID and waits for the matching local fallback cleanup',async()=>{
  const gate=deferred(),f=fixture(),requestId=id();let signal;
  f.options.whisper.transcribe=async args=>{signal=args.signal;await gate.promise;return '晚到结果';};
  const pending=f.invoke('transcribe',{audio:wav(),requestId});await tick();
  assert.equal((await f.invoke('cancel',{requestId:id()})).cancelled,false);assert.equal(signal.aborted,false);
  let done=false;const stopping=f.invoke('cancel',{requestId}).then(value=>(done=true,value));await tick();
  assert.equal(signal.aborted,true);assert.equal(done,false);gate.resolve();assert.equal((await stopping).cancelled,true);assert.equal((await pending).code,'VOICE_AUDIO_CANCELLED');
});
test('muting cancels pending synthesis in every owner and prevents late playback bytes',async()=>{
  const gate=deferred(),f=fixture();const signals=[];f.options.localAudio.synthesize=async args=>{signals.push(args.signal);await gate.promise;return {bytes:Buffer.from('ID3'),mime:'audio/mpeg',engine:'edge',voice:'x'};};
  const pending=[f.invoke('synthesize',{text:'一。',requestId:id()}),f.invoke('synthesize',{text:'二。',requestId:id()},2)];await tick();await f.invoke('preferences',{patch:{muted:true}});assert.ok(signals.every(s=>s.aborted));gate.resolve();for(const p of pending)assert.equal((await p).code,'VOICE_AUDIO_CANCELLED');
});
test('realtime waits for beforeListen and uses only the separate audio event channel',async()=>{
  const gate=deferred(),f=fixture({beforeListen:()=>gate.promise});const requestId=id(),pending=f.invoke('realtime-start',{requestId});await tick();assert.equal(f.calls.length,0);gate.resolve();assert.deepEqual(await pending,{requestId,phase:'listening'});
  const emit=f.calls.find(c=>c.kind==='realtime-start').emit;emit({type:'partial',text:'synthetic-'});emit({type:'partial',text:'synthetic-secret'});emit({type:'level',rms:1,private:'/private/path'});
  const seen=f.events.filter(e=>e.value.kind==='realtime');assert.ok(seen.length>=1);assert.ok(seen.every(e=>e.channel==='voice-audio:event'&&e.owner==='desktop:1'&&e.value.requestId===requestId));assert.doesNotMatch(JSON.stringify(seen),/synthetic-|private|voice:event/);await f.bridge.dispose();
});
test('normal realtime stop preserves final events and returns sanitized final text before releasing the slot',async()=>{
  const f=fixture();const requestId=id();await f.invoke('realtime-start',{requestId});const emit=f.calls.find(c=>c.kind==='realtime-start').emit;
  f.options.stopRealtime=async(owner,{cancel})=>{assert.equal(cancel,false);emit({type:'final',text:'最终 synthetic-secret'});emit({type:'end'});return {text:'最终 synthetic-secret',path:'/private/secret'};};
  const result=await f.invoke('realtime-stop');assert.deepEqual(result,{requestId,phase:'idle',text:'最终 [已隐藏]'});assert.ok(f.events.some(e=>e.value.type==='final'&&e.value.text==='最终 [已隐藏]'));assert.equal((await f.invoke('status')).audio.phase,'idle');
});
test('canceled realtime suppresses every late partial/final event and waits for helper cleanup on close',async()=>{
  const gate=deferred(),f=fixture();await f.invoke('realtime-start',{requestId:id()});const emit=f.calls.find(c=>c.kind==='realtime-start').emit;
  f.options.stopRealtime=async(_owner,{cancel})=>{assert.equal(cancel,true);await gate.promise;emit({type:'final',text:'late text'});return {text:'late text'};};
  await f.invoke('cancel');emit({type:'partial',text:'late text'});let closed=false;const cleanup=f.bridge.closeOwner('desktop:1').then(()=>closed=true);await tick();assert.equal(closed,false);gate.resolve();await cleanup;assert.doesNotMatch(JSON.stringify(f.events),/late text/);
});
test('cancel during beforeListen prevents the helper from ever starting',async()=>{
  const gate=deferred(),f=fixture({beforeListen:()=>gate.promise});const pending=f.invoke('realtime-start',{requestId:id()});await tick();await f.invoke('cancel');gate.resolve();assert.equal((await pending).code,'VOICE_AUDIO_CANCELLED');await f.bridge.closeOwner('desktop:1');assert.equal(f.calls.some(c=>c.kind==='realtime-start'),false);
});
test('real-time helper errors cannot emit original messages or block a subsequent job',async()=>{
  const f=fixture();await f.invoke('realtime-start',{requestId:id()});f.calls.find(c=>c.kind==='realtime-start').emit({type:'error',message:'/private/synthetic-secret'});await tick();await tick();assert.doesNotMatch(JSON.stringify(f.events),/private|synthetic-secret/);assert.equal((await f.invoke('status')).audio.phase,'idle');
});
test('download needs explicit consent, uses only the fixed preset options and deduplicates its owner',async()=>{
  const gate=deferred(),f=fixture();f.options.download.start=async args=>{f.calls.push({kind:'download',args});await gate.promise;return {phase:'ready',bytes:574041195,total:574041195};};
  noLeak(await f.invoke('download',{}));assert.equal(f.calls.length,0);
  const pending=f.invoke('download',{confirmed:true,url:'https://synthetic-secret.invalid',model:'other'});await tick();const duplicate=f.invoke('download',{confirmed:true});await tick();assert.equal(f.calls.length,1);assert.deepEqual(f.calls[0].args,{confirmed:true,restart:false});
  assert.equal((await f.invoke('download',{confirmed:true},2)).code,'VOICE_DOWNLOAD_BUSY');gate.resolve();await Promise.all([pending,duplicate]);
});
test('download progress is sanitized and cancellation belongs only to the initiating owner',async()=>{
  const gate=deferred(),f=fixture();f.options.download.start=()=>gate.promise;f.options.download.cancel=async()=>{f.calls.push({kind:'download-cancel'});gate.resolve({phase:'cancelled',bytes:12,total:574041195});};
  await f.invoke('status',undefined,2);const pending=f.invoke('download',{confirmed:true});await tick();f.bridge.downloadProgress({phase:'downloading',bytes:12,total:574041195,path:'/private/synthetic-secret',error:'synthetic-secret'});
  assert.equal((await f.invoke('download-cancel',undefined,2)).code,'VOICE_DOWNLOAD_OWNER');assert.equal(f.calls.length,0);assert.equal((await f.invoke('status')).canCancelDownload,true);
  const progress=f.events.filter(e=>e.value.kind==='download');assert.equal(progress.length,2);assert.doesNotMatch(JSON.stringify(progress),/private|synthetic-secret/);
  await f.invoke('cancel');assert.equal(f.calls.length,0);await f.invoke('download-cancel');await pending;assert.equal(f.calls.length,1);
});
test('closeOwner waits for owned engine and download cleanup, including repeated close calls',async()=>{
  const engine=deferred(),transfer=deferred(),cancelDownload=deferred(),f=fixture();let signal;
  f.options.localAudio.synthesize=async args=>{signal=args.signal;await engine.promise;return {bytes:Buffer.from('ID3'),mime:'audio/mpeg',engine:'edge',voice:'x'};};
  f.options.download.start=()=>transfer.promise;f.options.download.cancel=async()=>{await cancelDownload.promise;transfer.resolve({phase:'cancelled',bytes:4,total:574041195});};
  const pending=[f.invoke('synthesize',{text:'等待。',requestId:id()}),f.invoke('download',{confirmed:true})];await tick();let closed=0;const a=f.bridge.closeOwner('desktop:1').then(()=>closed++),b=f.bridge.closeOwner('desktop:1').then(()=>closed++);await tick();assert.equal(signal.aborted,true);assert.equal(closed,0);
  engine.resolve();await tick();assert.equal(closed,0);cancelDownload.resolve();await Promise.all([a,b,...pending]);assert.equal(closed,2);
});
test('ordinary cancellation is successful cleanup rather than a false cleanup-error receipt',async()=>{
  const gate=deferred(),f=fixture();f.options.localAudio.synthesize=async()=>{await gate.promise;return {bytes:Buffer.from('ID3'),mime:'audio/mpeg',engine:'edge',voice:'x'};};
  const pending=f.invoke('synthesize',{text:'等待。',requestId:id()});await tick();const close=f.bridge.closeOwner('desktop:1');gate.resolve();assert.deepEqual(await close,{closed:true});assert.equal((await pending).code,'VOICE_AUDIO_CANCELLED');
});
test('download cancellation failure does not let close return while the original transfer is still pending',async()=>{
  const gate=deferred(),f=fixture();f.options.download.start=()=>gate.promise;f.options.download.cancel=async()=>{throw Error('/private/synthetic-secret');};
  const pending=f.invoke('download',{confirmed:true});await tick();let closed=false;const close=f.bridge.closeOwner('desktop:1').then(result=>{closed=true;return result;});await tick();assert.equal(closed,false);
  gate.resolve({phase:'cancelled',bytes:4,total:574041195});noLeak(await close);await pending;
});
test('canceling a normal realtime stop forces cancellation and suppresses its later final text',async()=>{
  const gate=deferred(),f=fixture();await f.invoke('realtime-start',{requestId:id()});const emit=f.calls.find(c=>c.kind==='realtime-start').emit;let normal=0,forced=0;
  f.options.stopRealtime=async(_owner,{cancel})=>{if(cancel){forced++;gate.resolve();return {text:''};}normal++;await gate.promise;emit({type:'final',text:'obsolete'});return {text:'obsolete'};};
  const stopped=f.invoke('realtime-stop');await tick();await f.invoke('cancel');const result=await stopped;assert.equal(normal,1);assert.equal(forced,1);assert.equal(result.text,'');assert.doesNotMatch(JSON.stringify(f.events),/obsolete/);await f.bridge.dispose();
});
test('a helper starting late after cancellation is stopped and can emit no result',async()=>{
  const gate=deferred(),f=fixture();let callback,stops=0;
  f.options.startRealtime=async(_owner,emit)=>{callback=emit;await gate.promise;return true;};f.options.stopRealtime=async()=>{stops++;callback({type:'final',text:'late helper'});return {text:'late helper'};};
  const started=f.invoke('realtime-start',{requestId:id()});await tick();await f.invoke('cancel');const closed=f.bridge.closeOwner('desktop:1');gate.resolve();assert.equal((await started).code,'VOICE_AUDIO_CANCELLED');await closed;assert.ok(stops>=1);assert.doesNotMatch(JSON.stringify(f.events),/late helper/);
});
test('dispose blocks new work and waits for all owners without leaking raw cleanup errors',async()=>{
  const f=fixture();await f.invoke('realtime-start',{requestId:id()});f.options.stopRealtime=async()=>{throw Error('/private/synthetic-secret');};const result=await f.bridge.dispose();assert.doesNotMatch(JSON.stringify(result),/private|synthetic/);assert.equal(result.code,'VOICE_CLEANUP_FAILED');
  noLeak(await f.invoke('synthesize',{text:'不能开始。',requestId:id()}));assert.equal((await f.invoke('status')).audio.phase,'idle');
});
test('shutdown permits status and cancellation but blocks new audio and preference writes',async()=>{
  const f=fixture({isQuitting:()=>true});for(const [channel,payload] of [['voices',{engine:'mac'}],['synthesize',{text:'你好。',requestId:id()}],['transcribe',{audio:wav(),requestId:id()}],['download',{confirmed:true}],['realtime-start',{requestId:id()}],['preferences',{patch:{rate:1.2}}]])assert.equal((await f.invoke(channel,payload)).code,'VOICE_QUITTING');
  assert.ok((await f.invoke('status')).preferences);assert.ok((await f.invoke('preferences')).engine);assert.equal((await f.invoke('cancel')).cancelled,false);assert.equal(f.calls.length,0);
});
test('all untrusted engine failures have fixed safe errors and release the owner slot',async()=>{
  const f=fixture();f.options.localAudio.synthesize=async()=>{throw Object.assign(Error('/private/synthetic-secret'),{code:'UNEXPECTED'});};noLeak(await f.invoke('synthesize',{text:'你好。',requestId:id()}));assert.equal((await f.invoke('status')).audio.phase,'idle');
  assert.ok(Array.isArray(await f.invoke('voices',{engine:'mac'})));
});
// 10.4 快捷键事务集成夹具：真实的 createVoiceHotkey + createPreferenceEffects + 音频桥，
// fake 平台可注入「拒绝新键」「释放旧键时抢占」「持久化失败」等对抗行为。
function hotkeyFixture({reject=new Set(),stealOnRelease=false,failSet=false,broadcastThrows=false,throwOnUnregister=false,appHotkey='Ctrl+App',startDisabled=false}={}){
  const handlers=new Map();
  const registered=new Map();let stolen=0;
  const voicePressed={count:0},appPressed={count:0},thief=()=>{};
  const globalShortcut={
    register:(acc,fn)=>{if(registered.has(acc)||reject.has(acc))return false;registered.set(acc,fn);return true;},
    unregister:acc=>{
      if(throwOnUnregister)throw new Error('synthetic unregister failure');
      registered.delete(acc);
      if(stealOnRelease){registered.set(acc,thief);stolen++;}
    }};
  const storeData={...DEFAULT_VOICE_PREFERENCES,shortcut:'Alt+Space',shortcutEnabled:!startDisabled};
  const store={get:()=>({...storeData}),
    set:patch=>{
      if(failSet)throw Object.assign(new Error('disk gone'),{code:'VOICE_PREFERENCES_STORAGE'});
      const next={...storeData,...patch};if(!validVoicePreferences(next))throw Object.assign(new Error('bad'),{code:'VOICE_PREFERENCES_INVALID'});
      Object.assign(storeData,next);return {...storeData};},
    getWarning:()=>null};
  const hotkey=createVoiceHotkey({globalShortcut,preferences:store,onVoiceHotkey:()=>voicePressed.count++,onAppHotkey:()=>appPressed.count++,getAppHotkey:()=>appHotkey,log:()=>{}});
  hotkey.register(); // 启动期全量注册，建立真实状态
  createVoiceAudioBridge({handle:(name,fn)=>handlers.set(name,fn),getOwner:e=>'desktop:'+e.id,getSender:()=>({send:()=>{}}),
    preferences:store,
    localAudio:{listVoices:async engine=>[{id:'x',name:'x',locale:'zh-CN',gender:'unknown',engine}],synthesize:async()=>{throw Object.assign(new Error('off'),{code:'VOICE_AUDIO_FAILED'});}},
    whisper:{transcribe:async()=>'x'},whisperAvailable:()=>true,
    download:{getState:()=>({phase:'idle',bytes:0,total:574041195}),start:async()=>({phase:'ready',bytes:574041195,total:574041195}),cancel:async()=>({phase:'cancelled',bytes:0,total:574041195})},
    beforeListen:async()=>{},startRealtime:async()=>true,stopRealtime:async()=>({text:''}),getSecrets:()=>[],claim:()=>()=>{},
    onPreferences:createPreferenceEffects({registerHotkey:()=>hotkey.register(),changeVoiceShortcut:(next,write)=>hotkey.changeVoiceShortcut(next,write),
      broadcast:()=>{if(broadcastThrows)throw new Error('synthetic broadcast failure');}}),
    isQuitting:()=>false});
  return {registered,storeData,voicePressed,appPressed,handlers,
    invoke:(name,payload)=>handlers.get('voice-audio:'+name)({id:1},payload),
    get stolen(){return stolen;}};
}
test('shortcut change reserves the new key first and releases the old only after commit (10.4)',async()=>{
  const h=hotkeyFixture();
  const result=await h.invoke('preferences',{patch:{shortcut:'Ctrl+J'}});
  assert.equal(result.code,undefined);assert.equal(result.shortcut,'Ctrl+J');
  assert.equal(h.storeData.shortcut,'Ctrl+J');
  assert.equal(h.registered.has('Alt+Space'),false); // 旧键在提交成功后才释放
  assert.equal(h.registered.has('Ctrl+App'),true); // 主窗口键不受影响
  h.registered.get('Ctrl+J')();assert.equal(h.voicePressed.count,1); // 新键绑定语音处理
  h.registered.get('Ctrl+App')();assert.equal(h.appPressed.count,1);
});
test('platform that rejects the new key and would steal the old one leaves binding and prefs intact (10.4)',async()=>{
  const h=hotkeyFixture({reject:new Set(['Ctrl+Q']),stealOnRelease:true});
  const result=await h.invoke('preferences',{patch:{shortcut:'Ctrl+Q'}});
  assert.equal(result.code,'VOICE_HOTKEY_CONFLICT');assert.equal(result.error,'这个快捷键被占用了，请换一个');
  assert.equal(h.storeData.shortcut,'Alt+Space'); // 偏好未变
  assert.equal(h.registered.has('Ctrl+Q'),false);
  h.registered.get('Alt+Space')();assert.equal(h.voicePressed.count,1); // 旧回调仍然在册
  assert.equal(h.stolen,0); // 旧键从未被释放，抢占者没有机会
});
test('failed persistence rolls back the reserved key and keeps the old binding (10.4)',async()=>{
  const h=hotkeyFixture({failSet:true});
  const result=await h.invoke('preferences',{patch:{shortcut:'Ctrl+Q'}});
  assert.equal(result.code,'VOICE_PREFERENCES_STORAGE');
  assert.equal(h.storeData.shortcut,'Alt+Space');
  assert.equal(h.registered.has('Ctrl+Q'),false); // 保留的新键已注销
  h.registered.get('Alt+Space')();assert.equal(h.voicePressed.count,1);
});
test('an unexpected effects failure after commit cannot leave persisted-but-unregistered config (10.4)',async()=>{
  const h=hotkeyFixture({broadcastThrows:true});
  const result=await h.invoke('preferences',{patch:{shortcut:'Ctrl+J'}});
  assert.notEqual(result.code,undefined); // 异常如实上报
  assert.equal(h.storeData.shortcut,'Ctrl+J'); // 提交已原子完成
  assert.equal(h.registered.has('Ctrl+J'),true); // 新键保持注册：不存在已持久化却未注册的状态
});
test('releasing the old key may fail unexpectedly yet the new key stays registered (10.4)',async()=>{
  const h=hotkeyFixture({throwOnUnregister:true});
  const result=await h.invoke('preferences',{patch:{shortcut:'Ctrl+J'}});
  assert.equal(result.code,undefined);
  assert.equal(h.storeData.shortcut,'Ctrl+J');
  assert.equal(h.registered.has('Ctrl+J'),true);
});
test('disabling releases only after commit; a failed re-enable keeps the old state (10.4)',async()=>{
  const h=hotkeyFixture();
  const off=await h.invoke('preferences',{patch:{shortcutEnabled:false}});
  assert.equal(off.code,undefined);assert.equal(h.storeData.shortcutEnabled,false);
  assert.equal(h.registered.has('Alt+Space'),false);assert.equal(h.registered.has('Ctrl+App'),true);
  const ok=await h.invoke('preferences',{patch:{shortcutEnabled:true}});
  assert.equal(ok.code,undefined);assert.equal(h.storeData.shortcutEnabled,true);
  h.registered.get('Alt+Space')();assert.equal(h.voicePressed.count,1);
  const occupied=hotkeyFixture({reject:new Set(['Alt+Space']),startDisabled:true});
  const on=await occupied.invoke('preferences',{patch:{shortcutEnabled:true}});
  assert.equal(on.code,'VOICE_HOTKEY_CONFLICT');
  assert.equal(occupied.storeData.shortcutEnabled,false); // 保持关闭
  assert.equal(occupied.registered.has('Alt+Space'),false);
});
test('voice shortcut taking the app key yields the app binding and restores it on failure (10.4)',async()=>{
  const h=hotkeyFixture();
  const result=await h.invoke('preferences',{patch:{shortcut:'Ctrl+App'}});
  assert.equal(result.code,undefined);assert.equal(h.storeData.shortcut,'Ctrl+App');
  h.registered.get('Ctrl+App')();assert.equal(h.voicePressed.count,1);assert.equal(h.appPressed.count,0); // 同键语音优先
  const failed=hotkeyFixture({failSet:true});
  const bad=await failed.invoke('preferences',{patch:{shortcut:'Ctrl+App'}});
  assert.equal(bad.code,'VOICE_PREFERENCES_STORAGE');
  failed.registered.get('Ctrl+App')();assert.equal(failed.appPressed.count,1);assert.equal(failed.voicePressed.count,0); // 应用键已恢复
  assert.equal(failed.storeData.shortcut,'Alt+Space');
  failed.registered.get('Alt+Space')();assert.equal(failed.voicePressed.count,1); // 旧语音键原状
});
test('concurrent changes serialize: conflicting pair stays intact, sequential pair applies in order (10.4)',async()=>{
  const h=hotkeyFixture({reject:new Set(['Ctrl+1','Ctrl+2'])});
  const [a,b]=await Promise.all([h.invoke('preferences',{patch:{shortcut:'Ctrl+1'}}),h.invoke('preferences',{patch:{shortcut:'Ctrl+2'}})]);
  assert.equal(a.code,'VOICE_HOTKEY_CONFLICT');assert.equal(b.code,'VOICE_HOTKEY_CONFLICT');
  assert.equal(h.storeData.shortcut,'Alt+Space');
  h.registered.get('Alt+Space')();assert.equal(h.voicePressed.count,1);
  const seq=hotkeyFixture();
  const [x,y]=await Promise.all([seq.invoke('preferences',{patch:{shortcut:'Ctrl+1'}}),seq.invoke('preferences',{patch:{shortcut:'Ctrl+2'}})]);
  assert.equal(x.code,undefined);assert.equal(y.code,undefined);
  assert.equal(seq.storeData.shortcut,'Ctrl+2');
  seq.registered.get('Ctrl+2')();assert.equal(seq.voicePressed.count,1);
  assert.equal(seq.registered.has('Ctrl+1'),false);
});
test('same-key submission is a no-op with no register/unregister churn (10.4)',async()=>{
  const h=hotkeyFixture();
  const before=new Map(h.registered);
  const result=await h.invoke('preferences',{patch:{shortcut:'Alt+Space'}});
  assert.equal(result.code,undefined);
  assert.equal(h.registered.size,before.size);
  for(const [acc,fn] of before)assert.equal(h.registered.get(acc),fn); // 处理器引用原封不动
});
test('non-hotkey preference changes persist without touching registered keys (10.4)',async()=>{
  const h=hotkeyFixture();
  const result=await h.invoke('preferences',{patch:{rate:1.5,orbSize:'medium'}});
  assert.equal(result.code,undefined);assert.equal(result.rate,1.5);assert.equal(result.orbSize,'medium');
  assert.deepEqual([...h.registered.keys()].sort(),['Alt+Space','Ctrl+App']);
});
