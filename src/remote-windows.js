'use strict';
function createRemoteWindows({getWindows,getSessions,activeWindow,createWindow,send,getRunId=()=>null,validateCommand=()=>{},setTimer=setTimeout,clearTimer=clearTimeout}) {
  const states=new Map();
  const live=()=>getWindows().filter(w=>!w.isDestroyed() && !w.webContents.isDestroyed());
  function update(wc,state){if(live().some(w=>w.webContents===wc)){
    states.set(wc.id,state);
    for(const c of state.convs||[]){const s=getSessions().get(c.key);if(s && (!s.owner || s.owner===wc) && typeof c.title==='string')s.displayTitle=c.title.slice(0,300);}
  }}
  function findSession(cmd){return getSessions().get(cmd.convKey) || [...getSessions().values()].find(s=>(!cmd.cwd||s.opts.cwd===cmd.cwd)&&((cmd.sessionId && s.sessionId===cmd.sessionId) || (cmd.convKey && s.sessionId===cmd.convKey)));}
  function owner(cmd){
    const windows=live(),s=findSession(cmd);
    const main=windows.find(w=>s?.owner===w.webContents);if(main)return main;
    return windows.find(w=>(states.get(w.webContents.id)?.convs||[]).some(c=>(!cmd.cwd||c.cwd===cmd.cwd)&&((cmd.convKey && (c.key===cmd.convKey || c.sessionId===cmd.convKey)) || (cmd.sessionId && c.sessionId===cmd.sessionId)))) || null;
  }
  function queue(w,cmd){
    const wc=w.webContents;
    let done=false,delayed,deadline;
    const cleanup=()=>{done=true;clearTimer(delayed);clearTimer(deadline);wc.removeListener('did-finish-load',loaded);wc.removeListener('destroyed',failed);wc.removeListener('did-fail-load',loadFailed);};
    const failed=reason=>{
      if(done)return;cleanup();
      if(cmd.reqId)send({t:cmd.t==='open'?'history':'ack',to:cmd.from,reqId:cmd.reqId,ok:false,error:typeof reason==='string'?reason:'对话窗口已关闭或未能加载，请重新打开后重试'});
    };
    const loadFailed=(_event,_code,_description,_url,isMainFrame)=>{if(isMainFrame!==false)failed();};
    const loaded=()=>{delayed=setTimer(run,800);};
    const run=()=>{
      if(done)return;
      if(w.isDestroyed() || wc.isDestroyed())return failed();
      try{validateCommand(cmd);}catch(error){return failed(error.message);}
      cleanup();
      wc.send('remote:cmd',cmd);
    };
    if(wc.isLoading()){
      wc.once('did-finish-load',loaded);wc.once('destroyed',failed);wc.on('did-fail-load',loadFailed);deadline=setTimer(failed,30000);
    }else run();
    return wc;
  }
  function deliver(cmd){
    const windows=live();
    if(cmd.t==='_sync'){
      for(const w of windows.length?windows:[createWindow()])queue(w,cmd);
      return;
    }
    return queue(owner(cmd) || activeWindow() || windows[0] || createWindow(),cmd);
  }
  function snapshot(){
    const windows=live(),available=windows.map(w=>states.get(w.webContents.id)).filter(Boolean);
    const base=states.get(activeWindow()?.webContents.id) || available[0] || {};
    const convs=new Map(),history=new Map();
    for(const state of available){
      for(const c of state.convs||[]){const prior=convs.get(c.key);if(!prior || c.running)convs.set(c.key,{...c});}
      for(const s of state.sessions||[])history.set(s.cwd+'\0'+s.id,s);
    }
    for(const s of getSessions().values()){
      const previous=convs.get(s.convKey);
      if(!previous && !s.busy && !s.starting)continue;
      convs.set(s.convKey,{...previous,key:s.convKey,sessionId:s.sessionId,cwd:s.opts.cwd,model:s.opts.model,modelRef:(s.busy||s.starting)?s.opts.model||'':previous?.modelRef??s.opts.model??'',title:previous?.title||s.displayTitle||'运行中的对话',running:!!(s.busy||s.starting),runId:(s.busy||s.starting)?getRunId(s):null,perms:[...(s.permissions?.keys()||[])]});
    }
    return {...base,t:'state',convs:[...convs.values()],sessions:[...history.values()].sort((a,b)=>(b.mtime||0)-(a.mtime||0)),updatedAt:Date.now(),complete:available.length===windows.length};
  }
  const sessionViewCount=(cwd,id)=>live().filter(w=>(states.get(w.webContents.id)?.convs||[]).some(c=>c.cwd===cwd&&c.sessionId===id)).length;
  return {update,deliver,snapshot,owner,findSession,sessionViewCount,broadcast:cmd=>{for(const w of live())queue(w,cmd);},remove:id=>states.delete(id)};
}
module.exports={createRemoteWindows};
