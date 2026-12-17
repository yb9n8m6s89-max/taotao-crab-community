'use strict';
// Standalone: the parent passes fixed paths, never audio. Only this process owns PCM.
const fs=require('node:fs'),path=require('node:path'),{spawn:spawnChild}=require('node:child_process');
const {performance}=require('node:perf_hooks');
const ERROR_CODES=new Set(['VOICE_WAKE_FAILED','VOICE_WAKE_PERMISSION','VOICE_WAKE_WORD','VOICE_WAKE_DIAGNOSTIC_FLOOD','VOICE_WAKE_STREAM']);
const MAX_SIGNAL_COUNT=0x7fffffff;
// Beam width for the keyword search. 8 was measured on the frozen synthetic corpus in
// tests/voice-wake-noise.test.cjs + scripts/voice-wake-benchmark.cjs: beam 4 missed keyword
// spoken over an already-running background, the wider path budget recovered those cases with
// no new non-homophone false triggers, and 12 began triggering on distinct near-misses. The
// internal pruning mechanism was not observed, so this is a measured improvement, not a root cause.
const DEFAULT_MAX_ACTIVE_PATHS=8;
function failure(code='VOICE_WAKE_FAILED'){return Object.assign(new Error('本机唤醒运行失败'),{code});}
function keywordTokens(word,tokens,pinyin){
  if(typeof word!=='string'||!/^\p{Script=Han}{2,16}$/u.test(word))throw failure('VOICE_WAKE_WORD');
  const syllables=pinyin(word,{type:'array',toneType:'symbol',toneSandhi:false});
  if(!Array.isArray(syllables)||syllables.length!==Array.from(word).length)throw failure('VOICE_WAKE_WORD');
  const result=[];for(const syllable of syllables){if(typeof syllable!=='string')throw failure('VOICE_WAKE_WORD');const initial=/^(zh|ch|sh|[bpmfdtnlgkhjqxrzcswy])/.exec(syllable)?.[0]||'';for(const part of [initial,syllable.slice(initial.length)])if(part){if(!tokens.has(part))throw failure('VOICE_WAKE_WORD');result.push(part);}}
  if(!result.length)throw failure('VOICE_WAKE_WORD');return result.join(' ')+' @'+word;
}
function makeSpotter(config,{sherpa,pinyin,maxActivePaths=DEFAULT_MAX_ACTIVE_PATHS}={}){
  const tokenFile=path.join(config.modelDirectory,'tokens.txt'),text=fs.readFileSync(tokenFile,'utf8');if(Buffer.byteLength(text)>65536)throw failure();
  const tokens=new Set(text.split(/\r?\n/).filter(Boolean).map(line=>line.trim().split(/\s+/)[0])),keywords=keywordTokens(config.word,tokens,pinyin);
  // Application defaults to tune against real microphones; not upstream recommendations.
  const threshold={low:0.4,normal:0.25,high:0.15}[config.sensitivity];if(threshold===undefined)throw failure();
  const spotter=new sherpa.KeywordSpotter({featConfig:{sampleRate:16000,featureDim:80},modelConfig:{transducer:{encoder:path.join(config.modelDirectory,'encoder.onnx'),decoder:path.join(config.modelDirectory,'decoder.onnx'),joiner:path.join(config.modelDirectory,'joiner.onnx')},tokens:tokenFile,numThreads:1,provider:'cpu',debug:0},keywordsBuf:keywords,keywordsBufSize:Buffer.byteLength(keywords),maxActivePaths,numTrailingBlanks:1,keywordsScore:1,keywordsThreshold:threshold});
  return {spotter,stream:spotter.createStream()};
}
function createStaggeredKws({spotter,stream,word,onDecode=()=>{}}){
  // Two continuous streams avoid the recurring silence-reset window in upstream #3990.
  // Share one model; never restart on a timer or retain/replay PCM. The caller owns samples.
  let primary=stream,secondary=null,remaining=12800,stopped=false;stream=null;
  function stop(){stopped=true;primary=null;secondary=null;spotter=null;remaining=0;}
  function decode(current,samples){
    current.acceptWaveform({sampleRate:16000,samples});
    while(!stopped&&spotter.isReady(current)){
      spotter.decode(current);onDecode();if(stopped)return false;
      if(spotter.getResult(current)?.keyword===word){spotter.reset(current);stop();return true;}
    }
    return false;
  }
  function accept(samples){
    if(stopped||!samples.length)return false;
    const skip=Math.min(remaining,samples.length);remaining-=skip;
    try{
      if(decode(primary,samples))return true;if(stopped)return false;
      if(skip<samples.length){secondary??=spotter.createStream();return decode(secondary,samples.subarray(skip));}
      return false;
    }catch(error){stop();throw error;}
  }
  return {accept,stop};
}
function createBoundedGain(onSamples){
  // Fixed 100ms windows: independent of pipe chunk boundaries, one 6400-byte PCM buffer.
  // This boosts weak input, not SNR: background noise above the floor can also grow.
  const window=new Float32Array(1600);let length=0,stopped=false;
  function stop(){stopped=true;window.fill(0);length=0;}
  function accept(samples){
    if(stopped)return false;
    try{
      // Reject the whole input before emitting any part of a malformed PCM block.
      for(const value of samples)if(!Number.isFinite(value))throw failure();
      for(let offset=0;offset<samples.length&&!stopped;){
        const count=Math.min(samples.length-offset,window.length-length);
        for(let i=0;i<count;i++)window[length+i]=Math.max(-1,Math.min(1,samples[offset+i]));
        length+=count;offset+=count;if(length!==window.length)continue;
        let squares=0,peak=0;for(const value of window){squares+=value*value;peak=Math.max(peak,Math.abs(value));}
        const rms=Math.sqrt(squares/window.length),gain=rms>=.001&&rms<.06?Math.max(1,Math.min(16,.06/rms,.95/peak)):1;
        if(gain!==1)for(let i=0;i<window.length;i++)window[i]*=gain;
        let matched;try{matched=onSamples(window)===true;}finally{window.fill(0);length=0;}
        if(matched){stop();return true;}
      }
      return false;
    }catch(error){stop();throw error;}
  }
  return {accept,stop};
}
async function createWakeWorker(config,{sherpa,pinyin,spawn=spawnChild,emit=()=>{},onEnd=()=>{},now=()=>performance.now(),setTimer=setTimeout,clearTimer=clearTimeout}={}){
  for(const key of ['runtimeDirectory','modelDirectory','captureBin'])if(typeof config?.[key]!=='string'||!path.isAbsolute(config[key])||config[key].includes('\0'))throw failure();
  sherpa??=require(path.join(config.runtimeDirectory,'node_modules/sherpa-onnx-node'));pinyin??=require(path.join(config.runtimeDirectory,'node_modules/pinyin-pro')).pinyin;
  let child,stopped=false,triggered=false,ready=false,carry=Buffer.alloc(0),beforeReady=Buffer.alloc(0),control='',stderrBytes=0,stderrWindow=now(),lastPcmAt=0,watchTimer=null,closing,exitResolve;const exited=new Promise(resolve=>exitResolve=resolve);
  let signalFrames=0,signalDecodes=0,signalPeak=0,signalSquares=0,lastSignalAt=0;
  const kws=createStaggeredKws({...makeSpotter(config,{sherpa,pinyin}),word:config.word,onDecode(){signalDecodes=Math.min(MAX_SIGNAL_COUNT,signalDecodes+1);}});
  const gain=createBoundedGain(samples=>kws.accept(samples));
  function send(event){if(stopped)return;try{emit(event);}catch{void stop();}}
  function fail(code='VOICE_WAKE_FAILED'){if(stopped)return;send({type:'error',code:ERROR_CODES.has(code)?code:'VOICE_WAKE_FAILED'});void stop();}
  function clearWatch(){if(watchTimer!==null)clearTimer(watchTimer);watchTimer=null;}
  function checkStream(){
    watchTimer=null;if(stopped||triggered||!ready)return;
    if(now()-lastPcmAt>=5000){fail('VOICE_WAKE_STREAM');return;}
    if(now()-lastSignalAt>=1000){
      const value={type:'signal',rms:signalFrames?Math.min(signalPeak,Math.sqrt(signalSquares/signalFrames)):0,peak:signalPeak,frames:signalFrames,decodes:signalDecodes};
      lastSignalAt=now();signalFrames=0;signalDecodes=0;signalPeak=0;signalSquares=0;send(value);
    }
    if(stopped||triggered)return;
    watchTimer=setTimer(checkStream,1000);
  }
  function stop(){
    if(closing)return closing;stopped=true;gain.stop();kws.stop();clearWatch();signalFrames=0;signalDecodes=0;signalPeak=0;signalSquares=0;carry.fill(0);carry=Buffer.alloc(0);beforeReady.fill(0);beforeReady=Buffer.alloc(0);control='';
    closing=(async()=>{if(child){try{child.kill('SIGTERM');}catch{}const timer=setTimer(()=>{try{child.kill('SIGKILL');}catch{}},200);await exited;clearTimer(timer);}onEnd();})();closing.catch(()=>{});return closing;
  }
  try{child=spawn(config.captureBin,[],{detached:false,stdio:['ignore','pipe','pipe','pipe'],shell:false,windowsHide:true});}catch{throw failure();}
  child.on('error',()=>{exitResolve();fail();});child.on('close',()=>{exitResolve();if(!stopped)fail();});
  child.stdout.on('error',()=>fail());child.stderr.on('error',()=>fail());child.stdio[3].on('error',()=>fail());
  child.stderr.on('data',chunk=>{
    if(stopped)return;const time=now();if(time-stderrWindow>=1000){stderrWindow=time;stderrBytes=0;}
    if((stderrBytes+=chunk.byteLength)>65536)fail('VOICE_WAKE_DIAGNOSTIC_FLOOD');
  });
  child.stdio[3].setEncoding('utf8');child.stdio[3].on('data',chunk=>{
    if(stopped)return;if(Buffer.byteLength(chunk)+Buffer.byteLength(control)>1024){fail();return;}control+=chunk;
    while(control.includes('\n')&&!stopped){const i=control.indexOf('\n'),line=control.slice(0,i);control=control.slice(i+1);let data;try{data=JSON.parse(line);}catch{fail();return;}
      if(data?.type==='ready'&&!ready){ready=true;lastPcmAt=now();lastSignalAt=lastPcmAt;watchTimer=setTimer(checkStream,1000);send({type:'ready'});if(beforeReady.length){const pending=beforeReady;beforeReady=Buffer.alloc(0);accept(pending);}}else if(data?.type==='error')fail(data.code);else fail();
    }
  });
  function accept(chunk){
    if(stopped||triggered)return;if(!Buffer.isBuffer(chunk)||chunk.length>65536){fail();return;}
    if(!ready){if(beforeReady.length+chunk.length>65536){chunk.fill(0);fail();return;}const previous=beforeReady;beforeReady=Buffer.concat([previous,chunk]);previous.fill(0);chunk.fill(0);return;}
    const previous=carry,combined=previous.length?Buffer.concat([previous,chunk]):chunk,bytes=combined.length-combined.length%4;carry=Buffer.from(combined.subarray(bytes));previous.fill(0);if(combined!==chunk)chunk.fill(0);
    if(!bytes){combined.fill(0);return;}const samples=new Float32Array(bytes/4);let chunkPeak=0,chunkSquares=0;
    // Finite Float32 headroom is valid; constrain it to the model's normalized input.
    for(let i=0;i<samples.length;i++){const value=combined.readFloatLE(i*4);if(!Number.isFinite(value)){samples.fill(0);combined.fill(0);fail();return;}chunkPeak=Math.max(chunkPeak,Math.abs(value));chunkSquares+=value*value;samples[i]=Math.max(-1,Math.min(1,value));}
    // Only aggregate numbers from fully valid PCM, before model-input clipping. Never retain samples.
    if(signalFrames+samples.length<=MAX_SIGNAL_COUNT){signalFrames+=samples.length;signalPeak=Math.max(signalPeak,chunkPeak);signalSquares+=chunkSquares;}
    lastPcmAt=now(); // Silence is still a valid live capture stream; partial float bytes are not.
    try{if(gain.accept(samples)){triggered=true;clearWatch();carry.fill(0);carry=Buffer.alloc(0);send({type:'wake',word:config.word});}}catch{fail();}finally{samples.fill(0);combined.fill(0);}
  }
  child.stdout.on('data',accept);
  return {stop};
}
if(require.main===module){
  let input='',started=false,worker,stopping=false;
  function emit(event){if(stopping)return;const line=JSON.stringify(event)+'\n';if(process.stdout.writableLength>4096){shutdown();return;}process.stdout.write(line);}
  async function shutdown(){if(stopping)return;stopping=true;try{await worker?.stop();}finally{process.exit(0);}}
  process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);process.stdin.on('end',shutdown);process.stdin.on('error',shutdown);process.stdout.on('error',shutdown);process.stderr.on('error',shutdown);
  process.stdin.setEncoding('utf8');process.stdin.on('data',async chunk=>{
    if(started||stopping)return;input+=chunk;if(Buffer.byteLength(input)>8192){emit({type:'error',code:'VOICE_WAKE_FAILED'});shutdown();return;}if(!input.includes('\n'))return;started=true;
    try{const config=JSON.parse(input.slice(0,input.indexOf('\n')));input='';worker=await createWakeWorker(config,{emit,onEnd:()=>process.exit(0)});if(stopping)await worker.stop();}
    catch(error){emit({type:'error',code:ERROR_CODES.has(error.code)?error.code:'VOICE_WAKE_FAILED'});shutdown();}
  });
}
module.exports={keywordTokens,makeSpotter,createStaggeredKws,createBoundedGain,createWakeWorker};
