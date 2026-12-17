'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createGroupChatStore } = require('../src/group-chat/store');
const { createGroupChatOrchestrator, resolveDirectAssignments } = require('../src/group-chat/orchestrator');

function setup(t, members, adapters = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'crab-team-jobs-'));
  t.after(() => fs.rmSync(data, {recursive:true, force:true}));
  const cwd = path.join(data, 'workspace');
  fs.mkdirSync(cwd);
  const store = createGroupChatStore(data);
  const group = store.createGroup({cwd, members});
  const runner = createGroupChatOrchestrator({store, ...adapters});
  const card = () => store.listMessages(group.id).find(m => m.plan);
  return {group, store, runner, card, data};
}

const members = ['Lin','Jo','Zoe'].map(name => ({id:name, name, engineType:'model', engineId:'test/' + name}));

test('inline names split assignments; unknown recipients never dispatch to the group', () => {
  const group = {members:[...members,{...members[0],id:'Lin Q',name:'Lin Q'}]};
  const jobs = resolveDirectAssignments(group, {text:'@Lin Q 写首页；@Jo 写标题',dispatch:true});
  assert.deepEqual(jobs.map(t => [t.memberId,t.prompt,t.kind]), [['Lin Q','写首页','text'],['Jo','写标题','text']]);
  assert.throws(() => resolveDirectAssignments(group,{text:'@Wrong 写页面',dispatch:true}), /点名/);
  assert.throws(() => resolveDirectAssignments(group,{text:'写页面',mentionIds:['gone']}), /移除/);
  assert.deepEqual(resolveDirectAssignments(group,{text:'mail foo@Jo.test'}), []);
  assert.deepEqual(resolveDirectAssignments(group,{text:'＠jo 检查'}).map(t=>t.memberId), ['Jo']);
  assert.throws(()=>resolveDirectAssignments(group,{text:'@jo 检查 @missing 写作'}),/点名/);
  const duplicate={members:[...members,{...members[1],id:'second',name:'JO'}]};
  assert.throws(()=>resolveDirectAssignments(duplicate,{text:'@Jo hello'}),/点名/);
  assert.equal(resolveDirectAssignments(duplicate,{text:'@jo〔2〕 hello'})[0].memberId,'second');
});

test('eight independent replies start together, a fast answer is visible before the chair finishes and summary waits',async t=>{
  const crew = Array.from({length:9},(_,i)=>({name:'M'+i,id:'M'+i,engineType:'model',engineId:'test/M'+i,isLeader:i===0}));
  const gates = crew.map(()=>Promise.withResolvers());
  const starts=[], visible=[];
  const {group,runner,card} = setup(t,crew,{
    broadcast:e=>{if(e.type==='message' && e.message.text?.startsWith('Reply '))visible.push(e.message.text);},
    runChatModel:async({member,prompt})=>{
      const summary=prompt.includes('【老板原始指令】');
      starts.push(summary?'summary':member.id);
      if(!summary)await gates[Number(member.id.slice(1))].promise;
      return {text:summary?'Conclusion':'Reply '+member.id};
    }
  });
  const round=runner.sendMessage({groupId:group.id,text:'请给出建议'});
  try {
    assert.deepEqual(starts,crew.slice(0,8).map(m=>m.id));
    assert.equal(card().plan.tasks.filter(t=>t.status==='running').length,8);
    gates[7].resolve();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(visible,['Reply M7']);
    assert.equal(starts.at(-1),'M8');
    for(const gate of gates.slice(1))gate.resolve();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(visible.length,8);
    assert.ok(!starts.includes('summary'));
  } finally { for(const gate of gates)gate.resolve(); }
  assert.ok((await round).ok);
  assert.equal(starts.at(-1),'summary');
  assert.equal(visible.length,9);
});

test('a hung search does not block CLI replies or consume a worker, and expires once for all models',async t=>{
  let searches=0, searchSignal;
  const starts=[];
  const crew = [...members,{id:'CLI',name:'CLI',engineType:'agent',engineId:'test-cli'}];
  const {group,runner}=setup(t,crew,{
    searchBudgetMs:40,
    webSearch:({signal})=>{searchSignal=signal; searches++; return new Promise(()=>{});},
    runChatModel:async({member})=>{starts.push(member.id);return {text:'reply'};},
    runAgentTask:async()=>{starts.push('CLI');return {text:'fast'};}
  });
  const round=runner.sendMessage({groupId:group.id,text:'请分别回复',mentionIds:crew.map(m=>m.id)});
  assert.deepEqual(starts,['CLI']);
  assert.ok((await round).ok);
  assert.equal(searches,1);
  assert.ok(searchSignal.aborted);
  assert.equal(starts.length,4);
});

test('one failed recipient can be reassigned without rerunning a completed sibling', async t => {
  const calls = [];
  const {group,runner,card} = setup(t,members,{runChatModel:async ({engineId}) => {
    calls.push(engineId);
    if (engineId === 'test/Jo') throw Error('fixture offline');
    return {text:'done from ' + engineId};
  }});
  const result = await runner.sendMessage({groupId:group.id, dispatch:true, text:'@Lin 写首页 @Jo 写标题'});
  assert.equal(result.ok,false);
  const first = card();
  assert.equal(first.plan.status,'partial');
  assert.deepEqual(first.plan.tasks.map(t => t.status),['done','error']);
  const retry = await runner.executePlan({groupId:group.id,messageId:first.id,taskId:first.plan.tasks[1].id,memberId:'Zoe'});
  assert.equal(retry.ok,true);
  assert.deepEqual(calls, ['test/Lin','test/Jo','test/Zoe']);
  assert.deepEqual(card().plan.tasks.map(t => [t.memberId,t.attempts]),[['Lin',1],['Zoe',2]]);
});

test('all groups share the configured three adapter slots and a single official Claude slot', async t => {
  const roster = [...members, ...['A','B'].map(name=>({id:name,name,engineType:'claude',engineId:'claude'}))];
  let active = 0, max = 0, official = 0, maxOfficial = 0, total = 0;
  const delay = () => new Promise(r => setTimeout(r,50));
  async function reply(isOfficial) {
    total++;
    max = Math.max(max,++active);
    if (isOfficial) maxOfficial = Math.max(maxOfficial,++official);
    try { await delay(); return {text:'ready'}; }
    finally { active--; if (isOfficial) official--; }
  }
  const {group,store,runner} = setup(t,roster,{maxParallel:3,runChatModel:()=>reply(false), runClaudeTurn:()=>reply(true)});
  const other = store.createGroup({cwd:group.cwd,members:roster});
  const send = groupId => runner.sendMessage({groupId,text:'请分别回答',mentionIds:roster.map(m=>m.id)});
  const both = await Promise.all([send(group.id),send(other.id)]);
  assert.ok(both.every(r=>r.ok));
  assert.equal(total,10);
  assert.equal(max,3);
  assert.equal(maxOfficial,1);
});

test('reopening an interrupted card preserves completed work and allows one task to resume', async t => {
  const {group,store,data} = setup(t,members);
  const tasks = resolveDirectAssignments(group,{text:'给出总结',mentionIds:['Lin','Jo','Zoe']});
  tasks[0].status = 'done'; tasks[1].status = 'running';
  const card = store.appendMessage(group.id,{kind:'plan',plan:{type:'direct',status:'running',tasks}});
  const recovered = createGroupChatStore(data);
  const read = () => recovered.listMessages(group.id)[0].plan;
  assert.equal(read().status,'partial');
  assert.deepEqual(read().tasks.map(t=>t.status),['done','interrupted','pending']);
  const calls = [];
  const runner = createGroupChatOrchestrator({store:recovered, runChatModel:async ({engineId}) => {
    calls.push(engineId);return {text:'finished'};
  }});
  await runner.executePlan({groupId:group.id,messageId:card.id,taskId:tasks[1].id});
  assert.deepEqual(calls,['test/Jo']);
  assert.deepEqual(read().tasks.map(t=>t.status),['done','done','pending']);
  await runner.executePlan({groupId:group.id,messageId:card.id});
  assert.deepEqual(calls,['test/Jo','test/Zoe']);
  assert.equal(read().status,'done');
});

test('direct code delivery uses real changed files, test exit and named read-only reviewer', {skip:process.platform!=='darwin' && 'requires the macOS sandbox runner'}, async t => {
  const calls = [];
  const crew = [{id:'dev',name:'Dev',engineType:'agent',engineId:'dev'}, {id:'qa',name:'QA',engineType:'agent',engineId:'qa',canWrite:false}];
  const {group,runner,card} = setup(t,crew,{runAgentTask:async ({agent,readOnly,cwd,prompt}) => {
    calls.push(agent);
    if (agent === 'dev') {
      assert.equal(readOnly,false);
      fs.writeFileSync(path.join(cwd,'math.cjs'),'exports.answer=42;');
      return {text:'implemented'};
    }
    assert.equal(readOnly,true);
    assert.match(prompt,/math\.cjs/);
    assert.match(prompt,/node --test/);
    return {text:'Compared result and expected value.\nREVIEW_PASS'};
  }});
  fs.writeFileSync(path.join(group.cwd,'math.test.cjs'),"require('node:test')('answer',()=>require('node:assert/strict').equal(require('./math.cjs').answer,42))");
  const res = await runner.sendMessage({groupId:group.id,dispatch:true,text:'@Dev 实现 answer'});
  assert.equal(res.ok,true);
  const task = card().plan.tasks[0];
  assert.deepEqual(task.evidence.files,[{path:'math.cjs',status:'added'}]);
  assert.equal(task.evidence.tests[0].code,0);
  assert.equal(task.reviewer,'QA');
  assert.deepEqual(calls,['dev','qa']);
});

test('erasing a single message removes it from both the primary and recovery transcript', t => {
  const {group,store,data} = setup(t,members);
  const one = store.appendMessage(group.id,{text:'remove'});
  const two = store.appendMessage(group.id,{text:'keep'});
  assert.equal(store.deleteMessage(group.id,one.id),true);
  assert.throws(()=>store.deleteMessage(group.id,one.id),/不存在/);
  assert.deepEqual(store.listMessages(group.id).map(m=>m.id),[two.id]);
  fs.unlinkSync(path.join(data,'group-chats',group.id+'.json'));
  assert.deepEqual(createGroupChatStore(data).listMessages(group.id).map(m=>m.id),[two.id]);
});

test('a silent adapter times out with its own signal, queued members still complete', async t => {
  const crew = [...members, {id:'A',name:'A',engineType:'model',engineId:'test/A'}];
  const pending = Promise.withResolvers(), events = [];
  let child;
  const {group,runner,card} = setup(t,crew,{maxParallel:3,discussionTimeoutMs:400,broadcast:e=>events.push(e),
    runChatModel:async ({engineId,signal})=>{
      if (engineId === 'test/Lin') {child=signal; return new Promise(()=>{});}
      await pending.promise;
      return {text:'ready'};
    }});
  const run = runner.sendMessage({groupId:group.id,text:'请分别回答',mentionIds:crew.map(m=>m.id)});
  const current = card().plan;
  assert.deepEqual(current.tasks.map(job=>job.status),['running','running','running','pending']);
  assert.ok(events.some(e=>e.memberId==='A' && e.state==='queued'));
  pending.resolve();
  assert.equal((await run).ok,false);
  assert.equal(child.aborted,true);
  assert.deepEqual(card().plan.tasks.map(job=>job.status),['error','done','done','done']);
  assert.match(card().plan.tasks[0].resultText,/超时未回复/);
});

test('review retry reuses the saved implementation and successful current receipt', async t => {
  let implementations=0, reviews=0, verifies=0, valid=false, reviewPass=false;
  const evidence = {begin:async()=>({files:{}}), isCurrent:async()=>true,verify:async()=>{
    verifies++;
    return {passed:valid,files:[{path:'index.js',status:'added'}],tests:[{command:'test',code:valid?0:1,output:'fixture'}]};
  }};
  const {group,runner,card} = setup(t,[{id:'dev',name:'Dev',engineType:'agent',engineId:'dev'},
    {id:'qa',name:'QA',engineType:'agent',engineId:'qa',canWrite:false}],{
    evidence,runAgentTask:async ({agent})=>{
      if (agent==='dev') {implementations++;return {text:'implementation'};}
      reviews++; return {text:reviewPass?'Independent review completed.\nREVIEW_PASS':'first review failed'};
    }});
  assert.equal((await runner.sendMessage({groupId:group.id,text:'implement',dispatch:true,mentionIds:['dev']})).ok,false);
  const retry = ()=>runner.executePlan({groupId:group.id,messageId:card().id,taskId:card().plan.tasks[0].id});
  valid=true;
  assert.equal((await retry()).ok,false);
  reviewPass=true;
  assert.equal((await retry()).ok,true);
  assert.deepEqual([implementations,verifies,reviews],[1,2,2]);
});

test('attachment-only discussion inputs preserve the validated file on the message and adapter', async t => {
  let received;
  const {group,runner,store,data} = setup(t,members,{runChatModel:async args=>{
    received=args;return {text:'已收到'};
  }});
  const file = path.join(data,'样本.txt'); fs.writeFileSync(file,'样本');
  const paths = await require('../src/group-chat/attachments').importGroupFiles(group,[file]);
  assert.equal((await runner.sendMessage({groupId:group.id,text:'',mentionIds:['Lin'],attachments:paths})).ok,true);
  assert.equal(received.group.id,group.id);
  assert.deepEqual(received.attachments,store.listMessages(group.id)[0].attachments);
  assert.equal(received.attachments[0].relPath,paths[0]);
  await assert.rejects(runner.sendMessage({groupId:group.id,text:'',attachments:[{relPath:'../outside'}]}));
});

test('a full roundtable retains each turn, resuming a missing contribution leaves the other turns and chair summary intact', async t => {
  let failed = true;
  const calls = [];
  const {group,store,runner,card} = setup(t,members,{runChatModel:async ({engineId,prompt})=>{
    calls.push(engineId);
    if (failed && engineId==='test/Jo') throw Error('network unavailable');
    return {text:prompt.includes('【老板原始指令】') ? '讨论结论' : 'my advice'};
  }});
  store.updateGroup(group.id,{rounds:2});
  const answer = await runner.sendMessage({groupId:group.id,text:'如何改善订单录入？'});
  assert.equal(answer.ok,false);
  const discussion = card();
  assert.equal(discussion.plan.type,'discussion');
  assert.deepEqual(discussion.plan.tasks.map(t=>[t.phase,t.status]),[
    ['opening','done'],['discussion','error'],['discussion','done'],['discussion','error'],['discussion','done'],['summary','done']
  ]);
  const before = calls.length;
  failed = false;
  const second = createGroupChatOrchestrator({store,runChatModel:async ({engineId})=>{calls.push(engineId);return {text:'reassigned feedback'};}});
  const target = discussion.plan.tasks[1];
  assert.equal((await second.executePlan({groupId:group.id,messageId:discussion.id,taskId:target.id,memberId:'Zoe'})).ok,true);
  assert.deepEqual(calls.slice(before),['test/Zoe']);
  assert.equal((await second.executePlan({groupId:group.id,messageId:discussion.id})).ok,true);
  assert.deepEqual(calls.slice(before),['test/Zoe','test/Jo']);
  assert.equal(store.listMessages(group.id).filter(m=>m.discussionId===discussion.id).length,1);
});

test('a missing project directory can be built, a reviewer edit invalidates evidence and retry retests without rewriting', {skip:process.platform!=='darwin' && 'requires the macOS sandbox runner'}, async t=>{
  let writes=0, reviews=0;
  const crew=[{id:'dev',name:'Dev',engineId:'dev',engineType:'agent'},{id:'qa',name:'QA',engineId:'qa',engineType:'agent'}];
  const {group,runner,card}=setup(t,crew,{runAgentTask:async({agent,cwd})=>{
    if(agent==='dev'){
      writes++;
      fs.writeFileSync(path.join(cwd,'app.cjs'),'module.exports = 1;');
      fs.writeFileSync(path.join(cwd,'app.test.cjs'),"require('node:test')('app',()=>require('node:assert/strict').equal(require('./app.cjs'),1))");
      return {text:'Built the module'};
    }
    if(++reviews===1) fs.appendFileSync(path.join(cwd,'app.cjs'),'\n');
    return {text:'Checked the module.\nREVIEW_PASS'};
  }});
  fs.rmdirSync(group.cwd);
  const first=await runner.sendMessage({groupId:group.id,text:'开发模块',mentionIds:['dev'],dispatch:true});
  assert.equal(first.ok,false);
  assert.equal(card().plan.tasks[0].evidence.passed,false);
  assert.match(card().plan.tasks[0].resultText,/发生变化/);
  assert.equal((await runner.executePlan({groupId:group.id,messageId:card().id})).ok,true);
  assert.deepEqual([writes,reviews],[1,2]);
});
