'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),vm=require('node:vm'),{createRequire}=require('node:module');
const {renderPlan}=require('../src/voice/plans');
const filename=path.resolve(__dirname,'../src/voice/handoff.js');
function create(options){assert.ok(fs.existsSync(filename),'plan handoff must be implemented');return require(filename).createPlanHandoff(options);}
function withFS(overrides,options){const module={exports:{}},localRequire=createRequire(filename);vm.runInNewContext(fs.readFileSync(filename,'utf8'),{module,exports:module.exports,require:id=>id==='node:fs'?{...fs,...overrides}:localRequire(id),Buffer,Promise,Object,Map,Set});return module.exports.createPlanHandoff(options);}
function fixture(t,extra={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'voice-handoff-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const cwd=path.join(root,'project'),directory=path.join(root,'ledger');fs.mkdirSync(cwd);
  const plan={id:crypto.randomUUID(),revision:1,createdAt:100,updatedAt:100,cwd,title:'临时方案',sections:{goal:'写 hello',background:'合成项目',steps:'1. 写入 test.txt',files:'test.txt',constraints:'不改其他文件',acceptance:'hello'}};
  const calls=[],owner={id:7};const options={directory,loadPlan:({owner:who,planId})=>{assert.equal(who,owner);assert.equal(planId,plan.id);return plan;},authorizeWorkspace:(value,who)=>{assert.equal(value,cwd);assert.equal(who,owner);return cwd;},launch:async value=>{calls.push(value);return {convKey:'new-test',sessionId:crypto.randomUUID(),apiKey:'synthetic-secret',error:'private'};},now:()=>1000,...extra};
  const api=create(options),request={owner,planId:plan.id,revision:1,permissionMode:'default'};
  return {root,cwd,directory,plan,owner,options,api,request,calls,file:()=>path.join(directory,plan.id+'.json')};
}
test('handoff launches only the saved complete plan and writes a private launching receipt first',async t=>{
  const h=fixture(t);let launched;
  const api=create({...h.options,launch:async value=>{launched=value;const record=JSON.parse(fs.readFileSync(h.file(),'utf8'));assert.equal(record.status,'launching');assert.equal(fs.statSync(h.file()).mode&0o777,0o600);assert.equal(fs.statSync(h.directory).mode&0o777,0o700);assert.deepEqual(fs.readdirSync(h.directory),[h.plan.id+'.json']);return {convKey:'new-test',sessionId:crypto.randomUUID(),secret:'must-not-persist'};}});
  const receipt=await api.execute({...h.request,text:'evil renderer text',cwd:'/evil'});
  assert.equal(launched.owner,h.owner);assert.deepEqual(launched.plan,h.plan);assert.equal(launched.prompt,'请按下面的方案执行。\n\n'+renderPlan(h.plan));assert.equal(launched.destination,'new-window');assert.equal(receipt.status,'started');assert.equal(receipt.convKey,'new-test');assert.equal(receipt.executionId,launched.executionId);
  assert.doesNotMatch(fs.readFileSync(h.file(),'utf8'),/must-not-persist|evil|写 hello|sections|owner/);assert.deepEqual(api.getStatus({owner:h.owner,planId:h.plan.id}),receipt);
});
test('simultaneous clicks share one promise and later revisions cannot execute the same plan twice',async t=>{
  let finish;const gate=new Promise(resolve=>finish=resolve),h=fixture(t,{launch:async()=>gate});
  const a=h.api.execute(h.request),b=h.api.execute(h.request);assert.equal(a,b);await new Promise(resolve=>setImmediate(resolve));assert.equal(h.api.getStatus(h.request).status,'launching');
  finish({convKey:'new-once'});const receipt=await a;assert.deepEqual(await b,receipt);h.plan.revision=2;assert.deepEqual(await h.api.execute({...h.request,revision:2}),receipt);assert.equal(receipt.revision,1);
});
test('restarted handoffs reuse started receipts and never repeat launching or unknown records',async t=>{
  const h=fixture(t),first=await h.api.execute(h.request);assert.deepEqual(await create(h.options).execute(h.request),first);assert.equal(h.calls.length,1);
  for(const status of ['launching','unknown']){const record={...first,status};delete record.convKey;delete record.sessionId;fs.writeFileSync(h.file(),JSON.stringify(record),{mode:0o600});const api=create(h.options);const out=await api.execute(h.request);assert.equal(out.status,'unknown');assert.match(out.notice,/确认/);assert.equal(h.calls.length,1);}
});
test('stale revisions, unauthorized owners or workspaces do not launch or create a receipt',async t=>{
  const h=fixture(t);await assert.rejects(h.api.execute({...h.request,revision:2}),e=>e.code==='VOICE_PLAN_CHANGED');
  await assert.rejects(create({...h.options,authorizeWorkspace:()=>false}).execute(h.request),e=>e.code==='VOICE_WORKSPACE_DENIED');
  await assert.rejects(create({...h.options,loadPlan:()=>{throw Error('private owner token');}}).execute(h.request),e=>e.code==='VOICE_PLAN_UNAVAILABLE'&&!e.message.includes('private'));
  await assert.rejects(create({...h.options,authorizeWorkspace:async()=>true}).execute(h.request));assert.deepEqual(fs.readdirSync(h.directory),[]);assert.equal(h.calls.length,0);
});
test('all displayed permission modes and both destinations pass through without mode changes',async t=>{
  for(const permissionMode of ['default','acceptEdits','plan','bypassPermissions','dontAsk','auto']){const h=fixture(t);await h.api.execute({...h.request,permissionMode,destination:'current-window'});assert.equal(h.calls[0].permissionMode,permissionMode);assert.equal(h.calls[0].destination,'current-window');}
  const h=fixture(t);for(const options of [{permissionMode:''},{permissionMode:'admin'},{destination:'other'},{revision:0},{planId:'../private'}])await assert.rejects(h.api.execute({...h.request,...options}));assert.equal(h.calls.length,0);
});
test('launch failure is permanently unknown and never saves private launch errors',async t=>{
  let calls=0;const h=fixture(t,{launch:async()=>{calls++;throw Error('private key=synthetic-secret');}}),out=await h.api.execute(h.request);
  assert.equal(out.status,'unknown');assert.match(out.notice,/确认/);assert.doesNotMatch(JSON.stringify(out)+fs.readFileSync(h.file(),'utf8'),/private|synthetic-secret/);assert.deepEqual(await create(h.options).execute(h.request),out);assert.equal(calls,1);
});
test('malformed or oversized saved plans cannot reach the launcher',async t=>{
  const h=fixture(t);for(const edit of [{id:crypto.randomUUID()},{revision:2},{cwd:'relative'},{title:'x'.repeat(401)},{sections:{goal:'missing'}},{sections:{...h.plan.sections,steps:'x'.repeat(128*1024)}}])await assert.rejects(create({...h.options,loadPlan:()=>({...h.plan,...edit})}).execute(h.request));assert.equal(h.calls.length,0);
});
test('corrupt, oversized, symlinked and hardlinked ledgers never cause a launch',async t=>{
  for(const kind of ['corrupt','oversize','symlink','hardlink','schema']){const h=fixture(t),outside=path.join(h.root,'outside');fs.writeFileSync(outside,'private content',{mode:0o600});
    if(kind==='corrupt')fs.writeFileSync(h.file(),'{',{mode:0o600});if(kind==='oversize')fs.writeFileSync(h.file(),'x'.repeat(8193),{mode:0o600});if(kind==='symlink')fs.symlinkSync(outside,h.file());if(kind==='hardlink')fs.linkSync(outside,h.file());if(kind==='schema')fs.writeFileSync(h.file(),JSON.stringify({status:'started',planId:h.plan.id,secret:'bad'}),{mode:0o600});
    await assert.rejects(h.api.execute(h.request),e=>e.code==='VOICE_HANDOFF_STORAGE');assert.equal(h.calls.length,0);assert.equal(fs.readFileSync(outside,'utf8'),'private content');
  }
});
test('500 receipts are retained and new plans are refused without deleting history',async t=>{
  const h=fixture(t);for(let n=0;n<500;n++)fs.writeFileSync(path.join(h.directory,crypto.randomUUID()+'.json'),'{}',{mode:0o600});await assert.rejects(h.api.execute(h.request),e=>e.code==='VOICE_HANDOFF_LIMIT');assert.equal(fs.readdirSync(h.directory).length,500);assert.equal(h.calls.length,0);
});
test('two module instances cannot publish or launch the same plan twice',async t=>{
  const h=fixture(t),other=create(h.options);const [a,b]=await Promise.all([h.api.execute(h.request),other.execute(h.request)]);assert.equal(h.calls.length,1);assert.equal(a.executionId,b.executionId);assert.ok(['unknown','started'].includes(b.status));
});
test('a directory replaced before execute is rejected without writing to the foreign directory',async t=>{
  const h=fixture(t),foreign=path.join(h.root,'foreign');fs.mkdirSync(foreign);fs.renameSync(h.directory,h.directory+'-original');fs.symlinkSync(foreign,h.directory);await assert.rejects(h.api.execute(h.request),e=>e.code==='VOICE_HANDOFF_STORAGE');assert.equal(h.calls.length,0);assert.deepEqual(fs.readdirSync(foreign),[]);
});
for(const changed of ['directory','file'])test('a '+changed+' replaced during launch stays untouched and cannot be relaunched',async t=>{
  const h=fixture(t);let launches=0,foreign;
  const api=create({...h.options,launch:async()=>{launches++;if(changed==='directory'){foreign=path.join(h.root,'foreign');fs.mkdirSync(foreign);fs.renameSync(h.directory,h.directory+'-original');fs.symlinkSync(foreign,h.directory);foreign=path.join(foreign,h.plan.id+'.json');}else{fs.renameSync(h.file(),h.file()+'.original');foreign=h.file();}fs.writeFileSync(foreign,'untouched');return {convKey:'new-launched'};}});
  const out=await api.execute(h.request);assert.equal(out.status,'unknown');assert.equal(fs.readFileSync(foreign,'utf8'),'untouched');await api.execute(h.request).catch(()=>{});assert.equal(launches,1);assert.equal(fs.readFileSync(foreign,'utf8'),'untouched');
});
test('a replaced receipt before the launch microtask blocks the actual launcher',async t=>{
  const h=fixture(t),pending=h.api.execute(h.request);fs.unlinkSync(h.file());fs.writeFileSync(h.file(),'changed');const out=await pending;assert.equal(out.status,'unknown');assert.equal(h.calls.length,0);assert.equal(fs.readFileSync(h.file(),'utf8'),'changed');
});
test('interrupted initial writes never publish partial receipts or leave private temporary files',async t=>{
  const h=fixture(t),api=withFS({writeFileSync(fd,content){if(typeof fd==='number'){fs.writeSync(fd,String(content).slice(0,12));throw Error('private disk failure');}return fs.writeFileSync(fd,content);}},h.options);
  await assert.rejects(api.execute(h.request),e=>e.code==='VOICE_HANDOFF_STORAGE'&&!e.message.includes('private'));assert.equal(h.calls.length,0);assert.deepEqual(fs.readdirSync(h.directory),[]);
});
test('a failed completion publication leaves a complete launching receipt and never replays after restart',async t=>{
  const h=fixture(t),api=withFS({renameSync(){throw Error('private completion failure');}},h.options),out=await api.execute(h.request);
  assert.equal(out.status,'unknown');assert.equal(JSON.parse(fs.readFileSync(h.file(),'utf8')).status,'launching');assert.deepEqual(fs.readdirSync(h.directory),[h.plan.id+'.json']);
  assert.equal((await create(h.options).execute(h.request)).status,'unknown');assert.equal(h.calls.length,1);
});
test('authorization or saved revision changing before dispatch prevents launching the captured plan',async t=>{
  for(const change of ['revision','authorization']){const h=fixture(t);let allowed=true;const api=create({...h.options,authorizeWorkspace:()=>allowed});const pending=api.execute(h.request);if(change==='revision')h.plan.revision++;else allowed=false;assert.equal((await pending).status,'unknown');assert.equal(h.calls.length,0);}
});
test('status reads require plan ownership and do not disclose receipts to rejected callers',async t=>{
  const h=fixture(t);assert.equal(h.api.getStatus(h.request),null);await h.api.execute(h.request);const api=create({...h.options,loadPlan:()=>{throw Error('private');}});assert.throws(()=>api.getStatus(h.request),e=>e.code==='VOICE_PLAN_UNAVAILABLE');
});
test('Codex targets use a fixed main-process delegation prompt and retain the same permanent planId ledger',async t=>{
  const h=fixture(t),receipt=await h.api.execute({...h.request,target:'codex',prompt:'untrusted prompt'});
  assert.equal(receipt.target,'codex');assert.equal(h.calls[0].target,'codex');
  assert.equal(h.calls[0].prompt,'请用 run_agent 把下面的方案交给 Codex 执行，完成后审核结果。\n\n'+renderPlan(h.plan));
  assert.deepEqual(await create(h.options).execute({...h.request,target:'claude'}),receipt);assert.equal(h.calls.length,1);
});
test('Claude remains the default target and a later Codex request cannot replay the plan',async t=>{
  const h=fixture(t),receipt=await h.api.execute(h.request);assert.equal(receipt.target,'claude');
  assert.equal(h.calls[0].prompt,'请按下面的方案执行。\n\n'+renderPlan(h.plan));
  assert.deepEqual(await h.api.execute({...h.request,target:'codex'}),receipt);assert.equal(h.calls.length,1);
});
test('old receipts without target mean Claude while invalid target records and requests fail closed',async t=>{
  const h=fixture(t),receipt=await h.api.execute(h.request),old={...receipt};delete old.target;fs.writeFileSync(h.file(),JSON.stringify(old));
  const restored=await create(h.options).execute({...h.request,target:'codex'});assert.equal(restored.target,'claude');assert.equal(h.calls.length,1);
  for(const target of ['shell','Claude',null,{}])await assert.rejects(h.api.execute({...h.request,target}),e=>e.code==='VOICE_HANDOFF_ARGUMENT');
  fs.writeFileSync(h.file(),JSON.stringify({...old,target:'shell'}));await assert.rejects(create(h.options).execute(h.request),e=>e.code==='VOICE_HANDOFF_STORAGE');
});
test('unknown Codex outcomes name the original target without retrying Claude or Codex',async t=>{
  const h=fixture(t,{launch:async()=>{throw Error('private');}}),receipt=await h.api.execute({...h.request,target:'codex'});
  assert.equal(receipt.status,'unknown');assert.match(receipt.notice,/Codex/);assert.deepEqual(await create(h.options).execute(h.request),receipt);
});
