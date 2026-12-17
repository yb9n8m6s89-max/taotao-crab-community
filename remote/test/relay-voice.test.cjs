'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const vm=require('node:vm');
const {fixture,sleep,WebSocket}=require('./relay-fixture.cjs');
const LIMIT=256*1024,clientId='7'.repeat(32);
const command=(extra={})=>({t:'voice',action:'state',reqId:crypto.randomUUID(),voiceId:crypto.randomUUID(),sessionToken:'8'.repeat(64),agentEpoch:'fixture-epoch',input:{},...extra});
async function ready(phone,id=clientId){phone.send({t:'client_hello',protocol:2,clientId:id});return phone.next(m=>m.t==='client_ready');}
async function close(phone){if(phone.ws.readyState===WebSocket.CLOSED)return;const closed=new Promise(resolve=>phone.ws.once('close',resolve));phone.ws.close();await closed;}
async function policyRejected(phone){for(let i=0;i<100&&phone.ws.readyState<WebSocket.CLOSING;i++)await sleep(5);assert.ok(phone.ws.readyState>=WebSocket.CLOSING,'invalid voice frame must close its phone');}
function padded(value,bytes){const raw=JSON.stringify({...value,padding:''});assert.ok(Buffer.byteLength(raw)<=bytes);return raw.slice(0,-2)+'x'.repeat(bytes-Buffer.byteLength(raw))+'"}';}
async function barrier(agent,phone,label){agent.send({t:'voice_fixture_barrier',to:label.from,reqId:label.reqId});await phone.next(m=>m.t==='voice_fixture_barrier'&&m.reqId===label.reqId);}

test('relay busy replies immediately settle the real voice client and preserve ordinary ACKs',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'../server/server.js'),'utf8'),start=source.indexOf('function rejectBusy('),end=source.indexOf('\nfunction wsDesc(',start);
  assert.ok(start>=0&&end>start);let packet,accepted=false;const replies=[];
  const client=require('../web/voice-client').createRemoteVoiceClient({getContext:()=>({agentEpoch:'fixture-epoch',authContext:'a'.repeat(64)}),canSend:()=>true,
    send:value=>{packet=value;return true;},uuid:()=>crypto.randomUUID(),randomToken:()=> 'b'.repeat(64)});
  const context={sendWs:(_ws,value)=>{const reply=JSON.parse(JSON.stringify(value));replies.push(reply);if(reply.t==='voice_ack')accepted=client.receive(reply);}};
  vm.runInNewContext(source.slice(start,end),context);
  try{
    const outcome=client.start({cwd:'/fixture'}).then(()=>({ok:true}),error=>({code:error.code}));
    context.rejectBusy({_phoneId:'phone-fixture'},packet);
    assert.equal(accepted,true,'the current client must accept the busy ACK without waiting for its timeout');
    assert.deepEqual(await outcome,{code:'VOICE_REMOTE_BUSY'});assert.equal(Object.hasOwn(replies[0],'status'),false);
    const audioOutcome=client.start({cwd:'/fixture'}).then(()=>({ok:true}),error=>({code:error.code}));
    context.rejectBusy({_phoneId:'phone-fixture'},{...packet,t:'voice_audio',requestId:crypto.randomUUID(),seq:0});
    assert.equal(accepted,true);assert.deepEqual(await audioOutcome,{code:'VOICE_REMOTE_BUSY'});assert.equal(Object.hasOwn(replies.at(-1),'seq'),false);
    for(const type of ['send','upload','upload_init']){
      context.rejectBusy({_phoneId:'phone-fixture'},{t:type,reqId:'request',id:'upload-id',seq:3});
      assert.deepEqual(replies.at(-1),{t:type.startsWith('upload')?'upload_ack':'ack',ok:false,status:'busy',code:'busy',error:'中转忙碌，请稍后重试',reqId:'request',id:'upload-id',seq:3});
    }
  }finally{client.dispose();}
});

test('voice-text capability requires a completed tt-v2 hello and rebuilds command identity',async t=>{
  const f=await fixture(t),agent=await f.connect('agent'),phone=await f.connect('phone',{v2:true});
  const relay=await phone.next(m=>m.t==='relay');assert.ok(relay.capabilities.includes('voice-text'));assert.ok(!relay.capabilities.includes('binaryVoice'));
  await ready(phone);const input=command({from:'forged',source:'forged'});phone.send(input);const message=await agent.next(m=>m.reqId===input.reqId);
  assert.match(message.from,/^p[0-9a-f]{10}$/);assert.notEqual(message.from,input.from);
  const expected=crypto.createHmac('sha256',f.sha(f.token)).update(JSON.stringify([f.sha(f.cookies[0]),clientId])).digest('hex');assert.equal(message.source,expected);
  assert.equal(message.sessionToken,input.sessionToken);assert.equal(message.voiceId,input.voiceId);assert.deepEqual(message.input,{});
});
test('legacy and unhandshaken v2 phones cannot send voice commands',async t=>{
  const f=await fixture(t),agent=await f.connect('agent');
  for(const v2 of [false,true]){const phone=await f.connect('phone',{v2}),input=command();phone.send(input);await policyRejected(phone);assert.ok(!agent.messages.some(m=>m.reqId===input.reqId));await close(phone);}
});
test('phones cannot forge voice replies, disconnect notifications or internal messages',async t=>{
  const f=await fixture(t),agent=await f.connect('agent');
  for(const v2 of [false,true])for(const type of ['voice_ack','voice_state','voice_disconnect','_voice_internal']){
    const phone=await f.connect('phone',{v2});if(v2)await ready(phone);const request=crypto.randomUUID();phone.send({t:type,reqId:request,from:'forged',source:'forged'});
    await policyRejected(phone);assert.ok(!agent.messages.some(m=>m.reqId===request));await close(phone);
  }
});
test('voice replies require a target, reach only that v2 phone and never enter the state cache',async t=>{
  const f=await fixture(t),agent=await f.connect('agent'),one=await f.connect('phone',{v2:true}),two=await f.connect('phone',{v2:true});await ready(one);await ready(two,'9'.repeat(32));
  one.send({t:'open',reqId:'identity'});const identity=await agent.next(m=>m.reqId==='identity');
  agent.send({t:'state',marker:'ordinary-state'});await one.next(m=>m.marker==='ordinary-state');await two.next(m=>m.marker==='ordinary-state');
  for(const type of ['voice_ack','voice_state']){
    agent.send({t:type,to:identity.from,reqId:'direct-'+type,voiceId:crypto.randomUUID(),state:{text:'synthetic voice content'}});
    await one.next(m=>m.reqId==='direct-'+type);
    agent.send({t:type,reqId:'missing-'+type});agent.send({t:type,to:[],reqId:'invalid-'+type});
  }
  await barrier(agent,one,{from:identity.from,reqId:'routing-finished'});
  assert.ok(!one.messages.some(m=>/^(missing|invalid)-/.test(m.reqId||'')));assert.ok(!two.messages.some(m=>['voice_ack','voice_state'].includes(m.t)));
  const fresh=await f.connect('phone',{v2:true});await ready(fresh,'a'.repeat(32));await fresh.next(m=>m.marker==='ordinary-state');await sleep(30);
  assert.ok(!fresh.messages.some(m=>['voice_ack','voice_state'].includes(m.t)));
});
test('voice commands and replies enforce their own 256 KiB bound below the v2 transport cap',async t=>{
  const f=await fixture(t),agent=await f.connect('agent'),phone=await f.connect('phone',{v2:true});await ready(phone);
  phone.send({t:'open',reqId:'bounded-identity'});const identity=await agent.next(m=>m.reqId==='bounded-identity');
  for(const type of ['voice_ack','voice_state']){
    agent.ws.send(padded({t:type,to:identity.from,reqId:'at-'+type},LIMIT));const accepted=await phone.next(m=>m.reqId==='at-'+type);assert.equal(Buffer.byteLength(JSON.stringify(accepted)),LIMIT);
    agent.ws.send(padded({t:type,to:identity.from,reqId:'over-'+type},LIMIT+1));
  }
  await barrier(agent,phone,{from:identity.from,reqId:'limit-finished'});assert.ok(!phone.messages.some(m=>(m.reqId||'').startsWith('over-')));
  const input=command();phone.ws.send(padded(input,LIMIT+1));await policyRejected(phone);assert.ok(!agent.messages.some(m=>m.reqId===input.reqId));
});
test('trusted routing overhead is included in the forwarded voice command limit',async t=>{
  const f=await fixture(t),agent=await f.connect('agent'),phone=await f.connect('phone',{v2:true});await ready(phone);
  const exact=command({from:'p'+'0'.repeat(10),source:'0'.repeat(64)});phone.ws.send(padded(exact,LIMIT));const forwarded=await agent.next(m=>m.reqId===exact.reqId);assert.equal(Buffer.byteLength(JSON.stringify(forwarded)),LIMIT);
  const expanded=command();phone.ws.send(padded(expanded,LIMIT));await policyRejected(phone);assert.ok(!agent.messages.some(m=>m.reqId===expanded.reqId));
});
test('only reliable phone identities send a trusted disconnect to their current desktop',async t=>{
  const f=await fixture(t),agent=await f.connect('agent'),legacy=await f.connect('phone'),unready=await f.connect('phone',{v2:true});
  await close(legacy);await close(unready);await sleep(30);assert.ok(!agent.messages.some(m=>m.t==='voice_disconnect'));
  const phone=await f.connect('phone',{v2:true});await ready(phone);phone.send(command({reqId:'voice-before-close'}));const before=await agent.next(m=>m.reqId==='voice-before-close');await close(phone);
  const disconnect=await agent.next(m=>m.t==='voice_disconnect');assert.deepEqual(disconnect,{t:'voice_disconnect',from:before.from,source:before.source});
  const helloOnly=await f.connect('phone',{v2:true});await ready(helloOnly);await close(helloOnly);assert.equal((await agent.next(m=>m.t==='voice_disconnect')).source,before.source);
});
test('an old phone close cannot borrow a replacement desktop credential for its disconnect',async t=>{
  const f=await fixture(t),first=await f.connect('agent'),phone=await f.connect('phone',{v2:true});await ready(phone);phone.send(command({reqId:'old-identity'}));await first.next(m=>m.reqId==='old-identity');
  const replacement=crypto.randomBytes(32).toString('base64url');fs.writeFileSync(path.join(f.dir,'config.json'),JSON.stringify({agentTokenHash:f.sha(replacement)}),{mode:0o600});
  const messages=[],ws=new WebSocket('ws://127.0.0.1:'+f.port+'/tt/ws/agent',{headers:{Authorization:'Bearer '+replacement}});t.after(()=>ws.terminate());ws.on('error',()=>{});ws.on('message',data=>messages.push(JSON.parse(data.toString())));
  await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});await close(phone);await sleep(30);assert.ok(!messages.some(m=>m.t==='voice_disconnect'));
  const fresh=await f.connect('phone',{v2:true});await ready(fresh);fresh.send(command({reqId:'fresh-identity'}));
  for(let i=0;i<100&&!messages.some(m=>m.reqId==='fresh-identity');i++)await sleep(5);const input=messages.find(m=>m.reqId==='fresh-identity');assert.ok(input);await close(fresh);
  for(let i=0;i<100&&!messages.some(m=>m.t==='voice_disconnect');i++)await sleep(5);
  assert.deepEqual(messages.find(m=>m.t==='voice_disconnect'),{t:'voice_disconnect',from:input.from,source:input.source});
});
test('a phone may bind a fresh voice after desktop replacement without borrowing its prior close identity',async t=>{
  const f=await fixture(t),first=await f.connect('agent'),phone=await f.connect('phone',{v2:true});await ready(phone);phone.send(command({reqId:'first-voice'}));await first.next(m=>m.reqId==='first-voice');
  const next=await f.connect('agent');phone.send(command({reqId:'new-voice',agentEpoch:'replacement-epoch'}));const input=await next.next(m=>m.reqId==='new-voice');await close(phone);
  assert.deepEqual(await next.next(m=>m.t==='voice_disconnect'),{t:'voice_disconnect',from:input.from,source:input.source});
});
