'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {registerVoiceIpc}=require('../src/voice/ipc');

const id='11111111-1111-4111-8111-111111111111';
const methods=['start','getState','listHistory','listDocuments','send','summarize','cancel','pause','resume','end','setModel','setContext','getPlan','savePlan','listDestinations','selectDestination','execute'];
const sections={goal:'目标',background:'背景',steps:'步骤',files:'文件',constraints:'约束',acceptance:'验收'};
function fixture(options={}){
  const handlers=new Map(),calls=[],result={phase:'idle',messages:[]};
  const controller=Object.fromEntries(methods.map(method=>[method,(...args)=>{calls.push({method,args});return result;}]));
  registerVoiceIpc({handle:(name,fn)=>{assert.equal(handlers.has(name),false);handlers.set(name,fn);},getOwner:e=>'desktop:'+e.sender.id,controller,...options});
  return {handlers,calls,result,controller,invoke:(name,input,event={sender:{id:7}})=>handlers.get('voice-chat:'+name)(event,input)};
}
function bad(result){assert.equal(typeof result.error,'string');assert.match(result.code,/^VOICE_/);assert.doesNotMatch(JSON.stringify(result),/fixture-secret|\/private\/|https:\/\//);}

test('registers only the explicit chat and plan channels, never audio or generic method execution',()=>{
  const f=fixture();assert.deepEqual([...f.handlers.keys()].sort(),['start','state','history','documents','send','summarize','cancel','pause','resume','end','model','context','plan','save-plan','destinations','select','execute-plan'].map(x=>'voice-chat:'+x).sort());
});

test('maps every channel to its controller API with a main-process owner and unchanged result',async()=>{
  const f=fixture();
  const cases=[['start',{cwd:'/project',modelKey:'ext:p/m',historyId:id,selectedPaths:['README.md']},'start',['desktop:7',{cwd:'/project',modelKey:'ext:p/m',historyId:id,selectedPaths:['README.md']}]],
    ['state',undefined,'getState',['desktop:7']],['history',undefined,'listHistory',[]],['documents',undefined,'listDocuments',['desktop:7']],['send',{text:'你好',requestId:id},'send',['desktop:7',{text:'你好',requestId:id}]],
    ['summarize',{instruction:'整理步骤',requestId:id},'summarize',['desktop:7',{instruction:'整理步骤',requestId:id}]],
    ['cancel',undefined,'cancel',['desktop:7']],['pause',undefined,'pause',['desktop:7']],['resume',undefined,'resume',['desktop:7']],['end',undefined,'end',['desktop:7']],
    ['model',{key:'ext:p/m'},'setModel',['desktop:7','ext:p/m']],['context',{selectedPaths:['README.md']},'setContext',['desktop:7',['README.md']]],
    ['plan',{id},'getPlan',['desktop:7',id]],['save-plan',{title:'计划',sections,revision:2,exportToProject:true},'savePlan',['desktop:7',{title:'计划',sections,revision:2,exportToProject:true}]],
    ['destinations',undefined,'listDestinations',['desktop:7']],
    ['select',{id,destination:'existing-session',sessionId:'session-a'},'selectDestination',['desktop:7',{id,destination:'existing-session',sessionId:'session-a'}]],
    ['select',{id,destination:'new-window'},'selectDestination',['desktop:7',{id,destination:'new-window'}]],
    ['execute-plan',{planId:id,revision:2,destination:'current-window'},'execute',['desktop:7',{planId:id,revision:2,destination:'current-window'}]]];
  for(const [channel,input,method,args] of cases){assert.equal(await f.invoke(channel,input),f.result);assert.deepEqual(f.calls.at(-1),{method,args});}
});

test('controller promises are awaited and their original resolved states are returned',async()=>{
  const f=fixture();let resolve;f.controller.send=()=>new Promise(r=>{resolve=r;});
  const result={phase:'idle',id};const pending=f.invoke('send',{text:'你好',requestId:id});resolve(result);assert.equal(await pending,result);
});

test('payload cannot impersonate an owner, including read-only channels',async()=>{
  for(const channel of ['start','state','history','send','cancel','end','execute-plan']){
    const f=fixture();bad(await f.invoke(channel,{owner:'desktop:999',cwd:'/project',text:'hello',requestId:id,planId:id,revision:1}));assert.equal(f.calls.length,0);
  }
});

test('invalid or missing main-process owner cannot reach any controller method',async()=>{
  for(const owner of [undefined,null,7,'','desktop:0','desktop:-1','desktop:01','desktop:1/other','remote:7','desktop:9007199254740992',Promise.resolve('desktop:7')]){
    const f=fixture({getOwner:()=>owner});bad(await f.invoke('state'));assert.equal(f.calls.length,0);
  }
});

test('unknown fields cannot reach the controller or alter execution permissions',async()=>{
  const f=fixture();await f.invoke('execute-plan',{planId:id,revision:1,permissionMode:'bypassPermissions',cwd:'/private/fixture-secret',method:'dispose',confirmed:true});
  assert.deepEqual(f.calls[0],{method:'execute',args:['desktop:7',{planId:id,revision:1}]});
  await f.invoke('save-plan',{title:'计划',sections:{...sections,extra:'discard'},revision:1,apiKey:'fixture-secret',cwd:'/elsewhere'});
  assert.deepEqual(f.calls[1].args[1],{title:'计划',sections,revision:1});
});

test('optional start and summarize fields preserve controller defaults',async()=>{
  const f=fixture();await f.invoke('start',{cwd:'/project'});assert.deepEqual(f.calls.at(-1).args,['desktop:7',{cwd:'/project'}]);
  await f.invoke('start',{historyId:id});assert.deepEqual(f.calls.at(-1).args,['desktop:7',{historyId:id}]);
  await f.invoke('summarize',{requestId:id});assert.deepEqual(f.calls.at(-1).args,['desktop:7',{requestId:id}]);
  await f.invoke('save-plan',{title:'新计划',sections});assert.deepEqual(f.calls.at(-1).args,['desktop:7',{title:'新计划',sections}]);
});

test('only plain object payloads are accepted; missing required data is rejected without coercion',async()=>{
  const f=fixture();
  for(const payload of [null,[],true,3,'hello',new Date(),Object.create({cwd:'/project'})])bad(await f.invoke('start',payload));
  for(const [channel,payload] of [['start',{}],['send',{}],['summarize',{}],['model',{}],['context',{}],['plan',{}],['save-plan',{}],['execute-plan',{}]])bad(await f.invoke(channel,payload));
  assert.equal(f.calls.length,0);
});

test('text, instruction, model, path, UUID and revision fields reject wrong types and oversized values',async()=>{
  const f=fixture();
  const inputs=[['start',{cwd:12}],['start',{cwd:'relative'}],['start',{cwd:'/x\0'}],['start',{cwd:'/'+'x'.repeat(4096)}],['start',{historyId:'../other'}],['start',{cwd:'/project',modelKey:{key:'x'}}],
    ['send',{text:' ',requestId:id}],['send',{text:'x'.repeat(16001),requestId:id}],['send',{text:17,requestId:id}],['send',{text:'hi',requestId:'request'}],['send',{text:'hi',requestId:id.toUpperCase().replace('11111111','AAAAAAAA')}],
    ['summarize',{instruction:'x'.repeat(16001),requestId:id}],['summarize',{instruction:null,requestId:id}],['model',{key:17}],['model',{key:''}],['model',{key:'x'.repeat(513)}],
    ['context',{selectedPaths:'README.md'}],['context',{selectedPaths:[7]}],['context',{selectedPaths:['']}],['context',{selectedPaths:['bad\0.md']}],['context',{selectedPaths:['你'.repeat(1366)]}],['context',{selectedPaths:Array(21).fill('a')}],
    ['plan',{id:17}],['execute-plan',{planId:id,revision:0}],['execute-plan',{planId:id,revision:'1'}],['execute-plan',{planId:id,revision:1.5}],['execute-plan',{planId:id,revision:Number.MAX_SAFE_INTEGER+1}],['execute-plan',{planId:id,revision:1,destination:'shell'}],
    ['execute-plan',{planId:id,revision:1,destination:'existing-session',sessionId:'../private'}],['execute-plan',{planId:id,revision:1,destination:'existing-session',sessionId:17}],
    ['select',{id,destination:'shell'}],['select',{id,destination:'existing-session'}],['select',{id:17,destination:'new-window'}],['select',{id,destination:'new-window',sessionId:'session-a'}],['select',{id,destination:'existing-session',sessionId:'../private'}],
    ['save-plan',{title:'计划',sections,revision:null}],['save-plan',{title:'计划',sections,exportToProject:'true'}],['save-plan',{title:'计划',sections,exportToProject:1}]];
  for(const [channel,input] of inputs)bad(await f.invoke(channel,input));assert.equal(f.calls.length,0);
});

test('plan titles and all six sections are validated before save and bounded as serialized data',async()=>{
  const f=fixture();
  for(const input of [{title:'',sections},{title:'x\ny',sections},{title:'x'.repeat(201),sections},{title:12,sections},{title:'计划',sections:[]},{title:'计划',sections:{...sections,goal:null}},{title:'计划',sections:{...sections,steps:'x'.repeat(8001)}},{title:'计划',sections:{...sections,files:'\0'}},{title:'计划',sections:Object.fromEntries(Object.keys(sections).map(key=>[key,'你'.repeat(8000)]))}])bad(await f.invoke('save-plan',input));
  assert.equal(f.calls.length,0);
});

test('accepted exact-size fields are forwarded without truncation or mutation',async()=>{
  const f=fixture();const text='你'.repeat(16000);await f.invoke('send',{text,requestId:id});assert.equal(f.calls.at(-1).args[1].text,text);
  const paths=Array.from({length:20},(_,i)=>String(i)+'x'.repeat(4094));await f.invoke('context',{selectedPaths:paths});assert.deepEqual(f.calls.at(-1).args[1],paths);
  const title='🙂'.repeat(200);await f.invoke('save-plan',{title,sections:{...sections,steps:'x'.repeat(8000)},exportToProject:false});assert.equal(f.calls.at(-1).args[1].title,title);assert.equal(f.calls.at(-1).args[1].sections.steps.length,8000);
});

test('selected paths and sections are detached from renderer-owned mutable objects',async()=>{
  const f=fixture();const selectedPaths=['original.md'],copy={...sections};
  await f.invoke('context',{selectedPaths});selectedPaths[0]='changed.md';assert.deepEqual(f.calls[0].args[1],['original.md']);
  await f.invoke('save-plan',{title:'计划',sections:copy});copy.steps='changed';assert.equal(f.calls[1].args[1].sections.steps,'步骤');
});

test('quitting blocks all new operations but state, cancel and end remain usable',async()=>{
  let quitting=true;const f=fixture({isQuitting:()=>quitting});
  for(const channel of ['start','history','send','summarize','pause','resume','model','context','plan','save-plan','destinations','select','execute-plan']){const result=await f.invoke(channel,{});assert.equal(result.code,'VOICE_QUITTING');}
  assert.equal(f.calls.length,0);
  for(const channel of ['state','cancel','end'])assert.equal(await f.invoke(channel),f.result);
  assert.deepEqual(f.calls.map(x=>x.method),['getState','cancel','end']);quitting=false;await f.invoke('start',{cwd:'/project'});assert.equal(f.calls.at(-1).method,'start');
});

test('controlled application errors are visible but raw filesystem, network and spoofed VOICE errors are not',async()=>{
  const f=fixture();
  const approved=[['VOICE_STATE_ERROR','请先打开语音聊天'],['VOICE_CANCELLED','已取消本轮语音'],['VOICE_CHAT_FAILED','聊天模型暂时无法回复，请检查服务设置后重试',{retry:true}],['VOICE_PLAN_CHANGED','方案版本已变化，请刷新后再执行']];
  for(const [code,message,extra] of approved){f.controller.send=()=>{throw Object.assign(new Error(message),{code});};assert.deepEqual(await f.invoke('send',{text:'hello',requestId:id}),{error:message,code,...extra});}
  // An unknown handoff may already have started Claude, so it never offers 重试.
  f.controller.execute=()=>{throw Object.assign(new Error('已经尝试交给 Claude，结果需要确认，不会自动重复执行'),{code:'VOICE_HANDOFF_UNKNOWN'});};
  assert.deepEqual(await f.invoke('execute-plan',{planId:id,revision:1}),{error:'已经尝试交给 Claude，结果需要确认，不会自动重复执行',code:'VOICE_HANDOFF_UNKNOWN'});
  for(const error of [Object.assign(new Error('ENOENT /private/fixture-secret'),{code:'ENOENT'}),new Error('https://fixture-secret.invalid failed'),Object.assign(new Error('/private/fixture-secret'),{code:'VOICE_STATE_ERROR'}),Object.assign(new Error('fixture-secret'),{code:'VOICE_NEW_UNKNOWN'}),{message:'fixture-secret',code:'VOICE_CANCELLED'},null,'fixture-secret']){
    f.controller.send=async()=>{throw error;};const result=await f.invoke('send',{text:'hello',requestId:id});bad(result);assert.deepEqual(result,{error:'语音操作暂时无法完成，请稍后重试',code:'VOICE_IPC_ERROR'});
  }
});

test('owner and lifecycle lookup failures also become fixed errors without invoking the controller',async()=>{
  for(const options of [{getOwner:()=>{throw Error('/private/fixture-secret');}},{isQuitting:()=>{throw Error('https://fixture-secret.invalid');}}]){
    const f=fixture(options);bad(await f.invoke('state'));assert.equal(f.calls.length,0);
  }
});

test('untrusted exception accessors cannot escape the fixed-error boundary',async()=>{
  const f=fixture();const errors=[Object.defineProperty(new Error('fixture-secret'),'code',{get(){throw Error('/private/fixture-secret');}}),
    Object.defineProperty(Object.assign(new Error(),{code:'VOICE_STATE_ERROR'}),'message',{get(){throw Error('https://fixture-secret.invalid');}})];
  for(const error of errors){f.controller.send=()=>{throw error;};assert.deepEqual(await f.invoke('send',{text:'hello',requestId:id}),{error:'语音操作暂时无法完成，请稍后重试',code:'VOICE_IPC_ERROR'});}
});

test('controller input-budget rejections expose only the three reviewed explanations',async()=>{
  const f=fixture();
  for(const message of ['聊天内容过多，请减少参考资料或新建语音聊天','脱敏后的聊天内容过长，请缩短消息或新建语音聊天','脱敏后的聊天内容过长，请新建语音聊天']){
    f.controller.send=async()=>{throw Object.assign(new Error(message),{code:'VOICE_INPUT_LIMIT'});};
    assert.deepEqual(await f.invoke('send',{text:'hello',requestId:id}),{error:message,code:'VOICE_INPUT_LIMIT',retry:true});
  }
  f.controller.send=()=>{throw Object.assign(new Error('fixture-secret'),{code:'VOICE_INPUT_LIMIT'});};bad(await f.invoke('send',{text:'hello',requestId:id}));
});
