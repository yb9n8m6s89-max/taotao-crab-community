/* Browser-owned speech. No requests, credentials or persistent transcript storage. */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./speech-text'));
  else root.PhoneSpeech=factory(root.VoiceSpeechText);
})(typeof globalThis!=='undefined'?globalThis:this,function(policy){
  'use strict';
  const {prepareSpeech}=policy;
  function createPhoneSpeech({Recognition=globalThis.SpeechRecognition||globalThis.webkitSpeechRecognition,synth=globalThis.speechSynthesis,Utterance=globalThis.SpeechSynthesisUtterance,
    getPreferences=()=>({}),onState=()=>{},onText=()=>{},onFinal=()=>{},onNotice=()=>{},onVoices=()=>{},onRecognitionFailure=()=>{}}={}){
    let epoch=0,recognition=null,listening=false,disposed=false,completed='',current='',prefix='',timer=null,silence=null,restart=null,lastEnd=0,playback=null,startTimer=null;
    const state=(phase,extra={})=>onState({phase,...extra});
    const voices=()=>{try{return (synth?.getVoices()||[]).filter(v=>/^(zh|cmn|yue)(?:-|_|$)/i.test(v.lang)).slice(0,256);}catch{return [];}};
    function stop(result={completed:false}){epoch++;listening=false;clearTimeout(timer);clearTimeout(silence);clearTimeout(restart);clearTimeout(startTimer);startTimer=null;const old=recognition;recognition=null;const waiting=playback;playback=null;waiting?.(result);try{old?.abort();}catch{}try{synth?.cancel();}catch{}state('idle');}
    function text(){return prefix+completed+current;}
    function finish(){const value=text().trim();stop();if(value.length>16000){onNotice('这段话太长，请分成几段。');return;}
      const words=value.match(/[\p{L}\p{N}]/gu)||[];
      if(words.length>=2&&!/^[嗯啊呃额唔哦噢哎诶]+$/.test(words.join('')))onFinal(value);else onNotice('这段太短，没有发送。');
    }
    function listen({prefix:initial=''}={}){
      if(disposed)return;stop();if(!Recognition){if(onRecognitionFailure({reason:'unavailable',prefix:initial})!==true)onNotice('当前浏览器不支持语音识别，可以直接输入文字。');return;}
      const token=epoch;prefix=typeof initial==='string'?initial.slice(0,16000):'';completed='';current='';listening=true;lastEnd=0;state('listening');
      const alive=()=>!disposed&&epoch===token&&listening;
      function unavailable(message){const partial=text();stop();if(onRecognitionFailure({reason:'unavailable',prefix:partial})!==true)onNotice(message);}
      function begin(){
        if(!alive())return;let r;try{r=new Recognition();recognition=r;r.lang='zh-CN';r.continuous=true;r.interimResults=true;}
        catch{unavailable('当前浏览器无法开启语音识别。');return;}
        r.onresult=event=>{
          if(!alive()||recognition!==r)return;const pieces=[];
          for(let i=0;i<Math.min(event.results.length,512);i++)pieces.push(String(event.results[i]?.[0]?.transcript||''));
          current=pieces.join('');if(text().length>16000){stop();onNotice('录入已到长度上限，请先发送。');return;}
          onText(text());clearTimeout(silence);
          const p=getPreferences();if(p.autoSend===true)silence=setTimeout(()=>{if(alive()&&getPreferences().autoSend===true)finish();},Math.max(1000,Math.min(5000,Number(p.pauseMs)||1500)));
        };
        r.onerror=event=>{if(!alive())return;if(event.error==='no-speech')return;if(event.error==='not-allowed'||event.error==='service-not-allowed'){stop();onNotice('请在浏览器里允许麦克风与语音识别权限。');}else unavailable('手机语音识别暂不可用，可以直接输入文字。');};
        r.onend=()=>{if(!alive()||recognition!==r)return;recognition=null;completed+=current;current='';
          const now=Date.now();if(lastEnd&&now-lastEnd<500){stop();onNotice('手机停止了语音识别，请点光球重新开始。');return;}lastEnd=now;
          restart=setTimeout(begin,250);
        };
        try{r.start();}catch{unavailable('手机暂时无法开始识别，请再次点击。');}
      }
      begin();if(alive())timer=setTimeout(()=>{if(alive())finish();},300000);
    }
    function speak(value,overrides={}){
      if(disposed)return Promise.resolve({completed:false});stop();const prefs={...getPreferences(),...overrides};if(prefs.muted||Number(prefs.volume)===0)return Promise.resolve({completed:true});
      if(!synth||!Utterance){onNotice('当前浏览器不支持朗读，回复仍会显示文字。');return Promise.resolve({completed:false,unavailable:true});}
      let parts;try{parts=prepareSpeech(value);}catch{onNotice('这段回复太长，无法朗读。');return Promise.resolve({completed:false});}
      const token=epoch;let index=0,resolve,started=false;const pending=new Promise(done=>resolve=done);playback=resolve;
      function next(){
        if(disposed||epoch!==token)return;if(index>=parts.length){playback=null;resolve({completed:true});state('idle');return;}
        const sentence=parts[index++],u=new Utterance(sentence),installed=voices();u.lang='zh-CN';u.voice=installed.find(v=>v.voiceURI===prefs.voiceURI)||installed[0]||null;
        u.rate=Math.max(.5,Math.min(2,Number(prefs.rate)||1));u.volume=Math.max(0,Math.min(1,Number.isFinite(prefs.volume)?prefs.volume:1));
        u.onstart=()=>{if(epoch===token){clearTimeout(startTimer);startTimer=null;started=true;state('speaking',{sentence});}};
        u.onboundary=event=>{if(epoch===token){clearTimeout(startTimer);startTimer=null;started=true;state('speaking',{sentence,boundary:Number(event.charIndex)||0});}};
        u.onend=()=>{if(epoch===token){clearTimeout(startTimer);startTimer=null;next();}};u.onerror=()=>{if(epoch===token){stop();onNotice('手机朗读失败，回复已保留为文字。');}};
        if(prefs.fastResponse===true)startTimer=setTimeout(()=>{if(epoch!==token)return;stop({completed:false,firstAudioTimeout:true,started,remainingText:parts.slice(index-1).join('')});},2000);
        try{synth.speak(u);}catch{stop();onNotice('请点试听后再尝试朗读。');}
      }
      next();return pending;
    }
    const refresh=()=>onVoices(voices());synth?.addEventListener?.('voiceschanged',refresh);
    return {listen,finish,speak,voices,cancel:stop,dispose(){if(disposed)return;stop();disposed=true;synth?.removeEventListener?.('voiceschanged',refresh);}};
  }
  return {createPhoneSpeech};
});
