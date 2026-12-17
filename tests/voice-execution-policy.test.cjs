'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {resolveVoicePermission,requiresMouseRiskConfirmation}=require('../src/voice/execution-policy');

test('voice tasks never inherit bypassPermissions and never touch the global setting',()=>{
  const global={bypassPermissions:'bypassPermissions'};
  const policy=resolveVoicePermission({globalMode:global.bypassPermissions,voiceMode:'acceptEdits'});
  assert.deepEqual(policy,{ok:true,mode:'acceptEdits',source:'voice',riskConfirm:false});
  assert.equal(global.bypassPermissions,'bypassPermissions','global mode must stay untouched');
});
test('a new voice task always runs acceptEdits no matter how strict the global mode is',()=>{
  // 8.7: only existing conversations keep their own stricter mode; a fresh
  // voice task never inherits plan/default from the global setting.
  for(const mode of ['plan','default','acceptEdits','dontAsk','auto','bypassPermissions'])
    assert.deepEqual(resolveVoicePermission({globalMode:mode,voiceMode:'acceptEdits'}),{ok:true,mode:'acceptEdits',source:'voice',riskConfirm:false});
});
test('follow-global is available only as an explicit user choice and flags bypass risk',()=>{
  assert.deepEqual(resolveVoicePermission({globalMode:'bypassPermissions',voiceMode:'follow-global'}),{ok:true,mode:'bypassPermissions',source:'global',riskConfirm:true});
  assert.equal(requiresMouseRiskConfirmation(resolveVoicePermission({globalMode:'bypassPermissions',voiceMode:'follow-global'})),true);
  assert.equal(resolveVoicePermission({globalMode:'plan',voiceMode:'follow-global'}).riskConfirm,false);
});
test('a new window always runs acceptEdits or stricter, never a risk prompt',()=>{
  for(const destination of ['new-window','current-window']){
    const policy=resolveVoicePermission({globalMode:'bypassPermissions',voiceMode:'acceptEdits',destination});
    assert.equal(policy.mode,'acceptEdits');assert.equal(policy.riskConfirm,false);
  }
});
test('an existing conversation keeps its own mode and needs a click when it is bypass',()=>{
  assert.deepEqual(resolveVoicePermission({destination:'existing-session',globalMode:'acceptEdits',existing:{sessionId:'s',permissionMode:'bypassPermissions',busy:false}}),
    {ok:true,mode:'bypassPermissions',source:'existing',riskConfirm:true});
  assert.equal(resolveVoicePermission({destination:'existing-session',globalMode:'acceptEdits',existing:{sessionId:'s',permissionMode:'acceptEdits',busy:false}}).riskConfirm,false);
  assert.equal(resolveVoicePermission({destination:'existing-session',globalMode:'acceptEdits',existing:{sessionId:'s',busy:false}}).mode,'acceptEdits');
});
test('a busy, missing or unidentifiable existing conversation fails closed',()=>{
  for(const existing of [{sessionId:'s',busy:true},{sessionId:'s',permissionMode:'bypassPermissions',busy:true}])
    assert.deepEqual(resolveVoicePermission({destination:'existing-session',existing}),{ok:false,code:'VOICE_DESTINATION_BUSY',message:'这个对话正在执行任务，请等它结束后再交给它'});
  for(const existing of [null,undefined,{},'session'])
    assert.equal(resolveVoicePermission({destination:'existing-session',existing}).code,'VOICE_DESTINATION_UNAVAILABLE');
});
test('unknown modes, destinations and voice policies are refused instead of guessed',()=>{
  for(const input of [{globalMode:'admin'},{globalMode:''},{voiceMode:'bypassPermissions'},{voiceMode:'auto'},{destination:'shell'},{globalMode:'bypassPermissions',destination:'existing-session'}])
    assert.equal(resolveVoicePermission(input).code,input.destination==='existing-session'?'VOICE_DESTINATION_UNAVAILABLE':'VOICE_EXECUTION_POLICY',JSON.stringify(input));
});
test('a per-owner tightened mode survives the voice default, looser ones do not',()=>{
  // Phone force-ask keeps default/plan; it must never be upgraded to acceptEdits.
  for(const ownerMode of ['plan','default'])
    assert.deepEqual(resolveVoicePermission({globalMode:'bypassPermissions',voiceMode:'acceptEdits',ownerMode}),
      {ok:true,mode:ownerMode,source:'owner',riskConfirm:false});
  // Looser owner modes still get the safer voice default; desktop exact acceptEdits is unchanged.
  for(const ownerMode of ['acceptEdits','dontAsk','auto','bypassPermissions',undefined,null,'nonsense'])
    assert.deepEqual(resolveVoicePermission({globalMode:'default',voiceMode:'acceptEdits',ownerMode}),
      {ok:true,mode:'acceptEdits',source:'voice',riskConfirm:false});
  // The owner floor never weakens follow-global and never adds a risk prompt by itself.
  assert.deepEqual(resolveVoicePermission({globalMode:'default',voiceMode:'follow-global',ownerMode:'default'}),
    {ok:true,mode:'default',source:'global',riskConfirm:false});
});
test('the policy result carries only the decision, no path, key or prompt data',()=>{
  const policy=resolveVoicePermission({globalMode:'bypassPermissions',voiceMode:'acceptEdits'});
  assert.deepEqual(Object.keys(policy).sort(),['mode','ok','riskConfirm','source']);
  assert.equal(JSON.stringify(policy).includes('synthetic'),false);
});
test('the phone floor also refuses wider existing conversations instead of riding them',()=>{
  // Phone floor default: existing bypass/acceptEdits are wider -> refused.
  for(const mode of ['acceptEdits','dontAsk','auto','bypassPermissions'])
    assert.equal(resolveVoicePermission({destination:'existing-session',globalMode:'acceptEdits',voiceMode:'acceptEdits',
      ownerMode:'default',existing:{sessionId:'s',permissionMode:mode,busy:false}}).code,'VOICE_EXECUTION_POLICY');
  // Existing at or tighter than the floor keeps its own mode; bypass stays click-only.
  assert.deepEqual(resolveVoicePermission({destination:'existing-session',globalMode:'bypassPermissions',voiceMode:'acceptEdits',
    ownerMode:'default',existing:{sessionId:'s',permissionMode:'default',busy:false}}),{ok:true,mode:'default',source:'existing',riskConfirm:false});
  // Desktop has no floor: existing bypass still rides with a click confirmation.
  assert.deepEqual(resolveVoicePermission({destination:'existing-session',globalMode:'acceptEdits',voiceMode:'acceptEdits',
    existing:{sessionId:'s',permissionMode:'bypassPermissions',busy:false}}),{ok:true,mode:'bypassPermissions',source:'existing',riskConfirm:true});
});
