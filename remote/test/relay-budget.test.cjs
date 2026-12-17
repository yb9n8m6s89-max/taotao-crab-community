'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,sleep}=require('./relay-fixture.cjs');
const MiB=1024*1024;
async function waitFor(predicate){for(let i=0;i<200;i++){if(predicate())return;await sleep(10);}throw Error('fixture condition timeout');}
test('D14 rejects deeply nested and object-amplifying legacy JSON before forwarding',async t=>{
 const f=await fixture(t),agent=await f.connect('agent'),p=await f.connect('phone');
 await agent.next(m=>m.t==='relay'&&m.capabilities.includes('binary-download'));
 p.ws.send('{"t":"send","text":"x","x":'+'['.repeat(80)+'0'+']'.repeat(80)+'}');
 await waitFor(()=>p.ws.readyState>=2);assert.equal(agent.messages.length,0);
 const q=await f.connect('phone');q.send({t:'send',x:Array.from({length:20000},()=>({}))});await waitFor(()=>q.ws.readyState>=2);assert.equal(agent.messages.length,0);
});
test('D14 global receive budget accounts unfinished fragments and releases after close',async t=>{
 const f=await fixture(t,{probe:true});await waitFor(()=>f.metrics.length>0);assert.ok(f.metrics.at(-1).budget,'receive/send metrics exist');
 const clients=[];for(let i=0;i<4;i++)clients.push(await f.connect('phone'));
 for(const p of clients){if(p.ws.readyState===1)p.ws.send(Buffer.alloc(8*MiB,32),{binary:false,fin:false});await sleep(25);}
 await waitFor(()=>clients.some(p=>p.ws.readyState>=2));
 assert.ok(f.metrics.every(m=>m.budget.rxBytes<=m.budget.rxLimit));
 clients.forEach(p=>p.ws.terminate());await waitFor(()=>f.metrics.at(-1).budget.rxBytes===0);
 const agent=await f.connect('agent'),fresh=await f.connect('phone');fresh.send({t:'send',reqId:'after-release',text:'z'.repeat(19*MiB)});
 assert.equal((await agent.next(m=>m.reqId==='after-release',10000)).text.length,19*MiB);
});
test('D14 bounded state cache cannot replay an earlier desktop identity after replacement',async t=>{
 const f=await fixture(t),a=await f.connect('agent'),phone=await f.connect('phone');a.send({t:'state',marker:'stale'});await phone.next(m=>m.t==='state');
 const b=await f.connect('agent');const fresh=await f.connect('phone');await fresh.next(m=>m.t==='agent');await sleep(30);assert.ok(!fresh.messages.some(m=>m.marker==='stale'));
 b.send({t:'state',marker:'large',data:'x'.repeat(3*MiB)});await fresh.next(m=>m.marker==='large');const after=await f.connect('phone');await after.next(m=>m.t==='agent');await sleep(30);assert.ok(!after.messages.some(m=>m.marker==='large'));
});
test('D14 slow target reservations stay globally bounded and close releases all sends once',async t=>{
 const f=await fixture(t,{probe:true}),agent=await f.connect('agent'),p=await f.connect('phone');
 p.send({t:'open',reqId:'slow'});const {from}=await agent.next(m=>m.reqId==='slow');
 p.ws._socket.pause();
 const body='x'.repeat(4*MiB);
 for(let i=0;i<12;i++)agent.send({t:'history',to:from,reqId:'slow-'+i,text:body});
 await waitFor(()=>f.metrics.some(m=>m.budget?.txRejected>0));
 p.ws.terminate();await waitFor(()=>f.metrics.at(-1).budget.txBytes===0);
 assert.ok(f.metrics.every(m=>m.budget.txBytes>=0 && m.budget.txBytes<=m.budget.txLimit));
 assert.ok(f.metrics.every(m=>m.budget.txMessages<=8192));
 const fresh=await f.connect('phone');fresh.send({t:'open',reqId:'healthy'});const request=await agent.next(m=>m.reqId==='healthy');
 agent.send({t:'ack',to:request.from,reqId:'healthy',ok:true});assert.equal((await fresh.next(m=>m.reqId==='healthy')).ok,true);
});
