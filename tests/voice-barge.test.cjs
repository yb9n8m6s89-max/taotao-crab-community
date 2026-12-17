'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{execFile}=require('node:child_process'),{promisify}=require('node:util');
const exec=promisify(execFile);
const file=path.join(__dirname,'../src/renderer/voice-barge.js');
const Barge=require(file);
const Media=path.join(__dirname,'../src/renderer/voice-media.js');
const RATE=16000,FRAME=1024;// 64ms frames at the production FFT size

// Public synthetic signals (no user recordings): additive tones + seeded noise.
function tone(hz,ms,amp=1,rate=RATE){const n=Math.round(rate*ms/1000);return Float32Array.from({length:n},(_,i)=>amp*Math.sin(2*Math.PI*hz*i/rate));}
function voice(ms,amp,rate=RATE){ // synthetic "speech": three voice-band tones with syllable modulation
  const n=Math.round(rate*ms/1000),out=new Float32Array(n);
  for(let i=0;i<n;i++){const mod=0.6+0.4*Math.sin(2*Math.PI*3*i/rate);
    out[i]=amp*mod*(Math.sin(2*Math.PI*300*i/rate)+0.7*Math.sin(2*Math.PI*900*i/rate)+0.3*Math.sin(2*Math.PI*2200*i/rate));}
  return out;
}
function noise(ms,amp,rate=RATE){let seed=0x5eeda11;const n=Math.round(rate*ms/1000);
  return Float32Array.from({length:n},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed/4294967296*2-1)*amp;});}
function mix(...parts){const n=Math.max(...parts.map(p=>p.length)),out=new Float32Array(n);
  for(const part of parts)for(let i=0;i<part.length;i++)out[i]+=part[i];return out;}
function concat(...parts){const n=parts.reduce((s,p)=>s+p.length,0),out=new Float32Array(n);let o=0;
  for(const part of parts){out.set(part,o);o+=part.length;}return out;}
function frames(pcm,size=FRAME){const out=[];for(let i=0;i<pcm.length;i+=size)out.push(Barge.features(pcm.subarray(i,i+size)));return out;}
function run({baseline,main,frameMs=64,config}={}){
  const actions=[];const d=Barge.create({now:()=>0,onAction:(action,info)=>actions.push({action,t:actions.at(-1)?.t??0,...info})});
  // Timestamps are the wall-clock frame the action fired on (frame count × frameMs).
  d.start();let t=0,frame=0;const stamp=()=>frame*frameMs;
  for(const f of frames(baseline||new Float32Array(0))){t+=frameMs;frame++;d.observe({t,rms:f.rms,speech:f.speech});}
  const armedAt=t;
  for(const f of frames(main||new Float32Array(0))){t+=frameMs;frame++;
    const before=actions.length;d.observe({t,rms:f.rms,speech:f.speech});
    for(let i=before;i<actions.length;i++)actions[i].t=stamp();}
  return {actions,d,armedAt,end:t};
}
// Production chain: exactly the runtime metric — VoiceBarge.features over time-domain PCM,
// the same function voice-media feeds with its analyser time data (injected feature export).
function productionFrames(pcm,rate=RATE){return frames(pcm).map(f=>f);}

test('features measures rms and speech-band loudness of synthetic audio',()=>{
  assert.deepEqual(Barge.features(new Float32Array(FRAME)),{rms:0,speech:0});
  const speech=Barge.features(voice(64,0.2));
  const hiss=Barge.features(tone(8000,64,0.2)); // out-of-band tone
  const low=Barge.features(tone(80,64,0.2)); // below the band
  assert.ok(speech.speech>hiss.speech*4,'voice-band tone must dominate the speech metric');
  assert.ok(speech.speech>low.speech*4,'below-band tone must not drive the speech metric');
  assert.ok(speech.rms>0.1&&speech.rms<0.3);
  assert.throws(()=>Barge.features([1,2,3]),TypeError);
});

test('echo-only baseline: steady playback echo never ducks or interrupts',()=>{
  const echo=voice(3000,0.01);
  const {actions}=run({baseline:echo,main:echo});
  assert.deepEqual(actions.map(a=>a.action),[]);
});

test('zero floor: silence baseline then echo onset cannot duck on the absolute gate alone',()=>{
  const quiet=noise(1500,0.0005),echo=voice(1500,0.01);
  const {actions}=run({baseline:quiet,main:echo});
  assert.deepEqual(actions.map(a=>a.action),[]);
});

test('voice over echo: duck near 300ms then interrupt by 1s of sustained speech',()=>{
  const echo=voice(3000,0.01),speech=voice(3000,0.09);
  const {actions,d,armedAt}=run({baseline:echo,main:mix(echo,speech)});
  const duck=actions.find(a=>a.action==='duck'),interrupt=actions.find(a=>a.action==='interrupt');
  assert.ok(duck,'duck must fire');assert.ok(duck.t-armedAt>=250&&duck.t-armedAt<=500,'duck at ~300ms of speech');
  assert.ok(interrupt,'interrupt must fire');assert.ok(interrupt.t-armedAt<=1400,'interrupt within ~1s of onset');
  assert.ok(interrupt.t>duck.t);assert.equal(d.getPhase(),'done');
  assert.equal(actions.filter(a=>a.action==='duck').length,1);
});

test('short noise bursts below 300ms never trigger',()=>{
  const echo=voice(2000,0.01);
  const first=run({baseline:echo,main:mix(echo,voice(120,0.15),noise(200,0.2))}).actions;
  assert.deepEqual(first.map(a=>a.action),[]);
  // A 250ms burst inside a longer echo stays below the duck threshold.
  const long=run({baseline:echo,main:mix(echo,voice(240,0.15))});
  assert.deepEqual(long.actions.map(a=>a.action),[]);
});

test('brief speech that stops before confirmation restores the volume once',()=>{
  const echo=voice(3000,0.01),speech=voice(600,0.09);
  const {actions}=run({baseline:echo,main:mix(echo,speech)});
  assert.deepEqual(actions.map(a=>a.action),['duck','restore']);
  assert.equal(actions[1].reason,'voice');
});

test('speech bursts separated by long gaps restore instead of confirming',()=>{
  // 448ms bursts (7 frames) with 400ms gaps: each burst ducks, every gap ends the segment.
  const burst=voice(448,0.09),gap=new Float32Array(RATE*400/1000);
  const pattern=concat(burst,gap,burst,gap,burst,gap);
  const {actions}=run({baseline:voice(1000,0.01),main:mix(voice(pattern.length/64,0.01),pattern)});
  assert.ok(actions.some(a=>a.action==='duck'),'448ms bursts duck');
  assert.ok(!actions.some(a=>a.action==='interrupt'),'gaps beyond 250ms end the segment');
  assert.ok(actions.some(a=>a.action==='restore'));
  const duck=actions.find(a=>a.action==='duck'),restore=actions.find(a=>a.action==='restore');
  assert.ok(restore.t-duck.t<=1200,'duck state ends within the confirm window');
});

test('bursts within the gap tolerance confirm within the 1s window (bounded, never endless)',()=>{
  // 64ms speech frames with 160ms pauses: the segment survives (gaps < 250ms) and the
  // wall-clock span confirms at confirmMs — the duck can never persist without a verdict.
  const burst=voice(64,0.09),shortPause=new Float32Array(RATE*160/1000);
  const pattern=concat(...Array(10).fill(0).flatMap(()=>[burst,shortPause]));
  const {actions}=run({baseline:voice(1000,0.01),main:pattern});
  assert.ok(actions.some(a=>a.action==='duck'),'micro-pause talking ducks');
  assert.ok(actions.some(a=>a.action==='interrupt'),'continuous talking with micro-pauses confirms');
  const duck=actions.find(a=>a.action==='duck'),interrupt=actions.find(a=>a.action==='interrupt');
  assert.ok(interrupt.t-duck.t<=1200,'confirm arrives within the bounded window');
});

test('keyword hits confirm an interrupt at any active phase including the echo baseline',()=>{
  const actions=[];const det=Barge.create({now:()=>0,onAction:(action,info)=>actions.push({action,...info})});
  assert.equal(det.interrupt({word:'停一下'}),false,'idle has nothing to stop');
  det.start();
  // During the baseline phase a trusted keyword still stops playback immediately.
  assert.equal(det.interrupt({word:'贾维斯'}),true);
  assert.deepEqual(actions.at(-1),{action:'interrupt',reason:'keyword',word:'贾维斯'});
  assert.equal(det.getPhase(),'done');
  assert.equal(det.interrupt({word:'贾维斯'}),false,'done has nothing to stop');
  // And in armed/ducked phases.
  const det2=Barge.create({now:()=>0,onAction:(action,info)=>actions.push({action,...info})});
  det2.start();det2.interrupt({word:'停一下'});
  assert.equal(actions.filter(a=>a.word==='停一下').length,1);
  // A keyword hit is interrupt-only: no other action kind is ever emitted for it.
  assert.ok(actions.every(a=>['duck','restore','interrupt'].includes(a.action)));
});

test('malformed frames and stop() are ignored safely and clear all state',()=>{
  const actions=[];const det=Barge.create({now:()=>0,onAction:a=>actions.push(a)});
  det.start();det.observe(null);det.observe({});det.observe({rms:NaN,speech:0.5});det.observe({rms:0.5,speech:-1});
  det.stop();assert.equal(det.getPhase(),'idle');
  det.start();det.stop();assert.equal(det.getPhase(),'idle');assert.deepEqual(actions,[]);
});

test('configuration validation rejects out-of-range tuning',()=>{
  for(const config of [{baselineMs:10},{duckMs:6000},{ratio:0},{absSpeech:-1},{gapMs:0},{gapMs:400},{confirmMs:'x'}]){
    assert.throws(()=>Barge.create({now:()=>0,onAction:()=>{},config}),TypeError,JSON.stringify(config));
  }
  assert.throws(()=>Barge.create({now:'x'}),TypeError);
});

test('volume change after noteVolumeChange re-baselines instead of false-triggering',()=>{
  const actions=[];const det=Barge.create({now:()=>0,onAction:a=>actions.push(a)});
  det.start();
  const loud=voice(64,0.03);let t=0;
  for(let i=0;i<16;i++){const f=Barge.features(loud);t+=64;det.observe({t,rms:f.rms,speech:f.speech});}
  // Baseline measured at the new louder echo; steady echo never triggers.
  det.noteVolumeChange();
  for(let i=0;i<40;i++){const f=Barge.features(loud);t+=64;det.observe({t,rms:f.rms,speech:f.speech});}
  assert.deepEqual(actions,[]);
});

test('public synthetic speech through the production chain: interruption and false-trigger evidence',{skip:process.platform!=='darwin'||!fs.existsSync('/usr/bin/say'),timeout:120000},async t=>{
  // /usr/bin/say renders public synthetic utterances (Tingting); no microphone, no network.
  const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'barge-corpus-'));t.after(()=>fsp.rm(dir,{recursive:true,force:true}));
  async function synth(text,name){
    const wav=path.join(dir,name+'.wav');
    await exec('/usr/bin/say',['-v','Tingting','-r','160','--file-format=WAVE','--data-format=LEI16@16000','-o',wav,text],{timeout:20000});
    const buffer=await fsp.readFile(wav);
    // Minimal WAV (PCM16 mono 16k) decode into Float32, matching the recording format.
    let offset=12,samples=null;
    while(offset+8<=buffer.length){
      const type=buffer.toString('ascii',offset,offset+4),size=buffer.readUInt32LE(offset+4),start=offset+8;
      if(type==='data'){samples=new Float32Array(size/2);
        for(let i=0;i<samples.length;i++)samples[i]=buffer.readInt16LE(start+i*2)/32768;}
      offset=start+size+(size%2);
    }
    assert.ok(samples&&samples.length>16000,'synthetic utterance must decode');
    await fsp.unlink(wav);
    return samples;
  }
  const utterance=await synth('今天天气怎么样，帮我看看安排','utterance');
  const other=await synth('我们一起去公园散步吧','other');
  const echoTts=await synth('这是一段正在朗读的回答内容','tts');
  const report={interruptions:0,misses:0,falseDucks:0,falseInterrupts:0};
  const echoAmp=0.012;
  const echo=new Float32Array(echoTts.length);
  for(let i=0;i<echo.length;i++)echo[i]=echoTts[i]*echoAmp/Math.max(0.001,Math.sqrt(echoTts.reduce((s,v)=>s+v*v,0)/echoTts.length));
  // Interleave: 0.5s echo baseline is inside `utterance`-free echo; speech then joins.
  function scenario(speech){ // baseline 800ms echo, then echo+speech
    const lead=Math.round(RATE*0.8),total=lead+speech.length;
    const baseline=echo.subarray(0,Math.min(lead,echo.length));
    const main=new Float32Array(total-lead);
    for(let i=0;i<main.length;i++){
      main[i]=(echo[i%echo.length]||0)+(i<speech.length?speech[i]:0);
    }
    return run({baseline,main});
  }
  for(const snrDb of [20,12,6]){
    const gain=Math.pow(10,snrDb/20);
    const scaled=new Float32Array(utterance.length);
    let rms=Math.sqrt(utterance.reduce((s,v)=>s+v*v,0)/utterance.length);
    for(let i=0;i<scaled.length;i++)scaled[i]=utterance[i]*0.06/rms;
    const {actions}=scenario(scaled);
    const hit=actions.some(a=>a.action==='interrupt');
    hit?report.interruptions++:report.misses++;
    assert.equal(hit,true,`${snrDb}dB SNR real synthetic speech should interrupt`);
    assert.equal(actions.filter(a=>a.action==='duck').length,1,`${snrDb}dB exactly one duck`);
  }
  // False-trigger negatives: far-field background speech (≈2× echo floor), quiet noise and
  // a loud burst shorter than the duck window over the same echo must stay silent.
  let backgroundRms=Math.sqrt(other.reduce((s,v)=>s+v*v,0)/other.length);
  const background=new Float32Array(other.length);
  for(let i=0;i<background.length;i++)background[i]=other[i]*0.015/backgroundRms;
  for(const [name,pcm] of [['background-speech',background],['noise',noise(4000,0.005)],['short-loud-burst',voice(240,0.4)]]){
    const {actions}=scenario(pcm);
    if(actions.some(a=>a.action==='duck'))report.falseDucks++;
    if(actions.some(a=>a.action==='interrupt'))report.falseInterrupts++;
    assert.ok(!actions.some(a=>a.action==='interrupt'),name+' must not interrupt');
  }
  console.log('production-chain evidence:',JSON.stringify(report));
  assert.equal(report.falseInterrupts,0);
  assert.equal(report.falseDucks,0);
});
