'use strict';
const {withUiText}=require('./ui-text-fixture.cjs');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/renderer/app.js'),'utf8'),start=source.indexOf('  let remoteStateTimer = null;'),end=source.indexOf('  // 手机输入栏的选项',start);assert.ok(start>=0&&end>start);
test('13B immediate desktop state includes owned empty conversations and awaits publication',async()=>{
 let release;const sent=[],ack=new Promise(r=>release=r),conv=key=>({key,started:false,perms:new Map(),cwd:'/safe'}),state={active:'new-one',convs:new Map([['new-one',conv('new-one')],['other',conv('other')]]),agentActivity:[],sessions:[],slashCommands:[]};
 const ctx={state,workspace:()=>'/safe',stuckMs:()=>180000,remoteOptions:()=>({}),mentionRegistry:()=>[],APP_COMMANDS:[],SLASH_DESC:{},window:{api:{remoteOut:value=>{sent.push(value);return ack;}}},setTimeout,clearTimeout,Date,Math};withUiText(ctx);vm.createContext(ctx);vm.runInContext(source.slice(start,end)+';this.pushRemoteState=pushRemoteState;',ctx);
 let finished=false;const pending=ctx.pushRemoteState({immediate:true}).then(()=>finished=true);assert.equal(sent.length,1);assert.deepEqual(Array.from(sent[0].convs,c=>c.key),['new-one','other']);assert.equal(finished,false);release();await pending;assert.equal(finished,true);
});
