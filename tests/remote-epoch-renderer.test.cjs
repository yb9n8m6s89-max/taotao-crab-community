'use strict';
const {withUiText}=require('./ui-text-fixture.cjs');
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/renderer/app.js'),'utf8');
function commandFixture(){let valid=true,newCalls=0,sendCalls=0,release;const outbound=[];
  const api={validateRemoteEpoch:async epoch=>{if(!valid||epoch!=='epoch')throw Error('revoked');return true;},remoteOut:m=>outbound.push(m),describeRemoteFiles:()=>new Promise(r=>release=r)};
  const ctx={window:{api},state:{sessions:[],convs:new Map()},newConversation:()=>{newCalls++;return {key:'new'};},sendMessage:()=>sendCalls++,remoteFindConv:()=>null,uid:()=> 'fixture',cfg:()=>({remoteSafeMode:true}),input:{value:''},renderAttachments(){},autosize(){},renderComposer(){},activate(){}};
  withUiText(ctx);vm.createContext(ctx);vm.runInContext(source.slice(source.indexOf('  async function onRemoteCmd('),source.indexOf('  window.api.onRemoteCmd(onRemoteCmd);')),ctx);
  return {ctx,outbound,revoke:()=>valid=false,release:()=>release?.([{path:'/fixture/image',name:'image'}]),get ready(){return !!release;},get newCalls(){return newCalls;},get sendCalls(){return sendCalls;}};
}
test('renderer refuses a revoked new command before creating a conversation',async()=>{
  const f=commandFixture();f.revoke();await f.ctx.onRemoteCmd({t:'new',_remoteEpoch:'epoch'});assert.equal(f.newCalls,0);assert.equal(f.outbound.at(-1).ok,false);
});
test('renderer attachment await cannot send or create a conversation after revocation',async()=>{
  const f=commandFixture(),pending=f.ctx.onRemoteCmd({t:'send',_remoteEpoch:'epoch',text:'message',files:['/fixture/image']});
  while(!f.ready)await Promise.resolve();f.revoke();f.release();await pending;assert.equal(f.newCalls,0);assert.equal(f.sendCalls,0);assert.equal(f.outbound.at(-1).ok,false);
});
test('desktop state retains pinned history metadata for subsequent phone refreshes',()=>{
  const sent=[],ctx={stuckMs:()=>180000,remoteStateTimer:null,state:{convs:new Map(),sessions:[{id:'chat',title:'pin',cwd:'/a',mtime:1,pinned:true}],slashCommands:[]},window:{api:{remoteOut:m=>sent.push(m)}},workspace:()=>'/a',remoteOptions:()=>({}),mentionRegistry:()=>[],APP_COMMANDS:[],SLASH_DESC:{},setTimeout:fn=>{fn();return 1;}};
  withUiText(ctx);vm.createContext(ctx);vm.runInContext(source.slice(source.indexOf('  function pushRemoteState('),source.indexOf('  // 手机输入栏的选项')),ctx);ctx.pushRemoteState();assert.equal(sent[0].sessions[0].pinned,true);
});
