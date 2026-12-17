'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('completion push never includes reply body',()=>{
 const src=fs.readFileSync(require.resolve('../src/main.js'),'utf8'),start=src.indexOf('function notifyDone('),end=src.indexOf('// ---------- 会话历史',start),sent=[];
 const ctx=vm.createContext({remote:{online:()=>true,send:msg=>sent.push(msg)},config:{notify:false},BrowserWindow:{},Notification:{isSupported:()=>false}});vm.runInContext(src.slice(start,end),ctx);
 ctx.notifyDone({convKey:'one',owner:null},{result:'synthetic-private-answer'},'测试任务');assert.equal(sent.length,1);assert.ok(!JSON.stringify(sent[0]).includes('synthetic-private-answer'));assert.ok(!sent[0].body);
});
test('relay discards old desktop reply bodies before forwarding a notification',()=>{
 const src=fs.readFileSync(require.resolve('../remote/server/server.js'),'utf8'),start=src.indexOf("    if (msg.t === 'notify') {"),end=src.indexOf("\n    if (msg.t === 'hello')",start);assert.ok(start>0&&end>start);
 const sent=[],run=vm.runInNewContext('(msg,phones,push)=>{'+src.slice(start,end)+'}',{});
 run({t:'notify',title:'测试任务',body:'synthetic-private-answer'},new Map(),{send:value=>(sent.push(value),Promise.resolve())});assert.equal(sent.length,1);assert.ok(!JSON.stringify(sent[0]).includes('synthetic-private-answer'));assert.ok(!sent[0].body);
});
test('one online phone does not suppress notifications for other offline devices',()=>{
 const src=fs.readFileSync(require.resolve('../remote/server/server.js'),'utf8'),start=src.indexOf("    if (msg.t === 'notify') {"),end=src.indexOf("\n    if (msg.t === 'hello')",start),run=vm.runInNewContext('(msg,phones,push)=>{'+src.slice(start,end)+'}',{}),sent=[];
 run({t:'notify',title:'任务完成',body:'synthetic-private-answer'},new Map([['one',{}]]),{send:value=>(sent.push(value),Promise.resolve())});assert.equal(sent.length,1);assert.ok(!JSON.stringify(sent[0]).includes('synthetic-private-answer'));
});
test('permission and error events issue fixed title notifications without their private details',()=>{
 const src=fs.readFileSync(require.resolve('../src/main.js'),'utf8'),start=src.indexOf('function emitSessionEvent('),end=src.indexOf('function announceSessionTitle(',start),sent=[];
 const ctx=vm.createContext({remote:{online:()=>true,send:msg=>sent.push(msg)},config:{titles:{}},console:{log(){}},broadcast(){},publishTaskState(){}});vm.runInContext(src.slice(start,end),ctx);
 const session={convKey:'fixture',turnId:1,owner:null};ctx.emitSessionEvent(session,{type:'control_request',request_id:'a',request:{subtype:'can_use_tool',tool_name:'Bash',input:{command:'synthetic-secret'}}});ctx.emitSessionEvent(session,{type:'app_error',message:'synthetic-private-error'});
 const notifications=sent.filter(v=>v.t==='notify');assert.equal(notifications.length,2);assert.ok(!JSON.stringify(notifications).includes('synthetic-secret'));assert.ok(!JSON.stringify(notifications).includes('synthetic-private-error'));assert.ok(notifications.every(v=>!v.body));
});
