'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const main=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
function extract(start,end){const first=main.indexOf(start);assert.ok(first>=0,'missing '+start);const last=main.indexOf(end,first);assert.ok(last>first);return main.slice(first,last);}
function fixture(overrides={}){
  const sends=[],events=[],killed=[],sessions=new Map([['existing',{busy:true,unmodified:true}]]);
  const wc={id:12,isDestroyed:()=>false,send:(channel,payload)=>events.push({channel,...payload})},win={webContents:wc,isDestroyed:()=>false};
  class Session{constructor(key,opts){this.convKey=key;this.opts=opts;this.sessionId=null;}async send(...args){sends.push({session:this,args});args[3]();this.sessionId='fixture-session';}async kill(){killed.push(this.convKey);}}
  const ctx={process:{env:{}},quitting:false,windows:new Set([win]),rendererEpochs:new WeakMap([[wc,0]]),sessions,ClaudeSession:Session,config:{model:'ext:third-party/chat',effort:'high',titles:{}},
    sessionOpts:opts=>({...opts,model:'ext:chatgpt-plan/test-gpt',effort:'high'}),voiceWorkspace:cwd=>cwd==='/safe'?cwd:(()=>{throw Error('denied');})(),publishTaskState(){},emitSessionEvent:(s,msg)=>events.push({s,msg}),saveConfig(){},console:{warn(){}},...overrides};
  vm.runInNewContext(extract('async function startVoicePlanSession(', '// Voice chat services'),ctx);
  const payload={executionId:'f6ac88cb-26a0-42a2-b012-52a01e90236c',convKey:'voice-f6ac88cb-26a0-42a2-b012-52a01e90236c',cwd:'/safe',prompt:'请按方案执行',title:'语音方案',permissionMode:'plan'};
  return {ctx,win,wc,payload,sends,events,killed};
}
test('voice execution creates an independent Claude session with the displayed permission and exact plan',async()=>{
  const h=fixture(),result=await h.ctx.startVoicePlanSession(h.payload,h.win);
  const {session,args}=h.sends[0];assert.equal(session.owner,h.wc);assert.equal(session.opts.cwd,'/safe');assert.equal(session.opts.permissionMode,'plan');assert.equal(session.opts.model,'ext:chatgpt-plan/test-gpt');assert.equal(session.opts.effort,'high');
  assert.equal(session.displayTitle,'语音方案');assert.equal(session.voicePlanTitle,'语音方案');assert.equal(session.titleSeed,undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(args[0])),[{type:'text',text:h.payload.prompt}]);assert.equal(args[2],h.payload.executionId);assert.equal(result.sessionId,'fixture-session');
  assert.equal(h.ctx.sessions.get('existing').unmodified,true);assert.equal(h.killed.length,0);
});
test('voice execution rejects shutdown, dev mode, duplicate keys and closed targets before starting',async()=>{
  for(const change of ['quit','dev','duplicate','closed']){
    const h=fixture();if(change==='quit')h.ctx.quitting=true;if(change==='dev')h.ctx.process.env.CD_DEV_SCRIPT='fixture';if(change==='duplicate')h.ctx.sessions.set(h.payload.convKey,{});if(change==='closed')h.win.isDestroyed=()=>true;
    await assert.rejects(h.ctx.startVoicePlanSession(h.payload,h.win));assert.equal(h.sends.length,0);
  }
});
test('voice execution rechecks workspace at queued send and cleans only its failed new process',async()=>{
  const h=fixture();let checks=0;h.ctx.voiceWorkspace=()=>{if(++checks===2)throw Error('fixture failure');return '/safe';};
  await assert.rejects(h.ctx.startVoicePlanSession(h.payload,h.win));assert.deepEqual(h.killed,[h.payload.convKey]);assert.equal(h.ctx.sessions.has(h.payload.convKey),false);assert.equal(h.ctx.sessions.get('existing').unmodified,true);
  assert.equal(h.events.at(-1).msg.type,'app_error');assert.doesNotMatch(h.events.at(-1).msg.message,/fixture/);
});
test('workspace revoked after the renderer ACK clears its prepared running state without touching existing tasks',async()=>{
  const h=fixture({voiceWorkspace:()=>{throw Error('revoked');}});
  await assert.rejects(h.ctx.startVoicePlanSession(h.payload,h.win));assert.equal(h.sends.length,0);
  assert.equal(h.events[0].convKey,h.payload.convKey);assert.equal(h.events[0].msg.type,'app_error');assert.equal(h.ctx.sessions.get('existing').unmodified,true);
});
test('navigation after ACK while Claude launch preparation is pending prevents spawn and stdin send',async()=>{
  const {createClaudeSession}=require('../src/claude-session');let prepared,finish,spawns=0;
  const entered=new Promise(resolve=>prepared=resolve);
  const Session=createClaudeSession({prepareLaunch:()=>{prepared();return new Promise(resolve=>finish=resolve);},signature:()=>'',spawn:()=>{spawns++;throw Error('must not spawn');}});
  const h=fixture({ClaudeSession:Session});const pending=h.ctx.startVoicePlanSession(h.payload,h.win);await entered;
  h.ctx.rendererEpochs.set(h.wc,1);finish({bin:'unused',args:[],env:{},cwd:'/safe'});
  await assert.rejects(pending);assert.equal(spawns,0);assert.equal(h.ctx.sessions.has(h.payload.convKey),false);assert.equal(h.ctx.sessions.get('existing').unmodified,true);
});
test('saved voice plan titles persist once a CLI session ID exists, preserving later manual names',()=>{
  let saves=0;const h=fixture({saveConfig:()=>saves++});
  vm.runInNewContext(extract('function persistVoicePlanTitle(', 'function announceSessionTitle('),h.ctx);
  const s={sessionId:'a',voicePlanTitle:'方案标题'};h.ctx.persistVoicePlanTitle(s);assert.equal(h.ctx.config.titles.a,'方案标题');assert.equal(s.voicePlanTitle,undefined);assert.equal(saves,1);
  h.ctx.config.titles.b='手动标题';h.ctx.persistVoicePlanTitle({sessionId:'b',voicePlanTitle:'自动标题'});assert.equal(h.ctx.config.titles.b,'手动标题');assert.equal(saves,1);
});
test('renaming another conversation updates only its title and keeps a newly persisted voice title',async()=>{
  let handler,saved;const ctx={config:{titles:{voice:'方案标题',old:'原名'}},CONFIG_FILE:'/unused',validConfig:()=>true,atomicWriteJson:(_file,next)=>saved=next,handle:(_channel,fn)=>handler=fn};
  vm.runInNewContext(extract("handle('sessions:set-title'", "handle('claude:send'"),ctx);
  const result=await handler({}, {sessionId:'old',title:'手动新名',titles:{old:'过时快照'}});
  assert.equal(saved.titles.voice,'方案标题');assert.equal(result.titles.old,'手动新名');
  assert.throws(()=>handler({}, {sessionId:'__proto__',title:'bad'}));
});
