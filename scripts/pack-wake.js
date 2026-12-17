'use strict';
const fs=require('node:fs'),fsp=fs.promises,path=require('node:path'),crypto=require('node:crypto');
async function checkTree(root,relative=''){const files=[];for(const name of await fsp.readdir(root)){const p=path.join(root,name),s=await fsp.lstat(p),rel=relative?relative+'/'+name:name;if(s.isSymbolicLink()||(!s.isFile()&&!s.isDirectory()))throw Error('Wake runtime must contain only ordinary files');if(s.isDirectory())files.push(...await checkTree(p,rel));else files.push(rel);}return files;}
async function readManifest(runtimeDirectory,verifyHash){
  const stat=await fsp.lstat(runtimeDirectory);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Invalid runtime directory');
  const actual=await checkTree(runtimeDirectory),manifestFile=path.join(runtimeDirectory,'wake-manifest.json');if((await fsp.stat(manifestFile)).size>65536)throw Error('Invalid runtime manifest');
  const manifest=JSON.parse(await fsp.readFile(manifestFile,'utf8'));if(manifest.version!==1||!Array.isArray(manifest.files)||!manifest.files.length||manifest.files.length>256)throw Error('Wake runtime manifest missing');
  const seen=new Set();let total=0;const files=[];
  for(const entry of manifest.files){if(typeof entry?.path!=='string'||entry.path.length>512||path.isAbsolute(entry.path)||entry.path.includes('\\')||entry.path.split('/').some(p=>!p||p==='.'||p==='..')||entry.path==='wake-manifest.json'||seen.has(entry.path)||!Number.isSafeInteger(entry.size)||entry.size<1||!/^([a-f0-9]{64})$/.test(entry.sha256))throw Error('Invalid runtime path');seen.add(entry.path);const p=path.join(runtimeDirectory,entry.path),s=await fsp.lstat(p);total+=s.size;if(!s.isFile()||s.isSymbolicLink()||s.size<1||s.size>128*1024*1024||total>128*1024*1024)throw Error('Invalid runtime file');const b=await fsp.readFile(p),sha256=crypto.createHash('sha256').update(b).digest('hex');if(verifyHash&&(b.length!==entry.size||sha256!==entry.sha256))throw Error('Wake runtime checksum mismatch');files.push({path:entry.path,size:b.length,sha256});}
  if(actual.some(p=>p!=='wake-manifest.json'&&!seen.has(p)))throw Error('Unlisted runtime file');return {...manifest,files};
}
async function refreshWakeManifest(runtimeDirectory){
  if(typeof runtimeDirectory!=='string'||!path.isAbsolute(runtimeDirectory))throw Error('Absolute runtime path required');
  // A packaging-only operation after signing. Never refresh on application startup.
  const manifest=await readManifest(runtimeDirectory,false),temp=path.join(runtimeDirectory,'.wake-manifest-'+crypto.randomUUID());
  try{await fsp.writeFile(temp,JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o644});await fsp.rename(temp,path.join(runtimeDirectory,'wake-manifest.json'));}finally{await fsp.rm(temp,{force:true});}
  return {files:manifest.files.length};
}
async function copyWakeEngine({runtimeDirectory,captureBin,workerPath=path.join(__dirname,'voice-wake-worker.cjs'),interruptWorkerPath,target}){
  for(const value of [runtimeDirectory,captureBin,workerPath,target])if(typeof value!=='string'||!path.isAbsolute(value))throw Error('Absolute wake paths required');
  if(interruptWorkerPath!==undefined&&(typeof interruptWorkerPath!=='string'||!path.isAbsolute(interruptWorkerPath)))throw Error('Absolute wake paths required');
  await readManifest(runtimeDirectory,true);
  const sources=[captureBin,workerPath,...(interruptWorkerPath?[interruptWorkerPath]:[])];
  for(const file of sources)if(!(await fsp.lstat(file)).isFile()||(await fsp.lstat(file)).isSymbolicLink())throw Error('Invalid wake file');
  await fsp.mkdir(target,{recursive:true});
  const names=['wake-runtime','wake-capture','voice-wake-worker.cjs',...(interruptWorkerPath?['voice-interrupt-worker.cjs']:[])];
  for(const name of names)if(fs.existsSync(path.join(target,name)))throw Error('Wake destination already exists');
  const stage=await fsp.mkdtemp(path.join(target,'.wake-pack-'));try{
    await fsp.cp(runtimeDirectory,path.join(stage,'wake-runtime'),{recursive:true,errorOnExist:true,force:false});
    for(const [index,name] of [['0','wake-capture'],['1','voice-wake-worker.cjs'],...interruptWorkerPath?[['2','voice-interrupt-worker.cjs']]:[]])await fsp.copyFile(sources[Number(index)],path.join(stage,name));
    await fsp.chmod(path.join(stage,'wake-capture'),0o755);
    for(const name of names)await fsp.rename(path.join(stage,name),path.join(target,name));
  }finally{await fsp.rm(stage,{recursive:true,force:true});}
  return {runtimeDirectory:path.join(target,'wake-runtime'),captureBin:path.join(target,'wake-capture'),workerPath:path.join(target,'voice-wake-worker.cjs'),
    ...(interruptWorkerPath?{interruptWorkerPath:path.join(target,'voice-interrupt-worker.cjs')}:{})};
}
module.exports={copyWakeEngine,refreshWakeManifest};
