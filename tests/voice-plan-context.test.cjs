'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {createVoiceController}=require('../src/voice/controller');
const {createVoiceContext}=require('../src/voice/safety');
const {createPlanStore}=require('../src/voice/plans');

const draft={title:'合成方案',sections:{goal:'目标',background:'背景',steps:'步骤',files:'文件',constraints:'约束',acceptance:'验收'}};
function fixture(t,extra={}){
  // realpathSync: macOS /var/... vs /private/var/... must not look like a
  // different workspace to the controller's workspace check.
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'voice-context-'))),cwd=path.join(root,'project'),data=path.join(root,'data');
  fs.mkdirSync(cwd);fs.mkdirSync(data);t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const helpers={providers:[{id:'domestic',name:'国内',region:'cn',apiKey:'fixture-private-key',protocol:'anthropic',baseUrl:'https://model.invalid',models:[{id:'chat',kind:'chat'}]}]};
  const context=createVoiceContext({home:path.join(root,'home'),dataDir:data}),plans=createPlanStore({directory:path.join(data,'plans'),contextPolicy:context});
  const calls=[],executions=[],events=[],errors=[];
  const options={directory:path.join(data,'voice-chats'),getHelpers:()=>helpers,context,planStore:plans,authorizeWorkspace:value=>{if(value!==cwd)throw Error('outside');return value;},
    getPermissionMode:()=>'acceptEdits',onState:(owner,state)=>events.push({owner,state}),reportError:record=>errors.push(record),
    chat:async args=>{calls.push(args);if(args.system.includes('方案整理助手'))return {text:JSON.stringify(draft)};args.onText?.('先看配置。','先看配置。');return {text:'先看配置。'};},
    handoff:async request=>{executions.push(request);return {status:'started',convKey:'new-claude'};},...extra};
  return {root,cwd,data,helpers,plans,calls,executions,events,errors,options,controller:createVoiceController(options)};
}
const id=()=>crypto.randomUUID();

test('every chat request states whether a real plan card exists',async t=>{
  const h=fixture(t);h.controller.start('one',{cwd:h.cwd});
  await h.controller.send('one',{text:'我们聊聊',requestId:id()});
  const first=h.calls.at(-1).system;
  assert.match(first,/当前方案卡片：无/);assert.match(first,/不能/);assert.match(first,/不要加任何标题或前缀/);assert.doesNotMatch(first,/先给适合朗读/);
  const state=await h.controller.summarize('one',{requestId:id()});
  await h.controller.send('one',{text:'继续',requestId:id()});
  assert.match(h.calls.at(-1).system,new RegExp('当前方案卡片：已有《合成方案》（第1版）'));
  assert.equal(h.controller.getPlan('one',state.plan.id).title,'合成方案');
});
test('the reply prefix is stripped from streamed chunks and from the saved text',async t=>{
  const h=fixture(t,{chat:async args=>{for(const value of ['朗读版结','朗读版结论','朗读版结论：','朗读版结论：先看配置。'])args.onText?.('',value);return {text:'朗读版结论：先看配置。'};}});
  h.controller.start('one',{cwd:h.cwd});
  const state=await h.controller.send('one',{text:'你好',requestId:id()});
  assert.equal(state.messages.at(-1).text,'先看配置。');
  for(const event of h.events){
    const assistant=event.state.messages.find(message=>message.role==='assistant');
    if(assistant)assert.equal(assistant.text.includes('朗读'),false,JSON.stringify(event.state.messages));
  }
});
test('older history still showing the label is cleaned when the chat is reopened',async t=>{
  const h=fixture(t);const started=h.controller.start('one',{cwd:h.cwd});h.controller.end('one');
  const file=path.join(h.data,'voice-chats',started.id+'.json'),record=JSON.parse(fs.readFileSync(file,'utf8'));
  record.messages=[{id:id(),role:'user',text:'旧问题',status:'complete'},{id:id(),role:'assistant',text:'朗读版结论：旧的回答。',status:'complete'}];
  fs.writeFileSync(file,JSON.stringify(record));
  const reopened=createVoiceController(h.options).start('one',{historyId:started.id});
  assert.equal(reopened.messages[1].text,'旧的回答。');
});
test('voice execution uses acceptEdits even when the global mode is bypassPermissions',async t=>{
  const h=fixture(t,{getPermissionMode:()=>'bypassPermissions'});
  h.controller.start('one',{cwd:h.cwd});
  const state=h.controller.savePlan('one',{title:'方案',sections:draft.sections});
  await h.controller.execute('one',{planId:state.plan.id,revision:state.plan.revision});
  assert.equal(h.executions[0].permissionMode,'acceptEdits');assert.equal(h.executions[0].destination,'new-window');
});
test('a new voice task always runs acceptEdits even under a stricter global mode, and follow-global keeps bypass',async t=>{
  const strict=fixture(t,{getPermissionMode:()=>'plan'});strict.controller.start('one',{cwd:strict.cwd});
  let state=strict.controller.savePlan('one',{title:'方案',sections:draft.sections});
  await strict.controller.execute('one',{planId:state.plan.id,revision:state.plan.revision});
  assert.equal(strict.executions[0].permissionMode,'acceptEdits');

  const follow=fixture(t,{getPermissionMode:()=>'bypassPermissions',voicePermissionMode:()=>'follow-global'});
  follow.controller.start('one',{cwd:follow.cwd});
  state=follow.controller.savePlan('one',{title:'方案',sections:draft.sections});
  // bypass needs the mouse-confirmed third parameter, and args can never
  // smuggle it: only main's closure after the risk warning may acknowledge.
  await assert.rejects(follow.controller.execute('one',{planId:state.plan.id,revision:state.plan.revision}),error=>error.code==='VOICE_EXECUTION_RISK');
  await follow.controller.execute('one',{planId:state.plan.id,revision:state.plan.revision},{riskAcknowledged:true});
  assert.equal(follow.executions[0].permissionMode,'bypassPermissions');
});
test('handing to an existing conversation fails closed without a resolver',async t=>{
  const h=fixture(t);h.controller.start('one',{cwd:h.cwd});
  const state=h.controller.savePlan('one',{title:'方案',sections:draft.sections});
  await assert.rejects(h.controller.execute('one',{planId:state.plan.id,revision:state.plan.revision,destination:'existing-session',sessionId:'session-a'}),
    error=>error.code==='VOICE_DESTINATION_UNAVAILABLE');
  assert.equal(h.executions.length,0);
  await assert.rejects(h.controller.execute('one',{planId:state.plan.id,revision:state.plan.revision,destination:'existing-session'}),error=>error.code==='VOICE_DESTINATION_UNAVAILABLE');
});
test('an existing conversation is re-resolved: wrong id, busy or vanished never launches',async t=>{
  for(const [resolver,code] of [[async()=>({sessionId:'other'}),'VOICE_DESTINATION_UNAVAILABLE'],[async()=>{throw Error('gone');},'VOICE_DESTINATION_UNAVAILABLE'],
    [async()=>({sessionId:'session-a',busy:true}),'VOICE_DESTINATION_BUSY'],[async()=>null,'VOICE_DESTINATION_UNAVAILABLE']]){
    const h=fixture(t,{resolveDestination:resolver});h.controller.start('one',{cwd:h.cwd});
    const state=h.controller.savePlan('one',{title:'方案',sections:draft.sections});
    await assert.rejects(h.controller.execute('one',{planId:state.plan.id,revision:state.plan.revision,destination:'existing-session',sessionId:'session-a'}),error=>error.code===code);
    assert.equal(h.executions.length,0);
  }
});
test('a verified existing conversation keeps its own mode and passes its session id through',async t=>{
  const h=fixture(t,{getPermissionMode:()=>'bypassPermissions',resolveDestination:async({sessionId,cwd})=>{assert.equal(cwd,h.cwd);return {sessionId,busy:false,permissionMode:'acceptEdits'};}});
  h.controller.start('one',{cwd:h.cwd});
  const state=h.controller.savePlan('one',{title:'方案',sections:draft.sections});
  await h.controller.execute('one',{planId:state.plan.id,revision:state.plan.revision,destination:'existing-session',sessionId:'session-a'});
  assert.deepEqual({...h.executions[0],owner:undefined,planId:undefined,revision:undefined},{owner:undefined,planId:undefined,revision:undefined,permissionMode:'acceptEdits',destination:'existing-session',sessionId:'session-a',target:'claude'});
});
test('ensurePlan summarizes only when no card exists and returns the real revision',async t=>{
  const h=fixture(t);h.controller.start('one',{cwd:h.cwd});
  const first=await h.controller.ensurePlan('one',{requestId:id()});
  assert.equal(first.created,true);assert.equal(h.controller.getState('one').plan.id,first.planId);
  const calls=h.calls.length,second=await h.controller.ensurePlan('one',{requestId:id()});
  assert.equal(second.created,false);assert.equal(second.planId,first.planId);assert.equal(h.calls.length,calls);
});
test('failures are reported as time/step/code lines without chat text',async t=>{
  const h=fixture(t,{chat:async()=>{throw Object.assign(new Error('upstream key=fixture-private-key'),{code:'VOICE_CHAT_FAILED'});}});
  h.controller.start('one',{cwd:h.cwd});
  await assert.rejects(h.controller.send('one',{text:'秘密内容',requestId:id()}),error=>error.code==='VOICE_CHAT_FAILED');
  assert.equal(h.errors.length,1);
  const record=h.errors[0];
  assert.equal(record.step,'chat');assert.equal(record.code,'VOICE_CHAT_FAILED');assert.equal(record.retry,true);
  assert.doesNotMatch(JSON.stringify(record),/秘密内容|fixture-private-key|upstream/);
  assert.equal(h.controller.getState('one').phase,'idle');
});
test('listing and selecting destinations requires an injected bridge',async t=>{
  const h=fixture(t);h.controller.start('one',{cwd:h.cwd});
  await assert.rejects(h.controller.listDestinations('one'),error=>error.code==='VOICE_DESTINATION_UNAVAILABLE');
  await assert.rejects(h.controller.selectDestination('one',{id:id(),destination:'new-window'}),error=>error.code==='VOICE_DESTINATION_UNAVAILABLE');
});
test('destination listing is bounded and strips anything unverifiable',async t=>{
  const rows=[{sessionId:'session-a',title:'最近的对话',cwd:'/Users/private/project',updatedAt:5,permissionMode:'acceptEdits',busy:false},
    {sessionId:'../bad',title:'坏标识',cwd:'/x',updatedAt:1},{sessionId:'session-b',title:'x\ny',cwd:'/x',updatedAt:1},
    {sessionId:'session-c',title:'',cwd:'/x',updatedAt:1},{sessionId:'session-d',title:'另一个',cwd:'relative',updatedAt:1}];
  const h=fixture(t,{listDestinations:async()=>rows});h.controller.start('one',{cwd:h.cwd});
  const result=await h.controller.listDestinations('one');
  assert.equal(result.default,'new-window');
  assert.deepEqual(result.items.map(item=>item.sessionId),['session-a']);
  assert.deepEqual(Object.keys(result.items[0]).sort(),['busy','cwd','permissionMode','provider','sessionId','title','updatedAt']);
});
test('selectDestination delegates to the injected voice-command bridge',async t=>{
  const seen=[];const h=fixture(t,{selectDestination:async request=>{seen.push(request);return {id:request.id,phase:'prepared'};}});
  h.controller.start('one',{cwd:h.cwd});
  const result=await h.controller.selectDestination('one',{id:crypto.randomUUID(),destination:'new-window'});
  assert.equal(result.phase,'prepared');assert.equal(seen[0].owner,'one');
});
