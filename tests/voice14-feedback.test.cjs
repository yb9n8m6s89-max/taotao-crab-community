'use strict';
// 14.1/14.2/14.3 回归：回答窗口按「开口」顺延、auto 也要鼠标确认、别名识别与归一化。
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {resolveVoicePermission,requiresMouseRiskConfirmation}=require('../src/voice/execution-policy');
const {classifyHandoff,extractHandoffTask,normalizeHandoffNames}=require('../src/voice/handoff-intent');
const commandsFile=path.join(__dirname,'../src/voice/voice-commands.js');
function fixture(extra={}){
  assert.ok(fs.existsSync(commandsFile),'trusted voice command controller must be implemented');
  let now=1000,enabled=true,current=true;const timers=new Set(),events=[],calls=[];
  const owner='desktop:7',epoch=3,plan={id:crypto.randomUUID(),revision:1,title:'安全合成方案',cwd:'/synthetic/project'};
  const api=require(commandsFile).createVoiceCommands({getPlan:()=>plan,getSettings:()=>({voiceCommandsEnabled:enabled}),isCurrentOwner:(who,e)=>current&&who===owner&&e===epoch,
    execute:async args=>{calls.push(args);return {status:'started',executionId:crypto.randomUUID()};},now:()=>now,
    setTimer:(fn,ms)=>{const timer={fn,at:now+ms};timers.add(timer);return timer;},clearTimer:t=>timers.delete(t),onState:event=>events.push(event),...extra});
  const request={owner,epoch,planId:plan.id,revision:1};
  return {api,owner,epoch,plan,request,calls,events,setEnabled:value=>enabled=value,setCurrent:value=>current=value,
    advance(ms,run=true){now+=ms;if(run)for(const timer of [...timers])if(timer.at<=now){timers.delete(timer);timer.fn();}},
    final(text,options={}){const requestId=crypto.randomUUID();assert.equal(api.registerFinal(owner,epoch,requestId,text),true);return api.consumeFinal({...request,requestId,...options});},
    prepare(target='claude'){return api.prepare({...request,target});}};
}

// —— 14.1：5 秒内检测到开口就顺延，静音 5 秒照旧取消 ——
test('14.1 第3秒开口、说3秒并完成转写：speechStarted 顺延窗口，不被5秒取消',async()=>{
  const h=fixture(),c=h.prepare();h.api.arm({...h.request,id:c.id});
  h.advance(3000,false); // 第3秒：真实录音 scope 检测到开口（时间先走，不触发定时器）
  assert.equal(h.api.speechStarted(h.owner,h.epoch),true);
  const held=h.api.getState(h.owner,h.epoch);
  assert.equal(held.phase,'armed');assert.equal(held.deadline,34000); // 4000+30000
  h.advance(8000); // 说3秒+静音+转写，早已越过原来的 5 秒
  assert.equal(h.api.getState(h.owner,h.epoch).id,c.id);
  assert.equal((await h.final('确定')).kind,'executed');assert.equal(h.calls.length,1);
});
test('14.1 一直静音：原5秒取消不变，过期窗口不能事后延长',async()=>{
  const h=fixture(),c=h.prepare();h.api.arm({...h.request,id:c.id});
  h.advance(6000); // 5 秒定时器到点
  assert.equal(h.api.getState(h.owner,h.epoch),null);assert.equal(h.calls.length,0);
  assert.equal(h.api.speechStarted(h.owner,h.epoch),false);
});
test('14.1 一次窗口只有一次宽限：speechStarted 与 holdAnswer 共用上限，不可重复顺延',async()=>{
  const h=fixture(),c=h.prepare();h.api.arm({...h.request,id:c.id});
  h.advance(3000,false);
  assert.equal(h.api.speechStarted(h.owner,h.epoch),true);
  assert.equal(h.api.speechStarted(h.owner,h.epoch),false);
  assert.equal(h.api.holdAnswer(h.owner,h.epoch),false);
  assert.equal(h.api.getState(h.owner,h.epoch).deadline,34000);
  h.advance(31000); // 越过唯一一次宽限
  assert.equal(h.api.getState(h.owner,h.epoch),null);assert.equal(h.calls.length,0);
});
test('14.1 holdAnswer 原 API 兼容：转写开始仍可单独获得一次30秒宽限',async()=>{
  const h=fixture(),c=h.prepare();h.api.arm({...h.request,id:c.id});
  h.advance(4500,false); // 转写请求在第 4.5 秒到站
  assert.equal(h.api.holdAnswer(h.owner,h.epoch),true);
  assert.equal(h.api.getState(h.owner,h.epoch).deadline,35500);
  h.advance(2000);
  assert.equal((await h.final('确定')).kind,'executed');assert.equal(h.calls.length,1);
});
test('14.1 没有窗口或不在允许状态时拒绝延长',async()=>{
  const h=fixture(),c=h.prepare();
  assert.equal(h.api.speechStarted(h.owner,h.epoch),false); // prepared：朗读稿没有等待窗口
  h.api.arm({...h.request,id:c.id});
  h.setEnabled(false);assert.equal(h.api.speechStarted(h.owner,h.epoch),false);h.setEnabled(true);
  h.api.setPaused('lock',true);assert.equal(h.api.speechStarted(h.owner,h.epoch),false);h.api.setPaused('lock',false); // 锁屏已移除问题
  assert.equal(h.api.speechStarted('desktop:8',h.epoch),false); // 非当前 owner
  assert.equal(h.api.speechStarted(h.owner,4),false); // 旧 epoch
  const d=h.prepare();h.api.arm({...h.request,id:d.id});
  h.advance(3000,false);assert.equal(h.api.holdAnswer(h.owner,h.epoch),true);
  h.api.cancel({owner:h.owner,epoch:h.epoch});
  assert.equal(h.api.speechStarted(h.owner,h.epoch),false); // 取消后没有窗口
  assert.equal(h.calls.length,0);
});
test('14.1 取消或复述后重新 arm 的新窗口，获得属于它自己的新一次宽限',async()=>{
  const h=fixture(),c=h.prepare();h.api.arm({...h.request,id:c.id});
  h.advance(3000,false);assert.equal(h.api.speechStarted(h.owner,h.epoch),true);
  h.api.cancel({owner:h.owner,epoch:h.epoch});
  const next=h.prepare('codex');h.api.arm({...h.request,id:next.id});
  assert.equal(h.api.speechStarted(h.owner,h.epoch),true); // 新 id 的新窗口，不被旧标记挡住
  assert.equal(h.api.speechStarted(h.owner,h.epoch),false);
});

// —— 14.2：auto 与 bypassPermissions 都要鼠标确认，dontAsk 不算自动放宽 ——
test('14.2 已有对话是 auto 时也要鼠标确认；dontAsk/acceptEdits/default/plan 不需要',()=>{
  for(const [mode,risk] of [['auto',true],['bypassPermissions',true],['acceptEdits',false],['dontAsk',false],['default',false],['plan',false]]){
    const policy=resolveVoicePermission({destination:'existing-session',globalMode:'acceptEdits',existing:{sessionId:'s',permissionMode:mode,busy:false}});
    assert.equal(policy.ok,true,mode);assert.equal(policy.riskConfirm,risk,mode);
    assert.equal(requiresMouseRiskConfirmation(policy),risk,mode);
  }
});
test('14.2 follow-global 继承到 auto/bypassPermissions 同样要鼠标确认',()=>{
  for(const [mode,risk] of [['auto',true],['bypassPermissions',true],['acceptEdits',false],['dontAsk',false],['plan',false],['default',false]])
    assert.equal(resolveVoicePermission({globalMode:mode,voiceMode:'follow-global'}).riskConfirm,risk,mode);
});
test('14.2 新窗口固定 acceptEdits 的 8.7 契约不变',()=>{
  assert.deepEqual(resolveVoicePermission({globalMode:'auto',voiceMode:'acceptEdits'}),{ok:true,mode:'acceptEdits',source:'voice',riskConfirm:false});
  assert.deepEqual(resolveVoicePermission({globalMode:'bypassPermissions',voiceMode:'acceptEdits'}),{ok:true,mode:'acceptEdits',source:'voice',riskConfirm:false});
});

// —— 14.3：Club/Claud 等变体识别 + 只归一化完整别名 token ——
test('14.3 交接口令识别 Club/Claud 变体；Cloudflare/clubhouse 这类项目词不算别名',()=>{
  for(const [text,target] of [['把这个方案交给Club去做','claude'],['交给claud执行吧','claude'],['交给Cloud去做','claude'],
    ['请把这个方案交给Clouded去做','claude'],['交给克劳德去做','claude'],['让可劳德去做','claude'],
    ['把Cloudflare网站交给Claude做','claude'],['clubhouse项目交给Codex做','codex']])
    assert.deepEqual(classifyHandoff(text),{target},text);
});
test('14.3 项目词挡不住它后面的真别名：第一次出现只是子串时要继续向后找',()=>{
  // earliest 不能在 Cloudflare/clubhouse 的非完整 token 处停下，必须找到后面真正的 Cloud/Club
  assert.deepEqual(classifyHandoff('把Cloudflare网站交给Cloud做'),{target:'claude'});
  assert.deepEqual(classifyHandoff('clubhouse项目交给Club去做'),{target:'claude'});
  // 识别照常走既有拒绝规则；归一化里项目词保持原样，只有交接口令里的 Club 改回 Claude
  assert.equal(classifyHandoff('不要把Cloudflare网站交给Cloud做'),null);
  assert.equal(classifyHandoff('“clubhouse项目交给Club去做”'),null);
  const out=extractHandoffTask('clubhouse项目交给Club去做');
  assert.equal(out.target,'claude');
  assert.equal(out.task,'clubhouse项目交给Claude去做');
  assert.equal(out.excerpt,'clubhouse项目');
});
test('14.3 否定、引用、转述、疑问和普通聊天不因新别名松动',()=>{
  for(const text of ['不要交给Club去做','「交给Club去做」','他说交给Club去做','别发给claud','交给club可以吗'])
    assert.equal(classifyHandoff(text),null,text);
  for(const text of ['club','我们去club玩吧','今晚去clubhouse','clouded是什么'])
    assert.equal(classifyHandoff(text),null,text);
});
test('14.3 归一化只替换完整别名 token，项目词和无关文本原样保留',()=>{
  assert.equal(normalizeHandoffNames('把这个方案交给Club去做'),'把这个方案交给Claude去做');
  assert.equal(normalizeHandoffNames('把Cloudflare网站交给Claude做'),'把Cloudflare网站交给Claude做');
  assert.equal(normalizeHandoffNames('部署到clubhouse'),'部署到clubhouse');
  assert.equal(normalizeHandoffNames('交给ClaudeCode去做'),'交给Claude去做');
  assert.equal(normalizeHandoffNames('让Clouded和claud一起做'),'让Claude和Claude一起做');
  assert.equal(normalizeHandoffNames('交给科德克斯执行'),'交给Codex执行');
  assert.equal(normalizeHandoffNames('让可劳德去做'),'让Claude去做');
  assert.equal(normalizeHandoffNames('按原计划执行'),'按原计划执行');
  assert.equal(normalizeHandoffNames(null),null);
});
test('14.3 extractHandoffTask 在存消息/朗读稿前先归一化别名',()=>{
  const club=extractHandoffTask('把这个方案交给Club去做');
  assert.equal(club.target,'claude');assert.equal(club.kind,'refers');
  assert.equal(club.task,'把这个方案交给Claude去做');assert.equal(club.excerpt,'把这个方案');
  const cloudflare=extractHandoffTask('帮我把Cloudflare网站交给Claude做');
  assert.equal(cloudflare.target,'claude');assert.equal(cloudflare.kind,'new');
  assert.equal(cloudflare.task,'帮我把Cloudflare网站交给Claude做'); // 项目词不被改坏（task 存原话，大小写保留）
  assert.equal(cloudflare.excerpt,'帮我把cloudflare网站'); // excerpt 沿用既有的匹配层小写化；Cloudflare 没被改成 Claude
});
