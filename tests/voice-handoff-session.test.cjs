'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const filename=path.resolve(__dirname,'../src/voice/handoff.js');
const {renderPlan}=require('../src/voice/plans');
const create=options=>require(filename).createPlanHandoff(options);
function fixture(t,extra={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'voice-handoff-session-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const cwd=path.join(root,'project'),directory=path.join(root,'ledger');fs.mkdirSync(cwd);
  const plan={id:crypto.randomUUID(),revision:1,createdAt:100,updatedAt:100,cwd,title:'临时方案',sections:{goal:'写 hello',background:'合成项目',steps:'1. 写入 test.txt',files:'test.txt',constraints:'不改其他文件',acceptance:'hello'}};
  const calls=[],owner='desktop:7';
  const options={directory,loadPlan:({planId})=>{assert.equal(planId,plan.id);return plan;},authorizeWorkspace:value=>{assert.equal(value,cwd);return cwd;},
    launch:async value=>{calls.push(value);return {convKey:'voice-existing',sessionId:'session-a'};},now:()=>1000,...extra};
  const api=create(options),request={owner,planId:plan.id,revision:1,permissionMode:'acceptEdits'};
  return {root,cwd,directory,plan,owner,options,api,request,calls,file:()=>path.join(directory,plan.id+'.json')};
}
test('handing to an existing conversation records its session id and launches through it',async t=>{
  const h=fixture(t,{resolveDestination:({sessionId})=>({sessionId,busy:false,permissionMode:'acceptEdits'})});
  const receipt=await h.api.execute({...h.request,destination:'existing-session',sessionId:'session-a'});
  assert.equal(receipt.status,'started');assert.equal(receipt.destination,'existing-session');assert.equal(receipt.destinationSessionId,'session-a');
  assert.equal(h.calls[0].destination,'existing-session');assert.equal(h.calls[0].sessionId,'session-a');
  assert.equal(h.calls[0].prompt,'请按下面的方案执行。\n\n'+renderPlan(h.plan));
  const stored=JSON.parse(fs.readFileSync(h.file(),'utf8'));
  assert.equal(stored.destinationSessionId,'session-a');assert.doesNotMatch(JSON.stringify(stored),/写 hello|sections/);
});
test('a replay can never switch an existing handoff to another conversation',async t=>{
  const h=fixture(t,{resolveDestination:({sessionId})=>({sessionId,busy:false,permissionMode:'acceptEdits'})});
  const first=await h.api.execute({...h.request,destination:'existing-session',sessionId:'session-a'});
  const replay=await h.api.execute({...h.request,destination:'existing-session',sessionId:'session-b'});
  assert.deepEqual(replay,first);assert.equal(replay.destinationSessionId,'session-a');assert.equal(h.calls.length,1);
  const restarted=await create(h.options).execute({...h.request,destination:'new-window'});
  assert.deepEqual(restarted,first);assert.equal(h.calls.length,1);
});
test('without a resolver or a valid session id the existing path fails closed and writes nothing',async t=>{
  const noResolver=fixture(t);
  for(const input of [{destination:'existing-session',sessionId:'session-a'},{destination:'existing-session'},{destination:'existing-session',sessionId:'../escape'}]){
    await assert.rejects(noResolver.api.execute({...noResolver.request,...input}),error=>error.code==='VOICE_DESTINATION_UNAVAILABLE');
  }
  assert.equal(noResolver.calls.length,0);assert.equal(fs.existsSync(noResolver.directory)&&fs.readdirSync(noResolver.directory).length,0);
});
test('a busy or vanished target is refused before the ledger claims the plan',async t=>{
  for(const [resolver,code] of [[()=>({sessionId:'session-a',busy:true}),'VOICE_DESTINATION_BUSY'],[()=>({sessionId:'other'}),'VOICE_DESTINATION_UNAVAILABLE'],
    [()=>{throw Error('private target');},'VOICE_DESTINATION_UNAVAILABLE'],[()=>null,'VOICE_DESTINATION_UNAVAILABLE']]){
    const h=fixture(t,{resolveDestination:resolver});
    await assert.rejects(h.api.execute({...h.request,destination:'existing-session',sessionId:'session-a'}),error=>error.code===code&&!error.message.includes('private'));
    assert.equal(h.calls.length,0);assert.equal(fs.readdirSync(h.directory).length,0);
  }
});
test('a tampered ledger cannot add or drop the destination session',async t=>{
  const h=fixture(t,{resolveDestination:({sessionId})=>({sessionId,busy:false,permissionMode:'acceptEdits'})});
  const receipt=await h.api.execute({...h.request,destination:'existing-session',sessionId:'session-a'});
  const record={...receipt};delete record.destinationSessionId;
  fs.writeFileSync(h.file(),JSON.stringify(record),{mode:0o600});
  assert.throws(()=>h.api.getStatus({owner:h.owner,planId:h.plan.id}),error=>error.code==='VOICE_HANDOFF_STORAGE');

  const withExtra={...receipt,destination:'new-window'};
  fs.writeFileSync(h.file(),JSON.stringify(withExtra),{mode:0o600});
  assert.throws(()=>h.api.getStatus({owner:h.owner,planId:h.plan.id}),error=>error.code==='VOICE_HANDOFF_STORAGE');
});
test('concurrent executes for one plan start exactly one launch and never self-wait',async t=>{
  // Regression for the review finding: a guard.then that returned
  // inFlight.get(planId) after inFlight.set(planId,pending) awaited itself
  // forever. Both callers must now share one pending and one launch.
  for(const destination of ['new-window','existing-session']){
    const h=fixture(t,{resolveDestination:({sessionId})=>({sessionId,busy:false}),
      launch:async value=>{await new Promise(resolve=>setTimeout(resolve,25));h.calls.push(value);return {convKey:'voice-existing',sessionId:'session-a'};}});
    const request={...h.request,destination,...(destination==='existing-session'?{sessionId:'session-a'}:{})};
    const [a,b]=await Promise.all([h.api.execute(request),h.api.execute(request)]);
    assert.deepEqual(a,b);assert.equal(a.status,'started');assert.equal(h.calls.length,1);
    assert.equal(JSON.parse(fs.readFileSync(h.file(),'utf8')).status,'started');
  }
});
test('a real session registry resolver closes the existing-session loop',async t=>{
  const h=fixture(t);
  // Stand-in for the main-process registry: real existence/cwd/busy checks,
  // async, and mutated between calls — not a resolver that rubber-stamps.
  const sessions=new Map([['session-a',{cwd:h.cwd,busy:false,permissionMode:'acceptEdits'}],['session-b',{cwd:h.cwd,busy:true}]]);
  const api=create({...h.options,resolveDestination:async({sessionId,cwd})=>{
    const session=sessions.get(sessionId);
    if(!session)throw Object.assign(Error('no such session'),{code:'VOICE_DESTINATION_UNAVAILABLE'});
    if(session.busy)throw Object.assign(Error('busy'),{code:'VOICE_DESTINATION_BUSY'});
    if(session.cwd!==cwd)throw Object.assign(Error('workspace moved'),{code:'VOICE_DESTINATION_UNAVAILABLE'});
    return {sessionId,cwd:session.cwd,permissionMode:session.permissionMode,busy:session.busy};
  }});
  const request={...h.request,destination:'existing-session',sessionId:'session-b'};
  await assert.rejects(api.execute(request),error=>error.code==='VOICE_DESTINATION_BUSY');
  assert.equal(h.calls.length,0);assert.equal(fs.readdirSync(h.directory).length,0);
  sessions.set('session-b',{...sessions.get('session-b'),busy:false});
  const receipt=await api.execute(request);
  assert.equal(receipt.status,'started');assert.equal(receipt.destinationSessionId,'session-b');
  assert.equal(h.calls[0].sessionId,'session-b');
  sessions.delete('session-b');
  const replay=await api.execute({...request,sessionId:'session-a'});
  assert.deepEqual(replay,receipt);assert.equal(h.calls.length,1);
});
test('new-window handoffs still refuse to carry a destination session',async t=>{
  const h=fixture(t);
  const receipt=await h.api.execute(h.request);
  const tampered={...receipt,destinationSessionId:'session-a'};
  fs.writeFileSync(h.file(),JSON.stringify(tampered),{mode:0o600});
  assert.throws(()=>h.api.getStatus({owner:h.owner,planId:h.plan.id}),error=>error.code==='VOICE_HANDOFF_STORAGE');
});
