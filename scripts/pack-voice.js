'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync:execute}=require('node:child_process');

function copyVoiceEngine({source,license,target,arch=process.arch,execFileSync=execute}) {
  if(!source) return {included:false};
  for(const [file,max] of [[source,128*1024*1024],[license,1024*1024]]) {
    if(typeof file!=='string' || !path.isAbsolute(file)) throw new Error('Whisper引擎和许可证需要绝对路径');
    const st=fs.statSync(file);if(!st.isFile() || !st.size || st.size>max) throw new Error('Whisper引擎或许可证不是有效文件');
  }
  const architecture=arch==='x64'?'x86_64':arch;
  const slices=execFileSync('/usr/bin/lipo',['-archs',source],{encoding:'utf8',timeout:10000,maxBuffer:65536}).trim().split(/\s+/);
  if(!slices.includes(architecture)) throw new Error('Whisper引擎架构与当前Electron不一致');
  fs.mkdirSync(target,{recursive:true});
  fs.copyFileSync(source,path.join(target,'whisper-cli'));
  fs.copyFileSync(license,path.join(target,'whisper-LICENSE.txt'));
  fs.chmodSync(path.join(target,'whisper-cli'),0o755);
  return {included:true,architecture};
}
module.exports={copyVoiceEngine};
