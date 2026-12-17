'use strict';
const fs=require('node:fs'),path=require('node:path');
const {atomicWriteFile}=require('../atomic-file');
const defaults=()=>({version:1,enabled:true,vendor:'zhipu-coding',apiKey:''});
const invalid=()=>new Error('联网搜索设置无效');
function valid(value){return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===4&&value.version===1&&
  typeof value.enabled==='boolean'&&['zhipu','zhipu-coding','tavily','bocha'].includes(value.vendor)&&typeof value.apiKey==='string'&&value.apiKey.length<=4096&&
  (!value.apiKey||/^[\x21-\x7e]+$/.test(value.apiKey));}
function createSearchConfig({file}={}){
  if(typeof file!=='string'||!path.isAbsolute(file)||file.includes('\0'))throw invalid();
  let value=defaults(),fd;
  try{
    fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.nlink!==1||stat.size>8192)throw invalid();
    const raw=fs.readFileSync(fd,'utf8');value=JSON.parse(raw);if(!valid(value))throw invalid();fs.fchmodSync(fd,0o600);
  }catch(error){if(error.code!=='ENOENT')throw invalid();}finally{if(fd!==undefined)fs.closeSync(fd);}
  function set(patch){
    if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(key=>!['enabled','vendor','apiKey','clearKey'].includes(key))||
      Object.hasOwn(patch,'clearKey')&&typeof patch.clearKey!=='boolean'||patch.clearKey===true&&Object.hasOwn(patch,'apiKey'))throw invalid();
    const next={...value,...(Object.hasOwn(patch,'enabled')?{enabled:patch.enabled}:{}),...(Object.hasOwn(patch,'vendor')?{vendor:patch.vendor}:{}),
      apiKey:patch.clearKey===true?'':Object.hasOwn(patch,'apiKey')?patch.apiKey:patch.vendor&&patch.vendor!==value.vendor?'':value.apiKey};
    if(!valid(next))throw invalid();
    try{const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw invalid();}catch(error){if(error.code!=='ENOENT')throw invalid();}
    atomicWriteFile(file,JSON.stringify(next)+'\n',{mode:0o600});value=next;return published();
  }
  function published(){return {enabled:value.enabled,vendor:value.vendor,hasKey:!!value.apiKey};}
  return {public:published,private:()=>({...value}),set};
}
module.exports={createSearchConfig};
