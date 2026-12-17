'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {EventEmitter} = require('node:events');
const {PassThrough} = require('node:stream');
const {chatCompletion} = require('../src/helpers/chat-client');

const main = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
function adapter(name, nextName, globals) {
  const slice = main.slice(main.indexOf('async function ' + name + '('), main.indexOf('function ' + nextName + '('));
  return vm.runInNewContext(slice.replace(/async\s*$/, '') + '\n' + name, {localNetguard:true,config:{},...require('../src/third-party-env'),groupChildren:require('../src/group-chat/children').createGroupChildren(),...globals});
}

test('group chat model surfaces missing visible output and keeps usable text', async () => {
  const provider = {id:'fixture', protocol:'openai', baseUrl:'http://127.0.0.1/v1'};
  let content = '', reason = 'length';
  const run = adapter('runGroupChatModel', 'ensureGroupWorkDir', {
    helpersStore:{loadHelpers:()=>({providers:[provider]})},
    chatCompletion: opts => chatCompletion({...opts, fetchImpl: async () => new Response(JSON.stringify({
      choices:[{message:{content},finish_reason:reason}],
    }))}),
  });
  const ask = () => run({engineId:'fixture/test',system:'test',prompt:'test'});
  await assert.rejects(ask(), /输出上限/);
  reason = 'stop'; content = '   ';
  await assert.rejects(ask(), /正文/);
  content = '实际回复';
  assert.equal((await ask()).text, content);
});

function groupClaudeFixture(bin='/fixture') {
  const proc = Object.assign(new EventEmitter(), {
    stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(),
  });
  const run = adapter('runGroupClaudeTurn','runGroupGenerateImage', {
    ensureGroupWorkDir: cwd => cwd, sessions:new Map(), crypto:{randomUUID:()=> 'offline'},
    config:{claudePath:'/fixture'}, guardedLauncher:'/fixture',prepareClaudeLaunch:async()=>({bin,args:[],env:{}}),
    spawn:()=>proc, process:{platform:'darwin'},setTimeout,clearTimeout,
  });
  const response = run({cwd:'/fixture',prompt:'test',readOnly:true});
  return {proc,response};
}

test('group CLI rejects a successful protocol result with no visible reply', async () => {
  const {proc,response} = groupClaudeFixture();
  await new Promise(resolve => setImmediate(resolve));
  proc.stdout.write(JSON.stringify({type:'result',subtype:'success',result:' '})+'\n');
  proc.emit('close',0);
  await assert.rejects(response, /正文/);
});

test('group CLI drains a final record without a trailing newline after exit', async () => {
  const {proc,response} = groupClaudeFixture();
  const capture = response.then(value=>value.text, error=>error.message);
  await new Promise(resolve => setImmediate(resolve));
  proc.emit('exit',0);
  proc.stdout.end(JSON.stringify({type:'result',subtype:'success',result:'最终回复'}));
  proc.emit('close',0);
  assert.equal(await capture,'最终回复');
});

test('group CLI treats a failed result subtype as failure even after assistant text', async () => {
  const {proc,response} = groupClaudeFixture();
  await new Promise(resolve => setImmediate(resolve));
  proc.stdout.write(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'正在检查'}]}})+'\n');
  proc.stdout.write(JSON.stringify({type:'result',subtype:'error_max_turns',errors:['Maximum turns reached']})+'\n');
  proc.emit('close',0);
  await assert.rejects(response, /error_max_turns|Maximum turns|轮数/);
});

test('group JSON-line CLI only submits final visible text', async () => {
  const custom = {
    id:'custom-offline',env:{SAMPLE:'ok',CD_HELPERS_FILE:'private'},enabled:true,command:'offline',args:['{task}'],readOnlyArgs:['{task}'],output:'json-lines',
  };
  const proc = () => Object.assign(new EventEmitter(), {stdout:new PassThrough(),stderr:new PassThrough()});
  let child;
  const run = adapter('runGroupAgentTask','runGroupClaudeTurn', {
    helpersStore:{AGENTS:{}, loadHelpers:()=>({customAgents:[custom]})},
    ensureGroupWorkDir:() => '/fixture', loadShellEnv:async()=>({}),findCustomCommand:()=>'/offline',
    spawn:(_bin,_argv,{env})=>{assert.equal(env.SAMPLE,'ok');assert(!env.CD_HELPERS_FILE);return child=proc();},process:{platform:'darwin'},setTimeout,clearTimeout,
  });
  const ask = records => {
    const result = run({agent:custom.id,prompt:'test',cwd:'/fixture',readOnly:true});
    setImmediate(()=>{
      child.stdout.end(records.map(r=>JSON.stringify(r)).join('\n'));
      child.emit('close',0);
    });
    return result;
  };
  const status = {type:'status',text:'initializing'};
  await assert.rejects(ask([status]),/结果|正文/);
  assert.equal((await ask([status,{type:'final',text:'已完成验收'}])).text,'已完成验收');
});

test('official group task rejects a substituted launcher before spawning', async () => {
  const {response} = groupClaudeFixture('/tmp/other-claude');
  await assert.rejects(response, /隔离入口/);
});
test('official turn holds the slot until the child process closes', async () => {
  const {proc,response} = groupClaudeFixture();
  let finished = false;
  response.then(()=>{finished=true;});
  await new Promise(resolve => setImmediate(resolve));
  proc.stdout.end(JSON.stringify({type:'result',subtype:'success',result:'ok'})+'\n');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished,false);
  proc.emit('close',0);
  assert.equal((await response).text,'ok');
});
test('只读讨论仅允许指定的读取工具，其他操作默认拒绝',async()=>{
 const {proc,response}=groupClaudeFixture();
 await new Promise(r=>setImmediate(r));proc.stdin.read();
 for(const tool of ['Read','WebFetch','Agent','UnknownTool']){
  proc.stdout.write(JSON.stringify({type:'control_request',request_id:'fixture',request:{subtype:'can_use_tool',tool_name:tool}})+'\n');
  const answer=JSON.parse(proc.stdin.read().toString());
  assert.equal(answer.response.response.behavior,tool==='Read'?'allow':'deny');
 }
 proc.stdout.write(JSON.stringify({type:'result',subtype:'success',result:'ok'})+'\n');proc.emit('close',0);
 assert.equal((await response).text,'ok');
});
