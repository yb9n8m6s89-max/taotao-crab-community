'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),tempRoot=(process.env.CD_TEST_TMP || require('node:os').tmpdir());
if(!process.versions.electron){
  const test=require('node:test');fs.mkdirSync(tempRoot,{recursive:true});const scratch=fs.mkdtempSync(path.join(tempRoot,'voice-phone-ui-'));
  const env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),TMPDIR:scratch};delete env.ELECTRON_RUN_AS_NODE;
  const result=spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:40000});
  const line=result.stdout?.split('\n').find(value=>value.startsWith('VOICE_PHONE_RESULTS='));
  test('phone voice panel runs in an isolated renderer without network or devices',()=>{assert.equal(result.error,undefined,result.stderr);assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line);});
  for(const item of line?JSON.parse(line.slice('VOICE_PHONE_RESULTS='.length)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
  const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_DATA_DIR;
  if(!scratch?.startsWith(tempRoot+path.sep))throw Error('Isolated profile required');app.setPath('userData',scratch);app.setPath('sessionData',scratch);
  setTimeout(()=>app.exit(1),30000).unref();
  app.whenReady().then(async()=>{session.defaultSession.webRequest.onBeforeRequest((d,done)=>done({cancel:!d.url.startsWith('data:')}));session.defaultSession.setPermissionRequestHandler((_w,_p,done)=>done(false));
    const win=new BrowserWindow({show:false,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false}});
    try{await win.loadURL('data:text/html,<html><body></body></html>');console.log('VOICE_PHONE_RESULTS='+JSON.stringify(await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)})`)));app.exit(0);}catch(e){console.error(e);app.exit(1);}
  });
}
async function checks(root){
 const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');const results=[];
 async function check(name,fn,{realClient=false}={}){
  const frame=document.createElement('iframe');document.body.append(frame);const w=frame.contentWindow,d=w.document,calls=[];w.confirm=()=>true;w.crypto.randomUUID=()=>require('node:crypto').randomUUID();
  let targetKey=null,onlineReady=false,localReady=false,actionsEnabled=false,actionReply={kind:'chat'},muted=false,reply='收到。',speechGate=null,activeSpeech=null,speechResult={completed:true},endFailure=false,endNotifies=false;const stored=[];let gate=null,endGate=null,startGate=null,saveGate=null,historyEndGate=null,servicesGate=null,confirmGate=null,actionGate=null,modelsGate=null,stateGate=null,executeGate=null,planGate=null,speechOptions,bound=false,active={id:'fixture-chat',cwd:'/fixture',modelKey:'fixture-model',phase:'idle',permissionMode:'default',messages:[],planId:null,planRevision:null,selectedPaths:[]};
  let ui;let client={end:async()=>{bound=false;calls.push({action:'end'});if(endNotifies)ui.disconnected('语音聊天已结束');if(endGate)await endGate;if(endFailure)throw Error('unknown');},identity:()=>bound?{voiceId:'fixture'}:null,start:async(input)=>{calls.push({action:'start',input});bound=true;if(startGate)await startGate;return {...active};},request:async(action,input)=>{calls.push({action,input});if(action==='app-action'){if(actionGate)await actionGate;return actionReply;}if(action==='app-action-confirm'){if(confirmGate)await confirmGate;return {kind:'result',text:'已完成'};}if(action==='audio-services'){if(servicesGate)await servicesGate;return {items:[{id:'fixture-service',vendor:'qwen',region:'cn',name:'测试语音'}]};}if(action==='audio-voices')return {items:[{id:'fixture-voice',name:'测试声音',locale:'zh-CN'}],nextOffset:null};if(action==='send'){if(gate)await gate;return {...active,messages:[{id:input.requestId,role:'user',text:input.text,status:'complete'},{id:'answer',role:'assistant',text:reply,status:'complete'}]};}if(action==='models'){if(modelsGate)await modelsGate;return {items:[],nextOffset:null};}if(action==='state'&&stateGate)await stateGate;if(action==='execute-plan'){if(executeGate)await executeGate;return {status:'started',convKey:'fixture-task'};}if(action==='history')return {items:[{id:'fixture-history',title:'历史语音'}],nextOffset:null};if(action==='documents')return {items:[]};if(action==='plan'){if(planGate)await planGate;return {id:active.planId||'fixture-plan',title:'方案',revision:active.planRevision||1,sections:{goal:'目标',background:'背景',steps:'步骤',files:'文件',constraints:'约束',acceptance:'验收'}};}if(action==='save-plan'){if(saveGate)await saveGate;if(active.planId!==input.planId||active.planRevision!==input.revision)throw Error('方案已变化，请重新核对');active={...active,planId:input.planId,planRevision:input.revision+1};return {...active};}if(action==='end'){ui.disconnected('已结束');if(historyEndGate)await historyEndGate;return {phase:'closed'};}return {...active};}};
  if(realClient){w.eval(fs.readFileSync(path.join(root,'remote/web/voice-client.js'),'utf8'));client=w.createRemoteVoiceClient({getContext:()=>({agentEpoch:'fixture-epoch',authContext:'a'.repeat(64)}),canSend:()=>true,onState:state=>ui?.receiveState(state),onDisconnect:reason=>ui?.disconnected(reason),send:packet=>{calls.push({action:packet.action,input:packet.input});Promise.resolve().then(async()=>{if(packet.action==='end'&&endGate)await endGate;const result=packet.action==='start'?{...active}:packet.action==='models'?{items:[],nextOffset:null}:packet.action==='app-action'?actionReply:packet.action==='end'?{ended:true}:{};client.receive({t:'voice_ack',reqId:packet.reqId,voiceId:packet.voiceId,agentEpoch:packet.agentEpoch,ok:true,result});});return true;}});}
  const speechCalls=[],spoken=[],speechOverrides=[];w.PhoneSpeech={createPhoneSpeech:opts=>(speechOptions=opts,{unlock:()=>{speechCalls.push('unlock');return Promise.resolve();},listen:()=>speechCalls.push('listen'),finish:()=>{},cancel:()=>{speechCalls.push('cancel');activeSpeech?.({completed:false});activeSpeech=null;},speak:async(text,overrides)=>{speechOverrides.push(overrides);speechCalls.push('speak');spoken.push(text);opts.onState({phase:'speaking',sentence:text});if(speechGate){const pending=speechGate;speechGate=null;activeSpeech=pending.resolve;const result=await pending.promise;activeSpeech=null;return result;}if(speechResult.unavailable)opts.onNotice('当前浏览器不支持朗读，回复仍会显示文字。');return speechResult;},voices:()=>[],dispose:()=>{speechCalls.push('dispose');activeSpeech?.({completed:false});}})};
  const style=d.createElement('style');style.textContent=fs.readFileSync(path.join(root,'remote/web/voice.css'),'utf8');d.head.append(style);
  for(const name of ['zh','en','index'])w.eval(fs.readFileSync(path.join(root,'remote/web/i18n',name+'.js'),'utf8'));
  for(const name of ['speech-text.js','voice-reply-stream.js','vendor/voice-orb.js']){const file=path.join(root,'remote/web',name);if(fs.existsSync(file))w.eval(fs.readFileSync(file,'utf8'));}w.eval(fs.readFileSync(path.join(root,'remote/web/voice-panel.js'),'utf8'));ui=w.createPhoneVoicePanel({client,getCwd:()=>'/fixture',getTargetKey:()=>targetKey,canUse:()=>true,canActions:()=>actionsEnabled,canOnline:()=>onlineReady,canLocalTts:()=>localReady,onJump:value=>calls.push({action:'jump',value}),stopOtherAudio:()=>{},store:{get:()=>'',set:(k,v)=>stored.push([k,v])},isMuted:()=>muted,setMuted:value=>muted=value});
  const tick=()=>new Promise(r=>setTimeout(r,0)),button=text=>[...d.querySelectorAll('button')].find(x=>x.textContent===text),input=label=>d.querySelector('[aria-label="'+label+'"]');
  try{await ui.open();await fn({ui,w,d,calls,speechCalls,tick,button,input,speechOptions:()=>speechOptions,stored,spoken,speechOverrides,setTarget:key=>targetKey=key,setActions:(enabled,result)=>{actionsEnabled=enabled;actionReply=result;},blockAction:()=>{let resolve;actionGate=new Promise(r=>resolve=r);return resolve;},blockModels:()=>{let resolve;modelsGate=new Promise(r=>resolve=r);return resolve;},blockState:()=>{let resolve;stateGate=new Promise(r=>resolve=r);return resolve;},blockExecute:()=>{let resolve;executeGate=new Promise(r=>resolve=r);return resolve;},blockPlan:()=>{let resolve;planGate=new Promise(r=>resolve=r);return resolve;},blockConfirm:()=>{let resolve;confirmGate=new Promise(r=>resolve=r);return resolve;},setLocal:value=>localReady=value,setReply:text=>reply=text,setSpeechResult:value=>speechResult=value,setMuted:value=>muted=value,setEndFailure:value=>endFailure=value,setEndNotifies:value=>endNotifies=value,blockSpeech:()=>{let resolve;const promise=new Promise(r=>resolve=r);speechGate={promise,resolve};return()=>resolve({completed:true});},setOnline:value=>onlineReady=value,blockServices:()=>{let resolve;servicesGate=new Promise(r=>resolve=r);return resolve;},setActive:patch=>active={...active,...patch,...(patch.planId&&patch.planRevision===undefined?{planRevision:1}:{})},blockHistoryEnd:()=>{let resolve;historyEndGate=new Promise(r=>resolve=r);return resolve;},blockStart:()=>{let resolve;startGate=new Promise(r=>resolve=r);return resolve;},blockSave:()=>{let resolve;saveGate=new Promise(r=>resolve=r);return resolve;},blockEnd:()=>{let resolve;endGate=new Promise(r=>resolve=r);return resolve;},block:()=>{let resolve;gate=new Promise(r=>resolve=r);return resolve;}});results.push({name});}catch(e){results.push({name,error:e.stack});}finally{ui.dispose();frame.remove();}
 }

 await check('23 listening replaces a stale computer confirmation caption',async h=>{
  h.setActions(true,{kind:'result',status:'ok',text:'请在电脑上确认'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('执行操作');await h.tick();await h.tick();
  h.speechOptions().onState({phase:'listening'});assert.equal(h.d.querySelector('.pv-status').textContent,'在听');assert.doesNotMatch(h.d.querySelector('.pv-caption').textContent,/请在电脑/);
  h.w.UII18n.setLanguage('en');assert.equal(h.d.querySelector('.pv-caption').textContent,'Listening. Go ahead and speak.');
 });
 await check('23 privacy starts as a compact summary and exposes full data and confirmation details',async h=>{
  const details=h.d.querySelector('details.pv-privacy');assert.ok(details);assert.equal(details.open,false);assert.ok(details.querySelector('summary').textContent.length<25);details.querySelector('summary').click();assert.equal(details.open,true);
  const text=details.querySelector('p').textContent;assert.match(text,/使用电脑识别时录音经中转发到电脑/);assert.match(text,/发起有风险的任务前需要确认/);h.w.UII18n.setLanguage('en');assert.ok(!/[\u3400-\u9fff]/.test(details.textContent));
 });
 await check('English phone voice labels, error notices and sound settings switch live without changing model text',async h=>{
  const raw='设置 这是模型回复';h.ui.receiveState({id:'fixture-chat',cwd:'/fixture',phase:'paused',messages:[{id:'en-raw',role:'assistant',text:raw,status:'complete'}],selectedPaths:[]});h.w.UII18n.setLanguage('en');assert.equal(h.d.querySelector('.pv-status').textContent,'Paused');assert.equal(h.d.querySelector('.pv-mini small').textContent,'Paused');assert.match(h.d.querySelector('.pv-transcript').textContent,/设置 这是模型回复/);
  h.button('Sound').click();await h.tick();for(const node of h.d.querySelectorAll('.pv-pane:not([hidden]) label,.pv-pane:not([hidden]) button,.pv-pane:not([hidden]) option'))assert.ok(!/[\u3400-\u9fff]/.test(node.textContent),node.textContent);
  const field=h.d.querySelector('.pv-field input');assert.ok(field);assert.ok(!field.getAttribute('aria-label').includes('=>'));
  h.ui.disconnected('音频连接已变化，录入和播放已停止。');assert.equal(h.d.querySelector('.pv-notice').textContent,'Audio connection changed. Recording and playback stopped.');h.w.UII18n.setLanguage('zh');assert.equal(h.d.querySelector('.pv-notice').textContent,'音频连接已变化，录入和播放已停止。');assert.match(h.d.querySelector('.pv-transcript').textContent,/设置 这是模型回复/);
 });
 await check('phone defaults to computer audio and unlocks before the tap returns',async h=>{
  assert.equal(h.speechOptions().getPreferences().engine,'desktop');assert.ok(h.stored.some(([k,v])=>k==='voicePreferences'&&JSON.parse(v).engine==='desktop'));
  const before=h.speechCalls.filter(x=>x==='unlock').length;h.d.querySelector('.pv-orb').click();assert.ok(h.speechCalls.filter(x=>x==='unlock').length>before);
  h.button('声音').click();await h.tick();const engine=h.input('朗读引擎');assert.equal(engine.value,'desktop');assert.match(engine.selectedOptions[0].textContent,/手机播放/);
 });
 await check('opening phone voice starts no microphone and speech text cannot execute Claude',async h=>{assert.equal(h.speechCalls.includes('listen'),false);h.input('待发送的语音文字').value='交给 Claude 去执行';h.input('待发送的语音文字').dispatchEvent(new h.w.Event('input'));h.button('发送').click();await h.tick();assert.equal(h.calls.filter(x=>x.action==='send').length,1);assert.equal(h.calls.some(x=>x.action==='execute-plan'),false);});
 await check('disconnect cancels audio and retains unsent text without automatic restart',async h=>{h.input('待发送的语音文字').value='保留草稿';h.ui.disconnected('连接断开');await h.tick();assert.equal(h.input('待发送的语音文字').value,'保留草稿');assert.ok(h.speechCalls.includes('cancel'));assert.equal(h.speechCalls.includes('listen'),false);});
 await check('late model completion after end cannot start speaking or reopen panel',async h=>{const resume=h.block();h.input('待发送的语音文字').value='你好';h.input('待发送的语音文字').dispatchEvent(new h.w.Event('input'));h.button('发送').click();await h.tick();assert.equal(h.calls.filter(x=>x.action==='send').length,1);h.button('结束').click();await h.tick();resume();await h.tick();await h.tick();assert.equal(h.speechCalls.includes('speak'),false);assert.equal(h.d.querySelector('.pv-root').hidden,true);});
 await check('model text is text-only and cannot create markup in phone panel',async h=>{h.ui.receiveState({id:'fixture-chat',cwd:'/fixture',phase:'idle',messages:[{id:'bad',role:'assistant',status:'complete',text:'<img src=x onerror=alert(1)>'}],selectedPaths:[]});assert.equal(h.d.querySelectorAll('.pv-root img').length,0);assert.match(h.d.querySelector('.pv-root').textContent,/<img/);});
 await check('collapse preserves conversation and disconnect never requests execution',async h=>{h.button('缩小').click();await h.tick();assert.equal(h.d.querySelector('.pv-root').dataset.collapsed,'true');h.ui.disconnected('断线');assert.equal(h.calls.some(x=>x.action==='end'||x.action==='execute-plan'),false);});
 await check('cancelled two-second automatic send preserves text and performs no remote send',async h=>{h.button('声音').click();await h.tick();const continuous=h.input('连续对话（说完即发）');if(continuous){continuous.checked=false;continuous.dispatchEvent(new h.w.Event('change'));}const auto=h.input('说完自动发送（保留2秒取消）');auto.checked=true;auto.dispatchEvent(new h.w.Event('change'));h.d.querySelector('.pv-orb').click();h.speechOptions().onFinal('这是一段草稿');assert.equal(h.button('取消自动发送').hidden,false);h.button('取消自动发送').click();await new Promise(r=>setTimeout(r,2100));assert.equal(h.calls.some(x=>x.action==='send'),false);assert.equal(h.input('待发送的语音文字').value,'这是一段草稿');});
 await check('an old end receipt cannot clear a newly reopened chat',async h=>{const resume=h.blockEnd();h.button('结束').click();await h.tick();await h.ui.open();resume();await h.tick();h.input('待发送的语音文字').value='新会话';h.input('待发送的语音文字').dispatchEvent(new h.w.Event('input'));assert.equal(h.button('发送').disabled,false);h.button('发送').click();await h.tick();assert.equal(h.calls.filter(x=>x.action==='send').length,1);});
 await check('external microphone takeover prevents late auto playback but retains model text',async h=>{const resume=h.block();h.input('待发送的语音文字').value='你好';h.input('待发送的语音文字').dispatchEvent(new h.w.Event('input'));h.button('发送').click();await h.tick();h.ui.interruptInput();resume();await h.tick();await h.tick();assert.equal(h.speechCalls.includes('speak'),false);assert.match(h.d.querySelector('.pv-transcript').textContent,/收到/);});
 await check('paused conversation cannot reopen microphone through its orb',async h=>{h.ui.receiveState({id:'fixture-chat',cwd:'/fixture',phase:'paused',messages:[],selectedPaths:[]});h.d.querySelector('.pv-orb').click();await h.tick();assert.equal(h.speechCalls.includes('listen'),false);});
 await check('closed state immediately stops audio and invalidates an outstanding reply without losing the draft',async h=>{
  const resume=h.block();h.input('待发送的语音文字').value='关闭时保留这段草稿';h.input('待发送的语音文字').dispatchEvent(new h.w.Event('input'));h.button('发送').click();await h.tick();
  h.speechOptions().onState({phase:'speaking',sentence:'正在朗读'});assert.equal(h.ui.audioActive(),true);const cancellations=h.speechCalls.filter(v=>v==='cancel').length;
  h.ui.receiveState({id:'fixture-chat',cwd:'/fixture',phase:'closed',messages:[],selectedPaths:[]});
  assert.equal(h.ui.audioActive(),false);assert.equal(h.speechCalls.filter(v=>v==='cancel').length,cancellations+1);assert.equal(h.d.querySelector('.pv-root').dataset.phase,'disconnected');assert.equal(h.button('发送').disabled,true);assert.equal(h.button('重新连接语音').hidden,false);
  resume();await h.tick();await h.tick();assert.equal(h.speechCalls.includes('speak'),false);assert.equal(h.input('待发送的语音文字').value,'关闭时保留这段草稿');
 });
 await check('a closed send result retains its draft and a closed new start keeps reconnect visible',async h=>{
  const resume=h.block();h.input('待发送的语音文字').value='回执关闭也保留';h.input('待发送的语音文字').dispatchEvent(new h.w.Event('input'));h.button('发送').click();await h.tick();h.setActive({phase:'closed'});resume();await h.tick();await h.tick();
  assert.equal(h.input('待发送的语音文字').value,'回执关闭也保留');assert.equal(h.speechCalls.includes('speak'),false);assert.equal(h.button('重新连接语音').hidden,false);
  await h.ui.open({fresh:true});assert.equal(h.button('重新连接语音').hidden,false);assert.equal(h.d.querySelector('.pv-root').dataset.phase,'disconnected');
 });
 await check('collapsed orb shows only new assistant content or reply changes and clears unread on expansion',async h=>{
  const state={id:'fixture-chat',cwd:'/fixture',phase:'idle',messages:[{id:'a',role:'assistant',status:'complete',text:'已经看过'}],selectedPaths:[]};h.ui.receiveState(state);h.button('缩小').click();
  const dot=h.d.querySelector('.pv-mini-unread'),mini=h.d.querySelector('.pv-mini');assert.ok(dot);assert.equal(dot.hidden,true);
  h.ui.receiveState({...state,phase:'thinking'});assert.equal(dot.hidden,true);h.ui.receiveState({...state,messages:[...state.messages,{id:'u',role:'user',text:'自己的消息'}]});assert.equal(dot.hidden,true);
  const reply={...state,messages:[...state.messages,{id:'b',role:'assistant',status:'streaming',text:'新回复'}]};h.ui.receiveState(reply);assert.equal(dot.hidden,false);assert.notEqual(h.w.getComputedStyle(dot).display,'none');assert.match(mini.getAttribute('aria-label'),/新回复/);
  mini.click();assert.equal(dot.hidden,true);assert.equal(mini.getAttribute('aria-label'),'展开语音聊天');h.button('缩小').click();h.ui.receiveState(reply);assert.equal(dot.hidden,true);
  h.ui.receiveState({...reply,messages:[state.messages[0],{...reply.messages[1],text:'新回复补全',status:'complete'}]});assert.equal(dot.hidden,false);
 });
 await check('unread clears on closed or new conversations and never marks initial history or empty replies',async h=>{
  const state={id:'fixture-chat',cwd:'/fixture',phase:'idle',messages:[],selectedPaths:[]};h.button('缩小').click();const dot=h.d.querySelector('.pv-mini-unread');assert.ok(dot);
  h.ui.receiveState({...state,messages:[{id:'empty',role:'assistant',status:'streaming',text:''}]});assert.equal(dot.hidden,true);
  h.ui.receiveState({...state,messages:[{id:'new',role:'assistant',status:'complete',text:'未读'}]});assert.equal(dot.hidden,false);h.ui.receiveState({...state,phase:'closed'});assert.equal(dot.hidden,true);
  h.setActive({phase:'idle',messages:[{id:'history',role:'assistant',status:'complete',text:'打开的历史'}]});await h.ui.open({fresh:true});assert.equal(dot.hidden,true);h.button('缩小').click();assert.equal(dot.hidden,true);
  h.ui.receiveState({...state,messages:[{id:'history',role:'assistant',status:'complete',text:'打开的历史更新'}]});assert.equal(dot.hidden,false);h.button('结束').click();await h.tick();assert.equal(dot.hidden,true);
 });
 await check('closed for the newly opening chat invalidates its delayed start result and keeps the draft',async h=>{
  h.input('待发送的语音文字').value='正在打开也保留';const resume=h.blockStart(),opening=h.ui.open({fresh:true});await h.tick();
  h.ui.receiveState({id:'new-opening-chat',cwd:'/fixture',phase:'closed',messages:[],selectedPaths:[]});h.setActive({id:'new-opening-chat',phase:'idle'});resume();await opening;
  assert.equal(h.d.querySelector('.pv-root').dataset.phase,'disconnected');assert.equal(h.button('重新连接语音').hidden,false);assert.equal(h.input('待发送的语音文字').value,'正在打开也保留');assert.equal(h.button('发送').disabled,true);
 });
 await check('closed invalidates a delayed plan save without fetching or executing a new plan',async h=>{
  h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题');title.value='未确认保存';title.dispatchEvent(new h.w.Event('input'));
  h.input('待发送的语音文字').value='保留另一个草稿';const resume=h.blockSave();h.button('保存方案').click();await h.tick();assert.equal(h.calls.filter(x=>x.action==='save-plan').length,1);const plans=h.calls.filter(x=>x.action==='plan').length;
  h.ui.receiveState({id:'fixture-chat',cwd:'/fixture',phase:'closed',messages:[],selectedPaths:[]});resume();await h.tick();await h.tick();
  assert.equal(h.calls.filter(x=>x.action==='plan').length,plans);assert.equal(h.calls.some(x=>x.action==='execute-plan'),false);assert.equal(h.input('待发送的语音文字').value,'保留另一个草稿');assert.equal(h.button('重新连接语音').hidden,false);
 });
 await check('phone online engine is disabled without binary negotiation and changing it never records automatically',async h=>{h.button('声音').click();await h.tick();const engine=h.input('识别方式');assert.ok(engine);assert.equal(h.input('朗读声音').selectedOptions[0].textContent,'手机默认声音');assert.equal([...engine.options].find(o=>o.value==='online').disabled,true);assert.equal(h.calls.some(c=>c.action==='audio-services'),false);h.setOnline(true);h.button('声音').click();await h.tick();await h.tick();const online=h.input('识别方式');online.value='online';online.dispatchEvent(new h.w.Event('change'));await h.tick();assert.equal(h.speechOptions().getPreferences().recognition,'online');assert.equal(h.speechOptions().getPreferences().asrServiceId,'fixture-service');assert.equal(h.speechCalls.includes('listen'),false);assert.ok(h.stored.some(([k,v])=>k==='voicePreferences'&&JSON.parse(v).asrServiceId==='fixture-service'));});
 await check('editing a draft stops recognition and ignores its late partial or final text',async h=>{
  const draft=h.input('待发送的语音文字');draft.value='原草稿。';h.d.querySelector('.pv-orb').click();h.speechOptions().onState({phase:'listening'});h.speechOptions().onText('原草稿。识别片段');
  const before=h.speechCalls.filter(v=>v==='cancel').length;draft.value+='手动补写。';draft.dispatchEvent(new h.w.Event('input'));assert.equal(h.speechCalls.filter(v=>v==='cancel').length,before+1);
  h.speechOptions().onText('旧片段');h.speechOptions().onFinal('旧最终文字');assert.equal(draft.value,'原草稿。识别片段手动补写。');
  h.d.querySelector('.pv-orb').click();h.speechOptions().onState({phase:'thinking'});draft.value+='等待中补写。';draft.dispatchEvent(new h.w.Event('input'));h.speechOptions().onFinal('迟到最终文字');assert.match(draft.value,/等待中补写。$/);
 });
 await check('a late history end receipt cannot reopen an explicitly ended panel',async h=>{
  h.button('历史').click();await h.tick();const resume=h.blockHistoryEnd();h.button('历史语音').click();await h.tick();const starts=h.calls.filter(v=>v.action==='start').length;
  h.button('结束').click();await h.tick();resume();await h.tick();await h.tick();assert.equal(h.d.querySelector('.pv-root').hidden,true);assert.equal(h.calls.filter(v=>v.action==='start').length,starts);
 });
 await check('history can still open after the old client synchronously invalidates its identity',async h=>{
  h.button('历史').click();await h.tick();h.button('历史语音').click();await h.tick();await h.tick();assert.equal(h.calls.filter(v=>v.action==='start'&&v.input?.historyId==='fixture-history').length,1);assert.equal(h.d.querySelector('.pv-root').hidden,false);
 });
 await check('13B unsaved plan edits survive an attempt to switch voice history',async h=>{
  h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题');title.value='未保存的修改';title.dispatchEvent(new h.w.Event('input'));
  h.button('历史').click();await h.tick();h.button('历史语音').click();await h.tick();assert.equal(h.calls.some(x=>x.action==='end'),false);assert.match(h.d.querySelector('.pv-root').textContent,/方案有未保存的修改/);h.button('方案').click();await h.tick();assert.equal(h.input('方案标题').value,'未保存的修改');
 });
 await check('13B voice end affects its own session only and preserves an unsaved plan',async h=>{
  h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题');title.value='还没有保存';title.dispatchEvent(new h.w.Event('input'));
  h.setActions(true,{kind:'result',status:'ok',text:'请确认结束手机语音',voiceControl:'end'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('结束语音');await h.tick();await h.tick();assert.equal(h.calls.some(x=>x.action==='end'),false);assert.equal(h.input('方案标题').value,'还没有保存');assert.match(h.d.querySelector('.pv-root').textContent,/请先保存/);
 });
 await check('13B confirmed voice end closes only the phone session',async h=>{
  h.setActions(true,{kind:'result',status:'ok',text:'请确认结束手机语音',voiceControl:'end'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('结束语音');await h.tick();await h.tick();assert.equal(h.calls.filter(x=>x.action==='end').length,1);assert.equal(h.d.querySelector('.pv-root').hidden,true);
 });
 await check('13B minimized end reveals an unsaved plan and never closes the session',async h=>{
  h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题');title.value='未保存';title.dispatchEvent(new h.w.Event('input'));h.button('缩小').click();h.d.querySelector('.pv-mini').dispatchEvent(new h.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));h.button('结束语音聊天').click();await h.tick();
  assert.equal(h.d.querySelector('.pv-root').dataset.collapsed,'false');assert.equal(h.button('方案').getAttribute('aria-pressed'),'true');assert.match(h.d.querySelector('.pv-root').textContent,/请先保存/);assert.equal(h.calls.some(x=>x.action==='end'),false);
 });
 await check('13B an unconfirmed end result is visible without automatic retry',async h=>{
  h.setEndFailure(true);h.setEndNotifies(true);h.button('结束').click();await h.tick();await h.tick();assert.equal(h.d.querySelector('.pv-root').hidden,false);assert.match(h.d.querySelector('.pv-root').textContent,/结束结果待确认/);assert.equal(h.calls.filter(x=>x.action==='end').length,1);
 });
 await check('13B a late failed end cannot overwrite a newly opened voice session',async h=>{
  h.setEndFailure(true);h.setEndNotifies(true);const release=h.blockEnd();h.button('结束').click();await h.tick();await h.ui.open();release();await h.tick();await h.tick();assert.equal(h.d.querySelector('.pv-root').dataset.phase,'idle');assert.doesNotMatch(h.d.querySelector('.pv-root').textContent,/结束结果待确认/);
 });
 await check('13B voice new waits for the old phone session to end before starting',async h=>{
  h.setEndNotifies(true);const release=h.blockEnd();h.setActions(true,{kind:'result',status:'ok',text:'请确认新建语音',voiceControl:'new'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('新建语音聊天');await h.tick();assert.equal(h.calls.filter(x=>x.action==='start').length,1);release();await h.tick();await h.tick();assert.equal(h.calls.filter(x=>x.action==='start').length,2);
 });
 await check('13B voice new does not discard an unsaved plan',async h=>{
  h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题');title.value='未保存';title.dispatchEvent(new h.w.Event('input'));
  h.setActions(true,{kind:'result',status:'ok',text:'请确认新建语音',voiceControl:'new'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('新建语音聊天');await h.tick();await h.tick();assert.equal(h.calls.filter(x=>x.action==='start').length,1);assert.equal(h.calls.some(x=>x.action==='end'),false);assert.match(h.d.querySelector('.pv-root').textContent,/请先保存/);
 });
 await check('13B voice new never starts after uncertain end or a changed target',async h=>{
  h.setEndFailure(true);h.setEndNotifies(true);h.setActions(true,{kind:'result',status:'ok',text:'请确认新建语音',voiceControl:'new'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('新建语音聊天');await h.tick();await h.tick();assert.equal(h.calls.filter(x=>x.action==='start').length,1);assert.match(h.d.querySelector('.pv-root').textContent,/结束结果待确认/);
 });
 await check('13B changing the selected conversation during voice new prevents new session',async h=>{
  const release=h.blockEnd();h.setActions(true,{kind:'result',status:'ok',text:'请确认新建语音',voiceControl:'new'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('新建语音聊天');await h.tick();h.setTarget('other-conversation');release();await h.tick();await h.tick();assert.equal(h.calls.filter(x=>x.action==='start').length,1);assert.match(h.d.querySelector('.pv-root').textContent,/对话或草稿已变化/);
 });
 await check('13B disconnect while ending the previous session cannot restart voice',async h=>{
  const release=h.blockEnd();h.setActions(true,{kind:'result',status:'ok',text:'请确认新建语音',voiceControl:'new'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('新建语音聊天');await h.tick();h.ui.disconnected('断线');release();await h.tick();await h.tick();assert.equal(h.calls.filter(x=>x.action==='start').length,1);assert.match(h.d.querySelector('.pv-root').textContent,/状态已变化/);
 });
 await check('13B hidden phone page cannot start a new session after the old end receipt',async h=>{
  const release=h.blockEnd();h.setActions(true,{kind:'result',status:'ok',text:'请确认新建语音',voiceControl:'new'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('新建语音聊天');await h.tick();Object.defineProperty(h.d,'hidden',{configurable:true,get:()=>true});h.d.dispatchEvent(new h.w.Event('visibilitychange'));release();await h.tick();await h.tick();assert.equal(h.calls.filter(x=>x.action==='start').length,1);
 });
 await check('13B edits made while ending the old session remain visible',async h=>{
  h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题');const release=h.blockEnd();h.setActions(true,{kind:'result',status:'ok',text:'请确认新建语音',voiceControl:'new'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('新建语音聊天');await h.tick();title.value='切换中编辑';title.dispatchEvent(new h.w.Event('input'));release();await h.tick();await h.tick();assert.equal(h.calls.filter(x=>x.action==='start').length,1);assert.equal(h.input('方案标题').value,'切换中编辑');assert.match(h.d.querySelector('.pv-root').textContent,/内容已保留/);
 });
 await check('13B late old new-session action cannot clear a new message sending state',async h=>{
  const models=h.blockModels();h.setActions(true,{kind:'result',status:'ok',text:'请确认新建语音',voiceControl:'new'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('新建语音聊天');await h.tick();await h.tick();assert.equal(h.calls.filter(x=>x.action==='start').length,2);
  const reply=h.block(),draft=h.input('待发送的语音文字');draft.value='新消息';draft.dispatchEvent(new h.w.Event('input'));h.button('发送').click();await h.tick();assert.equal(h.button('发送').disabled,true);models();await h.tick();await h.tick();assert.equal(h.button('发送').disabled,true);reply();await h.tick();await h.tick();
 });
 await check('13B real voice client waits for the old end ACK before a new identity',async h=>{
  const release=h.blockEnd();h.setActions(true,{kind:'result',status:'ok',text:'请确认新建语音',voiceControl:'new'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('新建语音聊天');await h.tick();await h.tick();assert.equal(h.calls.filter(x=>x.action==='end').length,1);assert.equal(h.calls.filter(x=>x.action==='start').length,1);
  release();await h.tick();await h.tick();assert.equal(h.calls.filter(x=>x.action==='start').length,2);assert.equal(h.d.querySelector('.pv-root').dataset.phase,'idle');
 },{realClient:true});
 await check('current response streams before the model ends and final text only appends unspoken sentences',async h=>{
  const release=h.block();h.setReply('第一句。第二句。');const draft=h.input('待发送的语音文字');draft.value='问题';draft.dispatchEvent(new h.w.Event('input'));h.button('发送').click();await h.tick();assert.equal(h.calls.filter(v=>v.action==='send').length,1);
  const sent=h.calls.find(v=>v.action==='send').input;const state={id:'fixture-chat',cwd:'/fixture',phase:'thinking',selectedPaths:[]};
  h.ui.receiveState({...state,messages:[{id:'unrelated',role:'assistant',status:'pending',text:'不能朗读。'}]});await h.tick();assert.deepEqual(h.spoken,[]);
  h.ui.receiveState({...state,messages:[{id:sent.requestId,role:'user',text:sent.text,status:'complete'},{id:'answer',role:'assistant',text:'第一句。',status:'pending'}]});await h.tick();assert.deepEqual(h.spoken,['第一句。']);
  release();await h.tick();await h.tick();assert.deepEqual(h.spoken,['第一句。','第二句。']);assert.equal(h.speechCalls.includes('listen'),false);
 });
 await check('continuous mode starts only on click, sends without a countdown, and listens after model and playback both finish',async h=>{
  h.button('声音').click();await h.tick();assert.equal(h.input('连续对话（说完即发）')?.checked,true);assert.equal(h.speechCalls.includes('listen'),false);
  const release=h.block(),played=h.blockSpeech();h.setReply('第一句。');h.d.querySelector('.pv-orb').click();h.speechOptions().onFinal('有效的语音');await h.tick();assert.equal(h.calls.filter(v=>v.action==='send').length,1);assert.equal(h.button('取消自动发送').hidden,true);
  const input=h.calls.find(v=>v.action==='send').input;h.ui.receiveState({id:'fixture-chat',cwd:'/fixture',phase:'thinking',messages:[{id:input.requestId,role:'user',text:input.text,status:'complete'},{id:'answer',role:'assistant',text:'第一句。',status:'pending'}]});await h.tick();
  release();await h.tick();assert.equal(h.speechCalls.filter(v=>v==='listen').length,1);played();await h.tick();await h.tick();assert.equal(h.speechCalls.filter(v=>v==='listen').length,2);
 });
 await check('muted continuous mode still waits for model completion then listens without speaking',async h=>{
  const release=h.block();h.setMuted(true);h.d.querySelector('.pv-orb').click();h.speechOptions().onFinal('静音继续聊');await h.tick();assert.equal(h.calls.filter(v=>v.action==='send').length,1);assert.equal(h.speechCalls.filter(v=>v==='listen').length,1);release();await h.tick();await h.tick();assert.equal(h.speechCalls.includes('speak'),false);assert.equal(h.speechCalls.filter(v=>v==='listen').length,2);
 });
 await check('editing while a streamed reply is pending cancels further speech and continuous restart but keeps the new draft',async h=>{
  const release=h.block(),played=h.blockSpeech();h.setReply('第一句。第二句。');h.d.querySelector('.pv-orb').click();h.speechOptions().onFinal('发送问题');await h.tick();const input=h.calls.find(v=>v.action==='send').input;
  h.ui.receiveState({id:'fixture-chat',phase:'thinking',messages:[{id:input.requestId,role:'user',text:input.text},{id:'answer',role:'assistant',text:'第一句。',status:'pending'}]});await h.tick();assert.deepEqual(h.spoken,['第一句。']);
  const draft=h.input('待发送的语音文字');draft.value='手工新草稿';draft.dispatchEvent(new h.w.Event('input'));played();release();await h.tick();await h.tick();assert.equal(draft.value,'手工新草稿');assert.deepEqual(h.spoken,['第一句。']);assert.equal(h.speechCalls.filter(v=>v==='listen').length,1);
 });
 await check('clicking during streamed playback stops the old model and begins a fresh explicit recording',async h=>{
  const release=h.block();h.blockSpeech();h.d.querySelector('.pv-orb').click();h.speechOptions().onFinal('发送问题');await h.tick();const input=h.calls.find(v=>v.action==='send').input;
  h.ui.receiveState({id:'fixture-chat',phase:'thinking',messages:[{id:input.requestId,role:'user',text:input.text},{id:'answer',role:'assistant',text:'第一句。',status:'pending'}]});await h.tick();h.d.querySelector('.pv-orb').click();await h.tick();assert.equal(h.calls.filter(v=>v.action==='cancel').length,1);assert.equal(h.speechCalls.filter(v=>v==='listen').length,2);
  release();await h.tick();await h.tick();assert.deepEqual(h.spoken,['第一句。']);assert.equal(h.speechCalls.filter(v=>v==='listen').length,2);
 });
 await check('noise-only completion never creates an automatic request or an unbounded listening loop',async h=>{
  h.d.querySelector('.pv-orb').click();h.speechOptions().onFinal('嗯啊');await h.tick();assert.equal(h.calls.some(v=>v.action==='send'),false);assert.equal(h.speechCalls.filter(v=>v==='listen').length,1);
 });
 await check('continuous text-only browser continues listening after an unavailable synthesis result',async h=>{
  h.setSpeechResult({completed:false,unavailable:true});h.d.querySelector('.pv-orb').click();h.speechOptions().onFinal('浏览器不能朗读');await h.tick();await h.tick();assert.equal(h.speechCalls.filter(v=>v==='listen').length,2);assert.match(h.d.querySelector('.pv-transcript').textContent,/收到/);assert.match(h.d.querySelector('.pv-notice').textContent,/不支持朗读/);
 });
 await check('typing a request never grants microphone monitoring until the user explicitly starts listening',async h=>{
  const draft=h.input('待发送的语音文字');draft.value='只打字';draft.dispatchEvent(new h.w.Event('input'));h.button('发送').click();await h.tick();assert.equal(h.speechOptions().getPreferences().continuous,false);assert.equal(h.speechCalls.includes('listen'),false);
  h.d.querySelector('.pv-orb').click();await h.tick();assert.equal(h.speechOptions().getPreferences().continuous,true);
 });
 await check('finished streaming speech cannot reopen the microphone before the model completes',async h=>{
  const release=h.block();h.setReply('第一句。');h.d.querySelector('.pv-orb').click();h.speechOptions().onFinal('继续聊天');await h.tick();const input=h.calls.find(v=>v.action==='send').input;
  h.ui.receiveState({id:'fixture-chat',phase:'thinking',messages:[{id:input.requestId,role:'user',text:input.text},{id:'answer',role:'assistant',text:'第一句。',status:'pending'}]});await h.tick();await h.tick();assert.equal(h.speechCalls.filter(v=>v==='listen').length,1);release();await h.tick();await h.tick();assert.equal(h.speechCalls.filter(v=>v==='listen').length,2);assert.deepEqual(h.spoken,['第一句。']);
 });
 await check('muting an active continuous reply stops its sound but resumes the next recording',async h=>{
  const release=h.block();h.blockSpeech();h.setReply('第一句。第二句。');h.d.querySelector('.pv-orb').click();h.speechOptions().onFinal('稍后静音');await h.tick();const input=h.calls.find(v=>v.action==='send').input;
  h.ui.receiveState({id:'fixture-chat',phase:'thinking',messages:[{id:input.requestId,role:'user',text:input.text},{id:'answer',role:'assistant',text:'第一句。',status:'pending'}]});await h.tick();h.button('静音').click();release();await h.tick();await h.tick();assert.deepEqual(h.spoken,['第一句。']);assert.equal(h.speechCalls.filter(v=>v==='listen').length,2);
 });
 await check('a late sound interruption after manual editing cannot restart recording or clear the draft',async h=>{
  const release=h.block();h.blockSpeech();h.d.querySelector('.pv-orb').click();h.speechOptions().onFinal('发送一轮');await h.tick();const input=h.calls.find(v=>v.action==='send').input;
  h.ui.receiveState({id:'fixture-chat',phase:'thinking',messages:[{id:input.requestId,role:'user',text:input.text},{id:'answer',role:'assistant',text:'第一句。',status:'pending'}]});await h.tick();const draft=h.input('待发送的语音文字');draft.value='手写留下';draft.dispatchEvent(new h.w.Event('input'));await h.speechOptions().onInterrupt();release();await h.tick();assert.equal(draft.value,'手写留下');assert.equal(h.speechCalls.filter(v=>v==='listen').length,1);
 });
 await check('changing model cancels a pending response and never revives its streaming audio or loop',async h=>{
  const release=h.block();h.d.querySelector('.pv-orb').click();h.speechOptions().onFinal('旧模型问题');await h.tick();const model=h.input('语音聊天模型'),option=h.d.createElement('option');option.value='new-model';model.append(option);model.value='new-model';h.setActive({modelKey:'new-model'});model.dispatchEvent(new h.w.Event('change'));await h.tick();assert.equal(h.calls.filter(v=>v.action==='cancel').length,1);assert.equal(h.calls.filter(v=>v.action==='model').length,1);
  release();await h.tick();await h.tick();assert.equal(h.speechCalls.includes('speak'),false);assert.equal(h.speechCalls.filter(v=>v==='listen').length,1);
 });
 await check('backgrounding cancels the continuous loop and late recognition cannot send a request',async h=>{
  h.d.querySelector('.pv-orb').click();Object.defineProperty(h.d,'hidden',{configurable:true,get:()=>true});h.d.dispatchEvent(new h.w.Event('visibilitychange'));h.speechOptions().onFinal('后台的迟到文字');await h.tick();assert.equal(h.calls.some(v=>v.action==='send'),false);assert.equal(h.speechCalls.filter(v=>v==='listen').length,1);
 });
 await check('fast response defaults on, can be disabled, and never opens a microphone through its settings',async h=>{
  h.button('声音').click();await h.tick();const fast=h.input('快速响应（优先开口）');assert.equal(fast?.checked,true);assert.equal(h.speechOptions().getPreferences().fastResponse,true);fast.checked=false;fast.dispatchEvent(new h.w.Event('change'));assert.equal(h.speechOptions().getPreferences().fastResponse,false);assert.equal(h.speechCalls.includes('listen'),false);assert.ok(h.stored.some(([key,value])=>key==='voicePreferences'&&JSON.parse(value).fastResponse===false));
 });
 await check('a Mac fallback remains selected for only the rest of that response without another model request',async h=>{
  h.setLocal(true);h.setSpeechResult({completed:true,fallbackEngine:'mac'});h.setReply('第一句。第二句。');const draft=h.input('待发送的语音文字');draft.value='快速回答';draft.dispatchEvent(new h.w.Event('input'));h.button('发送').click();await h.tick();await h.tick();assert.equal(h.speechOverrides[0]?.engine,undefined);assert.equal(h.speechOverrides[1]?.engine,'mac');assert.equal(h.calls.filter(x=>x.action==='send').length,1);
  h.setReply('新回复。');draft.value='新的问题';draft.dispatchEvent(new h.w.Event('input'));h.button('发送').click();await h.tick();await h.tick();assert.equal(h.speechOverrides[2]?.engine,undefined);assert.equal(h.calls.filter(x=>x.action==='send').length,2);
 });
 await check('phone context scope is plain text and clears with the next state',async h=>{
  const state={id:'fixture-chat',cwd:'/fixture',phase:'idle',messages:[],selectedPaths:[]};
  const text='本轮参考最近18轮完整对话；更早记录仍保留。<img src=x>';
  h.ui.receiveState({...state,contextNotice:text});await h.tick();const note=h.d.querySelector('.pv-context-notice');assert.ok(note);assert.equal(note.hidden,false);assert.equal(note.textContent,text);assert.equal(note.querySelector('img'),null);
  h.ui.receiveState(state);await h.tick();assert.equal(note.hidden,true);assert.equal(note.textContent,'');
 });
 await check('13B privacy notice describes local and online recognition and requires confirmation for risky actions',async h=>{
  const text=h.d.querySelector('.pv-compose + .pv-privacy').textContent;assert.match(text,/使用电脑识别时录音经中转发到电脑/);assert.match(text,/选择在线服务时还会发送给所选服务/);assert.match(text,/发起有风险的任务前需要确认/);assert.doesNotMatch(text,/只有点击执行按钮/);
 });
 await check('13B launcher stays idle until clicked and starts speech after reopening',async h=>{
  h.button('结束').click();await h.tick();h.ui.refreshConnection();const launcher=h.d.querySelector('.pv-launcher');assert.equal(launcher.hidden,false);const before=h.speechCalls.filter(x=>x==='listen').length;
  await h.tick();assert.equal(h.speechCalls.filter(x=>x==='listen').length,before);launcher.click();await h.tick();await h.tick();assert.equal(h.d.querySelector('.pv-root').hidden,false);assert.equal(h.speechCalls.filter(x=>x==='listen').length,before+1);
 });
 await check('13B recognized risky action requires the visible phone confirmation button',async h=>{
  h.setActions(true,{kind:'confirm',confirmationId:'fixture-confirmation',text:'确认发送吗？'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('发送一条消息');await h.tick();await h.tick();
  assert.equal(h.calls.filter(x=>x.action==='app-action').length,1);assert.equal(h.calls.some(x=>x.action==='app-action-confirm'),false);assert.ok(h.button('确认'));h.button('确认').click();await h.tick();await h.tick();assert.equal(h.calls.filter(x=>x.action==='app-action-confirm').length,1);
 });
 await check('13B backgrounding during confirmation cancels and ignores the delayed result',async h=>{
  h.setActions(true,{kind:'confirm',confirmationId:'fixture-confirmation',text:'确认发送吗？'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('发送一条消息');await h.tick();await h.tick();
  const release=h.blockConfirm();h.button('确认').click();await h.tick();Object.defineProperty(h.d,'hidden',{configurable:true,get:()=>true});h.d.dispatchEvent(new h.w.Event('visibilitychange'));await h.tick();
  assert.equal(h.calls.filter(x=>x.action==='app-action-cancel').length,1);const spoken=h.spoken.length;release();await h.tick();await h.tick();assert.equal(h.spoken.length,spoken);
 });
 await check('13B a verified new-conversation result selects the desktop-created target',async h=>{
  h.setActions(true,{kind:'result',status:'ok',text:'已新建对话',targetKey:'new-fixture'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('新建对话');await h.tick();await h.tick();
  const jump=h.calls.find(x=>x.action==='jump');assert.ok(jump);assert.equal(jump.value.convKey,'new-fixture');assert.equal(jump.value.fromNewVoice,true);
 });
 await check('13B phone actions include the conversation selected on the phone',async h=>{
  h.setTarget('phone-selected');h.setActions(true,{kind:'result',status:'ok',text:'已完成'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('停止任务');await h.tick();await h.tick();
  assert.equal(h.calls.find(x=>x.action==='app-action').input.targetKey,'phone-selected');
 });
 await check('13B changing the phone conversation during speech refuses the captured action',async h=>{
  h.setTarget('one');h.setActions(true,{kind:'result',status:'ok',text:'已完成'});h.d.querySelector('.pv-orb').click();await h.tick();h.setTarget('two');h.speechOptions().onFinal('停止任务');await h.tick();await h.tick();
  assert.equal(h.calls.some(x=>x.action==='app-action'||x.action==='send'),false);assert.match(h.d.querySelector('.pv-notice').textContent,/对话已切换/);assert.equal(h.input('待发送的语音文字').value,'停止任务');
 });
 await check('13B switching phone conversation cancels an action already in flight',async h=>{
  h.setTarget('one');h.setActions(true,{kind:'result',status:'ok',text:'已完成'});const release=h.blockAction();h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('停止任务');await h.tick();assert.equal(h.calls.filter(x=>x.action==='app-action').length,1);
  h.setTarget('two');h.ui.targetChanged();await h.tick();assert.equal(h.calls.filter(x=>x.action==='app-action-cancel').length,1);const count=h.spoken.length;release();await h.tick();await h.tick();assert.equal(h.spoken.length,count);
 });
 await check('13B backgrounding cancels an in-flight phone action and ignores its late reply',async h=>{
  h.setActions(true,{kind:'result',status:'ok',text:'已完成'});const release=h.blockAction();h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('新建对话');await h.tick();
  assert.equal(h.calls.filter(x=>x.action==='app-action').length,1);Object.defineProperty(h.d,'hidden',{configurable:true,get:()=>true});h.d.dispatchEvent(new h.w.Event('visibilitychange'));await h.tick();assert.equal(h.calls.filter(x=>x.action==='app-action-cancel').length,1);
  const spoken=h.spoken.length;release();await h.tick();await h.tick();assert.equal(h.spoken.length,spoken);assert.equal(h.calls.some(x=>x.action==='send'),false);
 });
 await check('13B pause acknowledgement prevents microphone restart before the state event',async h=>{
  h.setActions(true,{kind:'result',status:'ok',text:'手机语音已暂停',voiceControl:'pause'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('暂停语音聊天');await h.tick();await h.tick();await h.tick();
  assert.equal(h.speechCalls.filter(x=>x==='listen').length,1);assert.equal(h.d.querySelector('.pv-actions .pv-button').disabled,true);
 });
 await check('13B summarize acknowledgement refreshes the phone plan before displaying it',async h=>{
  h.setActions(true,{kind:'result',status:'ok',text:'方案已整理',voiceControl:'summarize'});h.setActive({planId:'fixture-plan'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('整理方案');await h.tick();await h.tick();await h.tick();
  assert.ok(h.calls.some(x=>x.action==='state'));assert.ok(h.calls.some(x=>x.action==='plan'));assert.equal(h.button('方案').getAttribute('aria-pressed'),'true');
 });
 await check('13B open acknowledgement expands only the current phone surface without another microphone start',async h=>{
  h.setActions(true,{kind:'result',status:'ok',text:'已打开手机语音',voiceControl:'open'});const release=h.blockAction();h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('打开语音聊天');await h.tick();h.button('声音').click();await h.tick();const continuous=h.input('连续对话（说完即发）');continuous.checked=false;continuous.dispatchEvent(new h.w.Event('change'));h.button('缩小').click();const before=h.speechCalls.filter(x=>x==='listen').length;release();await h.tick();await h.tick();assert.equal(h.d.querySelector('.pv-root').dataset.collapsed,'false');assert.equal(h.speechCalls.filter(x=>x==='listen').length,before);
 });
 await check('13B late open acknowledgement cannot expand a disconnected surface',async h=>{
  h.setActions(true,{kind:'result',status:'ok',text:'已打开手机语音',voiceControl:'open'});const release=h.blockAction();h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('打开语音聊天');await h.tick();h.button('缩小').click();h.ui.disconnected('断线');release();await h.tick();await h.tick();assert.equal(h.d.querySelector('.pv-root').dataset.collapsed,'true');
 });
 await check('13B voice history action opens the phone history list',async h=>{
  h.setActions(true,{kind:'result',status:'ok',text:'已打开语音历史',voiceControl:'history'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('语音历史');await h.tick();await h.tick();assert.ok(h.calls.some(x=>x.action==='history'));assert.equal(h.button('历史').getAttribute('aria-pressed'),'true');
 });
 await check('13B handoff shows the plan without executing it',async h=>{
  h.setActions(true,{kind:'result',status:'ok',text:'请核对方案后点击执行',voiceControl:'handoff'});h.setActive({planId:'fixture-plan'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('交给 Claude');await h.tick();await h.tick();assert.equal(h.button('方案').getAttribute('aria-pressed'),'true');assert.equal(h.calls.some(x=>x.action==='execute-plan'),false);
 });
 await check('13B unsaved plan blocks a new spoken handoff before it reaches the model',async h=>{
  h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题');title.value='旧方案草稿';title.dispatchEvent(new h.w.Event('input'));h.setActions(true,{kind:'result',status:'ok',text:'新方案已整理',voiceControl:'handoff'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('新建斗地主交给 Claude 去做');await h.tick();assert.equal(h.calls.some(x=>x.action==='app-action'),false);assert.equal(title.value,'旧方案草稿');assert.match(h.d.querySelector('.pv-root').textContent,/请先保存/);
 });
 await check('13B editing a plan while handoff is pending cancels its phone action',async h=>{
  h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题'),release=h.blockAction();h.setActions(true,{kind:'result',status:'ok',text:'新方案已整理',voiceControl:'handoff'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('新建斗地主交给 Claude 去做');await h.tick();title.value='处理期间编辑';title.dispatchEvent(new h.w.Event('input'));assert.equal(h.calls.filter(x=>x.action==='app-action-cancel').length,1);release();await h.tick();await h.tick();assert.equal(title.value,'处理期间编辑');assert.equal(h.calls.some(x=>x.action==='execute-plan'),false);
 });
 await check('13B a late handoff state never replaces a newly dirty old plan',async h=>{
  h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题'),release=h.blockState();h.setActions(true,{kind:'result',status:'ok',text:'新方案已整理',voiceControl:'handoff'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('新建斗地主交给 Claude 去做');await h.tick();title.value='旧卡新增编辑';title.dispatchEvent(new h.w.Event('input'));h.setActive({planId:'new-plan',planRevision:1});release();await h.tick();await h.tick();assert.equal(title.value,'旧卡新增编辑');assert.match(h.d.querySelector('.pv-root').textContent,/未保存修改/);assert.equal(h.calls.some(x=>x.action==='execute-plan'),false);
 });
 for(const operation of ['handoff','summarize'])await check(`13B ${operation} cannot claim a new plan while its read races with old edits`,async h=>{
  h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题'),release=h.blockPlan();h.setActions(true,{kind:'result',status:'ok',text:'新方案已整理',voiceControl:operation});h.setActive({planId:'new-plan',planRevision:1});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('整理方案');await h.tick();await h.tick();title.value='读取时编辑旧卡';title.dispatchEvent(new h.w.Event('input'));release();await h.tick();await h.tick();assert.equal(title.value,'读取时编辑旧卡');assert.match(h.d.querySelector('.pv-root').textContent,/未保存修改/);assert.equal(h.spoken.includes('新方案已整理'),false);assert.equal(h.calls.some(x=>x.action==='execute-plan'),false);
 });
 await check('13B a reviewed old plan cannot overwrite or execute a new plan of the same revision',async h=>{
  h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题');title.value='旧卡编辑';title.dispatchEvent(new h.w.Event('input'));
  h.ui.receiveState(h.setActive({planId:'new-plan',planRevision:1}));h.button('让 Claude 去执行').click();await h.tick();await h.tick();assert.equal(h.calls.some(x=>x.action==='execute-plan'),false);assert.match(h.d.querySelector('.pv-root').textContent,/方案已变化/);assert.equal(h.input('方案标题').value,'旧卡编辑');
 });
 await check('13B edits during plan save are retained and never immediately executed',async h=>{
  h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题');title.value='首次编辑';title.dispatchEvent(new h.w.Event('input'));const release=h.blockSave();h.button('让 Claude 去执行').click();await h.tick();assert.equal(h.button('保存方案').disabled,true);title.value='保存时继续编辑';title.dispatchEvent(new h.w.Event('input'));release();await h.tick();await h.tick();assert.equal(h.input('方案标题').value,'保存时继续编辑');assert.match(h.d.querySelector('.pv-root').textContent,/新修改已保留/);assert.equal(h.calls.some(x=>x.action==='execute-plan'),false);assert.equal(h.button('保存方案').disabled,false);
 });
 await check('13B edits during plan reload remain saveable and never auto-execute',async h=>{
  h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题');title.value='首次编辑';title.dispatchEvent(new h.w.Event('input'));const release=h.blockPlan();h.button('让 Claude 去执行').click();await h.tick();await h.tick();title.value='读取期间新编辑';title.dispatchEvent(new h.w.Event('input'));release();await h.tick();await h.tick();assert.equal(h.input('方案标题').value,'读取期间新编辑');assert.equal(h.calls.some(x=>x.action==='execute-plan'),false);assert.match(h.d.querySelector('.pv-root').textContent,/新修改已保留/);
  h.button('保存方案').click();await h.tick();await h.tick();const saves=h.calls.filter(x=>x.action==='save-plan');assert.equal(saves.length,2);assert.equal(saves[1].input.revision,2);
 });
 await check('13B a late execution receipt does not change the newly selected phone conversation',async h=>{
  h.setTarget('old-conversation');h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const release=h.blockExecute();h.button('让 Claude 去执行').click();await h.tick();assert.equal(h.calls.filter(x=>x.action==='execute-plan').length,1);h.setTarget('new-conversation');release();await h.tick();await h.tick();assert.equal(h.calls.some(x=>x.action==='jump'),false);assert.match(h.d.querySelector('.pv-root').textContent,/任务已启动/);
 });
 await check('13B refreshed plan buttons stay disabled while its execution is pending',async h=>{
  h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题');title.value='修改后执行';title.dispatchEvent(new h.w.Event('input'));const release=h.blockExecute();h.button('让 Claude 去执行').click();await h.tick();await h.tick();assert.equal(h.calls.filter(x=>x.action==='execute-plan').length,1);assert.equal(h.button('让 Claude 去执行').disabled,true);assert.equal(h.button('保存方案').disabled,true);h.button('让 Claude 去执行').click();assert.equal(h.calls.filter(x=>x.action==='execute-plan').length,1);release();await h.tick();await h.tick();
 });
 await check('13B target change while saving stops execution before it is sent',async h=>{
  h.setTarget('old-conversation');h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题');title.value='需要保存';title.dispatchEvent(new h.w.Event('input'));const release=h.blockSave();h.button('让 Claude 去执行').click();await h.tick();h.setTarget('new-conversation');release();await h.tick();await h.tick();assert.equal(h.calls.some(x=>x.action==='execute-plan'),false);assert.match(h.d.querySelector('.pv-root').textContent,/手机对话或页面状态已变化/);
 });
 await check('13B backgrounding while saving stops the pending execution',async h=>{
  h.ui.receiveState(h.setActive({planId:'fixture-plan',planRevision:1}));h.button('方案').click();await h.tick();const title=h.input('方案标题');title.value='需要保存';title.dispatchEvent(new h.w.Event('input'));const release=h.blockSave();h.button('让 Claude 去执行').click();await h.tick();Object.defineProperty(h.d,'hidden',{configurable:true,get:()=>true});h.d.dispatchEvent(new h.w.Event('visibilitychange'));release();await h.tick();await h.tick();assert.equal(h.calls.some(x=>x.action==='execute-plan'),false);
 });
 await check('13B backgrounding while loading a handoff cannot open or execute a stale plan',async h=>{
  const release=h.blockState();h.setActions(true,{kind:'result',status:'ok',text:'请核对方案后点击执行',voiceControl:'handoff'});h.setActive({planId:'fixture-plan'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onFinal('交给 Claude');await h.tick();Object.defineProperty(h.d,'hidden',{configurable:true,get:()=>true});h.d.dispatchEvent(new h.w.Event('visibilitychange'));release();await h.tick();await h.tick();assert.equal(h.button('方案').getAttribute('aria-pressed'),'false');assert.equal(h.calls.some(x=>x.action==='execute-plan'||x.action==='plan'),false);
 });
 await check('13B proactive notice is silent when muted and never starts the microphone',async h=>{
  const before=h.speechCalls.filter(x=>x==='listen').length;assert.equal(h.ui.announce('任务完成了。'),true);await h.tick();assert.equal(h.speechCalls.filter(x=>x==='listen').length,before);assert.ok(h.spoken.includes('任务完成了。'));
  h.setMuted(true);assert.equal(h.ui.announce('任务出了问题。'),false);assert.equal(h.spoken.includes('任务出了问题。'),false);
 });
 await check('13B active recording still displays a task announcement without stopping or speaking over the user',async h=>{
  h.d.querySelector('.pv-orb').click();await h.tick();const before=h.speechCalls.filter(x=>x==='listen').length;
  assert.equal(h.ui.announce('有任务正在等待你确认。'),true);assert.match(h.d.querySelector('.pv-notice').textContent,/等待你确认/);assert.equal(h.speechCalls.filter(x=>x==='listen').length,before);assert.ok(!h.spoken.includes('有任务正在等待你确认。'));
 });
 await check('13B late fallback service list cannot revive a cancelled microphone',async h=>{
  Object.defineProperty(h.w,'SpeechRecognition',{value:undefined,configurable:true});Object.defineProperty(h.w,'webkitSpeechRecognition',{value:undefined,configurable:true});h.setOnline(true);const resume=h.blockServices(),before=h.speechCalls.filter(x=>x==='listen').length;h.d.querySelector('.pv-orb').click();await h.tick();
  const draft=h.input('待发送的语音文字');draft.value='手动编辑';draft.dispatchEvent(new h.w.Event('input'));resume();await h.tick();await h.tick();assert.equal(h.speechCalls.filter(x=>x==='listen').length,before);
 });
 await check('13B second click while preparing cancels the pending microphone start',async h=>{
  Object.defineProperty(h.w,'SpeechRecognition',{value:undefined,configurable:true});Object.defineProperty(h.w,'webkitSpeechRecognition',{value:undefined,configurable:true});h.setOnline(true);const resume=h.blockServices(),before=h.speechCalls.filter(x=>x==='listen').length;h.d.querySelector('.pv-orb').click();await h.tick();assert.equal(h.button('停止准备').disabled,false);
  h.d.querySelector('.pv-orb').click();resume();await h.tick();await h.tick();assert.equal(h.speechCalls.filter(x=>x==='listen').length,before);
 });
 await check('13B collapsed captions follow each spoken sentence',async h=>{
  h.button('缩小').click();h.speechOptions().onState({phase:'speaking',sentence:'第一句话'});assert.equal(h.d.querySelector('.pv-mini-caption').textContent,'第一句话');
  h.speechOptions().onState({phase:'speaking',sentence:'第二句话'});assert.equal(h.d.querySelector('.pv-mini-caption').textContent,'第二句话');
 });
 await check('13B a completed voice action resumes continuous listening',async h=>{
  h.setActions(true,{kind:'result',status:'ok',text:'已新建对话'});h.d.querySelector('.pv-orb').click();await h.tick();h.speechOptions().onState({phase:'listening'});h.speechOptions().onFinal('新建对话');await h.tick();await h.tick();await h.tick();
  assert.equal(h.calls.filter(x=>x.action==='app-action').length,1);assert.ok(h.speechCalls.filter(x=>x==='listen').length>=2);
 });
 return results;
}
