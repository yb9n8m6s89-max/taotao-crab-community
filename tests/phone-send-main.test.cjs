'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createPhoneActions}=require('../src/app-actions/phone');
const tick=()=>new Promise(r=>setImmediate(r));
function setup({existingMode}={}){
  const sender={id:1,isDestroyed:()=>false},sessions=new Map(),writes=[],modes=[],source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');let handler,finish,online=true;
  const wait=new Promise(r=>finish=r);class FakeSession{constructor(key,opts){this.convKey=key;this.opts=opts;}async send(content,opts,_uuid,assertCurrent){modes.push(opts.permissionMode);assertCurrent();await wait;assertCurrent();writes.push(content);}}
  let gate;const ctx={handle:(_name,fn)=>handler=fn,quitting:false,process:{env:{}},sessions,sessionOpts:o=>({...o}),config:{remoteSafeMode:true,permissionMode:'bypassPermissions'},
    deleteSessionFile:{isDeleting:()=>false},rendererEpochs:new Map([[sender,3]]),get phoneActionGate(){return gate;},ClaudeSession:FakeSession,publishTaskState(){},initializeSessionTitle(){}};
  const start=source.indexOf("handle('claude:send'");vm.runInNewContext(source.slice(start,source.indexOf('\n});',start)+4),ctx);
  if(existingMode)sessions.set('fixture',{owner:sender,opts:{cwd:'/safe',mobileTargetKey:'fixture',permissionMode:existingMode},send:async()=>{writes.push('unsafe');}});
  const registry={check:(id,params)=>({ok:true,params,action:{id,title:'发送消息',risk:'risky',phoneAllowed:true}}),needsNative:()=>false,
    execute:async input=>{await handler({sender},{convKey:'fixture',content:[{type:'text',text:input.params.text}],opts:{cwd:'/safe',mobileTargetKey:'fixture',permissionMode:'bypassPermissions',phoneProof:input.phoneProof}});return {status:'ok',text:'已发送'};}};
  gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'conversation.send',params:{text:'无害测试'}}),resolve:({params})=>({ok:true,params,targetRef:'new:fixture'}),bind:()=>({owner:'desktop:1',epoch:3,cwd:'/safe',mobileTargetKey:'fixture',permissionMode:'default'}),isCurrent:()=>online,summarize:()=> '向当前对话发送无害测试'});
  return {gate,writes,modes,finish,disconnect:()=>{online=false;gate.close('phone:one');}};
}
test('13B actual main send verifies phone proof and uses default despite a broad global setting',async()=>{
  const h=setup(),pending=await h.gate.intent('phone:one','发送无害测试'),job=h.gate.confirm('phone:one',pending.confirmationId);await tick();assert.deepEqual(h.modes,['default']);h.finish();assert.equal((await job).kind,'result');assert.equal(h.writes.length,1);
});
test('13B disconnect after IPC acceptance but before queued send prevents the actual write',async()=>{
  const h=setup(),pending=await h.gate.intent('phone:one','发送无害测试'),job=h.gate.confirm('phone:one',pending.confirmationId);await tick();h.disconnect();h.finish();assert.equal((await job).kind,'denied');assert.equal(h.writes.length,0);
});
test('13B existing broad-permission session cannot be sent to from the phone',async()=>{
  const h=setup({existingMode:'bypassPermissions'}),pending=await h.gate.intent('phone:one','发送无害测试');assert.equal((await h.gate.confirm('phone:one',pending.confirmationId)).kind,'denied');assert.equal(h.writes.length,0);
});
