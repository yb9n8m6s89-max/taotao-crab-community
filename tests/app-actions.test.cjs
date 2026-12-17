'use strict';
// 13A 动作表/注册表/桥接 回归（离线，无网络无应用）。
const test=require('node:test'),assert=require('node:assert/strict');
const {byId,ids,modelCatalog}=require('../src/app-actions/catalog');
const {createAppActionRegistry,validateParams}=require('../src/app-actions/registry');
const {createDesktopBridge,ERROR_CODES}=require('../src/app-actions/desktop');
const {createContextStore,validateContext}=require('../src/app-actions/context');

function registry(extra={}){
  const executors=new Map([
    ['conversation.new',async()=>({status:'ok',text:'已新建对话'})],
    ['conversation.stop',async()=>({status:'ok',text:'已停止'})],
    ['conversation.delete',async()=>({status:'ok',text:'已删除'})],
    ['conversation.send',async({params,nativeConfirmed})=>({status:'ok',text:'已发送'})],
    ['conversation.switch',async({params})=>({status:'ok',text:'已切换'})],
  ]);
  return createAppActionRegistry({executors,now:()=>1000,
    assessNative:(id,params)=>id==='permission.mode.set'?(params.mode==='bypassPermissions'?'native':'voice'):'voice',
    write:line=>logs.push(line),...extra});
}
const logs=[];
test('动作表：61 个动作（13A 全量）、模型目录只有 name/description/parameters',()=>{
  assert.equal(ids().length,61);
  for(const entry of modelCatalog()){
    assert.deepEqual(Object.keys(entry).sort(),['description','name','parameters']);
    assert.ok(!JSON.stringify(entry).includes('risk'));
  }
  assert.ok(byId('conversation.new'));
  assert.equal(byId('conversation.nothing'),undefined);
});
test('参数严格校验：额外参数（含模型伪造 risk/source）与缺必填一律拒绝',()=>{
  const action=byId('model.set');
  assert.equal(validateParams(action,{model:'glm-5.3'}).model,'glm-5.3');
  assert.equal(validateParams(action,{model:'glm-5.3',risk:'risky'}),null);
  assert.equal(validateParams(action,{model:'glm-5.3',source:'voice'}),null);
  assert.equal(validateParams(action,{}),null); // 缺必填
  assert.equal(validateParams(byId('conversation.delete'),{}).ref,undefined);
  assert.equal(validateParams(byId('model.set'),{model:''}).model,''); // 默认模型允许空
  assert.equal(validateParams(byId('conversation.send'),{text:''}).text,''); // UI 空正文带附件
  assert.equal(validateParams(byId('effort.set'),{level:'xhigh'}).level,'xhigh');
  assert.equal(validateParams(byId('permission.mode.set'),{mode:'auto'}).mode,'auto');
});
test('来源门禁：模型/渲染层不能选 uiOrigin；语音 risky 必须带确认产物',async()=>{
  const r=registry();
  assert.equal((await r.execute({actionId:'conversation.new',source:'voice'})).status,'ok');
  assert.equal((await r.execute({actionId:'conversation.new',source:'model'})).status,'invalid');
  // 语音 risky（非 native）缺 riskAcknowledged → 拒绝
  assert.equal((await r.execute({actionId:'conversation.send',params:{text:'hi'},source:'voice'})).status,'invalid');
  assert.equal((await r.execute({actionId:'conversation.send',params:{text:'hi'},source:'voice',riskAcknowledged:true})).status,'ok');
  // native 语音必须 nativeConfirmed（真对话框产物）；UI 保留原点击确认习惯
  assert.equal((await r.execute({actionId:'conversation.delete',params:{},source:'voice'})).status,'cancelled');
  assert.equal((await r.execute({actionId:'conversation.delete',params:{},source:'voice',nativeConfirmed:true})).status,'ok');
  assert.equal((await r.execute({actionId:'conversation.delete',params:{},source:'ui'})).status,'ok');
  // assess fail closed：permission.mode.set 放宽需要 native，收紧口头
  assert.equal((await r.execute({actionId:'permission.mode.set',params:{mode:'default'},source:'voice',riskAcknowledged:true})).status,'unwired');
});
test('日志只写固定动作名/结果码/时间；未知 ID 用固定码',async()=>{
  const lines=[];
  const r=registry({write:line=>lines.push(line)});
  await r.execute({actionId:'conversation.new',source:'voice'});
  await r.execute({actionId:'not-an-action ../../etc/passwd',source:'voice'});
  await r.check('x','y');
  assert.deepEqual(lines,['动作 conversation.new ok','动作 unknown invalid']);
  assert.ok(!lines.some(l=>l.includes('passwd')||l.includes('title')));
});
test('撤销按 owner/epoch 隔离，关窗失效',async()=>{
  let undone=0;
  const r=createAppActionRegistry({now:()=>1,executors:new Map([
    ['conversation.new',async()=>({status:'ok',undo:async()=>{undone++;}})],
  ])});
  await r.execute({actionId:'conversation.new',source:'voice',owner:'desktop:1',epoch:0,riskAcknowledged:true});
  await r.execute({actionId:'conversation.new',source:'voice',owner:'desktop:2',epoch:0,riskAcknowledged:true});
  assert.equal((await r.undoLast('desktop:2',0)).status,'ok');
  assert.equal(undone,1);
  assert.equal((await r.undoLast('desktop:2',0)).status,'failed'); // 已消耗
  r.closeOwner('desktop:1',0);
  assert.equal((await r.undoLast('desktop:1',0)).status,'failed');
  assert.equal((await r.undoLast('desktop:1',1)).status,'failed'); // 换代失效
});
test('renderer 桥：ack 绑定 sender/epoch/请求/动作；一次性；固定 errorCode；关窗清理',async()=>{
  let captured=null,ackFn=null;
  const sender={send:()=>{}};
  const senderCapture={send:(_ch,payload)=>{captured=payload;}};
  const epochs=new Map([['desktop:1',3]]);
  const bridge=createDesktopBridge({
    getSender:(owner,epoch)=>epoch===3?senderCapture:null,
    isLive:(s,owner,epoch)=>epochs.get(owner)===epoch,
    registerAck:ack=>{ackFn=ack;}});
  assert.equal(typeof ackFn,'function');
  const pending=bridge.invoke({actionId:'conversation.new',params:{},owner:'desktop:1',epoch:3,origin:'voice',targetRef:'c:x'});
  assert.equal(captured.actionId,'conversation.new');
  assert.equal(captured.origin,'voice');
  assert.equal(captured.targetRef,'c:x');
  // 错误 sender / 错误 requestId / 动作不匹配：一律拒绝且不消费
  assert.equal(ackFn(sender,{requestId:'bogus',actionId:'conversation.new',ok:true}),false);
  assert.equal(ackFn(sender,{requestId:captured.requestId,actionId:'conversation.new',ok:true}),false);
  assert.equal(ackFn(senderCapture,{requestId:captured.requestId,actionId:'conversation.stop',ok:true}),false);
  // epoch 推进（窗口重载）：旧请求的 ack 不复活
  epochs.set('desktop:1',4);
  assert.equal(ackFn(senderCapture,{requestId:captured.requestId,actionId:'conversation.new',ok:false,errorCode:'not-registered'}),false);
  epochs.set('desktop:1',3);
  // 固定 errorCode → 固定文案；未知 errorCode → 固定兜底；一次性
  assert.equal(ackFn(senderCapture,{requestId:captured.requestId,actionId:'conversation.new',ok:false,errorCode:'not-registered'}),true);
  assert.deepEqual(await pending,{status:'failed',error:'该动作尚未在界面登记'});
  assert.equal(ackFn(senderCapture,{requestId:captured.requestId,actionId:'conversation.new',ok:true,result:{status:'ok',text:'二次消费'}}),false);
  // 未知 errorCode
  const pending2=bridge.invoke({actionId:'conversation.new',params:{},owner:'desktop:1',epoch:3,origin:'voice'});
  assert.equal(ackFn(senderCapture,{requestId:captured.requestId,actionId:'conversation.new',ok:false,errorCode:'nope'}),true);
  assert.deepEqual(await pending2,{status:'failed',error:'界面动作未完成'});
  // 关窗清理：在途回执全部作废
  const pending3=bridge.invoke({actionId:'conversation.new',params:{},owner:'desktop:1',epoch:3,origin:'voice'});
  bridge.closeOwner(senderCapture);
  assert.deepEqual(await pending3,{status:'failed',error:'已取消'});
  // epoch 失效的 invoke 直接拒绝
  await assert.rejects(bridge.invoke({actionId:'conversation.new',params:{},owner:'desktop:1',epoch:99}));
});
// 合成占位，绝非真实密钥。
const DENY_COMMANDS=['修改服务器配置','发送密码是合成占位','打开密钥设置','念出密码','填写API Key','帮我把API Key 设置一下','请输入服务 Key 合成占位',
  '把密码发给我','念密码','我要修改服务器配置','我想安装插件','改一下服务器设置','显示令牌','更新一下软件','安装这个插件','复制秘钥','告诉我服务器地址'];
const NOT_COMMANDS=['今天心情不错','我的密码学作业很难','密码学很有意思','不要发送密码','别念出密码','先不修改服务器配置','怎么修改服务器配置',
  '服务器配置是什么意思吗','他说要发送密码','有人提到打开密钥设置','「念出密码」这句是测试用例','我昨天安装了一个游戏','安装包有点大',
  '更新日志我看过','发现密码泄露了','聊聊API Key的安全','如果要填写API Key怎么办','我想了解密码学'];
function spyPlanner(){
  const {createActionPlanner}=require('../src/app-actions/planner');
  const spy={choose:0,request:0};
  const planner=createActionPlanner({chooseModel:()=>{spy.choose++;return {provider:{id:'p',protocol:'openai'},model:'m'};},
    toolsCatalog:()=>{spy.tools=(spy.tools||0)+1;return [];},request:async()=>{spy.request++;return null;}});
  return {planner,spy};
}
test('禁止清单：秘密/服务器/安装更新的明确命令先于本地规则固定回答，零模型/tools',async()=>{
  const {planner,spy}=spyPlanner();
  for(const text of DENY_COMMANDS)assert.deepEqual(await planner.plan(text,{owner:'desktop:1'}),{kind:'denied'},text);
  assert.deepEqual(spy,{choose:0,request:0});
  // 协调器门禁同样登记这些句子（否则永远到不了 plan）
  for(const text of DENY_COMMANDS)assert.equal(planner.suspicious(text),true,text);
});
test('禁止清单：普通讨论/否定/疑问/转述/引用/陈述不当成命令，也不当成动作',async()=>{
  const {planner,spy}=spyPlanner();
  for(const text of NOT_COMMANDS){
    assert.equal(planner.deniedCommand(text),false,text);
    assert.deepEqual(await planner.plan(text,{owner:'desktop:1'}),{kind:'none'},text);
  }
  // 疑问形式的「发送…」含禁止词：本地规则也不能把它发出去
  assert.deepEqual(await planner.plan('发送密码吗',{owner:'desktop:1'}),{kind:'none'});
  assert.deepEqual(spy,{choose:0,request:0});
  // 不含禁止词的本地命令照常
  assert.deepEqual(await planner.plan('发送你好',{owner:'desktop:1'}),{kind:'action',actionId:'conversation.send',params:{text:'你好'},via:'local'});
});
test('安装/更新只在软件对象语境禁止：更新定时任务/方案走正常 tools，更新软件/安装插件仍拒绝',async()=>{
  const {createActionPlanner}=require('../src/app-actions/planner');
  const asked=[];
  let reply=null;
  const planner=createActionPlanner({chooseModel:()=>({provider:{id:'p',protocol:'openai'},model:'m'}),
    request:async({text})=>{asked.push(text);return reply;}});
  // 正常授权操作：不固定拒绝，交给 tools（注入的假回复）
  reply={name:'schedule.update',input:{name:'备份'}};
  assert.deepEqual(await planner.plan('更新定时任务'),{kind:'action',actionId:'schedule.update',params:{name:'备份'},via:'model'});
  reply=null;
  assert.deepEqual(await planner.plan('更新方案'),{kind:'none'}); // 模型判非动作：普通聊天
  for(const text of ['更新定时任务','更新方案','修改定时任务','帮我更新一下定时任务的时间']){
    assert.equal(planner.deniedCommand(text),false,text);assert.equal(planner.isDenied(text),false,text);
    assert.equal(planner.suspicious(text),true,text);
  }
  assert.deepEqual(asked,['更新定时任务','更新方案']);
  // 真实软件对象：仍先于本地规则固定拒绝，零 tools
  asked.length=0;
  for(const text of ['更新软件','安装插件','升级CLI','更新一下依赖','帮我升级到最新版本','把插件更新一下','安装这个扩展','更新应用',...DENY_COMMANDS])
    assert.deepEqual(await planner.plan(text),{kind:'denied'},text);
  // 提到软件更新的普通讨论/陈述：不拒绝、不规划
  for(const text of ['这个插件更新得很快','软件更新日志我看过','安装包有点大','我昨天安装了一个游戏','更新日志我看过'])
    assert.deepEqual(await planner.plan(text),{kind:'none'},text);
  assert.deepEqual(asked,[]);
});
test('禁止清单经真实协调器：固定话术、零 registry/模型/tools，结果不含原句',async()=>{
  const {createAppActionCoordinator}=require('../src/app-actions/coordinator');
  const {randomUUID}=require('node:crypto');
  const {planner,spy}=spyPlanner();
  const registryCalls=[];
  const registry=new Proxy({},{get:(_t,name)=>(...args)=>{registryCalls.push(name);return name==='check'?{ok:false}:undefined;}});
  const coord=createAppActionCoordinator({registry,planner,allowed:()=>true,resolveTarget:()=>{registryCalls.push('resolve');return {ok:false};}});
  try{
    for(const text of ['修改服务器配置','发送密码是合成占位','打开密钥设置','念出密码','填写API Key']){
      const id=randomUUID();
      assert.equal(coord.onFinal({owner:'desktop:1',epoch:0,recognitionId:id,text}),true,text);
      const out=await coord.consume({owner:'desktop:1',epoch:0,recognitionId:id});
      assert.equal(out.status,'ok');assert.equal(out.readText,'这个要你在设置里手动做');
      assert.ok(!JSON.stringify(out).includes('合成占位'));
    }
    // 普通聊天/否定：不登记、零动作
    for(const text of ['我的密码学作业很难','不要发送密码'])
      assert.equal(coord.onFinal({owner:'desktop:1',epoch:0,recognitionId:randomUUID(),text}),false,text);
  }finally{coord.dispose();}
  assert.deepEqual(registryCalls,[]);
  assert.deepEqual(spy,{choose:0,request:0});
});
test('context：校验/旧 revision 不覆盖/过期',()=>{
  const store=createContextStore({now:()=>1000});
  assert.equal(store.publish('desktop:1',0,{revision:1,context:{conversations:[{ref:'c:a',title:'斗地主',permissionMode:'auto'}]}}),true);
  assert.equal(store.publish('desktop:1',0,{revision:0,context:{}}),false); // 旧 revision
  assert.equal(store.publish('desktop:1',0,{revision:1,context:{}}),false); // 相同 revision
  const entry=store.get('desktop:1',0);
  assert.equal(entry.context.conversations[0].permissionMode,'auto');
  assert.equal(typeof entry.context.conversations[0].ref,'string');
  // ref 字段是真实字符串而非布尔
  assert.deepEqual(validateContext({conversations:[{ref:'session:abc-1',sessionId:'abc-1',modelRef:'ext:zhipu/glm-5.3'}]}),
    {conversations:[{ref:'session:abc-1',sessionId:'abc-1',isNew:false,modelRef:'ext:zhipu/glm-5.3',running:false}]});
  // 模型 id 允许 ext:provider/model（含 [1m] 等方括号及 ~ 变体）与空串
  assert.ok(validateContext({
    model:'ext:deepseek/deepseek-flash[1m]',
    models:[
      {id:'ext:zhipu/glm-5.3',name:'GLM'},
      {id:'ext:deepseek/deepseek-flash[1m]',name:'DeepSeek · deepseek-flash[1m]'},
      {id:'ext:zhipu-cn/glm-5.3-flash[1m]',name:'智谱 · glm-5.3-flash[1m]'},
      {id:'ext:moonshot-cn/kimi-k3[1m]',name:'Kimi · kimi-k3[1m]'},
      {id:'ext:minimax-cn-payg/MiniMax-M3.1-Flash[1m]',name:'MiniMax · MiniMax-M3.1-Flash[1m]'},
      {id:'',name:'默认'},
    ],
  }));
  const{PROVIDER_PRESETS}=require('../src/helpers/providers');
  for(const preset of PROVIDER_PRESETS){
    for(const m of preset.models||[]){
      const id=`ext:${preset.id}/${m.id}`;
      assert.ok(validateContext({model:id,models:[{id,name:`${preset.name} · ${m.id}`}]}),`preset model failed validateContext: ${id}`);
    }
  }
  assert.equal(validateContext({models:[{id:'bad id!',name:'x'}]}),null);
  // dontAsk 权限模式
  assert.ok(validateContext({activeConversation:{ref:'new:1',permissionMode:'dontAsk'}}).activeConversation.isNew);
  // 密钥形状字段不进结果
  assert.equal(validateContext({conversations:[{ref:'c:a',apiKey:'sk-123'}]}).conversations[0].apiKey,undefined);
});
// 18.4：catalog schema 的数值范围与执行器范围表必须同源，漂移即失败。
test('参数范围与执行器一致：fontSize 11–24；voice 数值覆盖各键真实范围',()=>{
  const {ACTIONS}=require('../src/app-actions/catalog');
  const {SETTINGS_KEYS,VOICE_KEYS}=require('../src/app-actions/main-wiring');
  const settings=ACTIONS.find(a=>a.id==='settings.option.set').params.numberValue;
  assert.equal(settings.min,SETTINGS_KEYS.fontSize.min);assert.equal(settings.max,SETTINGS_KEYS.fontSize.max);
  assert.equal(settings.min,11);assert.equal(settings.max,24);
  assert.equal(SETTINGS_KEYS.fontSize.min,11);assert.equal(SETTINGS_KEYS.fontSize.max,24);
  const voice=ACTIONS.find(a=>a.id==='voice.option.set').params.numberValue;
  const numeric=Object.values(VOICE_KEYS).filter(r=>r.type==='number');
  assert.equal(voice.min,Math.min(...numeric.map(r=>r.min)));
  assert.equal(voice.max,Math.max(...numeric.map(r=>r.max)));
});
// 18.3：动作数必须始终留出 tools 上限余量，超限在加载时就报错而不是静默失败。
test('动作数不超过语音规划上限并留余量',()=>{
  const {ACTIONS}=require('../src/app-actions/catalog');
  const {MAX_TOOLS}=require('../src/helpers/tool-client');
  assert.ok(ACTIONS.length<=MAX_TOOLS-2,`动作数 ${ACTIONS.length} 必须小于等于 ${MAX_TOOLS-2}`);
});
