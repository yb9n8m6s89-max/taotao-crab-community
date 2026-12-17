'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createPhoneAgentManage}=require('../src/app-actions/phone-agent-manage'),{createPhoneActions}=require('../src/app-actions/phone'),{createAppActionRegistry}=require('../src/app-actions/registry'),{createHelpersRevision}=require('../src/helpers/revision'),{stripVoiceSecrets,preserveVoiceServices}=require('../src/voice/service-config');

test('phone can confirm only a specific disable without disclosing configuration',async()=>{
 let current={agents:{zcode:{enabled:true,model:'fixture'}},providers:[{apiKey:'synthetic-secret-value'}],voiceServices:{version:1,services:[]}},writes=0,notices=0;const revisions=createHelpersRevision({stripVoiceSecrets,preserveVoiceServices}),manager=createPhoneAgentManage({load:()=>current,save:value=>{writes++;current=value;},revision:revisions.revision,agents:{zcode:{name:'ZCode'}},onWrite:(...args)=>{notices++;assert.deepEqual(args,[]);}});
 let operation='disable';const registry=createAppActionRegistry({executors:new Map([['agent.manage',({params,phoneGuard})=>manager.execute(params,phoneGuard)]]),assessNative:(_id,params)=>params.operation==='enable'?'native':'voice'});
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'agent.manage',params:{operation,name:'zcode'}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true,getSecrets:()=>['synthetic-secret-value'],getActionSnapshot:(_id,p)=>manager.snapshot(p),summarize:()=> '停用 ZCode'});
 const desktop=revisions.present(current),pending=await gate.intent('phone:one','停用 ZCode');assert.equal(pending.kind,'confirm');assert.equal(writes,0);assert.doesNotMatch(JSON.stringify(pending),/synthetic-secret-value|revision/);
 const result=await gate.confirm('phone:one',pending.confirmationId);assert.equal(result.status,'ok');assert.equal(current.agents.zcode.enabled,false);assert.equal(writes,1);assert.equal(notices,1);assert.doesNotMatch(JSON.stringify(result),/synthetic-secret-value|revision/);assert.throws(()=>revisions.prepare(desktop,current),/变化/);
 assert.equal((await gate.confirm('phone:one',pending.confirmationId)).kind,'denied');operation='enable';assert.equal((await gate.intent('phone:one','启用 ZCode')).kind,'denied');assert.equal(writes,1);
});
test('phone disable rejects a changed snapshot and missing or ambiguous agent',async()=>{
 let current={agents:{zcode:{enabled:true},other:{enabled:true}},providers:[]},writes=0;const revisions=createHelpersRevision({stripVoiceSecrets,preserveVoiceServices}),manager=createPhoneAgentManage({load:()=>current,save:()=>writes++,revision:revisions.revision,agents:{zcode:{name:'same'},other:{name:'same'}}});
 assert.equal(manager.snapshot({operation:'disable',name:'same'}),null);assert.equal(manager.snapshot({operation:'disable',name:'unknown'}),null);assert.equal(manager.snapshot({operation:'enable',name:'zcode'}),null);
 const params={operation:'disable',name:'zcode'},snapshot=manager.snapshot(params);let checks=0;await assert.rejects(manager.execute(params,()=>{if(++checks===2)current={...current,providers:[{id:'new'}]};if(JSON.stringify(manager.snapshot(params))!==JSON.stringify(snapshot))throw Error('revoked');}));assert.equal(writes,0);
});
test('a failed helper write never reports success or marks configuration changed',async()=>{
 const current={agents:{zcode:{enabled:true}},providers:[]},revisions=createHelpersRevision({stripVoiceSecrets,preserveVoiceServices});let changed=0;
 const manager=createPhoneAgentManage({load:()=>current,save:()=>{throw Error('synthetic disk failure');},revision:revisions.revision,agents:{zcode:{name:'ZCode'}},onWrite:()=>changed++});
 await assert.rejects(manager.execute({operation:'disable',name:'zcode'},()=>{}));assert.equal(changed,0);assert.equal(current.agents.zcode.enabled,true);
});
