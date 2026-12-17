'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{execFile}=require('node:child_process'),{promisify}=require('node:util');const exec=promisify(execFile);
test('compiled capture resamples a larger synthetic hardware block without opening a microphone',{skip:!process.env.CD_WAKE_CAPTURE_TEST_BIN},async()=>{
  const {stdout}=await exec(process.env.CD_WAKE_CAPTURE_TEST_BIN,['--self-test'],{timeout:5000});const result=JSON.parse(stdout);assert.equal(result.sampleRate,16000);assert.equal(result.channels,1);assert.equal(result.finite,true);assert.ok(result.warmupFrames>=1200&&result.warmupFrames<=1600);assert.ok(result.frames>=1500&&result.frames<=1700);
});
