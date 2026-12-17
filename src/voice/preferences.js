'use strict';
const fs=require('node:fs'),path=require('node:path');
const {atomicWriteFile}=require('../atomic-file');

const CORE_KEYS=Object.freeze(['recognition','engine','voice','fallbackVoice','rate','volume','muted','autoSend','silenceMs','interruptSpeech','asrServiceId','ttsServiceId']);
const EXTRA_KEYS=Object.freeze(['version','continuous','fastResponse','chatModelKey','shortcut','shortcutEnabled','orbSize','hud','reducedMotion','executionMode','destinationMode','rendererMigrated','announceEvents']);
const SCHEMA_VERSION=3;
// 读取时接受的历史版本：v2 文件读取后按 10.3 一次性迁移到当前版本。
const READ_VERSIONS=Object.freeze([2,SCHEMA_VERSION]);
const DEFAULT_VOICE_PREFERENCES=Object.freeze({recognition:'whisper',engine:'edge',voice:'',fallbackVoice:'',rate:1,volume:1,muted:false,autoSend:false,silenceMs:1000,interruptSpeech:true,asrServiceId:'',ttsServiceId:'',
  version:SCHEMA_VERSION,continuous:true,fastResponse:true,chatModelKey:'',shortcut:'Alt+Space',shortcutEnabled:true,orbSize:'small',hud:true,reducedMotion:false,executionMode:'acceptEdits',destinationMode:'new-window',rendererMigrated:false,announceEvents:true});
const keys=[...CORE_KEYS,...EXTRA_KEYS];
const CORE_BOOLS=Object.freeze(['muted','autoSend','interruptSpeech']);
const EXTRA_BOOLS=Object.freeze(['continuous','fastResponse','shortcutEnabled','hud','reducedMotion','rendererMigrated','announceEvents']);
// 旧版完整 schema：v1（含 asr/tts 服务 id）、更早的 10 键版本，以及 13A 之前
// 的 v3（没有 announceEvents），读取时都要接受并一次性迁移。
const legacyShapes=[CORE_KEYS,CORE_KEYS.filter(key=>!['asrServiceId','ttsServiceId'].includes(key)),keys.filter(key=>key!=='announceEvents')];
const MAX_BYTES=16*1024;
const messages={VOICE_PREFERENCES_INVALID:'语音设置无效，未保存',VOICE_PREFERENCES_STORAGE:'语音设置无法保存，请检查应用数据目录'};
const failure=code=>Object.assign(new Error(messages[code]),{code});
const INTERRUPT_MIGRATION_NOTICE='已为你打开「声音打断朗读」，可在语音设置里关闭';
const BROKEN_NOTICE='语音设置及备份无法读取，已恢复安全默认值；自动发送已关闭，声音打断已打开';
const record=value=>value&&typeof value==='object'&&!Array.isArray(value)&&[null,Object.prototype].includes(Object.getPrototypeOf(value));
const voice=(value,max=160)=>typeof value==='string'&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value)&&!value.startsWith('-');
const service=value=>typeof value==='string'&&(value===''||/^[A-Za-z0-9_-]{1,64}$/.test(value));
const modelKey=value=>typeof value==='string'&&value.length<=512&&!/[\x00-\x1f\x7f]/.test(value);
const shortcut=value=>typeof value==='string'&&value.length<=64&&(value===''||/^[A-Za-z0-9]+(\+[A-Za-z0-9]+){0,3}$/.test(value));
// 必须按文件里的真实键集合校验：未知键（如误写入的 token）会让整份文件无效，
// 而不是被静默接受后随 get() 一并返回。
function shapeOf(value){return Object.keys(value);}
function matchesShape(shape,expected){return shape.length===expected.length&&expected.every(key=>shape.includes(key));}
function validVoicePreferences(value){
  if(!record(value))return false;
  const shape=shapeOf(value);
  const legacyV1=matchesShape(shape,legacyShapes[0]),legacyV0=matchesShape(shape,legacyShapes[1]);
  // 13A 之前的 v2/v3 只少 announceEvents：version/布尔/extras 仍按原契约逐项校验。
  const preAnnounce=matchesShape(shape,legacyShapes[2]);
  const legacy=legacyV1||legacyV0;
  const current=matchesShape(shape,keys);
  if(!legacy&&!preAnnounce&&!current)return false;
  if((current||preAnnounce)&&!READ_VERSIONS.includes(value.version))return false;
  // 旧 schema 必须完全按旧契约验证：v2 才有的布尔键在旧文件里不存在，绝不能因此把正常旧设置判为损坏。
  const extraBools=preAnnounce?EXTRA_BOOLS.filter(key=>key!=='announceEvents'):EXTRA_BOOLS;
  const booleans=CORE_BOOLS.every(key=>typeof value[key]==='boolean')&&(legacy||extraBools.every(key=>typeof value[key]==='boolean'));
  const services=legacyV0?!['online'].includes(value.recognition)&&value.engine!=='online':
    service(value.asrServiceId)&&service(value.ttsServiceId)&&(value.recognition!=='online'||!!value.asrServiceId)&&(value.engine!=='online'||!!value.ttsServiceId);
  const extras=legacy||modelKey(value.chatModelKey)&&shortcut(value.shortcut)&&['small','medium','large'].includes(value.orbSize)&&
    ['acceptEdits','follow-global'].includes(value.executionMode)&&['new-window','ask'].includes(value.destinationMode);
  return ['whisper','mac','online'].includes(value.recognition)&&['edge','mac','online'].includes(value.engine)&&voice(value.voice,value.engine==='online'?256:160)&&voice(value.fallbackVoice)&&
    services&&
    Number.isFinite(value.rate)&&value.rate>=0.5&&value.rate<=2&&Number.isFinite(value.volume)&&value.volume>=0&&value.volume<=1&&
    booleans&&
    Number.isInteger(value.silenceMs)&&value.silenceMs>=1000&&value.silenceMs<=10000&&
    extras;
}
// 旧 schema 一次性迁移：补齐缺失字段；10.3 起 v2 已保存的光球大小（含 medium/large）改为「小」，
// 迁移到 v3 之后用户自选的档位在重启后原样保留。
function migrateLegacy(raw){
  const migrated={...DEFAULT_VOICE_PREFERENCES,...raw,version:SCHEMA_VERSION};
  const legacy=!record(raw)||!Object.hasOwn(raw,'version');
  const notice=legacy&&raw.interruptSpeech===false?INTERRUPT_MIGRATION_NOTICE:null;
  if(notice)migrated.interruptSpeech=true;
  if(!legacy&&raw.version===2)migrated.orbSize='small';
  return {value:migrated,notice};
}

function createVoicePreferences({file,onWarning=()=>{},defaultShortcutEnabled=true}={}){
  if(typeof file!=='string'||!path.isAbsolute(file)||file.includes('\0')||typeof onWarning!=='function')throw failure('VOICE_PREFERENCES_INVALID');
  function read(candidate){
    let fd;
    try{
      fd=fs.openSync(candidate,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
      const before=fs.fstatSync(fd);
      if(!before.isFile()||before.nlink!==1||before.size>MAX_BYTES)throw Error();
      const buffer=Buffer.alloc(before.size+1);let used=0,count;
      while(used<buffer.length&&(count=fs.readSync(fd,buffer,used,buffer.length-used,null)))used+=count;
      const after=fs.fstatSync(fd),current=fs.lstatSync(candidate);
      if(used!==before.size||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs||current.isSymbolicLink()||current.ino!==after.ino||current.dev!==after.dev||current.nlink!==1)throw Error();
      const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,used)));
      if(!validVoicePreferences(value))throw Error();
      fs.fchmodSync(fd,0o600);return {value};
    }catch(error){return {missing:error.code==='ENOENT'};}
    finally{if(fd!==undefined)fs.closeSync(fd);}
  }
  const primary=read(file),backup=read(file+'.bak');
  let value=primary.value||backup.value||{...DEFAULT_VOICE_PREFERENCES,shortcutEnabled:defaultShortcutEnabled};
  let warning=primary.value?(!backup.value&&!backup.missing?'语音设置备份损坏，当前设置仍有效':null):
    backup.value?'语音设置缺失或损坏，已恢复有效备份':primary.missing&&backup.missing?null:BROKEN_NOTICE;
  if(primary.value||backup.value){
    const source=primary.value||backup.value;
    const migrated=migrateLegacy(source);
    if(migrated.notice)warning=migrated.notice;
    value=migrated.value;
    // v2 或更旧、以及缺 announceEvents 的旧 v3：需要一次性迁移写回。
    const legacyShape=shapeOf(source).length!==keys.length||source.version!==SCHEMA_VERSION;
    if(legacyShape||migrated.notice){
      // 旧 schema：迁移结果立刻原子写回，保证一次性；失败必须上报，不能静默假装已持久化。
      try{
        checkTarget(file);checkTarget(file+'.bak');
        atomicWriteFile(file+'.bak',JSON.stringify(source,null,2)+'\n',{mode:0o600});
        atomicWriteFile(file,JSON.stringify(value,null,2)+'\n',{mode:0o600});
      }catch{warning=(migrated.notice?migrated.notice+'；':'')+'语音设置迁移未能保存，将在下次保存时重试';}
    }
  }
  if(warning){try{onWarning(warning);}catch{}}
  const get=()=>({...value});
  function checkTarget(candidate){
    try{const st=fs.lstatSync(candidate);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw Error();}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  function set(patch){
    let next;
    try{
      if(!record(patch)||Object.keys(patch).some(key=>!keys.includes(key)||key==='version'))throw Error(); // 版本号只由迁移逻辑写入
      next={...value,...patch};if(!validVoicePreferences(next))throw Error();
    }catch{throw failure('VOICE_PREFERENCES_INVALID');}
    try{
      checkTarget(file);checkTarget(file+'.bak');
      const previous=read(file).value;
      // Never replace a good backup with invalid or unbounded primary content.
      if(previous)atomicWriteFile(file+'.bak',JSON.stringify(previous,null,2)+'\n',{mode:0o600});
      atomicWriteFile(file,JSON.stringify(next,null,2)+'\n',{mode:0o600});
    }catch{throw failure('VOICE_PREFERENCES_STORAGE');}
    value=next;warning=null;return get();
  }
  // 旧 renderer localStorage 配置的一次性 API 迁移：以持久化的 rendererMigrated
  // 标记封存（重启后同样只生效一次）；空 patch 也封存；保存失败向上抛出，不吞错。
  function migrateRenderer(patch){
    if(value.rendererMigrated===true)return get();
    if(!record(patch)||Object.keys(patch).some(key=>!['continuous','fastResponse','silenceMs'].includes(key)))throw failure('VOICE_PREFERENCES_INVALID');
    const subset={};
    if(Object.hasOwn(patch,'continuous')){if(typeof patch.continuous!=='boolean')throw failure('VOICE_PREFERENCES_INVALID');subset.continuous=patch.continuous;}
    if(Object.hasOwn(patch,'fastResponse')){if(typeof patch.fastResponse!=='boolean')throw failure('VOICE_PREFERENCES_INVALID');subset.fastResponse=patch.fastResponse;}
    if(Object.hasOwn(patch,'silenceMs')){if(!Number.isInteger(patch.silenceMs)||patch.silenceMs<1000||patch.silenceMs>10000)throw failure('VOICE_PREFERENCES_INVALID');subset.silenceMs=patch.silenceMs;}
    return set({...subset,rendererMigrated:true});
  }
  return {get,set,migrateRenderer,getWarning:()=>warning};
}
function onlinePreferencePatch(previous,next,prefs){
  const ready=service=>service.enabled&&(service.auth?.mode==='api-key'?!!service.auth.apiKey:service.auth?.mode==='tencent-secret'?!!service.auth.secretId&&!!service.auth.secretKey:service.auth?.mode==='xfyun-key'?!!service.auth.appId&&!!service.auth.apiKey&&!!service.auth.apiSecret:!!service.auth?.appId&&!!service.auth?.accessToken);
  const available=(next?.services||[]).filter(ready),old=new Set((previous?.services||[]).filter(ready).map(v=>v.id)),newService=available.find(v=>!old.has(v.id));
  const supportsAsr=v=>v.vendor!=='minimax'&&(v.vendor!=='openai-compatible'||!!v.asrModel),supportsTts=v=>!['tencent','xfyun'].includes(v.vendor)&&(v.vendor!=='openai-compatible'||!!v.ttsModel);
  const asr=available.filter(supportsAsr),tts=available.filter(supportsTts);
  if(newService){const patch={};if(supportsAsr(newService))Object.assign(patch,{recognition:'online',asrServiceId:newService.id});if(supportsTts(newService))Object.assign(patch,{engine:'online',ttsServiceId:newService.id,voice:''});return patch;}
  const patch={};
  if(prefs.recognition==='online'&&!asr.some(v=>v.id===prefs.asrServiceId)){patch.recognition=asr.length?'online':'whisper';patch.asrServiceId=asr[0]?.id||'';}
  if(prefs.engine==='online'&&!tts.some(v=>v.id===prefs.ttsServiceId)){patch.engine=tts.length?'online':'mac';patch.ttsServiceId=tts[0]?.id||'';patch.voice='';}
  return patch;
}
module.exports={createVoicePreferences,DEFAULT_VOICE_PREFERENCES,validVoicePreferences,onlinePreferencePatch,SCHEMA_VERSION};
