'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const filename=path.resolve(__dirname,'../src/voice/desktop-launch.js'),tick=()=>new Promise(resolve=>setImmediate(resolve));
function create(options){assert.ok(fs.existsSync(filename),'desktop launcher must be implemented');return require(filename).createDesktopLauncher(options);}
function fixture(t,overrides={}){
  let nextId=1;const windows=new Map(),created=[],started=[];
  function window(){const wc=new EventEmitter();wc.id=nextId++;wc.dead=false;wc.isDestroyed=()=>wc.dead;wc.messages=[];wc.send=(channel,payload)=>{wc.messages.push({channel,payload});};const win={webContents:wc,isDestroyed:()=>wc.dead};windows.set(wc.id,win);return win;}
  const owner=window(),options={createWindow:()=>{const win=window();created.push(win);return win;},getWindow:value=>windows.get(typeof value==='string'?Number(value.split(':')[1]):value?.id),isWindow:win=>!!win&&!win.isDestroyed()&&windows.get(win.webContents.id)===win,startSession:async(payload,win)=>{started.push({payload,win});return {sessionId:'session-test'};},timeoutMs:1000,...overrides};
  const api=create(options);t.after(()=>api.dispose());const request={owner:'desktop:'+owner.webContents.id,plan:{title:'合成方案',cwd:'/fixture/project'},executionId:crypto.randomUUID(),permissionMode:'default',prompt:'请按下面的方案执行。\n\n合成方案'};
  return {api,options,request,owner,window,windows,created,started};
}
function acknowledge(h,win){const message=win.webContents.messages.at(-1);assert.equal(message.channel,'voice-chat:execution');return h.api.ack(win.webContents,{executionId:message.payload.executionId,convKey:message.payload.convKey});}
test('verified phone owners launch only a new window and keep authentication guards out of renderer payloads',async t=>{
  const h=fixture(t);let current=true,guards=0;const api=create({...h.options,validatePhoneOwner:owner=>{guards++;if(!current||owner!=='phone:valid')throw Error('revoked');},startSession:async(payload,win,assertCurrent)=>{assert.equal(typeof assertCurrent,'function');assertCurrent();h.started.push({payload,win});return {};}});t.after(()=>api.dispose());
  const pending=api.launch({...h.request,owner:'phone:valid'});await tick();const win=h.created[0];assert.ok(win);assert.equal(api.ready(win.webContents),true);const payload=win.webContents.messages.at(-1).payload;assert.equal(payload.owner,undefined);assert.equal(payload.assertCurrent,undefined);
  assert.equal(api.ack(win.webContents,{executionId:payload.executionId,convKey:payload.convKey}),true);assert.equal((await pending).convKey,payload.convKey);assert.ok(guards>=3);
  await assert.rejects(api.launch({...h.request,executionId:crypto.randomUUID(),owner:'phone:valid',destination:'current-window'}));current=false;
  await assert.rejects(api.launch({...h.request,executionId:crypto.randomUUID(),owner:'phone:valid'}));assert.equal(h.started.length,1);
});
test('phone revocation during create or queued ACK prevents launch',async t=>{
  for(const phase of ['create','ack']){const h=fixture(t);let current=true,finish;const api=create({...h.options,validatePhoneOwner:()=>{if(!current)throw Error('revoked');},...(phase==='create'?{createWindow:()=>new Promise(r=>finish=r)}:{})});t.after(()=>api.dispose());
    const pending=api.launch({...h.request,owner:'phone:valid'});const rejection=assert.rejects(pending);if(phase==='create'){const win=h.window();current=false;finish(win);}else{await tick();const win=h.created[0];api.ready(win.webContents);const payload=win.webContents.messages.at(-1).payload;api.ack(win.webContents,{executionId:payload.executionId,convKey:payload.convKey});current=false;}
    await rejection;assert.equal(h.started.length,0);
  }
});
test('phone disconnect after actual start does not cancel or retry the launched Claude task',async t=>{
  const h=fixture(t);let current=true,finish,started=0;const api=create({...h.options,validatePhoneOwner:()=>{if(!current)throw Error('revoked');},startSession:async(_payload,_win,guard)=>{guard();started++;return new Promise(r=>finish=r);}});t.after(()=>api.dispose());
  const pending=api.launch({...h.request,owner:'phone:valid'});await tick();const win=h.created[0];api.ready(win.webContents);const payload=win.webContents.messages.at(-1).payload;api.ack(win.webContents,{executionId:payload.executionId,convKey:payload.convKey});await tick();assert.equal(started,1);
  current=false;finish({sessionId:'already-started'});assert.equal((await pending).sessionId,'already-started');assert.equal(started,1);
});
test('phone permission changes while waiting for a new window reject before the execution prompt is delivered',async t=>{
  const h=fixture(t);let mode='acceptEdits',finish;const api=create({...h.options,createWindow:()=>new Promise(r=>finish=r),validatePhoneOwner:(_owner,input)=>{if(input.permissionMode!==mode)throw Error('permission changed');}});t.after(()=>api.dispose());
  const pending=api.launch({...h.request,owner:'phone:valid',permissionMode:mode}),rejects=assert.rejects(pending);mode='default';const win=h.window();api.ready(win.webContents);finish(win);await rejects;assert.equal(win.webContents.messages.length,0);assert.equal(h.started.length,0);
});
test('new-window handoff waits for authenticated readiness and ACK before starting Claude',async t=>{
  const h=fixture(t),pending=h.api.launch(h.request);await tick();const win=h.created[0];assert.equal(win.webContents.messages.length,0);assert.equal(h.started.length,0);
  assert.equal(h.api.ready(win.webContents),true);assert.equal(win.webContents.messages.length,1);const payload=win.webContents.messages[0].payload;assert.deepEqual(Object.keys(payload).sort(),['executionId','convKey','title','cwd','prompt','permissionMode'].sort());assert.match(payload.convKey,/^voice-[a-f0-9-]{36}$/);assert.equal(payload.prompt,h.request.prompt);assert.equal(h.started.length,0);
  assert.equal(acknowledge(h,win),true);const out=await pending;assert.deepEqual(out,{convKey:payload.convKey,sessionId:'session-test'});assert.equal(h.started[0].win,win);assert.deepEqual(h.started[0].payload,payload);
});
test('current-window handoff belongs to the requesting owner and preserves all permission modes',async t=>{
  const h=fixture(t);h.api.ready(h.owner.webContents);
  for(const permissionMode of ['default','acceptEdits','plan','bypassPermissions','dontAsk','auto']){const pending=h.api.launch({...h.request,executionId:crypto.randomUUID(),destination:'current-window',permissionMode});await tick();assert.equal(acknowledge(h,h.owner),true);await pending;assert.equal(h.started.at(-1).payload.permissionMode,permissionMode);}
  assert.equal(h.created.length,0);
});
test('renderer readiness before createWindow returns is retained without losing execution',async t=>{
  const h=fixture(t),api=create({...h.options,createWindow:()=>{const win=h.window();h.created.push(win);assert.equal(api.ready(win.webContents),true);return win;}});t.after(()=>api.dispose());
  const pending=api.launch(h.request);await tick();const win=h.created[0],payload=win.webContents.messages[0].payload;assert.equal(api.ack(win.webContents,{executionId:payload.executionId,convKey:payload.convKey}),true);await pending;assert.equal(h.started.length,1);
});
test('readiness while asynchronous window creation is pending also reaches the correct window',async t=>{
  const h=fixture(t);let finish;const win=h.window(),api=create({...h.options,createWindow:()=>new Promise(resolve=>finish=resolve)});t.after(()=>api.dispose());const pending=api.launch(h.request);
  assert.equal(api.ready(win.webContents),true);finish(win);await tick();const payload=win.webContents.messages[0].payload;assert.equal(api.ack(win.webContents,{executionId:payload.executionId,convKey:payload.convKey}),true);await pending;
});
test('forged, cross-window, premature, extra-field and duplicate ACKs cannot start a session',async t=>{
  const h=fixture(t),pending=h.api.launch(h.request);await tick();const win=h.created[0],other=h.window();h.api.ready(other.webContents);
  assert.equal(h.api.ack(win.webContents,{executionId:h.request.executionId,convKey:'voice-unknown'}),false);assert.equal(h.api.ready({id:win.webContents.id}),false);h.api.ready(win.webContents);const payload=win.webContents.messages[0].payload,ack={executionId:payload.executionId,convKey:payload.convKey};
  for(const [wc,value] of [[other.webContents,ack],[{id:win.webContents.id},ack],[win.webContents,{...ack,prompt:'evil'}],[win.webContents,{...ack,convKey:'voice-other'}],[win.webContents,null]])assert.equal(h.api.ack(wc,value),false);
  assert.equal(h.started.length,0);assert.equal(h.api.ack(win.webContents,ack),true);assert.equal(h.api.ack(win.webContents,ack),false);await pending;assert.equal(h.started.length,1);
});
test('synchronous ACK during send is handled once without reentrant duplicate starts',async t=>{
  const h=fixture(t);h.owner.webContents.send=(channel,payload)=>{h.owner.webContents.messages.push({channel,payload});h.api.ack(h.owner.webContents,{executionId:payload.executionId,convKey:payload.convKey});};h.api.ready(h.owner.webContents);
  await h.api.launch({...h.request,destination:'current-window'});assert.equal(h.started.length,1);
});
test('duplicate execution IDs share the original promise and do not create or start twice',async t=>{
  const h=fixture(t),one=h.api.launch(h.request),two=h.api.launch({...h.request,permissionMode:'bypassPermissions'});assert.equal(one,two);await tick();h.api.ready(h.created[0].webContents);acknowledge(h,h.created[0]);const out=await one;assert.equal(h.api.launch(h.request),one);assert.deepEqual(await two,out);assert.equal(h.started.length,1);assert.equal(h.created.length,1);assert.equal(h.started[0].payload.permissionMode,'default');
});
test('disabled and quitting modes reject before creating a window or sending anything',async t=>{
  for(const property of ['disabled','isQuitting']){const h=fixture(t,{[property]:()=>true});await assert.rejects(h.api.launch(h.request));assert.equal(h.api.ready(h.owner.webContents),false);assert.equal(h.created.length,0);assert.equal(h.owner.webContents.messages.length,0);assert.equal(h.started.length,0);}
});
test('timeouts before ACK never start and permanently retain the failed execution identity',async t=>{
  const h=fixture(t,{timeoutMs:10}),pending=h.api.launch(h.request);await assert.rejects(pending,e=>e.code==='VOICE_EXECUTION_TIMEOUT');assert.equal(h.api.launch(h.request),pending);assert.equal(h.api.ready(h.created[0].webContents),true);assert.equal(h.created[0].webContents.messages.length,0);assert.equal(h.started.length,0);
});
test('closing or crashing a target window removes readiness and prevents late ACKs',async t=>{
  for(const event of ['close','render-process-gone','destroyed']){const h=fixture(t),pending=h.api.launch(h.request);await tick();const win=h.created[0];h.api.ready(win.webContents);const payload=win.webContents.messages[0].payload;
    if(event==='close'){win.webContents.dead=true;h.api.closeWindow(win.webContents.id);}else win.webContents.emit(event);
    await assert.rejects(pending);assert.equal(h.api.ack(win.webContents,{executionId:payload.executionId,convKey:payload.convKey}),false);assert.equal(h.started.length,0);assert.equal(win.webContents.listenerCount('destroyed'),0);assert.equal(win.webContents.listenerCount('render-process-gone'),0);
  }
});
test('timeouts or close while startSession is pending return unknown and never restart it',async t=>{
  for(const reason of ['timeout','close']){let finish,calls=0;const h=fixture(t,{timeoutMs:30,startSession:()=>{calls++;return new Promise(resolve=>finish=resolve);}}),pending=h.api.launch(h.request);await tick();const win=h.created[0];h.api.ready(win.webContents);acknowledge(h,win);await tick();assert.equal(calls,1);if(reason==='close')h.api.closeWindow(win.webContents.id);
    await assert.rejects(pending,e=>e.code==='VOICE_EXECUTION_UNKNOWN');finish({sessionId:'late-session'});await tick();assert.equal(h.api.launch(h.request),pending);assert.equal(calls,1);
  }
});
test('renderer send errors and private CLI failures are fixed errors and never retry',async t=>{
  for(const phase of ['send','start']){const h=fixture(t,phase==='start'?{startSession:()=>{throw Error('private token');}}:{});if(phase==='send')h.owner.webContents.send=()=>{throw Error('private renderer path');};h.api.ready(h.owner.webContents);
    const pending=h.api.launch({...h.request,destination:'current-window'});if(phase==='start'){await tick();acknowledge(h,h.owner);}await assert.rejects(pending,e=>!e.message.includes('private'));assert.equal(h.api.launch(h.request),pending);
  }
});
test('dispose cancels pending work, removes listeners and rejects future launches',async t=>{
  const h=fixture(t),pending=h.api.launch(h.request);await tick();const win=h.created[0];h.api.ready(win.webContents);h.api.dispose();await assert.rejects(pending);assert.equal(h.api.ready(win.webContents),false);assert.equal(win.webContents.listenerCount('destroyed'),0);await assert.rejects(h.api.launch({...h.request,executionId:crypto.randomUUID()}));assert.equal(h.started.length,0);
});
test('invalid payloads and missing owner windows are rejected before side effects',async t=>{
  const h=fixture(t);for(const edit of [{executionId:'bad'},{permissionMode:''},{destination:'unknown'},{prompt:'x'.repeat(140*1024)},{plan:{title:'bad\ntext',cwd:'/fixture'}},{owner:'desktop:999'}])await assert.rejects(h.api.launch({...h.request,...edit}));assert.equal(h.created.length,0);assert.equal(h.started.length,0);
});
test('the execution identity cache is bounded and never evicts a failed ID to rerun it',async t=>{
  const h=fixture(t,{createWindow:()=>{throw Error('private');}});for(let n=0;n<500;n++)await assert.rejects(h.api.launch({...h.request,executionId:crypto.randomUUID()}));await assert.rejects(h.api.launch(h.request),e=>e.code==='VOICE_EXECUTION_LIMIT');
});
test('disabling during window creation or after ACK prevents every later side effect',async t=>{
  for(const phase of ['create','ack']){let disabled=false,finish;const h=fixture(t,{disabled:()=>disabled});const win=phase==='create'?h.window():h.owner;
    const api=create({...h.options,...(phase==='create'?{createWindow:()=>new Promise(resolve=>finish=resolve)}:{})});t.after(()=>api.dispose());api.ready(win.webContents);
    const pending=api.launch({...h.request,destination:phase==='create'?'new-window':'current-window'});
    if(phase==='create'){disabled=true;finish(win);}else{await tick();const payload=win.webContents.messages[0].payload;assert.equal(api.ack(win.webContents,{executionId:payload.executionId,convKey:payload.convKey}),true);disabled=true;}
    await assert.rejects(pending,e=>e.code==='VOICE_EXECUTION_DISABLED');assert.equal(h.started.length,0);assert.equal(win.webContents.messages.length,phase==='create'?0:1);
  }
});
test('main-frame reload invalidates old readiness and execution ACKs without blocking a later fresh request',async t=>{
  const h=fixture(t);h.api.ready(h.owner.webContents);const pending=h.api.launch({...h.request,destination:'current-window'});await tick();const old=h.owner.webContents.messages[0].payload;
  h.owner.webContents.emit('did-start-navigation',{},'file:///fixture/index.html',false,true);await assert.rejects(pending);assert.equal(h.api.ack(h.owner.webContents,{executionId:old.executionId,convKey:old.convKey}),false);
  const next=h.api.launch({...h.request,executionId:crypto.randomUUID(),destination:'current-window'});await tick();assert.equal(h.owner.webContents.messages.length,1);h.api.ready(h.owner.webContents);acknowledge(h,h.owner);await next;assert.equal(h.started.length,1);
});
test('a send that raises after a synchronous ACK cannot start the queued session',async t=>{
  const h=fixture(t);h.owner.webContents.send=(_channel,payload)=>{assert.equal(h.api.ack(h.owner.webContents,{executionId:payload.executionId,convKey:payload.convKey}),true);throw Error('private send failure');};h.api.ready(h.owner.webContents);
  await assert.rejects(h.api.launch({...h.request,destination:'current-window'}));await tick();assert.equal(h.started.length,0);
});
test('readiness tracking is bounded and disposal releases every window listener',t=>{
  const h=fixture(t),tracked=[];for(let n=0;n<500;n++){const win=h.window();tracked.push(win);assert.equal(h.api.ready(win.webContents),true);}const extra=h.window();assert.equal(h.api.ready(extra.webContents),false);assert.equal(extra.webContents.listenerCount('destroyed'),0);h.api.dispose();for(const win of tracked)assert.equal(win.webContents.listenerCount('destroyed'),0);
});
