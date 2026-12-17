'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),crypto=require('node:crypto');
const {createDesktopLauncher}=require('../src/voice/desktop-launch');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function fixture(t,overrides={}){
  const created=[],starts=[];let nextId=1,quitting=false,disabled=false;
  const windows=new Map();
  function window(){const wc=new EventEmitter();wc.id=nextId++;wc.dead=false;wc.isDestroyed=()=>wc.dead;wc.send=()=>{};const win={webContents:wc,isDestroyed:()=>wc.dead};windows.set(wc.id,win);return win;}
  const owner=window(),options={createWindow:()=>{const win=window();created.push(win);return win;},getWindow:value=>windows.get(Number(String(value).split(':')[1])),isWindow:win=>!!win&&!win.isDestroyed()&&windows.get(win.webContents.id)===win,
    startSession:async()=>{throw Error('new-window flow must not run');},startExistingSession:async(payload,assertOwner)=>{starts.push({payload});assertOwner?.();return {convKey:'voice-existing',sessionId:'session-a'};},
    timeoutMs:1000,isQuitting:()=>quitting,disabled:()=>disabled,...overrides};
  const api=createDesktopLauncher(options);t.after(()=>api.dispose());
  const request={owner:'desktop:'+owner.webContents.id,plan:{title:'合成方案',cwd:'/fixture/project'},executionId:crypto.randomUUID(),permissionMode:'acceptEdits',
    destination:'existing-session',sessionId:'session-a',prompt:'请按下面的方案执行。'};
  return {api,options,request,created,starts,setQuitting:value=>quitting=value,setDisabled:value=>disabled=value};
}
test('an existing conversation needs its own delivery callback, otherwise it fails closed',async t=>{
  const h=fixture(t,{startExistingSession:undefined});
  await assert.rejects(h.api.launch(h.request),error=>error.code==='VOICE_EXECUTION_UNSUPPORTED');
  assert.equal(h.created.length,0);assert.equal(h.starts.length,0);
});
test('the existing conversation receives one message and no window or renderer ack',async t=>{
  const h=fixture(t),result=await h.api.launch(h.request);
  assert.deepEqual(result,{convKey:'voice-existing',sessionId:'session-a'});
  assert.equal(h.created.length,0);assert.equal(h.starts.length,1);
  assert.equal(h.starts[0].payload.sessionId,'session-a');assert.equal(h.starts[0].payload.permissionMode,'acceptEdits');
  assert.equal(h.starts[0].payload.prompt,'请按下面的方案执行。');
});
test('a busy conversation is reported as busy and can be retried later',async t=>{
  const h=fixture(t,{startExistingSession:async()=>{throw Object.assign(new Error('private busy'),{code:'VOICE_EXECUTION_BUSY'});}});
  await assert.rejects(h.api.launch(h.request),error=>error.code==='VOICE_EXECUTION_BUSY'&&!error.message.includes('private'));
  await assert.rejects(h.api.launch({...h.request,executionId:crypto.randomUUID()}),error=>error.code==='VOICE_EXECUTION_BUSY');
});
test('a failed delivery is unknown, never retried, and keeps one promise per execution id',async t=>{
  let calls=0,release;
  const h=fixture(t,{startExistingSession:()=>{calls++;return new Promise((resolve,reject)=>{release=reject;});}});
  const pending=h.api.launch(h.request);await tick();
  assert.equal(h.api.launch(h.request),pending);
  release(Object.assign(new Error('private failure'),{code:'VOICE_EXECUTION_FAILED'}));
  await assert.rejects(pending,error=>error.code==='VOICE_EXECUTION_UNKNOWN'&&!error.message.includes('private'));
  assert.equal(calls,1);assert.equal(h.api.launch(h.request),pending);
});
test('a hung delivery becomes unknown after the timeout instead of waiting forever',async t=>{
  const h=fixture(t,{timeoutMs:20,startExistingSession:()=>new Promise(()=>{})});
  await assert.rejects(h.api.launch(h.request),error=>error.code==='VOICE_EXECUTION_UNKNOWN');
});
test('quitting, disabled dev mode and a missing session id reject before delivery',async t=>{
  const h=fixture(t);h.setQuitting(true);await assert.rejects(h.api.launch(h.request),error=>error.code==='VOICE_EXECUTION_QUITTING');h.setQuitting(false);
  h.setDisabled(true);await assert.rejects(h.api.launch(h.request),error=>error.code==='VOICE_EXECUTION_DISABLED');h.setDisabled(false);
  for(const sessionId of [undefined,'../escape','','session a']){
    await assert.rejects(h.api.launch({...h.request,executionId:crypto.randomUUID(),sessionId}),error=>error.code==='VOICE_EXECUTION_UNSUPPORTED');
  }
  assert.equal(h.starts.length,0);
});
test('desktop existing-session launches guard the source window at enqueue and at write time',async t=>{
  const guards=[];
  const h=fixture(t,{assertSourceOwner:(owner,meta)=>{guards.push([owner,meta.permissionMode]);return 1;}});
  await h.api.launch(h.request);
  assert.equal(h.starts.length,1);
  assert.deepEqual(guards,[['desktop:1','acceptEdits'],['desktop:1','acceptEdits'],['desktop:1','acceptEdits']]); // 入队、续跑、写入各一次
  // 来源窗口失效：启动被拒绝，目标会话不会收到消息
  const h2=fixture(t,{assertSourceOwner:()=>{throw Error('private closed');}});
  await assert.rejects(h2.api.launch(h2.request),error=>error.code==='VOICE_EXECUTION_CLOSED'&&!error.message.includes('private'));
  assert.equal(h2.starts.length,0);
  // 断言也会作为 assertCurrent 传给 startExistingSession（写入期间复核）
  let seenAssert;
  const h3=fixture(t,{startExistingSession:async(payload,assertCurrent)=>{seenAssert=assertCurrent;assertCurrent?.();return {convKey:'c',sessionId:'s'};}});
  await h3.api.launch(h3.request);
  assert.equal(typeof seenAssert,'function');
  seenAssert(); // 写入时再次调用仍通过
});

test('source renderer reload during delivery invalidates the queued handoff',async t=>{
  let epoch=1;
  const h=fixture(t,{assertSourceOwner:()=>epoch,startExistingSession:async(_payload,guard)=>{epoch++;guard();throw Error('must not write');}});
  await assert.rejects(h.api.launch(h.request),error=>error.code==='VOICE_EXECUTION_UNKNOWN');
});
