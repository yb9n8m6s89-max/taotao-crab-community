'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createStreamSource,isSupported}=require('../src/renderer/voice-stream-source');
class Source extends EventTarget{
  constructor(){super();this.updating=false;this.parts=[];this.removals=[];this.buffered={length:0};}
  appendBuffer(bytes){this.updating=true;this.parts.push(Uint8Array.from(bytes));}
  remove(start,end){this.updating=true;this.removals.push([start,end]);}
  finish(){this.updating=false;this.dispatchEvent(new Event('updateend'));}
  abort(){this.updating=false;}
}
function fixture(options={}){
  const states=[],revoked=[],audio={currentTime:0,src:'',load(){this.loaded=true;}};
  class Media extends EventTarget{
    static isTypeSupported(mime){return mime==='audio/mpeg';}
    constructor(){super();this.readyState='closed';states.push(this);}
    addSourceBuffer(mime){assert.equal(mime,'audio/mpeg');return this.source=new Source();}
    endOfStream(){this.ended=true;this.readyState='ended';}
    open(){this.readyState='open';this.dispatchEvent(new Event('sourceopen'));}
  }
  const errors=[],stream=createStreamSource({audio,MediaSource:Media,URL:{createObjectURL:()=> 'blob:owned-fixture',revokeObjectURL:url=>revoked.push(url)},onError:e=>errors.push(e.code),...options});
  return {stream,audio,media:states[0],errors,revoked};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('stream capability checks exact MPEG MIME and refuses unavailable MSE',()=>{
  assert.equal(isSupported({isTypeSupported:mime=>mime==='audio/mpeg'}),true);assert.equal(isSupported(null),false);
  assert.throws(()=>fixture({MediaSource:null}),{code:'VOICE_STREAM_UNSUPPORTED'});
});
test('partial MP3 bytes append in order and end only after updateend',async()=>{
  const f=fixture();f.media.open();await f.stream.ready;
  const first=f.stream.append(new Uint8Array([73,68]));await tick();assert.deepEqual([...f.media.source.parts[0]],[73,68]);f.media.source.finish();await first;
  const last=f.stream.append(new Uint8Array([51,4,0]));await tick();const end=f.stream.end();assert.equal(f.media.ended,undefined);f.media.source.finish();await last;await end;
  assert.equal(f.media.ended,true);assert.deepEqual(f.media.source.parts.map(x=>[...x]),[[73,68],[51,4,0]]);f.stream.cancel();assert.deepEqual(f.revoked,['blob:owned-fixture']);
});
test('stream owns input across readiness wait and rejects concurrent producers',async()=>{
  const f=fixture(),input=new Uint8Array([1,2,3]);const pending=f.stream.append(input);input.fill(9);
  await assert.rejects(f.stream.append(new Uint8Array([4])),{code:'VOICE_STREAM_BUSY'});f.media.open();await tick();assert.deepEqual([...f.media.source.parts[0]],[1,2,3]);f.media.source.finish();await pending;f.stream.cancel();
});
test('input and total byte bounds reject before appending oversized content',async()=>{
  const f=fixture({maxBytes:4,maxChunkBytes:3});f.media.open();await f.stream.ready;
  await assert.rejects(f.stream.append(new Uint8Array(4)),{code:'VOICE_STREAM_LIMIT'});
  const p=f.stream.append(new Uint8Array(3));await tick();f.media.source.finish();await p;
  await assert.rejects(f.stream.append(new Uint8Array(2)),{code:'VOICE_STREAM_LIMIT'});assert.equal(f.media.source.parts.length,1);f.stream.cancel();
});
test('empty finish and append after finish are explicit errors',async()=>{
  const f=fixture();f.media.open();await f.stream.ready;await assert.rejects(f.stream.end(),{code:'VOICE_STREAM_INVALID'});f.stream.cancel();
  const g=fixture();g.media.open();await g.stream.ready;const p=g.stream.append(new Uint8Array([1]));await tick();g.media.source.finish();await p;await g.stream.end();await assert.rejects(g.stream.append(new Uint8Array([2])),{code:'VOICE_STREAM_CLOSED'});g.stream.cancel();
});
test('cancel rejects pending readiness and old bytes never reach a later sourceopen',async()=>{
  const f=fixture(),p=f.stream.append(new Uint8Array([1]));f.stream.cancel();await assert.rejects(p,{code:'VOICE_STREAM_CANCELLED'});await assert.rejects(f.stream.ready,{code:'VOICE_STREAM_CANCELLED'});f.media.open();assert.equal(f.media.source,undefined);assert.equal(f.revoked.length,1);
});
test('decoder error rejects in-flight append and releases URL exactly once',async()=>{
  const f=fixture();f.media.open();await f.stream.ready;const p=f.stream.append(new Uint8Array([1]));await tick();f.media.source.dispatchEvent(new Event('error'));await assert.rejects(p,{code:'VOICE_STREAM_FAILED'});assert.deepEqual(f.errors,['VOICE_STREAM_FAILED']);assert.equal(f.revoked.length,1);f.stream.cancel();assert.equal(f.revoked.length,1);
});
test('played buffer is removed before next append and bounded ahead waits for playback',async()=>{
  const f=fixture({maxAheadSeconds:2});f.media.open();await f.stream.ready;
  f.audio.currentTime=14;f.media.source.buffered={length:1,start:()=>0,end:()=>14};const p=f.stream.append(new Uint8Array([1]));await tick();assert.deepEqual(f.media.source.removals,[[0,4]]);assert.equal(f.media.source.parts.length,0);f.media.source.finish();await tick();f.media.source.finish();await p;
  f.media.source.buffered={length:1,start:()=>4,end:()=>20};const next=f.stream.append(new Uint8Array([2]));await new Promise(r=>setTimeout(r,120));assert.equal(f.media.source.parts.length,1);f.audio.currentTime=19;await new Promise(r=>setTimeout(r,120));if(f.media.source.removals.length>1){f.media.source.finish();await tick();}f.media.source.finish();await next;f.stream.cancel();
});
test('stalled source fails by deadline without an unhandled promise rejection',async()=>{
  const f=fixture({timeoutMs:15});await assert.rejects(f.stream.ready,{code:'VOICE_STREAM_TIMEOUT'});assert.deepEqual(f.errors,['VOICE_STREAM_TIMEOUT']);assert.equal(f.revoked.length,1);
});
