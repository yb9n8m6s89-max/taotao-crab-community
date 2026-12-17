'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createPhoneActions}=require('../src/app-actions/phone'),{createAppActionRegistry}=require('../src/app-actions/registry');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function fixture(){
 let alive=true,active='c:one',proof,release;const wait=new Promise(r=>release=r);
 const registry=createAppActionRegistry({executors:new Map([['conversation.export',async input=>{proof=input.phoneProof;await wait;return {status:'ok'};}]]),assessNative:()=> 'voice'});
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.export',params:{}}),resolve:({params})=>({ok:true,params,targetRef:active}),bind:(_owner,key)=>({owner:'desktop:1',epoch:1,cwd:'/safe',activeRef:active,mobileTargetKey:key}),isCurrent:()=>alive,summarize:()=> '在电脑打开保存对话框'});
 return {gate,release,proof:()=>proof,offline:()=>alive=false,select:value=>active=value};
}
test('phone export needs confirmation and binds a single proof to the selected desktop session',async()=>{
 const h=fixture();assert.equal((await h.gate.intent('phone:one','导出','other')).kind,'denied');const pending=await h.gate.intent('phone:one','导出','one');assert.equal(pending.kind,'confirm');const running=h.gate.confirm('phone:one',pending.confirmationId);await tick();const id=h.proof();assert.ok(id);
 assert.throws(()=>h.gate.claimExport(id,{owner:'desktop:2',epoch:1,convKey:'one',cwd:'/safe'}));const grant=h.gate.claimExport(id,{owner:'desktop:1',epoch:1,convKey:'one',cwd:'/safe'});grant.assertCurrent();assert.throws(()=>h.gate.claimExport(id,{owner:'desktop:1',epoch:1,convKey:'one',cwd:'/safe'}));h.select('c:two');assert.throws(()=>grant.assertCurrent());grant.release();h.release();await running;
});
test('phone export proof is revoked when the originating phone disconnects',async()=>{
 const h=fixture(),pending=await h.gate.intent('phone:one','导出','one'),running=h.gate.confirm('phone:one',pending.confirmationId);await tick();const grant=h.gate.claimExport(h.proof(),{owner:'desktop:1',epoch:1,convKey:'one',cwd:'/safe'});h.gate.close('phone:one');assert.throws(()=>grant.assertCurrent());grant.release();h.release();await running;
});
test('desktop target change immediately revokes pending and claimed phone exports',async()=>{
 const h=fixture(),pending=await h.gate.intent('phone:one','导出','one');h.gate.invalidateDesktop('desktop:other');assert.ok(pending.confirmationId);
 h.gate.invalidateDesktop('desktop:1');assert.equal((await h.gate.confirm('phone:one',pending.confirmationId)).kind,'denied');
 const next=await h.gate.intent('phone:one','导出','one'),running=h.gate.confirm('phone:one',next.confirmationId);await tick();const grant=h.gate.claimExport(h.proof(),{owner:'desktop:1',epoch:1,convKey:'one',cwd:'/safe'});
 h.gate.invalidateDesktop('desktop:1');assert.throws(()=>grant.assertCurrent());grant.release();h.release();await running;
});
test('desktop invalidation IPC trusts only its own main renderer',()=>{
 const fs=require('node:fs'),vm=require('node:vm'),source=fs.readFileSync(require.resolve('../src/main.js'),'utf8'),start=source.indexOf("ipcMain.on('app-action:invalidate'"),end=source.indexOf('\n});',start)+4;assert.ok(start>=0&&end>start);
 let listener;const revoked=[];const scope={ipcMain:{on:(_channel,fn)=>listener=fn},isMainRenderer:e=>e.trusted===true,rendererEpochs:{get:()=>1},phoneActionGate:{invalidateDesktop:owner=>{revoked.push(owner);return true;}}};vm.runInNewContext(source.slice(start,end),scope);
 const bad={sender:{id:2},trusted:false};listener(bad);assert.equal(bad.returnValue,false);assert.deepEqual(revoked,[]);
 const good={sender:{id:1},trusted:true};listener(good);assert.equal(good.returnValue,true);assert.deepEqual(revoked,['desktop:1']);
});
test('desktop switch cancels a phone intent still waiting for the planner',async()=>{
 let release,executions=0;const wait=new Promise(r=>release=r),registry={check:(id,params)=>({ok:true,action:{id,risk:'normal',phoneAllowed:true},params}),needsNative:()=>false,execute:async()=>{executions++;return {status:'ok'};}};
 const gate=createPhoneActions({registry,plan:async()=>{await wait;return {kind:'action',actionId:'conversation.readLastReply',params:{}};},resolve:({params})=>({ok:true,params,targetRef:'c:one'}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe',activeRef:'c:one',mobileTargetKey:'one'}),isCurrent:()=>true});
 const running=gate.intent('phone:one','念回复','one');await tick();gate.invalidateDesktop('desktop:1');release();assert.equal((await running).kind,'denied');assert.equal(executions,0);
});
test('phone new conversation can spare only its own one-time transition proof',async()=>{
 let gate,executions=0;const registry=createAppActionRegistry({executors:new Map([['conversation.new',async input=>{executions++;gate.invalidateDesktop('desktop:1',1,input.phoneProof);return {status:'ok',targetKey:'created'};}]]),assessNative:()=> 'voice'});
 gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.new',params:{}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true,validateNewTarget:()=>true});
 const result=await gate.intent('phone:one','新建对话','one');assert.equal(result.kind,'result');assert.equal(result.status,'ok');assert.equal(result.targetKey,'created');assert.equal(executions,1);
});
test('manual desktop switch revokes a delayed phone new conversation',async()=>{
 let release,executions=0,gate;const wait=new Promise(r=>release=r),registry=createAppActionRegistry({executors:new Map([['conversation.new',async input=>{await wait;if(gate.invalidateDesktop('desktop:1',1,input.phoneProof))executions++;return {status:'ok'};}]]),assessNative:()=> 'voice'});
 gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.new',params:{}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true});
 const running=gate.intent('phone:one','新建对话','one');await tick();gate.invalidateDesktop('desktop:1',1);release();const result=await running;assert.equal(result.kind,'denied');assert.equal(executions,0);
});

test('real save handler rechecks authorization after the native dialog, before writing',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
 const source=fs.readFileSync(require.resolve('../src/main.js'),'utf8'),start=source.indexOf("handle('file:save-text',"),end=source.indexOf("\n});",start)+4;
 assert.ok(start>=0&&end>start);let handler,complete,valid=true,released=0,writes=[];
 const dialog={showSaveDialog:()=>new Promise(r=>complete=r)};
 const grant={assertCurrent(){if(!valid)throw Error('expired');},release(){released++;}};
 let secrets=[];const sender={id:1},scope={handle:(_name,fn)=>handler=fn,phoneActionGate:{claimExport:(_proof,meta)=>{assert.deepEqual({...meta},{owner:'desktop:1',epoch:1,convKey:'one',cwd:'/safe'});return grant;}},voiceSecrets:()=>secrets,rendererEpochs:new Map([[sender,1]]),dialog,winOf:()=>null,config:{currentWorkspace:'/safe'},os:{homedir:()=>'/safe'},path,fs:{writeFileSync:(...args)=>writes.push(args)},Buffer};
 scope.nativeText=(key,params)=>require('../src/ui-language').text(key,'zh',params);
 vm.runInNewContext(source.slice(start,end),scope);
 const input={name:'chat.md',text:'example',phoneProof:'private-proof',convKey:'one',cwd:'/safe'};
 let pending=handler({sender},input);valid=false;complete({filePath:'/safe/chat.md'});await assert.rejects(pending,/expired/);assert.equal(writes.length,0);
 valid=true;pending=handler({sender},input);complete({canceled:true});assert.equal(await pending,null);assert.equal(writes.length,0);
 pending=handler({sender},input);complete({filePath:'/safe/chat.md'});assert.equal(await pending,'/safe/chat.md');assert.equal(writes.length,1);assert.equal(released,3);
 secrets=['example'];await assert.rejects(handler({sender},input),/请在电脑上检查/);assert.equal(writes.length,1);
 secrets=[];pending=handler({sender},input);secrets=['example'];complete({filePath:'/safe/chat.md'});await assert.rejects(pending,/请在电脑上检查/);assert.equal(writes.length,1);assert.equal(released,5);
});
