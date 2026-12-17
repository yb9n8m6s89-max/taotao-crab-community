'use strict';
// Local sidebar metadata and focus routing. Transcript contents stay on the existing history/event channels.
function createDesktopTasks({snapshot,getSession,owner,windowFor,validateCwd,broadcast}) {
  let last='';
  function list(){
    const tasks=[];
    for(const item of snapshot().convs||[]){
      if(typeof item.key!=='string' || !item.key || item.key.length>256)continue;
      const session=getSession(item.key);let cwd;
      try{cwd=validateCwd(session?.opts.cwd||item.cwd);}catch{continue;}
      const sid=session?.sessionId||item.sessionId,model=session?.opts.model??item.modelRef;
      tasks.push({key:item.key,runId:typeof item.runId==='string'?item.runId:null,sessionId:typeof sid==='string'?sid.slice(0,256):null,cwd,title:typeof item.title==='string'?item.title.slice(0,300):'运行中的对话',running:session?!!(session.occupied||session.busy||session.starting):!!item.running,modelRef:typeof model==='string'?model.slice(0,4096):'',phase:typeof item.phase==='string'?item.phase.slice(0,120):'',startedAt:Number.isFinite(item.startedAt)?item.startedAt:0});
    }
    return tasks;
  }
  function focus(sender,key){
    if(typeof key!=='string')throw Error('任务标识无效');
    const task=list().find(item=>item.key===key);if(!task)throw Error('任务不存在或工作区已移除');
    const session=getSession(key),original=owner({convKey:key});
    if(!original && !session)throw Error('任务窗口已关闭，请从历史记录重新打开');
    const window=original||windowFor(sender);
    if(!window || window.isDestroyed() || window.webContents.isDestroyed())throw Error('任务窗口不可用');
    const restore=!original;
    if(restore)session.owner=window.webContents;
    if(window.isMinimized?.())window.restore();window.show();window.focus();
    window.webContents.send('app:focus-conv',{...task,convKey:key,restore,permissionMode:session?.opts.permissionMode||'default',streamId:session?.currentStreamId||null});
    if(restore)for(const [requestId,request] of session.permissions||[])window.webContents.send('claude:event',{convKey:key,msg:{type:'control_request',request_id:requestId,request}});
    return true;
  }
  function publish(){const tasks=list(),serialized=JSON.stringify(tasks);if(serialized===last)return;last=serialized;broadcast('tasks:updated',tasks);}
  return {list,focus,publish};
}
module.exports={createDesktopTasks};
