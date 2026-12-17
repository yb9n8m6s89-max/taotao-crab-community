'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),fsp=fs.promises,path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {sourceKey,splitFor,validate,build,voiceTag}=require('../scripts/voice-wake-corpus.cjs');
const {openCorpus,beamOverrideSupported,MAX_SAMPLES}=require('../scripts/voice-wake-benchmark.cjs');
const say=fs.existsSync('/usr/bin/say');
const sha=buf=>crypto.createHash('sha256').update(buf).digest('hex');
function manifest(cases,extra={}){return {version:2,keyword:'贾维斯',voices:['Tingting','Meijia'],splitRule:'test',...extra,cases};}
function card(id,{label='positive',sourceHash='s'+id,split=null,digest=null}={}){
  return {id,label,voice:'Tingting',condition:'quiet',split:split||splitFor(sourceHash),sourceHash,file:id+'.f32',samples:4,sha256:digest||('d'+id)};
}
test('voice tags cover the whole voice name so Eddy Mainland and Taiwan never share ids',()=>{
  const mainland='Eddy (中文（中国大陆）)',taiwan='Eddy (中文（台湾）)';
  assert.equal(Buffer.from(mainland).toString('hex').slice(0,6),Buffer.from(taiwan).toString('hex').slice(0,6),'the old 3-byte prefix really did collide');
  assert.notEqual(voiceTag(mainland),voiceTag(taiwan));
  assert.equal(voiceTag(mainland),voiceTag(mainland),'the same voice is stable');
  assert.match(voiceTag(mainland),/^[0-9a-f]{8}$/);
});
test('source key covers the whole text, not a byte prefix',()=>{
  // The v1 builder keyed its say() cache with Buffer.from(text).toString('hex').slice(0,16),
  // i.e. the first 8 UTF-8 bytes, so these two sentences collided onto one recording.
  const a=sourceKey('Tingting','贾维斯，帮我看一下。'),b=sourceKey('Tingting','贾维斯你好，今天星期几');
  assert.notEqual(a,b);
  assert.equal(Buffer.from('贾维斯').toString('hex').slice(0,16),Buffer.from('贾维斯，帮我看一下。').toString('hex').slice(0,16),'the old prefix really did collide');
  assert.equal(sourceKey('Tingting','贾维斯'),sourceKey('Tingting','贾维斯'),'the same utterance is stable');
  assert.notEqual(sourceKey('Tingting','贾维斯'),sourceKey('Meijia','贾维斯'),'voices stay separate');
  assert.notEqual(sourceKey('Tingting','贾维斯',160),sourceKey('Tingting','贾维斯',140),'rate stays part of the key');
});
test('split is derived from the source recording so a take never straddles development and holdout',()=>{
  const source=sourceKey('Tingting','贾维斯，帮我看一下。');
  assert.equal(splitFor(source),splitFor(source));
  assert.ok(['dev','holdout'].includes(splitFor(source)));
  const positives=[];for(let i=0;i<40;i++)positives.push(card('p'+i,{sourceHash:sourceKey('Tingting','贾维斯'+i)}));
  const negatives=[];for(let i=0;i<40;i++)negatives.push(card('n'+i,{label:'negative',sourceHash:sourceKey('Meijia','天气'+i)}));
  const ok=validate(manifest([...positives,...negatives]));
  assert.equal(ok.cases.length,80);
  const leaked=manifest([...positives,...negatives,card('x',{sourceHash:source,split:splitFor(source)==='dev'?'holdout':'dev'})]);
  assert.throws(()=>validate(leaked),/source recording crosses splits|split does not follow/);
});
test('validation rejects duplicate recordings, duplicate ids, unknown labels and thin corpora',()=>{
  const positives=[];for(let i=0;i<24;i++)positives.push(card('p'+i,{sourceHash:'s'+i}));
  const negatives=[];for(let i=0;i<40;i++)negatives.push(card('n'+i,{label:'negative',sourceHash:'t'+i}));
  assert.doesNotThrow(()=>validate(manifest([...positives,...negatives])));
  assert.throws(()=>validate(manifest([...positives,...negatives,card('dup',{digest:'dp0',sourceHash:'u'})])),/duplicate recording/);
  assert.throws(()=>validate(manifest([...positives,...negatives,card('p0',{sourceHash:'v'})])),/duplicate id/);
  assert.throws(()=>validate(manifest([...positives,...negatives,card('z',{label:'maybe'})])),/unknown label/);
  assert.throws(()=>validate(manifest([...positives.slice(0,10),...negatives])),/at least 24 unique positives/);
  assert.throws(()=>validate(manifest([...positives,...negatives.slice(0,10)])),/at least 40 unique negatives/);
});
test('a manifest cannot point the benchmark at a file outside its own corpus directory',async t=>{
  // One uniquely owned root; the corpus and the would-be escape file both live inside it, so
  // cleanup can never touch another test's temp files (or os.tmpdir itself).
  const root=await fsp.mkdtemp(path.join(os.tmpdir(),'wake-corpus-paths-'));t.after(()=>fsp.rm(root,{recursive:true,force:true}));
  const dir=path.join(root,'corpus');fs.mkdirSync(dir);
  const outside=path.join(root,'escape.f32');fs.writeFileSync(outside,Buffer.alloc(16));
  const cases=[{...card('escape'),file:'../escape.f32',samples:4,sha256:sha(Buffer.alloc(16))}];
  fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest(cases)));
  assert.throws(()=>openCorpus(dir,'all',''),/invalid recording name/);
  const wrong={...card('short'),file:'short.f32',samples:99,sha256:'0'};
  fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest([wrong])));
  fs.writeFileSync(path.join(dir,'short.f32'),Buffer.alloc(16));
  assert.throws(()=>openCorpus(dir,'all',''),/size mismatch/);
});
test('recordings are rejected before reading when they are symlinks, empty or implausibly long',async t=>{
  const root=await fsp.mkdtemp(path.join(os.tmpdir(),'wake-corpus-guards-'));t.after(()=>fsp.rm(root,{recursive:true,force:true}));
  const dir=path.join(root,'corpus');fs.mkdirSync(dir);
  const real=path.join(root,'real.f32'),payload=Buffer.alloc(16);fs.writeFileSync(real,payload);
  // Same size and hash as a real case, but reached through a symlink inside the corpus.
  fs.symlinkSync(real,path.join(dir,'link.f32'));
  const write=c=>fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest([c])));
  write({...card('link'),file:'link.f32',samples:4,sha256:sha(payload)});
  assert.throws(()=>openCorpus(dir,'all',''),/must not be a symlink/);
  for(const samples of [0,-4,4.5,MAX_SAMPLES+1]){
    write({...card('count'),file:'count.f32',samples,sha256:'0'});
    assert.throws(()=>openCorpus(dir,'all',''),samples>MAX_SAMPLES?/exceeds 120 seconds/:/invalid sample count/,JSON.stringify({samples}));
  }
});
test('beam override support is read from the factory signature, not its body',()=>{
  assert.equal(beamOverrideSupported((config,{sherpa,pinyin,maxActivePaths=8}={})=>{}),true);
  assert.equal(beamOverrideSupported((config,{sherpa,pinyin})=>{}),false);
  assert.equal(beamOverrideSupported(function makeSpotter(config,{sherpa,pinyin}){}),false);
});
test('the generator writes a frozen corpus that satisfies its own invariants and refuses to overwrite',{skip:!say,timeout:600000},async t=>{
  const root=await fsp.mkdtemp(path.join(os.tmpdir(),'wake-corpus-build-'));t.after(()=>fsp.rm(root,{recursive:true,force:true}));
  const output=path.join(root,'corpus');
  const result=build({output,voiceLimit:3});
  const read=JSON.parse(fs.readFileSync(path.join(output,'manifest.json'),'utf8'));
  assert.equal(fs.readFileSync(path.join(output,'manifest.sha256'),'utf8').trim(),sha(Buffer.from(JSON.stringify(read,null,2))));
  assert.equal(result.manifestSha256,sha(Buffer.from(JSON.stringify(read,null,2))));
  assert.ok(read.voices.length>=2,'at least two Mac Chinese voices');
  const positives=read.cases.filter(c=>c.label==='positive'),negatives=read.cases.filter(c=>c.label==='negative');
  assert.ok(positives.length>=24,'unique positives '+positives.length);
  assert.ok(negatives.length>=40,'unique negatives '+negatives.length);
  assert.equal(new Set(read.cases.map(c=>c.sha256)).size,read.cases.length,'every recording is distinct');
  assert.equal(new Set(read.cases.map(c=>c.id)).size,read.cases.length,'every case id is distinct');
  const splitOfSource=new Map();
  for(const c of read.cases){if(splitOfSource.has(c.sourceHash))assert.equal(splitOfSource.get(c.sourceHash),c.split);splitOfSource.set(c.sourceHash,c.split);}
  assert.ok(read.cases.some(c=>c.split==='holdout')&&read.cases.some(c=>c.split==='dev'));
  assert.throws(()=>build({output,voiceLimit:2}),/refusing to overwrite/);
  for(const c of read.cases)assert.equal(fs.statSync(path.join(output,c.file)).size,c.samples*4);
});
