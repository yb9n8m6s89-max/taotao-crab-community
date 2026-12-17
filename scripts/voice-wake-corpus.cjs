#!/usr/bin/env node
'use strict';
// Reproducible synthetic wake-word corpus builder. Public benchmark sentences only:
// macOS `say` voices on this machine, deterministic noise, no private recordings, no network.
// Writes 16 kHz float32 recordings plus manifest.json/manifest.sha256, and refuses to write
// into an existing non-empty directory so a frozen corpus can never be silently rewritten.
// Case ids use a short digest of the WHOLE voice name (see voiceTag); the previous builder used
// the first 3 UTF-8 bytes, so voices sharing an opening such as "Eddy (中文（中国大陆）)" and
// "Eddy (中文（台湾）)" produced the same id and overwrote each other. This generic generator
// selects whatever Chinese voices the machine has installed, so it is reproducible only on a
// machine with the same voices; it does not regenerate .tmp/corpus-v2 byte-for-byte.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const SR=16000,SAY='/usr/bin/say';
const KEYWORD='贾维斯';
const POS=['贾维斯','贾维斯，帮我看一下。','嗯，贾维斯，把灯关掉。','贾维斯你好，今天星期几','喂，贾维斯，放首歌','贾维斯，现在几点了'];
const DISTRACT=['今天天气很好，我们去公园散步。','这个方案我觉得还需要再讨论一下。','外面好像下雨了，记得带伞。','你昨天看的那个电影怎么样','我们下午三点开会，别迟到。','冰箱里还有牛奶吗','路上有点堵，我可能晚点到。','帮我打开窗户，屋里有点闷。','明天早上八点出发可以吗','这道菜有点咸了'];
// Tone-insensitive phone match: this is the keyword as far as KWS can hear it.
const HOMOPHONE=['假维斯'];
// Phonetically distinct look-alikes, which a KWS should reject.
const NEAR=['卡维斯','马维斯','贾维西','贾维沙','加维特','贾维诺'];
const ORDINARY=['请帮我查一下明天的车次','孩子今天在学校表现不错','这首歌的旋律很好听','记得把快递拿回来','会议纪要发我一份','空调温度调低一点','周末要不要去爬山','这个月的账单出来了'];
const BED={dev:DISTRACT.slice(0,3),holdout:DISTRACT.slice(3,6)};

const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
// Whole voice name, not a prefix: Eddy's Mainland and Taiwan voices differ only after the
// opening bytes, so a prefix tag silently collides. 8 hex chars keep ids readable.
const voiceTag=voice=>sha(Buffer.from(String(voice),'utf8')).slice(0,8);
// Full text, not a prefix: two sentences sharing an opening must never share a recording.
const sourceKey=(voice,text,rate=160)=>sha(Buffer.from([voice,text,String(rate)].join('\u0000')));
const splitFor=sourceHash=>crypto.createHash('sha256').update(sourceHash).digest()[0]%3===0?'holdout':'dev';

function listVoices(){
  const out=execFileSync(SAY,['-v','?'],{encoding:'utf8'}),voices=[];
  for(const line of out.split('\n')){
    const m=/^(.+?)\s{2,}([a-z]{2}_[A-Z]{2})\s+#/.exec(line.replace(/\s+$/,''));
    if(m&&['zh_CN','zh_TW','zh_HK'].includes(m[2]))voices.push(m[1].trim());
  }
  const preferred=['Tingting','Meijia'];
  return [...new Set(voices)].sort((a,b)=>{const ia=preferred.indexOf(a),ib=preferred.indexOf(b);return (ia<0?99:ia)-(ib<0?99:ib)||a.localeCompare(b);});
}
function readWav(file){
  const buf=fs.readFileSync(file);
  if(buf.toString('ascii',0,4)!=='RIFF'||buf.toString('ascii',8,12)!=='WAVE')throw new Error('not a RIFF/WAVE file');
  let offset=12,format=null,data=null;
  while(offset+8<=buf.length){
    const id=buf.toString('ascii',offset,offset+4),size=buf.readUInt32LE(offset+4);
    if(id==='fmt ')format={type:buf.readUInt16LE(offset+8),channels:buf.readUInt16LE(offset+10),rate:buf.readUInt32LE(offset+12),bits:buf.readUInt16LE(offset+22)};
    if(id==='data')data=buf.subarray(offset+8,Math.min(buf.length,offset+8+size));
    offset+=8+size+(size%2);
  }
  if(!format||!data)throw new Error('malformed WAV: '+file);
  if(format.type!==1||format.channels!==1||format.bits!==16||format.rate!==SR)throw new Error('unexpected WAV format: '+JSON.stringify(format));
  const samples=new Float32Array(data.length/2);
  for(let i=0;i<samples.length;i++)samples[i]=data.readInt16LE(i*2)/32768;
  return samples;
}
const rms=(a,from=0,to=a.length)=>{let sum=0;for(let i=from;i<to;i++)sum+=a[i]*a[i];return Math.sqrt(sum/Math.max(1,to-from));};
function scale(a,target){const r=rms(a);if(!r)return a;return Float32Array.from(a,v=>Math.max(-1,Math.min(1,v*target/r)));}
function concat(parts){let n=0;for(const p of parts)n+=p.length;const out=new Float32Array(n);let o=0;for(const p of parts){out.set(p,o);o+=p.length;}return out;}
const silence=sec=>new Float32Array(Math.round(sec*SR));
function lcg(seed){let s=seed>>>0;return()=>{s=(Math.imul(s,1664525)+1013904223)>>>0;return s/4294967296;};}
function white(sec,seed){const n=Math.round(sec*SR),out=new Float32Array(n),rand=lcg(seed);for(let i=0;i<n;i++)out[i]=rand()*2-1;return out;}
function rumble(sec,seed){const n=Math.round(sec*SR),out=new Float32Array(n),rand=lcg(seed);let y=0;for(let i=0;i<n;i++){y=y*0.92+(rand()*2-1)*0.08;out[i]=y;}return out;}
function babble(sec,lines,seed){const n=Math.round(sec*SR),out=new Float32Array(n),rand=lcg(seed);
  for(const line of lines){const gain=0.5+rand()*0.5,off=Math.floor(rand()*n);for(let i=0;i<n;i++)out[(off+i)%n]+=line[i%line.length]*gain;}
  let peak=0;for(const v of out)peak=Math.max(peak,Math.abs(v));if(peak>0.99)for(let i=0;i<n;i++)out[i]*=0.99/peak;return out;}
function mix(a,b){const n=Math.max(a.length,b.length),out=new Float32Array(n);for(let i=0;i<n;i++)out[i]=Math.max(-1,Math.min(1,(a[i]||0)+(b[i]||0)));return out;}
function place(base,clip,atSec){const at=Math.round(atSec*SR),n=at+clip.length,out=new Float32Array(n);out.set(base.subarray(0,n));for(let i=0;i<clip.length;i++)out[at+i]=Math.max(-1,Math.min(1,out[at+i]+clip[i]));return out;}

function build({output,voiceLimit=5}){
  if(!output)throw new Error('--output is required');
  const directory=path.resolve(output);
  if(fs.existsSync(directory)){if(fs.readdirSync(directory).length)throw new Error('refusing to overwrite non-empty '+directory);}
  if(!fs.existsSync(SAY))throw new Error('macOS say not available');
  const available=listVoices();
  if(available.length<2)throw new Error('need at least 2 Chinese voices, found '+available.length);
  const voices=available.slice(0,Math.max(2,voiceLimit));
  fs.mkdirSync(directory,{recursive:true});
  const work=fs.mkdtempSync(path.join(os.tmpdir(),'wake-corpus-'));
  const cache=new Map();
  const say=(voice,text)=>{const key=sourceKey(voice,text),file=path.join(work,key+'.wav');
    if(!cache.has(key)){execFileSync(SAY,['-v',voice,'-r','160','--file-format=WAVE','--data-format=LEI16@16000','-o',file,text],{timeout:30000});cache.set(key,readWav(file));}
    return {samples:cache.get(key),sourceHash:key};};
  const bedCache=new Map(),bedLines=split=>{if(!bedCache.has(split))bedCache.set(split,BED[split].map((t,i)=>say(voices[i%voices.length],t).samples));return bedCache.get(split);};
  const cases=[],seen=new Map();
  const add=({id,label,voice,condition,audio,onsetSec=null,sourceHash})=>{
    audio=concat([audio,silence(1.2)]); // a live capture never stops mid-word
    for(const v of audio)if(!Number.isFinite(v))throw new Error('non-finite sample in '+id);
    const buf=Buffer.from(audio.buffer,audio.byteOffset,audio.byteLength),digest=sha(buf);
    if(seen.has(digest))throw new Error('duplicate audio: '+id+' == '+seen.get(digest));
    if(cases.some(c=>c.id===id))throw new Error('duplicate id '+id);
    seen.set(digest,id);
    fs.writeFileSync(path.join(directory,id+'.f32'),buf);
    cases.push({id,label,word:KEYWORD,voice,condition,split:splitFor(sourceHash),sourceHash,sampleRate:SR,samples:audio.length,
      durationSec:+(audio.length/SR).toFixed(3),onsetSec,rms:+rms(audio).toFixed(5),file:id+'.f32',sha256:digest});
    audio.fill(0);
  };
  try{
    for(const voice of voices){
      const tag=voiceTag(voice);
      for(let i=0;i<POS.length;i++){const u=say(voice,POS[i]);
        add({id:'p-'+tag+'-q'+i,label:'positive',voice,condition:'quiet/normal/lead0.3',audio:concat([silence(0.3),u.samples]),onsetSec:0.3,sourceHash:u.sourceHash});}
      for(const [condition,level] of [['weak015',0.015],['weak006',0.006]]){const u=say(voice,POS[1]);
        add({id:'p-'+tag+'-'+condition,label:'positive',voice,condition:condition+'/lead0.5',audio:concat([silence(0.5),scale(u.samples,level)]),onsetSec:0.5,sourceHash:u.sourceHash});}
      for(const [condition,snr] of [['noise10',10],['noise3',3]]){const u=say(voice,POS[1]),bed=scale(white((u.samples.length+SR)/SR,0x51ce),rms(u.samples)/Math.pow(10,snr/20));
        add({id:'p-'+tag+'-'+condition,label:'positive',voice,condition:condition+'/white',audio:concat([silence(0.2),mix(u.samples,bed)]),onsetSec:0.2,sourceHash:u.sourceHash});}
      {
        const u=say(voice,POS[1]),onset=Math.round(20.6*SR),bed=scale(babble(20+u.samples.length/SR+1,bedLines(splitFor(u.sourceHash)),0xbabb1e+voice.length),0.012);
        const full=mix(bed,scale(rumble(20+u.samples.length/SR+1,0x2f00+voice.length),0.002));
        for(const [condition,snr] of [['prefix20-snr15',15],['prefix20-snr10',10]]){
          const speech=scale(u.samples,rms(full)*Math.pow(10,snr/20)),out=Float32Array.from(full.subarray(0,onset+u.samples.length));
          for(let i=0;i<u.samples.length;i++)out[onset+i]=Math.max(-1,Math.min(1,speech[i]+full[onset+i]));
          add({id:'p-'+tag+'-'+condition,label:'positive',voice,condition,audio:out,onsetSec:onset/SR,sourceHash:u.sourceHash});}
        const control=new Float32Array(onset+u.samples.length);control.set(scale(u.samples,0.067),onset);
        add({id:'p-'+tag+'-prefix20-silence',label:'positive',voice,condition:'prefix20-silence/snr15',audio:control,onsetSec:onset/SR,sourceHash:u.sourceHash});
      }
    }
    for(const voice of voices.slice(0,2)){
      const tag=voiceTag(voice),u=say(voice,'贾维斯'),head=Math.round(58.7*SR);
      const bed=scale(babble(58.7+u.samples.length/SR+0.5,bedLines(splitFor(u.sourceHash)),0x77aa+voice.length),0.012),quiet=scale(rumble(58.7,0x7e11+voice.length),0.0008);
      const out=Float32Array.from(bed.subarray(0,head+u.samples.length));out.set(quiet.subarray(0,head),0);
      const speech=scale(u.samples,rms(bed)*Math.pow(10,15/20));
      for(let i=0;i<u.samples.length;i++)out[head+i]=Math.max(-1,Math.min(1,speech[i]+bed[head+i]));
      add({id:'p-'+tag+'-prefix58',label:'positive',voice,condition:'prefix58.7s/2s-keyword-in-background',audio:out,onsetSec:58.7,sourceHash:u.sourceHash});
    }
    for(const voice of voices.slice(0,2)){const u=say(voice,POS[2]);
      add({id:'p-'+voiceTag(voice)+'-edge',label:'positive',voice,condition:'quiet/no-lead',audio:u.samples,onsetSec:0,sourceHash:u.sourceHash});}
    for(const voice of voices){for(const word of HOMOPHONE){const u=say(voice,word+'，帮我看一下。');
      add({id:'h-'+voiceTag(voice)+'-0',label:'homophone',voice,condition:'homophone/quiet',audio:concat([silence(0.2),u.samples]),sourceHash:u.sourceHash});}}
    for(const voice of voices.slice(0,2)){for(let i=0;i<NEAR.length;i++){const u=say(voice,NEAR[i]+'，帮我看一下。');
      add({id:'n-'+voiceTag(voice)+'-near'+i,label:'negative',voice,condition:'near-miss/quiet',audio:concat([silence(0.2),u.samples]),sourceHash:u.sourceHash});}}
    for(const voice of voices.slice(0,2)){for(let i=0;i<ORDINARY.length;i++){const u=say(voice,ORDINARY[i]),tag=voiceTag(voice);
      add({id:'n-'+tag+'-ord'+i,label:'negative',voice,condition:'ordinary/quiet',audio:concat([silence(0.2),u.samples]),sourceHash:u.sourceHash});
      if(i<4)add({id:'n-'+tag+'-ord'+i+'n',label:'negative',voice,condition:'ordinary/noise10',
        audio:mix(u.samples,scale(white(u.samples.length/SR,0x33+i),rms(u.samples)/Math.pow(10,10/20))),sourceHash:u.sourceHash});}}
    for(let i=0;i<4;i++)add({id:'n-noise'+i,label:'negative',voice:'none',condition:'noise-only',audio:scale(white(6+i,0x1000+i),i%2?0.02:0.06),sourceHash:'noise-'+i});
    for(let i=0;i<3;i++)add({id:'n-babble'+i,label:'negative',voice:'none',condition:'babble-only',audio:scale(babble(8,bedLines(i%2?'holdout':'dev'),0x2000+i),0.05),sourceHash:'babble-'+i});
    add({id:'n-silence',label:'negative',voice:'none',condition:'silence-only',audio:silence(8),sourceHash:'silence'});
    for(const voice of voices.slice(0,2)){const u=say(voice,DISTRACT[6]),tag=voiceTag(voice);
      add({id:'n-'+tag+'-prefix-nokw',label:'negative',voice,condition:'prefix-speech+babble/no-keyword',
        audio:place(scale(babble(20,bedLines(splitFor(u.sourceHash)),0x5150+voice.length),0.05),scale(u.samples,0.05),18),sourceHash:u.sourceHash});}
    for(const voice of voices.slice(0,2)){const u=say(voice,'贾维，你怎么看');
      add({id:'n-'+voiceTag(voice)+'-partial',label:'negative',voice,condition:'partial-jia-wei',audio:concat([silence(0.2),u.samples]),sourceHash:u.sourceHash});}
  }finally{
    for(const samples of cache.values())samples.fill(0);
    fs.rmSync(work,{recursive:true,force:true});
  }
  const manifest=validate({version:2,generatedBy:'scripts/voice-wake-corpus.cjs',source:'macOS say synthetic voices, public benchmark sentences only',
    sampleRate:SR,keyword:KEYWORD,voices,idRule:'voiceTag = first 8 hex of sha256(full voice name), so voices sharing an opening never collide',
    splitRule:'sha256(sourceHash)[0]%3: holdout, so one source recording never spans splits',
    sourceCount:new Set(cases.filter(c=>c.sourceHash&&!c.sourceHash.startsWith('noise-')&&!c.sourceHash.startsWith('babble-')&&c.sourceHash!=='silence').map(c=>c.sourceHash)).size,
    cases});
  const text=JSON.stringify(manifest,null,2);
  fs.writeFileSync(path.join(directory,'manifest.json'),text);
  fs.writeFileSync(path.join(directory,'manifest.sha256'),sha(Buffer.from(text))+'\n');
  return {directory,manifest,manifestSha256:sha(Buffer.from(text)),cases:cases.length};
}
// Structural invariants a frozen corpus must satisfy before it is used as evidence.
function validate(manifest){
  if(!Array.isArray(manifest?.cases)||!manifest.cases.length)throw new Error('manifest has no cases');
  const ids=new Set(),digests=new Set(),splitOfSource=new Map(),count={positive:0,negative:0,homophone:0};
  for(const c of manifest.cases){
    if(ids.has(c.id))throw new Error('duplicate id '+c.id);ids.add(c.id);
    if(digests.has(c.sha256))throw new Error('duplicate recording '+c.id);digests.add(c.sha256);
    if(c.split!==splitFor(c.sourceHash))throw new Error('case split does not follow its source '+c.id);
    if(splitOfSource.has(c.sourceHash)&&splitOfSource.get(c.sourceHash)!==c.split)throw new Error('source recording crosses splits '+c.id);
    splitOfSource.set(c.sourceHash,c.split);
    if(!(c.label in count))throw new Error('unknown label '+c.label);count[c.label]++;
  }
  if(count.positive<24)throw new Error('need at least 24 unique positives, got '+count.positive);
  if(count.negative<40)throw new Error('need at least 40 unique negatives, got '+count.negative);
  if(new Set(manifest.cases.filter(c=>c.label==='positive').map(c=>c.id)).size!==count.positive)throw new Error('positives are not unique');
  return manifest;
}
if(require.main===module){
  const options={};for(const arg of process.argv.slice(2)){const [k,v]=arg.split('=');if(!k.startsWith('--'))throw new Error('unexpected '+arg);options[k.slice(2)]=v;}
  const result=build({output:options.output,voiceLimit:Number(options.voices||5)});
  console.log(JSON.stringify({directory:result.directory,cases:result.cases,manifestSha256:result.manifestSha256,
    positives:result.manifest.cases.filter(c=>c.label==='positive').length,
    negatives:result.manifest.cases.filter(c=>c.label==='negative').length,
    homophones:result.manifest.cases.filter(c=>c.label==='homophone').length,
    voices:result.manifest.voices}));
}
module.exports={build,validate,sourceKey,splitFor,listVoices,readWav,voiceTag,KEYWORD,SR,rms,scale,concat,silence,white,rumble,babble,mix,place};
