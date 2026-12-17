'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createPhoneActions}=require('../src/app-actions/phone');

test('phone current-conversation actions cannot read or modify a different desktop conversation',async()=>{
 let target='c:other';const calls=[];
 const registry={check:(id,params)=>({ok:true,action:{id,risk:'normal',phoneAllowed:true},params}),needsNative:()=>false,execute:async value=>(calls.push(value),{status:'ok'})};
 const gate=createPhoneActions({registry,plan:async text=>({kind:'action',actionId:text,params:{}}),resolve:({params})=>({ok:true,params,targetRef:target}),bind:(_owner,key)=>({owner:'desktop:1',epoch:1,cwd:'/safe',activeRef:target,mobileTargetKey:key}),isCurrent:()=>true});
 for(const action of ['conversation.readLastReply','conversation.summarize','conversation.rename','conversation.pin','model.set','effort.set'])assert.equal((await gate.intent('phone:1',action,'one')).kind,'denied',action);
 target='c:one';assert.equal((await gate.intent('phone:1','conversation.readLastReply','one')).status,'ok');assert.equal(calls.at(-1).targetRef,'c:one');
 assert.equal((await gate.intent('phone:1','panel.openFile','one')).status,'ok');
});
