'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const corpus=process.env.CD_BARGE_CORPUS||'/Volumes/缓存盘/Claude/tmp/voice-round1-20261029/wake/.tmp/round1-corpus-4v';
test('fixed real speech plus residual echo improves interruption without triggering on echo alone',{skip:fs.existsSync(corpus+'/manifest.json')?false:'public speech fixtures not present'},()=>{
  const result=require('../scripts/voice-barge-benchmark.cjs').benchmark({corpus});
  assert.equal(result.counts.positive,12);assert.equal(result.counts.negative,4);
  assert.equal(result.counts.oldHits,4);assert.ok(result.counts.newHits>=11);
  assert.equal(result.counts.oldFalse,0);assert.equal(result.counts.newFalse,0);
  assert.equal(new Set(result.rows.map(r=>r.sha256)).size,2);
});
