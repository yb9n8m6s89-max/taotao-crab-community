(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.PhoneOnlineAudio=factory();})(globalThis,()=>{
  'use strict';
  const MAX_QUEUE=128*1024,MAX_PCM=9600000,MAX_AUDIO=8*1024*1024,AGGREGATE=6400;
  const MESSAGES={VOICE_SERVICE_UNAVAILABLE:'电脑当前朗读服务不可用，请在电脑检查引擎与服务配置',VOICE_PLAYBACK_LOCKED:'手机声音尚未解锁，请点按开始说话或试听，再重试',VOICE_PLAYBACK_FAILED:'手机音频解码或播放失败，请检查浏览器音频支持后重试',VOICE_MEDIA_UNSUPPORTED:'手机浏览器不支持音频播放，请更换浏览器后重试',VOICE_AUDIO_CANCELLED:'已取消语音任务',VOICE_BUSY:'请先结束当前语音任务',VOICE_ONLINE_FAILED:'在线语音暂不可用，请检查电脑服务和网络',VOICE_AUDIO_LIMIT:'音频积压或时长超过上限，请停止后分段录音',VOICE_REQUEST_INVALID:'音频请求无效',VOICE_MUTED:'当前朗读已静音',VOICE_NO_SPEECH:'没有收到录音，请重新开始说话',VOICE_AUDIO_COMPRESSED:'压缩音频无效，请重新录音',VOICE_AUDIO_TIMEOUT:'音频传输超时，请停止后重新开始',VOICE_AUDIO_REUSED:'这轮音频已经尝试处理，请核对结果后重新录音',VOICE_LOCAL_FALLBACK_FAILED:'电脑本机补转未完成，请重新录音',VOICE_VOICE_UNAVAILABLE:'所选音色暂不可用',VOICE_ACTIVATION_REQUIRED:'所选音色尚未确认激活费用，请在电脑处理'};
  const failure=code=>Object.assign(new Error(MESSAGES[code]||MESSAGES.VOICE_ONLINE_FAILED),{code:Object.hasOwn(MESSAGES,code)?code:'VOICE_ONLINE_FAILED'});
  const notify=(fn,value)=>{try{Promise.resolve(fn?.(value)).catch(()=>{});}catch{}};
  const defer=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});promise.catch(()=>{});return {promise,resolve,reject};};
  const bytes=value=>ArrayBuffer.isView(value)&&Object.prototype.toString.call(value)==='[object Uint8Array]';
  const wipe=value=>{try{value?.wireBytes?.fill(0);}catch{}};
  const safeError=value=>failure(['VOICE_REMOTE_TIMEOUT','VOICE_AUDIO_TIMEOUT'].includes(value?.code)?'VOICE_AUDIO_TIMEOUT':value?.code);
  const uncertainTransport=value=>['VOICE_REMOTE_UNKNOWN','VOICE_REMOTE_TIMEOUT','VOICE_REMOTE_DISCONNECTED','VOICE_AUDIO_TIMEOUT'].includes(value?.code);
  async function compressed(input,decompress,limit,signal){
    const Constructor=decompress?globalThis.DecompressionStream:globalThis.CompressionStream;
    if(typeof Constructor!=='function'||!bytes(input)||!input.length)throw failure('VOICE_AUDIO_COMPRESSED');
    const transform=new Constructor('gzip'),reader=transform.readable.getReader(),writer=transform.writable.getWriter(),halt=defer(),parts=[];
    let total=0,finished=false;
    const stop=()=>{finished=true;reader.cancel().catch(()=>{});writer.abort().catch(()=>{});halt.reject(failure('VOICE_AUDIO_CANCELLED'));};
    signal.addEventListener('abort',stop,{once:true});if(signal.aborted)stop();
    // Tiny compressed writes prevent a single gzip bomb from being submitted to the
    // native decoder in one operation. Reading and the exact output cap run concurrently.
    const writing=(async()=>{const stride=decompress?16:32768;for(let i=0;i<input.length;i+=stride){if(finished)throw failure('VOICE_AUDIO_CANCELLED');await writer.write(input.subarray(i,i+stride));}await writer.close();})();writing.catch(()=>{});
    try{
      for(;;){const pending=reader.read();pending.then(value=>{if(finished)value.value?.fill?.(0);},()=>{});const result=await Promise.race([pending,halt.promise]);if(result.done)break;const part=result.value;
        if(!bytes(part)||total+part.length>limit){part?.fill?.(0);throw failure('VOICE_AUDIO_LIMIT');}total+=part.length;parts.push(Uint8Array.from(part));part.fill(0);
      }
      await Promise.race([writing,halt.promise]);if(signal.aborted)throw failure('VOICE_AUDIO_CANCELLED');
      const output=new Uint8Array(total);let offset=0;for(const part of parts){output.set(part,offset);offset+=part.length;}return output;
    }catch(e){if(signal.aborted)throw failure('VOICE_AUDIO_CANCELLED');throw failure(e?.code==='VOICE_AUDIO_LIMIT'?'VOICE_AUDIO_LIMIT':'VOICE_AUDIO_COMPRESSED');}
    finally{finished=true;signal.removeEventListener('abort',stop);reader.cancel().catch(()=>{});writer.abort().catch(()=>{});for(const part of parts)part.fill(0);}
  }
  function create({client,media,onNotice=()=>{},onPartial=()=>{},onState=()=>{}}={}){
    if(!client||!media||['request','audioChunk','identity','onAudioText','onInvalidated'].some(key=>typeof client[key]!=='function')||['supportsStream','openStream','play','cancelMicrophone','stopPlayback'].some(key=>typeof media[key]!=='function'))throw failure('VOICE_REQUEST_INVALID');
    let active=null,disposed=false,lastFailure=null,cleanup=Promise.resolve();
    const sameIdentity=(a,b)=>!!a&&!!b&&a.voiceId===b.voiceId&&a.agentEpoch===b.agentEpoch;
    const live=job=>active===job&&!job.cancelled&&!disposed;
    function valid(job){try{return live(job)&&job.valid()===true&&sameIdentity(job.identity,client.identity());}catch{return false;}}
    function clear(job){for(const part of job.queue)part.bytes.fill(0);job.queue=[];job.tail?.fill(0);job.tail=null;job.tailUsed=0;job.inflight?.fill(0);job.wire?.fill(0);job.queued=0;for(const part of job.parts)part.fill(0);job.parts=[];wipe(job.packet);job.packet=null;}
    function requestCancel(job){
      if(!job.remoteCancel){job.remoteCancel=job.remoteStarted?Promise.resolve().then(()=>sameIdentity(job.identity,client.identity())?client.request('audio-cancel',{requestId:job.id}):undefined):Promise.resolve();job.remoteCancel.catch(()=>{});}return job.remoteCancel;
    }
    function stop(job,reason=failure('VOICE_AUDIO_CANCELLED'),remote=true){
      if(job.cancelled)return;job.cancelled=true;if(active===job)active=null;lastFailure=reason;clearInterval(job.timer);clearTimeout(job.deadline);job.halt.reject(reason);job.abort.abort();
      try{if(job.kind==='asr')media.cancelMicrophone();else{job.stream?.cancel();media.stopPlayback();}}catch{}clear(job);
      if(remote)cleanup=Promise.allSettled([cleanup,requestCancel(job)]).then(()=>{});
      if(reason.code!=='VOICE_AUDIO_CANCELLED'){notify(onNotice,reason.message);notify(onState,{phase:'error',message:reason.message,code:reason.code});}else notify(onState,{phase:'idle'});
    }
    function check(job){if(!valid(job)){const reason=job.failure||lastFailure||failure('VOICE_AUDIO_CANCELLED');stop(job,reason);throw reason;}}
    function begin(kind,validity){
      if(disposed)throw failure('VOICE_AUDIO_CANCELLED');if(active)throw failure('VOICE_BUSY');if(typeof validity!=='function'||!client.identity())throw failure('VOICE_REQUEST_INVALID');
      lastFailure=null;const job={id:globalThis.crypto.randomUUID(),kind,valid:validity,identity:client.identity(),abort:new AbortController(),halt:defer(),playbackFailure:defer(),queue:[],parts:[],tail:new Uint8Array(AGGREGATE),tailUsed:0,queued:0,total:0,seq:0,readSeq:0,received:0,started:false};active=job;check(job);
      job.timer=setInterval(()=>{if(!valid(job))stop(job);},25);job.timer.unref?.();job.deadline=setTimeout(()=>stop(job,failure('VOICE_AUDIO_LIMIT')),300000);job.deadline.unref?.();return job;
    }
    function release(job){clearInterval(job.timer);clearTimeout(job.deadline);clear(job);if(active===job)active=null;}
    async function wait(job,promise){const value=await Promise.race([Promise.resolve(promise),job.halt.promise,job.playbackFailure.promise]);check(job);return value;}
    async function convert(job,input,decompress,limit){
      const pending=compressed(input,decompress,limit,job.abort.signal);pending.then(value=>{if(!live(job)||job.abort.signal.aborted)value.fill(0);},()=>{});
      try{return await wait(job,pending);}catch(e){pending.then(value=>value.fill(0),()=>{});throw e;}
    }
    async function invoke(job,action,input){
      check(job);if(action==='audio-asr-start'||action==='audio-tts-start')job.remoteStarted=true;
      const pending=Promise.resolve().then(()=>{check(job);return client.request(action,input);});pending.then(value=>{if(!live(job))wipe(value);},()=>{});
      try{const value=await wait(job,pending);if(!value||typeof value!=='object'||value.error)throw safeError(value);if(value.requestId!==undefined&&value.requestId!==job.id)throw failure('VOICE_REQUEST_INVALID');return value;}
      catch(e){pending.then(wipe,()=>{});if(uncertainTransport(e))job.uncertainTransport=true;if(!valid(job))throw job.failure||lastFailure||failure('VOICE_AUDIO_CANCELLED');throw safeError(e);}
    }
    function failRecording(job,error){job.failure=safeError(error);stop(job,job.failure);}
    function pump(job){
      if(job.pump||!live(job)||!job.queue.length)return;
      job.pump=Promise.resolve().then(async()=>{
        while(job.queue.length){check(job);const item=job.queue.shift();job.inflight=item.bytes;
          try{
            if(job.seq>=3000)throw failure('VOICE_AUDIO_LIMIT');const wire=await convert(job,item.bytes,false,65536);job.wire=wire;
            if(job.queued+wire.length>MAX_QUEUE)throw failure('VOICE_AUDIO_LIMIT');
            const ack=await wait(job,client.audioChunk({requestId:job.id,seq:job.seq,rawBytes:item.bytes.length,last:item.last},wire));
            if(ack?.accepted!==true||ack.requestId!==job.id||ack.seq!==job.seq)throw failure('VOICE_REQUEST_INVALID');job.seq++;
            if(ack.fallback&&!job.notedFallback){job.notedFallback=true;notify(onNotice,'在线识别暂不可用，完整录音到达电脑后将用本机 Whisper 补转。');}
          }finally{item.bytes.fill(0);job.inflight=null;job.wire?.fill(0);job.wire=null;job.queued=Math.max(0,job.queued-item.bytes.length);}
        }
      }).catch(e=>{if(live(job))failRecording(job,e);}).finally(()=>{job.pump=null;if(live(job)&&job.queue.length)pump(job);});job.pump.catch(()=>{});
    }
    function onChunk(job,input){
      if(!valid(job)){stop(job);return;}if(job.finishing)return;
      if(!bytes(input)||!input.length||input.length%2||input.length>65536||job.queued+input.length+(job.wire?.length||0)>MAX_QUEUE||job.total+input.length>MAX_PCM){failRecording(job,failure('VOICE_AUDIO_LIMIT'));return;}
      job.total+=input.length;job.queued+=input.length;let offset=0;
      while(offset<input.length){const length=Math.min(AGGREGATE-job.tailUsed,input.length-offset);job.tail.set(input.subarray(offset,offset+length),job.tailUsed);job.tailUsed+=length;offset+=length;if(job.tailUsed===AGGREGATE){job.queue.push({bytes:job.tail,last:false});job.tail=new Uint8Array(AGGREGATE);job.tailUsed=0;}}
      pump(job);
    }
    async function startRecognition({serviceId,valid:validity=()=>true,onPartial:partial=onPartial}={}){
      const job=begin('asr',validity);job.onPartial=partial;
      try{const result=await invoke(job,'audio-asr-start',{requestId:job.id,serviceId});check(job);if(result.fallback)notify(onNotice,'在线识别暂不可用，完整录音到达电脑后将用本机 Whisper 补转。');notify(onState,{phase:'listening'});return {requestId:job.id,onChunk:value=>onChunk(job,value)};}
      catch(e){if(live(job))stop(job,safeError(e));throw job.failure||lastFailure||safeError(e);}
    }
    async function finishRecognition(recording={}){
      const job=active;if(!job||job.kind!=='asr'||job.finishing)throw lastFailure||failure('VOICE_REQUEST_INVALID');job.finishing=true;clearTimeout(job.deadline);job.deadline=setTimeout(()=>stop(job,failure('VOICE_AUDIO_TIMEOUT')),120000);job.deadline.unref?.();notify(onState,{phase:'transcribing'});
      try{
        if(!job.total)throw failure('VOICE_NO_SPEECH');
        if(job.tailUsed){const tail=job.tail.slice(0,job.tailUsed);job.tail.fill(0);job.tailUsed=0;job.queue.push({bytes:tail,last:true});pump(job);}
        while(job.pump)await wait(job,job.pump);check(job);
        const result=await invoke(job,'audio-asr-finish',{requestId:job.id,lastSeq:job.seq-1});
        if(typeof result.text!=='string'||result.text.length>16000)throw failure('VOICE_REQUEST_INVALID');
        const rms=Number.isFinite(recording.rms)&&recording.rms>=0&&recording.rms<=1?recording.rms:0,durationMs=Number.isFinite(recording.durationMs)&&recording.durationMs>=0&&recording.durationMs<=300000?recording.durationMs:job.total/32;
        notify(onState,{phase:'idle'});if(result.fallback)notify(onNotice,'已用电脑本机 Whisper 转写完整录音。');return {text:result.text,rms,durationMs,...(result.fallback?{fallback:true}:{})};
      }catch(e){if(live(job))stop(job,safeError(e));throw job.failure||lastFailure||safeError(e);}
      finally{release(job);}
    }
    function started(job,callback){return()=>{if(valid(job)){job.started=true;notify(onState,{phase:'speaking'});notify(callback);}else stop(job);};}
    async function speakSentence({text,serviceId,voice,engine,fastResponse=false,rate=1,volume=1,valid:validity=()=>true,onStart}={}){
      const job=begin('tts',validity);let mime;
      try{
        if(typeof text!=='string'||!text.trim()||text.length>600||!Number.isFinite(rate)||rate<.5||rate>2||!Number.isFinite(volume)||volume<0||volume>1)throw failure('VOICE_REQUEST_INVALID');if(volume===0)throw failure('VOICE_MUTED');
        if(engine!==undefined&&!['mac','desktop'].includes(engine)||typeof fastResponse!=='boolean'||engine!==undefined&&(serviceId!==undefined||voice!==undefined))throw failure('VOICE_REQUEST_INVALID');
        await invoke(job,'audio-tts-start',{requestId:job.id,text,rate,volume,...(engine?{engine}:{serviceId,...(voice===undefined?{}:{voice})}),...(fastResponse?{fastResponse:true}:{})});
        for(;;){const seq=job.readSeq++,packet=await invoke(job,'audio-tts-read',{requestId:job.id,seq});job.packet=packet;
          try{
            if(packet.seq!==seq)throw failure('VOICE_REQUEST_INVALID');
            if(packet.done===false){
              if(!bytes(packet.wireBytes)||!packet.wireBytes.length||packet.wireBytes.length>65536||!Number.isSafeInteger(packet.rawBytes)||packet.rawBytes<=0||!['audio/mpeg','audio/wav'].includes(packet.mime)||mime&&mime!==packet.mime)throw failure('VOICE_AUDIO_COMPRESSED');
              mime=packet.mime;if(job.received+packet.rawBytes>MAX_AUDIO)throw failure('VOICE_AUDIO_LIMIT');
              let raw;
              if(mime==='audio/mpeg'){if(packet.compression!=='none'||packet.rawBytes!==packet.wireBytes.length)throw failure('VOICE_AUDIO_COMPRESSED');raw=packet.wireBytes;}
              else{if(packet.compression!=='gzip'||packet.rawBytes>32768)throw failure('VOICE_AUDIO_COMPRESSED');raw=await convert(job,packet.wireBytes,true,packet.rawBytes);if(raw.length!==packet.rawBytes){raw.fill(0);throw failure('VOICE_AUDIO_COMPRESSED');}}
              try{
                job.received+=raw.length;
                if(mime==='audio/mpeg'&&media.supportsStream()){
                  if(!job.stream){job.stream=media.openStream({volume,signal:job.abort.signal,onStart:started(job,onStart)});job.stream.done.catch(e=>job.playbackFailure.reject(e));await wait(job,job.stream.ready);}
                  await wait(job,job.stream.append(raw));
                }else job.parts.push(Uint8Array.from(raw));
              }finally{raw.fill(0);}continue;
            }
            if(packet.done!==true||packet.error||packet.code)throw safeError(packet);if(!job.received)throw failure('VOICE_ONLINE_FAILED');
            if(job.stream){await wait(job,job.stream.end());await wait(job,job.stream.done);}
            else{
              const audio=new Uint8Array(job.received);let offset=0;for(const part of job.parts){audio.set(part,offset);offset+=part.length;part.fill(0);}job.parts=[];
              try{await wait(job,media.play({bytes:audio,mime,volume,signal:job.abort.signal,onStart:started(job,onStart)}));}finally{audio.fill(0);}
            }
            check(job);notify(onState,{phase:'idle'});return {...(packet.fallback?{fallback:true}:{}),...(['mac','edge','qwen','doubao','openai-compatible','minimax'].includes(packet.engine)?{engine:packet.engine}:{})};
          }finally{wipe(packet);job.packet=null;}
        }
      }catch(e){
        if(!valid(job))throw lastFailure||failure('VOICE_AUDIO_CANCELLED');job.abort.abort();try{job.stream?.cancel();media.stopPlayback();}catch{}await requestCancel(job).catch(error=>{if(uncertainTransport(error))job.uncertainTransport=true;});check(job);
        const reason=safeError(e);if(engine==='desktop'||['VOICE_PLAYBACK_LOCKED','VOICE_PLAYBACK_FAILED','VOICE_MEDIA_UNSUPPORTED'].includes(reason.code))throw reason;if(['VOICE_AUDIO_LIMIT','VOICE_AUDIO_COMPRESSED','VOICE_REQUEST_INVALID','VOICE_MUTED','VOICE_ACTIVATION_REQUIRED','VOICE_AUDIO_REUSED'].includes(reason.code))throw reason;
        notify(onNotice,job.started?'本句朗读已中断，不会重播；后续句子可用备用声音。':job.uncertainTransport?'这句声音的结果未确认，先保留文字；后续句子可用备用声音。':'在线朗读尚未开始，可改用备用声音朗读本句。');return {forceLocal:true,interrupted:job.started,retryCurrent:!job.started&&!job.uncertainTransport};
      }finally{release(job);}
    }
    const offText=client.onAudioText(event=>{const job=active;if(!job||job.kind!=='asr'||!valid(job)||event?.requestId!==job.id||typeof event.text!=='string'||event.text.length>16000)return;notify(job.onPartial,{requestId:job.id,text:event.text,final:event.final===true});});
    const offInvalid=client.onInvalidated(()=>{if(active)stop(active,failure('VOICE_AUDIO_CANCELLED'),false);});
    async function cancel(){if(active)stop(active);await cleanup;return {closed:true};}
    async function dispose(){if(disposed)return;disposed=true;offText();offInvalid();await cancel();}
    return {startRecognition,finishRecognition,speakSentence,cancel,dispose};
  }
  return {create};
});
