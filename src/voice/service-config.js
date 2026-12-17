'use strict';

// Private helpers.voiceServices boundary. No I/O or provider requests belong here.
// Fixed model/region evidence: docs/voice/{qwen,doubao}-sources.md (2026-10-27).
const MAX_SERVICES=8,MAX_VOICES=100;
const QWEN_TTS=new Set(['qwen-audio-3.1-tts-flash','qwen-audio-3.1-tts-plus','qwen-audio-3.0-tts-flash','qwen-audio-3.0-tts-plus']);
const SERVICE_KEYS=['id','vendor','enabled','region','workspaceId','projectName','baseUrl','auth','asrModel','asrResourceId','ttsModel','ttsVoice','clonedVoices'];
const PATCH_KEYS=SERVICE_KEYS.filter(key=>key!=='clonedVoices').concat('clearCredentials');
const CLONE_KEYS=['id','name','targetModel','status','billingMode','billingStatus'];
const STATUS=new Set(['deploying','ready','failed','unknown']);
const BILLING_STATUS=new Set(['unactivated','activation-approved','activated','unknown']);
const has=(value,key)=>Object.hasOwn(value,key);
const invalid=()=>Object.assign(new Error('语音服务设置无效，未保存'),{code:'VOICE_SERVICES_INVALID'});
function object(value,allowed,required=[]){
  if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return false;
  const keys=Reflect.ownKeys(value);
  return keys.every(key=>{const descriptor=Object.getOwnPropertyDescriptor(value,key);return typeof key==='string'&&allowed.includes(key)&&has(descriptor,'value')&&descriptor.enumerable;})&&required.every(key=>has(value,key));
}
function array(value,max){
  if(!Array.isArray(value)||![Array.prototype,null].includes(Object.getPrototypeOf(value))||value.length>max||Reflect.ownKeys(value).length!==value.length+1)return false;
  for(let index=0;index<value.length;index++){const descriptor=Object.getOwnPropertyDescriptor(value,String(index));if(!descriptor||!has(descriptor,'value')||!descriptor.enumerable)return false;}
  return true;
}
const serviceId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value)&&!['__proto__','prototype','constructor'].includes(value);
const voiceId=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,255}$/.test(value);
const secret=value=>typeof value==='string'&&value.length>=1&&value.length<=4096&&/^[\x21-\x7e]+$/.test(value);
const label=value=>typeof value==='string'&&value.trim().length>0&&value.length<=80&&!/[\x00-\x1f\x7f]/.test(value);
const workspace=value=>typeof value==='string'&&/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(value);
const project=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
function authFields(mode){return mode==='api-key'?['apiKey']:mode==='app-token'?['appId','accessToken']:mode==='tencent-secret'?['secretId','secretKey']:mode==='xfyun-key'?['appId','apiKey','apiSecret']:null;}
function hasCredentials(auth){const fields=authFields(auth.mode);return !!fields&&fields.every(key=>has(auth,key)&&secret(auth[key]));}
function validAuth(auth,vendor,enabled){
  if(!object(auth,['mode','apiKey','appId','accessToken','secretId','secretKey','apiSecret'],['mode']))return false;
  const fields=authFields(auth.mode);if(!fields||['qwen','openai-compatible','minimax'].includes(vendor)&&auth.mode!=='api-key'||vendor==='tencent'&&auth.mode!=='tencent-secret'||vendor!=='tencent'&&auth.mode==='tencent-secret'||vendor==='xfyun'&&auth.mode!=='xfyun-key'||vendor!=='xfyun'&&auth.mode==='xfyun-key'||auth.mode==='xfyun-key'&&has(auth,'apiKey')&&/["\\]/.test(auth.apiKey))return false;
  if(Object.keys(auth).some(key=>key!=='mode'&&(!fields.includes(key)||!secret(auth[key]))))return false;
  return !enabled||hasCredentials(auth);
}
function validClone(value,service){
  if(!object(value,CLONE_KEYS,['id','targetModel','status','billingMode','billingStatus'])||!voiceId(value.id)||
    has(value,'name')&&!label(value.name)||!STATUS.has(value.status)||!BILLING_STATUS.has(value.billingStatus))return false;
  if(service.vendor==='qwen')return QWEN_TTS.has(value.targetModel)&&value.billingMode==='standard'&&value.billingStatus==='unknown'&&
    !(service.region==='ap-southeast-1'&&value.targetModel==='qwen-audio-3.1-tts-flash');
  if(value.targetModel!=='seed-tts-2.0-standard'||!['prepay','postpay'].includes(value.billingMode))return false;
  // The provider additionally checks purchased slot / reserved custom-ID rules before requests.
  return value.billingMode==='prepay'?/^S_[A-Za-z0-9_-]+$/.test(value.id):/^[A-Za-z][A-Za-z0-9_-]{6,254}[A-Za-z0-9]$/.test(value.id);
}
function validService(value){
  if(!object(value,SERVICE_KEYS,['id','vendor','enabled','auth','ttsModel','clonedVoices'])||!serviceId(value.id)||
    !['qwen','doubao','openai-compatible','minimax','tencent','xfyun'].includes(value.vendor)||typeof value.enabled!=='boolean'||!validAuth(value.auth,value.vendor,value.enabled)||!array(value.clonedVoices,MAX_VOICES))return false;
  if(['tencent','xfyun'].includes(value.vendor))return value.asrModel===(value.vendor==='tencent'?'16k_zh':'iat')&&value.ttsModel===''&&value.ttsVoice===''&&!value.clonedVoices.length&&['region','baseUrl','workspaceId','projectName','asrResourceId'].every(k=>!has(value,k));
  if(value.vendor==='minimax')return ['cn','intl'].includes(value.region)&&value.asrModel===''&&typeof value.ttsModel==='string'&&!!value.ttsModel.trim()&&value.ttsModel.length<=256&&typeof value.ttsVoice==='string'&&!!value.ttsVoice.trim()&&value.ttsVoice.length<=256&&
    !/[\x00-\x1f\x7f]/.test(value.ttsModel+value.ttsVoice)&&!value.clonedVoices.length&&['baseUrl','workspaceId','projectName','asrResourceId'].every(k=>!has(value,k));
  if(value.vendor==='openai-compatible'){
    if(typeof value.baseUrl!=='string'||value.baseUrl.length>2048||typeof value.asrModel!=='string'||typeof value.ttsModel!=='string'||typeof value.ttsVoice!=='string'||
      ![value.asrModel,value.ttsModel,value.ttsVoice].every(v=>v.length<=256&&!/[\x00-\x1f\x7f]/.test(v))||!value.asrModel&&!value.ttsModel||!!value.ttsModel!==!!value.ttsVoice||value.clonedVoices.length||
      ['region','workspaceId','projectName','asrResourceId'].some(k=>has(value,k)))return false;
    try{const url=new URL(value.baseUrl);return !url.username&&!url.password&&!url.search&&!url.hash&&
      (url.protocol==='https:'||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname));}catch{return false;}
  }
  if(has(value,'baseUrl')||has(value,'ttsVoice'))return false;
  if(value.vendor==='qwen'){
    if(!['cn-beijing','ap-southeast-1'].includes(value.region)||!workspace(value.workspaceId)||!QWEN_TTS.has(value.ttsModel)||
      has(value,'asrResourceId')||has(value,'projectName')||has(value,'asrModel')&&value.asrModel!=='qwen-audio-3.1-asr-flash-streaming')return false;
  }else if(value.ttsModel!=='seed-tts-2.0-standard'||has(value,'asrModel')||has(value,'region')||has(value,'workspaceId')||
    has(value,'asrResourceId')&&value.asrResourceId!=='volc.seedasr.sauc.duration'||has(value,'projectName')&&!project(value.projectName))return false;
  const ids=new Set();
  for(const voice of value.clonedVoices){if(!validClone(voice,value)||ids.has(voice.id))return false;ids.add(voice.id);}
  return true;
}
function validVoiceServices(config){
  try{
    if(!object(config,['version','services'],['version','services'])||config.version!==1||!array(config.services,MAX_SERVICES))return false;
    const ids=new Set();let voices=0;
    for(const service of config.services){if(!validService(service)||ids.has(service.id))return false;ids.add(service.id);voices+=service.clonedVoices.length;if(voices>MAX_VOICES)return false;}
    return true;
  }catch{return false;}
}
const empty=()=>({version:1,services:[]});
function checked(config){const value=config===undefined?empty():config;if(!validVoiceServices(value))throw invalid();return value;}
// Only called after bounded schema validation; never invokes arbitrary accessors/toJSON.
const copy=config=>JSON.parse(JSON.stringify(config));
function publicServices(config){
  const value=checked(config);
  return {version:1,services:value.services.map(service=>{
    const result={};for(const key of SERVICE_KEYS)if(key!=='auth'&&has(service,key))result[key]=key==='clonedVoices'?service.clonedVoices.map(item=>({...item})):service[key];
    result.authMode=service.auth.mode;result.hasCredentials=hasCredentials(service.auth);result.configured=result.hasCredentials;return result;
  })};
}
function mergeAuth(previous,patch){
  if(!object(patch,['mode','apiKey','appId','accessToken','secretId','secretKey','apiSecret']))throw invalid();
  const mode=has(patch,'mode')?patch.mode:previous?.mode,fields=authFields(mode);if(!fields)throw invalid();
  for(const key of Object.keys(patch))if(key!=='mode'&&(!fields.includes(key)||!secret(patch[key])))throw invalid();
  if(mode==='tencent-secret'&&(has(patch,'secretId')!==has(patch,'secretKey')))throw invalid();
  if(mode==='xfyun-key'&&['appId','apiKey','apiSecret'].some(key=>has(patch,key))&&!['appId','apiKey','apiSecret'].every(key=>has(patch,key)))throw invalid();
  if(previous&&previous.mode!==mode&&!fields.every(key=>has(patch,key)&&secret(patch[key])))throw invalid();
  // A different mode never inherits credentials from the previous scheme.
  return {...(previous?.mode===mode?previous:{}),mode,...patch};
}
function applyServicePatch(current,patch){
  try{
    const previous=checked(current);
    if(!object(patch,['version','services'],['services'])||has(patch,'version')&&patch.version!==1||!array(patch.services,MAX_SERVICES))throw invalid();
    const byId=new Map(previous.services.map(service=>[service.id,service])),seen=new Set(),services=[];
    for(const entry of patch.services){
      if(!object(entry,PATCH_KEYS,['id'])||!serviceId(entry.id)||seen.has(entry.id)||has(entry,'clearCredentials')&&typeof entry.clearCredentials!=='boolean')throw invalid();
      seen.add(entry.id);const old=byId.get(entry.id);
      if(old?.vendor==='openai-compatible'&&has(entry,'baseUrl')&&entry.baseUrl!==old.baseUrl&&
        !(object(entry.auth,['mode','apiKey'])&&secret(entry.auth.apiKey)))throw invalid();
      if(old?.vendor==='minimax'&&has(entry,'region')&&entry.region!==old.region&&
        !(object(entry.auth,['mode','apiKey'])&&secret(entry.auth.apiKey)))throw invalid();
      if(old?.clonedVoices.length){
        // We cannot prove a replacement credential belongs to the same account. Keep
        // saved voice ownership and paid activation approval bound to the original key.
        if(entry.clearCredentials===true)throw invalid();
        for(const key of ['vendor','region','workspaceId','projectName'])if(has(entry,key)&&entry[key]!==old[key])throw invalid();
        if(has(entry,'auth')){
          if(!object(entry.auth,['mode','apiKey','appId','accessToken'])||has(entry.auth,'mode')&&entry.auth.mode!==old.auth.mode)throw invalid();
          for(const key of ['apiKey','appId','accessToken'])if(has(entry.auth,key)&&entry.auth[key]!==old.auth[key])throw invalid();
        }
      }
      const sameVendor=old&&(!has(entry,'vendor')||entry.vendor===old.vendor);
      const next=sameVendor?copy(old):{id:entry.id,enabled:false,clonedVoices:[]};
      for(const key of SERVICE_KEYS)if(key!=='auth'&&key!=='clonedVoices'&&has(entry,key))next[key]=entry[key];
      if(has(entry,'auth'))next.auth=mergeAuth(sameVendor?old.auth:undefined,entry.auth);
      if(entry.clearCredentials===true){
        if(has(entry,'auth')&&Object.keys(entry.auth).some(key=>key!=='mode'))throw invalid();
        if(!next.auth||!authFields(next.auth.mode))throw invalid();next.auth={mode:next.auth.mode};next.enabled=false;
      }
      services.push(next);
    }
    for(const old of previous.services)if(old.clonedVoices.length&&!seen.has(old.id))throw invalid();
    const next={version:1,services};if(!validVoiceServices(next))throw invalid();return copy(next);
  }catch{throw invalid();}
}
function stripVoiceSecrets(helpers){
  if(!helpers||typeof helpers!=='object'||Array.isArray(helpers)||![Object.prototype,null].includes(Object.getPrototypeOf(helpers)))throw invalid();
  const result={};
  for(const key of Reflect.ownKeys(helpers)){
    if(key==='voiceServices')continue;
    const descriptor=Object.getOwnPropertyDescriptor(helpers,key);if(typeof key!=='string'||!has(descriptor,'value'))throw invalid();
    // Preserve all old helper fields, including their existing credential behavior.
    Object.defineProperty(result,key,{value:descriptor.value,enumerable:descriptor.enumerable,writable:true,configurable:true});
  }
  return result;
}
function preserveVoiceServices(incoming,current){
  const result=stripVoiceSecrets(incoming);
  if(current&&has(current,'voiceServices')){
    const descriptor=Object.getOwnPropertyDescriptor(current,'voiceServices');if(!has(descriptor,'value'))throw invalid();
    // Ordinary settings are not a repair/migration path for the private branch.
    Object.defineProperty(result,'voiceServices',{value:descriptor.value,enumerable:true,writable:true,configurable:true});
  }
  return result;
}

module.exports={validVoiceServices,publicServices,applyServicePatch,stripVoiceSecrets,preserveVoiceServices};
