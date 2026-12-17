'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
function section(start,end){return source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));}
test('C5 new sends capture a title seed only once; resumed conversations never request automatic renaming',async()=>{
  let handler;const captured=[];
  class Session{constructor(key,opts){this.convKey=key;this.opts=opts;this.sessionId=opts.resumeId;}async send(){}}
  const ctx={process:{env:{}},deleteSessionFile:{isDeleting:()=>false},quitting:false,sessions:new Map(),sessionOpts:o=>o,config:{},ClaudeSession:Session,publishTaskState(){},initializeSessionTitle(s,_content,seed){captured.push(seed);s.titleSeed=seed;},handle(_name,fn){handler=fn;}};
  vm.runInNewContext(section("handle('claude:send'",'// 对话回退'),ctx);
  await handler({sender:{}},{convKey:'a',content:'augmented context',titleSeed:'original input',opts:{cwd:'/workspace'}});
  await handler({sender:{}},{convKey:'a',content:'second',titleSeed:'second',opts:{cwd:'/workspace'}});
  await handler({sender:{}},{convKey:'b',content:'resume',titleSeed:'resume',opts:{cwd:'/workspace',resumeId:'existing'}});
  assert.deepEqual(captured,['original input']);
});
test('C5 title initialization strips opening prompt and known credentials before deriving the fallback',()=>{
  const {titlePrompt,titleSecrets}=require('../src/title-model');const secret='fixture-title-private-value';let input,announced;
  const ctx={config:{openingPrompt:'opening'},titlePrompt,titleSecrets,helpersStore:{loadHelpers:()=>({providers:[{apiKey:secret}]})},extractUserText:content=>content,sessionTitles:{get:x=>{input=x;return '项目 · 首条消息';}},announceSessionTitle:(_s,title)=>announced=title};
  vm.runInNewContext(section('function initializeSessionTitle(', 'async function completeSessionTitle('),ctx);
  const s={opts:{cwd:'/workspace'},convKey:'a'};
  ctx.initializeSessionTitle(s,'opening '+secret+' 请审查项目');
  assert.equal(input.firstMessage.includes(secret),false);assert.equal(input.firstMessage.includes('opening'),false);assert.equal(announced,'项目 · 首条消息');
});
test('C5 completion re-reads manual and CLI metadata after generation before announcing the title',async()=>{
  let resolveGenerated,announced,checks=0,input,guard;
  const session={convKey:'a',sessionId:'sid',opts:{cwd:'/workspace'},titleSeed:'first message'};
  const ctx={quitting:false,sessions:new Map([['a',session]]),config:{titles:{}},Map,
    listSessions:async(_cwd,hints)=>{checks++;if(hints)hints.set('sid',{aiTitle:'',customTitle:''});return [{id:'sid',title:ctx.config.titles.sid||'项目 · 自动标题'}];},
    sessionTitles:{afterFirstTurn:async(x,{isCurrent})=>{input=x;guard=isCurrent;await new Promise(r=>resolveGenerated=r);}},announceSessionTitle:(_s,title)=>announced=title};
  vm.runInNewContext(section('async function completeSessionTitle(', 'function notifyDone('),ctx);
  const done=ctx.completeSessionTitle(session);await new Promise(r=>setImmediate(r));assert.equal(input.firstMessage,'first message');assert.equal(input.isNew,true);assert.equal(input.firstTurnComplete,true);
  ctx.config.titles.sid='桃桃手动的标题';assert.equal(guard(),false);resolveGenerated();await done;
  assert.equal(checks,2);assert.equal(announced,'桃桃手动的标题');assert.equal(session.titleSeed,undefined);
});
test('C5 deleting the conversation while a title is pending prevents publication',async()=>{
  let resolveGenerated,announced=false;
  const session={convKey:'a',sessionId:'sid',opts:{cwd:'/workspace'},titleSeed:'first'};
  const ctx={quitting:false,sessions:new Map([['a',session]]),config:{titles:{}},Map,listSessions:async()=>[],sessionTitles:{afterFirstTurn:()=>new Promise(r=>resolveGenerated=r)},announceSessionTitle:()=>announced=true};
  vm.runInNewContext(section('async function completeSessionTitle(', 'function notifyDone('),ctx);
  const done=ctx.completeSessionTitle(session);await new Promise(r=>setImmediate(r));session.titleDeleted=true;resolveGenerated();await done;assert.equal(announced,false);
});
test('C5 final metadata lookup cannot revive a deleted conversation or replace a late manual rename',async()=>{
  for(const action of ['delete','rename']){
    let finishLookup,lookups=0,announced;
    const session={convKey:'a',sessionId:'sid',opts:{cwd:'/workspace'},titleSeed:'first'};
    const ctx={quitting:false,sessions:new Map([['a',session]]),config:{titles:{}},Map,
      listSessions:async()=>++lookups===1?[]:new Promise(r=>finishLookup=r),
      sessionTitles:{afterFirstTurn:async()=> '项目 · 自动标题'},announceSessionTitle:(_s,title)=>announced=title};
    vm.runInNewContext(section('async function completeSessionTitle(', 'function notifyDone('),ctx);
    const done=ctx.completeSessionTitle(session);await new Promise(r=>setImmediate(r));
    if(action==='delete')session.titleDeleted=true;else ctx.config.titles.sid='桃桃最后改名';
    finishLookup([{id:'sid',title:'项目 · 旧快照'}]);await done;
    assert.equal(announced,action==='delete'?undefined:'桃桃最后改名');
  }
});
test('C5 title events broadcast to other windows and only first result starts generation',async()=>{
  const sent=[],broadcasts=[];let runs=0;
  const session={convKey:'a',titleSeed:'first',owner:{isDestroyed:()=>false,send:(...x)=>sent.push(x)}};
  const ctx={console:{log(){}},remote:{online:()=>true,send:x=>sent.push(x)},remoteSlim:x=>x,publishTaskState(){},broadcast:(...x)=>broadcasts.push(x),completeSessionTitle:async()=>runs++};
  vm.runInNewContext(section('function emitSessionEvent(', 'function announceSessionTitle('),ctx);
  ctx.emitSessionEvent(session,{type:'app_title',title:'项目 · 标题',sessionId:'sid'});assert.equal(broadcasts.length,1);
  ctx.emitSessionEvent(session,{type:'result'});ctx.emitSessionEvent(session,{type:'result'});await new Promise(r=>setImmediate(r));assert.equal(runs,1);
});
test('C5 phone title update is metadata and creates neither unread flag nor transcript blocks',()=>{
  const src=fs.readFileSync(path.join(__dirname,'../remote/web/app.js'),'utf8');const start=src.indexOf('  function handleEvent(c, msg)');const end=src.indexOf('\n  // 详情可以先于',start);let renders=0;
  const ctx={renderSidebar:()=>renders++,renderHeader:()=>renders++};vm.runInNewContext(src.slice(start,end),ctx);
  const c={title:'before',unread:false,running:true};ctx.handleEvent(c,{type:'app_title',title:'项目 · 短标题'});
  assert.equal(c.title,'项目 · 短标题');assert.equal(c.unread,false);assert.equal(c.running,true);assert.equal(renders,2);
});
