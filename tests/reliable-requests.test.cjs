'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createReliableOperations}=require('../remote/web/reliable-requests');
function fixture(){let time=0,id=0,ready=true,context={authContext:'auth-a',agentEpoch:'epoch-a',opWindow:'window-a',retryMs:120000};const timers=new Map(),sent=[],done=[];
  const ops=createReliableOperations({now:()=>time,uuid:()=>String(++id),getContext:()=>context,canTransmit:()=>ready,transmit:packet=>sent.push(packet),setTimer:(fn,delay)=>{const id=++fixture.timer;timers.set(id,{at:time+delay,fn});return id;},clearTimer:id=>timers.delete(id)});
  function advance(ms){const end=time+ms;while(true){const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];if(!next||next[1].at>end)break;time=next[1].at;timers.delete(next[0]);next[1].fn();}time=end;}
  return {ops,sent,done,advance,setReady:value=>ready=value,setContext:value=>context=value,request:(type,fields)=>ops.request(type,fields,(error,ack)=>done.push({error,ack}),1000),ack:(packet,extra={})=>ops.receive({...packet,t:'ack',ok:true,status:'done',...extra})};
}fixture.timer=0;
test('D11 retransmissions preserve operation identity and frozen content while changing transport reqId',()=>{
  const f=fixture(),fields={text:'hello',files:['/a']};f.request('send',fields);fields.text='changed';fields.files.push('/b');f.setContext({authContext:'auth-a',agentEpoch:'epoch-a',opWindow:'window-b',retryMs:120000});f.advance(1000);assert.equal(f.sent.length,2);const [a,b]=f.sent;assert.notEqual(a.reqId,b.reqId);assert.equal(a.opId,b.opId);assert.equal(b.opWindow,'window-a');assert.equal(b.text,'hello');assert.deepEqual(b.files,['/a']);f.ack(a);assert.equal(f.done.length,1);f.advance(30000);assert.equal(f.sent.length,2);
});
test('D11 pending is not success and unrelated identities cannot complete the request',()=>{
  const f=fixture();f.request('permission',{requestId:'p',allow:false});const a=f.sent[0];f.ack(a,{opId:'wrong'});assert.equal(f.done.length,0);f.ack(a,{status:'pending',ok:false});assert.equal(f.done.length,0);f.advance(1000);f.ack(f.sent.at(-1));assert.equal(f.done.length,1);assert.equal(f.done[0].error,null);
});
test('D11 disconnect waits for fresh negotiated state and a changed process stops without execution',()=>{
  const f=fixture();f.request('interrupt',{runId:'run-a'});f.setReady(false);f.advance(20000);assert.equal(f.sent.length,1);f.setReady(true);f.ops.changed();assert.equal(f.sent.length,2);f.setContext({authContext:'auth-a',agentEpoch:'epoch-b',opWindow:'window-b'});f.ops.changed();assert.equal(f.sent.length,2);assert.equal(f.done[0].ack.status,'stale_epoch');
});
test('D11 authentication loss clears pending operations and login cannot restart them',()=>{
  const f=fixture();f.request('send',{text:'once'});f.ops.reset('登录已失效，请核对');assert.equal(f.done[0].ack.status,'unknown');f.setReady(true);f.ops.changed();f.advance(120000);assert.equal(f.sent.length,1);
});
test('D11 retry budget expires after two minutes and definite rejection never retries',()=>{
  const f=fixture();f.request('new',{});f.advance(120000);assert.equal(f.done.length,1);assert.equal(f.done[0].ack.status,'unknown');const count=f.sent.length;f.advance(999999);assert.equal(f.sent.length,count);
  const g=fixture();g.request('setopt',{model:'x'});g.ack(g.sent[0],{ok:false,status:'busy',error:'忙碌'});g.advance(120000);assert.equal(g.sent.length,1);assert.equal(g.done[0].error,'忙碌');
});
test('D11 cancel removes pending timers and the in-memory queue is bounded',()=>{
  const f=fixture();const id=f.request('new',{});f.ops.cancel(id);f.advance(120000);assert.equal(f.sent.length,1);assert.equal(f.done.length,0);
  for(let i=0;i<33;i++)f.request('new',{});assert.equal(f.done.length,1);assert.equal(f.done[0].ack.status,'busy');f.ops.reset('end');
});

test('D11 changing or losing the login context stops a pending operation with the same process epoch',()=>{
  for(const authContext of ['auth-b',undefined]){const f=fixture();f.request('send',{text:'already executed, acknowledgement lost'});f.setReady(false);f.ops.pause();f.setContext({agentEpoch:'epoch-a',opWindow:'window-b',authContext});f.setReady(true);f.ops.changed();f.advance(120000);assert.equal(f.sent.length,1);assert.equal(f.done[0].ack.status,'unknown');}
});
test('D11 the same login context allows a reconnect but a missing context cannot create a reliable request',()=>{
  const f=fixture();f.request('permission',{requestId:'p',allow:true});f.setReady(false);f.ops.pause();f.setContext({agentEpoch:'epoch-a',opWindow:'window-b',authContext:'auth-a'});f.setReady(true);f.ops.changed();assert.equal(f.sent.length,2);assert.equal(f.sent[0].opId,f.sent[1].opId);f.ops.reset();
  const g=fixture();g.setContext({agentEpoch:'epoch-a',opWindow:'window-a'});g.request('new',{});assert.equal(g.sent.length,0);assert.equal(g.done[0].ack.status,'unknown');
});
