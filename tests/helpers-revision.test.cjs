'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createHelpersRevision}=require('../src/helpers/revision');
const {stripVoiceSecrets,preserveVoiceServices}=require('../src/voice/service-config');

test('stale desktop helper snapshots cannot overwrite a newer disabled agent',()=>{
 const revisions=createHelpersRevision({stripVoiceSecrets,preserveVoiceServices}),secret='synthetic-provider-key',current={agents:{codex:{enabled:true}},providers:[{apiKey:secret}],voiceServices:{version:1,services:[]}};
 const old=revisions.present(current),next={...current,agents:{codex:{enabled:false}}};assert.doesNotMatch(old._revision,new RegExp(secret));assert.throws(()=>revisions.prepare({...old,enabled:true},next),/变化/);assert.equal(next.agents.codex.enabled,false);
 const fresh=revisions.present(next),patched=revisions.prepare({...fresh,enabled:true},next);assert.equal(patched.agents.codex.enabled,false);assert.equal(patched.enabled,true);assert.equal(patched._revision,undefined);
});
test('ordinary helper snapshots preserve the latest private voice services and require a revision',()=>{
 const revisions=createHelpersRevision({stripVoiceSecrets,preserveVoiceServices}),old={agents:{codex:{enabled:true}},voiceServices:{version:1,services:[]}},snapshot=revisions.present(old),updated={...old,voiceServices:{version:1,services:[{id:'private'}]}};
 assert.deepEqual(revisions.prepare(snapshot,updated).voiceServices,updated.voiceServices);assert.throws(()=>revisions.prepare({agents:{}},updated),/变化/);assert.throws(()=>revisions.prepare({...snapshot,_revision:'forged'},updated),/变化/);
});
