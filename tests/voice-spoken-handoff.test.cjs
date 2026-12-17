'use strict';
// 10.1 全程用嘴：spoken selecting → prepared/readout → armed → execution。
// 只测主进程后端（voice-commands/handoff-intent）；字幕与按钮归 Root 的 UI。
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {createVoiceCommands}=require('../src/voice/voice-commands');
const {classifyDestinationReply}=require('../src/voice/handoff-intent');

function fixture(overrides={}){
  let now=1000,enabled=true,current=true;
  const timers=new Set(),events=[],calls=[];
  const plan={id:crypto.randomUUID(),revision:1,title:'安全合成方案',cwd:'/synthetic/project'};
  const destinations=[
    {sessionId:'session-a',title:'最近的对话',cwd:'/synthetic/project',updatedAt:900,permissionMode:'acceptEdits',busy:false},
    {sessionId:'session-b',title:'桃桃的面试准备',cwd:'/synthetic/project',updatedAt:800,permissionMode:'acceptEdits',busy:false}];
  const api=createVoiceCommands({
    getPlan:()=>({...plan}),getSettings:()=>({voiceCommandsEnabled:enabled}),isCurrentOwner:(who,e)=>current&&who===owner&&e===epoch,
    execute:async args=>{calls.push(args);return {status:'started',executionId:crypto.randomUUID()};},
    ensurePlan:async()=>({planId:plan.id,revision:plan.revision,created:true}),
    listDestinations:async()=>destinations,
    resolveDestination:async({sessionId})=>destinations.find(item=>item.sessionId===sessionId)||null,
    now:()=>now,setTimer:(fn,ms)=>{const timer={fn,at:now+ms};timers.add(timer);return timer;},clearTimer:timer=>timers.delete(timer),onState:event=>events.push(event),
    ...overrides});
  const owner='desktop:7',epoch=3;
  const request={owner,epoch,planId:plan.id,revision:1};
  return {api,owner,epoch,plan,destinations,request,calls,events,
    setEnabled:value=>enabled=value,setCurrent:value=>current=value,
    advance(ms,run=true){now+=ms;if(run)for(const timer of [...timers])if(timer.at<=now){timers.delete(timer);timer.fn();}},
    async final(text,extra={}){const requestId=crypto.randomUUID();assert.equal(api.registerFinal(owner,epoch,requestId,text),true);return api.consumeFinal({...request,...extra,requestId});},
    handoff(){return api.consumeFinal({...request,requestId:crypto.randomUUID()})&&null;},
    speak(text){const requestId=crypto.randomUUID();api.registerFinal(owner,epoch,requestId,text);return api.consumeFinal({...request,requestId});}};
}

test('the opening spoken question is exactly the documented sentence and carries turn 0',async()=>{
  const h=fixture(),out=await h.final('交给 Claude');
  assert.equal(out.kind,'destination');
  assert.equal(out.selection.prompt,'要交给 Claude，新建一个窗口，还是放进现有的对话？');
  assert.equal(out.selection.turn,0);
  assert.equal(typeof out.selection.turn,'number');
});

test('a whole handoff finishes by voice alone: 新建 → readout → arm → 确定',async()=>{
  const h=fixture(),selection=(await h.final('帮我发给cloud的去执行')).selection;
  const readout=await h.final('新建');
  assert.equal(readout.kind,'confirmation-selected');
  const c=readout.confirmation;
  assert.equal(c.phase,'prepared');assert.equal(c.destination,'new-window');
  assert.match(c.prompt,/安全合成方案/);assert.match(c.prompt,/新建窗口/);assert.match(c.prompt,/确定发送吗/);
  assert.equal(c.turn,0);
  const armed=h.api.arm({...h.request,id:c.id});
  assert.equal(armed.phase,'armed');assert.equal(armed.deadline,6000);
  const done=await h.final('确定');
  assert.equal(done.kind,'executed');assert.equal(h.calls.length,1);
  assert.equal(h.api.getState(h.owner,h.epoch),null);
});

test('spoken 发吧 confirms and 放到第二个 picks the second list entry by voice',async()=>{
  let h=fixture(),selection=(await h.final('交给 Claude')).selection;
  let out=await h.final('放到第二个');
  assert.equal(out.kind,'confirmation-selected');
  assert.equal(out.confirmation.destination,'existing-session');assert.equal(out.confirmation.sessionId,'session-a');
  h.api.arm({...h.request,id:selection.id});
  assert.equal((await h.final('发吧')).kind,'executed');assert.equal(h.calls.length,1);

  h=fixture();selection=(await h.final('交给 Claude')).selection;
  out=await h.final('放到第一个');
  assert.equal(out.confirmation.destination,'new-window');
});

test('「某某那个对话」 selects by unambiguous title, titles stay data in the backend',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  const out=await h.final('桃桃那个对话');
  assert.equal(out.kind,'confirmation-selected');
  assert.equal(out.confirmation.destination,'existing-session');assert.equal(out.confirmation.sessionId,'session-b');
  assert.match(out.confirmation.prompt,/桃桃的面试准备/);assert.match(out.confirmation.prompt,/确定发送吗/);
});

test('「放到某某那个对话」 and 「某某的那个对话」 resolve the same way',async()=>{
  let h=fixture();let selection=(await h.final('交给 Claude')).selection;
  let out=await h.final('放到桃桃的那个对话');
  assert.equal(out.confirmation.sessionId,'session-b');
  h=fixture();selection=(await h.final('交给 Claude')).selection;
  out=await h.final('桃桃的那个对话');
  assert.equal(out.confirmation.sessionId,'session-b');
});

test('an ambiguous spoken title reasks instead of guessing',async()=>{
  const h=fixture({listDestinations:async()=>[
    {sessionId:'session-a',title:'项目讨论',cwd:'/synthetic/project',permissionMode:'acceptEdits',busy:false},
    {sessionId:'session-b',title:'项目讨论二',cwd:'/synthetic/project',permissionMode:'acceptEdits',busy:false}]});
  const selection=(await h.final('交给 Claude')).selection;
  const out=await h.final('项目那个对话');
  assert.equal(out.kind,'destination');
  assert.equal(out.selection.id,selection.id);
  assert.equal(out.selection.phase,'selecting');
  assert.equal(out.selection.turn,1);
  assert.equal(out.selection.prompt,'要交给 Claude，新建一个窗口，还是放进现有的对话？');
  assert.equal(h.calls.length,0);
});

test('unknown answers reask at most twice during selecting, then cancel; chat never leaks',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  let out=await h.final('随便');
  assert.equal(out.kind,'destination');assert.equal(out.selection.turn,1);assert.equal(out.selection.id,selection.id);
  assert.equal(out.allowChat,undefined);
  out=await h.final('你今天天气怎么样');
  assert.equal(out.kind,'destination');assert.equal(out.selection.turn,2);assert.equal(out.selection.id,selection.id);
  out=await h.final('再说一遍');
  assert.deepEqual(out,{kind:'action',action:'cancel'});
  assert.equal(h.api.getState(h.owner,h.epoch),null);assert.equal(h.calls.length,0);
});

test('unknown answers during confirmation reask the readout and rearm on speak',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  const readout=await h.final('新建');
  assert.equal(readout.confirmation.phase,'prepared');
  h.api.arm({...h.request,id:selection.id});
  let out=await h.final('随便');
  assert.equal(out.kind,'confirmation-selected');
  assert.equal(out.confirmation.turn,1);
  assert.equal(out.confirmation.phase,'prepared'); // 重新朗读，等 UI 重新 arm
  assert.equal(out.confirmation.deadline,null);
  assert.match(out.confirmation.prompt,/确定发送吗/);
  const armed=h.api.arm({...h.request,id:selection.id});
  assert.equal(armed.phase,'armed');assert.equal(armed.deadline,6000);
  assert.equal((await h.final('可以')).kind,'executed');assert.equal(h.calls.length,1);
});

test('unknown answers during confirmation also cancel after two reasks',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  await h.final('新建');
  assert.equal((await h.final('随便')).confirmation.turn,1);
  assert.equal((await h.final('不知道')).confirmation.turn,2);
  assert.deepEqual(await h.final('再说一遍'),{kind:'action',action:'cancel'});
  assert.equal(h.api.getState(h.owner,h.epoch),null);assert.equal(h.calls.length,0);
});

test('a stale selection proof from turn 0 cannot choose after a reask and burns no retry',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  const stale=crypto.randomUUID();
  assert.equal(h.api.registerFinal(h.owner,h.epoch,stale,'第一个'),true); // turn 0 已铸
  const reasked=await h.final('随便');
  assert.equal(reasked.selection.turn,1);
  assert.deepEqual(await h.api.consumeFinal({...h.request,requestId:stale}),{kind:'ignored',allowChat:false});
  assert.equal(h.api.getState(h.owner,h.epoch).turn,1); // 复述次数没被吃掉
  assert.equal(h.api.getState(h.owner,h.epoch).phase,'selecting');
  assert.equal(h.calls.length,0);
  const fresh=await h.final('第一个'); // 轮次没被消耗，明确回答照常采纳
  assert.equal(fresh.kind,'confirmation-selected');
  assert.equal(fresh.confirmation.destination,'new-window');assert.equal(fresh.confirmation.turn,1);
});

test('是/可以/确定 alone never pick the default in selecting; explicit 新建 still completes',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  let out=await h.final('确定');
  assert.equal(out.kind,'destination');assert.equal(out.selection.turn,1);assert.equal(out.selection.phase,'selecting');
  out=await h.final('可以');
  assert.equal(out.kind,'destination');assert.equal(out.selection.turn,2);
  assert.equal(h.calls.length,0);
  out=await h.final('新建');
  assert.equal(out.kind,'confirmation-selected');
  assert.equal(out.confirmation.destination,'new-window');assert.equal(out.confirmation.turn,2);
  const armed=h.api.arm({...h.request,id:selection.id});
  assert.equal(armed.phase,'armed');
  assert.equal((await h.final('确定')).kind,'executed');assert.equal(h.calls.length,1);
});

test('negative phrases never pick a title by accident',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  let out=await h.final('不要发到桃桃那个对话');
  assert.equal(out.kind,'destination');assert.equal(out.selection.turn,1); // 复述而不是误选
  assert.equal(out.selection.phase,'selecting');
  out=await h.final('先别放到桃桃的那个对话');
  assert.equal(out.kind,'destination');assert.equal(out.selection.turn,2);
  assert.equal(h.calls.length,0);assert.equal(out.selection.sessionId,null);
});

test('a title embedding a handoff phrase selects by name, never starts a new handoff',async()=>{
  const destinations=[{sessionId:'session-x',title:'发给Claude的方案',cwd:'/synthetic/project',permissionMode:'acceptEdits',busy:false}];
  const h=fixture({listDestinations:async()=>destinations,
    resolveDestination:async({sessionId})=>destinations.find(item=>item.sessionId===sessionId)||null});
  const selection=(await h.final('交给 Claude')).selection;
  const out=await h.final('发给Claude的那个对话');
  assert.equal(out.kind,'confirmation-selected'); // 不是新一轮交接
  assert.equal(out.confirmation.destination,'existing-session');assert.equal(out.confirmation.sessionId,'session-x');
  assert.equal(out.confirmation.id,selection.id);
  assert.equal(h.calls.length,0);
});

test('an ambiguous handoff-phrase title still reasks instead of guessing',async()=>{
  const h=fixture({listDestinations:async()=>[
    {sessionId:'session-x',title:'发给Claude的方案',cwd:'/synthetic/project',permissionMode:'acceptEdits',busy:false},
    {sessionId:'session-y',title:'发给Claude的备份',cwd:'/synthetic/project',permissionMode:'acceptEdits',busy:false}]});
  const selection=(await h.final('交给 Claude')).selection;
  const out=await h.final('发给Claude的那个对话');
  assert.equal(out.kind,'destination');assert.equal(out.selection.id,selection.id);assert.equal(out.selection.turn,1);
  assert.equal(h.calls.length,0);
});

test('发吧 confirms with trailing punctuation; 不/等一下 still cancel',async()=>{
  assert.deepEqual(classifyDestinationReply('发吧。'),{choice:'confirm'});
  assert.deepEqual(classifyDestinationReply('发吧，'),{choice:'confirm'});
  assert.deepEqual(classifyDestinationReply('发吧'),{choice:'confirm'});
  assert.deepEqual(classifyDestinationReply('不。'),{choice:'cancel'});
  assert.deepEqual(classifyDestinationReply('等一下。'),{choice:'cancel'});
  let h=fixture(),selection=(await h.final('交给 Claude')).selection;
  await h.final('新建');
  h.api.arm({...h.request,id:selection.id});
  assert.equal((await h.final('发吧。')).kind,'executed');assert.equal(h.calls.length,1);
  h=fixture();selection=(await h.final('交给 Claude')).selection;
  await h.final('新建');h.api.arm({...h.request,id:selection.id});
  assert.deepEqual(await h.final('等一下。'),{kind:'action',action:'cancel'});
  assert.equal(h.api.getState(h.owner,h.epoch),null);assert.equal(h.calls.length,0);
});

test('spoken 不要了/不用了 cancel through the proof chain at any stage',async()=>{
  // 「不要了」不在 ACTIONS 表里，必须穿透整条 classify 链（含否定拦截）才是取消
  for(const word of ['不要了','不要了。','不用了','不用了吧']){
    let h=fixture();let selection=(await h.final('交给 Claude')).selection;
    assert.deepEqual(await h.final(word),{kind:'action',action:'cancel'});
    assert.equal(h.api.getState(h.owner,h.epoch),null);
    h=fixture();selection=(await h.final('交给 Claude')).selection;
    await h.final('新建');h.api.arm({...h.request,id:selection.id});
    assert.deepEqual(await h.final(word),{kind:'action',action:'cancel'});
    assert.equal(h.api.getState(h.owner,h.epoch),null);assert.equal(h.calls.length,0);
  }
});

test('the five-second armed timeout still cancels after a reask rearm',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  await h.final('新建');
  h.api.arm({...h.request,id:selection.id});
  await h.final('随便'); // reask → prepared
  h.api.arm({...h.request,id:selection.id});
  h.advance(5000);
  assert.equal(h.api.getState(h.owner,h.epoch),null);
  assert.equal((await h.final('确定')).kind,'ignored');assert.equal(h.calls.length,0);
});

test('unknown answers never leak into normal chat, even stale ones from a shifted phase',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  const requestId=crypto.randomUUID();
  assert.equal(h.api.registerFinal(h.owner,h.epoch,requestId,'随便'),true); // 注册于 selecting
  await h.api.select({...h.request,id:selection.id,destination:'new-window'}); // 按钮推进，阶段已变
  assert.deepEqual(await h.api.consumeFinal({...h.request,requestId}),{kind:'ignored',allowChat:false});
});

test('a 确定 spoken during armed cannot revive after a reask rearm (phase shift)',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  await h.final('新建');
  h.api.arm({...h.request,id:selection.id});
  const stale=crypto.randomUUID();
  assert.equal(h.api.registerFinal(h.owner,h.epoch,stale,'确定'),true);
  await h.final('随便'); // reask：armed → prepared，作废旧的 armed proof
  h.api.arm({...h.request,id:selection.id});
  assert.equal((await h.api.consumeFinal({...h.request,requestId:stale})).kind,'ignored');
  assert.equal(h.calls.length,0);
  assert.equal((await h.final('确定')).kind,'executed');assert.equal(h.calls.length,1);
});

test('a 确定 registered before the readout/armed shift can never confirm; fresh armed speech can',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  const early=crypto.randomUUID();
  assert.equal(h.api.registerFinal(h.owner,h.epoch,early,'确定'),true); // selecting 阶段注册
  const readout=await h.final('新建');
  h.api.arm({...h.request,id:readout.confirmation.id});
  assert.equal((await h.api.consumeFinal({...h.request,requestId:early})).kind,'ignored');
  assert.equal(h.calls.length,0);
  assert.equal((await h.final('确定')).kind,'executed');assert.equal(h.calls.length,1);
});

test('spoken confirm during prepared phase never executes and does not leak',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  const readout=await h.final('新建');
  assert.deepEqual(await h.final('确定'),{kind:'ignored',allowChat:false});
  assert.equal(h.calls.length,0);
  h.api.arm({...h.request,id:readout.confirmation.id});
  assert.equal((await h.final('发吧')).kind,'executed');
});

test('a bypassPermissions conversation says the mouse sentence and stays click-only',async()=>{
  const h=fixture({resolveDestination:async()=>({sessionId:'session-b',busy:false,permissionMode:'bypassPermissions'})});
  const selection=(await h.final('交给 Claude')).selection;
  const readout=await h.final('桃桃那个对话');
  assert.equal(readout.confirmation.riskConfirm,true);
  assert.match(readout.confirmation.prompt,/这个对话会直接执行命令，需要你用鼠标点一下确认/);
  h.api.arm({...h.request,id:selection.id});
  assert.deepEqual(await h.final('确定'),{kind:'ignored',allowChat:false});
  assert.equal(h.calls.length,0);
  const done=await h.api.confirm({...h.request,id:selection.id,source:'button'});
  assert.equal(done.kind,'executed');assert.equal(h.calls[0].sessionId,'session-b');
});

test('spoken cancel words 不/取消/等一下 abort at any spoken stage',async()=>{
  for(const word of ['不','取消','等一下']){
    let h=fixture();let selection=(await h.final('交给 Claude')).selection;
    assert.deepEqual(await h.final(word),{kind:'action',action:'cancel'});
    assert.equal(h.api.getState(h.owner,h.epoch),null);
    h=fixture();selection=(await h.final('交给 Claude')).selection;
    await h.final('新建');h.api.arm({...h.request,id:selection.id});
    assert.deepEqual(await h.final(word),{kind:'action',action:'cancel'});
    assert.equal(h.api.getState(h.owner,h.epoch),null);assert.equal(h.calls.length,0);
  }
});

test('an out-of-range spoken index reasks instead of dying silently',async()=>{
  const h=fixture(),selection=(await h.final('交给 Claude')).selection;
  const out=await h.final('第十个');
  assert.equal(out.kind,'destination');assert.equal(out.selection.turn,1);assert.equal(out.selection.id,selection.id);
});

test('title choices respect the same proof chain as indexes',async()=>{
  const h=fixture(),first=(await h.final('交给 Claude')).selection;
  const requestId=crypto.randomUUID();assert.equal(h.api.registerFinal(h.owner,h.epoch,requestId,'桃桃那个对话'),true);
  const second=(await h.final('交给 Codex')).selection;
  assert.deepEqual(await h.api.consumeFinal({...h.request,requestId}),{kind:'ignored',allowChat:false});
  assert.equal(second.phase,'selecting');
});

test('classifyDestinationReply understands the new spoken forms at the text layer',()=>{
  assert.deepEqual(classifyDestinationReply('放到第二个'),{choice:'index',index:1});
  assert.deepEqual(classifyDestinationReply('放到第一个'),{choice:'index',index:0});
  assert.deepEqual(classifyDestinationReply('发吧'),{choice:'confirm'});
  assert.deepEqual(classifyDestinationReply('不'),{choice:'cancel'});
  assert.deepEqual(classifyDestinationReply('等一下'),{choice:'cancel'});
  assert.deepEqual(classifyDestinationReply('桃桃那个对话'),{choice:'name',name:'桃桃'});
  assert.deepEqual(classifyDestinationReply('放到桃桃的那个对话'),{choice:'name',name:'桃桃'});
  for(const text of ['那个对话','现有的对话','随便聊聊'])assert.equal(classifyDestinationReply(text),null,text);
});
