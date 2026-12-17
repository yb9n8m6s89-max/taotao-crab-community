'use strict';
const crypto=require('node:crypto'),path=require('node:path');
const LIMIT=500,MODES=new Set(['default','acceptEdits','plan','bypassPermissions','dontAsk','auto']);
const validId=id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
const validRef=id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(id);
const messages={VOICE_EXECUTION_ARGUMENT:'执行窗口参数无效',VOICE_EXECUTION_DISABLED:'当前运行模式不允许启动方案',VOICE_EXECUTION_CLOSED:'执行窗口已关闭或尚不可用',VOICE_EXECUTION_QUITTING:'应用正在退出，不能启动方案',VOICE_EXECUTION_TIMEOUT:'执行窗口响应超时，未启动 Claude',VOICE_EXECUTION_UNKNOWN:'启动结果需要确认，请检查对应对话；系统不会自动重复执行',VOICE_EXECUTION_FAILED:'无法打开执行对话，请检查窗口状态',VOICE_EXECUTION_LIMIT:'执行交接数量已达上限，不能启动更多方案',VOICE_EXECUTION_UNSUPPORTED:'当前版本不能交给已有对话，请改用新建窗口',VOICE_EXECUTION_BUSY:'这个对话正在执行任务，请等它结束后再交给它'};
const DESTINATIONS=new Set(['new-window','current-window','existing-session']);
const failure=code=>Object.assign(new Error(messages[code]),{code});

function createDesktopLauncher({createWindow,getWindow,isWindow,startSession,startExistingSession,validatePhoneOwner,assertSourceOwner,isQuitting=()=>false,disabled=()=>false,timeoutMs=15000}={}){
  if([createWindow,getWindow,isWindow,startSession,isQuitting,disabled].some(fn=>typeof fn!=='function')||
    (startExistingSession!==undefined&&typeof startExistingSession!=='function')||
    (assertSourceOwner!==undefined&&typeof assertSourceOwner!=='function')||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>300000)throw failure('VOICE_EXECUTION_ARGUMENT');
  const executions=new Map(),windows=new Map();let disposed=false;
  function permitted(){
    if(disposed)throw failure('VOICE_EXECUTION_CLOSED');
    try{if(disabled())throw failure('VOICE_EXECUTION_DISABLED');if(isQuitting())throw failure('VOICE_EXECUTION_QUITTING');}
    catch(error){throw Object.hasOwn(messages,error?.code)?failure(error.code):failure('VOICE_EXECUTION_DISABLED');}
  }
  function validWindow(win,wc=win?.webContents){
    try{return !!win&&!!wc&&isWindow(win)===true&&win.webContents===wc&&Number.isSafeInteger(wc.id)&&wc.id>0&&typeof wc.isDestroyed==='function'&&!wc.isDestroyed()&&typeof wc.send==='function'&&typeof wc.on==='function'&&typeof wc.removeListener==='function';}catch{return false;}
  }
  function authenticate(wc){try{const win=getWindow(wc);return validWindow(win,wc)?win:null;}catch{return null;}}
  function finish(entry,error,result){
    if(entry.done)return;entry.done=true;clearTimeout(entry.timer);
    const resolve=entry.resolve,reject=entry.reject;
    entry.payload=null;entry.win=null;entry.wc=null;entry.resolve=null;entry.reject=null;entry.timer=null;
    if(error)reject(error);else resolve(result);
  }
  function stop(entry,code){finish(entry,failure(code==='VOICE_EXECUTION_BUSY'?code:entry.started?'VOICE_EXECUTION_UNKNOWN':code));}
  function forget(watch){
    if(windows.get(watch.wc.id)!==watch)return;
    windows.delete(watch.wc.id);for(const [event,handler] of watch.listeners)watch.wc.removeListener(event,handler);
    for(const entry of executions.values())if(!entry.done&&entry.wc===watch.wc)stop(entry,'VOICE_EXECUTION_CLOSED');
  }
  function closeWindow(wcId){const watch=windows.get(wcId);if(watch)forget(watch);}
  function track(win){
    if(!validWindow(win))throw failure('VOICE_EXECUTION_CLOSED');const wc=win.webContents;
    for(const watch of windows.values())if(!validWindow(watch.win,watch.wc))forget(watch);
    const existing=windows.get(wc.id);
    if(existing){if(existing.wc!==wc||existing.win!==win)throw failure('VOICE_EXECUTION_CLOSED');return existing;}
    if(windows.size>=LIMIT)throw failure('VOICE_EXECUTION_LIMIT');
    const watch={win,wc,ready:false,listeners:[]};windows.set(wc.id,watch);
    const gone=()=>forget(watch),navigation=(_event,_url,inPlace,isMainFrame)=>{if(isMainFrame&&!inPlace)forget(watch);};
    for(const [event,handler] of [['destroyed',gone],['render-process-gone',gone],['did-start-navigation',navigation]]){wc.on(event,handler);watch.listeners.push([event,handler]);}
    return watch;
  }
  function send(entry){
    if(entry.done||entry.phase!=='waiting')return;
    try{
      permitted();entry.assertOwner();if(!validWindow(entry.win,entry.wc)||authenticate(entry.wc)!==entry.win)throw failure('VOICE_EXECUTION_CLOSED');
      const watch=windows.get(entry.wc.id);if(!watch||watch.wc!==entry.wc||!watch.ready)return;
      entry.phase='sent';entry.wc.send('voice-chat:execution',entry.payload);
    }catch(error){stop(entry,Object.hasOwn(messages,error?.code)?error.code:'VOICE_EXECUTION_FAILED');}
  }
  function ready(wc){
    try{
      permitted();const win=authenticate(wc);if(!win)return false;const watch=track(win);watch.ready=true;
      for(const entry of executions.values())if(!entry.done&&entry.wc===wc)send(entry);
      return true;
    }catch{return false;}
  }
  function ack(wc,value){
    try{
      permitted();if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==2||!Object.hasOwn(value,'executionId')||!Object.hasOwn(value,'convKey')||!validId(value.executionId))return false;
      const entry=executions.get(value.executionId),win=authenticate(wc),watch=windows.get(wc?.id);
      if(!entry||entry.done||entry.phase!=='sent'||entry.wc!==wc||entry.win!==win||!watch?.ready||watch.wc!==wc||entry.payload.convKey!==value.convKey)return false;
      entry.phase='acknowledged';
      Promise.resolve().then(async()=>{
        if(entry.done)return;
        try{
          permitted();entry.assertOwner();if(!validWindow(entry.win,entry.wc)||authenticate(entry.wc)!==entry.win||windows.get(entry.wc.id)?.ready!==true)throw failure('VOICE_EXECUTION_CLOSED');
          const payload=entry.payload,target=entry.win;entry.started=true;entry.phase='starting';
          const result=await startSession(payload,target,entry.assertOwner);
          if(entry.done)return;
          if(result?.sessionId!==undefined&&!validRef(result.sessionId))throw failure('VOICE_EXECUTION_UNKNOWN');
          finish(entry,null,{convKey:payload.convKey,...(result?.sessionId!==undefined?{sessionId:result.sessionId}:{})});
        }catch(error){if(!entry.done)stop(entry,Object.hasOwn(messages,error?.code)?error.code:'VOICE_EXECUTION_FAILED');}
      });
      return true;
    }catch{return false;}
  }
  function launch({owner,plan,executionId,permissionMode,destination='new-window',sessionId,prompt}={}){
    try{
      if(!validId(executionId)||!MODES.has(permissionMode)||!DESTINATIONS.has(destination)||!plan||typeof plan.title!=='string'||!plan.title.trim()||plan.title.length>400||/[\r\n\0]/.test(plan.title)||
        typeof plan.cwd!=='string'||plan.cwd.length>4096||!path.isAbsolute(plan.cwd)||plan.cwd.includes('\0')||typeof prompt!=='string'||!prompt.trim()||prompt.includes('\0')||prompt.length>132*1024||Buffer.byteLength(prompt)>132*1024)throw failure('VOICE_EXECUTION_ARGUMENT');
      if(destination==='existing-session'&&(!validRef(sessionId)||typeof startExistingSession!=='function'))throw failure('VOICE_EXECUTION_UNSUPPORTED');
      if(executions.has(executionId))return executions.get(executionId).promise;
      const phone=typeof owner==='string'&&owner.startsWith('phone:');
      let sourceIdentity,sourceChecked=false;
      const assertOwner=()=>{
        if(phone){if(destination!=='new-window'||typeof validatePhoneOwner!=='function')throw failure('VOICE_EXECUTION_CLOSED');try{validatePhoneOwner(owner,{permissionMode});}catch{throw failure('VOICE_EXECUTION_CLOSED');}}
        // 交给已有对话的桌面来源同样要过来源窗口守卫（此前只有手机有校验）。
        if(!phone&&typeof assertSourceOwner==='function'){
          try{
            const identity=assertSourceOwner(owner,{permissionMode});
            if(sourceChecked&&identity!==sourceIdentity)throw failure('VOICE_EXECUTION_CLOSED');
            sourceIdentity=identity;sourceChecked=true;
          }catch{throw failure('VOICE_EXECUTION_CLOSED');}
        }
      };
      permitted();assertOwner();const ownerWindow=phone?null:getWindow(owner);if(!phone&&destination!=='existing-session'&&!validWindow(ownerWindow))throw failure('VOICE_EXECUTION_CLOSED');
      if(executions.size>=LIMIT)throw failure('VOICE_EXECUTION_LIMIT');
      const payload=Object.freeze({executionId,convKey:'voice-'+crypto.randomUUID(),title:plan.title,cwd:plan.cwd,prompt,permissionMode,
        ...(destination==='existing-session'?{sessionId}:{})});
      const entry={payload,assertOwner,win:null,wc:null,phase:'creating',started:false,done:false};
      entry.promise=new Promise((resolve,reject)=>{entry.resolve=resolve;entry.reject=reject;});executions.set(executionId,entry);
      entry.timer=setTimeout(()=>stop(entry,'VOICE_EXECUTION_TIMEOUT'),timeoutMs);
      if(destination==='existing-session'){
        // No new window and no renderer handshake: append the plan as one message
        // to the existing conversation, keeping its own permission mode.
        Promise.resolve().then(async()=>{
          if(entry.done)return;
          try{
            permitted();assertOwner();entry.started=true;entry.phase='starting';
            const result=await startExistingSession(payload,assertOwner);
            if(entry.done)return;
            if(result?.convKey!==undefined&&!validRef(result.convKey))throw failure('VOICE_EXECUTION_UNKNOWN');
            if(result?.sessionId!==undefined&&!validRef(result.sessionId))throw failure('VOICE_EXECUTION_UNKNOWN');
            finish(entry,null,{convKey:result?.convKey??payload.convKey,...(result?.sessionId!==undefined?{sessionId:result.sessionId}:{})});
          }catch(error){
            if(entry.done)return;
            const code=error?.code==='VOICE_EXECUTION_BUSY'?'VOICE_EXECUTION_BUSY':Object.hasOwn(messages,error?.code)?error.code:(entry.started?'VOICE_EXECUTION_UNKNOWN':'VOICE_EXECUTION_FAILED');
            stop(entry,code);
          }
        });
        return entry.promise;
      }
      try{
        permitted();assertOwner();const target=destination==='new-window'?createWindow():ownerWindow;
        Promise.resolve(target).then(win=>{
          if(entry.done)return;
          try{permitted();assertOwner();const watch=track(win);entry.win=win;entry.wc=watch.wc;entry.phase='waiting';send(entry);}
          catch(error){stop(entry,Object.hasOwn(messages,error?.code)?error.code:'VOICE_EXECUTION_FAILED');}
        },()=>stop(entry,'VOICE_EXECUTION_FAILED'));
      }catch(error){stop(entry,Object.hasOwn(messages,error?.code)?error.code:'VOICE_EXECUTION_FAILED');}
      return entry.promise;
    }catch(error){return Promise.reject(Object.hasOwn(messages,error?.code)?failure(error.code):failure('VOICE_EXECUTION_FAILED'));}
  }
  function dispose(){if(disposed)return;disposed=true;for(const watch of windows.values())forget(watch);for(const entry of executions.values())if(!entry.done)stop(entry,'VOICE_EXECUTION_CLOSED');}
  return {launch,ready,ack,closeWindow,dispose};
}
module.exports={createDesktopLauncher};
