(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory();
  else root.VoiceOnlineClient=factory();
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const MAX_CHUNK=65536,MAX_QUEUE=131072,MAX_AUDIO=8*1024*1024;
  const messages={VOICE_AUDIO_CANCELLED:'已取消语音任务',VOICE_BUSY:'请先结束当前语音任务',
    VOICE_ONLINE_FAILED:'在线语音暂不可用，请检查配置或网络',VOICE_LOCAL_FALLBACK_FAILED:'本机未能完成转写，请检查本机模型后重试',
    VOICE_AUDIO_LIMIT:'音频超过大小上限，请分段使用',VOICE_REQUEST_INVALID:'在线语音请求无效',VOICE_MUTED:'当前朗读已静音',
    VOICE_PARTIAL_PLAYBACK:'本句朗读已中断，为避免重复没有重新播放；后续句子将使用 Mac 声音',
    VOICE_VOICE_UNAVAILABLE:'所选音色未就绪，请选择可用的声音',VOICE_ACTIVATION_REQUIRED:'此音色首次正式使用可能收取激活费用，请先明确确认'};
  const fallbackNotice='在线识别暂不可用，说完后将用本机 Whisper 转写。';
  const failure=code=>Object.assign(new Error(messages[code]||messages.VOICE_ONLINE_FAILED),{code:messages[code]?code:'VOICE_ONLINE_FAILED'});
  const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});promise.catch(()=>{});return {promise,resolve,reject};};
  const notify=(fn,value)=>{try{Promise.resolve(fn?.(value)).catch(()=>{});}catch{}};
  function wipe(packet){try{packet?.bytes?.fill(0);packet?.audio?.bytes?.fill(0);}catch{}}
  function usage(value){const result={};for(const key of ['audioMs','textWords','duration','characters','text_words','input_tokens','output_tokens','total_tokens'])if(Number.isFinite(value?.[key])&&value[key]>=0)result[key]=value[key];return Object.keys(result).length?{usage:result}:{};}
  const audioLimit=error=>error?.code==='VOICE_AUDIO_LIMIT'||error?.code==='VOICE_STREAM_LIMIT';
  function create({api,media,onNotice=()=>{}}={}){
    let active=null,disposed=false,unsubscribe,cleanup=Promise.resolve();
    const live=job=>active===job&&!job.cancelled&&!disposed;
    function valid(job){try{return live(job)&&job.valid()===true;}catch{return false;}}
    function clearPCM(job){for(const bytes of job.queue)bytes.fill(0);job.queue=[];job.inflight?.fill(0);job.queuedBytes=0;}
    function checked(value,job){
      if(!value||typeof value!=='object'||value.error)throw failure(value?.code);
      if(value.requestId!==undefined&&value.requestId!==job.id)throw failure('VOICE_REQUEST_INVALID');return value;
    }
    function requestCancel(job){
      if(!job.remoteCancel){
        job.remoteCancel=job.remoteStarted?Promise.resolve().then(()=>api.voiceOnlineCancel({requestId:job.id})).then(value=>checked(value,job)):Promise.resolve({closed:true});
        job.remoteCancel.catch(()=>{});
      }
      if(job.local&&!job.localCancel){
        job.localCancel=Promise.resolve().then(()=>api.voiceAudioCancel({requestId:job.id})).then(value=>checked(value,job));job.localCancel.catch(()=>{});
      }
      return job.localCancel?Promise.all([job.remoteCancel,job.localCancel]):job.remoteCancel;
    }
    function invalidate(job){
      if(job.cancelled)return;job.cancelled=true;if(active===job)active=null;
      clearInterval(job.timer);job.halt.reject(failure('VOICE_AUDIO_CANCELLED'));job.uplink.reject(failure('VOICE_AUDIO_CANCELLED'));
      job.abort.abort();try{job.stream?.cancel();}catch{}clearPCM(job);wipe(job.packet);
      for(const bytes of job.parts)bytes.fill(0);job.parts=[];
      cleanup=Promise.allSettled([cleanup,requestCancel(job)]).then(()=>{});
    }
    function check(job){if(!valid(job)){invalidate(job);throw failure('VOICE_AUDIO_CANCELLED');}}
    function begin(kind,validity){
      if(disposed)throw failure('VOICE_AUDIO_CANCELLED');if(active)throw failure('VOICE_BUSY');
      if(typeof validity!=='function')throw failure('VOICE_REQUEST_INVALID');
      const job={id:globalThis.crypto.randomUUID(),kind,valid:validity,halt:deferred(),uplink:deferred(),playbackFailure:deferred(),abort:new AbortController(),queue:[],parts:[],queuedBytes:0,seq:0,readSeq:0,received:0,started:false};
      active=job;try{check(job);}catch(e){throw e;}
      // A playing stream may have no further IPC/append boundary at which to notice a stale panel.
      job.timer=setInterval(()=>{if(!valid(job))invalidate(job);},25);job.timer.unref?.();return job;
    }
    function release(job){clearInterval(job.timer);clearPCM(job);for(const bytes of job.parts)bytes.fill(0);job.parts=[];if(active===job)active=null;}
    async function wait(job,promise,extra){const value=await Promise.race([Promise.resolve(promise),job.halt.promise,job.playbackFailure.promise,...(extra?[extra]:[])]);check(job);return value;}
    async function invoke(job,name,payload,extra){
      check(job);let pending,value;
      if(name==='voiceOnlineAsrStart'||name==='voiceOnlineTtsStart')job.remoteStarted=true;
      try{pending=Promise.resolve(api[name](payload));}catch(e){pending=Promise.reject(e);}
      pending.then(value=>{if(!live(job))wipe(value);},()=>{});
      try{value=await wait(job,pending,extra);return checked(value,job);}catch(e){
        // A playback failure can win the race while this job still waits for remote cleanup.
        // Its discarded IPC response must be cleared even before release makes live(job) false.
        pending.then(wipe,()=>{});wipe(value);
        if(!valid(job)){invalidate(job);throw failure('VOICE_AUDIO_CANCELLED');}throw failure(audioLimit(e)?'VOICE_AUDIO_LIMIT':e?.code);
      }
    }
    function noteFallback(job){if(!job.notedFallback){job.notedFallback=true;notify(onNotice,fallbackNotice);}}
    function fallback(job){
      if(job.localFallback||!live(job))return;job.localFallback=true;clearPCM(job);job.uplink.reject(failure('VOICE_ONLINE_FAILED'));noteFallback(job);requestCancel(job).catch(()=>{});
    }
    function pump(job){
      if(job.pump||job.localFallback||!live(job))return;
      job.pump=Promise.resolve().then(async()=>{
        while(job.queue.length&&!job.localFallback){
          check(job);const bytes=job.queue.shift();job.inflight=bytes;const seq=job.seq++;
          try{
            const ack=await invoke(job,'voiceOnlineAsrChunk',{requestId:job.id,seq,bytes},job.uplink.promise);
            if(ack.accepted!==true||(ack.seq!==undefined&&ack.seq!==seq))throw failure('VOICE_REQUEST_INVALID');
            if(ack.fallback)noteFallback(job);
          }finally{bytes.fill(0);job.inflight=null;job.queuedBytes=Math.max(0,job.queuedBytes-bytes.length);}
        }
      }).catch(()=>{if(valid(job))fallback(job);else invalidate(job);}).finally(()=>{job.pump=null;if(job.queue.length&&!job.localFallback&&valid(job))pump(job);});
      job.pump.catch(()=>{});
    }
    function onChunk(job,bytes){
      // Microphone callbacks are synchronous: no rejected Promise escapes into WebAudio.
      if(!valid(job)){invalidate(job);return;}if(job.finishing||job.localFallback)return;
      if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length%2||bytes.length>MAX_CHUNK||job.queuedBytes+bytes.length>MAX_QUEUE){fallback(job);return;}
      job.queue.push(Uint8Array.from(bytes));job.queuedBytes+=bytes.length;pump(job);
    }
    async function startRecognition({serviceId,valid:validity=()=>true,onPartial}={}){
      const job=begin('asr',validity);job.onPartial=onPartial;
      try{const result=await invoke(job,'voiceOnlineAsrStart',{requestId:job.id,...(serviceId===undefined?{}:{serviceId})});if(result.fallback)noteFallback(job);}
      catch(e){if(!valid(job))throw failure('VOICE_AUDIO_CANCELLED');fallback(job);}
      check(job);return {requestId:job.id,onChunk:bytes=>onChunk(job,bytes)};
    }
    async function finishRecognition(recording){
      const job=active;if(!job||job.kind!=='asr'||job.finishing)throw failure('VOICE_REQUEST_INVALID');job.finishing=true;
      try{
        while(job.pump&&!job.localFallback)await wait(job,job.pump);
        check(job);
        if(!job.localFallback){
          try{
            const result=await invoke(job,'voiceOnlineAsrFinish',{requestId:job.id,lastSeq:job.seq-1});
            if(typeof result.text!=='string'||result.text.length>32768)throw failure('VOICE_ONLINE_FAILED');
            return {text:result.text,...(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(result.recognitionId||'')?{recognitionId:result.recognitionId}:{}),...(result.fallback?{fallback:true,notice:'已用本机 Whisper 转写完整录音。'}:{}),...usage(result.usage)};
          }catch(e){if(!valid(job))throw failure('VOICE_AUDIO_CANCELLED');if(e?.code==='VOICE_LOCAL_FALLBACK_FAILED')throw e;fallback(job);}
        }
        await wait(job,requestCancel(job));check(job);
        if(!(recording?.audio instanceof Uint8Array)||!recording.audio.length||recording.audio.length>10*1024*1024)throw failure('VOICE_LOCAL_FALLBACK_FAILED');
        job.local=true;
        const result=await invoke(job,'voiceAudioTranscribe',{audio:recording.audio,requestId:job.id});
        if(typeof result.text!=='string'||result.text.length>32768)throw failure('VOICE_LOCAL_FALLBACK_FAILED');
        return {text:result.text,...(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(result.recognitionId||'')?{recognitionId:result.recognitionId}:{}),fallback:true,notice:'已用本机 Whisper 转写完整录音。'};
      }catch(e){if(!valid(job))throw failure('VOICE_AUDIO_CANCELLED');throw failure(job.local?'VOICE_LOCAL_FALLBACK_FAILED':e?.code);}
      finally{release(job);}
    }
    function started(job,callback){return()=>{if(valid(job)){job.started=true;notify(callback);}else invalidate(job);};}
    async function play(job,audio,volume,onStart){
      job.playbackAttempted=true;
      await wait(job,media.play({bytes:audio.bytes,mime:audio.mime,volume,signal:job.abort.signal,onStart:started(job,onStart)}));
    }
    async function speakSentence({text,serviceId,voice,volume=1,fastResponse=false,onStart,valid:validity=()=>true}={}){
      const job=begin('tts',validity);let result;
      try{
        if(typeof text!=='string'||!text.trim()||text.length>16000||!Number.isFinite(volume)||volume<0||volume>1)throw failure('VOICE_REQUEST_INVALID');
        if(typeof fastResponse!=='boolean')throw failure('VOICE_REQUEST_INVALID');if(volume===0)throw failure('VOICE_MUTED');
        const stream=media.supportsStream();if(!stream)notify(onNotice,'当前环境将缓冲完整短句后播放。');
        await invoke(job,'voiceOnlineTtsStart',{requestId:job.id,text,...(fastResponse?{fastResponse:true}:{}),...(serviceId===undefined?{}:{serviceId}),...(voice===undefined?{}:{voice})});
        for(;;){
          const seq=job.readSeq++,packet=await invoke(job,'voiceOnlineTtsRead',{requestId:job.id,seq});job.packet=packet;
          try{
            if(packet.seq!==undefined&&packet.seq!==seq)throw failure('VOICE_REQUEST_INVALID');
            if(packet.done===false){
              if(!(packet.bytes instanceof Uint8Array)||!packet.bytes.length||packet.bytes.length>MAX_CHUNK||packet.mime!=='audio/mpeg')throw failure('VOICE_REQUEST_INVALID');
              if(job.received+packet.bytes.length>MAX_AUDIO)throw failure('VOICE_AUDIO_LIMIT');job.received+=packet.bytes.length;
              if(stream){
                if(!job.stream){
                  job.playbackAttempted=true;job.stream=media.openStream({volume,signal:job.abort.signal,onStart:started(job,onStart)});
                  // Playback can fail while IPC or append is still pending. Only rejection interrupts the producer;
                  // normal completion must not let an unfinished network request appear successful.
                  job.stream.done.then(()=>{},error=>job.playbackFailure.reject(error));await wait(job,job.stream.ready);
                }
                await wait(job,job.stream.append(packet.bytes));
              }else job.parts.push(Uint8Array.from(packet.bytes));
              continue;
            }
            if(packet.done!==true)throw failure('VOICE_REQUEST_INVALID');
            if(packet.code){if(packet.code==='VOICE_PARTIAL_PLAYBACK')throw failure(packet.code);throw failure(packet.code);}
            if(packet.audio){
              if(job.received)throw failure('VOICE_PARTIAL_PLAYBACK');
              if(packet.fallback!==true||!(packet.audio.bytes instanceof Uint8Array)||!packet.audio.bytes.length||packet.audio.bytes.length>MAX_AUDIO||!['audio/wav','audio/mpeg'].includes(packet.audio.mime))throw failure('VOICE_REQUEST_INVALID');
              notify(onNotice,'在线朗读暂不可用，已改用 Mac 声音。');await play(job,packet.audio,volume,onStart);result={fallback:true,...usage(packet.usage)};
            }else{
              if(!job.received)throw failure('VOICE_ONLINE_FAILED');
              if(job.stream){await wait(job,job.stream.end());await wait(job,job.stream.done);}
              else{
                const bytes=new Uint8Array(job.received);let at=0;for(const part of job.parts){bytes.set(part,at);at+=part.length;part.fill(0);}job.parts=[];
                try{await play(job,{bytes,mime:'audio/mpeg'},volume,onStart);}finally{bytes.fill(0);}
              }
              result=usage(packet.usage);
            }
            check(job);return result;
          }finally{wipe(packet);job.packet=null;}
        }
      }catch(e){
        if(!valid(job))throw failure('VOICE_AUDIO_CANCELLED');
        try{job.stream?.cancel();}catch{}job.abort.abort();await requestCancel(job).catch(()=>{});check(job);
        if(audioLimit(e))throw failure('VOICE_AUDIO_LIMIT');
        if(job.received||job.playbackAttempted||e?.code==='VOICE_PARTIAL_PLAYBACK'){
          if(job.started){notify(onNotice,messages.VOICE_PARTIAL_PLAYBACK);return {forceLocal:true,interrupted:true};}
          notify(onNotice,'在线朗读尚未开始，将用 Mac 声音朗读本句。');return {forceLocal:true,interrupted:false,retryCurrent:true};
        }
        throw failure(e?.code);
      }finally{release(job);}
    }
    function receive(event){
      const job=active;if(!job||job.kind!=='asr'||!valid(job)||job.localFallback||event?.requestId!==job.id)return;
      if(typeof event.text==='string'&&event.text.length<=32768)notify(job.onPartial,{requestId:job.id,text:event.text,final:event.final===true});
    }
    unsubscribe=api.onVoiceOnlineEvent(receive);
    async function cancel(){const job=active;if(job)invalidate(job);await cleanup;return {closed:true};}
    async function dispose(){if(!disposed){disposed=true;try{unsubscribe?.();}catch{}unsubscribe=null;}await cancel();}
    return {startRecognition,finishRecognition,speakSentence,cancel,dispose};
  }
  return {create};
});
