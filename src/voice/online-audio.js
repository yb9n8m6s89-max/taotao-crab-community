'use strict';
const {prepareSpeech,redactSecrets}=require('./safety'),{safeStream}=require('./controller');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_PCM=16000*2*300,MAX_AUDIO=8*1024*1024,PCM_PAGE=65536,MAX_REMOTE_TTS=2;
const MESSAGES={VOICE_SERVICE_UNAVAILABLE:'请先配置并启用在线语音服务',VOICE_REQUEST_INVALID:'在线语音请求无效或已经结束',VOICE_BUSY:'此窗口已有语音任务，请先停止或等待完成',VOICE_AUDIO_CANCELLED:'已取消语音任务',VOICE_ONLINE_FAILED:'在线语音暂不可用，请检查配置或网络',VOICE_LOCAL_FALLBACK_FAILED:'在线识别失败，本机也未能转写；请检查本机模型或重新使用 Mac 录入',VOICE_PARTIAL_PLAYBACK:'本句朗读已中断，为避免重复没有重新播放；后续句子将使用 Mac 声音',VOICE_AUDIO_LIMIT:'音频超过五分钟或大小上限',VOICE_MUTED:'当前朗读已静音',VOICE_NO_SPEECH:'没有可朗读的内容',VOICE_VOICE_UNAVAILABLE:'所选音色未就绪，请选择可用的声音',VOICE_ACTIVATION_REQUIRED:'此音色首次正式使用可能收取激活费用，请先明确确认'};
const failure=code=>Object.assign(new Error(MESSAGES[code]||MESSAGES.VOICE_ONLINE_FAILED),{code});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});promise.catch(()=>{});return {promise,resolve,reject};};
function publicUsage(value){const out={};for(const key of ['duration','characters','text_words','audioMs','textWords','input_tokens','output_tokens','total_tokens'])if(Number.isFinite(value?.[key])&&value[key]>=0)out[key]=value[key];return Object.keys(out).length?out:undefined;}
function pcmToWav(chunks,bytes){
  const out=Buffer.alloc(44+bytes);out.write('RIFF');out.writeUInt32LE(36+bytes,4);out.write('WAVEfmt ',8);out.writeUInt32LE(16,16);out.writeUInt16LE(1,20);out.writeUInt16LE(1,22);out.writeUInt32LE(16000,24);out.writeUInt32LE(32000,28);out.writeUInt16LE(2,32);out.writeUInt16LE(16,34);out.write('data',36);out.writeUInt32LE(bytes,40);let at=44;for(const chunk of chunks){const length=Math.min(chunk.length,out.length-at);chunk.copy(out,at,0,length);at+=length;}return out;
}
function retainPCM(job,bytes){
  // At most 147 pages, even when a caller sends one PCM sample per IPC message.
  for(let at=0;at<bytes.length;){const index=Math.floor(job.bytes/PCM_PAGE),offset=job.bytes%PCM_PAGE;if(!job.buffers[index])job.buffers.push(Buffer.alloc(Math.min(PCM_PAGE,MAX_PCM-index*PCM_PAGE)));const length=Math.min(bytes.length-at,job.buffers[index].length-offset);bytes.copy(job.buffers[index],offset,at,at+length);at+=length;job.bytes+=length;}
}
// A single pending packet is intentional: a slow renderer never creates an unbounded IPC queue.
function channel(){
  let writer=null,reader=null,closed=false;
  function take(){if(closed)return Promise.reject(failure('VOICE_AUDIO_CANCELLED'));if(reader)return Promise.reject(failure('VOICE_BUSY'));if(writer){const value=writer.value;writer.resolve();writer=null;return Promise.resolve(value);}reader=deferred();return reader.promise;}
  function put(value){if(closed)return Promise.reject(failure('VOICE_AUDIO_CANCELLED'));if(writer)return Promise.reject(failure('VOICE_BUSY'));if(reader){reader.resolve(value);reader=null;return Promise.resolve();}writer={...deferred(),value};return writer.promise;}
  function close(){if(closed)return;closed=true;writer?.value?.bytes?.fill(0);writer?.value?.audio?.bytes?.fill(0);writer?.reject(failure('VOICE_AUDIO_CANCELLED'));reader?.reject(failure('VOICE_AUDIO_CANCELLED'));writer=reader=null;}
  return {take,put,close};
}
function createOnlineAudio({getServices,getPreferences,providers,whisper,localAudio,claim=()=>()=>{},getSecrets=()=>[],onText=()=>{},maxDurationMs=300000,setTimer=setTimeout,clearTimer=clearTimeout}={}){
  const jobs=new Map(),remotePending=new Set(),closingOwners=new Map();let disposed=false;
  const clean=(text,final=true)=>safeStream(text,getSecrets(),final);
  function service(id){const value=getServices().find(x=>x.id===id);if(!value?.enabled||!providers[value.vendor])throw failure('VOICE_SERVICE_UNAVAILABLE');return structuredClone(value);}
  function begin(owner,id,kind,config){
    if(disposed||typeof owner!=='string'||!owner||owner.length>200||!UUID.test(id||''))throw failure('VOICE_REQUEST_INVALID');
    if(jobs.has(owner)||closingOwners.has(owner))throw failure('VOICE_BUSY');
    const job={owner,id,kind,config,release:claim(owner),abort:new AbortController(),remoteAbort:new AbortController(),cancelled:false,buffers:[],bytes:0,seq:0,delivered:0,readSeq:0};jobs.set(owner,job);
    job.timer=setTimer(()=>closeOwner(owner).catch(()=>{}),maxDurationMs);job.timer?.unref?.();return job;
  }
  const current=job=>jobs.get(job.owner)===job&&!job.cancelled&&!disposed;
  const check=job=>{if(!current(job))throw failure('VOICE_AUDIO_CANCELLED');};
  function find(owner,id,kind){const job=jobs.get(owner);if(!job||job.id!==id||job.kind!==kind||job.cancelled)throw failure('VOICE_REQUEST_INVALID');return job;}
  function release(job){if(job.released)return;job.released=true;clearTimer(job.timer);job.channel?.close();for(const b of job.buffers)b.fill(0);job.buffers=[];if(jobs.get(job.owner)===job)jobs.delete(job.owner);job.release();}
  function emit(job,value){if(!current(job))return;try{if(typeof value?.text!=='string'||value.text.length>16000)throw failure('VOICE_ONLINE_FAILED');onText(job.owner,{requestId:job.id,text:clean(value.text,value.final===true),final:value.final===true});}catch{}}
  async function startRecognition(owner,{requestId,serviceId}={}){
    const config=service(serviceId||getPreferences(owner).asrServiceId);
    if(typeof providers[config.vendor].openRecognition!=='function'||config.vendor==='openai-compatible'&&!config.asrModel)throw failure('VOICE_SERVICE_UNAVAILABLE');
    const job=begin(owner,requestId,'asr',config);
    job.start=(async()=>{
      try{job.connection=await providers[config.vendor].openRecognition({config,signal:job.remoteAbort.signal,onText:value=>emit(job,value)});check(job);}
      catch{check(job);job.fallback=true;job.remoteAbort.abort();}
      return {requestId,phase:'listening',fallback:!!job.fallback,...(job.fallback?{notice:'在线识别暂不可用，说完后将用本机 Whisper 转写。'}:{})};
    })();job.start.catch(()=>{});return job.start;
  }
  async function pushRecognition(owner,{requestId,seq,bytes}={}){
    const job=find(owner,requestId,'asr');if(job.finishing||job.pushing||!Number.isSafeInteger(seq)||seq!==job.seq||!(bytes instanceof Uint8Array)||!bytes.length||bytes.byteLength%2||bytes.byteLength>65536)throw failure('VOICE_REQUEST_INVALID');
    if(job.bytes+bytes.length>MAX_PCM){await closeOwner(owner);throw failure('VOICE_AUDIO_LIMIT');}
    const copy=Buffer.from(bytes);retainPCM(job,copy);job.seq++;job.pushing=true;
    job.push=(async()=>{try{await job.start;check(job);if(!job.fallback){try{await job.connection.pushAudio(copy);}catch{check(job);job.fallback=true;job.remoteAbort.abort();try{await job.connection.cancel();}catch{}}}check(job);return {requestId,seq,accepted:true,fallback:!!job.fallback};}finally{copy.fill(0);job.pushing=false;}})();return job.push;
  }
  async function finishRecognition(owner,{requestId,lastSeq}={}){
    const job=find(owner,requestId,'asr');if(job.finishing||job.pushing||lastSeq!==job.seq-1)throw failure('VOICE_REQUEST_INVALID');job.finishing=true;
    clearTimer(job.timer);job.timer=setTimer(()=>closeOwner(owner).catch(()=>{}),120000);job.timer?.unref?.();
    job.finish=(async()=>{
      try{
        await job.start;check(job);let result;
        if(!job.fallback){try{result=await job.connection.finish();}catch{check(job);job.fallback=true;job.remoteAbort.abort();}}
        if(job.fallback){
          if(job.bytes<3200)throw failure('VOICE_LOCAL_FALLBACK_FAILED');const audio=pcmToWav(job.buffers,job.bytes);
          try{result={text:await whisper.transcribe({audio,signal:job.abort.signal})};}catch{check(job);throw failure('VOICE_LOCAL_FALLBACK_FAILED');}finally{audio.fill(0);}
        }
        check(job);if(typeof result?.text!=='string'||result.text.length>16000)throw failure('VOICE_ONLINE_FAILED');
        return {requestId,text:clean(result.text),fallback:!!job.fallback,...(job.fallback?{notice:'在线识别暂不可用，已用本机 Whisper 转写。'}:{}),...(publicUsage(result.usage)?{usage:publicUsage(result.usage)}:{})};
      }finally{try{await job.connection?.cancel();}catch{}const obsolete=!current(job);if(!job.closing)release(job);if(obsolete)throw failure('VOICE_AUDIO_CANCELLED');}
    })();return job.finish;
  }
  function cloneVoice(config,voice){return {id:voice.id,name:clean(voice.name||voice.id),kind:'clone',targetModel:voice.targetModel,billingMode:voice.billingMode,activated:voice.billingStatus==='activated',activationConfirmed:voice.billingStatus==='activation-approved',engine:config.vendor,locale:'zh-CN',gender:'unknown'};}
  async function listVoices(serviceId){
    const config=service(serviceId),voices=await providers[config.vendor].listVoices({config});if(!Array.isArray(voices)||voices.length>512)throw failure('VOICE_ONLINE_FAILED');
    const system=voices.map(v=>({id:v.id,name:clean(v.name),locale:v.locale,gender:v.gender,engine:config.vendor,kind:'system',...(typeof v.targetModel==='string'?{targetModel:v.targetModel}:{})}));
    return [...system,...(config.clonedVoices||[]).filter(v=>v.status==='ready').map(v=>cloneVoice(config,v))];
  }
  async function chosenVoice(job,name){
    const clone=job.config.clonedVoices?.find(v=>v.id===name);
    if(clone){if(clone.status!=='ready')throw failure('VOICE_VOICE_UNAVAILABLE');if(clone.billingMode==='postpay'&&!['activation-approved','activated'].includes(clone.billingStatus))throw failure('VOICE_ACTIVATION_REQUIRED');return cloneVoice(job.config,clone);}
    const voices=await providers[job.config.vendor].listVoices({config:job.config});const choice=name?voices.find(v=>v.id===name):voices[0];if(!choice)throw failure('VOICE_VOICE_UNAVAILABLE');return {...choice,kind:'system'};
  }
  async function startSynthesis(owner,{requestId,text,serviceId,voice,engine,fastResponse=false}={}){
    if(typeof fastResponse!=='boolean'||engine!==undefined&&!['mac','desktop'].includes(engine)||engine!==undefined&&(serviceId!==undefined||voice!==undefined))throw failure('VOICE_REQUEST_INVALID');
    const followDesktop=engine==='desktop',prefs=getPreferences(owner);if(followDesktop){engine=prefs.engine;if(!['edge','mac','online'].includes(engine))throw failure('VOICE_SERVICE_UNAVAILABLE');if(engine==='online'){engine=undefined;serviceId=prefs.ttsServiceId;}}if(prefs.muted||prefs.volume===0)throw failure('VOICE_MUTED');
    if(typeof text!=='string'||text.length>16000)throw failure('VOICE_REQUEST_INVALID');const spoken=prepareSpeech(redactSecrets(text,getSecrets())).join('');if(!spoken)throw failure('VOICE_NO_SPEECH');
    if(!['mac','edge'].includes(engine)&&(remotePending.size>=MAX_REMOTE_TTS||[...remotePending].some(job=>job.owner===owner)))throw failure('VOICE_BUSY');
    const config=['mac','edge'].includes(engine)?null:service(serviceId||prefs.ttsServiceId);
    if(config&&(typeof providers[config.vendor].synthesize!=='function'||config.vendor==='openai-compatible'&&!config.ttsModel))throw failure('VOICE_SERVICE_UNAVAILABLE');
    const job=begin(owner,requestId,'tts',config);job.channel=channel();
    if(config)remotePending.add(job);
    async function local(fallback,selectedEngine='mac'){
      let audio;try{
        check(job);audio=await localAudio.synthesize({text:spoken,engine:selectedEngine,voice:(selectedEngine==='edge'||followDesktop&&!fallback?prefs.voice:prefs.fallbackVoice)||undefined,fallbackVoice:prefs.fallbackVoice||undefined,rate:prefs.rate,volume:1,signal:job.abort.signal});check(job);
        if(!(audio?.bytes instanceof Uint8Array)||audio.bytes.length<3||audio.bytes.length>MAX_AUDIO||!['audio/wav','audio/mpeg'].includes(audio.mime))throw failure('VOICE_ONLINE_FAILED');
        if(audio.mime==='audio/mpeg'){for(let at=0;at<audio.bytes.length;at+=65536){check(job);await job.channel.put({done:false,bytes:Uint8Array.from(audio.bytes.subarray(at,at+65536)),mime:'audio/mpeg'});}}
        await job.channel.put({done:true,engine:audio.engine||selectedEngine,voice:clean(audio.voice||''),spokenText:spoken,...(fallback?{fallback:true,notice:'在线朗读暂不可用，已改用 Mac 声音。'}:{}),...(audio.mime==='audio/wav'?{audio:{bytes:Uint8Array.from(audio.bytes),mime:audio.mime}}:{})});
      }catch{if(current(job))await job.channel.put({done:true,code:'VOICE_ONLINE_FAILED',error:MESSAGES.VOICE_ONLINE_FAILED});}finally{if(audio?.bytes instanceof Uint8Array)audio.bytes.fill(0);}
    }
    job.producer=(async()=>{
      if(['mac','edge'].includes(engine)){await local(false,engine);return;}
      let firstTimer;const deadline=deferred(),stopTimer=()=>{clearTimer(firstTimer);firstTimer=undefined;};
      const aborted=()=>deadline.reject(failure('VOICE_AUDIO_CANCELLED'));
      const checkOnline=()=>{check(job);if(job.remoteAbort.signal.aborted)throw failure('VOICE_AUDIO_CANCELLED');};
      job.remoteAbort.signal.addEventListener('abort',aborted,{once:true});
      if(fastResponse){firstTimer=setTimer(()=>job.remoteAbort.abort(),2000);firstTimer?.unref?.();}
      try{
        // Only the online branch is revoked at the first-byte deadline. A late provider
        // must still zero its result and cannot publish into the subsequent Mac stream.
        job.remoteWork=(async()=>{
          const selected=await chosenVoice(job,voice===undefined?prefs.voice:voice);checkOnline();
          let result;try{result=await providers[config.vendor].synthesize({config,text:spoken,voice:selected,rate:prefs.rate,volume:1,signal:job.remoteAbort.signal,onAudio:async bytes=>{
            checkOnline();if(!(bytes instanceof Uint8Array)||!bytes.length||job.bytes+bytes.length>MAX_AUDIO)throw failure('VOICE_AUDIO_LIMIT');stopTimer();job.bytes+=bytes.length;
            for(let at=0;at<bytes.length;at+=65536){checkOnline();const part=Uint8Array.from(bytes.subarray(at,at+65536));await job.channel.put({done:false,bytes:part,mime:'audio/mpeg'});job.delivered+=part.length;}
          }});checkOnline();if(!job.bytes)throw failure('VOICE_ONLINE_FAILED');
          await job.channel.put({done:true,engine:config.vendor,voice:selected.id,spokenText:spoken,...(publicUsage(result?.usage)?{usage:publicUsage(result.usage)}:{})});
          }finally{if(result?.bytes instanceof Uint8Array)result.bytes.fill(0);}
        })();
        // A Mac terminal packet may release playback first. Keep the old upstream
        // owned separately until its final cleanup, without delaying that packet.
        job.remoteWork.then(()=>remotePending.delete(job),()=>remotePending.delete(job));
        await Promise.race([job.remoteWork,deadline.promise]);
      }catch(e){
        stopTimer();job.remoteAbort.abort();
        if(!current(job))return;
        if(job.bytes){await job.channel.put({done:true,code:'VOICE_PARTIAL_PLAYBACK',error:MESSAGES.VOICE_PARTIAL_PLAYBACK});return;}
        const code=e?.code==='VOICE_LIMIT'?'VOICE_AUDIO_LIMIT':e?.code;
        if(['VOICE_ACTIVATION_REQUIRED','VOICE_VOICE_UNAVAILABLE','VOICE_AUDIO_LIMIT'].includes(code)){await job.channel.put({done:true,code,error:MESSAGES[code]});return;}
        await local(true);
      }finally{stopTimer();job.remoteAbort.signal.removeEventListener('abort',aborted);if(!job.remoteWork)remotePending.delete(job);}
    })();job.producer.catch(()=>{});return {requestId,mime:engine==='mac'?'audio/wav':'audio/mpeg',spokenText:spoken};
  }
  async function readSynthesis(owner,{requestId,seq}={}){
    const job=find(owner,requestId,'tts');if(!Number.isSafeInteger(seq)||seq!==job.readSeq||job.reading)throw failure('VOICE_REQUEST_INVALID');job.reading=true;job.readSeq++;
    try{const packet=await job.channel.take();check(job);if(packet.done){await job.producer;check(job);release(job);}return {requestId,seq,...packet};}finally{job.reading=false;}
  }
  async function closeOwner(owner){
    if(closingOwners.has(owner))return closingOwners.get(owner);
    const job=jobs.get(owner),drains=[...remotePending].filter(value=>value.owner===owner);if(!job&&!drains.length)return {closed:true};
    if(job)job.cancelled=true;
    const closing=Promise.resolve().then(async()=>{let results;try{await job?.start?.catch(()=>{});results=await Promise.allSettled([Promise.resolve().then(()=>job?.connection?.cancel()),job?.push,job?.finish,job?.producer,...drains.map(value=>value.remoteWork)]);}finally{if(job)release(job);}if(results[0].status==='rejected')throw failure('VOICE_ONLINE_FAILED');return {closed:true};}).finally(()=>{if(closingOwners.get(owner)===closing)closingOwners.delete(owner);});
    closingOwners.set(owner,closing);if(job){job.closing=closing;job.abort.abort();job.remoteAbort.abort();job.channel?.close();}for(const drain of drains)drain.remoteAbort.abort();return closing;
  }
  async function cancel(owner,{requestId}={}){if(!UUID.test(requestId||''))throw failure('VOICE_REQUEST_INVALID');const job=jobs.get(owner);if(job?.id===requestId){await closeOwner(owner);return {requestId,cancelled:true};}const drain=[...remotePending].find(value=>value.owner===owner&&value.id===requestId);if(!drain)return {requestId,cancelled:false};drain.remoteAbort.abort();await Promise.allSettled([drain.remoteWork]);return {requestId,cancelled:true};}
  async function cancelAll({ownerPrefix}={}){const owners=new Set([...jobs.keys(),...closingOwners.keys(),...[...remotePending].map(job=>job.owner)]);await Promise.allSettled([...owners].filter(owner=>ownerPrefix===undefined||owner.startsWith(ownerPrefix)).map(closeOwner));}
  async function dispose(){disposed=true;await cancelAll();}
  return {startRecognition,pushRecognition,finishRecognition,startSynthesis,readSynthesis,listVoices,cancel,closeOwner,cancelAll,dispose};
}
module.exports={createOnlineAudio,publicUsage};
