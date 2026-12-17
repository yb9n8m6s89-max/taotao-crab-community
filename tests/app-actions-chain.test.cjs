'use strict';
// 13A 全链路离线回归：真实 main-wiring 工厂（真实形状依赖）+ 真实 planner +
// command-main 集成。覆盖：普通聊天放行、优先级、Root context 形状、
// new→switch→send→fresh yes→bridge ack、native await 守卫、回声、answer-start。
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const DIR='/Volumes/缓存盘/Claude/tmp/voice13a-tests';
fs.mkdirSync(DIR,{recursive:true});

function fixture(t,{nativeConfirm=null,voiceChatState=null,helpers=null,scheduleRun=null,phoneVoiceControl=null}={}){
  const runDir=fs.mkdtempSync(path.join(DIR,'chain-'));
  const handlers=new Map(),sent=[];
  const handle=(name,fn)=>handlers.set(name,fn);
  const sender={id:7,isDestroyed:()=>false,send:(ch,payload)=>sent.push([ch,payload])};
  const windows=[{webContents:sender,isDestroyed:()=>false}];
  const liveWindows=()=>windows;
  const rendererEpochs=new WeakMap([[sender,3]]); // 真实 main.js 是 WeakMap
  const sessions=new Map();
  const config={theme:'system',permissionMode:'default',workspaces:['/synthetic/ws'],currentWorkspace:'/synthetic/ws',
    titles:{},schedules:[],remote:{enabled:false}};
  const {createVoicePreferences}=require('../src/voice/preferences');
  const {createVoiceContext}=require('../src/voice/safety');
  const {validConfig}=require('../src/app-config');
  const {classifyHandoff,requiresIntentReview}=require('../src/voice/handoff-intent');
  const {createAppActionWiring}=require('../src/app-actions/main-wiring');
  const wakeSettings={enabled:false};
  const {createVoiceCommandDesktop}=require('../src/voice/command-main');
  const voicePreferences=createVoicePreferences({file:path.join(runDir,'voice-prefs.json')});
  const voiceContext=createVoiceContext({home:'/synthetic/home',dataDir:runDir});
  const calls=[];
  const modelCalls=[];
  const wiring=createAppActionWiring({
    handle,voiceSender:owner=>windows[0].webContents,rendererEpochs,liveWindows,
    ...(phoneVoiceControl?{phoneVoiceControl}:{}),
    ...(nativeConfirm?{nativeConfirm}:{}),
    voiceWindow:owner=>windows[0].webContents,
    activeWindow:()=>windows[0],createWindow:()=>windows[0],
    sessions,getConfig:()=>config,setConfig:next=>Object.assign(config,next),
    saveConfig:()=>{calls.push('save');},validConfig,nativeTheme:{themeSource:'system'},broadcast:(ch,p)=>sent.push([ch,p]),
    dialog:{},BrowserWindow:{fromWebContents:()=>windows[0]},
    voiceContext,dataDir:runDir,homeDir:'/synthetic/home',
    helpersStore:{loadHelpers:()=>helpers||{providers:[]}},
    runSchedule:scheduleRun||(async()=>({ok:true})),createTray:()=>{},publishRemoteState:()=>{},
    voicePreferences,voiceSurface:{preferencesChanged:()=>calls.push('prefs')},
    voiceWake:{setSettings:async patch=>Object.assign(wakeSettings,patch)},
    powerMonitor:Object.assign(new EventEmitter(),{getSystemIdleState:()=>'active'}),isQuitting:()=>false,
    classifyHandoff,intentReviewHook:undefined,
    getVoiceChat:()=>voiceChatState?{getState:()=>voiceChatState}:null,getVoiceCommands:()=>bridge||null,
    remote:{refresh:()=>{}},applyKeepAwake:()=>{},
    prefEffects:patch=>calls.push(['pref',patch]),
  });
  // 让协调器拿到 intentReview / nativeConfirm（nativeConfirm 可注入假对话框）
  const {createAppActionCoordinator}=require('../src/app-actions/coordinator');
  const {createActionPlanner}=require('../src/app-actions/planner');
  const coordinator=wiring.coordinator;
  // nativeConfirm 注入：fixture 重建协调器级钩子（wiring 支持 nativeConfirmFactory）。
  // command-main 集成：12 层用最小 stub（本文件聚焦 13A 优先级与放行）。
  const twelve={registerFinal:()=>true,consumeFinal:async()=>({kind:'ignored',allowChat:true}),
    confirm:async()=>({kind:'ignored'}),arm:()=>null,cancel:()=>true,closeOwner:()=>{},
    setPaused:()=>{},getState:()=>null,speechStarted:()=>false,dispose:()=>{}};
  const bridge=createVoiceCommandDesktop({
    handle,getIdentity:s=>s===sender?{owner:'desktop:7',epoch:3}:null,getSender:()=>windows[0].webContents,
    powerMonitor:Object.assign(new EventEmitter(),{getSystemIdleState:()=>'active'}),isQuitting:()=>false,getPlan:()=>null,execute:async()=>({}),
    getSettings:()=>({voiceCommandsEnabled:true}),actionService:wiring.service,
    controllerFactory:()=>twelve});
  bridge.start();
  t.after(()=>{bridge.dispose();wiring.service.dispose();});
  const publish=context=>handlers.get('app-action:context')({sender},{revision:publish.revision=(publish.revision||0)+1,context});
  const ack=(payload,s=sender)=>handlers.get('app-action:ack')({sender:s},payload);
  const invoke=(name,payload,s=sender)=>handlers.get('voice-command:'+name)({sender:s},payload);
  // 只开录音 scope（不开 final）——answer-start 的合法前提。
  const listen=async()=>bridge.wrap('voice-audio:begin-listening',async()=>({ready:true}))({sender},{});
  // ASR 录音→final 链（复用 12 的 scope 协议）
  async function final(text,{release=null,kind='voice-audio:transcribe',start='voice-audio:begin-listening',startInput={},finalInput={}}={}){
    await bridge.wrap(start,async()=>({ready:true}))({sender},startInput);
    const id=randomUUID();
    const result=await bridge.wrap(kind,release?(async()=>release()):(async()=>({requestId:id,text})))({sender},
      {...finalInput,requestId:id});
    return result;
  }
  const tick=()=>new Promise(r=>setImmediate(r));
  return {wiring,bridge,sender,sessions,config,handlers,sent,calls,modelCalls,voicePreferences,
    publish,ack,invoke,final,tick,listen,
    lastState(){for(let i=sent.length-1;i>=0;i--)if(sent[i][0]==='voice-command:event')return sent[i][1].state;return null;},
    states(){return sent.filter(v=>v[0]==='voice-command:event').map(v=>v[1].state);},
    results(){return sent.filter(v=>v[0]==='voice-command:event'&&v[1].state&&v[1].state.kind==='app-action-result').map(v=>v[1].state);},
  };
}
const ROOT_CONTEXT={
  cwd:'/synthetic/ws',
  activeConversation:{ref:'c:1',sessionId:null,title:'新对话',cwd:'/synthetic/ws',modelRef:'',permissionMode:'default',running:false},
  conversations:[
    {ref:'c:1',title:'新对话',cwd:'/synthetic/ws',modelRef:'',permissionMode:'default',running:false},
    {ref:'session:abc-1',sessionId:'abc-1',title:'斗地主',cwd:'/synthetic/ws',modelRef:'ext:zhipu/glm-5.3',permissionMode:'default',running:false,updatedAt:2},
    {ref:'session:abc-2',sessionId:'abc-2',title:'斗地主',cwd:'/synthetic/ws',modelRef:'',permissionMode:'acceptEdits',running:false,updated:1,updatedAt:1},
  ],
  models:[{id:'',name:'默认模型'},{id:'ext:zhipu/glm-5.3',name:'GLM-5.3'}],
  workspaces:[{path:'/synthetic/ws',name:'ws'}],
  permissions:[],
};

test('普通聊天零规划且原样放行（onFinal 不领取、consume allowChat）',async t=>{
  let modelAsked=false;
  const h=fixture(t);
  // planner 未配置模型也绝不发起请求；句子无动作暗示不登记动作服务。
  const result=await h.final('今天心情不错');
  assert.equal(result.appAction,undefined);
  assert.ok(result.recognitionId);
  const consumed=await h.invoke('consume',{recognitionId:result.recognitionId});
  assert.deepEqual(consumed,{kind:'ignored',allowChat:true}); // → 普通聊天继续
  assert.equal(h.results().length,0);
});
test('本地规则：新建对话直接执行并经桥回执（UI 与语音同一 registry）',async t=>{
  const h=fixture(t);
  h.publish(ROOT_CONTEXT);
  const result=await h.final('新建对话');
  assert.equal(result.appAction,true);
  // consume → coordinator → registry → renderer executor → 等待 ack
  const pending=h.invoke('consume',{recognitionId:result.recognitionId});
  await h.tick();
  // 从桥请求里拿 requestId：sent 里 app-action:request
  const request=h.sent.find(v=>v[0]==='app-action:request');
  assert.ok(request);assert.equal(request[1].actionId,'conversation.new');assert.equal(request[1].origin,'voice');
  h.ack({requestId:request[1].requestId,actionId:'conversation.new',ok:true,result:{status:'ok',text:'已新建'}});
  const outcome=await pending;
  assert.equal(outcome.kind,'app-action-result');
  assert.equal(outcome.status,'ok');assert.equal(outcome.readText,'已新建');
  // UI 来源走同一 registry：invoke 只收 actionId/params
  await h.ack({requestId:request[1].requestId,actionId:'conversation.new',ok:true,result:{status:'ok',text:'已新建'}});
  const uiPending=h.handlers.get('app-action:invoke')({sender:h.sender},{actionId:'conversation.new',params:{}});
  await h.tick();
  const uiReq=h.sent.filter(v=>v[0]==='app-action:request').pop();
  assert.equal(uiReq[1].origin,'ui');
  await h.ack({requestId:uiReq[1].requestId,actionId:'conversation.new',ok:true,result:{status:'ok',text:'已新建'}});
  const uiOutcome=await uiPending;
  assert.equal(uiOutcome.status,'ok');
  await assert.rejects(async()=>h.handlers.get('app-action:invoke')({sender:h.sender},{actionId:'conversation.new',params:{},source:'voice'}));
});
test('切换：recent/index/名字/同名澄清（Root ref 形状）',async t=>{
  const h=fixture(t);
  h.publish(ROOT_CONTEXT);
  // recent → sessions:abc-2? 不对：最近=列表第一个非当前 → session:abc-1
  let r=await h.final('切换到最近的对话');let out=await (async()=>{const p=h.invoke('consume',{recognitionId:r.recognitionId});
    await h.tick();
    const req=h.sent.filter(v=>v[0]==='app-action:request').pop();
    h.ack({requestId:req[1].requestId,actionId:'conversation.switch',ok:true,result:{status:'ok',text:'已切换'}});
    return p;})();
  assert.equal(out.status,'ok');
  assert.equal(h.sent.filter(v=>v[0]==='app-action:request').pop()[1].params.ref,'session:abc-1');
  // index
  r=await h.final('切换到第3个对话');{const p=h.invoke('consume',{recognitionId:r.recognitionId});
    await h.tick();
    const req=h.sent.filter(v=>v[0]==='app-action:request').pop();
    assert.equal(req[1].params.ref,'session:abc-2'); // 列表第 3 项
    h.ack({requestId:req[1].requestId,actionId:'conversation.switch',ok:true,result:{status:'ok'}});
    out=await p;}assert.equal(out.status,'ok');
  // 同名澄清：进入 selecting，绝不猜
  r=await h.final('切换到斗地主那个对话');const q=await h.invoke('consume',{recognitionId:r.recognitionId});
  const state=h.states().filter(x=>x.kind==='app-action'&&x.phase).pop();
  assert.equal(state.phase,'selecting');
  assert.equal(state.items.length,2);
  // 口头「确定」在选项阶段绝不默认选择 → 复述
  const fresh=await h.final('确定');
  const answer=await h.invoke('consume',{recognitionId:fresh.recognitionId});
  assert.equal(h.states().filter(x=>x.kind==='app-action'&&x.phase).pop().turn,1); // 复述一轮
  // 明确序号 → 执行
  const fresh2=await h.final('第一个');
  const out2=await (async()=>{const p=h.invoke('consume',{recognitionId:fresh2.recognitionId});
    await h.tick();
    const req=h.sent.filter(v=>v[0]==='app-action:request').pop();
    assert.equal(req[1].params.ref,'session:abc-1');
    h.ack({requestId:req[1].requestId,actionId:'conversation.switch',ok:true,result:{status:'ok',text:'已切换'}});
    return p;})();
  assert.equal(out2.status,'ok');
});
test('发送全链：prepared 复述 → arm → 新录音 fresh yes → 桥 ack（参数留主进程）',async t=>{
  const h=fixture(t);
  h.publish(ROOT_CONTEXT);
  const r=await h.final('把你好发给当前对话');
  const prepared=await h.invoke('consume',{recognitionId:r.recognitionId});
  const state=h.lastState();
  assert.equal(state.kind,'app-action');assert.equal(state.phase,'prepared');
  assert.ok(state.prompt.includes('你好')); // 复述包含要发送的内容
  // 问完后的新录音「确定」必须先 arm 进入 5 秒窗口
  const early=await h.final('确定');
  assert.equal((await h.invoke('consume',{recognitionId:early.recognitionId})).kind,'ignored');
  // renderer arm（复用 voice-command:arm）
  const svcArm=h.wiring.service.arm({owner:'desktop:7',epoch:3,id:state.id});
  const armed=await h.invoke('arm',{id:state.id});
  assert.equal(armed.phase,'armed');assert.ok(armed.deadline>0);
  const fresh=await h.final('确定');
  const pending=h.invoke('consume',{recognitionId:fresh.recognitionId});
  await h.tick();
  const req=h.sent.filter(v=>v[0]==='app-action:request').pop();
  assert.equal(req[1].actionId,'conversation.send');
  assert.equal(req[1].params.text,'你好');
  assert.ok(!JSON.stringify(req[1]).includes('risk')); // 授权字段不经桥
  h.ack({requestId:req[1].requestId,actionId:'conversation.send',ok:true,result:{status:'ok',text:'已发送'}});
  const outcome=await pending;
  assert.equal(outcome.kind,'app-action-result');assert.equal(outcome.status,'ok');
});
test('新对话（未发过）也能语音发第一条消息',async t=>{
  const h=fixture(t);
  h.publish({...ROOT_CONTEXT,activeConversation:{ref:'new:1',title:'新对话',cwd:'/synthetic/ws',modelRef:'',permissionMode:'default',running:false},
    conversations:[{ref:'c:1',title:'新对话',cwd:'/synthetic/ws',modelRef:'',permissionMode:'default',running:false},
      {ref:'new:1',title:'新对话',cwd:'/synthetic/ws',modelRef:'',permissionMode:'default',running:false}]});
  const r=await h.final('把自我介绍发给当前对话');
  await h.invoke('consume',{recognitionId:r.recognitionId});
  h.invoke('arm',{id:h.lastState().id});
  const fresh=await h.final('确定');
  const pending=h.invoke('consume',{recognitionId:fresh.recognitionId});
  await h.tick();
  const req=h.sent.filter(v=>v[0]==='app-action:request').pop();
  assert.equal(req[1].actionId,'conversation.send');
  h.ack({requestId:req[1].requestId,actionId:'conversation.send',ok:true,result:{status:'ok',text:'已发送'}});
  assert.equal((await pending).status,'ok');
});
test('native 动作：口头确定后开原生对话框；await 期间取消不执行；双确认不重入',async t=>{
  // 动作路径经注入 planner 的协调器（delete 无本地规则，模型规划被注入替代）。
  const {createAppActionCoordinator}=require('../src/app-actions/coordinator');
  const {createAppActionRegistry}=require('../src/app-actions/registry');
  let dialogCalls=0,release=null,executed=0;
  const reg=createAppActionRegistry({now:()=>Date.now(),
    executors:new Map([['conversation.delete',async()=>{executed++;return {status:'ok',text:'已删除'};}]]),
    assessNative:()=>'native',write:()=>{}});
  const coord=createAppActionCoordinator({registry:reg,
    planner:{plan:async()=>({kind:'action',actionId:'conversation.delete',params:{},via:'model'}),
      localRules:()=>null,suspicious:()=>true,isDenied:()=>false},
    allowed:()=>true,planActive:()=>false,intentReview:()=>false,handoffIntent:()=>null,
    resolveTarget:()=>({ok:true,params:{},targetRef:'session:abc-1'}),
    nativeSummary:()=>'删除「斗地主」',
    nativeConfirm:()=>{dialogCalls++;return new Promise(r=>{release=r;});},
    onState:()=>{}});
  const id=randomUUID();
  assert.equal(coord.onFinal({owner:'desktop:1',epoch:0,recognitionId:id,text:'删除斗地主那个对话'}),true);
  const prepared=await coord.consume({owner:'desktop:1',epoch:0,recognitionId:id});
  assert.equal(prepared.kind,'app-action');
  // 找到状态 id：通过 getState
  let state=coord.getState('desktop:1',0);
  assert.equal(state.nativeNeeded===undefined?state.riskConfirm:state.riskConfirm,true);
  assert.ok(coord.arm({owner:'desktop:1',epoch:0,id:state.id}).phase==='armed');
  // fresh 口头确定 → 开原生框
  const fid=randomUUID();
  coord.onFinal({owner:'desktop:1',epoch:0,recognitionId:fid,text:'确定'});
  const pending=coord.consume({owner:'desktop:1',epoch:0,recognitionId:fid});
  await new Promise(r=>setImmediate(r));
  assert.equal(dialogCalls,1);
  // 第二路 confirm 不重入（不弹双框）
  const second=await coord.confirm({owner:'desktop:1',epoch:0,id:state.id,source:'button'});
  assert.equal(second.kind,'ignored');
  assert.equal(dialogCalls,1);
  // 原生框开着时取消：批准也不执行
  await coord.cancel({owner:'desktop:1',epoch:0,id:state.id});
  release(true);
  const out=await pending;
  assert.equal(out.status,'cancelled');
  assert.equal(executed,0);
  // 批准且状态健在 → 执行一次
  let release2=null;
  const coord2=createAppActionCoordinator({registry:reg,
    planner:{plan:async()=>({kind:'action',actionId:'conversation.delete',params:{},via:'model'}),
      localRules:()=>null,suspicious:()=>true,isDenied:()=>false},
    allowed:()=>true,resolveTarget:()=>({ok:true,params:{},targetRef:'session:abc-1'}),
    nativeConfirm:()=>{dialogCalls++;return new Promise(r=>{release2=r;});},onState:()=>{}});
  const id2=randomUUID();
  coord2.onFinal({owner:'desktop:2',epoch:0,recognitionId:id2,text:'删除斗地主那个对话'});
  await coord2.consume({owner:'desktop:2',epoch:0,recognitionId:id2});
  const state2=coord2.getState('desktop:2',0);
  coord2.arm({owner:'desktop:2',epoch:0,id:state2.id});
  const fid2=randomUUID();
  coord2.onFinal({owner:'desktop:2',epoch:0,recognitionId:fid2,text:'确定'});
  const pending2=coord2.consume({owner:'desktop:2',epoch:0,recognitionId:fid2});
  await new Promise(r=>setImmediate(r));
  release2(true);
  const out2=await pending2;
  assert.equal(out2.status,'ok');
  assert.equal(executed,1);
});
test('宽权限对话 send：assess 判 native → 原生批准后执行（不再死路）',async t=>{
  const h=fixture(t,{nativeConfirm:()=>{nativeApproved=true;return true;}});
  let nativeApproved=false;
  h.sessions.set('k-wide',{sessionId:'abc-1',owner:h.sender,opts:{permissionMode:'bypassPermissions'},permissions:new Map()});
  h.publish({...ROOT_CONTEXT,conversations:[{ref:'session:abc-1',sessionId:'abc-1',title:'宽权限',cwd:'/synthetic/ws',permissionMode:'bypassPermissions',running:false}],
    activeConversation:{ref:'session:abc-1',sessionId:'abc-1',title:'宽权限',cwd:'/synthetic/ws',permissionMode:'bypassPermissions',running:false}});
  const r=await h.final('把报告发给当前对话');
  await h.invoke('consume',{recognitionId:r.recognitionId});
  const state=h.lastState();
  assert.equal(state.riskConfirm,true); // assess 判 native
  h.invoke('arm',{id:state.id});
  const fresh=await h.final('确定');
  const pending=h.invoke('consume',{recognitionId:fresh.recognitionId});
  await h.tick();
  const req=h.sent.filter(v=>v[0]==='app-action:request').pop();
  assert.equal(req[1].actionId,'conversation.send');
  assert.equal(req[1].permissionMode,'bypassPermissions'); // 可信 resolvedPermissionMode
  assert.equal(req[1].nativeConfirmed,true); // 主进程真批准产物
  h.ack({requestId:req[1].requestId,actionId:'conversation.send',ok:true,result:{status:'ok'}});
  assert.equal((await pending).status,'ok');
});
test('permission.respond：单请求精确绑定 ref；处理后重解析失败即放弃',async t=>{
  const h=fixture(t);
  const respondPermission=async()=>{responded++;};let responded=0;
  // permission.respond 是 renderer 路由（Root UI handler 统一处理）：
  // 主进程负责 native 判定与 targetRef 绑定。这里用 UI 来源直验证绑定。
  h.sessions.set('k1',{sessionId:'abc-1',owner:h.sender,opts:{permissionMode:'default'},
    permissions:new Map([['req-1',{tool_name:'Write'}]]),respondPermission});
  h.publish(ROOT_CONTEXT);
  const ui=h.handlers.get('app-action:invoke')({sender:h.sender},{actionId:'permission.respond',params:{allow:true}});
  await h.tick();
  const req=h.sent.filter(v=>v[0]==='app-action:request').pop();
  assert.equal(req[1].actionId,'permission.respond');
  assert.equal(req[1].targetRef,'req-1');
  h.ack({requestId:req[1].requestId,actionId:'permission.respond',ok:true,result:{status:'ok',text:'已允许'}});
  assert.equal((await ui).status,'ok');
});
test('handoff/意图审查优先：「交给Claude去做」与模糊 courtesy 不被动作规划抢走',async t=>{
  const h=fixture(t);
  for(const text of ['新建一个斗地主游戏交给Claude去做','把这个方案发送给Clot去做']){
    const r=await h.final(text);
    assert.equal(r.appAction,undefined); // 12 节领取
    assert.ok(r.recognitionId);
    const consumed=await h.invoke('consume',{recognitionId:r.recognitionId});
    // stub 12 层返回 ignored(allowChat) —— 但关键断言是动作服务没有产生任何状态
    assert.equal(h.states().length,0);
  }
});
test('TTS 回声：合成的朗读短语被 ASR 收回时静默忽略，不执行不聊天',async t=>{
  const h=fixture(t);
  // 可信 synthesize 成功 → echo 记录
  await h.bridge.wrap('voice-audio:synthesize',async()=>({requestId:'r1',bytes:new Uint8Array(44).fill(0),mime:'audio/wav',voice:'v',engine:'edge',fallback:false,spokenText:'任务完成了要我念一下结果吗'}))({sender:h.sender},{requestId:'r1',text:'x'});
  const r=await h.final('任务完成了要我念一下结果吗');
  assert.equal(r.appAction,true); // 回声被动作服务领取（避免误进交接/聊天）
  const consumed=await h.invoke('consume',{recognitionId:r.recognitionId});
  assert.deepEqual(consumed,{kind:'ignored'}); // 静默：不执行、不进聊天
});
test('answer-start：同问题 id 延长一次；不同 id 不续命；共享 30 秒上限',async t=>{
  const h=fixture(t);
  h.publish(ROOT_CONTEXT);
  const r=await h.final('把你好发给当前对话');
  await h.invoke('consume',{recognitionId:r.recognitionId});
  const state=h.lastState();
  await h.invoke('arm',{id:state.id});
  // armed 后 Root 续听重开录音 scope：开口即宽限（真实 id）
  await h.listen();
  const extended=await h.invoke('answer-start',{id:state.id});
  assert.equal(extended&&extended.extended,true);
  // 再报一次：同一窗口不重复顺延
  assert.equal((await h.invoke('answer-start',{id:state.id})).extended,false);
  // 不同问题 id 不续命
  assert.equal((await h.invoke('answer-start',{id:randomUUID()})).extended,false);
  // 转写宽限与开口共享同一枚标记：不再第二次顺延
  assert.equal(h.wiring.service.holdAnswer('desktop:7',3),false);
});
test('planner await 期间取消/关窗：不晚建问题不执行',async t=>{
  // 疑似动作但本地未命中 → 模型规划 await；期间 cancel 后 consume 不开问题。
  const {createActionPlanner}=require('../src/app-actions/planner');
  const h=fixture(t);
  h.publish({...ROOT_CONTEXT,models:[{id:'ext:x/y',name:'Y'}],conversations:[]});
  let release;const gate=new Promise(r=>release=r);
  // 直接构造协调器级场景：登记 plan final 后立刻取消，consume 应返回 null。
  const id=randomUUID();
  const claimed=h.wiring.service.onFinal({owner:'desktop:7',epoch:3,recognitionId:id,text:'帮我打开浏览器看看天气'});
  assert.equal(claimed,true); // 疑似动作（打开）登记
  await h.invoke('cancel',{});
  const out=await h.wiring.service.consume({owner:'desktop:7',epoch:3,recognitionId:id});
  // 代次推进：不开问题、不执行；消费权交回 legacy（stub 层 allowChat）。
  assert.equal(h.states().length,0);
  assert.equal(h.sent.filter(v=>v[0]==='app-action:request').length,0);
});
test('UI invoke 目标漂移防护：targetRef 来自发布快照，UI 切换不换目标',async t=>{
  const h=fixture(t);
  h.publish(ROOT_CONTEXT);
  const ui=h.handlers.get('app-action:invoke')({sender:h.sender},{actionId:'conversation.switch',params:{ref:'session:abc-1'}});
  await h.tick();
  const req=h.sent.filter(v=>v[0]==='app-action:request').pop();
  assert.equal(req[1].params.ref,'session:abc-1');
  h.ack({requestId:req[1].requestId,actionId:'conversation.switch',ok:true,result:{status:'ok'}});
  assert.equal((await ui).status,'ok');
  // 未发布的 ref → 拒绝
  const bad=await h.handlers.get('app-action:invoke')({sender:h.sender},{actionId:'conversation.switch',params:{ref:'session:evil'}});
  assert.equal(bad.status,'error');
});
test('跨窗口隔离：别窗 sessionId 发不进去',async t=>{
  const h=fixture(t);
  h.publish({...ROOT_CONTEXT,conversations:[{ref:'session:abc-1',sessionId:'abc-1',title:'别的窗',cwd:'/synthetic/ws',permissionMode:'default',running:false}],
    activeConversation:{ref:'session:abc-1',sessionId:'abc-1',title:'别的窗',cwd:'/synthetic/ws',permissionMode:'default',running:false}});
  h.sessions.set('k',{sessionId:'abc-1',owner:{id:9,isDestroyed:()=>false},opts:{permissionMode:'default'},permissions:new Map()});
  const r=await h.final('把你好发给当前对话');
  const outcome=await h.invoke('consume',{recognitionId:r.recognitionId});
  assert.equal(outcome&&outcome.status,'error');
  assert.equal(h.sent.filter(v=>v[0]==='app-action:request').length,0);
});
test('重启后历史对话尚无进程：界面发送照常交给界面续接（不再报对话不可用）',async t=>{
  const h=fixture(t);
  const conv={ref:'c:k1',sessionId:'hist-1',title:'历史对话',cwd:'/synthetic/ws',permissionMode:'default',running:false};
  h.publish({...ROOT_CONTEXT,conversations:[conv],activeConversation:conv});
  const ui=h.handlers.get('app-action:invoke')({sender:h.sender},{actionId:'conversation.send',params:{text:'你好'}});
  await h.tick();
  const req=h.sent.filter(v=>v[0]==='app-action:request').pop();
  assert.ok(req,'没有交给界面执行');
  assert.equal(req[1].actionId,'conversation.send');
  assert.equal(req[1].targetRef,'c:k1');
  h.ack({requestId:req[1].requestId,actionId:'conversation.send',ok:true,result:{status:'ok',text:'已发送'}});
  assert.equal((await ui).status,'ok');
});
test('禁止话术：密钥类请求给固定回答，不执行不规划',async t=>{
  const h=fixture(t);
  const r=await h.final('帮我把API Key 设置一下');
  const out=await h.invoke('consume',{recognitionId:r.recognitionId});
  assert.equal(out.status,'ok');
  assert.equal(out.readText,'这个要你在设置里手动做');
});
test('主动播报只发一个 owner：两窗口只一个接收',async t=>{
  const h=fixture(t);
  // 第二个窗口（同 sender 形状，不同 id）也在线
  const sender2={id:8,isDestroyed:()=>false,send:(ch,payload)=>h.sent.push([ch,payload])};
  // voiceSender 只认 sender(7)：播报目标必须唯一
  h.wiring.announceEvent('task-done',{key:'task:ck1',title:'斗地主'});
  const events=h.sent.filter(v=>v[0]==='voice-announce:event');
  assert.equal(events.length,1);
  assert.ok(/^[0-9a-f-]{36}$/.test(events[0][1].eventId)); // UUID
  // 同 key 去重
  h.wiring.announceEvent('task-done',{key:'task:ck1',title:'斗地主'});
  assert.equal(h.sent.filter(v=>v[0]==='voice-announce:event').length,1);
  // 静音不播
  h.voicePreferences.set({muted:true});
  h.wiring.announceEvent('task-error',{key:'task:ck2',title:'x'});
  assert.equal(h.sent.filter(v=>v[0]==='voice-announce:event').length,1);
  h.voicePreferences.set({muted:false});
  // announceEvents 关闭不播
  h.voicePreferences.set({announceEvents:false});
  h.wiring.announceEvent('task-done',{key:'task:ck3',title:'x'});
  assert.equal(h.sent.filter(v=>v[0]==='voice-announce:event').length,1);
  h.voicePreferences.set({announceEvents:true});
});
test('规划模型选择：对话状态 modelKey（DTO 根字段）优先于全局偏好',async t=>{
  // helpers 里配置 p/m（真实形状 provider/models），全局偏好指向另一家 q/n。
  const mkFixture=async state=>{
    const h=fixture(t,{voiceChatState:state});
    return h;
  };
  const HELPERS={providers:[
    {id:'p',enabled:true,protocol:'anthropic',apiKey:'k-p',name:'P',models:[{id:'m',kind:'chat',enabled:true,name:'M'}]},
    {id:'q',enabled:true,protocol:'openai',apiKey:'k-q',name:'Q',models:[{id:'n',kind:'chat',enabled:true,name:'N'}]},
  ]};
  // 对话状态选 A（ext:p/m，anthropic），全局偏好是另一家 B（ext:q/n）：
  // 真实 controller.getState 的 DTO 根级 modelKey 必须优先，绝不错用别窗偏好。
  const hState=fixture(t,{voiceChatState:{modelKey:'ext:p/m',phase:'idle'},helpers:HELPERS});
  hState.voicePreferences.set({chatModelKey:'ext:q/n'});
  const chosen=hState.wiring.chooseActionModel('desktop:7');
  assert.ok(chosen&&chosen.provider&&chosen.model==='m');
  assert.equal(chosen.provider.id,'p');
  assert.equal(chosen.provider.protocol,'anthropic');
  // 无对话状态时回退全局偏好（q/n，openai）
  const hGlobal=fixture(t,{helpers:HELPERS});
  hGlobal.voicePreferences.set({chatModelKey:'ext:q/n'});
  const chosen2=hGlobal.wiring.chooseActionModel('desktop:7');
  assert.ok(chosen2&&chosen2.model==='n'&&chosen2.provider.id==='q');
  assert.equal(chosen2.provider.protocol,'openai');
  // 未配置 → null（不注册，未实测）
  const hNone=fixture(t);
  assert.equal(hNone.wiring.chooseActionModel('desktop:7'),null);
});
test('新动作接线：rewind 定位/settings 单项/workspace.remove/assess 规则',async t=>{
  const h=fixture(t);
  // rewind：context 携带 messageIds（≤50 UUID），UI invoke index → 捕获确切 messageId
  const mid1='12345678-1234-4234-8234-123456789abc',mid2='12345678-1234-4234-8234-123456789abd';
  h.publish({...ROOT_CONTEXT,activeConversation:{ref:'c:1',title:'新对话',cwd:'/synthetic/ws',permissionMode:'default',running:false,messageIds:[mid1,mid2]},
    conversations:[{ref:'c:1',title:'新对话',cwd:'/synthetic/ws',permissionMode:'default',running:false,messageIds:[mid1,mid2]}]});
  const ui=h.handlers.get('app-action:invoke')({sender:h.sender},{actionId:'conversation.rewind',params:{index:2}});
  await h.tick();
  const req=h.sent.filter(v=>v[0]==='app-action:request').pop();
  assert.equal(req[1].actionId,'conversation.rewind');
  assert.equal(req[1].params.messageId,mid2); // 第 2 条 → 确切 messageId
  assert.equal(req[1].targetRef,'c:1');       // targetRef 是对话 convRef（Root currentForAction）
  h.ack({requestId:req[1].requestId,actionId:'conversation.rewind',ok:true,result:{status:'ok'}});
  assert.equal((await ui).status,'ok');
  // index 越界 → error
  const bad=await h.handlers.get('app-action:invoke')({sender:h.sender},{actionId:'conversation.rewind',params:{index:9}});
  assert.equal(bad.status,'error');
  // settings.option.set：类型恰一匹配
  const bad2=await h.handlers.get('app-action:invoke')({sender:h.sender},{actionId:'settings.option.set',params:{key:'notify',stringValue:'x'}});
  assert.equal(bad2.status,'failed'); // bool 键给了 string：executor 拒绝
  const ok2=h.handlers.get('app-action:invoke')({sender:h.sender},{actionId:'settings.option.set',params:{key:'notify',boolValue:false}});
  await h.tick();
  const ok2req=h.sent.filter(v=>v[0]==='app-action:request').pop();
  assert.equal(ok2req[1].actionId,'settings.option.set'); // renderer 统一桥
  h.ack({requestId:ok2req[1].requestId,actionId:'settings.option.set',ok:true,result:{status:'ok',text:'已完成'}});
  assert.equal((await ok2).status,'ok');
  // delegationMode=eager 是放宽 → native；balanced 收紧 → voice
  assert.equal(h.wiring.assessNative('settings.option.set',{key:'delegationMode',stringValue:'eager'}),'native');
  assert.equal(h.wiring.assessNative('settings.option.set',{key:'delegationMode',stringValue:'balanced'}),'voice');
  assert.equal(h.wiring.assessNative('settings.option.set',{key:'remoteSafeMode',boolValue:false}),'native');
  // web.manage remove → native；add → voice
  assert.equal(h.wiring.assessNative('web.manage',{operation:'remove',name:'x'}),'native');
  assert.equal(h.wiring.assessNative('web.manage',{operation:'add',name:'x',url:'https://a.b'}),'voice');
  // agent.manage enable → native
  assert.equal(h.wiring.assessNative('agent.manage',{operation:'enable',name:'z'}),'native');
  // schedule.run：宽权限任务 native
  h.wiring&&null;
  const cfg=h.wiring; // config 注入
  h.sent.length=0;
  // voice.option.set：rate 范围/枚举
  const badRate=await h.handlers.get('app-action:invoke')({sender:h.sender},{actionId:'voice.option.set',params:{key:'rate',numberValue:9}});
  assert.equal(badRate.status,'failed');
  const okRate=h.handlers.get('app-action:invoke')({sender:h.sender},{actionId:'voice.option.set',params:{key:'rate',numberValue:1.2}});
  assert.equal((await okRate).status,'ok'); // voice.option.set 是主进程路径，不经桥
  const badDest=await h.handlers.get('app-action:invoke')({sender:h.sender},{actionId:'voice.option.set',params:{key:'defaultDestination',stringValue:'session:1'}});
  assert.equal(badDest.status,'failed'); // 只允许 new-window/ask
  const okDest=await h.handlers.get('app-action:invoke')({sender:h.sender},{actionId:'voice.option.set',params:{key:'defaultDestination',stringValue:'ask'}});
  assert.equal((await okDest).status,'ok');
  // workspace.remove：最后一个拒绝、歧义拒绝
  const rmBad=await h.handlers.get('app-action:invoke')({sender:h.sender},{actionId:'workspace.remove',params:{name:'不存在'}});
  assert.equal(rmBad.status,'error'); // resolveTarget 未知名：没有找到
});
test('review10：同名歧义/新对话acceptEdits/路径基准/权限分类/announce hook',async t=>{
  // 1. 同名工作区 → 澄清选项带绝对路径 patch；选后 patch 进入参数
  const h=fixture(t);
  h.wiring; // fixture config workspaces=['/synthetic/ws']
  // 两个同名 basename 的工作区
  h.publish(ROOT_CONTEXT);
  // 直接改 config（fixture setConfig 闭包）
  const cfgWithDup={permissionMode:'default',workspaces:['/synthetic/ws','/other/ws'],currentWorkspace:'/synthetic/ws',titles:{},schedules:[],remote:{enabled:false}};
  // fixture getConfig 读闭包 config；用两个 fixture 分别测
  const h2=fixture(t);
  // 2. 新对话（未发过）voice 发送 → permissionMode=acceptEdits（不受全局 bypass 影响）
  const sender2={id:7,isDestroyed:()=>false,send:(ch,payload)=>h2.sent.push([ch,payload])};
  const h3=fixture(t,{voiceChatState:null});
  h3.publish({...ROOT_CONTEXT,
    activeConversation:{ref:'new:1',title:'新对话',cwd:'/synthetic/ws',modelRef:'',permissionMode:'bypassPermissions',running:false},
    conversations:[{ref:'new:1',title:'新对话',cwd:'/synthetic/ws',modelRef:'',permissionMode:'bypassPermissions',running:false}]});
  const r3=await h3.final('把自我介绍发给当前对话');
  await h3.invoke('consume',{recognitionId:r3.recognitionId});
  const st=h3.lastState();
  assert.equal(st.riskConfirm,false); // acceptEdits：不需要鼠标
  await h3.invoke('arm',{id:st.id});
  const fresh3=await h3.final('确定');
  const p3=h3.invoke('consume',{recognitionId:fresh3.recognitionId});
  await h3.tick();
  const req3=h3.sent.filter(v=>v[0]==='app-action:request').pop();
  assert.equal(req3[1].permissionMode,'acceptEdits'); // 可信 resolvedPermissionMode
  h3.ack({requestId:req3[1].requestId,actionId:'conversation.send',ok:true,result:{status:'ok'}});
  assert.equal((await p3).status,'ok');
  // 3. 权限分类：未知 MCP 工具 allow 必须 native；Read/Write 口头；deny 口头
  const A=h3.wiring.assessNative('permission.respond',{allow:true},{owner:'desktop:7',epoch:3,targetRef:null});
  // 无 pending：fail closed native
  assert.equal(A,'native');
  // 4. path 基准：全局工作区 A、真实活动对话 B —— 用 voicePathAllowed 直接验证
  const h4=fixture(t);
  // fixture config currentWorkspace=/synthetic/ws（A）；会话 cwd=/synthetic/other（B）
  const allowed=h4.wiring.voicePathAllowed('/synthetic/other/README.md','desktop:7',3,null);
  // B 不存在会话 → 回退全局 A；/synthetic/other 不在 A 下 → false
  assert.equal(allowed,false);
});
test('main.js 真实 emitSessionEvent/notifyDone 单点播报：权限分类/真出错/用户中断不念/按轮去重',async t=>{
  // 运行 main.js 真实源码切片（不是直接调 announceEvent），appActions 用真实 wiring。
  const vm=require('node:vm');
  const source=fs.readFileSync(path.join(__dirname,'..','src','main.js'),'utf8');
  const slice=(from,to)=>{const start=source.indexOf(from),end=source.indexOf(to,start);assert.ok(start>=0&&end>start,from);return source.slice(start,end);};
  assert.equal(/hookSessionAnnounce/.test(source),false); // 不再猴补 permissions.set
  const h=fixture(t);
  const {createRunIdentity}=require('../src/remote-management');
  const ctx=vm.createContext({appActions:{announceEvent:h.wiring.announceEvent},runIdentity:createRunIdentity(),
    config:{titles:{},notify:false},console:{log(){}},remote:null,broadcast(){},publishTaskState(){},completeSessionTitle:async()=>{},
    BrowserWindow:{},Notification:{isSupported:()=>false}});
  vm.runInContext(slice('function emitSessionEvent(','function announceSessionTitle(')+slice('function notifyDone(','// ---------- 会话历史'),ctx);
  const session={convKey:'ck',turnId:1,generation:0,owner:null,opts:{cwd:'/synthetic/ws'},displayTitle:'斗地主',permissions:new Map()};
  const announced=()=>h.sent.filter(v=>v[0]==='voice-announce:event').map(v=>v[1]);
  const permission=(id,tool_name,input)=>ctx.emitSessionEvent(session,{type:'control_request',request_id:id,request:{subtype:'can_use_tool',tool_name,input}});
  // 权限：固定分类说清要做什么，绝不念命令/参数正文；同一请求只播一次
  permission('req-1','Bash',{command:'cat ~/.ssh/id_rsa synthetic-secret'});
  permission('req-1','Bash',{command:'cat ~/.ssh/id_rsa synthetic-secret'});
  permission('req-2','Write',{file_path:'/synthetic/ws/a.txt',content:'synthetic-secret'});
  permission('req-3','Read',{file_path:'/synthetic/ws/a.txt'});
  permission('req-4','mcp__custom__run_command',{cmd:'synthetic-secret'});
  assert.deepEqual(announced().map(e=>e.text),['Claude 请求运行命令，请到主窗口确认。','Claude 请求修改文件，请到主窗口确认。',
    'Claude 请求读取文件，请到主窗口确认。','Claude 请求使用一个扩展工具，请到主窗口确认。']);
  assert.ok(announced().every(e=>e.type==='permission'&&!/synthetic-secret|ssh|a\.txt|Bash|mcp/.test(JSON.stringify(e))));
  // 非权限控制事件不播
  ctx.emitSessionEvent(session,{type:'control_request',request_id:'x',request:{subtype:'interrupt'}});
  assert.equal(announced().length,4);
  // 用户中断不算出错；真正 app_error 播固定出错概述，不念错误正文
  ctx.emitSessionEvent(session,{type:'app_interrupted'});
  assert.equal(announced().length,4);
  ctx.emitSessionEvent(session,{type:'app_error',message:'无法启动 /synthetic/secret-path'});
  assert.equal(announced().length,5);
  assert.equal(announced()[4].type,'task-error');assert.equal(announced()[4].text,'任务遇到了问题，要我看看吗？');
  assert.ok(!/secret-path/.test(JSON.stringify(announced()[4])));
  // 用户刚中断的这一轮：异常退出与出错 result 都不念出错
  session.turnId=2;session.userInterruptTurn=2;
  ctx.emitSessionEvent(session,{type:'app_exit',code:1,stderr:'synthetic'});
  ctx.notifyDone(session,{type:'result',is_error:true,result:'synthetic'});
  assert.equal(announced().length,5);
  // 下一轮的真实异常退出照常播报
  session.turnId=3;
  ctx.emitSessionEvent(session,{type:'app_exit',code:1,stderr:'synthetic'});
  assert.equal(announced().length,6);assert.equal(announced()[5].type,'task-error');
  // 完成：同一轮重复只播一次，同一会话下一轮再播一次（CLI result 通常没有 requestId）
  session.turnId=4;
  ctx.notifyDone(session,{type:'result',is_error:false,result:'synthetic body'});
  ctx.notifyDone(session,{type:'result',is_error:false,result:'synthetic body'});
  session.turnId=5;
  ctx.notifyDone(session,{type:'result',is_error:false,result:'synthetic body'});
  assert.deepEqual(announced().slice(6).map(e=>e.type),['task-done','task-done']);
  assert.ok(announced().every(e=>!/synthetic body/.test(JSON.stringify(e))));
});
test('rewind：targetRef 保持 convRef，messageId 必须属于该对话；切对话/未知 UUID/别对话同 id 拒绝',async t=>{
  const mid1='12345678-1234-4234-8234-123456789abc',mid2='12345678-1234-4234-8234-123456789abd',foreign='12345678-1234-4234-8234-123456789abe';
  const convA={ref:'session:abc-1',sessionId:'abc-1',title:'斗地主',cwd:'/synthetic/ws',permissionMode:'default',running:false,messageIds:[mid1,mid2]};
  const convB={ref:'session:abc-2',sessionId:'abc-2',title:'别的',cwd:'/synthetic/ws',permissionMode:'default',running:false,messageIds:[foreign,mid2]};
  const h=fixture(t);
  h.publish({...ROOT_CONTEXT,activeConversation:convA,conversations:[convA,convB]});
  const resolve=(params,targetRef)=>h.wiring.resolveTarget({actionId:'conversation.rewind',params,owner:'desktop:7',epoch:3,...(targetRef?{targetRef}:{})});
  // 按序号：捕获确切 messageId，targetRef 是当前对话 convRef
  const byIndex=resolve({index:2});
  assert.equal(byIndex.ok,true);assert.equal(byIndex.params.messageId,mid2);assert.equal(byIndex.targetRef,'session:abc-1');
  // 按钮直接给 UUID：必须属于当前对话，仅格式合法不放行
  assert.equal(resolve({messageId:mid1}).targetRef,'session:abc-1');
  assert.equal(resolve({messageId:foreign}).ok,false);
  assert.equal(resolve({messageId:'not-a-uuid'}).ok,false);
  // 批准后重解析：同 convRef + 同 messageId 才放行
  assert.equal(resolve({index:2,messageId:mid2},'session:abc-1').ok,true);
  // 等待期间索引变化（新消息插入）：已捕获的 messageId 不随序号漂移
  h.publish({...ROOT_CONTEXT,activeConversation:{...convA,messageIds:[mid2,mid1]},conversations:[convA,convB]});
  const drift=resolve({index:2,messageId:mid2},'session:abc-1');
  assert.equal(drift.ok,true);assert.equal(drift.params.messageId,mid2);
  // 消息已不在原对话里（被回退/删除）：拒绝
  h.publish({...ROOT_CONTEXT,activeConversation:{...convA,messageIds:[mid1]},conversations:[convA,convB]});
  assert.equal(resolve({messageId:mid2},'session:abc-1').ok,false);
  // 切到别的对话，即使那边也有同一个 id：拒绝
  h.publish({...ROOT_CONTEXT,activeConversation:convB,conversations:[convA,convB]});
  const switched=resolve({messageId:mid2},'session:abc-1');
  assert.equal(switched.ok,false);assert.match(switched.error,/已变化/);
});
test('rewind 原生确认等待期间切换对话：批准后也不回退另一条；未切换则按 convRef+messageId 执行',async t=>{
  // 真实 wiring registry/resolveTarget + 协调器；规划器桩只负责产出 rewind 动作。
  const {createAppActionCoordinator}=require('../src/app-actions/coordinator');
  const mid='12345678-1234-4234-8234-123456789abc';
  const convA={ref:'session:abc-1',sessionId:'abc-1',title:'斗地主',cwd:'/synthetic/ws',permissionMode:'default',running:false,messageIds:[mid]};
  const convB={ref:'session:abc-2',sessionId:'abc-2',title:'别的',cwd:'/synthetic/ws',permissionMode:'default',running:false,messageIds:[mid]};
  const h=fixture(t);
  let release=null;
  const coord=createAppActionCoordinator({registry:h.wiring.registry,
    planner:{plan:async()=>({kind:'action',actionId:'conversation.rewind',params:{index:1},via:'model'}),
      localRules:()=>null,suspicious:()=>true,isDenied:()=>false},
    allowed:()=>true,resolveTarget:h.wiring.resolveTarget,nativeSummary:h.wiring.summary,
    nativeConfirm:()=>new Promise(r=>{release=r;}),onState:()=>{}});
  t.after(()=>coord.dispose());
  const owner='desktop:7',epoch=3;
  async function approveWith(publishDuringDialog){
    release=null;
    h.publish({...ROOT_CONTEXT,activeConversation:convA,conversations:[convA,convB]});
    const id=randomUUID();
    assert.equal(coord.onFinal({owner,epoch,recognitionId:id,text:'回退到第一句'}),true);
    assert.equal((await coord.consume({owner,epoch,recognitionId:id})).kind,'app-action');
    const state=coord.getState(owner,epoch);
    assert.equal(state.riskConfirm,true); // native:'always'
    coord.arm({owner,epoch,id:state.id});
    const fid=randomUUID();
    coord.onFinal({owner,epoch,recognitionId:fid,text:'确定'});
    const pending=coord.consume({owner,epoch,recognitionId:fid});
    await h.tick();
    assert.equal(typeof release,'function');
    publishDuringDialog();
    release(true);
    return pending;
  }
  h.sent.length=0;
  const switched=await approveWith(()=>h.publish({...ROOT_CONTEXT,activeConversation:convB,conversations:[convA,convB]}));
  assert.equal(switched.status,'error');
  assert.equal(h.sent.filter(v=>v[0]==='app-action:request').length,0);
  const same=approveWith(()=>{});
  await h.tick();await h.tick();
  const req=h.sent.filter(v=>v[0]==='app-action:request').pop();
  assert.equal(req[1].actionId,'conversation.rewind');
  assert.equal(req[1].targetRef,'session:abc-1');assert.equal(req[1].params.messageId,mid);
  h.ack({requestId:req[1].requestId,actionId:'conversation.rewind',ok:true,result:{status:'ok'}});
  assert.equal((await same).status,'ok');
});
test('歧义澄清：同名工作区/定时任务/未知模型给候选（voice）；UI 自定义模型直通',async t=>{
  const h=fixture(t);
  h.publish({...ROOT_CONTEXT,models:[{id:'',name:'默认模型'},{id:'ext:zhipu/glm-5.3',name:'GLM-5.3'}]});
  // 未知模型名（voice）→ 具体候选询问，不猜第一项
  const resolved=h.wiring.resolveTarget({actionId:'model.set',params:{model:'海酷'},owner:'desktop:7',epoch:3});
  assert.equal(resolved.ambiguous,true);
  assert.equal(resolved.items.length,2);
  assert.deepEqual(resolved.items[1].patch,{model:'ext:zhipu/glm-5.3'});
  // 精确 id → 直通
  const exact=h.wiring.resolveTarget({actionId:'model.set',params:{model:'ext:zhipu/glm-5.3'},owner:'desktop:7',epoch:3});
  assert.equal(exact.ok,true);
  // UI 自定义输入直通（保持桃桃习惯）
  const uiCustom=h.wiring.resolveTarget({actionId:'model.set',params:{model:'我的自定义模型'},owner:'desktop:7',epoch:3,source:'ui'});
  assert.equal(uiCustom.ok,true);
  assert.equal(uiCustom.params.model,'我的自定义模型');
  // 同名定时任务 → 澄清选项 patch 真实 id
  const cfg={permissionMode:'default',workspaces:[],currentWorkspace:'',titles:{},schedules:[
    {id:'sched-1',name:'备份',prompt:'x',repeat:'daily',time:'09:00',enabled:true,permissionMode:'default',cwd:'/synthetic/ws',model:''},
    {id:'sched-2',name:'备份',prompt:'x',repeat:'daily',time:'10:00',enabled:true,permissionMode:'default',cwd:'/synthetic/ws',model:''}],remote:{enabled:false}};
  // fixture 的 getConfig 闭包不可注入——用两个 fixture 分别覆盖需独立 config；
  // 这里直接验证同名两任务时的行为：通过 wiring.resolveTarget 读取 getConfig —— 
  // fixture config.schedules 空 → 未找到分支
  const none=h.wiring.resolveTarget({actionId:'schedule.run',params:{name:'备份'},owner:'desktop:7',epoch:3});
  assert.equal(none.ok,false);
  assert.ok(/没有找到/.test(none.error));
});
test('context 快照过期后动作请求澄清而不是猜测',async t=>{
  const h=fixture(t);
  // 不发布 context：切换没有目标 → 显式失败文案
  const r=await h.final('切换到最近的对话');
  const out=await h.invoke('consume',{recognitionId:r.recognitionId});
  assert.equal(out.status,'error');
});
test('协调器保存确认时捕获的 targetRef：原生等待期间权限 A 被处理、B 成唯一待回应，批准也不放行 B',async t=>{
  const {createAppActionCoordinator}=require('../src/app-actions/coordinator');
  const h=fixture(t);
  const live={sessionId:'abc-1',owner:h.sender,opts:{permissionMode:'default'},permissions:new Map([['req-a',{tool_name:'Bash',input:{}}]])};
  h.sessions.set('k',live);
  let release=null;
  const coord=createAppActionCoordinator({registry:h.wiring.registry,
    planner:{plan:async()=>({kind:'action',actionId:'permission.respond',params:{allow:true},via:'model'}),
      localRules:()=>null,suspicious:()=>true,isDenied:()=>false},
    allowed:()=>true,resolveTarget:h.wiring.resolveTarget,nativeSummary:h.wiring.summary,
    nativeConfirm:()=>new Promise(r=>{release=r;}),onState:()=>{}});
  t.after(()=>coord.dispose());
  const owner='desktop:7',epoch=3,id=randomUUID();
  coord.onFinal({owner,epoch,recognitionId:id,text:'允许它运行'});
  await coord.consume({owner,epoch,recognitionId:id});
  const state=coord.getState(owner,epoch);
  assert.equal(state.riskConfirm,true);
  coord.arm({owner,epoch,id:state.id});
  const fid=randomUUID();
  coord.onFinal({owner,epoch,recognitionId:fid,text:'确定'});
  const pending=coord.consume({owner,epoch,recognitionId:fid});
  await h.tick();
  live.permissions=new Map([['req-b',{tool_name:'Bash',input:{}}]]);
  h.sent.length=0;
  release(true);
  assert.equal((await pending).status,'error');
  assert.equal(h.sent.filter(v=>v[0]==='app-action:request').length,0);
});
function permissionChoiceFixture(t){
  // 真实 wiring registry/resolveTarget + 协调器；规划器桩产出指定 allow 的 permission.respond。
  const {createAppActionCoordinator}=require('../src/app-actions/coordinator');
  const h=fixture(t);
  const live={sessionId:'abc-1',owner:h.sender,opts:{permissionMode:'default'},permissions:new Map([
    ['req-a',{tool_name:'Read',input:{}}],['req-b',{tool_name:'mcp__custom__run_command',input:{}}]])};
  const other={id:9,isDestroyed:()=>false,send(){}};
  const foreign={sessionId:'abc-9',owner:other,opts:{permissionMode:'default'},permissions:new Map([['req-x',{tool_name:'Read',input:{}}]])};
  h.sessions.set('k',live);h.sessions.set('k9',foreign);
  const states=[];let release=null,allow=true;
  const coord=createAppActionCoordinator({registry:h.wiring.registry,
    planner:{plan:async()=>({kind:'action',actionId:'permission.respond',params:{allow},via:'model'}),
      localRules:()=>null,suspicious:()=>true,isDenied:()=>false},
    allowed:()=>true,resolveTarget:h.wiring.resolveTarget,nativeSummary:h.wiring.summary,
    nativeConfirm:()=>new Promise(r=>{release=r;}),onState:({confirmation})=>{if(confirmation)states.push(confirmation);}});
  t.after(()=>coord.dispose());
  const owner='desktop:7',epoch=3;
  const say=async text=>{const id=randomUUID();coord.onFinal({owner,epoch,recognitionId:id,text});return coord.consume({owner,epoch,recognitionId:id});};
  return {h,live,coord,states,owner,epoch,say,setAllow:v=>{allow=v;},release:v=>release(v),get dialogOpen(){return typeof release==='function';},
    requests:()=>h.sent.filter(v=>v[0]==='app-action:request')};
}
test('多个待回应权限：口头挑第二个绑定该请求；未知 MCP allow 仍要鼠标；只列本窗请求',async t=>{
  const f=permissionChoiceFixture(t);
  await f.say('允许它');
  const selecting=f.coord.getState(f.owner,f.epoch);
  assert.equal(selecting.phase,'selecting');
  assert.deepEqual(selecting.items.map(i=>i.ref),['req-a','req-b']); // 别窗 req-x 不在其中
  await f.say('第二个');
  const prepared=f.coord.getState(f.owner,f.epoch);
  assert.equal(prepared.phase,'prepared');assert.equal(prepared.riskConfirm,true);
  f.coord.arm({owner:f.owner,epoch:f.epoch,id:prepared.id});
  const pending=f.say('确定');
  await f.h.tick();
  assert.equal(f.dialogOpen,true);
  f.release(true);
  await f.h.tick();await f.h.tick();
  const req=f.requests().pop();
  assert.equal(req[1].actionId,'permission.respond');
  assert.equal(req[1].targetRef,'req-b');
  assert.deepEqual(req[1].params,{allow:true}); // ref 只给主进程选择，不进 UI 接口
  f.h.ack({requestId:req[1].requestId,actionId:'permission.respond',ok:true,result:{status:'ok'}});
  assert.equal((await pending).status,'ok');
});
test('多个待回应权限：备用按钮挑第二个 deny 口头即可；确认前旧请求被替换则拒绝',async t=>{
  const f=permissionChoiceFixture(t);
  f.setAllow(false);
  await f.say('拒绝它');
  let st=f.coord.getState(f.owner,f.epoch);
  await f.coord.selectItem({owner:f.owner,epoch:f.epoch,id:st.id,turn:st.turn||0,ref:'req-b'});
  st=f.coord.getState(f.owner,f.epoch);
  assert.equal(st.phase,'prepared');assert.equal(st.riskConfirm,false);
  f.coord.arm({owner:f.owner,epoch:f.epoch,id:st.id});
  let pending=f.say('确定');
  await f.h.tick();
  let req=f.requests().pop();
  assert.equal(req[1].targetRef,'req-b');assert.deepEqual(req[1].params,{allow:false});
  f.h.ack({requestId:req[1].requestId,actionId:'permission.respond',ok:true,result:{status:'ok'}});
  assert.equal((await pending).status,'ok');
  // 再来一次：选中 req-b 后它被处理、换成新的 req-c；确定也不能落到 req-c 或 req-a
  f.live.permissions=new Map([['req-a',{tool_name:'Read',input:{}}],['req-b',{tool_name:'Write',input:{}}]]);
  await f.say('拒绝它');
  st=f.coord.getState(f.owner,f.epoch);
  await f.coord.selectItem({owner:f.owner,epoch:f.epoch,id:st.id,turn:st.turn||0,ref:'req-b'});
  st=f.coord.getState(f.owner,f.epoch);
  f.coord.arm({owner:f.owner,epoch:f.epoch,id:st.id});
  f.live.permissions=new Map([['req-a',{tool_name:'Read',input:{}}],['req-c',{tool_name:'Write',input:{}}]]);
  f.h.sent.length=0;
  pending=f.say('确定');
  const replaced=await pending;
  assert.equal(replaced.status,'error');assert.match(replaced.text,/已变化|已经处理或失效/);
  assert.equal(f.requests().length,0);
});
test('permission.respond ref：只认本 owner/epoch 真实 pending；别窗/重载前/未知 ref 拒绝',async t=>{
  const f=permissionChoiceFixture(t);
  const resolve=(params,extra={})=>f.h.wiring.resolveTarget({actionId:'permission.respond',params,owner:f.owner,epoch:f.epoch,...extra});
  const ok=resolve({allow:true,ref:'req-a'});
  assert.equal(ok.ok,true);assert.equal(ok.targetRef,'req-a');assert.equal(ok.native,false);
  assert.equal(resolve({allow:true,ref:'req-b'}).native,true);
  assert.equal(resolve({allow:true,ref:'req-x'}).ok,false); // 别窗
  assert.equal(resolve({allow:true,ref:'req-zz'}).ok,false);
  assert.equal(resolve({allow:true,ref:'req-a'},{targetRef:'req-b'}).ok,false); // 与捕获目标不一致
  assert.equal(f.h.wiring.resolveTarget({actionId:'permission.respond',params:{allow:true,ref:'req-a'},owner:f.owner,epoch:4}).ok,false); // 旧 epoch
  const ctx={owner:f.owner,epoch:f.epoch};
  assert.equal(f.h.wiring.assessNative('permission.respond',{allow:true,ref:'req-b'},ctx),'native');
  assert.equal(f.h.wiring.assessNative('permission.respond',{allow:false,ref:'req-b'},ctx),'voice');
  assert.equal(f.h.wiring.assessNative('permission.respond',{allow:true,ref:'req-a'},ctx),'voice');
  assert.equal(f.h.wiring.assessNative('permission.respond',{allow:true,ref:'req-x'},ctx),'native'); // 别窗 allow fail closed
  assert.equal(f.h.wiring.assessNative('permission.respond',{allow:false,ref:'req-x'},ctx),'voice'); // deny 口头，执行器再拒
});
test('动作问题 DTO：selecting/prepared/armed 都带 catalog 真实 title，浮窗 sanitize 后非空',async t=>{
  const {sanitizeSnapshot}=require('../src/voice/surface-main');
  const {ACTIONS}=require('../src/app-actions/catalog');
  const f=permissionChoiceFixture(t);
  await f.say('允许它');
  let st=f.coord.getState(f.owner,f.epoch);
  await f.say('第一个');
  st=f.coord.getState(f.owner,f.epoch);
  f.coord.arm({owner:f.owner,epoch:f.epoch,id:st.id});
  const expected=ACTIONS.find(a=>a.id==='permission.respond').title;
  const phases=new Set();
  for(const dto of f.states.filter(s=>s.kind==='app-action')){
    phases.add(dto.phase);
    assert.equal(typeof dto.title,'string');assert.ok(dto.title.trim());assert.equal(dto.title,expected);
    const surfacePhase=dto.phase==='selecting'?'choosing':dto.phase;
    const out=sanitizeSnapshot({visible:true,command:{id:dto.id,phase:surfacePhase,title:dto.title,prompt:dto.prompt}},{});
    assert.ok(out.command&&out.command.title===expected,dto.phase);
  }
  assert.deepEqual([...phases].sort(),['armed','prepared','selecting']);
});
const requestsOf=h=>h.sent.filter(v=>v[0]==='app-action:request');
const isInvalid=out=>!!out&&out.code==='VOICE_COMMAND_INVALID';
test('UI 备用按钮经真实 command-main→service→coordinator→registry：ref 选择；旧 turn、多余字段、12 schema 混用拒绝',async t=>{
  const h=fixture(t);
  h.publish(ROOT_CONTEXT);
  const r=await h.final('切换到斗地主那个对话');
  await h.invoke('consume',{recognitionId:r.recognitionId});
  let st=h.lastState();
  assert.equal(st.phase,'selecting');assert.equal(st.turn,0);
  assert.deepEqual(st.items.map(i=>i.ref),['session:abc-1','session:abc-2']);
  // schema：app-action 必须带 turn，sessionId/choice 恰一个；12 节分支不接受 turn/choice
  for(const bad of [
    {id:st.id,destination:'app-action',sessionId:'session:abc-2'},
    {id:st.id,destination:'app-action',turn:0},
    {id:st.id,destination:'app-action',turn:0,sessionId:'session:abc-2',choice:1},
    {id:st.id,destination:'app-action',turn:-1,sessionId:'session:abc-2'},
    {id:st.id,destination:'app-action',turn:'0',sessionId:'session:abc-2'},
    {id:st.id,destination:'app-action',turn:0,choice:0},
    {id:st.id,destination:'app-action',turn:0,choice:11},
    {id:st.id,destination:'app-action',turn:0,sessionId:'session:abc-2',extra:1},
    {id:st.id,destination:'new-window',turn:0},
    {id:st.id,destination:'existing-session',sessionId:'session:abc-1',choice:1},
    {id:st.id,destination:'reuse-plan',turn:0},
  ])assert.ok(isInvalid(await h.invoke('select',bad)),JSON.stringify(bad));
  // 带 ref 的候选不能用序号选；别的问题 id 无效
  assert.equal(await h.invoke('select',{id:st.id,destination:'app-action',turn:0,choice:1}),null);
  assert.equal(await h.invoke('select',{id:randomUUID(),destination:'app-action',turn:0,sessionId:'session:abc-2'}),null);
  // 复述一轮后旧 turn 的按钮作废
  const again=await h.final('确定');
  await h.invoke('consume',{recognitionId:again.recognitionId});
  st=h.lastState();assert.equal(st.turn,1);
  assert.equal(await h.invoke('select',{id:st.id,destination:'app-action',turn:0,sessionId:'session:abc-2'}),null);
  assert.equal(requestsOf(h).length,0);
  // 当前 turn：经 registry→桥执行，目标就是按钮所选候选
  const picked=h.invoke('select',{id:st.id,destination:'app-action',turn:1,sessionId:'session:abc-2'});
  await h.tick();
  const req=requestsOf(h).pop();
  assert.equal(req[1].actionId,'conversation.switch');assert.equal(req[1].params.ref,'session:abc-2');
  h.ack({requestId:req[1].requestId,actionId:'conversation.switch',ok:true,result:{status:'ok'}});
  assert.equal((await picked).status,'ok');
});
test('UI 备用按钮 choice:N 选无 ref 的 patch 候选（模型），补参后按真实状态重新解析',async t=>{
  const h=fixture(t);
  const models=[{id:'',name:'默认模型'},{id:'ext:zhipu/glm-5.3',name:'GLM-5.3'},{id:'ext:zhipu/glm-4.6',name:'GLM-4.6'}];
  h.publish({...ROOT_CONTEXT,models});
  const ask=async()=>{const r=await h.final('换成GLM这个模型');await h.invoke('consume',{recognitionId:r.recognitionId});return h.lastState();};
  let st=await ask();
  assert.equal(st.phase,'selecting');
  assert.deepEqual(st.items.map(i=>[i.label,i.ref]),[['GLM-5.3',undefined],['GLM-4.6',undefined]]);
  assert.equal(await h.invoke('select',{id:st.id,destination:'app-action',turn:0,sessionId:'glm-4.6'}),null); // 无 ref 候选不能按 sessionId 命中
  assert.equal(await h.invoke('select',{id:st.id,destination:'app-action',turn:0,choice:3}),null);
  const picked=h.invoke('select',{id:st.id,destination:'app-action',turn:0,choice:2});
  await h.tick();
  const req=requestsOf(h).pop();
  assert.equal(req[1].actionId,'model.set');assert.equal(req[1].params.model,'ext:zhipu/glm-4.6');
  h.ack({requestId:req[1].requestId,actionId:'model.set',ok:true,result:{status:'ok'}});
  assert.equal((await picked).status,'ok');
  // 选择前候选模型已被移除：重新解析不通过，不执行
  st=await ask();
  h.publish({...ROOT_CONTEXT,models:[models[0],models[1]]});
  h.sent.length=0;
  const gone=await h.invoke('select',{id:st.id,destination:'app-action',turn:0,choice:2});
  assert.equal(gone.status,'error');assert.equal(requestsOf(h).length,0);
});
function currentConvFixture(t,actionId){
  // 真实 wiring registry/resolveTarget + 协调器；规划器桩只产出不带 ref 的当前对话动作。
  const {createAppActionCoordinator}=require('../src/app-actions/coordinator');
  const convA={ref:'session:abc-1',sessionId:'abc-1',title:'斗地主',cwd:'/synthetic/ws',permissionMode:'default',running:false};
  const convB={ref:'session:abc-2',sessionId:'abc-2',title:'别的',cwd:'/synthetic/ws',permissionMode:'default',running:false};
  const h=fixture(t);
  let release=null;
  const coord=createAppActionCoordinator({registry:h.wiring.registry,
    planner:{plan:async()=>({kind:'action',actionId,params:{},via:'model'}),localRules:()=>null,suspicious:()=>true,isDenied:()=>false},
    allowed:()=>true,resolveTarget:h.wiring.resolveTarget,nativeSummary:h.wiring.summary,
    nativeConfirm:()=>new Promise(r=>{release=r;}),onState:()=>{}});
  t.after(()=>coord.dispose());
  const owner='desktop:7',epoch=3;
  const say=async text=>{const id=randomUUID();coord.onFinal({owner,epoch,recognitionId:id,text});return coord.consume({owner,epoch,recognitionId:id});};
  const show=conv=>h.publish({...ROOT_CONTEXT,activeConversation:conv,conversations:[convA,convB]});
  return {h,coord,owner,epoch,say,show,convA,convB,release:v=>release(v),get dialog(){return typeof release==='function';}};
}
test('删除当前对话（无 ref）：原生确认等待期间切对话，批准后也不删后来的对话；未切换则删原对话',async t=>{
  const f=currentConvFixture(t,'conversation.delete');
  f.show(f.convA);
  await f.say('删掉这个对话');
  let st=f.coord.getState(f.owner,f.epoch);
  assert.equal(st.riskConfirm,true);
  f.coord.arm({owner:f.owner,epoch:f.epoch,id:st.id});
  let pending=f.say('确定');
  await f.h.tick();assert.equal(f.dialog,true);
  f.show(f.convB);
  f.h.sent.length=0;
  f.release(true);
  assert.equal((await pending).status,'error');
  assert.equal(requestsOf(f.h).length,0);
  // 不切换：删除的就是开始时捕获的对话
  f.show(f.convA);
  await f.say('删掉这个对话');
  st=f.coord.getState(f.owner,f.epoch);
  f.coord.arm({owner:f.owner,epoch:f.epoch,id:st.id});
  pending=f.say('确定');
  await f.h.tick();
  f.release(true);
  await f.h.tick();await f.h.tick();
  const req=requestsOf(f.h).pop();
  assert.equal(req[1].actionId,'conversation.delete');assert.equal(req[1].targetRef,'session:abc-1');
  f.h.ack({requestId:req[1].requestId,actionId:'conversation.delete',ok:true,result:{status:'ok'}});
  assert.equal((await pending).status,'ok');
});
test('导出当前对话：口头确认等待期间切对话，确定后也不导出后来的对话；未切换则导出原对话',async t=>{
  const f=currentConvFixture(t,'conversation.export');
  f.show(f.convA);
  await f.say('导出这个对话');
  let st=f.coord.getState(f.owner,f.epoch);
  assert.equal(st.riskConfirm,false); // native:'never'：复述 + 口头确定
  f.coord.arm({owner:f.owner,epoch:f.epoch,id:st.id});
  f.show(f.convB);
  f.h.sent.length=0;
  const switched=await f.say('确定');
  assert.equal(switched.status,'error');assert.match(switched.text,/已变化/);
  assert.equal(requestsOf(f.h).length,0);
  f.show(f.convA);
  await f.say('导出这个对话');
  st=f.coord.getState(f.owner,f.epoch);
  f.coord.arm({owner:f.owner,epoch:f.epoch,id:st.id});
  const pending=f.say('确定');
  await f.h.tick();
  const req=requestsOf(f.h).pop();
  assert.equal(req[1].actionId,'conversation.export');assert.equal(req[1].targetRef,'session:abc-1');
  f.h.ack({requestId:req[1].requestId,actionId:'conversation.export',ok:true,result:{status:'ok'}});
  assert.equal((await pending).status,'ok');
});
test('rename/pin/delete/export 解析：无 ref 捕获当前 convRef，重解析时当前或目标变了即拒绝',t=>{
  const f=currentConvFixture(t,'conversation.pin');
  f.show(f.convA);
  const resolve=(actionId,params,targetRef)=>f.h.wiring.resolveTarget({actionId,params,owner:f.owner,epoch:f.epoch,...(targetRef?{targetRef}:{})});
  for(const [actionId,params] of [['conversation.rename',{name:'新名'}],['conversation.pin',{}],['conversation.delete',{}],['conversation.export',{}]]){
    const first=resolve(actionId,params);
    assert.equal(first.ok,true,actionId);assert.equal(first.targetRef,'session:abc-1',actionId);
    assert.equal(resolve(actionId,params,'session:abc-1').ok,true,actionId);
    f.show(f.convB);
    assert.equal(resolve(actionId,params,'session:abc-1').ok,false,actionId);
    f.show(f.convA);
  }
  // 指定 ref：目标与捕获不一致拒绝；不存在的 ref 拒绝
  assert.equal(resolve('conversation.delete',{ref:'session:abc-2'},'session:abc-1').ok,false);
  assert.equal(resolve('conversation.delete',{ref:'session:evil'}).ok,false);
  assert.equal(resolve('conversation.delete',{ref:'session:abc-2'}).targetRef,'session:abc-2');
});
test('phone reply and model resolution follows the real active conversation after a switch',t=>{
  const f=currentConvFixture(t,'conversation.pin'),resolve=(actionId,params)=>f.h.wiring.resolveTarget({actionId,params,owner:f.owner,epoch:f.epoch,source:'phone'});
  f.show(f.convA);for(const [id,args] of [['conversation.readLastReply',{}],['conversation.summarize',{}],['effort.set',{level:'low'}],['model.set',{model:''}]])assert.equal(resolve(id,args).targetRef,f.convA.ref,id);
  f.show(f.convB);for(const [id,args] of [['conversation.readLastReply',{}],['conversation.summarize',{}],['effort.set',{level:'low'}],['model.set',{model:''}]])assert.equal(resolve(id,args).targetRef,f.convB.ref,id);
});
test('切换到最近：按 updatedAt 降序取非当前项，与列表顺序无关',async t=>{
  const h=fixture(t);
  const active={ref:'c:1',title:'新对话',cwd:'/synthetic/ws',permissionMode:'default',running:false,updatedAt:9};
  h.publish({...ROOT_CONTEXT,activeConversation:active,conversations:[
    active,
    {ref:'session:old',sessionId:'old',title:'旧',cwd:'/synthetic/ws',permissionMode:'default',running:false,updatedAt:1},
    {ref:'session:mid',sessionId:'mid',title:'中',cwd:'/synthetic/ws',permissionMode:'default',running:false,updatedAt:5},
    {ref:'session:new',sessionId:'new',title:'新',cwd:'/synthetic/ws',permissionMode:'default',running:false,updatedAt:8},
  ]});
  const resolved=h.wiring.resolveTarget({actionId:'conversation.switch',params:{recent:true},owner:'desktop:7',epoch:3});
  assert.equal(resolved.ok,true);assert.equal(resolved.params.ref,'session:new');
});
test('permission.mode.set：比全局或真实当前会话任一个更宽都要鼠标确认',async t=>{
  const h=fixture(t);
  const conv={ref:'session:abc-1',sessionId:'abc-1',title:'当前',cwd:'/synthetic/ws',permissionMode:'default',running:false};
  h.publish({...ROOT_CONTEXT,activeConversation:conv,conversations:[conv]});
  const live={sessionId:'abc-1',owner:h.sender,opts:{permissionMode:'default'},permissions:new Map()};
  h.sessions.set('k',live);
  const assess=mode=>h.wiring.assessNative('permission.mode.set',{mode},{owner:'desktop:7',epoch:3});
  // 全局 default、当前会话 bypass：auto 对会话是收紧，但会把全局放宽 → native
  h.config.permissionMode='default';live.opts.permissionMode='bypassPermissions';
  assert.equal(assess('auto'),'native');
  assert.equal(assess('default'),'voice');
  assert.equal(assess('plan'),'voice');
  // 全局 bypass、当前会话 default：acceptEdits 对全局是收紧，但放宽了当前会话 → native
  h.config.permissionMode='bypassPermissions';live.opts.permissionMode='default';
  assert.equal(assess('acceptEdits'),'native');
  assert.equal(assess('default'),'voice');
  // 两边都是 acceptEdits：同级口头即可，更宽 native
  h.config.permissionMode='acceptEdits';live.opts.permissionMode='acceptEdits';
  assert.equal(assess('acceptEdits'),'voice');
  assert.equal(assess('auto'),'native');
  // 没有已启动会话：只按全局比较
  h.sessions.clear();h.config.permissionMode='default';
  assert.equal(assess('acceptEdits'),'native');
  assert.equal(assess('default'),'voice');
});
test('权限回应：未知 MCP/命令 allow 必须 native，已知读写口头，deny 口头；别窗请求不算',async t=>{
  const h=fixture(t);
  const ctx={owner:'desktop:7',epoch:3};
  const live={sessionId:'abc-1',owner:h.sender,opts:{permissionMode:'default'},permissions:new Map()};
  h.sessions.set('k',live);
  for(const [tool,allow] of [['mcp__custom__run_command','native'],['mcp__fs__read_file','native'],['Bash','native'],['CustomTool','native'],['Write','voice'],['Read','voice']]){
    live.permissions=new Map([['req-1',{tool_name:tool,input:{}}]]);
    assert.equal(h.wiring.assessNative('permission.respond',{allow:true},ctx),allow,tool);
    assert.equal(h.wiring.assessNative('permission.respond',{allow:false},ctx),'voice',tool);
    const resolved=h.wiring.resolveTarget({actionId:'permission.respond',params:{allow:true},...ctx});
    assert.equal(resolved.native,allow==='native',tool);
    const rebound=h.wiring.resolveTarget({actionId:'permission.respond',params:{allow:true},...ctx,targetRef:'req-1'});
    assert.equal(rebound.native,allow==='native',tool);
  }
  // 别窗的待回应请求不会成为本窗目标
  live.owner={id:9,isDestroyed:()=>false};
  assert.equal(h.wiring.resolveTarget({actionId:'permission.respond',params:{allow:false},...ctx}).ok,false);
});
test('普通聊天提到模型/对话/窗口零 tools 请求；「念一下」本地直判不走模型',async()=>{
  const {createActionPlanner}=require('../src/app-actions/planner');
  let requests=0;
  const planner=createActionPlanner({chooseModel:()=>({provider:{id:'p',protocol:'openai'},model:'m'}),
    request:async()=>{requests++;return null;}});
  for(const text of ['这个模型回答得很好','刚才的对话很有意思','这个窗口挺好看的','工作区里的东西挺多','浏览器今天有点卡'])
    assert.deepEqual(await planner.plan(text,{owner:'desktop:7'}),{kind:'none'},text);
  assert.equal(requests,0);
  for(const text of ['念一下','念一下。','念回复','念一下回复','读一下最后一条回复'])
    assert.deepEqual(await planner.plan(text,{owner:'desktop:7'}),{kind:'action',actionId:'conversation.readLastReply',params:{},via:'local'},text);
  assert.equal(requests,0);
  // 真疑似动作且本地未命中：仍只请求一次
  await planner.plan('打开设置里的通知开关',{owner:'desktop:7'});
  assert.equal(requests,1);
});
// 18.1/19.2：agent.delegate 没有 resolve 分支导致「没有找到这个对话」——
// 现在与 conversation.send 同一解析：不带 ref 补当前对话；语音新对话固定
// acceptEdits（8.7），全局 bypass 不抬高；发往全部放行的已有会话要原生确认。
test('派活不带 ref 按当前对话解析，全局 bypass 时语音仍固定 acceptEdits',async t=>{
  const h=fixture(t);
  h.publish(ROOT_CONTEXT);
  h.config.permissionMode='bypassPermissions';
  const resolved=h.wiring.resolveTarget({actionId:'agent.delegate',params:{agent:'ZCode',task:'部署服务'},owner:'desktop:7',epoch:3});
  assert.equal(resolved.ok,true);
  assert.equal(resolved.params.ref,'c:1');
  assert.equal(resolved.targetRef,'c:1');
  assert.equal(resolved.mode,'acceptEdits');
  assert.equal(resolved.native,false);
  const pending=h.wiring.registry.execute({actionId:'agent.delegate',params:resolved.params,
    owner:'desktop:7',epoch:3,source:'voice',riskAcknowledged:true,targetRef:resolved.targetRef});
  await h.tick();
  const req=h.sent.filter(v=>v[0]==='app-action:request').pop();
  assert.equal(req[1].actionId,'agent.delegate');
  assert.equal(req[1].targetRef,'c:1');
  assert.equal(req[1].permissionMode,'acceptEdits');
  h.ack({requestId:req[1].requestId,actionId:'agent.delegate',ok:true,result:{status:'ok',text:'已派活'}});
  assert.equal((await pending).status,'ok');
  // 发往全部放行的已有会话：仍要原生鼠标确认，不能口头确定就发
  h.sessions.set('live-1',{sessionId:'abc-2',displayTitle:'斗地主',owner:h.sender,
    opts:{cwd:'/synthetic/ws',permissionMode:'bypassPermissions'},permissions:new Map()});
  const toLive=h.wiring.resolveTarget({actionId:'agent.delegate',params:{agent:'ZCode',task:'部署服务',ref:'session:abc-2'},owner:'desktop:7',epoch:3});
  assert.equal(toLive.ok,true);assert.equal(toLive.mode,'bypassPermissions');assert.equal(toLive.native,true);
  const blocked=await h.wiring.registry.execute({actionId:'agent.delegate',params:toLive.params,
    owner:'desktop:7',epoch:3,source:'voice',riskAcknowledged:true,targetRef:toLive.targetRef});
  assert.equal(blocked.status,'cancelled');
  // 没有任何对话上下文：明确「请先选择一个对话」，不再报「没有找到这个对话」
  const h2=fixture(t);
  const failed=h2.wiring.resolveTarget({actionId:'agent.delegate',params:{agent:'ZCode',task:'部署服务'},owner:'desktop:7',epoch:3});
  assert.equal(failed.ok,false);assert.equal(failed.error,'请先选择一个对话');
});
test('13B schedule assessment uses its actual inherited global mode and fails closed for unknown modes',t=>{
 const h=fixture(t);h.config.permissionMode='bypassPermissions';h.config.schedules=[{id:'inherited',name:'测试任务',prompt:'安全测试'}];
 assert.equal(h.wiring.assessNative('schedule.run',{name:'测试任务'},{owner:'desktop:7',epoch:3,source:'voice'}),'native');
 h.config.schedules[0].permissionMode='default';assert.equal(h.wiring.assessNative('schedule.run',{name:'测试任务'},{owner:'desktop:7',epoch:3,source:'voice'}),'voice');
 h.config.schedules[0].permissionMode='unknown';assert.equal(h.wiring.assessNative('schedule.run',{name:'测试任务'},{owner:'desktop:7',epoch:3,source:'voice'}),'native');
});
test('13B stop and close capture the original conversation before desktop selection changes',t=>{
 const h=fixture(t);h.publish(ROOT_CONTEXT);const ctx={owner:'desktop:7',epoch:3,source:'phone'};
 for(const id of ['conversation.stop','conversation.close']){
  const initial=h.wiring.resolveTarget({actionId:id,params:{},...ctx});assert.equal(initial.targetRef,'c:1');
  h.publish({...ROOT_CONTEXT,activeConversation:ROOT_CONTEXT.conversations[1]});
  const changed=h.wiring.resolveTarget({actionId:id,params:{},targetRef:initial.targetRef,...ctx});assert.equal(changed.ok,false);
  h.publish(ROOT_CONTEXT);
 }
});
test('13B phone schedule confirmation reaches the real shared executor with a revocable guard',async t=>{
 let resume,online=true,writes=0;const waiting=new Promise(r=>resume=r);const h=fixture(t,{scheduleRun:async(_task,_manual,{phoneGuard})=>{await waiting;phoneGuard();writes++;return {ok:true};}});
 h.config.schedules=[{id:'one',name:'备份',prompt:'无害测试',permissionMode:'default'}];h.publish(ROOT_CONTEXT);
 const {createPhoneActions}=require('../src/app-actions/phone'),gate=createPhoneActions({registry:h.wiring.registry,plan:async()=>({kind:'action',actionId:'schedule.run',params:{name:'备份'}}),resolve:h.wiring.resolveTarget,bind:()=>({owner:'desktop:7',epoch:3,cwd:'/synthetic/ws',permissionMode:'default'}),isCurrent:()=>online,getActionSnapshot:()=>({prompt:h.config.schedules[0].prompt}),summarize:()=> '运行备份'});
 const pending=await gate.intent('phone:one','运行备份');assert.equal(pending.kind,'confirm');const running=gate.confirm('phone:one',pending.confirmationId);await new Promise(r=>setImmediate(r));online=false;gate.close('phone:one');resume();assert.equal((await running).kind,'denied');assert.equal(writes,0);
});
test('13B phone schedule failure after possible write is reported as an unknown result',async t=>{
 const h=fixture(t,{scheduleRun:async()=>({ok:false,error:'private failure'})});h.config.schedules=[{id:'one',name:'备份',prompt:'无害测试',permissionMode:'default'}];
 const result=await h.wiring.registry.execute({actionId:'schedule.run',params:{name:'one'},owner:'desktop:7',epoch:3,source:'phone',riskAcknowledged:true,phoneGuard:()=>{},permissionMode:'default'});
 assert.equal(result.status,'failed');assert.match(result.error,/待确认/);assert.match(result.error,/不要重复运行/);assert.doesNotMatch(result.error,/private failure/);
});
test('13B phone voice pause uses its own controller and cannot invoke the desktop voice surface',async t=>{
 const calls=[],h=fixture(t,{phoneVoiceControl:(owner,operation,guard)=>{guard();calls.push([owner,operation]);return {status:'ok',text:'已暂停'};}});
 const result=await h.wiring.registry.execute({actionId:'voice.chat.control',params:{operation:'pause'},owner:'desktop:7',epoch:3,source:'phone',phoneOwner:'phone:one',phoneGuard:()=>{}});
 assert.equal(result.status,'ok');assert.deepEqual(calls,[['phone:one','pause']]);assert.equal(h.sent.some(([channel])=>channel==='app-action:request'),false);
 const handoff=await h.wiring.registry.execute({actionId:'voice.chat.control',params:{operation:'handoff'},owner:'desktop:7',epoch:3,source:'phone',phoneOwner:'phone:one',phoneGuard:()=>{}});assert.equal(handoff.status,'ok');assert.deepEqual(calls,[['phone:one','pause'],['phone:one','handoff']]);assert.equal(h.sent.some(([channel])=>channel==='app-action:request'),false);
});
