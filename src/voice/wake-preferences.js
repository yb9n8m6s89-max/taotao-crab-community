'use strict';
const fs=require('node:fs'),path=require('node:path'),{atomicWriteFile}=require('../atomic-file');
const CORE_KEYS=Object.freeze(['enabled','word','sensitivity','greeting','voiceCommandsEnabled']);
const EXTRA_KEYS=Object.freeze(['version']);
const SCHEMA_VERSION=2;
const LEGACY_DEFAULT_WORD='贾维斯';
const DEFAULT_WAKE_PREFERENCES=Object.freeze({enabled:true,word:'你好贾维斯',sensitivity:'normal',greeting:'你好，需要什么帮忙？',voiceCommandsEnabled:true,version:SCHEMA_VERSION});
const KEYS=Object.keys(DEFAULT_WAKE_PREFERENCES),MAX_BYTES=8192;
const WORD_MIGRATION_NOTICE='唤醒词已更新为「你好贾维斯」，可在语音设置里改回';
const record=v=>v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const line=(v,max,empty=false)=>typeof v==='string'&&v.isWellFormed()&&[...v].length<=max&&(empty||v.trim().length>0)&&v===v.trim()&&!/[\x00-\x1f\x7f]/.test(v);
function validWakePreferences(v){
  if(!record(v))return false;
  // 必须按真实键集合校验：未知字段让整份文件无效，而不是被静默接受进 get()。
  const shape=Object.keys(v);
  const legacy=CORE_KEYS.every(k=>Object.hasOwn(v,k))&&shape.length===CORE_KEYS.length;
  const current=shape.length===KEYS.length&&KEYS.every(k=>Object.hasOwn(v,k));
  if(!legacy&&!current)return false;
  if(current&&v.version!==SCHEMA_VERSION)return false;
  return typeof v.enabled==='boolean'&&typeof v.voiceCommandsEnabled==='boolean'&&typeof v.word==='string'&&/^\p{Script=Han}{2,16}$/u.test(v.word)&&line(v.greeting,200,true)&&['low','normal','high'].includes(v.sensitivity);
}
// 旧默认词一次性迁移为更长的「你好贾维斯」（对照录音确认误唤醒更少）；自定义词保留，之后改回旧词不再迁移。
function migrateWakeLegacy(raw){
  if(record(raw)&&Object.hasOwn(raw,'version'))return {value:raw,notice:null};
  const value={...raw,version:SCHEMA_VERSION};
  const notice=raw.word===LEGACY_DEFAULT_WORD?WORD_MIGRATION_NOTICE:null;
  if(notice)value.word=DEFAULT_WAKE_PREFERENCES.word;
  return {value,notice};
}
const error=code=>Object.assign(new Error(code==='VOICE_WAKE_SETTINGS_INVALID'?'唤醒设置无效，未保存':'唤醒设置无法保存，请检查应用数据目录'),{code});
function createWakePreferences({file,onWarning=()=>{},defaultEnabled=true}={}){
  if(typeof file!=='string'||!path.isAbsolute(file)||file.includes('\0')||typeof onWarning!=='function')throw error('VOICE_WAKE_SETTINGS_INVALID');
  function read(candidate){let fd;try{
    fd=fs.openSync(candidate,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);const a=fs.fstatSync(fd);
    if(!a.isFile()||a.nlink!==1||a.size>MAX_BYTES)throw Error();const bytes=Buffer.alloc(a.size+1);let at=0,n;while(at<bytes.length&&(n=fs.readSync(fd,bytes,at,bytes.length-at,null)))at+=n;
    const b=fs.fstatSync(fd),c=fs.lstatSync(candidate);if(at!==a.size||a.size!==b.size||a.mtimeMs!==b.mtimeMs||a.ctimeMs!==b.ctimeMs||c.isSymbolicLink()||c.dev!==b.dev||c.ino!==b.ino||c.nlink!==1)throw Error();
    const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,at)));if(!validWakePreferences(value))throw Error();fs.fchmodSync(fd,0o600);return {value};
  }catch(e){return {missing:e.code==='ENOENT'};}finally{if(fd!==undefined)fs.closeSync(fd);}}
  function checkTarget(candidate){try{const st=fs.lstatSync(candidate);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw Error();}catch(e){if(e.code!=='ENOENT')throw e;}}
  const primary=read(file),backup=read(file+'.bak'),fresh=primary.missing&&backup.missing;
  let value=primary.value||backup.value||{...DEFAULT_WAKE_PREFERENCES,enabled:fresh && defaultEnabled};
  let warning=primary.value?(!backup.value&&!backup.missing?'唤醒设置备份损坏，当前设置仍有效':null):backup.value?'唤醒设置缺失或损坏，已恢复有效备份':fresh?null:'唤醒设置及备份无法读取，已暂停待命；请检查设置后重新开启';
  if(primary.value||backup.value){
    const source=value;
    const migrated=migrateWakeLegacy(source);
    if(migrated.notice)warning=migrated.notice;
    if(Object.keys(source).length!==KEYS.length||migrated.notice){
      // 任何旧 schema（含自定义词）都立刻原子写回，保证 version 标记持久、只迁移一次；
      // 写入失败必须上报，绝不静默假装已持久化。
      try{checkTarget(file);checkTarget(file+'.bak');
        atomicWriteFile(file+'.bak',JSON.stringify(source)+'\n',{mode:0o600});
        atomicWriteFile(file,JSON.stringify(migrated.value)+'\n',{mode:0o600});
      }catch{warning=(migrated.notice?migrated.notice+'；':'')+'唤醒设置迁移未能保存，将在下次保存时重试';}
    }
    value=migrated.value;
  }
  if(warning)try{onWarning(warning);}catch{}
  function set(patch){if(!record(patch)||Object.keys(patch).some(k=>!KEYS.includes(k)))throw error('VOICE_WAKE_SETTINGS_INVALID');const next={...value,...patch};if(!validWakePreferences(next))throw error('VOICE_WAKE_SETTINGS_INVALID');
    try{checkTarget(file);checkTarget(file+'.bak');const old=read(file).value;if(old)atomicWriteFile(file+'.bak',JSON.stringify(old)+'\n',{mode:0o600});atomicWriteFile(file,JSON.stringify(next)+'\n',{mode:0o600});}catch{throw error('VOICE_WAKE_SETTINGS_STORAGE');}
    value=next;warning=null;return get();
  }
  const get=()=>({...value});return {get,set,getWarning:()=>warning};
}
module.exports={createWakePreferences,validWakePreferences,DEFAULT_WAKE_PREFERENCES,LEGACY_DEFAULT_WORD};
