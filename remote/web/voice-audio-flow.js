/* Phone speech owns its microphone. Remote audio never controls desktop capture. */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./speech-text'));
  else root.PhoneAudioFlow=factory(root.VoiceSpeechText);
})(globalThis,function(policy){
  'use strict';
  function createPhoneAudioFlow({client,canOnline=()=>false,canLocalTts=()=>false,canDesktopTts=()=>false,getPreferences=()=>({}),onState=()=>{},onText=()=>{},onFinal=()=>{},onNotice=()=>{},onFallback=()=>{},onVoices=()=>{},onLevel=()=>{},onInterrupt=()=>{},
    localFactory=options=>globalThis.PhoneSpeech.createPhoneSpeech(options),mediaFactory=options=>globalThis.VoiceMedia.create(options),onlineFactory=options=>globalThis.PhoneOnlineAudio.create(options)}={}){
    let generation=0,job=null,disposed=false,localActive=false,cleanup=Promise.resolve(),silence=null,compatibilityOutput='';
    const notify=(fn,value)=>{try{Promise.resolve(fn(value)).catch(()=>{});}catch{}};
    const alive=value=>!disposed&&job===value&&value.generation===generation;
    const state=(phase,extra={})=>notify(onState,{phase,...extra});
    const local=localFactory({getPreferences,onVoices,onNotice:text=>{if(!job?.desktopFallback)notify(onNotice,text);},onRecognitionFailure:failure=>fallbackRecognition(failure),
      onState:value=>{if(localActive&&!disposed){if(job?.kind==='tts'){if(value.phase==='speaking')monitor(job,true);else if(value.phase==='idle')stopMonitor(job);}notify(onState,value);}},
      onText:value=>{if(localActive&&!disposed)notify(onText,value);},
      onFinal:value=>{if(localActive&&!disposed)notify(onFinal,value);}});
    const media=mediaFactory({webAudioPlayback:true,onLevel:value=>{
      if(!job||!alive(job))return;notify(onLevel,value);
      if(job.kind==='tts'&&job.monitorReady&&value.source==='microphone'){
        const now=Date.now(),prefs=getPreferences();if(!(prefs.interruptSpeech||prefs.continuous)||now-job.playStarted<700||value.rms<.08){job.loudSince=null;return;}
        if(job.loudSince===null)job.loudSince=now;if(!job.interrupted&&now-job.loudSince>=350){job.interrupted=true;notify(onInterrupt);}return;
      }
      if(job.kind!=='asr'||!job.capturing||value.source!=='microphone')return;
      const prefs=getPreferences();
      if(!prefs.autoSend){clearTimeout(silence);silence=null;return;}
      if(value.rms>=.012){job.heard=true;clearTimeout(silence);const token=job;
        silence=setTimeout(()=>{silence=null;if(alive(token)&&getPreferences().autoSend)finish();},Math.max(1000,Math.min(5000,Number(prefs.pauseMs)||1500)));
      }
    },onError:error=>{
      if(error?.source==='monitor'){if(job?.kind==='tts'&&alive(job)&&error.code!=='VOICE_MEDIA_CANCELLED')monitorUnavailable(job);return;}
      if(error?.source==='microphone'&&job?.kind==='asr'){cancel();notify(onNotice,error.message||'手机录音已停止，请检查权限或设备。');}
    }});
    const online=onlineFactory({client,media,onNotice:value=>{if(job&&alive(job))notify(onNotice,value);}});
    function monitorUnavailable(value){value.monitorReady=false;if(!value.monitorNotice){value.monitorNotice=true;notify(onNotice,'手机无法安全检测声音打断，请点击光球打断。');}}
    function stopMonitor(value){value.monitorReady=false;if(value.monitorRequested){if(value.monitorExternal)media.stopExternalMonitor?.();else media.cancelMicrophone();}value.monitorRequested=false;value.loudSince=null;}
    function monitor(value,external){
      const prefs=getPreferences();if(!alive(value)||value.monitorRequested||!(prefs.interruptSpeech||prefs.continuous)||prefs.muted)return;
      value.monitorRequested=true;value.monitorExternal=external;value.playStarted=Date.now();value.loudSince=null;
      if(external&&typeof media.stopExternalMonitor!=='function'){monitorUnavailable(value);return;}
      Promise.resolve().then(()=>{if(!alive(value))return;return media.startMicrophone({record:false,...(external?{monitorExternalPlayback:true}:{monitorDuringPlayback:true})});}).then(()=>{if(alive(value))value.monitorReady=true;},error=>{if(alive(value)&&error?.code!=='VOICE_MEDIA_CANCELLED')monitorUnavailable(value);});
    }
    function cancel(){
      generation++;job?.settleCancelled?.({completed:false});job=null;localActive=false;clearTimeout(silence);silence=null;
      local.cancel();media.cancelMicrophone();media.stopPlayback();
      const previous=cleanup;cleanup=Promise.allSettled([previous,Promise.resolve().then(()=>online.cancel())]).then(()=>{});
      notify(onLevel,{level:0,spectrum:0,rms:0});state('idle');return cleanup;
    }
    function begin(kind){cancel();const value={kind,generation,prefix:'',capturing:false};value.cancelled=new Promise(resolve=>value.settleCancelled=resolve);job=value;return value;}
    function usableOnline(){try{return canOnline()===true;}catch{return false;}}
    function usableLocal(){try{return usableOnline()&&canLocalTts()===true;}catch{return false;}}
    function fallbackRecognition(failure){
      if(!localActive||failure?.reason!=='unavailable'||!usableOnline()||typeof client?.request!=='function')return false;
      const value=begin('asr');value.prefix=String(failure.prefix||'').slice(0,16000);
      Promise.resolve().then(async()=>{await cleanup;if(!alive(value))return;const data=await client.request('audio-services',{});if(!alive(value))return;
        const choices=(data.items||[]).filter(s=>s.canAsr!==false),selected=choices.find(s=>s.id==='phone-whisper-local')||choices[0];
        if(!selected)throw Error('电脑没有可用的语音识别服务。');notify(onFallback,selected.id==='phone-whisper-local'?'手机识别不可用，已切换电脑本机识别。':'手机识别不可用，录音将发送给电脑配置的在线语音服务。');await startOnlineRecognition(value,selected.id);
      }).catch(error=>{if(alive(value)){cancel();notify(onNotice,error?.message||'电脑识别暂不可用，请重试。');}});return true;
    }
    async function startOnlineRecognition(value,serviceId){
      state('thinking');const input=await online.startRecognition({serviceId,valid:()=>alive(value),onPartial:part=>{
        if(alive(value)&&typeof part?.text==='string'&&value.prefix.length+part.text.length<=16000)notify(onText,value.prefix+part.text);
      }});if(!alive(value))return;await media.startMicrophone({onChunk:input.onChunk});if(!alive(value))return;value.capturing=true;state('listening');
    }
    const refused=error=>['VOICE_AUDIO_LIMIT','VOICE_AUDIO_COMPRESSED','VOICE_REQUEST_INVALID','VOICE_ACTIVATION_REQUIRED','VOICE_AUDIO_REUSED','VOICE_VOICE_UNAVAILABLE','VOICE_MUTED'].includes(error?.code);
    function textOnly(value){stopMonitor(value);job=null;localActive=false;state('idle');return {completed:false,unavailable:true,fallbackEngine:'text'};}
    async function desktopSpeech(value,text,prefs){
      if(!usableOnline()||!canDesktopTts()){
        value.desktopFallback=true;outputFallback('system');
        return fallbackSpeech(value,[text],prefs,false,true);
      }
      if(compatibilityOutput){compatibilityOutput='';notify(onFallback,'');}
      try{
        for(const sentence of policy.prepareSpeech(text)){
          if(!alive(value))return {completed:false};
          const result=await online.speakSentence({text:sentence,engine:'desktop',rate:prefs.rate,volume:prefs.volume,valid:()=>alive(value),onStart:()=>{if(alive(value)){monitor(value,false);state('speaking',{sentence});}}});
          if(!alive(value))return {completed:false};stopMonitor(value);
          if(result?.forceLocal){notify(onNotice,'手机声音未能播放，请检查手机声音权限与连接后重试，回复已保留为文字。');return textOnly(value);}
        }
        job=null;state('idle');return {completed:true};
      }catch(error){if(!alive(value))return {completed:false};if(refused(error)){value.failure=error;cancel();throw error;}notify(onNotice,error?.message||'手机声音未能播放，回复已保留为文字。');return textOnly(value);}
    }
    async function macSpeech(value,text,prefs){
      if(!alive(value))return {completed:false};stopMonitor(value);localActive=false;
      if(!usableLocal()){notify(onNotice,'电脑备用声音暂不可用，回复先显示为文字。');return textOnly(value);}
      if(!text){job=null;state('idle');return {completed:true,fallbackEngine:'mac'};}
      try{
        const result=await online.speakSentence({text,engine:'mac',rate:prefs.rate,volume:prefs.volume,valid:()=>alive(value),onStart:()=>{if(alive(value)){monitor(value,false);state('speaking',{sentence:text});}}});
        if(!alive(value))return {completed:false};stopMonitor(value);
        if(result?.forceLocal){notify(onNotice,'电脑备用声音暂不可用，回复先显示为文字。');return textOnly(value);}
        job=null;state('idle');return {completed:true,fallbackEngine:'mac'};
      }catch(error){if(!alive(value))return {completed:false};if(refused(error)){value.failure=error;cancel();throw error;}notify(onNotice,'电脑备用声音暂不可用，回复先显示为文字。');return textOnly(value);}
    }
    function outputFallback(engine){
      if(compatibilityOutput===engine)return;compatibilityOutput=engine;
      notify(onFallback,engine==='system'?'电脑版本较旧，已改用手机声音；更新电脑 App 后可用电脑声音。':'电脑与手机声音暂不可用，已改用在线声音；更新电脑 App 后可用电脑声音。');
    }
    async function compatibilityOnline(value,text,prefs){
      localActive=false;
      if(!usableOnline()||typeof client?.request!=='function')return textOnly(value);
      const data=await client.request('audio-services',{});if(!alive(value))return {completed:false};
      const choices=(data.items||[]).filter(item=>item.canTts===true),service=choices.find(item=>item.id===prefs.ttsServiceId)||choices[0];
      if(!service)return textOnly(value);outputFallback('online');
      return onlineSpeech(value,text,{...prefs,ttsServiceId:service.id,onlineVoice:service.id===prefs.ttsServiceId?prefs.onlineVoice:'',fastResponse:false},false);
    }
    async function fallbackSpeech(value,parts,prefs,sticky=false,allowOnline=false){
      if(!alive(value))return {completed:false};stopMonitor(value);localActive=true;notify(onLevel,{level:0,spectrum:0,rms:0});
      const result=parts.length?await local.speak(parts.join(''),allowOnline?{...prefs,fastResponse:true}:prefs):{completed:true};
      if(!alive(value))return {completed:false};stopMonitor(value);
      if(result?.firstAudioTimeout||result?.unavailable){
        if(allowOnline){
          try{return await compatibilityOnline(value,result.remainingText??parts.join(''),prefs);}
          catch(error){if(!alive(value))return {completed:false};if(refused(error)){value.failure=error;cancel();throw error;}notify(onNotice,'手机与在线声音暂不可用，回复已保留为文字。');return textOnly(value);}
        }
        if(usableLocal()){notify(onNotice,'手机系统朗读未能开始，正在将电脑合成的备用声音传到手机。');return macSpeech(value,result.remainingText??parts.join(''),prefs);}
        if(result.firstAudioTimeout)notify(onNotice,'手机声音未能及时开始，回复先显示为文字。');return textOnly(value);
      }
      job=null;localActive=false;state('idle');return {...(result||{completed:true}),...(sticky?{fallbackEngine:'system'}:{})};
    }
    async function listen({prefix=''}={}){
      if(disposed)return;const prefs=getPreferences(),value=begin('asr');value.prefix=String(prefix).slice(0,16000);
      await cleanup;if(!alive(value))return;
      if(prefs.recognition!=='online'||!usableOnline()||!prefs.asrServiceId){
        job=null;localActive=true;if(prefs.recognition==='online')notify(onNotice,'电脑在线识别暂不可用，已使用手机系统识别。');local.listen({prefix:value.prefix});return;
      }
      try{
        await startOnlineRecognition(value,prefs.asrServiceId);
      }catch(error){if(alive(value)){cancel();notify(onNotice,error?.message||'在线录入未能开始，请重试或选择手机系统识别。');}}
    }
    async function finish(){
      if(localActive){local.finish();return;}
      const value=job;if(!value||value.kind!=='asr'||!value.capturing||!alive(value))return;
      value.capturing=false;clearTimeout(silence);silence=null;let recording;
      try{
        recording=media.stopMicrophone();state('thinking');const result=await online.finishRecognition(recording);if(!alive(value))return;
        const text=typeof result?.text==='string'?result.text.trim():'',words=text.match(/[\p{L}\p{N}]/gu)||[];
        job=null;notify(onLevel,{level:0,spectrum:0,rms:0});state('idle');
        if(recording.rms<.003||words.length<2||/^[嗯啊呃额唔哦噢哎诶]+$/.test(words.join(''))){notify(onNotice,'这段太短或声音太轻，没有发送。');return;}
        if(value.prefix.length+text.length>16000){notify(onNotice,'这段文字超过上限，请分段录入。');return;}
        notify(onFinal,value.prefix+text);
      }catch(error){if(alive(value)){cancel();notify(onNotice,error?.message||'在线识别未完成，现有草稿已保留。');}}
      finally{recording?.audio?.fill(0);}
    }
    async function onlineSpeech(value,text,prefs,allowFallback=true){
      const parts=policy.prepareSpeech(text);let index=0;
      try{
        for(;index<parts.length;index++){
          if(!alive(value))return;const sentence=parts[index];value.startedSentence=false;
          const result=await online.speakSentence({text:sentence,serviceId:prefs.ttsServiceId,...(prefs.onlineVoice?{voice:prefs.onlineVoice}:{}),...(prefs.fastResponse===true&&usableLocal()?{fastResponse:true}:{}),rate:prefs.rate,volume:prefs.volume,
            valid:()=>alive(value),onStart:()=>{if(alive(value)){value.startedSentence=true;monitor(value,false);state('speaking',{sentence});}}});
          if(!alive(value))return;
          stopMonitor(value);
          if(result?.fallback||result?.engine==='mac'){
            const remaining=parts.slice(index+1);return !allowFallback?textOnly(value):usableLocal()?macSpeech(value,remaining.join(''),prefs):fallbackSpeech(value,remaining,prefs,true);
          }
          if(result?.forceLocal){if(!allowFallback)return textOnly(value);notify(onNotice,result.interrupted?'这句声音已中断，不会重新播放。':result.retryCurrent===false?'这句声音的结果未确认，先保留文字；后续句子使用备用声音。':'在线声音暂不可用，已切换备用声音。');const remaining=parts.slice(index+(result.interrupted||result.retryCurrent===false?1:0));return prefs.fastResponse===true&&usableLocal()?macSpeech(value,remaining.join(''),prefs):fallbackSpeech(value,remaining,prefs,true);}
        }
        if(alive(value)){stopMonitor(value);job=null;state('idle');notify(onLevel,{level:0,spectrum:0,rms:0});return {completed:true};}
      }catch(error){if(alive(value)){if(refused(error)){value.failure=error;cancel();throw error;}if(!allowFallback)return textOnly(value);notify(onNotice,error?.message||'在线声音暂不可用，已切换备用声音。');const remaining=parts.slice(index+(value.startedSentence?1:0));return prefs.fastResponse===true&&usableLocal()?macSpeech(value,remaining.join(''),prefs):fallbackSpeech(value,remaining,prefs,true);}}
      return {completed:false};
    }
    async function speak(text,overrides={}){
      if(disposed)return {completed:false};const prefs={...getPreferences(),...overrides},value=begin('tts');
      const playing=(async()=>{
      await cleanup;if(!alive(value))return {completed:false};
      if(prefs.muted||Number(prefs.volume)===0){job=null;return {completed:true};}
      if(prefs.engine==='desktop')return desktopSpeech(value,text,prefs);
      if(prefs.engine==='mac')return macSpeech(value,text,prefs);
      if(prefs.engine!=='online'||!usableOnline()||!prefs.ttsServiceId)return fallbackSpeech(value,[text],prefs);
      return onlineSpeech(value,text,prefs);
      })();const result=await Promise.race([playing,value.cancelled]);if(value.failure)throw value.failure;return result;
    }
    return {listen,finish,speak,cancel,unlock:()=>media.unlock?.(),voices:()=>local.voices(),dispose(){if(disposed)return;cancel();disposed=true;local.dispose();media.dispose();Promise.resolve(online.dispose()).catch(()=>{});}};
  }
  return {createPhoneAudioFlow};
});
