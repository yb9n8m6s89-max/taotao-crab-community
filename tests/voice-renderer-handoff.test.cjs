'use strict';
const {withRemoteOut}=require('./ui-text-fixture.cjs');
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/renderer/app.js'),'utf8');
function fixture(ack=true){
  const start=source.indexOf('  // A prepared voice plan'),end=source.indexOf('  // ================= 环境与登录',start);assert.ok(start>=0&&end>start,'voice handoff wiring is present');
  const state={convs:new Map([['existing',{running:true}]]),active:'existing'},acks=[],runs=[],errors=[];let listener;
  const ctx={state,tr:(key,params)=>require('../src/ui-language').text(key,'zh',params),window:{api:{onVoiceExecution:fn=>listener=fn,voiceExecutionAck:async p=>{acks.push(p);return ack;}}},
    uiAction:fn=>fn,makeConv:input=>{const c={...input,thread:{append(){}},running:false};state.convs.set(c.key,c);return c;},
    h:()=>({append(){}}),userMessage:prompt=>({prompt}),beginRun:c=>{runs.push(c);c.running=true;},endRun:c=>c.running=false,
    activate:key=>state.active=key,renderSidebar(){},showError:(c,msg)=>errors.push({c,msg})};
  vm.runInNewContext(source.slice(start,end),ctx);
  const payload={executionId:'fixture-execution',convKey:'voice-fixture',cwd:'/workspace',title:'方案标题',prompt:'完整方案',permissionMode:'acceptEdits'};
  return {state,acks,runs,errors,payload,invoke:()=>listener(payload)};
}
test('voice plan prepares a new conversation before ACK and never sends through the current composer',async()=>{
  const h=fixture();await h.invoke();assert.equal(h.acks.length,1);assert.equal(h.runs.length,1);assert.equal(h.state.convs.get('existing').running,true);
  const c=h.state.convs.get('voice-fixture');assert.equal(c.title,'方案标题');assert.equal(c.permissionMode,'acceptEdits');assert.equal(c.modelRef,'');assert.equal(h.state.active,c.key);
  await h.invoke();assert.equal(h.runs.length,1);assert.equal(h.acks.length,1);assert.equal(c.running,true);
});
test('expired voice ACK stops only the prepared view and explains the uncertain execution',async()=>{
  const h=fixture(false);await h.invoke();assert.equal(h.state.convs.get('voice-fixture').running,false);assert.equal(h.state.convs.get('existing').running,true);assert.equal(h.errors.length,1);
});
test('duplicate delivery while ACK is pending cannot send a second acknowledgement',async()=>{
  let finish;const h=fixture(new Promise(resolve=>finish=resolve));const first=h.invoke(),second=h.invoke();
  assert.equal(h.acks.length,1);finish(true);await Promise.all([first,second]);assert.equal(h.runs.length,1);assert.equal(h.state.convs.get('voice-fixture').running,true);
});

test('existing voice delivery creates one visible user turn without changing the conversation permission or title',()=>{
  const from=source.indexOf('  function showExistingVoiceMessage('),to=source.indexOf('  function handleEvent(',from);assert.ok(from>0&&to>from);
  const users=[],runs=[],forward=[],turns=[],c={key:'old',sessionId:'session-a',cwd:'/fixture',permissionMode:'plan',title:'手动标题',thread:{append:x=>turns.push(x)}};
  const ctx={Set,window:{api:{remoteOut:x=>forward.push(x)}},h:()=>({append:x=>users.push(x)}),closeAI(){},userMessage:(text,_atts,_cmd,_opening,uuid)=>({text,uuid}),beginRun:v=>runs.push(v),renderSidebar(){}};
  withRemoteOut(ctx);vm.runInNewContext(source.slice(from,to)+';this.deliver=showExistingVoiceMessage',ctx);
  const msg={sessionId:'session-a',cwd:'/fixture',text:'请执行已确认的方案',uuid:'01234567-1234-4123-8123-012345678901'};
  ctx.deliver(c,msg);ctx.deliver(c,msg);ctx.deliver(c,{...msg,cwd:'/other',uuid:'11234567-1234-4123-8123-012345678901'});
  assert.equal(users.length,1);assert.equal(turns.length,1);assert.equal(runs.length,1);assert.equal(forward.length,1);assert.equal(c.permissionMode,'plan');assert.equal(c.title,'手动标题');assert.equal(users[0].text,msg.text);
});
