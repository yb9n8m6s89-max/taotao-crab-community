'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const file=path.join(__dirname,'../src/renderer/voice-media.js');
const Media=fs.existsSync(file)?require(file):{};
const pcm=bytes=>Array.from({length:bytes.length/2},(_,i)=>new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getInt16(i*2,true));
test('PCM recorder keeps 48kHz and 44.1kHz output continuous across arbitrary input blocks',()=>{
  assert.equal(typeof Media.createPCMRecorder,'function');
  for(const sampleRate of [48000,44100]){
    const input=Float32Array.from({length:sampleRate},(_,i)=>Math.sin(i*2*Math.PI*440/sampleRate)*0.5);
    const whole=Media.createPCMRecorder({sampleRate}),split=Media.createPCMRecorder({sampleRate});whole.push(input);
    for(let i=0;i<input.length;i+=137)split.push(input.subarray(i,i+137));
    const a=whole.finish(),b=split.finish();assert.deepEqual(a.audio,b.audio);assert.equal(a.audio.length,32044);assert.equal(a.durationMs,1000);
    assert.ok(Math.abs(a.rms-Math.SQRT1_2/2)<1e-6);assert.equal(b.rms,a.rms);
  }
});
test('fractional resampling averages samples and WAV uses mono PCM16 little endian',()=>{
  const recorder=Media.createPCMRecorder({sampleRate:48000});
  const bytes=recorder.push(Float32Array.from([-1,-1,-1,0,0,0,1,1,1]));assert.deepEqual(pcm(bytes),[-32768,0,32767]);
  const result=recorder.finish(),view=new DataView(result.audio.buffer);
  assert.equal(Buffer.from(result.audio.subarray(0,4)).toString(),'RIFF');assert.equal(Buffer.from(result.audio.subarray(8,12)).toString(),'WAVE');
  assert.equal(view.getUint16(20,true),1);assert.equal(view.getUint16(22,true),1);assert.equal(view.getUint32(24,true),16000);assert.equal(view.getUint16(34,true),16);
  assert.deepEqual(pcm(result.audio.subarray(44)),[-32768,0,32767]);assert.ok(bytes.every(v=>v===0));
});
test('record cancellation wipes retained PCM and monitor mode keeps no recording',()=>{
  const recorder=Media.createPCMRecorder({sampleRate:16000}),chunk=recorder.push(new Float32Array(16).fill(0.5));
  assert.ok(chunk.some(v=>v!==0));recorder.cancel();assert.ok(chunk.every(v=>v===0));assert.throws(()=>recorder.finish(),e=>e.code==='VOICE_MEDIA_CANCELLED');
  const monitor=Media.createPCMRecorder({sampleRate:16000,record:false});assert.equal(monitor.push(new Float32Array(1600).fill(0.25)).length,0);
  assert.deepEqual(monitor.finish(),{rms:0.25,durationMs:100});
});
test('recording byte and duration budgets reject before appending and wipe previous chunks',()=>{
  for(const limits of [{maxBytes:50},{maxDurationMs:1}]){
    const recorder=Media.createPCMRecorder({sampleRate:16000,...limits}),held=recorder.push(new Float32Array(2).fill(0.5));
    assert.throws(()=>recorder.push(new Float32Array(160).fill(0.5)),e=>e.code==='VOICE_AUDIO_LIMIT');assert.ok(held.every(v=>v===0));
  }
  assert.throws(()=>Media.createPCMRecorder({sampleRate:48000,maxBytes:20*1024*1024}));
  assert.throws(()=>Media.encodeWav(new Int16Array(6*60*16000)),e=>e.code==='VOICE_AUDIO_LIMIT');
});
test('UMD loads without Node and exposes no automatic media access',()=>{
  const context={Uint8Array,Int16Array,Float32Array,DataView,ArrayBuffer,Error,Math,Number,Object,Set,Promise};
  vm.runInNewContext(fs.readFileSync(file,'utf8'),context);assert.equal(typeof context.VoiceMedia.create,'function');
});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
class Events{
  constructor(){this.listeners=new Map();}
  addEventListener(type,fn){if(!this.listeners.has(type))this.listeners.set(type,new Set());this.listeners.get(type).add(fn);}
  removeEventListener(type,fn){this.listeners.get(type)?.delete(fn);}
  emit(type){for(const fn of [...(this.listeners.get(type)||[])])fn({type});}
  get listenerCount(){return [...this.listeners.values()].reduce((n,s)=>n+s.size,0);}
}
function fakeMedia(extra={}){
  let time=0,nextId=0;const timers=new Map(),frames=new Map(),contexts=[],audios=[],streams=[],urls=new Set(),revoked=[],levels=[],errors=[],requests=[];
  const makeStream=()=>{const tracks=[new Events(),new Events()];for(const track of tracks){track.stops=0;track.stop=()=>track.stops++;track.getSettings=()=>({echoCancellation:true});}const stream={getTracks:()=>tracks,getAudioTracks:()=>tracks};streams.push(stream);return stream;};
  class Node{
    constructor(kind){this.kind=kind;this.connections=[];this.disconnected=false;this.gain={value:1};this.fftSize=8;this.frequencyBinCount=4;}
    connect(node){this.connections.push(node);return node;}
    disconnect(){this.connections=[];this.disconnected=true;}
    getFloatTimeDomainData(array){array.fill(0.25);}
    getFloatFrequencyData(array){array.fill(-Infinity);array[array.length-1]=0;}
  }
  class Context{
    constructor(){this.sampleRate=extra.sampleRate||48000;this.nodes=[];this.destination=new Node('destination');this.closed=false;contexts.push(this);}
    node(kind){const node=new Node(kind);this.nodes.push(node);return node;}
    createMediaStreamSource(){return this.node('microphone');}
    createMediaElementSource(){return this.node('playback');}
    createAnalyser(){return this.node('analyser');}
    createGain(){return this.node('gain');}
    createScriptProcessor(){return this.node('processor');}
    resume(){return extra.resume?extra.resume():Promise.resolve();}
    close(){this.closed=true;return Promise.resolve();}
  }
  class Audio extends Events{
    constructor(){super();this.src='';this.paused=false;this.loads=0;audios.push(this);}
    play(){return extra.play?extra.play(this):Promise.resolve();}
    pause(){this.paused=true;}
    removeAttribute(name){if(name==='src')this.src='';}
    load(){this.loads++;}
  }
  const options={navigator:{mediaDevices:{getUserMedia:constraints=>{requests.push(constraints);return extra.getUserMedia?extra.getUserMedia():Promise.resolve(makeStream());}}},
    AudioContext:Context,Audio,Blob,URL:{createObjectURL:()=>{const url='blob:synthetic/'+ ++nextId;urls.add(url);return url;},revokeObjectURL:url=>{urls.delete(url);revoked.push(url);}},
    requestAnimationFrame:fn=>{const id=++nextId;frames.set(id,fn);return id;},cancelAnimationFrame:id=>frames.delete(id),
    timers:{setTimeout:(fn,delay)=>{const id=++nextId;timers.set(id,{fn,at:time+delay});return id;},clearTimeout:id=>timers.delete(id)},now:()=>time,
    onLevel:level=>levels.push(level),onError:error=>errors.push(error),...extra.options};
  const media=Media.create(options);
  return {media,contexts,audios,streams,urls,revoked,levels,errors,requests,frames,timers,makeStream,
    frame(){const entries=[...frames];frames.clear();for(const [,fn] of entries)fn(time);},
    advance(ms){time+=ms;for(const [id,timer] of [...timers])if(timer.at<=time){timers.delete(id);timer.fn();}},
    feed(samples){const processor=contexts.at(-1).nodes.find(n=>n.kind==='processor');assert.ok(processor);const output=new Float32Array(samples.length).fill(1);processor.onaudioprocess?.({inputBuffer:{numberOfChannels:1,getChannelData:()=>samples},outputBuffer:{numberOfChannels:1,getChannelData:()=>output}});return output;},
    assertClean(){assert.equal(urls.size,0);assert.equal(timers.size,0);assert.equal(frames.size,0);for(const ctx of contexts){assert.equal(ctx.closed,true);assert.ok(ctx.nodes.every(n=>n.disconnected));}for(const stream of streams)assert.ok(stream.getTracks().every(t=>t.stops>0));for(const audio of audios)assert.equal(audio.listenerCount,0);}
  };
}
const audioBytes=()=>new Uint8Array([82,73,70,70,0,0,0,0]);
test('stream playback uses the same analyser, volume and microphone exclusion until actual ended',async()=>{
  const chunks=[],sources=[],StreamSource={isSupported:()=>true,createStreamSource:()=>{const s={ready:Promise.resolve(),append:async b=>chunks.push([...b]),end:async()=>{s.ended=true;},cancel:()=>{s.cancelled=true;}};sources.push(s);return s;}};
  const h=fakeMedia({options:{StreamSource}});await h.media.startMicrophone();let starts=0;
  const stream=h.media.openStream({volume:0.4,onStart:()=>starts++});await stream.ready;assert.ok(h.streams[0].getTracks().every(t=>t.stops>0));
  await stream.append(new Uint8Array([73,68]));h.audios[0].emit('playing');h.frame();assert.equal(starts,1);assert.equal(stream.started,true);assert.equal(h.levels.at(-1).source,'playback');
  h.media.setVolume(0);assert.equal(h.contexts.at(-1).nodes.find(n=>n.kind==='gain').gain.value,0);await stream.end();assert.equal(sources[0].ended,true);
  let done=false;stream.done.then(()=>done=true);await flush();assert.equal(done,false);h.audios[0].emit('ended');await stream.done;assert.equal(done,true);assert.equal(sources[0].cancelled,true);assert.deepEqual(chunks,[[73,68]]);h.assertClean();
});
test('late stream setup after abort cannot start playback or append bytes',async()=>{
  const gate=deferred(),source={ready:gate.promise,append:async()=>{throw Error('late append');},end:async()=>{},cancel(){this.cancelled=true;}};
  const h=fakeMedia({options:{StreamSource:{isSupported:()=>true,createStreamSource:()=>source}}}),abort=new AbortController();
  const stream=h.media.openStream({signal:abort.signal}),done=assert.rejects(stream.done,e=>e.code==='VOICE_MEDIA_CANCELLED');abort.abort();gate.resolve();await done;await assert.rejects(stream.ready,e=>e.code==='VOICE_MEDIA_CANCELLED');await assert.rejects(stream.append(new Uint8Array([1])),e=>e.code==='VOICE_MEDIA_CANCELLED');assert.equal(source.cancelled,true);h.assertClean();
});
test('failed stream setup reports playback failure rather than a successful user cancellation',async()=>{
  const h=fakeMedia({options:{StreamSource:{isSupported:()=>true,createStreamSource:()=>{throw Error('private transport detail');}}}});
  const stream=h.media.openStream();await assert.rejects(stream.ready,e=>e.code==='VOICE_PLAYBACK_FAILED');await assert.rejects(stream.done,e=>e.code==='VOICE_PLAYBACK_FAILED');assert.equal(h.errors.length,1);h.assertClean();
});
test('microphone uses protected constraints, real analyser levels, silent output and WAV at its actual rate',async()=>{
  const h=fakeMedia({sampleRate:44100}),chunks=[];await h.media.startMicrophone({onChunk:chunk=>chunks.push(chunk)});
  assert.deepEqual(h.requests[0],{audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
  assert.ok(h.feed(new Float32Array(4410).fill(0.5)).every(v=>v===0));h.frame();
  assert.equal(h.levels.at(-1).rms,0.25);assert.equal(h.levels.at(-1).level,0.25);assert.equal(h.levels.at(-1).spectrum,1);assert.equal(h.levels.at(-1).source,'microphone');
  const stored=chunks[0].slice();chunks[0].fill(0);const result=h.media.stopMicrophone();
  assert.equal(result.audio.length,3244);assert.equal(result.durationMs,100);assert.equal(result.rms,0.5);assert.deepEqual(result.audio.subarray(44),stored);
  h.assertClean();
});
test('late microphone permissions after cancellation cannot resurrect capture or stop a newer microphone',async()=>{
  const first=deferred();let calls=0;const h=fakeMedia({getUserMedia:()=>++calls===1?first.promise:Promise.resolve(h.makeStream())});
  const pending=h.media.startMicrophone(),rejected=assert.rejects(pending,e=>e.code==='VOICE_MEDIA_CANCELLED');h.media.cancelMicrophone();await rejected;
  await h.media.startMicrophone();const current=h.streams[0],old=h.makeStream();first.resolve(old);await flush();
  assert.ok(old.getTracks().every(t=>t.stops===1));assert.ok(current.getTracks().every(t=>t.stops===0));assert.equal(h.contexts.length,1);
  h.media.dispose();h.assertClean();
});
test('permission and missing device errors are fixed Chinese messages without browser details',async()=>{
  for(const name of ['NotAllowedError','NotFoundError','NotReadableError']){
    const h=fakeMedia({getUserMedia:()=>Promise.reject(Object.assign(Error('synthetic private device path'),{name}))});
    await assert.rejects(h.media.startMicrophone(),e=>/麦克风/.test(e.message)&&!e.message.includes('synthetic'));
    assert.equal(h.errors.length,1);assert.equal(h.errors[0].source,'microphone');h.assertClean();
  }
});
test('microphone wall timeout and device removal cancel recording and release every resource',async()=>{
  for(const reason of ['timeout','ended']){
    const h=fakeMedia({options:{maxDurationMs:10}});await h.media.startMicrophone();h.feed(new Float32Array(30).fill(0.5));
    if(reason==='timeout')h.advance(10);else h.streams[0].getTracks()[0].emit('ended');
    assert.equal(h.errors.length,1);assert.equal(h.media.stopMicrophone().audio,undefined);h.assertClean();
  }
});
test('playback resolves only after ended, uses analyser and frees blobs, events, nodes and timers',async()=>{
  const h=fakeMedia();let started=0,ended=false;const pending=h.media.play({bytes:audioBytes(),mime:'audio/wav',onStart:()=>started++}).then(()=>ended=true);
  await flush();assert.equal(started,0);assert.equal(ended,false);assert.equal(h.urls.size,1);
  h.audios[0].emit('playing');h.audios[0].emit('playing');h.frame();assert.equal(started,1);assert.equal(h.levels.at(-1).source,'playback');
  h.media.setVolume(0);assert.equal(h.contexts[0].nodes.find(n=>n.kind==='gain').gain.value,0);
  h.audios[0].emit('ended');await pending;assert.equal(ended,true);assert.equal(h.audios[0].src,'');h.assertClean();
});
test('playback cancellation rejects and ignores late play promises and events',async()=>{
  const playing=deferred(),h=fakeMedia({play:()=>playing.promise});let starts=0;const abort=new AbortController();
  const pending=h.media.play({bytes:audioBytes(),mime:'audio/mpeg',signal:abort.signal,onStart:()=>starts++});const rejected=assert.rejects(pending,e=>e.code==='VOICE_MEDIA_CANCELLED');
  await flush();const old=h.audios[0];abort.abort();await rejected;playing.resolve();old.emit('playing');old.emit('ended');await flush();
  assert.equal(starts,0);assert.equal(h.errors.length,0);h.assertClean();
});
test('playback decode and play errors use safe errors and dispose all resources',async()=>{
  for(const mode of ['play','error','timeout']){
    const h=fakeMedia({options:{maxDurationMs:10},...(mode==='play'?{play:()=>Promise.reject(Error('synthetic private URL'))}:{})});
    const pending=h.media.play({bytes:audioBytes(),mime:'audio/wav'}),rejected=assert.rejects(pending,e=>!e.message.includes('synthetic'));
    await flush();if(mode==='error')h.audios[0].emit('error');if(mode==='timeout')h.advance(10);
    await rejected;assert.equal(h.errors.length,1);assert.equal(h.errors[0].source,'playback');h.assertClean();
  }
});
test('default capture and playback are mutually exclusive before either makes sound',async()=>{
  const h=fakeMedia();await h.media.startMicrophone();h.feed(new Float32Array(48).fill(0.5));
  const playback=h.media.play({bytes:audioBytes(),mime:'audio/wav'}),rejected=assert.rejects(playback,e=>e.code==='VOICE_MEDIA_CANCELLED');await flush();
  assert.ok(h.streams[0].getTracks().every(t=>t.stops>0));assert.equal(h.contexts[0].closed,true);assert.equal(h.media.stopMicrophone().audio,undefined);
  await h.media.startMicrophone();await rejected;assert.equal(h.audios[0].paused,true);assert.equal(h.urls.size,0);h.media.dispose();h.assertClean();
});
test('explicit playback monitor records no samples or chunks and closes with its playback',async()=>{
  const h=fakeMedia(),playback=h.media.play({bytes:audioBytes(),mime:'audio/wav'});await flush();
  await assert.rejects(h.media.startMicrophone({monitorDuringPlayback:true}),e=>e.code==='VOICE_MEDIA_INVALID');
  await assert.rejects(h.media.startMicrophone({record:false,monitorDuringPlayback:true,onChunk:()=>{}}),e=>e.code==='VOICE_MEDIA_INVALID');
  await h.media.startMicrophone({record:false,monitorDuringPlayback:true});h.frame();h.advance(100);assert.equal(h.urls.size,1);
  const result=h.media.stopMicrophone();assert.equal(result.audio,undefined);assert.equal(result.rms,0.25);assert.equal(result.durationMs,100);
  await h.media.startMicrophone({record:false,monitorDuringPlayback:true});h.audios[0].emit('ended');await playback;h.assertClean();
});
test('dispose cancels pending acquisition and playback; closed instances cannot restart',async()=>{
  const permission=deferred(),h=fakeMedia({getUserMedia:()=>permission.promise});
  const pending=h.media.startMicrophone(),rejected=assert.rejects(pending,e=>e.code==='VOICE_MEDIA_CANCELLED');h.media.dispose();await rejected;
  const old=h.makeStream();permission.resolve(old);await flush();await assert.rejects(h.media.startMicrophone(),e=>e.code==='VOICE_MEDIA_DISPOSED');
  await assert.rejects(h.media.play({bytes:audioBytes(),mime:'audio/wav'}),e=>e.code==='VOICE_MEDIA_DISPOSED');h.assertClean();
});
test('oversized and non-audio playback is rejected before creating objects or opening devices',async()=>{
  const h=fakeMedia({options:{maxBytes:64}});
  await assert.rejects(h.media.play({bytes:new Uint8Array(65),mime:'audio/wav'}),e=>e.code==='VOICE_AUDIO_LIMIT');
  await assert.rejects(h.media.play({bytes:audioBytes(),mime:'text/html'}),e=>e.code==='VOICE_MEDIA_INVALID');
  assert.equal(h.audios.length,0);assert.equal(h.contexts.length,0);assert.equal(h.requests.length,0);
});
test('a permission request which never responds is bounded and its eventual stream is closed',async()=>{
  const permission=deferred(),h=fakeMedia({getUserMedia:()=>permission.promise,options:{maxDurationMs:10}});let reason;
  const pending=h.media.startMicrophone().catch(e=>reason=e);h.advance(10);await flush();
  try{assert.equal(reason?.code,'VOICE_AUDIO_LIMIT');assert.equal(h.errors.length,1);}
  finally{h.media.cancelMicrophone();permission.resolve(h.makeStream());await pending;await flush();h.assertClean();}
});
test('resume failures and throwing chunk consumers stop tracks and do not leak device errors',async()=>{
  for(const mode of ['resume','chunk']){
    const h=fakeMedia(mode==='resume'?{resume:()=>Promise.reject(Error('synthetic context detail'))}:{});
    if(mode==='resume')await assert.rejects(h.media.startMicrophone(),e=>e.code==='VOICE_MIC_FAILED');
    else{await h.media.startMicrophone({onChunk:()=>{throw Error('synthetic consumer detail');}});h.feed(new Float32Array(48));}
    assert.equal(h.errors.length,1);assert.equal(h.errors[0].message.includes('synthetic'),false);h.assertClean();
  }
});
test('cancellation while resuming prevents late levels and late playback start',async()=>{
  for(const mode of ['microphone','playback']){
    const resumed=deferred();let plays=0,starts=0;const h=fakeMedia({resume:()=>resumed.promise,play:()=>{plays++;return Promise.resolve();}});
    const pending=mode==='microphone'?h.media.startMicrophone():h.media.play({bytes:audioBytes(),mime:'audio/wav',onStart:()=>starts++});
    const rejected=assert.rejects(pending,e=>e.code==='VOICE_MEDIA_CANCELLED');await flush();h.media.dispose();await rejected;resumed.resolve();await flush();
    h.frame();h.audios[0]?.emit('playing');assert.equal(plays,0);assert.equal(starts,0);assert.equal(h.levels.length,0);h.assertClean();
  }
});
test('queued animation callbacks after stop cannot publish or schedule another frame',async()=>{
  const h=fakeMedia();await h.media.startMicrophone();const late=[...h.frames.values()][0];h.media.cancelMicrophone();late();assert.equal(h.levels.length,0);h.assertClean();
});
test('stopping playback explicitly also cancels an attached monitor and never retains audio',async()=>{
  const h=fakeMedia(),pending=h.media.play({bytes:audioBytes(),mime:'audio/wav'}),rejected=assert.rejects(pending,e=>e.code==='VOICE_MEDIA_CANCELLED');await flush();
  await h.media.startMicrophone({record:false,monitorDuringPlayback:true});assert.equal(h.contexts.at(-1).nodes.some(n=>n.kind==='processor'),false);
  h.media.stopPlayback();await rejected;assert.equal(h.media.stopMicrophone().audio,undefined);h.assertClean();
});
test('ordinary level-only microphone rejects chunk callbacks and never creates a PCM processor',async()=>{
  const h=fakeMedia();let chunks=0;
  await assert.rejects(h.media.startMicrophone({record:false,onChunk:()=>chunks++}),e=>e.code==='VOICE_MEDIA_INVALID');
  assert.equal(h.requests.length,0);
  await h.media.startMicrophone({record:false});assert.equal(h.contexts[0].nodes.some(n=>n.kind==='processor'),false);
  h.frame();h.advance(100);assert.deepEqual(h.media.stopMicrophone(),{rms:0.25,durationMs:100});assert.equal(chunks,0);h.assertClean();
});
test('external playback monitoring requires explicit nonrecording mode and never creates PCM',async()=>{
  const h=fakeMedia();
  for(const input of [{monitorExternalPlayback:true},{record:false,monitorExternalPlayback:'true'},
    {record:false,monitorExternalPlayback:true,onChunk:()=>{}},{record:false,monitorExternalPlayback:true,monitorDuringPlayback:true}]){
    await assert.rejects(h.media.startMicrophone(input),e=>e.code==='VOICE_MEDIA_INVALID');
  }
  assert.equal(h.requests.length,0);
  const pending=h.media.startMicrophone({record:false,monitorExternalPlayback:true});
  assert.equal(h.media.startMicrophone({record:false,monitorExternalPlayback:true}),pending);await pending;
  assert.equal(h.requests.length,1);assert.equal(h.audios.length,0);assert.equal(h.contexts[0].nodes.some(n=>n.kind==='processor'),false);
  h.frame();assert.equal(h.levels.at(-1).source,'microphone');assert.equal(h.levels.at(-1).rms,0.25);
  assert.equal(h.media.stopExternalMonitor(),true);assert.equal(h.media.stopExternalMonitor(),false);assert.equal(h.media.stopMicrophone().audio,undefined);h.assertClean();
});
test('external monitoring refuses unconfirmed echo cancellation and releases every acquired track',async()=>{
  for(const setting of [false,undefined,'all','throws','missing']){
    let h;h=fakeMedia({getUserMedia:()=>{const stream=h.makeStream();for(const track of stream.getAudioTracks()){
      if(setting==='missing')delete track.getSettings;
      else track.getSettings=()=>{if(setting==='throws')throw Error('private device detail');return {echoCancellation:setting};};
    }return Promise.resolve(stream);}});
    await assert.rejects(h.media.startMicrophone({record:false,monitorExternalPlayback:true}),e=>e.code==='VOICE_ECHO_UNAVAILABLE'&&!e.message.includes('private'));
    assert.equal(h.contexts.length,0);assert.equal(h.errors.length,1);assert.equal(h.errors[0].source,'monitor');h.assertClean();
  }
});
test('internal playback monitoring also requires confirmed echo cancellation without stopping playback',async()=>{
  let h;h=fakeMedia({getUserMedia:()=>{const stream=h.makeStream();stream.getAudioTracks()[1].getSettings=()=>({echoCancellation:false});return Promise.resolve(stream);}});
  const playing=h.media.play({bytes:audioBytes(),mime:'audio/wav'});await flush();
  await assert.rejects(h.media.startMicrophone({record:false,monitorDuringPlayback:true}),e=>e.code==='VOICE_ECHO_UNAVAILABLE');
  assert.equal(h.errors.at(-1).source,'monitor');assert.equal(h.audios[0].paused,false);assert.equal(h.urls.size,1);
  h.audios[0].emit('ended');await playing;h.assertClean();
});
test('external monitoring and its stop cannot steal an ordinary capture or managed playback',async()=>{
  const h=fakeMedia();await h.media.startMicrophone();h.feed(new Float32Array(48).fill(0.5));
  await assert.rejects(h.media.startMicrophone({record:false,monitorExternalPlayback:true}),e=>e.code==='VOICE_MEDIA_BUSY');
  assert.equal(h.media.stopExternalMonitor(),false);assert.ok(h.streams[0].getTracks().every(t=>t.stops===0));
  assert.ok(h.media.stopMicrophone().audio.length>44);
  const playing=h.media.play({bytes:audioBytes(),mime:'audio/wav'});await flush();
  await assert.rejects(h.media.startMicrophone({record:false,monitorExternalPlayback:true}),e=>e.code==='VOICE_MEDIA_BUSY');
  assert.equal(h.media.stopExternalMonitor(),false);assert.equal(h.audios[0].paused,false);h.audios[0].emit('ended');await playing;h.assertClean();
});
test('cancelled external permission requests cannot revive or close a newer ordinary recording',async()=>{
  const permission=deferred();let calls=0;const h=fakeMedia({getUserMedia:()=>++calls===1?permission.promise:Promise.resolve(h.makeStream())});
  const pending=h.media.startMicrophone({record:false,monitorExternalPlayback:true}),rejected=assert.rejects(pending,e=>e.code==='VOICE_MEDIA_CANCELLED');
  assert.equal(h.media.stopExternalMonitor(),true);await rejected;await h.media.startMicrophone();
  const current=h.streams[0],late=h.makeStream();permission.resolve(late);await flush();
  assert.ok(late.getTracks().every(t=>t.stops===1));assert.ok(current.getTracks().every(t=>t.stops===0));
  assert.equal(h.media.stopExternalMonitor(),false);h.feed(new Float32Array(48));assert.ok(h.media.stopMicrophone().audio.length>44);h.assertClean();
});
test('optional interruption monitor permission failure is distinguishable and does not cancel playback',async()=>{
  let h,outcome;const sources=[];
  h=fakeMedia({getUserMedia:()=>Promise.reject(Object.assign(Error('synthetic permission detail'),{name:'NotAllowedError'})),options:{onError:error=>{
    sources.push(error.source);if(error.source!=='monitor')h.media.stopPlayback();
  }}});
  const playing=h.media.play({bytes:audioBytes(),mime:'audio/wav'}).then(()=>outcome='ended',error=>outcome=error.code);await flush();h.audios[0].emit('playing');
  try{
    await assert.rejects(h.media.startMicrophone({record:false,monitorDuringPlayback:true}),error=>error.source==='monitor'&&error.code==='VOICE_MIC_PERMISSION');
    assert.deepEqual(sources,['monitor']);assert.equal(h.audios[0].paused,false);assert.equal(h.urls.size,1);assert.equal(outcome,undefined);
    h.audios[0].emit('ended');await playing;assert.equal(outcome,'ended');h.assertClean();
  }finally{h.media.dispose();await playing;}
});
