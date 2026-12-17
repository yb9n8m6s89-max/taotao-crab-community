'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {createVoiceCommands}=require('../src/voice/voice-commands');

function fixture(overrides={}){
  let now=1000,enabled=true,current=true,ensureCalls=0;
  const timers=new Set(),events=[],calls=[],owner='desktop:7',epoch=3;
  const plan={id:crypto.randomUUID(),revision:1,title:'合成方案',cwd:'/synthetic/project'};
  const destinations=[{sessionId:'session-a',title:'最近的对话',cwd:'/synthetic/project',updatedAt:900,permissionMode:'acceptEdits',busy:false}];
  const api=createVoiceCommands({
    getPlan:()=>({...plan}),getSettings:()=>({voiceCommandsEnabled:enabled}),isCurrentOwner:(who,e)=>current&&who===owner&&e===epoch,
    execute:async args=>{calls.push(args);return {status:'started',executionId:crypto.randomUUID()};},
    ensurePlan:async()=>{ensureCalls++;return {planId:plan.id,revision:plan.revision,created:true};},
    listDestinations:async()=>destinations,
    resolveDestination:async({sessionId})=>destinations.find(item=>item.sessionId===sessionId)||null,
    now:()=>now,setTimer:(fn,ms)=>{const timer={fn,at:now+ms};timers.add(timer);return timer;},clearTimer:timer=>timers.delete(timer),onState:event=>events.push(event),
    ...overrides});
  const request={owner,epoch,planId:plan.id,revision:1};
  return {api,owner,epoch,plan,destinations,request,calls,events,get ensureCalls(){return ensureCalls;},
    setEnabled:value=>enabled=value,setCurrent:value=>current=value,
    advance(ms){now+=ms;for(const timer of [...timers])if(timer.at<=now){timers.delete(timer);timer.fn();}},
    async final(text,extra={}){const requestId=crypto.randomUUID();assert.equal(api.registerFinal(owner,epoch,requestId,text),true);return api.consumeFinal({...request,...extra,requestId});}};
}
const selectNew=(h,id)=>h.api.select({...h.request,id,destination:'new-window'});
const selectExisting=(h,id,sessionId='session-a')=>h.api.select({...h.request,id,destination:'existing-session',sessionId});

test('no card yet: the spoken handoff creates the plan, then asks where to send it',async()=>{
  const h=fixture(),out=await h.final('帮我发给cloud的去执行',{planId:undefined,revision:undefined});
  assert.equal(h.ensureCalls,1);assert.equal(out.kind,'destination');assert.equal(out.created,true);
  const selection=out.selection;
  assert.equal(selection.phase,'selecting');assert.equal(selection.items[0].kind,'new-window');assert.equal(selection.items[1].sessionId,'session-a');assert.equal(h.calls.length,0);
  // 12.2：选择阶段允许 arm——只是开始 5 秒等待，不产生执行；阶段保持 selecting。
  const armed=h.api.arm({...h.request,id:selection.id});
  assert.equal(armed.phase,'selecting');assert.equal(armed.deadline,6000);
  assert.equal(h.calls.length,0);
});
test('choosing the default new window reads it back, arms five seconds and executes once',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  const prepared=await selectNew(h,selection.id);
  assert.equal(prepared.phase,'prepared');assert.equal(prepared.deadline,null);assert.match(prepared.prompt,/新建窗口/);
  const armed=h.api.arm({...h.request,id:selection.id});assert.equal(armed.phase,'armed');assert.equal(armed.deadline,6000);
  h.advance(1000,false);
  const done=await h.api.confirm({...h.request,id:selection.id,source:'button'});
  assert.equal(done.kind,'executed');assert.deepEqual(h.calls,[{owner:h.owner,epoch:h.epoch,planId:h.plan.id,revision:1,target:'claude'}]);
  assert.equal((await h.api.confirm({...h.request,id:selection.id,source:'button'})).kind,'ignored');assert.equal(h.calls.length,1);
});
test('an existing conversation is reached only through the chosen session id',async()=>{
  const h=fixture(),selection=(await h.final('发给克劳德去执行')).selection;
  const prepared=await selectExisting(h,selection.id);
  assert.equal(prepared.destination,'existing-session');assert.equal(prepared.sessionId,'session-a');assert.match(prepared.prompt,/最近的对话/);
  h.api.arm({...h.request,id:selection.id});
  await h.api.confirm({...h.request,id:selection.id,source:'button'});
  assert.deepEqual(h.calls,[{owner:h.owner,epoch:h.epoch,planId:h.plan.id,revision:1,target:'claude',destination:'existing-session',sessionId:'session-a'}]);
});
test('spoken 新建/第一个/第二个/取消 drive the same picker as the mouse',async()=>{
  let h=fixture(),selection=(await h.final('交给 Claude')).selection;
  let out=await h.final('第一个');
  assert.equal(out.kind,'confirmation-selected');assert.equal(out.confirmation.destination,'new-window');assert.equal(h.calls.length,0);

  h=fixture();selection=(await h.final('交给 Claude')).selection;
  out=await h.final('新建');
  assert.equal(out.confirmation.destination,'new-window');

  h=fixture();selection=(await h.final('交给 Claude')).selection;
  out=await h.final('第二个');
  assert.equal(out.confirmation.destination,'existing-session');assert.equal(out.confirmation.sessionId,'session-a');

  h=fixture();selection=(await h.final('交给 Claude')).selection;
  out=await h.final('取消');
  assert.deepEqual(out,{kind:'action',action:'cancel'});assert.equal(h.api.getState(h.owner,h.epoch),null);
  assert.equal((await h.api.select({...h.request,id:selection.id,destination:'new-window'})),null);
});
test('a spoken pick is bound to the selection it was recorded for, not a newer one',async()=>{
  const h=fixture(),first=(await h.final('交给 Claude')).selection;
  const requestId=crypto.randomUUID();assert.equal(h.api.registerFinal(h.owner,h.epoch,requestId,'第一个'),true);
  const second=(await h.final('交给 Claude')).selection;
  assert.notEqual(second.id,first.id);
  assert.deepEqual(await h.api.consumeFinal({...h.request,requestId}),{kind:'ignored',allowChat:false});
  assert.equal(h.api.getState(h.owner,h.epoch).phase,'selecting');
});
test('a busy existing conversation is refused before any readout',async()=>{
  const h=fixture();
  h.destinations[0].busy=true;
  const selection=(await h.final('交给 Claude')).selection;
  await assert.rejects(selectExisting(h,selection.id),error=>error.code==='VOICE_COMMAND_BUSY');
  assert.equal(h.calls.length,0);
  h.destinations[0].busy=false;
  const overridden=fixture({resolveDestination:async()=>({sessionId:'session-a',busy:true,permissionMode:'acceptEdits'})});
  const next=(await overridden.final('交给 Claude')).selection;
  await assert.rejects(selectExisting(overridden,next.id),error=>error.code==='VOICE_COMMAND_BUSY');
  assert.equal(overridden.calls.length,0);
});
test('an existing bypassPermissions conversation cannot be confirmed by voice, only by button',async()=>{
  const h=fixture({resolveDestination:async()=>({sessionId:'session-a',busy:false,permissionMode:'bypassPermissions'})});
  const selection=(await h.final('交给 Claude')).selection;
  const prepared=await selectExisting(h,selection.id);
  assert.equal(prepared.riskConfirm,true);
  h.api.arm({...h.request,id:selection.id});
  assert.deepEqual(await h.final('确定'),{kind:'ignored',allowChat:false});assert.equal(h.calls.length,0);
  const done=await h.api.confirm({...h.request,id:selection.id,source:'button'});
  assert.equal(done.kind,'executed');assert.equal(h.calls[0].destination,'existing-session');assert.equal(h.calls[0].sessionId,'session-a');
});
test('expiry, identity changes and plan edits invalidate an unprepared selection',async()=>{
  for(const change of ['expiry','owner','revision','title']){
    const h=fixture(),selection=(await h.final('交给 Claude')).selection;
    if(change==='expiry')h.advance(180000);
    if(change==='owner')h.setCurrent(false);
    if(change==='revision')h.plan.revision++;
    if(change==='title')h.plan.title+='-changed';
    assert.equal(await selectNew(h,selection.id),null,change);
    assert.equal(h.api.arm({...h.request,id:selection.id}),null,change);
    assert.equal(h.calls.length,0,change);
  }
});
test('wrong owner or epoch cannot pick a destination for someone else',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  for(const change of [{owner:'desktop:8'},{epoch:4}]){
    assert.equal(await h.api.select({...h.request,...change,id:selection.id,destination:'new-window'}),null);
    assert.equal(h.api.getState(h.owner,h.epoch).id,selection.id);
  }
  assert.equal(h.calls.length,0);
});
test('disabling commands or closing the owner revokes a live selection',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  h.setEnabled(false);assert.equal(await selectNew(h,selection.id),null);h.setEnabled(true);
  const next=(await h.final('交给 Claude')).selection;
  h.api.closeOwner(h.owner,h.epoch);
  assert.equal(await selectNew(h,next.id),null);assert.equal(h.calls.length,0);
});
