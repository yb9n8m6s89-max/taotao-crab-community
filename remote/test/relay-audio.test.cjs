'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{EventEmitter}=require('node:events');
const {fixture,sleep,WebSocket}=require('./relay-fixture.cjs'),codec=require('../web/transport');
const uuid=()=>crypto.randomUUID(),clientId='6'.repeat(32);
const header=(kind='asr',extra={})=>({t:'voice_audio',version:1,kind,reqId:uuid(),voiceId:uuid(),agentEpoch:'fixture-epoch',requestId:uuid(),seq:0,
 ...(kind==='asr'?{sessionToken:'a'.repeat(64),rawBytes:3200,compression:'gzip',codec:'pcm_s16le',sampleRate:16000,channels:1,last:false}:{to:'p0123456789',rawBytes:3,mime:'audio/mpeg',compression:'none'}),...extra});
async function ready(phone,id=clientId){phone.send({t:'client_hello',protocol:2,clientId:id});await phone.next(m=>m.t==='client_ready');}
function inventory(dir){return fs.readdirSync(dir).sort().map(name=>({name,hash:crypto.createHash('sha256').update(fs.readFileSync(path.join(dir,name))).digest('hex')}));}
async function setup(t,{probe=false}={}){const f=await fixture(t,{probe}),agent=await f.connect('agent'),phone=await f.connect('phone',{v2:true});agent.send({t:'hello',name:'fixture',capabilities:{binaryVoice:1}});await phone.next(m=>m.t==='hello');await ready(phone);return {f,agent,phone,initialFiles:inventory(f.dir)};}
async function identity(agent,phone){const reqId=uuid();phone.send({t:'open',reqId});return agent.next(m=>m.reqId===reqId);}
async function barrier(agent,phone,to){const reqId=uuid();agent.send({t:'audio_fixture_barrier',to,reqId});await phone.next(m=>m.reqId===reqId);}
async function rejected(phone){for(let i=0;i<100&&phone.ws.readyState<WebSocket.CLOSING;i++)await sleep(5);assert.ok(phone.ws.readyState>=WebSocket.CLOSING,'invalid audio must close its sender');}
async function until(predicate){for(let i=0;i<200;i++){if(predicate())return;await sleep(10);}assert.ok(predicate(),'bounded relay condition must become observable');}
test('desktop voice requests and compressed MP3 traverse local relay without content files or replay',async t=>{
 const {f,agent,phone,initialFiles}=await setup(t),route=await identity(agent,phone),requestId=uuid(),voiceId=uuid();
 const control={t:'voice',action:'audio-tts-start',reqId:uuid(),voiceId,sessionToken:'a'.repeat(64),agentEpoch:'fixture-epoch',input:{requestId,engine:'desktop',text:'合成测试',rate:1,volume:.5}};
 phone.send(control);const forwarded=await agent.next(m=>m.reqId===control.reqId);assert.deepEqual(forwarded.input,control.input);assert.equal(forwarded.from,route.from);
 for(let seq=0;seq<2;seq++){
   const reqId=uuid();phone.send({...control,action:'audio-tts-read',reqId,input:{requestId,seq}});await agent.next(m=>m.reqId===reqId);
   const bytes=Buffer.alloc(seq?7:65536,seq+1),h=header('tts',{reqId,voiceId,requestId,seq,to:route.from,rawBytes:bytes.length});
   agent.ws.send(codec.encodeFrame(h,bytes));const packet=codec.decodeFrame((await phone.next(m=>m.binary)).data);assert.deepEqual(Buffer.from(packet.payload),bytes);
 }
 const fresh=await f.connect('phone',{v2:true});await ready(fresh,'3'.repeat(32));await sleep(20);assert.equal(fresh.messages.some(m=>m.binary),false);assert.deepEqual(inventory(f.dir),initialFiles);
});
test('relay advertises audio and forwards ASR fragments with trusted routing and opaque bytes',async t=>{
 const {f,agent,phone,initialFiles}=await setup(t);assert.ok((await phone.next(m=>m.t==='relay')).capabilities.includes('binary-voice'));
 const input=header('asr',{from:'forged',source:'b'.repeat(64)}),bytes=Uint8Array.of(0,255,7),frame=codec.encodeFrame(input,bytes);
 phone.ws.send(frame.subarray(0,17),{fin:false});phone.ws.send(frame.subarray(17),{fin:true});
 const out=codec.decodeFrame((await agent.next(m=>m.binary)).data);assert.deepEqual([...out.payload],[0,255,7]);assert.notEqual(out.header.from,'forged');
 assert.equal(out.header.source,crypto.createHmac('sha256',f.sha(f.token)).update(JSON.stringify([f.sha(f.cookies[0]),clientId])).digest('hex'));
 assert.equal(out.header.sessionToken,input.sessionToken);assert.equal(out.header.requestId,input.requestId);assert.deepEqual(inventory(f.dir),initialFiles);
});
test('TTS MP3/WAV and recognition text target only the bound phone and never enter cache',async t=>{
 const {f,agent,phone,initialFiles}=await setup(t),second=await f.connect('phone',{v2:true});await ready(second,'7'.repeat(32));const route=await identity(agent,phone);
 for(const extra of [{},{mime:'audio/wav',compression:'gzip',rawBytes:32768}]){const h=header('tts',{to:route.from,...extra});agent.ws.send(codec.encodeFrame(h,Uint8Array.of(1,2,3)));const out=codec.decodeFrame((await phone.next(m=>m.binary)).data);assert.deepEqual(out.header,h);assert.deepEqual([...out.payload],[1,2,3]);}
 const text={t:'voice_audio_text',to:route.from,voiceId:uuid(),agentEpoch:'fixture-epoch',requestId:uuid(),text:'合成转写',final:false};agent.send(text);assert.deepEqual(await phone.next(m=>m.t==='voice_audio_text'),text);
 for(const invalid of [{...text,to:undefined},{...text,to:[]},{...text,source:'private'},{...text,text:'中'.repeat(16001)},{...text,final:'yes'}])agent.send(invalid);
 await barrier(agent,phone,route.from);assert.ok(!phone.messages.some(m=>m.t==='voice_audio_text'));assert.ok(!second.messages.some(m=>m.binary||m.t==='voice_audio_text'));
 const fresh=await f.connect('phone',{v2:true});await ready(fresh,'8'.repeat(32));await sleep(20);assert.ok(!fresh.messages.some(m=>m.binary||m.t==='voice_audio_text'));assert.deepEqual(inventory(f.dir),initialFiles);
});
test('audio refuses legacy/unhandshaken phones and desktops without an audio hello',async t=>{
 const {f,agent}=await setup(t);
 for(const v2 of [false,true]){const p=await f.connect('phone',{v2});p.ws.send(codec.encodeFrame(header(),Uint8Array.of(1)));await rejected(p);}
 const old=await f.connect('agent'),p=await f.connect('phone',{v2:true});await ready(p);p.ws.send(codec.encodeFrame(header(),Uint8Array.of(1)));await rejected(p);assert.ok(!old.messages.some(m=>m.binary));
 assert.ok(!agent.messages.some(m=>m.binary));
});
test('replaced desktop cannot send audio/text to a phone until a fresh generation binding',async t=>{
 const {f,agent,phone}=await setup(t),route=await identity(agent,phone),next=await f.connect('agent');next.send({t:'hello',name:'replacement',capabilities:{binaryVoice:1}});await phone.next(m=>m.t==='hello'&&m.name==='replacement');
 const h=header('tts',{to:route.from}),body=Uint8Array.of(1,2,3),text={t:'voice_audio_text',to:route.from,voiceId:h.voiceId,agentEpoch:h.agentEpoch,requestId:h.requestId,text:'late',final:false};
 next.ws.send(codec.encodeFrame(h,body));next.send(text);await barrier(next,phone,route.from);assert.ok(!phone.messages.some(m=>m.binary||m.t==='voice_audio_text'));
 await ready(phone);next.ws.send(codec.encodeFrame(h,body));assert.deepEqual(codec.decodeFrame((await phone.next(m=>m.binary)).data).header,h);
});
test('phones cannot forge recognition text or downlink audio and stale ASR cannot borrow a new desktop',async t=>{
 const {f,agent,phone}=await setup(t);phone.send({t:'voice_audio_text',to:'p123',text:'forged'});await rejected(phone);assert.ok(!agent.messages.some(m=>m.t==='voice_audio_text'));
 const p=await f.connect('phone',{v2:true});await ready(p);p.ws.send(codec.encodeFrame(header('tts'),Uint8Array.of(1,2,3)));await rejected(p);
 const stale=await f.connect('phone',{v2:true});await ready(stale);const next=await f.connect('agent');next.send({t:'hello',name:'replacement',capabilities:{binaryVoice:1}});await stale.next(m=>m.t==='hello'&&m.name==='replacement');stale.ws.send(codec.encodeFrame(header(),Uint8Array.of(1)));await rejected(stale);assert.ok(!next.messages.some(m=>m.binary));
});
test('audio send reservations enforce 256 KiB and remain in the shared global budget',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../server/server.js'),'utf8'),start=source.indexOf('function sendWs('),end=source.indexOf('\nfunction broadcastToPhones(',start);assert.ok(start>=0&&end>start);
 const context={WebSocket:{OPEN:1,CLOSED:3},SEND_BUDGET:22*1024*1024,SLOW_CLIENT_BYTES:20*1024*1024,txBytes:0,txMessages:0,txMessagePeak:0,txPeak:0,txRejected:0,log(){},setTimeout:()=>({unref(){}})};
 vm.runInNewContext(source.slice(start,end),context);const socket=new EventEmitter();Object.assign(socket,{readyState:1,bufferedAmount:0,callbacks:[],send(_data,_opts,callback){this.callbacks.push(callback);},terminate(){this.readyState=3;this.emit('close');}});
 const body=new Uint8Array(65536),parts=[codec.encodePrefix(header('tts',{rawBytes:65536})),body];
 for(let i=0;i<3;i++)assert.equal(context.sendWs(socket,parts,true,256*1024),true);
 const held=context.txBytes;assert.ok(held>3*65536&&held<256*1024);assert.equal(context.sendWs(socket,parts,true,256*1024),false);assert.equal(context.txBytes,held);assert.equal(context.txRejected,1);
 socket.callbacks[0]();assert.equal(context.txBytes,held);socket.callbacks[1]();assert.ok(context.txBytes<held);socket.terminate();assert.equal(context.txBytes,0);assert.equal(context.txMessages,0);
 for(const callback of socket.callbacks)callback();assert.equal(context.txBytes,0);
 const next=new EventEmitter();Object.assign(next,{readyState:1,bufferedAmount:0,send(){throw Error('must reject before enqueue');}});context.txBytes=context.SEND_BUDGET-1;assert.equal(context.sendWs(next,parts,true,256*1024),false);assert.equal(context.txBytes,context.SEND_BUDGET-1);
});
test('a slow audio phone is closed without growing budgets or interrupting a concurrent upload',async t=>{
 const {f,agent,phone}=await setup(t,{probe:true}),route=await identity(agent,phone),upload=await f.connect('phone',{v2:true});await ready(upload,'9'.repeat(32));
 phone.ws._socket.pause();const frame=codec.encodeFrame(header('tts',{to:route.from,rawBytes:65536}),new Uint8Array(65536));
 for(let i=0;i<128;i++)agent.ws.send(frame);
 await until(()=>f.metrics.some(m=>m.budget?.txRejected>0));assert.equal(agent.ws.readyState,WebSocket.OPEN);
 await until(()=>f.metrics.at(-1)?.budget?.txBytes===0);assert.ok(f.metrics.every(m=>m.budget.txPeak<=256*1024));
 const bytes=Buffer.alloc(524288,7);upload.ws.send(codec.encodeFrame({t:'upload',id:'concurrent-file',reqId:'coexist'},bytes));
 const received=codec.decodeFrame((await agent.next(m=>m.binary)).data);assert.equal(received.header.t,'upload');assert.deepEqual(Buffer.from(received.payload),bytes);
 phone.ws.terminate();await until(()=>f.metrics.at(-1)?.budget?.rxBytes===0&&f.metrics.at(-1)?.budget?.txBytes===0);
 assert.ok(f.metrics.every(m=>m.budget.rxBytes>=0&&m.budget.rxBytes<=24*1024*1024&&m.budget.txBytes>=0&&m.budget.txBytes<=22*1024*1024));
});
