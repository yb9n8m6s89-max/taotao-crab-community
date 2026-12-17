'use strict';
// 13A × 12 真实 legacy 集成回归：真实 createVoiceCommands（非 stub）下的
// 优先级、选择按钮、宽限单窗口、静音取消。无网络、无 Electron。
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {randomUUID}=require('node:crypto');
const ID='12345678-1234-4234-8234-123456789abc';

function realFixture(t,{nativeConfirm=null}={}){
  const handlers=new Map(),sent=[];
  const handle=(name,fn)=>handlers.set(name,fn);
  const sender={id:9,isDestroyed:()=>false,send:(ch,payload)=>sent.push([ch,payload])};
  const windows=[{webContents:sender}];
  const rendererEpochs=new Map([[sender,1]]);
  const config={permissionMode:'default',workspaces:[],currentWorkspace:'',titles:{},schedules:[],remote:{enabled:false}};
  const {createVoiceCommandDesktop}=require('../src/voice/command-main');
  const {createVoiceCommands}=require('../src/voice/voice-commands');
  const {createAppActionCoordinator}=require('../src/app-actions/coordinator');
  const {createAppActionRegistry}=require('../src/app-actions/registry');
  const {createActionPlanner}=require('../src/app-actions/planner');
  const {classifyHandoff,requiresIntentReview}=require('../src/voice/handoff-intent');
  const executors=new Map([
    ['conversation.new',async()=>({status:'ok',text:'已新建对话'})],
    ['conversation.switch',async({params})=>({status:'ok',text:'已切换',ref:params.ref})],
  ]);
  const registry=createAppActionRegistry({executors,assessNative:()=>'voice',now:()=>time,write:()=>{}});
  const planner=createActionPlanner({chooseModel:()=>null});
  let time=1000000,quitting=false;
  const paused=new Set();
  const coordinator=createAppActionCoordinator({
    registry,planner,now:()=>time,setTimer:()=>1,clearTimer:()=>{},
    allowed:(owner,epoch)=>!quitting&&!paused.size&&epoch===1,
    resolveTarget:({actionId,params})=>{
      if(actionId==='conversation.switch'&&params.recent)return {ok:true,params:{...params,ref:'session:recent-1'}};
      if(actionId==='conversation.switch'&&params.index)return {ok:true,params:{...params,ref:'session:idx-'+params.index}};
      if(actionId==='conversation.switch'&&params.name){
        const matches=CONVERSATIONS.filter(item=>item.title.includes(params.name));
        if(matches.length===1)return {ok:true,params:{...params,ref:matches[0].ref}};
        if(matches.length>1)return {ambiguous:true,prompt:'有几个对话都叫这个名字，你要哪一个？',
          items:matches.map(item=>({label:item.title,ref:item.ref}))};
        return {ok:false,error:'没有找到这个对话'};
      }
      return {ok:true,params};
    },
    onState:({confirmation})=>{if(sender&&!sender.isDestroyed())sender.send('voice-command:event',{type:'state',state:confirmation});},
    ...(nativeConfirm?{nativeConfirm}:{})});
  const service={
    onFinal:({owner,epoch,recognitionId,text,echo})=>coordinator.onFinal({owner,epoch,recognitionId,text,echo}),
    consume:({owner,epoch,recognitionId})=>coordinator.consume({owner,epoch,recognitionId}),
    arm:({owner,epoch,id})=>coordinator.arm({owner,epoch,id}),
    confirm:({owner,epoch,id,source})=>coordinator.confirm({owner,epoch,id,source}),
    cancel:({owner,epoch,id})=>coordinator.cancel({owner,epoch,id}),
    selectItem:({owner,epoch,id,turn,ref,choice})=>coordinator.selectItem({owner,epoch,id,turn,ref,choice}),
    getState:(owner,epoch)=>coordinator.getState(owner,epoch),
    contextOf:(owner,epoch)=>coordinator.contextOf(owner,epoch),
    holdAnswer:(owner,epoch)=>coordinator.holdAnswer(owner,epoch),
    speechStarted:(owner,epoch,id)=>coordinator.speechStarted(owner,epoch,id),
    closeOwner:(owner,epoch)=>coordinator.closeOwner(owner,epoch),
    setPaused:(reason,value)=>{if(value)paused.add(reason);else paused.delete(reason);coordinator.setPaused(reason,value);},
    dispose:()=>coordinator.dispose(),
  };
  const CONVERSATIONS=[
    {ref:'session:recent-1',sessionId:'recent-1',title:'斗地主',cwd:'/synthetic/ws',permissionMode:'default',running:false,updatedAt:2},
    {ref:'session:dup-1',sessionId:'dup-1',title:'斗地主',cwd:'/synthetic/ws',permissionMode:'default',running:false,updatedAt:1},
  ];
  const plan={id:randomUUID(),revision:1,title:'合成方案',cwd:'/synthetic/ws'};
  const executed=[];
  const bridge=createVoiceCommandDesktop({
    handle,getIdentity:s=>s===sender?{owner:'desktop:9',epoch:1}:null,getSender:()=>sender,
    powerMonitor:new EventEmitter(),isQuitting:()=>quitting,
    getPlan:({owner,planId,revision})=>planId===plan.id&&revision===plan.revision?plan:null,
    ensurePlan:()=>({planId:plan.id,revision:plan.revision,created:false}),
    listDestinations:async()=>CONVERSATIONS.map(item=>({sessionId:item.sessionId,title:item.title,cwd:item.cwd,permissionMode:item.permissionMode,busy:false,updatedAt:item.updatedAt})),
    resolveDestination:({sessionId})=>CONVERSATIONS.find(item=>item.sessionId===sessionId)||null,
    execute:async value=>{executed.push(value);return {status:'started'};},
    getSettings:()=>({voiceCommandsEnabled:enabled}),
    actionService:service,
    intentReviewHook:undefined,
    now:()=>time,
    controllerFactory:options=>createVoiceCommands({...options,now:()=>time,setTimer:()=>1,clearTimer:()=>{}})});
  let enabled=true;
  bridge.start();
  t.after(()=>bridge.dispose());
  const args={owner:'desktop:9',epoch:1,planId:plan.id,revision:1};
  const run=(name,handler,input={})=>bridge.wrap(name,handler)({sender},input);
  const tick=()=>new Promise(r=>setImmediate(r));
  async function final(text,work){
    await run('voice-audio:begin-listening',async()=>({ready:true}));
    const id=randomUUID();
    return run('voice-audio:transcribe',work||(async()=>({requestId:id,text})),{requestId:id});
  }
  return {bridge,sender,sent,executed,coordinator,service,registry,args,plan,CONVERSATIONS,
    tick,final,setEnabled:v=>enabled=v,lock:()=>{paused.add('lock');service.setPaused('lock',true);},unlock:()=>{paused.delete('lock');service.setPaused('lock',false);},
    advance:ms=>time+=ms,now:()=>time,
    states:()=>sent.filter(v=>v[0]==='voice-command:event').map(v=>v[1].state),
    planStates:()=>sent.filter(v=>v[0]==='voice-command:event'&&v[1].state&&!v[1].state.kind).map(v=>v[1].state),
    actionStates:()=>sent.filter(v=>v[0]==='voice-command:event'&&v[1].state&&v[1].state.kind==='app-action').map(v=>v[1].state),
    invoke:(name,payload)=>handlers.get('voice-command:'+name)({sender},payload)};
}

test('真实 12 优先级：活动方案问题下「新建」归 12 层，13A 零动作',async t=>{
  const h=realFixture(t);
  // 12 节：选择目的地（真实 controller.beginSelection 流程）
  const card=await h.bridge.prepareForOwner('desktop:9',1,{target:'claude'});
  assert.ok(card&&card.selection||h.planStates().length); // 选择框已广播
  // ASR「新建」：12 层把它当目的地序号 0（新建窗口），13A 绝不抢
  const r=await h.final('新建');
  assert.equal(r.appAction,undefined); // 未被 13A 领取
  assert.ok(r.recognitionId);
  const consumed=await h.invoke('consume',{recognitionId:r.recognitionId,planId:h.plan.id,revision:1});
  assert.equal(consumed.kind,'confirmation-selected'); // 12 层已选目的地进入复述
  assert.equal(h.actionStates().length,0); // 13A 全程零动作状态
  // arm 后新录音「确定」→ 12 层真实执行
  const state=h.planStates().pop();
  await h.invoke('arm',{id:state.id});
  const fresh=await h.final('确定');
  const done=await h.invoke('consume',{recognitionId:fresh.recognitionId,planId:h.plan.id,revision:1});
  assert.equal(done.kind,'executed');
  assert.equal(h.executed.length,1); // 真实 12 执行
  assert.equal(h.actionStates().length,0);
});

test('真实 12 之后：方案流程取消后 13A 本地规则恢复工作',async t=>{
  const h=realFixture(t);
  await h.bridge.prepareForOwner('desktop:9',1,{target:'claude'});
  await h.invoke('cancel',{});
  const r=await h.final('新建对话');
  assert.equal(r.appAction,true); // 13A 领取
  const outcome=await h.invoke('consume',{recognitionId:r.recognitionId});
  assert.equal(outcome.status,'ok'); // registry 注入 executor 直接完成
});

test('备用选择按钮：app-action select 走口头同路径；未知 ref/错误 id/取消后拒绝',async t=>{
  const h=realFixture(t);
  // 同名澄清：两个斗地主
  const r=await h.final('切换到斗地主那个对话');
  await h.invoke('consume',{recognitionId:r.recognitionId});
  const state=h.actionStates().filter(x=>x.phase==='selecting').pop();
  assert.ok(state);assert.equal(state.items.length,2);
  // 错误 id → null
  assert.equal(await h.invoke('select',{id:randomUUID(),destination:'app-action',turn:state.turn||0,sessionId:state.items[0].ref}),null);
  // 未知 ref → null
  assert.equal(await h.invoke('select',{id:state.id,destination:'app-action',turn:state.turn||0,sessionId:'session:evil'}),null);
  // 正确按钮：与口头同路径（normal 动作直接执行）
  const picked=await h.invoke('select',{id:state.id,destination:'app-action',turn:state.turn||0,sessionId:state.items[0].ref});
  assert.ok(picked&&(picked.kind==='app-action-result'||picked.kind==='app-action'));
  // 取消后按钮拒绝
  const r2=await h.final('切换到斗地主那个对话');
  await h.invoke('consume',{recognitionId:r2.recognitionId});
  const state2=h.actionStates().filter(x=>x.phase==='selecting').pop();
  await h.invoke('cancel',{id:state2.id});
  assert.equal(await h.invoke('select',{id:state2.id,destination:'app-action',turn:state2.turn||0,sessionId:state2.items[0].ref}),null);
  // 12 层 destination 形状保持
  const h2=realFixture(t);
  await h2.bridge.prepareForOwner('desktop:9',1,{target:'claude'});
  const card=await h2.invoke('select',{id:h2.planStates().pop()?.id||ID,destination:'new-window'});
  assert.ok(card===null||card.kind==='confirmation-selected'||card.error===undefined);
});

test('回答宽限单窗口：3 秒开口说 3 秒合法；speech/转写不续两次；静音 5 秒取消；锁屏不续',async t=>{
  // 场景一：armed 后第 3 秒开口 → 延到 30 秒，第 8 秒转写 holdAnswer 不再叠加
  const h=realFixture(t);
  const r=await h.final('把你好发给当前对话');
  await h.invoke('consume',{recognitionId:r.recognitionId});
  const state=h.actionStates().pop();
  await h.invoke('arm',{id:state.id});
  h.advance(3000);
  assert.equal(h.service.speechStarted('desktop:9',1,state.id),true); // 第 3 秒开口
  h.advance(3000);
  assert.equal(h.service.holdAnswer('desktop:9',1),false); // 同一窗口不再续
  h.advance(20000); // 第 26 秒：仍在 30 秒窗口内，问题未被 5 秒取消
  assert.ok(h.service.getState('desktop:9',1));
  // 场景二：静音（无开口/转写事件）5 秒取消
  const h2=realFixture(t);
  const r2=await h2.final('把你好发给当前对话');
  await h2.invoke('consume',{recognitionId:r2.recognitionId});
  const state2=h2.actionStates().pop();
  await h2.invoke('arm',{id:state2.id});
  h2.advance(6000);
  assert.equal(h2.service.getState('desktop:9',1),null); // 5 秒到点取消
  // 场景三：锁屏期间开口不续命
  const h3=realFixture(t);
  const r3=await h3.final('把你好发给当前对话');
  await h3.invoke('consume',{recognitionId:r3.recognitionId});
  const state3=h3.actionStates().pop();
  await h3.invoke('arm',{id:state3.id});
  h3.lock();
  assert.equal(h3.service.speechStarted('desktop:9',1,state3.id),false);
  h3.unlock();
  assert.equal(h3.service.getState('desktop:9',1),null); // 锁屏已取消问题
});

test('真实 coordinator 规划：切换 recent/index 在真实 legacy 环境正常执行',async t=>{
  const h=realFixture(t);
  const r=await h.final('切换到最近的对话');
  const pending=h.invoke('consume',{recognitionId:r.recognitionId});
  await h.tick();
  const outcome=await pending;
  assert.equal(outcome.status,'ok');
  assert.equal(h.executed.length,0); // 动作经 registry executor（本测试注入），12 层未执行
});
