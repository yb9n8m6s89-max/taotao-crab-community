'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const file=path.join(__dirname,'../src/voice/native-realtime.js');
const createNativeRealtime=fs.existsSync(file)?require(file).createNativeRealtime:undefined;
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const flush=async()=>{for(let i=0;i<6;i++)await Promise.resolve();};
function fixture(extra={}){
  assert.equal(typeof createNativeRealtime,'function');
  const events=[],starts=[],stops=[],closes=[],proxies=[],active=new Map(),senders=new Map([1,2].map(id=>[id,{id,isDestroyed:()=>false,send:()=>{throw Error('must never reach composer');}}]));
  const manager={start(proxy,bin,locale){starts.push({id:proxy.id,bin,locale});proxies.push(proxy);active.set(proxy.id,proxy);if(extra.start)return extra.start(proxy);proxy.send('voice:event',{type:'ready'});return true;},
    stop(id){stops.push(id);return extra.stop?extra.stop(active.get(id)):true;},
    async closeWindow(id){closes.push(id);active.delete(id);await extra.close?.(id);},stopAll(){throw Error('must not touch unrelated manager jobs');}};
  const adapter=createNativeRealtime({bin:'/synthetic/speech-helper',getSender:owner=>senders.get(Number(owner.slice(8))),manager,exists:()=>true,timeoutMs:40,...extra.options});
  return {adapter,manager,events,starts,stops,closes,proxies,senders,emit:(id,event)=>active.get(id)?.send('voice:event',event),start:owner=>adapter.start(owner,event=>events.push({owner,...event}))};
}
test('native events are owner-specific bounded DTOs and never use the composer sender',async()=>{
  const h=fixture();assert.equal(await h.start('desktop:1'),true);await h.start('desktop:2');
  h.emit(1,{type:'partial',text:'第一窗',secret:'not forwarded'});h.emit(2,{type:'partial',text:'第二窗'});h.emit(1,{type:'level',value:0.7});h.emit(1,{type:'execute',command:'not allowed'});
  assert.deepEqual(h.events,[{owner:'desktop:1',type:'ready'},{owner:'desktop:2',type:'ready'},{owner:'desktop:1',type:'partial',text:'第一窗'},{owner:'desktop:2',type:'partial',text:'第二窗'}]);
  await h.adapter.dispose();
});
test('normal stop shares its promise and waits for final followed by end',async()=>{
  const h=fixture();await h.start('desktop:1');h.emit(1,{type:'partial',text:'未完成'});
  const stopped=h.adapter.stop('desktop:1');assert.equal(h.adapter.stop('desktop:1'),stopped);let settled=false;stopped.then(()=>settled=true);
  h.emit(1,{type:'final',text:'最终文字'});await flush();assert.equal(settled,false);h.emit(1,{type:'end'});
  assert.deepEqual(await stopped,{text:'最终文字'});assert.deepEqual(h.stops,[1]);assert.deepEqual(h.closes,[1]);
  await h.adapter.dispose();
});
test('synchronous manager start failure, error, end and throws all reject without raw helper details',async()=>{
  for(const kind of ['false','throw','error','end','final-end']){
    const h=fixture({start:proxy=>{if(kind==='throw')throw Error('synthetic private path');if(kind==='error')proxy.send('voice:event',{type:'error',message:'synthetic private token'});if(kind==='final-end')proxy.send('voice:event',{type:'final',text:'too early'});if(kind==='end'||kind==='final-end')proxy.send('voice:event',{type:'end'});return kind!=='false';}});
    await assert.rejects(h.start('desktop:1'),e=>e.code==='VOICE_REALTIME_FAILED'&&!e.message.includes('synthetic'));await h.adapter.dispose();
    assert.deepEqual(h.closes,[1]);assert.equal(JSON.stringify(h.events).includes('synthetic'),false);
  }
});
test('missing helper, destroyed sender and malformed owner cannot start the manager',async()=>{
  const h=fixture({options:{exists:()=>false}});await assert.rejects(h.start('desktop:1'),e=>e.code==='VOICE_REALTIME_FAILED');assert.equal(h.starts.length,0);
  const other=fixture();other.senders.get(1).isDestroyed=()=>true;await assert.rejects(other.start('desktop:1'));
  await assert.rejects(other.start('phone:1'));await assert.rejects(other.start('desktop:999'));assert.equal(other.starts.length,0);
});
test('duplicate starts reject and an old proxy cannot affect a replacement job',async()=>{
  const h=fixture();await h.start('desktop:1');await assert.rejects(h.start('desktop:1'),e=>e.code==='VOICE_BUSY');const old=h.proxies[0];
  await h.adapter.stop('desktop:1',{cancel:true});await h.start('desktop:1');const count=h.events.length;
  old.send('voice:event',{type:'partial',text:'旧文字'});old.send('voice:event',{type:'end'});assert.equal(h.events.length,count);assert.equal(old.isDestroyed(),true);
  await h.adapter.dispose();
});
test('cancel upgrades a pending normal stop, drops text and invalidates emissions before cleanup awaits',async()=>{
  const closed=deferred(),h=fixture({close:()=>closed.promise});await h.start('desktop:1');h.emit(1,{type:'partial',text:'不应返回'});
  const stopped=h.adapter.stop('desktop:1'),count=h.events.length;assert.equal(h.adapter.stop('desktop:1',{cancel:true}),stopped);
  h.proxies[0].send('voice:event',{type:'final',text:'迟到文字'});h.proxies[0].send('voice:event',{type:'end'});await flush();assert.equal(h.events.length,count);
  let finished=false;stopped.then(()=>finished=true);await flush();assert.equal(finished,false);closed.resolve();assert.deepEqual(await stopped,{cancelled:true,text:''});await h.adapter.dispose();
});
test('normal stop without final never returns partial text as a successful transcription',async()=>{
  const h=fixture();await h.start('desktop:1');h.emit(1,{type:'partial',text:'截断文本'});const stopped=h.adapter.stop('desktop:1');
  h.emit(1,{type:'end'});await assert.rejects(stopped,e=>e.code==='VOICE_REALTIME_FAILED');await h.adapter.dispose();
});
test('stop timeout forces owned cleanup and rejects with a truthful timeout',async()=>{
  const h=fixture({options:{timeoutMs:5}});await h.start('desktop:1');const stopped=h.adapter.stop('desktop:1');
  await assert.rejects(stopped,e=>e.code==='VOICE_TIMEOUT');assert.deepEqual(h.closes,[1]);await h.adapter.dispose();
});
test('oversized or malformed helper text ends recognition with a fixed safe error',async()=>{
  for(const text of ['x'.repeat(16001),null,'unsafe\0text']){
    const h=fixture();await h.start('desktop:1');h.emit(1,{type:'partial',text});
    await assert.rejects(h.adapter.stop('desktop:1'),e=>e.code==='VOICE_REALTIME_FAILED');await h.adapter.dispose();
    assert.equal(h.events.some(e=>e.type==='error'),true);assert.ok(h.events.every(e=>!e.text||e.text.length<=16000));
  }
});
test('synchronous stop final/end is captured and synchronous stop errors are rejected',async()=>{
  const h=fixture({stop:proxy=>{proxy.send('voice:event',{type:'final',text:'同步结果'});proxy.send('voice:event',{type:'end'});return true;}});
  await h.start('desktop:1');assert.deepEqual(await h.adapter.stop('desktop:1'),{text:'同步结果'});await h.adapter.dispose();
  const broken=fixture({stop:()=>{throw Error('synthetic stop detail');}});await broken.start('desktop:1');await assert.rejects(broken.adapter.stop('desktop:1'),e=>e.code==='VOICE_REALTIME_FAILED');await broken.adapter.dispose();
});
test('reentrant cancellation from ready cannot leave an unowned helper running',async()=>{
  const h=fixture();let closing;
  await assert.rejects(h.adapter.start('desktop:1',event=>{if(event.type==='ready')closing=h.adapter.closeOwner('desktop:1');}),e=>e.code==='VOICE_AUDIO_CANCELLED');
  await closing;assert.deepEqual(h.closes,[1]);await h.adapter.dispose();
});
test('closing an owner waits for its cleanup while another owner remains usable',async()=>{
  const cleanup=deferred(),h=fixture({close:id=>id===1?cleanup.promise:undefined});await h.start('desktop:1');await h.start('desktop:2');
  const closed=h.adapter.closeOwner('desktop:1');let finished=false;closed.then(()=>finished=true);await flush();assert.equal(finished,false);
  const count=h.events.length;h.proxies[0].send('voice:event',{type:'partial',text:'旧窗口'});h.emit(2,{type:'partial',text:'仍可用'});assert.equal(h.events.length,count+1);
  cleanup.resolve();await closed;assert.deepEqual(h.closes,[1]);await h.adapter.dispose();assert.deepEqual(h.closes,[1,2]);
});
test('dispose is shared, prevents starts and waits for only this instance cleanup',async()=>{
  const cleanup=deferred(),h=fixture({close:()=>cleanup.promise});await h.start('desktop:1');
  const disposed=h.adapter.dispose();assert.equal(h.adapter.dispose(),disposed);await assert.rejects(h.start('desktop:2'),e=>e.code==='VOICE_AUDIO_CLOSED');
  let finished=false;disposed.then(()=>finished=true);await flush();assert.equal(finished,false);cleanup.resolve();await disposed;assert.deepEqual(h.closes,[1]);
});
test('cancel after a completed recognition returns no retained transcript',async()=>{
  const h=fixture({stop:proxy=>{proxy.send('voice:event',{type:'final',text:'已完成的文字'});proxy.send('voice:event',{type:'end'});return true;}});await h.start('desktop:1');
  assert.deepEqual(await h.adapter.stop('desktop:1'),{text:'已完成的文字'});
  assert.deepEqual(await h.adapter.stop('desktop:1',{cancel:true}),{cancelled:true,text:''});assert.deepEqual(await h.adapter.stop('desktop:1'),{cancelled:true,text:''});await h.adapter.dispose();
});
test('cleanup rejection is explicit and cannot allow another helper to reuse the owner',async()=>{
  const h=fixture({close:()=>Promise.reject(Error('synthetic process private detail'))});await h.start('desktop:1');
  await assert.rejects(h.adapter.closeOwner('desktop:1'),e=>e.code==='VOICE_CLEANUP_FAILED'&&!e.message.includes('synthetic'));
  await assert.rejects(h.start('desktop:1'),e=>e.code==='VOICE_BUSY');await assert.rejects(h.adapter.dispose(),e=>e.code==='VOICE_CLEANUP_FAILED');assert.equal(h.starts.length,1);
});
test('throwing and asynchronously rejected observers cannot break owned cleanup',async()=>{
  for(const emit of [()=>{throw Error('synthetic observer');},async()=>{throw Error('synthetic observer');}]){
    const h=fixture();await h.adapter.start('desktop:1',emit);h.emit(1,{type:'partial',text:'文字'});await h.adapter.closeOwner('desktop:1');await flush();assert.deepEqual(h.closes,[1]);await h.adapter.dispose();
  }
});
test('helper error acquires the cleanup promise before the manager removes its failed job',async()=>{
  const cleanup=deferred();let proxy,active=false,settled=false;
  const manager={start:wc=>{proxy=wc;active=true;return true;},stop:()=>true,closeWindow:()=>{if(!active)return Promise.resolve();active=false;return cleanup.promise;}};
  const adapter=createNativeRealtime({bin:'/synthetic/helper',getSender:()=>({id:1,isDestroyed:()=>false}),exists:()=>true,manager});
  await adapter.start('desktop:1',()=>{});
  // createVoiceManager.failed emits error, then synchronously removes the failed job.
  proxy.send('voice:event',{type:'error',message:'synthetic failure'});active=false;
  const stopped=adapter.stop('desktop:1');const handled=stopped.catch(e=>{settled=true;assert.equal(e.code,'VOICE_REALTIME_FAILED');});
  await flush();try{assert.equal(settled,false);}finally{cleanup.resolve();await handled;await adapter.dispose();}
});
test('natural end is published only after owned cleanup has completed',async()=>{
  const cleanup=deferred(),h=fixture({close:()=>cleanup.promise});await h.start('desktop:1');
  h.emit(1,{type:'final',text:'自然结束'});h.emit(1,{type:'end'});
  try{assert.equal(h.events.some(e=>e.type==='end'),false);await flush();assert.equal(h.events.some(e=>e.type==='end'),false);}
  finally{cleanup.resolve();await h.adapter.stop('desktop:1');await flush();}
  assert.equal(h.events.filter(e=>e.type==='end').length,1);await h.adapter.dispose();
});
