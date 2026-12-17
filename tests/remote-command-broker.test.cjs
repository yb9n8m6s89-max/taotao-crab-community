'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createRemoteCommandBroker}=require('../src/remote-command-broker');
test('D11 renderer receipts use an internal attempt and only the owning window can finish it',async()=>{
 const owner={},other={},sent=[];const broker=createRemoteCommandBroker({deliver:m=>{sent.push(m);return owner;}});
 const pending=broker.dispatch({t:'send',reqId:'phone-attempt',from:'phone-1',text:'hello'}),forward=sent[0];
 assert.notEqual(forward.reqId,'phone-attempt');assert.equal(forward.text,'hello');assert.equal(forward.from,'phone-1');
 const ack={t:'ack',reqId:forward.reqId,to:'phone-1',ok:true,convKey:'chat'};
 assert.equal(broker.complete(ack,other),false);assert.equal(broker.complete({...ack,to:'phone-2'},owner),false);assert.equal(broker.complete(ack,owner),true);
 assert.equal((await pending).convKey,'chat');assert.equal(broker.complete(ack,owner),false);
});
test('D11 an internal window-loading failure reaches the waiting operation',async()=>{
 let broker;broker=createRemoteCommandBroker({deliver:m=>{broker.complete({t:'ack',reqId:m.reqId,to:m.from,ok:false,error:'window closed'});}});
 assert.deepEqual(await broker.dispatch({t:'new',from:'phone-1'}),{ok:false,error:'window closed'});
});
test('D11 receipt timeout is unknown and a late reply cannot complete another operation',async()=>{
 let expire,first;const owner={},broker=createRemoteCommandBroker({deliver:m=>{first=m;return owner;},setTimer:fn=>{expire=fn;return 1;},clearTimer:()=>{}});
 const pending=broker.dispatch({t:'send',from:'p'});expire();await assert.rejects(pending,e=>e.code==='OPERATION_UNKNOWN');assert.equal(broker.complete({t:'ack',reqId:first.reqId,to:'p',ok:true},owner),false);
});
test('D11 broker bounds pending work and dispose rejects without sending again',async()=>{
 let calls=0;const broker=createRemoteCommandBroker({maxPending:1,deliver:()=>{calls++;return {};}});const pending=broker.dispatch({t:'send',from:'p'});
 await assert.rejects(broker.dispatch({t:'send',from:'p'}),/繁忙/);assert.equal(calls,1);broker.dispose();await assert.rejects(pending,e=>e.code==='OPERATION_UNKNOWN');
});
test('D11 synchronous dispatch errors do not retain receipts or replace the original error',async()=>{
 let calls=0;const broker=createRemoteCommandBroker({maxPending:1,deliver:()=>{calls++;throw Error('closed');}});
 await assert.rejects(broker.dispatch({t:'send'}),/closed/);await assert.rejects(broker.dispatch({t:'send'}),/closed/);assert.equal(calls,2);
});
