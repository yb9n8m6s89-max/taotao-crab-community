'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createPhoneActions}=require('../src/app-actions/phone');
function fixture(){let active=true,submitted,finish;const registry={check:(id,params)=>({ok:true,params,action:{id,title:'发送消息',risk:'risky',phoneAllowed:true}}),needsNative:()=>false,
  execute:input=>(submitted=input,new Promise(resolve=>finish=()=>resolve({status:'ok',text:'已发送'})))};
  const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.send',params:{text:'无害测试'}}),resolve:({params})=>({ok:true,params,targetRef:'new:fixture'}),bind:()=>({owner:'desktop:1',epoch:3,cwd:'/safe',mobileTargetKey:'fixture',permissionMode:'default'}),isCurrent:()=>active,summarize:()=> '向当前对话发送无害测试',now:()=>1000});
  return {gate,get:()=>submitted,finish:()=>finish(),disconnect:()=>{active=false;gate.close('phone:one');}};}
test('13B confirmed phone send issues a single private proof bound to sender, target and exact text',async()=>{
  const h=fixture(),pending=await h.gate.intent('phone:one','发送无害测试');assert.equal(pending.kind,'confirm');
  assert.equal((await h.gate.confirm('phone:other',pending.confirmationId)).kind,'denied');const confirmation=h.gate.confirm('phone:one',pending.confirmationId);await new Promise(r=>setImmediate(r));
  const proof=h.get().phoneProof;assert.ok(proof);assert.throws(()=>h.gate.claim(proof,{owner:'desktop:2',epoch:3,convKey:'fixture',cwd:'/safe',content:[{type:'text',text:'无害测试'}]}));
  assert.throws(()=>h.gate.claim(proof,{owner:'desktop:1',epoch:3,convKey:'fixture',cwd:'/safe',content:[{type:'text',text:'不同内容'}]}));
  const grant=h.gate.claim(proof,{owner:'desktop:1',epoch:3,convKey:'fixture',cwd:'/safe',content:[{type:'text',text:'无害测试'}]});grant.assertCurrent();assert.throws(()=>h.gate.claim(proof,{owner:'desktop:1',epoch:3,convKey:'fixture',cwd:'/safe',content:[{type:'text',text:'无害测试'}]}));
  h.disconnect();assert.throws(()=>grant.assertCurrent());grant.release();h.finish();assert.equal((await confirmation).kind,'denied');
});
test('13B confirmation shows the entire approved message including emoji and final instructions',async()=>{
  const text='😀'.repeat(200)+'最后的要求';const registry={check:(id,params)=>({ok:true,params,action:{id,title:'发送消息',risk:'risky',phoneAllowed:true}}),needsNative:()=>false,execute:async()=>({status:'ok'})};
  const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.send',params:{text}}),resolve:({params})=>({ok:true,params,targetRef:'new:fixture'}),bind:()=>({owner:'desktop:1',epoch:3,cwd:'/safe',mobileTargetKey:'fixture'}),isCurrent:()=>true,summarize:(_id,p)=>'发送：'+p.text});
  const result=await gate.intent('phone:one','发送');assert.equal(result.kind,'confirm');assert.ok(result.text.includes(text));assert.ok(result.text.includes('最后的要求'));
});
for(const [before,after] of [['default','acceptEdits'],['acceptEdits','default']])test(`13B changing ${before} permission to ${after} invalidates confirmation`,async()=>{
  let mode=before,executed=0;
  const registry={check:(id,params)=>({ok:true,params,action:{id,title:'发送消息',risk:'risky',phoneAllowed:true}}),needsNative:()=>false,execute:async()=>{executed++;return {status:'ok'};}};
  const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.send',params:{text:'安全测试'}}),resolve:({params})=>({ok:true,params,targetRef:'c:fixture',mode}),bind:()=>({owner:'desktop:1',epoch:3,cwd:'/safe',mobileTargetKey:'fixture',permissionMode:'default'}),isCurrent:()=>true,summarize:()=> '发送安全测试'});
  const pending=await gate.intent('phone:one','发送');assert.equal(pending.kind,'confirm');mode=after;
  assert.equal((await gate.confirm('phone:one',pending.confirmationId)).kind,'denied');assert.equal(executed,0);
});
test('13B rejects model-generated text containing a secret before confirmation',async()=>{
  const registry={check:(id,params)=>({ok:true,params,action:{id,title:'发送消息',risk:'risky',phoneAllowed:true}}),needsNative:()=>false,execute:async()=>{throw Error('must not execute');}};
  const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.send',params:{text:'fixture-secret-value'}}),resolve:({params})=>({ok:true,params,targetRef:'c:fixture',mode:'default'}),bind:()=>({owner:'desktop:1',epoch:3,cwd:'/safe',mobileTargetKey:'fixture'}),isCurrent:()=>true,getSecrets:()=>['fixture-secret-value']});
  assert.equal((await gate.intent('phone:one','发送消息')).kind,'denied');
});
test('13B a bridge timeout reports an unknown outcome without suggesting a retry',async()=>{
  const registry={check:(id,params)=>({ok:true,params,action:{id,title:'发送消息',risk:'risky',phoneAllowed:true}}),needsNative:()=>false,execute:async()=>({status:'failed',error:'界面动作超时'})};
  const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.send',params:{text:'安全测试'}}),resolve:({params})=>({ok:true,params,targetRef:'c:fixture',mode:'default'}),bind:()=>({owner:'desktop:1',epoch:3,cwd:'/safe',mobileTargetKey:'fixture'}),isCurrent:()=>true,summarize:()=> '发送安全测试'});
  const pending=await gate.intent('phone:one','发送');const result=await gate.confirm('phone:one',pending.confirmationId);assert.match(result.text,/待确认/);assert.match(result.text,/不要重复操作/);
});
test('13B stop rejects a phone-selected conversation different from the focused desktop conversation',async()=>{
 let executed=0,mobileTarget='other';const registry={check:(id,params)=>({ok:true,params,action:{id,title:'停止',risk:'normal',phoneAllowed:true}}),needsNative:()=>false,execute:async()=>{executed++;return {status:'ok'};}};
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.stop',params:{}}),resolve:({params})=>({ok:true,params,targetRef:'c:fixture'}),bind:(_owner,key)=>({owner:'desktop:1',epoch:3,cwd:'/safe',activeRef:'c:fixture',mobileTargetKey:key,runId:'run-one'}),isCurrent:()=>true});
 assert.equal((await gate.intent('phone:one','停止',mobileTarget)).kind,'denied');assert.equal((await gate.intent('phone:one','停止')).kind,'denied');assert.equal(executed,0);
});
test('13B control proof cannot be consumed as a send proof, and cannot be replayed after cancellation',async()=>{
 let alive=true,issued,finish;const wait=new Promise(r=>finish=r);
 const registry={check:(id,params)=>({ok:true,params,action:{id,title:'停止',risk:'normal',phoneAllowed:true}}),needsNative:()=>false,execute:async input=>{issued=input.phoneProof;await wait;return {status:'ok'};}};
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.stop',params:{}}),resolve:({params})=>({ok:true,params,targetRef:'c:fixture'}),bind:()=>({owner:'desktop:1',epoch:3,cwd:'/safe',activeRef:'c:fixture',mobileTargetKey:'fixture',runId:'run-one'}),isCurrent:()=>alive});
 const pending=gate.intent('phone:one','停止','fixture');await new Promise(r=>setImmediate(r));assert.ok(issued);
 assert.throws(()=>gate.claim(issued,{owner:'desktop:1',epoch:3,convKey:'fixture',cwd:'/safe',content:[{type:'text',text:''}]}));
 assert.throws(()=>gate.claimControl(issued,{actionId:'conversation.stop',owner:'desktop:1',epoch:3,convKey:'fixture',cwd:'/safe',runId:'run-two'}));
 const grant=gate.claimControl(issued,{actionId:'conversation.stop',owner:'desktop:1',epoch:3,convKey:'fixture',cwd:'/safe',runId:'run-one'});grant.assertCurrent();assert.throws(()=>gate.claimControl(issued,{actionId:'conversation.stop',owner:'desktop:1',epoch:3,convKey:'fixture',cwd:'/safe',runId:'run-one'}));
 alive=false;gate.close('phone:one');assert.throws(()=>grant.assertCurrent());grant.release();finish();assert.equal((await pending).kind,'denied');
});
test('13B phone send refuses when its selected conversation differs from the desktop target',async()=>{
 const registry={check:(id,params)=>({ok:true,params,action:{id,title:'发送',risk:'risky',phoneAllowed:true}}),needsNative:()=>false,execute:async()=>{throw Error('must not execute');}};
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.send',params:{text:'安全消息'}}),resolve:({params})=>({ok:true,params,targetRef:'c:desktop-b',mode:'default'}),bind:(_owner,key)=>({owner:'desktop:1',epoch:3,cwd:'/safe',mobileTargetKey:key}),isCurrent:()=>true,summarize:()=> '发送安全消息'});
 assert.equal((await gate.intent('phone:one','发送','phone-a')).kind,'denied');assert.equal((await gate.intent('phone:one','发送')).kind,'denied');
 assert.equal((await gate.intent('phone:one','发送','desktop-b')).kind,'confirm');
});
test('13B new conversation result returns only a main-verified desktop target',async()=>{
 let trusted=true;const registry={check:(id,params)=>({ok:true,params,action:{id,title:'新建',risk:'normal',phoneAllowed:true}}),needsNative:()=>false,execute:async()=>({status:'ok',text:'已新建对话',targetKey:'new-fixture'})};
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.new',params:{}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:3,cwd:'/safe'}),isCurrent:()=>true,validateNewTarget:(_binding,key)=>trusted&&key==='new-fixture'});
 assert.equal((await gate.intent('phone:one','新建对话')).targetKey,'new-fixture');trusted=false;assert.equal(Object.hasOwn(await gate.intent('phone:one','新建对话'),'targetKey'),false);
});
test('13B shared registry retains only a well-formed new-conversation target',async()=>{
 const {createAppActionRegistry}=require('../src/app-actions/registry');const registry=createAppActionRegistry({executors:new Map([['conversation.new',async()=>({status:'ok',targetKey:'new-fixture'})],['theme.set',async()=>({status:'ok',targetKey:'wrong-action'})]])});
 assert.equal((await registry.execute({actionId:'conversation.new',params:{},owner:'desktop:1',epoch:1,source:'phone',phoneProof:'01234567-89ab-4def-8123-456789abcdef'})).targetKey,'new-fixture');
 assert.equal(Object.hasOwn(await registry.execute({actionId:'theme.set',params:{theme:'dark'},owner:'desktop:1',epoch:1,source:'phone'}),'targetKey'),false);
});
test('13B desktop action bridge returns a new target only for the new-conversation action',async()=>{
 const {createDesktopBridge}=require('../src/app-actions/desktop');let request;const sender={send:(_channel,value)=>request=value};const bridge=createDesktopBridge({getSender:()=>sender,isLive:()=>true});
 const p=bridge.invoke({actionId:'conversation.new',params:{},owner:'desktop:1',epoch:1,origin:'phone'});assert.equal(bridge.ack(sender,{requestId:request.requestId,actionId:'conversation.new',ok:true,result:{status:'ok',targetKey:'new-one'}}),true);assert.equal((await p).targetKey,'new-one');
 const q=bridge.invoke({actionId:'theme.set',params:{},owner:'desktop:1',epoch:1,origin:'phone'});bridge.ack(sender,{requestId:request.requestId,actionId:'theme.set',ok:true,result:{status:'ok',targetKey:'wrong'}});assert.equal(Object.hasOwn(await q,'targetKey'),false);bridge.dispose();
});
