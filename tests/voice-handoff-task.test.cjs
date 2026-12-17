'use strict';
// 12.1 可信 ASR 交接带新任务：旧卡在也必须按这句话存新消息、整新卡、发新卡；
// 歧义残句开口问；手动按钮链路不变。只测主进程后端。
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {createVoiceController}=require('../src/voice/controller');
const {createVoiceContext}=require('../src/voice/safety');
const {createPlanStore}=require('../src/voice/plans');
const {createVoiceCommands}=require('../src/voice/voice-commands');
const {extractHandoffTask,classifyDestinationReply}=require('../src/voice/handoff-intent');

const UTTERANCE='新建一个斗地主游戏交给Claude去做';
const sections={goal:'做一个可玩的斗地主游戏',background:'背景',steps:'步骤',files:'文件',constraints:'约束',acceptance:'验收'};
function controllerFixture(t,extra={}){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'voice-task-'))),cwd=path.join(root,'project'),data=path.join(root,'data');
  fs.mkdirSync(cwd);fs.mkdirSync(data);t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const helpers={providers:[{id:'domestic',name:'国内',region:'cn',apiKey:'fixture-private-key',protocol:'anthropic',baseUrl:'https://model.invalid',models:[{id:'chat',kind:'chat'}]}]};
  const context=createVoiceContext({home:path.join(root,'home'),dataDir:data}),plans=createPlanStore({directory:path.join(data,'plans'),contextPolicy:context});
  const calls=[],executions=[],errors=[];
  const chat=async args=>{calls.push(args);
    if(args.system.includes('全新的方案'))return {text:JSON.stringify({title:'斗地主游戏',sections})};
    if(args.system.includes('方案整理助手'))return {text:JSON.stringify({title:'合成方案',sections})};
    return {text:'先看配置。'};};
  const options={directory:path.join(data,'voice-chats'),getHelpers:()=>helpers,context,planStore:plans,
    authorizeWorkspace:value=>{if(value!==cwd)throw Error('outside');return value;},
    getPermissionMode:()=>'acceptEdits',onState:()=>{},reportError:record=>errors.push(record),
    chat,handoff:async request=>{executions.push(request);return {status:'started'};},...extra};
  return {root,cwd,data,plans,calls,executions,options,controller:createVoiceController(options)};
}
const id=()=>crypto.randomUUID();

test('extraction separates a real new task from a bare command and references',()=>{
  assert.equal(extractHandoffTask(UTTERANCE).kind,'new');
  assert.equal(extractHandoffTask('帮我把登录页改成蓝色，发给Claude').kind,'new');
  assert.equal(extractHandoffTask('交给Claude').kind,'bare');
  assert.equal(extractHandoffTask('把这个发给Claude').kind,'refers');
  assert.equal(extractHandoffTask('用原来的方案发给Claude').kind,'refers');
  assert.equal(extractHandoffTask('按刚才说的做一个斗地主，交给Claude').kind,'ambiguous');
  assert.equal(extractHandoffTask('我们聊聊天气'),null);
});

test('a trusted new task persists the utterance once and summarizes a fresh plan that omits the old card and old chat',async t=>{
  const h=controllerFixture(t);h.controller.start('one',{cwd:h.cwd});
  const old=h.controller.savePlan('one',{title:'赚钱网站立项',sections});
  await h.controller.send('one',{text:'我们来聊聊赚钱网站的旧想法',requestId:id()});
  const before=h.calls.length;
  const made=await h.controller.ensurePlan('one',{requestId:id(),text:UTTERANCE,choice:'new'});
  assert.equal(made.created,true);assert.notEqual(made.planId,old.plan.id);
  assert.equal(h.controller.getState('one').plan.id,made.planId);
  assert.equal(h.controller.getPlan('one',made.planId).title,'斗地主游戏');
  // 旧卡没有被改写：计划库里标题与修订原样保留
  assert.equal(h.plans.read(old.plan.id).title,'赚钱网站立项');
  assert.equal(h.plans.read(old.plan.id).revision,old.plan.revision);
  // 这句话恰好存了一次，且整理请求里只有这句话+项目资料，没有旧卡和旧聊天
  const record=h.controller.getState('one');
  const utterances=record.messages.filter(m=>m.role==='user'&&m.text===UTTERANCE);
  assert.equal(utterances.length,1);
  const request=h.calls.at(-1);
  assert.match(request.system,/全新的方案/);
  assert.ok(request.messages.some(m=>m.role==='user'&&m.content===UTTERANCE));
  const joined=request.messages.map(m=>m.content).join('\n');
  assert.doesNotMatch(joined,/赚钱网站/);assert.doesNotMatch(joined,/旧想法/);
  assert.doesNotMatch(request.system,/赚钱网站/);
  // 幂等：同一 requestId 重放不会再次请求或再存一条消息
  const callsAfter=h.calls.length;
  await h.controller.ensurePlan('one',{requestId:record.messages.find(m=>m.text===UTTERANCE).id,text:UTTERANCE,choice:'new'});
  assert.equal(h.calls.length,callsAfter);
  assert.equal(h.controller.getState('one').messages.filter(m=>m.text===UTTERANCE).length,1);
  assert.ok(h.calls.length>before);
});

// lowLatency 也必须随整理请求发出：思考型模型会把 3000 预算耗在推理上，
// 导致输出为空、VOICE_CHAT_FAILED（普通整理与 freshTask 同样适用）。
test('summarize keeps lowLatency on both the normal and fresh paths without changing card semantics',async t=>{
  const h=controllerFixture(t);h.controller.start('one',{cwd:h.cwd});
  const old=h.controller.savePlan('one',{title:'赚钱网站立项',sections});
  // 普通整理：带 lowLatency，JSON 仍正常成卡
  await h.controller.summarize('one',{requestId:id()});
  let request=h.calls.at(-1);
  assert.equal(request.lowLatency,true);
  assert.equal(request.maxTokens,3000);
  const summarized=h.controller.getState('one').plan;
  assert.equal(summarized.id,old.plan.id); // 普通整理沿用旧卡（既有语义）
  assert.equal(summarized.sections.goal,sections.goal);
  // freshTask：同样带 lowLatency，仍然整新卡、原话只入一次、旧卡不再被改写
  const baseline=h.plans.read(old.plan.id);
  const made=await h.controller.ensurePlan('one',{requestId:id(),text:UTTERANCE,choice:'new'});
  request=h.calls.at(-1);
  assert.equal(request.lowLatency,true);
  assert.match(request.system,/全新的方案/);
  assert.ok(request.messages.some(m=>m.role==='user'&&m.content===UTTERANCE));
  assert.equal(made.created,true);assert.notEqual(made.planId,old.plan.id);
  assert.equal(h.controller.getState('one').plan.id,made.planId);
  assert.equal(h.controller.getPlan('one',made.planId).title,'斗地主游戏');
  const record=h.controller.getState('one');
  assert.equal(record.messages.filter(m=>m.role==='user'&&m.text===UTTERANCE).length,1);
  assert.deepEqual(h.plans.read(old.plan.id),baseline);
});

// Root 真实 HTTP 对照：lowLatency 模型可能返回合法 JSON 代码围栏，但把六章节
// 展平到根部。受控兼容该真实变体：提取到规范 sections 后照常成新卡；模型给的
// id/cwd 等额外字段一概不继承，原话只存一次、旧卡不变。
test('the real flat variant (fenced JSON with six sections at the root) creates a fresh independent card',async t=>{
  const h=controllerFixture(t,{chat:async args=>{h.calls.push(args);
    if(args.system.includes('全新的方案'))return {text:'  ```json\n'+JSON.stringify({title:'斗地主游戏',cwd:'/outside/evil',id:'not-even-a-uuid',
      goal:sections.goal,background:sections.background,steps:sections.steps,files:sections.files,constraints:sections.constraints,acceptance:sections.acceptance})+'\n```  '};
    if(args.system.includes('方案整理助手'))return {text:JSON.stringify({title:'合成方案',sections})};
    return {text:'先看配置。'};}});
  h.controller.start('one',{cwd:h.cwd});
  const old=h.controller.savePlan('one',{title:'赚钱网站立项',sections});
  await h.controller.send('one',{text:'我们来聊聊赚钱网站的旧想法',requestId:id()});
  const made=await h.controller.ensurePlan('one',{requestId:id(),text:UTTERANCE,choice:'new'});
  assert.equal(made.created,true);assert.notEqual(made.planId,old.plan.id);
  const plan=h.controller.getPlan('one',made.planId);
  assert.equal(plan.title,'斗地主游戏'); // 六字段被提取为规范 sections
  assert.deepEqual(plan.sections,sections);
  assert.equal(plan.cwd,h.cwd); // 模型给的 cwd 不生效，工作区锚定本会话
  // 原话恰好存一次；旧卡原样保留
  const record=h.controller.getState('one');
  assert.equal(record.messages.filter(m=>m.role==='user'&&m.text===UTTERANCE).length,1);
  assert.equal(h.plans.read(old.plan.id).title,'赚钱网站立项');
  assert.equal(h.plans.read(old.plan.id).revision,old.plan.revision);
});

test('a nested plan inside a code fence with surrounding whitespace is still accepted',async t=>{
  const h=controllerFixture(t,{chat:async args=>{h.calls.push(args);
    if(args.system.includes('全新的方案'))return {text:'\n\n```json\n'+JSON.stringify({title:'斗地主游戏',sections})+'\n```\n'};
    if(args.system.includes('方案整理助手'))return {text:JSON.stringify({title:'合成方案',sections})};
    return {text:'先看配置。'};}});
  h.controller.start('one',{cwd:h.cwd});
  const made=await h.controller.ensurePlan('one',{requestId:id(),text:UTTERANCE,choice:'new'});
  assert.equal(made.created,true);
  assert.equal(h.controller.getPlan('one',made.planId).title,'斗地主游戏');
});

// 其余形状必须失败且不交接：不猜字段、不补缺失、不接受数组/对象章节、
// sections=null 不是展平变体。
test('partial, malformed, array/object-section and sections=null replies fail without creating a card or handing off',async t=>{
  const shapes={
    nestedPartial:JSON.stringify({title:'斗地主游戏',sections:{goal:'目标',background:'背景'}}),
    flatPartial:JSON.stringify({title:'斗地主游戏',goal:'目标',background:'背景'}),
    malformed:'```json\n{"title":"斗地主游戏",',
    flatArraySection:JSON.stringify({title:'斗地主游戏',goal:'目标',background:'背景',steps:['第一步'],files:'文件',constraints:'约束',acceptance:'验收'}),
    objectSection:JSON.stringify({title:'斗地主游戏',sections:{goal:{text:'目标'},background:'背景',steps:'步骤',files:'文件',constraints:'约束',acceptance:'验收'}}),
    nullSections:JSON.stringify({title:'斗地主游戏',sections:null})};
  for(const [name,text] of Object.entries(shapes)){
    const h=controllerFixture(t,{chat:async args=>{h.calls.push(args);
      if(args.system.includes('全新的方案'))return {text};
      if(args.system.includes('方案整理助手'))return {text:JSON.stringify({title:'合成方案',sections})};
      return {text:'先看配置。'};}});
    h.controller.start('one',{cwd:h.cwd});
    const old=h.controller.savePlan('one',{title:'赚钱网站立项',sections});
    await assert.rejects(h.controller.ensurePlan('one',{requestId:id(),text:UTTERANCE,choice:'new'}),e=>e.code==='VOICE_CHAT_FAILED',name);
    assert.equal(h.controller.getState('one').plan.id,old.plan.id,name); // 没有开出新卡
    assert.equal(h.executions.length,0,name); // 绝不交接
  }
});

test('an ambiguous residual with an old card asks first; reuse and new both resolve',async t=>{
  const h=controllerFixture(t);h.controller.start('one',{cwd:h.cwd});
  const old=h.controller.savePlan('one',{title:'赚钱网站立项',sections});
  const pending=await h.controller.ensurePlan('one',{requestId:id(),text:'按刚才说的做一个斗地主，交给Claude',choice:'ask'});
  assert.equal(pending.pending,true);assert.equal(pending.planId,old.plan.id);
  assert.equal(pending.oldTitle,'赚钱网站立项');assert.match(pending.task,/斗地主/);
  assert.equal(h.calls.length,0); // 提问阶段不发起整理请求
  const reused=await h.controller.ensurePlan('one',{requestId:id(),choice:'reuse'});
  assert.deepEqual({planId:reused.planId,revision:reused.revision,created:reused.created},{planId:old.plan.id,revision:old.plan.revision,created:false});
  const fresh=await h.controller.ensurePlan('one',{requestId:id(),text:'按刚才说的做一个斗地主，交给Claude',choice:'new'});
  assert.equal(fresh.created,true);assert.notEqual(fresh.planId,old.plan.id);
});

test('without an old card an ambiguous task is summarized fresh, and untrusted choice shapes fail closed',async t=>{
  const h=controllerFixture(t);h.controller.start('one',{cwd:h.cwd});
  const made=await h.controller.ensurePlan('one',{requestId:id(),text:'按刚才说的做一个斗地主，交给Claude',choice:'ask'});
  assert.equal(made.created,true);assert.equal(h.controller.getState('one').plan.id,made.planId);
  const h2=controllerFixture(t);h2.controller.start('one',{cwd:h2.cwd});
  await assert.rejects(h2.controller.ensurePlan('one',{requestId:id(),text:UTTERANCE,choice:'reuse'}),e=>e.code==='VOICE_COMMAND_PLAN');
  await assert.rejects(h2.controller.ensurePlan('one',{requestId:id(),text:UTTERANCE,choice:'other'}),e=>e.code==='VOICE_STATE_ERROR');
});

test('the actually dispatched handoff is the fresh plan, and manual reuse is preserved',async t=>{
  const h=controllerFixture(t);h.controller.start('one',{cwd:h.cwd});
  const old=h.controller.savePlan('one',{title:'赚钱网站立项',sections});
  const fresh=await h.controller.ensurePlan('one',{requestId:id(),text:UTTERANCE,choice:'new'});
  await h.controller.execute('one',{planId:fresh.planId,revision:fresh.revision});
  assert.equal(h.executions.length,1);assert.equal(h.executions[0].planId,fresh.planId);assert.notEqual(h.executions[0].planId,old.plan.id);
  // 无可信文本时手动链路照旧：复用当前卡片（此时是新整理的这张），行为不变
  const reused=await h.controller.ensurePlan('one',{requestId:id()});
  assert.equal(reused.planId,fresh.planId);assert.equal(reused.created,false);
});

test('both chat prompts describe the spoken pipeline and never say 点执行 (12.3)',async t=>{
  const h=controllerFixture(t);h.controller.start('one',{cwd:h.cwd});
  await h.controller.send('one',{text:'你能干什么？',requestId:id()});
  let system=h.calls.at(-1).system;
  assert.doesNotMatch(system,/点执行/);
  assert.match(system,/当前方案卡片：无/);
  assert.match(system,/交给 Claude/);
  assert.match(system,/口头确认/);
  assert.match(system,/不要让用户去点按钮/);
  await h.controller.summarize('one',{requestId:id()});
  await h.controller.send('one',{text:'继续',requestId:id()});
  system=h.calls.at(-1).system;
  assert.doesNotMatch(system,/点执行/);
  assert.match(system,/当前方案卡片：已有《合成方案》（第1版）/);
  assert.match(system,/交给 Claude/);
  assert.match(system,/口头确认/);
});

// 真实 controller 回归：整理成功后持久化的聊天回复必须说口头交接，
// 不再把用户赶去点按钮（按钮只是可选）。
test('the persisted reply after a successful summarize speaks the handoff and never demands a click',async t=>{
  const h=controllerFixture(t);h.controller.start('one',{cwd:h.cwd});
  const made=await h.controller.ensurePlan('one',{requestId:id(),text:UTTERANCE,choice:'new'});
  assert.equal(made.created,true);
  await h.controller.summarize('one',{requestId:id()});
  const reply=h.controller.getState('one').messages.filter(m=>m.role==='assistant'&&m.status==='complete').map(m=>m.text).join('\n');
  assert.doesNotMatch(reply,/点击|点执行/);
  assert.match(reply,/交给 Claude/);
  assert.match(reply,/口头提示/);
  assert.match(reply,/可选/);
});

function commandsFixture(overrides={}){
  let now=1000,enabled=true,current=true;
  const timers=new Set(),events=[],executions=[],ensureCalls=[];
  const oldPlan={id:crypto.randomUUID(),revision:1,title:'赚钱网站立项',cwd:'/synthetic/project',sections};
  const freshPlan={id:crypto.randomUUID(),revision:1,title:'斗地主游戏',cwd:'/synthetic/project',sections};
  const destinations=[{sessionId:'session-a',title:'最近的对话',cwd:'/synthetic/project',updatedAt:900,permissionMode:'acceptEdits',busy:false}];
  const api=createVoiceCommands({
    getPlan:({planId})=>planId===freshPlan.id?{...freshPlan}:{...oldPlan},
    getSettings:()=>({voiceCommandsEnabled:enabled}),isCurrentOwner:(who,e)=>current&&who===owner&&e===epoch,
    execute:async args=>{executions.push(args);return {status:'started',executionId:crypto.randomUUID()};},
    ensurePlan:async request=>{ensureCalls.push(request);
      if(request.choice==='reuse')return {planId:oldPlan.id,revision:1,created:false};
      if(request.choice==='ask')return {pending:true,planId:oldPlan.id,revision:1,oldTitle:'赚钱网站立项',task:request.text};
      if(request.choice==='new')return {planId:freshPlan.id,revision:1,created:true};
      return {planId:oldPlan.id,revision:1,created:false};},
    listDestinations:async()=>destinations,
    resolveDestination:async({sessionId})=>destinations.find(item=>item.sessionId===sessionId)||null,
    now:()=>now,setTimer:(fn,ms)=>{const timer={fn,at:now+ms};timers.add(timer);return timer;},clearTimer:timer=>timers.delete(timer),
    onState:event=>events.push(event),...overrides});
  const owner='desktop:7',epoch=3;
  return {api,owner,epoch,oldPlan,freshPlan,destinations,executions,ensureCalls,events,setEnabled:value=>enabled=value,
    advance(ms,run=true){now+=ms;if(run)for(const timer of [...timers])if(timer.at<=now){timers.delete(timer);timer.fn();}},
    async final(text,extra={},proofText){const requestId=crypto.randomUUID();assert.equal(api.registerFinal(owner,epoch,requestId,proofText||text),true);
      return api.consumeFinal({owner,epoch,requestId,...extra});}};
}

test('old card plus a task utterance: new message plan wins over the renderer-supplied old planId and is the one dispatched',async()=>{
  const h=commandsFixture();
  const out=await h.final('新建一个斗地主游戏交给 Claude 去做',{planId:h.oldPlan.id,revision:1});
  assert.equal(out.kind,'destination');assert.equal(out.created,true);
  assert.equal(out.selection.phase,'selecting');
  assert.equal(out.selection.planId,h.freshPlan.id); // 渲染层传来的旧 planId 被忽略
  const readout=await h.final('新建');
  assert.equal(readout.kind,'confirmation-selected');assert.equal(readout.confirmation.planId,h.freshPlan.id);
  assert.match(readout.confirmation.prompt,/斗地主游戏/);
  assert.match(readout.confirmation.prompt,/要做的是「做一个可玩的斗地主游戏」/); // 复述念一句真实目标
  h.api.arm({owner:h.owner,epoch:h.epoch,id:readout.confirmation.id});
  const done=await h.final('确定');
  assert.equal(done.kind,'executed');
  assert.equal(h.executions.length,1);assert.equal(h.executions[0].planId,h.freshPlan.id);assert.notEqual(h.executions[0].planId,h.oldPlan.id);
  // 整理请求带的是可信原话与 choice:new，恰好一次
  const withText=h.ensureCalls.filter(r=>r.text&&r.choice==='new');
  assert.equal(withText.length,1);assert.match(withText[0].text,/斗地主/);assert.ok(withText[0].requestId);
});

test('ambiguous residual with an old card asks 用原来的还是新做一个; spoken answers both ways',async()=>{
  // 用原来的 → 旧卡进入目的地选择
  let h=commandsFixture();
  let out=await h.final('按刚才说的做一个斗地主，交给Claude',{planId:h.oldPlan.id,revision:1});
  assert.equal(out.kind,'destination');
  let selection=out.selection;
  assert.equal(selection.phase,'plan-selecting');
  assert.equal(selection.planId,h.oldPlan.id);assert.equal(selection.revision,1); // 选定前保持旧卡
  assert.deepEqual(selection.items,[{kind:'reuse-plan',title:'赚钱网站立项'},{kind:'new-plan',title:'按刚说的内容新做方案'}]);
  assert.match(selection.prompt,/用原来的《赚钱网站立项》方案/);
  assert.match(selection.prompt,/按你刚说的『/);assert.match(selection.prompt,/斗地主/);
  let chosen=await h.final('用原来的');
  assert.equal(chosen.kind,'destination');assert.equal(chosen.selection.phase,'selecting');
  assert.equal(chosen.selection.planId,h.oldPlan.id);
  assert.equal(h.ensureCalls.at(-1).choice,'reuse');assert.equal(h.ensureCalls.at(-1).text,undefined);
  // 新做一个/用新的/第二个 → 按原话整理新卡
  h=commandsFixture();
  out=await h.final('按刚才说的做一个斗地主，交给Claude',{planId:h.oldPlan.id,revision:1});
  chosen=await h.final('新做一个');
  assert.equal(chosen.kind,'destination');assert.equal(chosen.selection.phase,'selecting');
  assert.equal(chosen.selection.planId,h.freshPlan.id);
  assert.equal(h.ensureCalls.at(-1).choice,'new');assert.match(h.ensureCalls.at(-1).text,/斗地主/);
  h=commandsFixture();
  out=await h.final('按刚才说的做一个斗地主，交给Claude',{planId:h.oldPlan.id,revision:1});
  chosen=await h.final('第二个');
  assert.equal(chosen.kind,'destination');assert.equal(chosen.selection.planId,h.freshPlan.id);
  h=commandsFixture();
  out=await h.final('按刚才说的做一个斗地主，交给Claude',{planId:h.oldPlan.id,revision:1});
  chosen=await h.final('用旧的');
  assert.equal(chosen.selection.planId,h.oldPlan.id);
});

test('plan-selecting: 是/确定 never picks, unknown reasks at most twice, cancel and expiry work',async()=>{
  let h=commandsFixture();
  let out=await h.final('按刚才说的做一个斗地主，交给Claude',{planId:h.oldPlan.id,revision:1});
  const selection=out.selection;
  out=await h.final('确定');
  assert.equal(out.kind,'destination');assert.equal(out.selection.phase,'plan-selecting');assert.equal(out.selection.turn,1);
  assert.equal(h.ensureCalls.filter(r=>r.choice==='new').length,0); // 含糊回答不发起整理
  out=await h.final('随便');
  assert.equal(out.selection.turn,2);
  assert.deepEqual(await h.final('再说一遍'),{kind:'action',action:'cancel'});
  assert.equal(h.api.getState(h.owner,h.epoch),null);assert.equal(h.executions.length,0);
  // 取消口令在任何阶段生效
  h=commandsFixture();
  await h.final('按刚才说的做一个斗地主，交给Claude',{planId:h.oldPlan.id,revision:1});
  assert.deepEqual(await h.final('不要了'),{kind:'action',action:'cancel'});
  assert.equal(h.api.getState(h.owner,h.epoch),null);
});

test('plan-selecting arm starts a five-second wait, no response cancels, stale proofs stay invalid',async()=>{
  const h=commandsFixture();
  const out=await h.final('按刚才说的做一个斗地主，交给Claude',{planId:h.oldPlan.id,revision:1});
  const selection=out.selection;
  // arm 前铸下的口头确定 proof 无效：选择阶段的「确定」只复述，永不执行
  const stale=crypto.randomUUID();
  assert.equal(h.api.registerFinal(h.owner,h.epoch,stale,'确定'),true);
  const armed=h.api.arm({owner:h.owner,epoch:h.epoch,id:selection.id});
  assert.equal(armed.phase,'plan-selecting');assert.equal(armed.deadline,6000);
  assert.equal(h.api.arm({owner:h.owner,epoch:h.epoch,id:selection.id}).deadline,6000); // 重复 arm 不顺延
  const reasked=await h.api.consumeFinal({owner:h.owner,epoch:h.epoch,requestId:stale});
  assert.equal(reasked.kind,'destination');assert.equal(reasked.selection.phase,'plan-selecting');
  assert.equal(reasked.selection.turn,1);
  assert.equal(h.ensureCalls.filter(r=>r.choice==='new').length,0);
  assert.equal(h.executions.length,0);
  // 5 秒无回答（未经复述）取消
  const h1=commandsFixture();
  const opening=await h1.final('按刚才说的做一个斗地主，交给Claude',{planId:h1.oldPlan.id,revision:1});
  h1.api.arm({owner:h1.owner,epoch:h1.epoch,id:opening.selection.id});
  h1.advance(5000);
  assert.equal(h1.api.getState(h1.owner,h1.epoch),null);
  // 复述清掉 deadline，新回答照常采纳
  const h2=commandsFixture();
  const first=await h2.final('按刚才说的做一个斗地主，交给Claude',{planId:h2.oldPlan.id,revision:1});
  h2.api.arm({owner:h2.owner,epoch:h2.epoch,id:first.selection.id});
  const again=await h2.final('随便');
  assert.equal(again.selection.deadline,null);
  const chosen=await h2.final('新做一个');
  assert.equal(chosen.kind,'destination');assert.equal(chosen.selection.planId,h2.freshPlan.id);
});

test('plan-choice values are refused outside the plan-selecting phase',async()=>{
  const h=commandsFixture();
  const selection=(await h.final('交给 Claude')).selection;
  assert.equal(await h.api.select({owner:h.owner,epoch:h.epoch,id:selection.id,destination:'reuse-plan'}),null);
  assert.equal(await h.api.select({owner:h.owner,epoch:h.epoch,id:selection.id,destination:'new-plan'}),null);
  assert.equal(h.api.getState(h.owner,h.epoch).phase,'selecting'); // 状态没有被破坏
  const chosen=await h.api.select({owner:h.owner,epoch:h.epoch,id:selection.id,destination:'new-window'});
  assert.equal(chosen.phase,'prepared');
});

test('holdAnswer gives an in-window transcription a bounded grace without changing phase, turn or proof binding',async()=>{
  // 4 秒开口、转写开始：远超原 5 秒窗口也能确认，绑定不变
  let h=commandsFixture();
  let selection=(await h.final('交给 Claude')).selection;
  let readout=await h.api.select({owner:h.owner,epoch:h.epoch,id:selection.id,destination:'new-window'});
  h.api.arm({owner:h.owner,epoch:h.epoch,id:readout.id});
  h.advance(4000);
  assert.equal(h.api.holdAnswer(h.owner,h.epoch),true);
  const state=h.api.getState(h.owner,h.epoch);
  assert.equal(state.phase,'armed');assert.equal(state.turn,0);
  h.advance(10000); // 原本 5 秒窗口早已过去
  const proof=crypto.randomUUID();
  assert.equal(h.api.registerFinal(h.owner,h.epoch,proof,'确定'),true);
  assert.equal((await h.api.consumeFinal({owner:h.owner,epoch:h.epoch,requestId:proof})).kind,'executed');
  assert.equal(h.executions.length,1);
  // 静音（没有在途转写、没人 hold）：5 秒照旧取消
  h=commandsFixture();
  selection=(await h.final('交给 Claude')).selection;
  readout=await h.api.select({owner:h.owner,epoch:h.epoch,id:selection.id,destination:'new-window'});
  h.api.arm({owner:h.owner,epoch:h.epoch,id:readout.id});
  h.advance(5000);
  assert.equal(h.api.getState(h.owner,h.epoch),null);
  assert.equal(h.executions.length,0);
  // hold 只顺延等待，不执行、不改变阶段
  h=commandsFixture();
  selection=(await h.final('交给 Claude')).selection;
  readout=await h.api.select({owner:h.owner,epoch:h.epoch,id:selection.id,destination:'new-window'});
  h.api.arm({owner:h.owner,epoch:h.epoch,id:readout.id});
  assert.equal(h.api.holdAnswer(h.owner,h.epoch),true);
  assert.equal(h.api.getState(h.owner,h.epoch).phase,'armed');
  assert.equal(h.executions.length,0);
  // hold 之后建立的新问题让旧 proof 失效
  const stale=crypto.randomUUID();
  assert.equal(h.api.registerFinal(h.owner,h.epoch,stale,'确定'),true);
  h.api.prepare({owner:h.owner,epoch:h.epoch,planId:h.oldPlan.id,revision:1,target:'claude'});
  assert.equal((await h.api.consumeFinal({owner:h.owner,epoch:h.epoch,requestId:stale})).kind,'ignored');
  assert.equal(h.executions.length,0);
});

test('cancelling during the new-plan ensurePlan await never opens a new question',async()=>{
  let release;const gate=new Promise(r=>release=r);
  let api,ensureCount=0;
  const h=commandsFixture({
    ensurePlan:async request=>{ensureCount++;
      if(request.choice==='reuse')return {planId:h.oldPlan.id,revision:1,created:false};
      if(request.choice==='ask')return {pending:true,planId:h.oldPlan.id,revision:1,oldTitle:'赚钱网站立项',task:request.text};
      return gate.then(()=>({planId:h.freshPlan.id,revision:1,created:true}));},
    getPlan:({planId})=>planId===h.freshPlan.id?{...h.freshPlan}:{...h.oldPlan}});
  api=h.api;
  const out=await h.final('按刚才说的做一个斗地主，交给Claude',{planId:h.oldPlan.id,revision:1});
  const pending=api.select({owner:h.owner,epoch:h.epoch,id:out.selection.id,destination:'new-plan'});
  assert.equal(api.cancel({owner:h.owner,epoch:h.epoch}),true);
  release();
  assert.equal(await pending,null); // 不开新问题
  assert.equal(api.getState(h.owner,h.epoch),null);
  assert.equal(ensureCount,2); // ask 一次 + new 一次（已发起，但结果被丢弃）
  assert.equal(h.events.filter(e=>e.confirmation&&e.confirmation.phase==='selecting').length,0);
  assert.equal(h.executions.length,0);
});

test('closing the owner during the handoff summarize await never starts a question',async()=>{
  let release;const gate=new Promise(r=>release=r);
  const h=commandsFixture({ensurePlan:async()=>gate.then(()=>({planId:h.freshPlan.id,revision:1,created:true}))});
  const requestId=crypto.randomUUID();
  assert.equal(h.api.registerFinal(h.owner,h.epoch,requestId,'帮我发给cloud的去执行'),true);
  const pending=h.api.consumeFinal({owner:h.owner,epoch:h.epoch,requestId});
  h.api.closeOwner(h.owner,h.epoch);
  release();
  await assert.rejects(pending,e=>e.code==='VOICE_COMMAND_INVALID');
  assert.equal(h.api.getState(h.owner,h.epoch),null);
  assert.equal(h.executions.length,0);
});

test('successful new-plan replace is atomic: no null confirmation between question and picker, and concurrent selects cannot double-resolve',async()=>{
  let release;const gate=new Promise(r=>release=r);
  const h=commandsFixture({ensurePlan:async request=>{
    if(request.choice==='reuse')return {planId:h.oldPlan.id,revision:1,created:false};
    if(request.choice==='ask')return {pending:true,planId:h.oldPlan.id,revision:1,oldTitle:'赚钱网站立项',task:request.text};
    return gate.then(()=>({planId:h.freshPlan.id,revision:1,created:true}));}});
  const out=await h.final('按刚才说的做一个斗地主，交给Claude',{planId:h.oldPlan.id,revision:1});
  const first=h.api.select({owner:h.owner,epoch:h.epoch,id:out.selection.id,destination:'new-plan'});
  assert.equal(await h.api.select({owner:h.owner,epoch:h.epoch,id:out.selection.id,destination:'new-plan'}),null);
  release();
  const selection=await first;
  assert.equal(selection.phase,'selecting');assert.equal(selection.planId,h.freshPlan.id);
  // 事件流里没有中间 null（问题→选择框原子替换），选择框只通知一次
  assert.equal(h.events.filter(e=>e.confirmation===null).length,0);
  assert.equal(h.events.filter(e=>e.confirmation&&e.confirmation.phase==='selecting').length,1);
  assert.equal(selection.id,h.events.at(-1).confirmation.id);
});

test('「新简」 homophone is adopted only in the active ordinary window selector and never confirms or executes',async()=>{
  assert.deepEqual(classifyDestinationReply('新简'),{choice:'index',index:0,homophone:true});
  // 普通窗口选择阶段：当作「新建」推进
  let h=commandsFixture();
  let selection=(await h.final('交给 Claude')).selection;
  let out=await h.final('新简');
  assert.equal(out.kind,'confirmation-selected');
  assert.equal(out.confirmation.destination,'new-window');
  assert.equal(h.executions.length,0);
  // prepared/armed 阶段：不是确认、不执行；按没听懂复述（同「随便」的既有语义）
  h=commandsFixture();
  selection=(await h.final('交给 Claude')).selection;
  const readout=await h.api.select({owner:h.owner,epoch:h.epoch,id:selection.id,destination:'new-window'});
  h.api.arm({owner:h.owner,epoch:h.epoch,id:readout.id});
  out=await h.final('新简');
  assert.equal(out.kind,'confirmation-selected'); // 复述，而非确认
  assert.equal(out.confirmation.turn,1);assert.equal(out.confirmation.phase,'prepared');
  assert.equal(h.executions.length,0);
  // plan-selecting 阶段：不被当成「用原来的」或「新做一个」，复述一次
  h=commandsFixture();
  out=await h.final('按刚才说的做一个斗地主，交给Claude',{planId:h.oldPlan.id,revision:1});
  out=await h.final('新简');
  assert.equal(out.kind,'destination');assert.equal(out.selection.phase,'plan-selecting');assert.equal(out.selection.turn,1);
  assert.equal(h.ensureCalls.filter(r=>r.choice==='reuse'||r.choice==='new').length,0);
  // 空闲：进普通聊天，绝不变成交接/执行
  h=commandsFixture();
  assert.deepEqual(await h.final('新简'),{kind:'ignored',allowChat:true});
  assert.equal(h.executions.length,0);
});

test('a retry of a failed fresh task cannot smuggle the old card and adds no duplicate message',async t=>{
  let failFresh=true;
  const h=controllerFixture(t,{chat:async args=>{h.calls.push(args);
    if(args.system.includes('全新的方案')){if(failFresh)throw Object.assign(new Error('down'),{code:'UP'});
      return {text:JSON.stringify({title:'斗地主游戏',sections})};}
    if(args.system.includes('方案整理助手'))return {text:JSON.stringify({title:'合成方案',sections})};
    return {text:'先看配置。'};}});
  h.controller.start('one',{cwd:h.cwd});
  const old=h.controller.savePlan('one',{title:'赚钱网站立项',sections});
  const requestId=id();
  await assert.rejects(h.controller.ensurePlan('one',{requestId,text:UTTERANCE,choice:'new'}),e=>e.code==='VOICE_CHAT_FAILED');
  let record=h.controller.getState('one');
  const before=record.messages.length;
  assert.equal(record.messages.filter(m=>m.id===requestId).length,1); // 这句话存了一次
  assert.equal(record.plan.id,old.plan.id); // 旧卡没有被误当成新任务结果
  // 同一 requestId 的失败重试必须继续失败，不再追加消息
  await assert.rejects(h.controller.ensurePlan('one',{requestId,text:UTTERANCE,choice:'new'}),e=>e.code==='VOICE_CHAT_FAILED');
  record=h.controller.getState('one');
  assert.equal(record.messages.length,before);
  assert.equal(record.messages.filter(m=>m.text===UTTERANCE).length,1);
  assert.equal(h.plans.read(old.plan.id).title,'赚钱网站立项');
  // 换新 proof 重试可以成功
  failFresh=false;
  const made=await h.controller.ensurePlan('one',{requestId:id(),text:UTTERANCE,choice:'new'});
  assert.equal(made.created,true);assert.notEqual(made.planId,old.plan.id);
  assert.equal(h.controller.getState('one').plan.id,made.planId);
});

// 真实 createVoiceController + createVoiceCommands 组合（getPlan 只认当前卡）：
// 「新做一个」换卡之后旧 planId 注定读不回来，选择必须照样成立并发对卡。
test('real controller wiring: 新做一个 still selects and dispatches the fresh plan through the current-plan-only getPlan',async t=>{
  const owner='desktop:5',epoch=1;
  const h=controllerFixture(t);h.controller.start(owner,{cwd:h.cwd});
  const old=h.controller.savePlan(owner,{title:'赚钱网站立项',sections});
  let now=1000;const timers=new Set(),executions=[];
  const commands=createVoiceCommands({
    getPlan:({owner,planId})=>h.controller.getPlan(owner,planId),
    execute:async args=>{executions.push(args);return h.controller.execute(args.owner,args);},
    getSettings:()=>({voiceCommandsEnabled:true}),isCurrentOwner:()=>true,
    ensurePlan:({owner:who,requestId,text,choice})=>h.controller.ensurePlan(who,{requestId,...(text!==undefined?{text,choice}:{})}),
    listDestinations:who=>h.controller.listDestinations(who),
    now:()=>now,setTimer:(fn,ms)=>{const timer={fn,at:now+ms};timers.add(timer);return timer;},clearTimer:timer=>timers.delete(timer),
    onState:()=>{}});
  const final=async text=>{const requestId=crypto.randomUUID();
    assert.equal(commands.registerFinal(owner,epoch,requestId,text),true);
    return commands.consumeFinal({owner,epoch,requestId});};
  const asked=await final('按刚才说的做一个斗地主，交给Claude');
  assert.equal(asked.kind,'destination');assert.equal(asked.selection.phase,'plan-selecting');
  assert.equal(asked.selection.planId,old.plan.id); // 选定前保持旧卡
  const chosen=await final('新做一个');
  assert.equal(chosen.kind,'destination');assert.equal(chosen.selection.phase,'selecting');
  assert.notEqual(chosen.selection.planId,old.plan.id);
  assert.equal(h.controller.getState(owner).plan.id,chosen.selection.planId); // getter 只认换上的新卡
  const readout=await commands.select({owner,epoch,id:chosen.selection.id,destination:'new-window'});
  assert.equal(readout.phase,'prepared');
  assert.equal(commands.arm({owner,epoch,id:readout.id}).phase,'armed');
  const done=await final('确定');
  assert.equal(done.kind,'executed');
  assert.equal(executions.length,1);assert.equal(h.executions.length,1);
  assert.equal(h.executions[0].planId,chosen.selection.planId); // 实际交出去的是新卡
  assert.notEqual(h.executions[0].planId,old.plan.id);
});

test('holdAnswer is one finite grace per armed window, never extendable by repeats',async()=>{
  // prepared 朗读稿没有等待窗口：不接受宽限
  let h=commandsFixture();
  let selection=(await h.final('交给 Claude')).selection;
  let readout=await h.api.select({owner:h.owner,epoch:h.epoch,id:selection.id,destination:'new-window'});
  assert.equal(h.api.holdAnswer(h.owner,h.epoch),false); // prepared（deadline=null）
  h.api.arm({owner:h.owner,epoch:h.epoch,id:readout.id});
  assert.equal(h.api.holdAnswer(h.owner,h.epoch),true);
  const held=h.api.getState(h.owner,h.epoch);
  assert.equal(held.phase,'armed');assert.equal(held.deadline,31000);
  // 重复 hold：不再顺延，截止时间保持第一次的值（时间前进了也一样；
  // 旧实现会在 10000 再顺延到 40000）
  h.advance(9000);
  assert.equal(h.api.holdAnswer(h.owner,h.epoch),false);
  assert.equal(h.api.getState(h.owner,h.epoch).deadline,31000);
  // 30 秒宽限到点后最终超时取消，绝不执行
  h.advance(21000);
  assert.equal(h.api.getState(h.owner,h.epoch),null);
  assert.equal(h.executions.length,0);
  // 复述→重新 arm 之后是一个新的已铸窗口：可以获得属于它自己的一次宽限
  h=commandsFixture();
  selection=(await h.final('交给 Claude')).selection;
  readout=await h.api.select({owner:h.owner,epoch:h.epoch,id:selection.id,destination:'new-window'});
  h.api.arm({owner:h.owner,epoch:h.epoch,id:readout.id});
  assert.equal(h.api.holdAnswer(h.owner,h.epoch),true);
  const reasked=await h.final('随便');
  assert.equal(reasked.confirmation.phase,'prepared');assert.equal(reasked.confirmation.deadline,null);
  assert.equal(h.api.holdAnswer(h.owner,h.epoch),false); // 重新朗读前没有窗口
  h.api.arm({owner:h.owner,epoch:h.epoch,id:reasked.confirmation.id});
  assert.equal(h.api.holdAnswer(h.owner,h.epoch),true); // 新窗口的新一次宽限
  // plan-selecting 阶段同理：arm 前拒绝，arm 后一次
  h=commandsFixture();
  const plan=(await h.final('按刚才说的做一个斗地主，交给Claude',{planId:h.oldPlan.id,revision:1})).selection;
  assert.equal(h.api.holdAnswer(h.owner,h.epoch),false); // 未 arm
  h.api.arm({owner:h.owner,epoch:h.epoch,id:plan.id});
  assert.equal(h.api.holdAnswer(h.owner,h.epoch),true);
  assert.equal(h.api.holdAnswer(h.owner,h.epoch),false);
});

test('cancel during the picker await then reopen: the stale promise can neither question nor dispatch and the new question survives',async()=>{
  let release;const gate=new Promise(r=>release=r);
  const h=commandsFixture({listDestinations:async()=>gate.then(()=>h.destinations)});
  const requestId=crypto.randomUUID();
  assert.equal(h.api.registerFinal(h.owner,h.epoch,requestId,'交给 Claude'),true);
  const pending=h.api.consumeFinal({owner:h.owner,epoch:h.epoch,requestId,planId:h.oldPlan.id,revision:1});
  h.api.closeOwner(h.owner,h.epoch); // 在途选择期间关窗
  const reopened=h.api.prepare({owner:h.owner,epoch:h.epoch,planId:h.oldPlan.id,revision:1,target:'claude'}); // 同键重开
  release();
  await assert.rejects(pending,e=>e.code==='VOICE_COMMAND_INVALID'); // 旧 promise 绝不开题
  assert.equal(h.api.getState(h.owner,h.epoch).id,reopened.id); // 新问题原样保留
  assert.equal(h.events.filter(e=>e.confirmation&&e.confirmation.phase==='selecting').length,0);
  assert.equal(h.executions.length,0);
});

test('many closed and cancelled owners stay bounded and never exhaust later sessions',async()=>{
  const h=commandsFixture();
  for(let i=0;i<300;i++)h.api.closeOwner('desktop:'+(100+i),h.epoch); // 大量已关 owner 不留尾巴
  for(let i=0;i<50;i++){h.api.cancel({owner:h.owner,epoch:h.epoch});h.api.closeOwner(h.owner,h.epoch);} // 同键反复取消/关窗
  const out=await h.final('交给 Claude',{planId:h.oldPlan.id,revision:1});
  assert.equal(out.kind,'destination');assert.equal(out.selection.phase,'selecting');
  const readout=await h.api.select({owner:h.owner,epoch:h.epoch,id:out.selection.id,destination:'new-window'});
  h.api.arm({owner:h.owner,epoch:h.epoch,id:readout.id});
  assert.equal((await h.final('确定')).kind,'executed');
  assert.equal(h.executions.length,1);
});

test('dispose clears every added lifecycle state and late gated work stays dead',async()=>{
  let release;const gate=new Promise(r=>release=r);
  const h=commandsFixture({listDestinations:async()=>gate.then(()=>h.destinations)});
  const requestId=crypto.randomUUID();
  assert.equal(h.api.registerFinal(h.owner,h.epoch,requestId,'交给 Claude'),true);
  const pending=h.api.consumeFinal({owner:h.owner,epoch:h.epoch,requestId,planId:h.oldPlan.id,revision:1});
  h.api.dispose();
  release();
  await assert.rejects(pending,e=>e.code==='VOICE_COMMAND_INVALID');
  assert.equal(h.api.registerFinal(h.owner,h.epoch,crypto.randomUUID(),'交给 Claude'),false);
  assert.equal(h.api.getState(h.owner,h.epoch),null);
  assert.equal(h.executions.length,0);
});
