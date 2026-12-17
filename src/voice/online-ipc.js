'use strict';
const {publicServices,applyServicePatch}=require('./service-config'),{redactSecrets}=require('./safety');
const {createHash}=require('node:crypto');
const MESSAGES={VOICE_ONLINE_FAILED:'在线语音暂不可用，请检查设置或网络',VOICE_REQUEST_INVALID:'在线语音请求无效',VOICE_BUSY:'有语音任务正在处理，请先停止或等待完成',VOICE_SERVICES_INVALID:'语音服务设置无效，未保存',VOICE_SERVICE_UNAVAILABLE:'请先配置并启用在线语音服务',VOICE_AUDIO_CANCELLED:'已取消语音任务',VOICE_LOCAL_FALLBACK_FAILED:'在线识别和本机补转都未完成，请检查模型或重新使用 Mac 录入',VOICE_AUDIO_LIMIT:'语音数据超过大小或时长上限',VOICE_MUTED:'当前朗读已静音',VOICE_VOICE_UNAVAILABLE:'所选音色尚不可用',VOICE_ACTIVATION_REQUIRED:'此音色首次使用可能收取激活费用，请先确认',VOICE_DELETE_UNSUPPORTED:'豆包当前接口尚未提供可核实的平台删除方法，请到官方控制台处理；此处保留音色记录',VOICE_OPERATION_UNKNOWN:'平台操作结果待确认，请先刷新查询，不要重复创建或删除',VOICE_CLONE_CONSENT:'请先确认声音属于本人或已获授权，并同意上传与相关费用',VOICE_CLONE_LIMIT:'音色或操作记录达到上限，请先处理已有记录',VOICE_CLONE_STORAGE:'无法安全保存音色操作记录',VOICE_CONFIG_PENDING:'此服务仍有待确认的音色操作，不能删除或切换所属账号范围'};
Object.assign(MESSAGES,{
  VOICE_CLONE_REMOVED:'这个音色已经移除了',
  VOICE_CLONE_ARGUMENT:'复刻音色参数或授权无效',VOICE_CLONE_UNAVAILABLE:'语音服务当前不可用，请检查配置',VOICE_CLONE_BUSY:'此服务正在处理音色，请稍后再试',
  VOICE_CLONE_UNKNOWN:'音色操作结果尚未确认，请先刷新状态，不要重复创建或删除',VOICE_CLONE_CANCELLED:'已取消音色操作',VOICE_CLONE_ACTIVATION:'此音色尚不符合激活确认条件，请先刷新状态',
  VOICE_CONFIG_CHANGED:'语音服务已在其他窗口或操作中更新，请刷新后重新检查再保存',
  VOICE_PREVIEW_UNAVAILABLE:'此音色暂未提供可用的训练试听，请刷新状态后重试'
});
const fail=code=>Object.assign(new Error(MESSAGES[code]||MESSAGES.VOICE_ONLINE_FAILED),{code});
const record=v=>v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const requestId=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
function registerOnlineVoiceIpc({handle,getOwner,getHelpers,saveHelpers,online,clones,searchConfig,getSecrets=()=>[],onConfig=async()=>{},onCancelAudio=async()=>{},openLink,claim=()=>()=>{},isQuitting=()=>false,beforeListen=async()=>{}}={}){
  const operations=new Map(),closing=new Map(),preparing=new Map();let disposed=false,saving=false,cancellingAudio=0;
  function assertAudioStartAllowed(){if(disposed||isQuitting())throw fail('VOICE_AUDIO_CANCELLED');if(saving||cancellingAudio)throw fail('VOICE_BUSY');}
  function safe(value,depth=0){if(depth>12)throw fail('VOICE_ONLINE_FAILED');if(typeof value==='string')return redactSecrets(value,getSecrets());if(value instanceof Uint8Array)return value;if(Array.isArray(value))return value.map(v=>safe(v,depth+1));if(record(value))return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,k==='baseRevision'&&/^[0-9a-f]{64}$/.test(v)?v:safe(v,depth+1)]));return value;}
  const settings=()=>getHelpers().voiceServices;
  const revision=value=>createHash('sha256').update(JSON.stringify(value??null)).digest('hex');
  const snapshot=value=>({...publicServices(value),baseRevision:revision(value)});
  function checkRevision(expected,value){if(typeof expected!=='string'||!/^[0-9a-f]{64}$/.test(expected)||expected!==revision(value))throw fail('VOICE_CONFIG_CHANGED');}
  function rawService(id){const item=settings()?.services.find(v=>v.id===id);if(!item)throw fail('VOICE_SERVICE_UNAVAILABLE');return item;}
  function error(value){const code=Object.hasOwn(MESSAGES,value?.code)?value.code:'VOICE_ONLINE_FAILED';return {error:MESSAGES[code],code};}
  function preservePending(old,next){
    for(const service of old?.services||[]){
      if(!clones.list(service.id).operations.some(v=>['pending','unknown'].includes(v.status)))continue;
      const replacement=next.services.find(v=>v.id===service.id);
      if(!replacement||['vendor','region','workspaceId','projectName'].some(k=>service[k]!==replacement[k])||['mode','appId','apiKey','accessToken'].some(k=>service.auth[k]!==replacement.auth[k]))throw fail('VOICE_CONFIG_PENDING');
    }
  }
  function save(owner,input){
    if(saving||operations.size)throw fail('VOICE_BUSY');const job={owner,cancelled:false};saving=job;
    job.promise=(async()=>{
      // Validate before interrupting, then re-read immediately before the atomic write.
      const {expectedRevision,...patch}=input;let previous=settings();checkRevision(expectedRevision,previous);
      let next=applyServicePatch(previous,patch);preservePending(previous,next);await cancelAudio();
      if(job.cancelled||disposed||isQuitting())throw fail('VOICE_AUDIO_CANCELLED');
      const helpers=getHelpers(),old=helpers.voiceServices;checkRevision(expectedRevision,old);next=applyServicePatch(old,patch);preservePending(old,next);
      saveHelpers({...helpers,voiceServices:next});let warning;
      try{await onConfig(old,next);}catch{warning='服务已保存，但默认声音设置未切换，请重新选择。';}
      return {...snapshot(next),...(warning?{warning}:{})};
    })().finally(()=>{if(saving===job)saving=false;});
    return job.promise;
  }
  async function cloneJob(owner,method,input){
    if(operations.has(owner)||saving||(method==='confirmActivation'?operations.size>0:[...operations.values()].some(job=>job.method==='confirmActivation')))throw fail('VOICE_BUSY');
    const release=claim(owner),abort=new AbortController(),job={abort,release,method};operations.set(owner,job);
    let result;
    const clearPreview=()=>{if(method==='preview'&&result?.bytes instanceof Uint8Array)result.bytes.fill(0);};
    job.promise=Promise.resolve().then(async()=>{
      if(abort.signal.aborted)throw fail('VOICE_AUDIO_CANCELLED');if(method==='preview')assertAudioStartAllowed();
      result=await clones[method]({...input,signal:abort.signal});
      if(method==='preview'){
        if(abort.signal.aborted||disposed||closing.has(owner)||isQuitting())throw fail('VOICE_AUDIO_CANCELLED');
        if(!(result?.bytes instanceof Uint8Array)||!result.bytes.length||result.bytes.length>8*1024*1024||!['audio/mpeg','audio/wav'].includes(result.mime)||result.engine!=='doubao'||result.voice!==input.id)throw fail('VOICE_PREVIEW_UNAVAILABLE');
        return {bytes:result.bytes,mime:result.mime,engine:'doubao',voice:result.voice};
      }
      return result;
    }).catch(error=>{clearPreview();throw error;}).finally(()=>{if(operations.get(owner)===job)operations.delete(owner);try{release();}catch(error){clearPreview();throw error;}});
    return job.promise;
  }
  function startRecognition(owner,input){
    if(!requestId(input.requestId))throw fail('VOICE_REQUEST_INVALID');
    if(preparing.has(owner)||preparing.size>=8)throw fail('VOICE_BUSY');
    const job={cancelled:false,requestId:input.requestId};preparing.set(owner,job);
    job.promise=(async()=>{
      await beforeListen(owner);
      if(job.cancelled||disposed||closing.has(owner)||isQuitting())throw fail('VOICE_AUDIO_CANCELLED');
      if(saving||cancellingAudio)throw fail('VOICE_BUSY');
      preparing.delete(owner);
      return online.startRecognition(owner,input);
    })().finally(()=>{if(preparing.get(owner)===job)preparing.delete(owner);});
    return job.promise;
  }
  async function cancelRequest(owner,input){
    if(!requestId(input.requestId))throw fail('VOICE_REQUEST_INVALID');
    const job=preparing.get(owner);
    if(job?.requestId!==input.requestId)return online.cancel(owner,input);
    job.cancelled=true;await job.promise.catch(()=>{});return {requestId:input.requestId,cancelled:true};
  }
  const routes={
    'search-settings':{keys:[],read:true,run:()=>{if(!searchConfig)throw fail('VOICE_REQUEST_INVALID');return searchConfig.public();}},
    'search-save':{keys:['enabled','vendor','apiKey','clearKey'],run:(_owner,input)=>{if(!searchConfig)throw fail('VOICE_REQUEST_INVALID');return searchConfig.set(input);}},
    services:{keys:[],read:true,run:()=>snapshot(settings())},
    'save-services':{keys:['version','services','expectedRevision'],run:save},
    voices:{keys:['serviceId'],read:true,run:(_owner,input)=>online.listVoices(input.serviceId)},
    'asr-start':{keys:['requestId','serviceId'],start:true,run:startRecognition},
    'asr-chunk':{keys:['requestId','seq','bytes'],run:(owner,input)=>online.pushRecognition(owner,input)},
    'asr-finish':{keys:['requestId','lastSeq'],run:(owner,input)=>online.finishRecognition(owner,input)},
    'tts-start':{keys:['requestId','text','serviceId','voice','fastResponse'],start:true,run:(owner,input)=>{if(Object.hasOwn(input,'fastResponse')&&typeof input.fastResponse!=='boolean')throw fail('VOICE_REQUEST_INVALID');return online.startSynthesis(owner,input);}},
    'tts-read':{keys:['requestId','seq'],run:(owner,input)=>online.readSynthesis(owner,input)},
    cancel:{keys:['requestId'],cleanup:true,run:(owner,input)=>Object.hasOwn(input,'requestId')?cancelRequest(owner,input):closeOwner(owner)},
    'clone-list':{keys:['serviceId'],read:true,run:(_owner,input)=>clones.list(input.serviceId)},
    'clone-create':{keys:['serviceId','audio','consent','uploadConsent','chargesAccepted','name','billingMode','speakerId','targetModel'],run:(owner,input)=>{
      if(input.consent!==true||input.uploadConsent!==true||input.chargesAccepted!==true)throw fail('VOICE_CLONE_CONSENT');
      if(!(input.audio instanceof Uint8Array)||!input.audio.length||input.audio.length>10*1024*1024)throw fail('VOICE_AUDIO_LIMIT');return cloneJob(owner,'create',input);
    }},
    'clone-refresh':{keys:['serviceId','id','operationId'],run:(owner,input)=>cloneJob(owner,'refresh',input)},
    'clone-preview':{keys:['serviceId','id'],audio:true,start:true,run:(owner,input)=>cloneJob(owner,'preview',input)},
    'clone-remove':{keys:['serviceId','id','confirmed','localOnly'],run:(owner,input)=>{
      for(const key of ['confirmed','localOnly'])if(Object.hasOwn(input,key)&&typeof input[key]!=='boolean')throw fail('VOICE_REQUEST_INVALID');
      return cloneJob(owner,'remove',input);
    }},
    'clone-activate':{keys:['serviceId','id','confirmed'],run:(owner,input)=>cloneJob(owner,'confirmActivation',input)},
    console:{keys:['serviceId','purpose'],read:true,run:async(_owner,input)=>{
      const vendor=rawService(input.serviceId).vendor;
      if(['openai-compatible','minimax','tencent','xfyun'].includes(vendor))throw fail('VOICE_REQUEST_INVALID');
      const link=vendor==='qwen'?'https://help.aliyun.com/zh/model-studio/model-usage-statistics':input.purpose==='voices'?'https://console.volcengine.com/speech/new/voices':'https://docs.volcengine.com/docs/DoubaoVoice/console-guidance?lang=zh';
      await openLink(link);return true;
    }}
  };
  for(const [name,route] of Object.entries(routes))handle('voice-online:'+name,async(event,payload)=>{
    let result;
    try{
      const owner=getOwner(event),input=payload===undefined?{}:payload;
      if(typeof owner!=='string'||!/^desktop:[1-9]\d{0,15}$/.test(owner)||!record(input)||Object.keys(input).some(key=>!route.keys.includes(key)))throw fail('VOICE_REQUEST_INVALID');
      if(!route.read&&!route.cleanup&&(disposed||closing.has(owner)||isQuitting()))throw fail('VOICE_AUDIO_CANCELLED');
      if(route.start&&(saving||cancellingAudio))throw fail('VOICE_BUSY');
      result=await route.run(owner,input);return safe(result);
    }catch(e){if(route.audio&&result?.bytes instanceof Uint8Array)result.bytes.fill(0);return error(e);}
  });
  async function cancelAudio({ownerPrefix}={}){
    cancellingAudio++;
    try{
      for(const job of preparing.values())job.cancelled=true;
      const previews=[...operations].filter(([owner,job])=>job.method==='preview'&&(ownerPrefix===undefined||owner.startsWith(ownerPrefix))).map(([,job])=>job);
      for(const job of previews)job.abort.abort();
      await Promise.allSettled([Promise.resolve().then(()=>online.cancelAll({ownerPrefix})),Promise.resolve().then(()=>onCancelAudio({ownerPrefix})),
        ...[...preparing.values()].map(job=>job.promise),...previews.map(job=>job.promise)]);
    }
    finally{cancellingAudio--;}
  }
  function closeOwner(owner){
    if(closing.has(owner))return closing.get(owner);const job=operations.get(owner),listening=preparing.get(owner),saveJob=saving?.owner===owner?saving:null;job?.abort.abort();if(listening)listening.cancelled=true;if(saveJob)saveJob.cancelled=true;
    const result=Promise.allSettled([online.closeOwner(owner),job?.promise,listening?.promise,saveJob?.promise]).then(results=>({closed:true,...(results[0].status==='rejected'?error(fail('VOICE_ONLINE_FAILED')):{})})).finally(()=>closing.delete(owner));closing.set(owner,result);return result;
  }
  async function dispose(){disposed=true;await Promise.allSettled([...new Set([...operations.keys(),...preparing.keys(),...(saving?[saving.owner]:[])])].map(closeOwner));await cancelAudio();}
  return {closeOwner,cancelAudio,dispose,assertAudioStartAllowed};
}
module.exports={registerOnlineVoiceIpc};
