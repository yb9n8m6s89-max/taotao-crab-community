'use strict';
// Evaluate actual main-process wiring with memory-only collaborators, never boot Electron.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url');
const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
const serviceConfig=require('../src/voice/service-config'),preferences=require('../src/voice/preferences');
const surfaceMain=require('../src/voice/surface-main');
const {registerOnlineVoiceIpc}=require('../src/voice/online-ipc'),{createAudioLease}=require('../src/voice/audio-lease'),{collectSecrets}=require('../src/voice/controller');
const plain=value=>JSON.parse(JSON.stringify(value)),tick=()=>new Promise(r=>setImmediate(r));
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const service=()=>({id:'voice-fixture',vendor:'qwen',enabled:true,region:'cn-beijing',workspaceId:'fixture',auth:{mode:'api-key',apiKey:'SYNTHETIC-VOICE-CREDENTIAL'},asrModel:'qwen-audio-3.1-asr-flash-streaming',ttsModel:'qwen-audio-3.1-tts-flash',clonedVoices:[]});
function section(start,end){const a=source.indexOf(start),b=source.indexOf(end,a);assert.ok(a>=0&&b>a,'Missing main integration marker '+start);return source.slice(a,b);}
function fixture(options={}){
  const calls=[],sent=[],handlers=new Map(),created={};let helpers={enabled:false,providers:[{id:'old',apiKey:'SYNTHETIC-OLD-KEY'}],voiceServices:{version:1,services:[service()]}},prefs={...preferences.DEFAULT_VOICE_PREFERENCES};
  const windows=[12,27].map(id=>({webContents:{id,mainFrame:{},getURL:()=> 'file:///fixture/src/renderer/index.html',isDestroyed:()=>false,send:(channel,payload)=>sent.push({id,channel,payload})},isDestroyed:()=>false}));
  const local={closeOwner:async owner=>{calls.push(['local-close',owner]);return options.localClose?options.localClose(owner):{closed:true};},downloadProgress(){},dispose:async()=>{calls.push(['local-dispose']);return {closed:true};}};
  const native={closeOwner:async owner=>calls.push(['native-close',owner]),start:async()=>true,stop:async()=>({text:''}),dispose:async()=>{calls.push(['native-dispose']);}};
  const online={startRecognition:async(owner,input)=>{calls.push(['asr',owner,input]);return {requestId:input.requestId};},startSynthesis:async()=>({}),listVoices:async()=>[],cancel:async()=>({cancelled:true}),closeOwner:async owner=>{calls.push(['online-close',owner]);if(options.onlineClose)await options.onlineClose(owner);},cancelAll:async()=>{calls.push(['online-cancel-all']);},dispose:async()=>{calls.push(['online-dispose']);}};
  const clones={list:()=>({voices:[],operations:[]}),create:async input=>options.cloneCreate?options.cloneCreate(input):({status:'unknown'}),refresh:async()=>({}),remove:async()=>({}),confirmActivation:()=>({})};
  const modules={
    './renderer/provider-usable':require('../src/renderer/provider-usable'),
    './voice/service-config':serviceConfig,
    './helpers/revision':require('../src/helpers/revision'),
    './voice/preferences':{...preferences,createVoicePreferences:()=>({get:()=>({...prefs}),set:patch=>{calls.push(['prefs-save',plain(patch)]);prefs={...prefs,...plain(patch)};return {...prefs};},
      migrateRenderer:patch=>{calls.push(['prefs-migrate',plain(patch)]);prefs={...prefs,...plain(patch),rendererMigrated:true};return {...prefs};}})},
    './voice/audio-lease':{createAudioLease:()=>{created.lease=createAudioLease();return created.lease;}},
    './voice/audio-ipc':{createVoiceAudioBridge:input=>(created.local=input,local)},
    './voice/native-realtime':{createNativeRealtime:()=>native},
    './voice/local-audio':{createLocalAudio:input=>(created.localAudio=input,{fixture:'local-audio'})},
    './voice/model-download':{WHISPER_MODEL:{bytes:123},createModelDownload:()=>({inspect:async()=>{},cancel:async()=>{},getState:()=>({})})},
    './voice/whisper':{createWhisper:()=>({fixture:'whisper',transcribe:()=> 'fixture transcript'})},
    './voice/providers/qwen':{createQwenAudio:()=>{calls.push(['qwen-factory']);return {fixture:'qwen'};}},
    './voice/providers/doubao':{createDoubaoAudio:()=>{calls.push(['doubao-factory']);return {fixture:'doubao'};}},
    './voice/providers/openai-compatible':{createOpenAiAudio:()=>({fixture:'compatible'})},
    './voice/providers/minimax':{createMiniMaxAudio:()=>({fixture:'minimax'})},
    './voice/providers/tencent':{createTencentAudio:()=>({fixture:'tencent'})},
    './voice/providers/xfyun':{createXfyunAudio:()=>({fixture:'xfyun'})},
    './voice/online-audio':{createOnlineAudio:input=>(created.online=input,online)},
    './voice/remote-audio':{createRemoteAudio:input=>(created.remote=input,{getPreferences:owner=>(calls.push(['phone-prefs',owner]),{rate:1.5,volume:.4,muted:false}),publish:(owner,event)=>calls.push(['phone-text',owner,event]),cancelAll:async()=>calls.push(['phone-cancel-all']),dispose:async()=>calls.push(['phone-dispose'])})},
    './voice/clones':{createVoiceClones:input=>(created.clones=input,clones)},
    './voice/online-ipc':{registerOnlineVoiceIpc:input=>{created.ipc=input;return registerOnlineVoiceIpc(input);}},
    // 新 surface 依赖：明确替身 + 真实 createPreferenceEffects。
    './voice/surface-main':{...surfaceMain,
      createVoiceSurfaceDesktop:input=>{created.surface=input;return {register(){},show:()=>({shown:false}),hide:()=>({hidden:false}),
        publish:()=>({published:false}),resetPosition:()=>({reset:false}),rendererReady:()=>true,
        preferencesChanged:()=>calls.push(['surface-prefs']),closeOwner:(wc,epoch)=>calls.push(['surface-close',wc&&wc.id,epoch]),
        hotkeyPressed:async()=>({ok:false}),dispose(){},debug:{}};},
      createVoiceErrorReporter:input=>{created.errorReporter=input;return input=>({reported:true});},
      createVoiceHotkey:input=>{created.hotkey=input;return {register:()=>({ok:true,conflict:false,voice:{ok:true,accelerator:''},app:{ok:true,conflict:false}}),dispose(){}};}},
    './voice/error-report':{formatVoiceErrorLine:record=>'fixture voice error '+(record&&record.code)}
  };
  const ctx=vm.createContext({gptWorkbench:false,path,pathToFileURL,__dirname:'/fixture/src',process:{env:{CD_DATA_DIR:'/fixture/cache/data'}},CACHE_DISK:'/fixture/cache',DATA_DIR:'/fixture/cache/data',appPaths:{edgePath:'/fixture/cache/data/tools/tts-venv/bin/edge-tts',modelDirectory:'/fixture/cache/data/voice-models'},
    quitting:false,windows:new Set(windows),rendererEpochs:new WeakMap(windows.map(w=>[w.webContents,0])),microphoneLeases:new Map(),
    liveWindows:()=>windows.filter(w=>ctx.windows.has(w)&&!w.isDestroyed()),BrowserWindow:{fromWebContents:wc=>windows.find(w=>w.webContents===wc)},winOf:e=>windows.find(w=>w.webContents===e.sender),
    ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},require:id=>{assert.ok(modules[id],'Unexpected module '+id);return modules[id];},
    fs:{existsSync:()=>true,statSync:()=>({isDirectory:()=>true}),realpathSync:p=>p},collectSecrets,
    // Main and store share a realm in production; normalize only this isolated VM boundary.
    helpersStore:{loadHelpers:()=>helpers,saveHelpers:value=>{assert.ok(serviceConfig.validVoiceServices(plain(value.voiceServices)));helpers=plain(value);calls.push(['helpers-save']);}},
    config:{remote:{token:'SYNTHETIC-REMOTE-TOKEN'}},voiceSearchConfig:{public:()=>({enabled:false,vendor:'zhipu-coding',hasKey:false}),set:()=>({enabled:false,vendor:'zhipu-coding',hasKey:false})},voiceSearchSettings:()=>({apiKey:''}),
    voices:{closeWindow:async id=>{calls.push(['composer-close',id]);if(options.composerClose)await options.composerClose(id);}},
    shell:{openExternal:async link=>calls.push(['open-link',link])},broadcast:(channel,payload)=>{for(const w of windows)w.webContents.send(channel,payload);},
    voiceHotkey:null,registerHotkey:()=>calls.push(['register-hotkey']),
    screen:{getPrimaryDisplay:()=>({workArea:{x:0,y:0,width:1440,height:900}}),getDisplayMatching:()=>({workArea:{x:0,y:0,width:1440,height:900}})},
    Menu:{buildFromTemplate:()=>({popup(){}})},
    providerQuotaService:{invalidate:()=>calls.push(['quota-invalidate'])},helpersVersion:0,console:{warn:()=>{}}
  });
  vm.runInContext(section('function isMainRenderer(','function panelHandle('),ctx);
  ctx.voiceCommandHandle=ctx.handle;
  vm.runInContext(section('const voiceWindow=','const voiceLauncher='),ctx);
  vm.runInContext(section('const bundledOrInstalled=',"app.setName("),ctx);
  vm.runInContext(section('// Audio stays in the desktop process;','// ---------- 环境检测与安装'),ctx);
  vm.runInContext(section("handle('helpers:get'","handle('helpers:provider-presets'"),ctx);
  const event=i=>({sender:windows[i].webContents,senderFrame:windows[i].webContents.mainFrame});
  return {ctx,calls,sent,handlers,created,windows,online,local,event,helpers:()=>helpers,prefs:()=>prefs,setHelpers:value=>helpers=value,
    invoke:(name,payload,i=0)=>{const route=handlers.get(name);assert.equal(typeof route,'function',name);if(name==='voice-online:save-services'&&!Object.hasOwn(payload||{},'expectedRevision'))payload={...payload,expectedRevision:crypto.createHash('sha256').update(JSON.stringify(helpers.voiceServices??null)).digest('hex')};return route(event(i),payload);},
    services:vm.runInContext('({voiceOnline,voiceOnlineIpc,voiceAudio,voiceNative,closeVoiceAudioOwner})',ctx)};
}
test('ordinary helpers IPC strips new private branch and cannot clear or replace it on old settings saves',async()=>{
  const h=fixture(),before=plain(h.helpers().voiceServices);assert.equal(h.calls.some(x=>x[0]==='helpers-save'),false,'startup must not rewrite credentials');
  const visible=await h.invoke('helpers:get');assert.equal(visible.voiceServices,undefined);assert.equal(visible.providers[0].apiKey,'SYNTHETIC-OLD-KEY');
  const result=await h.invoke('helpers:save',{...visible,enabled:true,providers:[],voiceServices:{version:1,services:[]}});
  assert.equal(result.voiceServices,undefined);assert.deepEqual(h.helpers().voiceServices,before);assert.equal(h.helpers().enabled,true);assert.equal(h.ctx.helpersVersion,1);
});
test('ordinary helpers IPC rejects a stale desktop settings snapshot',async()=>{
  const h=fixture(),a=await h.invoke('helpers:get'),b=await h.invoke('helpers:get');await h.invoke('helpers:save',{...b,enabled:true});assert.throws(()=>h.invoke('helpers:save',{...a,providers:[]}),/已变化/);assert.equal(h.helpers().enabled,true);
});
test('online services share the local lease, use latest raw configuration and keep keys inside main',()=>{
  const h=fixture();assert.equal(h.created.local.claim,h.created.online.claim);assert.equal(h.created.ipc.claim,h.created.online.claim);
  const release=h.created.local.claim('desktop:12');assert.throws(()=>h.created.ipc.claim('desktop:12'),{code:'VOICE_BUSY'});release();h.created.online.claim('desktop:12')();
  assert.equal(h.created.clones.directory,'/fixture/cache/data/voice-clone-operations');assert.equal(h.created.online.localAudio.fixture,'local-audio');assert.equal(h.created.online.whisper.transcribe(),'fixture transcript');
  vm.runInContext("voiceWhisper={transcribe:()=> 'installed transcript'}",h.ctx);assert.equal(h.created.online.whisper.transcribe(),'installed transcript');
  const next=plain(h.helpers());next.voiceServices.services[0].auth.apiKey='SYNTHETIC-ROTATED';h.setHelpers(next);
  assert.equal(h.created.online.getServices().find(s=>s.id==='voice-fixture').auth.apiKey,'SYNTHETIC-ROTATED');assert.equal(h.created.clones.getServices()[0].auth.apiKey,'SYNTHETIC-ROTATED');assert.ok(h.created.online.getSecrets().includes('SYNTHETIC-ROTATED'));assert.ok(h.created.online.getSecrets().includes('SYNTHETIC-REMOTE-TOKEN'));
  h.created.online.onText('desktop:27',{requestId:crypto.randomUUID(),text:'安全文字',final:false});assert.equal(h.sent.at(-1).id,27);assert.equal(h.sent.at(-1).channel,'voice-online:event');
  const count=h.sent.length;h.ctx.windows.delete(h.windows[1]);h.created.online.onText('desktop:27',{text:'迟到'});assert.equal(h.sent.length,count);
});
test('phone audio preferences and events remain separate and only service edits cancel every owner',async()=>{
  const h=fixture();assert.equal(h.created.online.getPreferences('phone:one').rate,1.5);assert.equal(h.created.online.getPreferences('desktop:12').rate,1);
  h.created.online.onText('phone:one',{text:'手机文字'});assert.ok(h.calls.some(x=>x[0]==='phone-text'));assert.equal(h.sent.length,0);
  await h.created.local.onPreferences({...h.prefs(),engine:'mac'},{engine:'mac'});assert.equal(h.calls.some(x=>x[0]==='phone-cancel-all'),false);
  await h.invoke('voice-online:save-services',{services:[{id:'voice-fixture',enabled:false}]});assert.ok(h.calls.some(x=>x[0]==='phone-cancel-all'));
});
test('clone updates re-read and atomically preserve the complete latest helpers document',()=>{
  const h=fixture(),next=plain(h.helpers());next.providers=[{id:'fresh',apiKey:'SYNTHETIC-LATEST-KEY'}];next.customMcp=[{id:'fresh-custom'}];h.setHelpers(next);
  h.created.clones.updateServices(services=>services.map(s=>({...s,clonedVoices:[{id:'fixture-clone',targetModel:s.ttsModel,status:'ready',billingMode:'standard',billingStatus:'unknown'}]})));
  assert.deepEqual(h.helpers().providers,next.providers);assert.deepEqual(h.helpers().customMcp,next.customMcp);assert.equal(h.helpers().voiceServices.services[0].clonedVoices.length,1);
  assert.throws(()=>h.created.clones.updateServices(()=>[{id:'invalid'}]));assert.equal(h.helpers().voiceServices.services[0].clonedVoices.length,1);
});
test('only explicit newly enabled saves select online defaults and broadcasts expose no service credentials',async()=>{
  const h=fixture();assert.equal(h.prefs().engine,'edge');assert.equal(h.calls.some(x=>x[0]==='prefs-save'),false);
  await h.invoke('voice-online:save-services',{services:[{id:'voice-fixture',enabled:false}]});
  await h.invoke('voice-online:save-services',{services:[{id:'voice-fixture',enabled:true}]});
  assert.equal(h.prefs().engine,'online');assert.equal(h.prefs().asrServiceId,'voice-fixture');
  const events=h.sent.filter(x=>x.channel==='voice-audio:event'&&x.payload.kind==='services-changed');assert.ok(events.some(x=>x.id===12)&&events.some(x=>x.id===27));assert.doesNotMatch(JSON.stringify(events),/SYNTHETIC|apiKey|auth/);
  await h.created.local.onPreferences({...h.prefs(),engine:'mac'},{engine:'mac'});assert.ok(h.calls.some(x=>x[0]==='online-cancel-all'));
  // 新契约：volume/rate 等所有设置改动都广播同步（两窗口各一条 preferences-changed），但绝不取消进行中的朗读。
  const count=h.sent.length,cancelCount=h.calls.filter(x=>x[0]==='online-cancel-all').length;await h.created.local.onPreferences({...h.prefs(),volume:0.4,rate:1.2},{volume:0.4,rate:1.2});
  assert.equal(h.sent.length,count+2);assert.equal(h.sent.at(-1).channel,'voice-audio:event');assert.deepEqual(h.sent.at(-1).payload,{kind:'preferences-changed'});
  assert.ok(h.sent.slice(count).every(x=>x.id===12||x.id===27));
  assert.equal(h.calls.filter(x=>x[0]==='online-cancel-all').length,cancelCount);
});
test('ASR main hook requires the current orb microphone lease and awaits composer shutdown',async()=>{
  let closeCount=0;const gate=deferred(),h=fixture({composerClose:()=>++closeCount===2?gate.promise:undefined});
  assert.equal((await h.invoke('voice-online:asr-start',{requestId:crypto.randomUUID()})).code,'VOICE_AUDIO_CANCELLED');
  assert.equal((await h.invoke('voice-audio:begin-listening')).ready,true);
  const pending=h.invoke('voice-online:asr-start',{requestId:crypto.randomUUID()});await tick();assert.equal(h.calls.some(x=>x[0]==='asr'),false);
  h.ctx.microphoneLeases.set(12,{kind:'composer'});gate.resolve();assert.equal((await pending).code,'VOICE_AUDIO_CANCELLED');assert.equal(h.calls.some(x=>x[0]==='asr'),false);
  h.ctx.microphoneLeases.set(12,{kind:'orb'});assert.ok(!(await h.invoke('voice-online:asr-start',{requestId:crypto.randomUUID()})).error);assert.equal(h.calls.find(x=>x[0]==='asr')[1],'desktop:12');
});
test('online routes use the actual trusted main renderer guard for every action',()=>{
  const h=fixture(),entries=[...h.handlers].filter(([name])=>name.startsWith('voice-online:'));
  const expected=[
    'voice-online:services','voice-online:save-services','voice-online:search-settings','voice-online:search-save','voice-online:voices',
    'voice-online:asr-start','voice-online:asr-chunk','voice-online:asr-finish',
    'voice-online:tts-start','voice-online:tts-read','voice-online:cancel',
    'voice-online:clone-list','voice-online:clone-create','voice-online:clone-refresh',
    'voice-online:clone-preview','voice-online:clone-remove','voice-online:clone-activate','voice-online:console'
  ];
  assert.deepEqual(entries.map(([name])=>name).sort(),expected.sort());
  for(const [,route] of entries){assert.throws(()=>route({...h.event(0),senderFrame:{}}),/权限/);assert.throws(()=>route({sender:{},senderFrame:{}}),/权限/);}
  h.windows[0].webContents.getURL=()=> 'https://untrusted.invalid';for(const [,route] of entries)assert.throws(()=>route(h.event(0)),/权限/);
});
test('audio preference changes cancel a preparing online microphone start before it can reach the provider',async()=>{
  let closes=0;const gate=deferred(),h=fixture({composerClose:()=>++closes===2?gate.promise:undefined});
  await h.invoke('voice-audio:begin-listening');const start=h.invoke('voice-online:asr-start',{requestId:crypto.randomUUID()});await tick();
  const change=h.created.local.onPreferences({...h.prefs(),recognition:'mac'},{recognition:'mac'});gate.resolve();await change;
  assert.equal((await start).code,'VOICE_AUDIO_CANCELLED');assert.equal(h.calls.some(x=>x[0]==='asr'),false);
});
test('owner cleanup awaits online clone cancellation as well as local and native jobs',async()=>{
  const gate=deferred();let signal;const h=fixture({cloneCreate:async input=>{signal=input.signal;await gate.promise;return {status:'unknown'};}});
  const pending=h.invoke('voice-online:clone-create',{serviceId:'voice-fixture',audio:new Uint8Array([1]),consent:true,uploadConsent:true,chargesAccepted:true});await tick();
  let done=false;const closing=h.services.closeVoiceAudioOwner('desktop:12').then(result=>(done=true,result));await tick();assert.equal(signal.aborted,true);assert.equal(done,false);
  gate.resolve();assert.equal((await closing).closed,true);await pending;assert.ok(h.calls.some(x=>x[0]==='local-close'&&x[1]==='desktop:12'));assert.ok(h.calls.some(x=>x[0]==='native-close'&&x[1]==='desktop:12'));
});
test('legacy microphone takeover waits for online cleanup and refuses an unconfirmed online shutdown',async()=>{
  for(const fails of [false,true]){
    const gate=deferred(),h=fixture({onlineClose:async()=>{await gate.promise;if(fails)throw Error('synthetic-cleanup-failure');}});
    h.ctx.config={voiceLocale:'zh-CN'};h.ctx.voices.start=()=>{h.calls.push(['composer-start']);return true;};h.ctx.voices.stop=()=>{};
    vm.runInContext(section("handle('voice:start'",'// Independent voice chat'),h.ctx);
    const pending=h.invoke('voice:start');await tick();assert.equal(h.calls.some(x=>x[0]==='composer-start'),false);assert.ok(h.sent.some(x=>x.channel==='voice-audio:event'&&x.payload.kind==='external-stop'));
    gate.resolve();assert.equal(await pending,!fails);assert.equal(h.calls.some(x=>x[0]==='composer-start'),!fails);
  }
});
