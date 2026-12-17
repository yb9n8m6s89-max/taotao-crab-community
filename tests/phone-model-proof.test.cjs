'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createPhoneActions}=require('../src/app-actions/phone'),{createAppActionRegistry}=require('../src/app-actions/registry');
const tick=()=>new Promise(r=>setImmediate(r));
function fixture(action,params){let alive=true,release,proof;const waiting=new Promise(r=>release=r);
 const registry=createAppActionRegistry({executors:new Map([[action,async input=>{proof=input.phoneProof;await waiting;return {status:'ok'};}]]),assessNative:()=> 'voice'});
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:action,params}),resolve:({params})=>({ok:true,params,targetRef:'c:one'}),bind:(_owner,key)=>({owner:'desktop:1',epoch:1,cwd:'/safe',activeRef:'c:one',mobileTargetKey:key}),isCurrent:()=>alive});
 return {gate,release,proof:()=>proof,offline:()=>alive=false};}
for(const [action,params,patch] of [['model.set',{model:'haiku'},{model:'haiku'}],['effort.set',{level:'low'},{effort:'low'}]])test('phone '+action+' proof binds exact setting and is revoked on disconnect',async()=>{
 const h=fixture(action,params),running=h.gate.intent('phone:one','切换','one');await tick();const id=h.proof();assert.ok(id);
 assert.throws(()=>h.gate.claimSetting(id,{owner:'desktop:1',epoch:1,cwd:'/safe',patch:{...patch,extra:true}}));
 const grant=h.gate.claimSetting(id,{owner:'desktop:1',epoch:1,cwd:'/safe',patch});grant.assertCurrent();h.offline();assert.throws(()=>grant.assertCurrent());grant.release();h.release();await running;
});
test('actual config:set entry refuses a revoked phone grant before writing',()=>{
 const fs=require('node:fs'),vm=require('node:vm'),source=fs.readFileSync(require.resolve('../src/main.js'),'utf8'),start=source.indexOf("handle('config:set',"),end=source.indexOf('\n});',start)+4;assert.ok(start>=0&&end>start);
 let handler,valid=false,writes=0,released=0;const sender={id:1};const scope={modelEffort:require('../src/renderer/model-effort'),effortLevelsFor:model=>require('../src/renderer/model-effort').supported(null,model),broadcast(){}, handle:(_name,fn)=>handler=fn,phoneActionGate:{claimSetting:()=>({assertCurrent(){if(!valid)throw Error('expired');},release(){released++;}})},rendererEpochs:new Map([[sender,1]]),config:{},validConfig:()=>true,atomicWriteJson(){writes++;},CONFIG_FILE:'/unused',nativeTheme:{},remote:null};
 vm.runInNewContext(source.slice(start,end),scope);assert.throws(()=>handler({sender},{model:'haiku'},undefined,{proof:'fixture',cwd:'/safe'}),/expired/);assert.equal(writes,0);valid=true;handler({sender},{model:'haiku'},undefined,{proof:'fixture',cwd:'/safe'});assert.equal(writes,1);assert.equal(released,2);
});
