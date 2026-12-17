'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function fixture(options={}){
  const window={};new Function('window',fs.readFileSync(path.join(__dirname,'../src/renderer/app-actions.js'),'utf8'))(window);
  const calls=[],replies=[],publications=[];let listener,context={currentConversation:'one'};
  const client=window.AppActionsRenderer.create({
    actions:['conversation.new','conversation.read'],handlers:{'conversation.new':async args=>{calls.push(args);return {ok:true};},'conversation.read':async()=>({readText:'本地回复'})},
    invoke:async value=>{calls.push(value);return {ok:true};},reply:async value=>replies.push(value),
    subscribe:fn=>(listener=fn,()=>listener=null),getContext:()=>context,publish:async value=>publications.push(value),...options
  });
  return {client,calls,replies,publications,emit:input=>listener?.(input),context:value=>context=value};
}
const request=(actionId='conversation.new',args={})=>({requestId:crypto.randomUUID(),actionId,args});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('UI and main requests use the registered action with bounded plain parameters',async()=>{
  const h=fixture();await h.client.run('conversation.new',{cwdRef:'approved'});
  assert.equal(h.calls[0].actionId,'conversation.new');assert.deepEqual(h.calls[0].args,{cwdRef:'approved'});
  const r=request();h.emit(r);await tick();assert.equal(h.calls.length,2);assert.equal(h.replies[0].requestId,r.requestId);assert.deepEqual(h.replies[0].result,{ok:true});h.client.dispose();
});
test('unknown, inherited and oversized requests never invoke a UI operation',async()=>{
  const h=fixture();await assert.rejects(h.client.run('missing',{}));await assert.rejects(h.client.run('conversation.new',{text:'x'.repeat(100000)}));
  h.emit(request('toString'));h.emit(request('conversation.new',JSON.parse('{"__proto__":{"unsafe":true}}')));await tick();assert.equal(h.calls.length,0);assert.ok(h.replies.every(r=>r.error==='APP_ACTION_INVALID'));h.client.dispose();
});
test('duplicate in-flight main delivery runs once and completed delivery reuses its receipt',async()=>{
  let finish,count=0;const gate=new Promise(r=>finish=r),h=fixture({handlers:{'conversation.new':async()=>{count++;await gate;return {ok:true};}}});
  const r=request();h.emit(r);h.emit(r);await tick();assert.equal(count,1);finish();await tick();h.emit(r);await tick();assert.equal(count,1);assert.ok(h.replies.length>=1);assert.ok(h.replies.every(x=>x.requestId===r.requestId));h.client.dispose();
});
test('a reused request id cannot select another action or replace its arguments',async()=>{
  const h=fixture(),r=request();h.emit(r);await tick();h.emit({...r,args:{different:true}});await tick();assert.equal(h.calls.length,1);assert.equal(h.replies.at(-1).error,'APP_ACTION_INVALID');h.client.dispose();
});
test('handler errors and non-serializable values return a fixed code without body or stack',async()=>{
  const secret='fixture-sensitive-body',h=fixture({handlers:{'conversation.new':async()=>{throw Error(secret);},'conversation.read':async()=>({fn(){}})}});
  h.emit(request());h.emit(request('conversation.read'));await tick();assert.equal(h.replies.length,2);assert.ok(h.replies.every(x=>x.error==='APP_ACTION_FAILED'));assert.ok(!JSON.stringify(h.replies).includes(secret));h.client.dispose();
});
test('dispose unsubscribes and suppresses a late completion without reviving a request',async()=>{
  let finish;const gate=new Promise(r=>finish=r),h=fixture({handlers:{'conversation.new':async()=>{await gate;return {ok:true};}}});
  h.emit(request());await tick();h.client.dispose();finish();await tick();assert.equal(h.replies.length,0);await assert.rejects(h.client.run('conversation.new',{}));
});
test('context publishing sends only a changed snapshot with an increasing revision',async()=>{
  const h=fixture();await h.client.refresh();await h.client.refresh();assert.equal(h.publications.length,1);h.context({currentConversation:'two'});await h.client.refresh();assert.equal(h.publications.length,2);assert.ok(h.publications[1].revision>h.publications[0].revision);h.client.dispose();
});
test('bounded pending requests refuse overflow without evicting a live action',async()=>{
  let finish;const gate=new Promise(r=>finish=r);let count=0;const h=fixture({maxRequests:2,handlers:{'conversation.new':async()=>{count++;await gate;return {ok:true};}}});
  h.emit(request());h.emit(request());h.emit(request());await tick();assert.equal(count,2);assert.ok(h.replies.some(x=>x.error==='APP_ACTION_LIMIT'));finish();await tick();h.client.dispose();
});

test('main metadata is delivered only to the fixed handler and participates in replay binding',async()=>{
  const seen=[],h=fixture({handlers:{'conversation.new':async(args,meta)=>{seen.push({args,meta});return {ok:true};}}});
  const r={...request(),meta:{origin:'voice',targetRef:'c:one',nativeConfirmed:false}};h.emit(r);await tick();assert.deepEqual(seen[0].meta,r.meta);
  h.emit({...r,meta:{origin:'ui'}});await tick();assert.equal(seen.length,1);assert.equal(h.replies.at(-1).error,'APP_ACTION_INVALID');h.client.dispose();
});
test('concurrent context refresh is coalesced, but heartbeat renews a stable snapshot',async()=>{
  const h=fixture();await Promise.all([h.client.refresh(),h.client.refresh(),h.client.refresh()]);assert.equal(h.publications.length,1);
  await h.client.refresh({force:true});assert.equal(h.publications.length,2);assert.ok(h.publications[1].revision>h.publications[0].revision);h.client.dispose();
});
