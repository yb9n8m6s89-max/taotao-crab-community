'use strict';
const zlib=require('node:zlib'),{promisify}=require('node:util');
const {voiceValidators:v}=require('./ipc'),{redactSecrets}=require('./safety'),{publicUsage}=require('./online-audio');
const unzip=promisify(zlib.gunzip),zip=promisify(zlib.gzip);
const MAX_PCM=9600000,MAX_AUDIO=8*1024*1024,MAX_IDS=256,MAX_JOBS=2;
const READS=new Set(['audio-services','audio-voices','audio-tts-read']);
const MESSAGES={VOICE_REQUEST_INVALID:'在线语音请求无效或已经结束',VOICE_BUSY:'有语音任务正在处理，请先停止或等待完成',VOICE_AUDIO_CANCELLED:'已取消语音任务',
  VOICE_ONLINE_FAILED:'在线语音暂不可用，请检查配置或网络',VOICE_SERVICE_UNAVAILABLE:'请先在电脑上配置并启用在线语音服务',VOICE_AUDIO_LIMIT:'音频超过时长、大小或任务上限',
  VOICE_AUDIO_COMPRESSED:'压缩音频无效，请重新录音',VOICE_AUDIO_TIMEOUT:'音频传输超时，请停止后重新开始',VOICE_AUDIO_REUSED:'这轮音频已经尝试处理，请核对结果后重新录音',
  VOICE_VOICE_UNAVAILABLE:'所选音色尚未就绪或未确认激活，请在电脑上检查',VOICE_MUTED:'当前朗读已静音',VOICE_NO_SPEECH:'没有可朗读的内容',
  VOICE_LOCAL_FALLBACK_FAILED:'在线识别和电脑本机补转均未完成，请重新录音',VOICE_PARTIAL_PLAYBACK:'本句朗读已中断，为避免重复没有重播；后续句子请使用手机系统声音'};
const failure=code=>Object.assign(new Error(MESSAGES[code]||MESSAGES.VOICE_ONLINE_FAILED),{code:Object.hasOwn(MESSAGES,code)?code:'VOICE_ONLINE_FAILED'});
const invalid=()=>{throw failure('VOICE_REQUEST_INVALID');};
const serviceId=value=>{if(typeof value!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(value)||['__proto__','prototype','constructor'].includes(value))invalid();return value;};
const voiceId=value=>{if(typeof value!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,255}$/.test(value))invalid();return value;};
const integer=(value,max=Number.MAX_SAFE_INTEGER,min=0)=>{if(!Number.isSafeInteger(value)||value<min||value>max)invalid();return value;};
const range=(value,min,max)=>{if(!Number.isFinite(value)||value<min||value>max)invalid();return value;};
function fields(input,schema,required=Object.keys(schema)){
  if(!v.record(input)||Object.keys(input).some(k=>!Object.hasOwn(schema,k)))invalid();const out={};
  for(const[key,parse]of Object.entries(schema)){if(Object.hasOwn(input,key))out[key]=parse(input[key]);else if(required.includes(key))invalid();}return out;
}
function parseInput(action,input){
  switch(action){
    case 'audio-services':return fields(input,{});
    case 'audio-voices':return fields(input,{serviceId,offset:value=>integer(value,1024)},['serviceId']);
    case 'audio-asr-start':return fields(input,{requestId:v.id,serviceId});
    case 'audio-asr-finish':return fields(input,{requestId:v.id,lastSeq:value=>integer(value,2999)});
    case 'audio-tts-start':{
      const value=fields(input,{requestId:v.id,serviceId,text:v.message,voice:voiceId,rate:value=>range(value,.5,2),volume:value=>range(value,0,1),engine:value=>{if(!['mac','desktop'].includes(value))invalid();return value;},fastResponse:value=>{if(typeof value!=='boolean')invalid();return value;}},['requestId','text','rate','volume']);
      if(value.engine!==undefined?(Object.hasOwn(value,'serviceId')||Object.hasOwn(value,'voice')):!Object.hasOwn(value,'serviceId'))invalid();return value;
    }
    case 'audio-tts-read':return fields(input,{requestId:v.id,seq:value=>integer(value,4096)});
    case 'audio-cancel':return fields(input,{requestId:v.id});
    default:invalid();
  }
}
function publicError(error){let code;try{code=error?.code;}catch{}if(!Object.hasOwn(MESSAGES,code))code='VOICE_ONLINE_FAILED';return {error:MESSAGES[code],code};}
function createRemoteAudio({online,getServices,getSecrets=()=>[],localAsrAvailable=()=>false,getDesktopPreferences=()=>({engine:'mac'}),authorize,getRoute,send,sendBinary,assertStartAllowed,now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout,
  gunzip=(bytes,options)=>unzip(bytes,options),gzip=bytes=>zip(bytes)}={}){
  if(!online||[getServices,getSecrets,localAsrAvailable,getDesktopPreferences,authorize,getRoute,send,sendBinary,assertStartAllowed,now,setTimer,clearTimer,gunzip,gzip].some(fn=>typeof fn!=='function'))throw failure('VOICE_REQUEST_INVALID');
  const jobs=new Map(),used=new Map(),closing=new Set();let disposed=false;
  const clean=value=>redactSecrets(value,getSecrets());
  function capabilities(value){return {canAsr:value.vendor!=='minimax'&&(value.vendor!=='openai-compatible'||!!value.asrModel),canTts:!['tencent','xfyun','local-whisper'].includes(value.vendor)&&(value.vendor!=='openai-compatible'||!!value.ttsModel)};}
  function services(){const values=getServices();if(!Array.isArray(values)||values.length>8)throw failure('VOICE_SERVICE_UNAVAILABLE');const available=values.filter(value=>value?.enabled===true&&
    ['qwen','doubao','openai-compatible','minimax','tencent','xfyun'].includes(value.vendor)&&(value.auth?.mode==='api-key'?typeof value.auth.apiKey==='string'&&!!value.auth.apiKey:value.auth?.mode==='app-token'?!!value.auth.appId&&!!value.auth.accessToken:value.auth?.mode==='tencent-secret'?!!value.auth.secretId&&!!value.auth.secretKey:value.auth?.mode==='xfyun-key'&&!!value.auth.appId&&!!value.auth.apiKey&&!!value.auth.apiSecret));
    if(localAsrAvailable()&&!values.some(v=>v.id==='phone-whisper-local'))available.unshift({id:'phone-whisper-local',vendor:'local-whisper',enabled:true});
    const secrets=getSecrets();return available.filter(v=>typeof v.id==='string'&&!secrets.some(s=>typeof s==='string'&&s&&v.id.includes(s)));}
  function service(id,kind){const value=services().find(s=>s.id===id);if(!value||kind==='asr'&&!capabilities(value).canAsr||kind==='tts'&&!capabilities(value).canTts)throw failure('VOICE_SERVICE_UNAVAILABLE');return value;}
  function validRoute(owner){if(disposed)throw failure('VOICE_AUDIO_CANCELLED');const route=getRoute(owner);route.assertCurrent();return route;}
  function check(job){if(disposed||job.cancelled||jobs.get(job.owner)!==job)throw failure('VOICE_AUDIO_CANCELLED');job.route.assertCurrent();}
  function clearBuffers(job){job.wav?.fill(0);job.wav=null;for(const bytes of job.buffers)bytes.fill(0);job.buffers.clear();}
  function release(job){clearTimer(job.idleTimer);clearTimer(job.absoluteTimer);clearBuffers(job);if(jobs.get(job.owner)===job)jobs.delete(job.owner);}
  function close(job){
    if(job.closing)return job.closing;job.cancelled=true;clearTimer(job.idleTimer);clearTimer(job.absoluteTimer);
    job.closing=Promise.resolve().then(async()=>{await Promise.allSettled([Promise.resolve().then(()=>online.closeOwner(job.owner)),...job.pending]);release(job);return {closed:true};});
    closing.add(job.closing);job.closing.finally(()=>closing.delete(job.closing)).catch(()=>{});return job.closing;
  }
  function progress(job){clearTimer(job.idleTimer);if(job.finishing)return;job.idleTimer=setTimer(()=>{void close(job);},30000);job.idleTimer?.unref?.();}
  function begin(owner,input,kind,route){
    validRoute(owner);assertStartAllowed();if(kind!=='tts'||!input.engine)service(input.serviceId);
    if(jobs.has(owner))throw failure('VOICE_BUSY');if(jobs.size>=MAX_JOBS)throw failure('VOICE_AUDIO_LIMIT');
    const ids=used.get(owner)||new Set();if(ids.has(input.requestId))throw failure('VOICE_AUDIO_REUSED');if(ids.size>=MAX_IDS)throw failure('VOICE_AUDIO_LIMIT');ids.add(input.requestId);used.set(owner,ids);
    const desktop=input.engine==='desktop'?getDesktopPreferences():{};
    const job={owner,id:input.requestId,kind,route,cancelled:false,seq:0,coreSeq:0,bytes:0,last:false,busy:false,pending:new Set(),buffers:new Set(),
      preferences:{...desktop,asrServiceId:input.serviceId,ttsServiceId:input.engine==='desktop'?desktop.ttsServiceId:input.serviceId,rate:input.rate??1,volume:input.volume??1,muted:input.volume===0,voice:input.engine==='desktop'?desktop.voice:input.voice||'',fallbackVoice:input.engine==='desktop'?desktop.fallbackVoice:''}};
    jobs.set(owner,job);progress(job);job.absoluteTimer=setTimer(()=>{void close(job);},300000);job.absoluteTimer?.unref?.();return job;
  }
  function find(owner,id,kind){const job=jobs.get(owner);if(!job||job.id!==id||job.kind!==kind)throw failure('VOICE_REQUEST_INVALID');check(job);return job;}
  async function operation(job,work,timeout=15000){
    check(job);if(job.busy)throw failure('VOICE_BUSY');job.busy=true;let timer;
    const actual=Promise.resolve().then(()=>{check(job);return work();});job.pending.add(actual);
    actual.finally(()=>{job.pending.delete(actual);job.busy=false;}).catch(()=>{});
    const deadline=new Promise((_,reject)=>{timer=setTimer(()=>{reject(failure('VOICE_AUDIO_TIMEOUT'));void close(job);},timeout);timer?.unref?.();});
    try{const value=await Promise.race([actual,deadline]);check(job);progress(job);return value;}finally{clearTimer(timer);}
  }
  function protectFailure(job,error){void close(job);throw failure(publicError(error).code);}
  function getPreferences(owner){return {...(jobs.get(owner)?.preferences||{rate:1,volume:1,muted:false,voice:'',fallbackVoice:'',asrServiceId:'',ttsServiceId:''})};}
  function cloneAllowed(item){return item.kind!=='clone'||item.billingMode!=='postpay'||item.activated===true||item.activationConfirmed===true;}
  function voiceDto(item){return {id:voiceId(item.id),name:clean(v.text(item.name,400,1600,{line:true})),locale:v.text(item.locale||'zh-CN',32,128,{line:true}),gender:['male','female'].includes(item.gender)?item.gender:'unknown',engine:['qwen','doubao'].includes(item.engine)?item.engine:'qwen',kind:item.kind==='clone'?'clone':'system',...(typeof item.targetModel==='string'?{targetModel:v.text(item.targetModel,128,512,{line:true})}:{})};}
  function finalDto(value){
    const out={done:true};for(const key of ['engine','voice','spokenText'])if(typeof value?.[key]==='string')out[key]=clean(v.text(value[key],key==='spokenText'?16000:256,key==='spokenText'?64*1024:1024,{empty:true}));
    if(value?.fallback===true){out.fallback=true;out.notice='在线朗读暂不可用，已改用电脑备用声音。';}
    if(value?.code){Object.assign(out,publicError(value));}
    const usage=publicUsage(value?.usage);if(usage)out.usage=usage;return out;
  }
  async function binary(job,route,bytes,mime,compression,rawBytes,seq){
    check(job);route.assertCurrent();const header={t:'voice_audio',version:1,kind:'tts',to:route.from,reqId:route.reqId,voiceId:route.voiceId,agentEpoch:route.agentEpoch,requestId:job.id,seq,mime,compression,rawBytes};
    if(bytes.length<1||bytes.length>65536)throw failure('VOICE_AUDIO_LIMIT');
    if(await sendBinary(header,bytes)!==true)throw failure('VOICE_ONLINE_FAILED');check(job);route.assertCurrent();return {requestId:job.id,seq,done:false,binary:true,mime,compression,rawBytes};
  }
  async function read(job,input,route){
    if(job.busy||input.seq!==job.seq)throw failure('VOICE_REQUEST_INVALID');
    try{return await operation(job,async()=>{
      if(!job.wav&&!job.final){
        const packet=await online.readSynthesis(job.owner,{requestId:job.id,seq:job.coreSeq++});
        if(packet?.bytes instanceof Uint8Array)job.buffers.add(packet.bytes);if(packet?.audio?.bytes instanceof Uint8Array)job.buffers.add(packet.audio.bytes);check(job);
        if(packet?.done===true){
          job.final=finalDto(packet);
          if(packet.audio){if(job.bytes||packet.audio.mime!=='audio/wav'||!(packet.audio.bytes instanceof Uint8Array)||!packet.audio.bytes.length||packet.audio.bytes.length>MAX_AUDIO)throw failure('VOICE_AUDIO_LIMIT');job.wav=packet.audio.bytes;job.wavOffset=0;job.bytes=job.wav.length;}
        }else{
          if(packet?.done!==false||packet.mime!=='audio/mpeg'||!(packet.bytes instanceof Uint8Array)||!packet.bytes.length||packet.bytes.length>65536||job.bytes+packet.bytes.length>MAX_AUDIO)throw failure('VOICE_AUDIO_LIMIT');
          job.bytes+=packet.bytes.length;const result=await binary(job,route,packet.bytes,'audio/mpeg','none',packet.bytes.length,input.seq);packet.bytes.fill(0);job.buffers.delete(packet.bytes);job.seq++;return result;
        }
      }
      if(job.wav&&job.wavOffset<job.wav.length){
        const part=job.wav.subarray(job.wavOffset,Math.min(job.wavOffset+32768,job.wav.length)),encoded=await gzip(part);job.buffers.add(encoded);check(job);
        const result=await binary(job,route,encoded,'audio/wav','gzip',part.length,input.seq);job.wavOffset+=part.length;part.fill(0);encoded.fill(0);job.buffers.delete(encoded);job.seq++;return result;
      }
      return {requestId:job.id,seq:input.seq,...job.final};
    });}catch(error){return protectFailure(job,error);}
  }
  async function run(owner,action,input,route=validRoute(owner)){
    route.assertCurrent();validRoute(owner);
    if(action==='audio-services')return {items:services().map(s=>({id:serviceId(s.id),vendor:s.vendor,region:s.region||'cn',name:clean(s.vendor==='local-whisper'?'电脑本机 Whisper':({qwen:'千问',doubao:'豆包','openai-compatible':'兼容语音',minimax:'MiniMax',tencent:'腾讯云',xfyun:'讯飞'}[s.vendor]||'语音')+' · '+s.id),...capabilities(s)}))};
    if(action==='audio-voices'){
      service(input.serviceId,'tts');const values=await online.listVoices(input.serviceId);route.assertCurrent();if(!Array.isArray(values)||values.length>1024)throw failure('VOICE_ONLINE_FAILED');
      const items=values.filter(cloneAllowed).map(voiceDto),offset=input.offset||0;if(offset>items.length)invalid();return {items:items.slice(offset,offset+20),nextOffset:offset+20<items.length?offset+20:null};
    }
    if(action==='audio-cancel'){
      const job=jobs.get(owner);if(job?.id===input.requestId){await close(job);return {requestId:input.requestId,cancelled:true};}
      if(!used.get(owner)?.has(input.requestId))return {requestId:input.requestId,cancelled:false};
      const result=await online.cancel(owner,input);route.assertCurrent();return {requestId:input.requestId,cancelled:result?.cancelled===true};
    }
    if(action==='audio-asr-start'||action==='audio-tts-start'){
      const kind=action==='audio-asr-start'?'asr':'tts';
      const selected=kind==='asr'||!input.engine?service(input.serviceId,kind):null;
      if(kind==='tts'&&input.voice){const config=service(input.serviceId),clone=config.clonedVoices?.find(x=>x.id===input.voice);if(clone&&(clone.status!=='ready'||clone.billingMode==='postpay'&&!['activated','activation-approved'].includes(clone.billingStatus)))throw failure('VOICE_VOICE_UNAVAILABLE');}
      const job=begin(owner,input,kind,route);
      job.localAsr=kind==='asr'&&selected?.vendor==='local-whisper';
      try{return await operation(job,async()=>{
        assertStartAllowed();route.assertCurrent();
        if(kind==='tts'&&input.volume===0)throw failure('VOICE_MUTED');
        const result=await (kind==='asr'?online.startRecognition(owner,{requestId:input.requestId,serviceId:input.serviceId}):online.startSynthesis(owner,{requestId:input.requestId,...(input.engine?{engine:input.engine}:{serviceId:input.serviceId}),text:input.text,...(input.voice?{voice:input.voice}:{}),...(input.fastResponse!==undefined?{fastResponse:input.fastResponse}:{})}));check(job);
        const fallback=result?.fallback===true&&!job.localAsr;
        return kind==='asr'?{requestId:job.id,phase:'listening',fallback,...(fallback?{notice:'在线识别暂不可用，说完后将由电脑本机补转。'}:{})}:{requestId:job.id,mime:result?.mime==='audio/wav'?'audio/wav':'audio/mpeg',spokenText:clean(v.text(result.spokenText||'',16000,64*1024,{empty:true}))};
      });}catch(error){return protectFailure(job,error);}
    }
    if(action==='audio-asr-finish'){
      const job=find(owner,input.requestId,'asr');if(job.finishing||job.busy||!job.seq||input.lastSeq!==job.seq-1)throw failure('VOICE_REQUEST_INVALID');
      job.finishing=true;clearTimer(job.idleTimer);clearTimer(job.absoluteTimer);
      try{const result=await operation(job,async()=>{const value=await online.finishRecognition(owner,input);check(job);return {requestId:job.id,text:clean(v.text(value.text,16000,64*1024,{empty:true})),fallback:value.fallback===true&&!job.localAsr,...(publicUsage(value.usage)?{usage:publicUsage(value.usage)}:{})};},120000);release(job);return result;}
      catch(error){return protectFailure(job,error);}
    }
    if(action==='audio-tts-read'){const job=find(owner,input.requestId,'tts'),result=await read(job,input,route);if(result.done)release(job);return result;}
    invalid();
  }
  function parseHeader(raw,payload){
    if(!v.record(raw)||Buffer.byteLength(JSON.stringify(raw))>2048||!(payload instanceof Uint8Array)||!payload.length||payload.length>65536)invalid();
    const expected=['t','version','kind','reqId','voiceId','sessionToken','agentEpoch','requestId','seq','rawBytes','compression','codec','sampleRate','channels','last','source','from'];
    if(Object.keys(raw).length!==expected.length||Object.keys(raw).some(k=>!expected.includes(k))||raw.t!=='voice_audio'||raw.version!==1||raw.kind!=='asr'||raw.compression!=='gzip'||raw.codec!=='pcm_s16le'||raw.sampleRate!==16000||raw.channels!==1||typeof raw.last!=='boolean')invalid();
    v.id(raw.reqId);v.id(raw.requestId);integer(raw.seq,2999);integer(raw.rawBytes,32768,2);if(raw.rawBytes%2||!raw.last&&raw.rawBytes<3200)invalid();return raw;
  }
  async function dispatchBinary(raw,payload){
    let route,job,result;
    try{
      parseHeader(raw,payload);route=authorize(raw);route.assertCurrent();job=find(route.owner,raw.requestId,'asr');
      if(job.finishing||job.busy||job.last||raw.seq!==job.seq)throw failure('VOICE_REQUEST_INVALID');if(job.bytes+raw.rawBytes>MAX_PCM)throw failure('VOICE_AUDIO_LIMIT');
      result=await operation(job,async()=>{
        let decoded;try{decoded=await gunzip(payload,{maxOutputLength:32768});}catch{throw failure('VOICE_AUDIO_COMPRESSED');}
        if(decoded instanceof Uint8Array)job.buffers.add(decoded);check(job);
        if(!(decoded instanceof Uint8Array)||decoded.length!==raw.rawBytes)throw failure('VOICE_AUDIO_COMPRESSED');
        const value=await online.pushRecognition(job.owner,{requestId:job.id,seq:job.seq,bytes:decoded});check(job);decoded.fill(0);job.buffers.delete(decoded);
        job.bytes+=raw.rawBytes;job.seq++;job.last=raw.last;return {requestId:job.id,seq:raw.seq,accepted:true,...(value?.fallback&&!job.localAsr?{fallback:true}:{})};
      });
    }catch(error){
      if(job&&['VOICE_AUDIO_COMPRESSED','VOICE_AUDIO_LIMIT','VOICE_AUDIO_TIMEOUT','VOICE_ONLINE_FAILED','VOICE_AUDIO_CANCELLED'].includes(publicError(error).code))void close(job);
      result=null;const out={t:'voice_ack',reqId:raw?.reqId,voiceId:raw?.voiceId,agentEpoch:raw?.agentEpoch,ok:false,...publicError(error)};
      if(route)try{route.assertCurrent();send({...out,to:route.from});}catch{}return out;
    }
    const out={t:'voice_ack',to:route.from,reqId:raw.reqId,voiceId:route.voiceId,agentEpoch:route.agentEpoch,ok:true,result};try{route.assertCurrent();send(out);}catch{}return out;
  }
  function publish(owner,event){
    const job=jobs.get(owner);if(!job||job.kind!=='asr'||event?.requestId!==job.id)return false;
    try{check(job);const route=validRoute(owner),value={t:'voice_audio_text',to:route.from,voiceId:route.voiceId,agentEpoch:route.agentEpoch,requestId:job.id,text:clean(v.text(event.text,16000,64*1024,{empty:true})),final:event.final===true};
      if(Buffer.byteLength(JSON.stringify(value))>64*1024)return false;return send(value)!==false;}catch{return false;}
  }
  async function cleanupOwner(owner){const job=jobs.get(owner);if(job)return close(job);const pending=Promise.allSettled([Promise.resolve().then(()=>online.closeOwner(owner))]);closing.add(pending);try{await pending;}finally{closing.delete(pending);}}
  async function closeOwner(owner){await cleanupOwner(owner);used.delete(owner);return {closed:true};}
  async function cancelAll(){await Promise.allSettled([...new Set([...jobs.keys(),...used.keys()])].map(cleanupOwner));}
  async function dispose(){disposed=true;await cancelAll();await Promise.allSettled([...closing]);used.clear();}
  return {parseInput,run,dispatchBinary,publish,getPreferences,closeOwner,cancelAll,dispose,publicError,isRead:action=>READS.has(action)};
}
module.exports={createRemoteAudio,parseRemoteAudioInput:parseInput,publicRemoteAudioError:publicError};
