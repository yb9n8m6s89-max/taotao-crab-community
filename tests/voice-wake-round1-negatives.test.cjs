'use strict';
// G1: the frozen corpus-v2 negative list is a permanent regression. The 48 distinct-sounding
// negatives (including 19 holdout) must never wake the shipped word. The 4 homophones are a
// separate column: they are reported, never folded into the 48, and never used to inflate counts.
// Audio is not committed (it lives on the cache disk); the list pins every recording hash.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {DEFAULT_WAKE_PREFERENCES}=require('../src/voice/wake-preferences.js');
const FIXTURE=path.resolve(__dirname,'fixtures/voice-wake-round1-negatives.json');
const CORPUS=process.env.CD_WAKE_CORPUS||'/Volumes/缓存盘/Claude/tmp/f-voice-20261028/wake/.tmp/corpus-v2';
const RUNTIME=process.env.CD_WAKE_KWS_RUNTIME||'/Volumes/缓存盘/Claude/tools/jarvis-wake-2.0.1-task1/runtime';
const MODEL=process.env.CD_WAKE_KWS_MODEL||'/Volumes/缓存盘/Claude/models/sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20';
const BENCHMARK=path.resolve(__dirname,'../scripts/voice-wake-benchmark.cjs');
const sha=buf=>crypto.createHash('sha256').update(buf).digest('hex');
const WORKER=path.resolve(__dirname,'../scripts/voice-wake-worker.cjs');
const list=JSON.parse(fs.readFileSync(FIXTURE,'utf8'));

test('negative regression list pins 48 negatives, 19 holdout and 4 separate homophones',()=>{
  assert.equal(list.corpus.manifestSha256,'db2408fefb3b11c0d18ee7f90d33caab791d0e2ab02e02a5e72c0492a267497e');
  assert.equal(list.negatives.length,48);
  assert.equal(list.negatives.filter(c=>c.split==='holdout').length,19);
  assert.equal(list.homophones.length,4);
  // 19 is inside 48; never count 67.
  assert.equal(new Set(list.negatives.map(c=>c.id)).size,48);
  assert.equal(new Set([...list.negatives,...list.homophones].map(c=>c.id)).size,52);
  assert.equal(new Set([...list.negatives,...list.homophones].map(c=>c.sha256)).size,52);
  for(const c of [...list.negatives,...list.homophones])assert.match(c.sha256,/^[a-f0-9]{64}$/);
});
test('the list still matches the frozen corpus manifest on disk',{skip:fs.existsSync(path.join(CORPUS,'manifest.json'))?false:'G1 not run: frozen corpus audio not found on this machine'},()=>{
  const raw=fs.readFileSync(path.join(CORPUS,'manifest.json'),'utf8');
  assert.equal(sha(Buffer.from(raw)),list.corpus.manifestSha256,'frozen manifest changed');
  const manifest=JSON.parse(raw),byId=new Map(manifest.cases.map(c=>[c.id,c]));
  for(const c of [...list.negatives,...list.homophones]){
    const actual=byId.get(c.id);
    assert.ok(actual,'missing from frozen manifest: '+c.id);
    assert.equal(actual.sha256,c.sha256,'recording hash changed: '+c.id);
    assert.equal(actual.split,c.split,'split changed: '+c.id);
    assert.equal(actual.condition,c.condition,'condition changed: '+c.id);
  }
});
const corpusReady=fs.existsSync(path.join(CORPUS,'manifest.json')),nativeReady=fs.existsSync(RUNTIME)&&fs.existsSync(MODEL);
const skipReason=!corpusReady?'G1 not run: frozen corpus audio not found on this machine'
  :!nativeReady?'G1 not run: native runtime/model not found (run with CD_WAKE_KWS_RUNTIME / CD_WAKE_KWS_MODEL / CD_WAKE_CORPUS set)':false;
test('G1 live: all 48 negatives (19 holdout included) stay silent',{skip:skipReason,timeout:900000},t=>{
  const word=DEFAULT_WAKE_PREFERENCES.word,sensitivity=DEFAULT_WAKE_PREFERENCES.sensitivity;
  // No --cells: use the worker's shipped default beam, so widening the search path later is
  // caught by this test instead of being pinned away.
  const evidence=process.env.CD_WAKE_ROUND1_REPORT;
  const report={generatedAt:new Date().toISOString(),corpus:CORPUS,manifestSha256:list.corpus.manifestSha256,
    word,sensitivity,beam:'worker-default',runtime:RUNTIME,model:MODEL,worker:{path:WORKER,sha256:sha(fs.readFileSync(WORKER))},cases:[],homophones:[]};
  function run(id){
    const out=path.join(os.tmpdir(),'wake-round1-neg-'+process.pid+'-'+id+'.json');
    const child=spawnSync(process.execPath,[BENCHMARK,'--case='+id,'--cells=default','--sensitivity='+sensitivity,
      '--corpus='+CORPUS,'--caseOut='+out,'--runtime='+RUNTIME,'--model='+MODEL,'--word='+word],
      {encoding:'utf8',timeout:120000,stdio:['ignore','ignore','pipe']});
    if(child.status!==0)throw new Error('case '+id+' failed: '+(child.stderr||''));
    const row=JSON.parse(fs.readFileSync(out,'utf8'));fs.rmSync(out,{force:true});return row;
  }
  for(const c of list.negatives){const row=run(c.id);report.cases.push({id:c.id,split:c.split,condition:c.condition,hit:row.hit,latencySec:row.latencySec,processedSec:row.processedSec});}
  for(const c of list.homophones){const row=run(c.id);report.homophones.push({id:c.id,split:c.split,condition:c.condition,hit:row.hit,latencySec:row.latencySec,processedSec:row.processedSec});}
  const triggered=report.cases.filter(c=>c.hit),holdout=report.cases.filter(c=>c.split==='holdout'),homoTriggered=report.homophones.filter(c=>c.hit);
  report.counts={negatives:report.cases.length,negativeTriggers:triggered.length,holdout:holdout.length,holdoutTriggers:holdout.filter(c=>c.hit).length,
    homophones:report.homophones.length,homophoneTriggers:homoTriggered.length};
  if(evidence)fs.writeFileSync(evidence,JSON.stringify(report,null,2)+'\n');
  t.diagnostic(`G1 word=${word} sensitivity=${sensitivity} beam=worker-default negatives=${report.counts.negatives} triggers=${report.counts.negativeTriggers} holdout=${report.counts.holdout} holdoutTriggers=${report.counts.holdoutTriggers}`);
  t.diagnostic(`homophones separate: ${report.counts.homophoneTriggers}/${report.counts.homophones} triggered (${homoTriggered.map(c=>c.id).join(',')||'none'})`);
  assert.deepEqual(triggered.map(c=>c.id),[],'negative recordings must not wake');
  assert.deepEqual(holdout.filter(c=>c.hit).map(c=>c.id),[],'holdout negatives must not wake');
});
