'use strict';
// Main-owned interrupt worker (7.1): one sherpa KWS model, several stop keywords.
// stdin line 1: JSON config {runtimeDirectory, modelDirectory, words, sensitivity};
// then binary PCM16 mono 16k chunks. stdout: JSON events. No network, no disk,
// bounded buffers wiped immediately. A keyword only grants an interrupt — nothing else.
const fs=require('node:fs'),path=require('node:path');
const {performance}=require('node:perf_hooks');
const {keywordTokens,createBoundedGain}=require('./voice-wake-worker.cjs');
const ERROR_CODES=new Set(['VOICE_INTERRUPT_FAILED','VOICE_INTERRUPT_WORD','VOICE_INTERRUPT_FLOOD']);
const MAX_CHUNK=65536,RATE=16000,MAX_WORDS=8;
function failure(code='VOICE_INTERRUPT_FAILED'){return Object.assign(new Error('本机停止口令运行失败'),{code});}
function makeMultiSpotter(config,{sherpa,pinyin}={}){
  const tokenFile=path.join(config.modelDirectory,'tokens.txt'),text=fs.readFileSync(tokenFile,'utf8');
  if(Buffer.byteLength(text)>65536)throw failure();
  const tokens=new Set(text.split(/\r?\n/).filter(Boolean).map(line=>line.trim().split(/\s+/)[0]));
  // keywordTokens also validates each word (Han, 2–16 chars) against the model vocabulary;
  // foreign words are reported with this worker's own code.
  let lines;
  try{lines=config.words.map(word=>keywordTokens(word,tokens,pinyin));}
  catch(error){throw failure(error?.code==='VOICE_WAKE_WORD'?'VOICE_INTERRUPT_WORD':'VOICE_INTERRUPT_FAILED');}
  // Application defaults tuned against real microphones; shared threshold, wake semantics.
  const threshold={low:0.4,normal:0.25,high:0.15}[config.sensitivity];if(threshold===undefined)throw failure();
  const keywordsBuf=lines.join('\n');
  // Model identifiers live inside modelConfig exactly like the shipped wake worker —
  // the real sherpa-onnx KeywordSpotter cannot init the model otherwise.
  const spotter=new sherpa.KeywordSpotter({featConfig:{sampleRate:16000,featureDim:80},
    modelConfig:{transducer:{encoder:path.join(config.modelDirectory,'encoder.onnx'),decoder:path.join(config.modelDirectory,'decoder.onnx'),joiner:path.join(config.modelDirectory,'joiner.onnx')},
      tokens:tokenFile,numThreads:1,provider:'cpu',debug:0},
    keywordsBuf,keywordsBufSize:Buffer.byteLength(keywordsBuf),
    maxActivePaths:8,numTrailingBlanks:1,keywordsScore:1,keywordsThreshold:threshold});
  return spotter;
}
// Two continuous streams share one model and avoid the recurring silence-reset window in
// upstream sherpa-onnx #3990 (same measured behaviour as the wake worker, multi keyword).
function createInterruptKws({spotter,words,onDecode=()=>{}}={}){
  const set=new Set(words);
  let primary=spotter.createStream(),secondary=null,remaining=12800,stopped=false;
  function stop(){stopped=true;primary=null;secondary=null;spotter=null;remaining=0;}
  function decode(current,samples){
    current.acceptWaveform({sampleRate:16000,samples});
    while(!stopped&&spotter.isReady(current)){
      spotter.decode(current);onDecode();
      const word=spotter.getResult(current)?.keyword;
      if(word&&set.has(word)){spotter.reset(current);stop();return word;}
    }
    return null;
  }
  function accept(samples){
    if(stopped)return null;
    const skip=Math.min(remaining,samples.length);remaining-=skip;
    try{
      let hit=decode(primary,samples);if(hit||stopped)return hit;
      if(skip<samples.length){secondary??=spotter.createStream();return decode(secondary,samples.subarray(skip));}
      return null;
    }catch(error){stop();throw error;}
  }
  return {accept,stop};
}
function createInterruptWorker(config,{sherpa,pinyin,emit=()=>{},onEnd=()=>{},now=()=>performance.now(),setTimer=setTimeout,clearTimer=clearTimeout}={}){
  for(const key of ['runtimeDirectory','modelDirectory'])if(typeof config?.[key]!=='string'||!path.isAbsolute(config[key])||config[key].includes('\0'))throw failure();
  if(!Array.isArray(config.words)||config.words.length<1||config.words.length>MAX_WORDS||new Set(config.words).size!==config.words.length)throw failure();
  sherpa??=require(path.join(config.runtimeDirectory,'node_modules/sherpa-onnx-node'));
  pinyin??=require(path.join(config.runtimeDirectory,'node_modules/pinyin-pro')).pinyin;
  const spotter=makeMultiSpotter(config,{sherpa,pinyin});
  const words=[...config.words];
  const kws=createInterruptKws({spotter,words});
  // createBoundedGain only treats an exactly-true callback result as matched; the matched
  // word is carried beside it and read after each accepted window.
  let hit=null;
  const gain=createBoundedGain(samples=>{const word=kws.accept(samples);if(word)hit=word;return word!=null&&word!==false;});
  let stopped=false,carry=Buffer.alloc(0),windowStart=now(),windowBytes=0;
  function send(event){if(stopped)return;try{emit(event);}catch{void stop();}}
  function fail(code='VOICE_INTERRUPT_FAILED'){if(stopped)return;send({type:'error',code:ERROR_CODES.has(code)?code:'VOICE_INTERRUPT_FAILED'});void stop();}
  function stop(){
    if(stopped)return;stopped=true;gain.stop();kws.stop();
    carry.fill(0);carry=Buffer.alloc(0);
    try{onEnd();}catch{}
  }
  function accept(chunk){
    if(stopped)return;
    if(!Buffer.isBuffer(chunk)||chunk.length>MAX_CHUNK){fail();return;}
    // Renderer AEC PCM is 32 000 B/s; more than 8x that within one second is a protocol fault.
    const time=now();if(time-windowStart>=1000){windowStart=time;windowBytes=0;}
    if((windowBytes+=chunk.length)>8*RATE*2){fail('VOICE_INTERRUPT_FLOOD');return;}
    const combined=carry.length?Buffer.concat([carry,chunk]):chunk;
    const bytes=combined.length-combined.length%2;
    carry=Buffer.from(combined.subarray(bytes));
    if(!bytes){combined.fill(0);return;}
    const samples=new Float32Array(bytes/2);
    for(let i=0;i<samples.length;i++)samples[i]=combined.readInt16LE(i*2)/32768;
    try{
      hit=null;
      const matched=gain.accept(samples);
      if(matched&&hit){carry.fill(0);carry=Buffer.alloc(0);send({type:'keyword',word:hit});}
    }catch{fail();}
    finally{samples.fill(0);combined.fill(0);}
  }
  return {accept,stop,get stopped(){return stopped;}};
}
if(require.main===module){
  let input=Buffer.alloc(0),configured=false,worker,stopping=false;
  function emit(event){if(stopping)return;const line=JSON.stringify(event)+'\n';if(process.stdout.writableLength>4096){shutdown();return;}process.stdout.write(line);
    // A keyword ends this worker's only job: the interrupt is delivered once, then we exit.
    if(event.type==='keyword')setImmediate(shutdown);}
  async function shutdown(){if(stopping)return;stopping=true;try{await worker?.stop();}finally{process.exit(0);}}
  process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
  process.stdin.on('end',shutdown);process.stdin.on('error',shutdown);
  process.stdout.on('error',shutdown);process.stderr.on('error',shutdown);
  process.stdin.on('data',chunk=>{
    if(stopping)return;
    if(configured){worker?.accept(chunk);return;}
    input=Buffer.concat([input,chunk]);
    const at=input.indexOf(10);
    if(at<0){if(input.length>8192){emit({type:'error',code:'VOICE_INTERRUPT_FAILED'});shutdown();}return;}
    configured=true;
    // Copy the header out BEFORE wiping the input buffer — a subarray view would be zeroed too.
    const head=Buffer.from(input.subarray(0,at)),rest=Buffer.from(input.subarray(at+1));
    input.fill(0);input=Buffer.alloc(0);
    try{
      const config=JSON.parse(head.toString('utf8'));
      worker=createInterruptWorker(config,{emit,onEnd:()=>process.exit(0)});
      emit({type:'ready'});
      if(rest.length)worker.accept(rest);
    }catch(error){emit({type:'error',code:ERROR_CODES.has(error?.code)?error.code:'VOICE_INTERRUPT_FAILED'});shutdown();}
  });
}
module.exports={makeMultiSpotter,createInterruptKws,createInterruptWorker};
