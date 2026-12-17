'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),tempRoot=(process.env.CD_TEST_TMP || require('node:os').tmpdir());
if(!process.versions.electron){
  const test=require('node:test');fs.mkdirSync(tempRoot,{recursive:true});const scratch=fs.mkdtempSync(path.join(tempRoot,'voice-panel-'));
  const env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),TMPDIR:scratch,XDG_CACHE_HOME:scratch};delete env.ELECTRON_RUN_AS_NODE;
  const result=spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:90000});
  const line=result.stdout?.split('\n').find(value=>value.startsWith('VOICE_PANEL_RESULTS='));
  test('voice panel harness completes in an isolated browser with network and device access blocked',()=>{
    assert.equal(result.error,undefined,result.stderr+'\n'+result.stdout);assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line,result.stdout);
  });
  for(const item of line?JSON.parse(line.slice('VOICE_PANEL_RESULTS='.length)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
  const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_DATA_DIR;
  if(!scratch?.startsWith(tempRoot+path.sep))throw Error('Use the isolated repair directory');
  app.setPath('userData',scratch);app.setPath('sessionData',scratch);app.setPath('crashDumps',path.join(scratch,'crashes'));
  setTimeout(()=>{console.error('Voice panel harness timed out');app.exit(1);},80000).unref();
  app.whenReady().then(async()=>{
    session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:!/^data:/.test(details.url)}));
    session.defaultSession.setPermissionRequestHandler((_wc,_permission,done)=>done(false));session.defaultSession.setPermissionCheckHandler(()=>false);
    const win=new BrowserWindow({show:false,width:1360,height:1000,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});
    try{
      await win.loadURL('data:text/html;charset=utf-8,<html><body></body></html>');
      const results=await win.webContents.executeJavaScript(`(${runChecks})(${JSON.stringify(root)},${JSON.stringify(scratch)})`);
      console.log('VOICE_PANEL_RESULTS='+JSON.stringify(results));app.exit(0);
    }catch(error){console.error(error?.stack||String(error));app.exit(1);}
  });
}

async function runChecks(root,scratch){
  const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
  const source={};for(const name of ['styles.css','voice.css','voice-flow.js','voice-reply-stream.js','voice-online-client.js','voice-services.js','voice-panel.js'])source[name]=fs.readFileSync(path.join(root,'src/renderer',name),'utf8');
  document.body.style.cssText='margin:0;overflow:hidden';const results=[];
  const clone=value=>JSON.parse(JSON.stringify(value)),tick=()=>new Promise(resolve=>setTimeout(resolve,0));
  const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
  async function until(fn,message,timeout=1800){const start=Date.now();while(!fn()){if(Date.now()-start>timeout)throw Error(message);await new Promise(resolve=>setTimeout(resolve,10));}}
  async function check(name,run,{width=1280,height=900,muted=true,plan=false,online=false,mac=false,continuous=false,training=false,compatible=false,deferInitialVoices=false,deferInitialQuota=false,legacy=false,barge=false,interruptEnabled=true}={}){
    const frame=document.createElement('iframe');frame.style.cssText=`width:${width}px;height:${height}px;border:0;position:fixed;left:0;top:0`;document.body.append(frame);
    const w=frame.contentWindow,d=w.document;d.open();d.write('<!doctype html><html data-theme="light"><head><meta charset="utf-8"></head><body><button id="existing-chat">原有 Claude 任务</button></body></html>');d.close();
    for(const name of ['styles.css','voice.css']){const style=d.createElement('style');style.textContent=source[name];d.head.append(style);}
    Object.defineProperty(w.crypto,'randomUUID',{value:crypto.randomUUID});let networkCalls=0;w.fetch=async()=>{networkCalls++;throw Error('Network disabled');};
    w.WebSocket=function(){networkCalls++;throw Error('Network disabled');};w.Audio=function(){throw Error('Real audio disabled');};w.AudioContext=function(){throw Error('Real audio disabled');};
    if(w.navigator.mediaDevices)Object.defineProperty(w.navigator.mediaDevices,'getUserMedia',{value:async()=>{throw Error('Real microphone disabled');}});
    const browserErrors=[],calls=[],handlers=new Map(),mediaInstances=[],orbInstances=[],voiceGates=[];let confirmations=0,confirmAnswer=true,chatOpen=false,currentState,sendGate=null,synthesisGate=null,listenGate=null,planSaveGate=null,transcribeGate=null,realtimeStopGate=null,onlineFinishGate=null,activeVoiceQueries=0,maxVoiceQueries=0,sendReply='这是合成模型的实际回复。',audioCancelGates=[],trainingGate=null;
    const initialQuota=deferInitialQuota?deferred():null,startResults=[];
    w.addEventListener('error',event=>browserErrors.push(event.message));w.addEventListener('unhandledrejection',event=>{browserErrors.push(String(event.reason));event.preventDefault();});w.confirm=()=>{confirmations++;return confirmAnswer;};
    const prefs={recognition:online?'online':mac?'mac':'whisper',engine:online?'online':'edge',asrServiceId:online?'fixture-speech':'',ttsServiceId:online?'fixture-speech':'',voice:online?'':'zh-CN-FixtureNeural',fallbackVoice:'Fixture',rate:1,volume:0.7,muted,autoSend:false,interruptSpeech:barge&&interruptEnabled,silenceMs:1800,continuous,fastResponse:true};
    const id=crypto.randomUUID(),cwd=path.join(scratch,'synthetic-workspace'),stored={id,cwd,title:'保留的合成聊天',updatedAt:1000};
    const planValue={id:crypto.randomUUID(),revision:1,cwd,title:'测试方案',sections:{goal:'测试目标',background:'合成资料',steps:'1. 验证界面',files:'synthetic.txt',constraints:'不调用真实模型',acceptance:'测试通过'}};
    currentState={id,cwd,phase:'idle',modelKey:'ext:fixture-one/chat',models:[{key:'ext:fixture-one/chat',name:'测试模型一',providerName:'合成厂商一'},{key:'ext:fixture-two/chat',name:'测试模型二',providerName:'合成厂商二'}],messages:[{id:crypto.randomUUID(),role:'user',text:'之前的合成讨论',status:'complete'},{id:crypto.randomUUID(),role:'assistant',text:'之前的合成回复',status:'complete'}],selectedPaths:[],plan:plan?planValue:null,permissionMode:'default',highlightExecute:false,updatedAt:1000};
    const record=(method,payload)=>calls.push({method,payload});
    const replied=text=>({...clone(currentState),phase:'idle',messages:[...clone(currentState.messages),{id:crypto.randomUUID(),role:'assistant',text,status:'complete'}]});
    const api={
      voiceOnlineServices:async()=>({version:1,services:compatible?[{id:'fixture-asr',vendor:'openai-compatible',enabled:true,configured:true,authMode:'api-key',baseUrl:'https://example.invalid/v1',asrModel:'asr',ttsModel:'',ttsVoice:'',clonedVoices:[]},{id:'fixture-tts',vendor:'openai-compatible',enabled:true,configured:true,authMode:'api-key',baseUrl:'https://example.invalid/v1',asrModel:'',ttsModel:'tts',ttsVoice:'alloy',clonedVoices:[]}]:training?[{id:'fixture-training',vendor:'doubao',enabled:true,configured:true,authMode:'api-key',ttsModel:'seed-tts-2.0-standard',clonedVoices:[]}]:online?[{id:'fixture-speech',vendor:'qwen',enabled:true,configured:true,region:'cn-beijing',workspaceId:'fixture',ttsModel:'qwen-audio-3.1-tts-flash',authMode:'api-key',clonedVoices:[]}]:[]}),
      voiceOnlineCloneList:async()=>({voices:[{id:'CrabVoice_fixture',status:'ready',billingMode:'postpay',billingStatus:'unactivated'}],operations:[]}),
      voiceOnlineClonePreview:async payload=>{record('training-preview',payload);return trainingGate?trainingGate.promise:{bytes:new w.Uint8Array([73,68,51,2]),mime:'audio/mpeg',engine:'doubao',voice:payload.id};},
      voiceOnlineVoices:async payload=>{
        record('online-voices',payload);const index=voiceGates.findIndex(item=>item.engine==='online');
        if(index>=0)return await voiceGates.splice(index,1)[0].promise;
        return [{id:'fixture-cloud-voice',name:'合成在线音色',locale:'zh-CN',gender:'unknown'}];
      },
      voiceOnlineCancel:async payload=>{record('online-cancel',payload);return {cancelled:true};},
      voiceOnlineAsrStart:async payload=>{record('online-asr-start',payload);return {...payload,phase:'listening'};},
      voiceOnlineAsrChunk:async payload=>{record('online-asr-chunk',{...payload,bytes:[...payload.bytes]});return {requestId:payload.requestId,seq:payload.seq,accepted:true};},
      voiceOnlineAsrFinish:async payload=>{record('online-asr-finish',payload);return onlineFinishGate?onlineFinishGate.promise:{requestId:payload.requestId,text:'在线识别的合成文字'};},
      voiceOnlineTtsStart:async payload=>{record('online-tts-start',payload);return {requestId:payload.requestId,mime:'audio/mpeg'};},
      voiceOnlineTtsRead:async payload=>{record('online-tts-read',payload);return payload.seq===0?{done:false,bytes:new w.Uint8Array([73,68,51,8]),mime:'audio/mpeg'}:{done:true,engine:'qwen',voice:'fixture-cloud-voice'};},
      voiceAudioStatus:async()=>({preferences:{...prefs},whisperAvailable:true,download:{phase:'ready'}}),
      voiceAudioBeginListening:async()=>{record('begin-listening');return listenGate?listenGate.promise:{ready:true};},
      voiceAudioVoices:async({engine})=>{
        record('voices',{engine});activeVoiceQueries++;maxVoiceQueries=Math.max(maxVoiceQueries,activeVoiceQueries);
        try{const index=voiceGates.findIndex(item=>item.engine===engine);if(index>=0)return await voiceGates.splice(index,1)[0].promise;return [{id:engine==='edge'?'zh-CN-FixtureNeural':'Fixture',name:'合成中文声音',locale:'zh-CN',gender:'unknown'}];}
        finally{activeVoiceQueries--;}
      },
      voiceAudioPreferences:async({patch})=>{record('preferences',patch);Object.assign(prefs,patch);return {...prefs};},
      voiceChatState:async()=>chatOpen?clone(currentState):{phase:'closed'},
      voiceChatHistory:async()=>{record('history');return [{...stored}];},
      voiceChatStart:async payload=>{record('start',payload);if(startResults.length)currentState=clone(await startResults.shift());chatOpen=true;return clone(currentState);},
      voiceChatEnd:async()=>{record('end');chatOpen=false;return {phase:'closed'};},
      voiceChatCancel:async()=>{record('cancel');return clone(currentState);},
      voiceChatPause:async()=>{record('pause');return {...clone(currentState),phase:'paused'};},
      voiceChatResume:async()=>{record('resume');return clone(currentState);},
      voiceChatSend:async payload=>{record('send',payload);return sendGate?sendGate.promise:barge?(currentState=replied(sendReply)):replied(sendReply);},
      voiceChatModel:async({key})=>{record('model',key);currentState={...currentState,modelKey:key};return clone(currentState);},
      voiceChatDocuments:async()=>({items:[],truncated:false}),voiceChatContext:async()=>clone(currentState),
      voiceChatPlan:async()=>clone(currentState.plan),voiceChatSavePlan:async payload=>{record('save-plan',payload);if(planSaveGate)return planSaveGate.promise;currentState={...currentState,plan:{...currentState.plan,...payload,revision:currentState.plan.revision+1}};return clone(currentState);},
      voiceChatSummarize:async payload=>{record('summarize',payload);currentState={...currentState,plan:planValue};return clone(currentState);},
      voiceChatExecutePlan:async payload=>{record('execute',payload);return {status:'started',convKey:'voice-fixture',executionId:crypto.randomUUID()};},
      voiceAudioCancel:async()=>{record('audio-cancel');return audioCancelGates.shift()?.promise||true;},
      voiceAudioRealtimeStart:async payload=>{record('realtime-start',payload);return true;},voiceAudioRealtimeStop:async payload=>{record('realtime-stop',payload);return realtimeStopGate?realtimeStopGate.promise:{text:'合成识别文本'};},
      voiceAudioTranscribe:async payload=>{record('transcribe',payload);return transcribeGate?transcribeGate.promise:{text:'合成识别文本'};},
      voiceAudioPrepare:async({text})=>{record('prepare',text);return {sentences:[text]};},
      voiceAudioSynthesize:async payload=>{record('synthesize',payload);if(activeVoiceQueries)return {error:'VOICE_BUSY'};return synthesisGate?synthesisGate.promise:{bytes:new w.Uint8Array([73,68,51,1]),mime:'audio/mpeg',engine:'edge',voice:'zh-CN-FixtureNeural',usedFallback:false};},
      voiceAudioDownload:async()=>{throw Error('Downloads forbidden');},voiceAudioDownloadCancel:async()=>true,
      getProviderQuota:async()=>{record('quota');return initialQuota?initialQuota.promise:{kind:'unsupported',notice:'合成额度'};},openProviderLink:async()=>{throw Error('External links forbidden');}
    };
    if(legacy){const storage=new Map();Object.defineProperty(w,'localStorage',{value:{getItem:key=>storage.has(key)?storage.get(key):null,setItem:(key,value)=>storage.set(key,String(value)),removeItem:key=>storage.delete(key)}});w.localStorage.setItem('voice-continuous','false');w.localStorage.setItem('voice-fast-response','true');w.localStorage.setItem('voice-continuous-pause','3000');api.voicePrefsMigrateLegacy=async patch=>{record('migrate-prefs',patch);if(legacy==='fail')return {error:'旧设置保存失败',code:'VOICE_PREFERENCES_STORAGE'};Object.assign(prefs,patch);return {...prefs};};}
    let bargeActions=null;
    if(barge){
      w.VoiceBarge={create:({onAction})=>{bargeActions=onAction;return {start(){record('barge-start');},stop(){record('barge-stop');},observe(frame){record('barge-observe',frame);},interrupt(){onAction('interrupt');},noteVolumeChange(){record('barge-volume');}};}};
      api.voiceInterruptStart=async()=>{record('interrupt-start');return {ready:true};};api.voiceInterruptPush=async payload=>{record('interrupt-push',{bytes:[...payload.chunk]});return true;};api.voiceInterruptStop=async()=>{record('interrupt-stop');return true;};
      api.voiceInterruptTranscribe=async payload=>{record('interrupt-transcribe',{requestId:payload.requestId,bytes:[...payload.audio]});return transcribeGate?transcribeGate.promise:{text:'保留开头的完整插话'};};
      api.voiceChatInterrupt=async payload=>{record('interrupt-reply',payload);currentState={...currentState,messages:currentState.messages.map(m=>m.id===payload.messageId?{...m,status:'cancelled'}:m)};return clone(currentState);};
    }
    if(training)api.voiceWakeActivity=async payload=>{record('wake-activity',payload);return true;};
    const safeApi=new Proxy(api,{get(target,key){if(key in target)return target[key];if(String(key).startsWith('onVoice'))return fn=>{handlers.set(key,fn);return ()=>handlers.delete(key);};throw Error('Unexpected API: '+String(key));}});
    w.VoiceOrb={create:()=>{const value={sets:[],set(state){this.sets.push({...state});},pulse(){},dispose(){this.disposed=true;}};orbInstances.push(value);return value;}};
    w.VoiceMedia={create:options=>{
      const value={options,microphone:false,playing:false,disposed:false,playGate:null,isPromoted:false,
        promoteMonitor(){record('promote');this.isPromoted=this.microphone;return this.isPromoted;},promoted(){return this.isPromoted;},attachCapture(fn){record('attach-capture');fn?.(new w.Uint8Array([7,0,8,0]));},
        async startMicrophone(payload){record('microphone-start',payload);this.microphone=true;payload.onChunk?.(new w.Uint8Array([1,0,2,0]));options.onLevel?.({source:'microphone',rms:0.03,level:0.03,spectrum:0.2});},
        supportsStream(){return false;},
        stopMicrophone(){record('microphone-stop');this.microphone=false;return {audio:new w.Uint8Array([82,73,70,70]),rms:0.03,durationMs:1000};},
        cancelMicrophone(){record('microphone-cancel');this.microphone=false;this.isPromoted=false;},
        play(payload){record('play',payload);this.playing=true;this.playGate=deferred();payload.onStart?.();return this.playGate.promise;},
        stopPlayback(){record('playback-stop');if(this.playing){this.playing=false;this.playGate?.reject(Object.assign(Error('已取消音频操作'),{code:'VOICE_MEDIA_CANCELLED'}));}},
        setVolume(volume){record('volume',volume);},dispose(){this.disposed=true;this.cancelMicrophone();this.stopPlayback();}};
      mediaInstances.push(value);return value;
    }};
    for(const name of ['zh','en','index'])w.eval(fs.readFileSync(path.join(root,'src/renderer/i18n',name+'.js'),'utf8'));
    for(const name of ['voice-flow.js','voice-reply-stream.js','voice-online-client.js','voice-services.js','voice-panel.js'])w.eval('(function(module,exports,require){\n'+source[name]+'\n})(undefined,undefined,undefined);');
    const panel=w.VoicePanel.create({api:safeApi,getWorkspace:()=>cwd,onOpenSettings:()=>record('settings')});
    const count=method=>calls.filter(item=>item.method===method).length;
    const button=text=>[...d.querySelectorAll('button')].find(node=>node.textContent.trim()===text);
    const send=async text=>{const draft=d.querySelector('.voice-draft textarea');draft.value=text;draft.dispatchEvent(new w.Event('input',{bubbles:true}));button('发送').click();await until(()=>count('send')>0,'Send did not reach the synthetic API');};
    const h={w,d,panel,initialQuota,bargeAction:kind=>bargeActions?.(kind),calls,handlers,count,button,send,replied,queueStart:value=>startResults.push(value),current:()=>currentState,mediaInstances,orbInstances,confirmations:()=>confirmations,setConfirm:value=>confirmAnswer=value,setSendReply:value=>sendReply=value,deferAudioCancel:()=>{const gate=deferred();audioCancelGates.push(gate);return gate;},deferSend:()=>sendGate=deferred(),deferSynthesis:()=>synthesisGate=deferred(),deferTrainingPreview:()=>trainingGate=deferred(),deferListening:()=>listenGate=deferred(),deferPlanSave:()=>planSaveGate=deferred(),deferTranscribe:()=>transcribeGate=deferred(),deferRealtimeStop:()=>realtimeStopGate=deferred(),deferOnlineFinish:()=>onlineFinishGate=deferred(),
      deferVoices:engine=>{const gate=deferred();voiceGates.push({engine,...gate});return gate;},voiceQueryState:()=>({active:activeVoiceQueries,max:maxVoiceQueries}),emit:(name,value)=>handlers.get(name)?.(clone(value)),until,tick};
    const initialVoices=deferInitialVoices?h.deferVoices(online?'online':prefs.engine):null;let opening;
    try{opening=panel.open();if(initialVoices)await until(()=>count(online?'online-voices':'voices')===1,'Initial voice list did not begin');else if(initialQuota)await until(()=>count('quota')===1,'Initial quota query did not begin');else await opening;await tick();const mode=d.querySelector('[aria-label="连续对话"]');if(mode&&!continuous){mode.checked=false;mode.dispatchEvent(new w.Event('change',{bubbles:true}));await tick();}await run(h);assert.equal(networkCalls,0);assert.deepEqual(browserErrors,[]);results.push({name,error:null});}
    catch(error){results.push({name,error:error.stack||String(error)});}
    finally{panel.dispose();initialVoices?.resolve([]);initialQuota?.resolve({kind:'unsupported'});await opening;await tick();frame.remove();}
  }

  await check('English voice wake status, plan labels, errors and settings update without translating chat drafts',async h=>{
    const raw='设置 这是草稿';h.d.querySelector('.voice-draft textarea').value=raw;
    h.panel.setWakeState({phase:'cooldown',settings:{enabled:true,word:'你好贾维斯'},error:{message:'本机唤醒启动超时'}});
    h.w.UII18n.setLanguage('en');assert.match(h.d.querySelector('.voice-wake-status').textContent,/30-second cooldown/);assert.match(h.d.querySelector('.voice-wake-status').textContent,/Local wake startup timed out/);assert.equal(h.d.querySelector('.voice-status').textContent,'Standby');assert.equal(h.d.querySelector('.voice-draft textarea').value,raw);
    assert.equal(h.d.querySelector('.voice-plan-field span').textContent,'Goal');
    await h.panel.openSettings();const visible=[...h.d.querySelectorAll('.voice-settings-dialog button,.voice-settings-dialog label,.voice-settings-dialog h3')].filter(n=>n.getClientRects().length);assert.ok(visible.length>10);for(const node of visible){const copy=[...node.childNodes].map(n=>{const c=n.cloneNode(true);c.querySelectorAll?.('option[value]:not([value=""])').forEach(o=>o.remove());return c.textContent;}).join('').replace(/停一下|等一下|确定|取消|新建|第一个|第二个/g,'');assert.ok(!/[\u3400-\u9fff]/.test(copy),copy);}
    h.w.UII18n.setLanguage('zh');assert.equal(h.d.querySelector('.voice-plan-field span').textContent,'目标');assert.equal(h.d.querySelector('.voice-draft textarea').value,raw);
  },{plan:true});
  await check('opening the actual voice panel never starts microphone, recognition, synthesis or model sending',async h=>{
    assert.equal(h.d.querySelector('.voice-root').hidden,false);assert.equal(h.d.querySelector('.voice-panel').inert,false);assert.equal(h.count('start'),1);
    for(const method of ['begin-listening','microphone-start','realtime-start','transcribe','send','synthesize','play','execute'])assert.equal(h.count(method),0,method);
    assert.ok(h.handlers.has('onVoiceChatState'),'stream state listener registered');assert.equal(h.mediaInstances.length,1);
  });
  await check('streaming starts speech before final model response and never repeats its first sentence',async h=>{
    const pending=h.deferSend();await h.send('测试首句延迟');const message={id:'fixture-stream',role:'assistant',text:'第一句已经准备好了。',status:'pending'};
    h.emit('onVoiceChatState',{...h.current(),phase:'thinking',messages:[...h.current().messages,message]});
    await h.until(()=>h.count('play')===1,'Streaming first sentence waited for final response');
    message.text+='第二句也准备好了。';h.emit('onVoiceChatState',{...h.current(),phase:'thinking',messages:[...h.current().messages,message]});
    h.mediaInstances[0].playing=false;h.mediaInstances[0].playGate.resolve();await h.until(()=>h.count('play')===2,'Second sentence did not follow first');
    pending.resolve({...h.current(),phase:'idle',messages:[...h.current().messages,{...message,status:'complete'}]});await h.tick();
    h.mediaInstances[0].playing=false;h.mediaInstances[0].playGate.resolve();await h.until(()=>h.d.querySelector('.voice-status').textContent==='待机','Stream did not finish');
    assert.deepEqual(h.calls.filter(c=>c.method==='prepare').map(c=>c.payload),['第一句已经准备好了。','第二句也准备好了。']);assert.equal(h.count('play'),2);
  },{muted:false});
  await check('typing a new draft during generation cancels old speech and preserves the new draft',async h=>{
    const pending=h.deferSend();await h.send('旧问题');const draft=h.d.querySelector('.voice-draft textarea');draft.value='新问题，必须保留';draft.dispatchEvent(new h.w.Event('input',{bubbles:true}));
    pending.resolve(h.replied('旧回复，不应朗读。'));await h.tick();await h.tick();assert.equal(draft.value,'新问题，必须保留');assert.equal(h.count('prepare'),0);assert.equal(h.count('play'),0);
  },{muted:false});
  await check('continuous conversation sends without countdown then listens again only after playback completes',async h=>{
    assert.equal(h.d.querySelector('[aria-label="连续对话"]')?.checked,true);assert.equal(h.count('microphone-start'),0);
    h.button('开始说话').click();await h.until(()=>h.mediaInstances[0].microphone,'Explicit first start did not listen');await h.tick();h.button('说完了').click();
    await h.until(()=>h.count('send')===1,'Continuous transcript was not sent immediately',900);await h.until(()=>h.count('play')===1,'Continuous reply did not play');
    assert.equal(h.count('begin-listening'),1);h.mediaInstances[0].playing=false;h.mediaInstances[0].playGate.resolve();await h.until(()=>h.count('begin-listening')===2,'Reply completion did not rearm microphone');assert.equal(h.d.querySelector('.voice-draft textarea').value,'');
  },{continuous:true,muted:false});
  await check('explicit cancel in a continuous muted conversation prevents a late restart',async h=>{
    const pending=h.deferSend();h.button('开始说话').click();await h.until(()=>h.count('begin-listening')===1&&h.mediaInstances[0].microphone,'Listening not started');await h.tick();h.button('说完了').click();await h.until(()=>h.count('send')===1,'Transcript not sent',900);
    h.d.querySelector('.voice-orb-hit').click();await h.tick();pending.resolve(h.replied('迟到的回复'));await h.tick();await h.tick();assert.equal(h.count('begin-listening'),1);assert.equal(h.mediaInstances[0].microphone,false);
  },{continuous:true});
  await check('continuous muted replies still rearm listening without another click',async h=>{
    h.button('开始说话').click();await h.until(()=>h.mediaInstances[0].microphone,'Listening not started');await h.tick();h.button('说完了').click();await h.until(()=>h.count('send')===1,'Transcript not sent',900);await h.until(()=>h.count('begin-listening')===2,'Muted reply did not continue listening');assert.equal(h.count('play'),0);assert.equal(h.count('execute'),0);
  },{continuous:true});
  await check('cancelling streaming speech drops queued sentences and ignores the late final response',async h=>{
    const pending=h.deferSend();await h.send('开始可打断的回复');const message={id:'stream-to-cancel',role:'assistant',text:'第一句。第二句。',status:'pending'};
    h.emit('onVoiceChatState',{...h.current(),phase:'thinking',messages:[...h.current().messages,message]});await h.until(()=>h.count('play')===1,'First sentence missing');
    h.d.querySelector('.voice-orb-hit').click();await h.until(()=>h.count('begin-listening')===1,'Interruption did not start listening');pending.resolve({...h.current(),phase:'idle',messages:[...h.current().messages,{...message,status:'complete'}]});await h.tick();await h.tick();assert.equal(h.count('play'),1);assert.equal(h.count('synthesize'),1);assert.equal(h.d.querySelector('.voice-status').textContent,'在听');
  },{muted:false});
  await check('an interruption awaiting cancellation cannot start a microphone after the panel ends',async h=>{
    await h.send('播放用于取消竞态的回复');await h.until(()=>h.count('play')===1,'Playback missing');const pending=h.deferAudioCancel();h.d.querySelector('.voice-orb-hit').click();await h.tick();h.button('结束').click();await h.until(()=>h.d.querySelector('.voice-root').hidden,'Panel did not end');pending.resolve(true);await h.tick();await h.tick();assert.equal(h.count('begin-listening'),0);assert.equal(h.mediaInstances[0].microphone,false);
  },{muted:false});
  await check('speed-first speech requests a bounded first-audio wait and remains optional',async h=>{
    const speed=h.d.querySelector('[aria-label="优先快速回应"]');assert.equal(speed?.checked,true);h.button('试听这个声音').click();await h.until(()=>h.count('synthesize')===1,'Preview not synthesized');assert.equal(h.calls.find(c=>c.method==='synthesize').payload.fastResponse,true);
    speed.checked=false;speed.dispatchEvent(new h.w.Event('change',{bubbles:true}));await h.tick();h.button('试听这个声音').click();await h.until(()=>h.count('synthesize')===2,'Second preview not synthesized');assert.equal(h.calls.filter(c=>c.method==='synthesize').at(-1).payload.fastResponse,false);
  },{muted:false});
  await check('speed-first streaming speech starts TTS while the online voice list remains pending',async h=>{
    assert.equal(h.d.querySelector('[aria-label="优先快速回应"]').checked,true);
    const voices=h.deferVoices('online'),before=h.count('online-voices'),reply=h.deferSend();
    h.emit('onVoiceAudioEvent',{kind:'preferences-changed'});await h.until(()=>h.count('online-voices')===before+1,'Online voice refresh did not begin');
    const message={id:'pending-voices-stream',role:'assistant',text:'第一句应该立即开始朗读。',status:'pending'};
    try{
      await h.send('音色列表不能拖住首句');h.emit('onVoiceChatState',{...h.current(),phase:'thinking',messages:[...h.current().messages,message]});
      await h.until(()=>h.count('online-tts-start')===1,'Fast-response TTS was blocked by the pending voice list before its backend deadline could start');
      assert.equal(h.calls.find(item=>item.method==='online-tts-start').payload.fastResponse,true);
    }finally{h.panel.dispose();voices.resolve([]);reply.resolve({...h.current(),phase:'idle',messages:[...h.current().messages,{...message,status:'complete'}]});await h.tick();}
  },{muted:false,online:true});
  await check('voice-list refresh never delays an explicit microphone start',async h=>{
    const voices=h.deferVoices('online'),before=h.count('online-voices');
    h.emit('onVoiceAudioEvent',{kind:'preferences-changed'});await h.until(()=>h.count('online-voices')===before+1,'Online voice refresh did not begin');
    try{h.d.querySelector('.voice-orb-hit').click();await h.until(()=>h.count('begin-listening')===1&&h.mediaInstances[0].microphone,'Microphone start was blocked by the unrelated pending voice list');}
    finally{h.panel.dispose();voices.resolve([]);await h.tick();}
  },{online:true});
  await check('a cold panel permits listening while its initial voice list remains pending',async h=>{
    assert.equal(h.count('start'),1);assert.equal(h.count('online-voices'),1);
    h.d.querySelector('.voice-orb-hit').click();await h.until(()=>h.count('begin-listening')===1&&h.mediaInstances[0].microphone,'Cold panel stayed loading on its voice list and ignored the explicit microphone start');
  },{online:true,deferInitialVoices:true});
  await check('voice quota renders the canonical window kind with measured fractional usage',async h=>{
    h.initialQuota.resolve({kind:'window',windows:[{label:'5 小时',usedPct:0.25}]});
    await h.until(()=>h.d.querySelector('.voice-usage').textContent.includes('5 小时 · 已使用 0.25%'),'Measured quota did not appear');
  },{deferInitialQuota:true});
  await check('a cold panel permits listening while its quota query remains pending',async h=>{
    assert.equal(h.count('start'),1);assert.equal(h.count('quota'),1);
    h.d.querySelector('.voice-orb-hit').click();await h.until(()=>h.count('begin-listening')===1&&h.mediaInstances[0].microphone,'Cold panel stayed loading on its quota query and ignored the explicit microphone start');
  },{deferInitialQuota:true});
  await check('shrinking and reopening preserve the same chat and do not start or end audio',async h=>{
    h.button('缩小').click();assert.equal(h.d.querySelector('.voice-root').dataset.collapsed,'true');assert.equal(h.count('end'),0);assert.equal(h.count('microphone-start'),0);await h.panel.open();assert.equal(h.d.querySelector('.voice-root').dataset.collapsed,'false');assert.equal(h.count('start'),1);assert.equal(h.count('end'),0);
  });
  await check('expanding the collapsed orb centers it in its space after every CSS transition has finished',async h=>{
    const panel=h.d.querySelector('.voice-panel'),layer=h.d.querySelector('.voice-orb-layer'),space=h.d.querySelector('.voice-orb-space');
    const frame=()=>new Promise(resolve=>h.w.requestAnimationFrame(()=>h.w.requestAnimationFrame(resolve)));
    const settled=async()=>{await frame();await h.until(()=>[panel,layer].every(node=>node.getAnimations().every(animation=>animation.playState==='finished')),'Panel or orb transitions did not finish',3000);await frame();};
    await settled();h.button('缩小').click();await settled();assert.equal(h.d.querySelector('.voice-root').dataset.collapsed,'true');
    h.d.querySelector('.voice-orb-hit').click();await settled();assert.equal(h.d.querySelector('.voice-root').dataset.collapsed,'false');assert.equal(h.w.getComputedStyle(panel).transform,'none');
    const orb=layer.getBoundingClientRect(),target=space.getBoundingClientRect(),dx=Math.abs(orb.left+orb.width/2-target.left-target.width/2),dy=Math.abs(orb.top+orb.height/2-target.top-target.height/2);
    assert.ok(dx<2&&dy<2,JSON.stringify({centerError:{x:dx,y:dy},orb:{left:orb.left,top:orb.top,width:orb.width,height:orb.height},space:{left:target.left,top:target.top,width:target.width,height:target.height}}));assert.equal(h.count('microphone-start'),0);assert.equal(h.count('start'),1);
  });
  await check('rapidly clicking the orb twice cancels microphone preparation and a later explicit click still works',async h=>{
    const orb=h.d.querySelector('.voice-orb-hit');orb.click();orb.click();await h.tick();await h.tick();assert.equal(h.count('microphone-start'),0);assert.equal(h.count('begin-listening'),0);assert.notEqual(h.d.querySelector('.voice-status').textContent,'在听');
    orb.click();await h.until(()=>h.count('microphone-start')===1,'A fresh explicit click did not start one microphone');assert.equal(h.count('begin-listening'),1);assert.equal(h.count('realtime-start'),0);assert.equal(h.count('send'),0);
  });
  await check('cancelling while main is releasing the old recorder prevents a late readiness reply from starting a microphone',async h=>{
    const pending=h.deferListening(),orb=h.d.querySelector('.voice-orb-hit');orb.click();await h.until(()=>h.count('begin-listening')===1,'Preparation did not reach main');assert.equal(h.count('microphone-start'),0);
    orb.click();await h.tick();pending.resolve({ready:true});await h.tick();await h.tick();assert.equal(h.count('microphone-start'),0);assert.equal(h.count('transcribe'),0);assert.equal(h.count('send'),0);assert.notEqual(h.d.querySelector('.voice-status').textContent,'在听');
  });
  for(const answer of [{error:'应用正在退出'},{ready:false}])await check('a rejected main microphone preparation never opens local audio: '+JSON.stringify(answer),async h=>{
    const pending=h.deferListening();h.d.querySelector('.voice-orb-hit').click();await h.until(()=>h.count('begin-listening')===1,'Preparation did not reach main');pending.resolve(answer);await h.tick();await h.tick();
    assert.equal(h.count('microphone-start'),0);assert.equal(h.count('realtime-start'),0);assert.notEqual(h.d.querySelector('.voice-status').textContent,'在听');assert.equal(h.d.querySelector('.voice-notice').hidden,false);
  });
  await check('the countdown stays visually hidden until automatic sending is explicitly armed',async h=>{
    const countdown=h.d.querySelector('.voice-countdown');assert.equal(countdown.hidden,true);assert.equal(h.w.getComputedStyle(countdown).display,'none');assert.equal(countdown.getBoundingClientRect().height,0);
  });
  await check('switching engines disables preview until its voice list completes, then previews the selected engine',async h=>{
    const pending=h.deferVoices('mac'),before=h.count('voices'),engine=h.d.querySelector('select[aria-label="朗读引擎"]'),preview=h.button('试听这个声音');engine.value='mac';engine.dispatchEvent(new h.w.Event('change',{bubbles:true}));
    await h.until(()=>h.count('voices')===before+1,'Mac voice list did not begin');assert.equal(preview.disabled,true);assert.equal(h.voiceQueryState().active,1);preview.click();await h.tick();assert.equal(h.count('synthesize'),0);assert.equal(h.count('play'),0);
    pending.resolve([{id:'Mac-After-Switch',name:'切换后的合成中文声音',locale:'zh-CN',gender:'unknown'}]);await h.until(()=>!preview.disabled,'Preview was not enabled after the list finished');assert.equal(h.voiceQueryState().active,0);assert.ok([...h.d.querySelector('select[aria-label="朗读声音"]').options].some(option=>option.value==='Mac-After-Switch'));
    preview.click();await h.until(()=>h.count('play')===1,'Preview did not play after voices loaded');assert.equal(h.calls.find(item=>item.method==='synthesize').payload.engine,'mac');assert.equal(h.count('send'),0);assert.doesNotMatch(h.d.querySelector('.voice-notice').textContent,/VOICE_BUSY/);
  },{muted:false});
  await check('rapid engine changes serialize voice-list reads and display only the final engine options',async h=>{
    const stale=h.deferVoices('mac'),latest=h.deferVoices('edge'),before=h.count('voices'),engine=h.d.querySelector('select[aria-label="朗读引擎"]'),preview=h.button('试听这个声音');
    engine.value='mac';engine.dispatchEvent(new h.w.Event('change',{bubbles:true}));await h.until(()=>h.count('voices')===before+1,'First voice list did not begin');
    engine.value='edge';engine.dispatchEvent(new h.w.Event('change',{bubbles:true}));await h.tick();assert.equal(h.count('voices'),before+1);assert.equal(preview.disabled,true);assert.equal(h.voiceQueryState().active,1);
    stale.resolve([{id:'Stale-Mac',name:'不应显示的旧声音',locale:'zh-CN',gender:'unknown'}]);await h.until(()=>h.count('voices')===before+2,'Final engine did not start after the previous read completed');assert.equal(preview.disabled,true);assert.equal(h.voiceQueryState().active,1);
    latest.resolve([{id:'zh-CN-LatestNeural',name:'最终引擎的合成声音',locale:'zh-CN',gender:'unknown'}]);await h.until(()=>!preview.disabled,'Final voice list did not finish');
    assert.equal(engine.value,'edge');assert.deepEqual([...h.d.querySelector('select[aria-label="朗读声音"]').options].map(option=>option.value),['','zh-CN-LatestNeural']);assert.deepEqual([...h.d.querySelector('select[aria-label="备用声音"]').options].map(option=>option.value),['','Fixture']);assert.equal(h.voiceQueryState().max,1);assert.equal(h.voiceQueryState().active,0);assert.equal(h.count('synthesize'),0);assert.equal(h.count('play'),0);
  });
  await check('Escape shrinks a speaking panel without interrupting existing Claude tasks or its current playback',async h=>{
    await h.send('请简短回答');await h.until(()=>h.count('play')===1,'Reply playback did not start');let existingInterrupts=0;h.d.addEventListener('keydown',event=>{if(event.key==='Escape')existingInterrupts++;});
    const cancelCount=h.count('cancel'),stopCount=h.count('playback-stop');h.d.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    assert.equal(h.d.querySelector('.voice-root').dataset.collapsed,'true');assert.equal(existingInterrupts,0);assert.equal(h.count('end'),0);assert.equal(h.count('cancel'),cancelCount);assert.equal(h.count('playback-stop'),stopCount);assert.equal(h.mediaInstances[0].playing,true);await h.panel.open();assert.equal(h.count('start'),1);assert.equal(h.mediaInstances[0].playing,true);
  },{muted:false});
  await check('model replies and hostile markup are rendered as literal text in the actual DOM',async h=>{
    const reply='<img src=x onerror="window.__voiceInjected=1"><svg onload="window.__voiceInjected=2"></svg>模型的真实文本';h.setSendReply(reply);await h.send('只显示文字');await h.until(()=>h.d.querySelector('.voice-caption').textContent.includes(reply),'Reply text missing');
    assert.equal(h.d.querySelector('.voice-caption').querySelector('img,svg,script'),null);assert.equal(h.w.__voiceInjected,undefined);assert.equal(h.count('play'),0);assert.equal(h.count('execute'),0);
  });
  await check('a reply arriving after the orb cancels thinking cannot start speech or overwrite the current caption',async h=>{
    const pending=h.deferSend();await h.send('待取消的问题');h.d.querySelector('.voice-orb-hit').click();await h.until(()=>h.d.querySelector('.voice-status').textContent!=='在想','Orb did not cancel thinking');pending.resolve(h.replied('迟到回复不应朗读'));await h.tick();await h.tick();assert.equal(h.count('prepare'),0);assert.equal(h.count('synthesize'),0);assert.equal(h.count('play'),0);assert.ok(!h.d.querySelector('.voice-caption').textContent.includes('迟到回复'));
  },{muted:false});
  await check('changing the model invalidates the pending reply before any speech synthesis',async h=>{
    const pending=h.deferSend();await h.send('旧模型的问题');const select=h.d.querySelector('select[aria-label="聊天模型"]');select.value='ext:fixture-two/chat';select.dispatchEvent(new h.w.Event('change',{bubbles:true}));await h.until(()=>h.count('model')===1,'Model choice was not saved');pending.resolve(h.replied('旧模型迟到回复'));await h.tick();await h.tick();assert.equal(select.value,'ext:fixture-two/chat');assert.equal(h.count('prepare'),0);assert.equal(h.count('play'),0);assert.ok(!h.d.querySelector('.voice-caption').textContent.includes('旧模型迟到回复'));
  },{muted:false});
  await check('interrupting while synthesis is pending prevents late audio playback and wipes its returned bytes',async h=>{
    const pending=h.deferSynthesis();await h.send('待合成的回复');await h.until(()=>h.count('synthesize')===1,'Synthesis did not start');h.d.querySelector('.voice-orb-hit').click();await h.until(()=>h.count('microphone-start')===1,'Orb did not switch from speech to listening');
    const bytes=new h.w.Uint8Array([73,68,51,7]);pending.resolve({bytes,mime:'audio/mpeg'});await h.tick();await h.tick();assert.equal(h.count('play'),0);assert.ok(bytes.every(value=>value===0));assert.equal(h.d.querySelector('.voice-status').textContent,'在听');
  },{muted:false});
  await check('confirmed end stops media, while cancellation preserves playback and reopening preserves history',async h=>{
    await h.send('先回答一句');await h.until(()=>h.count('play')===1,'Reply playback did not start');h.setConfirm(false);h.button('结束').click();await h.tick();assert.equal(h.confirmations(),1);assert.equal(h.count('end'),0);assert.equal(h.mediaInstances[0].playing,true);
    h.setConfirm(true);h.button('结束').click();await h.until(()=>h.d.querySelector('.voice-root').hidden,'Confirmed end did not close panel');assert.equal(h.count('end'),1);assert.equal(h.mediaInstances[0].playing,false);assert.equal(h.mediaInstances[0].microphone,false);await h.panel.open();assert.equal(h.calls.filter(item=>item.method==='start').at(-1).payload.historyId,h.current().id);assert.equal(h.count('microphone-start'),0);
  },{muted:false});
  await check('monitor errors preserve active speech, while ordinary microphone errors still stop recording',async h=>{
    await h.send('请读出这条合成回复');await h.until(()=>h.count('play')===1,'Reply playback did not start');const media=h.mediaInstances[0],cancelCount=h.count('audio-cancel'),stopCount=h.count('playback-stop');
    assert.equal(media.playing,true);assert.equal(h.d.querySelector('.voice-status').textContent,'在说');media.options.onError(Object.assign(Error('合成监测设备错误'),{source:'monitor'}));await h.tick();
    assert.equal(media.playing,true);assert.equal(h.d.querySelector('.voice-status').textContent,'在说');assert.equal(h.count('audio-cancel'),cancelCount);assert.equal(h.count('playback-stop'),stopCount);assert.match(h.d.querySelector('.voice-notice').textContent,/无法检测声音打断/);
    h.d.querySelector('.voice-orb-hit').click();await h.until(()=>media.microphone,'Explicit interruption did not start recording');const recordingCancelCount=h.count('audio-cancel');
    media.options.onError(Object.assign(Error('合成麦克风设备错误'),{source:'microphone'}));await h.until(()=>!media.microphone&&h.count('audio-cancel')>recordingCancelCount,'Microphone error did not stop recording');
    assert.equal(h.d.querySelector('.voice-status').textContent,'出错了');assert.equal(media.playing,false);assert.equal(h.count('microphone-start'),1);assert.equal(h.count('transcribe'),0);
  },{muted:false});
  await check('model requests to execute only highlight the plan; execution requires the explicit button',async h=>{
    h.setSendReply('现在让 Claude 去执行这个方案。');await h.send('我们先讨论方案');await h.until(()=>h.d.querySelector('.voice-caption').textContent.includes('让 Claude'),'Reply missing');h.emit('onVoiceChatState',{...h.current(),highlightExecute:true});await h.tick();assert.equal(h.count('execute'),0);
    h.d.querySelector('.voice-tab[data-pane="plan"]').click();h.button('让 Claude 去执行').click();await h.until(()=>h.count('execute')===1,'Explicit plan execution did not reach API');const request=h.calls.find(item=>item.method==='execute').payload;assert.equal(request.planId,h.current().plan.id);assert.equal(request.revision,1);assert.equal(request.destination,'new-window');assert.deepEqual(Object.keys(request).sort(),['destination','planId','revision']);
  },{plan:true});
  await check('editing and saving a plan only persists the edited document without executing it',async h=>{
    h.d.querySelector('.voice-tab[data-pane="plan"]').click();const title=h.d.querySelector('input[aria-label="方案标题"]');title.value='<img src=x onerror=alert(1)> 修改后的方案';title.dispatchEvent(new h.w.Event('input',{bubbles:true}));h.button('保存方案').click();await h.until(()=>h.count('save-plan')===1,'Plan edit was not saved');await h.tick();assert.equal(h.count('execute'),0);assert.equal(h.current().plan.revision,2);assert.equal(h.current().plan.title,title.value);assert.equal(h.d.querySelector('.voice-pane[aria-label="方案"] img'),null);assert.equal(h.calls.find(item=>item.method==='save-plan').payload.exportToProject,false);
  },{plan:true});
  await check('switching from a saved plan to a new chat clears its hidden fields, and reopening history restores the correct plan',async h=>{
    const original=clone(h.current()),fresh={...original,id:crypto.randomUUID(),plan:undefined,messages:[]};h.d.querySelector('.voice-tab[data-pane="plan"]').click();const title=h.d.querySelector('[aria-label="方案标题"]');assert.equal(title.parentElement.hidden,false);assert.equal(title.value,original.plan.title);
    h.queueStart(fresh);h.button('历史').click();h.button('新语音聊天').click();await h.until(()=>h.count('start')===2&&!h.d.querySelector('[aria-label="聊天模型"]').disabled,'New voice chat did not finish loading');h.button('方案').click();
    assert.equal(title.parentElement.hidden,true);assert.equal(title.value,'');assert.deepEqual([...h.d.querySelectorAll('.voice-plan-field textarea')].map(n=>n.value),['','','','','','']);assert.equal(h.button('让 Claude 去执行').disabled,true);assert.equal(h.count('save-plan'),0);
    h.queueStart(original);h.button('历史').click();await h.until(()=>h.d.querySelector('.voice-list-item'),'History list not loaded');h.d.querySelector('.voice-list-item').click();await h.until(()=>h.count('start')===3&&!h.d.querySelector('[aria-label="聊天模型"]').disabled,'Saved history did not finish loading');assert.equal(title.parentElement.hidden,false);assert.equal(title.value,original.plan.title);assert.equal(h.d.querySelector('.voice-plan-field textarea').value,original.plan.sections.goal);assert.equal(h.count('save-plan'),0);
  },{plan:true});
  await check('a dirty old plan is saved once before switching, and late old state never restores it in a planless chat',async h=>{
    const original=clone(h.current()),pending=h.deferPlanSave();h.button('方案').click();const title=h.d.querySelector('[aria-label="方案标题"]');title.value='旧聊天未保存的修改';title.dispatchEvent(new h.w.Event('input',{bubbles:true}));
    h.emit('onVoiceChatState',{...original,updatedAt:2000});assert.equal(title.value,'旧聊天未保存的修改');h.queueStart({...original,id:crypto.randomUUID(),plan:null,messages:[]});h.button('新语音聊天').click();await h.until(()=>h.count('save-plan')===1,'Switch did not save the old dirty plan');assert.equal(h.count('start'),1);
    const saved={...original,plan:{...original.plan,title:'旧聊天未保存的修改',revision:2}};pending.resolve(saved);await h.until(()=>h.count('start')===2&&!h.d.querySelector('[aria-label="聊天模型"]').disabled,'Switch did not finish after save');h.emit('onVoiceChatState',saved);h.button('方案').click();assert.equal(title.parentElement.hidden,true);assert.equal(title.value,'');
    await h.send('新的聊天内容');assert.equal(h.count('save-plan'),1);assert.equal(h.count('execute'),0);
  },{plan:true});
  await check('ending during a delayed history switch cannot rehydrate the previous plan on a later fresh open',async h=>{
    const original=clone(h.current()),pending=deferred(),fresh={...original,id:crypto.randomUUID(),plan:undefined,messages:[]};h.button('方案').click();h.queueStart(pending.promise);h.button('新语音聊天').click();await h.until(()=>h.count('start')===2,'Delayed new chat did not begin');h.button('结束').click();await h.until(()=>h.d.querySelector('.voice-root').hidden,'End did not close a loading panel');pending.resolve(fresh);await h.tick();await h.tick();assert.equal(h.d.querySelector('.voice-root').hidden,true);
    h.queueStart(fresh);await h.panel.open();h.button('方案').click();const title=h.d.querySelector('[aria-label="方案标题"]');assert.equal(title.parentElement.hidden,true);assert.equal(title.value,'');assert.equal(h.count('execute'),0);assert.equal(h.count('save-plan'),0);
  },{plan:true});
  await check('ending while an execute click is awaiting a dirty-plan save never launches Claude',async h=>{
    const pending=h.deferPlanSave();h.d.querySelector('.voice-tab[data-pane="plan"]').click();const title=h.d.querySelector('input[aria-label="方案标题"]');title.value='尚未保存的修改';title.dispatchEvent(new h.w.Event('input',{bubbles:true}));
    h.button('让 Claude 去执行').click();await h.until(()=>h.count('save-plan')===1,'Execution did not await the edited plan');assert.equal(h.count('execute'),0);h.button('结束').click();await h.tick();
    pending.resolve({...h.current(),plan:{...h.current().plan,title:title.value,revision:2}});await h.until(()=>h.d.querySelector('.voice-root').hidden,'End did not finish after saving');assert.equal(h.count('execute'),0);assert.equal(h.count('end'),1);assert.equal(h.count('save-plan'),1);
  },{plan:true});
  await check('ending during recording stops audio before a dirty-plan save fails and preserves the unsaved plan',async h=>{
    const pending=h.deferPlanSave();h.d.querySelector('.voice-tab[data-pane="plan"]').click();const title=h.d.querySelector('input[aria-label="方案标题"]');title.value='需要保留的未保存方案';title.dispatchEvent(new h.w.Event('input',{bubbles:true}));
    h.d.querySelector('.voice-orb-hit').click();await h.until(()=>h.mediaInstances[0].microphone,'Recording did not start');const afterStart=h.calls.length,cancelCount=h.count('audio-cancel');h.button('结束').click();
    await h.until(()=>h.count('save-plan')===1,'Ending did not attempt to save the edited plan');assert.equal(h.mediaInstances[0].microphone,false);assert.ok(h.count('audio-cancel')>cancelCount);assert.equal(h.count('end'),0);
    const endingCalls=h.calls.slice(afterStart).map(item=>item.method);assert.ok(endingCalls.indexOf('microphone-cancel')>=0&&endingCalls.indexOf('microphone-cancel')<endingCalls.indexOf('save-plan'));assert.ok(endingCalls.indexOf('audio-cancel')>=0&&endingCalls.indexOf('audio-cancel')<endingCalls.indexOf('save-plan'));
    pending.reject(Error('合成保存失败，请重试'));await h.until(()=>h.d.querySelector('.voice-notice').textContent.includes('合成保存失败'),'Save failure was not shown');await h.tick();
    assert.equal(h.mediaInstances[0].microphone,false);assert.equal(h.mediaInstances[0].playing,false);assert.equal(h.count('microphone-start'),1);assert.equal(h.count('transcribe'),0);assert.equal(h.count('end'),0);assert.equal(h.count('execute'),0);assert.equal(h.d.querySelector('.voice-root').hidden,false);assert.equal(title.value,'需要保留的未保存方案');
  },{plan:true});
  await check('configured online recognition streams partials and preserves final text without sending it automatically',async h=>{
    const recognition=h.d.querySelector('[aria-label="识别方式"]');assert.equal(recognition.value,'online:fixture-speech');
    h.button('开始说话').click();await h.until(()=>h.count('online-asr-chunk')===1,'Online PCM did not reach the service');
    const requestId=h.calls.find(v=>v.method==='online-asr-start').payload.requestId;h.emit('onVoiceOnlineEvent',{requestId,text:'在线识别中',final:false});await h.tick();assert.match(h.d.querySelector('.voice-caption').textContent,/在线识别中/);
    h.button('说完了').click();await h.until(()=>h.count('online-asr-finish')===1&&h.d.querySelector('.voice-status').textContent==='已听清','Final recognition missing');assert.equal(h.d.querySelector('.voice-draft textarea').value,'在线识别的合成文字');assert.equal(h.count('transcribe'),0);assert.equal(h.count('send'),0);
  },{online:true});
  for(const recognition of ['whisper','mac','online'])await check('manual draft edits survive a late '+recognition+' transcription result and a later repaint',async h=>{
    const pending=recognition==='whisper'?h.deferTranscribe():recognition==='mac'?h.deferRealtimeStop():h.deferOnlineFinish(),method=recognition==='whisper'?'transcribe':recognition==='mac'?'realtime-stop':'online-asr-finish';
    h.button('开始说话').click();await h.until(()=>h.mediaInstances[0].microphone,'Recording did not start');await h.tick();
    h.button('说完了').click();await h.until(()=>h.count(method)===1,'Manual stop did not begin transcription');
    const draft=h.d.querySelector('.voice-draft textarea'),manual='我手动补充的文字，不能被旧转写替换';draft.focus();draft.value=manual;draft.dispatchEvent(new h.w.Event('input',{bubbles:true}));
    pending.resolve({text:'这是迟到的识别结果'});await h.tick();await h.tick();assert.equal(draft.value,manual);
    draft.blur();h.emit('onVoiceChatState',h.current());await h.tick();assert.equal(draft.value,manual);assert.equal(h.mediaInstances[0].microphone,false);assert.equal(h.count('send'),0);assert.equal(h.count('transcribe'),recognition==='whisper'?1:0);assert.notEqual(h.d.querySelector('.voice-status').textContent,'转写中');
  },{online:recognition==='online',mac:recognition==='mac'});
  for(const recognition of ['mac','online'])await check('typing during '+recognition+' recording stops recognition and ignores later partials after blur',async h=>{
    h.button('开始说话').click();const method=recognition==='mac'?'realtime-start':'online-asr-start';await h.until(()=>h.count(method)===1&&h.mediaInstances[0].microphone,'Recognition did not start');await h.tick();
    const requestId=h.calls.find(item=>item.method===method).payload.requestId,emit=text=>h.emit(recognition==='mac'?'onVoiceAudioEvent':'onVoiceOnlineEvent',{requestId,text,...(recognition==='mac'?{kind:'realtime',type:'partial'}:{final:false})});
    emit('先前的实时转写');await h.tick();const draft=h.d.querySelector('.voice-draft textarea');assert.equal(draft.value,'先前的实时转写');const cancels=h.count('audio-cancel');
    draft.focus();draft.value='保留我的手工修正';draft.dispatchEvent(new h.w.Event('input',{bubbles:true}));await h.tick();emit('迟到且不应该显示的实时结果');draft.blur();h.emit('onVoiceChatState',h.current());await h.tick();
    assert.equal(draft.value,'保留我的手工修正');assert.equal(h.mediaInstances[0].microphone,false);assert.ok(h.count('audio-cancel')>cancels);assert.equal(h.count('send'),0);assert.equal(h.count('transcribe'),0);assert.equal(h.count('online-asr-finish'),0);assert.notEqual(h.d.querySelector('.voice-status').textContent,'在听');
  },{online:recognition==='online',mac:recognition==='mac'});
  await check('typing while microphone preparation is pending preserves the draft and prevents a late recording start',async h=>{
    const pending=h.deferListening();h.button('开始说话').click();await h.until(()=>h.count('begin-listening')===1,'Preparation did not reach main');
    const draft=h.d.querySelector('.voice-draft textarea');draft.focus();draft.value='准备期间手动输入';draft.dispatchEvent(new h.w.Event('input',{bubbles:true}));pending.resolve({ready:true});await h.tick();await h.tick();
    assert.equal(draft.value,'准备期间手动输入');assert.equal(h.count('microphone-start'),0);assert.equal(h.count('transcribe'),0);assert.equal(h.count('send'),0);
  });
  await check('a late cancelled Mac stop cannot clear the next recording identity or replace its final transcript',async h=>{
    const oldStop=h.deferRealtimeStop();h.button('开始说话').click();await h.until(()=>h.count('realtime-start')===1,'First Mac recognition did not start');await h.tick();h.button('说完了').click();await h.until(()=>h.count('realtime-stop')===1,'First Mac stop did not start');
    const draft=h.d.querySelector('.voice-draft textarea');draft.focus();draft.value='取消旧转写后重新录音';draft.dispatchEvent(new h.w.Event('input',{bubbles:true}));await h.tick();draft.blur();
    h.button('开始说话').click();await h.until(()=>h.count('realtime-start')===2,'Fresh Mac recognition did not start');await h.tick();const requestId=h.calls.filter(item=>item.method==='realtime-start').at(-1).payload.requestId;
    oldStop.resolve({text:'旧一轮的迟到结果'});await h.tick();await h.tick();h.emit('onVoiceAudioEvent',{kind:'realtime',type:'partial',requestId,text:'新一轮的实时识别'});await h.tick();assert.equal(draft.value,'新一轮的实时识别');
    const newStop=h.deferRealtimeStop();h.button('说完了').click();await h.until(()=>h.count('realtime-stop')===2,'Fresh Mac stop did not start');newStop.resolve({text:'新一轮的最终识别'});await h.until(()=>h.d.querySelector('.voice-status').textContent==='已听清','Fresh final transcript missing');assert.equal(draft.value,'新一轮的最终识别');assert.equal(h.count('send'),0);
  },{mac:true});
  for(const recognition of ['whisper','mac'])await check('manually stopping a fresh '+recognition+' recording after an earlier draft edit still completes transcription',async h=>{
    const draft=h.d.querySelector('.voice-draft textarea');draft.value='上一轮的手动草稿';draft.dispatchEvent(new h.w.Event('input',{bubbles:true}));
    h.button('开始说话').click();await h.until(()=>h.mediaInstances[0].microphone,'Recording did not start');await h.tick();h.button('说完了').click();
    await h.until(()=>h.d.querySelector('.voice-status').textContent==='已听清','Manual stop lost the valid final transcript');assert.equal(h.d.querySelector('.voice-draft textarea').value,'合成识别文本');assert.equal(h.mediaInstances[0].microphone,false);assert.equal(h.count(recognition==='mac'?'realtime-stop':'transcribe'),1);assert.equal(h.count('send'),0);
  },{mac:recognition==='mac'});
  await check('online speech is routed through the online client and remains cancellable during actual playback',async h=>{
    assert.equal(h.d.querySelector('[aria-label="朗读引擎"]').value,'online:fixture-speech');await h.send('在线朗读');await h.until(()=>h.count('play')===1,'Online speech did not play');assert.equal(h.count('online-tts-start'),1);assert.equal(h.count('synthesize'),0);assert.equal(h.d.querySelector('.voice-status').textContent,'在说');
    h.button('结束').click();await h.until(()=>h.d.querySelector('.voice-root').hidden,'Online speech prevented end');assert.equal(h.mediaInstances[0].playing,false);assert.ok(h.count('online-cancel')>0);
  },{online:true,muted:false});
  await check('reopening after a preview awaits previous audio cleanup never starts a late paid preview',async h=>{
    const gate=h.deferAudioCancel();h.button('试听这个声音').click();await h.until(()=>h.count('audio-cancel')>0,'Preview did not wait for cleanup');h.button('结束').click();await h.until(()=>h.d.querySelector('.voice-root').hidden,'End did not finish');await h.panel.open();gate.resolve(true);await h.tick();await h.tick();assert.equal(h.count('synthesize'),0);assert.equal(h.count('online-tts-start'),0);assert.equal(h.count('play'),0);
  },{online:true,muted:false});
  async function trainingManager(h){await h.panel.openSettings();await h.until(()=>h.button('管理音色'),'Service list missing');h.button('管理音色').click();await h.until(()=>h.button('确认激活费用'),'Clone manager missing');assert.ok(h.button('训练试听'),'Training preview button missing');}
  await check('training preview plays only platform bytes at current volume without awaiting a pending voice catalogue',async h=>{
    await trainingManager(h);assert.equal(h.button('试听').disabled,true);h.button('训练试听').click();h.button('训练试听').click();await h.until(()=>h.count('play')===1,'Training preview waited for catalogue or failed to play');
    assert.equal(h.count('training-preview'),1);assert.deepEqual(clone(h.calls.find(v=>v.method==='training-preview').payload),{serviceId:'fixture-training',id:'CrabVoice_fixture'});for(const method of ['synthesize','prepare','online-tts-start','send','execute'])assert.equal(h.count(method),0,method);
    const playback=h.calls.find(v=>v.method==='play').payload;assert.equal(playback.volume,0.7);assert.equal(playback.mime,'audio/mpeg');const activity=h.calls.find(v=>v.method==='wake-activity'&&v.payload.active);assert.equal(activity.payload.kind,'playback');
    h.mediaInstances[0].playing=false;h.mediaInstances[0].playGate.resolve();await h.until(()=>playback.bytes.every(v=>v===0),'Preview bytes not cleared after completion');await h.until(()=>h.calls.some(v=>v.method==='wake-activity'&&!v.payload.active&&v.payload.id===activity.payload.id),'Playback lease not released');assert.equal(h.count('microphone-start'),0);
  },{training:true,muted:false,deferInitialVoices:true});
  for(const reason of ['stop','tab','end','account','mute'])await check('late training preview is cleared and never played after '+reason,async h=>{
    await trainingManager(h);const pending=h.deferTrainingPreview();h.button('训练试听').click();await h.until(()=>h.count('training-preview')===1,'Preview request missing');const cancellations=h.count('online-cancel');
    if(reason==='stop')h.button('停止本次操作').click();else if(reason==='tab')h.button('完成').click();else if(reason==='end')h.button('结束').click();else if(reason==='mute')h.button('静音').click();else h.emit('onVoiceAudioEvent',{kind:'services-changed'});
    await h.until(()=>h.count('online-cancel')>cancellations,'Preview was not cancelled');const bytes=new h.w.Uint8Array([73,68,51,2]);pending.resolve({bytes,mime:'audio/mpeg',engine:'doubao',voice:'CrabVoice_fixture'});await h.until(()=>bytes.every(v=>v===0),'Late preview bytes not cleared');assert.equal(h.count('play'),0);assert.equal(h.count('online-tts-start'),0);assert.equal(h.count('synthesize'),0);
  },{training:true,muted:false});
  await check('stopping platform training playback releases its exact KWS lease and does not start recording',async h=>{
    await trainingManager(h);h.button('训练试听').click();await h.until(()=>h.count('play')===1,'Preview did not start');const activity=h.calls.find(v=>v.method==='wake-activity'&&v.payload.active),bytes=h.calls.find(v=>v.method==='play').payload.bytes;
    h.button('停止本次操作').click();await h.until(()=>!h.mediaInstances[0].playing&&bytes.every(v=>v===0),'Preview continued after stop');await h.until(()=>h.calls.some(v=>v.method==='wake-activity'&&v.payload.id===activity.payload.id&&!v.payload.active),'KWS activity remained held');assert.equal(h.count('microphone-start'),0);
  },{training:true,muted:false});
  await check('leaving the service page does not cancel unrelated ordinary online speech',async h=>{
    await h.send('继续正常朗读');await h.until(()=>h.count('play')===1,'Ordinary online speech did not start');await h.panel.openSettings();await h.until(()=>h.button('管理音色'),'Service list missing');const cancellations=h.count('online-cancel');h.button('完成').click();await h.tick();await h.tick();assert.equal(h.count('online-cancel'),cancellations);assert.equal(h.mediaInstances[0].playing,true);
    h.mediaInstances[0].playing=false;h.mediaInstances[0].playGate.resolve();
  },{online:true,muted:false});
  await check('leaving during training preview cleanup prevents even a late preview request',async h=>{
    await trainingManager(h);const cleanup=h.deferAudioCancel(),before=h.count('audio-cancel');h.button('训练试听').click();await h.until(()=>h.count('audio-cancel')>before,'Preview did not wait for cleanup');h.button('完成').click();cleanup.resolve(true);await h.tick();await h.tick();assert.equal(h.count('training-preview'),0);assert.equal(h.count('play'),0);
  },{training:true,muted:false});
  await check('stopping a training preview preserves the pending recognized chat draft',async h=>{
    h.button('开始说话').click();await h.until(()=>h.mediaInstances[0].microphone,'Recording did not start');await h.tick();h.button('说完了').click();await h.until(()=>h.d.querySelector('.voice-status').textContent==='已听清','Final transcript missing');const draft=h.d.querySelector('.voice-draft textarea'),text=draft.value;
    await trainingManager(h);h.button('训练试听').click();await h.until(()=>h.count('play')===1,'Preview did not start');h.button('停止本次操作').click();await h.until(()=>!h.mediaInstances[0].playing,'Preview did not stop');assert.equal(draft.value,text);assert.equal(h.d.querySelector('.voice-status').textContent,'已听清');assert.equal(h.d.querySelector('.voice-caption').textContent,text);assert.equal(h.count('send'),0);
  },{training:true,muted:false});
  for(const route of ['stop','tab'])await check('cancelled training download with an empty draft returns to idle and removes its fetching notice via '+route,async h=>{
    const priorCaption=h.d.querySelector('.voice-caption').textContent;await trainingManager(h);const pending=h.deferTrainingPreview();h.button('训练试听').click();await h.until(()=>h.count('training-preview')===1,'Preview request missing');
    if(route==='stop')h.button('停止本次操作').click();else{h.button('完成').click();await h.panel.openSettings();}await h.tick();await h.tick();
    assert.equal(h.d.querySelector('.voice-draft textarea').value,'');assert.equal(h.d.querySelector('.voice-status').textContent,'待机');assert.doesNotMatch(h.d.querySelector('.voice-notice').textContent,/正在获取|正在播放/);assert.doesNotMatch(h.d.querySelector('.voice-heading').textContent,/确认.*发出去/);assert.equal(h.d.querySelector('.voice-caption').textContent,priorCaption);
    const bytes=new h.w.Uint8Array([73,68,51,2]);pending.resolve({bytes,mime:'audio/mpeg',engine:'doubao',voice:'CrabVoice_fixture'});await h.until(()=>bytes.every(v=>v===0),'Late bytes not cleared');assert.equal(h.d.querySelector('.voice-status').textContent,'待机');assert.equal(h.count('send'),0);assert.equal(h.count('microphone-start'),0);
  },{training:true,muted:false});
  await check('training cancellation restores a hand-written draft without replacing it with the preview label',async h=>{
    const draft=h.d.querySelector('.voice-draft textarea');draft.value='还没有发送的手写草稿';draft.dispatchEvent(new h.w.Event('input',{bubbles:true}));await trainingManager(h);h.button('训练试听').click();await h.until(()=>h.count('play')===1,'Preview did not play');h.button('停止本次操作').click();await h.until(()=>!h.mediaInstances[0].playing,'Preview did not stop');assert.equal(draft.value,'还没有发送的手写草稿');assert.equal(h.d.querySelector('.voice-status').textContent,'已听清');assert.equal(h.d.querySelector('.voice-caption').textContent,draft.value);assert.equal(h.count('send'),0);
  },{training:true,muted:false});
  await check('pausing during training download stays paused after cancellation and rejects another preview',async h=>{
    await trainingManager(h);const pending=h.deferTrainingPreview();h.button('训练试听').click();await h.until(()=>h.count('training-preview')===1,'Preview request missing');h.d.querySelector('.voice-orb-hit').dispatchEvent(new h.w.MouseEvent('contextmenu',{bubbles:true,clientX:200,clientY:200}));h.button('暂停').click();await h.until(()=>h.count('pause')===1,'Pause request missing');assert.equal(h.d.querySelector('.voice-status').textContent,'已暂停');assert.doesNotMatch(h.d.querySelector('.voice-notice').textContent,/正在获取|正在播放/);
    const bytes=new h.w.Uint8Array([73,68,51,2]);pending.resolve({bytes,mime:'audio/mpeg',engine:'doubao',voice:'CrabVoice_fixture'});await h.until(()=>bytes.every(v=>v===0)&&!h.button('训练试听').disabled,'Preview cleanup incomplete');h.button('训练试听').click();await h.tick();assert.equal(h.count('training-preview'),1);assert.equal(h.d.querySelector('.voice-status').textContent,'已暂停');assert.equal(h.count('microphone-start'),0);assert.equal(h.count('send'),0);
  },{training:true,muted:false});
  await check('training preview captions describe only fetching and playing audio then restore the prior empty prompt',async h=>{
    const priorCaption=h.d.querySelector('.voice-caption').textContent;await trainingManager(h);const pending=h.deferTrainingPreview();h.button('训练试听').click();await h.until(()=>h.count('training-preview')===1,'Preview request missing');assert.equal(h.d.querySelector('.voice-caption').textContent,'正在获取平台提供的训练试听…');
    const bytes=new h.w.Uint8Array([73,68,51,2]);pending.resolve({bytes,mime:'audio/mpeg',engine:'doubao',voice:'CrabVoice_fixture'});await h.until(()=>h.count('play')===1,'Preview did not play');assert.equal(h.d.querySelector('.voice-caption').textContent,'正在播放平台提供的训练试听。');h.mediaInstances[0].playing=false;h.mediaInstances[0].playGate.resolve();await h.until(()=>bytes.every(v=>v===0),'Preview did not finish');assert.equal(h.d.querySelector('.voice-caption').textContent,priorCaption);assert.equal(h.d.querySelector('.voice-status').textContent,'待机');
  },{training:true,muted:false});
  await check('unavailable platform preview reports its fixed error without falling back to formal synthesis',async h=>{
    await trainingManager(h);const pending=h.deferTrainingPreview();h.button('训练试听').click();await h.until(()=>h.count('training-preview')===1,'Preview request missing');pending.resolve({error:'平台暂未提供可播放的训练试听'});await h.until(()=>h.d.querySelector('.voice-notice').textContent.includes('平台暂未提供'),'Unavailable preview error not shown');assert.doesNotMatch(h.d.querySelector('.voice-caption').textContent,/正在获取|正在播放|等待聊天模型/);assert.equal(h.count('play'),0);assert.equal(h.count('online-tts-start'),0);assert.equal(h.count('synthesize'),0);
  },{training:true,muted:false});
  for(const [width,height] of [[390,844],[1280,900]])await check('voice panel fits '+width+'px viewport without horizontal overflow',async h=>{
    await new Promise(resolve=>h.w.requestAnimationFrame(()=>h.w.requestAnimationFrame(resolve)));const panel=h.d.querySelector('.voice-panel'),bounds=panel.getBoundingClientRect();assert.ok(bounds.left>=-1&&bounds.right<=width+1,JSON.stringify({left:bounds.left,right:bounds.right,width}));assert.ok(panel.scrollWidth<=panel.clientWidth+1,JSON.stringify({scroll:panel.scrollWidth,client:panel.clientWidth}));assert.ok(h.d.documentElement.scrollWidth<=width+1);
  },{width,height});
  await check('a 1280 by 688 desktop viewport keeps its send button visible without scrolling',async h=>{
    await new Promise(resolve=>h.w.requestAnimationFrame(()=>h.w.requestAnimationFrame(resolve)));const stage=h.d.querySelector('.voice-stage'),send=h.button('发送');
    assert.equal(stage.scrollTop,0);const button=send.getBoundingClientRect(),viewport=stage.getBoundingClientRect();
    assert.ok(button.top>=viewport.top-1&&button.bottom<=viewport.bottom+1,JSON.stringify({button:{top:button.top,bottom:button.bottom},stage:{top:viewport.top,bottom:viewport.bottom}}));assert.ok(button.bottom<=688);
  },{width:1280,height:688});
  await check('context scope is plain text and leaves the send button visible in a short window',async h=>{
    const text='本轮参考最近18轮完整对话；更早记录仍保留。<img src=x>';
    h.emit('onVoiceChatState',{...h.current(),contextNotice:text});await h.tick();
    const note=h.d.querySelector('.voice-context-notice');assert.ok(note);assert.equal(note.hidden,false);assert.equal(note.textContent,text);assert.equal(note.querySelector('img'),null);
    await new Promise(resolve=>h.w.requestAnimationFrame(resolve));const bounds=h.button('发送').getBoundingClientRect();assert.ok(bounds.top>=0&&bounds.bottom<=688);
    h.emit('onVoiceChatState',{...h.current(),contextNotice:''});await h.tick();assert.equal(note.hidden,true);assert.equal(note.textContent,'');
    h.emit('onVoiceChatState',{...h.current()});await h.tick();assert.equal(note.hidden,true);
  },{width:1280,height:688});
  await check('listening without partial text never asks the user to click to start again',async h=>{
    h.button('开始说话').click();await h.until(()=>h.mediaInstances[0].microphone,'Listening did not start');
    assert.equal(h.d.querySelector('.voice-caption').textContent,'正在听，可以直接说话。');
    const input=h.d.querySelector('.voice-draft textarea');input.value='手工草稿';input.dispatchEvent(new h.w.Event('input',{bubbles:true}));
    await h.until(()=>!h.mediaInstances[0].microphone,'Manual edit did not stop recognition');assert.equal(h.d.querySelector('.voice-caption').textContent,'手工草稿');
  });
  await check('voice settings have one authoritative page and only the explicit menu opens it',async h=>{
    assert.equal(h.d.querySelectorAll('.voice-settings-dialog').length,1);
    assert.equal(h.d.querySelector('.voice-settings-dialog').hidden,true);
    assert.deepEqual([...h.d.querySelectorAll('.voice-tab')].map(v=>v.textContent),['方案','资料','历史']);
    h.d.querySelector('.voice-orb-hit').dispatchEvent(new h.w.MouseEvent('contextmenu',{bubbles:true,clientX:100,clientY:100}));
    h.button('语音设置').click();await h.until(()=>!h.d.querySelector('.voice-settings-dialog').hidden,'Settings menu did not open');
    const input=h.d.querySelector('[aria-label="连续对话"]');input.checked=true;input.dispatchEvent(new h.w.Event('change',{bubbles:true}));await h.tick();await h.tick();
    assert.equal(h.d.querySelectorAll('[aria-label="连续对话"]').length,1);
    assert.equal(h.d.querySelector('[aria-label="语音任务权限"]').options[0].value,'acceptEdits');
    h.button('完成').click();await h.until(()=>h.d.querySelector('.voice-settings-dialog').hidden,'Settings did not close');
    assert.equal(h.count('microphone-start'),0);
  });
  for(const mode of ['whisper','mac','online'])await check('settings recognition test uses '+mode+' without sending or executing the result',async h=>{
    await h.panel.openSettings();h.button('测试一下识别').click();await h.until(()=>h.button('说完了，查看测试结果'),'Test microphone did not start');
    h.button('说完了，查看测试结果').click();await h.until(()=>h.button('测试一下识别')&&!h.button('测试一下识别').disabled,'Test did not finish');
    assert.match(h.d.querySelector('.voice-settings-dialog').textContent,/识别结果：/);
    assert.equal(h.count(mode==='mac'?'realtime-stop':mode==='online'?'online-asr-finish':'transcribe'),1);
    assert.equal(h.count('send'),0);assert.equal(h.count('execute'),0);assert.equal(h.mediaInstances[0].microphone,false);
  },{mac:mode==='mac',online:mode==='online'});
  await check('closing settings while microphone permission is pending never starts a late recording',async h=>{
    await h.panel.openSettings();const gate=h.deferListening();h.button('测试一下识别').click();await h.until(()=>h.count('begin-listening')===1,'Permission not requested');
    h.button('完成').click();await h.until(()=>h.d.querySelector('.voice-settings-dialog').hidden,'Settings did not close');gate.resolve({ready:true});await h.tick();await h.tick();
    assert.equal(h.count('microphone-start'),0);assert.equal(h.count('send'),0);
  });
  await check('voice preview works from settings after closing chat and does not reopen it',async h=>{
    h.button('结束').click();await h.until(()=>h.d.querySelector('.voice-root').hidden,'Chat did not close');const starts=h.count('start');
    await h.panel.openSettings();await h.until(()=>!h.button('试听这个声音').disabled,'Voices not ready');h.button('试听这个声音').click();await h.until(()=>h.count('play')===1,'Settings preview did not play');
    h.button('完成').click();await h.until(()=>!h.mediaInstances[0].playing,'Preview was not stopped');
    assert.equal(h.count('start'),starts);assert.equal(h.count('microphone-start'),0);assert.equal(h.count('send'),0);
  },{muted:false});
  await check('legacy voice choices migrate once and old local keys disappear only after acknowledgement',async h=>{
    assert.equal(h.count('migrate-prefs'),1);assert.deepEqual(clone(h.calls.find(c=>c.method==='migrate-prefs').payload),{continuous:false,fastResponse:true,silenceMs:3000});
    for(const key of ['voice-continuous','voice-fast-response','voice-continuous-pause'])assert.equal(h.w.localStorage.getItem(key),null);
    await h.panel.openSettings();assert.equal(h.count('migrate-prefs'),1);assert.equal(h.d.querySelector('[aria-label="停顿多长算说完"]').value,'3000');
  },{legacy:true});
  await check('failed preference migration preserves previous choices and offers recovery without microphone access',async h=>{
    assert.equal(h.w.localStorage.getItem('voice-continuous'),'false');assert.equal(h.w.localStorage.getItem('voice-continuous-pause'),'3000');
    assert.match(h.d.querySelector('.voice-notice').textContent,/旧设置保存失败/);assert.equal(h.count('microphone-start'),0);assert.equal(h.count('send'),0);
  },{legacy:'fail'});
  await check('voice barge ducks and restores actual playback, promotes one microphone and persists the interrupted reply',async h=>{
    await h.send('请回答');await h.until(()=>h.count('barge-start')===1,'Monitor not ready');const mic=h.mediaInstances[0],before=h.count('microphone-start');
    h.bargeAction('duck');assert.equal(h.calls.filter(c=>c.method==='volume').at(-1).payload,.35);h.bargeAction('restore');assert.equal(h.calls.filter(c=>c.method==='volume').at(-1).payload,.7);
    h.bargeAction('interrupt');await h.until(()=>h.d.querySelector('.voice-status').textContent==='在听'&&h.count('attach-capture')===1,'No promoted listening');
    assert.equal(h.count('microphone-start'),before);assert.equal(mic.microphone,true);assert.equal(mic.playing,false);assert.equal(h.count('interrupt-reply'),1);assert.equal(h.current().messages.at(-1).status,'cancelled');assert.match(h.d.querySelector('.voice-discussion').textContent,/已打断/);
  },{muted:false,barge:true,training:true});
  await check('disabling sound interruption remains effective in continuous mode',async h=>{
    await h.send('朗读');await h.until(()=>h.count('play')===1,'No playback');assert.equal(h.count('interrupt-start'),0);assert.equal(h.count('microphone-start'),0);h.emit('onVoiceInterruptEvent',{kind:'keyword',word:'停一下'});await h.tick();assert.equal(h.count('interrupt-reply'),0);assert.equal(h.mediaInstances[0].playing,true);
  },{muted:false,barge:true,interruptEnabled:false,continuous:true});
  await check('Mac interruption transcribes the full reserved utterance without opening another microphone',async h=>{
    await h.send('朗读');await h.until(()=>h.count('barge-start')===1,'No barge');h.emit('onVoiceInterruptEvent',{kind:'keyword',word:'等一下'});await h.until(()=>h.count('attach-capture')===1,'No promoted capture');h.d.querySelector('.voice-orb-hit').click();await h.until(()=>h.count('interrupt-transcribe')===1,'No full Mac transcription');await h.tick();
    assert.equal(h.count('realtime-start'),0);assert.equal(h.count('microphone-start'),1);assert.match(h.d.querySelector('.voice-draft textarea').value,/保留开头的完整插话/);
  },{muted:false,barge:true,mac:true});
  await check('cancelling full Mac interruption transcription stops its worker and ignores the late transcript',async h=>{
    await h.send('朗读');await h.until(()=>h.count('barge-start')===1,'No barge');h.bargeAction('interrupt');await h.until(()=>h.count('attach-capture')===1,'No capture');const late=h.deferTranscribe();h.d.querySelector('.voice-orb-hit').click();await h.until(()=>h.count('interrupt-transcribe')===1,'No transcription');
    const stopped=h.count('interrupt-stop'),draft=h.d.querySelector('.voice-draft textarea');draft.value='手动的新想法';draft.dispatchEvent(new h.w.Event('input',{bubbles:true}));await h.until(()=>h.count('interrupt-stop')>stopped,'Native transcriber not cancelled');late.resolve({text:'迟到的旧插话'});await h.tick();await h.tick();assert.equal(draft.value,'手动的新想法');assert.equal(h.count('send'),1);
  },{muted:false,barge:true,mac:true});
  await check('online interruption forwards reserved PCM into the selected recognizer',async h=>{
    await h.send('朗读');await h.until(()=>h.count('barge-start')===1,'No barge');h.bargeAction('interrupt');await h.until(()=>h.count('online-asr-chunk')===1,'No reserved online PCM');assert.deepEqual(clone(h.calls.find(c=>c.method==='online-asr-chunk').payload.bytes),[7,0,8,0]);assert.equal(h.count('microphone-start'),1);
  },{muted:false,barge:true,online:true});
  await check('19.1 packaged rollover announcement and carry marker never enter the cumulative model reply stream',async h=>{
    const old=clone(h.current()),pending=h.deferSend();await h.send('接着回答');const user={id:crypto.randomUUID(),role:'user',text:'接着回答',status:'complete'},reply={id:crypto.randomUUID(),role:'assistant',text:'',status:'pending'};
    const rolled={...old,id:crypto.randomUUID(),rolledFrom:old.id,phase:'thinking',messages:[{id:crypto.randomUUID(),role:'assistant',text:'接上一段：旧内容摘要',status:'complete'},user,reply]};
    h.emit('onVoiceChatState',rolled);await h.tick();const done={...rolled,phase:'idle',messages:[...rolled.messages.slice(0,2),{...reply,text:'这是新一段的实际回答。',status:'complete'}]};h.emit('onVoiceChatState',done);pending.resolve(done);
    await h.until(()=>h.d.querySelector('.voice-caption').textContent.includes('新一段的实际回答'),'rollover reply must remain readable');assert.doesNotMatch(h.d.querySelector('.voice-notice').textContent,/发生修改/);assert.notEqual(h.d.querySelector('.voice-status').textContent,'出错了');
  });
  // 19.1：主进程自动接段（rolledFrom）——面板切到新段、提示并保留，后续同段状态继续生效且不重复播报。
  await check('a rollover state switches to the new segment, announces it and keeps the notice',async h=>{
    const old=clone(h.current()),newId=crypto.randomUUID();
    const rolled={...old,id:newId,rolledFrom:old.id,phase:'thinking',messages:[
      {id:crypto.randomUUID(),role:'assistant',text:'接上一段：继续讨论',status:'complete'},
      {id:crypto.randomUUID(),role:'user',text:'接着说',status:'complete'},
      {id:crypto.randomUUID(),role:'assistant',text:'',status:'pending'}]};
    h.emit('onVoiceChatState',rolled);
    const notice=()=>h.d.querySelector('.voice-notice')?.textContent||'';
    await h.until(()=>/新的一段/.test(notice()),'接续提示未出现');
    h.emit('onVoiceChatState',{...rolled,phase:'idle',messages:rolled.messages.map((m,i)=>i===2?{...m,text:'可以开始。',status:'complete'}:m)});
    await h.tick();
    const shown=notice();assert.match(shown,/新的一段/);
    h.emit('onVoiceChatState',{...rolled,phase:'idle',messages:[...rolled.messages.slice(0,2),{id:crypto.randomUUID(),role:'assistant',text:'新一段的回复',status:'complete'}]});
    await h.tick();
    assert.equal(notice(),shown);
  });
  await check('8.4 separate ASR and TTS services only appear in their supported selectors and test the chosen recognizer',async h=>{
    await h.panel.openSettings();const recognition=h.d.querySelector('[aria-label="识别方式"]'),engine=h.d.querySelector('[aria-label="朗读引擎"]');
    assert.ok([...recognition.options].some(o=>o.value==='online:fixture-asr'));assert.ok(![...recognition.options].some(o=>o.value==='online:fixture-tts'));
    assert.ok([...engine.options].some(o=>o.value==='online:fixture-tts'));assert.ok(![...engine.options].some(o=>o.value==='online:fixture-asr'));
    const cards=[...h.d.querySelectorAll('.voice-service-card')],card=cards.find(n=>n.textContent.includes('fixture-asr')||n.textContent.includes('识别'))||cards[0];
    [...card.querySelectorAll('button')].find(b=>b.textContent==='测试识别').click();await h.until(()=>h.count('online-asr-start')===1,'没有开始选定的识别服务');
    assert.equal(h.calls.find(c=>c.method==='online-asr-start').payload.serviceId,'fixture-asr');h.button('说完了，查看测试结果').click();await h.until(()=>h.count('online-asr-finish')===1,'识别测试没有结束');
  },{compatible:true});
  return results;
}
