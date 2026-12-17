'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {atomicWriteFile}=require('./atomic-file');
const extensions={'image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/webp':'webp'};
function createPastedImages({dir,maxImageBytes=10*1024*1024,maxTotalBytes=500*1024*1024}) {
  return function save({data,mediaType}={}) {
    if(!extensions[mediaType] || typeof data!=='string' || !data.length || data.length>Math.ceil(maxImageBytes/3)*4 || data.length%4!==0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data))throw new Error('截图格式无效或超过单张大小上限（10MB）');
    const bytes=Buffer.from(data,'base64');
    if(bytes.length>maxImageBytes || bytes.toString('base64')!==data)throw new Error('截图格式无效或超过单张大小上限（10MB）');
    fs.mkdirSync(dir,{recursive:true,mode:0o700});fs.chmodSync(dir,0o700);
    let used=0;
    for(const name of fs.readdirSync(dir)){
      const stat=fs.lstatSync(path.join(dir,name));if(stat.isFile())used+=stat.size;
      if(used+bytes.length>maxTotalBytes)throw new Error('截图保存容量已达上限（500MB）。旧截图可能被历史引用，请确认后手动整理。');
    }
    if(used+bytes.length>maxTotalBytes)throw new Error('截图保存容量已达上限');
    const file=path.join(dir,'paste-'+Date.now()+'-'+crypto.randomUUID()+'.'+extensions[mediaType]);
    atomicWriteFile(file,bytes);return file;
  };
}
module.exports={createPastedImages};
