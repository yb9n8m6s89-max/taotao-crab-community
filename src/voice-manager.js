'use strict';
const {spawn:spawnChild}=require('node:child_process');
const {stopProcess:stopTree}=require('./process-tree');
function createVoiceManager({spawn=spawnChild,stopProcess=stopTree,graceMs=2000}={}) {
  const jobs=new Map(),stopping=new Set(),ownerStops=new Map();
  const emit=(wc,event)=>{if(!wc.isDestroyed())wc.send('voice:event',event);};
  const released=job=>{if(job.released)return;job.released=true;try{Promise.resolve(job.onStopped?.()).catch(()=>{});}catch{}};
  const terminate=job=>{
    if(job.cleanup)return job.cleanup;
    clearTimeout(job.timer);if(jobs.get(job.wc.id)===job)jobs.delete(job.wc.id);
    const owned=ownerStops.get(job.wc.id)||new Set();ownerStops.set(job.wc.id,owned);
    const pending=Promise.resolve().then(()=>stopProcess(job.p)).then(()=>released(job));job.cleanup=pending;
    stopping.add(pending);owned.add(pending);
    const settled=()=>{stopping.delete(pending);owned.delete(pending);if(!owned.size&&ownerStops.get(job.wc.id)===owned)ownerStops.delete(job.wc.id);};
    pending.then(settled,settled);return pending;
  };
  function start(wc,bin,locale,{onStopped}={}) {
    if(jobs.has(wc.id))return true;
    let p;try{p=spawn(bin,[locale],{detached:process.platform!=='win32',stdio:['pipe','pipe','pipe']});}
    catch(e){emit(wc,{type:'error',message:e.message});return false;}
    const job={p,wc,buf:'',timer:null,onStopped,released:false,cleanup:null};jobs.set(wc.id,job);
    const current=()=>jobs.get(wc.id)===job;
    const failed=e=>{if(!current())return;emit(wc,{type:'error',message:e.message});terminate(job);};
    p.on('error',failed);p.stdin.on?.('error',failed);
    p.stdout.setEncoding('utf8');p.stdout.on('data',data=>{
      if(!current())return;job.buf+=data;
      if(job.buf.length>1024*1024)return failed(new Error('语音识别输出过长，已停止'));
      let i;while((i=job.buf.indexOf('\n'))>=0){const line=job.buf.slice(0,i);job.buf=job.buf.slice(i+1);try{emit(wc,JSON.parse(line));}catch{}}
    });
    p.stderr.on('data',()=>{});
    p.on('close',()=>{if(!current())return;clearTimeout(job.timer);jobs.delete(wc.id);released(job);emit(wc,{type:'end'});});
    return true;
  }
  function stop(id) {
    const job=jobs.get(id);if(!job)return true;
    if(job.timer)return true;
    job.timer=setTimeout(()=>{terminate(job);emit(job.wc,{type:'end'});},graceMs);
    const failed=e=>{if(jobs.get(id)!==job)return;emit(job.wc,{type:'error',message:e.message});terminate(job);};
    try{if(job.p.stdin.writable)job.p.stdin.write('stop\n',e=>{if(e)failed(e);});else failed(new Error('语音输入已关闭'));}catch(e){failed(e);}
    return true;
  }
  async function closeWindow(id){const job=jobs.get(id);if(job)terminate(job);await Promise.all([...(ownerStops.get(id)||[])]);}
  async function stopAll(){for(const job of [...jobs.values()])terminate(job);await Promise.all([...stopping]);}
  return {start,stop,closeWindow,stopAll,get size(){return jobs.size;}};
}
module.exports={createVoiceManager};
