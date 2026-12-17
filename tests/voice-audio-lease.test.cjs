'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createAudioLease}=require('../src/voice/audio-lease');
test('local and online jobs share one owner lease, while other windows remain independent',()=>{
  const leases=createAudioLease(),release=leases.claim('desktop:1');
  assert.throws(()=>leases.claim('desktop:1'),{code:'VOICE_BUSY'});const other=leases.claim('desktop:2');release();const next=leases.claim('desktop:1');release();assert.throws(()=>leases.claim('desktop:1'),{code:'VOICE_BUSY'});next();other();assert.equal(leases.size,0);
});
test('lease registry is bounded and refuses invalid owner values',()=>{
  const leases=createAudioLease({maxOwners:1});assert.throws(()=>leases.claim(''),{code:'VOICE_OWNER_INVALID'});const release=leases.claim('desktop:1');assert.throws(()=>leases.claim('desktop:2'),{code:'VOICE_BUSY'});release();assert.equal(leases.size,0);
});
