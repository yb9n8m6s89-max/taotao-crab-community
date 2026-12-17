'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {fixture,sleep}=require('../remote/test/relay-fixture.cjs');
const {createOperationLedger,commandDigest}=require('../src/remote-operations');
const {createReliableOperations}=require('../remote/web/reliable-requests');

test('D11 changing the login cookie after a lost ACK cannot execute the original operation under a new relay source',async t=>{
 const f=await fixture(t),agent=await f.connect('agent'),ledger=createOperationLedger(),clientId='a'.repeat(32);
 let executed=0,transmissions=0,ready=true,context,phone;const done=[],timers=new Map();let timerId=0;
 agent.ws.on('message',raw=>{
  const m=JSON.parse(raw.toString());if(m.t!=='send')return;
  const record=ledger.begin({...m,kind:m.t,digest:commandDigest(m)});
  if(record.status==='execute'){executed++;ledger.finish(record.ticket,{ok:true,convKey:'once'});}
  // The first command executed, but the phone never received its ACK.
 });
 async function login(cookie){
  const p=await f.connect('phone',{v2:true,cookie});p.send({t:'client_hello',protocol:2,clientId});
  const handshake=await p.next(m=>m.t==='client_ready');assert.match(handshake.authContext,/^[a-f0-9]{64}$/);
  return {p,authContext:handshake.authContext};
 }
 const first=await login(0);phone=first.p;context={...ledger.context(),authContext:first.authContext};
 const ops=createReliableOperations({getContext:()=>context,canTransmit:()=>ready,uuid:()=>crypto.randomUUID(),
  transmit:m=>{transmissions++;phone.send(m);},setTimer:(fn,delay)=>{const id=++timerId;timers.set(id,{fn,delay});return id;},clearTimer:id=>timers.delete(id)});
 t.after(()=>ops.reset('test ended'));
 ops.request('send',{cwd:'/fixture',text:'synthetic operation'},(error,ack)=>done.push({error,ack}));
 for(let i=0;i<100&&executed===0;i++)await sleep(5);assert.equal(executed,1);
 ready=false;ops.pause();phone.ws.terminate();
 const second=await login(1);assert.notEqual(second.authContext,first.authContext);
 phone=second.p;context={...ledger.context(),authContext:second.authContext};ready=true;ops.changed();
 await sleep(20);assert.equal(transmissions,1);assert.equal(executed,1);assert.equal(done.length,1);
 assert.equal(done[0].ack.status,'unknown');assert.equal(ops.hasPending(),false);
});
