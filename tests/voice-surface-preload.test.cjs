'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
test('float preload exposes only the minimal voiceSurface contract and nothing else',()=>{
  const routes=new Set(['voice-surface-float:ready','voice-surface-float:action','voice-surface-float:pointer','voice-surface-float:drag']);
  const received=new Map();let exposed=null;
  const sandbox={require:name=>{assert.equal(name,'electron');return {contextBridge:{exposeInMainWorld:(n,v)=>{assert.equal(n,'voiceSurface');exposed=v;}},
    ipcRenderer:{invoke:(ch,payload)=>{assert.ok(routes.has(ch));return Promise.resolve(null);},on:(ch,fn)=>{received.set(ch,fn);return ()=>received.delete(ch);},removeListener:(ch)=>{received.delete(ch);}}};},
    console,setTimeout,clearTimeout};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/voice/surface-preload.js'),'utf8'),sandbox);
  assert.deepEqual(Object.keys(exposed).sort(),['action','drag','onState','pointer','ready']);
  const offState=exposed.onState(()=>{});
  assert.equal(received.has('voice-surface:state'),true);
  offState();assert.equal(received.has('voice-surface:state'),false); // 取消订阅可用
});
test('main preload exposes the voice surface, error report, migration and interrupt contracts',()=>{
  const channels=new Set();let exposed=null;
  const sandbox={require:name=>{assert.equal(name,'electron');return {contextBridge:{exposeInMainWorld:(n,v)=>{assert.equal(n,'api');exposed=v;}},
    ipcRenderer:{invoke:(ch)=>{channels.add(ch);return Promise.resolve(null);},on:(ch,fn)=>{return ()=>{};},removeListener:()=>{}},webUtils:{getPathForFile:()=>''}};},
    console,setTimeout,clearTimeout};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/preload.js'),'utf8'),sandbox);
  for(const name of ['voiceSurfaceShow','voiceSurfaceHide','voiceSurfacePublish','voiceSurfaceResetPosition','onVoiceSurfaceAction','voiceErrorReport','voicePrefsMigrateLegacy','voiceCommandPrepare','voiceCommandSelect','voiceChatInterrupt','voiceInterruptStart','voiceInterruptPush','voiceInterruptStop','voiceInterruptTranscribe','onVoiceInterruptEvent'])
    assert.equal(typeof exposed[name],'function',name);
  const checks={voiceSurfaceShow:'voice-surface:show',voiceSurfaceHide:'voice-surface:hide',voiceSurfacePublish:'voice-surface:publish',
    voiceSurfaceResetPosition:'voice-surface:reset-position',voiceErrorReport:'voice-error:report',voicePrefsMigrateLegacy:'voice-prefs:migrate-legacy',
    voiceCommandPrepare:'voice-command:prepare',voiceCommandSelect:'voice-command:select',voiceChatInterrupt:'voice-chat:interrupt-reply',
    voiceInterruptStart:'voice-interrupt:start',voiceInterruptPush:'voice-interrupt:push',voiceInterruptStop:'voice-interrupt:stop',voiceInterruptTranscribe:'voice-interrupt:transcribe'};
  for(const [name,channel] of Object.entries(checks)){exposed[name]();assert.ok(channels.has(channel),channel);}
  assert.equal(typeof exposed.onVoiceSurfaceAction(),'function');exposed.onVoiceSurfaceAction()();
  assert.equal(typeof exposed.onVoiceInterruptEvent(),'function');exposed.onVoiceInterruptEvent()();
});
