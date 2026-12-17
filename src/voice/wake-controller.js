'use strict';
const {randomUUID}=require('node:crypto'),{validWakePreferences}=require('./wake-preferences');
const OWNER=/^desktop:[1-9]\d{0,15}$/,ID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const KINDS=new Set(['microphone','playback','composer']),MAX_ACTIVITIES=64,MAX_OWNERS=128;
const RETRY_DELAYS=[1000,3000,10000],TRANSIENT=new Set(['VOICE_WAKE_FAILED','VOICE_WAKE_TIMEOUT','VOICE_WAKE_STREAM']);
const ENGINE_CODES=new Set([...TRANSIENT,'VOICE_WAKE_PERMISSION','VOICE_WAKE_WORD','VOICE_WAKE_UNAVAILABLE','VOICE_WAKE_DIAGNOSTIC_FLOOD']);
const MESSAGES={VOICE_WAKE_INVALID:'唤醒请求无效',VOICE_WAKE_UNAVAILABLE:'本机唤醒组件或模型尚未就绪',VOICE_WAKE_OS_UNSUPPORTED:'贾维斯唤醒需要 macOS 14 或更高版本',VOICE_WAKE_FAILED:'本机唤醒运行暂时中断；若未恢复，请重新启用',VOICE_WAKE_PERMISSION:'请在系统设置中允许麦克风权限',VOICE_WAKE_WORD:'唤醒词暂不支持，请换一个中文词语',VOICE_WAKE_TIMEOUT:'本机唤醒启动超时；若未恢复，请重新启用',VOICE_WAKE_STREAM:'本机唤醒音频流已中断',VOICE_WAKE_DIAGNOSTIC_FLOOD:'本机唤醒诊断输出过多，已停止待命',VOICE_WAKE_CLEANUP:'唤醒设备尚未释放，已暂停待命',VOICE_WAKE_WINDOW:'语音窗口尚未就绪，请重新打开',VOICE_WAKE_SETTINGS:'唤醒设置无效，请检查后重新开启'};
const failure=code=>Object.assign(new Error(MESSAGES[code]),{code});
const validOwner=v=>typeof v==='string'&&OWNER.test(v)&&Number.isSafeInteger(Number(v.slice(8)));
const validEpoch=v=>Number.isSafeInteger(v)&&v>=0;
function createWakeController({preferences,detector,present,send,isCurrentOwner,onState=()=>{},stopInteraction=async()=>{},setTimer=setTimeout,clearTimer=clearTimeout,now=Date.now}={}){
  if(!preferences?.get||!preferences?.set||!detector?.inspect||!detector?.start||!detector?.stop||[present,send,isCurrentOwner,onState,stopInteraction,setTimer,clearTimer,now].some(fn=>typeof fn!=='function'))throw failure('VOICE_WAKE_INVALID');
  let settings=preferences.get();if(!validWakePreferences(settings))throw failure('VOICE_WAKE_SETTINGS');settings={...settings};
  const pauses=new Set(),activities=new Map(),owners=new Map(),ownerClosing=new Map(),cleanups=new Set();
  let started=false,disposed=false,generation=0,detectorJob=null,interaction=null,fault=null,flight=null,dirty=false,disposal=null,lastState='',saving=false;
  let retryCount=0,retryAt=null,retryTimer=null,windowRecovery=null;
  let emptyWakes=[],cooldownUntil=0,cooldownTimer=null;
  const ownerCurrent=(owner,epoch)=>{try{return isCurrentOwner(owner,epoch)===true;}catch{return false;}};
  const ownerIsClosing=owner=>[...ownerClosing.keys()].some(key=>key.startsWith(owner+':'));
  const recoveryAllowed=()=>started&&!disposed&&settings.enabled&&!pauses.size&&!activities.size&&!interaction&&!ownerClosing.size&&!cleanups.size&&now()>=cooldownUntil;
  const permitted=()=>recoveryAllowed()&&!fault;
  function getState(){
    const phase=disposed?'disposed':!started||!settings.enabled?'disabled':pauses.size?'paused':fault?'error':interaction?(interaction.sleeping?'sleeping':interaction.owner?'engaged':'waking'):activities.size||ownerClosing.size||cleanups.size?'paused':now()<cooldownUntil?'cooldown':detectorJob?.running?'standby':'starting';
    let warning=null;try{if(preferences.getWarning?.())warning='唤醒设置需要检查，请查看待命开关';}catch{}
    if(now()<cooldownUntil)warning='连续两次唤醒后没有听到说话，冷却 30 秒后自动恢复';
    return {phase,settings:{...settings},pausedReasons:[...pauses].sort(),activityCount:activities.size,wakeId:interaction?.id||null,owner:interaction?.owner||null,epoch:interaction?.epoch??null,stage:interaction?.stage||null,warning,error:fault?{...fault}:null};
  }
  function publish(){const state=getState(),key=JSON.stringify(state);if(key===lastState)return;lastState=key;try{onState(state);}catch{}}
  function clearCooldown(){if(cooldownTimer!==null)clearTimer(cooldownTimer);cooldownTimer=null;cooldownUntil=0;emptyWakes=[];}
  function emptyWake(w){
    if(!w.listened||w.heardSpeech||w.emptyCounted)return;w.emptyCounted=true;
    const time=now();emptyWakes=emptyWakes.filter(at=>time-at<=120000);emptyWakes.push(time);
    if(emptyWakes.length<2)return;emptyWakes=[];cooldownUntil=time+30000;
    if(cooldownTimer!==null)clearTimer(cooldownTimer);
    cooldownTimer=setTimer(()=>{cooldownTimer=null;cooldownUntil=0;generation++;kick();publish();},30000);cooldownTimer?.unref?.();
  }
  function clearRetryTimer(){if(retryTimer)clearTimer(retryTimer.handle);retryTimer=null;}
  function clearStable(job){if(job?.stableTimer!==undefined)clearTimer(job.stableTimer);if(job)job.stableTimer=undefined;}
  function setFault(code,windowTarget=null){
    // A failed device/process cleanup can never be downgraded into a retryable error.
    if(fault?.code==='VOICE_WAKE_CLEANUP'&&code!=='VOICE_WAKE_CLEANUP')return;
    clearRetryTimer();clearStable(detectorJob);retryAt=null;windowRecovery=code==='VOICE_WAKE_WINDOW'?windowTarget:null;fault={code,message:MESSAGES[code]};
    if(TRANSIENT.has(code)&&retryCount<RETRY_DELAYS.length){retryAt=now()+RETRY_DELAYS[retryCount];dirty=true;}publish();
  }
  function waitForRetry(){
    if(retryTimer)return;const timer={handle:null};retryTimer=timer;
    timer.handle=setTimer(()=>{if(retryTimer!==timer||disposed)return;retryTimer=null;kick();},Math.max(0,retryAt-now()));timer.handle?.unref?.();
  }
  function watchStable(job){
    if(!retryCount)return;
    job.stableTimer=setTimer(()=>{job.stableTimer=undefined;if(detectorJob===job&&job.valid&&job.running&&permitted())retryCount=0;},60000);job.stableTimer?.unref?.();
  }
  const engineCode=value=>ENGINE_CODES.has(value?.code)?value.code:'VOICE_WAKE_FAILED';
  function recoverWindow(owner,epoch){
    if(disposed||interaction||fault?.code!=='VOICE_WAKE_WINDOW'||windowRecovery?.owner!==owner||windowRecovery.epoch!==epoch||ownerIsClosing(owner)||!ownerCurrent(owner,epoch))return false;
    windowRecovery=null;fault=null;generation++;kick();publish();return true;
  }
  function clearClock(w){if(w.timer!==undefined)clearTimer(w.timer);w.timer=undefined;}
  function trackedCleanup(w,reason){
    if(w.cleanup)return w.cleanup;
    const task=Promise.resolve().then(()=>stopInteraction(w.owner,{wakeId:w.id,epoch:w.epoch,reason}));w.cleanup=task;cleanups.add(task);
    task.then(()=>{cleanups.delete(task);kick();},()=>{cleanups.delete(task);setFault('VOICE_WAKE_CLEANUP');kick();});return task;
  }
  function emit(owner,event){try{const result=send(owner,event);if(result&&typeof result.then==='function')return result.then(v=>v!==false,()=>false);return Promise.resolve(result!==false);}catch{return Promise.resolve(false);}}
  function sleep(reason){
    const w=interaction;if(!w||w.sleeping)return;if(reason==='no-input')emptyWake(w);w.sleeping=true;w.stage='sleeping';clearClock(w);generation++;
    if(w.owner){void emit(w.owner,{type:'sleep',wakeId:w.id,epoch:w.epoch,reason}).then(ok=>{if(!ok&&interaction===w)setFault('VOICE_WAKE_WINDOW');});trackedCleanup(w,reason);}
    else if(!w.presenting)interaction=null;
    publish();
  }
  async function stopDetection(){
    const job=detectorJob;if(!job)return true;job.valid=false;clearStable(job);
    if(!job.stop){job.stop=Promise.resolve().then(()=>detector.stop());job.stop.catch(()=>{});}
    const results=await Promise.allSettled([job.start,job.stop]);
    if(results[1].status==='rejected'){setFault('VOICE_WAKE_CLEANUP');return false;}
    if(detectorJob===job)detectorJob=null;return true;
  }
  function invalidate(){generation++;clearRetryTimer();void stopDetection();}
  function event(job,value){
    if(disposed||detectorJob!==job||!job.valid||!permitted()||!value||typeof value!=='object')return;
    if(value.type==='error'){setFault(engineCode(value));invalidate();kick();return;}
    if(value.type!=='wake'||value.word!==undefined&&value.word!==settings.word)return;
    interaction={id:randomUUID(),owner:null,epoch:null,stage:'presenting',sleeping:false,ready:false,greeted:false,timer:undefined,createdAt:now()};invalidate();publish();kick();
  }
  async function presentWake(w){
    if(disposed||interaction!==w||w.sleeping)return;w.presenting=true;w.readyOwners=new Map();
    let target;try{target=await present({wakeId:w.id});}catch(error){
      const observed=w.readyOwners;w.readyOwners=null;
      if(interaction===w){
        interaction=null;
        const timedOut=error?.code==='VOICE_WAKE_READY_TIMEOUT'&&validOwner(error.owner)&&validEpoch(error.epoch)&&ownerCurrent(error.owner,error.epoch)?{owner:error.owner,epoch:error.epoch}:null;
        setFault('VOICE_WAKE_WINDOW',timedOut);
        // Ready can arrive between promise rejection and this continuation. Require a
        // fresh notification from this presentation, never previously registered readiness.
        if(timedOut&&observed?.get(timedOut.owner)===timedOut.epoch)recoverWindow(timedOut.owner,timedOut.epoch);
      }return;
    }
    w.readyOwners=null;
    if(interaction!==w||disposed)return;
    if(w.sleeping||!settings.enabled||pauses.size){interaction=null;return;}
    if(!validOwner(target?.owner)||!validEpoch(target?.epoch)||!ownerCurrent(target.owner,target.epoch)||!owners.has(target.owner)&&owners.size>=MAX_OWNERS){interaction=null;setFault('VOICE_WAKE_WINDOW');return;}
    w.owner=target.owner;w.epoch=target.epoch;w.stage='awaiting-ready';owners.set(w.owner,w.epoch);publish();
    const ok=await emit(w.owner,{type:'wake',wakeId:w.id,epoch:w.epoch,settings:{...settings},greeting:settings.greeting,voiceCommandsEnabled:settings.voiceCommandsEnabled});
    if(interaction!==w||disposed)return;if(!ok){setFault('VOICE_WAKE_WINDOW');sleep('delivery-failed');return;}
    if(!w.ready&&!w.sleeping){w.timer=setTimer(()=>{if(interaction===w&&!w.ready)sleep('not-ready');},15000);w.timer?.unref?.();}
  }
  async function reconcile(){
    if(fault&&retryAt!==null){
      if(!recoveryAllowed())clearRetryTimer();
      else{
        if(!await stopDetection()||!recoveryAllowed()||retryAt===null)return;
        if(now()<retryAt){waitForRetry();return;}
        clearRetryTimer();retryAt=null;retryCount++;fault=null;generation++;
      }
    }
    if(!permitted()){
      if(!await stopDetection()||disposed)return;
      const w=interaction;if(w&&!w.owner&&w.stage==='presenting')await presentWake(w);
      return;
    }
    if(detectorJob?.valid&&detectorJob.running)return;
    if(detectorJob&&!await stopDetection())return;
    const token=generation;publish();let ready;
    try{ready=await detector.inspect();}catch{if(token===generation)setFault('VOICE_WAKE_UNAVAILABLE');return;}
    if(token!==generation||!permitted())return;if(ready?.ready!==true){setFault(ready?.reason===MESSAGES.VOICE_WAKE_OS_UNSUPPORTED?'VOICE_WAKE_OS_UNSUPPORTED':'VOICE_WAKE_UNAVAILABLE');return;}
    const job={valid:true,running:false,start:null,stop:null};detectorJob=job;
    job.start=Promise.resolve().then(()=>{if(!job.valid||!permitted())return;return detector.start({word:settings.word,sensitivity:settings.sensitivity,onEvent:value=>event(job,value)});});job.start.catch(()=>{});
    try{const result=await job.start;if(job.valid&&permitted()){if(result?.ready!==true)throw failure('VOICE_WAKE_FAILED');job.running=true;watchStable(job);}}
    catch(error){if(job.valid&&permitted())setFault(engineCode(error));}
    if(!job.valid||!permitted())await stopDetection();
  }
  function kick(){
    dirty=true;if(flight)return flight;
    flight=Promise.resolve().then(async()=>{while(dirty){dirty=false;await reconcile();publish();}}).catch(()=>setFault('VOICE_WAKE_FAILED')).finally(()=>{flight=null;if(dirty)kick();});
    return flight;
  }
  async function start(){if(disposed)return getState();started=true;return kick().then(getState);}
  async function setSettings(patch){
    if(disposed||saving)throw failure('VOICE_WAKE_INVALID');const next={...settings,...patch};
    if(!patch||typeof patch!=='object'||Array.isArray(patch)||!validWakePreferences(next))throw failure('VOICE_WAKE_SETTINGS');
    saving=true;if(patch.enabled===false){sleep('settings-changed');invalidate();}
    let saved;try{saved=await preferences.set(patch);if(!validWakePreferences(saved))throw failure('VOICE_WAKE_SETTINGS');}
    catch{setFault('VOICE_WAKE_SETTINGS');invalidate();await kick();throw failure('VOICE_WAKE_SETTINGS');}finally{saving=false;}
    if(disposed)return getState();
    settings={...saved};clearCooldown();retryCount=0;retryAt=null;windowRecovery=null;if(fault?.code!=='VOICE_WAKE_CLEANUP')fault=null;sleep('settings-changed');invalidate();await kick();return getState();
  }
  async function setPaused(reason,value){
    if(!['lock','suspend','manual'].includes(reason)||typeof value!=='boolean')throw failure('VOICE_WAKE_INVALID');if(disposed)return getState();
    if(value)pauses.add(reason);else pauses.delete(reason);if(value)sleep(reason);invalidate();await kick();return getState();
  }
  function rendererReady(owner,epoch){
    if(disposed||!validOwner(owner)||!validEpoch(epoch)||ownerIsClosing(owner)||!ownerCurrent(owner,epoch)||!owners.has(owner)&&owners.size>=MAX_OWNERS)return false;
    owners.set(owner,epoch);const observed=interaction?.readyOwners;if(observed&&(observed.has(owner)||observed.size<MAX_OWNERS))observed.set(owner,epoch);recoverWindow(owner,epoch);return true;
  }
  async function beginActivity(owner,id,kind){
    const epoch=owners.get(owner);if(disposed||!validOwner(owner)||!ID.test(id||'')||!KINDS.has(kind)||!validEpoch(epoch)||!ownerCurrent(owner,epoch)||ownerIsClosing(owner))return false;
    const key=owner+':'+kind,old=activities.get(key);if(old?.id===id){const stopped=await old.wait;return stopped&&!disposed&&activities.get(key)===old&&ownerCurrent(owner,epoch);}
    if(!old&&activities.size>=MAX_ACTIVITIES||[...activities.values()].some(v=>v.owner===owner&&v.id===id))return false;
    const entry={owner,epoch,id,kind,wait:null};activities.set(key,entry);if(interaction&&(!interaction.owner||interaction.owner!==owner||kind==='composer'))sleep('activity');generation++;publish();entry.wait=stopDetection();const stopped=await entry.wait;
    kick();return stopped&&!disposed&&activities.get(key)===entry&&ownerCurrent(owner,epoch);
  }
  function endActivity(owner,id){
    if(!validOwner(owner)||!ID.test(id||''))return false;for(const[key,entry]of activities)if(entry.owner===owner&&entry.id===id){activities.delete(key);generation++;kick();publish();return true;}return false;
  }
  function ack(owner,epoch,value){
    const w=interaction;if(disposed||!w||w.owner!==owner||w.epoch!==epoch||!ownerCurrent(owner,epoch)||!value||typeof value!=='object'||Array.isArray(value)||value.wakeId!==w.id||Object.keys(value).length!==2||Object.keys(value).some(k=>!['wakeId','stage'].includes(k)))return false;
    const stage=value.stage;
    if(stage==='released'){if(!w.sleeping)emptyWake(w);clearClock(w);interaction=null;generation++;kick();publish();return true;}
    if(w.sleeping)return false;
    if(stage==='ready'){if(w.ready)return true;w.ready=true;w.stage='greeting';clearClock(w);}
    else if(stage==='greeting-ended'){if(!w.ready)return false;if(w.greeted)return true;w.greeted=true;w.stage='awaiting-listen';}
    else if(stage==='listening'){
      if(!w.greeted)return false;if(w.stage==='listening')return true;clearClock(w);w.listened=true;w.stage='listening';
      w.timer=setTimer(()=>{if(interaction===w&&w.stage==='listening')sleep('no-input');},8000);w.timer?.unref?.();
    }else if(stage==='speech'){if(w.stage!=='listening'&&w.stage!=='speech')return false;clearClock(w);w.heardSpeech=true;emptyWakes=[];w.stage='speech';}
    else if(stage==='thinking'||stage==='speaking'){if(!w.ready)return false;clearClock(w);w.stage=stage;}
    else return false;publish();return true;
  }
  function closeOwner(owner,epoch){
    if(!validOwner(owner)||!validEpoch(epoch))return Promise.resolve(false);
    if(windowRecovery?.owner===owner&&windowRecovery.epoch===epoch)windowRecovery=null;
    const key=owner+':'+epoch;if(ownerClosing.has(key))return ownerClosing.get(key);
    const w=interaction?.owner===owner&&interaction.epoch===epoch?interaction:null;
    let active=false;if(owners.get(owner)===epoch)owners.delete(owner);for(const[key,entry]of activities)if(entry.owner===owner&&entry.epoch===epoch){activities.delete(key);active=true;}
    if(w){clearClock(w);w.sleeping=true;w.stage='sleeping';}
    const cleanupTarget=w||(active?{id:null,owner,epoch}:null);
    generation++;const pending=Promise.resolve().then(async()=>{if(cleanupTarget)await trackedCleanup(cleanupTarget,'owner-closed').catch(()=>{});if(interaction===w)interaction=null;return true;}).finally(()=>{ownerClosing.delete(key);kick();});ownerClosing.set(key,pending);invalidate();publish();return pending;
  }
  function dispose(){
    if(disposal)return disposal;disposed=true;clearCooldown();generation++;retryAt=null;windowRecovery=null;clearRetryTimer();const w=interaction;if(w){clearClock(w);w.sleeping=true;w.stage='sleeping';if(w.owner)trackedCleanup(w,'dispose');}
    const activeOwners=new Map();for(const entry of activities.values())if(!w||entry.owner!==w.owner||entry.epoch!==w.epoch)activeOwners.set(entry.owner,{id:null,owner:entry.owner,epoch:entry.epoch});for(const value of activeOwners.values())trackedCleanup(value,'dispose');activities.clear();owners.clear();
    disposal=(async()=>{await stopDetection();await flight;await Promise.allSettled([...ownerClosing.values(),...cleanups]);interaction=null;publish();return getState();})();disposal.catch(()=>{});return disposal;
  }
  return {start,getState,setSettings,setPaused,beginActivity,endActivity,rendererReady,ack,closeOwner,dispose};
}
module.exports={createWakeController};
