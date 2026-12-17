'use strict';
// Pure reporting/validation tests for the 8.8 old-vs-new wake-word evaluation.
// No audio and no native runtime is required here; the measured run is exercised by
// scripts/voice-wake-round1-compare.cjs and recorded under .tmp/round1/.
const test=require('node:test'),assert=require('node:assert/strict');
const {summarize,pairCaseSets,verdict,GROUP_OF_LABEL}=require('../scripts/voice-wake-round1-compare.cjs');
const {validateRound1,sentenceHash,sentenceSplit,LONG_SENTENCES,SHORT_SENTENCES}=require('../scripts/voice-wake-round1-corpus.cjs');

const row=(id,label,{hit=false,split='dev',condition='normal/lead0.3',latencySec=null,caseHash='h-'+id,recordingSha256='s-'+id}={})=>({id,label,hit,split,condition,latencySec,caseHash,recordingSha256});

test('summary keeps long, short, negative and homophone groups apart',()=>{
  const rows=[
    row('l1','long-positive',{hit:true,split:'dev',condition:'normal/lead0.3',latencySec:0.4}),
    row('l2','long-positive',{hit:false,split:'holdout',condition:'noise10/white'}),
    row('s1','short-positive',{hit:true,split:'dev',condition:'short/quiet'}),
    row('n1','negative',{hit:false,split:'holdout',condition:'near-miss/quiet'}),
    row('h1','homophone',{hit:true,split:'dev',condition:'homophone/quiet'}),
  ];
  const s=summarize(rows);
  assert.equal(GROUP_OF_LABEL['long-positive'],'longPositive');
  assert.equal(s.byGroup.longPositive.total,2);
  assert.equal(s.byGroup.longPositive.hits,1);
  assert.equal(s.byGroup.longPositive.hitRatePct,50);
  // The short word must never enter the new-word positive denominator.
  assert.equal(s.byGroup.shortPositive.total,1);
  assert.equal(s.byGroup.shortPositive.hits,1);
  assert.equal(s.byGroup.longPositive.total+s.byGroup.shortPositive.total,3);
  assert.equal(s.byGroup.negative.total,1);
  assert.equal(s.byGroup.negative.hits,0);
  assert.equal(s.byGroup.homophone.hits,1);
  assert.equal(s.bySplit.longPositive.dev.total,1);
  assert.equal(s.bySplit.longPositive.holdout.total,1);
  assert.equal(s.byCondition.longPositive['noise10/white'].total,1);
  assert.deepEqual(s.byGroup.longPositive.misses,['l2']);
});

test('pairing rejects missing or audio-mismatched cases before any comparison',()=>{
  const oldRows=[row('a','long-positive'),row('b','long-positive')];
  assert.equal(pairCaseSets(oldRows,[row('a','long-positive'),row('b','long-positive')]).ok,true);
  const missing=pairCaseSets(oldRows,[row('a','long-positive')]);
  assert.equal(missing.ok,false);
  assert.deepEqual(missing.missing,['b']);
  const mismatch=pairCaseSets(oldRows,[row('a','long-positive',{caseHash:'other'}),row('b','long-positive')]);
  assert.equal(mismatch.ok,false);
  assert.deepEqual(mismatch.mismatched,[{id:'a',oldCaseHash:'h-a',newCaseHash:'other',oldRecordingSha256:'s-a',newRecordingSha256:'s-a'}]);
  const identity=pairCaseSets(oldRows,[row('a','long-positive',{recordingSha256:'different'}),row('b','long-positive')]);
  assert.equal(identity.ok,false);
  assert.equal(identity.mismatched.length,1);
  // Duplicate ids must be rejected, never silently deduplicated by the pairing Map.
  const duplicate=pairCaseSets([row('a','long-positive'),row('a','long-positive',{caseHash:'h2'})],[row('a','long-positive'),row('b','long-positive')]);
  assert.equal(duplicate.ok,false);
  assert.deepEqual(duplicate.duplicates,['a']);
});

test('verdict only declares clearly worse on the pre-registered rules',()=>{
  const make=(hits)=>hits.map((hit,i)=>row('l'+i,'long-positive',{hit,split:i<2?'dev':'holdout',latencySec:hit?0.4:null}));
  const equal=verdict(make([true,false,true]),make([true,false,true]));
  assert.equal(equal.clearlyWorse,false);
  // 1/3 vs 3/3 = 67 points, and l0/l2 are lost holdout/dev.
  const drop=verdict(make([true,true,true]),make([true,false,false]));
  assert.equal(drop.clearlyWorse,true);
  assert.match(drop.reasons.join(' '),/命中率/);
  // A small drop alone (1 of 12, miss on dev) is not "clearly worse".
  const ten=Array.from({length:12},(_,i)=>row('t'+i,'long-positive',{hit:i>0,split:i<4?'dev':'holdout',latencySec:0.4}));
  const nine=ten.map((r,i)=>({...r,hit:i!==1}));
  const small=verdict(ten,nine);
  assert.equal(small.clearlyWorse,false);
  // New false trigger on a negative is always a regression.
  const negOld=[row('n','negative',{hit:false})],negNew=[row('n','negative',{hit:true})];
  const falseWake=verdict(ten,ten,negOld,negNew);
  assert.equal(falseWake.clearlyWorse,true);
  assert.match(falseWake.reasons.join(' '),/误唤醒/);
  // Median latency growing by half a second is a regression.
  const slow=ten.map(r=>({...r,latencySec:1.0}));
  const latency=verdict(ten,slow);
  assert.equal(latency.clearlyWorse,true);
  assert.match(latency.reasons.join(' '),/延迟/);
});

test('round1 manifest validation groups holdout by source sentence and keeps the short word separate',()=>{
  const voice='Tingting';
  const long=(text,split,extra={})=>({id:'lp-'+sentenceHash(text).slice(0,8),label:'long-positive',spokenWord:'你好贾维斯',voice,condition:'normal/lead0.3',split,sentence:text,sentenceHash:sentenceHash(text),sourceHash:'src-'+text,file:'x.f32',samples:4,sha256:'sha-'+text,...extra});
  const short=(text)=>({id:'sp-'+sentenceHash(text).slice(0,8),label:'short-positive',spokenWord:'贾维斯',voice,condition:'short/quiet',split:sentenceSplit(text),sentence:text,sentenceHash:sentenceHash(text),sourceHash:'src-'+text,file:'y.f32',samples:4,sha256:'sha-'+text});
  const textA=LONG_SENTENCES[0],textB=LONG_SENTENCES.find(t=>sentenceSplit(t)!==sentenceSplit(textA))||LONG_SENTENCES[1];
  const conditions=['normal/lead0.3','weak015/lead0.5','weak006/lead0.5','noise10/white','noise3/white','prefix5.3-snr15','prefix21.7-snr15','prefix21.7-silence/snr15'];
  const cases=LONG_SENTENCES.map((text,i)=>long(text,sentenceSplit(text),{id:'lp-'+i,condition:conditions[i%conditions.length],sha256:'sha-'+i}));
  cases.push(short(SHORT_SENTENCES[0]));
  const ok={version:1,keyword:'你好贾维斯',voices:['Tingting','Meijia','Sinji'],cases};
  assert.equal(validateRound1(ok).cases.length,cases.length);
  assert.throws(()=>validateRound1({...ok,cases:[...cases,long(textB,sentenceSplit(textB)==='dev'?'holdout':'dev',{id:'lp-cross',condition:'normal/lead0.3',sha256:'sha-cross'})]}),/sentence.*split|split.*sentence/i);
  assert.throws(()=>validateRound1({...ok,cases:[...cases,{...long(textA,sentenceSplit(textA),{id:'lp-word',condition:'normal/lead0.3',sha256:'sha-word'}),spokenWord:'贾维斯'}]}),/long-positive.*你好贾维斯|你好贾维斯.*long-positive/);
  assert.throws(()=>validateRound1({...ok,voices:['Tingting','Meijia']}),/at least 3/);
  assert.throws(()=>validateRound1({...ok,cases:cases.map(c=>({...c,sha256:'same'}))}),/duplicate/);
});
