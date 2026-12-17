'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFile}=require('node:child_process');
const {within}=require('../path-policy');
const LIMIT=2*1024*1024;
const images={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp'};
function createPhoneFile({helper,resolveWorkspace,allowed,execute=execFile}={}){
  if(typeof helper!=='string'||![resolveWorkspace,allowed,execute].every(x=>typeof x==='function'))throw Error('手机文件读取配置无效');
  return async function read({cwd,file,guard}){
    if(typeof file!=='string'||!file||file.length>4096||typeof guard!=='function')throw Error('手机文件读取无效');
    guard();const root=resolveWorkspace(cwd),absolute=path.resolve(root,file);
    if(!within(absolute,root)||absolute===root||!allowed(absolute))throw Error('这个文件不能通过手机打开');
    const rootStat=fs.statSync(root,{bigint:true});if(!rootStat.isDirectory())throw Error('工作区不可用');
    const relative=path.relative(root,absolute);if(!relative||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw Error('文件路径无效');
    const output=await new Promise((resolve,reject)=>execute(helper,[root,relative,String(rootStat.dev),String(rootStat.ino)],{encoding:'buffer',timeout:15000,maxBuffer:LIMIT+8,env:{}},(error,stdout)=>error?reject(Error('文件读取失败')):resolve(stdout)));
    guard();if(!Buffer.isBuffer(output)||output.length<8)throw Error('文件读取失败');
    const size=output.readBigUInt64BE(0);if(size>BigInt(Number.MAX_SAFE_INTEGER))throw Error('文件过大');
    const data=output.subarray(8),expected=Math.min(Number(size),LIMIT);if(data.length!==expected)throw Error('文件读取不完整');
    const truncated=size>BigInt(LIMIT),mediaType=images[path.extname(absolute).toLowerCase()];
    const result={path:absolute,size:Number(size),truncated,binary:!!mediaType,mediaType:mediaType||'application/octet-stream'};
    if(mediaType&&!truncated)return {...result,dataUrl:`data:${mediaType};base64,${data.toString('base64')}`};
    if(mediaType)return result;
    if(!data.includes(0)){try{return {...result,binary:false,mediaType:'text/plain',text:new TextDecoder('utf-8',{fatal:true}).decode(data,{stream:truncated})};}catch{}}
    return {...result,binary:true};
  };
}
module.exports={createPhoneFile,LIMIT};
