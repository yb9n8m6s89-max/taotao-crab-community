'use strict';
const path=require('node:path');
function createPastedImageMaintenance({imageDir,getProjectsDir,trashItem,enabled=true,canRun=()=>true,onResult=()=>{},
  createCleanup=options=>require('./pasted-image-cleanup').createPastedImageCleanup(options),
  setTimer=setTimeout,clearTimer=clearTimeout,maxProtected=10000}){
  const protectedNames=new Set();let tooMany=false,started=false,stopped=false,timer=null,pending=null,controller=null;
  function protect(file){
    if(typeof file!=='string')return;
    const name=path.basename(file).toLowerCase();if(!/^paste-.*\.(png|jpe?g|gif|webp)$/i.test(name))return;
    // Also protects a file selected through an alias. False positives only retain images.
    if(protectedNames.has(name))return;
    if(protectedNames.size>=maxProtected){tooMany=true;return;}
    protectedNames.add(name);
  }
  function ready(){return enabled&&!stopped&&!tooMany&&canRun();}
  function run(){
    if(pending)return pending;
    if(!ready())return Promise.resolve({status:'skipped',reason:'not-idle',trashed:[]});
    controller=new AbortController();const signal=controller.signal;
    pending=(async()=>{
      try{
        const projectsDir=await getProjectsDir();
        if(!ready()||signal.aborted)return {status:'aborted',reason:'interrupted',trashed:[]};
        const cleanup=createCleanup({imageDir,projectsDir,trashItem,isProtected:file=>protectedNames.has(path.basename(file).toLowerCase()),shouldContinue:ready});
        return await cleanup.run({signal});
      }catch{return {status:'skipped',reason:'history-unavailable',trashed:[]};}
    })().then(result=>{try{onResult(result);}catch{}return result;}).finally(()=>{pending=null;controller=null;});
    return pending;
  }
  function schedule(ms){
    if(stopped||!enabled)return;
    timer=setTimer(async()=>{timer=null;try{await run();}finally{schedule(86400000);}},ms);timer?.unref?.();
  }
  function start(){if(started||stopped||!enabled)return;started=true;schedule(60000);}
  function stop(){stopped=true;clearTimer(timer);timer=null;controller?.abort();return pending||Promise.resolve();}
  return {start,stop,run,protect};
}
module.exports={createPastedImageMaintenance};
