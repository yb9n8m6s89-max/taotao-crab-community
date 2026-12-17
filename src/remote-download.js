'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFile}=require('node:child_process');
const {createPathPolicy,within}=require('./path-policy');
const {sensitiveName}=require('./voice/safety');
const MAX_SIZE=500*1024*1024,MAX_STAGE=1024*1024*1024,CHUNK=512*1024,IDLE_MS=120000;
const MIME={'.zip':'application/zip','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.mp4':'video/mp4','.mov':'video/quicktime','.webm':'video/webm','.wav':'audio/wav','.mp3':'audio/mpeg','.m4a':'audio/mp4','.aac':'audio/aac','.ogg':'audio/ogg','.flac':'audio/flac','.pdf':'application/pdf','.txt':'text/plain','.md':'text/markdown','.json':'application/json','.csv':'text/csv'};
function createDownloads({getConfig,dataDir,helper=path.join(__dirname,'../build/phone-file-helper'),home=os.homedir(),send,sendBinary,idleMs=IDLE_MS}){
 const jobs=new Map(),pending=new Set(),tempRoot=path.join(dataDir,'remote-downloads');
 // 上次异常退出时可能留下打包中的临时文件：启动时这里还没有任何下载任务，整个目录可以安全清掉。
 try{fs.rmSync(tempRoot,{recursive:true,force:true});}catch{}
 const denied=[dataDir,path.join(home,'Library/Application Support/Claude-CLI-Desktop'),...['.ssh','.claude','.codex','.aws','.gnupg','Library/Keychains'].map(n=>path.join(home,n))];
 const identity=m=>typeof m.from==='string'&&/^[\w.:-]{1,128}$/.test(m.from)&&typeof m.source==='string'&&/^[a-f0-9]{64}$/.test(m.source)&&typeof m.reqId==='string'&&/^[\w-]{1,128}$/.test(m.reqId);
 const reply=(m,t,extra={})=>send({t,to:m.from,reqId:m.reqId,...extra});
 function touch(j){clearTimeout(j.timer);j.timer=setTimeout(()=>{reply(j,'download_error',{error:'下载超时，请重试'});drop(j);},idleMs);j.timer.unref?.();}
 function assertActive(j){if(j.cancelled||jobs.get(j.from)!==j)throw Error('下载已取消');}
 async function drop(j){if(j.cleanup)return j.cleanup;j.cancelled=true;clearTimeout(j.timer);if(jobs.get(j.from)===j)jobs.delete(j.from);j.child?.kill();
  j.cleanup=(async()=>{await j.work?.catch(()=>{});if(j.temp)await fs.promises.rm(j.temp,{recursive:true,force:true});})();pending.add(j.cleanup);j.cleanup.finally(()=>pending.delete(j.cleanup));return j.cleanup;
 }
 function resolve(m){
  if(typeof m.cwd!=='string'||!path.isAbsolute(m.cwd))throw Error('请先明确选择工作区');
  const cfg=getConfig(),roots=[...(Array.isArray(cfg.workspaces)?cfg.workspaces:[]),cfg.currentWorkspace].filter(Boolean);
  const policy=createPathPolicy({roots,denied}),cwd=policy.resolveRead(m.cwd,{kind:'directory'});
  if(typeof m.path!=='string'||!m.path||m.path.length>4096||m.path.includes('\0'))throw Error('下载路径无效');
  const file=path.resolve(cwd,m.path);if(!within(file,cwd))throw Error('文件不属于所选工作区');
  if(sensitiveName(file))throw Error('敏感文件不能下载');
  // Every component is checked again by the descriptor-based helper before reading.
  let part=cwd;for(const name of path.relative(cwd,file).split(path.sep).filter(Boolean)){part=path.join(part,name);if(fs.lstatSync(part).isSymbolicLink())throw Error('不能下载符号链接');}
  const full=policy.resolveRead(file,{kind:'any'});if(full!==file||!within(full,cwd))throw Error('不能下载符号链接');
  return {cwd,file,rootStat:fs.statSync(cwd,{bigint:true})};
 }
 function statFile(file){const st=fs.lstatSync(file,{bigint:true});if(!st.isFile()||st.nlink!==1n)throw Error('只支持没有硬链接的普通文件');if(st.size>BigInt(MAX_SIZE))throw Error('文件太大了（最大 500 MB）');return st;}
 function run(j,command,args,options){
  assertActive(j);return new Promise((resolve,reject)=>{j.child=execFile(command,args,options,(error,stdout)=>{j.child=null;if(error)return reject(Error(j.cancelled?'下载已取消':'文件读取或打包失败，请确认文件未变化后重试'));resolve(stdout);});});
 }
 async function readChunk(j,root,file,rootStat,st,offset,length){
  const relative=path.relative(root,file);if(!relative||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw Error('文件路径无效');
  const data=await run(j,helper,[root,relative,String(rootStat.dev),String(rootStat.ino),String(offset),String(length),String(st.dev),String(st.ino),String(st.size),String(st.mtimeNs),String(st.ctimeNs)],{encoding:'buffer',env:{},timeout:30000,maxBuffer:CHUNK+8});
  assertActive(j);if(data.length!==length+8||data.readBigUInt64BE()!==st.size)throw Error('文件读取不完整，请重试');return data.subarray(8);
 }
 async function archive(j){
  fs.mkdirSync(tempRoot,{recursive:true,mode:0o700});j.temp=fs.mkdtempSync(path.join(tempRoot,'zip-'));const stage=path.join(j.temp,'stage');fs.mkdirSync(stage,{mode:0o700});
  const top=path.basename(j.file)||'工作区',dest=path.join(stage,top);let count=0,total=0;
  async function copy(dir,out,depth){
   assertActive(j);if(depth>64||++count>100000)throw Error('文件夹内容过多，请先选择较小的文件夹');
   fs.mkdirSync(out,{mode:0o700});
   const entries=fs.readdirSync(dir,{withFileTypes:true});
   for(const entry of entries){assertActive(j);const source=path.join(dir,entry.name),target=path.join(out,entry.name);
    if(sensitiveName(source)||entry.isSymbolicLink()||(!entry.isFile()&&!entry.isDirectory()))continue;
    // Recheck policy to exclude data/config subdirectories even inside a broad workspace.
    try{const p=resolve({...j,path:source});if(p.file!==source)continue;}catch{continue;}
    if(entry.isDirectory()){await copy(source,target,depth+1);continue;}
    const st=statFile(source);total+=Number(st.size);if(total>MAX_STAGE)throw Error('文件夹太大了（打包前最多 1 GB），请选小一点的文件夹');const fd=fs.openSync(target,'wx',0o600);try{for(let offset=0;offset<Number(st.size);offset+=CHUNK){touch(j);const bytes=await readChunk(j,j.cwd,source,j.rootStat,st,offset,Math.min(CHUNK,Number(st.size)-offset));for(let written=0;written<bytes.length;){const count=fs.writeSync(fd,bytes,written,bytes.length-written);if(count<=0)throw Error('临时文件写入失败');written+=count;}}}finally{fs.closeSync(fd);}
   }
  }
  await copy(j.file,dest,0);assertActive(j);touch(j);
  const zip=path.join(j.temp,'download.zip');
  await run(j,'/usr/bin/zip',['-q','-r',zip,'--',top],{cwd:stage,env:{PATH:'/usr/bin:/bin'},timeout:120000,maxBuffer:65536});assertActive(j);
  j.file=zip;j.cwd=j.temp;j.rootStat=fs.statSync(j.temp,{bigint:true});j.name=top+'.zip';j.st=statFile(zip);
  await fs.promises.rm(stage,{recursive:true,force:true});
 }
 async function start(j){
  try{
   Object.assign(j,resolve(j));j.name=path.basename(j.file);
   if(fs.lstatSync(j.file).isDirectory())await archive(j);else j.st=statFile(j.file);
   assertActive(j);j.size=Number(j.st.size);j.seq=-1;j.received=0;j.waiting=true;touch(j);
   if(!reply(j,'download_ready',{size:j.size,name:j.name,mime:MIME[path.extname(j.name).toLowerCase()]||'application/octet-stream',chunkSize:CHUNK}))throw Error('下载连接已断开');
  }catch(e){if(!j.cancelled)reply(j,'download_error',{error:e.code==='ENOENT'?'文件不存在':e.code?'文件读取失败，请重试':e.message});throw e;}
 }
 async function next(j,m){
  try{
   if(!j.waiting||m.seq!==j.seq||m.received!==j.received)throw Error('下载确认顺序不对，请重试');j.waiting=false;touch(j);
   if(j.seq>=0&&j.received===j.size)return 'complete';
   // Removing a workspace during a download revokes further reads.
   if(!j.temp)resolve(j);else resolve({...j,cwd:j.originalCwd,path:j.originalPath});
   const length=Math.min(CHUNK,j.size-j.received),bytes=await readChunk(j,j.cwd,j.file,j.rootStat,j.st,j.received,length);
   const h={t:'download_chunk',to:j.from,reqId:j.reqId,seq:j.seq+1,offset:j.received,last:j.received+length===j.size};
   if(!sendBinary(h,bytes))throw Error('下载连接忙碌或已断开，请重试');j.seq++;j.received+=length;j.waiting=true;touch(j);return false;
  }catch(e){if(!j.cancelled)reply(j,'download_error',{error:e.code?'文件读取失败，请重试':e.message});return true;}
 }
 async function handle(m){
  if(!identity(m))return;
  let j=jobs.get(m.from);
  if(m.t==='download'){
   if(j)return reply(m,'download_error',{error:'已有下载进行中，请先完成或取消'});
   j={...m,originalCwd:m.cwd,originalPath:m.path,cancelled:false};jobs.set(m.from,j);touch(j);j.work=start(j);
   try{await j.work;}catch{await drop(j);}return;
  }
  if(!j||j.reqId!==m.reqId||j.source!==m.source)return;
  if(m.t==='download_cancel')return drop(j);
  if(m.t==='download_ack'){
   if(j.busy)return; j.busy=true;j.work=next(j,m);const done=await j.work;j.busy=false;if(done){await drop(j);if(done==='complete')reply(j,'download_complete');}
  }
 }
 async function disconnect(m){const j=jobs.get(m.from);if(j&&(!m.source||m.source===j.source))await drop(j);}
 async function reset(){await Promise.all([...jobs.values()].map(drop));await Promise.all([...pending]);}
 return {handle,disconnect,reset};
}
module.exports={createDownloads,MAX_SIZE,CHUNK};
