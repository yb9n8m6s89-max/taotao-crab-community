'use strict';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const STAGES=new Set(['ready','greeting-ended','listening','speech','thinking','speaking','released']);
const MESSAGES={VOICE_WAKE_OWNER:'语音窗口已变化，请重新打开语音面板',VOICE_WAKE_ARGUMENT:'唤醒操作参数无效',VOICE_WAKE_QUITTING:'应用正在退出',VOICE_WAKE_FAILED:'唤醒操作未完成，请检查待命状态',VOICE_WAKE_READY_TIMEOUT:'语音窗口尚未就绪，请重新打开'};
const failure=code=>Object.assign(new Error(MESSAGES[code]),{code});
const record=value=>value&&typeof value==='object'&&!Array.isArray(value)&&[null,Object.prototype].includes(Object.getPrototypeOf(value));
const fields=(value,allowed)=>record(value)&&Object.keys(value).every(key=>allowed.includes(key));
function createWakeDesktop({handle,preferences,detector,getIdentity,getSender,presentWindow,isQuitting=()=>false,powerMonitor,onState=()=>{},stopInteraction=async()=>{},
  controllerFactory=options=>require('./wake-controller').createWakeController(options),readyTimeoutMs=15000}={}){
  if([handle,getIdentity,getSender,presentWindow,isQuitting,onState,stopInteraction,controllerFactory].some(fn=>typeof fn!=='function')||!Number.isFinite(readyTimeoutMs)||readyTimeoutMs<1||readyTimeoutMs>30000)throw failure('VOICE_WAKE_ARGUMENT');
  const ready=new WeakMap(),announced=new WeakMap(),waiting=new Map(),powerListeners=[];let disposed=false,started=false,disposal;
  function identity(sender){
    const value=getIdentity(sender);
    if(!value||!/^desktop:[1-9]\d{0,15}$/.test(value.owner)||!Number.isSafeInteger(value.epoch)||value.epoch<0||sender?.isDestroyed?.()||getSender(value.owner)!==sender)throw failure('VOICE_WAKE_OWNER');
    return value;
  }
  const isCurrentOwner=(owner,epoch)=>{try{return identity(getSender(owner)).epoch===epoch;}catch{return false;}};
  function clearWait(sender,error){const pending=waiting.get(sender);if(!pending)return;waiting.delete(sender);clearTimeout(pending.timer);pending.reject(error);}
  function whenReady(sender){
    const value=identity(sender);if(ready.get(sender)===value.epoch)return Promise.resolve(value);
    if(waiting.has(sender))return waiting.get(sender).promise;
    const pending={epoch:value.epoch};pending.promise=new Promise((resolve,reject)=>{pending.resolve=resolve;pending.reject=reject;});pending.promise.catch(()=>{});
    // Private main-process identity: a later ready may recover only this exact timeout.
    pending.timer=setTimeout(()=>clearWait(sender,Object.assign(failure('VOICE_WAKE_READY_TIMEOUT'),{owner:value.owner,epoch:value.epoch})),readyTimeoutMs);pending.timer.unref?.();waiting.set(sender,pending);return pending.promise;
  }
  const controller=controllerFactory({preferences,detector,present:async()=>{
    if(disposed||isQuitting())throw failure('VOICE_WAKE_QUITTING');
    const sender=await presentWindow();if(disposed||isQuitting())throw failure('VOICE_WAKE_QUITTING');
    const value=await whenReady(sender);if(disposed||isQuitting()||!isCurrentOwner(value.owner,value.epoch))throw failure('VOICE_WAKE_OWNER');return value;
  },send:(owner,event)=>{
    if(disposed||isQuitting())return false;
    try{const sender=getSender(owner);identity(sender);sender.send('voice-wake:event',event);return true;}catch{return false;}
  },isCurrentOwner,onState:state=>{if(!disposed){try{onState(state);}catch{}}},stopInteraction});
  function route(name,work){handle('voice-wake:'+name,async(event,input)=>{
    try{if(disposed||isQuitting())throw failure('VOICE_WAKE_QUITTING');const value=identity(event.sender);return await work(value,input);}
    catch(error){const code=Object.hasOwn(MESSAGES,error?.code)?error.code:'VOICE_WAKE_FAILED';return {error:MESSAGES[code],code};}
  });}
  route('state',(_owner,input)=>{if(input!==undefined)throw failure('VOICE_WAKE_ARGUMENT');const state=controller.getState();return typeof detector.getSignal==='function'?{...state,inputSignal:detector.getSignal()}:state;});
  route('settings',(_owner,input)=>{if(!fields(input,['patch'])||!record(input.patch))throw failure('VOICE_WAKE_ARGUMENT');return controller.setSettings(input.patch);});
  route('activity',async({owner},input)=>{
    if(!fields(input,['id','kind','active'])||!UUID.test(input.id||'')||!['microphone','playback'].includes(input.kind)||typeof input.active!=='boolean')throw failure('VOICE_WAKE_ARGUMENT');
    const result=input.active?await controller.beginActivity(owner,input.id,input.kind):await controller.endActivity(owner,input.id);return result!==false;
  });
  route('ack',async({owner,epoch},input)=>{
    if(!fields(input,['wakeId','stage'])||!UUID.test(input.wakeId||'')||!STAGES.has(input.stage))throw failure('VOICE_WAKE_ARGUMENT');
    return (await controller.ack(owner,epoch,input))!==false;
  });
  function rendererReady(sender){
    if(disposed||isQuitting())return false;
    try{const value=identity(sender);announced.set(sender,value.epoch);if(controller.rendererReady(value.owner,value.epoch)===false)return false;ready.set(sender,value.epoch);
      const pending=waiting.get(sender);if(pending){waiting.delete(sender);clearTimeout(pending.timer);pending.resolve(value);}return true;
    }catch{return false;}
  }
  async function closeOwner(sender,epoch){
    if(!Number.isSafeInteger(sender?.id)||sender.id<1||!Number.isSafeInteger(epoch)||epoch<0)return false;
    if((ready.get(sender)??-1)<=epoch)ready.delete(sender);
    if((waiting.get(sender)?.epoch??-1)<=epoch)clearWait(sender,failure('VOICE_WAKE_OWNER'));
    await controller.closeOwner('desktop:'+sender.id,epoch);
    try{const current=identity(sender);if(current.epoch>epoch&&announced.get(sender)===current.epoch)rendererReady(sender);}catch{}
    return true;
  }
  function bind(event,reason,paused){
    const listener=()=>{if(!disposed)Promise.resolve(controller.setPaused(reason,paused)).catch(()=>{});};
    powerMonitor?.on?.(event,listener);powerListeners.push([event,listener]);
  }
  async function start(){
    if(disposed||started)return;started=true;
    bind('lock-screen','lock',true);bind('unlock-screen','lock',false);bind('suspend','suspend',true);bind('resume','suspend',false);
    let locked=false;try{locked=powerMonitor?.getSystemIdleState?.(1)==='locked';}catch{locked=true;}
    if(locked)await controller.setPaused('lock',true);
    if(!disposed)await controller.start();
  }
  function dispose(){
    if(disposal)return disposal;disposed=true;
    for(const [event,listener]of powerListeners)powerMonitor?.removeListener?.(event,listener);
    for(const sender of waiting.keys())clearWait(sender,failure('VOICE_WAKE_QUITTING'));
    disposal=Promise.resolve(controller.dispose());return disposal;
  }
  return {start,dispose,rendererReady,closeOwner,getState:()=>controller.getState(),setSettings:patch=>controller.setSettings(patch),
    beginActivity:(owner,id,kind)=>controller.beginActivity(owner,id,kind),endActivity:(owner,id)=>controller.endActivity(owner,id)};
}
module.exports={createWakeDesktop};
