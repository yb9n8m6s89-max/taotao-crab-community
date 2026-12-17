'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createOperationLedger,commandDigest}=require('../src/remote-operations');
const source='a'.repeat(64),digest='b'.repeat(64);
function setup(options={}) {let now=0;const ledger=createOperationLedger({now:()=>now,windowMs:1000,retainMs:500,...options});const request=(id='op-00001',extra={})=>({source,opId:id,kind:'send',digest,...ledger.context(),...extra});return {ledger,request,setTime:v=>now=v};}
test('D11 pending duplicates share one execution and final result survives reconnect routing changes',()=>{
 const {ledger,request}=setup();const m=request(),one=ledger.begin(m);assert.equal(one.status,'execute');
 assert.equal(ledger.begin(m).status,'pending');assert.equal(ledger.finish(one.ticket,{ok:true,convKey:'chat-one'}),true);
 const replay=ledger.begin({...m,reqId:'new-attempt',from:'new-phone'});assert.equal(replay.status,'done');assert.deepEqual(replay.result,{ok:true,convKey:'chat-one'});
 replay.result.ok=false;assert.equal(ledger.begin(m).result.ok,true);
});
test('D11 command digests ignore transport ids but bind target, permission and image content',()=>{
 const base={t:'send',text:'hello',cwd:'/work',convKey:'chat'};
 assert.equal(commandDigest(base),commandDigest({...base,reqId:'different',from:'p1',source:'ignored',opId:'op'}));
 assert.notEqual(commandDigest(base),commandDigest({...base,cwd:'/other'}));assert.notEqual(commandDigest(base),commandDigest({...base,text:'bye'}));
 assert.notEqual(commandDigest({t:'permission',allow:true,requestId:'r'}),commandDigest({t:'permission',allow:false,requestId:'r'}));
 assert.notEqual(commandDigest({t:'send',images:[{data:'abc',mediaType:'image/png'}]}),commandDigest({t:'send',images:[{data:'def',mediaType:'image/png'}]}));
 assert.notEqual(commandDigest({t:'setopt',convKey:'a',model:'opus'}),commandDigest({t:'setopt',convKey:'b',model:'opus'}));
 assert.throws(()=>commandDigest({t:'unknown'}));
});
test('D11 same operation id with changed payload, kind or window is rejected and sources stay separate',()=>{
 const {ledger,request}=setup();const m=request();ledger.begin(m);
 for(const extra of [{digest:'c'.repeat(64)},{kind:'interrupt'},{opWindow:'other-window'}])assert.equal(ledger.begin({...m,...extra}).status,'conflict');
 assert.equal(ledger.begin({...m,source:'c'.repeat(64)}).status,'execute');
});
test('D11 full ledger and pending cap never evict protected operations',()=>{
 const {ledger,request}=setup({maxEntries:2,maxPending:1});const a=request(),r=ledger.begin(a);
 assert.equal(ledger.begin(request('op-00002')).status,'busy');ledger.finish(r.ticket,{ok:true});const b=request('op-00002'),r2=ledger.begin(b);ledger.finish(r2.ticket,{ok:false,error:'rejected'});
 assert.equal(ledger.begin(request('op-00003')).status,'busy');assert.equal(ledger.begin(a).status,'done');assert.equal(ledger.begin(b).status,'done');
});
test('D11 source cap reserves space for another signed-in device',()=>{
 const {ledger,request}=setup({maxPerSource:1});const m=request();const a=ledger.begin(m);ledger.finish(a.ticket,{ok:true});assert.equal(ledger.begin(request('op-00002')).status,'busy');assert.equal(ledger.begin({...m,source:'c'.repeat(64)}).status,'execute');
});
test('D11 expired windows can replay retained results but can never create a missing execution',()=>{
 const {ledger,request,setTime}=setup();const m=request(),r=ledger.begin(m);ledger.finish(r.ticket,{ok:true});setTime(1001);
 assert.equal(ledger.begin(m).status,'done');assert.equal(ledger.begin({...m,opId:'op-never-arrived'}).status,'unknown');setTime(1600);
 assert.equal(ledger.begin(m).status,'unknown');assert.equal(ledger.finish(r.ticket,{ok:true}),false);assert.equal(ledger.begin(request('op-new-window')).status,'execute');
});
test('D11 restart epoch prevents an old retry from becoming a fresh command',()=>{
 const one=setup(),m=one.request();one.ledger.begin(m);const two=setup();assert.notEqual(one.ledger.context().agentEpoch,two.ledger.context().agentEpoch);assert.equal(two.ledger.begin(m).status,'stale_epoch');
});
test('D11 lost renderer outcome stays unknown and pending work is not evicted by time',()=>{
 const {ledger,request,setTime}=setup();const m=request(),r=ledger.begin(m);setTime(2000);assert.equal(ledger.begin(m).status,'pending');assert.equal(ledger.markUnknown(r.ticket),true);assert.equal(ledger.begin(m).status,'unknown');assert.equal(ledger.finish(r.ticket,{ok:true}),false);
});
test('D11 malformed identities and unsupported command types cannot enter the ledger',()=>{
 const {ledger,request}=setup();for(const patch of [{source:''},{opId:'../oops'},{digest:'bad'},{kind:'readfile'},{opWindow:null}])assert.equal(ledger.begin(request('op-00001',patch)).status,'invalid');
});
test('D11 remote credential changes invalidate pending and completed identities without re-execution',()=>{
 const {ledger,request}=setup(),m=request(),begun=ledger.begin(m);const old=ledger.context();ledger.invalidate();
 assert.notEqual(ledger.context().agentEpoch,old.agentEpoch);assert.notEqual(ledger.context().opWindow,old.opWindow);
 assert.equal(ledger.begin(m).status,'stale_epoch');assert.equal(ledger.finish(begun.ticket,{ok:true}),false);
 assert.equal(ledger.begin(request('op-new-config')).status,'execute');
});

test('stage3 reliable permission identity binds question answers',()=>{
 const m={t:'permission',requestId:'question',allow:true,answers:{'主题？':'浅色'}};
 assert.notEqual(commandDigest(m),commandDigest({...m,answers:{'主题？':'深色'}}));
 assert.equal(commandDigest(m),commandDigest({...m,reqId:'retry'}));
});
