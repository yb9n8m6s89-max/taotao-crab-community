'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {validVoiceServices}=require('../src/voice/service-config');
const filename=path.resolve(__dirname,'../src/voice/clones.js'),temp=process.env.CD_TEST_TMP || require('node:os').tmpdir();
const create=options=>{assert.ok(fs.existsSync(filename),'Private clone controller is not implemented');return require(filename).createVoiceClones(options);};
const copy=value=>JSON.parse(JSON.stringify(value)),tick=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
function wav(seconds=1){const result=Buffer.alloc(44+16000*2*seconds);result.write('RIFF');result.writeUInt32LE(result.length-8,4);result.write('WAVEfmt ',8);result.writeUInt32LE(16,16);result.writeUInt16LE(1,20);result.writeUInt16LE(1,22);result.writeUInt32LE(16000,24);result.writeUInt32LE(32000,28);result.writeUInt16LE(2,32);result.writeUInt16LE(16,34);result.write('data',36);result.writeUInt32LE(result.length-44,40);result.fill(7,44);return result;}
function service(vendor='qwen'){
  return vendor==='qwen'?{id:'qwen_fixture',vendor,enabled:true,region:'cn-beijing',workspaceId:'fixture-space',auth:{mode:'api-key',apiKey:'SYNTHETIC-CLONE-SECRET'},asrModel:'qwen-audio-3.1-asr-flash-streaming',ttsModel:'qwen-audio-3.1-tts-flash',clonedVoices:[]}:
    {id:'doubao_fixture',vendor,enabled:true,projectName:'default',auth:{mode:'api-key',apiKey:'SYNTHETIC-CLONE-SECRET'},asrResourceId:'volc.seedasr.sauc.duration',ttsModel:'seed-tts-2.0-standard',clonedVoices:[]};
}
const savedVoice=(vendor='qwen',patch={})=>({id:vendor==='qwen'?'qwen-existing':'CrabVoice_existing',name:'已存合成音色',targetModel:service(vendor).ttsModel,status:'ready',billingMode:vendor==='qwen'?'standard':'postpay',billingStatus:vendor==='qwen'?'unknown':'unactivated',...patch});
function fixture(t,vendor='qwen',overrides={}){
  fs.mkdirSync(temp,{recursive:true});const root=fs.mkdtempSync(path.join(temp,'voice-clones-')),directory=path.join(root,'operations');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  let services=[service(vendor)];const calls=[],updates=[],provider={
    async createVoice(input){calls.push(['create',input]);return {id:vendor==='qwen'?'model-'+input.prefix+'-voice':input.customSpeakerId||input.speakerId,status:vendor==='qwen'?'DEPLOYING':'ready',targetModel:input.targetModel,billingMode:input.billingMode,activated:false,billingStatus:'unactivated'};},
    async getVoice(input){calls.push(['get',input]);return {id:input.id,status:vendor==='qwen'?'OK':'ready',targetModel:input.targetModel||services[0].ttsModel,billingMode:input.billingMode,activated:false,billingStatus:'unactivated'};},
    async listClones(input){calls.push(['list',input]);return [];},
    async deleteVoice(input){calls.push(['delete',input]);return {id:input.id,deleted:true};},...overrides
  };
  const options={directory,getServices:()=>copy(services),updateServices:fn=>{const next=fn(copy(services));assert.equal(validVoiceServices({version:1,services:next}),true);services=copy(next);updates.push(copy(next));return copy(next);},providers:{[vendor]:provider},getSecrets:()=>['SYNTHETIC-CLONE-SECRET']};
  const api=create(options),request={serviceId:services[0].id,audio:wav(),consent:true,uploadConsent:true,chargesAccepted:true,name:'我的合成音色',billingMode:vendor==='qwen'?'standard':'postpay'};
  return {root,directory,options,api,request,provider,calls,updates,getServices:()=>copy(services),setServices:value=>services=copy(value),receipts:()=>fs.readdirSync(directory).filter(file=>file.endsWith('.json')).map(file=>({file:path.join(directory,file),value:JSON.parse(fs.readFileSync(path.join(directory,file),'utf8'))}))};
}
const code=expected=>error=>error.code===expected&&!/SYNTHETIC|https?:|private\/sample/.test(error.message);
test('training preview returns only bounded audio for an unactivated registered Doubao voice without writes or synthesis',async t=>{
  const h=fixture(t,'doubao'),voice=savedVoice('doubao');h.setServices([{...h.getServices()[0],clonedVoices:[voice]}]);
  assert.equal(typeof h.api.preview,'function');const before=JSON.stringify(h.getServices()),files=fs.readdirSync(h.directory),bytes=wav();let request;
  h.provider.previewVoice=async input=>{request=input;return {bytes,mime:'audio/wav',engine:'doubao',voice:voice.id,demo_audio:'https://example.invalid/private/sample',apiKey:'SYNTHETIC-CLONE-SECRET'};};
  h.provider.synthesize=async()=>assert.fail('training preview must not synthesize');
  const abort=new AbortController(),result=await h.api.preview({serviceId:h.request.serviceId,id:voice.id,signal:abort.signal});
  assert.deepEqual(Object.keys(result).sort(),['bytes','engine','mime','voice']);assert.equal(result.bytes,bytes);assert.equal(result.bytes[44],7);assert.equal(result.mime,'audio/wav');assert.equal(result.engine,'doubao');assert.equal(result.voice,voice.id);
  assert.deepEqual(Object.keys(request).sort(),['billingMode','config','id','signal','targetModel']);assert.equal(request.id,voice.id);assert.equal(request.billingMode,'postpay');assert.equal(request.targetModel,'seed-tts-2.0-standard');assert.equal(request.signal,abort.signal);assert.equal(request.config.auth.apiKey,'SYNTHETIC-CLONE-SECRET');
  assert.equal(JSON.stringify(h.getServices()),before);assert.deepEqual(fs.readdirSync(h.directory),files);assert.equal(h.updates.length,0);assert.equal(h.calls.length,0);
});
test('training preview refuses disabled, foreign, unregistered, unready or already cancelled requests before a provider call',async t=>{
  for(const variant of ['disabled','qwen','missing','deploying','failed','unknown','cancelled']){
    const vendor=variant==='qwen'?'qwen':'doubao',h=fixture(t,vendor),voice=savedVoice(vendor);let calls=0;
    h.setServices([{...h.getServices()[0],enabled:variant!=='disabled',clonedVoices:variant==='missing'?[]:[{...voice,status:['deploying','failed','unknown'].includes(variant)?variant:'ready'}]}]);
    h.provider.previewVoice=async()=>{calls++;return {bytes:wav(),mime:'audio/wav',engine:'doubao',voice:voice.id};};assert.equal(typeof h.api.preview,'function');
    const abort=new AbortController();if(variant==='cancelled')abort.abort();await assert.rejects(h.api.preview({serviceId:h.request.serviceId,id:voice.id,signal:abort.signal}),error=>!String(error.message).includes('SYNTHETIC'));
    assert.equal(calls,0,variant);assert.deepEqual(fs.readdirSync(h.directory),[]);assert.equal(h.updates.length,0);
  }
});
test('training preview shares the active service lock with refresh, creation and activation until cleanup finishes',async t=>{
  const h=fixture(t,'doubao'),voice=savedVoice('doubao'),gate=deferred();h.setServices([{...h.getServices()[0],clonedVoices:[voice]}]);h.provider.previewVoice=()=>gate.promise;assert.equal(typeof h.api.preview,'function');
  const input={serviceId:h.request.serviceId,id:voice.id},pending=h.api.preview(input);await tick();
  try{
    await assert.rejects(h.api.preview(input),code('VOICE_CLONE_BUSY'));await assert.rejects(h.api.refresh(input),code('VOICE_CLONE_BUSY'));await assert.rejects(h.api.create(h.request),code('VOICE_CLONE_BUSY'));
    assert.throws(()=>h.api.confirmActivation({...input,confirmed:true}),code('VOICE_CLONE_BUSY'));assert.deepEqual(fs.readdirSync(h.directory),[]);
  }finally{gate.resolve({bytes:wav(),mime:'audio/wav',engine:'doubao',voice:voice.id});await pending;}
  assert.equal((await h.api.refresh(input)).voice.status,'ready');
});
test('training preview discards and zeroes bytes after credential, service or saved-voice changes',async t=>{
  for(const variant of ['key','app-token','disabled','removed-service','removed-voice','status','billing','name']){
    const h=fixture(t,'doubao'),voice=savedVoice('doubao'),gate=deferred(),bytes=wav();h.setServices([{...h.getServices()[0],clonedVoices:[voice]}]);h.provider.previewVoice=()=>gate.promise;assert.equal(typeof h.api.preview,'function');
    const pending=h.api.preview({serviceId:h.request.serviceId,id:voice.id});await tick();let services=h.getServices();
    if(variant==='key')services[0].auth.apiKey='SYNTHETIC-OTHER-ACCOUNT';if(variant==='app-token')services[0].auth={mode:'app-token',appId:'SYNTHETIC-APP',accessToken:'SYNTHETIC-TOKEN'};
    if(variant==='disabled')services[0].enabled=false;if(variant==='removed-service')services=[];if(variant==='removed-voice')services[0].clonedVoices=[];
    if(variant==='status')services[0].clonedVoices[0].status='failed';if(variant==='billing')services[0].clonedVoices[0].billingStatus='activated';if(variant==='name')services[0].clonedVoices[0].name='新代际名称';h.setServices(services);
    gate.resolve({bytes,mime:'audio/wav',engine:'doubao',voice:voice.id});await assert.rejects(pending,code('VOICE_PREVIEW_UNAVAILABLE'));assert.ok(bytes.every(byte=>byte===0),variant);assert.equal(h.updates.length,0);assert.deepEqual(fs.readdirSync(h.directory),[]);
  }
});
test('cancelled training preview retains the lock until late audio is zeroed and then permits a new request',async t=>{
  const h=fixture(t,'doubao'),voice=savedVoice('doubao'),gate=deferred(),bytes=wav(),abort=new AbortController();h.setServices([{...h.getServices()[0],clonedVoices:[voice]}]);let seen;
  h.provider.previewVoice=input=>{seen=input.signal;return gate.promise;};assert.equal(typeof h.api.preview,'function');const input={serviceId:h.request.serviceId,id:voice.id},pending=h.api.preview({...input,signal:abort.signal});await tick();abort.abort();
  assert.equal(seen.aborted,true);await assert.rejects(h.api.preview(input),code('VOICE_CLONE_BUSY'));gate.resolve({bytes,mime:'audio/wav',engine:'doubao',voice:voice.id});await assert.rejects(pending,code('VOICE_CLONE_CANCELLED'));assert.ok(bytes.every(byte=>byte===0));
  h.provider.previewVoice=async()=>({bytes:wav(),mime:'audio/wav',engine:'doubao',voice:voice.id});assert.equal((await h.api.preview(input)).bytes[44],7);
});
test('preview rejects malformed or excessive audio and sanitizes every upstream error without receipts',async t=>{
  const h=fixture(t,'doubao'),voice=savedVoice('doubao');h.setServices([{...h.getServices()[0],clonedVoices:[voice]}]);assert.equal(typeof h.api.preview,'function');const input={serviceId:h.request.serviceId,id:voice.id};
  for(const patch of [{mime:'text/html'},{engine:'qwen'},{voice:'different-voice'},{bytes:new Uint8Array()},{bytes:new Uint8Array(8*1024*1024+1).fill(7)},{bytes:[1,2,3]}]){
    const result={bytes:wav(),mime:'audio/wav',engine:'doubao',voice:voice.id,...patch};h.provider.previewVoice=async()=>result;
    await assert.rejects(h.api.preview(input),error=>['VOICE_PREVIEW_UNAVAILABLE','VOICE_AUDIO_LIMIT'].includes(error.code));if(result.bytes instanceof Uint8Array)assert.ok(result.bytes.every(byte=>byte===0));
  }
  for(const upstream of ['VOICE_PREVIEW_UNAVAILABLE','VOICE_PROVIDER_PROTOCOL','VOICE_TIMEOUT','UNKNOWN']){h.provider.previewVoice=async()=>{throw Object.assign(Error('SYNTHETIC-CLONE-SECRET https://example.invalid/private/sample'),{code:upstream});};await assert.rejects(h.api.preview(input),code('VOICE_PREVIEW_UNAVAILABLE'));}
  h.provider.previewVoice=async()=>{throw Object.assign(Error('SYNTHETIC-CLONE-SECRET'),{code:'VOICE_CANCELLED'});};await assert.rejects(h.api.preview(input),code('VOICE_CLONE_CANCELLED'));assert.deepEqual(fs.readdirSync(h.directory),[]);assert.equal(h.updates.length,0);
});
test('creating a clone requires three explicit consents and valid bounded WAV before any receipt or upload',async t=>{
  const h=fixture(t);
  for(const change of [{consent:false},{uploadConsent:false},{chargesAccepted:false},{consent:'true'},{audio:Buffer.alloc(50)},{audio:wav(61)},{audio:Buffer.alloc(10*1024*1024+1)},{billingMode:'postpay'},{name:'x'.repeat(81)}])await assert.rejects(h.api.create({...h.request,...change}),code('VOICE_CLONE_ARGUMENT'));
  assert.equal(h.calls.length,0);assert.equal(h.receipts().length,0);
});
test('create publishes a private receipt before upload, stores only safe metadata and clears its own sample copy',async t=>{
  const h=fixture(t);let submitted;
  h.provider.createVoice=async input=>{submitted=input;const records=h.receipts();assert.equal(records.length,1);assert.equal(records[0].value.status,'pending');assert.equal(fs.statSync(records[0].file).mode&0o777,0o600);assert.equal(fs.statSync(h.directory).mode&0o777,0o700);assert.match(input.prefix,/^[A-Za-z0-9]{1,10}$/);assert.notEqual(input.audio,h.request.audio);return {id:'model-'+input.prefix+'-voice',status:'DEPLOYING',targetModel:input.targetModel,demo_audio:'https://example.invalid/private/sample',apiKey:'SYNTHETIC-CLONE-SECRET'};};
  const result=await h.api.create({...h.request,name:'我的 SYNTHETIC-CLONE-SECRET 声音'});assert.equal(result.status,'succeeded');assert.equal(result.voice.status,'deploying');assert.ok(submitted.audio.every(byte=>byte===0));assert.equal(h.request.audio[44],7);assert.equal(h.getServices()[0].clonedVoices.length,1);
  assert.doesNotMatch(JSON.stringify(result)+JSON.stringify(h.api.list(h.request.serviceId))+fs.readFileSync(h.receipts()[0].file,'utf8'),/SYNTHETIC|https?:|private\/sample|apiKey|"audio"\s*:/);
  assert.deepEqual(fs.readdirSync(h.directory),[result.operationId+'.json']);
});
test('same-service concurrent creates and deletes are refused while another operation is in flight',async t=>{
  const gate=deferred(),h=fixture(t,'qwen',{createVoice:()=>gate.promise});h.setServices([{...h.getServices()[0],clonedVoices:[savedVoice()]}]);
  const first=h.api.create(h.request);await tick();await assert.rejects(h.api.create(h.request),code('VOICE_CLONE_BUSY'));await assert.rejects(h.api.remove({serviceId:h.request.serviceId,id:'qwen-existing',confirmed:true}),code('VOICE_CLONE_BUSY'));
  gate.resolve({id:'qwen-new',status:'DEPLOYING',targetModel:h.getServices()[0].ttsModel});assert.equal((await first).status,'succeeded');assert.equal(h.receipts().length,1);
});
test('an ambiguous create remains unknown after restart and never automatically submits a second upload',async t=>{
  let uploads=0;const h=fixture(t,'qwen',{createVoice:async()=>{uploads++;throw Error('SYNTHETIC-CLONE-SECRET private/sample');}}),result=await h.api.create(h.request);
  assert.equal(result.status,'unknown');assert.match(h.receipts()[0].value.prefix,/^[A-Za-z0-9]{1,10}$/);assert.equal(h.getServices()[0].clonedVoices.length,0);
  const restarted=create(h.options);assert.equal(restarted.list(h.request.serviceId).operations[0].status,'unknown');await assert.rejects(restarted.create(h.request),code('VOICE_CLONE_UNKNOWN'));assert.equal(uploads,1);
});
test('an interrupted pending ledger blocks a new create across controller instances',async t=>{
  const gate=deferred(),h=fixture(t,'qwen',{createVoice:()=>gate.promise}),pending=h.api.create(h.request);await tick();const restarted=create(h.options);
  assert.equal(restarted.list(h.request.serviceId).operations[0].status,'unknown');await assert.rejects(restarted.create(h.request),code('VOICE_CLONE_UNKNOWN'));gate.resolve({id:null,status:'unknown'});await pending;
});
test('Qwen unknown recovery is read-only, matches the saved prefix and verifies the target model',async t=>{
  const h=fixture(t,'qwen',{createVoice:async()=>({id:null,status:'unknown'})}),created=await h.api.create(h.request),prefix=h.receipts()[0].value.prefix,id='model-'+prefix+'-found';
  h.provider.listClones=async input=>{h.calls.push(['list',input]);return [{id,status:'OK'}];};h.provider.getVoice=async input=>{h.calls.push(['get',input]);return {id,status:'OK',targetModel:h.getServices()[0].ttsModel};};
  const result=await h.api.refresh({serviceId:h.request.serviceId,operationId:created.operationId});assert.equal(result.status,'succeeded');assert.equal(result.voice.id,id);assert.equal(result.voice.status,'ready');assert.equal(h.calls.filter(call=>call[0]==='get').length,1);assert.equal(h.getServices()[0].clonedVoices[0].id,id);
});
test('Qwen ambiguous or incomplete recovery stays unknown, bounded to at most one hundred listed voices',async t=>{
  for(const mode of ['multiple','wrong-model','full-pages']){
    const h=fixture(t,'qwen',{createVoice:async()=>({id:null,status:'unknown'})}),created=await h.api.create(h.request),prefix=h.receipts()[0].value.prefix;let listed=0;
    h.provider.listClones=async({pageSize})=>{listed+=pageSize;return mode==='full-pages'?Array.from({length:pageSize},(_,index)=>({id:'other_'+listed+'_'+index,status:'OK'})):Array.from({length:mode==='multiple'?2:1},(_,index)=>({id:'model-'+prefix+'-'+index,status:'OK'}));};
    h.provider.getVoice=async({id})=>({id,status:'OK',targetModel:'qwen-audio-3.0-tts-plus'});const result=await h.api.refresh({serviceId:h.request.serviceId,operationId:created.operationId});assert.equal(result.status,'unknown');assert.ok(listed<=100);assert.equal(h.getServices()[0].clonedVoices.length,0);
  }
});
test('Doubao postpay persists a stable generated ID but does not activate or synthesize',async t=>{
  const h=fixture(t,'doubao'),created=await h.api.create(h.request),request=h.calls.find(call=>call[0]==='create')[1];assert.match(request.customSpeakerId,/^CrabVoice_[A-Za-z0-9]+$/);assert.equal(created.voice.id,request.customSpeakerId);assert.equal(created.voice.billingStatus,'unactivated');assert.equal(created.voice.status,'ready');assert.equal(h.receipts()[0].value.customSpeakerId,request.customSpeakerId);
  assert.equal(request.activationConfirmed,undefined);assert.equal(request.text,undefined);assert.equal(request.speakerId,undefined);assert.equal(h.calls.length,1);
});
test('Doubao prepay requires a supplied purchased slot and never silently retrains a saved slot',async t=>{
  const h=fixture(t,'doubao');await assert.rejects(h.api.create({...h.request,billingMode:'prepay'}),code('VOICE_CLONE_ARGUMENT'));
  const created=await h.api.create({...h.request,billingMode:'prepay',speakerId:'S_purchased_fixture'});assert.equal(created.voice.billingMode,'prepay');assert.equal(h.calls[0][1].speakerId,'S_purchased_fixture');
  await assert.rejects(h.api.create({...h.request,billingMode:'prepay',speakerId:'S_purchased_fixture'}),code('VOICE_CLONE_ARGUMENT'));assert.equal(h.calls.length,1);
});
test('unknown Doubao creation refreshes the saved custom ID without retrying upload',async t=>{
  const h=fixture(t,'doubao',{createVoice:async()=>({status:'unknown'})}),result=await h.api.create(h.request),id=h.receipts()[0].value.customSpeakerId;
  const recovered=await h.api.refresh({serviceId:h.request.serviceId,operationId:result.operationId});assert.equal(recovered.voice.id,id);assert.equal(recovered.status,'succeeded');assert.equal(h.calls[0][0],'get');assert.equal(h.calls[0][1].billingMode,'postpay');
});
test('activation requires an explicit ready unactivated postpay voice and never invokes a provider',t=>{
  const h=fixture(t,'doubao');h.setServices([{...h.getServices()[0],clonedVoices:[savedVoice('doubao')]}]);
  assert.throws(()=>h.api.confirmActivation({serviceId:h.request.serviceId,id:'CrabVoice_existing',confirmed:false}),code('VOICE_CLONE_ARGUMENT'));
  const voice=h.api.confirmActivation({serviceId:h.request.serviceId,id:'CrabVoice_existing',confirmed:true});assert.equal(voice.billingStatus,'activation-approved');assert.equal(h.calls.length,0);
  for(const patch of [{status:'unknown'},{billingMode:'prepay',id:'S_fixture'},{billingStatus:'activated'}]){const value=savedVoice('doubao',patch);h.setServices([{...h.getServices()[0],clonedVoices:[value]}]);assert.throws(()=>h.api.confirmActivation({serviceId:h.request.serviceId,id:value.id,confirmed:true}),code('VOICE_CLONE_ACTIVATION'));}
});
test('query maps provider activation truth without downgrading an explicit saved activation approval',async t=>{
  const h=fixture(t,'doubao');h.setServices([{...h.getServices()[0],clonedVoices:[savedVoice('doubao',{billingStatus:'activation-approved'})]}]);
  assert.equal((await h.api.refresh({serviceId:h.request.serviceId,id:'CrabVoice_existing'})).voice.billingStatus,'activation-approved');
  h.provider.getVoice=async({id})=>({id,status:'active',targetModel:h.getServices()[0].ttsModel,billingMode:'postpay',activated:true,billingStatus:'active'});assert.equal((await h.api.refresh({serviceId:h.request.serviceId,id:'CrabVoice_existing'})).voice.billingStatus,'activated');
});
test('Qwen delete is logged first and only confirmed platform deletion removes the saved clone',async t=>{
  const h=fixture(t);h.setServices([{...h.getServices()[0],clonedVoices:[savedVoice()]}]);
  await assert.rejects(h.api.remove({serviceId:h.request.serviceId,id:'qwen-existing',confirmed:false}),code('VOICE_CLONE_ARGUMENT'));assert.equal(h.calls.length,0);
  h.provider.deleteVoice=async({id})=>{assert.equal(h.receipts()[0].value.kind,'delete');assert.equal(h.receipts()[0].value.status,'pending');assert.equal(h.getServices()[0].clonedVoices.length,1);return {id,deleted:true};};
  assert.equal((await h.api.remove({serviceId:h.request.serviceId,id:'qwen-existing',confirmed:true})).status,'succeeded');assert.equal(h.getServices()[0].clonedVoices.length,0);
});
test('Doubao platform deletion stays unsupported unless confirmed and localOnly are both explicitly true',async t=>{
  const h=fixture(t,'doubao');h.setServices([{...h.getServices()[0],clonedVoices:[savedVoice('doubao')]}]);const input={serviceId:h.request.serviceId,id:'CrabVoice_existing'};
  for(const patch of [{},{confirmed:false,localOnly:true},{confirmed:true,localOnly:'true'},{confirmed:true,localOnly:1},{confirmed:true,localOnly:null}])await assert.rejects(h.api.remove({...input,...patch}),code('VOICE_CLONE_ARGUMENT'));
  for(const patch of [{confirmed:true},{confirmed:true,localOnly:false}])await assert.rejects(h.api.remove({...input,...patch}),code('VOICE_DELETE_UNSUPPORTED'));
  assert.equal(h.getServices()[0].clonedVoices.length,1);assert.equal(h.calls.length,0);assert.equal(h.receipts().length,0);
});
test('Doubao local removal deletes only the confirmed local record and points to the console',async t=>{
  const h=fixture(t,'doubao');h.setServices([{...h.getServices()[0],clonedVoices:[savedVoice('doubao'),savedVoice('doubao',{id:'CrabVoice_keep',name:'保留的音色'})]}]);
  const result=await h.api.remove({serviceId:h.request.serviceId,id:'CrabVoice_existing',confirmed:true,localOnly:true});
  assert.equal(result.status,'succeeded');assert.equal(result.localOnly,true);assert.equal(result.id,'CrabVoice_existing');assert.equal(result.operationId,undefined);
  assert.match(result.notice,/平台上的声音请到火山引擎控制台删除/);assert.match(result.notice,/不改变平台状态/);assert.doesNotMatch(result.notice,/已(?:在|从)平台删除|停止计费/);
  assert.deepEqual(h.getServices()[0].clonedVoices.map(voice=>voice.id),['CrabVoice_keep']);assert.equal(h.calls.length,0);assert.deepEqual(fs.readdirSync(h.directory),[]);
  assert.equal(h.api.list(h.request.serviceId).operations.length,0);
});
test('Doubao local removal keeps the unknown-operation, lock and cancellation fences',async t=>{
  const unknown=fixture(t,'doubao',{createVoice:async()=>({status:'unknown'})});unknown.setServices([{...unknown.getServices()[0],clonedVoices:[savedVoice('doubao')]}]);
  assert.equal((await unknown.api.create(unknown.request)).status,'unknown');
  await assert.rejects(unknown.api.remove({serviceId:unknown.request.serviceId,id:'CrabVoice_existing',confirmed:true,localOnly:true}),code('VOICE_CLONE_UNKNOWN'));assert.equal(unknown.getServices()[0].clonedVoices.length,1);
  const gate=deferred(),busy=fixture(t,'doubao',{createVoice:()=>gate.promise});busy.setServices([{...busy.getServices()[0],clonedVoices:[savedVoice('doubao')]}]);
  const creating=busy.api.create(busy.request);await tick();
  await assert.rejects(busy.api.remove({serviceId:busy.request.serviceId,id:'CrabVoice_existing',confirmed:true,localOnly:true}),code('VOICE_CLONE_BUSY'));
  gate.resolve({id:busy.receipts()[0].value.customSpeakerId,status:'ready',targetModel:'seed-tts-2.0-standard',billingMode:'postpay'});await creating;
  assert.equal(busy.getServices()[0].clonedVoices.length,2);
  const abort=new AbortController(),cancelled=fixture(t,'doubao');cancelled.setServices([{...cancelled.getServices()[0],clonedVoices:[savedVoice('doubao')]}]);abort.abort();
  await assert.rejects(cancelled.api.remove({serviceId:cancelled.request.serviceId,id:'CrabVoice_existing',confirmed:true,localOnly:true,signal:abort.signal}),code('VOICE_CLONE_CANCELLED'));
  assert.equal(cancelled.getServices()[0].clonedVoices.length,1);assert.equal(cancelled.updates.length,0);
});
test('Doubao local removal works for a disabled or credential-less service without touching the platform',async t=>{
  for(const patch of [{enabled:false},{enabled:false,auth:{mode:'api-key'}}]){
    const h=fixture(t,'doubao');h.setServices([{...h.getServices()[0],...patch,clonedVoices:[savedVoice('doubao')]}]);
    const result=await h.api.remove({serviceId:h.request.serviceId,id:'CrabVoice_existing',confirmed:true,localOnly:true});
    assert.equal(result.status,'succeeded',JSON.stringify(patch));assert.equal(h.getServices()[0].clonedVoices.length,0);assert.equal(h.calls.length,0);
  }
});
test('Doubao local removal never reports success when persistence or the service identity changed',async t=>{
  const h=fixture(t,'doubao');h.setServices([{...h.getServices()[0],clonedVoices:[savedVoice('doubao')]}]);
  const failing=create({...h.options,updateServices:()=>{throw Error('SYNTHETIC-PRIVATE-SAVE-ERROR');}});
  await assert.rejects(failing.remove({serviceId:h.request.serviceId,id:'CrabVoice_existing',confirmed:true,localOnly:true}),code('VOICE_CLONE_STORAGE'));
  assert.equal(h.getServices()[0].clonedVoices.length,1);assert.equal(h.calls.length,0);assert.deepEqual(fs.readdirSync(h.directory),[]);
  const drifting=create({...h.options,updateServices:fn=>{const next=h.getServices();next[0].auth={mode:'api-key',apiKey:'SYNTHETIC-OTHER-ACCOUNT'};return fn(next);}});
  await assert.rejects(drifting.remove({serviceId:h.request.serviceId,id:'CrabVoice_existing',confirmed:true,localOnly:true}),code('VOICE_CLONE_UNKNOWN'));
  assert.equal(h.getServices()[0].clonedVoices.length,1);assert.equal(h.calls.length,0);
});
test('refreshing a Doubao create ledger after local removal never resurrects the voice',async t=>{
  const h=fixture(t,'doubao'),created=await h.api.create(h.request),before=h.calls.length;assert.equal(h.getServices()[0].clonedVoices.length,1);
  const removed=await h.api.remove({serviceId:h.request.serviceId,id:created.id,confirmed:true,localOnly:true});assert.equal(removed.status,'succeeded');assert.equal(h.getServices()[0].clonedVoices.length,0);
  assert.equal((await h.api.refresh({serviceId:h.request.serviceId,operationId:created.operationId})).status,'succeeded');
  await assert.rejects(h.api.refresh({serviceId:h.request.serviceId,id:created.id}),code('VOICE_CLONE_ARGUMENT'));
  assert.equal(h.getServices()[0].clonedVoices.length,0);assert.equal(h.api.list(h.request.serviceId).voices.length,0);assert.equal(h.calls.length,before);
});
test('Qianwen keeps platform deletion and cannot be bypassed with localOnly',async t=>{
  const h=fixture(t);h.setServices([{...h.getServices()[0],clonedVoices:[savedVoice()]}]);
  await assert.rejects(h.api.remove({serviceId:h.request.serviceId,id:'qwen-existing',confirmed:true,localOnly:true}),code('VOICE_CLONE_ARGUMENT'));
  assert.equal(h.calls.length,0);assert.equal(h.getServices()[0].clonedVoices.length,1);assert.equal(h.receipts().length,0);
  assert.equal((await h.api.remove({serviceId:h.request.serviceId,id:'qwen-existing',confirmed:true,localOnly:false})).status,'succeeded');
  assert.equal(h.calls.filter(call=>call[0]==='delete').length,1);assert.equal(h.getServices()[0].clonedVoices.length,0);
});
test('ambiguous deletion retains local clone and does not automatically retry on refresh',async t=>{
  let deletes=0;const h=fixture(t,'qwen',{deleteVoice:async()=>{deletes++;throw Error('SYNTHETIC-CLONE-SECRET');}});h.setServices([{...h.getServices()[0],clonedVoices:[savedVoice()]}]);
  const result=await h.api.remove({serviceId:h.request.serviceId,id:'qwen-existing',confirmed:true});assert.equal(result.status,'unknown');assert.equal(h.getServices()[0].clonedVoices.length,1);
  h.provider.listClones=async()=>[{id:'qwen-existing',status:'OK'}];assert.equal((await h.api.refresh({serviceId:h.request.serviceId,operationId:result.operationId})).status,'unknown');assert.equal(deletes,1);assert.equal(h.getServices()[0].clonedVoices.length,1);
});
test('cancel before submission does nothing; cancellation after submission remains unknown and clears the copied sample',async t=>{
  const gate=deferred(),h=fixture(t,'qwen',{createVoice:input=>{h.calls.push(['create',input]);return gate.promise;}}),before=new AbortController();before.abort();await assert.rejects(h.api.create({...h.request,signal:before.signal}),code('VOICE_CLONE_CANCELLED'));assert.equal(h.receipts().length,0);
  const controller=new AbortController(),pending=h.api.create({...h.request,signal:controller.signal});await tick();const submitted=h.calls[0][1];assert.equal(submitted.signal,controller.signal);controller.abort();gate.resolve({id:'qwen-late',status:'OK',targetModel:h.getServices()[0].ttsModel});assert.equal((await pending).status,'unknown');assert.ok(submitted.audio.every(byte=>byte===0));assert.equal(h.getServices()[0].clonedVoices.length,0);
});
test('late provider results cannot overwrite changed service identities or unrelated updates',async t=>{
  const gate=deferred(),h=fixture(t,'qwen',{createVoice:()=>gate.promise}),pending=h.api.create(h.request);await tick();h.setServices([{...h.getServices()[0],workspaceId:'changed-workspace'}]);gate.resolve({id:'qwen-late',status:'OK',targetModel:'qwen-audio-3.1-tts-flash'});assert.equal((await pending).status,'unknown');assert.equal(h.getServices()[0].workspaceId,'changed-workspace');assert.equal(h.getServices()[0].clonedVoices.length,0);
  const h2=fixture(t),created=await h2.api.create(h2.request);h2.setServices([...h2.getServices(),service('doubao')]);await h2.api.refresh({serviceId:h2.request.serviceId,id:created.voice.id});assert.equal(h2.getServices()[1].vendor,'doubao');
});
test('receipt capacity is one hundred and old records are never automatically removed',async t=>{
  const h=fixture(t);for(let index=0;index<100;index++)fs.writeFileSync(path.join(h.directory,crypto.randomUUID()+'.json'),'{}',{mode:0o600});await assert.rejects(h.api.create(h.request),code('VOICE_CLONE_LIMIT'));assert.equal(h.calls.length,0);assert.equal(fs.readdirSync(h.directory).length,100);
});
test('corrupt, symlinked, oversized or foreign ledger entries fail closed before provider calls',async t=>{
  for(const kind of ['corrupt','symlink','hardlink','oversize','unknown']){const h=fixture(t),file=path.join(h.directory,crypto.randomUUID()+'.json'),outside=path.join(h.root,'outside');fs.writeFileSync(outside,'outside fixture',{mode:0o600});
    if(kind==='symlink')fs.symlinkSync(outside,file);else if(kind==='hardlink')fs.linkSync(outside,file);else fs.writeFileSync(file,kind==='oversize'?'x'.repeat(16385):kind==='unknown'?JSON.stringify({version:1,secret:'SYNTHETIC'}):'{',{mode:0o600});await assert.rejects(h.api.create(h.request),code('VOICE_CLONE_STORAGE'));assert.equal(h.calls.length,0);assert.equal(fs.readFileSync(outside,'utf8'),'outside fixture');
  }
});
test('directory replacement during a provider request never writes through a foreign symlink',async t=>{
  const gate=deferred(),h=fixture(t,'qwen',{createVoice:()=>gate.promise}),pending=h.api.create(h.request);await tick();const foreign=path.join(h.root,'foreign');fs.mkdirSync(foreign);fs.renameSync(h.directory,h.directory+'-original');fs.symlinkSync(foreign,h.directory);
  gate.resolve({id:'qwen-late',status:'OK',targetModel:'qwen-audio-3.1-tts-flash'});assert.equal((await pending).status,'unknown');assert.deepEqual(fs.readdirSync(foreign),[]);assert.equal(h.getServices()[0].clonedVoices.length,0);
});
test('an interrupted initial receipt write cleans only its own temporary file and never uploads',async t=>{
  const h=fixture(t),module={exports:{}},localRequire=require('node:module').createRequire(filename);
  const mocked={...fs,writeFileSync:(target,...args)=>{if(typeof target==='number'){fs.writeSync(target,'{');throw Error('SYNTHETIC-PRIVATE-WRITE-ERROR');}return fs.writeFileSync(target,...args);}};
  new Function('require','module','exports',fs.readFileSync(filename,'utf8'))(name=>name==='node:fs'?mocked:localRequire(name),module,module.exports);
  const controller=module.exports.createVoiceClones(h.options);await assert.rejects(controller.create(h.request),code('VOICE_CLONE_STORAGE'));assert.equal(h.calls.length,0);assert.deepEqual(fs.readdirSync(h.directory),[]);
});
test('a receipt replaced during upload is never overwritten and the result cannot mutate saved voices',async t=>{
  const gate=deferred(),h=fixture(t,'qwen',{createVoice:()=>gate.promise}),pending=h.api.create(h.request);await tick();const {file}=h.receipts()[0];fs.renameSync(file,file+'.old');fs.writeFileSync(file,'foreign fixture',{mode:0o600});
  gate.resolve({id:'qwen-late',status:'OK',targetModel:'qwen-audio-3.1-tts-flash'});assert.equal((await pending).status,'unknown');assert.equal(fs.readFileSync(file,'utf8'),'foreign fixture');assert.equal(h.getServices()[0].clonedVoices.length,0);await assert.rejects(h.api.create(h.request),code('VOICE_CLONE_STORAGE'));
});
test('failed private service persistence keeps the returned clone ID in an unknown receipt for explicit recovery',async t=>{
  const h=fixture(t),controller=create({...h.options,updateServices:()=>{throw Error('SYNTHETIC-PRIVATE-SAVE-ERROR');}}),result=await controller.create(h.request);assert.equal(result.status,'unknown');assert.ok(result.id);assert.equal(h.getServices()[0].clonedVoices.length,0);
  const recovered=await h.api.refresh({serviceId:h.request.serviceId,operationId:result.operationId});assert.equal(recovered.status,'succeeded');assert.equal(recovered.id,result.id);assert.equal(h.getServices()[0].clonedVoices.length,1);
});
test('unknown deletion can be resolved by a complete read-only listing that confirms absence',async t=>{
  let deletes=0;const h=fixture(t,'qwen',{deleteVoice:async()=>{deletes++;throw Error('connection lost');}});h.setServices([{...h.getServices()[0],clonedVoices:[savedVoice()]}]);
  const removed=await h.api.remove({serviceId:h.request.serviceId,id:'qwen-existing',confirmed:true}),resolved=await h.api.refresh({serviceId:h.request.serviceId,operationId:removed.operationId});assert.equal(resolved.status,'succeeded');assert.equal(h.getServices()[0].clonedVoices.length,0);assert.equal(deletes,1);
});
test('an unresolved operation prevents activation even when stale local metadata says ready',async t=>{
  const h=fixture(t,'doubao',{createVoice:async()=>({status:'unknown'})});h.setServices([{...h.getServices()[0],clonedVoices:[savedVoice('doubao')]}]);await h.api.create(h.request);
  assert.throws(()=>h.api.confirmActivation({serviceId:h.request.serviceId,id:'CrabVoice_existing',confirmed:true}),code('VOICE_CLONE_UNKNOWN'));assert.equal(h.getServices()[0].clonedVoices[0].billingStatus,'unactivated');
});
test('cancelled refresh never saves a late query result or exposes a provider URL',async t=>{
  const gate=deferred(),h=fixture(t,'doubao',{getVoice:()=>gate.promise});h.setServices([{...h.getServices()[0],clonedVoices:[savedVoice('doubao')]}]);const abort=new AbortController(),pending=h.api.refresh({serviceId:h.request.serviceId,id:'CrabVoice_existing',signal:abort.signal});await tick();abort.abort();
  gate.resolve({id:'CrabVoice_existing',status:'active',activated:true,targetModel:'seed-tts-2.0-standard',demo_audio:'https://example.invalid/private/sample'});await assert.rejects(pending,code('VOICE_CLONE_CANCELLED'));assert.equal(h.getServices()[0].clonedVoices[0].billingStatus,'unactivated');
});
test('a failed later query does not turn a confirmed create receipt into an unknown side effect',async t=>{
  const h=fixture(t),created=await h.api.create(h.request);h.provider.getVoice=async()=>{throw Error('temporary query outage');};
  await assert.rejects(h.api.refresh({serviceId:h.request.serviceId,operationId:created.operationId}),code('VOICE_CLONE_UNAVAILABLE'));assert.equal(h.api.list(h.request.serviceId).operations[0].status,'succeeded');
});
test('refreshing confirmed deletion or its old creation receipt cannot resurrect a removed voice',async t=>{
  const h=fixture(t),created=await h.api.create(h.request),deleted=await h.api.remove({serviceId:h.request.serviceId,id:created.id,confirmed:true}),before=h.calls.length;
  for(const operationId of [deleted.operationId,created.operationId])assert.equal((await h.api.refresh({serviceId:h.request.serviceId,operationId})).status,'succeeded');assert.equal(h.calls.length,before);assert.equal(h.getServices()[0].clonedVoices.length,0);
});
test('changing an API key while create is pending cannot save an old-account clone into the new account',async t=>{
  const gate=deferred(),h=fixture(t,'doubao',{createVoice:input=>{h.calls.push(['create',input]);return gate.promise;}}),pending=h.api.create(h.request);await tick();
  h.setServices([{...h.getServices()[0],auth:{mode:'api-key',apiKey:'SYNTHETIC-OTHER-ACCOUNT'}}]);const submitted=h.calls[0][1];
  gate.resolve({id:submitted.customSpeakerId,status:'ready',targetModel:'seed-tts-2.0-standard',billingMode:'postpay'});
  const result=await pending;assert.equal(result.status,'unknown');assert.equal(h.getServices()[0].clonedVoices.length,0);
  assert.doesNotMatch(fs.readFileSync(h.receipts()[0].file,'utf8'),/SYNTHETIC|apiKey|accessToken/);
});
test('a new credential cannot confirm absence for an old unknown delete receipt after restart',async t=>{
  let lists=0;const h=fixture(t,'qwen',{deleteVoice:async()=>{throw Error('network unknown');},listClones:async()=>{lists++;return [];}});
  h.setServices([{...h.getServices()[0],clonedVoices:[savedVoice()]}]);const deleted=await h.api.remove({serviceId:h.request.serviceId,id:'qwen-existing',confirmed:true});
  h.setServices([{...h.getServices()[0],auth:{mode:'api-key',apiKey:'SYNTHETIC-OTHER-ACCOUNT'}}]);const restarted=create(h.options);
  await assert.rejects(restarted.refresh({serviceId:h.request.serviceId,operationId:deleted.operationId}),code('VOICE_CLONE_UNKNOWN'));assert.equal(lists,0);assert.equal(h.getServices()[0].clonedVoices.length,1);assert.equal(h.receipts()[0].value.status,'unknown');
});
test('credential order changes do not alter identity but a changed App token invalidates pending creation',async t=>{
  const gate=deferred(),h=fixture(t,'doubao',{createVoice:input=>{h.calls.push(['create',input]);return gate.promise;}});
  h.setServices([{...h.getServices()[0],auth:{mode:'app-token',appId:'SYNTHETIC-APP',accessToken:'SYNTHETIC-TOKEN'}}]);
  const pending=h.api.create(h.request);await tick();h.setServices([{...h.getServices()[0],auth:{accessToken:'SYNTHETIC-TOKEN',appId:'SYNTHETIC-APP',mode:'app-token'}}]);
  gate.resolve({id:h.calls[0][1].customSpeakerId,status:'ready',targetModel:'seed-tts-2.0-standard',billingMode:'postpay'});assert.equal((await pending).status,'succeeded');
  h.setServices([{...h.getServices()[0],auth:{mode:'app-token',appId:'SYNTHETIC-APP',accessToken:'SYNTHETIC-CHANGED-TOKEN'}}]);
  await assert.rejects(h.api.refresh({serviceId:h.request.serviceId,operationId:h.receipts()[0].value.operationId}),code('VOICE_CLONE_UNKNOWN'));
});
test('cancel immediately after create returns preserves a cancelled receipt without uploading or blocking a new create',async t=>{
  const h=fixture(t),abort=new AbortController(),pending=h.api.create({...h.request,signal:abort.signal});abort.abort();const cancelled=await pending;
  assert.equal(cancelled.status,'cancelled');assert.equal(h.calls.length,0);assert.equal(h.receipts()[0].value.status,'cancelled');const restarted=create(h.options);
  assert.equal((await restarted.refresh({serviceId:h.request.serviceId,operationId:cancelled.operationId})).status,'cancelled');assert.equal(h.calls.length,0);
  const created=await restarted.create(h.request);assert.equal(created.status,'succeeded');assert.equal(h.calls.filter(call=>call[0]==='create').length,1);assert.equal(h.receipts().length,2);
});
test('cancel before the delete provider is called never removes the saved voice and permits a fresh explicit delete',async t=>{
  const h=fixture(t);h.setServices([{...h.getServices()[0],clonedVoices:[savedVoice()]}]);const abort=new AbortController();
  const pending=h.api.remove({serviceId:h.request.serviceId,id:'qwen-existing',confirmed:true,signal:abort.signal});abort.abort();const cancelled=await pending;
  assert.equal(cancelled.status,'cancelled');assert.equal(h.calls.length,0);assert.equal(h.getServices()[0].clonedVoices.length,1);
  assert.equal((await h.api.refresh({serviceId:h.request.serviceId,operationId:cancelled.operationId})).status,'cancelled');assert.equal(h.calls.length,0);
  assert.equal((await h.api.remove({serviceId:h.request.serviceId,id:'qwen-existing',confirmed:true})).status,'succeeded');assert.equal(h.calls.filter(call=>call[0]==='delete').length,1);
});

test('G5 clone test scratch stays on the cache disk outside the repository',()=>{assert.ok(temp.startsWith('/Volumes/缓存盘/'));assert.equal(temp.startsWith(path.resolve(__dirname,'..')+path.sep),false);});
for(const vendor of ['qwen','doubao'])test('G7 '+vendor+' already removed clone has a specific safe message without a platform call',async t=>{
 const h=fixture(t,vendor);await assert.rejects(h.api.remove({serviceId:h.request.serviceId,id:savedVoice(vendor).id,confirmed:true,...(vendor==='doubao'?{localOnly:true}:{})}),error=>error.code==='VOICE_CLONE_REMOVED'&&error.message==='这个音色已经移除了');assert.equal(h.calls.length,0);assert.equal(h.receipts().length,0);
});
