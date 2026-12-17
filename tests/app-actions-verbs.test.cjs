'use strict';
// 13A 动词补漏回归（离线，无网络无应用）：常用祈使句经真实 planner → 真实协调器
// 登记/消费链直达 registry，不只测 localRules；61 个动作各一句典型祈使句的假 tools
// 可达表防再漏；裸名词/否定/引用/转述/疑问/讨论零请求零登记。
const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createActionPlanner,localRules:gateLocal,suspicious:gateSuspicious}=require('../src/app-actions/planner');
const {createAppActionCoordinator}=require('../src/app-actions/coordinator');
const {createAppActionRegistry}=require('../src/app-actions/registry');
const {ACTIONS}=require('../src/app-actions/catalog');
const gate=text=>!!(gateLocal(text)||gateSuspicious(text)); // onFinal 的登记门：本地命中或疑似动作

function verbFixture(t){
  const executed=[],resolved=[];
  const executors=new Map([
    ['conversation.list',async()=>{executed.push(['conversation.list',{}]);return {status:'ok',text:'共 3 个对话'};}],
    ['quota.check',async()=>{executed.push(['quota.check',{}]);return {status:'ok',text:'剩余充足'};}],
    ['permission.respond',async({params,targetRef,nativeConfirmed})=>{
      executed.push(['permission.respond',{...params},targetRef,nativeConfirmed===true]);
      return {status:'ok',text:params.allow?'已允许':'已拒绝'};}],
  ]);
  const registry=createAppActionRegistry({executors,now:()=>Date.now(),
    // 允许未知工具按真实规则要鼠标确认；拒绝口头即可。
    assessNative:(id,params)=>id==='permission.respond'&&params.allow===true?'native':'voice',write:()=>{}});
  const model={choose:0,request:0,dialog:0};
  const planner=createActionPlanner({chooseModel:()=>{model.choose++;return {provider:{id:'p',protocol:'openai'},model:'m'};},
    request:async()=>{model.request++;return null;}});
  const coord=createAppActionCoordinator({registry,planner,allowed:()=>true,
    resolveTarget:({actionId,params,targetRef})=>{
      resolved.push([actionId,{...params},targetRef??null]);
      if(actionId==='permission.respond')return {ok:true,params,targetRef:'req-1'};
      return {ok:true,params};},
    nativeConfirm:()=>{model.dialog++;return true;},onState:()=>{}});
  t.after(()=>coord.dispose());
  const owner='desktop:1',epoch=0;
  const say=async text=>{
    const id=randomUUID();
    const claimed=coord.onFinal({owner,epoch,recognitionId:id,text});
    return {claimed,out:claimed?await coord.consume({owner,epoch,recognitionId:id}):null};
  };
  return {coord,executed,resolved,owner,epoch,say,model,state:()=>coord.getState(owner,epoch)};
}

test('四句常用句经真实 planner 与协调器：本地直判零请求，允许保留复述+确定+原生框',async t=>{
  const f=verbFixture(t);
  // 列出对话 / 查额度：view 动作直接执行，不经模型
  for(const [text,actionId] of [['列出对话','conversation.list'],['查额度','quota.check'],['查一下额度','quota.check']]){
    const {claimed,out}=await f.say(text);
    assert.equal(claimed,true,text); // 入口登记（否则永远到不了 plan）
    assert.equal(out.kind,'app-action-result',text);
    assert.equal(out.status,'ok',text);
    assert.equal(out.actionId,actionId,text);
  }
  assert.deepEqual(f.executed,[['conversation.list',{}],['quota.check',{}],['quota.check',{}]]);
  // 允许一次：绝不直接放行——先复述等口头确定，再开主进程原生框；ref 只归主进程
  {
    const {claimed,out}=await f.say('允许一次');
    assert.equal(claimed,true);
    assert.equal(out.kind,'app-action');
    const confirmation=out.confirmation;
    assert.equal(confirmation.phase,'prepared');
    assert.equal(confirmation.riskConfirm,true); // 未知工具允许：必要 native 保留
    assert.equal(confirmation.title,'回应权限请求');
    assert.equal(f.executed.length,3); // 尚未执行
    assert.deepEqual(f.resolved[f.resolved.length-1],['permission.respond',{allow:true},null]);
    const armed=f.coord.arm({owner:f.owner,epoch:f.epoch,id:confirmation.id});
    assert.equal(armed.phase,'armed');
    const fresh=await f.say('确定');
    assert.equal(fresh.out.kind,'app-action-result');
    assert.equal(fresh.out.status,'ok');
    assert.equal(f.model.dialog,1); // 真实原生对话框路径
    const [id,params,targetRef,nativeConfirmed]=f.executed[3];
    assert.equal(id,'permission.respond');
    assert.deepEqual(params,{allow:true}); // 只生成 allow 参数：不带 ref/确认产物
    assert.equal(targetRef,'req-1');       // 真实 pending 由主进程绑定
    assert.equal(nativeConfirmed,true);    // 原生批准产物
  }
  // 拒绝这个权限请求 / 拒绝当前权限请求：口头确认即可，不出对话框，allow=false
  for(const text of ['拒绝这个权限请求','拒绝当前权限请求']){
    const {claimed,out}=await f.say(text);
    assert.equal(claimed,true,text);
    assert.equal(out.kind,'app-action',text);
    assert.equal(out.confirmation.riskConfirm,false,text); // 拒绝：口头链路
    f.coord.arm({owner:f.owner,epoch:f.epoch,id:out.confirmation.id});
    const fresh=await f.say('确定');
    assert.equal(fresh.out.status,'ok',text);
  }
  assert.deepEqual(f.executed.slice(-2),
    [['permission.respond',{allow:false},'req-1',false],['permission.respond',{allow:false},'req-1',false]]);
  assert.equal(f.model.dialog,1); // 拒绝不开框
  // 全程零模型请求：四句都本地直判
  assert.equal(f.model.choose,0);assert.equal(f.model.request,0);
  // 裸「允许」没有目标：走 tools 让模型判（本 fixture 判非动作），绝不执行
  {
    const {claimed,out}=await f.say('允许');
    assert.equal(claimed,true);
    assert.deepEqual(out,{kind:'ignored',allowChat:true});
    assert.equal(f.model.request,1);
    assert.equal(f.executed.length,6);
  }
  // 否定/引用/讨论零登记零动作：不要允许不是允许
  for(const text of ['不要允许这个请求','不允许这个请求','先别允许','拒绝这个方案','「允许一次」']){
    assert.equal(gate(text),false,text);
    const {claimed}=await f.say(text);
    assert.equal(claimed,false,text);
  }
  assert.equal(f.model.request,1); // 否定句零请求
  assert.equal(f.executed.length,6);
});

// 61 个动作各一句典型祈使句 + 假 tools 命中参数（不新增动作体系）。
const SENTENCES={
  'conversation.new':'新建一个对话','conversation.switch':'切换到斗地主那个对话','conversation.rename':'把当前对话重命名为周报',
  'conversation.pin':'置顶这个对话','conversation.delete':'删除当前对话','conversation.list':'列出对话',
  'conversation.search':'搜索部署相关的对话','conversation.readLastReply':'念一下回复','conversation.summarize':'念一下当前对话的摘要',
  'conversation.copyReply':'复制一下刚才的回复','conversation.send':'把你好发给当前对话','conversation.stop':'停止当前任务',
  'conversation.rewind':'回退到第一句','conversation.export':'导出当前对话','conversation.close':'关闭当前对话',
  'conversation.retry':'重试上一条消息','permission.respond':'拒绝这个权限请求','model.set':'换成GLM这个模型',
  'effort.set':'把思考强度调到最高','permission.mode.set':'把权限模式调到计划模式','theme.set':'切换到深色主题',
  'workspace.remove':'移除测试工作区','settings.option.set':'把字号调大一点','settings.open':'打开设置',
  'workspace.list':'列出工作区','workspace.switch':'切换到测试工作区','workspace.openFolder':'显示工作区文件夹',
  'panel.toggle':'展开右侧面板','panel.openFile':'打开main.js这个文件','panel.tab':'切换到终端标签',
  'agent.delegate':'把部署任务派活给小助手','agent.status':'查看助手的进度','quota.console':'打开额度控制台',
  'agent.manage':'停用备份助手','quota.check':'查一下额度','schedule.list':'列出定时任务',
  'schedule.run':'立即运行备份任务','schedule.create':'新建一个每天九点的定时任务','schedule.update':'更新备份定时任务的时间',
  'schedule.result':'查看备份任务的运行结果','schedule.delete':'删除备份定时任务','panel.navigate':'刷新一下面板网页',
  'web.manage':'添加一个网页站点','web.open':'打开网页聊天','web.openChat':'打开斗地主网页聊天',
  'remote.status':'查看远程控制状态','remote.toggle':'关闭远程控制','voice.chat.control':'暂停语音聊天',
  'voice.option.set':'把语速调到1.2倍','voice.mute':'静音朗读','voice.volume.set':'把音量调小一点',
  'voice.engine.set':'换成晓晓这个声音','voice.orbSize.set':'把光球调小一点','voice.wake.pause':'暂停唤醒待命',
  'voice.end':'结束语音','voice.settings.open':'打开语音设置','voice.announce.set':'关闭主动播报',
  'window.new':'新建一个窗口','window.showMain':'显示主窗口','window.minimize':'最小化窗口','window.fullscreen':'切换全屏'};
const INPUTS={
  'conversation.rename':{name:'周报'},'conversation.rewind':{index:1},'conversation.search':{query:'部署'},
  'model.set':{model:'GLM'},'effort.set':{level:'high'},'permission.mode.set':{mode:'plan'},'theme.set':{theme:'dark'},
  'workspace.remove':{name:'测试工作区'},'settings.option.set':{key:'fontSize',numberValue:18},
  'workspace.switch':{name:'测试工作区'},'workspace.openFolder':{kind:'folder'},'panel.openFile':{path:'main.js'},
  'panel.tab':{tab:'terminal'},'agent.delegate':{agent:'小助手',task:'部署服务'},
  'agent.manage':{operation:'disable',name:'备份助手'},'schedule.run':{name:'备份'},
  'schedule.create':{name:'备份',prompt:'跑一次备份',repeat:'daily',time:'09:00'},'schedule.update':{name:'备份',enable:true},
  'schedule.result':{name:'备份'},'schedule.delete':{name:'备份'},'panel.navigate':{operation:'refresh'},
  'web.manage':{operation:'add',name:'示例',url:'https://example.com'},'web.openChat':{name:'斗地主'},
  'remote.toggle':{enable:false},'voice.chat.control':{operation:'pause'},'voice.option.set':{key:'rate',numberValue:1.2},
  'voice.mute':{muted:true},'voice.volume.set':{volume:0.5},'voice.engine.set':{voice:'晓晓'},
  'voice.orbSize.set':{size:'small'},'voice.wake.pause':{paused:true},'voice.announce.set':{enabled:false},
  'permission.respond':{allow:false},};

test('61 个动作各一句典型祈使句可达：入口必登记，本地直判或恰好一次 tools 命中',async()=>{
  assert.equal(ACTIONS.length,61);
  assert.deepEqual(Object.keys(SENTENCES).sort(),ACTIONS.map(a=>a.id).sort()); // 表覆盖全部动作且不重复
  const registry=createAppActionRegistry({executors:new Map(),now:()=>1,write:()=>{}});
  const sentenceToAction=new Map(Object.entries(SENTENCES).map(([id,text])=>[text,id]));
  let requests=0;
  const planner=createActionPlanner({chooseModel:()=>({provider:{id:'p',protocol:'openai'},model:'m'}),
    agentNames:()=>['小助手','zcode'],
    request:async({text})=>{requests++;
      const id=sentenceToAction.get(text);
      return id?{name:id,input:INPUTS[id]||{}}:null;}});
  let localCount=0;
  for(const action of ACTIONS){
    const text=SENTENCES[action.id];
    requests=0;
    const out=await planner.plan(text,{owner:'desktop:1'});
    assert.equal(out.kind,'action',`「${text}」→ ${action.id}`);
    assert.equal(out.actionId,action.id,text);
    // 入口登记不漏：本地规则命中或疑似动作（onFinal 三个门之一），防止 kind none 且 0 request
    assert.equal(gate(text),true,text);
    if(out.via==='local'){assert.equal(requests,0,`${text} 本地直判必须零请求`);localCount++;}
    else{assert.equal(out.via,'model',text);assert.equal(requests,1,`${text} 恰好一次 tools`);}
    const checked=registry.check(out.actionId,out.params); // 本地产物与表内参数都过严格校验
    assert.equal(checked.ok,true,`${text}: ${JSON.stringify(out.params)}`);
  }
  assert.ok(localCount>=11); // 常用句本地先行，其余经既有 tools
});

// 19.2：意图误判防护——否定句/客气话/闲聊零动作；agent.delegate 只认原话点名的助手。
test('否定句与客气话零进动作，agent.delegate 只在原话点名助手时可选',async()=>{
  let requests=0;
  const planner=createActionPlanner({chooseModel:()=>({provider:{id:'p',protocol:'openai'},model:'m'}),
    agentNames:()=>['zcode','codebuddy'],
    request:async()=>{requests++;return {name:'agent.delegate',input:{agent:'ZCode',task:'做点事'}};}});
  // 否定/客气/闲聊：0 次 tools、不进动作（普通聊天）
  for(const text of ['不用','不用了，先这样','不帮忙','没事','算了','不需要','不是让你打开设置','谢谢，不用动',
    '不准备派活了','别派给 ZCode','先不弄了','不做这件事']){
    const out=await planner.plan(text,{owner:'desktop:1'});
    assert.deepEqual(out,{kind:'none'},text);
    assert.equal(requests,0,`${text} 零请求`);
  }
  // 没点名助手：即使模型硬选 agent.delegate 也驳回为 unavailable（做不了）
  requests=0;
  const miss=await planner.plan('把记录删除掉',{owner:'desktop:1'});
  assert.deepEqual(miss,{kind:'unavailable'},'没点名助手的派活被驳回');
  // 明确点名：允许选择
  const hit=await planner.plan('把部署任务派给ZCode去做',{owner:'desktop:1'});
  assert.equal(hit.kind,'action');assert.equal(hit.actionId,'agent.delegate');
  // 有助手名但没有派活动词：仍驳回（「复制ZCode的结果」不是派活）
  const named=await planner.plan('复制ZCode的结果',{owner:'desktop:1'});
  assert.deepEqual(named,{kind:'unavailable'},'有名字无派活动词仍驳回');
});

test('误伤防护：裸名词/否定/引用/转述/疑问/讨论零请求零登记，运行动词不从句中抢',async()=>{
  let requests=0;
  const planner=createActionPlanner({chooseModel:()=>({provider:{id:'p',protocol:'openai'},model:'m'}),
    request:async()=>{requests++;return null;}});
  const CHAT=['工作区','定时任务','额度','对话列表','不要允许这个请求','不允许这个请求','别允许','先别允许','不要关闭远程控制',
    '「展开右侧面板」','「列出对话」','他说拒绝这个请求','能不能列出对话','怎么查看额度','额度还剩多少','这个动作运行得很快',
    '运行日志挺多的','查看记录','删掉记录','查看说明书','展开讲讲这个方案','把不要允许当成允许是不对的','拒绝这个方案',
    '如果允许一次会怎么样'];
  for(const text of CHAT){
    assert.deepEqual(await planner.plan(text,{owner:'desktop:1'}),{kind:'none'},text);
    assert.equal(gate(text),false,`入口不登记：${text}`);
  }
  assert.equal(requests,0); // 全部普通聊天：零 tools 请求
});
