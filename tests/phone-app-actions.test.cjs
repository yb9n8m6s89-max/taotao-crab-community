'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createPhoneActions}=require('../src/app-actions/phone');
function fixture(){
  let alive=true,windowEpoch=1,native=false;const calls=[],actions={
    'conversation.new':{id:'conversation.new',title:'新建对话',risk:'normal',phoneAllowed:true},
    'conversation.send':{id:'conversation.send',title:'发送消息',risk:'risky',phoneAllowed:true},
    'conversation.delete':{id:'conversation.delete',title:'删除对话',risk:'risky',phoneAllowed:false}};
  const registry={check:(id,params)=>actions[id]?{ok:true,action:actions[id],params}:({ok:false}),needsNative:()=>native,
    execute:async input=>(calls.push(input),{status:'ok',text:'已完成'})};
  const api=createPhoneActions({registry,plan:async text=>({kind:'action',actionId:text,params:text==='conversation.send'?{text:'hello'}:{}}),resolve:({params})=>({ok:true,params,targetRef:'new:1'}),
    bind:()=>({owner:'desktop:1',epoch:windowEpoch,cwd:'/fixture',mobileTargetKey:'1'}),isCurrent:(_phone,binding)=>alive&&binding.epoch===windowEpoch,summarize:()=> '确认内容',now:()=>1000});
  return {api,calls,stop:()=>alive=false,reload:()=>windowEpoch++,native:()=>native=true};
}
test('13B phone normal action uses shared registry and unknown or forbidden actions fail closed',async()=>{
  const h=fixture();assert.equal((await h.api.intent('phone:one','conversation.new')).kind,'result');assert.equal(h.calls[0].source,'phone');
  assert.equal((await h.api.intent('phone:one','conversation.delete')).kind,'denied');assert.equal(h.calls.length,1);
});
test('13B phone risky send requires one confirmation and native-required actions remain forbidden',async()=>{
  const h=fixture(),pending=await h.api.intent('phone:one','conversation.send');assert.equal(pending.kind,'confirm');
  assert.equal((await h.api.confirm('phone:other',pending.confirmationId)).kind,'denied');assert.equal(h.calls.length,0);
  assert.equal((await h.api.confirm('phone:one',pending.confirmationId)).kind,'result');assert.equal(h.calls.length,1);assert.ok(h.calls[0].phoneProof);
  assert.equal((await h.api.confirm('phone:one',pending.confirmationId)).kind,'denied');h.native();assert.equal((await h.api.intent('phone:one','conversation.send')).kind,'denied');assert.equal(h.calls.length,1);
});
test('13B shared registry refuses phone-disabled and native actions regardless of supplied flags',async()=>{
  const {createAppActionRegistry}=require('../src/app-actions/registry');let calls=0;
  const registry=createAppActionRegistry({executors:new Map([['conversation.delete',async()=>{calls++;}],['conversation.send',async()=>{calls++;}]]),assessNative:()=> 'native'});
  const deleted=await registry.execute({actionId:'conversation.delete',params:{},owner:'desktop:1',epoch:1,source:'phone',riskAcknowledged:true,nativeConfirmed:true});
  const sent=await registry.execute({actionId:'conversation.send',params:{text:'hello'},owner:'desktop:1',epoch:1,source:'phone',riskAcknowledged:true,nativeConfirmed:true});
  assert.notEqual(deleted.status,'ok');assert.notEqual(sent.status,'ok');assert.equal(calls,0);
});
test('13B shared registry executes permitted phone normal actions and requires confirmation for risky actions',async()=>{
  const {createAppActionRegistry}=require('../src/app-actions/registry');let calls=0;
  const registry=createAppActionRegistry({executors:new Map([['conversation.new',async()=>{calls++;return {status:'ok'};}],['conversation.send',async()=>{calls++;return {status:'ok'};}]]),assessNative:()=> 'voice'});
  assert.notEqual((await registry.execute({actionId:'conversation.new',params:{},owner:'desktop:1',epoch:1,source:'phone'})).status,'ok');
  assert.equal((await registry.execute({actionId:'conversation.new',params:{},owner:'desktop:1',epoch:1,source:'phone',phoneProof:'01234567-89ab-4def-8123-456789abcdef'})).status,'ok');
  assert.notEqual((await registry.execute({actionId:'conversation.send',params:{text:'hello'},owner:'desktop:1',epoch:1,source:'phone'})).status,'ok');
  assert.equal(calls,1);
});
test('13B phone cannot start a scheduled task with unverified inherited permissions',async()=>{
  const {createAppActionRegistry}=require('../src/app-actions/registry');let started=0;
  const registry=createAppActionRegistry({executors:new Map([['schedule.run',async()=>{started++;}]]),assessNative:()=> 'voice'});
  const result=await registry.execute({actionId:'schedule.run',params:{name:'fixture'},owner:'desktop:1',epoch:1,source:'phone',riskAcknowledged:true});
  assert.notEqual(result.status,'ok');assert.equal(started,0);
});
test('13B phone stop and close without a private proof fail closed',async()=>{
 const {createAppActionRegistry}=require('../src/app-actions/registry');let executed=0;
 const registry=createAppActionRegistry({executors:new Map(['conversation.stop','conversation.close'].map(id=>[id,async()=>{executed++;return {status:'ok'};}]))});
 for(const actionId of ['conversation.stop','conversation.close']){
  const result=await registry.execute({actionId,params:{},owner:'desktop:1',epoch:1,source:'phone'});assert.equal(result.status,'denied');assert.match(result.error,/电脑/);
 }
 assert.equal(executed,0);
});
test('13B confirmed scheduled task uses a snapshot and a revocable final guard',async()=>{
 let online=true,task={id:'one',name:'备份',prompt:'安全测试',permissionMode:'default'},captured,finish,writes=0;const wait=new Promise(r=>finish=r);
 const registry={check:(id,params)=>({ok:true,params,action:{id,title:'运行定时任务',risk:'risky',phoneAllowed:true}}),needsNative:()=>false,execute:async input=>{captured=input;await wait;input.phoneGuard();writes++;return {status:'ok'};}};
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'schedule.run',params:{name:'备份'}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>online,getActionSnapshot:()=>({...task}),summarize:()=> '运行定时任务备份'});
 const pending=await gate.intent('phone:one','运行备份');assert.equal(pending.kind,'confirm');const running=gate.confirm('phone:one',pending.confirmationId);await new Promise(r=>setImmediate(r));assert.equal(typeof captured.phoneGuard,'function');
 online=false;gate.close('phone:one');finish();assert.equal((await running).kind,'denied');assert.equal(writes,0);
});
test('13B schedule changes between confirmation and execution are rejected',async()=>{
 let prompt='原内容',executions=0;const registry={check:(id,params)=>({ok:true,params,action:{id,title:'运行定时任务',risk:'risky',phoneAllowed:true}}),needsNative:()=>false,execute:async()=>{executions++;return {status:'ok'};}};
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'schedule.run',params:{name:'备份'}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true,getActionSnapshot:()=>({id:'one',prompt}),summarize:()=> '运行定时任务备份'});
 const pending=await gate.intent('phone:one','运行备份');assert.equal(pending.kind,'confirm');prompt='改变后的内容';assert.equal((await gate.confirm('phone:one',pending.confirmationId)).kind,'denied');assert.equal(executions,0);
});
for(const change of ['prompt','permissionMode','remoteSafeMode','deleted'])test(`13B phone schedule is cancelled if ${change} changes while preparing`,async()=>{
 let state={id:'one',prompt:'原内容',permissionMode:'default',remoteSafeMode:true},release,writes=0;const wait=new Promise(r=>release=r);
 const registry={check:(id,params)=>({ok:true,params,action:{id,title:'运行定时任务',risk:'risky',phoneAllowed:true}}),needsNative:()=>false,execute:async input=>{await wait;input.phoneGuard();writes++;return {status:'ok'};}};
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'schedule.run',params:{name:'备份'}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true,getActionSnapshot:()=>state,summarize:()=> '运行备份'});
 const pending=await gate.intent('phone:one','运行备份'),running=gate.confirm('phone:one',pending.confirmationId);await new Promise(r=>setImmediate(r));if(change==='deleted')state=null;else state={...state,[change]:change==='remoteSafeMode'?false:'changed'};release();assert.equal((await running).kind,'denied');assert.equal(writes,0);
});
test('13B phone pause controls only its own active voice session with a live guard',async()=>{
 const calls=[],registry={check:(id,params)=>({ok:true,params,action:{id,title:'语音控制',risk:'normal',phoneAllowed:true}}),needsNative:()=>false,execute:async input=>{input.phoneGuard();calls.push([input.phoneOwner,input.params.operation]);return {status:'ok'};}};
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'voice.chat.control',params:{operation:'pause'}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true});
 assert.equal((await gate.intent('phone:one','暂停语音聊天')).kind,'result');assert.deepEqual(calls,[['phone:one','pause']]);
});
test('13B handoff only opens a plan for a clear existing Claude request',async()=>{
 let executed=0;const registry={check:(id,params)=>({ok:true,params,action:{id,title:'语音控制',risk:'normal',phoneAllowed:true}}),needsNative:()=>false,execute:async()=>{executed++;return {status:'ok'};}};
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'voice.chat.control',params:{operation:'handoff'}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true});
 assert.equal((await gate.intent('phone:one','交给 Claude')).voiceControl,'handoff');assert.equal((await gate.intent('phone:one','新建斗地主交给 Claude 去做')).voiceControl,'handoff');for(const text of ['交给 Codex','别交给 Claude'])assert.notEqual((await gate.intent('phone:one',text)).voiceControl,'handoff');assert.equal(executed,2);
});
test('13B local rules recognize a Claude handoff without requiring the planning model',async()=>{
 const {createActionPlanner}=require('../src/app-actions/planner');const planner=createActionPlanner(),registry={check:(id,params)=>({ok:true,params,action:{id,title:'语音控制',risk:'normal',phoneAllowed:true}}),needsNative:()=>false,execute:async()=>({status:'ok'})};
 const gate=createPhoneActions({registry,plan:(text,ctx)=>planner.plan(text,ctx),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true});assert.equal((await gate.intent('phone:one','把这个方案交给 Claude')).voiceControl,'handoff');
});
test('13B negative, quoted or questioning handoff text cannot be turned into summarize by a planner',async()=>{
 let plans=0,executions=0;const registry={check:(id,params)=>({ok:true,params,action:{id,title:'语音控制',risk:'normal',phoneAllowed:true}}),needsNative:()=>false,execute:async()=>{executions++;return {status:'ok'};}};
 const gate=createPhoneActions({registry,plan:async()=>{plans++;return {kind:'action',actionId:'voice.chat.control',params:{operation:'summarize'}};},resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true});
 for(const text of ['不要把这个方案交给 Claude','他说“交给 Claude”','是否应该交给 Codex？','不要让Claude做这个方案','不要把方案交给Ｃｌａｕｄｅ'])assert.equal((await gate.intent('phone:one',text)).kind,'chat');assert.equal(plans,0);assert.equal(executions,0);
});
test('13B phone ends only its own surface and cannot invoke without a phone guard',async()=>{
 const {createAppActionRegistry}=require('../src/app-actions/registry');let ended=0;
 const registry=createAppActionRegistry({executors:new Map([['voice.end',async({phoneGuard,phoneOwner})=>{phoneGuard();assert.equal(phoneOwner,'phone:one');ended++;return {status:'ok'};}]])});
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'voice.end',params:{}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true});
 assert.equal((await gate.intent('phone:one','结束语音')).voiceControl,'end');assert.notEqual((await registry.execute({actionId:'voice.end',params:{},owner:'desktop:1',epoch:1,source:'phone'})).status,'ok');assert.equal(ended,1);
});
test('13B phone voice summarize operates on its own session and returns a bounded control result',async()=>{
 const calls=[],registry={check:(id,params)=>({ok:true,params,action:{id,title:'语音控制',risk:'normal',phoneAllowed:true}}),needsNative:()=>false,execute:async input=>{input.phoneGuard();calls.push([input.phoneOwner,input.params.operation]);return {status:'ok'};}};
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'voice.chat.control',params:{operation:'summarize'}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true});
 const result=await gate.intent('phone:one','整理方案');assert.equal(result.kind,'result');assert.equal(result.voiceControl,'summarize');assert.deepEqual(calls,[['phone:one','summarize']]);
});
test('13B phone open returns a control receipt for its own voice surface',async()=>{
 const registry={check:(id,params)=>({ok:true,params,action:{id,title:'语音控制',risk:'normal',phoneAllowed:true}}),needsNative:()=>false,execute:async input=>{input.phoneGuard();return {status:'ok'};}};
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'voice.chat.control',params:{operation:'open'}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true});
 const result=await gate.intent('phone:one','打开语音聊天');assert.equal(result.voiceControl,'open');
});
test('13B phone may show voice history but cannot select an unconfirmed history by index',async()=>{
 let index;const registry={check:(id,params)=>({ok:true,params,action:{id,title:'语音控制',risk:'normal',phoneAllowed:true}}),needsNative:()=>false,execute:async input=>{input.phoneGuard();return {status:'ok'};}};
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'voice.chat.control',params:{operation:'history',...(index?{index}:{})}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true});
 assert.equal((await gate.intent('phone:one','语音历史')).voiceControl,'history');index=1;assert.equal((await gate.intent('phone:one','打开第一条语音历史')).kind,'denied');
});
test('13B phone new voice returns only a client-side new-session receipt',async()=>{
 const registry={check:(id,params)=>({ok:true,params,action:{id,title:'语音控制',risk:'normal',phoneAllowed:true}}),needsNative:()=>false,execute:async input=>{input.phoneGuard();return {status:'ok'};}};
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'voice.chat.control',params:{operation:'new'}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true});assert.equal((await gate.intent('phone:one','新建语音聊天')).voiceControl,'new');
});
