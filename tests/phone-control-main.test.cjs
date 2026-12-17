'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createPhoneActions}=require('../src/app-actions/phone');
const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8'),tick=()=>new Promise(r=>setImmediate(r));
function fixture(action){
 let online=true,go,submitted,gate;const wait=new Promise(r=>go=r),sender={id:1},epoch=new Map([[sender,3]]),writes=[];
 const session={owner:sender,opts:{cwd:'/safe'},busy:true,starting:false,turnId:1,run:'run-one',interrupt:async()=>writes.push('interrupt'),kill:async()=>writes.push('kill')},sessions=new Map([['fixture',session]]),handlers=new Map();
 const context={handle:(name,fn)=>handlers.set(name,fn),sessions,rendererEpochs:epoch,assertRemoteEpoch(){},runIdentity:s=>s.run,get phoneActionGate(){return gate;}};
 for(const name of ['claude:interrupt','claude:close']){const start=source.indexOf(`handle('${name}'`),end=source.indexOf('\n});',start);assert.ok(start>=0&&end>start);vm.runInNewContext(source.slice(start,end+4),context);}
 const registry={check:(id,params)=>({ok:true,params,action:{id,title:'停止',risk:'normal',phoneAllowed:true}}),needsNative:()=>false,execute:async input=>{submitted=input;await wait;const h=handlers.get(action==='conversation.stop'?'claude:interrupt':'claude:close');await (action==='conversation.stop'?h({sender},'fixture',undefined,undefined,input.phoneProof):h({sender},'fixture',input.phoneProof));return {status:'ok'};}};
 gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:action,params:{}}),resolve:({params})=>({ok:true,params,targetRef:'c:fixture'}),bind:()=>({owner:'desktop:1',epoch:3,cwd:'/safe',activeRef:'c:fixture',mobileTargetKey:'fixture',runId:'run-one'}),isCurrent:()=>online});
 return {gate,session,writes,go,get:()=>submitted,disconnect(){online=false;gate.close('phone:one');}};
}
for(const action of ['conversation.stop','conversation.close']){
 test(`13B ${action} checks the actual main IPC entry before executing`,async()=>{const h=fixture(action),p=h.gate.intent('phone:one',action);await tick();assert.ok(h.get()?.phoneProof);h.go();assert.equal((await p).kind,'result');assert.deepEqual(h.writes,[action==='conversation.stop'?'interrupt':'kill']);});
 test(`13B ${action} cannot affect the next run`,async()=>{const h=fixture(action),p=h.gate.intent('phone:one',action);await tick();h.session.run='run-two';h.go();assert.equal((await p).kind,'denied');assert.deepEqual(h.writes,[]);});
 test(`13B ${action} cannot execute after disconnect`,async()=>{const h=fixture(action),p=h.gate.intent('phone:one',action);await tick();h.disconnect();h.go();assert.equal((await p).kind,'denied');assert.deepEqual(h.writes,[]);});
}
test('13B phone stop refuses a session owned by a different desktop',async()=>{const h=fixture('conversation.stop'),p=h.gate.intent('phone:one','停止');await tick();h.session.owner={id:2};h.go();assert.equal((await p).kind,'denied');assert.deepEqual(h.writes,[]);});
test('13B phone stop refuses a session owned by a different desktop',async()=>{const h=fixture('conversation.stop'),p=h.gate.intent('phone:one','停止');await tick();h.session.owner={id:2};h.go();assert.equal((await p).kind,'denied');assert.deepEqual(h.writes,[]);});
test('13B phone stop refuses a completed run even when its run identity has not changed',async()=>{const h=fixture('conversation.stop'),p=h.gate.intent('phone:one','停止');await tick();h.session.busy=false;h.session.starting=false;h.go();assert.equal((await p).kind,'denied');assert.deepEqual(h.writes,[]);});
