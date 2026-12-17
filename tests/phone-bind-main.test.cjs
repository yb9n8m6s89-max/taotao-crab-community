'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {createPhoneActions}=require('../src/app-actions/phone');
const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8'),start=source.indexOf('  bind:(owner,mobileTargetKey)=>{'),end=source.indexOf('\n  isCurrent:',start);assert.ok(start>=0&&end>start);
const bindSource='({'+source.slice(start,end).trim().replace(/,$/,'')+'}).bind';
function fixture(activeKey){
 const sender={id:1,isDestroyed:()=>false},session={owner:sender},win={webContents:sender,isDestroyed:()=>false},epoch=new Map([[sender,3]]),sessions=new Map([[activeKey,session]]),context={cwd:'/safe',activeConversation:{ref:'c:'+activeKey}};let executions=0;
 const sandbox={remoteVoice:{assertOwner(){}},voiceChat:{getState:()=>({cwd:'/safe'})},liveWindows:()=>[win],activeWindow:()=>win,rendererEpochs:epoch,appActions:{contextStore:{get:()=>({context})}},sessions,runIdentity:()=> 'run-one',config:{remoteSafeMode:true}};
 const bind=vm.runInNewContext(bindSource,sandbox),registry={check:(id,params)=>({ok:true,params,action:{id,title:'停止',risk:'normal',phoneAllowed:true}}),needsNative:()=>false,execute:async()=>{executions++;return {status:'ok'};}};
 const gate=createPhoneActions({registry,bind,plan:async()=>({kind:'action',actionId:'conversation.stop',params:{}}),resolve:({params})=>({ok:true,params,targetRef:context.activeConversation.ref}),isCurrent:()=>true});
 return {gate,get executions(){return executions;}};
}
test('13B real main binding rejects phone A when desktop focuses B and rejects absent target',async()=>{const h=fixture('desktop-b');assert.equal((await h.gate.intent('phone:one','停止','phone-a')).kind,'denied');assert.equal((await h.gate.intent('phone:one','停止')).kind,'denied');assert.equal(h.executions,0);});
test('13B real main binding accepts a phone target matching the desktop session',async()=>{const h=fixture('same');assert.equal((await h.gate.intent('phone:one','停止','same')).kind,'result');assert.equal(h.executions,1);});
