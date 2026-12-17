'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),base=(process.env.CD_TEST_TMP || require('node:os').tmpdir());
if(!process.versions.electron){
  const test=require('node:test'),scratch=fs.mkdtempSync(path.join(base,'voice-wake-ui-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),TMPDIR:scratch,XDG_CACHE_HOME:scratch};delete env.ELECTRON_RUN_AS_NODE;
  const result=spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:90000}),line=result.stdout?.split('\n').find(v=>v.startsWith('WAKE_UI_RESULTS='));
  test('wake UI runs offline with isolated storage and no real audio devices',()=>{assert.equal(result.error,undefined,result.stderr);assert.equal(result.status,0,result.stdout+'\n'+result.stderr);assert.ok(line);});
  for(const item of line?JSON.parse(line.slice(16)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
  const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_DATA_DIR;if(!scratch?.startsWith(base+'/'))throw Error('Isolated data required');
  app.setPath('userData',scratch);app.setPath('sessionData',scratch);app.setPath('crashDumps',path.join(scratch,'crashes'));setTimeout(()=>app.exit(1),80000).unref();
  app.whenReady().then(async()=>{session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!d.url.startsWith('data:')}));session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));
    const win=new BrowserWindow({show:false,width:1280,height:900,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});
    try{await win.loadURL('data:text/html,<html><body></body></html>');console.log('WAKE_UI_RESULTS='+JSON.stringify(await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)})`)));app.exit(0);}catch(e){console.error(e);app.exit(1);}
  });
}
async function checks(root){
  const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),results=[];
  const tick=()=>new Promise(r=>setTimeout(r,0)),defer=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});promise.catch(()=>{});return {promise,resolve,reject};};
  async function until(fn){for(let i=0;i<200;i++){if(fn())return;await new Promise(r=>setTimeout(r,5));}throw Error('Synthetic wake transition timed out');}
  async function check(name,run,{recognition='mac',muted=false,interruptSpeech=false}={}){
    const frame=document.createElement('iframe');frame.style.cssText='width:1280px;height:900px';document.body.append(frame);const w=frame.contentWindow,d=w.document;
    Object.defineProperty(w.crypto,'randomUUID',{value:crypto.randomUUID});w.confirm=()=>true;w.fetch=()=>{throw Error('Network forbidden');};w.AudioContext=()=>{throw Error('Real audio forbidden');};
    const calls=[],errors=[],active=new Set(),activityKinds=new Map(),handlers=new Map(),plays=[];let grantGate=null,cancelGate=null,micGate=null,resumeGate=null,mediaOptions,media,synthesisGate=null,wakeResponse=null,wakeSettingsResponse=null,allowWakeAck=true;
    w.addEventListener('unhandledrejection',e=>{errors.push(String(e.reason));e.preventDefault();});
    const settings={enabled:true,word:'贾维斯',sensitivity:'normal',greeting:'你好，需要什么帮忙？',voiceCommandsEnabled:false};
    const state={id:crypto.randomUUID(),cwd:'/fixture',phase:'idle',modelKey:'ext:fixture/chat',models:[{key:'ext:fixture/chat',name:'合成模型',providerName:'测试'}],messages:[],plan:null,permissionMode:'default',selectedPaths:[]};
    const prefs={recognition,engine:'edge',voice:'Fixture',fallbackVoice:'Fixture',rate:1,volume:.7,muted,autoSend:false,interruptSpeech,silenceMs:1800,asrServiceId:'fixture',ttsServiceId:'fixture'};
    const record=(method,payload)=>calls.push({method,payload});
    const api={voiceWakeState:async()=>wakeResponse??({phase:'standby',settings:{...settings},activityCount:active.size}),voiceWakeSettings:async({patch})=>{record('wake-settings',patch);Object.assign(settings,patch);return wakeSettingsResponse??{phase:settings.enabled?'standby':'disabled',settings:{...settings}};},
      voiceWakeActivity:async input=>{record('activity',input);if(input.active){if(grantGate)await grantGate.promise;const old=activityKinds.get(input.kind);if(old)active.delete(old);activityKinds.set(input.kind,input.id);active.add(input.id);}else{if(!active.delete(input.id))return false;if(activityKinds.get(input.kind)===input.id)activityKinds.delete(input.kind);}return true;},voiceWakeAck:async input=>{calls.push({method:'ack',payload:input,activeCount:active.size});return allowWakeAck&&settings.enabled;},
      voiceAudioStatus:async()=>({preferences:{...prefs},whisperAvailable:true,download:{phase:'ready'}}),voiceOnlineServices:async()=>({services:[]}),voiceAudioVoices:async()=>[],
      voiceAudioPreferences:async({patch})=>Object.assign(prefs,patch),voiceAudioBeginListening:async()=>({ready:true}),voiceAudioPrepare:async({text})=>({sentences:[text]}),
      voiceAudioSynthesize:async input=>{record('synthesize',input);return synthesisGate?await synthesisGate.promise:{bytes:new w.Uint8Array([82,73,70,70]),mime:'audio/wav',engine:input.engine};},
      voiceAudioCancel:async input=>{record('audio-cancel',input);if(cancelGate)await cancelGate.promise;return true;},voiceAudioRealtimeStart:async input=>{record('native-start',input);return true;},voiceAudioRealtimeStop:async()=>({text:'合成转写'}),voiceAudioTranscribe:async()=>({text:'合成转写'}),
      voiceChatState:async()=>state,voiceChatHistory:async()=>[],voiceChatStart:async()=>state,voiceChatCancel:async()=>{record('chat-cancel');return state;},voiceChatEnd:async()=>{record('chat-end');return {phase:'closed'};},voiceChatSend:async input=>{record('chat-send',input);return state;},
      voiceChatPause:async()=>{record('chat-pause');return {...state,phase:'paused'};},voiceChatResume:async()=>{record('chat-resume');if(resumeGate)await resumeGate.promise;return {...state,phase:'idle'};},
      getProviderQuota:async()=>({kind:'unsupported'}),onVoiceChatState:fn=>(handlers.set('chat',fn),()=>{}),onVoiceAudioEvent:fn=>(handlers.set('audio',fn),()=>{})};
    w.VoiceOrb={create:()=>({set(){},pulse(){},dispose(){}})};w.VoiceServices={create:()=>({stop:async()=>{},dispose(){},refresh:async()=>{}})};
    w.VoiceOnlineClient={create:()=>({cancel:async()=>{},dispose:async()=>{},startRecognition:async()=>{record('online-start');return {onChunk(){}};},finishRecognition:async()=>({text:'合成转写'}),speakSentence:async input=>{input.onStart?.();return {};}})};
    w.VoiceMedia={create:options=>{mediaOptions=options;media={microphone:false,playing:false,async startMicrophone(input){record('mic-start',input);if(micGate)await micGate.promise;this.microphone=true;},stopMicrophone(){this.microphone=false;record('mic-stop');return {audio:new w.Uint8Array([1,2]),rms:.1,durationMs:1500};},cancelMicrophone(){this.microphone=false;record('mic-cancel');},
      play(input){record('play',input);this.playing=true;const gate=defer();plays.push(gate);input.onStart?.();return gate.promise.finally(()=>this.playing=false);},stopPlayback(){this.playing=false;for(const gate of plays)gate.resolve();record('play-stop');},setVolume(){},dispose(){this.cancelMicrophone();this.stopPlayback();}};return media;}};
    for(const name of ['styles.css','voice.css']){const style=d.createElement('style');style.textContent=fs.readFileSync(path.join(root,'src/renderer',name),'utf8');d.head.append(style);}
    for(const name of ['voice-barge.js','voice-flow.js','voice-reply-stream.js','voice-panel.js'])w.eval('(function(module,exports,require){'+fs.readFileSync(path.join(root,'src/renderer',name),'utf8')+'\n})(undefined,undefined,undefined);');
    const panel=w.VoicePanel.create({api,getWorkspace:()=>'/fixture'}),button=text=>[...d.querySelectorAll('button')].find(n=>n.textContent.trim()===text),input=label=>d.querySelector('[aria-label="'+label+'"]'),count=method=>calls.filter(c=>c.method===method).length;
    const h={w,d,api,panel,calls,active,plays,media:()=>media,button,input,count,settings,until,tick,emitAudio:value=>handlers.get('audio')?.(value),emitChat:value=>handlers.get('chat')?.(value),setWakeResponse:value=>wakeResponse=value,setWakeSettingsResponse:value=>wakeSettingsResponse=value,setAckAllowed:value=>allowWakeAck=value,error:error=>mediaOptions.onError(error),level:rms=>mediaOptions.onLevel({source:'microphone',rms,level:rms,spectrum:0}),wake:()=>({type:'wake',wakeId:crypto.randomUUID(),settings:{...settings},greeting:settings.greeting}),blockGrant:()=>grantGate=defer(),blockCancel:()=>cancelGate=defer(),blockMic:()=>micGate=defer(),blockResume:()=>resumeGate=defer(),blockSynthesis:()=>synthesisGate=defer(),stage:name=>calls.filter(c=>c.method==='ack'&&c.payload.stage===name)};
    try{await run(h);await tick();assert.deepEqual(errors,[]);results.push({name});}catch(e){results.push({name,error:e.stack});}finally{grantGate?.resolve();cancelGate?.resolve();micGate?.resolve();resumeGate?.resolve();synthesisGate?.resolve({bytes:new w.Uint8Array(4),mime:'audio/wav'});panel.dispose();await tick();frame.remove();}
  }
  async function pausePanel(h){
    await h.panel.open();h.d.querySelector('.voice-orb-hit').dispatchEvent(new h.w.MouseEvent('contextmenu',{bubbles:true}));h.button('暂停').click();await h.until(()=>h.count('chat-pause')===1);assert.equal(h.d.querySelector('.voice-status').textContent,'已暂停');
  }
  await check('a valid wake resumes a visible paused chat, finishes greeting, then listens without losing its draft',async h=>{
    await pausePanel(h);const draft=h.input('待发送的文字');draft.value='尚未发送的原草稿';draft.dispatchEvent(new h.w.Event('input'));
    const event=h.wake(),opening=h.panel.wake(event);await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.plays.length===2);assert.equal(h.count('mic-start'),0);h.plays[1].resolve();await opening;
    assert.equal(h.count('chat-resume'),1);assert.equal(h.stage('greeting-ended').length,1);assert.equal(h.stage('listening').length,1);assert.equal(h.count('native-start'),1);assert.equal(h.d.querySelector('.voice-status').textContent,'在听');assert.equal(h.count('wake-settings'),0);assert.equal(h.count('chat-send'),0);
    await h.panel.wake(event);assert.equal(h.count('chat-resume'),1);assert.equal(h.count('native-start'),1);await h.panel.sleep({wakeId:event.wakeId});assert.equal(draft.value,'尚未发送的原草稿');assert.equal(h.active.size,0);
  });
  await check('muted wake resumes a paused round using the selected online recognizer without enabling sound',async h=>{
    await pausePanel(h);await h.panel.wake(h.wake());assert.equal(h.count('chat-resume'),1);assert.equal(h.count('online-start'),1);assert.equal(h.stage('listening').length,1);assert.equal(h.plays.length,0);assert.equal(h.count('wake-settings'),0);
  },{muted:true,recognition:'online'});
  for(const stage of ['chime','synthesis','greeting','resume'])await check('menu pause during wake '+stage+' releases standby, retains the draft and ignores late work',async h=>{
    if(stage==='resume')await pausePanel(h);else await h.panel.open();
    const draft=h.input('待发送的文字');draft.value='保留暂停前的草稿';draft.dispatchEvent(new h.w.Event('input'));
    const beforePause=h.count('chat-pause'),resume=stage==='resume'?h.blockResume():null,synthesis=stage==='synthesis'?h.blockSynthesis():null,event=h.wake(),opening=h.panel.wake(event);
    if(stage==='resume')await h.until(()=>h.count('chat-resume')===1);
    else{await h.until(()=>h.plays.length===1);if(stage!=='chime'){h.plays[0].resolve();await h.until(()=>stage==='synthesis'?h.count('synthesize')===1:h.plays.length===2);}}
    const cleanup=h.blockCancel();h.d.querySelector('.voice-orb-hit').dispatchEvent(new h.w.MouseEvent('contextmenu',{bubbles:true}));const pause=h.button('暂停');assert.ok(pause,'An active wake must offer pause even while the prior paused chat is resuming');pause.click();await h.tick();
    assert.equal(h.stage('released').length,0,'Standby must wait for owned audio cleanup');cleanup.resolve();await h.until(()=>h.count('chat-pause')===beforePause+1);assert.equal(h.stage('released').length,1,'Menu pause must release the current wake before completing');
    resume?.resolve();synthesis?.resolve({bytes:new h.w.Uint8Array(4),mime:'audio/wav'});await opening;
    assert.equal(h.stage('released').length,1);assert.equal(h.stage('greeting-ended').length,0);assert.equal(h.stage('listening').length,0);assert.equal(h.count('mic-start'),0);assert.equal(h.media().playing,false);assert.equal(h.active.size,0);assert.equal(h.d.querySelector('.voice-status').textContent,'已暂停');assert.equal(draft.value,'保留暂停前的草稿');assert.equal(h.settings.enabled,true);assert.equal(h.count('wake-settings'),0);assert.equal(h.count('chat-send'),0);
    assert.equal(h.plays.length,stage==='resume'?0:stage==='greeting'?2:1);
    const pausedCount=h.count('chat-pause');await h.panel.sleep({wakeId:event.wakeId});assert.equal(h.count('chat-pause'),pausedCount);assert.equal(h.stage('released').length,1);
  });
  for(const ending of ['sleep','end'])await check('a late paused-chat resume after '+ending+' cannot restart sound or microphone',async h=>{
    await pausePanel(h);const gate=h.blockResume(),event=h.wake(),opening=h.panel.wake(event);await h.until(()=>h.count('chat-resume')===1);
    if(ending==='sleep')await h.panel.sleep({wakeId:event.wakeId});else{h.button('结束').click();await h.until(()=>h.count('chat-end')===1);}
    gate.resolve();await opening;assert.equal(h.count('mic-start'),0);assert.equal(h.count('synthesize'),0);assert.equal(h.plays.length,0);assert.equal(h.stage('listening').length,0);assert.equal(h.active.size,0);
    h.setAckAllowed(false);await h.panel.wake(event);assert.equal(h.count('chat-resume'),1);assert.equal(h.count('mic-start'),0);
  },{muted:true});
  await check('a paused chat does not resume when standby is disabled and the stale wake is rejected',async h=>{
    await pausePanel(h);const stale=h.wake(),enabled=h.input('启用贾维斯唤醒');enabled.checked=false;enabled.dispatchEvent(new h.w.Event('change'));await h.until(()=>h.count('wake-settings')===1&&!enabled.disabled);
    await h.panel.wake(stale);assert.equal(h.count('chat-resume'),0);assert.equal(h.count('mic-start'),0);assert.equal(h.plays.length,0);assert.equal(enabled.checked,false);assert.equal(h.d.querySelector('.voice-status').textContent,'已暂停');
  },{muted:true});
  await check('wake waits for the local chime and Mac greeting to end before starting the selected recognition',async h=>{
    assert.equal(typeof h.panel.wake,'function');const event=h.wake(),opening=h.panel.wake(event);await h.until(()=>h.plays.length===1);assert.equal(h.count('mic-start'),0);assert.equal(h.stage('ready').length,1);
    assert.equal(h.calls.find(c=>c.method==='play').payload.mime,'audio/wav');h.plays[0].resolve();await h.until(()=>h.plays.length===2);assert.equal(h.calls.find(c=>c.method==='synthesize').payload.engine,'mac');assert.equal(h.count('mic-start'),0);h.plays[1].resolve();await opening;
    assert.equal(h.count('mic-start'),1);assert.equal(h.count('native-start'),1);assert.equal(h.stage('greeting-ended').length,1);assert.equal(h.stage('listening').length,1);assert.equal(h.d.querySelector('.voice-root').dataset.collapsed,'false');assert.ok(h.active.size>0);
    h.level(.001);assert.equal(h.stage('speech').length,0);for(let i=0;i<3;i++)h.level(.04);await h.tick();assert.equal(h.stage('speech').length,1);
  });
  await check('sleep cancels greeting, preserves drafts, waits cleanup and ignores its late result',async h=>{
    assert.equal(typeof h.panel.sleep,'function');await h.panel.open();const draft=h.input('待发送的文字');draft.value='保留这份草稿';const event=h.wake(),opening=h.panel.wake(event);await h.until(()=>h.plays.length===1);h.plays[0].resolve();const synthesis=h.blockSynthesis();await h.until(()=>h.count('synthesize')===1);
    const cleanup=h.blockCancel(),sleeping=h.panel.sleep({type:'sleep',wakeId:event.wakeId,reason:'no-speech'});await h.tick();assert.equal(h.stage('released').length,0);assert.equal(h.count('mic-start'),0);cleanup.resolve();await sleeping;synthesis.resolve({bytes:new h.w.Uint8Array(4),mime:'audio/wav'});await opening;
    assert.equal(h.stage('released').length,1);assert.equal(h.active.size,0);assert.equal(h.count('mic-start'),0);assert.equal(draft.value,'保留这份草稿');assert.equal(h.d.querySelector('.voice-root').dataset.collapsed,'true');assert.equal(h.count('chat-end'),0);
  });
  await check('manual microphone use awaits an activity grant and releases its exact token on cancellation',async h=>{
    await h.panel.open();const gate=h.blockGrant();h.button('开始说话').click();await h.until(()=>h.calls.some(c=>c.method==='activity'&&c.payload.active));assert.equal(h.count('mic-start'),0);h.button('说完了')?.click();gate.resolve();await h.tick();await h.tick();
    await h.panel.sleep({type:'sleep'});assert.equal(h.active.size,0);for(const call of h.calls.filter(c=>c.method==='activity'&&c.payload.active))assert.ok(h.calls.some(c=>c.method==='activity'&&!c.payload.active&&c.payload.id===call.payload.id));
  });
  await check('late microphone acquisition is released before sleep acknowledges released',async h=>{
    const event=h.wake(),gate=h.blockMic(),opening=h.panel.wake(event);await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.plays.length===2);h.plays[1].resolve();await h.until(()=>h.count('mic-start')===1);const sleeping=h.panel.sleep({type:'sleep',wakeId:event.wakeId});await h.tick();assert.equal(h.stage('released').length,0);gate.resolve();await Promise.all([opening,sleeping]);assert.equal(h.media().microphone,false);assert.equal(h.active.size,0);assert.equal(h.stage('released').length,1);
  });
  await check('wake settings round-trip through their own API and show truthful standby and unavailable states',async h=>{
    await h.panel.open();const enabled=h.input('启用贾维斯唤醒');assert.ok(enabled);assert.equal(enabled.checked,true);enabled.checked=false;enabled.dispatchEvent(new h.w.Event('change'));await h.until(()=>h.count('wake-settings')===1);assert.deepEqual(JSON.parse(JSON.stringify(h.calls.find(c=>c.method==='wake-settings').payload)),{enabled:false});
    h.panel.setWakeState({phase:'error',settings:h.settings,error:'本机关键词模型未就绪'});assert.match(h.d.querySelector('.voice-wake-status').textContent,/不可用/);assert.match(h.d.querySelector('.voice-wake-status').textContent,/本机/);assert.equal(h.count('mic-start'),0);
  });
  for(const [code,message]of [['VOICE_WAKE_PERMISSION','请在系统设置中允许麦克风权限'],['VOICE_WAKE_STREAM','本机唤醒音频流已中断']])await check('opening with a valid '+code+' state shows its fixed message and keeps manual recording available',async h=>{
    h.setWakeResponse({phase:'error',settings:{...h.settings},error:{code,message,detail:'synthetic-private-diagnostic'}});await h.panel.open();
    assert.equal(h.d.querySelector('.voice-wake-settings').dataset.phase,'error');assert.match(h.d.querySelector('.voice-wake-status').textContent,new RegExp(message));assert.doesNotMatch(h.d.body.textContent,/\[object Object\]|synthetic-private-diagnostic/);assert.equal(h.input('启用贾维斯唤醒').checked,true);assert.equal(h.input('聊天模型').value,'ext:fixture/chat');assert.equal(h.count('mic-start'),0);
    h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);assert.equal(h.count('mic-start'),1);assert.equal(h.count('chat-send'),0);
  });
  await check('a settings retry returning a valid wake fault updates status without throwing an object error',async h=>{
    await h.panel.open();h.setWakeSettingsResponse({phase:'error',settings:{...h.settings,sensitivity:'high'},error:{code:'VOICE_WAKE_STREAM',message:'本机唤醒音频流已中断'}});const sensitivity=h.input('唤醒灵敏度');sensitivity.value='high';sensitivity.dispatchEvent(new h.w.Event('change'));await h.until(()=>h.count('wake-settings')===1&&!sensitivity.disabled);
    assert.equal(h.d.querySelector('.voice-wake-settings').dataset.phase,'error');assert.match(h.d.querySelector('.voice-wake-status').textContent,/本机唤醒音频流已中断/);assert.doesNotMatch(h.d.body.textContent,/\[object Object\]/);assert.equal(sensitivity.value,'high');
  });
  await check('real wake IPC failures are still rejected rather than accepted as fault state',async h=>{
    h.setWakeResponse({error:'语音窗口已变化，请重新打开语音面板',code:'VOICE_WAKE_OWNER'});await h.panel.open();assert.match(h.d.querySelector('.voice-notice').textContent,/语音窗口已变化/);assert.notEqual(h.d.querySelector('.voice-wake-settings').dataset.phase,'standby');assert.equal(h.count('mic-start'),0);
  });
  await check('an object error without the wake state contract is rejected without exposing diagnostic fields',async h=>{
    h.setWakeResponse({error:{code:'VOICE_WAKE_FAILED',message:'synthetic-private-diagnostic'}});await h.panel.open();assert.match(h.d.querySelector('.voice-notice').textContent,/本机唤醒状态暂时无法读取/);assert.doesNotMatch(h.d.body.textContent,/\[object Object\]|synthetic-private-diagnostic/);assert.equal(h.count('mic-start'),0);
  });
  await check('duplicate wake and stale sleep events cannot interrupt the current wake round',async h=>{
    const event=h.wake(),opening=h.panel.wake(event);await h.until(()=>h.plays.length===1);await h.panel.wake(event);await h.panel.sleep({wakeId:crypto.randomUUID()});assert.equal(h.stage('released').length,0);h.plays[0].resolve();await h.until(()=>h.plays.length===2);h.plays[1].resolve();await opening;assert.equal(h.count('synthesize'),1);assert.equal(h.count('mic-start'),1);await h.panel.sleep({wakeId:event.wakeId});assert.equal(h.stage('released').length,1);
  });
  await check('editing a draft during a delayed wake greeting cancels its late sound and automatic recording',async h=>{
    const synthesis=h.blockSynthesis(),event=h.wake(),opening=h.panel.wake(event);await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('synthesize')===1);
    const draft=h.input('待发送的文字');draft.value='手写的新内容';draft.dispatchEvent(new h.w.Event('input'));await h.tick();synthesis.resolve({bytes:new h.w.Uint8Array(4),mime:'audio/wav'});await h.tick();
    assert.equal(h.plays.length,1);assert.equal(h.count('mic-start'),0);assert.equal(draft.value,'手写的新内容');await opening;assert.equal(h.active.size,0);
  });
  await check('native capture is cancelled by its own request ID before activity and wake release',async h=>{
    const event=h.wake(),opening=h.panel.wake(event);await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.plays.length===2);h.plays[1].resolve();await opening;
    assert.equal(h.calls.filter(c=>c.method==='activity'&&c.payload.active&&c.payload.kind==='microphone').length,1,'Browser meter and native recognizer must share the controller kind slot');
    const id=h.calls.find(c=>c.method==='native-start').payload.requestId,gate=h.blockCancel(),sleeping=h.panel.sleep({wakeId:event.wakeId});await h.tick();assert.equal(h.stage('released').length,0);assert.ok(h.active.size>0);
    assert.equal(h.calls.filter(c=>c.method==='audio-cancel').at(-1).payload.requestId,id);gate.resolve();await sleeping;assert.equal(h.active.size,0);assert.equal(h.stage('released').length,1);
  });
  await check('a refused activity grant prevents any microphone from starting',async h=>{
    await h.panel.open();const gate=h.blockGrant();h.button('开始说话').click();await h.until(()=>h.calls.some(c=>c.method==='activity'&&c.payload.active));gate.reject(Error('活动未获准'));await h.tick();await h.tick();assert.equal(h.count('mic-start'),0);
  });
  await check('muted wake skips all sound and preserves the configured online recognition choice',async h=>{
    await h.panel.wake(h.wake());assert.equal(h.plays.length,0);assert.equal(h.count('synthesize'),0);assert.equal(h.count('online-start'),1);assert.equal(h.count('mic-start'),1);assert.equal(h.stage('greeting-ended').length,1);assert.equal(h.stage('listening').length,1);
  },{muted:true,recognition:'online'});
  await check('manual preview holds a playback token until the actual playback promise completes',async h=>{
    await h.panel.open();await h.until(()=>!h.button('试听这个声音').disabled);h.button('试听这个声音').click();await h.until(()=>h.plays.length===1);assert.ok(h.calls.some(c=>c.method==='activity'&&c.payload.kind==='playback'&&c.payload.active));assert.equal(h.active.size,1);
    h.plays[0].resolve();await h.until(()=>h.active.size===0);assert.equal(h.count('mic-start'),0);
  });
  await check('playback completion releases its monitoring microphone and the next sentence can monitor again',async h=>{
    await h.panel.open();await h.until(()=>!h.button('试听这个声音').disabled);h.button('试听这个声音').click();await h.until(()=>h.count('mic-start')===1);assert.equal(h.active.size,2);h.plays[0].resolve();await h.until(()=>h.active.size===0);assert.equal(h.media().microphone,false);
    h.button('试听这个声音').click();await h.until(()=>h.count('mic-start')===2);h.plays[1].resolve();await h.until(()=>h.active.size===0);
  },{interruptSpeech:true});
  await check('an explicitly empty greeting plays only the short chime before listening',async h=>{
    h.settings.greeting='';const opening=h.panel.wake(h.wake());await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.tick();await h.tick();assert.equal(h.count('synthesize'),0);await opening;assert.equal(h.count('mic-start'),1);
  });
  await check('a missing Whisper model after wake releases standby instead of waiting forever for listening',async h=>{
    h.api.voiceAudioStatus=async()=>({preferences:{recognition:'whisper',engine:'mac',volume:1,muted:true},whisperAvailable:false,download:{phase:'missing'}});
    await h.panel.wake(h.wake());assert.equal(h.stage('released').length,1);assert.equal(h.active.size,0);assert.equal(h.count('mic-start'),0);assert.match(h.d.querySelector('.voice-notice').textContent,/本机引擎/);
  },{muted:true,recognition:'whisper'});
  await check('a failed native microphone after wake releases all activity and preserves the error notice',async h=>{
    h.api.voiceAudioRealtimeStart=async()=>{throw Error('合成录音失败');};await h.panel.wake(h.wake());assert.equal(h.stage('released').length,1);assert.equal(h.active.size,0);assert.equal(h.media().microphone,false);assert.match(h.d.querySelector('.voice-notice').textContent,/合成录音失败/);
  },{muted:true});
  await check('an asynchronous microphone error after waking releases standby and shows its error',async h=>{
    await h.panel.wake(h.wake());assert.equal(h.stage('listening').length,1);h.error(Error('合成设备断开'));await h.until(()=>h.stage('released').length===1);assert.equal(h.active.size,0);assert.equal(h.media().microphone,false);assert.match(h.d.querySelector('.voice-notice').textContent,/合成设备断开/);
  },{muted:true});
  await check('a failed model reply after wake keeps the question and releases standby only after cleanup',async h=>{
    const pending=defer(),text='模型失败后仍应保留的完整问题',message='聊天模型暂时无法回复，请检查服务设置后重试';
    h.api.voiceAudioRealtimeStop=async()=>({text});h.api.voiceChatSend=async input=>{h.calls.push({method:'chat-send',payload:input});return pending.promise;};
    const event=h.wake();await h.panel.wake(event);h.button('说完了').click();await h.until(()=>h.count('chat-send')===1);assert.equal(h.stage('thinking').length,1);
    const cleanup=h.blockCancel(),before=h.count('audio-cancel');pending.reject(Error(message));await h.until(()=>h.count('audio-cancel')>before);assert.equal(h.stage('released').length,0,'Failure must not resume KWS while audio cleanup is pending');
    cleanup.resolve();await h.until(()=>h.active.size===0);await h.tick();await h.tick();
    assert.equal(h.input('待发送的文字').value,text);assert.match(h.d.querySelector('.voice-notice').textContent,/聊天模型暂时无法回复/);assert.equal(h.count('chat-send'),1);assert.equal(h.count('mic-start'),1);assert.equal(h.media().microphone,false);
    assert.equal(h.stage('released').length,1,'A model failure must release its wake instead of leaving thinking engaged');assert.equal(h.stage('released')[0].payload.wakeId,event.wakeId);assert.equal(h.stage('released')[0].activeCount,0);assert.equal(h.count('chat-end'),0);
    await h.panel.wake(h.wake());assert.equal(h.count('mic-start'),2,'A fresh wake remains usable after the failed round');assert.equal(h.count('chat-send'),1);
  },{muted:true});
  for(const recognition of ['mac','whisper'])await check('a '+recognition+' transcription failure after wake keeps text and releases every microphone ticket before standby',async h=>{
    const partial='已经识别但尚未发送的半句话',saved='录音前尚未发送的原草稿',message='合成转写失败';
    await h.panel.open();h.input('待发送的文字').value=saved;const event=h.wake();await h.panel.wake(event);
    if(recognition==='mac'){const requestId=h.calls.find(c=>c.method==='native-start').payload.requestId;h.emitAudio({kind:'realtime',requestId,type:'partial',text:partial});h.api.voiceAudioRealtimeStop=async()=>{throw Error(message);};}
    else h.api.voiceAudioTranscribe=async()=>{throw Error(message);};
    const cleanup=h.blockCancel();h.button('说完了').click();await h.tick();await h.tick();assert.equal(h.stage('released').length,0,'Do not resume KWS before audio cancellation finishes');cleanup.resolve();
    await h.until(()=>h.active.size===0);await h.tick();await h.tick();
    assert.equal(h.stage('released').length,1,'A transcription failure must not leave its wake permanently engaged');assert.equal(h.stage('released')[0].payload.wakeId,event.wakeId);assert.equal(h.stage('released')[0].activeCount,0,'The native ticket held by finishListening must be released before the ACK');
    assert.equal(h.input('待发送的文字').value,recognition==='mac'?partial:saved);assert.match(h.d.querySelector('.voice-notice').textContent,/合成转写失败/);assert.equal(h.count('chat-send'),0);assert.equal(h.count('mic-start'),1);assert.equal(h.media().microphone,false);assert.equal(h.count('chat-end'),0);
  },{muted:true,recognition});
  await check('a revised streamed reply releases its wake and preserves the question without accepting a late final',async h=>{
    const pending=defer(),state=await h.api.voiceChatState(),messageId=crypto.randomUUID();h.api.voiceChatSend=async input=>{h.calls.push({method:'chat-send',payload:input});return pending.promise;};
    try{
      const event=h.wake();await h.panel.wake(event);h.button('说完了').click();await h.until(()=>h.count('chat-send')===1);const text=h.calls.find(c=>c.method==='chat-send').payload.text;
      h.emitChat({...state,phase:'thinking',messages:[{id:messageId,role:'assistant',status:'pending',text:'第一句。'}]});await h.tick();const cleanup=h.blockCancel();
      h.emitChat({...state,phase:'thinking',messages:[{id:messageId,role:'assistant',status:'pending',text:'改写前文。'}]});await h.tick();assert.equal(h.stage('released').length,0);cleanup.resolve();await h.until(()=>h.active.size===0);await h.tick();await h.tick();
      assert.equal(h.stage('released').length,1,'A stopped speech queue must also release its wake');assert.equal(h.stage('released')[0].activeCount,0);assert.equal(h.input('待发送的文字').value,text);assert.match(h.d.querySelector('.voice-notice').textContent,/回复.*变化/);assert.equal(h.media().microphone,false);
      pending.resolve({...state,messages:[{id:messageId,role:'assistant',status:'complete',text:'迟到的完成正文'}]});await h.tick();await h.tick();assert.equal(h.input('待发送的文字').value,text);assert.equal(h.count('chat-send'),1);assert.equal(h.count('mic-start'),1);assert.equal(h.stage('released').length,1);
    }finally{pending.resolve(state);}
  },{muted:true});
  await check('a failed summary during a wake releases standby and restores the unsent draft',async h=>{
    const pending=defer(),state=await h.api.voiceChatState(),saved='整理失败后保留原草稿';state.messages=[{id:crypto.randomUUID(),role:'user',status:'complete',text:'已有讨论内容'}];
    h.api.voiceChatSummarize=async input=>{h.calls.push({method:'summarize',payload:input});return pending.promise;};await h.panel.open();h.input('待发送的文字').value=saved;
    const event=h.wake();await h.panel.wake(event);h.button('方案').click();h.button('整理成方案').click();await h.until(()=>h.count('summarize')===1);const cleanup=h.blockCancel();pending.reject(Error('合成整理失败'));await h.tick();await h.tick();assert.equal(h.stage('released').length,0);cleanup.resolve();await h.until(()=>h.active.size===0);await h.tick();await h.tick();
    assert.equal(h.stage('released').length,1,'Summary failure must not leave the wake stuck in thinking');assert.equal(h.stage('released')[0].payload.wakeId,event.wakeId);assert.equal(h.stage('released')[0].activeCount,0);assert.equal(h.input('待发送的文字').value,saved);assert.match(h.d.querySelector('.voice-notice').textContent,/合成整理失败/);assert.equal(h.count('summarize'),1);assert.equal(h.count('chat-send'),0);assert.equal(h.count('mic-start'),1);assert.equal(h.media().microphone,false);
  },{muted:true});
  await check('a cancelled old model request rejecting late cannot release or stop a newer wake',async h=>{
    const pending=defer();h.api.voiceChatSend=async input=>{h.calls.push({method:'chat-send',payload:input});return pending.promise;};
    const old=h.wake();await h.panel.wake(old);h.button('说完了').click();await h.until(()=>h.count('chat-send')===1);await h.panel.sleep({wakeId:old.wakeId});
    const current=h.wake();await h.panel.wake(current);pending.reject(Error('旧请求迟到失败'));await h.tick();await h.tick();
    assert.equal(h.stage('released').length,1);assert.equal(h.stage('released')[0].payload.wakeId,old.wakeId);assert.equal(h.stage('listening').at(-1).payload.wakeId,current.wakeId);assert.equal(h.media().microphone,true);assert.ok(h.active.size>0);assert.equal(h.count('mic-start'),2);assert.equal(h.count('chat-send'),1);assert.doesNotMatch(h.d.querySelector('.voice-notice').textContent,/旧请求迟到失败/);
  },{muted:true});
  return results;
}
