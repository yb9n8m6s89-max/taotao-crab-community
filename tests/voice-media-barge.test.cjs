'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const bargeFile=path.join(__dirname,'../src/renderer/voice-barge.js');
const mediaFile=path.join(__dirname,'../src/renderer/voice-media.js');
const Media=require(mediaFile),Barge=require(bargeFile);
const pcm16=bytes=>Array.from({length:bytes.length/2},(_,i)=>new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getInt16(i*2,true));
const wavSamples=audio=>pcm16(new Uint8Array(audio.buffer,audio.byteOffset+44,audio.byteLength-44));
const ramp=(n,rate=48000)=>Float32Array.from({length:n},(_,i)=>(i%rate)/rate*2-1); // full-scale 1Hz saw at any rate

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
  let time=0,nextId=0;const timers=new Map(),frames=new Map(),contexts=[],audios=[],streams=[],urls=new Set(),revoked=[],levels=[],errors=[];
  const makeStream=()=>{const tracks=[new Events(),new Events()];for(const track of tracks){track.stops=0;track.stop=()=>track.stops++;track.getSettings=()=>({echoCancellation:true});}const stream={getTracks:()=>tracks,getAudioTracks:()=>tracks};streams.push(stream);return stream;};
  class Node{
    constructor(kind){this.kind=kind;this.connections=[];this.disconnected=false;this.gain={value:1};this.fftSize=8;this.frequencyBinCount=4;}
    connect(node){this.connections.push(node);return node;}
    disconnect(){this.connections=[];this.disconnected=true;}
    getFloatTimeDomainData(array){array.set(extra.timeData?extra.timeData():new Float32Array(array.length).fill(0.25));}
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
    resume(){return Promise.resolve();}
    close(){this.closed=true;return Promise.resolve();}
  }
  class Audio extends Events{
    constructor(){super();this.src='';this.paused=false;this.loads=0;audios.push(this);}
    play(){return Promise.resolve();}
    pause(){this.paused=true;}
    removeAttribute(name){if(name==='src')this.src='';}
    load(){this.loads++;}
  }
  const options={navigator:{mediaDevices:{getUserMedia:()=>Promise.resolve(makeStream())}},
    AudioContext:Context,Audio,Blob,URL:{createObjectURL:()=>{const url='blob:synthetic/'+ ++nextId;urls.add(url);return url;},revokeObjectURL:url=>{urls.delete(url);revoked.push(url);}},
    requestAnimationFrame:fn=>{const id=++nextId;frames.set(id,fn);return id;},cancelAnimationFrame:id=>frames.delete(id),
    timers:{setTimeout:(fn,delay)=>{const id=++nextId;timers.set(id,{fn,at:time+delay});return id;},clearTimeout:id=>timers.delete(id)},now:()=>time,
    onLevel:level=>levels.push(level),onError:error=>errors.push(error),features:Barge.features,...extra.options};
  const media=Media.create(options);
  return {media,contexts,audios,streams,urls,revoked,levels,errors,requests:[],frames,timers,makeStream,contexts:contexts,
    frame(){const entries=[...frames];frames.clear();for(const [,fn] of entries)fn(time);},
    advance(ms){time+=ms;for(const [id,timer] of [...timers])if(timer.at<=time){timers.delete(id);timer.fn();}},
    feed(samples){const processor=contexts.at(-1).nodes.find(n=>n.kind==='processor');assert.ok(processor,'processor expected');
      const output=new Float32Array(samples.length).fill(1);processor.onaudioprocess?.({inputBuffer:{numberOfChannels:1,getChannelData:()=>samples},outputBuffer:{numberOfChannels:1,getChannelData:()=>output}});return output;},
    assertClean(){assert.equal(urls.size,0);assert.equal(timers.size,0);assert.equal(frames.size,0);
      for(const ctx of contexts){assert.equal(ctx.closed,true);assert.ok(ctx.nodes.every(n=>n.disconnected));}
      for(const stream of streams)assert.ok(stream.getTracks().every(t=>t.stops>0));for(const audio of audios)assert.equal(audio.listenerCount,0);}
  };
}
const audioBytes=()=>new Uint8Array([82,73,70,70,0,0,0,0]);

test('UMD modules load together in a browser-like sandbox and share the production feature',()=>{
  const context={console,Float32Array,Float64Array,Uint8Array,Int16Array,DataView,ArrayBuffer,Error,Math,Number,Object,Set,Promise,
    performance:{now:()=>0}};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(bargeFile,'utf8'),context);
  vm.runInContext(fs.readFileSync(mediaFile,'utf8'),context);
  assert.equal(typeof context.VoiceBarge.features,'function');
  assert.equal(typeof context.VoiceMedia.create,'function');
  // Real create() flow: the production speech metric comes from VoiceBarge.features.
  const created=context.VoiceMedia.create({performance:{now:()=>0},requestAnimationFrame:fn=>0,cancelAnimationFrame:()=>{},
    timers:{setTimeout:()=>0,clearTimeout:()=>{}},navigator:{mediaDevices:{getUserMedia:()=>Promise.resolve({getTracks:()=>[]})}},
    AudioContext:class{constructor(){this.sampleRate=16000;this.destination={};}createMediaStreamSource(){return {connect(){},disconnect(){}};}
      createAnalyser(){return {connect(){},disconnect(){},fftSize:1024,frequencyBinCount:512,getFloatTimeDomainData(a){a.fill(0.5);},getFloatFrequencyData(a){a.fill(-Infinity);}};}
      createGain(){return {connect(){},disconnect(){},gain:{value:1}};}createScriptProcessor(){return {connect(){},disconnect(){},onaudioprocess:null};}
      resume(){return Promise.resolve();}close(){return Promise.resolve();}},Audio:class{addEventListener(){}removeEventListener(){}}});
  assert.equal(typeof created.promoteMonitor,'function');
  assert.equal(typeof created.attachCapture,'function');
  assert.equal(created.promoted(),false);
});

test('monitor tap streams 16k PCM16 chunks and never records a WAV',async()=>{
  const h=fakeMedia(),chunks=[];let started=false;
  const playing=h.media.play({bytes:audioBytes(),mime:'audio/wav',onStart:()=>started=true});
  await flush();h.audios[0].emit('playing');h.frame();
  await h.media.startMicrophone({record:false,monitorDuringPlayback:true,tap:true,reserveMs:1500,
    onChunk:chunk=>chunks.push(chunk)});
  const fed=ramp(4800); // 100ms at 48k
  h.feed(fed);
  assert.equal(chunks.length,1,'one 100ms block → one 16k chunk');
  assert.equal(chunks[0].length,1600*2,'100ms at 16k mono = 1600 PCM16 samples');
  const result=h.media.stopMicrophone();
  assert.equal(result.audio,undefined,'monitor mode records nothing');
  assert.ok(chunks.flat().every(v=>v!==0));
  h.audios[0].emit('ended');await playing;h.assertClean();
});

test('capture bytes: promoted output equals the whole-input recording, split blocks included',async()=>{
  // Exact byte comparison: ramp through one push vs many pushes, and flush vs local WAV.
  const whole=Media.createPCMCapture({sampleRate:48000,maxDurationMs:60000,maxBytes:10*1024*1024});
  const signal=ramp(96000); // 2s at 48k → 32000 samples at 16k
  const one=whole.push(signal);
  assert.equal(one.length,32000*2);
  const split=Media.createPCMCapture({sampleRate:48000,maxDurationMs:60000,maxBytes:10*1024*1024});
  const pieces=[];
  for(let i=0;i<signal.length;i+=1009)pieces.push(split.push(signal.subarray(i,Math.min(signal.length,i+1009))));
  assert.equal(split.push.length>=0,true);
  const splitBytes=Buffer.concat(pieces.map(p=>Buffer.from(p)));
  assert.deepEqual(Buffer.from(one),splitBytes,'block boundaries must not change the PCM stream');
  // Exact expected bytes: box integration of the ramp (average per 3 input samples).
  const expected=[];let sum=0,ticks=0;
  for(const raw of signal){const value=Math.max(-1,Math.min(1,raw));sum+=value;ticks++;
    if(ticks===3){expected.push(Math.round(Math.max(-1,Math.min(1,sum/3))*(sum/3<0?32768:32767)));sum=0;ticks=0;}}
  assert.deepEqual(pcm16(one),expected,'every sample matches the fractional box integration');
  // finish() returns the same bytes inside a WAV.
  const finished=whole.finish();
  assert.deepEqual(wavSamples(finished.audio),expected);
  assert.ok(finished.durationMs>1900&&finished.durationMs<2100);
});

test('promote keeps the reserved prefix and attachCapture flushes it before live chunks',async()=>{
  const h=fakeMedia(),chunks=[];let started=false;
  const playing=h.media.play({bytes:audioBytes(),mime:'audio/wav',onStart:()=>started=true});
  await flush();h.audios[0].emit('playing');h.frame();
  await h.media.startMicrophone({record:false,monitorDuringPlayback:true,reserveMs:1500});
  const prefix=ramp(72000); // 1.5s at 48k
  h.feed(prefix);
  // Tail of the ring (last 1.5s) — feed exactly capacity so ring == prefix.
  assert.equal(h.media.promoteMonitor(),true);
  assert.equal(h.media.promoted(),true);
  h.media.stopPlayback(); // promoted capture survives
  await flush();
  h.feed(ramp(4800)); // 100ms live after promotion
  assert.equal(h.media.attachCapture(chunk=>chunks.push(chunk)),true);
  await flush();h.feed(ramp(4800)); // live chunk after attach
  const flushed=Buffer.concat(chunks.slice(0,-1)),live=chunks.at(-1);
  assert.equal(live.length,1600*2,'live block arrives after the flush');
  const result=h.media.stopMicrophone();
  const samples=wavSamples(result.audio);
  // WAV = flushed content (prefix ring 1.5s + first live block) + post-attach live block.
  assert.equal(samples.length,25600+1600,'wav holds flush + both live blocks');
  assert.deepEqual(samples.slice(0,flushed.length/2),pcm16(flushed));
  assert.deepEqual(samples.slice(samples.length-1600),pcm16(live));
  h.audios[0].emit('ended');await playing.catch(()=>{});h.assertClean();
});

test('stopPlayback leaves a promoted capture running and closes a plain monitor',async()=>{
  const h=fakeMedia();
  const playing=h.media.play({bytes:audioBytes(),mime:'audio/wav'});await flush();h.audios[0].emit('playing');h.frame();
  await h.media.startMicrophone({record:false,monitorDuringPlayback:true,reserveMs:1500});
  assert.equal(h.media.promoteMonitor(),true);
  h.media.stopPlayback();await playing.catch(()=>{});
  h.feed(ramp(4800)); // still capturing
  assert.equal(h.media.stopMicrophone().audio.length>44,true);
  // Plain monitor: playback end closes it (unchanged behaviour).
  const playing2=h.media.play({bytes:audioBytes(),mime:'audio/wav'});await flush();h.audios[1].emit('playing');h.frame();
  await h.media.startMicrophone({record:false,monitorDuringPlayback:true});
  h.audios[1].emit('ended');await playing2;
  assert.equal(h.media.promoted(),false);
  h.assertClean();
});

test('validation matrix: tap/reserve only with playback monitors, promote/attach guarded',async()=>{
  const h=fakeMedia();
  await assert.rejects(h.media.startMicrophone({record:true,tap:true}),e=>e.code==='VOICE_MEDIA_INVALID');
  await assert.rejects(h.media.startMicrophone({record:false,monitorExternalPlayback:true,tap:true}),e=>e.code==='VOICE_MEDIA_INVALID');
  await assert.rejects(h.media.startMicrophone({record:false,monitorDuringPlayback:true,reserveMs:3000}),e=>e.code==='VOICE_MEDIA_INVALID');
  await assert.rejects(h.media.startMicrophone({record:false,onChunk:()=>{}}),e=>e.code==='VOICE_MEDIA_INVALID');
  assert.equal(h.media.promoteMonitor(),false,'nothing to promote yet');
  assert.equal(h.media.attachCapture(()=>{}),false);
  assert.throws(()=>h.media.attachCapture('x'),e=>e.code==='VOICE_MEDIA_INVALID');
  const playing=h.media.play({bytes:audioBytes(),mime:'audio/wav'});await flush();h.audios[0].emit('playing');h.frame();
  const plain=h.media.startMicrophone({record:false,monitorDuringPlayback:true});
  plain.catch(()=>{});
  await plain;
  assert.equal(h.media.promoteMonitor(),true);
  assert.equal(h.media.promoteMonitor(),false,'already promoted');
  h.media.dispose();await flush();h.audios[0].emit('ended');await playing.catch(()=>{});h.assertClean();
});

test('cancel and normal cleanup wipe the capture bytes entirely',async()=>{
  const h=fakeMedia();
  const playing=h.media.play({bytes:audioBytes(),mime:'audio/wav'});await flush();h.audios[0].emit('playing');h.frame();
  await h.media.startMicrophone({record:false,monitorDuringPlayback:true,reserveMs:1500});
  h.feed(ramp(72000));
  const cancelled=h.media.cancelMicrophone();
  if(cancelled)cancelled.catch(()=>{});
  // After cancellation the reserved ring cannot be promoted (bytes wiped with the job).
  await flush();
  assert.equal(h.media.promoteMonitor(),false);
  h.audios[0].emit('ended');await playing.catch(()=>{});h.assertClean();
});

test('capture honours recording byte limits',async()=>{
  const capture=Media.createPCMCapture({sampleRate:48000,maxDurationMs:60000,maxBytes:200});
  assert.throws(()=>capture.push(ramp(96000)),e=>e.code==='VOICE_AUDIO_LIMIT');
  // The buffer is wiped after the limit failure.
  assert.throws(()=>capture.finish(),e=>e.code==='VOICE_MEDIA_CANCELLED');
});
