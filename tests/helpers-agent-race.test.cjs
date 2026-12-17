'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');

function fixture(){
 const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8'),start=source.indexOf("handle('helpers:custom-agents'"),end=source.indexOf('\n});',start);let handler,release,writes=0;
 let state={agents:{zcode:{enabled:true}},customAgents:[],voiceServices:{version:1,services:[{id:'old'}]}};
 const wait=new Promise(r=>release=r),ctx={handle:(_name,fn)=>handler=fn,helpersStore:{loadHelpers:()=>structuredClone(state),saveHelpers:value=>{writes++;state=structuredClone(value);},customAgentProblems:()=>[]},CUSTOM_AGENT_LIMIT:20,loadShellEnv:()=>wait,findCustomCommand:()=>true,helpersVersion:0,helpersRevision:{present:value=>value}};
 vm.runInNewContext(source.slice(start,end+4),ctx);return {handler,release,get:()=>state,set:value=>state=value,writes:()=>writes};
}
const entry={id:'custom-fixture',name:'测试',command:'fixture',args:[],enabled:true};
test('custom-agent validation preserves newer helper and private voice changes',async()=>{
 const h=fixture(),pending=h.handler(null,{operation:'add',entry});h.set({...h.get(),agents:{zcode:{enabled:false}},voiceServices:{version:1,services:[{id:'new'}]}});h.release({});await pending;assert.equal(h.get().agents.zcode.enabled,false);assert.equal(h.get().voiceServices.services[0].id,'new');assert.equal(h.get().customAgents.length,1);assert.equal(h.writes(),1);
});
test('custom-agent validation refuses to overwrite a concurrent list change',async()=>{
 const h=fixture(),pending=h.handler(null,{operation:'add',entry});h.set({...h.get(),customAgents:[{id:'other'}]});h.release({});await assert.rejects(pending,/已变化/);assert.equal(h.writes(),0);assert.equal(h.get().customAgents[0].id,'other');
});
