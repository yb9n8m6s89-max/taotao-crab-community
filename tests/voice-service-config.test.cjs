'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const file=path.join(__dirname,'../src/voice/service-config.js');
const api=()=>{assert.ok(fs.existsSync(file),'Voice service configuration boundary is not implemented');return require(file);};
const copy=value=>JSON.parse(JSON.stringify(value));
const qwen=(patch={})=>({id:'qwen_fixture',vendor:'qwen',enabled:true,region:'cn-beijing',workspaceId:'fixture-workspace',auth:{mode:'api-key',apiKey:'SYNTHETIC-QWEN-CREDENTIAL'},asrModel:'qwen-audio-3.1-asr-flash-streaming',ttsModel:'qwen-audio-3.1-tts-flash',clonedVoices:[],...patch});
const doubao=(patch={})=>({id:'doubao_fixture',vendor:'doubao',enabled:true,projectName:'default',auth:{mode:'app-token',appId:'SYNTHETIC-APP-ID',accessToken:'SYNTHETIC-ACCESS-TOKEN'},asrResourceId:'volc.seedasr.sauc.duration',ttsModel:'seed-tts-2.0-standard',clonedVoices:[],...patch});
const clone=(patch={})=>({id:'fixture_clone_123',name:'合成复刻声音',targetModel:'qwen-audio-3.1-tts-flash',status:'ready',billingMode:'standard',billingStatus:'unknown',...patch});
const config=(services=[qwen()])=>({version:1,services});
function rejectsSafe(fn){assert.throws(fn,error=>error.code==='VOICE_SERVICES_INVALID'&&error.message==='语音服务设置无效，未保存'&&!/SYNTHETIC/.test(error.stack));}

test('voice service schema accepts the fixed vendor contracts and disabled services without credentials',()=>{
  const {validVoiceServices}=api();assert.equal(validVoiceServices(config([qwen(),doubao()])),true);
  assert.equal(validVoiceServices(config([doubao({auth:{mode:'api-key',apiKey:'SYNTHETIC-DOUBAO-KEY'}})])),true);
  assert.equal(validVoiceServices(config([qwen({enabled:false,auth:{mode:'api-key'}})])),true);
  assert.equal(validVoiceServices(config([qwen({id:'431fa442-38c1-4d5b-ae18-53f232e0c936'})])),true);
  assert.equal(validVoiceServices(config([])),true);assert.equal(validVoiceServices(undefined),false);
});
test('unknown fields cannot introduce URLs, arbitrary headers, provider payloads or credential aliases',()=>{
  const {validVoiceServices}=api();
  for(const value of [ {...config(),url:'https://example.invalid'},config([qwen({url:'https://example.invalid'})]),config([qwen({headers:{Authorization:'SYNTHETIC'}})]),config([qwen({auth:{mode:'api-key',apiKey:'SYNTHETIC',token:'SYNTHETIC'}})]),config([qwen({clonedVoices:[clone({sampleUrl:'https://example.invalid'})]})]) ])assert.equal(validVoiceServices(value),false);
});
test('schema rejects non-JSON objects, getters, control characters and wrong scalar types without invoking getters',()=>{
  const {validVoiceServices}=api();let read=0;const getter=qwen();Object.defineProperty(getter,'enabled',{enumerable:true,get(){read++;return true;}});
  for(const value of [null,[],{version:'1',services:[]},config([qwen({enabled:1})]),config([new Date()]),config([getter]),config([qwen({auth:{mode:'api-key',apiKey:'SYNTHETIC\r\nHeader:value'}})]),Object.assign(Object.create({inherited:true}),config())])assert.equal(validVoiceServices(value),false);
  assert.equal(read,0);const symbolic=config();symbolic[Symbol('hidden')]='SYNTHETIC';assert.equal(validVoiceServices(symbolic),false);
});
test('service IDs are unique and bounded, and adding a ninth service is refused',()=>{
  const {validVoiceServices}=api();const eight=Array.from({length:8},(_,index)=>qwen({id:'service_'+index}));assert.equal(validVoiceServices(config(eight)),true);
  for(const services of [[qwen(),qwen()],eight.concat(qwen({id:'ninth'})),[qwen({id:'a'.repeat(65)})],[qwen({id:'__proto__'})],[qwen({id:'../escape'})]])assert.equal(validVoiceServices(config(services)),false);
});
test('only verified regions, a single workspace DNS label, models and resource IDs are accepted',()=>{
  const {validVoiceServices}=api();
  for(const service of [qwen({region:'us-east-1'}),qwen({workspaceId:'fixture.example.invalid'}),qwen({workspaceId:'x/../../secret'}),qwen({asrModel:'qwen3-asr-flash-realtime'}),qwen({ttsModel:'arbitrary-model'}),doubao({asrResourceId:'other-resource'}),doubao({ttsModel:'seed-tts-1.0'}),doubao({projectName:'https://example.invalid'}),doubao({region:'cn-beijing'})])assert.equal(validVoiceServices(config([service])),false);
  for(const ttsModel of ['qwen-audio-3.1-tts-flash','qwen-audio-3.1-tts-plus','qwen-audio-3.0-tts-flash','qwen-audio-3.0-tts-plus'])assert.equal(validVoiceServices(config([qwen({region:'ap-southeast-1',ttsModel})])),true);
});
test('clone metadata is bounded across services and cannot duplicate IDs within one service',()=>{
  const {validVoiceServices}=api(),hundred=Array.from({length:100},(_,index)=>clone({id:'clone_'+index}));assert.equal(validVoiceServices(config([qwen({clonedVoices:hundred})])),true);
  assert.equal(validVoiceServices(config([qwen({clonedVoices:hundred}),qwen({id:'second',clonedVoices:[clone()]})])),false);
  assert.equal(validVoiceServices(config([qwen({clonedVoices:[clone(),clone()]})])),false);
  assert.equal(validVoiceServices(config([qwen({clonedVoices:[clone({id:'x'.repeat(257)})]})])),false);
  assert.equal(validVoiceServices(config([qwen({clonedVoices:[clone({id:'x'.repeat(256)})]})])),true);
});
test('clone model and billing bindings reject invented activations and unverified Singapore Flash cloning',()=>{
  const {validVoiceServices}=api();
  for(const service of [qwen({clonedVoices:[clone({targetModel:'seed-tts-2.0-standard'})]}),qwen({region:'ap-southeast-1',clonedVoices:[clone()]}),qwen({clonedVoices:[clone({billingMode:'postpay'})]}),qwen({clonedVoices:[clone({billingStatus:'activated'})]}),qwen({clonedVoices:[clone({status:'OK'})]}),doubao({clonedVoices:[clone()]})])assert.equal(validVoiceServices(config([service])),false);
  assert.equal(validVoiceServices(config([qwen({region:'ap-southeast-1',ttsModel:'qwen-audio-3.1-tts-flash',clonedVoices:[clone({targetModel:'qwen-audio-3.1-tts-plus'})]})])),true,'Saved targetModel remains bound when the current TTS model changes');
  assert.equal(validVoiceServices(config([doubao({clonedVoices:[clone({id:'CrabVoice_fixture',targetModel:'seed-tts-2.0-standard',billingMode:'postpay',billingStatus:'activation-approved'})]})])),true);
});
test('public voice settings expose useful configuration and clone summaries but no credential values or references',()=>{
  const {publicServices}=api(),raw=config([qwen({clonedVoices:[clone()]}),doubao()]),before=copy(raw),value=publicServices(raw);
  assert.equal(value.version,1);assert.equal(value.services[0].workspaceId,'fixture-workspace');assert.equal(value.services[1].projectName,'default');assert.equal(value.services[0].configured,true);assert.equal(value.services[1].hasCredentials,true);assert.equal(value.services[1].authMode,'app-token');
  assert.doesNotMatch(JSON.stringify(value),/SYNTHETIC|apiKey|accessToken|appId/);assert.equal(Object.hasOwn(value.services[0],'auth'),false);
  value.services[0].clonedVoices[0].name='修改公开副本';assert.deepEqual(raw,before);
});
test('missing configuration has an empty public view, while malformed private values fail with a fixed safe error',()=>{
  const {publicServices}=api();assert.deepEqual(publicServices(undefined),{version:1,services:[]});
  rejectsSafe(()=>publicServices(config([qwen({endpoint:'SYNTHETIC-PRIVATE-URL'})])));
});
test('service patch retains omitted credentials and fields without mutating either input',()=>{
  const {applyServicePatch}=api(),current=config([qwen(),doubao()]),patch={services:[{id:'doubao_fixture',enabled:false},{id:'qwen_fixture',ttsModel:'qwen-audio-3.1-tts-plus'}]},before=copy(current),patchBefore=copy(patch);
  const next=applyServicePatch(current,patch);assert.deepEqual(next.services.map(service=>service.id),['doubao_fixture','qwen_fixture']);assert.deepEqual(next.services[0].auth,current.services[1].auth);assert.deepEqual(next.services[1].auth,current.services[0].auth);assert.equal(next.services[1].workspaceId,'fixture-workspace');assert.equal(next.services[1].ttsModel,'qwen-audio-3.1-tts-plus');
  next.services[0].auth.accessToken='SYNTHETIC-NEW';assert.deepEqual(current,before);assert.deepEqual(patch,patchBefore);
});
test('credential patches preserve omitted members, while empty values cannot silently erase a saved secret',()=>{
  const {applyServicePatch}=api(),current=config([doubao()]);
  const next=applyServicePatch(current,{services:[{id:'doubao_fixture',auth:{accessToken:'SYNTHETIC-REPLACEMENT'}}]});assert.equal(next.services[0].auth.appId,'SYNTHETIC-APP-ID');assert.equal(next.services[0].auth.accessToken,'SYNTHETIC-REPLACEMENT');
  rejectsSafe(()=>applyServicePatch(current,{services:[{id:'doubao_fixture',auth:{accessToken:''}}]}));
  rejectsSafe(()=>applyServicePatch(current,{services:[{id:'doubao_fixture',auth:{mode:'api-key'}}]}));
  const changed=applyServicePatch(current,{services:[{id:'doubao_fixture',auth:{mode:'api-key',apiKey:'SYNTHETIC-NEW-KEY'}}]});assert.deepEqual(changed.services[0].auth,{mode:'api-key',apiKey:'SYNTHETIC-NEW-KEY'});
});
test('clearCredentials is explicit, disables the service and removes every secret in that authentication mode',()=>{
  const {applyServicePatch,publicServices}=api();
  for(const service of [qwen(),doubao()]){const next=applyServicePatch(config([service]),{services:[{id:service.id,clearCredentials:true}]});assert.deepEqual(next.services[0].auth,{mode:service.auth.mode});assert.equal(next.services[0].enabled,false);assert.equal(publicServices(next).services[0].hasCredentials,false);assert.equal(publicServices(next).services[0].configured,false);}
  rejectsSafe(()=>applyServicePatch(config(),{services:[{id:'qwen_fixture',clearCredentials:'true'}]}));
  rejectsSafe(()=>applyServicePatch(config(),{services:[{id:'qwen_fixture',clearCredentials:true,auth:{apiKey:'SYNTHETIC-CONFLICT'}}]}));
});
test('new service setup cannot inherit another service credential and never accepts an arbitrary endpoint',()=>{
  const {applyServicePatch}=api();const raw=qwen();delete raw.clonedVoices;
  const next=applyServicePatch(undefined,{version:1,services:[raw]});assert.equal(next.services[0].auth.apiKey,'SYNTHETIC-QWEN-CREDENTIAL');assert.deepEqual(next.services[0].clonedVoices,[]);
  rejectsSafe(()=>applyServicePatch(config(),{services:[{...raw,id:'new-service',auth:{mode:'api-key'}}]}));
  rejectsSafe(()=>applyServicePatch(config(),{services:[{id:'qwen_fixture',endpoint:'https://example.invalid'}]}));
});
test('ordinary service patches cannot write, replace, activate or erase cloned voice records',()=>{
  const {applyServicePatch}=api(),current=config([qwen({clonedVoices:[clone()]})]);
  for(const clonedVoices of [[],[clone({billingStatus:'activation-approved'})]])rejectsSafe(()=>applyServicePatch(current,{services:[{id:'qwen_fixture',clonedVoices}]}));
  const next=applyServicePatch(current,{services:[{id:'qwen_fixture',enabled:false,ttsModel:'qwen-audio-3.1-tts-plus'}]});assert.deepEqual(next.services[0].clonedVoices,[clone()]);assert.equal(next.services[0].enabled,false);
});
test('services with saved clones cannot disappear or change their vendor, region, workspace or authentication mode',()=>{
  const {applyServicePatch}=api(),current=config([qwen({clonedVoices:[clone()]})]);rejectsSafe(()=>applyServicePatch(current,{services:[]}));
  for(const patch of [{vendor:'doubao'},{region:'ap-southeast-1'},{workspaceId:'another-account'}])rejectsSafe(()=>applyServicePatch(current,{services:[{id:'qwen_fixture',...patch}]}));
  const doubaoCurrent=config([doubao({clonedVoices:[clone({id:'S_fixture',targetModel:'seed-tts-2.0-standard',billingMode:'prepay'})]})]);rejectsSafe(()=>applyServicePatch(doubaoCurrent,{services:[{id:'doubao_fixture',auth:{mode:'api-key',apiKey:'SYNTHETIC-NEW-KEY'}}]}));
  rejectsSafe(()=>applyServicePatch(current,{services:[{id:'qwen_fixture',clearCredentials:true}]}));assert.equal(current.services[0].clonedVoices.length,1);
});
test('ordinary helper responses remove the entire private voice branch while preserving legacy fields',()=>{
  const {stripVoiceSecrets}=api(),helpers={enabled:true,providers:[{apiKey:'SYNTHETIC-LEGACY-KEY'}],agents:{fixture:{enabled:true}},voiceServices:config()};const result=stripVoiceSecrets(helpers);
  assert.equal(Object.hasOwn(result,'voiceServices'),false);assert.deepEqual(result,{enabled:true,providers:helpers.providers,agents:helpers.agents});assert.equal(Object.hasOwn(helpers,'voiceServices'),true);
  let reads=0;const guarded={enabled:true};Object.defineProperty(guarded,'voiceServices',{enumerable:true,get(){reads++;throw Error('SYNTHETIC-PRIVATE');}});assert.deepEqual(stripVoiceSecrets(guarded),{enabled:true});assert.equal(reads,0);
});
test('ordinary helper saves ignore renderer voiceServices and preserve the current private branch',()=>{
  const {preserveVoiceServices}=api(),current={enabled:true,voiceServices:config()},incoming={enabled:false,providers:[{apiKey:'SYNTHETIC-LEGACY-NEW'}],voiceServices:{services:[{auth:{apiKey:'SYNTHETIC-FORGED'}}]}};
  const saved=preserveVoiceServices(incoming,current);assert.deepEqual(saved.voiceServices,current.voiceServices);assert.equal(saved.enabled,false);assert.deepEqual(saved.providers,incoming.providers);assert.equal(current.enabled,true);assert.equal(incoming.voiceServices.services[0].auth.apiKey,'SYNTHETIC-FORGED');
  assert.equal(Object.hasOwn(preserveVoiceServices(incoming,{enabled:true}),'voiceServices'),false);
});
test('oversized credentials and malformed patches fail without leaking private input',()=>{
  const {validVoiceServices,applyServicePatch}=api();assert.equal(validVoiceServices(config([qwen({auth:{mode:'api-key',apiKey:'SYNTHETIC-'+ 'x'.repeat(4096)}})])),false);
  for(const patch of [null,[],{services:[],unknown:true},{version:2,services:[]},{services:[{id:'qwen_fixture',auth:{mode:'app-token',appId:'SYNTHETIC',accessToken:'SYNTHETIC'}}]}])rejectsSafe(()=>applyServicePatch(config(),patch));
});
test('non-enumerable schema fields and custom array prototypes cannot bypass the JSON storage boundary',()=>{
  const {validVoiceServices}=api(),hidden=qwen();Object.defineProperty(hidden,'auth',{value:hidden.auth,enumerable:false});assert.equal(validVoiceServices(config([hidden])),false);
  let serializations=0;const services=[qwen()];Object.setPrototypeOf(services,Object.assign(Object.create(Array.prototype),{toJSON(){serializations++;return [];}}));assert.equal(validVoiceServices({version:1,services}),false);assert.equal(serializations,0);
  const nonJsonArray=[qwen()];Object.setPrototypeOf(nonJsonArray,null);assert.equal(validVoiceServices({version:1,services:nonJsonArray}),false);
});
test('changing a disabled service authentication mode still requires the complete new credential scheme',()=>{
  const {applyServicePatch}=api();rejectsSafe(()=>applyServicePatch(config([doubao({enabled:false})]),{services:[{id:'doubao_fixture',auth:{mode:'api-key'}}]}));
});
test('a cloned voice cannot be moved to another App ID by a partial credential patch',()=>{
  const {applyServicePatch}=api(),current=config([doubao({clonedVoices:[clone({id:'S_fixture',targetModel:'seed-tts-2.0-standard',billingMode:'prepay'})]})]);
  rejectsSafe(()=>applyServicePatch(current,{services:[{id:'doubao_fixture',auth:{appId:'SYNTHETIC-OTHER-APP'}}]}));
  const retained=applyServicePatch(current,{services:[{id:'doubao_fixture',auth:{accessToken:'SYNTHETIC-ACCESS-TOKEN'}}]});assert.equal(retained.services[0].auth.appId,'SYNTHETIC-APP-ID');assert.deepEqual(retained.services[0].clonedVoices,current.services[0].clonedVoices);
});
test('services with clones reject changed or cleared credentials but accept the identical credential',()=>{
  const {applyServicePatch}=api();
  for(const service of [qwen({clonedVoices:[clone()]}),doubao({clonedVoices:[clone({id:'S_fixture',targetModel:'seed-tts-2.0-standard',billingMode:'prepay'})]})]){
    const current=config([service]),key=service.auth.mode==='api-key'?'apiKey':'accessToken';
    rejectsSafe(()=>applyServicePatch(current,{services:[{id:service.id,auth:{[key]:'SYNTHETIC-DIFFERENT-ACCOUNT'}}]}));
    rejectsSafe(()=>applyServicePatch(current,{services:[{id:service.id,clearCredentials:true}]}));
    assert.deepEqual(applyServicePatch(current,{services:[{id:service.id,auth:{[key]:service.auth[key]}}]}),current);
  }
});
test('without saved voices a credential may still be replaced or explicitly cleared',()=>{
  const {applyServicePatch}=api(),current=config([qwen()]);
  assert.equal(applyServicePatch(current,{services:[{id:'qwen_fixture',auth:{apiKey:'SYNTHETIC-NEW-ACCOUNT'}}]}).services[0].auth.apiKey,'SYNTHETIC-NEW-ACCOUNT');
  const cleared=applyServicePatch(current,{services:[{id:'qwen_fixture',clearCredentials:true}]});assert.equal(cleared.services[0].enabled,false);assert.deepEqual(cleared.services[0].auth,{mode:'api-key'});
});

test('8.4 compatible speech permits ASR-only or TTS-only configurations without exposing credentials',()=>{
  const {validVoiceServices,publicServices}=api();
  const speech={id:'compatible_fixture',vendor:'openai-compatible',enabled:true,baseUrl:'https://example.invalid/v1',auth:{mode:'api-key',apiKey:'SYNTHETIC-CREDENTIAL'},asrModel:'fixture-asr',ttsModel:'',ttsVoice:'',clonedVoices:[]};
  assert.equal(validVoiceServices(config([speech])),true);assert.equal(publicServices(config([speech])).services[0].baseUrl,speech.baseUrl);
  assert.doesNotMatch(JSON.stringify(publicServices(config([speech]))),/SYNTHETIC-CREDENTIAL/);
  assert.equal(validVoiceServices(config([{...speech,asrModel:'',ttsModel:'fixture-tts',ttsVoice:'fixture-voice'}])),true);
  assert.equal(validVoiceServices(config([{...speech,asrModel:'',ttsModel:'',ttsVoice:''}])),false);
  assert.equal(validVoiceServices(config([{...speech,baseUrl:'http://public.example.invalid/v1'}])),false);
  assert.equal(validVoiceServices(config([{...speech,baseUrl:'https://user:pass@example.invalid/v1'}])),false);
});
test('8.4 changing the compatible endpoint cannot reuse a credential from a different host',()=>{
  const {applyServicePatch}=api();const speech={id:'compatible_fixture',vendor:'openai-compatible',enabled:true,baseUrl:'https://first.invalid/v1',auth:{mode:'api-key',apiKey:'SYNTHETIC-CREDENTIAL'},asrModel:'fixture-asr',ttsModel:'',ttsVoice:'',clonedVoices:[]};
  assert.throws(()=>applyServicePatch(config([speech]),{services:[{id:speech.id,baseUrl:'https://second.invalid/v1'}]}));
});
test('8.4 MiniMax supports synthesis only with an official region and private credential',()=>{
  const {validVoiceServices,publicServices}=api(),service={id:'minimax-fixture',vendor:'minimax',enabled:true,region:'cn',auth:{mode:'api-key',apiKey:'SYNTHETIC-KEY'},asrModel:'',ttsModel:'speech-2.8-hd',ttsVoice:'male-qn-qingse',clonedVoices:[]};
  assert.equal(validVoiceServices(config([service])),true);assert.doesNotMatch(JSON.stringify(publicServices(config([service]))),/SYNTHETIC-KEY/);
  assert.equal(validVoiceServices(config([{...service,baseUrl:'https://attacker.invalid'}])),false);assert.equal(validVoiceServices(config([{...service,asrModel:'invented'}])),false);
});
test('8.4 Tencent speech credentials remain private and cannot be mixed with other auth modes',()=>{
  const {validVoiceServices,publicServices}=api(),service={id:'tencent-fixture',vendor:'tencent',enabled:true,auth:{mode:'tencent-secret',secretId:'SYNTHETIC-ID',secretKey:'SYNTHETIC-SECRET'},asrModel:'16k_zh',ttsModel:'',ttsVoice:'',clonedVoices:[]};
  assert.equal(validVoiceServices(config([service])),true);assert.doesNotMatch(JSON.stringify(publicServices(config([service]))),/SYNTHETIC/);
  assert.equal(validVoiceServices(config([{...service,auth:{mode:'api-key',apiKey:'SYNTHETIC-KEY'}}])),false);
});
test('8.4 Xunfei configuration keeps all three credentials private and replaces them together',()=>{
  const {validVoiceServices,publicServices,applyServicePatch}=require('../src/voice/service-config');
  const service={id:'xfyun-fixture',vendor:'xfyun',enabled:true,auth:{mode:'xfyun-key',appId:'fixture-app',apiKey:'fixture-key',apiSecret:'fixture-secret'},asrModel:'iat',ttsModel:'',ttsVoice:'',clonedVoices:[]};
  const config={version:1,services:[service]};assert.equal(validVoiceServices(config),true);assert.equal(JSON.stringify(publicServices(config)).includes('fixture-secret'),false);
  assert.throws(()=>applyServicePatch(config,{services:[{id:service.id,auth:{mode:'xfyun-key',apiKey:'another'}}]}));
  assert.equal(validVoiceServices({version:1,services:[{...service,auth:{...service.auth,apiKey:'bad"key'}}]}),false);
});
