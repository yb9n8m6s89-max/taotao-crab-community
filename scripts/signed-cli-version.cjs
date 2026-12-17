'use strict';
const fs=require('node:fs');
const {execFileSync:run}=require('node:child_process');
module.exports=function readSignedVersion(bin){
  run('/usr/bin/codesign',['--verify','--strict','-R=identifier "com.anthropic.claude-code" and certificate leaf[subject.OU] = "Q6L2SF6YDW"',bin]);
  const versions=new Set();
  const fd=fs.openSync(bin,'r'),block=Buffer.alloc(1024*1024);
  let tail='',n;
  try {
    while((n=fs.readSync(fd,block,0,block.length,null))){
      const text=tail+block.toString('latin1',0,n);
      for(const m of text.matchAll(/\/\/ Version: (\d{1,6}\.\d{1,6}\.\d{1,6})\r?\n/g))versions.add(m[1]);
      tail=text.slice(-64);
    }
  }finally{fs.closeSync(fd);}
  if(versions.size!==1)throw Error('无法从已签名 CLI 确认唯一版本，已停止打包');
  return [...versions][0];
};
