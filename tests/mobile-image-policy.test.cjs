'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {imagePolicy,resizedSize}=require('../remote/web/image-policy');
test('D12 explicit Claude versions select the documented resolution tier',()=>{
  assert.equal(imagePolicy('claude-opus-4-7').tier,'high');
  assert.equal(imagePolicy('claude-sonnet-4-6').tier,'standard');
  assert.equal(imagePolicy('claude-sonnet-4-20250514').tier,'standard');
  assert.equal(imagePolicy('claude-3-5-sonnet-20241022').tier,'standard');
});
test('D12 aliases and third-party models do not claim an unverified Claude resolution',()=>{
  for(const ref of ['sonnet','opus','ext:provider:claude-opus-4-7','some-model',''])assert.equal(imagePolicy(ref).tier,'unknown');
});
test('D12 standard dimensions obey edge and patch limits, including a portrait under the edge limit',()=>{
  const p=imagePolicy('claude-sonnet-4-6');
  assert.deepEqual(resizedSize(1920,1080,p),[1456,819]);
  assert.deepEqual(resizedSize(2000,1500,p),[1269,952]);
  assert.deepEqual(resizedSize(1075,1520,p),[924,1307]);
});
test('D12 high resolution preserves a useful screenshot and fits a 4K image without stretching',()=>{
  const p=imagePolicy('claude-opus-4-7');
  assert.deepEqual(resizedSize(2000,1500,p),[2000,1500]);
  assert.deepEqual(resizedSize(3840,2160,p),[2576,1449]);
  assert.deepEqual(resizedSize(2160,3840,p),[1449,2576]);
});
test('D12 small images remain unchanged and unknown models use only the stated local bound',()=>{
  assert.deepEqual(resizedSize(200,200,imagePolicy('claude-opus-4-7')),[200,200]);
  assert.deepEqual(resizedSize(4000,2000,imagePolicy('sonnet')),[2000,1000]);
  assert.throws(()=>resizedSize(0,200,imagePolicy('sonnet')));
});
