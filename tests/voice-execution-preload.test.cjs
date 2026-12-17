'use strict';
const {withUiText}=require('./ui-text-fixture.cjs');
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {EventEmitter}=require('node:events');
const preload=fs.readFileSync(path.join(__dirname,'../src/preload.js'),'utf8');
const renderer=fs.readFileSync(path.join(__dirname,'../src/renderer/app.js'),'utf8');
function bridge(){
  let api;const ipc=new EventEmitter(),calls=[];
  ipc.invoke=(...args)=>(calls.push(args),Promise.resolve(true));
  vm.runInNewContext(preload,{require:name=>{
    assert.equal(name,'electron');return {contextBridge:{exposeInMainWorld:(name,value)=>{assert.equal(name,'api');api=value;}},ipcRenderer:ipc,webUtils:{}};
  }});
  return {api,ipc,calls};
}
test('actual preload exports distinct startup and completion listeners with independent cleanup',()=>{
  const {api,ipc}=bridge(),starts=[],results=[];
  assert.equal(typeof api.onVoiceExecution,'function');assert.equal(typeof api.onVoiceExecutionResult,'function');
  const offStart=api.onVoiceExecution((...args)=>starts.push(args)),offResult=api.onVoiceExecutionResult((...args)=>results.push(args));
  const privateEvent={sender:{secret:'main-process object'}},start={executionId:'fixture',prompt:'saved plan'},result={executionId:'fixture',status:'completed',text:'方案已完成，可以查看执行结果'};
  ipc.emit('voice-chat:execution',privateEvent,start);assert.deepEqual(starts,[[start]]);assert.deepEqual(results,[]);
  ipc.emit('voice-execution:event',privateEvent,result);assert.deepEqual(results,[[result]]);assert.equal(starts.length,1);
  offStart();ipc.emit('voice-chat:execution',privateEvent,start);ipc.emit('voice-execution:event',privateEvent,result);assert.equal(starts.length,1);assert.equal(results.length,2);
  offResult();assert.equal(ipc.listenerCount('voice-chat:execution'),0);assert.equal(ipc.listenerCount('voice-execution:event'),0);
});
test('actual renderer wiring routes completion to the voice panel and startup only to conversation ACK',async()=>{
  const {api,ipc,calls}=bridge(),completions=[],runs=[],state={convs:new Map(),active:null},nodes=new Map();
  const context={state,window:{api:{...api,voiceWakeState:async()=>({phase:'disabled'})},VoicePanel:{create:()=>({executionResult:event=>completions.push(event),open(){},collapse(){},wake(){},sleep(){},setWakeState(){},setCommandState(){}})}},
    uiAction:fn=>fn,makeConv:input=>{const c={...input,thread:{append(){}}};state.convs.set(c.key,c);return c;},
    h:()=>({append(){}}),userMessage:prompt=>({prompt}),beginRun:c=>runs.push(c),endRun(){},activate:key=>state.active=key,renderSidebar(){},showError(){assert.fail('valid startup must be acknowledged');},
    $:selector=>{if(!nodes.has(selector))nodes.set(selector,{dataset:{}});return nodes.get(selector);},listen(){},I:{mic:'fixture'},activeConv:()=>null,workspace:()=>'/fixture',openCollab(){}};
  const start=renderer.indexOf('  // A prepared voice plan'),end=renderer.indexOf('  // ================= 环境与登录',start);assert.ok(start>=0&&end>start);
  const panelStart=renderer.indexOf('    const voicePanel=window.VoicePanel.create('),panelEnd=renderer.indexOf("    $('#btn-ext",panelStart);assert.ok(panelStart>=0&&panelEnd>panelStart);
  vm.runInNewContext(renderer.slice(start,end)+'\n'+renderer.slice(panelStart,panelEnd),withUiText(context));
  const result={executionId:'fixture',convKey:'voice-fixture',target:'claude',status:'completed',text:'方案已完成，可以查看执行结果'};
  ipc.emit('voice-execution:event',{},result);await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(completions,[result]);assert.equal(state.convs.size,0);assert.equal(calls.length,0);
  const payload={executionId:'fixture',convKey:'voice-fixture',title:'合成方案',cwd:'/fixture',prompt:'saved plan',permissionMode:'acceptEdits'};
  ipc.emit('voice-chat:execution',{},payload);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.convs.size,1);assert.equal(runs.length,1);assert.equal(calls.length,1);assert.equal(calls[0][0],'voice-chat:execution-ack');assert.equal(calls[0][1].executionId,'fixture');assert.equal(calls[0][1].convKey,'voice-fixture');assert.deepEqual(completions,[result]);
});
