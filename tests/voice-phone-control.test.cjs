'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createPhoneVoiceControl}=require('../src/voice/phone-control');

test('summary timeout cancels its own request and an old cancellation cannot stop the next one',async()=>{
  const active=new Map(),cancelled=[],timers=[];let id=0;
  const controller={summarize(owner,{requestId}){return new Promise((resolve,reject)=>active.set(owner,{requestId,resolve,reject}));},cancelRequest(owner,requestId){const job=active.get(owner);if(!job||job.requestId!==requestId)return false;active.delete(owner);cancelled.push(requestId);job.reject(Error('cancelled'));return true;}};
  const control=createPhoneVoiceControl({controller,assertOwner(){},createId:()=>String(++id),setTimer:fn=>(timers.push(fn),{}),clearTimer(){}}),hooks=[];
  const first=control('phone:a','summarize',()=>{},fn=>hooks.push(fn));timers[0]();await assert.rejects(first);assert.deepEqual(cancelled,['1']);
  const second=control('phone:a','summarize',()=>{},fn=>hooks.push(fn));hooks[0]();assert.equal(active.get('phone:a').requestId,'2');active.get('phone:a').resolve();assert.equal((await second).status,'ok');
});

test('synchronous invalidation after starting a summary cancels the matching job',async()=>{
  let guards=0,active,cancelled=0;
  const controller={summarize(_owner,{requestId}){return new Promise((_resolve,reject)=>{active={requestId,reject};});},cancelRequest(_owner,id){if(active?.requestId!==id)return false;cancelled++;const job=active;active=null;job.reject(Error('cancelled'));return true;}};
  const control=createPhoneVoiceControl({controller,assertOwner(){},createId:()=> 'request',setTimer:()=>({}),clearTimer(){}});
  await assert.rejects(control('phone:a','summarize',()=>{if(++guards===3)throw Error('revoked');},()=>{}));assert.equal(cancelled,1);
});
test('handoff asks for a saved phone-owned plan and never launches a task',async()=>{
 let state={plan:null},executions=0;const controller={getState:()=>state,execute:()=>executions++};const control=createPhoneVoiceControl({controller,assertOwner(){},createId:()=> 'unused'});
 assert.equal((await control('phone:a','handoff',()=>{})).status,'failed');state={plan:{id:'fixture-plan'}};assert.equal((await control('phone:a','handoff',()=>{})).status,'ok');assert.equal(executions,0);
});
