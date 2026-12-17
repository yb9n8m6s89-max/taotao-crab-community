'use strict';
// 原生发行单文件；只在校验、自检均通过且所有对话空闲后发布到数字文件名。
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {downloadRelease,verifyMacBinary,VERSION,RELEASE_ORIGIN}=require('./claude-release');
const {checkClaudeBinary}=require('./claude-contract');
const DEFAULT_INTERVAL_MS=6*60*60*1000;
const error=code=>Object.assign(new Error(code),{code});
const valid=v=>typeof v==='string'&&v.length<=40&&VERSION.test(v);
const newer=(a,b)=>valid(a)&&valid(b)&&a.split('.').reduce((r,n,i)=>r||Math.sign(Number(n)-Number(b.split('.')[i])),0)>0;
function createClaudeUpdates({versionsDir,tempRoot,currentVersion=()=>null,launcherSupportsPin=()=>false,occupied=()=>0,fetchImpl=fetch,downloadImpl=downloadRelease,checkImpl=checkClaudeBinary,verifyImpl=verifyMacBinary,log=()=>{},intervalMs=DEFAULT_INTERVAL_MS}={}){
 if(!path.isAbsolute(versionsDir||'')||!path.isAbsolute(tempRoot||''))throw error('CLI_UPDATE_CONFIG');
 let selected=null,previous=null,latest=null,latestAt=0,phase='idle',failure=null,failures=[],staged=null,pending=null,operation=null,checker=null,stopped=false,timer,poll,watcher,controller;
 const listeners=new Set(),file=v=>path.join(versionsDir,v),pin=path.join(versionsDir,'.pinned-version'),history=path.join(versionsDir,'.previous-version');
 const regular=v=>{if(!valid(v))return false;try{const s=fs.lstatSync(file(v));fs.accessSync(file(v),fs.constants.X_OK);return s.isFile()&&!s.isSymbolicLink();}catch{return false;}};
 const smallVersion=target=>{try{const s=fs.lstatSync(target);if(!s.isFile()||s.isSymbolicLink()||s.size>128)return null;const v=fs.readFileSync(target,'utf8').trim();return valid(v)?v:null;}catch{return null;}};
 const current=()=>selected||(valid(currentVersion())?currentVersion():null);
 const pinSupport=()=>{try{return launcherSupportsPin()===true;}catch{return false;}};
 const status=()=>({launcherSupportsPin:pinSupport(),phase,current:current(),previous:regular(previous)?previous:null,latest,latestAt,latestInstalled:regular(latest),available:newer(latest,current()),pendingVersion:pending?.version||null,waiting:pending?Math.max(0,Number(occupied())||0):0,error:failure,failures:[...failures],releaseNotes:'https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md'});
 const emit=()=>{const value=status();for(const f of listeners)try{f(value);}catch{}};
 function record(code){failure=code;phase='failed';log('CLI_UPDATE_FAILED',code,...failures);}
 function clean(){if(staged){fs.rmSync(path.dirname(staged),{recursive:true,force:true});staged=null;}}
 function atomicPin(version,target=pin){const tmp=target+'.'+crypto.randomUUID();let fd;try{fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,version+'\n');fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(tmp,target);}finally{if(fd!==undefined)fs.closeSync(fd);fs.rmSync(tmp,{force:true});}}
 function refresh(){
  if(operation||pending||occupied())return status();
  try{const v=smallVersion(pin);if(regular(v)&&selected!==v){const last=smallVersion(history);previous=regular(last)&&last!==v?last:selected;selected=v;emit();}}catch{}
  return status();
 }
 async function checkOnce(){
  if(stopped)return status();if(checker)return checker;
  checker=(async()=>{try{const res=await fetchImpl(RELEASE_ORIGIN+'/latest',{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(15000)});if(res.ok&&res.body){let s='';for await(const part of res.body){s+=Buffer.from(part);if(Buffer.byteLength(s)>128)throw Error();}s=s.trim();if(valid(s))latest=s;}}catch{}finally{latestAt=Date.now();emit();}})().then(status);
  try{return await checker;}finally{checker=null;}
 }
 function drain(){
  if(stopped||!pending||occupied())return status();
  const target=pending.version;let published=false;phase='switching';
  try{
   // 同步临界段：这里到更新 selected 之间没有 await，不会插入新的发送。
   if(staged){fs.linkSync(staged,file(target));published=true;fs.unlinkSync(staged);}
   if(!regular(target))throw error('CLI_NATIVE_FILE_MISSING');
   const prior=regular(current())?current():null;if(prior)atomicPin(prior,history);else fs.rmSync(history,{force:true});atomicPin(target);previous=prior;selected=target;pending=null;phase='idle';failure=null;clean();log('CLI_UPDATE_SWITCHED',target);
  }catch(e){if(published)try{fs.unlinkSync(file(target));}catch{}record(e.code==='EEXIST'?'CLI_VERSION_EXISTS':'CLI_SWITCH_FAILED');pending=null;clean();}
  emit();return status();
 }
 function begin(work){
  if(stopped)throw error('CLI_UPDATES_STOPPED');if(operation||pending)throw error('CLI_UPDATE_BUSY');
  controller=new AbortController();failure=null;failures=[];
  const job=work().catch(e=>{if(!stopped)record(typeof e.code==='string'&&/^CLI_[A-Z0-9_]+$/.test(e.code)?e.code:'CLI_UPDATE_FAILED');pending=null;clean();}).finally(()=>{operation=null;controller=null;emit();});operation=job;return job.then(status);
 }
 async function verifyAndQueue(version,download){
  let binary=file(version);
  if(download){
   fs.mkdirSync(versionsDir,{recursive:true,mode:0o700});const stage=path.join(versionsDir,'.staging');fs.mkdirSync(stage,{recursive:true,mode:0o700});if(!fs.lstatSync(stage).isDirectory()||fs.lstatSync(stage).isSymbolicLink())throw error('CLI_STAGING_INVALID');
   const dir=fs.mkdtempSync(path.join(stage,'release-'));fs.writeFileSync(path.join(dir,'owner.json'),JSON.stringify({pid:process.pid}),{mode:0o600});staged=path.join(dir,'claude');binary=staged;phase='downloading';emit();await downloadImpl({version,destination:binary,fetchImpl,signal:controller.signal});
  }else{if(!regular(version))throw error('CLI_NATIVE_FILE_MISSING');await verifyImpl(binary);}
  if(stopped)throw error('CLI_UPDATES_STOPPED');phase='verifying';emit();const result=await checkImpl(binary,{version,tempRoot});if(stopped)throw error('CLI_UPDATES_STOPPED');
  if(!result?.ok){failures=(result?.failures||['CLI_CONTRACT_FAILED']).filter(x=>typeof x==='string'&&/^CLI_[A-Z0-9_]+$/.test(x)).slice(0,30);throw error('CLI_SELF_CHECK_FAILED');}
  pending={version};phase='waiting';emit();drain();
 }
 async function update(){if(!valid(latest)||!newer(latest,current()))throw error('CLI_NO_NEW_VERSION');return begin(()=>verifyAndQueue(latest,!regular(latest)));}
 async function rollback(){if(!regular(previous)||previous===current())throw error('CLI_NO_PREVIOUS');const v=previous;return begin(()=>verifyAndQueue(v,false));}
 function cleanupStaging(){
  if(operation||pending)return;
  const stage=path.join(versionsDir,'.staging');
  try{const stat=fs.lstatSync(stage);if(!stat.isDirectory()||stat.isSymbolicLink())return;
   for(const entry of fs.readdirSync(stage,{withFileTypes:true})){
    if(!entry.name.startsWith('release-')||!entry.isDirectory()||entry.isSymbolicLink())continue;
    const dir=path.join(stage,entry.name);if(fs.lstatSync(dir).isSymbolicLink()||!fs.lstatSync(dir).isDirectory())continue;
    let alive=false;try{const owner=path.join(dir,'owner.json'),s=fs.lstatSync(owner);if(s.isFile()&&!s.isSymbolicLink()&&s.size<=128){const pid=JSON.parse(fs.readFileSync(owner,'utf8')).pid;if(Number.isInteger(pid)&&pid>0){try{process.kill(pid,0);alive=true;}catch(e){alive=e.code==='EPERM';}}}}catch{}
    if(!alive)fs.rmSync(dir,{recursive:true,force:true});
   }
  }catch(error){if(error?.code!=='ENOENT')log('CLI_STAGING_CLEANUP_FAILED');}
 }
 function start(){if(stopped||timer)return;cleanupStaging();refresh();timer=setInterval(()=>checkOnce(),intervalMs);poll=setInterval(()=>{if(pending)drain();else refresh();},500);timer.unref?.();poll.unref?.();try{watcher=fs.watch(versionsDir,()=>{refresh();emit();});watcher.on('error',()=>{});watcher.unref?.();}catch{}checkOnce();}
 function stop(){stopped=true;controller?.abort();clearInterval(timer);clearInterval(poll);watcher?.close();if(!operation){pending=null;clean();}listeners.clear();return operation||Promise.resolve();}
 return{status,subscribe:f=>{listeners.add(f);return()=>listeners.delete(f);},checkOnce,update,rollback,drain,refresh,start,stop,selectedPath:()=>selected&&regular(selected)?file(selected):null};
}
module.exports={createClaudeUpdates,DEFAULT_INTERVAL_MS};
