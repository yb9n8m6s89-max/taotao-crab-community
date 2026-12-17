'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const file=path.join(__dirname,'../remote/web/voice-client.js');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const plain=value=>JSON.parse(JSON.stringify(value));
function fixture(options={}){
  let counter=0,token=0,time=0,timerId=0,online=true,context={agentEpoch:'epoch-a',authContext:'a'.repeat(64)};
  const sent=[],states=[],stops=[],timers=new Map(),sandbox={TextEncoder,crypto:require('node:crypto').webcrypto,
    setTimeout:(fn,delay)=>{const key=++timerId;timers.set(key,{fn,at:time+delay});return key;},clearTimeout:key=>timers.delete(key)};
  for(const key of ['localStorage','sessionStorage','indexedDB','console','fetch','WebSocket'])Object.defineProperty(sandbox,key,{get(){throw Error('Forbidden browser capability: '+key);}});
  vm.createContext(sandbox);vm.runInContext(fs.readFileSync(file,'utf8'),sandbox,{filename:file});
  const client=sandbox.createRemoteVoiceClient({getContext:()=>context,canSend:()=>online,send:packet=>{sent.push(packet);return options.send?options.send(packet):true;},
    onState:value=>{states.push(value);return options.onState?.(value);},onDisconnect:reason=>{stops.push(reason);return options.onDisconnect?.(reason);},
    uuid:()=>options.uuid?options.uuid():id(++counter),randomToken:()=>options.randomToken?options.randomToken():(++token).toString(16).padStart(64,'0')});
  const ack=(packet,result={},extra={})=>client.receive({t:'voice_ack',reqId:packet.reqId,voiceId:packet.voiceId,agentEpoch:packet.agentEpoch,ok:true,result,...extra});
  return {client,sent,states,stops,timers,ack,online:value=>online=value,context:value=>context=value,
    async start(input={cwd:'/fixture'}){const promise=client.start(input);ack(sent.at(-1),{id:id(900),phase:'idle'});return promise;},
    advance(ms){time+=ms;for(const [key,job] of [...timers])if(job.at<=time){timers.delete(key);job.fn();}}
  };
}
test('start generates page-memory identities and returns only a safe identity plus its acknowledged result',async()=>{
  const h=fixture(),pending=h.client.start({cwd:'/fixture',modelKey:'model-fixture'}),packet=h.sent[0];
  assert.deepEqual(Object.keys(packet).sort(),['action','agentEpoch','input','reqId','sessionToken','t','voiceId']);assert.equal(packet.t,'voice');assert.equal(packet.action,'start');assert.match(packet.sessionToken,/^[0-9a-f]{64}$/);
  assert.deepEqual(plain(h.client.identity()),{voiceId:packet.voiceId,agentEpoch:'epoch-a'});assert.equal(h.states.length,0);
  const result={id:id(900),cwd:'/fixture',phase:'idle'};assert.equal(h.ack(packet,result),true);assert.deepEqual(plain(await pending),result);assert.equal(h.timers.size,0);assert.equal(h.states.length,0);
});
test('normal requests require an acknowledged start and reject identity, owner or unknown action injection',async()=>{
  const h=fixture();await assert.rejects(h.client.request('state'),{code:'VOICE_REMOTE_NOT_READY'});
  const starting=h.client.start({cwd:'/fixture'});await assert.rejects(h.client.request('models'),{code:'VOICE_REMOTE_NOT_READY'});h.ack(h.sent[0]);await starting;
  for(const key of ['owner','from','source','voiceId','sessionToken','agentEpoch','reqId','destination','permissionMode'])await assert.rejects(h.client.request('execute-plan',{planId:id(99),revision:1,[key]:'injected'}),{code:'VOICE_REMOTE_ARGUMENT'});
  for(const action of ['start','voice_disconnect','_internal','unknown'])await assert.rejects(h.client.request(action,{}),{code:'VOICE_REMOTE_ARGUMENT'});
  assert.equal(h.sent.length,1);
});
test('all protocol actions keep their own allowlist and detached input values',async()=>{
  const h=fixture();await h.start();
  const sections={goal:'目标',background:'背景',steps:'步骤',files:'文件',constraints:'约束',acceptance:'验收'};
  const actions=[['state',{}],['models',{offset:20}],['history',{offset:40}],['messages',{before:id(99)}],['send',{text:'请执行计划，但这仅是聊天文字',requestId:id(71)}],['summarize',{instruction:'整理',requestId:id(72)}],['cancel',{}],['pause',{}],['resume',{}],['model',{key:'model-key'}],['documents',{}],['context',{selectedPaths:['README.md']}],['plan',{id:id(98)}],['save-plan',{planId:id(98),title:'计划',sections,revision:1,exportToProject:false}],['execute-plan',{planId:id(98),revision:1}]];
  for(const [action,input] of actions){const promise=h.client.request(action,input),packet=h.sent.at(-1);assert.equal(packet.action,action);assert.deepEqual(plain(packet.input),input);h.ack(packet,{action});assert.deepEqual(plain(await promise),{action});}
  assert.equal(h.sent.filter(packet=>packet.action==='execute-plan').length,1);
  const input={selectedPaths:['first.md']},pending=h.client.request('context',input),packet=h.sent.at(-1);input.selectedPaths.push('late.md');assert.deepEqual(plain(packet.input),{selectedPaths:['first.md']});h.ack(packet);await pending;
});
test('ACKs must match request, voice and epoch and unsolicited states only match the current voice',async()=>{
  const h=fixture();await h.start();const pending=h.client.request('state'),packet=h.sent.at(-1);
  for(const change of [{reqId:id(999)},{voiceId:id(998)},{agentEpoch:'epoch-other'},{t:'ack'}])assert.equal(h.ack(packet,{wrong:true},change),false);
  assert.equal(h.timers.size,1);const state={phase:'thinking',messages:[{text:'<img src=x onerror=bad()>',role:'assistant'}]};
  assert.equal(h.client.receive({t:'voice_state',voiceId:packet.voiceId,agentEpoch:'epoch-other',state}),false);
  assert.equal(h.client.receive({t:'voice_state',voiceId:packet.voiceId,agentEpoch:packet.agentEpoch,state}),true);assert.deepEqual(plain(h.states[0]),state);
  h.ack(packet,{right:true});assert.deepEqual(plain(await pending),{right:true});assert.equal(h.ack(packet),false);
});
test('auth or epoch replacement including missing markers clears token immediately and never replays pending work',async()=>{
  for(const next of [{agentEpoch:'epoch-a',authContext:'b'.repeat(64)},{agentEpoch:'epoch-b',authContext:'a'.repeat(64)},{agentEpoch:'epoch-a'},{authContext:'a'.repeat(64)}]){
    const h=fixture();await h.start();const pending=h.client.request('send',{text:'保留草稿',requestId:id(20)}),rejected=assert.rejects(pending,{code:'VOICE_REMOTE_UNKNOWN'}),old=h.sent.at(-1);
    h.context(next);h.client.changed();assert.equal(h.client.identity(),null);assert.equal(h.stops.length,1);assert.equal(h.timers.size,0);await rejected;
    h.context({agentEpoch:'epoch-a',authContext:'a'.repeat(64)});h.client.changed();assert.equal(h.sent.length,2);assert.equal(h.ack(old),false);assert.equal(h.client.identity(),null);
  }
});
test('receive and request also notice a login change even if the host has not called changed yet',async()=>{
  const h=fixture();await h.start();const identity=h.client.identity();h.context({agentEpoch:'epoch-a',authContext:'b'.repeat(64)});
  assert.equal(h.client.receive({t:'voice_state',...identity,state:{phase:'speaking'}}),false);assert.equal(h.states.length,0);assert.equal(h.stops.length,1);
  await assert.rejects(h.client.request('state'),{code:'VOICE_REMOTE_NOT_READY'});assert.equal(h.sent.length,1);
});
test('disconnect stops callbacks, clears tokens and timers, and marks submitted mutations unknown',async()=>{
  const h=fixture();await h.start();const mutation=h.client.request('save-plan',{planId:id(98),revision:1,title:'标题',sections:{goal:'',background:'',steps:'',files:'',constraints:'',acceptance:''}}),read=h.client.request('state');
  const a=assert.rejects(mutation,error=>error.code==='VOICE_REMOTE_UNKNOWN'&&/结果待确认/.test(error.message)),b=assert.rejects(read,{code:'VOICE_REMOTE_DISCONNECTED'});const last=h.sent.at(-1);
  h.client.disconnect('unsafe private reason SECRET');await Promise.all([a,b]);assert.equal(h.client.identity(),null);assert.equal(h.timers.size,0);assert.equal(h.stops.length,1);assert.doesNotMatch(JSON.stringify(h.stops),/SECRET|private/);assert.equal(h.ack(last),false);
  h.client.changed();h.advance(600000);assert.equal(h.sent.length,3);
});
test('replacement starts invalidate older results and use a fresh session token',async()=>{
  const h=fixture(),first=h.client.start({cwd:'/first'}),rejected=assert.rejects(first,{code:'VOICE_REMOTE_UNKNOWN'}),old=h.sent[0];
  const second=h.client.start({cwd:'/second'}),ending=h.sent[1],current=h.sent[2];await rejected;assert.equal(ending.action,'end');assert.equal(ending.voiceId,old.voiceId);assert.notEqual(old.sessionToken,current.sessionToken);assert.notEqual(old.voiceId,current.voiceId);assert.equal(h.ack(old),false);h.ack(ending,{ended:true});
  h.ack(current,{cwd:'/second'});assert.deepEqual(plain(await second),{cwd:'/second'});assert.equal(h.timers.size,0);
});
test('timeouts are bounded, never resend, and require a fresh start after uncertain startup',async()=>{
  const h=fixture(),start=h.client.start({cwd:'/fixture'}),rejected=assert.rejects(start,{code:'VOICE_REMOTE_UNKNOWN'}),old=h.sent[0];h.advance(120001);await rejected;assert.equal(h.client.identity(),null);assert.equal(h.sent.length,1);assert.equal(h.ack(old),false);
  await h.start();const read=h.client.request('state'),readRejected=assert.rejects(read,{code:'VOICE_REMOTE_TIMEOUT'});h.advance(30001);await readRejected;
  const send=h.client.request('send',{text:'不自动重发',requestId:id(45)}),sendRejected=assert.rejects(send,{code:'VOICE_REMOTE_UNKNOWN'}),packet=h.sent.at(-1);h.advance(120001);await sendRejected;h.advance(600000);assert.equal(h.sent.length,4);assert.equal(h.ack(packet),false);
});
test('pending work is capped at sixteen and every settlement releases its timer and slot',async()=>{
  const h=fixture();await h.start();const pending=Array.from({length:16},()=>h.client.request('state')),packets=h.sent.slice(1);assert.equal(h.timers.size,16);
  await assert.rejects(h.client.request('state'),{code:'VOICE_REMOTE_BUSY'});assert.equal(h.sent.length,17);
  packets.forEach(packet=>h.ack(packet));await Promise.all(pending);assert.equal(h.timers.size,0);const next=h.client.request('state');h.ack(h.sent.at(-1));await next;
});
test('invalid and oversized inputs fail before transmitting and cannot invoke getters',async()=>{
  const h=fixture();await h.start();let reads=0;const getter={};Object.defineProperty(getter,'text',{enumerable:true,get(){reads++;return 'bad';}});
  for(const [action,input] of [['send',{text:'a'.repeat(16001),requestId:id(20)}],['send',getter],['send',{text:'x',requestId:'bad'}],['models',{offset:-1}],['context',{selectedPaths:Array(21).fill('x')}],['save-plan',{title:'x',sections:{goal:'x'}}],['state',{value:()=>{}}]])await assert.rejects(h.client.request(action,input),{code:'VOICE_REMOTE_ARGUMENT'});
  assert.equal(reads,0);assert.equal(h.sent.length,1);
});
test('malformed or oversized replies are not delivered and errors never expose remote error text',async()=>{
  const h=fixture();await h.start();const pending=h.client.request('state'),packet=h.sent.at(-1);let reads=0;const hostile={};Object.defineProperty(hostile,'phase',{enumerable:true,get(){reads++;return 'idle';}});
  assert.equal(h.client.receive({t:'voice_state',voiceId:packet.voiceId,agentEpoch:packet.agentEpoch,state:hostile}),false);assert.equal(h.ack(packet,{text:'x'.repeat(262144)}),false);assert.equal(reads,0);
  const rejected=assert.rejects(pending,error=>!error.message.includes('REMOTE-SECRET')&&!error.message.includes('https://'));
  assert.equal(h.ack(packet,undefined,{ok:false,error:'REMOTE-SECRET https://private.invalid',code:'BAD-REMOTE-SECRET'}),true);await rejected;
});
test('transport rejection or throw does not retry and cannot expose private command contents',async()=>{
  for(const mode of ['false','throw']){
    const h=fixture({send:()=>{if(mode==='throw')throw Error('PRIVATE-TRANSPORT-ERROR');return false;}});
    await assert.rejects(h.client.start({cwd:'/fixture'}),error=>!error.message.includes('PRIVATE')&&error.code===(mode==='throw'?'VOICE_REMOTE_UNKNOWN':'VOICE_REMOTE_DISCONNECTED'));
    assert.equal(h.client.identity(),null);h.advance(600000);assert.equal(h.sent.length,1);assert.equal(h.timers.size,0);
  }
});
test('successful end and disposal stop the current conversation and reject future requests without storage',async()=>{
  const h=fixture();await h.start();const pending=h.client.request('end'),packet=h.sent.at(-1);h.ack(packet,{ended:true});assert.deepEqual(plain(await pending),{ended:true});assert.equal(h.client.identity(),null);assert.equal(h.stops.length,1);
  await h.start();h.client.dispose();h.client.dispose();assert.equal(h.client.identity(),null);assert.equal(h.stops.length,2);await assert.rejects(h.client.start({cwd:'/fixture'}),{code:'VOICE_REMOTE_CLOSED'});assert.equal(h.sent.length,3);
});
test('observer sync throws and async rejection are contained without turning successful ACKs into failures',async()=>{
  const h=fixture({onState:async()=>{throw Error('unsafe observer');},onDisconnect:()=>{throw Error('unsafe observer');}});await h.start();const identity=h.client.identity();
  assert.equal(h.client.receive({t:'voice_state',...identity,state:{phase:'idle'}}),true);h.client.disconnect();await new Promise(r=>setImmediate(r));assert.equal(h.client.identity(),null);
});
test('explicit end sends once even before start acknowledgement then immediately clears identity and pending requests',async()=>{
  const h=fixture(),starting=h.client.start({cwd:'/fixture'}),rejected=assert.rejects(starting,{code:'VOICE_REMOTE_UNKNOWN'}),start=h.sent[0];
  const ending=h.client.end(),packet=h.sent[1];assert.equal(packet.action,'end');assert.equal(packet.voiceId,start.voiceId);assert.equal(packet.sessionToken,start.sessionToken);assert.equal(h.client.identity(),null);assert.equal(h.stops.length,1);await rejected;
  assert.equal(h.ack(start,{phase:'idle'}),false);h.ack(packet,{ended:true});assert.deepEqual(plain(await ending),{ended:true});assert.equal(h.timers.size,0);await h.client.end();assert.equal(h.sent.length,2);
});
test('a late end receipt never ends a subsequently started conversation and an unconfirmed end reports unknown',async()=>{
  const h=fixture();await h.start();const ending=h.client.end(),old=h.sent.at(-1);await h.start({cwd:'/new'});const current=plain(h.client.identity());
  h.ack(old,{ended:true});await ending;assert.deepEqual(plain(h.client.identity()),current);assert.equal(h.stops.length,1);
  const pending=h.client.end(),rejected=assert.rejects(pending,{code:'VOICE_REMOTE_UNKNOWN'});h.advance(120001);await rejected;assert.equal(h.client.identity(),null);assert.equal(h.sent.length,4);
});
test('invalid request randomness cannot leave a token alive after startup fails',async()=>{
  let calls=0;const h=fixture({uuid:()=>++calls===1?id(1):'invalid-random-id'});
  await assert.rejects(h.client.start({cwd:'/fixture'}),{code:'VOICE_REMOTE_ARGUMENT'});assert.equal(h.client.identity(),null);assert.equal(h.sent.length,0);assert.equal(h.timers.size,0);
});
test('server identity expiry immediately stops this voice and invalidates other pending mutations',async()=>{
  const h=fixture();await h.start();const reading=h.client.request('state'),packet=h.sent.at(-1),sending=h.client.request('send',{text:'未确认',requestId:id(77)});
  const a=assert.rejects(reading,{code:'VOICE_REMOTE_EXPIRED'}),b=assert.rejects(sending,{code:'VOICE_REMOTE_UNKNOWN'});
  h.ack(packet,undefined,{ok:false,code:'VOICE_REMOTE_EXPIRED',error:'private raw message'});await a;
  assert.equal(h.client.identity(),null);await b;assert.equal(h.stops.length,1);assert.equal(h.timers.size,0);
});
test('ending cannot send its old token after its stop callback changes login identity',async()=>{
  let h;h=fixture({onDisconnect:()=>h.context({agentEpoch:'epoch-a',authContext:'b'.repeat(64)})});await h.start();
  const ending=h.client.end(),rejected=assert.rejects(ending,{code:'VOICE_REMOTE_UNKNOWN'});h.advance(120001);await rejected;assert.equal(h.sent.length,1);assert.equal(h.client.identity(),null);
});
test('a replacement stop callback cannot let the outer start overwrite a reentrant newer conversation',async()=>{
  let h,inner;h=fixture({onDisconnect:()=>{if(!inner)inner=h.client.start({cwd:'/callback-new'});}});await h.start();
  await assert.rejects(h.client.start({cwd:'/outer-stale'}),{code:'VOICE_REMOTE_NOT_READY'});
  const starts=h.sent.filter(packet=>packet.action==='start');assert.equal(starts.length,2);assert.equal(starts[1].input.cwd,'/callback-new');
  h.ack(starts[1],{cwd:'/callback-new'});assert.deepEqual(plain(await inner),{cwd:'/callback-new'});assert.equal(h.client.identity().voiceId,starts[1].voiceId);
  const ending=h.sent.find(packet=>packet.action==='end');h.ack(ending,{ended:true});assert.equal(h.client.identity().voiceId,starts[1].voiceId);assert.equal(h.timers.size,0);
});
test('13B action validates and transmits the phone-selected target',async()=>{
 const h=fixture();await h.start();const pending=h.client.request('app-action',{text:'停止',targetKey:'session-a'}),packet=h.sent.at(-1);assert.equal(packet.input.targetKey,'session-a');h.ack(packet,{kind:'denied'});await pending;
 const before=h.sent.length;await assert.rejects(h.client.request('app-action',{text:'停止',targetKey:'../../unsafe'}),{code:'VOICE_REMOTE_ARGUMENT'});assert.equal(h.sent.length,before);
});
