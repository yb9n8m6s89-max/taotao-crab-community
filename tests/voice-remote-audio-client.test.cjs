'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
function fixture({audio=true,localTts=false,desktopTts=false}={}){
  let serial=0,time=0,timerId=0,context={agentEpoch:'epoch-a',authContext:'a'.repeat(64)};
  const sent=[],binary=[],timers=new Map(),stops=[],texts=[],w={TextEncoder,Uint8Array,ArrayBuffer,setTimeout:(fn,ms)=>{const i=++timerId;timers.set(i,{fn,at:time+ms});return i;},clearTimeout:i=>timers.delete(i)};
  vm.createContext(w);vm.runInContext(fs.readFileSync(path.join(__dirname,'../remote/web/voice-client.js'),'utf8'),w);
  const client=w.createRemoteVoiceClient({getContext:()=>context,canSend:()=>true,canSendAudio:()=>audio,canLocalTts:()=>localTts,canDesktopTts:()=>desktopTts,send:p=>(sent.push(p),true),sendBinary:(header,payload)=>(binary.push({header,payload}),true),uuid:()=>id(++serial),randomToken:()=> 'c'.repeat(64)});
  const ack=(p,result,extra={})=>client.receive({t:'voice_ack',reqId:p.reqId,voiceId:p.voiceId,agentEpoch:p.agentEpoch,ok:true,result,...extra});
  const start=client.start({cwd:'/fixture'});ack(sent[0],{});
  return {client,sent,binary,timers,stops,texts,start,ack,context:value=>context=value,setAudio:value=>audio=value,setLocal:value=>localTts=value,setDesktop:value=>desktopTts=value,
    read(seq=0){const promise=client.request('audio-tts-read',{requestId:id(500),seq});return {promise,packet:sent.at(-1)};},
    frame(p,{seq=p.input.seq,requestId=p.input.requestId,mime='audio/mpeg',compression='none',rawBytes=3,payload=new Uint8Array([1,2,3]),...extra}={}){return {header:{t:'voice_audio',version:1,kind:'tts',to:'phone-fixture',reqId:p.reqId,voiceId:p.voiceId,agentEpoch:p.agentEpoch,requestId,seq,mime,compression,rawBytes,...extra},payload};},
    metadata(p,extra={}){return {requestId:p.input.requestId,seq:p.input.seq,done:false,binary:true,mime:'audio/mpeg',compression:'none',rawBytes:3,...extra};},
    advance(ms){time+=ms;for(const [i,timer]of [...timers])if(timer.at<=time){timers.delete(i);timer.fn();}}
  };
}
test('audio actions require explicit binary capability and preserve strict fields',async()=>{
  const old=fixture({audio:false});await old.start;await assert.rejects(old.client.request('audio-services'),{code:'VOICE_REMOTE_NOT_READY'});assert.equal(old.sent.length,1);
  const h=fixture();await h.start;
  for(const [action,input]of [['audio-services',{}],['audio-voices',{serviceId:'svc',offset:20}],['audio-asr-start',{requestId:id(500),serviceId:'svc'}],['audio-asr-finish',{requestId:id(500),lastSeq:0}],['audio-tts-start',{requestId:id(500),serviceId:'svc',text:'你好',voice:'voice',rate:1,volume:.4}],['audio-cancel',{requestId:id(500)}]]){const pending=h.client.request(action,input);assert.equal(h.sent.at(-1).action,action);h.ack(h.sent.at(-1),{requestId:id(500)});await pending;}
  await assert.rejects(h.client.request('audio-tts-start',{requestId:id(500),serviceId:'svc',text:'x',rate:3,volume:1}),{code:'VOICE_REMOTE_ARGUMENT'});
  await assert.rejects(h.client.request('audio-asr-start',{requestId:id(500),serviceId:'svc',auth:{apiKey:'invalid'}}),{code:'VOICE_REMOTE_ARGUMENT'});
});
test('ASR chunks carry private identity only in the outgoing header and clear owned binary after ACK',async()=>{
  const h=fixture();await h.start;const wire=new Uint8Array([31,139,8,1]);const pending=h.client.audioChunk({requestId:id(500),seq:0,rawBytes:6400,last:false},wire),frame=h.binary[0];
  assert.equal(frame.header.t,'voice_audio');assert.equal(frame.header.kind,'asr');assert.equal(frame.header.codec,'pcm_s16le');assert.equal(frame.header.sampleRate,16000);assert.equal(frame.header.channels,1);assert.equal(frame.header.sessionToken,'c'.repeat(64));assert.notEqual(frame.payload,wire);
  assert.equal(h.client.identity().sessionToken,undefined);h.ack(frame.header,{requestId:id(500),seq:0,accepted:true});assert.equal((await pending).accepted,true);assert.ok(frame.payload.every(v=>v===0));assert.deepEqual([...wire],[31,139,8,1]);
  for(const input of [{requestId:id(500),seq:1,rawBytes:2,last:false},{requestId:id(500),seq:1,rawBytes:32770,last:true},{requestId:id(500),seq:3000,rawBytes:2,last:true},{requestId:id(500),seq:1,rawBytes:2,last:true,sessionToken:'injected'}])await assert.rejects(h.client.audioChunk(input,wire),{code:'VOICE_REMOTE_ARGUMENT'});
});
test('TTS frame and metadata must both arrive and match in either order',async()=>{
  for(const order of ['frame-first','ack-first']){
    const h=fixture();await h.start;const {promise,packet}=h.read();let completed=false;promise.then(()=>completed=true);const frame=h.frame(packet),metadata=h.metadata(packet);
    if(order==='frame-first')assert.equal(h.client.receiveBinary(frame),true);else assert.equal(h.ack(packet,metadata),true);
    await Promise.resolve();assert.equal(completed,false);
    if(order==='frame-first')h.ack(packet,metadata);else h.client.receiveBinary(frame);
    const result=await promise;assert.deepEqual([...result.wireBytes],[1,2,3]);assert.notEqual(result.wireBytes,frame.payload);assert.equal(h.timers.size,0);
  }
});
test('wrong identities, unexpected frames, token/source injection and mismatched metadata never become playback bytes',async()=>{
  const h=fixture();await h.start;const {promise,packet}=h.read();
  for(const extra of [{voiceId:id(800)},{agentEpoch:'epoch-other'},{requestId:id(999)},{seq:1},{sessionToken:'private'},{source:'injected'}])assert.equal(h.client.receiveBinary(h.frame(packet,extra)),false);
  assert.equal(h.client.receiveBinary(h.frame(packet,{payload:new Uint8Array(4)})),false);
  assert.equal(h.client.receiveBinary(h.frame(packet)),true);const rejected=assert.rejects(promise,{code:'VOICE_REMOTE_ARGUMENT'});h.ack(packet,h.metadata(packet,{rawBytes:4}));await rejected;assert.equal(h.client.receiveBinary(h.frame(packet)),false);
});
test('done-only TTS ACK resolves immediately while missing frame or ACK times out once after fifteen seconds',async()=>{
  const h=fixture();await h.start;const done=h.read();h.ack(done.packet,{requestId:id(500),seq:0,done:true,engine:'qwen'});assert.equal((await done.promise).done,true);
  for(const side of ['frame','ack']){const read=h.read(1),rejected=assert.rejects(read.promise,{code:'VOICE_REMOTE_TIMEOUT'});if(side==='frame')h.client.receiveBinary(h.frame(read.packet));else h.ack(read.packet,h.metadata(read.packet));h.advance(15001);await rejected;assert.equal(h.timers.size,0);}
  assert.equal(h.sent.length,4);
});
test('sixteen maximum packets bound binary retention to one MiB and ending clears pending audio',async()=>{
  const h=fixture();await h.start;const reads=[];
  for(let seq=0;seq<16;seq++){const read=h.read(seq);read.rejected=assert.rejects(read.promise);reads.push(read);assert.equal(h.client.receiveBinary(h.frame(read.packet,{rawBytes:65536,payload:new Uint8Array(65536)})),true);}
  await assert.rejects(h.client.request('audio-tts-read',{requestId:id(500),seq:16}),{code:'VOICE_REMOTE_BUSY'});
  const ending=h.client.end();h.ack(h.sent.at(-1),{ended:true});await ending;await Promise.all(reads.map(r=>r.rejected));assert.equal(h.timers.size,0);
  for(const read of reads)assert.equal(h.ack(read.packet,h.metadata(read.packet,{rawBytes:65536})),false);
});
test('audio text subscription only receives bounded matching voice events and invalidation immediately notifies once',async()=>{
  const h=fixture();await h.start;const identity=h.client.identity(),unsub=h.client.onAudioText(value=>h.texts.push(value)),stop=h.client.onInvalidated(reason=>h.stops.push(reason));
  const event={t:'voice_audio_text',to:'phone-fixture',...identity,requestId:id(500),text:'你好',final:false};assert.equal(h.client.receive(event),true);assert.equal(h.texts[0].text,'你好');
  for(const patch of [{agentEpoch:'other'},{voiceId:id(999)},{text:'x'.repeat(16001)},{sessionToken:'injected'}])assert.equal(h.client.receive({...event,...patch}),false);
  unsub();h.client.receive(event);assert.equal(h.texts.length,1);h.context({agentEpoch:'epoch-a',authContext:'b'.repeat(64)});h.client.changed();assert.equal(h.stops.length,1);assert.equal(h.client.receive(event),false);stop();
});
test('five minute streams may use more than the old 1024 control IDs without weakening replay checks',async()=>{
  const h=fixture();await h.start;for(let seq=0;seq<1100;seq++){const read=h.read(seq);h.ack(read.packet,{requestId:id(500),seq,done:true});await read.promise;}assert.equal(h.sent.length,1101);
});
test('losing only binary capability clears audio pairs and notifies cancellation while keeping the text identity',async()=>{
  const h=fixture();await h.start;const before=h.client.identity();h.client.onInvalidated(reason=>h.stops.push(reason));
  const read=h.read(),rejected=assert.rejects(read.promise);h.client.receiveBinary(h.frame(read.packet));h.setAudio(false);h.client.changed();
  assert.equal(h.stops.length,1);await rejected;assert.deepEqual(h.client.identity(),before);assert.equal(h.timers.size,0);
  const text=h.client.request('state');h.ack(h.sent.at(-1),{phase:'idle'});assert.equal((await text).phase,'idle');h.setAudio(true);h.client.changed();assert.equal(h.stops.length,1);
});
test('binary headers are bounded scalar metadata and duplicate matching frames terminate the pending read',async()=>{
  const h=fixture();await h.start;const read=h.read();
  for(const patch of [{to:{}},{to:'x'.repeat(3000)}])assert.equal(h.client.receiveBinary(h.frame(read.packet,patch)),false);
  assert.equal(h.client.receiveBinary(h.frame(read.packet)),true);const rejected=assert.rejects(read.promise,{code:'VOICE_REMOTE_ARGUMENT'});assert.equal(h.client.receiveBinary(h.frame(read.packet)),false);await rejected;assert.equal(h.timers.size,0);
});
test('direct Mac speech needs its capability but no online credentials and refuses online fields',async()=>{
  const h=fixture({localTts:true});await h.start;const input={requestId:id(500),engine:'mac',text:'电脑本机声音',rate:1,volume:1};const pending=h.client.request('audio-tts-start',input);assert.equal(h.sent.at(-1).input.engine,'mac');assert.equal(Object.hasOwn(h.sent.at(-1).input,'serviceId'),false);h.ack(h.sent.at(-1),{requestId:id(500),mime:'audio/wav'});assert.equal((await pending).mime,'audio/wav');
  for(const patch of [{voice:'online-voice'},{serviceId:'svc'},{engine:'online'},{fastResponse:'true'}])await assert.rejects(h.client.request('audio-tts-start',{...input,...patch}),{code:'VOICE_REMOTE_ARGUMENT'});
  const old=fixture();await old.start;await assert.rejects(old.client.request('audio-tts-start',input),{code:'VOICE_REMOTE_NOT_READY'});await assert.rejects(old.client.request('audio-tts-start',{requestId:id(501),serviceId:'svc',text:'旧电脑',rate:1,volume:1,fastResponse:true}),{code:'VOICE_REMOTE_NOT_READY'});assert.equal(old.sent.length,1);
});
test('local TTS capability loss invalidates pending audio while keeping text identity',async()=>{
  const h=fixture({localTts:true});await h.start;const identity=h.client.identity();h.client.onInvalidated(value=>h.stops.push(value));const read=h.read(),rejected=assert.rejects(read.promise);h.setLocal(false);h.client.changed();assert.equal(h.stops.length,1);await rejected;assert.deepEqual(h.client.identity(),identity);
});

test('desktop voice capability gates requests and revocation cancels a pending audio read',async()=>{
  for(const enabled of [false,true]){const h=fixture({desktopTts:enabled});await h.start;const input={requestId:id(500),engine:'desktop',text:'电脑当前声音',rate:1,volume:1};
    if(!enabled){await assert.rejects(h.client.request('audio-tts-start',input),{code:'VOICE_REMOTE_NOT_READY'});assert.equal(h.sent.length,1);}
    else{const started=h.client.request('audio-tts-start',input);h.ack(h.sent.at(-1),{requestId:id(500),mime:'audio/mpeg'});await started;h.client.changed();const read=h.read(),rejected=assert.rejects(read.promise);h.setDesktop(false);h.client.changed();await rejected;}
    h.client.dispose();
  }
});
