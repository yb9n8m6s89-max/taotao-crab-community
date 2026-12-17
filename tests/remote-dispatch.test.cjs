'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createReliableDispatch}=require('../src/remote-dispatch');
const {createOperationLedger}=require('../src/remote-operations');
function fixture(execute){const ledger=createOperationLedger(),sent=[];const api=createReliableDispatch({ledger,execute,send:m=>sent.push(m)});const request={t:'send',from:'phone',source:'a'.repeat(64),reqId:'first',opId:'operation-001',...ledger.context(),text:'hello'};return {api,sent,request};}
test('D11 dispatch executes once across lost ACK and reconnect, preserving CLI operation identity',async()=>{
 let calls=0,finish;const f=fixture(m=>{calls++;assert.equal(m.opId,'operation-001');return new Promise(r=>finish=r);});
 const one=f.api.handle(f.request);await f.api.handle({...f.request,from:'new-phone',reqId:'second'});
 assert.equal(f.sent.at(-1).status,'pending');assert.equal(f.sent.at(-1).ok,false);finish({ok:true,convKey:'chat'});await one;
 await f.api.handle({...f.request,from:'third-phone',reqId:'third'});assert.equal(calls,1);assert.equal(f.sent.at(-1).to,'third-phone');assert.equal(f.sent.at(-1).convKey,'chat');assert.equal(f.sent.at(-1).status,'done');
});
test('D11 completed permission and interruption replay precede stale live-state validation',async()=>{
 let live=true,calls=0;const f=fixture(()=>{calls++;if(!live)throw Error('old turn');live=false;return {ok:true};});
 const m={...f.request,t:'interrupt',runId:'run-one'};await f.api.handle(m);await f.api.handle(m);assert.equal(calls,1);assert.equal(f.sent.at(-1).ok,true);
 await f.api.handle({...m,runId:'run-two'});assert.equal(f.sent.at(-1).status,'conflict');assert.equal(calls,1);
});
test('D11 unknown renderer outcome never retries execution, explicit failures replay as failures',async()=>{
 let calls=0;const f=fixture(()=>{calls++;throw Object.assign(Error('unknown'),{code:'OPERATION_UNKNOWN'});});
 await f.api.handle(f.request);await f.api.handle(f.request);assert.equal(calls,1);assert.equal(f.sent.at(-1).status,'unknown');
 const g=fixture(()=>{throw Error('denied');});await g.api.handle(g.request);await g.api.handle(g.request);assert.equal(g.sent.at(-1).status,'done');assert.equal(g.sent.at(-1).error,'denied');
});
test('D11 missing, malformed or old identities fail closed without invoking a command',async()=>{
 let calls=0;const f=fixture(()=>{calls++;return {ok:true};});
 for(const patch of [{source:undefined},{opId:''},{agentEpoch:'old-process'}])await f.api.handle({...f.request,...patch});
 assert.equal(calls,0);assert.ok(f.sent.every(m=>m.ok===false));
});
