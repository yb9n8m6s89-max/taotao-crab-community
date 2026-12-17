'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {createXfyunAudio}=require('../src/voice/providers/xfyun');
const config={vendor:'xfyun',auth:{mode:'xfyun-key',appId:'fixture-app',apiKey:'fixture-key',apiSecret:'fixture-secret'}};
class Socket extends EventEmitter{
  static latest;
  constructor(url,options){super();this.url=url;this.options=options;this.sent=[];Socket.latest=this;queueMicrotask(()=>this.emit('open'));}
  send(data,done){this.sent.push(JSON.parse(data));done();if(this.sent.at(-1).data.status===2)queueMicrotask(()=>this.emit('message',Buffer.from(JSON.stringify({code:0,data:{status:2,result:{ws:[{cw:[{w:'你好'}]}]}}}))));}
  terminate(){this.terminated=true;}
}
test('8.4 Xunfei uses fixed official WSS signed URL, 16k PCM frames and returns final result',async()=>{
  const provider=createXfyunAudio({WebSocketImpl:Socket,now:()=>1551113065000,frameIntervalMs:1});const job=await provider.openRecognition({config});const ws=Socket.latest;
  const u=new URL(ws.url);assert.equal(u.protocol,'wss:');assert.equal(u.host,'iat-api.xfyun.cn');assert.equal(u.pathname,'/v2/iat');assert.equal(ws.options.followRedirects,false);
  const auth=Buffer.from(u.searchParams.get('authorization'),'base64').toString();assert.match(auth,/api_key="fixture-key"/);assert.match(auth,/signature="[A-Za-z0-9+/=]+"/);
  await job.pushAudio(new Uint8Array(2560));assert.equal(ws.sent.length,2);assert.equal(ws.sent[0].data.status,0);assert.equal(ws.sent[1].data.status,1);assert.equal(ws.sent[0].common.app_id,'fixture-app');assert.equal(Buffer.from(ws.sent[0].data.audio,'base64').length,1280);assert.deepEqual(await job.finish(),{text:'你好'});assert.equal(ws.terminated,true);
});
test('8.4 Xunfei never reports provider error details or opens an arbitrary host',async()=>{
  class ErrorSocket extends Socket{send(data,cb){cb();queueMicrotask(()=>this.emit('message',Buffer.from(JSON.stringify({code:403,message:'fixture-secret'}))));}}
  const p=createXfyunAudio({WebSocketImpl:ErrorSocket,frameIntervalMs:1});const job=await p.openRecognition({config});await job.pushAudio(new Uint8Array(1280));await assert.rejects(job.finish(),e=>e.code==='VOICE_PROVIDER_ERROR'&&!e.message.includes('fixture-secret'));
});
test('8.4 Xunfei abort cancels pacing and never transmits later audio',async()=>{
  const p=createXfyunAudio({WebSocketImpl:Socket,frameIntervalMs:100});const controller=new AbortController(),job=await p.openRecognition({config,signal:controller.signal});
  const pending=job.pushAudio(new Uint8Array(2560));await new Promise(r=>setTimeout(r,15));controller.abort();await assert.rejects(pending,{code:'VOICE_PROVIDER_ERROR'});assert.equal(Socket.latest.sent.length,1);
});
test('8.4 Xunfei bounds stalled WebSocket writes and cancellation',async()=>{
  class StalledSocket extends Socket{send(){}}
  const p=createXfyunAudio({WebSocketImpl:StalledSocket,connectTimeoutMs:20,frameIntervalMs:1});
  const job=await p.openRecognition({config});await assert.rejects(job.pushAudio(new Uint8Array(1280)),{code:'VOICE_PROVIDER_ERROR'});assert.equal(Socket.latest.terminated,true);
  const abort=new AbortController(),second=await p.openRecognition({config,signal:abort.signal});const pending=second.pushAudio(new Uint8Array(1280));setTimeout(()=>abort.abort(),5);await assert.rejects(pending,{code:'VOICE_PROVIDER_ERROR'});
});
test('8.4 Xunfei combines callback fragments into paced frames without losing audio',async()=>{
  const p=createXfyunAudio({WebSocketImpl:Socket,frameIntervalMs:1});const job=await p.openRecognition({config});const ws=Socket.latest;
  for(let n=0;n<10;n++)await job.pushAudio(new Uint8Array(2730).fill(n));await job.finish();
  const frames=ws.sent.filter(v=>v.data.audio);assert.equal(frames.length,Math.ceil(27300/1280));
  const bytes=Buffer.concat(frames.map(v=>Buffer.from(v.data.audio,'base64')));assert.equal(bytes.length,27300);for(let n=0;n<10;n++)assert.equal(bytes[n*2730],n);
});
