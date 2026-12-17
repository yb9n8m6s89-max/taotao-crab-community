'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createPhoneAudioFlow}=require('../remote/web/voice-audio-flow');
function fixture(){
  const events=[],calls=[];let prefs={recognition:'online',engine:'online',asrServiceId:'fixture',ttsServiceId:'fixture',rate:1,volume:1},options,localOptions,recognition,partial,finishGate,speakGate,monitorError,servicesGate,rms=.1;
  let localGate,localAllowed=false,desktopAllowed=false,onlineAllowed=true,services=[{id:'phone-whisper-local',canAsr:true,canTts:false},{id:'fixture-tts',canTts:true}],localResult={completed:true},onlineResult={};
  const local={listen:v=>calls.push(['local-listen',v]),finish:()=>calls.push(['local-finish']),speak:async(...v)=>{calls.push(['local-speak',...v]);if(localGate)await localGate;return localResult;},cancel:()=>calls.push(['local-cancel']),voices:()=>[],dispose:()=>{}};
  const media={startMicrophone:async v=>{calls.push(['mic-start',v]);if(monitorError&&(v.monitorExternalPlayback||v.monitorDuringPlayback))throw monitorError;recognition=v;},stopExternalMonitor:()=>calls.push(['external-stop']),stopMicrophone:()=>({audio:new Uint8Array(50),rms,durationMs:2500}),cancelMicrophone:()=>calls.push(['mic-cancel']),stopPlayback:()=>calls.push(['play-stop']),dispose:()=>{}};
  const online={startRecognition:async v=>{partial=v.onPartial;calls.push(['asr-start']);return {onChunk:()=>{}};},finishRecognition:async()=>{if(finishGate)await finishGate;return {text:'新的语音文字'};},speakSentence:async v=>{calls.push(['tts',v]);v.onStart?.();if(speakGate)return await speakGate;if(onlineResult instanceof Error)throw onlineResult;return onlineResult;},cancel:async()=>{calls.push(['online-cancel']);},dispose:async()=>{}};
  const ui=createPhoneAudioFlow({client:{request:async action=>{calls.push(['request',action]);if(servicesGate)await servicesGate;return {items:services};}},canOnline:()=>onlineAllowed,canLocalTts:()=>localAllowed,canDesktopTts:()=>desktopAllowed,getPreferences:()=>prefs,onState:s=>events.push(['state',s.phase]),onText:t=>events.push(['text',t]),onFinal:t=>events.push(['final',t]),onNotice:t=>events.push(['notice',t]),onFallback:t=>events.push(['fallback',t]),onInterrupt:()=>events.push(['interrupt']),
    localFactory:o=>(localOptions=o,local),mediaFactory:o=>(options=o,media),onlineFactory:()=>online});
  return {ui,events,calls,setLocal:value=>{localAllowed=desktopAllowed=value;},setDesktop:value=>desktopAllowed=value,blockServices:()=>{let resolve;servicesGate=new Promise(r=>resolve=r);return resolve;},setOnline:value=>onlineAllowed=value,setServices:value=>services=value,setLocalResult:value=>localResult=value,setOnlineResult:value=>onlineResult=value,options:()=>options,localState:s=>localOptions.onState(s),recognitionFailure:value=>localOptions.onRecognitionFailure(value),rejectMonitor:()=>monitorError=Object.assign(Error('not echo safe'),{code:'VOICE_ECHO_UNAVAILABLE'}),partial:t=>partial?.({text:t}),setRms:v=>rms=v,setPrefs:p=>prefs={...prefs,...p},blockLocal:()=>{let resolve;localGate=new Promise(r=>resolve=r);return resolve;},blockFinish:()=>{let resolve;finishGate=new Promise(r=>resolve=r);return resolve;},blockSpeak:()=>{let resolve;speakGate=new Promise(r=>resolve=r);return resolve;},tick:()=>new Promise(r=>setTimeout(r,0))};
}
test('desktop speech defaults to computer synthesis without invoking browser speech or retrying failed playback',async()=>{
  const h=fixture();h.setLocal(true);h.setPrefs({engine:'desktop',ttsServiceId:''});
  const result=await h.ui.speak('手机应该出声。');assert.equal(result.completed,true);
  assert.equal(h.calls.find(x=>x[0]==='tts')?.[1].engine,'desktop');assert.equal(h.calls.some(x=>x[0]==='local-speak'),false);
  h.setOnlineResult({forceLocal:true,retryCurrent:true});const failed=await h.ui.speak('失败留文字。');
  assert.equal(failed.unavailable,true);assert.equal(failed.fallbackEngine,'text');assert.equal(h.calls.filter(x=>x[0]==='tts').length,2);
  assert.equal(h.calls.some(x=>x[0]==='local-speak'),false);h.ui.dispose();
});
test('phone audio only starts capture after an explicit listen and preserves draft prefix',async()=>{const h=fixture();assert.equal(h.calls.length,0);await h.ui.listen({prefix:'已有草稿。'});assert.equal(h.calls.filter(x=>x[0]==='mic-start').length,1);h.partial('正在说');assert.ok(h.events.some(x=>x[0]==='text'&&x[1]==='已有草稿。正在说'));await h.ui.finish();assert.ok(h.events.some(x=>x[0]==='final'&&x[1]==='已有草稿。新的语音文字'));h.ui.dispose();});
test('cancelled online recognition cannot publish a late final or automatically restart the microphone',async()=>{const h=fixture();await h.ui.listen({prefix:'草稿'});const resolve=h.blockFinish(),pending=h.ui.finish();h.ui.cancel();resolve();await pending;assert.equal(h.events.some(x=>x[0]==='final'),false);assert.equal(h.calls.filter(x=>x[0]==='mic-start').length,1);h.ui.dispose();});
test('online speech cancels microphone and a late failure after cancellation never starts local speech',async()=>{const h=fixture();await h.ui.listen();const resolve=h.blockSpeak(),pending=h.ui.speak('你好，桃桃。');await h.tick();assert.ok(h.calls.some(x=>x[0]==='mic-cancel'));h.ui.cancel();resolve({forceLocal:true,retryCurrent:true});await pending;assert.equal(h.calls.some(x=>x[0]==='local-speak'),false);h.ui.dispose();});
test('a partial spoken sentence falls back only for remaining sentences',async()=>{const h=fixture(),resolve=h.blockSpeak();const pending=h.ui.speak('第一句。第二句。');await h.tick();resolve({forceLocal:true,interrupted:true});await pending;const speak=h.calls.find(x=>x[0]==='local-speak');assert.equal(speak?.[1],'第二句。');h.ui.dispose();});
test('phone system preference never starts computer audio and muted speech stays silent',async()=>{const h=fixture();h.setPrefs({recognition:'system',engine:'system'});await h.ui.listen({prefix:'草稿'});assert.equal(h.calls.some(x=>x[0]==='asr-start'),false);h.setPrefs({muted:true});await h.ui.speak('不要朗读。');assert.equal(h.calls.some(x=>x[0]==='tts'||x[0]==='local-speak'),false);h.ui.dispose();});
test('online quiet input is filtered before publishing final text',async()=>{const h=fixture();h.setRms(.0001);await h.ui.listen();await h.ui.finish();assert.equal(h.events.some(x=>x[0]==='final'),false);assert.ok(h.events.some(x=>x[0]==='notice'&&x[1].includes('声音太轻')));h.ui.dispose();});
test('system fallback is awaited until actual local playback completes',async()=>{const h=fixture();h.setPrefs({engine:'system'});const release=h.blockLocal();let done=false;const pending=h.ui.speak('等待真实播放。').then(()=>done=true);await h.tick();assert.equal(done,false);release();await pending;assert.equal(done,true);h.ui.dispose();});
test('cancel settles an online playback wait even if the old provider completes late',async()=>{const h=fixture(),release=h.blockSpeak();let done=false;const pending=h.ui.speak('旧的一句。').then(()=>done=true);await h.tick();await h.ui.cancel();await h.tick();assert.equal(done,true);release({forceLocal:true,retryCurrent:true});await pending;await h.tick();assert.equal(h.calls.some(x=>x[0]==='local-speak'),false);h.ui.dispose();});
test('external speech monitoring starts on actual playback and requires sustained voice after its warmup',async t=>{
  let now=0;t.mock.method(Date,'now',()=>now);const h=fixture();h.setPrefs({engine:'system',continuous:true});const release=h.blockLocal(),pending=h.ui.speak('正在朗读。');await h.tick();assert.equal(h.calls.some(x=>x[0]==='mic-start'),false);
  h.localState({phase:'speaking'});await h.tick();assert.deepEqual(h.calls.find(x=>x[0]==='mic-start')?.[1],{record:false,monitorExternalPlayback:true});
  const level=()=>h.options().onLevel({source:'microphone',rms:.12,level:.12,spectrum:0});now=300;level();now=700;level();now=1049;level();assert.equal(h.events.some(x=>x[0]==='interrupt'),false);now=1050;level();level();assert.equal(h.events.filter(x=>x[0]==='interrupt').length,1);
  h.localState({phase:'idle'});assert.ok(h.calls.some(x=>x[0]==='external-stop'));release();await pending;h.ui.dispose();
});
test('unconfirmed echo capability cannot interrupt or stop existing speech',async t=>{
  let now=0;t.mock.method(Date,'now',()=>now);const h=fixture();h.setPrefs({engine:'system',continuous:true});h.rejectMonitor();const release=h.blockLocal(),pending=h.ui.speak('仍要播放。');await h.tick();h.localState({phase:'speaking'});await h.tick();
  now=1000;h.options().onLevel({source:'microphone',rms:.3});now=1500;h.options().onLevel({source:'microphone',rms:.3});assert.equal(h.events.some(x=>x[0]==='interrupt'),false);assert.ok(h.events.some(x=>x[0]==='notice'&&x[1].includes('点击')));release();assert.equal((await pending)?.completed,true);h.ui.dispose();
});
test('online playback uses confirmed managed monitoring and cancellation ignores later levels',async()=>{
  const h=fixture();h.setPrefs({continuous:true});const release=h.blockSpeak(),pending=h.ui.speak('在线一句。');await h.tick();assert.deepEqual(h.calls.find(x=>x[0]==='mic-start')?.[1],{record:false,monitorDuringPlayback:true});await h.ui.cancel();h.options().onLevel({source:'microphone',rms:.3});release({});await pending;assert.equal(h.events.some(x=>x[0]==='interrupt'),false);h.ui.dispose();
});
test('system startup timeout uses direct computer Mac without service credentials and only for unspoken text',async()=>{
  const h=fixture();h.setLocal(true);h.setPrefs({engine:'system',fastResponse:true,ttsServiceId:''});h.setLocalResult({completed:false,firstAudioTimeout:true,started:true,remainingText:'还没开始的一句。'});const result=await h.ui.speak('说过的一句。还没开始的一句。');const call=h.calls.find(x=>x[0]==='tts');assert.equal(call?.[1].engine,'mac');assert.equal(call[1].text,'还没开始的一句。');assert.equal(Object.hasOwn(call[1],'serviceId'),false);assert.equal(Object.hasOwn(call[1],'voice'),false);assert.equal(result.fallbackEngine,'mac');h.ui.dispose();
});
test('unavailable browser speech uses Mac when advertised and otherwise stays text only',async()=>{
  for(const available of [true,false]){const h=fixture();h.setLocal(available);h.setPrefs({engine:'system',fastResponse:true});h.setLocalResult({completed:false,unavailable:true});const result=await h.ui.speak('仍可继续聊。');assert.equal(h.calls.some(x=>x[0]==='tts'),available);assert.equal(result.fallbackEngine,available?'mac':'text');if(!available)assert.equal(result.unavailable,true);h.ui.dispose();}
});
test('cancelled system wait cannot issue a late computer fallback',async()=>{
  const h=fixture();h.setLocal(true);h.setPrefs({engine:'system',fastResponse:true});h.setLocalResult({completed:false,firstAudioTimeout:true});const release=h.blockLocal(),pending=h.ui.speak('后来超时。');await h.tick();await h.ui.cancel();release();await pending;await h.tick();assert.equal(h.calls.some(x=>x[0]==='tts'),false);h.ui.dispose();
});
test('online fast mode is capability gated and reports the Mac engine for remaining response sentences',async()=>{
  for(const available of [false,true]){const h=fixture();h.setLocal(available);h.setPrefs({fastResponse:true});h.setOnlineResult({fallback:true,engine:'mac'});const result=await h.ui.speak('在线先试。');assert.equal(h.calls.find(x=>x[0]==='tts')[1].fastResponse,available?true:undefined);assert.equal(result.fallbackEngine,available?'mac':'system');h.ui.dispose();}
});
test('an explicit Mac sentence never loops back through system speech after its playback fails',async()=>{
  const h=fixture();h.setLocal(true);h.setOnlineResult({forceLocal:true,interrupted:true,retryCurrent:false});const result=await h.ui.speak('不要重新播放。',{engine:'mac'});assert.equal(h.calls.filter(x=>x[0]==='tts').length,1);assert.equal(h.calls.some(x=>x[0]==='local-speak'),false);assert.equal(result.unavailable,true);assert.equal(result.fallbackEngine,'text');h.ui.dispose();
});
test('activation and input safety refusals never trigger another computer synthesis',async()=>{
  const h=fixture();h.setLocal(true);h.setPrefs({fastResponse:true});h.setOnlineResult(Object.assign(Error('固定激活提示'),{code:'VOICE_ACTIVATION_REQUIRED'}));await assert.rejects(h.ui.speak('不能绕过激活。'),{code:'VOICE_ACTIVATION_REQUIRED'});assert.equal(h.calls.filter(x=>x[0]==='tts').length,1);assert.equal(h.calls.some(x=>x[0]==='local-speak'),false);h.ui.dispose();
});
test('an unconfirmed online sentence remains text while only later sentences switch to Mac',async()=>{
  const h=fixture();h.setLocal(true);h.setPrefs({fastResponse:true});h.setOnlineResult({forceLocal:true,interrupted:false,retryCurrent:false});
  const result=await h.ui.speak('未确认的这一句。');assert.equal(h.calls.filter(x=>x[0]==='tts').length,1);assert.equal(h.calls.some(x=>x[0]==='local-speak'),false);assert.equal(result.fallbackEngine,'mac');
  h.setOnlineResult({});await h.ui.speak('之后的新一句。',{engine:result.fallbackEngine});const calls=h.calls.filter(x=>x[0]==='tts');assert.equal(calls.length,2);assert.equal(calls[1][1].text,'之后的新一句。');assert.equal(calls[1][1].engine,'mac');h.ui.dispose();
});
test('real system speech startup timeout composes with Mac fallback and its late browser callbacks stay invalid',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const {createPhoneSpeech}=require('../remote/web/voice-speech'),utterances=[],calls=[],states=[];
  const flow=createPhoneAudioFlow({client:{},canOnline:()=>true,canLocalTts:()=>true,getPreferences:()=>({engine:'system',fastResponse:true,rate:1,volume:1}),onState:state=>states.push(state.phase),
    localFactory:options=>createPhoneSpeech({...options,synth:{getVoices:()=>[],speak:u=>utterances.push(u),cancel(){},addEventListener(){},removeEventListener(){}},Utterance:class{constructor(text){this.text=text;}}}),
    mediaFactory:()=>({cancelMicrophone(){},stopPlayback(){},dispose(){}}),onlineFactory:()=>({cancel:async()=>{},dispose:async()=>{},speakSentence:async input=>{calls.push(input);input.onStart();return {engine:'mac'};}})});
  const pending=flow.speak('切换一次。');for(let i=0;i<12;i++)await Promise.resolve();assert.equal(utterances.length,1);t.mock.timers.tick(2000);const result=await pending;assert.equal(result.fallbackEngine,'mac');assert.equal(calls.length,1);assert.equal(calls[0].engine,'mac');assert.equal(Object.hasOwn(calls[0],'serviceId'),false);const before=states.length;utterances[0].onstart();utterances[0].onend();assert.equal(states.length,before);flow.dispose();
});
test('13B system recognition failure falls back to computer only while current, preserving text',async()=>{
  const h=fixture();h.setPrefs({recognition:'system'});await h.ui.listen({prefix:'草稿'});assert.equal(h.recognitionFailure({reason:'unavailable',prefix:'草稿已识别'}),true);await h.tick();await h.tick();
  assert.equal(h.calls.filter(x=>x[0]==='asr-start').length,1);assert.equal(h.calls.filter(x=>x[0]==='mic-start').length,1);h.partial('继续');assert.ok(h.events.some(x=>x[0]==='text'&&x[1]==='草稿已识别继续'));h.ui.dispose();
});
test('13B cancelled or permission-denied recognition cannot start computer recording',async()=>{
  const h=fixture();h.setPrefs({recognition:'system'});await h.ui.listen();assert.equal(h.recognitionFailure({reason:'permission',prefix:''}),false);h.ui.cancel();assert.equal(h.recognitionFailure({reason:'unavailable',prefix:''}),false);await h.tick();assert.equal(h.calls.some(x=>x[0]==='asr-start'),false);h.ui.dispose();
});

test('22/23 old computer uses phone speech, keeps preference and automatically restores computer output',async()=>{
 const h=fixture();h.setPrefs({engine:'desktop'});try{
  assert.equal((await h.ui.speak('先用手机。')).completed,true);
  assert.equal(h.calls.filter(x=>x[0]==='local-speak').length,1);assert.equal(h.calls.some(x=>x[0]==='tts'),false);
  assert.equal(h.events.some(x=>x[0]==='notice'),false);assert.ok(h.events.some(x=>x[0]==='fallback'&&/已改用手机声音/.test(x[1])));
  h.setDesktop(true);await h.ui.speak('能力恢复。');assert.equal(h.calls.find(x=>x[0]==='tts')[1].engine,'desktop');
  assert.equal(h.calls.filter(x=>x[0]==='local-speak').length,1);
 }finally{h.ui.dispose();}
});
test('23 old computer falls from unavailable phone speech to an available online TTS service',async()=>{
 const h=fixture();h.setPrefs({engine:'desktop',ttsServiceId:'stale-asr',onlineVoice:'old-service-voice'});h.setLocalResult({completed:false,unavailable:true});try{
  assert.equal((await h.ui.speak('自动在线朗读。')).completed,true);const call=h.calls.find(x=>x[0]==='tts');
  assert.equal(call?.[1].serviceId,'fixture-tts');assert.equal(call[1].text,'自动在线朗读。');assert.equal(call[1].engine,undefined);assert.equal(call[1].voice,undefined);
  assert.equal(h.calls.filter(x=>x[0]==='local-speak').length,1);assert.ok(h.events.some(x=>x[0]==='fallback'&&/在线声音/.test(x[1])));assert.equal(h.events.some(x=>x[0]==='notice'),false);
 }finally{h.ui.dispose();}
});
test('23 compatibility fallback needs online capability and never retries phone or ASR-only services',async()=>{
 for(const available of [false,true]){const h=fixture();h.setPrefs({engine:'desktop'});h.setOnline(available);h.setServices([{id:'asr-only',canTts:false}]);h.setLocalResult({completed:false,unavailable:true});try{
  assert.equal((await h.ui.speak('保留文字。')).unavailable,true);assert.equal(h.calls.filter(x=>x[0]==='local-speak').length,1);assert.equal(h.calls.some(x=>x[0]==='tts'),false);assert.equal(h.calls.some(x=>x[0]==='request'),available);
 }finally{h.ui.dispose();}}
});
test('23 cancelling phone fallback prevents a late online synthesis',async()=>{
 const h=fixture();h.setPrefs({engine:'desktop'});h.setLocalResult({completed:false,unavailable:true});const release=h.blockLocal();try{
  const pending=h.ui.speak('取消后不能发声。');await h.tick();assert.equal(h.calls.filter(x=>x[0]==='local-speak').length,1);await h.ui.cancel();release();await pending;await h.tick();assert.equal(h.calls.some(x=>x[0]==='tts'),false);
 }finally{h.ui.dispose();}
});

test('23 a cancelled compatibility service lookup cannot issue late TTS',async()=>{
 const h=fixture();h.setPrefs({engine:'desktop'});h.setLocalResult({completed:false,unavailable:true});const release=h.blockServices();try{
  const pending=h.ui.speak('等待服务。');await h.tick();assert.ok(h.calls.some(x=>x[0]==='request'));await h.ui.cancel();release();await pending;await h.tick();assert.equal(h.calls.some(x=>x[0]==='tts'),false);
 }finally{h.ui.dispose();}
});
test('23 compatibility online refusal and interrupted audio do not replay through another engine',async()=>{
 for(const reply of [Object.assign(Error('activation required'),{code:'VOICE_ACTIVATION_REQUIRED'}),{forceLocal:true,interrupted:true,retryCurrent:false}]){
  const h=fixture();h.setPrefs({engine:'desktop'});h.setLocalResult({completed:false,unavailable:true});h.setOnlineResult(reply);try{
   if(reply instanceof Error)await assert.rejects(h.ui.speak('只试一次。'),{code:'VOICE_ACTIVATION_REQUIRED'});else assert.equal((await h.ui.speak('只试一次。')).unavailable,true);
   assert.equal(h.calls.filter(x=>x[0]==='local-speak').length,1);assert.equal(h.calls.filter(x=>x[0]==='tts').length,1);
  }finally{h.ui.dispose();}
 }
});
test('23 compatibility mode bounds a silent system startup even when fast response is off',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const {createPhoneSpeech}=require('../remote/web/voice-speech'),utterances=[],calls=[];
 const flow=createPhoneAudioFlow({client:{request:async()=>({items:[{id:'tts-fixture',canTts:true}]})},canOnline:()=>true,canDesktopTts:()=>false,getPreferences:()=>({engine:'desktop',fastResponse:false,rate:1,volume:1}),
  localFactory:options=>createPhoneSpeech({...options,synth:{getVoices:()=>[],speak:u=>utterances.push(u),cancel(){},addEventListener(){},removeEventListener(){}},Utterance:class{constructor(text){this.text=text;}}}),
  mediaFactory:()=>({cancelMicrophone(){},stopPlayback(){},dispose(){}}),onlineFactory:()=>({cancel:async()=>{},dispose:async()=>{},speakSentence:async input=>{calls.push(input);input.onStart();return {};}})});
 try{const pending=flow.speak('系统没有开始的声音。');for(let i=0;i<12;i++)await Promise.resolve();assert.equal(utterances.length,1);t.mock.timers.tick(2000);for(let i=0;i<24;i++)await Promise.resolve();assert.equal(calls.length,1);assert.equal(calls[0].serviceId,'tts-fixture');assert.equal((await pending).completed,true);}finally{flow.dispose();}
});
