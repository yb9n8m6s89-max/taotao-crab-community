'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createPhoneActions}=require('../src/app-actions/phone'),{createAppActionRegistry}=require('../src/app-actions/registry');
const tick=()=>new Promise(r=>setImmediate(r));
test('phone reply copy is bound to the selected conversation and revoked on desktop switch',async()=>{
 let gate,proof,release;const pending=new Promise(r=>release=r);
 const registry=createAppActionRegistry({executors:new Map([['conversation.copyReply',async input=>{proof=input.phoneProof;await pending;return {status:'ok'};}]]),assessNative:()=> 'voice'});
 gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.copyReply',params:{}}),resolve:({params})=>({ok:true,params,targetRef:'c:one'}),bind:(_owner,key)=>({owner:'desktop:1',epoch:1,cwd:'/safe',activeRef:'c:one',mobileTargetKey:key}),isCurrent:()=>true});
 assert.equal((await gate.intent('phone:one','复制','other')).kind,'denied');const running=gate.intent('phone:one','复制','one');await tick();assert.ok(proof);
 assert.throws(()=>gate.claimCopy(proof,{owner:'desktop:1',epoch:1,cwd:'/safe',convKey:'other'}));const grant=gate.claimCopy(proof,{owner:'desktop:1',epoch:1,cwd:'/safe',convKey:'one'});grant.assertCurrent();gate.invalidateDesktop('desktop:1',1);assert.throws(()=>grant.assertCurrent());grant.release();release();await running;
});
test('real clipboard IPC checks the live proof and rejects known secrets before writing',()=>{
 const fs=require('node:fs'),vm=require('node:vm'),source=fs.readFileSync(require.resolve('../src/main.js'),'utf8'),start=source.indexOf("handle('clipboard:write',"),end=source.indexOf('\n});',start)+4;assert.ok(start>=0&&end>start);
 let handler,writes=0,live=false,releases=0;const sender={id:1},scope={handle:(_name,fn)=>handler=fn,phoneActionGate:{claimCopy:()=>({assertCurrent(){if(!live)throw Error('expired');},release(){releases++;}})},rendererEpochs:new Map([[sender,1]]),voiceSecrets:()=>['synthetic-private-token'],redactSecrets:require('../src/voice/safety').redactSecrets,clipboard:{writeText(){writes++;}},Buffer};vm.runInNewContext(source.slice(start,end),scope);
 const auth={proof:'p',convKey:'one',cwd:'/safe'};assert.throws(()=>handler({sender},'harmless',auth),/expired/);assert.equal(writes,0);live=true;for(const text of ['synthetic-private-token','api_key=unknown-fixture','synthetic%2Dprivate%2Dtoken'])assert.throws(()=>handler({sender},text,auth),/检查复制内容/);assert.equal(writes,0);handler({sender},'harmless',auth);assert.equal(writes,1);assert.equal(releases,5);
});
