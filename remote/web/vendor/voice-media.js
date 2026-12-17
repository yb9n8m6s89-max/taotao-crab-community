(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory();
  else root.VoiceMedia=factory();
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const RATE=16000,MAX_MS=300000,MAX_BYTES=10*1024*1024;
  const messages={VOICE_MEDIA_CANCELLED:'已取消音频操作',VOICE_MEDIA_DISPOSED:'语音音频已关闭',VOICE_MEDIA_INVALID:'音频数据或设置无效',
    VOICE_MEDIA_BUSY:'已有录音或播放正在进行，无法开启外部声音监测',VOICE_ECHO_UNAVAILABLE:'当前设备未确认回声消除，不能开启声音打断',
    VOICE_MEDIA_UNSUPPORTED:'当前环境不支持语音录音或播放',VOICE_AUDIO_LIMIT:'音频超过五分钟或大小上限，请分段录音',
    VOICE_MIC_PERMISSION:'未获得麦克风权限，请在系统设置中允许访问',VOICE_MIC_UNAVAILABLE:'未找到可用麦克风，请检查设备',
    VOICE_MIC_FAILED:'麦克风暂时无法使用，请检查设备后重试',VOICE_PLAYBACK_FAILED:'手机音频解码或播放失败，请检查浏览器音频支持后重试',VOICE_PLAYBACK_LOCKED:'手机声音尚未解锁，请点按开始说话或试听，再重试'};
  const error=code=>Object.assign(new Error(messages[code]),{code});
  const clamp=value=>Math.max(-1,Math.min(1,Number.isFinite(value)?value:0));
  function limits(maxDurationMs=MAX_MS,maxBytes=MAX_BYTES){
    if(!Number.isFinite(maxDurationMs)||maxDurationMs<=0||maxDurationMs>MAX_MS||!Number.isSafeInteger(maxBytes)||maxBytes<46||maxBytes>MAX_BYTES)throw error('VOICE_MEDIA_INVALID');
    return {maxDurationMs,maxBytes};
  }
  function wav(bytes){
    const result=new Uint8Array(44+bytes.length),view=new DataView(result.buffer);
    const tag=(offset,text)=>{for(let i=0;i<text.length;i++)result[offset+i]=text.charCodeAt(i);};
    tag(0,'RIFF');view.setUint32(4,36+bytes.length,true);tag(8,'WAVE');tag(12,'fmt ');view.setUint32(16,16,true);
    view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,RATE,true);view.setUint32(28,RATE*2,true);
    view.setUint16(32,2,true);view.setUint16(34,16,true);tag(36,'data');view.setUint32(40,bytes.length,true);result.set(bytes,44);return result;
  }
  function encodeWav(samples,sampleRate=RATE){
    if(!(samples instanceof Int16Array)||sampleRate!==RATE)throw error('VOICE_MEDIA_INVALID');
    if(samples.length>RATE*MAX_MS/1000||samples.byteLength+44>MAX_BYTES)throw error('VOICE_AUDIO_LIMIT');
    const bytes=new Uint8Array(samples.byteLength),view=new DataView(bytes.buffer);
    for(let i=0;i<samples.length;i++)view.setInt16(i*2,samples[i],true);
    try{return wav(bytes);}finally{bytes.fill(0);}
  }
  function createPCMRecorder({sampleRate,record=true,maxDurationMs=MAX_MS,maxBytes=MAX_BYTES}={}){
    limits(maxDurationMs,maxBytes);
    if(!Number.isSafeInteger(sampleRate)||sampleRate<8000||sampleRate>192000||typeof record!=='boolean')throw error('VOICE_MEDIA_INVALID');
    const capacity=Math.min(Math.floor(RATE*maxDurationMs/1000),Math.floor((maxBytes-44)/2));
    // Fixed storage also bounds metadata when a caller supplies millions of tiny blocks.
    let data=record?new Uint8Array(capacity*2):null,count=0,written=0,squares=0,sum=0,remaining=sampleRate,closed=false;
    function cancel(){data?.fill(0);data=null;squares=0;sum=0;closed=true;}
    function push(input){
      if(closed)throw error('VOICE_MEDIA_CANCELLED');
      if(!(input instanceof Float32Array))throw error('VOICE_MEDIA_INVALID');
      const outputs=Math.floor((count+input.length)*RATE/sampleRate)-written;
      if((count+input.length)*1000>sampleRate*maxDurationMs||(record&&written+outputs>capacity)){cancel();throw error('VOICE_AUDIO_LIMIT');}
      if(!record){for(const raw of input)squares+=clamp(raw)**2;count+=input.length;return new Uint8Array(0);}
      const output=data.subarray(written*2,(written+outputs)*2),view=new DataView(output.buffer,output.byteOffset,output.byteLength);
      let position=0;
      // Fractional box integration uses integer rate ticks, so block boundaries never reset phase.
      for(const raw of input){const value=clamp(raw);squares+=value*value;let ticks=RATE;
        while(ticks){const take=Math.min(ticks,remaining);sum+=value*take;remaining-=take;ticks-=take;
          if(!remaining){const sample=clamp(sum/sampleRate);view.setInt16(position++*2,Math.round(sample*(sample<0?32768:32767)),true);sum=0;remaining=sampleRate;written++;}
        }
      }
      count+=input.length;return output;
    }
    function finish(){
      if(closed)throw error('VOICE_MEDIA_CANCELLED');
      try{return {...(record?{audio:wav(data.subarray(0,written*2))}:{}),rms:count?Math.sqrt(squares/count):0,durationMs:count*1000/sampleRate};}
      finally{cancel();}
    }
    return {push,finish,cancel};
  }
  // Monitor tap: same fractional box integration as the recorder, but nothing is retained —
  // each block is converted to 16k PCM16 bytes and handed to the caller immediately.
  function createPCMTap({sampleRate}={}){
    if(!Number.isSafeInteger(sampleRate)||sampleRate<8000||sampleRate>192000)throw error('VOICE_MEDIA_INVALID');
    const out=new Uint8Array(RATE*2),view=new DataView(out.buffer);
    let count=0,sum=0,remaining=sampleRate,closed=false;
    function cancel(){closed=true;sum=0;out.fill(0);}
    function push(input){
      if(closed)throw error('VOICE_MEDIA_CANCELLED');
      if(!(input instanceof Float32Array)||input.length>sampleRate)throw error('VOICE_MEDIA_INVALID');
      let position=0;
      for(const raw of input){const value=clamp(raw);let ticks=RATE;
        while(ticks){const take=Math.min(ticks,remaining);sum+=value*take;remaining-=take;ticks-=take;
          if(!remaining){const sample=clamp(sum/sampleRate);view.setInt16(position++*2,Math.round(sample*(sample<0?32768:32767)),true);sum=0;remaining=sampleRate;}
        }
      }
      count+=input.length;return out.subarray(0,position*2);
    }
    return {push,cancel,get count(){return count;}};
  }
  // Bounded rolling reserve of raw monitor input (~1.5s): the speech start before an interrupt
  // is kept only until it is merged into a promoted capture, then wiped.
  function createPCMReserve({sampleRate,maxMs=1500}={}){
    if(!Number.isSafeInteger(sampleRate)||sampleRate<8000||sampleRate>192000||!Number.isSafeInteger(maxMs)||maxMs<1||maxMs>2000)throw error('VOICE_MEDIA_INVALID');
    const capacity=Math.floor(sampleRate*maxMs/1000);
    let buffer=new Float32Array(capacity),length=0,closed=false;
    function cancel(){closed=true;buffer.fill(0);buffer=new Float32Array(0);length=0;}
    function write(samples){
      if(closed||!(samples instanceof Float32Array))return;
      const n=samples.length;
      if(n>=capacity){buffer.set(samples.subarray(n-capacity));length=capacity;return;}
      if(length+n<=capacity){buffer.set(samples,length);length+=n;}
      else{const shift=length+n-capacity;buffer.copyWithin(0,shift,length);buffer.set(samples,length-shift);length=capacity;}
    }
    function drain(){const out=length?buffer.slice(0,length):new Float32Array(0);buffer.fill(0);length=0;return out;}
    return {write,drain,cancel,get length(){return length;}};
  }
  // Promoted capture: converts raw monitor input to 16k PCM16 and accumulates it within the
  // ordinary recording limits. flushTo() hands over everything accumulated so far (speech
  // prefix plus the gap until the recognition connection is ready); live blocks follow.
  function createPCMCapture({sampleRate,maxDurationMs=MAX_MS,maxBytes=MAX_BYTES}={}){
    limits(maxDurationMs,maxBytes);
    if(!Number.isSafeInteger(sampleRate)||sampleRate<8000||sampleRate>192000)throw error('VOICE_MEDIA_INVALID');
    const capacity=Math.min(Math.floor(RATE*maxDurationMs/1000),Math.floor((maxBytes-44)/2));
    const data=new Uint8Array(capacity*2),view=new DataView(data.buffer);
    let written=0,count=0,squares=0,sum=0,remaining=sampleRate,closed=false,flushed=false;
    function cancel(){closed=true;data.fill(0);squares=0;sum=0;}
    function push(input){
      if(closed)throw error('VOICE_MEDIA_CANCELLED');
      if(!(input instanceof Float32Array))throw error('VOICE_MEDIA_INVALID');
      const previous=written,outputs=Math.floor((count+input.length)*RATE/sampleRate)-written;
      if((count+input.length)*1000>sampleRate*maxDurationMs||written+outputs>capacity){cancel();throw error('VOICE_AUDIO_LIMIT');}
      let position=previous*2;
      // Fractional box integration uses integer rate ticks, so block boundaries never reset phase.
      // DataView offsets are bytes: write at `position` and advance by 2 per sample.
      for(const raw of input){const value=clamp(raw);squares+=value*value;let ticks=RATE;
        while(ticks){const take=Math.min(ticks,remaining);sum+=value*take;remaining-=take;ticks-=take;
          if(!remaining){const sample=clamp(sum/sampleRate);view.setInt16(position,Math.round(sample*(sample<0?32768:32767)),true);position+=2;sum=0;remaining=sampleRate;}
        }
      }
      count+=input.length;written=position>>1;
      return data.subarray(previous*2,written*2);
    }
    function flushTo(callback){
      if(flushed||!written)return;flushed=true;
      const bytes=written*2,step=65536;
      for(let offset=0;offset<bytes;offset+=step)callback(data.slice(offset,Math.min(bytes,offset+step)));
    }
    function finish(){
      if(closed)throw error('VOICE_MEDIA_CANCELLED');
      try{const bytes=written*2;return {audio:wav(data.subarray(0,bytes)),rms:count?Math.sqrt(squares/count):0,durationMs:count*1000/sampleRate};}
      finally{cancel();}
    }
    return {push,flushTo,finish,cancel};
  }
  function create(options={}){
    const get=(key,fallback)=>options[key]===undefined?fallback:options[key],root=globalThis;
    const nav=get('navigator',root.navigator),Context=get('AudioContext',root.AudioContext||root.webkitAudioContext),Audio=get('Audio',root.Audio),Blob=get('Blob',root.Blob),URL=get('URL',root.URL),StreamSource=get('StreamSource',root.VoiceStreamSource);
    const timers=options.timers||root,now=options.now||(()=>root.performance?.now()??Date.now());
    const schedule=fn=>timers.setTimeout(fn,16),unschedule=id=>timers.clearTimeout(id);
    const raf=get('requestAnimationFrame',root.requestAnimationFrame?.bind(root)||schedule),caf=get('cancelAnimationFrame',root.cancelAnimationFrame?.bind(root)||unschedule);
    const {maxDurationMs,maxBytes}=limits(options.maxDurationMs,options.maxBytes);
    // Speech-band loudness comes from VoiceBarge.features (time-domain PCM); injectable so
    // tests share the exact production metric. Absent renderer module → speech stays 0.
    const bargeFeatures=options.features!==undefined?options.features:root.VoiceBarge?.features;
    let microphone=null,playback=null,disposed=false,volume=1,phoneContext=null;
    const notify=(fn,value)=>{try{fn?.(value);}catch{}};
    function report(e,source){e.source=source;if(e.code!=='VOICE_MEDIA_CANCELLED')notify(options.onError,e);}
    function listen(job,target,type,fn){target.addEventListener(type,fn);job.listeners.push(()=>target.removeEventListener(type,fn));}
    function node(job,value){job.nodes.push(value);return value;}
    function stopTracks(stream){for(const track of stream?.getTracks()||[])try{track.stop();}catch{}}
    function cleanup(job){
      if(job.cleaned)return;job.cleaned=true;
      if(job.frame!=null)caf(job.frame);if(job.timer!=null)timers.clearTimeout(job.timer);
      for(const remove of job.listeners.splice(0))try{remove();}catch{}
      if(job.processor)job.processor.onaudioprocess=null;
      for(const value of job.nodes)try{value.disconnect();}catch{}
      if(job.bufferSource){job.bufferSource.onended=null;try{job.bufferSource.stop();}catch{}job.bufferSource.buffer=null;}
      if(job.decoded){for(let i=0;i<job.decoded.numberOfChannels;i++)job.decoded.getChannelData(i).fill(0);job.decoded=null;}
      stopTracks(job.stream);job.stream=null;
      job.streamSource?.cancel();
      if(job.audio){try{job.audio.pause();job.audio.removeAttribute('src');job.audio.load();}catch{}}
      if(job.url){try{URL.revokeObjectURL(job.url);}catch{}job.url=null;}
      if(job.context&&job.context!==phoneContext)try{Promise.resolve(job.context.close()).catch(()=>{});}catch{}
      job.recorder?.cancel();job.reserve?.cancel();job.tap?.cancel();job.capture?.cancel();job.time?.fill(0);job.frequency?.fill(0);
    }
    const makeJob=()=>{const job={nodes:[],listeners:[],cleaned:false};job.promise=new Promise((resolve,reject)=>{job.resolve=resolve;job.reject=reject;});return job;};
    function levels(job,source,current){
      job.time=new Float32Array(job.analyser.fftSize);job.frequency=new Float32Array(job.analyser.frequencyBinCount);
      const sample=()=>{
        if(!current()||job.cleaned)return;
        try{
          job.analyser.getFloatTimeDomainData(job.time);job.analyser.getFloatFrequencyData(job.frequency);
          let squares=0,weight=0,weighted=0;
          for(const value of job.time)squares+=clamp(value)**2;
          // Real frequency data: 64 aggregated magnitude groups for the orb UI and the
          // 250–3400Hz speech-band loudness for interruption detection. No simulated spectrum.
          const bins=job.frequency.length,groupSize=Math.max(1,Math.floor(bins/64)),groups=Math.min(64,Math.ceil(bins/groupSize));
          job.magnitudes??=new Float32Array(groups);job.magnitudes.fill(0);
          if(!job.speechBand){const binHz=job.context.sampleRate/job.analyser.fftSize;
            job.speechBand=[Math.max(1,Math.floor(250/binHz)),Math.min(bins-1,Math.ceil(3400/binHz))];}
          for(let i=0;i<bins;i++){const value=job.frequency[i],magnitude=Number.isFinite(value)?Math.pow(10,value/20):0;weight+=magnitude;weighted+=magnitude*i;
            job.magnitudes[Math.min(groups-1,Math.floor(i/groupSize))]+=magnitude*magnitude;}
          for(let g=0;g<groups;g++)job.magnitudes[g]=Math.min(1,job.magnitudes[g]/groupSize);
          const rms=Math.sqrt(squares/job.time.length),spectrum=weight?weighted/weight/Math.max(1,bins-1):0;
          // Same production feature as the barge detector: VoiceBarge.features on the real
          // time-domain PCM, so tests and runtime share one exact speech-band metric.
          const speech=bargeFeatures?bargeFeatures(job.time,job.context.sampleRate).speech:0;
          job.rms=rms;
          notify(options.onLevel,{source,rms,level:Math.min(1,rms),spectrum:Math.max(0,Math.min(1,spectrum)),speech,magnitudes:job.magnitudes});
        }catch{if(source==='microphone')failMicrophone(job,error('VOICE_MIC_FAILED'));else finishPlayback(job,error('VOICE_PLAYBACK_FAILED'));return;}
        if(current()&&!job.cleaned)job.frame=raf(sample);
      };
      job.frame=raf(sample);
    }
    function cancelMicrophone(){
      const job=microphone;if(!job)return;microphone=null;cleanup(job);job.reject(error('VOICE_MEDIA_CANCELLED'));
    }
    function stopExternalMonitor(){
      if(!microphone?.externalMonitor)return false;cancelMicrophone();return true;
    }
    function failMicrophone(job,e){
      if(microphone!==job)return;microphone=null;cleanup(job);job.reject(e);report(e,job.monitor||job.externalMonitor?'monitor':'microphone');
    }
    function stopMicrophone(){
      const job=microphone;if(!job)return {rms:0,durationMs:0};microphone=null;
      // Level-only mode reports the latest analyser window and elapsed wall time, not a full-recording RMS.
      try{return job.capture?job.capture.finish():job.recorder?job.recorder.finish():{rms:job.rms||0,durationMs:job.startedAt==null?0:Math.max(0,now()-job.startedAt)};}
      finally{cleanup(job);job.reject(error('VOICE_MEDIA_CANCELLED'));}
    }
    function attachProcessor(job,current){
      // Compatibility path; deprecated by W3C in favour of AudioWorklet. No dynamic scripts/CSP changes.
      // https://www.w3.org/TR/webaudio-1.0/#ScriptProcessorNode
      if(typeof job.context.createScriptProcessor!=='function')throw error('VOICE_MEDIA_UNSUPPORTED');
      job.processor=node(job,job.context.createScriptProcessor(4096,1,1));job.analyser.connect(job.processor);job.processor.connect(job.silent);
      job.processor.onaudioprocess=event=>{
        if(!current())return;
        try{
          for(let i=0;i<event.outputBuffer.numberOfChannels;i++)event.outputBuffer.getChannelData(i).fill(0);
          job.consume(event.inputBuffer.getChannelData(0));
        }catch(e){failMicrophone(job,messages[e?.code]?error(e.code):error('VOICE_MIC_FAILED'));}
      };
    }
    // Interrupt confirmed: turn the live playback monitor into the real capture without
    // reopening the device. The reserved speech prefix moves into the capture first; stopping
    // the playback afterwards leaves this capture running (promoted() guards the panel).
    function promoteMonitor(){
      const job=microphone;
      if(!job||!job.monitor||job.promoted||job.cleaned||disposed||!job.context)return false;
      const reserved=job.reserve?job.reserve.drain():new Float32Array(0);
      job.reserve?.cancel();job.reserve=null;job.tap?.cancel();job.tap=null;
      try{
        job.capture=createPCMCapture({sampleRate:job.context.sampleRate,maxDurationMs,maxBytes});
        if(reserved.length)job.capture.push(reserved);
      }catch{job.capture?.cancel();job.capture=null;reserved.fill(0);return false;}
      reserved.fill(0);job.promoted=true;
      if(!job.processor)try{attachProcessor(job,()=>microphone===job&&!job.cleaned&&!disposed);}
      catch{job.promoted=false;job.capture.cancel();job.capture=null;return false;}
      return true;
    }
    // Hand the accumulated PCM (speech prefix plus the gap) to a recognition connection that
    // is ready now; live blocks follow through the same callback. Flush happens once.
    function attachCapture(callback){
      if(typeof callback!=='function')throw error('VOICE_MEDIA_INVALID');
      const job=microphone;
      if(!job?.capture||job.cleaned||disposed)return false;
      job.captureChunk=callback;job.capture.flushTo(callback);return true;
    }
    function startMicrophone({record=true,onChunk,tap=false,reserveMs=0,monitorDuringPlayback=false,monitorExternalPlayback=false}={}){
      if(disposed)return Promise.reject(error('VOICE_MEDIA_DISPOSED'));
      if(typeof record!=='boolean'||typeof monitorDuringPlayback!=='boolean'||typeof monitorExternalPlayback!=='boolean'||typeof tap!=='boolean'||
        !Number.isSafeInteger(reserveMs)||reserveMs<0||reserveMs>2000||
        (onChunk!==undefined&&((!record&&!tap)||typeof onChunk!=='function'))||
        ((tap||reserveMs>0)&&(!monitorDuringPlayback||record))||
        (monitorDuringPlayback&&(record||!playback))||(monitorExternalPlayback&&(record||monitorDuringPlayback)))return Promise.reject(error('VOICE_MEDIA_INVALID'));
      if(!nav?.mediaDevices?.getUserMedia||!Context)return Promise.reject(error('VOICE_MEDIA_UNSUPPORTED'));
      if(monitorExternalPlayback){
        if(playback||(microphone&&!microphone.externalMonitor))return Promise.reject(error('VOICE_MEDIA_BUSY'));
        if(microphone?.externalMonitor)return microphone.promise;
      }
      if(!monitorDuringPlayback&&!monitorExternalPlayback)stopPlayback();cancelMicrophone();
      const job=makeJob();job.monitor=monitorDuringPlayback?playback:null;job.externalMonitor=monitorExternalPlayback;microphone=job;
      const current=()=>microphone===job&&!job.cleaned&&!disposed;
      job.timer=timers.setTimeout(()=>failMicrophone(job,error('VOICE_AUDIO_LIMIT')),maxDurationMs);
      (async()=>{
        try{
          // W3C Media Capture constraints: https://www.w3.org/TR/mediacapture-streams/#dom-mediatrackconstraintset
          const stream=await nav.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
          if(!current()){stopTracks(stream);return;}
          job.stream=stream;
          if(job.monitor||job.externalMonitor){
            // A requested constraint is not proof the browser enabled echo cancellation.
            let confirmed=false;
            try{const tracks=stream.getAudioTracks?.();confirmed=Array.isArray(tracks)&&tracks.length>0&&tracks.every(track=>track.getSettings?.().echoCancellation===true);}catch{}
            if(!confirmed)throw error('VOICE_ECHO_UNAVAILABLE');
          }
          job.context=new Context();
          const source=node(job,job.context.createMediaStreamSource(stream));job.analyser=node(job,job.context.createAnalyser());job.analyser.fftSize=1024;
          const silent=node(job,job.context.createGain());silent.gain.value=0;job.silent=silent;source.connect(job.analyser);
          if(!record&&reserveMs>0)job.reserve=createPCMReserve({sampleRate:job.context.sampleRate,maxMs:Math.round(reserveMs)});
          if(tap)job.tap=createPCMTap({sampleRate:job.context.sampleRate});
          if(record){
            // Compatibility path; deprecated by W3C in favour of AudioWorklet. No dynamic scripts/CSP changes.
            // https://www.w3.org/TR/webaudio-1.0/#ScriptProcessorNode
            if(typeof job.context.createScriptProcessor!=='function')throw error('VOICE_MEDIA_UNSUPPORTED');
            job.recorder=createPCMRecorder({sampleRate:job.context.sampleRate,record,maxDurationMs,maxBytes});
          }
          job.consume=input=>{
            if(job.capture){
              const chunk=job.capture.push(input);
              if(chunk.length&&job.captureChunk)job.captureChunk(chunk.slice());
              return;
            }
            if(job.recorder){const chunk=job.recorder.push(input);if(chunk.length&&onChunk)onChunk(chunk.slice());return;}
            job.reserve?.write(input);
            if(job.tap){const chunk=job.tap.push(input);if(chunk.length&&onChunk)onChunk(chunk.slice());}
          };
          if(job.recorder||job.tap||job.reserve){
            attachProcessor(job,current);
          }else job.analyser.connect(silent);
          silent.connect(job.context.destination);
          for(const track of stream.getTracks())listen(job,track,'ended',()=>failMicrophone(job,error('VOICE_MIC_UNAVAILABLE')));
          timers.clearTimeout(job.timer);
          job.timer=timers.setTimeout(()=>failMicrophone(job,error('VOICE_AUDIO_LIMIT')),maxDurationMs);
          await job.context.resume();if(!current())return;
          job.startedAt=now();levels(job,'microphone',current);job.resolve();
        }catch(e){
          if(!current())return;
          const code=messages[e?.code]?e.code:e?.name==='NotAllowedError'||e?.name==='SecurityError'?'VOICE_MIC_PERMISSION':e?.name==='NotFoundError'||e?.name==='DevicesNotFoundError'?'VOICE_MIC_UNAVAILABLE':'VOICE_MIC_FAILED';
          failMicrophone(job,error(code));
        }
      })().catch(()=>failMicrophone(job,error('VOICE_MIC_FAILED')));
      return job.promise;
    }
    function finishPlayback(job,e){
      if(playback!==job)return;playback=null;
      if(e)job.failure=e;
      // A promoted capture keeps recording after its playback stops; a plain monitor closes.
      if(microphone?.monitor===job&&!microphone.promoted)cancelMicrophone();cleanup(job);
      if(e){job.reject(e);report(e,'playback');}else job.resolve();
    }
    function stopPlayback(){if(playback)finishPlayback(playback,error('VOICE_MEDIA_CANCELLED'));}
    function setVolume(value){
      if(!Number.isFinite(value)||value<0||value>1)throw error('VOICE_MEDIA_INVALID');
      volume=value;if(playback?.gain)playback.gain.gain.value=value;
    }
    // Keep the context created/resumed during the tap alive across asynchronous replies.
    function unlock(){
      if(disposed)return Promise.reject(error('VOICE_MEDIA_DISPOSED'));
      if(!options.webAudioPlayback)return Promise.resolve();
      try{
        if(!Context)throw error('VOICE_MEDIA_UNSUPPORTED');
        if(!phoneContext||phoneContext.state==='closed')phoneContext=new Context();
        const context=phoneContext,pending=context.resume(),source=context.createBufferSource();
        source.buffer=context.createBuffer(1,1,context.sampleRate||RATE);source.connect(context.destination);source.onended=()=>source.disconnect();source.start();
        return Promise.resolve(pending).then(()=>{if(context.state!=='running')throw error('VOICE_PLAYBACK_LOCKED');});
      }catch(e){return Promise.reject(messages[e?.code]?e:error('VOICE_PLAYBACK_LOCKED'));}
    }
    function playPhone({bytes,volume:requestedVolume,signal,onStart}){
      if(!Context)return Promise.reject(error('VOICE_MEDIA_UNSUPPORTED'));
      if(!phoneContext||phoneContext.state!=='running')return Promise.reject(error('VOICE_PLAYBACK_LOCKED'));
      cancelMicrophone();stopPlayback();setVolume(requestedVolume);
      const job=makeJob();job.context=phoneContext;playback=job;
      const current=()=>playback===job&&!job.cleaned&&!disposed;
      job.timer=timers.setTimeout(()=>finishPlayback(job,error('VOICE_PLAYBACK_FAILED')),12000);
      if(signal){listen(job,signal,'abort',()=>finishPlayback(job,error('VOICE_MEDIA_CANCELLED')));if(signal.aborted){stopPlayback();return job.promise;}}
      (async()=>{
        try{
          const copy=bytes.slice();let decoded;
          try{decoded=await job.context.decodeAudioData(copy.buffer);}finally{try{copy.fill(0);}catch{}}
          if(!current()){for(let i=0;i<decoded.numberOfChannels;i++)decoded.getChannelData(i).fill(0);return;}
          job.decoded=decoded;
          if(job.context.state!=='running')throw error('VOICE_PLAYBACK_LOCKED');
          if(!Number.isFinite(decoded.duration)||decoded.duration<=0||decoded.duration*1000>maxDurationMs)throw error('VOICE_AUDIO_LIMIT');
          job.bufferSource=node(job,job.context.createBufferSource());job.bufferSource.buffer=decoded;
          job.gain=node(job,job.context.createGain());job.gain.gain.value=volume;
          job.analyser=node(job,job.context.createAnalyser());job.analyser.fftSize=1024;
          job.bufferSource.connect(job.gain);job.gain.connect(job.analyser);job.analyser.connect(job.context.destination);
          job.bufferSource.onended=()=>finishPlayback(job);
          timers.clearTimeout(job.timer);job.timer=timers.setTimeout(()=>finishPlayback(job,error('VOICE_PLAYBACK_FAILED')),Math.min(maxDurationMs,decoded.duration*1000+5000));
          job.bufferSource.start();levels(job,'playback',current);notify(onStart);
        }catch(e){if(current())finishPlayback(job,messages[e?.code]?e:error('VOICE_PLAYBACK_FAILED'));}
      })();return job.promise;
    }
    function play({bytes,mime,volume:requestedVolume=volume,signal,onStart}={}){
      if(disposed)return Promise.reject(error('VOICE_MEDIA_DISPOSED'));
      if(!(bytes instanceof Uint8Array)||!bytes.length||!/^audio\/(?:wav|x-wav|mpeg|mp3|mp4|aac|ogg|webm|flac)$/.test(mime||'')||!Number.isFinite(requestedVolume)||requestedVolume<0||requestedVolume>1||
        (onStart!==undefined&&typeof onStart!=='function'))return Promise.reject(error('VOICE_MEDIA_INVALID'));
      if(bytes.byteLength>maxBytes)return Promise.reject(error('VOICE_AUDIO_LIMIT'));
      if(signal?.aborted)return Promise.reject(error('VOICE_MEDIA_CANCELLED'));
      if(options.webAudioPlayback)return playPhone({bytes,volume:requestedVolume,signal,onStart});
      if(!Context||!Audio||!Blob||!URL?.createObjectURL)return Promise.reject(error('VOICE_MEDIA_UNSUPPORTED'));
      cancelMicrophone();stopPlayback();setVolume(requestedVolume);
      const job=makeJob();playback=job;const current=()=>playback===job&&!job.cleaned&&!disposed;
      (async()=>{
        try{
          job.context=new Context();job.audio=new Audio();job.url=URL.createObjectURL(new Blob([bytes],{type:mime}));
          const source=node(job,job.context.createMediaElementSource(job.audio));job.gain=node(job,job.context.createGain());job.gain.gain.value=volume;
          job.analyser=node(job,job.context.createAnalyser());job.analyser.fftSize=1024;source.connect(job.gain);job.gain.connect(job.analyser);job.analyser.connect(job.context.destination);
          listen(job,job.audio,'playing',()=>{if(current()&&!job.started){job.started=true;levels(job,'playback',current);notify(onStart);}});
          listen(job,job.audio,'ended',()=>finishPlayback(job));listen(job,job.audio,'error',()=>finishPlayback(job,error('VOICE_PLAYBACK_FAILED')));
          if(signal){listen(job,signal,'abort',()=>finishPlayback(job,error('VOICE_MEDIA_CANCELLED')));if(signal.aborted){finishPlayback(job,error('VOICE_MEDIA_CANCELLED'));return;}}
          job.timer=timers.setTimeout(()=>finishPlayback(job,error('VOICE_PLAYBACK_FAILED')),maxDurationMs);
          job.audio.src=job.url;await job.context.resume();if(!current())return;
          await job.audio.play();
        }catch{if(current())finishPlayback(job,error('VOICE_PLAYBACK_FAILED'));}
      })().catch(()=>finishPlayback(job,error('VOICE_PLAYBACK_FAILED')));
      return job.promise;
    }
    function openStream({volume:requestedVolume=volume,signal,onStart}={}){
      if(disposed)throw error('VOICE_MEDIA_DISPOSED');
      if(!Context||!Audio||!StreamSource?.isSupported())throw error('VOICE_MEDIA_UNSUPPORTED');
      if(!Number.isFinite(requestedVolume)||requestedVolume<0||requestedVolume>1||(onStart!==undefined&&typeof onStart!=='function'))throw error('VOICE_MEDIA_INVALID');
      if(signal?.aborted)throw error('VOICE_MEDIA_CANCELLED');
      cancelMicrophone();stopPlayback();setVolume(requestedVolume);
      const job=makeJob();playback=job;job.promise.catch(()=>{});const current=()=>playback===job&&!job.cleaned&&!disposed;
      const check=()=>{if(!current())throw error('VOICE_MEDIA_CANCELLED');};
      const ready=(async()=>{
        try{
          job.context=new Context();job.audio=new Audio();
          const source=node(job,job.context.createMediaElementSource(job.audio));job.gain=node(job,job.context.createGain());job.gain.gain.value=volume;
          job.analyser=node(job,job.context.createAnalyser());job.analyser.fftSize=1024;source.connect(job.gain);job.gain.connect(job.analyser);job.analyser.connect(job.context.destination);
          listen(job,job.audio,'playing',()=>{if(current()&&!job.started){job.started=true;levels(job,'playback',current);notify(onStart);}});
          listen(job,job.audio,'ended',()=>finishPlayback(job,job.inputDone?undefined:error('VOICE_PLAYBACK_FAILED')));
          listen(job,job.audio,'error',()=>finishPlayback(job,error('VOICE_PLAYBACK_FAILED')));
          if(signal){listen(job,signal,'abort',()=>finishPlayback(job,error('VOICE_MEDIA_CANCELLED')));check();if(signal.aborted)throw error('VOICE_MEDIA_CANCELLED');}
          job.streamSource=StreamSource.createStreamSource({audio:job.audio,URL,timers,maxBytes:Math.min(maxBytes,8*1024*1024),timeoutMs:maxDurationMs,onError:()=>finishPlayback(job,error('VOICE_PLAYBACK_FAILED'))});
          job.timer=timers.setTimeout(()=>finishPlayback(job,error('VOICE_PLAYBACK_FAILED')),maxDurationMs);
          await job.streamSource.ready;check();await job.context.resume();check();
          // play() waits for bytes; do not await it before allowing the producer to append.
          Promise.resolve(job.audio.play()).catch(()=>finishPlayback(job,error('VOICE_PLAYBACK_FAILED')));
        }catch(e){const failure=job.failure||(messages[e?.code]?e:error('VOICE_PLAYBACK_FAILED'));if(current())finishPlayback(job,failure);throw failure;}
      })();ready.catch(()=>{});
      return {ready,done:job.promise,get started(){return job.started===true;},
        append:async bytes=>{await ready;check();try{await job.streamSource.append(bytes);check();}catch(e){if(current())finishPlayback(job,error('VOICE_PLAYBACK_FAILED'));throw e;}},
        end:async()=>{await ready;check();try{await job.streamSource.end();check();job.inputDone=true;}catch(e){if(current())finishPlayback(job,error('VOICE_PLAYBACK_FAILED'));throw e;}},
        cancel:()=>{if(current())finishPlayback(job,error('VOICE_MEDIA_CANCELLED'));}};
    }
    function dispose(){if(disposed)return;disposed=true;cancelMicrophone();stopPlayback();if(phoneContext){Promise.resolve(phoneContext.close()).catch(()=>{});phoneContext=null;}}
    return {startMicrophone,stopMicrophone,cancelMicrophone,stopExternalMonitor,play,unlock,openStream,supportsStream:()=>!options.webAudioPlayback&&!!StreamSource?.isSupported(),stopPlayback,setVolume,promoteMonitor,attachCapture,promoted:()=>microphone?.promoted===true,dispose};
  }
  return {create,createPCMRecorder,createPCMTap,createPCMReserve,createPCMCapture,encodeWav};
});
