'use strict';
const fs=require('node:fs'),path=require('node:path');
function launcherSupportsPin(env){
 for(const dir of String(env?.PATH||'').split(path.delimiter).filter(Boolean)){
  const entry=path.join(dir,'claude');try{fs.accessSync(entry,fs.constants.X_OK);}catch{continue;}
  try{const real=fs.realpathSync(entry),stat=fs.statSync(real);if(!stat.isFile()||stat.size>65536)return false;const fd=fs.openSync(real,'r');try{const data=Buffer.alloc(65537),count=fs.readSync(fd,data,0,data.length,0);if(count>65536)return false;return /^# TAOTAO_CLAUDE_PIN_SUPPORT_V1$/m.test(data.subarray(0,count).toString('utf8'));}finally{fs.closeSync(fd);}}catch{return false;}
 }
 return false;
}
module.exports={launcherSupportsPin};
