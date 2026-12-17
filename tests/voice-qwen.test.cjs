'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{EventEmitter}=require('node:events');
const file=path.join(__dirname,'../src/voice/providers/qwen.js');
const moduleValue=fs.existsSync(file)?require(file):{};
const config={vendor:'qwen',region:'cn-beijing',workspaceId:'fixture-workspace',auth:{mode:'api-key',apiKey:'fixture-credential'},asrModel:'qwen-audio-3.1-asr-flash-streaming',ttsModel:'qwen-audio-3.1-tts-flash'};
const voice={id:'longanhuan_v3.1',kind:'system'};
const tick=()=>new Promise(r=>setImmediate(r));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}};
const code=value=>error=>error.code===value&&!/fixture-credential|https:|wss:|private\/path/.test(error.message);
function harness(options={}){
  const sockets=[];
  class Socket extends EventEmitter{
    constructor(url,opts){super();this.url=url;this.options=opts;this.readyState=0;this.bufferedAmount=0;this.sent=[];sockets.push(this);queueMicrotask(()=>{if(this.readyState===3)return;this.readyState=1;this.emit('open')});}
    send(data,callback){this.sent.push(Buffer.isBuffer(data)?Buffer.from(data):JSON.parse(data));if(typeof data==='string'){const msg=JSON.parse(data);if(msg.header.action==='run-task'){this.taskId=msg.header.task_id;if(options.autoReady!==false)queueMicrotask(()=>this.event('task-started'));}}if(options.sendCallback)options.sendCallback(callback,data);else queueMicrotask(()=>callback?.());}
    event(event,payload={}){this.emit('message',Buffer.from(JSON.stringify({header:{event,task_id:this.taskId},payload})),false);}
    binary(bytes){this.emit('message',Buffer.from(bytes),true);}
    close(){if(this.readyState===3)return;this.readyState=3;this.emit('close',1000);}
    terminate(){this.close();}
  }
  assert.equal(typeof moduleValue.createQwenAudio,'function','provider factory must exist');
  const api=moduleValue.createQwenAudio({WebSocketImpl:Socket,fetchImpl:options.fetchImpl||(async()=>{throw Error('Unexpected HTTP')}),connectTimeoutMs:100,idleTimeoutMs:300,maxDurationMs:2000,...options});
  return {api,sockets,get socket(){return sockets.at(-1)}};
}
function sentence(id,text,end=false){return {output:{sentence:{sentence_id:id,text,sentence_end:end,heartbeat:false}}};}
function wav(seconds=1,rate=16000){const b=Buffer.alloc(44+seconds*rate*2);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*2,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);return b;}
const response=value=>new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}});

test('ASR sends only to the selected fixed workspace and waits for task readiness',async()=>{
  const h=harness({autoReady:false}),opening=h.api.openRecognition({config,onText:()=>{}});await tick();const s=h.socket;
  assert.equal(s.url,'wss://fixture-workspace.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference');assert.equal(s.options.headers.Authorization,'Bearer fixture-credential');
  assert.equal(s.options.perMessageDeflate,false);assert.equal(s.sent.length,1);const run=s.sent[0];assert.equal(run.payload.task,'asr');assert.equal(run.payload.model,config.asrModel);assert.deepEqual(run.payload.parameters,{format:'pcm',sample_rate:16000});
  let ready=false;opening.then(()=>ready=true);await tick();assert.equal(ready,false);s.event('task-started');const session=await opening;
  await session.pushAudio(new Uint8Array([1,2]));assert.deepEqual([...s.sent.at(-1)],[1,2]);session.cancel();assert.equal(s.readyState,3);
});
test('ASR replaces partials by sentence id, ignores heartbeat and finishes only on the real terminal event',async()=>{
  const texts=[],h=harness(),session=await h.api.openRecognition({config,onText:x=>texts.push(x)});
  h.socket.event('result-generated',sentence(1,'你'));h.socket.event('result-generated',sentence(1,'你好',true));h.socket.event('result-generated',sentence(2,'世界'));
  h.socket.event('result-generated',{output:{sentence:{heartbeat:true,sentence_id:0,text:'ignored'}}});await tick();assert.equal(texts.at(-1).text,'你好世界');assert.equal(texts.at(-1).final,false);
  const finishing=session.finish();let done=false;finishing.then(()=>done=true);await tick();assert.equal(done,false);assert.equal(h.socket.sent.at(-1).header.action,'finish-task');
  h.socket.event('result-generated',sentence(2,'世界！',true));h.socket.event('task-finished',{usage:{input_tokens:9,output_tokens:2,total_tokens:11}});
  assert.deepEqual(await finishing,{text:'你好世界！',usage:{input_tokens:9,output_tokens:2,total_tokens:11}});assert.deepEqual(texts.at(-1),{text:'你好世界！',final:true});assert.equal(h.socket.listenerCount('message'),0);
});
test('ASR bounded pending writes preserve ownership and reject malformed PCM before sending',async()=>{
  const callbacks=[],h=harness({sendCallback:(cb,data)=>typeof data==='string'?queueMicrotask(()=>cb?.()):callbacks.push(cb)}),session=await h.api.openRecognition({config});
  const b=new Uint8Array([5,6]);let sent=false;const writing=session.pushAudio(b).then(()=>sent=true);b.fill(0);await tick();assert.equal(sent,false);assert.deepEqual([...h.socket.sent.at(-1)],[5,6]);callbacks.shift()();await writing;
  await assert.rejects(session.pushAudio(new Uint8Array(3)),code('VOICE_INPUT_INVALID'));await assert.rejects(session.pushAudio(new Uint8Array(65538)),code('VOICE_LIMIT'));session.cancel();
});
test('ASR rejects excessive queued audio without retaining unbounded buffers',async()=>{
  const h=harness({sendCallback:(cb,data)=>typeof data==='string'?queueMicrotask(()=>cb?.()):undefined}),session=await h.api.openRecognition({config});
  const writes=[];for(let i=0;i<6;i++)writes.push(session.pushAudio(new Uint8Array(64000)).catch(e=>e.code));await tick();session.cancel();const results=await Promise.all(writes);assert.ok(results.includes('VOICE_LIMIT'));assert.ok(results.includes('VOICE_CANCELLED'));
});
for(const malformed of ['bad-json','bad-utf8','wrong-task','binary','oversize'])test('ASR safely rejects '+malformed+' and closes its socket',async()=>{
  const h=harness(),session=await h.api.openRecognition({config});const result=session.finish();
  if(malformed==='bad-json')h.socket.emit('message',Buffer.from('{'),false);
  if(malformed==='bad-utf8')h.socket.emit('message',Buffer.from([0xff]),false);
  if(malformed==='wrong-task')h.socket.emit('message',Buffer.from(JSON.stringify({header:{event:'task-finished',task_id:'other'}})),false);
  if(malformed==='binary')h.socket.binary([1,2]);
  if(malformed==='oversize')h.socket.emit('message',Buffer.alloc(128*1024+1),false);
  await assert.rejects(result,e=>['VOICE_PROTOCOL_ERROR','VOICE_LIMIT'].includes(e.code));assert.equal(h.socket.readyState,3);
});
test('cancel invalidates all ASR callbacks and rejects pending finish without leaking upstream errors',async()=>{
  const abort=new AbortController(),texts=[],h=harness(),session=await h.api.openRecognition({config,signal:abort.signal,onText:x=>texts.push(x)}),result=session.finish();
  abort.abort();h.socket.event('result-generated',sentence(1,'late'));await assert.rejects(result,code('VOICE_CANCELLED'));assert.deepEqual(texts,[]);
});
test('connection and task timeout use fixed errors and remove listeners',async()=>{
  const h=harness({autoReady:false,connectTimeoutMs:15});await assert.rejects(h.api.openRecognition({config}),code('VOICE_TIMEOUT'));assert.equal(h.socket.listenerCount('message'),0);
  const h2=harness({idleTimeoutMs:15}),session=await h2.api.openRecognition({config});await assert.rejects(session.finish(),code('VOICE_TIMEOUT'));
});
test('TTS sends MP3 parameters, preserves streamed order and waits for consumer backpressure',async()=>{
  const gate=deferred(),chunks=[],subs=[],h=harness();const result=h.api.synthesize({config,text:'你好。',voice,rate:1.2,volume:0.7,onAudio:async b=>{chunks.push([...b]);if(chunks.length===1)await gate.promise},onSubtitle:x=>subs.push(x)});await tick();
  const run=h.socket.sent[0];assert.equal(run.payload.parameters.format,'mp3');assert.equal(run.payload.parameters.rate,1.2);assert.equal(run.payload.parameters.volume,50);assert.equal(run.payload.parameters.voice,'longanhuan_v3.1');assert.equal(h.socket.sent[1].payload.input.text,'你好。');assert.equal(h.socket.sent[2].header.action,'finish-task');
  h.socket.event('result-generated',{output:{type:'sentence-begin',original_text:'你好。',sentence:{index:0}}});h.socket.binary([73,68]);h.socket.binary([51,4]);h.socket.event('task-finished',{usage:{characters:3}});await tick();assert.equal(chunks.length,1);
  let done=false;result.then(()=>done=true);await tick();assert.equal(done,false);gate.resolve();const output=await result;assert.deepEqual([...output.bytes],[73,68,51,4]);assert.equal(output.mime,'audio/mpeg');assert.equal(output.engine,'qwen');assert.deepEqual(output.usage,{characters:3});assert.equal(subs[0].text,'你好。');assert.equal(chunks.length,2);
});
test('TTS consumer failure closes transport and becomes a fixed safe error',async()=>{
  const h=harness(),result=h.api.synthesize({config,text:'你好',voice,onAudio:()=>{throw Error('fixture-credential private/path')}});await tick();h.socket.binary([73,68,51]);await assert.rejects(result,code('VOICE_PROTOCOL_ERROR'));assert.equal(h.socket.readyState,3);
});
test('TTS abort sends official cancel and never delivers queued late audio',async()=>{
  const h=harness(),abort=new AbortController(),gate=deferred(),chunks=[];
  const result=h.api.synthesize({config,text:'你好',voice,signal:abort.signal,onAudio:async b=>{chunks.push(b);await gate.promise}});await tick();h.socket.binary([1,2]);h.socket.binary([3,4]);await tick();abort.abort();
  await assert.rejects(result,code('VOICE_CANCELLED'));assert.ok(h.socket.sent.some(x=>x.payload?.input?.directive==='cancel'));gate.resolve();await tick();assert.equal(chunks.length,1);
});
test('TTS limits queued output and total bytes before delivering oversized audio',async()=>{
  const h=harness({maxOutputBytes:4}),result=h.api.synthesize({config,text:'你好',voice});await tick();h.socket.binary([1,2,3,4,5]);await assert.rejects(result,code('VOICE_LIMIT'));
});
test('TTS rejects upstream errors and early close without returning private content',async()=>{
  for(const type of ['error','close']){const h=harness(),result=h.api.synthesize({config,text:'你好',voice});await tick();if(type==='error')h.socket.event('task-failed',{error:'fixture-credential private/path'});else h.socket.close();await assert.rejects(result,e=>['VOICE_PROVIDER_ERROR','VOICE_NETWORK_ERROR'].includes(e.code)&&!e.message.includes('fixture-credential'));}
});
test('untrusted config, arbitrary voices and unsupported region-model clones fail before transport',async()=>{
  const h=harness();for(const patch of [{workspaceId:'x.evil.invalid/'},{region:'evil.invalid'},{asrModel:'invented'},{auth:{mode:'api-key',apiKey:'a\nb'}}])await assert.rejects(h.api.openRecognition({config:{...config,...patch}}),code('VOICE_CONFIG_INVALID'));
  await assert.rejects(h.api.synthesize({config,text:'x',voice:{id:'invented',kind:'system'}}),code('VOICE_INPUT_INVALID'));
  await assert.rejects(h.api.synthesize({config:{...config,region:'ap-southeast-1'},text:'x',voice:{id:'my-clone',kind:'clone',targetModel:config.ttsModel}}),code('VOICE_CONFIG_INVALID'));
  assert.equal(h.sockets.length,0);
});
test('system catalog is model-aware, private-copy metadata and includes only verified two-region voices',async()=>{
  const h=harness(),items=await h.api.listVoices({config:{...config,region:'ap-southeast-1'}});assert.ok(items.some(x=>x.id==='longanhuan_v3.1'&&x.kind==='system'&&x.engine==='qwen'));assert.ok(!JSON.stringify(items).includes('fixture-credential'));items[0].id='changed';assert.notEqual((await h.api.listVoices({config}))[0].id,'changed');assert.deepEqual(await h.api.listVoices({config:{...config,ttsModel:'qwen-audio-3.1-tts-plus'}}),[]);
});
test('clone creation, query, listing and deletion use customization POST and safe metadata only',async()=>{
  const calls=[],h=harness({fetchImpl:async(url,options)=>{const body=JSON.parse(options.body);calls.push({url,options,body});return response(body.input.action==='create_voice'?{output:{voice_id:'my-voice'},request_id:'ignored',usage:{count:1}}:body.input.action==='query_voice'?{output:{status:'OK',target_model:config.ttsModel,resource_link:'https://private.invalid/sample'}}:body.input.action==='list_voice'?{output:{voice_list:[{voice_id:'my-voice',status:'OK',gmt_create:'2026-10-27 10:00:00'}]}}:{output:{}});}});
  const created=await h.api.createVoice({config,audio:wav(),format:'wav',prefix:'MyVoice',targetModel:config.ttsModel});assert.equal(created.id,'my-voice');assert.equal(created.targetModel,config.ttsModel);
  const queried=await h.api.getVoice({config,id:created.id});assert.equal(queried.status,'OK');assert.equal(queried.resource_link,undefined);assert.equal(queried.targetModel,config.ttsModel);
  const listed=await h.api.listClones({config,pageIndex:0,pageSize:10});assert.equal(listed[0].id,'my-voice');const deleted=await h.api.deleteVoice({config,id:created.id});assert.equal(deleted.deleted,true);
  assert.deepEqual(calls.map(x=>x.body.input.action),['create_voice','query_voice','list_voice','delete_voice']);for(const x of calls){assert.equal(x.url,'https://fixture-workspace.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/customization');assert.equal(x.options.method,'POST');assert.equal(x.options.redirect,'error');assert.equal(x.options.headers.Authorization,'Bearer fixture-credential');}
  assert.match(calls[0].body.input.audio,/^data:audio\/wav;base64,/);assert.equal(calls[0].body.model,'voice-enrollment');assert.equal(calls[2].body.input.page_index,0);
});
test('clone validation rejects malformed WAV, excessive duration and prefix without sending',async()=>{
  let calls=0;const h=harness({fetchImpl:async()=>{calls++;return response({output:{}})}});
  for(const audio of [new Uint8Array(50),wav(61),wav(1,8000)])await assert.rejects(h.api.createVoice({config,audio,format:'wav',prefix:'Mine',targetModel:config.ttsModel}),code('VOICE_INPUT_INVALID'));
  await assert.rejects(h.api.createVoice({config,audio:wav(),format:'wav',prefix:'bad-prefix',targetModel:config.ttsModel}),code('VOICE_INPUT_INVALID'));assert.equal(calls,0);
});
test('ambiguous clone creation does not retry or manufacture a usable voice',async()=>{
  let calls=0;const h=harness({fetchImpl:async()=>{calls++;throw Error('fixture-credential private/path')}});const value=await h.api.createVoice({config,audio:wav(),format:'wav',prefix:'Mine',targetModel:config.ttsModel});assert.equal(value.status,'unknown');assert.equal(value.id,null);assert.equal(calls,1);
});
test('clone HTTP bodies are bounded and reject invalid UTF8 without exposing vendor data',async()=>{
  for(const bytes of [new Uint8Array([255]),new Uint8Array(512*1024+1)]){const h=harness({fetchImpl:async()=>new Response(bytes)});await assert.rejects(h.api.getVoice({config,id:'my-voice'}),e=>['VOICE_PROTOCOL_ERROR','VOICE_LIMIT'].includes(e.code));}
});
test('HTTP cancel interrupts a stalled body and deletion never claims ambiguous success',async()=>{
  let cancelled=false;const abort=new AbortController(),h=harness({fetchImpl:async()=>new Response(new ReadableStream({cancel(){cancelled=true}}))});const reading=h.api.getVoice({config,id:'my-voice',signal:abort.signal});await tick();abort.abort();await assert.rejects(reading,code('VOICE_CANCELLED'));assert.equal(cancelled,true);
  const h2=harness({fetchImpl:async()=>{throw Error('private/path')}});await assert.rejects(h2.api.deleteVoice({config,id:'my-voice'}),code('VOICE_OPERATION_UNKNOWN'));
});
test('HTTP cancellation remains immediate even when the transport cancellation Promise never settles',async()=>{
  const abort=new AbortController(),h=harness({fetchImpl:async()=>({ok:true,headers:new Headers(),body:{getReader:()=>({read:()=>new Promise(()=>{}),cancel:()=>new Promise(()=>{}),releaseLock(){}})}})});
  const reading=h.api.getVoice({config,id:'my-voice',signal:abort.signal});await tick();abort.abort();
  const outcome=await Promise.race([reading.catch(e=>e.code),new Promise(r=>setTimeout(()=>r('hung'),40))]);assert.equal(outcome,'VOICE_CANCELLED');
});
test('side-effect HTTP server failures retain unknown outcome instead of claiming a safe failure',async()=>{
  const h=harness({fetchImpl:async()=>new Response('fixture-credential',{status:503})});assert.equal((await h.api.createVoice({config,audio:wav(),format:'wav',prefix:'Mine',targetModel:config.ttsModel})).status,'unknown');await assert.rejects(h.api.deleteVoice({config,id:'my-voice'}),code('VOICE_OPERATION_UNKNOWN'));
});
test('normal multiline plain text is synthesized without inventing SSML or altering content',async()=>{
  const h=harness(),result=h.api.synthesize({config,text:'第一行。\n第二行。',voice});await tick();assert.equal(h.socket.sent[1].payload.input.text,'第一行。\n第二行。');h.socket.binary([73,68,51]);h.socket.event('task-finished');await result;
});
test('ASR async callback failure and network errors settle finish safely',async()=>{
  for(const kind of ['callback','network']){const h=harness(),session=await h.api.openRecognition({config,onText:async()=>{throw Error('fixture-credential')}}),result=session.finish();if(kind==='callback')h.socket.event('result-generated',sentence(1,'text'));else h.socket.emit('error',Error('fixture-credential'));await assert.rejects(result,code(kind==='callback'?'VOICE_PROTOCOL_ERROR':'VOICE_NETWORK_ERROR'));}
});
test('slow audio consumer cannot accumulate an unlimited server queue',async()=>{
  const gate=deferred(),h=harness(),result=h.api.synthesize({config,text:'你好',voice,onAudio:()=>gate.promise});await tick();for(let n=0;n<5;n++)h.socket.binary(new Uint8Array(65536));await assert.rejects(result,code('VOICE_LIMIT'));gate.resolve();assert.equal(h.socket.readyState,3);
});
test('word subtitle payload contains only verified timestamp fields and cumulative usage is replaced',async()=>{
  const subtitles=[],h=harness(),result=h.api.synthesize({config,text:'你好',voice,onSubtitle:x=>subtitles.push(x)});await tick();
  h.socket.event('result-generated',{usage:{input_tokens:2,output_tokens:3,total_tokens:5},output:{type:'sentence-end',original_text:'你好',sentence:{index:0,words:[{text:'你好',begin_index:0,end_index:2,begin_time:0,end_time:200,secret:'private/path'}]}}});
  h.socket.binary([73,68,51]);h.socket.event('task-finished',{usage:{input_tokens:2,output_tokens:4,total_tokens:6}});assert.deepEqual((await result).usage,{input_tokens:2,output_tokens:4,total_tokens:6});assert.deepEqual(subtitles[0].words,[{text:'你好',begin_index:0,end_index:2,begin_time:0,end_time:200}]);
});
test('pre-aborted requests neither connect nor submit clone creation',async()=>{
  let calls=0;const h=harness({fetchImpl:async()=>{calls++;return response({output:{}})}}),abort=new AbortController();abort.abort();
  await assert.rejects(h.api.openRecognition({config,signal:abort.signal}),code('VOICE_CANCELLED'));await assert.rejects(h.api.createVoice({config,audio:wav(),format:'wav',prefix:'Mine',targetModel:config.ttsModel,signal:abort.signal}),code('VOICE_CANCELLED'));assert.equal(h.sockets.length,0);assert.equal(calls,0);
});
test('cancelling an already submitted mutation reports an unknown outcome and retains only the safe prefix',async()=>{
  const pending=deferred(),abort=new AbortController(),h=harness({fetchImpl:()=>pending.promise});
  const creating=h.api.createVoice({config,audio:wav(),format:'wav',prefix:'MyVoice',targetModel:config.ttsModel,signal:abort.signal});await tick();abort.abort();
  assert.deepEqual(await creating,{id:null,status:'unknown',targetModel:config.ttsModel,prefix:'MyVoice'});pending.resolve(response({output:{voice_id:'late-id'}}));await tick();
});
test('zero application volume cannot start a billable synthesis request',async()=>{
  const h=harness();await assert.rejects(h.api.synthesize({config,text:'你好',voice,volume:0}),code('VOICE_MUTED'));assert.equal(h.sockets.length,0);
});
