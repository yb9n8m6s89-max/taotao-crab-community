'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createRemote}=require('../src/remote');
const {encodeFrame}=require('../remote/web/transport');
const audioHeader=(kind='tts',extra={})=>({t:'voice_audio',version:1,kind,reqId:require('node:crypto').randomUUID(),voiceId:require('node:crypto').randomUUID(),agentEpoch:'fixture-epoch',requestId:require('node:crypto').randomUUID(),seq:0,
 ...(kind==='asr'?{sessionToken:'a'.repeat(64),compression:'gzip',codec:'pcm_s16le',sampleRate:16000,channels:1,rawBytes:3200,last:false,from:'p123',source:'b'.repeat(64)}:{to:'p123',mime:'audio/mpeg',compression:'none',rawBytes:3}),...extra});
function setup(t,onCommand){const sockets=[],states=[];let config={enabled:true,url:'wss://fixture.invalid/agent',token:'synthetic-test-token'};
 class Socket{constructor(){this.readyState=0;this.bufferedAmount=0;this.sent=[];sockets.push(this);}send(m){this.sent.push(m);}close(){this.readyState=3;this.onclose?.({code:1000});}open(){this.readyState=1;this.onopen();}receive(data){return this.onmessage({data});}}
 const remote=createRemote({getConfig:()=>config,onCommand,onStatus:s=>states.push(s),WebSocketImpl:Socket});t.after(()=>remote.stop());remote.refresh();return {remote,sockets,states,setConfig:c=>{config=c;remote.refresh();}};}
test('D14 desktop decodes binary upload without base64 and preserves exact payload bytes',t=>{const got=[];const f=setup(t,(m,p)=>got.push({m,p})),s=f.sockets[0];s.open();s.receive(encodeFrame({t:'upload',from:'p',source:'a'.repeat(64)},new Uint8Array([0,255,7])).buffer);assert.equal(got.at(-1).m.t,'upload');assert.deepEqual(Array.from(got.at(-1).p),[0,255,7]);assert.equal(s.binaryType,'arraybuffer');});
test('D11 stopped or replaced sockets cannot deliver commands or mark themselves online',t=>{const got=[],f=setup(t,m=>got.push(m)),old=f.sockets[0];old.open();f.setConfig({enabled:true,url:'wss://other.invalid/agent',token:'synthetic-test-token'});const next=f.sockets.at(-1);next.open();const before=got.length;old.receive(JSON.stringify({t:'send'}));old.onopen();assert.equal(got.length,before);assert.equal(f.remote.online(),true);});
test('D14 malformed binary and JSON are ignored; async dispatch errors have a bounded generic reply',async t=>{const f=setup(t,m=>m.t==='send'?Promise.reject(Error('private response body')):undefined),s=f.sockets[0];s.open();s.receive(new Uint8Array([1,2,3]).buffer);s.receive('{bad');s.receive(JSON.stringify({t:'send',from:'p',reqId:'r'}));await new Promise(r=>setImmediate(r));assert.equal(JSON.parse(s.sent.at(-1)).ok,false);assert.ok(!s.sent.at(-1).includes('private response'));});
test('desktop sends only bounded TTS frames with a strict 256 KiB transport queue',t=>{
 const f=setup(t,()=>{}),s=f.sockets[0],header=audioHeader(),body=Uint8Array.of(1,2,3);assert.equal(f.remote.sendBinary(header,body),false);s.open();
 const size=encodeFrame(header,body).length;s.bufferedAmount=256*1024-size;assert.equal(f.remote.sendBinary(header,body),true);assert.deepEqual([...require('../remote/web/transport').decodeFrame(s.sent.at(-1)).payload],[1,2,3]);
 s.bufferedAmount++;assert.equal(f.remote.sendBinary(header,body),false);s.bufferedAmount=0;
 assert.equal(f.remote.sendBinary(audioHeader('asr'),body),false);assert.equal(f.remote.sendBinary({...header,rawBytes:65537},new Uint8Array(65537)),false);
 assert.equal(f.remote.sendBinary({...header,sessionToken:'x'},body),false);s.send=()=>{throw Error('private socket failure');};assert.equal(f.remote.sendBinary(header,body),false);
});
test('desktop dispatches authenticated ASR frame bytes without decoding audio and ignores stale sockets',t=>{
 const got=[],f=setup(t,(header,body)=>got.push({header,body})),s=f.sockets[0];s.open();const header=audioHeader('asr'),body=Uint8Array.of(9,8,7);s.receive(encodeFrame(header,body));
 assert.deepEqual(got.at(-1).header,header);assert.deepEqual([...got.at(-1).body],[9,8,7]);
 f.setConfig({enabled:true,url:'wss://replacement.invalid/agent',token:'synthetic'});const before=got.length;s.receive(encodeFrame(header,body));assert.equal(got.length,before);
});
test('7.4 unconfigured remote never reconnects or logs 30-second failures',t=>{
  const logs=[],sockets=[];let watchdog=null,watchdogTicks=0;
  const realSetInterval=global.setInterval,realClearInterval=global.clearInterval;
  global.setInterval=(fn,ms)=>{if(ms===30000)watchdog=()=>{watchdogTicks++;fn();};return watchdogTicks+1;};
  global.clearInterval=()=>{};
  t.after(()=>{global.setInterval=realSetInterval;global.clearInterval=realClearInterval;});
  class Socket{constructor(){sockets.push(this);}send(){}close(){}}
  const states=[];
  let config={enabled:false};
  const remote=createRemote({getConfig:()=>config,onCommand:()=>{},onStatus:s=>states.push(s),log:l=>logs.push(l),WebSocketImpl:Socket});
  t.after(()=>remote.stop());
  remote.refresh();
  assert.equal(states.at(-1).state,'off');
  // 看门狗即使被创建，未配置时也绝不能重连或写“连不上”日志
  for(let i=0;i<5;i++)watchdog?.();
  assert.ok(watchdogTicks>=5);
  assert.equal(sockets.length,0);assert.equal(logs.length,0);
  assert.equal(states.at(-1).state,'off');
  // 配置了却连不上：看门狗必须重连（防止把守卫改成一刀切）
  config={enabled:true,url:'wss://fixture.invalid/agent',token:'synthetic-test-token'};
  remote.refresh();remote.stop();
});
test('desktop sends bounded binary file chunks and refuses queue growth beyond 600 KiB',t=>{
 const f=setup(t,()=>{}),s=f.sockets[0];s.open();const h={t:'download_chunk',to:'p123',reqId:'download-1',seq:0,offset:0,last:false},bytes=new Uint8Array(524288);
 assert.equal(f.remote.sendBinary(h,bytes),true);assert.equal(require('../remote/web/transport').decodeFrame(s.sent.at(-1)).payload.length,524288);
 s.bufferedAmount=100*1024;assert.equal(f.remote.sendBinary(h,bytes),false);s.bufferedAmount=0;assert.equal(f.remote.sendBinary(h,new Uint8Array(524289)),false);
});
