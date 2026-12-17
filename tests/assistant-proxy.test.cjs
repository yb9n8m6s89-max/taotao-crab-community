'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {assistantEnv,assertAssistantCommand,proxyVars}=require('../src/third-party-env');
const {validConfig}=require('../src/app-config');
const {createSetup}=require('../src/setup');
const dirty={PATH:'/bin',BROWSER:'chrome-claude',CLAUDE_CUSTOM:'fixture',CD_X:'fixture',
  anthropic_api_key:'fixture',ALL_PROXY:'http://127.0.0.1:17890',http_proxy:'other',
  CHROME_USER_DATA_DIR:'Chrome-Claude-Isolated',npm_config_proxy:'other'};
test('proxy only for four explicit assistants with positive loopback probe',async()=>{
  const {assistantLaunchEnv}=require('../src/third-party-env');
  assert.deepEqual(assistantLaunchEnv({CLAUDE_VAR:'test',CD_TEST:'fixture'},'zcode'),{ELECTRON_RUN_AS_NODE:'1'});
  assert(validConfig({assistantsUseBuiltinProxy:true}));
  assert(!validConfig({assistantsUseBuiltinProxy:'yes'}));
  for(const name of ['codex','agy','gemini','cursor']){
    assert.deepEqual(await assistantEnv(dirty,name,true,async()=>true),{PATH:'/bin',...proxyVars});
    assert.deepEqual(await assistantEnv(dirty,name,true,async()=>false),{PATH:'/bin'});
    assert.deepEqual(await assistantEnv(dirty,name,false,async()=>true),{PATH:'/bin'});
  }
  let probes=0;
  for(const name of ['codebuddy','zcode','dsh','kimi','zhipu','claude','custom-x']){
    assert.deepEqual(await assistantEnv(dirty,name,true,async()=>{probes++;return true;}),{PATH:'/bin'});
  }
  assert.equal(probes,0);
  assert.throws(()=>assertAssistantCommand('/tmp/claude-taotao',[]));
  assert.throws(()=>assertAssistantCommand('chrome',['--user-data-dir=/test/Application Support/Chrome-Claude-Isolated']));
});
test('install and login use the same per-assistant policy, independent of concurrent tasks',async t=>{
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'setup-proxy-'));
  t.after(()=>fs.rmSync(dataDir,{recursive:true,force:true}));
  const calls=[],opened=[];
  const setup=createSetup({dataDir,home:dataDir,probeProxy:async()=>true,useBuiltinProxy:()=>true,
    getEnv:async()=>dirty,findBin:(_,name)=>'/mock/'+name,
    run:async(bin,argv,{env})=>{calls.push(env);return {code:0};},
    execFile:(bin,args,{env})=>{assert.equal(bin,'/usr/bin/open');opened.push({env,text:fs.readFileSync(args[0],'utf8')});}});
  for(const k of ['codex','cursor','gemini','agy','codebuddy']){
    await setup.components[k].install(()=>{});
    await setup.components[k].login();
    const overseas=k!=='codebuddy',login=opened.at(-1);
    for(const env of [calls.at(-1),login.env]){
      assert.equal(env.HTTP_PROXY,overseas?proxyVars.HTTP_PROXY:undefined);
      assert(!Object.keys(env).some(x=>/^(CLAUDE_|CD_|ANTHROPIC_|BROWSER)/i.test(x)));
    }
    assert(login.text.includes('env -i'));
    assert.equal(login.text.includes('17891'),overseas);
    assert(!/fixture|17890|chrome-claude/i.test(login.text));
  }
  assert.equal(calls.length,5);assert.equal(opened.length,5);
});
test('missing Node triggers existing installer and recheck before npm',async t=>{
 const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'setup-node-'));
 t.after(()=>fs.rmSync(dataDir,{recursive:true,force:true}));
 const events=[];
 const setup=createSetup({dataDir,home:dataDir,getEnv:async()=>dirty,findBin:()=>'/mock/npm',
  installNodeImpl:async()=>events.push('node'),run:async()=>{events.push('codex');return {code:0};}});
 for(const name of ['node','codex'])setup.components[name].check=async()=>({installed:events.includes(name)});
 assert.equal((await setup.installKeys(['codex'])).codex.ok,true);
 assert.deepEqual(events,['node','codex']);
});
