'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFile}=require('node:child_process');
const run=require('node:util').promisify(execFile);

async function verifyRaster(file) {
  const stat=fs.lstatSync(file);
  if(!stat.isFile() || stat.size<12 || stat.size>64*1024*1024)throw Error('生成的图片为空、无效或超过 64 MB');
  const header=Buffer.alloc(12);
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{fs.readSync(fd,header,0,header.length,0);}finally{fs.closeSync(fd);}
  const format=header.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'png'
    : header[0]===255 && header[1]===216 && header[2]===255?'jpeg'
    : header.toString('ascii',0,4)==='RIFF' && header.toString('ascii',8)==='WEBP'?'webp':'';
  const suffix=path.extname(file).slice(1).toLowerCase().replace(/^jpg$/,'jpeg');
  if(!format || suffix!==format)throw Error('生成文件的图片格式与输出扩展名不符');
  // ImageIO decodes a thumbnail into the private staging directory. Merely
  // recognizing the signature would also accept a truncated tool result.
  const preview=path.join(path.dirname(file),'verify-preview.png');
  try{
    await run('/usr/bin/sips',['-s','format','png','-Z','128',file,'--out',preview],{timeout:15000,maxBuffer:65536});
    if(fs.statSync(preview).size<32)throw Error('empty');
  }catch{throw Error('系统无法解码生成的图片，已保留原文件');}
}
module.exports={verifyRaster};
