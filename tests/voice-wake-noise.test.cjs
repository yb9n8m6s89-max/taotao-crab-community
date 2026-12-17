'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{execFile}=require('node:child_process'),{promisify}=require('node:util');
const exec=promisify(execFile);
const runtime=process.env.CD_WAKE_KWS_RUNTIME,modelDirectory=process.env.CD_WAKE_KWS_MODEL;
// Default to the shipped worker; the env override lets the same regression prove that the
// original baseline worker misses this case instead of failing some unrelated assertion.
const workerPath=process.env.CD_WAKE_KWS_WORKER||path.resolve(__dirname,'../scripts/voice-wake-worker.cjs');
// Measured on the frozen synthetic corpus (scripts/voice-wake-benchmark.cjs): beam 4 missed
// keyword-over-running-background cases and a wider path budget recovered them. The internal
// pruning mechanism itself was not observed, so this is a measured improvement, not a root cause.
const DEFAULT_MAX_ACTIVE_PATHS=8;
async function fixture(t){
  const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'wake-noise-'));t.after(()=>fsp.rm(dir,{recursive:true,force:true}));
  await fsp.writeFile(path.join(dir,'tokens.txt'),'j 0\niǎ 1\nw 2\néi 3\ns 4\nī 5\n');
  return dir;
}
test('keyword spotter searches the measured beam width by default and keeps an explicit override',async t=>{
  const dir=await fixture(t),{makeSpotter}=require('../scripts/voice-wake-worker.cjs'),configs=[];
  class KeywordSpotter{constructor(config){configs.push(config);}createStream(){return {};}}
  const pinyin=()=>['jiǎ','wéi','sī'],options={sherpa:{KeywordSpotter},pinyin},config={modelDirectory:dir,word:'贾维斯',sensitivity:'normal'};
  makeSpotter(config,options);makeSpotter(config,{...options,maxActivePaths:4});
  assert.equal(configs.length,2);
  assert.equal(configs[0].maxActivePaths,DEFAULT_MAX_ACTIVE_PATHS);
  assert.equal(configs[1].maxActivePaths,4);
  // Sensitivity still means what it did: one fixed threshold per setting, independent of beam width.
  assert.deepEqual(configs.map(c=>c.keywordsThreshold),[0.25,0.25]);
  assert.equal(configs[0].keywordsScore,1);assert.equal(configs[0].numTrailingBlanks,1);
});
test('a keyword spoken over a background that is already running is detected by the shipped pipeline',{skip:!runtime||!modelDirectory,timeout:120000},async t=>{
  const sherpa=require(path.join(runtime,'node_modules/sherpa-onnx-node')),pinyin=require(path.join(runtime,'node_modules/pinyin-pro')).pinyin;
  const {makeSpotter,createStaggeredKws,createBoundedGain}=require(workerPath);
  const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'wake-noise-bg-')),arrays=[];t.after(()=>fsp.rm(dir,{recursive:true,force:true}));
  const SR=16000,voice='Eddy (中文（中国大陆）)';
  async function say(text,name){const file=path.join(dir,name+'.wav');await exec('/usr/bin/say',['-v',voice,'-r','160','--file-format=WAVE','--data-format=LEI16@16000','-o',file,text],{timeout:15000});const wave=sherpa.readWave(file);arrays.push(wave.samples);return wave.samples;}
  const clip=await say('嗯，贾维斯，把灯关掉。','keyword');
  const lines=[];for(const [i,text] of ['今天天气很好，我们去公园散步。','这个方案我觉得还需要再讨论一下。','外面好像下雨了，记得带伞。'].entries())lines.push(await say(text,'bed'+i));
  const rms=a=>{let sum=0;for(const v of a)sum+=v*v;return Math.sqrt(sum/a.length);};
  const scale=(a,target)=>{const r=rms(a);return Float32Array.from(a,v=>Math.max(-1,Math.min(1,v*target/r)));};
  let seed=0xbabb1e;const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const onset=Math.round(20.6*SR),tail=Math.round(1.2*SR),length=onset+clip.length+tail,babble=new Float32Array(length);
  for(const line of lines){const offset=Math.floor(rand()*length);for(let i=0;i<length;i++)babble[(offset+i)%length]+=line[i%line.length]*0.8;}
  const bed=scale(babble,0.012),speech=scale(clip,rms(bed)*Math.pow(10,15/20)),samples=new Float32Array(length);
  // Live capture never stops mid-word: the recording ends with silence, not with the last sample.
  for(let i=0;i<length;i++)samples[i]=Math.max(-1,Math.min(1,bed[i]+(i>=onset&&i<onset+clip.length?speech[i-onset]:0)));
  arrays.push(samples);
  const {spotter}=makeSpotter({modelDirectory,word:'贾维斯',sensitivity:'high'},{sherpa,pinyin});
  let matched=false;const dual=createStaggeredKws({spotter,stream:spotter.createStream(),word:'贾维斯'});
  const gain=createBoundedGain(chunk=>{const hit=dual.accept(chunk);if(hit)matched=true;return hit;});
  try{for(let offset=0;offset<samples.length&&!matched;offset+=1600)gain.accept(samples.subarray(offset,Math.min(offset+1600,samples.length)));}
  finally{gain.stop();dual.stop();arrays.forEach(a=>a.fill(0));}
  assert.equal(matched,true,'keyword at 15 dB inside a running babble background must still wake');
});
