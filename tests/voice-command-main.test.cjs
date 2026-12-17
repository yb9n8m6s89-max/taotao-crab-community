'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const ID='12345678-1234-4234-8234-123456789abc';
function fixture(t){
  const {createVoiceCommandDesktop}=require('../src/voice/command-main'),handlers=new Map(),calls=[],power=new EventEmitter(),sender={id:1,epoch:0,isDestroyed:()=>false,send:(...v)=>calls.push(['event',...v])};
  let options,quitting=false;
  const controller={registerFinal:(...v)=>(calls.push(['final',...v]),true),consumeFinal:async v=>(calls.push(['consume',v]),{kind:'ignored',allowChat:true}),confirm:async v=>(calls.push(['confirm',v]),{kind:'ignored'}),arm:v=>(calls.push(['arm',v]),null),cancel:v=>(calls.push(['cancel',v]),true),closeOwner:(...v)=>calls.push(['close',...v]),setPaused:(...v)=>calls.push(['pause',...v]),getState:()=>null,dispose:()=>calls.push(['dispose'])};
  const bridge=createVoiceCommandDesktop({handle:(n,f)=>handlers.set(n,f),getIdentity:s=>s===sender?{owner:'desktop:1',epoch:sender.epoch}:null,getSender:()=>sender,powerMonitor:power,isQuitting:()=>quitting,
    getPlan:()=>null,execute:()=>{},getSettings:()=>({voiceCommandsEnabled:true}),controllerFactory:o=>(options=o,controller)});
  t.after(()=>bridge.dispose());return {bridge,handlers,calls,sender,power,controller,get options(){return options;},quit:()=>quitting=true,invoke:(name,payload,s=sender)=>handlers.get('voice-command:'+name)({sender:s},payload)};
}
test('only successful final ASR handlers receive a fresh main-owned recognition proof',async t=>{
  const h=fixture(t);
  for(const name of ['voice-audio:transcribe','voice-audio:realtime-stop','voice-online:asr-finish']){
    await h.bridge.wrap('voice-audio:begin-listening',async()=>({ready:true}))({sender:h.sender},{});
    if(name!=='voice-audio:transcribe')await h.bridge.wrap(name==='voice-audio:realtime-stop'?'voice-audio:realtime-start':'voice-online:asr-start',async()=>({requestId:ID,phase:'listening'}))({sender:h.sender},{requestId:ID});
    const wrapped=h.bridge.wrap(name,async()=>({requestId:ID,text:'交给 Claude'}));const v=await wrapped({sender:h.sender},{cancel:false,requestId:ID});assert.match(v.recognitionId,/^[a-f0-9-]{36}$/);assert.equal(h.calls.at(-1)[0],'final');assert.equal(h.calls.at(-1)[4],'交给 Claude');
  }
  for(const [name,result,input]of [['voice-audio:realtime-stop',{text:'确定'},{cancel:true}],['voice-audio:transcribe',{error:'failed',text:'确定'},{}],['voice-chat:send',{text:'确定'},{}],['voice-audio:realtime-start',{text:'确定'},{}]]){
    const n=h.calls.length,v=await h.bridge.wrap(name,async()=>result)({sender:h.sender},input);assert.equal(v.recognitionId,undefined);assert.equal(h.calls.length,n);
  }
});
function realFixture(t){
  const {createVoiceCommandDesktop}=require('../src/voice/command-main'),{createVoiceCommands}=require('../src/voice/voice-commands'),{randomUUID}=require('node:crypto');
  const handlers=new Map(),power=new EventEmitter(),sender={id:7,epoch:1,isDestroyed:()=>false,send:()=>{}},plan={id:randomUUID(),revision:1,title:'合成方案',cwd:'/synthetic/project'},calls=[];
  let controller,enabled=true,time=1000;
  const bridge=createVoiceCommandDesktop({handle:(n,f)=>handlers.set(n,f),getIdentity:s=>s===sender?{owner:'desktop:7',epoch:sender.epoch}:null,getSender:()=>sender,getPlan:()=>plan,getSettings:()=>({voiceCommandsEnabled:enabled}),execute:async value=>(calls.push(value),{status:'started'}),powerMonitor:power,now:()=>time,
    controllerFactory:options=>(controller=createVoiceCommands({...options,now:()=>time,setTimer:()=>1,clearTimer:()=>{}}))});
  bridge.start();t.after(()=>bridge.dispose());
  const args={owner:'desktop:7',epoch:1,planId:plan.id,revision:1};
  const run=(name,handler,input={})=>bridge.wrap(name,handler)({sender},input);
  return {bridge,power,sender,plan,calls,args,controller,run,setEnabled:value=>enabled=value,advance:ms=>time+=ms,
    invoke:(name,input)=>handlers.get('voice-command:'+name)({sender},input),
    prepare(target='claude',arm=true){const c=controller.prepare({...args,target});if(arm)controller.arm({...args,id:c.id});return c;},
    async record(kind='whisper'){
      const id=randomUUID();await run('voice-audio:begin-listening',async()=>({ready:true}));
      if(kind!=='whisper')await run(kind==='realtime'?'voice-audio:realtime-start':'voice-online:asr-start',async()=>({requestId:id,phase:'listening'}),{requestId:id});return id;
    },
    final(kind,id,text='确定',work){return run(kind==='whisper'?'voice-audio:transcribe':kind==='realtime'?'voice-audio:realtime-stop':'voice-online:asr-finish',work||(async()=>({requestId:id,text})),kind==='realtime'?{cancel:false}:{requestId:id});},
    consume(result){return handlers.get('voice-command:consume')({sender},{recognitionId:result.recognitionId,planId:plan.id,revision:1});}
  };
}
test('real command controller rejects an old pending ASR final after another target confirmation is armed',async t=>{
  for(const kind of ['whisper','realtime','online']){
    const h=realFixture(t),first=h.prepare(),id=await h.record(kind);let release;
    const pending=h.final(kind,id,'确定',()=>new Promise(r=>release=r));await h.invoke('cancel',{id:first.id});h.prepare('codex');release({requestId:id,text:'确定'});
    const result=await pending;assert.equal(result.recognitionId,undefined);assert.equal(h.calls.length,0);
  }
});
test('recognition begun before a new confirmation cannot bind to it even if finish starts after arm',async t=>{
  for(const kind of ['whisper','realtime','online']){const h=realFixture(t),id=await h.record(kind);h.prepare('codex');const result=await h.final(kind,id);assert.equal(result.recognitionId,undefined);assert.equal(h.calls.length,0);}
});
test('prepared-to-armed transition invalidates an early recording while fresh armed recordings confirm',async t=>{
  const h=realFixture(t),c=h.prepare('claude',false),early=await h.record();h.controller.arm({...h.args,id:c.id});assert.equal((await h.final('whisper',early)).recognitionId,undefined);
  const fresh=await h.record(),result=await h.final('whisper',fresh);assert.equal((await h.consume(result)).kind,'executed');assert.equal(h.calls.length,1);
});
test('ordinary final text from all three capture kinds remains authenticated and can continue into chat',async t=>{
  for(const kind of ['whisper','realtime','online']){const h=realFixture(t),id=await h.record(kind),result=await h.final(kind,id,'讨论普通内容');assert.deepEqual(await h.consume(result),{kind:'ignored',allowChat:true});assert.equal((await h.final(kind,id)).recognitionId,undefined);}
});
test('uncaptured transcribe and start without begin-listening never create a proof',async t=>{
  const h=realFixture(t);h.prepare();assert.equal((await h.final('whisper',ID)).recognitionId,undefined);
  await h.run('voice-audio:realtime-start',async()=>({requestId:ID,phase:'listening'}),{requestId:ID});assert.equal((await h.final('realtime',ID)).recognitionId,undefined);
});
test('mismatched request IDs and repeated concurrent final requests do not multiply proofs',async t=>{
  const {randomUUID}=require('node:crypto');const h=realFixture(t),id=await h.record('online');assert.equal((await h.final('online',randomUUID())).recognitionId,undefined);
  const result=await h.final('online',id,'普通');assert.equal((await h.consume(result)).allowChat,true);
  const next=await h.record('realtime');let release;const gate=new Promise(r=>release=r),a=h.final('realtime',next,'普通',()=>gate),b=h.final('realtime',next,'普通',()=>gate);
  release({requestId:next,text:'普通'});const results=await Promise.all([a,b]);assert.equal(results.filter(v=>v.recognitionId).length,1);
});
test('lock, explicit command cancel, owner close and observed disable revoke capture scopes across awaits',async t=>{
  for(const revoke of ['lock','cancel','close','disable']){
    const h=realFixture(t),id=await h.record();let release;const pending=h.final('whisper',id,'确定',()=>new Promise(r=>release=r));
    if(revoke==='lock'){h.power.emit('lock-screen');h.power.emit('unlock-screen');}
    if(revoke==='cancel')await h.invoke('cancel',{});
    if(revoke==='close')h.bridge.closeOwner(h.sender,1);
    if(revoke==='disable'){h.setEnabled(false);h.bridge.refresh(h.args.owner);h.setEnabled(true);}
    release({requestId:id,text:'确定'});assert.equal((await pending).recognitionId,undefined);
  }
});
test('online branch cancellation allows only same-id Whisper fallback with the original confirmation binding',async t=>{
  for(const revoke of [false,true]){
    const h=realFixture(t),c=h.prepare(),id=await h.record('online');
    await h.run('voice-online:cancel',async()=>({requestId:id,cancelled:true}),{requestId:id});
    if(revoke){await h.invoke('cancel',{id:c.id});h.prepare('codex');}
    assert.equal((await h.final('online',id)).recognitionId,undefined);
    const result=await h.final('whisper',id);
    if(revoke)assert.equal(result.recognitionId,undefined);else{assert.equal((await h.consume(result)).kind,'executed');assert.equal(h.calls[0].target,'claude');}
  }
});
test('a failed online branch may fallback but cannot mint another scope or use another request ID',async t=>{
  const h=realFixture(t),id=await h.record('online');
  await h.final('online',id,'',async()=>({error:'failure'}));await h.run('voice-online:cancel',async()=>({requestId:id,cancelled:true}),{requestId:id});
  assert.equal((await h.final('whisper',ID)).recognitionId,undefined);const result=await h.final('whisper',id,'普通');assert.equal((await h.consume(result)).allowChat,true);
});
test('late begin-listening cannot replace a newer scope, and capture scopes expire within a bounded time',async t=>{
  const h=realFixture(t);let release;const old=h.run('voice-audio:begin-listening',()=>new Promise(r=>release=r));const id=await h.record();release({ready:true});await old;
  assert.equal((await h.consume(await h.final('whisper',id,'普通'))).allowChat,true);
  const expired=await h.record();h.advance(300001);assert.equal((await h.final('whisper',expired)).recognitionId,undefined);
});
test('failed begin or native start cannot create a proof; wrong old cancellation leaves the new capture intact',async t=>{
  const h=realFixture(t);await h.run('voice-audio:begin-listening',async()=>({ready:false}));assert.equal((await h.final('whisper',ID)).recognitionId,undefined);
  await h.run('voice-audio:begin-listening',async()=>({ready:true}));await h.run('voice-audio:realtime-start',async()=>({error:'failure'}),{requestId:ID});assert.equal((await h.final('realtime',ID)).recognitionId,undefined);
  const id=await h.record('realtime');await h.run('voice-audio:cancel',async()=>({cancelled:false}),{requestId:ID});assert.equal((await h.consume(await h.final('realtime',id,'普通'))).allowChat,true);
});
test('same-id online cancellation interrupts its pending final but preserves a single fallback without rebinding',async t=>{
  const h=realFixture(t);h.prepare();const id=await h.record('online');let release;
  const online=h.final('online',id,'确定',()=>new Promise(r=>release=r));await h.run('voice-online:cancel',async()=>({requestId:id,cancelled:true}),{requestId:id});
  const local=await h.final('whisper',id);assert.equal((await h.consume(local)).kind,'executed');release({requestId:id,text:'确定'});assert.equal((await online).recognitionId,undefined);assert.equal(h.calls.length,1);
});
test('the capture map refuses its 33rd live owner without evicting a valid recording, then reclaims expired scopes',async t=>{
  const {createVoiceCommandDesktop}=require('../src/voice/command-main'),senders=new Map();let time=1000;
  const controller={registerFinal:()=>true,getState:()=>null,dispose:()=>{},setPaused:()=>{}};
  const bridge=createVoiceCommandDesktop({handle:()=>{},getIdentity:s=>s&&({owner:'desktop:'+s.id,epoch:0}),getSender:o=>senders.get(o),getSettings:()=>({voiceCommandsEnabled:true}),now:()=>time,controllerFactory:()=>controller});t.after(()=>bridge.dispose());
  for(let id=1;id<=33;id++){const sender={id,isDestroyed:()=>false};senders.set('desktop:'+id,sender);await bridge.wrap('voice-audio:begin-listening',async()=>({ready:true}))({sender},{});}
  const finish=id=>bridge.wrap('voice-audio:transcribe',async()=>({requestId:ID,text:'普通'}))({sender:senders.get('desktop:'+id)},{requestId:ID});
  assert.equal((await finish(33)).recognitionId,undefined);assert.match((await finish(1)).recognitionId,/^[a-f0-9-]{36}$/);time+=300001;
  await bridge.wrap('voice-audio:begin-listening',async()=>({ready:true}))({sender:senders.get('desktop:33')},{});assert.match((await finish(33)).recognitionId,/^[a-f0-9-]{36}$/);
});
test('late ASR after reload cannot register a final proof for the new window generation',async t=>{
  const h=fixture(t);let release;const gate=new Promise(r=>release=r),p=h.bridge.wrap('voice-audio:transcribe',async()=>{await gate;return {text:'确定'};})({sender:h.sender},{});
  h.sender.epoch++;release();assert.equal((await p).recognitionId,undefined);assert.equal(h.calls.length,0);
});
test('command routes reject forged identity and text, and only fixed button confirmation is exposed',async t=>{
  const h=fixture(t);assert.ok((await h.invoke('consume',{recognitionId:ID,text:'确定'})).error);assert.ok((await h.invoke('consume',{recognitionId:ID},{})).error);
  assert.ok((await h.invoke('confirm',{id:ID,source:'voice'})).error);await h.invoke('confirm',{id:ID});assert.deepEqual(h.calls.at(-1),['confirm',{owner:'desktop:1',epoch:0,id:ID,source:'button'}]);
  await h.invoke('consume',{recognitionId:ID,planId:ID,revision:2});assert.deepEqual(h.calls.at(-1),['consume',{owner:'desktop:1',epoch:0,requestId:ID,planId:ID,revision:2}]);
});
test('power pause, owner close and app disposal revoke confirmations and remove listeners',async t=>{
  const h=fixture(t);h.power.getSystemIdleState=()=> 'locked';h.bridge.start();h.power.emit('suspend');h.power.emit('unlock-screen');h.bridge.closeOwner(h.sender,0);
  assert.deepEqual(h.calls.slice(0,4),[['pause','lock',true],['pause','suspend',true],['pause','lock',false],['close','desktop:1',0]]);
  h.bridge.dispose();assert.equal(h.power.listenerCount('lock-screen'),0);h.quit();assert.ok((await h.invoke('arm',{id:ID})).error);
});
test('command event delivery never crosses a stale renderer and arbitrary errors stay private',async t=>{
  const h=fixture(t);h.options.onState({owner:'desktop:1',epoch:1,confirmation:{id:ID}});assert.equal(h.calls.length,0);
  h.options.onState({owner:'desktop:1',epoch:0,confirmation:null});assert.deepEqual(h.calls.at(-1),['event','voice-command:event',{type:'state',state:null}]);
  h.controller.arm=()=>{throw Error('private credential or path');};const v=await h.invoke('arm',{id:ID});assert.ok(v.error);assert.doesNotMatch(JSON.stringify(v),/credential|path/);
});
test('the manual prepare button works with the spoken-command switch off; ASR finals stay gated; items carry updatedAt',async t=>{
  const {createVoiceCommandDesktop}=require('../src/voice/command-main'),{createVoiceCommands}=require('../src/voice/voice-commands'),{randomUUID}=require('node:crypto');
  const handlers=new Map(),calls=[];let enabled=false;
  const sender={id:11,epoch:2,isDestroyed:()=>false,send:()=>{}};
  const plan={id:randomUUID(),revision:1,title:'合成方案',cwd:'/synthetic/project'};
  const bridge=createVoiceCommandDesktop({handle:(n,f)=>handlers.set(n,f),
    getIdentity:s=>s===sender?{owner:'desktop:11',epoch:2}:null,getSender:()=>sender,powerMonitor:new EventEmitter(),
    getPlan:()=>plan,execute:async value=>(calls.push(value),{status:'started'}),
    getSettings:()=>({voiceCommandsEnabled:enabled}),
    ensurePlan:async()=>({planId:plan.id,revision:plan.revision,created:false}),
    listDestinations:async()=>[{sessionId:'conv-1',title:'最近的对话',cwd:'/synthetic/project',updatedAt:1690000000000,busy:false,permissionMode:'default'}],
    resolveDestination:async()=>({sessionId:'conv-1',permissionMode:'default',busy:false}),
    controllerFactory:o=>createVoiceCommands(o)});
  t.after(()=>bridge.dispose());
  const invoke=(name,input)=>handlers.get('voice-command:'+name)({sender},input);
  // 用嘴下令已关：手动「发给 Claude」按钮仍能走同一确认链
  const prepared=await invoke('prepare',{target:'claude'});
  assert.equal(prepared.kind,'destination');assert.equal(prepared.selection.phase,'selecting');
  const item=prepared.selection.items[1];
  assert.equal(item.kind,'existing-session');assert.equal(item.updatedAt,1690000000000); // 最后活动时间进 DTO
  assert.equal(prepared.selection.items[0].kind,'new-window'); // 新建默认排第一（预选）
  const selected=await invoke('select',{id:prepared.selection.id,destination:'existing-session',sessionId:'conv-1'});
  assert.equal(selected.phase,'prepared');assert.equal(selected.destination,'existing-session');
  const armed=await invoke('arm',{id:selected.id});
  assert.equal(armed.phase,'armed');
  const executed=await invoke('confirm',{id:selected.id});
  assert.equal(executed.kind,'executed');assert.equal(calls.length,1);
  assert.equal(calls[0].destination,'existing-session');assert.equal(calls[0].sessionId,'conv-1');
  // ASR finals 在开关关闭时依旧被禁：可信转写拿不到 proof，也不能触发执行
  const run=(name,handler,input={})=>bridge.wrap(name,handler)({sender},input);
  const id=randomUUID();
  await run('voice-audio:begin-listening',async()=>({ready:true}));
  const final=await run('voice-audio:transcribe',async()=>({requestId:id,text:'交给 Claude'}),{requestId:id});
  assert.equal(final.recognitionId,undefined);assert.equal(calls.length,1);
  // 开关恢复后同样的链路能拿到 proof（对照，证明不是测试写错）
  enabled=true;
  const run2=(name,handler,input={})=>bridge.wrap(name,handler)({sender},input);
  const id2=randomUUID();
  await run2('voice-audio:begin-listening',async()=>({ready:true}));
  const final2=await run2('voice-audio:transcribe',async()=>({requestId:id2,text:'交给 Claude'}),{requestId:id2});
  assert.match(final2.recognitionId,/^[a-f0-9-]{36}$/);
});
test('destinationMode preselects new-window, ask requires explicit choice, and spoken 确定 never executes directly',async t=>{
  const {createVoiceCommandDesktop}=require('../src/voice/command-main'),{createVoiceCommands}=require('../src/voice/voice-commands'),{randomUUID}=require('node:crypto');
  const build=(t2,{destinationMode='new-window',voiceExecutionMode='acceptEdits',globalPermissionMode='acceptEdits'}={})=>{
    const handlers=new Map(),calls=[];let enabled=true;
    const sender={id:13,epoch:1,isDestroyed:()=>false,send:()=>{}};
    const plan={id:randomUUID(),revision:1,title:'合成方案',cwd:'/synthetic/project'};
    const bridge=createVoiceCommandDesktop({handle:(n,f)=>handlers.set(n,f),
      getIdentity:s=>s===sender?{owner:'desktop:13',epoch:1}:null,getSender:()=>sender,powerMonitor:new EventEmitter(),
      getPlan:()=>plan,execute:async value=>(calls.push(value),{status:'started'}),
      getSettings:()=>({voiceCommandsEnabled:enabled,destinationMode,voiceExecutionMode,globalPermissionMode}),
      ensurePlan:async()=>({planId:plan.id,revision:plan.revision,created:false}),
      listDestinations:async()=>[{sessionId:'conv-1',title:'最近的对话',cwd:'/synthetic/project',updatedAt:1690000000000,busy:false,permissionMode:'default'}],
      resolveDestination:async()=>({sessionId:'conv-1',permissionMode:'default',busy:false}),
      controllerFactory:o=>createVoiceCommands(o)});
    t2.after(()=>bridge.dispose());
    const invoke=(name,input)=>handlers.get('voice-command:'+name)({sender},input);
    const run=(name,handler,input)=>bridge.wrap(name,handler)({sender},input);
    return {bridge,invoke,run,calls};
  };
  // 默认 destinationMode=new-window：DTO 预选新建；口头「确定」不能替桃桃选，
  // 只复述选择问题；明确的「新建」才推进到朗读确认
  {
    const h=build(t);
    const prepared=await h.invoke('prepare',{target:'claude'});
    assert.equal(prepared.selection.defaultDestination,'new-window');
    const id=randomUUID();
    await h.run('voice-audio:begin-listening',async()=>({ready:true}),{});
    const final=await h.run('voice-audio:transcribe',async()=>({requestId:id,text:'确定'}),{requestId:id});
    const consume=await h.invoke('consume',{recognitionId:final.recognitionId});
    assert.equal(consume.kind,'destination'); // 复述，不采纳含糊的确定
    assert.equal(consume.selection.phase,'selecting');assert.equal(consume.selection.turn,1);
    assert.equal(h.calls.length,0); // 绝不直接执行
    const id2=randomUUID();
    await h.run('voice-audio:begin-listening',async()=>({ready:true}),{});
    const final2=await h.run('voice-audio:transcribe',async()=>({requestId:id2,text:'新建'}),{requestId:id2});
    const chosen=await h.invoke('consume',{recognitionId:final2.recognitionId});
    assert.equal(chosen.kind,'confirmation-selected');
    assert.equal(chosen.confirmation.phase,'prepared');
    assert.equal(chosen.confirmation.destination,'new-window');
    assert.equal(chosen.confirmation.turn,1);
    const armed=await h.invoke('arm',{id:chosen.confirmation.id});
    const executed=await h.invoke('confirm',{id:armed.id});
    assert.equal(executed.kind,'executed');assert.equal(h.calls.length,1);
  }
  // destinationMode=ask：无预选，口头「确定」同样只复述；必须明确选择
  {
    const h=build(t,{destinationMode:'ask'});
    const prepared=await h.invoke('prepare',{target:'claude'});
    assert.equal(prepared.selection.defaultDestination,null);
    const id=randomUUID();
    await h.run('voice-audio:begin-listening',async()=>({ready:true}),{});
    const final=await h.run('voice-audio:transcribe',async()=>({requestId:id,text:'确定'}),{requestId:id});
    const consume=await h.invoke('consume',{recognitionId:final.recognitionId});
    assert.equal(consume.kind,'destination'); // ask 也复述，绝不猜
    assert.equal(consume.selection.turn,1);
    const selected=await h.invoke('select',{id:prepared.selection.id,destination:'existing-session',sessionId:'conv-1'});
    assert.equal(selected.phase,'prepared');assert.equal(h.calls.length,0);
    // follow-global + 全局 bypass：新窗口预览 riskConfirm=true，口头确定不放行，按钮走 native 对话框
    const h2=build(t,{voiceExecutionMode:'follow-global',globalPermissionMode:'bypassPermissions'});
    const prepared2=await h2.invoke('prepare',{target:'claude'});
    const selected2=await h2.invoke('select',{id:prepared2.selection.id,destination:'new-window'});
    assert.equal(selected2.riskConfirm,true);
    assert.equal(h2.calls.length,0);
  }
});
test('intent review budget is per owner per minute, cleared on closeOwner and bounded overall',async t=>{
  const {createVoiceCommandDesktop}=require('../src/voice/command-main'),{createVoiceCommands}=require('../src/voice/voice-commands'),{randomUUID}=require('node:crypto');
  const handlers=new Map();let classified=0,time=1000;
  const makeSender=id=>({id,epoch:0,isDestroyed:()=>false,send:()=>{}});
  const senders=new Map();
  const bridge=createVoiceCommandDesktop({handle:(n,f)=>handlers.set(n,f),
    getIdentity:s=>s&&senders.has(s.id)?{owner:'desktop:'+s.id,epoch:0}:null,
    getSender:owner=>senders.get(Number(owner.slice(8)))||null,powerMonitor:new EventEmitter(),
    getPlan:()=>null,execute:()=>{throw Error('must not execute');},getSettings:()=>({voiceCommandsEnabled:true}),
    classifyIntent:async()=>{classified++;return true;},now:()=>time,
    controllerFactory:o=>createVoiceCommands(o)});
  t.after(()=>bridge.dispose());
  const ambiguous='照这个做一遍';
  const capture=sender=>{
    senders.set(sender.id,sender);
    return (async()=>{
      const id=randomUUID();
      await bridge.wrap('voice-audio:begin-listening',async()=>({ready:true}))({sender},{});
      const final=await bridge.wrap('voice-audio:transcribe',async()=>({requestId:id,text:ambiguous}))({sender},{requestId:id});
      return final.recognitionId;
    })();
  };
  const a=makeSender(21),b=makeSender(22);
  const proofs=[];
  for(let i=0;i<10;i++)proofs.push(await capture(a)); // 单 owner 预算 8/min
  assert.equal(classified,8);
  for(let i=0;i<3;i++)proofs.push(await capture(b)); // 另一 owner 有独立预算
  assert.equal(classified,11);
  time+=60001;proofs.push(await capture(a)); // 过窗口后预算刷新
  assert.equal(classified,12);
  bridge.closeOwner(makeSender(21),0); // 关闭 owner 清理预算：重新打开后立刻可用
  time+=1;classified=0;
  const c=makeSender(21);proofs.push(await capture(c));
  assert.equal(classified,1);
  assert.ok(proofs.every(p=>typeof p==='string'));
});

test('stopping whole-utterance interrupt transcription revokes late execution proofs',async t=>{
  const h=realFixture(t),id=await h.record();let release;
  const pending=h.run('voice-interrupt:transcribe',()=>new Promise(r=>release=r),{requestId:id});
  await h.run('voice-interrupt:stop',async()=>({stopped:true}),{});
  release({requestId:id,text:'确定'});assert.equal((await pending).recognitionId,undefined);
});

test('11.2 interrupt transcript overlapping the spoken reply cannot create a handoff proof',async t=>{
  const h=realFixture(t);await h.run('voice-audio:synthesize',async()=>({spokenText:'我建议把这个方案交给Claude去做'}));
  const id=await h.record();const result=await h.run('voice-interrupt:transcribe',async()=>({requestId:id,text:'把这个方案交给Claude去做'}),{requestId:id});
  assert.equal(result.recognitionId,undefined);assert.equal(h.calls.length,0);
  const fresh=await h.record();const other=await h.run('voice-interrupt:transcribe',async()=>({requestId:fresh,text:'请帮我新建一个斗地主交给Claude去做'}),{requestId:fresh});assert.ok(other.recognitionId);
});

test('in-flight audio captured in selecting turn 0 cannot mint a proof after a reask; a fresh capture can',async t=>{
  const {createVoiceCommandDesktop}=require('../src/voice/command-main'),{createVoiceCommands}=require('../src/voice/voice-commands'),{randomUUID}=require('node:crypto');
  const handlers=new Map(),calls=[];let controller;
  const sender={id:15,epoch:1,isDestroyed:()=>false,send:()=>{}};
  const plan={id:randomUUID(),revision:1,title:'合成方案',cwd:'/synthetic/project'};
  const bridge=createVoiceCommandDesktop({handle:(n,f)=>handlers.set(n,f),
    getIdentity:s=>s===sender?{owner:'desktop:15',epoch:1}:null,getSender:()=>sender,powerMonitor:new EventEmitter(),
    getPlan:()=>plan,execute:async value=>(calls.push(value),{status:'started'}),
    getSettings:()=>({voiceCommandsEnabled:true}),
    ensurePlan:async()=>({planId:plan.id,revision:1,created:false}),
    listDestinations:async()=>[{sessionId:'conv-1',title:'最近的对话',cwd:'/synthetic/project',busy:false,permissionMode:'default'}],
    resolveDestination:async()=>({sessionId:'conv-1',permissionMode:'default',busy:false}),
    controllerFactory:o=>(controller=createVoiceCommands(o))});
  t.after(()=>bridge.dispose());
  const invoke=(name,input)=>handlers.get('voice-command:'+name)({sender},input);
  const run=(name,handler,input={})=>bridge.wrap(name,handler)({sender},input);
  const prepared=await invoke('prepare',{target:'claude'});
  assert.equal(prepared.kind,'destination');assert.equal(prepared.selection.turn,0);
  // turn0 期间的在途录音
  const id=randomUUID();
  await run('voice-audio:begin-listening',async()=>({ready:true}));
  let release;const pending=run('voice-audio:transcribe',()=>new Promise(r=>release=r),{requestId:id});
  // 复述一轮（turn0→turn1）之后，早先的在途结果不得换取 proof
  const rid=randomUUID();
  assert.equal(controller.registerFinal('desktop:15',1,rid,'随便'),true);
  const reasked=await invoke('consume',{recognitionId:rid});
  assert.equal(reasked.kind,'destination');assert.equal(reasked.selection.turn,1);
  release({requestId:id,text:'第一个'});
  assert.equal((await pending).recognitionId,undefined);
  assert.equal(calls.length,0);
  // 全新录音在 turn1 照常工作
  const id2=randomUUID();
  await run('voice-audio:begin-listening',async()=>({ready:true}));
  const final2=await run('voice-audio:transcribe',async()=>({requestId:id2,text:'第一个'}),{requestId:id2});
  assert.match(final2.recognitionId,/^[a-f0-9-]{36}$/);
  const chosen=await invoke('consume',{recognitionId:final2.recognitionId});
  assert.equal(chosen.kind,'confirmation-selected');assert.equal(chosen.confirmation.turn,1);
  assert.equal(calls.length,0);
});

test('in-flight armed audio cannot confirm after a reask rearm; fresh speech executes once',async t=>{
  const h=realFixture(t),c=h.prepare();
  h.controller.arm({...h.args,id:c.id});
  const id=await h.record();let release;
  const pending=h.final('whisper',id,'确定',()=>new Promise(r=>release=r));
  const {randomUUID}=require('node:crypto');const rid=randomUUID();
  assert.equal(h.controller.registerFinal(h.args.owner,h.args.epoch,rid,'随便'),true);
  assert.equal((await h.controller.consumeFinal({...h.args,requestId:rid})).kind,'confirmation-selected'); // 复述 → prepared turn1
  release({requestId:id,text:'确定'});
  assert.equal((await pending).recognitionId,undefined);assert.equal(h.calls.length,0);
  h.controller.arm({...h.args,id:c.id}); // turn1 重新武装
  const fresh=await h.record();const result=await h.final('whisper',fresh);
  assert.equal((await h.consume(result)).kind,'executed');assert.equal(h.calls.length,1);
});
