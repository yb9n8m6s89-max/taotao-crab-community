'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
test('execution feedback can initialize before the later audio sender binding exists',()=>{
  const start=source.indexOf("const {createVoiceExecutionFeedback}"),end=source.indexOf('const voiceHandoff=',start);
  const context=vm.createContext({require:id=>{assert.equal(id,'./voice/execution-feedback');return require('../src/voice/execution-feedback');}});
  assert.doesNotThrow(()=>vm.runInContext(source.slice(start,end)+'\nconst voiceSender=()=>null;',context));
});
test('voice execution completion uses its single fixed notification and later ordinary turns still notify normally',()=>{
  const calls=[],session={voiceFeedbackPending:true,owner:null},context=vm.createContext({remote:null,voiceExecutionFeedback:{result:(s,r)=>calls.push([s,r])},config:{notify:false},BrowserWindow:{},Notification:{isSupported:()=>false}});
  const start=source.indexOf('function notifyDone('),end=source.indexOf('// ---------- 会话历史',start);vm.runInContext(source.slice(start,end),context);
  const result={type:'result',is_error:false};context.notifyDone(session,result);context.notifyDone(session,result);assert.equal(calls.length,1);assert.equal(calls[0][0],session);assert.equal(session.voiceFeedbackPending,false);
});
