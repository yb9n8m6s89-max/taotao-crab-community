'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createPhoneActions}=require('../src/app-actions/phone'),{createAppActionRegistry}=require('../src/app-actions/registry');
const tick=()=>new Promise(r=>setImmediate(r));
test('phone switch proof binds the destination and a manual switch revokes it',async()=>{
 let gate,proof,release;const wait=new Promise(r=>release=r),registry=createAppActionRegistry({executors:new Map([['conversation.switch',async input=>{proof=input.phoneProof;await wait;return {status:'ok'};}]]),assessNative:()=> 'voice'});
 gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.switch',params:{ref:'c:two'}}),resolve:({params})=>({ok:true,params}),bind:(_owner,key)=>({owner:'desktop:1',epoch:1,cwd:'/safe',activeRef:'c:one',mobileTargetKey:key}),isCurrent:()=>true});
 assert.equal((await gate.intent('phone:one','切换','other')).kind,'denied');const running=gate.intent('phone:one','切换','one');await tick();assert.ok(proof);
 assert.equal(gate.invalidateDesktop('desktop:1',1,proof,'c:wrong'),false);gate.invalidateDesktop('desktop:1',1);assert.equal(gate.invalidateDesktop('desktop:1',1,proof,'c:two'),false);release();assert.equal((await running).kind,'denied');
});
test('phone switch transition is one-time and cannot target another window or conversation',async()=>{
 let gate,proof,release;const wait=new Promise(r=>release=r),registry=createAppActionRegistry({executors:new Map([['conversation.switch',async input=>{proof=input.phoneProof;await wait;return {status:'ok'};}]]),assessNative:()=> 'voice'});
 gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.switch',params:{ref:'c:two'}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe',activeRef:'c:one',mobileTargetKey:'one'}),isCurrent:()=>true});
 const running=gate.intent('phone:one','切换','one');await tick();assert.equal(gate.invalidateDesktop('desktop:other',1,proof,'c:two'),false);assert.equal(gate.invalidateDesktop('desktop:1',1,proof,'c:other'),false);assert.equal(gate.invalidateDesktop('desktop:1',1,proof,'c:two'),true);assert.equal(gate.invalidateDesktop('desktop:1',1,proof,'c:two'),false);release();assert.equal((await running).status,'ok');
});
test('successful phone switch returns only the desktop-validated new selection',async()=>{
 let gate;const registry=createAppActionRegistry({executors:new Map([['conversation.switch',async input=>{assert.equal(gate.invalidateDesktop('desktop:1',1,input.phoneProof,'c:two'),true);return {status:'ok',targetKey:'two'};}]]),assessNative:()=> 'voice'});
 gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.switch',params:{ref:'c:two'}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe',activeRef:'c:one',mobileTargetKey:'one'}),isCurrent:()=>true,validateNewTarget:(_binding,key)=>key==='two'});
 const result=await gate.intent('phone:one','切换','one');assert.equal(result.status,'ok');assert.equal(result.targetKey,'two');
});
test('the real history opener validates the phone proof before creating or changing a conversation',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),source=fs.readFileSync(require.resolve('../src/renderer/app.js'),'utf8'),start=source.indexOf('  async function openSession('),end=source.indexOf('\n  let taskFocusRequest',start);assert.ok(start>=0&&end>start);
 let created=0;const scope={window:{api:{appActionInvalidate:()=>false}},findConvBySession:()=>null,makeConv:()=>{created++;throw Error('must not create');}};vm.runInNewContext(source.slice(start,end)+';this.openSession=openSession;',scope);
 await assert.rejects(scope.openSession('id','标题','/safe',{transitionProof:'expired',transitionTarget:'session:id'}),/手机授权已失效/);assert.equal(created,0);
});
