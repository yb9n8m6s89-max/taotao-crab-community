'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createVoiceManager}=require('../voice-manager');
const MESSAGES={VOICE_REALTIME_FAILED:'实时识别未完成，请检查麦克风权限后重试',VOICE_TIMEOUT:'语音操作超时，请稍后重试',
  VOICE_BUSY:'此窗口已有语音任务，请先停止或等待完成',VOICE_AUDIO_CANCELLED:'已取消语音任务',
  VOICE_AUDIO_CLOSED:'语音服务已关闭',VOICE_OWNER_INVALID:'语音窗口身份无效',VOICE_CLEANUP_FAILED:'语音临时任务清理失败，请检查缓存盘权限'};
const failure=code=>Object.assign(new Error(MESSAGES[code]),{code});
const validOwner=owner=>typeof owner==='string'&&/^desktop:[1-9]\d{0,15}$/.test(owner)&&Number.isSafeInteger(Number(owner.slice(8)));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
function createNativeRealtime({bin,getSender,manager,locale='zh-CN',timeoutMs=2600,exists=fs.existsSync}={}){
  if(typeof bin!=='string'||!path.isAbsolute(bin)||typeof getSender!=='function'||typeof exists!=='function'||
    typeof locale!=='string'||! /^[A-Za-z]{2,8}(?:[-_][A-Za-z0-9]{1,8})*$/.test(locale)||!Number.isFinite(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw failure('VOICE_REALTIME_FAILED');
  // Our timeout must win: manager's fallback removes its job before child termination settles.
  // Injected managers must likewise use a grace period longer than timeoutMs.
  manager=manager||createVoiceManager({graceMs:timeoutMs+100});
  if(['start','stop','closeWindow'].some(key=>typeof manager[key]!=='function'))throw failure('VOICE_REALTIME_FAILED');
  const jobs=new Map(),closing=new Map();let disposed=false,disposal;
  const active=job=>jobs.get(job.owner)===job&&!job.terminal&&!disposed&&!closing.has(job.owner);
  function deliver(job,event){
    if(disposed||job.cancelled||closing.has(job.owner)||jobs.get(job.owner)!==job)return;
    try{if(!job.sender.isDestroyed())Promise.resolve(job.emit(event)).catch(()=>{});}catch{}
  }
  function finish(job,reason,cancel=false){
    if(cancel){job.cancelled=true;job.text='';}
    if(job.terminal)return job.done.promise;
    job.terminal=true;job.reason=reason;clearTimeout(job.timer);
    // The manager emits errors before removing the job; capture its cleanup promise synchronously.
    let cleanup;try{cleanup=job.startReturned?Promise.resolve(manager.closeWindow(job.id)):job.launched.promise.then(()=>manager.closeWindow(job.id));}
    catch{cleanup=Promise.reject(failure('VOICE_CLEANUP_FAILED'));}
    job.cleanup=cleanup.then(()=>{
      job.cleaned=true;
      if(job.cancelled)job.done.resolve({cancelled:true,text:''});
      else if(job.reason)job.done.reject(job.reason);
      else{job.done.resolve({text:job.text});deliver(job,{type:'end'});}
    },()=>{job.cleaned=false;job.cleanupFailed=true;job.done.reject(failure('VOICE_CLEANUP_FAILED'));});
    if(reason&&!cancel)deliver(job,{type:'error',code:reason.code,message:reason.message});
    return job.done.promise;
  }
  function receive(job,channel,event){
    if(!active(job)||channel!=='voice:event')return;
    try{
      if(!event||typeof event!=='object'||Array.isArray(event)||!['ready','partial','final','end','error'].includes(event.type))return;
      if(event.type==='error'){finish(job,failure('VOICE_REALTIME_FAILED'));return;}
      if(event.type==='partial'||event.type==='final'){
        if(typeof event.text!=='string'||event.text.length>16000||event.text.includes('\0')){finish(job,failure('VOICE_REALTIME_FAILED'));return;}
        if(job.final)return;
        job.text=event.text;if(event.type==='final')job.final=true;
        deliver(job,{type:event.type,text:event.text});return;
      }
      if(event.type==='end'){
        if(!job.startReturned||!job.final){finish(job,failure('VOICE_REALTIME_FAILED'));return;}
        finish(job);return;
      }
      deliver(job,{type:'ready'});
    }catch{finish(job,failure('VOICE_REALTIME_FAILED'));}
  }
  function start(owner,emit){
    try{
      if(disposed)throw failure('VOICE_AUDIO_CLOSED');
      if(!validOwner(owner)||typeof emit!=='function')throw failure('VOICE_OWNER_INVALID');
      const previous=jobs.get(owner);
      if(closing.has(owner)||(previous&&!previous.cleaned))throw failure('VOICE_BUSY');
      let sender;try{sender=getSender(owner);if(!sender||sender.id!==Number(owner.slice(8))||sender.isDestroyed()||!exists(bin))throw Error();}
      catch{throw failure('VOICE_REALTIME_FAILED');}
      const job={owner,id:sender.id,sender,emit,text:'',final:false,startReturned:false,terminal:false,cancelled:false,cleaned:false,
        done:deferred(),launched:deferred(),timer:null};
      // Events can fail before anyone calls stop; keep the retained terminal promise handled.
      job.done.promise.catch(()=>{});jobs.set(owner,job);
      const proxy={id:job.id,isDestroyed:()=>{try{return !active(job)||sender.isDestroyed();}catch{return true;}},send:(channel,event)=>receive(job,channel,event)};
      job.startPromise=Promise.resolve().then(async()=>{
        try{
          if(!active(job))throw failure('VOICE_AUDIO_CANCELLED');
          if(manager.start(proxy,bin,locale)!==true)throw failure('VOICE_REALTIME_FAILED');
          job.startReturned=true;
          if(job.terminal)throw job.cancelled?failure('VOICE_AUDIO_CANCELLED'):(job.reason||failure('VOICE_REALTIME_FAILED'));
          return true;
        }catch(e){
          const safe=e?.code==='VOICE_AUDIO_CANCELLED'?failure(e.code):failure('VOICE_REALTIME_FAILED');
          finish(job,safe,job.cancelled);throw safe;
        }finally{job.launched.resolve();}
      }).catch(async e=>{await job.done.promise.catch(()=>{});throw e;});
      return job.startPromise;
    }catch(e){return Promise.reject(e?.code&&Object.hasOwn(MESSAGES,e.code)?e:failure('VOICE_REALTIME_FAILED'));}
  }
  function stop(owner,{cancel=false}={}){
    if(!validOwner(owner)||typeof cancel!=='boolean')return Promise.reject(failure('VOICE_OWNER_INVALID'));
    const job=jobs.get(owner);if(!job)return Promise.resolve(cancel?{cancelled:true,text:''}:{text:''});
    if(cancel){const completed=job.cleaned&&!job.cancelled;finish(job,null,true);if(completed)job.cancelResult=Promise.resolve({cancelled:true,text:''});return job.cancelResult||job.done.promise;}
    if(job.cancelResult)return job.cancelResult;
    if(job.terminal||job.stopping)return job.done.promise;
    job.stopping=true;job.timer=setTimeout(()=>finish(job,failure('VOICE_TIMEOUT')),timeoutMs);
    const request=()=>{if(job.terminal)return;try{if(manager.stop(job.id)!==true)finish(job,failure('VOICE_REALTIME_FAILED'));}catch{finish(job,failure('VOICE_REALTIME_FAILED'));}};
    if(job.startReturned)request();else job.launched.promise.then(request).catch(()=>finish(job,failure('VOICE_REALTIME_FAILED')));
    return job.done.promise;
  }
  function closeOwner(owner){
    if(!validOwner(owner))return Promise.reject(failure('VOICE_OWNER_INVALID'));
    if(closing.has(owner))return closing.get(owner);
    const job=jobs.get(owner);
    const closed=stop(owner,{cancel:true}).catch(e=>{if(job?.cleanupFailed)throw failure('VOICE_CLEANUP_FAILED');}).then(()=>{
      if(jobs.get(owner)===job)jobs.delete(owner);return {closed:true};
    }).finally(()=>closing.delete(owner));
    closing.set(owner,closed);return closed;
  }
  function dispose(){
    if(disposal)return disposal;disposed=true;
    disposal=Promise.allSettled([...jobs.keys()].map(closeOwner)).then(results=>{
      if(results.some(result=>result.status==='rejected'))throw failure('VOICE_CLEANUP_FAILED');return {closed:true};
    });return disposal;
  }
  return {start,stop,closeOwner,dispose};
}
module.exports={createNativeRealtime};
