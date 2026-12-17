(function(root){
  'use strict';
  const MAX_TEXT=16000,MIN_RMS=0.008,COUNTDOWN_MS=2000;
  const validText=(value,empty=false)=>typeof value==='string'&&value.length<=MAX_TEXT&&!value.includes('\0')&&(empty||!!value.trim());
  const validSilence=value=>Number.isFinite(value)&&value>=500&&value<=10000;
  const validSendDelay=value=>value===0||value===COUNTDOWN_MS;
  function create({onChange=()=>{},onAutoSend=()=>{},onSilence=()=>{},now=()=>Date.now(),setTimeout:schedule=setTimeout,clearTimeout:clear=clearTimeout,autoSend=false,silenceMs=1800,sendDelayMs=COUNTDOWN_MS,muted=false}={}){
    if([onChange,onAutoSend,onSilence,now,schedule,clear].some(fn=>typeof fn!=='function')||typeof autoSend!=='boolean'||typeof muted!=='boolean'||!validSilence(silenceMs)||!validSendDelay(sendDelayMs))throw new Error('语音状态配置无效');
    let generation=0,autoSendRevision=0,countdownTimer=null,silenceTimer=null,lastSoundAt=null,lastLevelAt=null,noiseStartedAt=null,notifying=false;
    const state={phase:'idle',text:'',reply:'',muted,autoSend,silenceMs,sendDelayMs,countdownUntil:null,noiseWarning:false,error:''};
    const getState=()=>({...state,token:generation});
    function publish(){
      if(notifying)return;notifying=true;
      try{const result=onChange(getState());if(result&&typeof result.then==='function')Promise.resolve(result).catch(()=>{});}
      catch{}finally{notifying=false;}
    }
    function clock(){const value=now();if(!Number.isFinite(value)||value<0)throw new Error('语音时钟不可用');return value;}
    function clearSilence(){if(silenceTimer!==null)clear(silenceTimer);silenceTimer=null;}
    function clearTimers(){clearSilence();if(countdownTimer!==null)clear(countdownTimer);countdownTimer=null;state.countdownUntil=null;}
    function advance(){clearTimers();generation++;lastSoundAt=null;lastLevelAt=null;noiseStartedAt=null;state.noiseWarning=false;state.error='';return generation;}
    const isCurrent=token=>Number.isSafeInteger(token)&&token>0&&token===generation&&!['closed','paused'].includes(state.phase);
    function setError(token,message){
      if(!isCurrent(token))return false;clearTimers();state.phase='error';
      state.error=typeof message==='string'&&message.trim()&&message.length<=400&&!message.includes('\0')?message.trim():'语音暂时无法完成，请重试。';publish();return true;
    }
    function notify(callback,args,token,message){
      try{const result=callback(...args);if(result&&typeof result.then==='function')Promise.resolve(result).catch(()=>setError(token,message));}
      catch{setError(token,message);}
    }
    function armSilence(token){
      clearSilence();if(!isCurrent(token)||state.phase!=='listening'||!state.autoSend||lastSoundAt===null)return;
      const deadline=lastSoundAt+state.silenceMs;
      silenceTimer=schedule(()=>{
        silenceTimer=null;if(!isCurrent(token)||state.phase!=='listening'||!state.autoSend)return;
        if(clock()<deadline){armSilence(token);return;}
        state.phase='transcribing';publish();
        if(isCurrent(token)&&state.phase==='transcribing'&&state.autoSend)notify(onSilence,[token],token,'未能结束录音，请再试一次。');
      },Math.max(0,deadline-clock()));
    }
    function startListening(){
      if(['paused','closed'].includes(state.phase))return false;
      const token=advance();state.phase='listening';state.text='';state.reply='';publish();return token;
    }
    function partial(token,text){
      if(!isCurrent(token)||state.phase!=='listening'||!validText(text,true))return false;
      if(text!==state.text){state.text=text;if(text.trim()){lastSoundAt=clock();noiseStartedAt=null;state.noiseWarning=false;armSilence(token);}publish();}
      return true;
    }
    function observeLevel(token,{rms,at}={}){
      if(!isCurrent(token)||state.phase!=='listening'||!Number.isFinite(rms)||rms<0||rms>1||(at!==undefined&&(!Number.isFinite(at)||at<0)))return false;
      const current=clock(),stamp=at===undefined?current:Math.min(at,current);if(lastLevelAt!==null&&stamp<lastLevelAt)return false;lastLevelAt=stamp;
      const before=state.noiseWarning;
      if(rms>0.08&&!state.text.trim()){
        if(noiseStartedAt===null)noiseStartedAt=stamp;
        if(stamp-noiseStartedAt>3000)state.noiseWarning=true;
      }else{noiseStartedAt=null;state.noiseWarning=false;}
      if(rms>=MIN_RMS){lastSoundAt=current;armSilence(token);}
      if(before!==state.noiseWarning)publish();return true;
    }
    function beginTranscribing(token){
      if(!isCurrent(token)||state.phase!=='listening')return false;
      clearSilence();state.phase='transcribing';publish();return true;
    }
    function finishListening(token,{text,rms,durationMs}={}){
      if(!isCurrent(token)||!['listening','transcribing'].includes(state.phase))return false;
      clearTimers();state.noiseWarning=false;state.error='';
      const words=typeof text==='string'&&text.length<=MAX_TEXT?(text.match(/[\p{L}\p{N}]/gu)||[]):[];
      if(!validText(text)||words.length<2||/^[嗯啊呃额唔哦噢哎诶]+$/.test(words.join(''))||!Number.isFinite(rms)||rms<MIN_RMS||rms>1||(durationMs!==undefined&&(!Number.isFinite(durationMs)||durationMs<0))){state.text='';state.phase='idle';publish();return false;}
      state.text=text.trim();state.phase=state.autoSend?'countdown':'review';
      if(state.autoSend){
        const authorization=autoSendRevision;
        state.countdownUntil=clock()+state.sendDelayMs;
        const due=()=>{
          countdownTimer=null;if(!isCurrent(token)||state.phase!=='countdown'||!state.autoSend||authorization!==autoSendRevision)return;
          const left=state.countdownUntil-clock();if(left>0){countdownTimer=schedule(due,left);return;}
          state.countdownUntil=null;state.phase='review';const draft=state.text;publish();
          if(isCurrent(token)&&state.phase==='review'&&state.autoSend&&authorization===autoSendRevision)notify(onAutoSend,[draft,token],token,'发送请求未完成，请重试。');
        };
        countdownTimer=schedule(due,state.sendDelayMs);
      }
      publish();return true;
    }
    function beginSend(text){
      if(['paused','closed'].includes(state.phase)||!validText(text))return false;
      const token=advance();state.text=text.trim();state.reply='';state.phase='thinking';publish();return token;
    }
    function beginPreview(draft=''){
      if(['paused','closed'].includes(state.phase)||!validText(draft,true))return false;
      const token=advance();state.text=draft;state.reply='';state.phase='thinking';publish();return token;
    }
    function beginReply(token){
      if(!isCurrent(token)||state.muted||!['thinking','speaking'].includes(state.phase))return false;
      state.phase='speaking';publish();return true;
    }
    function completeReply(token,{text}={}){
      if(!isCurrent(token)||!['thinking','speaking'].includes(state.phase))return false;
      if(!validText(text,true)){setError(token,'回复内容无效，请再试一次。');return false;}
      state.reply=text.trim();state.phase=state.muted||!state.reply?'idle':'speaking';publish();return true;
    }
    function speakingEnded(token){if(!isCurrent(token)||state.phase!=='speaking')return false;state.phase='idle';publish();return true;}
    function cancel(){const prior=state.phase;advance();state.phase=['paused','closed'].includes(prior)?prior:state.text.trim()?'review':'idle';publish();return getState();}
    function pause(){if(state.phase==='closed')return false;advance();state.phase='paused';publish();return true;}
    function resume(){if(state.phase!=='paused')return false;state.phase=state.text.trim()?'review':'idle';publish();return true;}
    function end(){advance();state.phase='closed';publish();return true;}
    function setPreferences(value){
      if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['autoSend','silenceMs','sendDelayMs','muted'].includes(key))||
        (Object.hasOwn(value,'autoSend')&&typeof value.autoSend!=='boolean')||(Object.hasOwn(value,'muted')&&typeof value.muted!=='boolean')||(Object.hasOwn(value,'silenceMs')&&!validSilence(value.silenceMs))||(Object.hasOwn(value,'sendDelayMs')&&!validSendDelay(value.sendDelayMs)))return false;
      const previousAutoSend=state.autoSend;
      if(Object.hasOwn(value,'autoSend'))state.autoSend=value.autoSend;
      if(previousAutoSend!==state.autoSend){autoSendRevision++;clearSilence();lastSoundAt=null;}
      if(Object.hasOwn(value,'silenceMs'))state.silenceMs=value.silenceMs;
      if(Object.hasOwn(value,'sendDelayMs')&&state.sendDelayMs!==value.sendDelayMs){
        state.sendDelayMs=value.sendDelayMs;autoSendRevision++;
        if(state.phase==='countdown'){clearTimers();state.phase='review';}
      }
      if(Object.hasOwn(value,'muted'))state.muted=value.muted;
      if(!state.autoSend&&state.phase==='countdown'){clearTimers();state.phase='review';}
      if(state.muted&&state.phase==='speaking')state.phase='idle';
      if(state.phase==='listening')armSilence(generation);publish();return true;
    }
    return {startListening,partial,observeLevel,beginTranscribing,finishListening,beginSend,beginPreview,beginReply,completeReply,speakingEnded,cancel,pause,resume,end,setPreferences,getState,isCurrent,setError};
  }
  const api={create};if(typeof module==='object'&&module.exports)module.exports=api;else root.VoiceFlow=api;
})(typeof window==='object'?window:globalThis);
