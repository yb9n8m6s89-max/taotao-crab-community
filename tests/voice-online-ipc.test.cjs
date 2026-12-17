'use strict';
// The trusted remote adapter shares the same configuration/start fence.
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {registerOnlineVoiceIpc}=require('../src/voice/online-ipc');
const service=()=>({id:'qwen-fixture',vendor:'qwen',enabled:true,region:'cn-beijing',workspaceId:'workspace-fixture',auth:{mode:'api-key',apiKey:'fixture-private-value'},asrModel:'qwen-audio-3.1-asr-flash-streaming',ttsModel:'qwen-audio-3.1-tts-flash',clonedVoices:[]});
test('desktop TTS forwards optional fastResponse only as a boolean without allowing new engine fields',async()=>{
  const inputs=[],h=fixture({online:{startSynthesis:async(owner,input)=>(inputs.push({owner,...input}),{requestId:input.requestId})}}),requestId=crypto.randomUUID();
  assert.equal((await h.call('tts-start',{requestId,text:'快一点。',fastResponse:true})).requestId,requestId);assert.equal(inputs[0].fastResponse,true);assert.equal(inputs[0].owner,'desktop:1');
  assert.equal((await h.call('tts-start',{requestId,text:'测试。',fastResponse:false})).requestId,requestId);for(const extra of [{fastResponse:1},{fastResponse:'true'},{fastResponse:null},{engine:'mac'}])assert.equal((await h.call('tts-start',{requestId,text:'无效。',...extra})).code,'VOICE_REQUEST_INVALID');assert.equal(inputs.length,2);
});
function fixture(extra={}){
  const routes=new Map(),calls=[];let helpers={enabled:true,providers:[],voiceServices:{version:1,services:[service()]}};
  const online={startRecognition:async(o,p)=>{calls.push(['asr',o,p]);return {requestId:p.requestId};},pushRecognition:async()=>({accepted:true}),finishRecognition:async()=>({text:'测试文字'}),startSynthesis:async()=>({}),readSynthesis:async()=>({done:true}),listVoices:async()=>[],closeOwner:async o=>calls.push(['close',o]),cancelAll:async()=>calls.push(['cancel-all']),...extra.online};
  const clones={list:()=>({voices:[],operations:[]}),create:async()=>({status:'unknown'}),refresh:async()=>({status:'succeeded'}),remove:async()=>({status:'succeeded'}),confirmActivation:()=>({billingStatus:'activation-approved'}),...extra.clones};
  const bridge=registerOnlineVoiceIpc({handle:(name,fn)=>routes.set(name,fn),getOwner:e=>'desktop:'+e.id,getHelpers:()=>helpers,saveHelpers:value=>{helpers=value;},online,clones,getSecrets:()=>['fixture-private-value'],onConfig:async()=>calls.push(['config']),openLink:async link=>calls.push(['link',link]),...extra.options});
  const revision=()=>crypto.createHash('sha256').update(JSON.stringify(helpers.voiceServices??null)).digest('hex');
  return {bridge,routes,calls,getHelpers:()=>helpers,revision,call:(name,payload,e={id:1})=>routes.get('voice-online:'+name)(e,name==='save-services'&&!Object.hasOwn(payload||{},'expectedRevision')?{...payload,expectedRevision:revision()}:payload)};
}
test('training preview route accepts only desktop service and voice identity and returns no credentials',async()=>{
  const inputs=[],bytes=new Uint8Array([1,2,3]),h=fixture({clones:{preview:async input=>(inputs.push(input),{bytes,mime:'audio/mpeg',engine:'doubao',voice:input.id})}});
  assert.equal(typeof h.routes.get('voice-online:clone-preview'),'function');
  for(const extra of [{owner:'desktop:2'},{url:'https://bad.invalid'},{config:{}},{targetModel:'fake'},{billingMode:'postpay'},{activationConfirmed:true}])assert.equal((await h.call('clone-preview',{serviceId:'doubao-fixture',id:'CrabVoice_existing',...extra})).code,'VOICE_REQUEST_INVALID');
  const result=await h.call('clone-preview',{serviceId:'doubao-fixture',id:'CrabVoice_existing'});assert.deepEqual(result,{bytes,mime:'audio/mpeg',engine:'doubao',voice:'CrabVoice_existing'});assert.equal(inputs.length,1);assert.deepEqual(Object.keys(inputs[0]).sort(),['id','serviceId','signal']);
  const phone=fixture({options:{getOwner:()=> 'phone:fixture'},clones:{preview:()=>assert.fail('phone cannot access clone management')}});assert.equal((await phone.call('clone-preview',{serviceId:'doubao-fixture',id:'CrabVoice_existing'})).code,'VOICE_REQUEST_INVALID');
});
test('training preview is exclusive with same-owner operations, activation and service save',async()=>{
  let finish;const gate=new Promise(r=>finish=r),h=fixture({clones:{preview:()=>gate}});assert.equal(typeof h.routes.get('voice-online:clone-preview'),'function');const input={serviceId:'doubao-fixture',id:'CrabVoice_existing'},pending=h.call('clone-preview',input);await Promise.resolve();
  try{assert.equal((await h.call('clone-preview',input)).code,'VOICE_BUSY');assert.equal((await h.call('clone-refresh',input)).code,'VOICE_BUSY');assert.equal((await h.call('clone-activate',{...input,confirmed:true},{id:2})).code,'VOICE_BUSY');assert.equal((await h.call('save-services',{services:[]})).code,'VOICE_BUSY');}
  finally{finish({bytes:new Uint8Array([1]),mime:'audio/mpeg',engine:'doubao',voice:input.id});await pending;}
  for(const action of ['save','activate']){
    let release,previews=0;const busy=new Promise(r=>release=r),other=fixture({online:{cancelAll:()=>busy},clones:{confirmActivation:()=>busy,preview:()=>{previews++;}}});
    const blocked=action==='save'?other.call('save-services',{services:[]}):other.call('clone-activate',{...input,confirmed:true});await Promise.resolve();
    try{assert.equal((await other.call('clone-preview',input,{id:2})).code,'VOICE_BUSY');assert.equal(previews,0);}finally{release({billingStatus:'activation-approved'});await blocked;}
  }
});
test('owner close, general cancel and dispose await preview cleanup and suppress zeroed late audio',async()=>{
  for(const stop of ['close','cancel','dispose']){
    let finish,signal,releases=0,closed=false;const gate=new Promise(r=>finish=r),bytes=new Uint8Array([8,9]),h=fixture({options:{claim:()=>()=>releases++},clones:{preview:async input=>{signal=input.signal;await gate;return {bytes,mime:'audio/mpeg',engine:'doubao',voice:input.id};}}});
    assert.equal(typeof h.routes.get('voice-online:clone-preview'),'function');const pending=h.call('clone-preview',{serviceId:'doubao-fixture',id:'CrabVoice_existing'});await Promise.resolve();
    const stopping=(stop==='close'?h.bridge.closeOwner('desktop:1'):stop==='cancel'?h.call('cancel'):h.bridge.dispose()).then(()=>closed=true);assert.equal(signal.aborted,true);await Promise.resolve();assert.equal(closed,false);assert.equal(releases,0);
    finish();await stopping;const result=await pending;assert.equal(result.code,'VOICE_AUDIO_CANCELLED');assert.ok(bytes.every(byte=>byte===0));assert.equal(releases,1);
  }
});
test('another owner and request-specific audio cancellation cannot cancel a training preview',async()=>{
  let finish,signal;const gate=new Promise(r=>finish=r),h=fixture({online:{cancel:async()=>({cancelled:false})},clones:{preview:async input=>{signal=input.signal;await gate;return {bytes:new Uint8Array([1]),mime:'audio/mpeg',engine:'doubao',voice:input.id};}}});assert.equal(typeof h.routes.get('voice-online:clone-preview'),'function');
  const pending=h.call('clone-preview',{serviceId:'doubao-fixture',id:'CrabVoice_existing'});await Promise.resolve();await h.bridge.closeOwner('desktop:2');await h.call('cancel',{requestId:crypto.randomUUID()});assert.equal(signal.aborted,false);finish();assert.equal((await pending).engine,'doubao');
});
test('training preview errors retain only fixed public wording',async()=>{
  const h=fixture({clones:{preview:async()=>{throw Object.assign(Error('fixture-private-value https://signed.invalid/path?token=hidden'),{code:'VOICE_PREVIEW_UNAVAILABLE'});}}});assert.equal(typeof h.routes.get('voice-online:clone-preview'),'function');
  assert.deepEqual(await h.call('clone-preview',{serviceId:'doubao-fixture',id:'CrabVoice_existing'}),{code:'VOICE_PREVIEW_UNAVAILABLE',error:'此音色暂未提供可用的训练试听，请刷新状态后重试'});
});
test('preview IPC projects audio only and zeroes bytes if validation, public filtering or lease release fails',async()=>{
  const input={serviceId:'doubao-fixture',id:'CrabVoice_existing'},bytes=new Uint8Array([1,2]),good={bytes,mime:'audio/mpeg',engine:'doubao',voice:input.id};
  const h=fixture({clones:{preview:async()=>({...good,demo_audio:'https://signed.invalid/private',auth:{apiKey:'fixture-private-value'}})}});
  assert.deepEqual(Object.keys(await h.call('clone-preview',input)).sort(),['bytes','engine','mime','voice']);assert.equal(bytes[0],1);
  for(const failure of ['wrong-voice','wrong-mime','filter','release']){
    const held=new Uint8Array([3,4]),options=failure==='filter'?{getSecrets:()=>{throw Error('fixture-private-value');}}:failure==='release'?{claim:()=>()=>{throw Error('fixture-private-value');}}:{};
    const broken=fixture({options,clones:{preview:async()=>({...good,bytes:held,...(failure==='wrong-voice'?{voice:'other-voice'}:{}),...(failure==='wrong-mime'?{mime:'text/html'}:{})})}});
    const result=await broken.call('clone-preview',input);assert.ok(result.error,failure);assert.doesNotMatch(JSON.stringify(result),/fixture-private|https:/);assert.ok(held.every(byte=>byte===0),failure);
  }
});
test('audio cleanup fences new training previews before claiming or downloading',async()=>{
  let finish,claims=0,downloads=0;const gate=new Promise(r=>finish=r),h=fixture({options:{claim:()=>{claims++;return ()=>{};}},online:{cancelAll:()=>gate},clones:{preview:async input=>{downloads++;return {bytes:new Uint8Array([1]),mime:'audio/mpeg',engine:'doubao',voice:input.id};}}});
  const stopping=h.bridge.cancelAudio({ownerPrefix:'desktop:'});
  try{const result=await h.call('clone-preview',{serviceId:'doubao-fixture',id:'CrabVoice_existing'});assert.equal(result.code,'VOICE_BUSY');assert.equal(claims,0);assert.equal(downloads,0);}finally{finish();await stopping;}
});
test('training preview rechecks the audio fence immediately before its deferred provider call',async()=>{
  let finish,stopping,downloads=0,released=0;const gate=new Promise(r=>finish=r),h=fixture({options:{claim:()=>{stopping=h.bridge.cancelAudio({ownerPrefix:'desktop:'});return ()=>released++;}},online:{cancelAll:()=>gate},clones:{preview:async input=>{downloads++;return {bytes:new Uint8Array([1]),mime:'audio/mpeg',engine:'doubao',voice:input.id};}}});
  try{const result=await h.call('clone-preview',{serviceId:'doubao-fixture',id:'CrabVoice_existing'});assert.equal(result.code,'VOICE_BUSY');assert.equal(downloads,0);assert.equal(released,1);}finally{finish();await stopping;}
});
test('audio cleanup aborts and awaits only previews in its owner scope without cancelling clone side effects',async()=>{
  for(const prefix of ['desktop:1',undefined]){
    const signals=new Map(),finish=new Map(),buffers=new Map(),done=new Map();let cancelled=false;
    const waiting=method=>async input=>{signals.set(input.id||method,input.signal);await new Promise(resolve=>finish.set(input.id||method,resolve));done.set(input.id||method,true);if(method!=='preview')return {status:'unknown'};const bytes=new Uint8Array([7]);buffers.set(input.id,bytes);return {bytes,mime:'audio/mpeg',engine:'doubao',voice:input.id};};
    const h=fixture({clones:{preview:waiting('preview'),create:waiting('create'),remove:waiting('remove')}});
    const first=h.call('clone-preview',{serviceId:'one',id:'first'},{id:1}),second=h.call('clone-preview',{serviceId:'two',id:'second'},{id:2}),create=h.call('clone-create',{serviceId:'three',audio:new Uint8Array([1]),consent:true,uploadConsent:true,chargesAccepted:true},{id:3}),remove=h.call('clone-remove',{serviceId:'four',id:'deleted',confirmed:true},{id:4});await Promise.resolve();
    const stopping=h.bridge.cancelAudio({ownerPrefix:prefix}).then(()=>cancelled=true);
    try{
      assert.equal(signals.get('first').aborted,true);assert.equal(signals.get('second').aborted,prefix===undefined);assert.equal(signals.get('create').aborted,false);assert.equal(signals.get('deleted').aborted,false);
      await new Promise(r=>setImmediate(r));assert.equal(cancelled,false);finish.get('first')();if(prefix===undefined)finish.get('second')();await stopping;
      assert.equal((await first).code,'VOICE_AUDIO_CANCELLED');assert.ok(buffers.get('first').every(v=>v===0));assert.equal(done.has('create'),false);assert.equal(done.has('deleted'),false);
      if(prefix===undefined){assert.equal((await second).code,'VOICE_AUDIO_CANCELLED');assert.ok(buffers.get('second').every(v=>v===0));}else assert.equal(done.has('second'),false);
    }finally{for(const resolve of finish.values())resolve();await Promise.allSettled([first,second,create,remove,stopping]);}
    if(prefix!==undefined)assert.equal((await second).engine,'doubao');
  }
});
test('audio cleanup still waits for preview zeroing when a different cleanup collaborator throws synchronously',async()=>{
  let finish,signal,closed=false;const bytes=new Uint8Array([9]),h=fixture({online:{cancelAll:()=>{throw Error('synthetic cleanup error');}},clones:{preview:async input=>{signal=input.signal;await new Promise(r=>finish=r);return {bytes,mime:'audio/mpeg',engine:'doubao',voice:input.id};}}});
  const preview=h.call('clone-preview',{serviceId:'one',id:'first'});await Promise.resolve();const stopping=h.bridge.cancelAudio().then(()=>closed=true,()=>closed=true);
  try{await new Promise(r=>setImmediate(r));assert.equal(signal.aborted,true);assert.equal(closed,false);finish();await stopping;assert.equal((await preview).code,'VOICE_AUDIO_CANCELLED');assert.ok(bytes.every(v=>v===0));}finally{finish();await Promise.allSettled([stopping,preview]);}
});
test('trusted phone starts share the saving fence and extra audio cleanup receives explicit scope',async()=>{
  let release;const seen=[],h=fixture({online:{cancelAll:async options=>seen.push(['core',options])},options:{onCancelAudio:options=>{seen.push(['other',options]);return new Promise(r=>release=r);}}});
  assert.equal(typeof h.bridge.assertAudioStartAllowed,'function');h.bridge.assertAudioStartAllowed();const save=h.call('save-services',{services:[{id:'qwen-fixture',enabled:false}]});await Promise.resolve();
  assert.throws(()=>h.bridge.assertAudioStartAllowed(),{code:'VOICE_BUSY'});release();await save;h.bridge.assertAudioStartAllowed();assert.equal(seen[0][1].ownerPrefix,undefined);
  const cancel=h.bridge.cancelAudio({ownerPrefix:'desktop:'});await Promise.resolve();assert.throws(()=>h.bridge.assertAudioStartAllowed(),{code:'VOICE_BUSY'});release();await cancel;assert.deepEqual(seen.at(-1),['other',{ownerPrefix:'desktop:'}]);
});
test('dedicated settings expose no credentials and ordinary patch cannot invent endpoints or clone state',async()=>{
  const h=fixture(),value=await h.call('services');assert.equal(value.services[0].configured,true);assert.equal(value.services[0].auth,undefined);assert.ok(!JSON.stringify(value).includes('fixture-private-value'));
  for(const entry of [{id:'qwen-fixture',baseUrl:'https://bad.invalid'},{id:'qwen-fixture',clonedVoices:[]}])assert.ok((await h.call('save-services',{services:[entry]})).error);
  const saved=await h.call('save-services',{services:[{id:'qwen-fixture',enabled:false}]});assert.equal(saved.services[0].enabled,false);assert.equal(h.getHelpers().voiceServices.services[0].auth.apiKey,'fixture-private-value');
});
test('renderer owner and unknown action fields are rejected before online calls',async()=>{
  const h=fixture(),requestId=crypto.randomUUID();for(const input of [{requestId,owner:'desktop:2'},{requestId,url:'https://bad.invalid'},null,[]])assert.ok((await h.call('asr-start',input)).error);
  assert.equal(h.calls.length,0);const result=await h.call('asr-start',{requestId});assert.equal(result.requestId,requestId);assert.equal(h.calls[0][1],'desktop:1');
});
test('all upstream errors use fixed public messages and never their raw message',async()=>{
  const h=fixture({online:{startRecognition:async()=>{throw Object.assign(Error('fixture-private-value https://private.invalid'),{code:'UNKNOWN_CODE'});}}});
  const value=await h.call('asr-start',{requestId:crypto.randomUUID()});assert.ok(value.error);assert.doesNotMatch(JSON.stringify(value),/private|UNKNOWN_CODE/);
});
test('service save cancels active online work and blocks concurrent settings writers',async()=>{
  let resolve;const gate=new Promise(r=>resolve=r);const h=fixture({online:{cancelAll:()=>gate}}),pending=h.call('save-services',{services:[{id:'qwen-fixture',enabled:false}]});
  assert.equal((await h.call('save-services',{services:[]})).code,'VOICE_BUSY');resolve();await pending;assert.equal(h.getHelpers().voiceServices.services[0].enabled,false);
});
test('clone creation requires explicit consent and is canceled on owner close',async()=>{
  let signal,resolve;const gate=new Promise(r=>resolve=r);const h=fixture({clones:{create:async input=>{signal=input.signal;await gate;return {status:'unknown'};}}});
  assert.ok((await h.call('clone-create',{serviceId:'qwen-fixture',audio:new Uint8Array([1])})).error);
  const pending=h.call('clone-create',{serviceId:'qwen-fixture',audio:new Uint8Array([1]),consent:true,uploadConsent:true,chargesAccepted:true,billingMode:'standard'});
  await Promise.resolve();const close=h.bridge.closeOwner('desktop:1');assert.equal(signal.aborted,true);resolve();await close;await pending;
});
test('clone removal forwards an explicit localOnly boolean and keeps Qianwen platform deletion',async()=>{
  const seen=[],h=fixture({clones:{remove:async input=>(seen.push(input),{status:'succeeded',localOnly:true,id:input.id,notice:'已从本机移除该音色记录，平台上的声音请到火山引擎控制台删除。本机操作不改变平台状态，也不影响平台计费。'})}});
  const local=await h.call('clone-remove',{serviceId:'doubao-fixture',id:'CrabVoice_existing',confirmed:true,localOnly:true});
  assert.equal(local.status,'succeeded');assert.equal(local.localOnly,true);assert.match(local.notice,/平台上的声音请到火山引擎控制台删除/);
  assert.deepEqual(Object.keys(seen[0]).sort(),['confirmed','id','localOnly','serviceId','signal']);assert.equal(seen[0].localOnly,true);assert.equal(seen[0].confirmed,true);
  await h.call('clone-remove',{serviceId:'qwen-fixture',id:'qwen-existing',confirmed:true});
  assert.deepEqual(Object.keys(seen[1]).sort(),['confirmed','id','serviceId','signal']);assert.equal(seen[1].localOnly,undefined);
});
test('clone removal rejects non-boolean confirmation or localOnly before any clone work',async()=>{
  let removed=0;const h=fixture({clones:{remove:async()=>{removed++;return {status:'succeeded'};}}});
  for(const extra of [{localOnly:'true'},{localOnly:1},{localOnly:null},{localOnly:{}},{confirmed:'true'},{confirmed:1}]){
    const result=await h.call('clone-remove',{serviceId:'doubao-fixture',id:'CrabVoice_existing',confirmed:true,localOnly:true,...extra});
    assert.equal(result.code,'VOICE_REQUEST_INVALID',JSON.stringify(extra));
  }
  assert.equal(removed,0);
});
test('clone removal keeps fixed public errors without provider text or URLs',async()=>{
  const h=fixture({clones:{remove:async()=>{throw Object.assign(Error('fixture-private-value https://private.invalid'),{code:'VOICE_DELETE_UNSUPPORTED'});}}});
  const result=await h.call('clone-remove',{serviceId:'qwen-fixture',id:'qwen-existing',confirmed:true,localOnly:true});
  assert.equal(result.code,'VOICE_DELETE_UNSUPPORTED');assert.ok(result.error);assert.doesNotMatch(JSON.stringify(result),/fixture-private|https:/);
});
test('public console links are fixed by service and cannot be supplied by the caller',async()=>{
  const h=fixture();assert.ok((await h.call('console',{serviceId:'qwen-fixture',url:'https://bad.invalid'})).error);assert.equal(await h.call('console',{serviceId:'qwen-fixture'}),true);assert.match(h.calls.at(-1)[1],/^https:\/\/help.aliyun.com\//);
});
test('configuration cannot orphan an unknown clone operation or turn its service into another identity',async()=>{
  const h=fixture({clones:{list:()=>({voices:[],operations:[{status:'unknown',kind:'create'}]})}});
  assert.ok((await h.call('save-services',{services:[]})).error);assert.ok((await h.call('save-services',{services:[{id:'qwen-fixture',workspaceId:'different'}]})).error);
  const rotation=await h.call('save-services',{services:[{id:'qwen-fixture',auth:{apiKey:'fixture-rotated-value'}}]});assert.equal(rotation.code,'VOICE_CONFIG_PENDING');
  assert.equal((await h.call('save-services',{services:[{id:'qwen-fixture',clearCredentials:true}]})).code,'VOICE_CONFIG_PENDING');
  const unchanged=await h.call('save-services',{services:[{id:'qwen-fixture',auth:{apiKey:'fixture-private-value'}}]});assert.equal(unchanged.services.length,1);
});
test('ASR awaits microphone preparation and refuses a late start after close, disposal or service save',async()=>{
  for(const reason of ['close','dispose','save']){
    let finish,entered=0;const gate=new Promise(r=>finish=r),h=fixture({options:{beforeListen:async owner=>{assert.equal(owner,'desktop:1');entered++;await gate;}}});
    const pending=h.call('asr-start',{requestId:crypto.randomUUID()});await Promise.resolve();
    assert.equal(entered,1);assert.equal(h.calls.some(x=>x[0]==='asr'),false);
    const stopping=reason==='close'?h.bridge.closeOwner('desktop:1'):reason==='dispose'?h.bridge.dispose():h.call('save-services',{services:[{id:'qwen-fixture',enabled:false}]});
    finish();await stopping;assert.ok((await pending).error,reason);assert.equal(h.calls.some(x=>x[0]==='asr'),false,reason);
  }
});
test('ASR preparation rejects overlapping starts and propagates only a fixed safe failure',async()=>{
  let finish;const gate=new Promise(r=>finish=r),h=fixture({options:{beforeListen:()=>gate}});
  const pending=h.call('asr-start',{requestId:crypto.randomUUID()});await Promise.resolve();
  assert.equal((await h.call('asr-start',{requestId:crypto.randomUUID()})).code,'VOICE_BUSY');finish();assert.ok(!(await pending).error);
  const rejected=fixture({options:{beforeListen:async()=>{throw Error('fixture-private-value https://private.invalid');}}});
  const result=await rejected.call('asr-start',{requestId:crypto.randomUUID()});assert.equal(result.code,'VOICE_ONLINE_FAILED');assert.doesNotMatch(JSON.stringify(result),/private/);assert.equal(rejected.calls.length,0);
});
test('saving fences new ASR, TTS and activation in every window until configuration switching finishes',async()=>{
  let unlock,finishConfig;const cleanup=new Promise(r=>unlock=r),configGate=new Promise(r=>finishConfig=r);let activated=0,starts=0;
  const h=fixture({online:{cancelAll:()=>cleanup,startRecognition:async()=>{starts++;},startSynthesis:async()=>{starts++;}},clones:{confirmActivation:()=>{activated++;}},options:{onConfig:()=>configGate}}),pending=h.call('save-services',{services:[{id:'qwen-fixture',enabled:false}]});
  const verify=async()=>{for(const [name,input] of [['asr-start',{requestId:crypto.randomUUID()}],['tts-start',{requestId:crypto.randomUUID(),text:'测试'}],['clone-activate',{serviceId:'qwen-fixture',id:'voice',confirmed:true}]])assert.equal((await h.call(name,input,{id:2}))?.code,'VOICE_BUSY');};
  try{await verify();unlock();await new Promise(r=>setImmediate(r));await verify();assert.equal(starts,0);assert.equal(activated,0);}finally{unlock();finishConfig();await pending;}
});
test('public cancel without requestId aborts clone work and waits for its final unknown result',async()=>{
  let signal,resolve;const gate=new Promise(r=>resolve=r),h=fixture({clones:{create:async input=>{signal=input.signal;await gate;return {status:'unknown'};}}});const pending=h.call('clone-create',{serviceId:'qwen-fixture',audio:new Uint8Array([1]),consent:true,uploadConsent:true,chargesAccepted:true});await Promise.resolve();let closed=false;const cancel=h.call('cancel').then(x=>{closed=true;return x;});
  try{assert.equal(signal.aborted,true);await Promise.resolve();assert.equal(closed,false);}finally{resolve();await cancel;await pending;}
});
test('request-specific cancel is passed only to audio and cannot abort a clone',async()=>{
  let signal,resolve;const gate=new Promise(r=>resolve=r),seen=[],h=fixture({online:{cancel:async(owner,input)=>{seen.push({owner,...input});return {cancelled:false};}},clones:{create:async input=>{signal=input.signal;await gate;return {status:'unknown'};}}});const pending=h.call('clone-create',{serviceId:'qwen-fixture',audio:new Uint8Array([1]),consent:true,uploadConsent:true,chargesAccepted:true});await Promise.resolve();const requestId=crypto.randomUUID();
  try{assert.deepEqual(await h.call('cancel',{requestId}),{cancelled:false});assert.deepEqual(seen,[{owner:'desktop:1',requestId}]);assert.equal(signal.aborted,false);assert.equal(h.calls.some(x=>x[0]==='close'),false);}finally{resolve();await pending;}
});
test('activation and clone operations cannot overlap across windows in either direction',async()=>{
  let finishCreate;const creating=new Promise(r=>finishCreate=r);let creates=0,activations=0;
  const h=fixture({clones:{create:async()=>{creates++;await creating;return {};},confirmActivation:async()=>{activations++;return {};}}}),input={serviceId:'qwen-fixture',audio:new Uint8Array([1]),consent:true,uploadConsent:true,chargesAccepted:true};
  const first=h.call('clone-create',input);await Promise.resolve();try{assert.equal((await h.call('clone-activate',{serviceId:'qwen-fixture',id:'voice',confirmed:true},{id:2})).code,'VOICE_BUSY');}finally{finishCreate();await first;}
  assert.equal(activations,0);
  let release;const held=new Promise(r=>release=r);const h2=fixture({clones:{create:async()=>{creates++;return {};},confirmActivation:()=>held}}),second=h2.call('clone-activate',{serviceId:'qwen-fixture',id:'voice',confirmed:true});await Promise.resolve();try{assert.equal((await h2.call('clone-create',input,{id:2})).code,'VOICE_BUSY');assert.equal(creates,1);}finally{release();await second;}
});
test('cancelled receipts do not block credential changes, but unresolved app-token receipts bind every credential',async()=>{
  const h=fixture({clones:{list:()=>({voices:[],operations:[{status:'cancelled'}]})}});
  assert.equal((await h.call('save-services',{services:[{id:'qwen-fixture',auth:{apiKey:'fixture-rotated-value'}}]})).services.length,1);
  for(const key of ['appId','accessToken']){
    const blocked=fixture({clones:{list:()=>({voices:[],operations:[{status:'unknown'}]})}});
    blocked.getHelpers().voiceServices.services=[{id:'doubao-fixture',vendor:'doubao',enabled:true,auth:{mode:'app-token',appId:'fixture-app',accessToken:'fixture-token'},ttsModel:'seed-tts-2.0-standard',clonedVoices:[]}];
    assert.equal((await blocked.call('save-services',{services:[{id:'doubao-fixture',auth:{[key]:'fixture-replacement'}}]})).code,'VOICE_CONFIG_PENDING');
  }
});
test('clone-specific errors keep fixed actionable public codes without raw provider text',async()=>{
  for(const code of ['VOICE_CLONE_ARGUMENT','VOICE_CLONE_UNAVAILABLE','VOICE_CLONE_BUSY','VOICE_CLONE_UNKNOWN','VOICE_CLONE_CANCELLED','VOICE_CLONE_ACTIVATION']){
    const h=fixture({clones:{refresh:async()=>{throw Object.assign(Error('fixture-private-value https://private.invalid'),{code});}}});
    const result=await h.call('clone-refresh',{serviceId:'qwen-fixture',id:'voice'});assert.equal(result.code,code);assert.doesNotMatch(JSON.stringify(result),/fixture-private-value|https:/);
  }
});
test('service snapshots carry a revision and saving requires the displayed configuration revision',async()=>{
  const h=fixture(),first=await h.call('services');assert.equal(first.baseRevision,h.revision());
  assert.equal((await h.routes.get('voice-online:save-services')({id:1},{services:[]})).code,'VOICE_CONFIG_CHANGED');
  h.getHelpers().voiceServices.services.push({...service(),id:'second-window-added'});
  const rejected=await h.call('save-services',{services:[{id:'qwen-fixture'}],expectedRevision:first.baseRevision});assert.equal(rejected.code,'VOICE_CONFIG_CHANGED');assert.equal(h.calls.length,0);assert.equal(h.getHelpers().voiceServices.services.length,2);
  const snapshot=await h.call('services'),saved=await h.call('save-services',{services:[{id:'qwen-fixture',enabled:false},{id:'second-window-added'}],expectedRevision:snapshot.baseRevision});assert.equal(saved.baseRevision,h.revision());assert.notEqual(saved.baseRevision,snapshot.baseRevision);
});
test('service save rejects a revision changed during async audio cleanup instead of overwriting it',async()=>{
  let finish;const gate=new Promise(r=>finish=r),h=fixture({online:{cancelAll:()=>gate}}),before=h.revision();
  const saving=h.call('save-services',{services:[{id:'qwen-fixture',enabled:false}],expectedRevision:before});await new Promise(r=>setImmediate(r));
  h.getHelpers().voiceServices.services[0].auth.apiKey='changed-during-cleanup';finish();const result=await saving;
  assert.equal(result.code,'VOICE_CONFIG_CHANGED');assert.equal(h.getHelpers().voiceServices.services[0].enabled,true);assert.equal(h.getHelpers().voiceServices.services[0].auth.apiKey,'changed-during-cleanup');
});
test('request-specific cancellation stops only its matching pending microphone preparation',async()=>{
  let finish;const gate=new Promise(r=>finish=r),requestId=crypto.randomUUID(),otherId=crypto.randomUUID(),cancelled=[];
  const h=fixture({options:{beforeListen:()=>gate},online:{cancel:async(_owner,input)=>(cancelled.push(input.requestId),{requestId:input.requestId,cancelled:false})}});
  const starting=h.call('asr-start',{requestId});await Promise.resolve();assert.equal((await h.call('cancel',{requestId:otherId})).cancelled,false);
  let stopped=false;const stopping=h.call('cancel',{requestId}).then(value=>(stopped=true,value));await Promise.resolve();assert.equal(stopped,false);finish();
  assert.equal((await stopping).cancelled,true);assert.equal((await starting).code,'VOICE_AUDIO_CANCELLED');assert.equal(h.calls.some(x=>x[0]==='asr'),false);assert.deepEqual(cancelled,[otherId]);
  assert.ok((await h.call('asr-start',{requestId:'not-a-uuid'})).error);
});
test('closing or disposing the settings owner invalidates a save waiting for audio cleanup',async()=>{
  for(const reason of ['close','dispose']){
    let finish;const gate=new Promise(r=>finish=r),h=fixture({online:{cancelAll:()=>gate}}),original=JSON.stringify(h.getHelpers());
    const pending=h.call('save-services',{services:[{id:'qwen-fixture',enabled:false}]});await new Promise(r=>setImmediate(r));
    let stopped=false;const stopping=(reason==='close'?h.bridge.closeOwner('desktop:1'):h.bridge.dispose()).then(()=>stopped=true);
    await Promise.resolve();assert.equal(stopped,false);finish();await stopping;
    assert.equal((await pending).code,'VOICE_AUDIO_CANCELLED',reason);assert.equal(JSON.stringify(h.getHelpers()),original,reason);assert.equal(h.calls.some(x=>x[0]==='config'),false);
  }
});

test('8.3 search settings stay private and reject foreign owners and unexpected fields',async()=>{
  let stored={enabled:true,vendor:'zhipu-coding',apiKey:''};
  const config={public:()=>({enabled:stored.enabled,vendor:stored.vendor,hasKey:!!stored.apiKey}),set:value=>{stored={...stored,...value};return {enabled:stored.enabled,vendor:stored.vendor,hasKey:!!stored.apiKey};}};
  const h=fixture({options:{searchConfig:config}});
  const saved=await h.call('search-save',{vendor:'tavily',apiKey:'fixture-search-secret'});
  assert.equal(saved.hasKey,true);assert.doesNotMatch(JSON.stringify(saved),/fixture-search-secret/);
  assert.doesNotMatch(JSON.stringify(await h.call('search-settings')),/fixture-search-secret/);
  assert.ok((await h.call('search-save',{vendor:'zhipu',unexpected:1})).error);
  assert.ok((await h.call('search-save',{vendor:'zhipu'},{id:'other'})).error);
});
test('8.4 generic providers cannot open a misleading vendor console',async()=>{
  const h=fixture();h.getHelpers().voiceServices.services=[{id:'generic',vendor:'openai-compatible',enabled:true,baseUrl:'https://example.invalid/v1',auth:{mode:'api-key',apiKey:'SYNTHETIC-KEY'},asrModel:'asr',ttsModel:'',ttsVoice:'',clonedVoices:[]}];
  const result=await h.call('console',{serviceId:'generic',purpose:'usage'});assert.equal(result.code,'VOICE_REQUEST_INVALID');assert.equal(h.calls.some(item=>item[0]==='link'),false);
});
