'use strict';
const {withUiText}=require('./ui-text-fixture.cjs');
// Run the real integration fragments with in-memory collaborators. Never boot main/Electron,
// read helpers.json, touch a model cache, or start an audio process in this suite.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {pathToFileURL}=require('node:url');
const main=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
const {createVoiceAudioBridge}=require('../src/voice/audio-ipc');
const {collectSecrets}=require('../src/voice/controller');
const {DEFAULT_VOICE_PREFERENCES}=require('../src/voice/preferences');
const {WHISPER_MODEL}=require('../src/voice/model-download');
const surfaceMain=require('../src/voice/surface-main');
const clone=value=>JSON.parse(JSON.stringify(value));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function extract(start,end){const first=main.indexOf(start),last=end?main.indexOf(end,first):main.length;assert.ok(first>=0&&last>first,'Missing integration boundary: '+start);return main.slice(first,last);}
function fixture(options={}){
  const handlers=new Map(),calls=[],sent=[],created={},reads=[];
  const windows=[12,27].map(id=>{
    const wc={id,mainFrame:{},getURL:()=> 'file:///fixture/src/renderer/index.html',isDestroyed:()=>false,send:(channel,payload)=>sent.push({id,channel,payload})};
    return {webContents:wc,isDestroyed:()=>false};
  });
  const environment={...(options.env||{})},cache='/fixture/cache',data=environment.CD_DATA_DIR||cache+'/Claude/desktop-app';
  const state={phase:'ready',bytes:WHISPER_MODEL.bytes,total:WHISPER_MODEL.bytes};
  const download={getState:()=>({...state}),inspect:async()=>{calls.push(['inspect']);return {...state};},start:async payload=>{calls.push(['download',payload]);return {...state};},cancel:async()=>calls.push(['download-cancel'])};
  const native={start:async(owner,emit)=>{calls.push(['native-start',owner]);emit({type:'ready'});return true;},stop:async(owner,opts)=>{calls.push(['native-stop',owner,opts]);return {text:''};},closeOwner:async()=>{},dispose:async()=>{}};
  let helpers={providers:[{id:'fixture',apiKey:'SYNTHETIC-CREDENTIAL-ONE',balanceAuth:{secretAccessKey:'SYNTHETIC-CREDENTIAL-TWO'}}]};
  const prefs={get:()=>({...DEFAULT_VOICE_PREFERENCES}),set:patch=>({...DEFAULT_VOICE_PREFERENCES,...patch}),
    migrateRenderer:patch=>{calls.push(['prefs-migrate',clone(patch)]);return {...DEFAULT_VOICE_PREFERENCES,...patch,rendererMigrated:true};}};
  const modules={
    './helpers/revision':require('../src/helpers/revision'),
    './voice/service-config':require('../src/voice/service-config'),
    './voice/audio-lease':require('../src/voice/audio-lease'),
    './voice/providers/qwen':{createQwenAudio:()=>({})},
    './voice/providers/doubao':{createDoubaoAudio:()=>({})},
    './voice/providers/openai-compatible':{createOpenAiAudio:()=>({})},
    './voice/providers/minimax':{createMiniMaxAudio:()=>({})},
    './voice/providers/tencent':{createTencentAudio:()=>({})},
    './voice/providers/xfyun':{createXfyunAudio:()=>({})},
    './voice/clones':{createVoiceClones:()=>({})},
    './voice/online-audio':{createOnlineAudio:()=>({cancelAll:async()=>{},dispose:async()=>{}})},
    './voice/remote-audio':{createRemoteAudio:()=>({getPreferences:()=>({}),publish(){},cancelAll:async()=>{},dispose:async()=>{}})},
    './voice/online-ipc':{registerOnlineVoiceIpc:()=>({closeOwner:async()=>({closed:true}),dispose:async()=>{}})},
    './voice/preferences':{createVoicePreferences:input=>(created.preferences=input,prefs)},
    './voice/audio-ipc':{createVoiceAudioBridge:input=>{created.bridge=input;return createVoiceAudioBridge({...input,download:{
      // The real module and main share a realm; normalize only this VM fixture's public objects.
      getState:()=>clone(input.download.getState()),start:async payload=>clone(await input.download.start(payload)),cancel:()=>input.download.cancel()
    }});}},
    './voice/native-realtime':{createNativeRealtime:input=>(created.native=input,native)},
    './voice/local-audio':{createLocalAudio:input=>{created.local=input;return {listVoices:async()=>[],synthesize:async()=>{throw Error('Audio synthesis forbidden in fixture');}};}},
    './voice/model-download':{WHISPER_MODEL,createModelDownload:input=>(created.download=input,download)},
    './voice/whisper':{createWhisper:input=>(created.whisper=input,{transcribe:async()=> '合成识别文字'})},
    // 新 surface 依赖：recordInput 替身 + 真实 createPreferenceEffects（偏好广播/取消策略用真实现测试）。
    './voice/surface-main':{...surfaceMain,
      createVoiceSurfaceDesktop:input=>{created.surface=input;return {register(){},show:()=>({shown:false}),hide:()=>({hidden:false}),
        publish:()=>({published:false}),resetPosition:()=>({reset:false}),rendererReady:()=>true,
        preferencesChanged:()=>calls.push(['surface-prefs']),closeOwner:(wc,epoch)=>calls.push(['surface-close',wc&&wc.id,epoch]),
        hotkeyPressed:async()=>({ok:false}),dispose(){},debug:{}};},
      createVoiceErrorReporter:input=>{created.errorReporter=input;return input=>({reported:true});},
      createVoiceHotkey:input=>{created.hotkey=input;return {register:()=>({ok:true,conflict:false,voice:{ok:true,accelerator:''},app:{ok:true,conflict:false}}),dispose(){}};}},
    './voice/error-report':{formatVoiceErrorLine:record=>'fixture voice error '+(record&&record.code)}
  };
  const ctx=vm.createContext({gptWorkbench:false,path,pathToFileURL,__dirname:'/fixture/src',process:{env:environment},CACHE_DISK:cache,DATA_DIR:data,appPaths:{edgePath:path.join(data,'tools/tts-venv/bin/edge-tts'),modelDirectory:path.join(data,'voice-models')},config:{remote:{token:'SYNTHETIC-REMOTE-TOKEN'}},
    quitting:false,windows:new Set(windows),rendererEpochs:new WeakMap(windows.map(win=>[win.webContents,0])),microphoneLeases:new Map(),
    liveWindows:()=>windows.filter(win=>ctx.windows.has(win)&&!win.isDestroyed()),BrowserWindow:{fromWebContents:wc=>windows.find(win=>win.webContents===wc)},
    winOf:event=>windows.find(win=>win.webContents===event.sender),ipcMain:{handle:(channel,handler)=>handlers.set(channel,handler)},
    require:id=>{assert.ok(modules[id],'Unexpected module '+id);return modules[id];},
    fs:{existsSync:file=>{reads.push(['exists',file]);return file===cache?options.mounted!==false:!options.missingWhisper;},
      statSync:file=>{reads.push(['stat',file]);return {isDirectory:()=>options.cacheIsDirectory!==false};},
      realpathSync:file=>{reads.push(['realpath',file]);if(options.realpathFails)throw Error('synthetic unavailable');return file===data?(options.realData||file):file;}},
    helpersStore:{loadHelpers:()=>{calls.push(['load-helpers']);return helpers;}},collectSecrets,
    voiceSearchConfig:{public:()=>({enabled:false,vendor:'zhipu-coding',hasKey:false}),set:()=>({enabled:false,vendor:'zhipu-coding',hasKey:false})},voiceSearchSettings:()=>({apiKey:''}),
    voices:{closeWindow:async id=>{calls.push(['legacy-close',id]);if(options.closeLegacy)return options.closeLegacy(id);}},
    voiceHotkey:null,registerHotkey:()=>calls.push(['register-hotkey']),
    broadcast:(channel,payload)=>calls.push(['broadcast',channel,payload]),
    screen:{getPrimaryDisplay:()=>({workArea:{x:0,y:0,width:1440,height:900}}),getDisplayMatching:()=>({workArea:{x:0,y:0,width:1440,height:900}})},
    Menu:{buildFromTemplate:()=>({popup(){}})},
    console:{warn:message=>calls.push(['warn',message])}
  });
  vm.runInContext(extract('function isMainRenderer(', 'function panelHandle('),ctx);
  ctx.voiceCommandHandle=ctx.handle;
  vm.runInContext(extract('const voiceWindow=','const voiceLauncher='),ctx);
  vm.runInContext(extract('const bundledOrInstalled=',"app.setName("),ctx);
  vm.runInContext(extract('// Audio stays in the desktop process;', '// ---------- 环境检测与安装'),ctx);
  const services=vm.runInContext('({voiceAudio,voiceNative,voiceDownload,voiceWhisper,voiceWhisperAvailable})',ctx);
  const event=index=>({sender:windows[index].webContents,senderFrame:windows[index].webContents.mainFrame});
  return {ctx,handlers,calls,sent,created,reads,windows,services,event,download,native,cache,data,setHelpers:value=>helpers=value,
    invoke:(name,payload,index=0)=>{const handler=handlers.get('voice-audio:'+name);assert.equal(typeof handler,'function',name);return handler(event(index),payload);}};
}

test('main wiring has no raw console-message relay (dev harness included) and keeps hotkey dev isolation',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
  // 渲染进程 console 全部收敛到脱敏日志器，任何监听（含 CD_DEV_SCRIPT 自测挂勾）都不得中继原始文本
  assert.equal((source.match(/console-message/g)||[]).length,1);
  assert.match(source,/on\('console-message',\s*createRateLimitedRendererLogger\(\)\)/);
  const calls=[];
  const factory=vm.runInNewContext(extract('function createRateLimitedRendererLogger','app.on(\'render-process-gone\'')+'\ncreateRateLimitedRendererLogger',{
    createRendererErrorLogger:()=>event=>{calls.push(event.level);return true;}
  });
  const log=factory(), event={level:'error',sourceId:'https://fixture.invalid/'};
  assert.equal(log({level:'info'}),false);
  assert.equal(log(event),true);
  assert.equal(log(event),false);
  assert.deepEqual(calls,['error']);
  assert.doesNotMatch(source,/'\[renderer\]'/);
  assert.doesNotMatch(source,/console-message[^;]*\.message/);
  // 开发者隔离：ensureVoiceHotkey 必须传 isDev，QA 启动不得注册真实全局键
  assert.match(source,/isDev:\s*!!process\.env\.CD_DEV_SCRIPT/);
});
test('every audio channel goes through the actual trusted main-renderer guard',async t=>{
  const h=fixture();t.after(()=>h.services.voiceAudio.dispose());
  const expected=['status','preferences','prepare','voices','synthesize','transcribe','cancel','download','download-cancel','realtime-start','realtime-stop','begin-listening'];
  assert.deepEqual([...h.handlers.keys()].filter(channel=>channel.startsWith('voice-audio:')).sort(),expected.map(name=>'voice-audio:'+name).sort());
  for(const handler of h.handlers.values()){
    assert.throws(()=>handler({...h.event(0),senderFrame:{}}),/此页面没有操作权限/);
    assert.throws(()=>handler({sender:{},senderFrame:{}}),/此页面没有操作权限/);
  }
  for(const url of ['file:///fixture/src/renderer/other.html','https://example.invalid','file:///tmp/untrusted.html']){
    h.windows[0].webContents.getURL=()=>url;
    for(const handler of h.handlers.values())assert.throws(()=>handler(h.event(0)),/此页面没有操作权限/);
  }
  assert.equal(h.calls.some(call=>call[0]==='native-start'||call[0]==='download'),false);
});
test('audio ownership and event routing use each requesting desktop window, never the active window',async t=>{
  const h=fixture();t.after(()=>h.services.voiceAudio.dispose());
  assert.equal(h.created.bridge.getOwner(h.event(1)),'desktop:27');assert.equal(h.created.bridge.getSender('desktop:27'),h.windows[1].webContents);
  assert.equal(h.created.bridge.getSender('desktop:999'),undefined);
  await h.invoke('status',undefined,1);h.services.voiceAudio.downloadProgress();
  assert.deepEqual(h.sent.map(item=>item.id),[27]);assert.equal(h.sent[0].channel,'voice-audio:event');
  h.ctx.windows.delete(h.windows[1]);assert.equal(h.created.bridge.getSender('desktop:27'),undefined);
});
test('audio secrets are freshly collected in main and removed before public speech preparation',async t=>{
  const h=fixture();t.after(()=>h.services.voiceAudio.dispose());
  assert.deepEqual(Array.from(h.created.bridge.getSecrets()),['SYNTHETIC-CREDENTIAL-ONE','SYNTHETIC-CREDENTIAL-TWO','SYNTHETIC-REMOTE-TOKEN']);
  h.ctx.voiceSearchSettings=()=>({apiKey:'SYNTHETIC-SEARCH-KEY'});
  assert.ok(Array.from(h.created.bridge.getSecrets()).includes('SYNTHETIC-SEARCH-KEY'));
  h.setHelpers({providers:[{apiKey:'SYNTHETIC-CHANGED-KEY'}]});
  const result=await h.invoke('prepare',{text:'这是合成测试。SYNTHETIC-CHANGED-KEY SYNTHETIC-REMOTE-TOKEN 请不要朗读。'});
  assert.doesNotMatch(JSON.stringify(result),/SYNTHETIC-CHANGED-KEY|SYNTHETIC-REMOTE-TOKEN/);
  const status=await h.invoke('status');assert.doesNotMatch(JSON.stringify(status),/CREDENTIAL|CHANGED-KEY|apiKey|helpers/);
  assert.equal(h.calls.filter(call=>call[0]==='load-helpers').length>=2,true);
});
test('model setup uses the cache disk and only inspects existing files until explicit consent',async t=>{
  const h=fixture();t.after(()=>h.services.voiceAudio.dispose());
  assert.ok(h.created.download.directory.startsWith(h.cache+path.sep));assert.equal(h.created.whisper.download,h.download);
  assert.equal(h.calls.filter(call=>call[0]==='inspect').length,1);assert.equal(h.calls.some(call=>call[0]==='download'),false);
  const refused=await h.invoke('download',{confirmed:false});assert.equal(refused.code,'VOICE_DOWNLOAD_CONFIRM');assert.equal(h.calls.some(call=>call[0]==='download'),false);
  await h.invoke('download',{confirmed:true});assert.equal(h.calls.filter(call=>call[0]==='download').length,1);
});
test('a new Mac without a cache volume initializes Whisper in its isolated app data directory without downloading',async t=>{
  for(const options of [{mounted:false},{env:{CD_DATA_DIR:'/fixture/new-home/Library/Application Support/Claude-CLI-Desktop'}}]){
    const h=fixture(options);t.after(()=>h.services.voiceAudio.dispose());
    assert.equal(h.created.download.directory,path.join(h.data,'voice-models'));assert.ok(h.created.whisper);
    assert.equal(h.calls.some(call=>call[0]==='download'),false);
  }
});

test('explicit isolated app data on the cache disk owns its own model directory',async t=>{
  const h=fixture({env:{CD_DATA_DIR:'/fixture/cache/test-data'}});t.after(()=>h.services.voiceAudio.dispose());
  assert.equal(h.created.download.directory,'/fixture/cache/test-data/voice-models');assert.equal(h.created.preferences.file,'/fixture/cache/test-data/voice-preferences.json');
  assert.equal(h.created.local.directory,'/fixture/cache/test-data/voice-audio');assert.equal(h.created.native.bin,'/fixture/build/speech-helper');
});
test('Mac realtime recognition waits for legacy microphone cleanup for the same owner',async t=>{
  const gate=deferred();let closes=0;const h=fixture({closeLegacy:()=>++closes===1?undefined:gate.promise});t.after(()=>h.services.voiceAudio.dispose());
  assert.equal((await h.invoke('begin-listening',undefined,1)).ready,true);
  const result=h.invoke('realtime-start',{requestId:'431fa442-38c1-4d5b-ae18-53f232e0c936'},1);await tick();
  assert.deepEqual(h.calls.filter(call=>call[0]==='legacy-close'),[['legacy-close',27],['legacy-close',27]]);assert.equal(h.calls.some(call=>call[0]==='native-start'),false);
  assert.ok(h.sent.some(item=>item.id===27&&item.channel==='voice:event'&&item.payload.type==='end'&&item.payload.interrupted===true));
  gate.resolve();await result;assert.deepEqual(h.calls.find(call=>call[0]==='native-start'),['native-start','desktop:27']);
});
test('browser recording preparation waits for legacy cleanup and refuses quitting windows',async t=>{
  const gate=deferred(),h=fixture({closeLegacy:()=>gate.promise});t.after(()=>h.services.voiceAudio.dispose());
  let settled=false;const result=h.invoke('begin-listening').then(value=>(settled=true,value));await tick();assert.equal(settled,false);
  h.ctx.quitting=true;gate.resolve();const value=await result;assert.notEqual(value.ready,true);assert.equal(h.calls.filter(call=>call[0]==='legacy-close').length,1);
  await h.invoke('begin-listening');assert.equal(h.calls.filter(call=>call[0]==='legacy-close').length,1);
});
test('browser recording preparation cannot authorize a renderer that reloaded while legacy cleanup was pending',async t=>{
  const gate=deferred(),h=fixture({closeLegacy:()=>gate.promise});t.after(()=>h.services.voiceAudio.dispose());
  const result=h.invoke('begin-listening');h.ctx.rendererEpochs.set(h.windows[0].webContents,1);gate.resolve();
  assert.notEqual((await result).ready,true,'A stale readiness result must not authorize microphone access');
});

function legacyFixture(){
  const handlers=new Map(),calls=[],gate=deferred(),wc={id:12,isDestroyed:()=>false,send:(channel,payload)=>calls.push(['send',channel,payload])};
  const ctx=vm.createContext({quitting:false,path,__dirname:'/fixture/src',config:{voiceLocale:'zh-CN'},fs:{existsSync:()=>true},rendererEpochs:new WeakMap([[wc,0]]),microphoneLeases:new Map(),
    closeVoiceAudioOwner:owner=>{calls.push(['close',owner]);return gate.promise;},voices:{start:(sender,bin,locale)=>(calls.push(['start',sender.id,bin,locale]),true),stop:()=>{}},handle:(name,fn)=>handlers.set(name,fn)});
  vm.runInContext(extract("handle('voice:start'", '// Independent voice chat'),ctx);return {ctx,wc,calls,gate,start:()=>handlers.get('voice:start')({sender:wc})};
}
test('legacy composer recording notifies the panel and awaits new-audio cleanup before starting',async()=>{
  const h=legacyFixture(),pending=h.start();assert.deepEqual(clone(h.calls),[['send','voice-audio:event',{kind:'external-stop'}],['close','desktop:12']]);
  h.gate.resolve({closed:true});assert.equal(await pending,true);assert.deepEqual(h.calls.at(-1),['start',12,'/fixture/build/speech-helper','zh-CN']);
});
test('legacy recording never starts after cleanup failure, reload, window close, or quit',async()=>{
  for(const change of ['failure','reload','closed','quit']){
    const h=legacyFixture(),pending=h.start();if(change==='reload')h.ctx.rendererEpochs.set(h.wc,1);if(change==='closed')h.wc.isDestroyed=()=>true;if(change==='quit')h.ctx.quitting=true;
    h.gate.resolve(change==='failure'?{code:'VOICE_CLEANUP_FAILED'}:{closed:true});assert.equal(await pending,false);assert.equal(h.calls.some(call=>call[0]==='start'),false,change);
  }
});
test('interleaved composer and panel preparations allow only the latest microphone entry to become ready',async t=>{
  for(const latest of ['panel','composer']){
    const legacy=deferred(),audio=deferred(),h=fixture({closeLegacy:()=>legacy.promise});t.after(()=>h.services.voiceAudio.dispose());
    h.ctx.config={voiceLocale:'zh-CN'};h.ctx.voices.start=()=>{h.calls.push(['legacy-start']);return true;};h.ctx.voices.stop=()=>true;
    vm.runInContext(extract("handle('voice:start'", '// Independent voice chat'),h.ctx);
    h.services.voiceAudio.closeOwner=()=>audio.promise;
    let composer,panel;
    if(latest==='panel'){composer=h.handlers.get('voice:start')(h.event(0));panel=h.invoke('begin-listening');}
    else{panel=h.invoke('begin-listening');composer=h.handlers.get('voice:start')(h.event(0));}
    audio.resolve({closed:true});legacy.resolve();const [composerReady,panelReady]=await Promise.all([composer,panel]);
    assert.equal(composerReady,latest==='composer');assert.equal(panelReady.ready,latest==='panel');assert.equal(h.calls.filter(call=>call[0]==='legacy-start').length,latest==='composer'?1:0);
  }
});
test('late panel cleanup cannot send an interrupted end after a newer composer has started recording',async t=>{
  const gate=deferred(),h=fixture({closeLegacy:()=>gate.promise});t.after(()=>h.services.voiceAudio.dispose());
  let recording=false;h.ctx.config={voiceLocale:'zh-CN'};h.ctx.voices.start=()=>{recording=true;return true;};h.ctx.voices.stop=()=>true;
  vm.runInContext(extract("handle('voice:start'", '// Independent voice chat'),h.ctx);
  const stalePanel=h.invoke('begin-listening');await tick();
  assert.equal(await h.handlers.get('voice:start')(h.event(0)),true);assert.equal(recording,true);
  const afterComposerStarted=h.sent.length;gate.resolve();assert.equal((await stalePanel).ready,false);
  assert.equal(h.sent.slice(afterComposerStarted).some(item=>item.channel==='voice:event'&&item.payload.type==='end'),false,'An old panel cleanup must not clear the new composer recording UI');
});
test('composer stop notification belongs only to the captured live renderer and orb lease',async t=>{
  for(const change of ['same','reload','closed','new-orb']){
    const gate=deferred(),h=fixture({closeLegacy:()=>gate.promise});t.after(()=>h.services.voiceAudio.dispose());
    const pending=h.invoke('begin-listening'),wc=h.windows[0].webContents;
    if(change==='reload')h.ctx.rendererEpochs.set(wc,1);
    if(change==='closed')wc.isDestroyed=()=>true;
    if(change==='new-orb')h.ctx.microphoneLeases.set(wc.id,{kind:'orb'});
    gate.resolve();await pending;
    assert.equal(h.sent.filter(item=>item.channel==='voice:event'&&item.payload.type==='end'&&item.payload.interrupted===true).length,change==='same'?1:0,change);
  }
});
test('native recognition cannot begin without the panel microphone lease',async t=>{
  const h=fixture();t.after(()=>h.services.voiceAudio.dispose());
  const result=await h.invoke('realtime-start',{requestId:'431fa442-38c1-4d5b-ae18-53f232e0c936'});assert.equal(result.code,'VOICE_AUDIO_CANCELLED');assert.equal(h.calls.some(call=>call[0]==='native-start'),false);
});
test('reload, renderer loss and close all clean only that window audio owner',async()=>{
  const events=new Map(),windowEvents=new Map(),calls=[],wc={id:12,on:(name,fn)=>events.set(name,fn)},win={webContents:wc,on:(name,fn)=>windowEvents.set(name,fn)};
  const ctx=vm.createContext({mainWindow:win,voiceCommands:{closeOwner:(sender,epoch)=>calls.push(['commands',sender.id,epoch])},voiceWake:{closeOwner:async(sender,epoch)=>calls.push(['wake',sender.id,epoch])},rendererEpochs:new WeakMap([[wc,0]]),microphoneLeases:new Map([[12,{kind:'orb'}]]),voiceLauncher:{closeWindow:id=>calls.push(['launcher',id])},voiceChat:{end:owner=>calls.push(['chat',owner])},
    voiceSurface:{closeOwner:(sender,epoch)=>calls.push(['surface',sender&&sender.id,epoch]),dispose(){}},voiceInterrupt:{closeOwner:async owner=>calls.push(['interrupt-close',owner]),dispose:async()=>({closed:true})},voiceHotkey:null,
    closeVoiceAudioOwner:async owner=>(calls.push(['audio',owner]),{closed:true}),voices:{closeWindow:async id=>calls.push(['legacy',id])},stopWindowTerminals(){},windows:new Set([win]),remoteWindows:{remove(){}},publishRemoteState(){},publishTaskState(){},lastFocused:win,sessions:new Map(),console:{warn(){}}});
  vm.runInContext(extract('  const voiceContents=mainWindow.webContents;','  return mainWindow;'),ctx);
  for(const name of ['did-start-loading','render-process-gone']){assert.equal(typeof events.get(name),'function');events.get(name)();}
  windowEvents.get('closed')();await tick();assert.deepEqual(calls.filter(call=>call[0]==='audio'),[['audio','desktop:12'],['audio','desktop:12'],['audio','desktop:12']]);assert.deepEqual(calls.filter(call=>call[0]==='legacy'),[['legacy',12],['legacy',12],['legacy',12]]);assert.equal(ctx.rendererEpochs.get(wc),3);assert.equal(ctx.windows.has(win),false);assert.equal(ctx.microphoneLeases.has(12),false);
  assert.deepEqual(calls.filter(call=>call[0]==='wake'),[['wake',12,0],['wake',12,1],['wake',12,2]]);
  assert.deepEqual(calls.filter(call=>call[0]==='commands'),[['commands',12,0],['commands',12,1],['commands',12,2]]);
});
test('application quit awaits both audio bridge and native cleanup, including repeated quit events',async()=>{
  const audio=deferred(),native=deferred(),online=deferred(),calls=[],events=new Map();let quits=0,prevented=0;
  const ctx=vm.createContext({cliUpdates:null,quitting:false,app:{on:(name,fn)=>events.set(name,fn),quit:()=>quits++},clearInterval(){},clearTimeout(){},scheduleInterval:1,scheduleStartupTimer:2,terminalJobs:new Map(),stopWindowTerminals(){},globalShortcut:{unregisterAll(){}},
    remoteBroker:{dispose(){}},remote:null,voiceLauncher:{dispose(){}},pastedImageMaintenance:{stop:async()=>{}},uploads:{reset:async()=>{}},downloads:{reset:async()=>{}},voices:{stopAll:async()=>{}},voiceChat:{dispose:async()=>{}},
    voiceSurface:{dispose(){}},voiceInterrupt:{dispose:async()=>({closed:true})},voiceHotkey:null,
    voiceAudio:{dispose:()=>(calls.push('audio'),audio.promise)},voiceOnlineIpc:{dispose:()=>(calls.push('online-ipc'),online.promise)},voiceOnline:{dispose:async()=>calls.push('online')},voiceNative:{dispose:()=>(calls.push('native'),native.promise)},sessions:new Map(),console:{warn(){}}});
  ctx.groupChatOrchestrator={shutdown(){}};ctx.groupChildren={shutdown:async()=>{}};ctx.managedInstall=false;vm.runInContext(extract('let quitCleanupStarted=false,quitCleanupDone=false;'),ctx);const quit=events.get('before-quit'),event={preventDefault:()=>prevented++};
  quit(event);quit(event);assert.equal(ctx.quitting,true);assert.deepEqual(calls,['audio','online-ipc','native']);assert.equal(quits,0);audio.resolve({closed:true});await tick();assert.equal(quits,0);
  native.resolve({closed:true});await tick();assert.equal(quits,0);online.resolve();await tick();assert.equal(quits,1);assert.equal(calls.at(-1),'online');quit(event);assert.equal(prevented,2);assert.equal(quits,1);
});
test('preload exposes only named audio calls and strips IPC event objects from audio notifications',async()=>{
  let api;const calls=[],listeners=new Map(),removed=[];
  const electron={contextBridge:{exposeInMainWorld:(name,value)=>{assert.equal(name,'api');api=value;}},ipcRenderer:{invoke:(...args)=>(calls.push(args),Promise.resolve(true)),on:(channel,fn)=>listeners.set(channel,fn),removeListener:(...args)=>removed.push(args)},webUtils:{}};
  const source=fs.readFileSync(path.join(__dirname,'../src/preload.js'),'utf8');vm.runInNewContext(source,{require:id=>(assert.equal(id,'electron'),electron)});
  const routes={Status:'status',BeginListening:'begin-listening',Preferences:'preferences',Voices:'voices',Prepare:'prepare',Synthesize:'synthesize',Transcribe:'transcribe',Cancel:'cancel',Download:'download',DownloadCancel:'download-cancel',RealtimeStart:'realtime-start',RealtimeStop:'realtime-stop'};
  const noPayload=new Set(['Status','BeginListening','DownloadCancel']);
  for(const [name,route] of Object.entries(routes)){const payload={fixture:true};assert.equal(typeof api['voiceAudio'+name],'function');await api['voiceAudio'+name](payload);assert.deepEqual(calls.at(-1),noPayload.has(name)?['voice-audio:'+route]:['voice-audio:'+route,payload]);}
  let received;const off=api.onVoiceAudioEvent(value=>received=value),event={sender:'private-event'},value={kind:'state'};listeners.get('voice-audio:event')(event,value);assert.equal(received,value);off();assert.equal(removed[0][0],'voice-audio:event');
  assert.equal(api.invoke,undefined);assert.equal(api.getSecrets,undefined);assert.equal(api.collectSecrets,undefined);assert.doesNotMatch(source,/helpersStore|collectSecrets/);
});
test('voice panel entry and local assets keep the existing self-only script policy',async()=>{
  const html=fs.readFileSync(path.join(__dirname,'../src/renderer/index.html'),'utf8'),app=fs.readFileSync(path.join(__dirname,'../src/renderer/app.js'),'utf8');
  assert.match(html,/script-src 'self';/);assert.match(html,/<link[^>]+href="voice\.css"/);assert.match(html,/id="btn-voice-chat"/);
  const scripts=[...html.matchAll(/<script[^>]*src="([^"]+)"[^>]*>\s*<\/script>/g)].map(match=>match[1]);
  for(const name of ['voice-flow.js','voice-media.js','voice-orb.js','voice-panel.js']){assert.ok(scripts.includes(name));assert.ok(scripts.indexOf(name)<scripts.indexOf('app.js'));assert.ok(fs.existsSync(path.join(__dirname,'../src/renderer',name)));}
  assert.ok(scripts.every(src=>!src.includes('://')&&!src.startsWith('//')));assert.equal((html.match(/<script\b/g)||[]).length,scripts.length);
  const start=app.indexOf('    const voicePanel=window.VoicePanel.create('),end=app.indexOf("    $('#btn-ext",start);assert.ok(start>=0&&end>start);
  let settings=0,opened=0,created;const handlers=new Map(),nodes=new Map(),selected={cwd:'/fixture/current'};
  vm.runInNewContext(app.slice(start,end),withUiText({window:{api:{fixture:true,voiceWakeState:async()=>({phase:'disabled'})},VoicePanel:{create:opts=>(created=opts,{open:async()=>opened++,collapse:value=>assert.equal(value,true)})}},
    $:selector=>{if(!nodes.has(selector))nodes.set(selector,{dataset:{}});return nodes.get(selector);},listen:(node,event,fn)=>handlers.set(node,fn),I:{mic:'fixture icon'},activeConv:()=>selected,workspace:()=>'/fixture/default',openCollab:()=>settings++,runAppAction:(id,params,fallback)=>{assert.equal(id,'voice.chat.control');assert.equal(params.operation,'open');return fallback();}}));
  assert.equal(opened,0);assert.equal(created.getWorkspace(),'/fixture/current');selected.cwd='';assert.equal(created.getWorkspace(),'/fixture/default');await handlers.get(nodes.get('#btn-voice-chat'))();assert.equal(opened,1);created.onOpenSettings();assert.equal(settings,1);
});
