'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const file=path.resolve(__dirname,'../src/voice/execution-feedback.js');
const id=()=>crypto.randomUUID();
function fixture(extra={}){
  assert.ok(fs.existsSync(file),'execution feedback module must exist');
  const notifications=[],events=[],senders=new Map([['desktop:1',{id:1,epoch:3,destroyed:false}],['desktop:2',{id:2,epoch:8,destroyed:false}]]);
  const options={getSender:owner=>senders.get(owner),getIdentity:sender=>sender&&!sender.destroyed?{owner:'desktop:'+sender.id,epoch:sender.epoch}:null,onNotify:(event,metadata)=>notifications.push({event,metadata}),onEvent:(sender,event,metadata)=>events.push({sender,event,metadata}),...extra};
  const feedback=require(file).createVoiceExecutionFeedback(options),request={executionId:id(),owner:'desktop:1',target:'codex',plan:{title:'合成执行方案'}};
  return {feedback,notifications,events,senders,request,prepare:(value=request)=>feedback.prepare(value,{ownerEpoch:3}),session:()=>({convKey:'voice-'+id(),sessionId:id()})};
}
test('only a prepared execution claimed by the exact session object can deliver one fixed terminal event',()=>{
  const h=fixture(),session=h.session();assert.equal(h.prepare(),true);assert.equal(h.feedback.claim(h.request.executionId,session),true);
  assert.equal(h.feedback.result({...session},{type:'result',subtype:'success'}),false);assert.equal(h.feedback.result(session,{type:'assistant',message:'do not announce'}),false);
  const message={type:'result',subtype:'success',is_error:false,result:'private tool output /private/path secret-key'};
  assert.equal(h.feedback.result(session,message),true);assert.equal(h.feedback.result(session,message),false);assert.equal(h.feedback.result(session,{type:'app_exit',code:0}),false);
  const expected={executionId:h.request.executionId,convKey:session.convKey,sessionId:session.sessionId,target:'codex',status:'completed',text:'方案已完成，可以查看执行结果'};
  assert.deepEqual(h.events[0].event,expected);assert.deepEqual(h.notifications[0].event,expected);assert.equal(h.events[0].sender,h.senders.get('desktop:1'));assert.equal(h.events[0].metadata.title,'合成执行方案');assert.equal(h.notifications.length,1);assert.equal(h.events.length,1);assert.doesNotMatch(JSON.stringify([h.events,h.notifications]),/private|secret-key|tool output/);
});
test('each terminal error form reports a fixed failure and interruption reports cancellation',()=>{
  for(const [msg,status]of [[{type:'result',is_error:true},'failed'],[{type:'result',subtype:'error_max_turns'},'failed'],[{type:'app_error',message:'private'},'failed'],[{type:'app_exit',code:0,stderr:'secret'},'failed'],[{type:'app_interrupted'},'cancelled']]){
    const h=fixture(),session=h.session();h.prepare();h.feedback.claim(h.request.executionId,session);assert.equal(h.feedback.result(session,msg),true);assert.equal(h.notifications[0].event.status,status);assert.doesNotMatch(h.notifications[0].event.text,/private|secret/);assert.equal(h.feedback.result(session,{type:'result',subtype:'success'}),false);
  }
});
test('closed, replaced, or reloaded origins may notify but never speak into another window',()=>{
  for(const change of [h=>h.senders.delete('desktop:1'),h=>h.senders.get('desktop:1').destroyed=true,h=>h.senders.get('desktop:1').epoch++,h=>h.senders.set('desktop:1',{id:2,epoch:3}),h=>h.senders.set('desktop:1',{id:1,epoch:3})]){
    const h=fixture(),session=h.session();h.prepare();h.feedback.claim(h.request.executionId,session);change(h);assert.equal(h.feedback.result(session,{type:'result'}),true);assert.equal(h.events.length,0);assert.equal(h.notifications.length,1);
  }
});
test('prepare validates the real origin identity and metadata without retaining prompt or plan body',()=>{
  const h=fixture();for(const request of [{...h.request,owner:'phone:1'},{...h.request,executionId:'bad'},{...h.request,target:'shell'},{...h.request,plan:{title:'x\nsecret'}},{...h.request,plan:{title:'x'.repeat(401)}}])assert.equal(h.prepare(request),false);
  assert.equal(h.feedback.prepare(h.request,{ownerEpoch:2}),false);assert.equal(h.feedback.claim(h.request.executionId,h.session()),false);
  assert.equal(h.prepare({...h.request,prompt:'must not leak',plan:{title:'显示标题',sections:{secret:'must not leak'}}}),true);const session=h.session();h.feedback.claim(h.request.executionId,session);h.feedback.result(session,{type:'result'});assert.equal(h.events[0].metadata.title,'显示标题');assert.doesNotMatch(JSON.stringify(h.notifications),/must not leak|sections|prompt/);
});
test('duplicate prepare is idempotent only for identical metadata and cannot change the claimed origin',()=>{
  const h=fixture(),session=h.session();assert.equal(h.prepare(),true);assert.equal(h.prepare(),true);assert.equal(h.prepare({...h.request,target:'claude'}),false);assert.equal(h.prepare({...h.request,plan:{title:'另一个'}}),false);
  assert.equal(h.feedback.claim(h.request.executionId,session),true);assert.equal(h.feedback.claim(h.request.executionId,h.session()),false);assert.equal(h.prepare(),false);h.feedback.result(session,{type:'result'});assert.equal(h.prepare(),false);assert.equal(h.events[0].event.target,'codex');
});
test('forget releases pending metadata and never permits the forgotten execution ID to be revived',()=>{
  const h=fixture();assert.equal(h.prepare(),true);assert.equal(h.feedback.forget(h.request.executionId),true);assert.equal(h.feedback.forget(h.request.executionId),false);assert.equal(h.feedback.claim(h.request.executionId,h.session()),false);assert.equal(h.prepare(),false);assert.equal(h.notifications.length,0);
});
test('a second execution cannot replace an existing session binding and mutable routing fields cannot redirect a result',()=>{
  const h=fixture(),session=h.session(),second={...h.request,executionId:id(),plan:{title:'第二份'}};h.prepare();h.feedback.claim(h.request.executionId,session);h.prepare(second);assert.equal(h.feedback.claim(second.executionId,session),false);
  session.convKey='other-conversation';assert.equal(h.feedback.result(session,{type:'result'}),false);assert.equal(h.events.length,0);assert.equal(h.notifications.length,0);
});
test('feedback consumes before callback reentry and callback errors cannot escape the Claude result handler',async()=>{
  let h,session;const callbackErrors=[];h=fixture({onNotify(){assert.equal(h.feedback.result(session,{type:'app_error'}),false);h.senders.get('desktop:1').epoch++;return Promise.reject(Error('private notify error'));},onEvent(){callbackErrors.push('unexpected stale event');}});session=h.session();h.prepare();h.feedback.claim(h.request.executionId,session);assert.equal(h.feedback.result(session,{type:'result'}),true);await new Promise(r=>setImmediate(r));assert.deepEqual(callbackErrors,[]);
  const h2=fixture({onNotify(){throw Error('private');},onEvent(){throw Error('private');}}),s2=h2.session();h2.prepare();h2.feedback.claim(h2.request.executionId,s2);assert.equal(h2.feedback.result(s2,{type:'app_error'}),true);assert.equal(h2.feedback.result(s2,{type:'result'}),false);
});
test('at most 500 execution IDs are accepted without evicting pending jobs or reopening old IDs',()=>{
  const h=fixture(),requests=[];for(let i=0;i<500;i++){const request={...h.request,executionId:id()};requests.push(request);assert.equal(h.prepare(request),true);}assert.equal(h.prepare({...h.request,executionId:id()}),false);
  const session=h.session();assert.equal(h.feedback.claim(requests[0].executionId,session),true);assert.equal(h.feedback.result(session,{type:'result'}),true);assert.equal(h.feedback.forget(requests[1].executionId),true);assert.equal(h.prepare({...h.request,executionId:id()}),false);assert.equal(h.feedback.claim(requests[499].executionId,h.session()),true);
});
test('notification observers cannot alter the fixed speech text, routing, or display title',()=>{
  const h=fixture({onNotify(event,metadata){assert.equal(Reflect.set(event,'text','untrusted tool output'),false);assert.equal(Reflect.set(event,'convKey','another-window'),false);assert.equal(Reflect.set(metadata,'title','private replacement'),false);}}),session=h.session();
  h.prepare();h.feedback.claim(h.request.executionId,session);assert.equal(h.feedback.result(session,{type:'result',session_id:'untrusted',title:'untrusted'}),true);
  assert.equal(h.events[0].event.convKey,session.convKey);assert.equal(h.events[0].event.sessionId,session.sessionId);assert.equal(h.events[0].event.text,'方案已完成，可以查看执行结果');assert.equal(h.events[0].metadata.title,'合成执行方案');
});
test('an existing conversation can report a later handoff after its previous one completed',()=>{
  const h=fixture(),session=h.session();h.prepare();assert.equal(h.feedback.claim(h.request.executionId,session),true);
  h.feedback.result(session,{type:'result'});
  const second={...h.request,executionId:id()};h.prepare(second);
  assert.equal(h.feedback.claim(second.executionId,session),true);assert.equal(h.feedback.result(session,{type:'result'}),true);
  assert.equal(h.events.length,2);assert.equal(h.events[1].event.executionId,second.executionId);
});
