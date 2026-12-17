'use strict';
const {redactSecrets,prepareSpeech}=require('./safety');
const {safeStream}=require('./controller');
const {validateRecording}=require('./whisper');
const {validVoicePreferences}=require('./preferences');

const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MESSAGES={
  VOICE_AUDIO_ARGUMENT:'语音请求参数无效',VOICE_OWNER_INVALID:'语音窗口身份无效',VOICE_QUITTING:'应用正在退出，请稍后重新打开',
  VOICE_AUDIO_CLOSED:'语音服务已关闭',VOICE_BUSY:'此窗口已有语音任务，请先停止或等待完成',VOICE_AUDIO_CANCELLED:'已取消语音任务',
  VOICE_AUDIO_FAILED:'语音操作未完成，请检查设置后重试',VOICE_MUTED:'当前已静音，请先取消静音',VOICE_NO_SPEECH:'没有可朗读的内容',
  VOICE_WHISPER_UNAVAILABLE:'本机识别组件不可用，请检查应用安装',VOICE_MODEL_REQUIRED:'请先下载并校验本机识别模型',
  VOICE_DOWNLOAD_CONFIRM:'请先同意下载本机识别模型',VOICE_DOWNLOAD_BUSY:'模型正在另一个窗口下载，请查看进度',VOICE_DOWNLOAD_OWNER:'只能由发起下载的窗口取消',
  VOICE_MODEL_ERROR:'模型下载或校验未完成，请检查网络和缓存盘',VOICE_TIMEOUT:'语音操作超时，请稍后重试',VOICE_REALTIME_FAILED:'实时识别未完成，请检查麦克风权限后重试',
  VOICE_LIST_FAILED:'暂时无法读取朗读声音',VOICE_ENGINE_UNAVAILABLE:'未找到微软朗读组件',VOICE_NO_VOICES:'没有可用的中文声音，请在系统设置中下载中文声音',
  VOICE_NOT_AVAILABLE:'所选声音当前不可用，请重新选择',VOICE_SYNTHESIS_FAILED:'朗读生成失败，请检查中文声音或网络连接',
  VOICE_AUDIO_LIMIT:'生成的朗读音频超过8MB上限',VOICE_AUDIO_INVALID:'朗读组件没有生成有效音频',VOICE_STORAGE:'语音临时目录不可用',
  VOICE_RECOGNITION_ERROR:'本机识别失败，请检查模型和录音后重试',VOICE_CLEANUP_FAILED:'语音临时任务清理失败，请检查缓存盘权限',
  VOICE_PREFERENCES_INVALID:'语音设置无效，未保存',VOICE_PREFERENCES_STORAGE:'语音设置无法保存，请检查应用数据目录',
  VOICE_HOTKEY_CONFLICT:'这个快捷键被占用了，请换一个'
};
const failure=code=>Object.assign(new Error(MESSAGES[code]),{code});
function publicError(error){
  let code='VOICE_AUDIO_FAILED';
  try{if(['ABORT_ERR','VOICE_CANCELLED'].includes(error?.code))code='VOICE_AUDIO_CANCELLED';else if(typeof error?.code==='string'&&Object.hasOwn(MESSAGES,error.code))code=error.code;}catch{}
  return {error:MESSAGES[code],code};
}
const invalid=()=>{throw failure('VOICE_AUDIO_ARGUMENT');};
const record=value=>value&&typeof value==='object'&&!Array.isArray(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value));
const engine=value=>{if(!['edge','mac'].includes(value))invalid();return value;};
const voice=value=>{if(typeof value!=='string'||value.length>160||/[\x00-\x1f\x7f]/.test(value)||value.startsWith('-'))invalid();return value;};
const text=(value,max=16000)=>{if(typeof value!=='string'||!value.trim()||value.length>max||value.includes('\0'))invalid();return value;};
const requestId=value=>{if(typeof value!=='string'||!ID.test(value))invalid();return value;};
const ranged=(value,min,max)=>{if(!Number.isFinite(value)||value<min||value>max)invalid();return value;};
const bool=value=>{if(typeof value!=='boolean')invalid();return value;};
const validOwner=owner=>typeof owner==='string'&&/^desktop:[1-9]\d{0,15}$/.test(owner)&&Number.isSafeInteger(Number(owner.slice(8)));
const optional=(input,key,validate,otherwise)=>Object.hasOwn(input,key)&&input[key]!==undefined?validate(input[key]):otherwise;

function createVoiceAudioBridge({handle,getOwner,getSender,preferences,localAudio,whisper,download,whisperAvailable=()=>!!whisper,
  startRealtime,stopRealtime,beforeListen=async()=>{},getSecrets=()=>[],isQuitting=()=>false,claim=()=>()=>{},onPreferences=async()=>{}}={}){
  if([handle,getOwner,getSender,startRealtime,stopRealtime,beforeListen,getSecrets,isQuitting,claim,onPreferences].some(fn=>typeof fn!=='function')||
    !preferences?.get||!preferences?.set||!localAudio?.listVoices||!localAudio?.synthesize||!whisper?.transcribe||!download?.getState||!download?.start||!download?.cancel)throw failure('VOICE_AUDIO_ARGUMENT');
  const jobs=new Map(),metadata=new Map(),observers=new Set(),closing=new Map(),pending=new Set();let disposed=false,downloadJob=null;
  const track=promise=>{pending.add(promise);promise.then(()=>pending.delete(promise),()=>pending.delete(promise));return promise;};
  const prefs=()=>{const value=preferences.get();if(!validVoicePreferences(value))throw failure('VOICE_PREFERENCES_INVALID');return {...value};};
  const secrets=()=>{const value=getSecrets();if(!Array.isArray(value)||value.length>256||value.some(s=>typeof s!=='string'||s.length>16384))throw failure('VOICE_AUDIO_FAILED');return value;};
  const clean=value=>redactSecrets(value,secrets());
  function prepared(value){return prepareSpeech(clean(text(value)));}
  const audioState=owner=>{const job=jobs.get(owner);return job?{phase:job.cancelled?'cancelling':job.phase,...(job.requestId?{requestId:job.requestId}:{})}:{phase:'idle'};};
  function emit(owner,event){
    if(disposed||closing.has(owner)||!observers.has(owner))return;
    try{const sender=getSender(owner);if(sender&&!sender.isDestroyed?.())sender.send('voice-audio:event',event);}catch{}
  }
  const notify=owner=>emit(owner,{kind:'state',audio:audioState(owner)});
  function downloadState(state=download.getState()){
    const phases=['idle','checking','downloading','verifying','ready','cancelled','error'];
    if(!record(state)||!phases.includes(state.phase)||!Number.isSafeInteger(state.bytes)||state.bytes<0||!Number.isSafeInteger(state.total)||state.total<1||state.total>2*1024**3||state.bytes>state.total)throw failure('VOICE_MODEL_ERROR');
    return {phase:state.phase,bytes:state.bytes,total:state.total,...(state.phase==='error'?{error:MESSAGES.VOICE_MODEL_ERROR}:{})};
  }
  function downloadProgress(state){
    let value;try{value=downloadState(state);}catch{value={phase:'error',bytes:0,total:574041195,error:MESSAGES.VOICE_MODEL_ERROR};}
    for(const owner of observers)emit(owner,{kind:'download',state:value,canCancelDownload:downloadJob?.owner===owner&&!downloadJob.cancelled});
  }
  const available=()=>typeof whisperAvailable==='function'?whisperAvailable()===true:whisperAvailable===true;
  function status(owner){
    const known=['语音设置备份损坏，当前设置仍有效','语音设置缺失或损坏，已恢复有效备份','语音设置及备份无法读取，已恢复安全默认值；自动发送已关闭，声音打断已打开','已为你打开「声音打断朗读」，可在语音设置里关闭'];
    const warning=preferences.getWarning?.();
    return {preferences:prefs(),warning:warning?(known.includes(warning)?warning:'语音设置需要检查'):null,whisperAvailable:available(),download:downloadState(),canCancelDownload:downloadJob?.owner===owner&&!downloadJob.cancelled||false,audio:audioState(owner)};
  }
  const current=job=>!disposed&&!closing.has(job.owner)&&jobs.get(job.owner)===job&&!job.cancelled;
  const check=job=>{if(!current(job))throw failure('VOICE_AUDIO_CANCELLED');};
  function finish(job){if(jobs.get(job.owner)===job)jobs.delete(job.owner);job.release?.();notify(job.owner);}
  function begin(owner,kind,id,phase){
    if(jobs.has(owner))throw failure('VOICE_BUSY');
    const job={owner,kind,requestId:id,phase,abort:new AbortController(),cancelled:false,release:claim(owner)};jobs.set(owner,job);return job;
  }
  function run(owner,kind,id,phase,work,cleanup=()=>{}){
    const job=begin(owner,kind,id,phase);
    job.promise=track(Promise.resolve().then(async()=>{check(job);notify(owner);const value=await work(job.abort.signal);check(job);return value;}).catch(error=>{
      if(!current(job)&&publicError(error).code!=='VOICE_CLEANUP_FAILED')throw failure('VOICE_AUDIO_CANCELLED');throw error;
    }).finally(()=>{try{cleanup();}finally{finish(job);}}));
    return job.promise;
  }
  function readMetadata(owner,work){
    if(metadata.has(owner))throw failure('VOICE_BUSY');
    const job={owner,abort:new AbortController(),cancelled:false};metadata.set(owner,job);
    const active=()=>!disposed&&!closing.has(owner)&&metadata.get(owner)===job&&!job.cancelled;
    const checkMetadata=()=>{if(!active())throw failure('VOICE_AUDIO_CANCELLED');};
    job.promise=track(Promise.resolve().then(async()=>{checkMetadata();const value=await work(job.abort.signal);checkMetadata();return value;}).catch(error=>{
      if(!active()&&publicError(error).code!=='VOICE_CLEANUP_FAILED')throw failure('VOICE_AUDIO_CANCELLED');throw error;
    }).finally(()=>{if(metadata.get(owner)===job)metadata.delete(owner);}));
    return job.promise;
  }
  function finishRealtime(job){if(job.finished)return;job.finished=true;finish(job);job.resolveDone();}
  // 10.4 快捷键事务：提交点 commit()（原子写偏好）交给偏好回调，在「新键已保留、旧键未释放」的
  // 窗口内执行；新键被占在提交前抛 VOICE_HOTKEY_CONFLICT（偏好与按键原状），写失败由快捷键管理器
  // 注销保留的新键（旧键原状）。同键重复提交是无操作。请求串行化：并发改动依次生效。
  const HOTKEY_KEYS=['shortcut','shortcutEnabled'];
  let preferenceQueue=Promise.resolve();
  function preferenceTransaction(patch){
    const run=async()=>{
      const previous=prefs();
      const hotkeyChanged=HOTKEY_KEYS.some(key=>Object.hasOwn(patch,key)&&patch[key]!==previous[key]);
      const effectsPatch={...patch};
      if(!hotkeyChanged)for(const key of HOTKEY_KEYS)delete effectsPatch[key];
      const desired={...previous,...patch};
      let value=null;
      const commit=()=>{
        const committed=preferences.set(patch);
        if(!validVoicePreferences(committed))throw failure('VOICE_PREFERENCES_INVALID');
        if(committed.muted)for(const job of jobs.values())if(job.kind==='synthesize')cancelJob(job);
        value={...committed};
        return {...value};
      };
      await onPreferences({...desired},effectsPatch,{commit});
      if(!value)commit(); // 兼容未实现 commit 契约的旧回调
      return {...value};
    };
    const result=preferenceQueue.then(run,run);
    preferenceQueue=result.then(()=>{},()=>{});
    return result;
  }
  function stopReal(job,cancel=false){
    if(cancel){job.cancelled=true;job.abort.abort();}
    job.phase=cancel?'cancelling':'stopping';notify(job.owner);
    if(job.stopPromise){
      if(cancel&&!job.stopCancelled){job.stopCancelled=true;if(job.started&&!job.forcePromise)job.forcePromise=track(Promise.resolve().then(()=>stopRealtime(job.owner,{cancel:true})));}
      return job.stopPromise;
    }
    job.stopCancelled=cancel||job.cancelled;
    job.stopPromise=track(Promise.resolve().then(async()=>{
      try{
        await job.promise.catch(()=>{});
        const result=job.started?await stopRealtime(job.owner,{cancel:job.stopCancelled}):null;
        let finalText='';
        if(!job.cancelled&&result?.text!==undefined){if(typeof result.text!=='string'||result.text.length>32768)throw failure('VOICE_REALTIME_FAILED');finalText=clean(result.text);if(finalText.length>32768)throw failure('VOICE_REALTIME_FAILED');}
        return {requestId:job.requestId,phase:'idle',text:finalText};
      }catch(error){job.cleanupFailed=true;throw error;}
      finally{if(job.forcePromise)await job.forcePromise.catch(()=>{job.cleanupFailed=true;});finishRealtime(job);}
    }));
    return job.stopPromise;
  }
  function realtime(owner,id){
    const job=begin(owner,'realtime',id,'starting');job.done=track(new Promise(resolve=>{job.resolveDone=resolve;}));
    const onEvent=event=>{
      if(!current(job)||!record(event))return;
      try{
        if(event.type==='level')return;
        if(event.type==='error')throw failure('VOICE_REALTIME_FAILED');
        if(!['ready','partial','final','end'].includes(event.type))return;
        let value={kind:'realtime',requestId:id,type:event.type};
        if(['partial','final'].includes(event.type)){
          if(typeof event.text!=='string'||event.text.length>32768)throw failure('VOICE_REALTIME_FAILED');
          value.text=event.type==='partial'?safeStream(event.text,secrets()):clean(event.text);if(value.text.length>32768)throw failure('VOICE_REALTIME_FAILED');
        }
        emit(owner,value);
        if(event.type==='end'){
          job.ended=true;
          Promise.resolve(job.promise).catch(()=>{}).then(()=>job.stopPromise?.catch(()=>{})).then(()=>finishRealtime(job));
        }
      }catch{emit(owner,{kind:'realtime',requestId:id,type:'error',...publicError(failure('VOICE_REALTIME_FAILED'))});stopReal(job,true).catch(()=>{});}
    };
    job.promise=Promise.resolve().then(async()=>{
      check(job);notify(owner);await beforeListen(owner);check(job);
      job.started=true;const started=await startRealtime(owner,onEvent);check(job);
      if(started===false)throw failure('VOICE_REALTIME_FAILED');
      job.phase=job.ended?'idle':'listening';notify(owner);return {requestId:id,phase:job.phase};
    });
    job.promise.catch(()=>{stopReal(job,true).catch(()=>{});});
    return job.promise;
  }
  function cancelJob(job){
    if(!job)return false;job.cancelled=true;job.abort.abort();notify(job.owner);
    if(job.kind==='realtime')stopReal(job,true).catch(()=>{});
    return true;
  }
  function cancelDownload(job){
    if(job.cancelPromise)return job.cancelPromise;
    job.cancelled=true;
    job.cancelPromise=track(Promise.resolve().then(async()=>{try{await download.cancel();}finally{await job.promise.catch(()=>{});}return downloadState();}));return job.cancelPromise;
  }
  function startDownload(owner,input){
    if(input.confirmed!==true)throw failure('VOICE_DOWNLOAD_CONFIRM');
    const restart=optional(input,'restart',bool,false);
    if(downloadJob){if(downloadJob.owner!==owner)throw failure('VOICE_DOWNLOAD_BUSY');return downloadJob.promise;}
    if(['downloading','verifying'].includes(downloadState().phase))throw failure('VOICE_DOWNLOAD_BUSY');
    const job={owner,cancelled:false};downloadJob=job;
    job.promise=track(Promise.resolve().then(async()=>{
      if(job.cancelled||disposed||closing.has(owner))throw failure('VOICE_AUDIO_CANCELLED');
      const state=await download.start({confirmed:true,restart});if(job.cancelled)throw failure('VOICE_AUDIO_CANCELLED');return downloadState(state);
    }).finally(()=>{if(downloadJob===job)downloadJob=null;}));return job.promise;
  }
  function closeOwner(owner){
    if(!validOwner(owner))return Promise.resolve(publicError(failure('VOICE_OWNER_INVALID')));
    if(closing.has(owner))return closing.get(owner);
    observers.delete(owner);const job=jobs.get(owner);cancelJob(job);
    const waits=[];if(job)waits.push(job.kind==='realtime'?job.done:job.promise);
    const lookup=metadata.get(owner);if(lookup){lookup.cancelled=true;lookup.abort.abort();waits.push(lookup.promise);}
    if(downloadJob?.owner===owner)waits.push(cancelDownload(downloadJob));
    const result=Promise.allSettled(waits).then(results=>({closed:true,...(job?.cleanupFailed||results.some(r=>r.status==='rejected'&&publicError(r.reason).code!=='VOICE_AUDIO_CANCELLED')?publicError(failure('VOICE_CLEANUP_FAILED')):{})})).finally(()=>closing.delete(owner));
    closing.set(owner,result);return result;
  }
  let disposal;
  function dispose(){
    if(disposal)return disposal;disposed=true;
    disposal=(async()=>{
      const owners=new Set([...observers,...jobs.keys(),...metadata.keys(),...(downloadJob?[downloadJob.owner]:[])]);
      const results=await Promise.allSettled([...owners].map(closeOwner));
      const failed=results.some(result=>result.status==='rejected'||result.value?.code==='VOICE_CLEANUP_FAILED');
      while(pending.size)await Promise.allSettled([...pending]);observers.clear();
      return {closed:true,...(failed?publicError(failure('VOICE_CLEANUP_FAILED')):{})};
    })();return disposal;
  }

  const routes={
    status:owner=>status(owner),
    preferences:async(owner,input)=>{
      if(!Object.hasOwn(input,'patch'))return prefs();
      if(!record(input.patch))invalid();
      return preferenceTransaction(input.patch);
    },
    prepare:(_owner,input)=>({sentences:prepared(input.text)}),
    voices:(owner,input)=>{
      const selected=engine(input.engine);
      return readMetadata(owner,async signal=>{
        const result=await localAudio.listVoices(selected,{signal});
        if(!Array.isArray(result)||result.length>512)throw failure('VOICE_LIST_FAILED');
        return result.map(item=>{
          if(!record(item)||!item.id||!item.name||item.engine!==selected||typeof item.locale!=='string'||item.locale.length>64||!/^((?:zh|yue)[-_])[A-Za-z0-9_-]+$/i.test(item.locale)||!['male','female','unknown'].includes(item.gender))throw failure('VOICE_LIST_FAILED');
          voice(item.id);voice(item.name);return {id:clean(item.id),name:clean(item.name),locale:item.locale,gender:item.gender,engine:selected};
        });
      });
    },
    synthesize:(owner,input)=>{
      const id=requestId(input.requestId),value=prefs();if(value.muted)throw failure('VOICE_MUTED');
      const sentences=prepared(input.text);if(!sentences.length)throw failure('VOICE_NO_SPEECH');
      const spokenText=sentences.join(''),options={text:spokenText,engine:optional(input,'engine',engine,value.engine),voice:optional(input,'voice',voice,value.voice)||undefined,
        fallbackVoice:optional(input,'fallbackVoice',voice,value.fallbackVoice)||undefined,rate:optional(input,'rate',v=>ranged(v,0.5,2),value.rate),volume:optional(input,'volume',v=>ranged(v,0,1),value.volume),fastResponse:optional(input,'fastResponse',bool,false)};
      return run(owner,'synthesize',id,'synthesizing',async signal=>{
        const audio=await localAudio.synthesize({...options,signal});
        if(!record(audio)||!(audio.bytes instanceof Uint8Array)||audio.bytes.byteLength<3||audio.bytes.byteLength>8*1024*1024||!['audio/wav','audio/mpeg'].includes(audio.mime)||!['edge','mac'].includes(audio.engine)||!audio.voice)throw failure('VOICE_AUDIO_INVALID');
        voice(audio.voice);if(prefs().muted)throw failure('VOICE_AUDIO_CANCELLED');
        const fallback=audio.usedFallback===true;
        return {requestId:id,bytes:Uint8Array.from(audio.bytes),mime:audio.mime,voice:clean(audio.voice),engine:audio.engine,fallback,spokenText:clean(spokenText),
          ...(fallback?{notice:options.fastResponse&&options.engine==='edge'&&audio.fallbackReason==='timeout'?'微软朗读等待超过 2 秒，已使用 Mac 中文声音。':options.engine==='edge'?'微软朗读暂不可用，已使用 Mac 中文声音。':'所选 Mac 声音暂不可用，已使用备用中文声音。'}:{})};
      });
    },
    transcribe:(owner,input)=>{
      const id=requestId(input.requestId);try{validateRecording(input.audio);}catch{invalid();}
      if(!available())throw failure('VOICE_WHISPER_UNAVAILABLE');
      if(jobs.has(owner))throw failure('VOICE_BUSY');
      const audio=Buffer.from(input.audio);
      return run(owner,'transcribe',id,'transcribing',async signal=>{
        const result=await whisper.transcribe({audio,signal});if(typeof result!=='string'||result.length>32768)throw failure('VOICE_RECOGNITION_ERROR');const text=clean(result);if(text.length>32768)throw failure('VOICE_RECOGNITION_ERROR');return {requestId:id,text};
      },()=>audio.fill(0));
    },
    cancel:async(owner,input)=>{
      const id=optional(input,'requestId',requestId,undefined),job=jobs.get(owner);
      if(id!==undefined&&job?.requestId!==id)return {cancelled:false};
      const cancelled=cancelJob(job);
      // The ID-specific path is used before switching a failed online capture to Whisper.
      if(id!==undefined&&job)await Promise.allSettled([job.kind==='realtime'?job.done:job.promise]);
      return {cancelled};
    },
    download:startDownload,
    'download-cancel':owner=>{if(!downloadJob)return downloadState();if(downloadJob.owner!==owner)throw failure('VOICE_DOWNLOAD_OWNER');return cancelDownload(downloadJob);},
    'realtime-start':(owner,input)=>realtime(owner,requestId(input.requestId)),
    'realtime-stop':(owner,input)=>{const cancel=optional(input,'cancel',bool,false),job=jobs.get(owner);if(!job)return {phase:'idle',text:''};if(job.kind!=='realtime')throw failure('VOICE_BUSY');return stopReal(job,cancel);}
  };
  for(const [name,action] of Object.entries(routes))handle('voice-audio:'+name,async(event,payload)=>{
    try{
      const owner=getOwner(event);if(!validOwner(owner))throw failure('VOICE_OWNER_INVALID');
      const input=payload===undefined?{}:payload;if(!record(input)||Object.hasOwn(input,'owner'))invalid();
      const readOnly=['status','prepare'].includes(name)||(name==='preferences'&&!Object.hasOwn(input,'patch'));
      const cleanup=['cancel','download-cancel','realtime-stop'].includes(name);
      if(!readOnly&&!cleanup){if(disposed||closing.has(owner))throw failure('VOICE_AUDIO_CLOSED');if(isQuitting())throw failure('VOICE_QUITTING');}
      if(!disposed&&!closing.has(owner))observers.add(owner);
      return await action(owner,input);
    }catch(error){return publicError(error);}
  });
  return {closeOwner,dispose,downloadProgress};
}
module.exports={createVoiceAudioBridge};
