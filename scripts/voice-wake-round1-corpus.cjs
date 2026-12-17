#!/usr/bin/env node
'use strict';
// Round-1 8.8 pre-change evaluation corpus: the SAME long-word recordings ("你好贾维斯") are fed
// to both the old word ("贾维斯") and the candidate word, so audio/params/case hashes are shared.
// Short-word recordings ("贾维斯") are a separate label and never enter the new word's positives.
// Synthetic macOS `say` voices and deterministic noise only: no microphone, no private audio.
// Holdout is grouped by source sentence text, not by recording: every voice and every condition
// of one sentence stays in a single split. The builder refuses to overwrite a non-empty directory,
// so a frozen corpus cannot be silently rewritten after results are seen.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const {SR,readWav,sourceKey,splitFor,voiceTag,rms,scale,concat,silence,white,rumble,babble,mix}=require('./voice-wake-corpus.cjs');
const SAY='/usr/bin/say',LONG_WORD='你好贾维斯',SHORT_WORD='贾维斯';
const DEFAULT_VOICES=['Tingting','Meijia','Sinji'];
// Generic public-style sentences. Holdout membership is decided by sentenceHash, never by result.
const LONG_SENTENCES=[
  '你好贾维斯，帮我看看明天的天气。',
  '嗯，你好贾维斯，把客厅的灯关掉。',
  '你好贾维斯，现在几点了？',
  '喂，你好贾维斯，放一首轻音乐。',
  '你好贾维斯，提醒我十分钟后开会。',
  '那个，你好贾维斯，帮我查一下快递。',
  '你好贾维斯，今天适合出门吗？',
  '你好贾维斯，把音量调小一点。',
  '你好贾维斯，帮我记一下这个想法。',
  '哦，你好贾维斯，打开厨房的灯。',
];
const SHORT_SENTENCES=[
  '贾维斯，帮我看一下。',
  '贾维斯，现在几点了？',
  '嗯，贾维斯，把灯关掉。',
  '贾维斯，把音乐调小一点。',
];
const BED_LINES=['今天天气很好，我们去公园散步。','这个方案我觉得还需要再讨论一下。','外面好像下雨了，记得带伞。','冰箱里还有牛奶吗'];
const WEAK=[['weak015',0.015],['weak006',0.006]];
const WHITE=[['noise10',10],['noise3',3]];
const PREFIX_SENTENCES=[4,8]; // S5 dev, S9 holdout
const PREFIX_DURATIONS=[[5.3,15],[21.7,15],[5.3,10]];
const CONTROL_SENTENCES=[6,9]; // S7 dev, S10 holdout
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const sentenceHash=text=>sha(Buffer.from('sentence\u0000'+text,'utf8'));
const sentenceSplit=text=>splitFor(sentenceHash(text));
const slug=value=>String(value).replace(/[^0-9a-z]+/gi,'p');

function buildRound1({output,voices=DEFAULT_VOICES}={}){
  if(!output)throw new Error('--output is required');
  const directory=path.resolve(output);
  if(fs.existsSync(directory)&&fs.readdirSync(directory).length)throw new Error('refusing to overwrite non-empty '+directory);
  if(!fs.existsSync(SAY))throw new Error('macOS say not available');
  if(!Array.isArray(voices)||voices.length<3)throw new Error('need at least 3 Chinese voices');
  fs.mkdirSync(directory,{recursive:true});
  const work=fs.mkdtempSync(path.join(os.tmpdir(),'wake-round1-')),cache=new Map(),bedCache=new Map();
  const say=(voice,text)=>{const key=sourceKey(voice,text),file=path.join(work,key+'.wav');
    if(!cache.has(key)){execFileSync(SAY,['-v',voice,'-r','160','--file-format=WAVE','--data-format=LEI16@16000','-o',file,text],{timeout:30000});cache.set(key,readWav(file));}
    return cache.get(key);};
  const bedLines=voiceIndex=>{if(!bedCache.has(voiceIndex))bedCache.set(voiceIndex,BED_LINES.map((text,i)=>say(voices[(voiceIndex+i)%voices.length],text)));return bedCache.get(voiceIndex);};
  const cases=[],seen=new Map();
  const add=({id,label,spokenWord,voice,condition,sentence,audio,onsetSec})=>{
    audio=concat([audio,silence(1.2)]); // live capture never stops mid-word
    for(const value of audio)if(!Number.isFinite(value))throw new Error('non-finite sample in '+id);
    const buf=Buffer.from(audio.buffer,audio.byteOffset,audio.byteLength),digest=sha(buf);
    if(seen.has(digest))throw new Error('duplicate audio: '+id+' == '+seen.get(digest));
    if(cases.some(c=>c.id===id))throw new Error('duplicate id '+id);
    seen.set(digest,id);
    fs.writeFileSync(path.join(directory,id+'.f32'),buf);
    cases.push({id,label,spokenWord,voice,condition,sentence,sentenceHash:sentenceHash(sentence),split:sentenceSplit(sentence),
      sourceHash:sourceKey(voice,sentence),sampleRate:SR,samples:audio.length,durationSec:+(audio.length/SR).toFixed(3),onsetSec,
      rms:+rms(audio).toFixed(5),file:id+'.f32',sha256:digest});
    audio.fill(0);
  };
  try{
    for(const [voiceIndex,voice] of voices.entries()){
      const tag=voiceTag(voice),clip=text=>say(voice,text);
      for(const [i,text] of LONG_SENTENCES.entries()){
        add({id:`lp-${tag}-normal-${i}`,label:'long-positive',spokenWord:LONG_WORD,voice,condition:'normal/lead0.3',sentence:text,
          audio:concat([silence(0.3),clip(text)]),onsetSec:0.3});
      }
      for(const [name,level] of WEAK)for(const i of [0,2]){
        add({id:`lp-${tag}-${name}-${i}`,label:'long-positive',spokenWord:LONG_WORD,voice,condition:name+'/lead0.5',sentence:LONG_SENTENCES[i],
          audio:concat([silence(0.5),scale(clip(LONG_SENTENCES[i]),level)]),onsetSec:0.5});
      }
      for(const [name,snr] of WHITE)for(const i of [1,3]){
        const u=clip(LONG_SENTENCES[i]),bed=scale(white((u.length+SR)/SR,0x51ce+voiceIndex*17+i),rms(u)/Math.pow(10,snr/20));
        add({id:`lp-${tag}-${name}-${i}`,label:'long-positive',spokenWord:LONG_WORD,voice,condition:name+'/white',sentence:LONG_SENTENCES[i],
          audio:concat([silence(0.2),mix(u,bed)]),onsetSec:0.2});
      }
      for(const i of PREFIX_SENTENCES)for(const [duration,snr] of PREFIX_DURATIONS){
        const u=clip(LONG_SENTENCES[i]),prefix=Math.round(duration*SR),length=prefix+u.length+Math.round(1.2*SR);
        const bed=scale(babble(length/SR,bedLines(voiceIndex),0xbabb1e+voiceIndex*31+i),0.012);
        const full=mix(bed,scale(rumble(length/SR,0x2f00+voiceIndex*13+i),0.002));
        const out=Float32Array.from(full.subarray(0,prefix+u.length)),speech=scale(u,rms(full)*Math.pow(10,snr/20));
        for(let k=0;k<u.length;k++)out[prefix+k]=Math.max(-1,Math.min(1,speech[k]+full[prefix+k]));
        add({id:`lp-${tag}-prefix${slug(duration)}-snr${snr}-${i}`,label:'long-positive',spokenWord:LONG_WORD,voice,
          condition:`prefix${duration}-snr${snr}`,sentence:LONG_SENTENCES[i],audio:out,onsetSec:duration});
      }
      for(const i of CONTROL_SENTENCES){
        const u=clip(LONG_SENTENCES[i]),prefix=Math.round(21.7*SR),out=new Float32Array(prefix+u.length);out.set(scale(u,0.067),prefix);
        add({id:`lp-${tag}-prefix-silence-${i}`,label:'long-positive',spokenWord:LONG_WORD,voice,condition:'prefix21.7-silence/snr15',
          sentence:LONG_SENTENCES[i],audio:out,onsetSec:21.7});
      }
      for(const [i,text] of SHORT_SENTENCES.entries()){
        add({id:`sp-${tag}-short-${i}`,label:'short-positive',spokenWord:SHORT_WORD,voice,condition:'short/quiet',sentence:text,
          audio:concat([silence(0.2),clip(text)]),onsetSec:0.2});
      }
    }
  }finally{
    for(const samples of cache.values())samples.fill(0);
    fs.rmSync(work,{recursive:true,force:true});
  }
  const manifest=validateRound1({version:1,generatedBy:'scripts/voice-wake-round1-corpus.cjs',
    source:'macOS say synthetic voices, public-style sentences only',sampleRate:SR,keyword:LONG_WORD,
    voices,idRule:'voiceTag = first 8 hex of sha256(full voice name)',
    splitRule:'sha256(sentenceHash)[0]%3===0 -> holdout; every voice/condition of one sentence stays in that split',
    sentenceSplitRule:'sentenceHash = sha256("sentence\\0" + full sentence text)',longWord:LONG_WORD,shortWord:SHORT_WORD,
    coverage:{normal:true,weak:WEAK.map(v=>v[0]),white:WHITE.map(v=>v[0]),prefixDurations:[...new Set(PREFIX_DURATIONS.map(v=>v[0]))],prefixSilence:true,shortSeparate:true},
    counts:{longPositive:0,shortPositive:0},cases});
  const text=JSON.stringify(manifest,null,2),manifestSha256=sha(Buffer.from(text));
  fs.writeFileSync(path.join(directory,'manifest.json'),text);
  fs.writeFileSync(path.join(directory,'manifest.sha256'),manifestSha256+'\n');
  return {directory,manifest,manifestSha256,cases:cases.length};
}

// Structural invariants. Both wake words are evaluated on the long cases, so those MUST be the
// long word; short-word takes stay in their own label and are never counted as new-word positives.
function validateRound1(manifest){
  if(!Array.isArray(manifest?.cases)||!manifest.cases.length)throw new Error('manifest has no cases');
  if(!Array.isArray(manifest.voices)||manifest.voices.length<3)throw new Error('need at least 3 Chinese voices');
  const ids=new Set(),digests=new Set(),sentenceSplitOf=new Map(),long=[],short=[],families=new Set();
  for(const c of manifest.cases){
    if(ids.has(c.id))throw new Error('duplicate id '+c.id);ids.add(c.id);
    if(digests.has(c.sha256))throw new Error('duplicate recording '+c.id);digests.add(c.sha256);
    if(c.split!==sentenceSplit(c.sentence))throw new Error('split does not follow source sentence '+c.id);
    if(sentenceSplitOf.has(c.sentenceHash)&&sentenceSplitOf.get(c.sentenceHash)!==c.split)throw new Error('source sentence crosses splits '+c.id);
    sentenceSplitOf.set(c.sentenceHash,c.split);
    if(c.label==='long-positive'){
      if(c.spokenWord!==LONG_WORD)throw new Error('long-positive must speak '+LONG_WORD+': '+c.id);
      long.push(c);
      if(c.condition.startsWith('normal/'))families.add('normal');
      if(c.condition.startsWith('weak015/'))families.add('weak015');
      if(c.condition.startsWith('weak006/'))families.add('weak006');
      if(c.condition.startsWith('noise10/'))families.add('noise10');
      if(c.condition.startsWith('noise3/'))families.add('noise3');
      if(c.condition.startsWith('prefix')&&!c.condition.includes('silence'))families.add('prefix:'+c.condition.split('-')[0]);
      if(c.condition.startsWith('prefix')&&c.condition.includes('silence'))families.add('prefix-silence');
    }else if(c.label==='short-positive'){
      if(c.spokenWord!==SHORT_WORD)throw new Error('short-positive must speak '+SHORT_WORD+': '+c.id);
      short.push(c);
    }else throw new Error('unexpected label '+c.label);
  }
  for(const family of ['normal','weak015','weak006','noise10','noise3','prefix-silence'])if(!families.has(family))throw new Error('missing condition '+family);
  const prefixFamilies=[...families].filter(v=>v.startsWith('prefix:'));
  if(prefixFamilies.length<2)throw new Error('need at least 2 different prefix durations');
  if(!short.length)throw new Error('short-word cases must be kept in a separate label');
  if(!long.some(c=>c.split==='dev')||!long.some(c=>c.split==='holdout'))throw new Error('long positives need both dev and holdout');
  manifest.counts={longPositive:long.length,shortPositive:short.length};
  return manifest;
}

if(require.main===module){
  const options={};for(const arg of process.argv.slice(2)){const [k,v]=arg.split('=');if(!k.startsWith('--'))throw new Error('unexpected '+arg);options[k.slice(2)]=v;}
  const voices=options.voices?options.voices.split(','):DEFAULT_VOICES;
  const result=buildRound1({output:options.output,voices});
  console.log(JSON.stringify({directory:result.directory,cases:result.cases,manifestSha256:result.manifestSha256,
    longPositive:result.manifest.counts.longPositive,shortPositive:result.manifest.counts.shortPositive,
    bySplit:result.manifest.cases.reduce((a,c)=>(a[c.split]=(a[c.split]||0)+1,a),{}),voices:result.manifest.voices}));
}
module.exports={buildRound1,validateRound1,sentenceHash,sentenceSplit,LONG_SENTENCES,SHORT_SENTENCES,LONG_WORD,SHORT_WORD,DEFAULT_VOICES};
