'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createRemoteGroupChat } = require('../src/remote-group-chat');
const { createGroupChatStore } = require('../src/group-chat/store');
const { createGroupChatOrchestrator } = require('../src/group-chat/orchestrator');
const { createRemoteFiles } = require('../src/remote-files');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-group-'));
  t.after(() => fs.rmSync(dir, { recursive:true,force:true }));
  const cwd = path.join(dir, 'work');
  fs.mkdirSync(cwd);
  const store = createGroupChatStore(path.join(dir, 'data'));
  const flags = { connected:true, unattended:false, prompt:async () => false, time:0, confirms:0, calls:0 };
  const pending = Promise.withResolvers();
  const run = async () => { flags.calls++; return pending.promise; };
  const runner = createGroupChatOrchestrator({store,runChatModel:run,runAgentTask:run});
  const members = [
    { id:'model', engineId:'local/qa', engineType:'model', isLeader:true },
    { id:'restricted', engineId:'codex', engineType:'agent' },
    { id:'unsafe', engineId:'zcode', engineType:'agent' },
  ];
  runner.listAvailableEngines = () => members;
  const group = store.createGroup({cwd,members});
  const files = createRemoteFiles({home:dir, dataDir:path.join(dir,'data'),getConfig:() => ({workspaces:[cwd]})});
  const api = createRemoteGroupChat({store,runner, workspace:files.validateGroupCwd, currentWorkspace:() => cwd,
    makeRedactor:() => text => text.replaceAll('SENSITIVE-FIXTURE','[redacted]'),readOnlyAgent:id=>id==='codex',
    allowsUnattendedTools:()=>flags.unattended, now:()=>flags.time, event:()=>{},
    confirm:async (...args)=>{flags.confirms++;return flags.prompt(...args);},
  });
  const peer = {from:'phone-a',source:'source-a'};
  const raw = (action,payload={id:group.id},who=peer) => api.handle(action,payload,()=>{if(!flags.connected)throw Error('revoked');},who);
  const request = async (action,payload) => {
    const receipt = await raw(action,payload);
    return receipt?.groupApproval ? raw('confirm',receipt) : receipt;
  };
  return {dir,cwd,store,files,members,group,runner,flags,pending,request,raw,api,peer};
}

test('paired group listing and updates authorize workspaces, reject missing engines and omit credentials', async t => {
  const {dir,cwd,store,group,members,flags,request} = fixture(t);
  const other = store.createGroup({cwd:dir,members});
  assert.deepEqual((await request('list')).map(g=>g.id),[group.id]);
  await assert.rejects(request('get',{id:other.id}));
  await assert.rejects(request('update',{id:group.id,patch:{cwd:dir}}));
  await assert.rejects(request('create',{cwd:dir,members}));
  await assert.rejects(request('create',{cwd,members:[{engineId:'arbitrary-command',engineType:'agent'}]}));
  await assert.rejects(request('login'));
  store.appendMessage(group.id,{text:'SENSITIVE-FIXTURE',artifacts:[{type:'image',path:'/secret/private.png',relPath:'img.png'}]});
  const state = await request('messages');
  assert.equal(state.messages[0].text,'[redacted]');
  assert.deepEqual(state.messages[0].artifacts,[{type:'image',relPath:'img.png'}]);
  flags.connected=false;
  await assert.rejects(request('get'),/revoked/);
});

test('a missing saved workspace leaf is recoverable; a dangling symlink fails closed', async t => {
  const {dir,cwd,members,store,group,request} = fixture(t);
  const leaf=path.join(cwd,'project'), saved=store.createGroup({cwd:leaf,members});
  assert.equal((await request('get',{id:saved.id})).id,saved.id);
  assert.equal(fs.existsSync(leaf),false);
  await assert.rejects(request('create',{cwd:leaf,members}));
  fs.symlinkSync(path.join(dir,'outside'),leaf);
  await assert.rejects(request('messages',{id:saved.id}));
  assert.deepEqual((await request('list')).map(g=>g.id),[group.id]);
});

test('safe-mode model or readonly CLI discussion starts once, polls and stops only the matching run', async t => {
  const {group,flags,request,pending,runner} = fixture(t);
  const post={groupId:group.id,text:'discuss',mentionIds:['restricted']};
  const accepted=await request('send',post);
  assert.equal(accepted.accepted,true);assert.equal(flags.confirms,0);
  await assert.rejects(request('send',post),/正在运行/);
  assert.equal(flags.calls,1);
  const snapshot=await request('messages');
  assert.equal(snapshot.running,true);assert.equal(snapshot.runId,accepted.runId);
  await assert.rejects(request('stop',{id:group.id,runId:'previous'}),/改变/);
  assert.equal(runner.isRunning(group.id),true);
  assert.equal(await request('stop',{id:group.id,runId:snapshot.runId}),true);
  pending.resolve({text:'stale'});await new Promise(r=>setImmediate(r));
  assert.equal((await request('messages')).running,false);
  const ordinary=await request('send',{...post,mentionIds:['model']});assert.equal(ordinary.accepted,true);
  await new Promise(r=>setImmediate(r));assert.equal(flags.confirms,0);
});

test('tool execution respects local permission, confirmation cancellation and revocation', async t => {
  const {group,flags,request,pending} = fixture(t);
  const post={groupId:group.id,text:'discuss',mentionIds:['unsafe']};
  await assert.rejects(request('send',post),/取消/);assert.equal(flags.calls,0);
  flags.prompt=async()=>{flags.connected=false;return true;};
  await assert.rejects(request('send',post),/revoked/);assert.equal(flags.calls,0);
  flags.connected=true;flags.prompt=async()=>{flags.time+=90001;return true;};
  await assert.rejects(request('send',post),/过期/);assert.equal(flags.calls,0);
  flags.unattended=true;
  assert.equal((await request('send',post)).accepted,true);assert.equal(flags.confirms,3);
  pending.resolve({text:'reply'});await new Promise(r=>setImmediate(r));
  flags.prompt=async()=>false;await assert.rejects(request('clear'),/取消/);
  assert.ok((await request('messages')).messages.length>0);
});

test('plan execution cannot change groups and confirmation is bound to the original state', async t => {
  const {store,group,flags,request,pending} = fixture(t);
  const msg=store.appendMessage(group.id,{role:'leader',kind:'plan',plan:{status:'ready',tasks:[{id:'task',kind:'text',memberId:'model',title:'draft',prompt:'write draft'}]}});
  const post={groupId:group.id,messageId:msg.id};
  await assert.rejects(request('execute-plan',{...post,messageId:'unknown'}));
  flags.prompt=async()=>{store.updateGroup(group.id,{name:'changed'});return true;};
  await assert.rejects(request('execute-plan',post),/变化/);assert.equal(flags.calls,0);
  flags.prompt=async()=>true;
  assert.equal((await request('execute-plan',post)).accepted,true);
  pending.resolve({text:'done'});await new Promise(r=>setImmediate(r));
  const checked=await request('messages');assert.equal(checked.messages.find(m=>m.id===msg.id).plan.status,'done');
});

for (const lost of ['phone','desktop']) {
  test('losing the ' + lost + ' connection while the native prompt is open cancels only the pending approval', async t => {
    const {group,flags,raw,api,peer,runner,pending} = fixture(t);
    const choice = Promise.withResolvers();
    let promptSignal;
    flags.prompt = (_operation, _group, _detail, signal) => { promptSignal = signal;return choice.promise; };
    const payload = {groupId:group.id,text:'start',mentionIds:['unsafe']};
    const first = raw('send',payload);
    assert.equal(promptSignal.aborted,false);
    if (lost === 'phone') api.disconnect(peer);
    else api.reset();
    assert.equal(promptSignal.aborted,true);
    choice.resolve(true);
    await assert.rejects(first,/失效/);
    assert.equal(flags.calls,0);

    flags.prompt = async()=>true;
    const receipt = await raw('send',payload);
    assert.equal(flags.calls,0);
    assert.equal((await raw('confirm',receipt)).accepted,true);
    assert.equal(flags.calls,1);
    api.disconnect(peer); api.reset();
    assert.equal(runner.isRunning(group.id),true);
    pending.resolve({text:'done'});await new Promise(r=>setImmediate(r));
  });
}

test('a phone that missed its disconnect notification cannot replay a pending grant on a replacement socket', async t => {
  const {group,flags,raw,peer,pending}=fixture(t);
  flags.prompt=async()=>true;
  const receipt=await raw('send',{groupId:group.id,text:'start',mentionIds:['unsafe']});
  assert.ok(receipt.groupApproval);assert.equal(flags.calls,0);
  await assert.rejects(raw('confirm',receipt,{...peer,from:'new-socket'}),/失效/);
  await assert.rejects(raw('confirm',receipt,{...peer,source:'other-user'}),/失效/);
  assert.equal(flags.calls,0);
  assert.equal((await raw('confirm',receipt)).accepted,true);
  await assert.rejects(raw('confirm',receipt),/失效/);
  assert.equal(flags.calls,1);pending.resolve({text:'done'});await new Promise(r=>setImmediate(r));
});
