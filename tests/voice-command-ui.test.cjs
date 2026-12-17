'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),base=(process.env.CD_TEST_TMP || require('node:os').tmpdir());
if(!process.versions.electron){
  const test=require('node:test'),scratch=fs.mkdtempSync(path.join(base,'voice-command-ui-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),TMPDIR:scratch,XDG_CACHE_HOME:scratch};delete env.ELECTRON_RUN_AS_NODE;
  const result=spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:90000}),line=result.stdout?.split('\n').find(v=>v.startsWith('COMMAND_RESULTS='));
  test('command UI runs offline with isolated storage and no real audio devices',()=>{assert.equal(result.error,undefined,result.stderr);assert.equal(result.status,0,result.stdout+'\n'+result.stderr);assert.ok(line);});
  for(const item of line?JSON.parse(line.slice(16)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
  const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_DATA_DIR;if(!scratch?.startsWith(base+'/'))throw Error('Isolated data required');
  app.setPath('userData',scratch);app.setPath('sessionData',scratch);app.setPath('crashDumps',path.join(scratch,'crashes'));setTimeout(()=>app.exit(1),80000).unref();
  app.whenReady().then(async()=>{session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!d.url.startsWith('data:')}));session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));
    const win=new BrowserWindow({show:false,width:1280,height:900,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});
    try{await win.loadURL('data:text/html,<html><body></body></html>');console.log('COMMAND_RESULTS='+JSON.stringify(await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)})`)));app.exit(0);}catch(e){console.error(e);app.exit(1);}
  });
}
async function checks(root){
  const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),results=[];
  const tick=()=>new Promise(r=>setTimeout(r,0)),defer=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});promise.catch(()=>{});return {promise,resolve,reject};};
  async function until(fn){for(let i=0;i<600;i++){if(fn())return;await new Promise(r=>setTimeout(r,5));}throw Error('Synthetic wake transition timed out');}
  async function check(name,run,{recognition='mac',muted=false,interruptSpeech=false,realCommands=false,withSurface=false,quiet=false}={}){
    const frame=document.createElement('iframe');frame.style.cssText='width:1280px;height:900px';document.body.append(frame);const w=frame.contentWindow,d=w.document;
    Object.defineProperty(w.crypto,'randomUUID',{value:crypto.randomUUID});w.confirm=()=>true;w.fetch=()=>{throw Error('Network forbidden');};w.AudioContext=()=>{throw Error('Real audio forbidden');};
    const calls=[],errors=[],active=new Set(),activityKinds=new Map(),handlers=new Map(),plays=[];let grantGate=null,cancelGate=null,micGate=null,mediaOptions,media,synthesisGate=null,skipPlayStart=false;
    w.addEventListener('unhandledrejection',e=>{errors.push(String(e.reason));e.preventDefault();});
    const settings={enabled:true,word:'贾维斯',sensitivity:'normal',greeting:'你好，需要什么帮忙？',voiceCommandsEnabled:true};
    const state={id:crypto.randomUUID(),cwd:'/fixture',phase:'idle',modelKey:'ext:fixture/chat',models:[{key:'ext:fixture/chat',name:'合成模型',providerName:'测试'}],messages:[],plan:{id:crypto.randomUUID(),revision:1,cwd:'/fixture',title:'合成方案',sections:{}},permissionMode:'default',selectedPaths:[]};
    const prefs={recognition,engine:'edge',voice:'Fixture',fallbackVoice:'Fixture',rate:1,volume:.7,muted,autoSend:false,interruptSpeech,silenceMs:1800,asrServiceId:'fixture',ttsServiceId:'fixture'};
    let nextResult={text:'交给 Claude 去做',recognitionId:crypto.randomUUID()},consumeResult={kind:'ignored',allowChat:false},confirmGate=null,selectResult=null,prepareResult=null,activeDto=null;const confirmation={id:crypto.randomUUID(),owner:'desktop:1',epoch:1,planId:state.plan.id,revision:1,target:'claude',title:'合成方案',projectName:'fixture',prompt:'我要把合成方案交给 Claude，在 fixture 里执行，确定吗？',phase:'prepared',deadline:null};
    const record=(method,payload)=>calls.push({method,payload});
    const api={voiceCommandPrepare:async input=>{record('prepare-command',input);activeDto=prepareResult?.selection||prepareResult?.confirmation||prepareResult;return prepareResult;},voiceCommandSelect:async input=>{record('select',input);const result=await(typeof selectResult==='function'?selectResult():selectResult);activeDto=result;return result;},voiceCommandConsume:async input=>{record('consume',input);const result=await(typeof consumeResult==='function'?consumeResult():consumeResult);activeDto=result?.selection||result?.confirmation||(result?.kind==='app-action'?result:activeDto);return result;},voiceCommandArm:async input=>{record('arm',input);return {...(activeDto||confirmation),phase:['selecting','plan-selecting'].includes(activeDto?.phase)?activeDto.phase:'armed',deadline:Date.now()+5000};},voiceCommandConfirm:async input=>{record('confirm',input);if(confirmGate)await confirmGate.promise;return {kind:'executed',receipt:{status:'started',convKey:'voice-fixture'}};},voiceCommandAnswerStart:async input=>{record('answer-start',input);return {...activeDto,deadline:Date.now()+30000};},voiceCommandCancel:async input=>{record('command-cancel',input);return true;},voiceChatPause:async()=>{record('pause');return {...state,phase:'paused'};},voiceChatResume:async()=>state,
      voiceWakeState:async()=>({phase:'standby',settings:{...settings},activityCount:active.size}),voiceWakeSettings:async({patch})=>{record('wake-settings',patch);Object.assign(settings,patch);return {phase:settings.enabled?'standby':'disabled',settings:{...settings}};},
      voiceWakeActivity:async input=>{record('activity',input);if(input.active){if(grantGate)await grantGate.promise;const old=activityKinds.get(input.kind);if(old)active.delete(old);activityKinds.set(input.kind,input.id);active.add(input.id);}else{if(!active.delete(input.id))return false;if(activityKinds.get(input.kind)===input.id)activityKinds.delete(input.kind);}return true;},voiceWakeAck:async input=>{record('ack',input);return true;},
      voiceAudioStatus:async()=>({preferences:{...prefs},whisperAvailable:true,download:{phase:'ready'}}),voiceOnlineServices:async()=>({services:[]}),voiceAudioVoices:async()=>[],
      voiceAudioPreferences:async({patch})=>Object.assign(prefs,patch),voiceAudioBeginListening:async()=>({ready:true}),voiceAudioPrepare:async({text})=>({sentences:[text]}),
      voiceAudioSynthesize:async input=>{record('synthesize',input);return synthesisGate?await synthesisGate.promise:{bytes:new w.Uint8Array([82,73,70,70]),mime:'audio/wav',engine:input.engine};},
      voiceAudioCancel:async input=>{record('audio-cancel',input);if(cancelGate)await cancelGate.promise;return true;},voiceAudioRealtimeStart:async input=>{record('native-start',input);return true;},voiceAudioRealtimeStop:async()=>nextResult,voiceAudioTranscribe:async()=>nextResult,
      voiceChatSummarize:async()=>{record('summarize');return state;},voiceChatState:async()=>state,voiceChatHistory:async()=>[],voiceChatStart:async()=>state,voiceChatCancel:async()=>{record('chat-cancel');return state;},voiceChatEnd:async()=>{record('chat-end');return {phase:'closed'};},voiceChatSend:async input=>{record('chat-send',input);return state;},
      getProviderQuota:async()=>({kind:'unsupported'}),voiceSearchCue:async input=>{record('search-cue',input);return true;},onVoiceChatState:fn=>(handlers.set('chat',fn),()=>{}),onVoiceAudioEvent:fn=>(handlers.set('audio',fn),()=>{})};
    if(withSurface){api.voiceSurfaceShow=async()=>{record('surface-show');return {shown:true};};api.voiceSurfacePublish=async value=>record('surface-publish',value);}
    let commandController=null;const executions=[];
    if(realCommands){
      const {createVoiceCommands}=require(path.join(root,'src/voice/voice-commands.js'));
      const owner='desktop:1',epoch=1,destinations=[{sessionId:'fixture-existing',title:'笔记整理',cwd:state.cwd,permissionMode:'acceptEdits',busy:false}];
      commandController=createVoiceCommands({getPlan:()=>state.plan,getSettings:()=>settings,isCurrentOwner:(o,e)=>o===owner&&e===epoch,
        execute:async value=>{executions.push(value);return {status:'started',executionId:crypto.randomUUID(),convKey:'voice-fixture'};},
        listDestinations:async()=>destinations,resolveDestination:async({sessionId})=>destinations.find(x=>x.sessionId===sessionId),onState:event=>handlers.get('command')?.(event.confirmation)});
      api.voiceAudioRealtimeStop=async()=>{const requestId=crypto.randomUUID();commandController.registerFinal(owner,epoch,requestId,nextResult.text);return {text:nextResult.text,recognitionId:requestId};};
      api.voiceCommandConsume=async p=>{record('consume',p);return commandController.consumeFinal({...p,owner,epoch,requestId:p.recognitionId});};
      api.voiceCommandArm=async p=>{record('arm',p);return commandController.arm({...p,owner,epoch});};
      api.voiceCommandCancel=async p=>{record('command-cancel',p);return commandController.cancel({...p,owner,epoch});};
    }
    w.VoiceOrb={create:()=>({set(){},pulse(){},dispose(){}})};w.VoiceServices={create:()=>({stop:async()=>{},dispose(){},refresh:async()=>{}})};
    w.VoiceOnlineClient={create:()=>({cancel:async()=>{},dispose:async()=>{},startRecognition:async()=>{record('online-start');return {onChunk(){}};},finishRecognition:async()=>nextResult,speakSentence:async input=>{input.onStart?.();return {};}})};
    w.VoiceMedia={create:options=>{mediaOptions=options;media={microphone:false,playing:false,async startMicrophone(input){record('mic-start',input);if(micGate)await micGate.promise;this.microphone=true;},stopMicrophone(){this.microphone=false;record('mic-stop');return {audio:new w.Uint8Array([1,2]),rms:.1,durationMs:1500};},cancelMicrophone(){this.microphone=false;record('mic-cancel');},
      play(input){record('play',input);this.playing=true;const gate=defer();plays.push(gate);if(!skipPlayStart)input.onStart?.();return gate.promise.finally(()=>this.playing=false);},stopPlayback(){this.playing=false;for(const gate of plays)gate.resolve();record('play-stop');},setVolume(){},dispose(){this.cancelMicrophone();this.stopPlayback();}};return media;}};
    for(const name of ['styles.css','voice.css']){const style=d.createElement('style');style.textContent=fs.readFileSync(path.join(root,'src/renderer',name),'utf8');d.head.append(style);}
    for(const name of ['voice-flow.js','voice-reply-stream.js','voice-panel.js'])w.eval('(function(module,exports,require){'+fs.readFileSync(path.join(root,'src/renderer',name),'utf8')+'\n})(undefined,undefined,undefined);');
    let workspace='/fixture';const quietLog=[];const panel=w.VoicePanel.create({api,getWorkspace:()=>workspace,...(quiet?{onQuietAnnouncement:(text,type)=>quietLog.push([text,type])}:{})}),button=text=>[...d.querySelectorAll('button')].find(n=>n.textContent.trim()===text),input=label=>d.querySelector('[aria-label="'+label+'"]'),count=method=>calls.filter(c=>c.method===method).length;
    handlers.set('command',value=>panel.setCommandState(value));
    const h={w,d,api,panel,calls,confirmation,state,executions,setWorkspace:value=>workspace=value,setResult:value=>nextResult=value,setConsume:value=>consumeResult=value,setSelect:value=>selectResult=value,setPrepare:value=>prepareResult=value,blockConfirm:()=>confirmGate=defer(),emitChat:value=>handlers.get('chat')?.(value),active,plays,hear:text=>{nextResult={text,recognitionId:crypto.randomUUID()};const requestId=calls.filter(c=>c.method==='native-start').at(-1)?.payload.requestId;handlers.get('audio')?.({kind:'realtime',type:'final',requestId,text});},media:()=>media,button,input,count,settings,until,tick,level:rms=>mediaOptions.onLevel({source:'microphone',rms,level:rms,spectrum:0}),wake:()=>({type:'wake',wakeId:crypto.randomUUID(),settings:{...settings},greeting:settings.greeting}),blockGrant:()=>grantGate=defer(),blockCancel:()=>cancelGate=defer(),blockMic:()=>micGate=defer(),blockSynthesis:()=>synthesisGate=defer(),blockPlaybackStart:()=>skipPlayStart=true,stage:name=>calls.filter(c=>c.method==='ack'&&c.payload.stage===name)};
    h.quietLog=quietLog;try{await run(h);await tick();assert.deepEqual(errors,[]);results.push({name});}catch(e){results.push({name,error:e.stack});}finally{grantGate?.resolve();cancelGate?.resolve();micGate?.resolve();synthesisGate?.resolve({bytes:new w.Uint8Array(4),mime:'audio/wav'});panel.dispose();commandController?.dispose();await tick();frame.remove();}
  }
  await check('19.1 packaged follow-up floating chat failure leaves thinking and the retry can send again',async h=>{
    await h.panel.open({floating:true});let sends=0;h.api.voiceChatSend=async()=>{sends++;return sends===1?{error:'合成模型连接失败，请重试'}:{...h.state,messages:[{id:'fixture-retry-answer',role:'assistant',text:'恢复正常',status:'complete'}]};};
    h.input('待发送的文字').value='验收问题';h.button('发送').click();await h.until(()=>h.d.querySelector('.voice-status').textContent==='出错了');assert.equal(sends,1);await h.until(()=>h.calls.some(c=>c.method==='surface-publish'&&c.payload.retry));const snap=h.calls.filter(c=>c.method==='surface-publish'&&c.payload.retry).at(-1).payload;assert.equal(snap.notice,'合成模型连接失败，请重试');assert.equal(snap.retry,true);await h.panel.surfaceAction({type:'retry'});await h.until(()=>sends===2);assert.notEqual(h.d.querySelector('.voice-status').textContent,'在想');
  },{muted:true,withSurface:true});
  await check('renaming the wake word updates named greetings and asks for a normal wake test without opening the microphone',async h=>{
    h.settings.greeting='我是贾维斯，需要什么帮忙？';await h.panel.openSettings();
    const word=h.input('唤醒词');word.value='你好桃桃';word.dispatchEvent(new h.w.Event('change',{bubbles:true}));
    await h.until(()=>h.settings.word==='你好桃桃');await h.tick();
    assert.equal(h.settings.greeting,'我是桃桃，需要什么帮忙？');
    assert.match(h.d.querySelector('.voice-settings-dialog').textContent,/请直接试喊一次/);assert.equal(h.count('mic-start'),0);assert.equal(h.count('chat-send'),0);
  });
  await check('spoken handoff first reads the destination question before opening a fresh recognition',async h=>{
    await h.panel.open();
    const question='要交给 Claude，新建一个窗口，还是放进现有的对话？';
    h.setConsume({kind:'destination',selection:{...h.confirmation,phase:'selecting',turn:0,prompt:question,items:[{title:'新建窗口',destination:'new-window'}]}});
    h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();
    await h.until(()=>h.plays.length===1);
    assert.equal(h.calls.find(c=>c.method==='synthesize').payload.text,question);
    assert.equal(h.count('native-start'),1);assert.equal(h.count('arm'),0);
    h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);assert.equal(h.count('chat-send'),0);
  });
  await check('handoff from the full panel moves choices into floating captions and hides the main card',async h=>{
    await h.panel.open();h.setConsume({kind:'destination',selection:{...h.confirmation,phase:'selecting',prompt:'请选择新建还是现有对话',items:[{title:'新建窗口',destination:'new-window'}]}});
    h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);
    assert.equal(h.count('surface-show'),1);assert.equal(h.d.querySelector('.voice-command-card').hidden,true);assert.equal(h.d.querySelector('.voice-root').hidden,true);
    await h.until(()=>h.calls.some(c=>c.method==='surface-publish'&&c.payload.command?.phase==='choosing'));
    const snapshot=h.calls.filter(c=>c.method==='surface-publish'&&c.payload.command).at(-1).payload;
    assert.equal(snapshot.command.destinations[0].title,'新建窗口');assert.equal(snapshot.userText,'交给 Claude 去做');
    h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);assert.equal(h.count('chat-send'),0);
  },{withSurface:true});
  await check('risky destination opens the native mouse gate only after its warning is read, without another orb click',async h=>{
    await h.panel.open();h.confirmation.riskConfirm=true;
    h.confirmation.prompt='这个对话会直接执行命令，需要你用鼠标点一下确认。';
    const nativeDialog=h.blockConfirm();
    h.setConsume({kind:'confirmation-selected',confirmation:h.confirmation});
    h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();
    await h.until(()=>h.plays.length===1);assert.equal(h.count('confirm'),0);
    h.plays[0].resolve();
    try{
      await h.until(()=>h.count('confirm')===1);
      assert.equal(h.count('native-start'),1);assert.equal(h.count('chat-send'),0);
      assert.equal(h.count('synthesize'),1); // 没有鼠标确认返回，不能宣称执行成功
    }finally{nativeDialog.resolve({kind:'ignored'});}
  });
  await check('question ends without an ended event: watchdog opens the next microphone even with continuous mode off',async h=>{
    await h.panel.open();h.button('方案').click();
    const continuous=h.input('连续对话');continuous.checked=false;continuous.dispatchEvent(new h.w.Event('change'));await h.tick();
    const bytes=new h.w.Uint8Array(44);const view=new DataView(bytes.buffer);view.setUint32(0,0x52494646,false);view.setUint32(8,0x57415645,false);view.setUint32(28,32000,true);
    h.api.voiceAudioSynthesize=async input=>{h.calls.push({method:'synthesize',payload:input});return {bytes,mime:'audio/wav',engine:'mac'};};
    h.setConsume({kind:'destination',selection:{...h.confirmation,phase:'selecting',prompt:'新建还是现有对话？',items:[{kind:'new-window',title:'新建窗口'}]}});
    h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();
    await h.until(()=>h.plays.length===1); // deliberately never resolve the playback's ended promise
    await h.until(()=>h.count('native-start')===2);
    assert.equal(h.count('arm'),1);assert.equal(h.count('chat-send'),0);
    assert.match(h.d.querySelector('.voice-status').textContent,/在听/);
  });
  await check('choosing a fresh plan survives the legitimate plan-state replacement before the RPC reply',async h=>{
    await h.panel.open();const choice={...h.confirmation,phase:'plan-selecting',items:[{kind:'reuse-plan',title:'旧方案'},{kind:'new-plan',title:'新方案'}]};
    h.setConsume({kind:'destination',selection:choice});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.hear('这个游戏交给Claude');await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);
    h.setConsume(async()=>{h.state.plan={...h.state.plan,id:crypto.randomUUID(),title:'斗地主'};h.emitChat(h.state);await h.panel.setCommandState(null);return {kind:'destination',selection:{...h.confirmation,id:crypto.randomUUID(),planId:h.state.plan.id,title:'斗地主',phase:'selecting',prompt:'新建窗口还是现有对话？',items:[{kind:'new-window',title:'新建窗口'}]}};});
    h.hear('新做一个');await h.until(()=>h.plays.length===2);assert.match(h.d.querySelector('.voice-command-card').textContent,/斗地主/);assert.equal(h.count('chat-send'),0);assert.equal(h.count('confirm'),0);
  });
  await check('UI does not expire a spoken answer while its bounded native transcription is pending',async h=>{
    await h.panel.open();h.setConsume({kind:'confirmation',confirmation:h.confirmation});
    h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);
    const pending=defer(),original=h.w.Date.now;h.setResult(pending.promise);h.button('说完了').click();await h.until(()=>!h.media().microphone);
    try{h.w.Date.now=()=>original()+6000;await new Promise(r=>setTimeout(r,260));assert.equal(h.count('command-cancel'),0);assert.equal(h.d.querySelector('.voice-command-card').hidden,false);}
    finally{h.w.Date.now=original;pending.resolve({text:'确定',recognitionId:crypto.randomUUID()});}
  });
  await check('a long readout follows spoken fragments and arms only after every fragment is finished',async h=>{
    await h.panel.open();h.confirmation.prompt='这份方案要完成完整的斗地主游戏。'.repeat(6)+'交给 Claude 新建窗口执行。确定发送吗？';
    h.setConsume({kind:'confirmation',confirmation:h.confirmation});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();
    let spoken='';for(let n=0;spoken.length<h.confirmation.prompt.length;n++){
      await h.until(()=>h.plays.length===n+1);const fragment=h.calls.filter(c=>c.method==='synthesize')[n].payload.text;spoken+=fragment;
      assert.ok([...fragment].length<=70);assert.equal(h.count('arm'),0);h.plays[n].resolve();
    }
    await h.until(()=>h.count('native-start')===2);assert.equal(spoken,h.confirmation.prompt);assert.equal(h.count('arm'),1);assert.equal(h.count('chat-send'),0);
  });
  await check('handoff answers stop on silence with both continuous and ordinary auto-send off, then restore manual recording',async h=>{
    await h.panel.open();const continuous=h.input('连续对话');continuous.checked=false;continuous.dispatchEvent(new h.w.Event('change'));await h.tick();
    h.setConsume({kind:'destination',selection:{...h.confirmation,phase:'selecting',prompt:'新建还是现有对话？',items:[{kind:'new-window',title:'新建窗口'}]}});
    h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);
    h.setResult({text:'新建',recognitionId:crypto.randomUUID()});h.setConsume({kind:'ignored',allowChat:false});h.level(.1);
    await h.until(()=>h.count('consume')===2);assert.equal(h.count('chat-send'),0);
    await h.panel.setCommandState(null);h.button('开始说话').click();await h.until(()=>h.count('native-start')===3);h.level(.1);await new Promise(r=>setTimeout(r,1950));assert.equal(h.count('consume'),2);assert.equal(h.media().microphone,true);
  });
  await check('readout that never starts is reported and cannot silently arm a permission confirmation',async h=>{
    await h.panel.open();h.blockPlaybackStart();
    const bytes=new h.w.Uint8Array(44),view=new DataView(bytes.buffer);view.setUint32(0,0x52494646,false);view.setUint32(8,0x57415645,false);view.setUint32(28,32000,true);
    h.api.voiceAudioSynthesize=async()=>({bytes,mime:'audio/wav',engine:'mac'});h.setConsume({kind:'confirmation',confirmation:h.confirmation});
    h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.count('command-cancel')===1);
    assert.equal(h.count('arm'),0);assert.equal(h.count('native-start'),1);assert.match(h.d.querySelector('.voice-notice').textContent,/没有播放出来/);
  });
  await check('conflicting shortcut shows plain error and restores the original select without reloading',async h=>{
    h.api.voiceAudioPreferences=async()=>({error:'这个快捷键被占用了，请换一个',code:'VOICE_HOTKEY_CONFLICT'});
    await h.panel.openSettings();const input=h.input('叫出光球的快捷键');assert.equal(input.value,'Alt+Space');
    input.value='Alt+J';input.dispatchEvent(new h.w.Event('change',{bubbles:true}));
    await h.until(()=>/这个快捷键被占用了/.test(h.d.querySelector('.voice-settings-dialog').textContent));
    assert.equal(input.value,'Alt+Space');
  });
  await check('only a final recognition proof can prepare a visible saved plan, with no command text sent to the model',async h=>{
    await h.panel.open();h.button('方案').click();h.setConsume({kind:'confirmation',confirmation:h.confirmation});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.count('consume')===1);
    const request=h.calls.find(c=>c.method==='consume').payload;assert.ok(request.recognitionId);assert.equal(request.planId,h.state.plan.id);assert.equal(request.revision,1);assert.equal(Object.hasOwn(request,'text'),false);assert.equal(h.count('chat-send'),0);
    await h.until(()=>h.plays.length===1);assert.equal(h.count('arm'),0);assert.match(h.d.querySelector('.voice-command-card').textContent,/Claude/);assert.match(h.d.querySelector('.voice-command-card').textContent,/fixture/);assert.equal(h.calls.find(c=>c.method==='synthesize').payload.engine,'mac');h.plays[0].resolve();await h.until(()=>h.count('arm')===1&&h.count('native-start')===2);assert.match(h.d.querySelector('.voice-command-card').textContent,/5/);
  });
  await check('destination selection reads confirmation even when its state event arrives before the IPC response',async h=>{
    await h.panel.open();
    h.setConsume({kind:'destination',selection:{...h.confirmation,phase:'selecting',items:[{title:'新建窗口',destination:'new-window'}]}});
    h.setSelect(async()=>{await h.panel.setCommandState(h.confirmation);return h.confirmation;});
    h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();
    await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);
    h.button('新建窗口').click();await h.until(()=>h.plays.length===2);assert.equal(h.count('select'),1);
    assert.equal(h.count('arm'),1);h.plays[1].resolve();await h.until(()=>h.count('arm')===2);
    assert.equal(h.count('chat-send'),0);
  });
  await check('floating handoff button unwraps prepare and speaks the destination question',async h=>{
    await h.panel.open();h.setPrepare({kind:'destination',selection:{...h.confirmation,phase:'selecting',items:[{title:'新建窗口',destination:'new-window'}]}});
    const pending=h.panel.surfaceAction({type:'handoff'});await h.until(()=>h.plays.length===1);h.plays[0].resolve();await pending;
    assert.ok(h.button('新建窗口'));assert.equal(h.count('prepare-command'),1);assert.equal(h.count('consume'),0);assert.equal(h.count('confirm'),0);assert.equal(h.count('chat-send'),0);
  });
  for(const defaultDestination of ['new-window',null])await check('destination preference changes fallback preselection without executing: '+String(defaultDestination),async h=>{
    await h.panel.open();h.setPrepare({kind:'destination',selection:{...h.confirmation,phase:'selecting',defaultDestination,items:[{title:'新建窗口',destination:'new-window'}]}});
    const pending=h.panel.surfaceAction({type:'handoff'});await h.until(()=>h.plays.length===1);h.plays[0].resolve();await pending;
    const next=h.button('选好，继续');assert.equal(next.disabled,!defaultDestination);assert.equal(h.button('新建窗口').getAttribute('aria-pressed'),String(!!defaultDestination));
    if(defaultDestination){h.setSelect(h.confirmation);next.click();await h.until(()=>h.plays.length===2);assert.equal(h.count('select'),1);assert.equal(h.count('arm'),1);assert.equal(h.count('confirm'),0);}
    else{next.click();await h.tick();assert.equal(h.count('select'),0);assert.equal(h.count('synthesize'),1);}
  });
  for(const reply of ['新建','放到第二个','项目那个对话'])await check('entire spoken destination and confirmation flow needs no second click: '+reply,async h=>{
    await h.panel.open();h.setConsume({kind:'destination',selection:{...h.confirmation,phase:'selecting',turn:0,items:[{title:'新建窗口',destination:'new-window'},{title:'项目',destination:'existing-session',sessionId:'fixture-existing'}]}});
    h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.hear('发给 Claude');await h.until(()=>h.plays.length===1);
    assert.equal(h.count('native-start'),1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);
    const selected={...h.confirmation,turn:1};h.setConsume(async()=>{await h.panel.setCommandState(selected);return {kind:'confirmation-selected',confirmation:selected};});
    h.hear(reply);await h.until(()=>h.plays.length===2);assert.equal(h.count('arm'),1);h.plays[1].resolve();await h.until(()=>h.count('native-start')===3);
    h.setConsume(async()=>{await h.panel.setCommandState(null);return {kind:'executed',receipt:{status:'started',convKey:'voice-result'}};});
    h.hear('发吧');await h.until(()=>/已经交给 Claude/.test(h.d.querySelector('.voice-notice').textContent));
    assert.equal(h.count('select'),0);assert.equal(h.count('confirm'),0);assert.equal(h.count('chat-send'),0);assert.equal(h.count('consume'),3);
  });
  await check('same-phase reask is spoken again even when its state notification precedes the reply',async h=>{
    await h.panel.open();const choice={...h.confirmation,phase:'selecting',turn:0,items:[{title:'新建窗口',destination:'new-window'}]};
    h.setConsume({kind:'destination',selection:choice});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);
    const retry={...choice,turn:1,prompt:'没听清，请说新建或对话编号。'};h.setConsume(async()=>{await h.panel.setCommandState(retry);return {kind:'destination',selection:retry};});
    h.hear('不知道');await h.until(()=>h.plays.length===2);assert.equal(h.calls.filter(c=>c.method==='synthesize')[1].payload.text,retry.prompt);assert.equal(h.count('arm'),1);h.plays[1].resolve();await h.until(()=>h.count('native-start')===3);assert.equal(h.count('chat-send'),0);
  });
  for(const reply of ['新建','放到第二个','笔记整理那个对话'])await check('production command controller and renderer complete a fully spoken handoff: '+reply,async h=>{
    await h.panel.open();h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.hear('发给 Claude');
    await h.until(()=>h.plays.length===1);assert.match(h.calls.filter(c=>c.method==='synthesize')[0].payload.text,/新建.*现有/);
    h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);h.hear(reply);
    await h.until(()=>h.plays.length===2);assert.match(h.calls.filter(c=>c.method==='synthesize')[1].payload.text,/确定发送吗/);assert.equal(h.executions.length,0);
    h.plays[1].resolve();await h.until(()=>h.count('native-start')===3);h.hear('可以');await h.until(()=>h.executions.length===1);
    if(reply==='新建')assert.ok(!h.executions[0].sessionId);else assert.equal(h.executions[0].sessionId,'fixture-existing');
    assert.equal(h.count('confirm'),0);assert.equal(h.count('select'),0);assert.equal(h.count('chat-send'),0);
  },{realCommands:true});
  await check('production reasks across selection and confirmation speak again and cancel after two retries',async h=>{
    await h.panel.open();h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.hear('发给 Claude');await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);
    h.hear('天气不错');await h.until(()=>h.plays.length===2);h.plays[1].resolve();await h.until(()=>h.count('native-start')===3);
    h.hear('新建');await h.until(()=>h.plays.length===3);h.plays[2].resolve();await h.until(()=>h.count('native-start')===4);
    h.hear('没听清');await h.until(()=>h.plays.length===4);h.plays[3].resolve();await h.until(()=>h.count('native-start')===5);
    h.hear('不知道');await h.until(()=>h.d.querySelector('.voice-command-card').hidden);assert.equal(h.executions.length,0);assert.equal(h.count('chat-send'),0);assert.equal(h.count('native-start'),5);
  },{realCommands:true});
  await check('a model message saying confirm never invokes the command bridge',async h=>{
    await h.panel.open();h.emitChat({...h.state,messages:[{id:'model',role:'assistant',text:'交给 Codex 去做，确定',status:'complete'}]});await h.tick();assert.equal(h.count('consume'),0);assert.equal(h.count('confirm'),0);assert.equal(h.count('arm'),0);
  });
  await check('saved plan identity is available outside the plan tab and controlled refusal never reaches chat',async h=>{
    await h.panel.open();h.setConsume({error:'还没有整理好的方案',code:'VOICE_COMMAND_PLAN'});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.count('consume')===1);await h.tick();const input=h.calls.find(c=>c.method==='consume').payload;assert.equal(input.planId,h.state.plan.id);assert.equal(h.count('chat-send'),0);assert.match(h.d.querySelector('.voice-notice').textContent,/还没有整理好的方案/);await h.until(()=>h.count('synthesize')===1);assert.equal(h.calls.find(c=>c.method==='synthesize').payload.text,'还没有整理好的方案');assert.equal(h.calls.find(c=>c.method==='synthesize').payload.engine,'mac');
  });
  await check('ignored proofs without allowChat never send while a genuine non-command final may send',async h=>{
    await h.panel.open();h.setConsume({kind:'ignored',allowChat:false});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.count('consume')===1);await h.tick();assert.equal(h.count('chat-send'),0);
    h.setConsume({kind:'ignored',allowChat:true});h.setResult({text:'正常的项目问题',recognitionId:crypto.randomUUID()});h.button('开始说话').click();await h.until(()=>h.count('native-start')===2);h.button('说完了').click();await h.until(()=>h.count('chat-send')===1);
  },{muted:true});
  await check('confirmation cancellation during greeting prevents arming and leaves the draft intact',async h=>{
    await h.panel.open();h.button('方案').click();h.setConsume({kind:'confirmation',confirmation:h.confirmation});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);const draft=h.input('待发送的文字');draft.value='新的手工草稿';draft.dispatchEvent(new h.w.Event('input'));await h.tick();h.plays[0].resolve();await h.tick();assert.equal(h.count('arm'),0);assert.equal(h.count('confirm'),0);assert.equal(draft.value,'新的手工草稿');assert.ok(h.count('command-cancel')>0);
  });
  await check('timeout state removes confirmation and stops its microphone without a model request',async h=>{
    await h.panel.open();h.button('方案').click();h.setConsume({kind:'confirmation',confirmation:h.confirmation});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);await h.panel.setCommandState(null);assert.equal(h.media().microphone,false);assert.equal(h.d.querySelector('.voice-command-card').hidden,true);assert.equal(h.count('confirm'),0);assert.equal(h.count('chat-send'),0);
  });
  await check('rapid button confirmations submit once and never accept a renderer source override',async h=>{
    await h.panel.open();h.button('方案').click();h.setConsume({kind:'confirmation',confirmation:h.confirmation});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('arm')===1);const gate=h.blockConfirm(),button=h.button('确定交接');button.click();button.click();await h.until(()=>h.count('confirm')===1);assert.deepEqual(Object.keys(h.calls.find(c=>c.method==='confirm').payload),['id']);gate.resolve();await h.tick();assert.equal(h.count('confirm'),1);
  });
  await check('wake errors display the controlled message instead of object serialization',async h=>{
    await h.panel.open();h.panel.setWakeState({phase:'error',settings:h.settings,error:{code:'VOICE_WAKE_FAILED',message:'本机模型未就绪'}});assert.match(h.d.querySelector('.voice-wake-status').textContent,/本机模型未就绪/);assert.doesNotMatch(h.d.querySelector('.voice-wake-status').textContent,/object Object/);
  });
  await check('only the next final proof confirms an armed handoff and it never sends a chat request',async h=>{
    await h.panel.open();h.button('方案').click();h.setConsume({kind:'confirmation',confirmation:h.confirmation});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);
    h.setResult({text:'确定',recognitionId:crypto.randomUUID()});h.setConsume(async()=>{await h.panel.setCommandState(null);return {kind:'executed',receipt:{status:'started',convKey:'voice-result'}};});h.button('说完了').click();await h.until(()=>h.count('consume')===2);await h.until(()=>h.d.querySelector('.voice-command-card').hidden);assert.equal(h.count('confirm'),0);assert.equal(h.count('chat-send'),0);assert.equal(h.media().microphone,false);await h.until(()=>/已经交给 Claude/.test(h.d.querySelector('.voice-notice').textContent));
  });
  await check('a changed saved plan cancels its prepared prompt before arming',async h=>{
    await h.panel.open();h.button('方案').click();h.setConsume({kind:'confirmation',confirmation:h.confirmation});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);
    h.emitChat({...h.state,plan:{...h.state.plan,revision:2}});await h.tick();h.plays[0].resolve();await h.tick();assert.equal(h.count('arm'),0);assert.equal(h.count('command-cancel'),1);assert.equal(h.d.querySelector('.voice-command-card').hidden,true);
  });
  await check('workspace change revokes an armed card and its live microphone',async h=>{
    await h.panel.open();h.button('方案').click();h.setConsume({kind:'confirmation',confirmation:h.confirmation});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);h.setWorkspace('/different');await h.until(()=>h.d.querySelector('.voice-command-card').hidden);assert.equal(h.media().microphone,false);assert.equal(h.count('confirm'),0);
  });
  await check('a cancelled delayed consume cannot revive a card or replace a new manual draft',async h=>{
    await h.panel.open();h.button('方案').click();const pending=defer();h.setConsume(()=>pending.promise);h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.count('consume')===1);
    const draft=h.input('待发送的文字');draft.value='新的手写内容';draft.dispatchEvent(new h.w.Event('input'));pending.resolve({kind:'confirmation',confirmation:h.confirmation});await h.tick();await h.tick();assert.equal(h.count('synthesize'),0);assert.equal(h.count('arm'),0);assert.equal(draft.value,'新的手写内容');assert.equal(h.count('command-cancel'),1);
  });
  await check('a muted command cannot arm without hearing the target and workspace',async h=>{
    await h.panel.open();h.button('方案').click();h.setConsume({kind:'confirmation',confirmation:h.confirmation});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.count('command-cancel')===1);assert.equal(h.count('arm'),0);assert.equal(h.count('chat-send'),0);assert.match(h.d.querySelector('.voice-notice').textContent,/取消静音/);
  },{muted:true});
  await check('online final proofs use the same guarded command path',async h=>{
    await h.panel.open();h.setConsume({error:'还没有整理好的方案',code:'VOICE_COMMAND_PLAN'});h.button('开始说话').click();await h.until(()=>h.media().microphone);h.button('说完了').click();await h.until(()=>h.count('consume')===1);assert.equal(h.count('chat-send'),0);assert.ok(h.calls.find(v=>v.method==='consume').payload.recognitionId);
  },{recognition:'online'});
  await check('a failed confirmation prompt never arms and releases its activity token',async h=>{
    await h.panel.open();h.button('方案').click();h.api.voiceAudioSynthesize=async()=>{throw Error('合成声音失败');};h.setConsume({kind:'confirmation',confirmation:h.confirmation});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.count('command-cancel')===1);await h.until(()=>h.active.size===0);assert.equal(h.count('arm'),0);assert.equal(h.count('chat-send'),0);assert.match(h.d.querySelector('.voice-notice').textContent,/合成声音失败/);
  });
  await check('a minimize command still takes effect when main clears its confirmation before returning the action',async h=>{
    await h.panel.open();h.button('方案').click();h.setConsume({kind:'confirmation',confirmation:h.confirmation});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);
    h.setResult({text:'缩小',recognitionId:crypto.randomUUID()});h.setConsume(async()=>{await h.panel.setCommandState(null);return {kind:'action',action:'minimize'};});h.button('说完了').click();await h.until(()=>h.d.querySelector('.voice-root').dataset.collapsed==='true');assert.equal(h.count('chat-send'),0);
  });
  await check('execution completion waits until recording ends, deduplicates, and never creates a model request',async h=>{
    await h.panel.open();h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);const result={executionId:crypto.randomUUID(),convKey:'voice-result',target:'codex',status:'completed',text:'Codex 已完成任务，请查看结果。'};h.panel.executionResult(result);h.panel.executionResult(result);await h.tick();assert.equal(h.count('synthesize'),0);assert.equal(h.media().microphone,true);
    h.setConsume({kind:'ignored',allowChat:false});h.button('说完了').click();await h.until(()=>h.plays.length===1);assert.equal(h.calls.find(c=>c.method==='synthesize').payload.text,result.text);h.plays[0].resolve();await h.tick();assert.equal(h.count('synthesize'),1);assert.equal(h.count('chat-send'),0);
  });
  await check('an ended panel ignores execution announcements without reopening or playing',async h=>{
    await h.panel.open();h.button('结束').click();await h.until(()=>h.d.querySelector('.voice-root').hidden);h.panel.executionResult({executionId:crypto.randomUUID(),convKey:'voice-result',target:'claude',status:'completed',text:'任务已完成'});await h.tick();assert.equal(h.count('synthesize'),0);assert.equal(h.d.querySelector('.voice-root').hidden,true);
  });
  await check('an execution-start receipt reads a fixed local acknowledgement without sending to a model',async h=>{
    await h.panel.open();h.button('方案').click();h.setConsume({kind:'confirmation',confirmation:h.confirmation});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);
    h.setResult({text:'确定',recognitionId:crypto.randomUUID()});h.setConsume(async()=>{await h.panel.setCommandState(null);return {kind:'executed',receipt:{status:'started',executionId:crypto.randomUUID(),convKey:'voice-result'}};});h.button('说完了').click();await h.until(()=>h.count('synthesize')===2);assert.equal(h.calls.filter(c=>c.method==='synthesize')[1].payload.text,'已经交给 Claude 了，做完我告诉你');assert.equal(h.count('chat-send'),0);
  });
  await check('completion audio queue holds at most eight pending announcements',async h=>{
    await h.panel.open();h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);for(let i=0;i<12;i++)h.panel.executionResult({executionId:crypto.randomUUID(),status:'completed',text:'合成完成通知 '+i});h.button('说完了').click();
    for(let i=0;i<8;i++){await h.until(()=>h.plays.length===i+1);h.plays[i].resolve();}await h.tick();await h.tick();assert.equal(h.count('synthesize'),8);assert.equal(h.count('chat-send'),0);
  });
  await check('the exact summarize action invokes only the existing plan flow, never execution',async h=>{
    await h.panel.open();h.emitChat({...h.state,messages:[{id:'reply',role:'assistant',text:'方案内容',status:'complete'}]});h.setConsume({kind:'action',action:'summarize'});h.setResult({text:'整理成方案',recognitionId:crypto.randomUUID()});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.count('summarize')===1);assert.equal(h.count('chat-send'),0);assert.equal(h.count('confirm'),0);assert.equal(h.count('arm'),0);
  });
  await check('a pending voice catalogue never delays the Mac confirmation prompt or its arm transition',async h=>{
    const catalogue=defer();let requested=0;h.api.voiceAudioVoices=()=>{requested++;return catalogue.promise;};
    try{await h.panel.open();await h.until(()=>requested===1);assert.equal(h.button('试听这个声音').disabled,true);h.button('方案').click();h.setConsume({kind:'confirmation',confirmation:h.confirmation});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);
      assert.equal(h.calls.find(c=>c.method==='synthesize').payload.engine,'mac');assert.equal(requested,1);assert.equal(h.count('arm'),0);h.plays[0].resolve();await h.until(()=>h.count('arm')===1);assert.equal(h.button('试听这个声音').disabled,true);
    }finally{catalogue.resolve([]);}
  });
  await check('a pending voice catalogue never delays a fixed Mac completion announcement',async h=>{
    const catalogue=defer();let requested=0;h.api.voiceAudioVoices=()=>{requested++;return catalogue.promise;};
    try{await h.panel.open();await h.until(()=>requested===1);h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.count('consume')===1);await h.until(()=>h.button('开始说话'));h.panel.executionResult({executionId:crypto.randomUUID(),status:'completed',text:'方案已完成，可以查看执行结果'});await h.until(()=>h.plays.length===1);
      assert.equal(h.calls.find(c=>c.method==='synthesize').payload.engine,'mac');assert.equal(requested,1);assert.equal(h.button('试听这个声音').disabled,true);assert.equal(h.count('mic-start'),1);assert.equal(h.media().microphone,false);h.plays[0].resolve();
    }finally{catalogue.resolve([]);}
  });
  await check('a freshly opened idle panel reads completion feedback without any prior or automatic recording',async h=>{
    await h.panel.open();h.panel.executionResult({executionId:crypto.randomUUID(),status:'completed',text:'方案已完成，可以查看执行结果'});await h.until(()=>h.plays.length===1);assert.equal(h.count('mic-start'),0);assert.equal(h.count('native-start'),0);h.plays[0].resolve();await h.tick();await h.tick();assert.equal(h.count('mic-start'),0);assert.equal(h.count('chat-send'),0);
  });
  await check('starting a real recording cancels cold feedback playback without a late automatic restart',async h=>{
    await h.panel.open();h.panel.executionResult({executionId:crypto.randomUUID(),status:'completed',text:'方案已完成'});await h.until(()=>h.plays.length===1);h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.plays[0].resolve();await h.tick();await h.tick();assert.equal(h.media().playing,false);assert.equal(h.media().microphone,true);assert.equal(h.count('mic-start'),1);assert.equal(h.count('chat-send'),0);
  });
  await check('13A global risky actions read and arm without any plan card, and consume a fresh answer',async h=>{
    await h.panel.open();h.emitChat({...h.state,plan:null});const dto={kind:'app-action',id:crypto.randomUUID(),actionId:'conversation.send',phase:'prepared',turn:0,title:'发送消息',prompt:'我要把这句话发给当前对话，确定吗？',deadline:null,riskConfirm:false};
    h.setConsume(dto);h.setResult({text:'发一句你好',recognitionId:crypto.randomUUID()});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);assert.equal(h.count('arm'),0);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);
    h.level(.1);h.level(.1);h.level(.1);await h.until(()=>h.count('answer-start')===1);h.level(.1);await h.tick();assert.equal(h.count('answer-start'),1);
    h.setConsume(async()=>{await h.panel.setCommandState(null);return {kind:'app-action-result',actionId:'conversation.send',status:'ok',text:'已发送'};});h.setResult({text:'确定',recognitionId:crypto.randomUUID()});h.button('说完了').click();await h.until(()=>h.count('consume')===2);await h.until(()=>/已发送/.test(h.d.querySelector('.voice-notice').textContent));assert.equal(h.count('chat-send'),0);
  });
  await check('13A ordinary action results announce without creating a chat message',async h=>{
    await h.panel.open();h.setConsume({kind:'app-action-result',actionId:'conversation.new',status:'ok',text:'已新建对话'});h.setResult({text:'新建对话',recognitionId:crypto.randomUUID()});h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.count('consume')===1);await h.until(()=>h.plays.length===1);assert.equal(h.count('chat-send'),0);assert.equal(h.count('arm'),0);assert.equal(h.calls.find(c=>c.method==='synthesize').payload.text,'已新建对话');h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);assert.equal(h.count('chat-send'),0);
  });
  await check('13A ambiguous action backup buttons choose a fixed action target without using the legacy handoff selector',async h=>{
    await h.panel.open();h.emitChat({...h.state,plan:null});
    const dto={kind:'app-action',id:crypto.randomUUID(),actionId:'conversation.switch',phase:'selecting',turn:0,title:'切换对话',prompt:'有两个同名对话，要第一个还是第二个？',deadline:null,riskConfirm:false,items:[{kind:'choice',ref:'session:first',label:'第一个对话'},{kind:'choice',ref:'session:second',label:'第二个对话'}]};
    h.setConsume(dto);h.hear('切换对话');h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);
    h.setSelect({kind:'app-action-result',actionId:'conversation.switch',status:'ok',text:'已切换对话'});h.button('第二个对话').click();await h.until(()=>h.count('select')===1);await h.until(()=>/已切换对话/.test(h.d.querySelector('.voice-notice').textContent));
    assert.deepEqual(JSON.parse(JSON.stringify(h.calls.find(x=>x.method==='select').payload)),{id:dto.id,destination:'app-action',turn:0,sessionId:'session:second'});assert.equal(h.count('chat-send'),0);assert.equal(h.count('prepare-command'),0);
  });
  await check('13A model choices without conversation refs use distinct server ordinals',async h=>{
    await h.panel.open();const dto={kind:'app-action',id:crypto.randomUUID(),actionId:'model.set',phase:'selecting',turn:1,title:'选择模型',prompt:'你要第一个还是第二个模型？',items:[{kind:'choice',label:'模型一'},{kind:'choice',label:'模型二'}]};
    h.setConsume(dto);h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);h.setSelect({kind:'app-action-result',actionId:'model.set',status:'ok',text:'模型已切换'});h.button('模型二').click();await h.until(()=>h.count('select')===1);const selected=h.calls.find(x=>x.method==='select').payload;assert.equal(selected.choice,2);assert.equal(selected.sessionId,undefined);assert.equal(selected.turn,1);assert.equal(h.count('chat-send'),0);
  });
  await check('13A risky backup choice survives main clearing the question and reads the new confirmation',async h=>{
    await h.panel.open();const choice={kind:'app-action',id:crypto.randomUUID(),actionId:'permission.respond',phase:'selecting',turn:0,title:'回应权限请求',prompt:'你要回应哪一个请求？',items:[{kind:'choice',ref:'request-first',label:'第一个请求'},{kind:'choice',ref:'request-second',label:'第二个请求'}]};
    h.setConsume(choice);h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);
    const prepared={...choice,id:crypto.randomUUID(),phase:'prepared',items:[],prompt:'允许第二个修改文件的请求，确定吗？'};
    h.setSelect(async()=>{await h.panel.setCommandState(null);return {kind:'app-action',confirmation:prepared};});h.button('第二个请求').click();await h.until(()=>h.count('select')===1);await h.until(()=>h.plays.length===2);assert.equal(h.calls.filter(x=>x.method==='synthesize').at(-1).payload.text,prepared.prompt);assert.equal(h.count('confirm'),0);assert.equal(h.count('chat-send'),0);h.plays[1].resolve();await h.until(()=>h.count('native-start')===3);
  });
  await check('13A selecting a risky action survives the cleared selection and reads a fresh confirmation before listening again',async h=>{
    await h.panel.open();const choice={kind:'app-action',id:crypto.randomUUID(),actionId:'permission.respond',phase:'selecting',turn:0,title:'回应权限请求',prompt:'要回应第一个还是第二个请求？',items:[{kind:'choice',ref:'request-first',label:'第一个请求'},{kind:'choice',ref:'request-second',label:'第二个请求'}]};
    h.setConsume(choice);h.button('开始说话').click();await h.until(()=>h.count('native-start')===1);h.button('说完了').click();await h.until(()=>h.plays.length===1);h.plays[0].resolve();await h.until(()=>h.count('native-start')===2);
    const prepared={...choice,id:crypto.randomUUID(),phase:'prepared',items:[],prompt:'允许第二个修改文件的请求，确定吗？'};h.setConsume(async()=>{await h.panel.setCommandState(null);return {kind:'app-action',confirmation:prepared};});h.setResult({text:'第二个',recognitionId:crypto.randomUUID()});h.button('说完了').click();await h.until(()=>h.plays.length===2);assert.equal(h.calls.filter(x=>x.method==='synthesize').at(-1).payload.text,prepared.prompt);assert.equal(h.count('native-start'),2);h.plays[1].resolve();await h.until(()=>h.count('native-start')===3);assert.equal(h.count('chat-send'),0);
  });
  await check('13A handoff control waits for its action receipt, then opens the original spoken handoff workflow',async h=>{
    await h.panel.open();h.setPrepare({...h.confirmation,phase:'selecting',prompt:'新建窗口还是放进现有对话？',items:[{kind:'new-window',title:'新建窗口'}]});
    await h.panel.control({operation:'handoff'},{defer:true});assert.equal(h.count('prepare-command'),0);
    const task=h.panel.appActionResult({kind:'app-action-result',actionId:'voice.chat.control',status:'ok',text:''});await h.until(()=>h.plays.length===1);assert.equal(h.count('prepare-command'),1);h.plays[0].resolve();await task;await h.until(()=>h.count('native-start')===1);assert.equal(h.count('chat-send'),0);
  });
  await check('13A a delayed control receipt cannot reopen voice after the user ends it',async h=>{
    await h.panel.open();await h.panel.control({operation:'handoff'},{defer:true});await h.panel.surfaceAction({type:'end',confirmed:true});await h.panel.appActionResult({kind:'app-action-result',actionId:'voice.chat.control',status:'ok',text:''});await h.tick();assert.equal(h.count('prepare-command'),0);assert.equal(h.count('mic-start'),0);assert.equal(h.d.querySelector('.voice-root').hidden,true);
  });
  await check('14.5 huge chat bodies are bounded before the floating surface transport',async h=>{
    await h.panel.open({floating:true});h.emitChat({...h.state,messages:[{id:'long',role:'assistant',text:'长段内容。'.repeat(20000),status:'complete'}]});await h.until(()=>h.calls.some(c=>c.method==='surface-publish'&&c.payload.assistantText.length>100));const snapshot=h.calls.filter(c=>c.method==='surface-publish').at(-1).payload;assert.ok(new TextEncoder().encode(JSON.stringify(snapshot)).byteLength<65536);assert.ok(snapshot.assistantText.length<=3200);assert.ok(snapshot.assistantText.endsWith('长段内容。'));
  },{withSurface:true});
  await check('13A proactive feedback can show the floating orb without starting a microphone and is deduplicated',async h=>{
    const event={kind:'voice-announce',eventId:crypto.randomUUID(),type:'task-done',text:'任务完成了，可以查看结果'};
    await h.panel.proactiveAnnouncement(event);await h.panel.proactiveAnnouncement(event);await h.until(()=>h.plays.length===1);assert.equal(h.count('mic-start'),0);assert.equal(h.count('native-start'),0);assert.equal(h.count('synthesize'),1);h.plays[0].resolve();
  },{withSurface:true});
  await check('proactive feedback while voice is closed only shows a quiet in-app notice when the app provides one',async h=>{
    await h.panel.proactiveAnnouncement({kind:'voice-announce',eventId:crypto.randomUUID(),type:'task-done',text:'任务完成了，可以查看结果'});await h.tick();
    assert.deepEqual(h.quietLog,[['任务完成了，可以查看结果','task-done']]);assert.equal(h.count('surface-show'),0);assert.equal(h.count('synthesize'),0);assert.equal(h.count('mic-start'),0);
  },{withSurface:true,quiet:true});
  await check('13A mute and an explicitly ended voice session suppress later proactive playback',async h=>{
    await h.panel.open();h.button('结束').click();await h.until(()=>h.d.querySelector('.voice-root').hidden);
    await h.panel.proactiveAnnouncement({kind:'voice-announce',eventId:crypto.randomUUID(),type:'permission',text:'有一个请求需要确认'});await h.tick();assert.equal(h.count('synthesize'),0);assert.equal(h.count('mic-start'),0);
  });
  await check('8.3 search shows its caption and acknowledges only after the short cue finishes',async h=>{
    const pending=defer(),id=crypto.randomUUID();
    h.api.voiceChatSend=async()=>pending.promise;
    await h.panel.open();h.input('待发送的文字').value='北京今天的天气';h.button('发送').click();
    await h.until(()=>h.d.querySelector('.voice-status').textContent==='在想');
    h.emitChat({...h.state,phase:'thinking',searchCue:id,searchStatus:'正在搜索：北京 天气'});
    await h.until(()=>h.plays.length===1);assert.match(h.d.querySelector('.voice-caption').textContent,/正在搜索/);
    assert.equal(h.count('search-cue'),0);assert.ok(h.calls.some(c=>c.method==='synthesize'&&c.payload.text==='我查一下。'));
    h.plays[0].resolve();await h.until(()=>h.count('search-cue')===1);assert.equal(h.calls.find(c=>c.method==='search-cue').payload.requestId,id);
    pending.resolve(h.state);
  });
  return results;
}
