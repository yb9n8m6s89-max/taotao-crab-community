'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {createWakeDesktop}=require('../src/voice/wake-main');
const ID='12345678-1234-4234-8234-123456789abc';
const defer=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const tick=()=>new Promise(r=>setImmediate(r));
function fixture(t){
  const handlers=new Map(),calls=[],sent=[],power=new EventEmitter();power.getSystemIdleState=()=> 'active';
  let locked=false,quitting=false,options;
  const senders=[1,2].map(id=>({id,epoch:0,destroyed:false,isDestroyed(){return this.destroyed;},send(channel,value){sent.push({id,channel,value});}}));
  const state={phase:'standby',settings:{enabled:true,word:'贾维斯'}};
  const controller={start:async()=>{calls.push(['start']);},getState:()=>state,setSettings:async patch=>{calls.push(['settings',patch]);return state;},
    setPaused:async(reason,active)=>{calls.push(['paused',reason,active]);},beginActivity:async(...args)=>{calls.push(['begin',...args]);return true;},endActivity:async(...args)=>{calls.push(['end',...args]);return true;},
    rendererReady:(...args)=>{calls.push(['ready',...args]);return true;},ack:async(...args)=>{calls.push(['ack',...args]);return true;},closeOwner:async(...args)=>calls.push(['close',...args]),dispose:async()=>calls.push(['dispose'])};
  const app=createWakeDesktop({handle:(name,fn)=>handlers.set(name,fn),preferences:{},detector:{},
    getIdentity:sender=>senders.includes(sender)&&!sender.destroyed?{owner:'desktop:'+sender.id,epoch:sender.epoch}:null,
    getSender:owner=>senders.find(s=>owner==='desktop:'+s.id&&!s.destroyed),presentWindow:async()=>senders[0],
    isQuitting:()=>quitting,powerMonitor:power,onState:value=>calls.push(['state',value]),
    stopInteraction:async(...args)=>calls.push(['stop',...args]),controllerFactory:value=>(options=value,controller),readyTimeoutMs:40});
  t.after(()=>app.dispose());
  return {app,handlers,calls,sent,power,senders,state,controller,get options(){return options;},setQuitting:value=>quitting=value,
    invoke:(name,payload,sender=senders[0])=>handlers.get('voice-wake:'+name)({sender},payload)};
}
test('wake IPC derives owner from the real sender and rejects forged identities and fields',async t=>{
  const h=fixture(t);assert.equal((await h.invoke('state',undefined,{})).code,'VOICE_WAKE_OWNER');
  for(const payload of [{id:ID,kind:'microphone',active:true,owner:'desktop:2'},{id:ID,kind:'composer',active:true},{id:ID,kind:'playback',active:'true'}])assert.equal((await h.invoke('activity',payload)).code,'VOICE_WAKE_ARGUMENT');
  assert.equal(await h.invoke('activity',{id:ID,kind:'microphone',active:true},h.senders[1]),true);
  assert.deepEqual(h.calls.find(c=>c[0]==='begin'),['begin','desktop:2',ID,'microphone']);
  assert.equal(await h.invoke('activity',{id:ID,kind:'microphone',active:false},h.senders[1]),true);
  assert.deepEqual(h.calls.find(c=>c[0]==='end'),['end','desktop:2',ID]);
});
test('wake ACK is tied to current renderer epoch and never trusts an epoch in its payload',async t=>{
  const h=fixture(t);h.senders[0].epoch=4;
  assert.equal(await h.invoke('ack',{wakeId:ID,stage:'listening'}),true);
  assert.deepEqual(h.calls.find(c=>c[0]==='ack'),['ack','desktop:1',4,{wakeId:ID,stage:'listening'}]);
  assert.equal((await h.invoke('ack',{wakeId:ID,stage:'released',epoch:0})).code,'VOICE_WAKE_ARGUMENT');
  assert.equal((await h.invoke('ack',{wakeId:ID,stage:'execute'})).code,'VOICE_WAKE_ARGUMENT');
});
test('present waits for renderer readiness and pins the selected sender',async t=>{
  const h=fixture(t);let settled=false;const pending=h.options.present().then(v=>{settled=true;return v;});await tick();assert.equal(settled,false);
  h.app.rendererReady(h.senders[1]);await tick();assert.equal(settled,false);
  h.app.rendererReady(h.senders[0]);assert.deepEqual(await pending,{owner:'desktop:1',epoch:0});
  h.options.send('desktop:1',{type:'wake',wakeId:ID});assert.equal(h.sent.length,1);assert.equal(h.sent[0].id,1);
});
test('a ready window reload invalidates prior readiness and pending wake presentation',async t=>{
  const h=fixture(t);h.app.rendererReady(h.senders[0]);await h.app.closeOwner(h.senders[0],0);h.senders[0].epoch++;
  let settled=false;const pending=h.options.present().then(v=>{settled=true;return v;});await tick();assert.equal(settled,false);
  h.app.rendererReady(h.senders[0]);assert.deepEqual(await pending,{owner:'desktop:1',epoch:1});
});
test('closing or quitting cannot leave a pending presentation waiting forever',async t=>{
  const h=fixture(t);const p=h.options.present();await tick();h.senders[0].destroyed=true;await h.app.closeOwner(h.senders[0],0);await assert.rejects(p);
  h.setQuitting(true);assert.equal((await h.invoke('settings',{patch:{enabled:true}},h.senders[1])).code,'VOICE_WAKE_QUITTING');
});
test('reload readiness arriving during old audio cleanup is registered after cleanup without another renderer message',async t=>{
  const h=fixture(t),gate=defer();let closing=true;h.controller.closeOwner=()=>gate.promise;
  h.controller.rendererReady=(...args)=>{h.calls.push(['ready',...args]);return !closing;};
  h.senders[0].epoch=1;const close=h.app.closeOwner(h.senders[0],0);
  assert.equal(h.app.rendererReady(h.senders[0]),false);
  let presented=false;const pending=h.options.present().then(value=>{presented=true;return value;});await tick();assert.equal(presented,false);
  closing=false;gate.resolve();await close;assert.deepEqual(await pending,{owner:'desktop:1',epoch:1});
});
test('lock and sleep reasons remain distinct, and power listeners are removed on exit',async t=>{
  const h=fixture(t);h.power.getSystemIdleState=()=> 'locked';await h.app.start();
  h.power.emit('suspend');h.power.emit('unlock-screen');h.power.emit('resume');await tick();
  assert.deepEqual(h.calls.filter(c=>c[0]==='paused'),[['paused','lock',true],['paused','suspend',true],['paused','lock',false],['paused','suspend',false]]);
  assert.equal(h.power.listenerCount('lock-screen'),1);await h.app.dispose();assert.equal(h.power.listenerCount('lock-screen'),0);
});
test('unknown backend errors are not exposed through wake IPC',async t=>{
  const h=fixture(t);h.controller.setSettings=async()=>{throw Error('private upstream detail');};
  const result=await h.invoke('settings',{patch:{enabled:false}});assert.equal(result.code,'VOICE_WAKE_FAILED');assert.ok(!JSON.stringify(result).includes('private upstream'));
});
test('actual power adapter and controller recover a transient resume failure only after all pauses clear',async t=>{
  let now=0,serial=0,starts=0;const timers=new Map(),power=new EventEmitter();power.getSystemIdleState=()=> 'active';
  const app=createWakeDesktop({handle:()=>{},preferences:{get:()=>({enabled:true,word:'贾维斯',sensitivity:'normal',greeting:'你好',voiceCommandsEnabled:true}),set:()=>assert.fail('recovery must not save settings')},
    detector:{inspect:async()=>({ready:true}),start:async()=>{starts++;if(starts===2)throw Object.assign(Error('private device detail'),{code:'VOICE_WAKE_TIMEOUT'});return {ready:true};},stop:async()=>{}},
    getIdentity:()=>null,getSender:()=>null,presentWindow:async()=>assert.fail('recovery must not open a window'),powerMonitor:power,
    controllerFactory:options=>require('../src/voice/wake-controller').createWakeController({...options,now:()=>now,setTimer:(fn,ms)=>{const id=++serial;timers.set(id,{fn,at:now+ms});return id;},clearTimer:id=>timers.delete(id)})});
  t.after(()=>app.dispose());await app.start();assert.equal(starts,1);power.emit('suspend');await tick();power.emit('resume');await tick();assert.equal(app.getState().error.code,'VOICE_WAKE_TIMEOUT');
  power.emit('lock-screen');power.emit('suspend');await tick();now+=1000;for(const [id,timer]of [...timers])if(timer.at<=now){timers.delete(id);timer.fn();}await tick();assert.equal(starts,2);
  power.emit('unlock-screen');await tick();assert.equal(starts,2);power.emit('resume');await tick();assert.equal(starts,3);assert.equal(app.getState().phase,'standby');assert.doesNotMatch(JSON.stringify(app.getState()),/private device/);
});
test('only authenticated desktop state queries include numeric input diagnostics, never broadcasts or other state paths',async t=>{
  const h=fixture(t),signal={rms:.01,peak:.02,frames:16000,decodes:100,ageMs:20};let reads=0;h.options.detector.getSignal=()=>{reads++;return {...signal};};
  const result=await h.invoke('state');assert.deepEqual(result,{...h.state,inputSignal:signal});assert.notEqual(result,h.state);assert.equal(reads,1);assert.equal(h.state.inputSignal,undefined);assert.equal(h.app.getState().inputSignal,undefined);
  h.options.onState(h.state);assert.equal(h.calls.find(c=>c[0]==='state')[1].inputSignal,undefined);assert.equal((await h.invoke('settings',{patch:{enabled:true}})).inputSignal,undefined);
  assert.equal((await h.invoke('state',undefined,{})).code,'VOICE_WAKE_OWNER');assert.equal(reads,1);
});
test('legacy detectors without diagnostic support retain their original state response',async t=>{
  const h=fixture(t);assert.deepEqual(await h.invoke('state'),h.state);
});
test('actual desktop adapter recovers a cold-start ready timeout only for its selected renderer',async t=>{
 const settings={enabled:true,word:'贾维斯',sensitivity:'normal',greeting:'你好',voiceCommandsEnabled:true},sent=[],states=[];let callback,starts=0,presents=0;
 const senders=[1,2].map(id=>({id,epoch:0,isDestroyed:()=>false,send:(channel,value)=>sent.push({id,channel,value})}));
 const app=createWakeDesktop({handle:()=>{},preferences:{get:()=>({...settings}),set:()=>assert.fail('recovery must not save preferences')},
  detector:{inspect:async()=>({ready:true}),start:async options=>{callback=options.onEvent;starts++;return {ready:true};},stop:async()=>{}},
  getIdentity:sender=>senders.includes(sender)?{owner:'desktop:'+sender.id,epoch:sender.epoch}:null,getSender:owner=>senders.find(s=>owner==='desktop:'+s.id),presentWindow:()=>{presents++;return senders[0];},onState:state=>states.push(state),readyTimeoutMs:15});
 t.after(()=>app.dispose());await app.start();callback({type:'wake',word:'贾维斯'});await tick();await new Promise(resolve=>setTimeout(resolve,35));assert.equal(app.getState().error.code,'VOICE_WAKE_WINDOW');
 assert.equal(app.rendererReady(senders[1]),true);await tick();assert.equal(app.getState().error.code,'VOICE_WAKE_WINDOW');assert.equal(starts,1);
 assert.equal(app.rendererReady(senders[0]),true);await tick();assert.equal(app.getState().phase,'standby');assert.equal(starts,2);assert.equal(presents,1);assert.equal(sent.length,0);assert.equal(states.some(s=>s.error&&Object.keys(s.error).some(k=>!['code','message'].includes(k))),false);
});
