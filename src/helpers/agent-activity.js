'use strict';
const fs=require('node:fs'),path=require('node:path');
const RETENTION_MS=10*60*1000;
const isAlive=pid=>{try{process.kill(pid,0);return true;}catch(e){return e.code==='EPERM';}};
function readAgentActivity(dataDir,{now=Date.now,alive=isAlive}={}){
  const dir=path.join(dataDir,'helpers-activity'),merged=new Map(),time=now();
  let files;try{files=fs.readdirSync(dir);}catch{return [];}
  for(const file of files){
    if(!/^[1-9]\d*\.json$/.test(file))continue;
    const full=path.join(dir,file);let parsed,stat;
    try{stat=fs.lstatSync(full);if(!stat.isFile()||stat.size>2*1024*1024)continue;parsed=JSON.parse(fs.readFileSync(full,'utf8'));}catch{continue;}
    if(!Number.isSafeInteger(parsed.pid)||parsed.pid!==Number(file.slice(0,-5)))continue;
    const at=Number.isFinite(parsed.at)?Math.min(parsed.at,stat.mtimeMs):stat.mtimeMs;
    // 活跃进程每30秒心跳；陈旧文件即使PID被复用也不能复活旧任务。
    if(time-at>=RETENTION_MS){try{fs.unlinkSync(full);}catch{}continue;}
    const pidAlive=alive(parsed.pid);
    for(const raw of Array.isArray(parsed.jobs)?parsed.jobs:[]){
      if(!raw||typeof raw.key!=='string')continue;
      let job={...raw,pidAlive};
      if(job.running===true&&!pidAlive)job={...job,running:false,exitCode:null,interrupted:true,endedAt:at};
      if(!job.running&&time-(job.endedAt||job.lastAt||at)>=RETENTION_MS)continue;
      const old=merged.get(job.key);if(!old||(job.lastAt||0)>=(old.lastAt||0))merged.set(job.key,job);
    }
  }
  return [...merged.values()].sort((a,b)=>(b.startAt||0)-(a.startAt||0));
}
module.exports={readAgentActivity};
