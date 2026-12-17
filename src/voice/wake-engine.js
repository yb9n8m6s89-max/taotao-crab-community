'use strict';
const fs=require('node:fs'),fsp=fs.promises,path=require('node:path'),crypto=require('node:crypto');
const {spawn:spawnChild}=require('node:child_process');
const {stopProcess:stopTree}=require('../process-tree');
const {performance}=require('node:perf_hooks');
const SIGNAL_FIELDS=['type','rms','peak','frames','decodes'],MAX_SIGNAL_COUNT=0x7fffffff,MAX_FLOAT32=3.4028234663852886e38;
function validSignal(value){return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===SIGNAL_FIELDS.length&&SIGNAL_FIELDS.every(key=>Object.hasOwn(value,key))&&value.type==='signal'&&Number.isFinite(value.rms)&&value.rms>=0&&Number.isFinite(value.peak)&&value.peak>=value.rms&&value.peak<=MAX_FLOAT32&&['frames','decodes'].every(key=>Number.isInteger(value[key])&&value[key]>=0&&value[key]<=MAX_SIGNAL_COUNT)&&(value.frames!==0||value.rms===0&&value.peak===0&&value.decodes===0);}
const MESSAGES={VOICE_WAKE_INVALID:'唤醒设置无效',VOICE_WAKE_BUSY:'本机唤醒正在运行或清理',VOICE_WAKE_CANCELLED:'本机唤醒已停止',VOICE_WAKE_UNAVAILABLE:'本机唤醒组件或模型未就绪',VOICE_WAKE_PERMISSION:'请在系统设置中允许麦克风权限',VOICE_WAKE_WORD:'唤醒词暂不支持，请换一个中文词语',VOICE_WAKE_FAILED:'本机唤醒运行失败',VOICE_WAKE_TIMEOUT:'本机唤醒启动超时',VOICE_WAKE_DIAGNOSTIC_FLOOD:'本机唤醒诊断输出过多，已停止待命',VOICE_WAKE_STREAM:'本机唤醒音频流已中断'};
function failure(code){const error=new Error(MESSAGES[code]||MESSAGES.VOICE_WAKE_FAILED);error.code=Object.hasOwn(MESSAGES,code)?code:'VOICE_WAKE_FAILED';return error;}
function groupAlive(child){if(process.platform==='win32'||!Number.isInteger(child?.pid)||child.pid<=0)return false;try{process.kill(-child.pid,0);return true;}catch(e){return e.code!=='ESRCH';}}
async function regular(file,{executable=false,max=128*1024*1024}={}){const s=await fsp.lstat(file);if(!s.isFile()||s.isSymbolicLink()||s.size<1||s.size>max)throw failure('VOICE_WAKE_UNAVAILABLE');if(executable)await fsp.access(file,fs.constants.X_OK);return s;}
async function verifyDirectory(directory,required){
  if(typeof directory!=='string'||!path.isAbsolute(directory)||directory.includes('\0'))throw failure('VOICE_WAKE_UNAVAILABLE');
  const root=await fsp.realpath(directory),stat=await fsp.lstat(directory);if(!stat.isDirectory()||stat.isSymbolicLink())throw failure('VOICE_WAKE_UNAVAILABLE');
  const manifest=path.join(root,'wake-manifest.json');await regular(manifest,{max:65536});const data=JSON.parse(await fsp.readFile(manifest,'utf8'));
  if(data?.version!==1||!Array.isArray(data.files)||data.files.length<1||data.files.length>256)throw failure('VOICE_WAKE_UNAVAILABLE');
  const seen=new Set();let total=0;
  for(const entry of data.files){
    if(!entry||typeof entry.path!=='string'||entry.path.length>512||!entry.path||path.isAbsolute(entry.path)||entry.path.includes('\\')||entry.path.split('/').some(p=>!p||p==='.'||p==='..')||!Number.isSafeInteger(entry.size)||entry.size<1||!/^([a-f0-9]{64})$/.test(entry.sha256)||seen.has(entry.path))throw failure('VOICE_WAKE_UNAVAILABLE');
    seen.add(entry.path);const file=path.join(root,entry.path),actual=await fsp.realpath(file);if(actual!==file||!actual.startsWith(root+path.sep))throw failure('VOICE_WAKE_UNAVAILABLE');
    const s=await regular(file);total+=s.size;if(s.size!==entry.size||total>128*1024*1024)throw failure('VOICE_WAKE_UNAVAILABLE');
    const hash=crypto.createHash('sha256');for await(const b of fs.createReadStream(file))hash.update(b);if(hash.digest('hex')!==entry.sha256)throw failure('VOICE_WAKE_UNAVAILABLE');
  }
  if(required.some(name=>!seen.has(name)))throw failure('VOICE_WAKE_UNAVAILABLE');
  async function checkListed(dir,rel=''){for(const name of await fsp.readdir(dir)){const childRel=rel?rel+'/'+name:name,child=path.join(dir,name),s=await fsp.lstat(child);if(s.isSymbolicLink())throw failure('VOICE_WAKE_UNAVAILABLE');if(s.isDirectory())await checkListed(child,childRel);else if(!s.isFile()||(childRel!=='wake-manifest.json'&&!seen.has(childRel)))throw failure('VOICE_WAKE_UNAVAILABLE');}}
  await checkListed(root);return root;
}
function createWakeEngine({runtimeDirectory,modelDirectory,captureBin,workerPath,executable=process.execPath,spawn=spawnChild,stopProcess=stopTree,groupExists=groupAlive,startTimeoutMs=15000,platform=process.platform,arch=process.arch,osRelease=require('node:os').release(),now=()=>performance.now()}={}){
  let active=null;
  async function inspect(){try{
    if(platform!=='darwin'||arch!=='arm64')return {ready:false,reason:'当前唤醒组件需要 Apple 芯片的 Mac'};
    if(Number(osRelease.split('.')[0])<23)return {ready:false,reason:'贾维斯唤醒需要 macOS 14 或更高版本'};
    await verifyDirectory(runtimeDirectory,['node_modules/sherpa-onnx-node/package.json','node_modules/pinyin-pro/package.json']);
    await verifyDirectory(modelDirectory,['encoder.onnx','decoder.onnx','joiner.onnx','tokens.txt']);
    for(const [file,exec]of [[captureBin,true],[workerPath,false],[executable,true]]){if(typeof file!=='string'||!path.isAbsolute(file)||file.includes('\0'))throw failure('VOICE_WAKE_UNAVAILABLE');await regular(file,{executable:exec,max:exec?512*1024*1024:1024*1024});}
    return {ready:true};
  }catch{return {ready:false,reason:MESSAGES.VOICE_WAKE_UNAVAILABLE};}}
  function notify(job,event){if(job.closing||active!==job)return false;try{job.onEvent?.(event);return !job.closing;}catch{void close(job,'VOICE_WAKE_FAILED');return false;}}
  function close(job,code='VOICE_WAKE_CANCELLED'){
    if(job.cleanup)return job.cleanup;job.closing=true;job.signal=null;clearTimeout(job.timer);
    job.cleanup=(async()=>{
      await job.launch;
      if(job.child){try{await stopProcess(job.child,{graceMs:300});const deadline=Date.now()+1500;while(groupExists(job.child)){if(Date.now()>=deadline)throw failure('VOICE_WAKE_FAILED');await new Promise(r=>setTimeout(r,10));}}catch{code='VOICE_WAKE_FAILED';}}
      job.line='';const residual=groupExists(job.child);if(active===job&&!residual)active=null;
      if(code!=='VOICE_WAKE_CANCELLED'){try{job.onEvent?.({type:'error',code:Object.hasOwn(MESSAGES,code)?code:'VOICE_WAKE_FAILED'});}catch{}}
      if(!job.readySettled){job.readySettled=true;job.reject(failure(code));}
      if(residual)throw failure('VOICE_WAKE_FAILED');
    })();job.cleanup.catch(()=>{});return job.cleanup;
  }
  function start({word='贾维斯',sensitivity='normal',onEvent}={}){
    if(typeof word!=='string'||!/^\p{Script=Han}{2,16}$/u.test(word)||!['low','normal','high'].includes(sensitivity)||(onEvent!==undefined&&typeof onEvent!=='function'))return Promise.reject(failure('VOICE_WAKE_INVALID'));
    if(active)return Promise.reject(failure('VOICE_WAKE_BUSY'));
    const job={word,sensitivity,onEvent,line:'',stderr:0,stderrWindow:now(),stdout:0,stdoutWindow:now(),signal:null,closing:false,readySettled:false};active=job;
    const ready=new Promise((resolve,reject)=>{job.resolve=resolve;job.reject=reject;});
    job.launch=(async()=>{
      const state=await inspect();if(job.closing)return;if(!state.ready){queueMicrotask(()=>close(job,'VOICE_WAKE_UNAVAILABLE'));return;}
      try{
        const env={ELECTRON_RUN_AS_NODE:'1',PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'zh_CN.UTF-8',DYLD_LIBRARY_PATH:path.join(runtimeDirectory,'node_modules/sherpa-onnx-darwin-arm64')};
        // No inherited credentials, NODE_OPTIONS, user scripts or network configuration.
        job.child=spawn(executable,[workerPath],{detached:process.platform!=='win32',stdio:['pipe','pipe','pipe'],shell:false,windowsHide:true,env});
        const child=job.child,fail=code=>{void close(job,code);};
        child.on('error',()=>fail('VOICE_WAKE_FAILED'));child.on('close',()=>{if(!job.closing)fail('VOICE_WAKE_FAILED');});
        for(const stream of [child.stdin,child.stdout,child.stderr])stream.on('error',()=>fail('VOICE_WAKE_FAILED'));
        child.stderr.on('data',b=>{
          if(job.closing)return;const time=now();if(time-job.stderrWindow>=1000){job.stderrWindow=time;job.stderr=0;}
          // Drain diagnostics without retaining their content; only a short burst is fatal.
          if((job.stderr+=Buffer.byteLength(b))>65536)fail('VOICE_WAKE_DIAGNOSTIC_FLOOD');
        });
        child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{
          if(job.closing)return;const length=Buffer.byteLength(chunk);if(length>4096||Buffer.byteLength(job.line)+length>4096){fail('VOICE_WAKE_FAILED');return;}
          const time=now();if(time-job.stdoutWindow>=1000){job.stdoutWindow=time;job.stdout=0;}if((job.stdout+=length)>65536){fail('VOICE_WAKE_DIAGNOSTIC_FLOOD');return;}job.line+=chunk;
          while(job.line.includes('\n')&&!job.closing){const at=job.line.indexOf('\n'),line=job.line.slice(0,at);job.line=job.line.slice(at+1);let event;try{event=JSON.parse(line);}catch{fail('VOICE_WAKE_FAILED');return;}
            if(event?.type==='ready'&&!job.readySettled){if(notify(job,{type:'ready'})){clearTimeout(job.timer);job.readySettled=true;job.resolve({ready:true});}}
            else if(event?.type==='wake'&&job.readySettled&&event.word===job.word)notify(job,{type:'wake',word:job.word});
            else if(event?.type==='signal'){if(!job.readySettled||!validSignal(event)){fail('VOICE_WAKE_FAILED');return;}job.signal={rms:event.rms,peak:event.peak,frames:event.frames,decodes:event.decodes,at:now()};}
            else if(event?.type==='error')fail(Object.hasOwn(MESSAGES,event.code)?event.code:'VOICE_WAKE_FAILED');
          }
        });
        job.timer=setTimeout(()=>fail('VOICE_WAKE_TIMEOUT'),startTimeoutMs);
        child.stdin.write(JSON.stringify({runtimeDirectory,modelDirectory,captureBin,word,sensitivity})+'\n');
      }catch{queueMicrotask(()=>close(job,'VOICE_WAKE_FAILED'));}
    })();job.launch.catch(()=>close(job,'VOICE_WAKE_FAILED'));return ready;
  }
  async function stop(){if(active)await close(active);}
  function getSignal(){const value=!active?.closing&&active?.signal;return value?{rms:value.rms,peak:value.peak,frames:value.frames,decodes:value.decodes,ageMs:Math.max(0,Math.floor(now()-value.at))}:null;}
  return {inspect,start,stop,getSignal};
}
module.exports={createWakeEngine,verifyDirectory};
