'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
function extract(start,end){const a=source.indexOf(start),b=source.indexOf(end,a);assert.ok(a>=0&&b>a,'missing integration '+start);return source.slice(a,b);}
test('phone plan launch validates the original owner after pending Claude preparation and never changes an existing task',async()=>{
  let finish,entered,spawns=0,current=true;const waiting=new Promise(r=>entered=r),{createClaudeSession}=require('../src/claude-session');
  const Session=createClaudeSession({prepareLaunch:()=>{entered();return new Promise(r=>finish=r);},signature:()=>'',spawn:()=>{spawns++;throw Error('must not spawn');}});
  const wc={id:1,isDestroyed:()=>false,send(){}},win={webContents:wc,isDestroyed:()=>false},sessions=new Map([['ordinary',{untouched:true}]]);
  const context={process:{env:{}},quitting:false,windows:new Set([win]),rendererEpochs:new WeakMap([[wc,0]]),sessions,ClaudeSession:Session,sessionOpts:options=>({...options,model:'ext:chatgpt-plan/test-gpt',effort:'high'}),voiceWorkspace:x=>x,publishTaskState(){},emitSessionEvent(){}};
  vm.runInNewContext(extract('async function startVoicePlanSession(', '// Voice chat services'),context);
  const pending=context.startVoicePlanSession({convKey:'new',cwd:'/safe',permissionMode:'default',title:'plan',prompt:'do',executionId:'id'},win,()=>{if(!current)throw Error('revoked');});await waiting;current=false;finish({bin:'unused',args:[],env:{},cwd:'/safe'});
  await assert.rejects(pending);assert.equal(spawns,0);assert.equal(sessions.get('ordinary').untouched,true);
});
test('voice owner-aware permission resolver affects phone only and guards unregistered owners',()=>{
  const config={remoteSafeMode:true,permissionMode:'acceptEdits'},checked=[],context={config,remoteVoice:{assertOwner:owner=>{checked.push(owner);if(owner!=='phone:valid')throw Error('invalid');}}};
  vm.runInNewContext(extract('function voicePermissionMode(', 'const voiceLauncher='),context);
  assert.equal(context.voicePermissionMode('phone:valid'),'default');assert.equal(context.voicePermissionMode('desktop:1'),'acceptEdits');config.remoteSafeMode=false;assert.equal(context.voicePermissionMode('phone:valid'),'acceptEdits');assert.throws(()=>context.voicePermissionMode('phone:unknown'));assert.equal(checked.includes('desktop:1'),false);
});
test('remote command/status hooks dispatch voice privately and clean on every non-online status',()=>{
  let opts;const groupEvents=[],calls=[],context={validateUploadOwner:()=>null,process:{env:{}},uploads:null,downloads:null,createDownloads:()=>({reset(){}}),createUploads:()=>({reset(){}}),createRemote:input=>(opts=input,{refresh(){},send(){}}),remote:null,
    remoteGroupChat:{disconnect:m=>groupEvents.push(m),reset:()=>groupEvents.push('reset')},
    remoteVoice:{dispatch:m=>calls.push(['dispatch',m]),disconnect:m=>calls.push(['disconnect',m]),closeAll:()=>calls.push(['close'])},remoteAudio:{dispatchBinary:(m,payload)=>calls.push(['binary',m,payload])},remoteStatus:{state:'online'},config:{remote:{}},console:{log(){}},
    // 19.3：onStatus 现在经 remoteKeepAwake 记录「连不上」；沙箱注入桩保持原断言。
    remoteKeepAwake:{onStatus(){},unreachable:()=>false},
    operationLedger:{context:()=>({})},remoteUploadRoot:'/tmp/unused',DATA_DIR:'/tmp/unused',path,broadcast(){},setInterval:()=>({unref(){}}),publishRemoteState(){},applyKeepAwake(){},MUTATIONS:new Set()};
  vm.runInNewContext(extract('function startRemote()', "handle('remote:out'"),context);context.startRemote();
  const command={t:'voice',action:'state'},gone={t:'voice_disconnect',from:'one',source:'a'.repeat(64)};
  const frame={t:'voice_audio'},payload=new Uint8Array([1]);opts.onCommand(command);opts.onCommand(gone);opts.onCommand(frame,payload);opts.onStatus({state:'error'});opts.onStatus({state:'connecting'});opts.onStatus({state:'online'});
  assert.deepEqual(calls.map(c=>c[0]),['dispatch','disconnect','binary','close','close']);assert.equal(calls[0][1],command);assert.equal(calls[1][1],gone);assert.equal(calls[2][2],payload);
  assert.deepEqual(groupEvents,[gone,'reset','reset']);
  assert.match(source,/const remoteCapabilities=\{[^\n]*voice:1/);assert.match(source,/remoteCapabilities=\{[^\n]*binaryVoice:1/);
});
test('phone state publications are targeted and identity changes/quit explicitly dispose phone sessions',()=>{
  assert.match(source,/onState:\(owner,state\)=>\{\s*if\(remoteVoice\?\.owns\(owner\)\)\{remoteVoice\.publish\(owner,state\);return;\}/);
  const changed=extract("handle('config:set'",'// ---- 远程控制');assert.match(changed,/remoteIdentityChanged\)\{[^\n]*remoteVoice\?\.closeAll\(\)/);
  const quit=source.slice(source.indexOf('let quitCleanupStarted=false'));assert.match(quit,/remoteVoice\?\.dispose\(\)/);
});
test('quit waits for both phone identity cleanup and compressed audio cleanup before exiting',async()=>{
  let releaseVoice,releaseAudio,quit,quits=0;const voice=new Promise(r=>releaseVoice=r),audio=new Promise(r=>releaseAudio=r),calls=[];
  const context={groupChatOrchestrator:{shutdown(){}},groupChildren:{shutdown:async()=>{}},managedInstall:false,cliUpdates:null,quitting:false,app:{on:(_name,fn)=>quit=fn,quit:()=>quits++},clearInterval(){},clearTimeout(){},scheduleInterval:1,scheduleStartupTimer:2,terminalJobs:new Map(),globalShortcut:{unregisterAll(){}},
    remoteBroker:{dispose(){}},remote:{stop(){}},remoteVoice:{dispose:()=>(calls.push('voice'),voice)},remoteAudio:{dispose:()=>(calls.push('audio'),audio)},voiceLauncher:{dispose(){}},pastedImageMaintenance:{stop:async()=>{}},uploads:null,downloads:null,voices:{stopAll:async()=>{}},voiceChat:{dispose:async()=>{}},
    voiceAudio:{dispose:async()=>({})},voiceOnlineIpc:{dispose:async()=>{}},voiceOnline:{dispose:async()=>calls.push('core')},voiceNative:{dispose:async()=>{}},sessions:new Map(),console:{warn(){}},
    // 退出清理现在还贯穿 surface/interrupt/hotkey；interrupt 静默以保持既有顺序断言。
    voiceSurface:{dispose(){}},voiceInterrupt:{dispose:async()=>({closed:true})},voiceHotkey:null};
  vm.runInNewContext(source.slice(source.indexOf('let quitCleanupStarted=false')),context);quit({preventDefault(){}});await new Promise(r=>setImmediate(r));assert.equal(quits,0);assert.deepEqual(calls,['voice','audio']);releaseVoice();await new Promise(r=>setImmediate(r));assert.equal(quits,0);releaseAudio();await new Promise(r=>setImmediate(r));assert.equal(quits,1);assert.equal(calls.at(-1),'core');
});
