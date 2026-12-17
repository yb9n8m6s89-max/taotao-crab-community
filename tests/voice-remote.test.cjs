'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const file=path.join(__dirname,'../src/voice/remote.js'),uuid=()=>crypto.randomUUID(),tick=()=>new Promise(r=>setImmediate(r));
const sections={goal:'目标',background:'背景',steps:'步骤',files:'文件',constraints:'约束',acceptance:'验收'};
test('real controller integration keeps private history after disconnect and publishes no obsolete stream',async t=>{
  assert.ok(fs.existsSync(file),'remote voice adapter is implemented');
  const os=require('node:os'),{createVoiceController}=require('../src/voice/controller'),{createVoiceContext}=require('../src/voice/safety'),{createPlanStore}=require('../src/voice/plans');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'voice-remote-real-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const cwd=path.join(root,'project'),directory=path.join(root,'data');fs.mkdirSync(cwd);fs.mkdirSync(directory);
  const context=createVoiceContext({home:path.join(root,'home'),dataDir:directory}),planStore=createPlanStore({directory:path.join(directory,'plans'),contextPolicy:context}),sent=[],epoch=uuid();let remote,finish,stream;
  const controller=createVoiceController({directory:path.join(directory,'chats'),getHelpers:()=>({providers:[{id:'synthetic',name:'测试',apiKey:'synthetic-private-key',models:[{id:'chat',name:'合成模型',kind:'chat'}]}]}),context,planStore,authorizeWorkspace:actual=>actual===cwd,
    getPermissionMode:owner=>{remote.assertOwner(owner);return 'default';},onState:(owner,state)=>remote.publish(owner,state),chat:args=>{stream=args.onText;return new Promise(r=>finish=r);}});
  remote=require(file).createRemoteVoice({controller,getContext:()=>({agentEpoch:epoch}),send:m=>sent.push(m),authorizeWorkspace:actual=>actual===cwd});t.after(async()=>{remote.dispose();await controller.dispose();});
  const identity={t:'voice',source:'e'.repeat(64),from:'phone-real',voiceId:uuid(),sessionToken:'f'.repeat(64),agentEpoch:epoch};
  const start=await remote.dispatch({...identity,action:'start',reqId:uuid(),input:{cwd}});assert.equal(start.ok,true);assert.equal(start.result.permissionMode,'default');
  const pending=remote.dispatch({...identity,action:'send',reqId:uuid(),input:{text:'保留历史',requestId:uuid()}});await tick();stream('回复','回复');remote.disconnect(identity);const count=sent.length;
  assert.throws(()=>stream('迟到','迟到'));finish({text:'迟到'});await pending;assert.equal(sent.length,count);const history=controller.listHistory();assert.equal(history.length,1);assert.equal(history[0].id,start.result.id);
  const stored=JSON.parse(fs.readFileSync(path.join(directory,'chats',history[0].id+'.json'),'utf8'));assert.equal(stored.messages[0].text,'保留历史');assert.equal(stored.messages[1].status,'cancelled');assert.equal(fs.statSync(path.join(directory,'chats',history[0].id+'.json')).mode&0o777,0o600);assert.doesNotMatch(JSON.stringify(sent),/synthetic-private-key|apiKey|sessionToken|source/);
});
function fixture(t,overrides={}){
  assert.ok(fs.existsSync(file),'remote voice adapter is implemented');
  let clock=1000,epoch=uuid();const sent=[],calls=[],states=new Map(),timers=new Map();let timer=0;
  const model={key:'ext:fixture/chat',name:'中文模型',providerName:'合成厂商',region:'cn'},plan={id:uuid(),revision:1,title:'方案',cwd:'/safe',sections};
  const state=()=>({id:uuid(),cwd:'/safe',modelKey:model.key,models:[model],phase:'idle',permissionMode:'default',highlightExecute:false,updatedAt:1000,selectedPaths:[],messages:[],plan:null});
  const controller={start:(owner,input)=>{calls.push(['start',owner,input]);const s=state();states.set(owner,s);return s;},getState:owner=>states.get(owner)||{phase:'closed',models:[model]},
    listHistory:()=>[{id:uuid(),cwd:'/safe',title:'历史',modelKey:model.key,updatedAt:1000}],listDocuments:owner=>({cwd:'/safe',items:['README.md'],truncated:false}),
    send:async(owner,input)=>{calls.push(['send',owner,input]);const s=states.get(owner);s.messages.push({id:input.requestId,role:'user',text:input.text,status:'complete'});return s;},
    summarize:async owner=>states.get(owner),cancel:owner=>{calls.push(['cancel',owner]);return states.get(owner);},pause:owner=>states.get(owner),resume:owner=>states.get(owner),
    end:owner=>{calls.push(['end',owner]);states.delete(owner);return {phase:'closed'};},setModel:(owner,key)=>{states.get(owner).modelKey=key;return states.get(owner);},setContext:(owner,paths)=>{states.get(owner).selectedPaths=paths;return states.get(owner);},
    getPlan:()=>plan,savePlan:owner=>{states.get(owner).plan=plan;return states.get(owner);},execute:async(owner,input)=>{calls.push(['execute',owner,input]);return {status:'started',convKey:'voice-new',planId:plan.id,revision:1,executionId:uuid(),permissionMode:'default',destination:'new-window',createdAt:1,updatedAt:1,version:1};},...overrides.controller};
  const api=require(file).createRemoteVoice({controller,send:value=>{sent.push(value);return true;},getContext:()=>({agentEpoch:epoch}),authorizeWorkspace:cwd=>{if(cwd!=='/safe')throw Error('private path');return cwd;},now:()=>clock,
    setTimer:(fn,ms)=>{const key=++timer;timers.set(key,{fn,at:clock+ms});return key;},clearTimer:key=>timers.delete(key),...overrides.options});
  t.after(()=>api.dispose());const identity={voiceId:uuid(),sessionToken:'a'.repeat(64),source:'b'.repeat(64),from:'phone-1'};
  const command=(action='state',input={},extra={})=>({t:'voice',action,input,reqId:uuid(),agentEpoch:epoch,...identity,...extra});
  return {api,controller,states,sent,calls,plan,model,command,identity,start:()=>api.dispatch(command('start',{cwd:'/safe'})),setEpoch:()=>epoch=uuid(),
    advance:async ms=>{clock+=ms;for(const [id,task]of [...timers])if(task.at<=clock){timers.delete(id);task.fn();}await tick();}};
}
test('start binds a private phone owner and emits only bounded public state',async t=>{
  const h=fixture(t),ack=await h.start();assert.equal(ack.ok,true);assert.equal(ack.t,'voice_ack');assert.equal(ack.to,'phone-1');assert.equal(ack.result.cwd,'/safe');assert.equal(ack.result.planId,null);assert.equal(ack.result.nextBefore,null);
  assert.equal(ack.result.models,undefined);assert.equal(ack.result.plan,undefined);assert.match(h.calls[0][1],/^phone:/);assert.equal(h.api.owns(h.calls[0][1]),true);assert.doesNotMatch(JSON.stringify(h.sent),new RegExp(h.identity.sessionToken+'|'+h.identity.source));
});
test('an explicitly empty optional start model preserves the controller default',async t=>{
  const h=fixture(t),out=await h.api.dispatch(h.command('start',{cwd:'/safe',modelKey:''}));assert.equal(out.ok,true);assert.equal(out.result.modelKey,h.model.key);
});
test('phone receives a bounded context scope notice without exposing other state fields',async t=>{
  const h=fixture(t);await h.start();const owner=h.calls[0][1],s=h.states.get(owner);
  s.contextNotice='本轮参考最近18轮完整对话；更早记录仍保留。';s.internalContext={secret:'private'};
  const out=await h.api.dispatch(h.command('state'));assert.equal(out.ok,true);assert.equal(out.result.contextNotice,s.contextNotice);assert.equal(out.result.internalContext,undefined);
  delete s.contextNotice;assert.equal((await h.api.dispatch(h.command('state'))).result.contextNotice,'');
  for(const bad of ['x'.repeat(401),{text:'untrusted'},'line\nline']){s.contextNotice=bad;assert.equal((await h.api.dispatch(h.command('state'))).ok,false);}
});
test('authorized workspace aliases are accepted when the main policy resolves a canonical directory',async t=>{
  const h=fixture(t,{options:{authorizeWorkspace:cwd=>{if(cwd!=='/alias-safe')throw Error('denied');return '/safe';}}});
  const result=await h.api.dispatch(h.command('start',{cwd:'/alias-safe'}));assert.equal(result.ok,true);assert.equal(result.result.cwd,'/safe');
});
test('unstarted, wrong token/source/from/epoch and forged owner requests cannot touch an active session',async t=>{
  const h=fixture(t);assert.equal((await h.api.dispatch(h.command())).ok,false);await h.start();const before=h.calls.length;
  for(const extra of [{sessionToken:'c'.repeat(64)},{source:'d'.repeat(64)},{from:'phone-2'},{agentEpoch:uuid()},{owner:'desktop:1'}])assert.equal((await h.api.dispatch(h.command('cancel',{},extra))).ok,false);
  assert.equal(h.calls.length,before);assert.equal(h.states.size,1);
});
test('strict action schemas reject extra fields, oversized text, bad IDs and execution permissions',async t=>{
  const h=fixture(t);await h.start();const before=h.calls.length;
  for(const [action,input]of [['send',{text:'x'.repeat(16001),requestId:uuid()}],['send',{text:'ok',requestId:'bad'}],['state',{owner:'desktop:1'}],['constructor',{}],['execute-plan',{planId:h.plan.id,revision:1,destination:'current-window'}],['execute-plan',{planId:h.plan.id,revision:1,permissionMode:'bypassPermissions'}],['context',{selectedPaths:Array(21).fill('a')}],['save-plan',{title:'x',sections:{...sections,hidden:'secret'}}]])assert.equal((await h.api.dispatch(h.command(action,input))).ok,false);
  assert.equal(h.calls.length,before);
});
test('13B phone plan save requires the reviewed plan ID and revision',async t=>{
 let writes=0;const h=fixture(t,{controller:{savePlan:owner=>{writes++;return h.states.get(owner);}}});await h.start();
 for(const input of [{title:'方案',sections,revision:1},{planId:h.plan.id,title:'方案',sections},{planId:'bad',title:'方案',sections,revision:1}])assert.equal((await h.api.dispatch(h.command('save-plan',input))).ok,false);
 assert.equal(writes,0);assert.equal((await h.api.dispatch(h.command('save-plan',{planId:h.plan.id,title:'方案',sections,revision:1}))).ok,true);assert.equal(writes,1);
});
test('same mutation request joins one in-flight promise and conflicting input cannot execute',async t=>{
  let finish;const h=fixture(t,{controller:{send:(owner,input)=>{h.calls.push(['send',owner,input]);return new Promise(r=>finish=()=>r(h.states.get(owner)));}}});await h.start();
  const request=h.command('send',{text:'一次',requestId:uuid()}),a=h.api.dispatch(request),b=h.api.dispatch({...request});await tick();assert.equal(h.calls.filter(c=>c[0]==='send').length,1);
  assert.equal((await h.api.dispatch({...request,input:{...request.input,text:'不同'}})).ok,false);finish();const [one,two]=await Promise.all([a,b]);assert.deepEqual(one.result,two.result);
  assert.deepEqual((await h.api.dispatch(request)).result,one.result);assert.equal(h.calls.filter(c=>c[0]==='send').length,1);
});
test('mutation capacity refuses new work without evicting recorded requests',async t=>{
  const h=fixture(t);await h.start();const first=h.command('cancel');await h.api.dispatch(first);
  for(let i=0;i<254;i++)assert.equal((await h.api.dispatch(h.command('cancel'))).ok,true);
  assert.equal((await h.api.dispatch(h.command('cancel'))).ok,false);assert.equal((await h.api.dispatch(first)).ok,true);
});
test('model/history/message pagination excludes secrets and unauthorized workspaces',async t=>{
  const h=fixture(t);await h.start();const owner=h.calls[0][1],s=h.states.get(owner);
  s.models=Array.from({length:25},(_,i)=>({...h.model,key:'ext:x/m'+i,apiKey:'do-not-return'}));
  h.controller.listHistory=()=>Array.from({length:24},(_,i)=>({id:uuid(),cwd:i===0?'/forbidden':'/safe',title:'history'+i,modelKey:'ext:x/y',updatedAt:i,secret:'private'}));
  s.messages=Array.from({length:25},(_,i)=>({id:uuid(),role:'user',text:'消息'+i,status:'complete',secret:'private'}));
  const models=(await h.api.dispatch(h.command('models'))).result;assert.equal(models.items.length,20);assert.equal(models.nextOffset,20);assert.equal(models.items[0].apiKey,undefined);
  const history=(await h.api.dispatch(h.command('history'))).result;assert.equal(history.items.length,20);assert.equal(history.items[0].cwd,'/safe');assert.equal(history.items[0].secret,undefined);
  const page=(await h.api.dispatch(h.command('messages'))).result;assert.equal(page.items.length,20);assert.equal(page.items[0].text,'消息5');assert.equal(page.nextBefore,page.items[0].id);
  const older=(await h.api.dispatch(h.command('messages',{before:page.nextBefore}))).result;assert.equal(older.items.length,5);assert.equal(older.nextBefore,null);assert.equal(older.items[0].secret,undefined);
  assert.equal((await h.api.dispatch(h.command('messages',{before:uuid()}))).ok,false);
});
test('message pages fit 96 KiB without truncating individual text and state does not include plan body',async t=>{
  const h=fixture(t);await h.start();const s=h.states.get(h.calls[0][1]);s.plan=h.plan;s.messages=Array.from({length:5},()=>({id:uuid(),role:'assistant',text:'中'.repeat(16000),status:'complete'}));
  const out=(await h.api.dispatch(h.command())).result;assert.ok(Buffer.byteLength(JSON.stringify(out.messages))<=96*1024);assert.ok(out.messages.length>0&&out.messages.length<5);assert.equal(out.messages[0].text.length,16000);assert.equal(out.planId,h.plan.id);assert.equal(out.planRevision,1);assert.equal(out.plan,undefined);
});
test('publish is targeted, coalesces bursts at 150 ms and drops late callbacks after disconnect',async t=>{
  const h=fixture(t);await h.start();const owner=h.calls[0][1];h.sent.length=0;
  h.api.publish(owner,h.states.get(owner));h.states.get(owner).messages=[{id:uuid(),role:'assistant',text:'最后',status:'pending'}];h.api.publish(owner,h.states.get(owner));
  assert.equal(h.sent.filter(m=>m.t==='voice_state').length,1);await h.advance(150);assert.equal(h.sent.filter(m=>m.t==='voice_state').length,2);assert.equal(h.sent.at(-1).state.messages[0].text,'最后');assert.equal(h.sent.at(-1).to,'phone-1');
  h.api.disconnect({from:'phone-1',source:h.identity.source});const count=h.sent.length;h.api.publish(owner,{phase:'closed'});await h.advance(200);assert.equal(h.sent.length,count);assert.equal(h.api.owns(owner),false);
});
test('trusted disconnect checks both routing and source; all cleanup releases only phone owners',async t=>{
  const h=fixture(t);await h.start();const owner=h.calls[0][1];h.api.disconnect({from:'phone-1',source:'f'.repeat(64)});assert.equal(h.api.owns(owner),true);
  h.api.disconnect({from:'other',source:h.identity.source});assert.equal(h.api.owns(owner),true);h.api.closeAll();assert.equal(h.api.owns(owner),false);assert.equal(h.calls.filter(c=>c[0]==='end').length,1);
  assert.equal((await h.api.dispatch(h.command('state'))).ok,false);
});
test('idle expiry and source/global limits are bounded; hostile token cannot refresh a lease',async t=>{
  const h=fixture(t);await h.start();const owner=h.calls[0][1];await h.advance(9*60*1000);await h.api.dispatch(h.command('state',{}, {sessionToken:'c'.repeat(64)}));await h.advance(60*1000);assert.equal(h.api.owns(owner),false);
  const h2=fixture(t);await h2.start();assert.equal((await h2.api.dispatch(h2.command('start',{cwd:'/safe'},{voiceId:uuid()}))).ok,true);assert.equal((await h2.api.dispatch(h2.command('start',{cwd:'/safe'},{voiceId:uuid()}))).ok,false);
  for(let i=2;i<=4;i++)for(let j=0;j<2;j++)assert.equal((await h2.api.dispatch(h2.command('start',{cwd:'/safe'},{voiceId:uuid(),source:String(i).repeat(64),from:'phone-'+i}))).ok,true);
  assert.equal((await h2.api.dispatch(h2.command('start',{cwd:'/safe'},{voiceId:uuid(),source:'e'.repeat(64),from:'phone-5'}))).ok,false);
});
test('disconnect during pending work never publishes its late reply or restarts the same voice identity',async t=>{
  let finish;const h=fixture(t,{controller:{send:owner=>new Promise(r=>finish=()=>r({phase:'idle',messages:[],selectedPaths:[]}))}});await h.start();
  const request=h.command('send',{text:'一次',requestId:uuid()}),pending=h.api.dispatch(request);await tick();h.api.disconnect(h.identity);const sent=h.sent.length;finish();await pending;assert.equal(h.sent.length,sent);assert.equal((await h.api.dispatch(h.command('start',{cwd:'/safe'}))).ok,false);
});
test('end is idempotent while a new start cannot silently change the workspace/history',async t=>{
  const h=fixture(t);await h.start();assert.equal((await h.api.dispatch(h.command('start',{cwd:'/safe',historyId:uuid()}))).ok,false);
  const end=h.command('end');assert.equal((await h.api.dispatch(end)).ok,true);assert.equal((await h.api.dispatch(end)).ok,true);assert.equal(h.calls.filter(c=>c[0]==='end').length,1);
});
test('execution passes only saved plan identity with fixed new-window destination and retains unknown receipts',async t=>{
  const h=fixture(t);await h.start();const input={planId:h.plan.id,revision:1},ack=await h.api.dispatch(h.command('execute-plan',input));assert.equal(ack.result.status,'started');assert.equal(ack.result.convKey,'voice-new');assert.deepEqual(h.calls.at(-1)[2],{...input,destination:'new-window'});
  h.controller.execute=async()=>({status:'unknown',notice:'待确认'});assert.equal((await h.api.dispatch(h.command('execute-plan',input))).result.status,'unknown');
});
test('unknown exception metadata and oversized DTOs never expose credentials or files',async t=>{
  const h=fixture(t,{controller:{send:()=>{throw Object.assign(Error('/private/credential secret https://private.invalid'),{code:'VOICE_STATE_ERROR'});}}});await h.start();
  const result=await h.api.dispatch(h.command('send',{text:'x',requestId:uuid()}));assert.equal(result.ok,false);assert.doesNotMatch(JSON.stringify(result),/credential|private.invalid|\/private/);
  h.controller.getPlan=()=>({...h.plan,sections:{...sections,steps:'x'.repeat(300000)}});const huge=await h.api.dispatch(h.command('plan',{id:h.plan.id}));assert.equal(huge.ok,false);assert.ok(Buffer.byteLength(JSON.stringify(huge))<1024);
});
test('audio extension uses trusted identity, read traffic bypasses mutation capacity, and end awaits audio cleanup',async t=>{
  let release;const gate=new Promise(r=>release=r),seen=[],audio={parseInput:(action,input)=>{assert.ok(action.startsWith('audio-'));return input;},run:async(owner,action,input,route)=>{seen.push({owner,action,input,route});return {items:[]};},publicError:()=>({code:'VOICE_AUDIO_LIMIT',error:'音频超过大小上限'}),onClose:()=>gate};
  const h=fixture(t,{options:{audio}});await h.start();const owner=h.calls[0][1];
  assert.equal(typeof h.api.authorize,'function');const lease=h.api.authorize(h.command());assert.equal(lease.owner,owner);assert.equal(lease.source,undefined);assert.equal(lease.tokenHash,undefined);assert.equal(h.api.route(owner).from,h.identity.from);
  assert.equal((await h.api.dispatch(h.command('audio-services'))).ok,true);assert.equal(seen[0].owner,owner);assert.equal(seen[0].route.reqId.length,36);
  for(let i=0;i<260;i++)assert.equal((await h.api.dispatch(h.command('audio-tts-read',{requestId:uuid(),seq:i}))).ok,true);
  let done=false;const ending=h.api.dispatch(h.command('end')).then(result=>{done=true;return result;});await tick();assert.equal(done,false);assert.equal(h.api.owns(owner),false);assert.throws(()=>lease.assertCurrent());release();assert.equal((await ending).ok,true);
});
test('remote disposal and trusted disconnect wait for async audio cleanup after revoking identities',async t=>{
  let release;const gate=new Promise(r=>release=r),h=fixture(t,{options:{audio:{onClose:()=>gate}}});await h.start();const owner=h.calls[0][1];let done=false;
  const disconnect=Promise.resolve(h.api.disconnect(h.identity)).then(()=>done=true);await tick();assert.equal(h.api.owns(owner),false);assert.equal(done,false);let disposed=false;const disposal=Promise.resolve(h.api.dispose()).then(()=>disposed=true);await tick();assert.equal(disposed,false);release();await Promise.all([disconnect,disposal]);assert.equal(done,true);
});
test('13B action requests bind the authenticated phone owner and revoke on disconnect',async t=>{
  const called=[],h=fixture(t,{options:{phoneActions:{intent:async(owner,text)=>(called.push(['intent',owner,text]),{kind:'result',status:'ok',text:'已完成'}),confirm:async(owner,id)=>(called.push(['confirm',owner,id]),{kind:'result'}),close:owner=>called.push(['close',owner])}}});
  await h.start();const owner=h.calls[0][1],request=h.command('app-action',{text:'新建对话'});
  assert.equal((await h.api.dispatch({...request,source:'c'.repeat(64)})).ok,false);assert.equal(called.length,0);
  assert.equal((await h.api.dispatch(request)).result.kind,'result');assert.equal((await h.api.dispatch(request)).ok,true);assert.deepEqual(called,[['intent',owner,'新建对话']]);
  assert.equal((await h.api.dispatch(h.command('app-action',{text:'x',nativeConfirmed:true}))).ok,false);
  h.api.disconnect(h.identity);assert.deepEqual(called.at(-1),['close',owner]);assert.equal((await h.api.dispatch(h.command('app-action-confirm',{confirmationId:uuid()}))).ok,false);
});
test('13B real remote voice route, phone gate and shared action registry execute new conversation once',async t=>{
  const {createPhoneActions}=require('../src/app-actions/phone'),{createAppActionRegistry}=require('../src/app-actions/registry'),{createActionPlanner}=require('../src/app-actions/planner');let gate,created=0;
  const h=fixture(t,{options:{phoneActions:{intent:(...args)=>gate.intent(...args),confirm:(...args)=>gate.confirm(...args),close:owner=>gate.close(owner)}}});
  const registry=createAppActionRegistry({executors:new Map([['conversation.new',async()=>{created++;return {status:'ok',text:'已新建对话'};}]])}),planner=createActionPlanner();
  gate=createPhoneActions({registry,plan:(text,ctx)=>planner.plan(text,ctx),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:owner=>h.api.owns(owner),getSecrets:()=>[]});
  await h.start();const request=h.command('app-action',{text:'新建对话'});const one=await h.api.dispatch(request),again=await h.api.dispatch(request);
  assert.equal(one.result.kind,'result');assert.equal(one.result.text,'已新建对话');assert.equal(again.result.kind,'result');assert.equal(created,1);await h.api.disconnect(h.identity);assert.equal((await h.api.dispatch(h.command('app-action',{text:'新建对话'}))).ok,false);assert.equal(created,1);
});
test('13B phone target is validated and delivered with the authenticated action',async t=>{
 const calls=[],h=fixture(t,{options:{phoneActions:{intent:async(...args)=>(calls.push(args),{kind:'result',status:'ok'}),confirm:async()=>({kind:'result'}),close(){}}}});await h.start();const owner=h.calls[0][1];
 assert.equal((await h.api.dispatch(h.command('app-action',{text:'停止',targetKey:'session-a'}))).result.kind,'result');assert.deepEqual(calls[0],[owner,'停止','session-a']);
 assert.equal((await h.api.dispatch(h.command('app-action',{text:'停止',targetKey:'../../outside'}))).ok,false);assert.equal(calls.length,1);
});
test('13B pausing one authenticated phone leaves another phone and desktop voice session unchanged',async t=>{
 const os=require('node:os'),{createVoiceController}=require('../src/voice/controller'),{createVoiceContext}=require('../src/voice/safety'),{createPlanStore}=require('../src/voice/plans'),{createPhoneActions}=require('../src/app-actions/phone'),{createAppActionRegistry}=require('../src/app-actions/registry');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'phone-voice-isolation-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const cwd=path.join(root,'project'),data=path.join(root,'data');fs.mkdirSync(cwd);fs.mkdirSync(data);
 const context=createVoiceContext({home:path.join(root,'home'),dataDir:data}),planStore=createPlanStore({directory:path.join(data,'plans'),contextPolicy:context}),owners=[],epoch=uuid();let remote,gate,executions=0;
 const controller=createVoiceController({directory:path.join(data,'chats'),getHelpers:()=>({providers:[]}),context,planStore,authorizeWorkspace:actual=>actual===cwd,getPermissionMode:()=> 'default',onState:(owner,state)=>{owners.push(owner);remote?.publish(owner,state);}});
 remote=require(file).createRemoteVoice({controller,getContext:()=>({agentEpoch:epoch}),send:()=>true,authorizeWorkspace:actual=>actual===cwd,phoneActions:{intent:(...args)=>gate.intent(...args),confirm:(...args)=>gate.confirm(...args),close:owner=>gate.close(owner)}});
 const registry=createAppActionRegistry({executors:new Map([['voice.chat.control',async({params,phoneOwner,phoneGuard})=>{phoneGuard();executions++;controller[params.operation](phoneOwner);return {status:'ok'};}]])});
 gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'voice.chat.control',params:{operation:'pause'}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd}),isCurrent:owner=>remote.owns(owner)});
 t.after(async()=>{remote.dispose();await controller.dispose();});controller.start('desktop:1',{cwd});
 const identity=from=>({t:'voice',source:(from==='one'?'a':'b').repeat(64),from:'phone-'+from,voiceId:uuid(),sessionToken:(from==='one'?'c':'d').repeat(64),agentEpoch:epoch});
 const one=identity('one'),two=identity('two');assert.equal((await remote.dispatch({...one,action:'start',reqId:uuid(),input:{cwd}})).ok,true);const oneOwner=owners.at(-1);assert.equal((await remote.dispatch({...two,action:'start',reqId:uuid(),input:{cwd}})).ok,true);const twoOwner=owners.at(-1);
 const action={...one,action:'app-action',reqId:uuid(),input:{text:'暂停语音聊天'}};assert.equal((await remote.dispatch(action)).result.voiceControl,'pause');assert.equal((await remote.dispatch(action)).result.voiceControl,'pause');assert.equal(executions,1);
 assert.equal(controller.getState(oneOwner).phase,'paused');assert.equal(controller.getState(twoOwner).phase,'idle');assert.equal(controller.getState('desktop:1').phase,'idle');remote.disconnect(two);assert.equal((await remote.dispatch({...two,action:'app-action',reqId:uuid(),input:{text:'暂停'}})).ok,false);assert.equal(executions,1);
});
test('13B end request affects only the confirming phone voice owner',async t=>{
 const os=require('node:os'),{createVoiceController}=require('../src/voice/controller'),{createVoiceContext}=require('../src/voice/safety'),{createPlanStore}=require('../src/voice/plans'),{createPhoneActions}=require('../src/app-actions/phone'),{createAppActionRegistry}=require('../src/app-actions/registry');
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'phone-voice-end-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const cwd=path.join(root,'project'),data=path.join(root,'data');fs.mkdirSync(cwd);fs.mkdirSync(data);
 const context=createVoiceContext({home:path.join(root,'home'),dataDir:data}),planStore=createPlanStore({directory:path.join(data,'plans'),contextPolicy:context}),owners=[],epoch=uuid();let remote,gate;
 const controller=createVoiceController({directory:path.join(data,'chats'),getHelpers:()=>({providers:[]}),context,planStore,authorizeWorkspace:actual=>actual===cwd,getPermissionMode:()=> 'default',onState:owner=>owners.push(owner)});
 remote=require(file).createRemoteVoice({controller,getContext:()=>({agentEpoch:epoch}),send:()=>true,authorizeWorkspace:actual=>actual===cwd,phoneActions:{intent:(...args)=>gate.intent(...args),confirm:(...args)=>gate.confirm(...args),close:owner=>gate.close(owner)}});
 const control=require('../src/voice/phone-control').createPhoneVoiceControl({controller,assertOwner:owner=>remote.assertOwner(owner),createId:uuid});
 const registry=createAppActionRegistry({executors:new Map([['voice.end',({phoneOwner,phoneGuard})=>control(phoneOwner,'end',phoneGuard)]])});
 gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'voice.end',params:{}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd}),isCurrent:owner=>remote.owns(owner)});
 t.after(async()=>{remote.dispose();await controller.dispose();});controller.start('desktop:1',{cwd});const identity=from=>({t:'voice',source:(from==='one'?'a':'b').repeat(64),from:'phone-'+from,voiceId:uuid(),sessionToken:(from==='one'?'c':'d').repeat(64),agentEpoch:epoch});
 const one=identity('one'),two=identity('two');await remote.dispatch({...one,action:'start',reqId:uuid(),input:{cwd}});const oneOwner=owners.at(-1);await remote.dispatch({...two,action:'start',reqId:uuid(),input:{cwd}});const twoOwner=owners.at(-1);
 assert.equal((await remote.dispatch({...one,action:'app-action',reqId:uuid(),input:{text:'结束语音'}})).result.voiceControl,'end');assert.equal(controller.getState(oneOwner).phase,'idle');
 assert.equal((await remote.dispatch({...one,action:'end',reqId:uuid(),input:{}})).ok,true);assert.equal(controller.getState(oneOwner).phase,'closed');assert.equal(controller.getState(twoOwner).phase,'idle');assert.equal(controller.getState('desktop:1').phase,'idle');
});
test('13B a phone summarizes only its own voice session and cannot repeat a completed request',async t=>{
 const os=require('node:os'),{createVoiceController}=require('../src/voice/controller'),{createVoiceContext}=require('../src/voice/safety'),{createPlanStore}=require('../src/voice/plans'),{createPhoneActions}=require('../src/app-actions/phone'),{createAppActionRegistry}=require('../src/app-actions/registry');
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'phone-summary-isolation-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const cwd=path.join(root,'project'),data=path.join(root,'data');fs.mkdirSync(cwd);fs.mkdirSync(data);
 const context=createVoiceContext({home:path.join(root,'home'),dataDir:data}),planStore=createPlanStore({directory:path.join(data,'plans'),contextPolicy:context}),owners=[],epoch=uuid();let remote,gate,requests=0;
 const fakeProvider={id:'fixture',name:'测试',region:'cn',enabled:true,apiKey:'synthetic-fixture-key',protocol:'anthropic',baseUrl:'https://example.invalid',models:[{id:'chat',kind:'chat'}]};
 const controller=createVoiceController({directory:path.join(data,'chats'),getHelpers:()=>({providers:[fakeProvider]}),context,planStore,authorizeWorkspace:actual=>actual===cwd,getPermissionMode:()=> 'default',onState:(owner,state)=>{owners.push(owner);remote?.publish(owner,state);},chat:async()=>{requests++;return {text:JSON.stringify({title:'测试方案',sections})};}});
 remote=require(file).createRemoteVoice({controller,getContext:()=>({agentEpoch:epoch}),send:()=>true,authorizeWorkspace:actual=>actual===cwd,phoneActions:{intent:(...args)=>gate.intent(...args),confirm:(...args)=>gate.confirm(...args),close:owner=>gate.close(owner)}});
 const control=require('../src/voice/phone-control').createPhoneVoiceControl({controller,assertOwner:owner=>remote.assertOwner(owner),createId:uuid});
 const registry=createAppActionRegistry({executors:new Map([['voice.chat.control',({params,phoneOwner,phoneGuard,phoneCancelRegister})=>control(phoneOwner,params.operation,phoneGuard,phoneCancelRegister)]])});
 gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'voice.chat.control',params:{operation:'summarize'}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd}),isCurrent:owner=>remote.owns(owner)});
 t.after(async()=>{remote.dispose();await controller.dispose();});controller.start('desktop:1',{cwd});const identity=from=>({t:'voice',source:(from==='one'?'a':'b').repeat(64),from:'phone-'+from,voiceId:uuid(),sessionToken:(from==='one'?'c':'d').repeat(64),agentEpoch:epoch});
 const one=identity('one'),two=identity('two');assert.equal((await remote.dispatch({...one,action:'start',reqId:uuid(),input:{cwd}})).ok,true);const oneOwner=owners.at(-1);assert.equal((await remote.dispatch({...two,action:'start',reqId:uuid(),input:{cwd}})).ok,true);const twoOwner=owners.at(-1);
 const action={...one,action:'app-action',reqId:uuid(),input:{text:'整理方案'}};assert.equal((await remote.dispatch(action)).result.voiceControl,'summarize');assert.equal((await remote.dispatch(action)).result.voiceControl,'summarize');assert.equal(requests,1);assert.ok(controller.getState(oneOwner).plan?.id);assert.equal(controller.getState(twoOwner).plan,null);assert.equal(controller.getState('desktop:1').plan,null);
});
test('13B a new handoff task creates a separate phone plan without executing an old card',async t=>{
 const os=require('node:os'),{createVoiceController}=require('../src/voice/controller'),{createVoiceContext}=require('../src/voice/safety'),{createPlanStore}=require('../src/voice/plans'),{createPhoneActions}=require('../src/app-actions/phone'),{createAppActionRegistry}=require('../src/app-actions/registry');
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'phone-handoff-new-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const cwd=path.join(root,'project'),data=path.join(root,'data');fs.mkdirSync(cwd);fs.mkdirSync(data);
 const context=createVoiceContext({home:path.join(root,'home'),dataDir:data}),planStore=createPlanStore({directory:path.join(data,'plans'),contextPolicy:context}),owners=[],epoch=uuid();let remote,gate,calls=0,handoffs=0,hold=false,held;
 const fakeProvider={id:'fixture',name:'测试',region:'cn',enabled:true,apiKey:'synthetic-fixture-key',protocol:'anthropic',baseUrl:'https://example.invalid',models:[{id:'chat',kind:'chat'}]};
 const controller=createVoiceController({directory:path.join(data,'chats'),getHelpers:()=>({providers:[fakeProvider]}),context,planStore,authorizeWorkspace:actual=>actual===cwd,getPermissionMode:()=> 'default',onState:owner=>owners.push(owner),handoff:()=>{handoffs++;},chat:async args=>{calls++;assert.ok(args.messages.some(m=>m.content.includes('斗地主')));assert.ok(args.messages.every(m=>!m.content.includes('旧项目')));if(hold)return new Promise(resolve=>held={resolve,signal:args.signal});return {text:JSON.stringify({title:'斗地主新方案',sections})};}});
 remote=require(file).createRemoteVoice({controller,getContext:()=>({agentEpoch:epoch}),send:()=>true,authorizeWorkspace:actual=>actual===cwd,phoneActions:{intent:(...args)=>gate.intent(...args),confirm:(...args)=>gate.confirm(...args),close:owner=>gate.close(owner)}});
 const control=require('../src/voice/phone-control').createPhoneVoiceControl({controller,assertOwner:owner=>remote.assertOwner(owner),createId:uuid});
 const registry=createAppActionRegistry({executors:new Map([['voice.chat.control',({params,phoneOwner,phoneGuard,phoneCancelRegister,phoneTask})=>control(phoneOwner,params.operation,phoneGuard,phoneCancelRegister,phoneTask)]])});
 gate=createPhoneActions({registry,plan:async()=>({kind:'none'}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd}),isCurrent:owner=>remote.owns(owner)});
 t.after(async()=>{remote.dispose();await controller.dispose();});const one={t:'voice',source:'a'.repeat(64),from:'phone-one',voiceId:uuid(),sessionToken:'c'.repeat(64),agentEpoch:epoch};await remote.dispatch({...one,action:'start',reqId:uuid(),input:{cwd}});const owner=owners.at(-1),old=controller.savePlan(owner,{title:'旧项目',sections}).plan;
 const result=await remote.dispatch({...one,action:'app-action',reqId:uuid(),input:{text:'新建斗地主游戏交给 Claude 去做'}});assert.equal(result.result.voiceControl,'handoff');const plan=controller.getState(owner).plan;assert.notEqual(plan.id,old.id);assert.equal(plan.title,'斗地主新方案');assert.equal(calls,1);assert.equal(handoffs,0);
 hold=true;const pending=remote.dispatch({...one,action:'app-action',reqId:uuid(),input:{text:'新建斗地主第二版交给 Claude 去做'}});await tick();assert.ok(held);await remote.dispatch({...one,action:'app-action-cancel',reqId:uuid(),input:{}});assert.equal(held.signal.aborted,true);held.resolve({text:JSON.stringify({title:'迟到的新方案',sections})});await pending;assert.equal(controller.getState(owner).plan.id,plan.id);assert.equal(handoffs,0);
});
test('13B cancellation aborts only the matching phone summary and rejects a late result',async t=>{
 const os=require('node:os'),{createVoiceController}=require('../src/voice/controller'),{createVoiceContext}=require('../src/voice/safety'),{createPlanStore}=require('../src/voice/plans'),{createPhoneActions}=require('../src/app-actions/phone'),{createAppActionRegistry}=require('../src/app-actions/registry');
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'phone-summary-cancel-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const cwd=path.join(root,'project'),data=path.join(root,'data');fs.mkdirSync(cwd);fs.mkdirSync(data);
 const context=createVoiceContext({home:path.join(root,'home'),dataDir:data}),planStore=createPlanStore({directory:path.join(data,'plans'),contextPolicy:context}),owners=[],epoch=uuid(),requests=[];let remote,gate,bindingValid=true;
 const fakeProvider={id:'fixture',name:'测试',region:'cn',enabled:true,apiKey:'synthetic-fixture-key',protocol:'anthropic',baseUrl:'https://example.invalid',models:[{id:'chat',kind:'chat'}]};
 const controller=createVoiceController({directory:path.join(data,'chats'),getHelpers:()=>({providers:[fakeProvider]}),context,planStore,authorizeWorkspace:actual=>actual===cwd,getPermissionMode:()=> 'default',onState:owner=>owners.push(owner),chat:args=>new Promise(resolve=>requests.push({args,resolve}))});
 remote=require(file).createRemoteVoice({controller,getContext:()=>({agentEpoch:epoch}),send:()=>true,authorizeWorkspace:actual=>actual===cwd,phoneActions:{intent:(...args)=>gate.intent(...args),confirm:(...args)=>gate.confirm(...args),close:owner=>gate.close(owner)}});
 const control=require('../src/voice/phone-control').createPhoneVoiceControl({controller,assertOwner:owner=>remote.assertOwner(owner),createId:uuid});
 const registry=createAppActionRegistry({executors:new Map([['voice.chat.control',({params,phoneOwner,phoneGuard,phoneCancelRegister})=>control(phoneOwner,params.operation,phoneGuard,phoneCancelRegister)]])});
 gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'voice.chat.control',params:{operation:'summarize'}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd}),isCurrent:owner=>bindingValid&&remote.owns(owner)});
 t.after(async()=>{remote.dispose();await controller.dispose();});const identity=from=>({t:'voice',source:(from==='one'?'a':'b').repeat(64),from:'phone-'+from,voiceId:uuid(),sessionToken:(from==='one'?'c':'d').repeat(64),agentEpoch:epoch});
 const one=identity('one'),two=identity('two');await remote.dispatch({...one,action:'start',reqId:uuid(),input:{cwd}});const oneOwner=owners.at(-1);await remote.dispatch({...two,action:'start',reqId:uuid(),input:{cwd}});const twoOwner=owners.at(-1);
 const first=remote.dispatch({...one,action:'app-action',reqId:uuid(),input:{text:'整理方案'}});await tick();assert.equal(requests.length,1);const second=remote.dispatch({...two,action:'app-action',reqId:uuid(),input:{text:'整理方案'}});await tick();assert.equal(requests.length,2);
 await remote.dispatch({...one,action:'app-action-cancel',reqId:uuid(),input:{}});assert.equal(requests[0].args.signal.aborted,true);assert.equal(requests[1].args.signal.aborted,false);
 requests[0].resolve({text:JSON.stringify({title:'迟到方案',sections})});requests[1].resolve({text:JSON.stringify({title:'另一手机的方案',sections})});await first;assert.equal((await second).result.status,'ok');
 assert.equal(controller.getState(oneOwner).plan,null);assert.equal(controller.getState(twoOwner).plan.title,'另一手机的方案');
 const stale=remote.dispatch({...one,action:'app-action',reqId:uuid(),input:{text:'重新整理方案'}});await tick();assert.equal(requests.length,3);bindingValid=false;requests[2].resolve({text:JSON.stringify({title:'不应保存',sections})});await stale;assert.equal(controller.getState(oneOwner).plan,null);assert.equal(controller.getState(twoOwner).plan.title,'另一手机的方案');
});
