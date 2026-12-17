'use strict';
// 12.2 只记步骤的交接 trace：白名单、限流、无内容、异常不破坏安全链路；
// 渲染层路由只收 {step}；arm 在选择阶段开始 5 秒等待。
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{EventEmitter}=require('node:events');
const {createHandoffTrace,HANDOFF_TRACE_STAGES}=require('../src/voice/handoff-trace');
const {createVoiceCommands}=require('../src/voice/voice-commands');
const {createVoiceCommandDesktop}=require('../src/voice/command-main');

test('trace records only allowlisted steps with a timestamp, rate-bounded, never throwing',()=>{
  const records=[];let time=1000;
  const trace=createHandoffTrace({now:()=>time,write:record=>records.push(record)});
  assert.deepEqual([...HANDOFF_TRACE_STAGES],['intent','summarize','ask-plan','ask-window','readout','readout-ended','listening','confirm','dispatch','cancel','timeout']);
  assert.equal(trace.trace('intent'),true);
  assert.equal(trace.trace('made-up-step'),false);
  assert.equal(trace.trace(17),false);
  assert.deepEqual(Object.keys(records[0]).sort(),['at','step']);
  assert.equal(records[0].step,'intent');assert.equal(records[0].at,1000);
  // 限流：120 次/窗口
  for(let i=0;i<119;i++)assert.equal(trace.trace('confirm'),true);
  assert.equal(trace.trace('confirm'),false);
  time+=60001;
  assert.equal(trace.trace('confirm'),true); // 窗口过后恢复
  // write 抛异常不影响返回值
  const throwing=createHandoffTrace({now:()=>time,write:()=>{throw Error('private-log-failure');}});
  assert.equal(throwing.trace('cancel'),true);
});

test('the handoff pipeline emits allowlisted steps only, without any utterance content',async()=>{
  let now=1000;const timers=new Set(),steps=[],executions=[];
  const plan={id:crypto.randomUUID(),revision:1,title:'合成方案',cwd:'/synthetic/project'};
  const api=createVoiceCommands({
    getPlan:()=>({...plan}),getSettings:()=>({voiceCommandsEnabled:true}),isCurrentOwner:(who,e)=>who==='desktop:7'&&e===3,
    execute:async args=>{executions.push(args);return {status:'started'};},
    ensurePlan:async()=>({planId:plan.id,revision:1,created:true}),
    listDestinations:async()=>[{sessionId:'session-a',title:'最近的对话',cwd:'/synthetic/project',permissionMode:'acceptEdits',busy:false}],
    resolveDestination:async({sessionId})=>({sessionId,permissionMode:'acceptEdits',busy:false}),
    now:()=>now,setTimer:(fn,ms)=>{const timer={fn,at:now+ms};timers.add(timer);return timer;},clearTimer:t=>timers.delete(t),
    onState:()=>{},trace:step=>steps.push(step)});
  const request={owner:'desktop:7',epoch:3,planId:plan.id,revision:1};
  const final=async text=>{const requestId=crypto.randomUUID();assert.equal(api.registerFinal('desktop:7',3,requestId,text),true);
    return api.consumeFinal({...request,requestId});};
  await (async()=>{
    const selection=(await final('交给 Claude')).selection;
    const prepared=await api.select({...request,id:selection.id,destination:'new-window'});
    api.arm({...request,id:prepared.id});
    await final('确定');
    assert.deepEqual(steps,['intent','ask-window','readout','listening','confirm','dispatch']);
    assert.equal(executions.length,1);
    // 无 planId 的口令走 ensurePlan：summarize 步骤照记
    steps.length=0;
    const requestId=crypto.randomUUID();
    assert.equal(api.registerFinal('desktop:7',3,requestId,'帮我发给cloud的去执行'),true);
    await api.consumeFinal({owner:'desktop:7',epoch:3,requestId});
    assert.deepEqual(steps,['intent','summarize','ask-window']);
    api.cancel({owner:'desktop:7',epoch:3});
    // 取消与超时
    steps.length=0;executions.length=0;
    const next=(await final('交给 Claude')).selection;
    const readout=await api.select({...request,id:next.id,destination:'new-window'});
    assert.deepEqual(steps,['intent','ask-window','readout']);
    steps.length=0;
    api.cancel({...request,id:readout.id});
    assert.deepEqual(steps,['cancel']);
    const third=(await final('交给 Claude')).selection;
    const armed=await api.select({...request,id:third.id,destination:'new-window'});
    steps.length=0;api.arm({...request,id:armed.id});
    assert.deepEqual(steps,['listening']);
    steps.length=0;now+=5000;
    for(const timer of [...timers])if(timer.at<=now){timers.delete(timer);timer.fn();}
    assert.deepEqual(steps,['timeout']);
    assert.equal(api.getState('desktop:7',3),null);
  })();
});

test('the trace route accepts only {step} from the allowlist and shares the rate budget',async t=>{
  const handlers=new Map(),sender={id:9,epoch:0,isDestroyed:()=>false};
  const controller={registerFinal:()=>true,consumeFinal:async()=>({kind:'ignored'}),arm:()=>null,cancel:()=>true,closeOwner:()=>{},setPaused:()=>{},getState:()=>null,dispose:()=>{}};
  let options;
  const bridge=createVoiceCommandDesktop({handle:(n,f)=>handlers.set(n,f),getIdentity:s=>s===sender?{owner:'desktop:9',epoch:0}:null,
    getSender:()=>sender,powerMonitor:new EventEmitter(),getPlan:()=>null,execute:()=>{},getSettings:()=>({voiceCommandsEnabled:true}),controllerFactory:o=>(options=o,controller)});
  t.after(()=>bridge.dispose());
  const invoke=(name,input)=>handlers.get('voice-command:'+name)({sender},input);
  assert.deepEqual(await invoke('trace',{step:'intent'}),{ok:true});
  assert.deepEqual(await invoke('trace',{step:'not-a-step'}),{ok:false});
  assert.ok((await invoke('trace',{step:'intent',text:'秘密'})).error); // 只允许 {step}
  assert.deepEqual(await invoke('trace',{}),{ok:false}); // 缺 step 同样拒绝
  // 与内部步骤共享同一额度：灌满后路由也开始拒绝
  for(let i=0;i<118;i++)options.trace('confirm');
  assert.deepEqual(await invoke('trace',{step:'cancel'}),{ok:true});
  assert.deepEqual(await invoke('trace',{step:'cancel'}),{ok:false});
});

test('main writes each step via console.info without content or identifiers',async t=>{
  const lines=[];const original=console.info;console.info=value=>lines.push(String(value));
  t.after(()=>console.info=original);
  const handlers=new Map(),sender={id:11,epoch:0,isDestroyed:()=>false};
  const controller={registerFinal:()=>true,consumeFinal:async()=>({kind:'ignored'}),arm:()=>null,cancel:()=>true,closeOwner:()=>{},setPaused:()=>{},getState:()=>null,dispose:()=>{}};
  const bridge=createVoiceCommandDesktop({handle:(n,f)=>handlers.set(n,f),getIdentity:s=>s===sender?{owner:'desktop:11',epoch:0}:null,
    getSender:()=>sender,powerMonitor:new EventEmitter(),getPlan:()=>null,execute:()=>{},getSettings:()=>({voiceCommandsEnabled:true}),
    trace:record=>{try{console.info('语音交接步骤：'+record.step);}catch{}},controllerFactory:o=>controller});
  t.after(()=>bridge.dispose());
  const invoke=(name,input)=>handlers.get('voice-command:'+name)({sender},input);
  await invoke('trace',{step:'listening'});
  assert.deepEqual(lines,['语音交接步骤：listening']);
  assert.doesNotMatch(lines.join('\n'),/desktop|11|sender/);
});
test('the wrapper holds the answer for a slow in-window transcription; silence still cancels at 5s',async t=>{
  const {createVoiceCommands}=require('../src/voice/voice-commands');
  const {randomUUID}=require('node:crypto');
  const build=t2=>{
    const handlers=new Map(),power=new EventEmitter(),sender={id:21,epoch:0,isDestroyed:()=>false,send:()=>{}};
    const plan={id:randomUUID(),revision:1,title:'合成方案',cwd:'/synthetic/project'};
    const executions=[];let time=1000,enabled=true;const timers=new Set();let controller;
    const bridge=createVoiceCommandDesktop({handle:(n,f)=>handlers.set(n,f),
      getIdentity:s=>s===sender?{owner:'desktop:21',epoch:0}:null,getSender:()=>sender,powerMonitor:power,
      getPlan:()=>plan,execute:async v=>{executions.push(v);return {status:'started'};},
      getSettings:()=>({voiceCommandsEnabled:enabled}),now:()=>time,
      listDestinations:async()=>[{sessionId:'conv-1',title:'最近的对话',cwd:'/synthetic/project',permissionMode:'acceptEdits',busy:false}],
      resolveDestination:async({sessionId})=>({sessionId,permissionMode:'acceptEdits',busy:false}),
      controllerFactory:o=>(controller=createVoiceCommands({...o,ensurePlan:async()=>({planId:plan.id,revision:1,created:true}),now:()=>time,
        setTimer:(fn,ms)=>{const timer={fn,at:time+ms};timers.add(timer);return timer;},clearTimer:x=>timers.delete(x)}))});
    t2.after(()=>bridge.dispose());
    const run=(name,handler,input={})=>bridge.wrap(name,handler)({sender},input);
    return {bridge,run,controller,executions,timers,
      advance(ms){time+=ms;for(const timer of [...timers])if(timer.at<=time){timers.delete(timer);timer.fn();}},
      async record(){const id=randomUUID();await run('voice-audio:begin-listening',async()=>({ready:true}));return id;},
      final(kind,id,text,work){return run(kind==='whisper'?'voice-audio:transcribe':'voice-online:asr-finish',work||(async()=>({requestId:id,text})),kind==='realtime'?{cancel:false}:{requestId:id});},
      consume(result){return handlers.get('voice-command:consume')({sender},{recognitionId:result.recognitionId,planId:plan.id,revision:1});}};
  };
  // 直接用真实口令链路：交给 Claude → ensurePlan → 选择 → arm
  {
    const h=build(t);
    const planId=undefined;
    const requestId=randomUUID();
    assert.equal(h.controller.registerFinal('desktop:21',0,requestId,'交给 Claude'),true);
    const opened=await h.controller.consumeFinal({owner:'desktop:21',epoch:0,requestId});
    assert.equal(opened.kind,'destination');
    const readout=await h.controller.select({owner:'desktop:21',epoch:0,id:opened.selection.id,destination:'new-window'});
    h.controller.arm({owner:'desktop:21',epoch:0,id:readout.id});
    const id=await h.record();
    let release;const pending=h.final('whisper',id,'确定',()=>new Promise(r=>release=r));
    h.advance(12000); // 转写耗时 12 秒，原 5 秒窗口早已过去
    release({requestId:id,text:'确定'});
    const result=await pending;
    assert.match(result.recognitionId,/^[a-f0-9-]{36}$/);
    const done=await h.consume(result);
    assert.equal(done.kind,'executed');assert.equal(h.executions.length,1);
  }
  // 静音（没有转写请求就没有 hold）：5 秒后状态取消
  {
    const h=build(t);
    const requestId=randomUUID();
    assert.equal(h.controller.registerFinal('desktop:21',0,requestId,'交给 Claude'),true);
    const opened=await h.controller.consumeFinal({owner:'desktop:21',epoch:0,requestId});
    const readout=await h.controller.select({owner:'desktop:21',epoch:0,id:opened.selection.id,destination:'new-window'});
    h.controller.arm({owner:'desktop:21',epoch:0,id:readout.id});
    const id=await h.record();
    h.advance(5000);
    assert.equal(h.controller.getState('desktop:21',0),null);
    const result=await h.final('whisper',id,'确定');
    assert.equal(result.recognitionId,undefined); // 迟到的转写不再换取 proof
    assert.equal(h.executions.length,0);
  }
});

test('A6 main writer records step and millisecond time only, allowing readout-to-microphone gap verification',()=>{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8'),match=source.match(/trace:record=>(\{try\{console.info\('语音交接步骤：[\s\S]*?\}catch\{\}\})/);assert.ok(match);const lines=[],writer=vm.runInNewContext('(record=>'+match[1]+')',{console:{info:v=>lines.push(v)}});
 writer({step:'readout-ended',at:1000,content:'private'});writer({step:'listening',at:1081,token:'private'});assert.deepEqual(lines,['语音交接步骤：readout-ended at=1000','语音交接步骤：listening at=1081']);assert.doesNotMatch(lines.join('\n'),/private/);
});
