'use strict';

// This runs only in the main process; the cancellation token never crosses IPC.
function createPhoneVoiceControl({controller,assertOwner,createId,timeoutMs=110000,setTimer=setTimeout,clearTimer=clearTimeout}){
  return async(owner,operation,guard,registerCancel,phoneTask)=>{
    assertOwner(owner);guard();
    if(operation==='open')return {status:'ok',text:'已打开手机语音'};
    if(operation==='new')return {status:'ok',text:'请确认新建语音'};
    if(operation==='history')return {status:'ok',text:'已打开语音历史'};
    if(operation==='handoff'&&!phoneTask)return controller.getState(owner).plan?.id?{status:'ok',text:'请核对方案，再点击让 Claude 去执行。'}:{status:'failed',error:'请先整理方案，再交给 Claude。'};
    if(operation==='end')return {status:'ok',text:'请确认结束手机语音'};
    if(operation==='pause'){controller.pause(owner);return {status:'ok',text:'手机语音已暂停'};}
    if(operation==='resume'){controller.resume(owner);return {status:'ok',text:'手机语音已继续'};}
    if(!['summarize','handoff'].includes(operation)||typeof registerCancel!=='function'||operation==='handoff'&&(typeof phoneTask!=='string'||!phoneTask.trim()||Array.from(phoneTask).length>200))return {status:'denied',error:'请在电脑上确认'};
    const requestId=createId();registerCancel(()=>controller.cancelRequest(owner,requestId));
    const timer=setTimer(()=>controller.cancelRequest(owner,requestId),timeoutMs);timer.unref?.();
    let job;
    try{
      guard();job=operation==='handoff'?controller.ensurePlan(owner,{requestId,text:phoneTask,choice:'new',assertCurrent:guard}):controller.summarize(owner,{requestId,assertCurrent:guard});
      try{guard();}catch(error){Promise.resolve(job).catch(()=>{});throw error;}
      await job;assertOwner(owner);guard();return {status:'ok',text:operation==='handoff'?'新方案已整理，请核对后点击让 Claude 去执行。':'方案已整理'};
    }catch(error){controller.cancelRequest(owner,requestId);throw error;}
    finally{clearTimer(timer);}
  };
}
module.exports={createPhoneVoiceControl};
