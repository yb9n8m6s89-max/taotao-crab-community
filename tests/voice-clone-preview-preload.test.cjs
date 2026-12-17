'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {registerOnlineVoiceIpc}=require('../src/voice/online-ipc');
test('actual preload training preview uses the protected desktop route and cannot provide owner or download URL',async()=>{
  const routes=new Map(),requests=[];let api;
  registerOnlineVoiceIpc({handle:(name,handler)=>routes.set(name,handler),getOwner:()=> 'desktop:7',getHelpers:()=>({}),saveHelpers:()=>assert.fail('preview must not save'),online:{},clones:{preview:async input=>{requests.push(input);return {bytes:new Uint8Array([1,2]),mime:'audio/mpeg',engine:'doubao',voice:input.id};}}});
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/preload.js'),'utf8'),{require:name=>{assert.equal(name,'electron');return {contextBridge:{exposeInMainWorld:(_name,value)=>api=value},ipcRenderer:{invoke:(name,payload)=>{assert.ok(routes.has(name));return routes.get(name)({},payload);}},webUtils:{}};}});
  assert.equal(typeof api.voiceOnlineClonePreview,'function');const result=await api.voiceOnlineClonePreview({serviceId:'doubao-fixture',id:'CrabVoice_existing'});assert.equal(result.engine,'doubao');assert.deepEqual([...result.bytes],[1,2]);
  for(const extra of [{owner:'desktop:8'},{url:'https://bad.invalid'},{auth:{apiKey:'synthetic'}}])assert.equal((await api.voiceOnlineClonePreview({serviceId:'doubao-fixture',id:'CrabVoice_existing',...extra})).code,'VOICE_REQUEST_INVALID');assert.equal(requests.length,1);assert.deepEqual(Object.keys(requests[0]).sort(),['id','serviceId','signal']);
});
