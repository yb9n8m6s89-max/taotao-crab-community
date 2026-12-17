'use strict';

const LIMIT=500;
const validId=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const validRef=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value);
const validOwner=value=>typeof value==='string'&&/^desktop:[1-9][0-9]{0,15}$/.test(value)&&Number.isSafeInteger(Number(value.slice(8)));
const TEXT=Object.freeze({completed:'方案已完成，可以查看执行结果',failed:'方案执行未完成，请查看执行记录',cancelled:'方案执行已取消，可以查看已有结果'});

// Main-process-only bookkeeping. It neither starts nor changes an execution.
function createVoiceExecutionFeedback({getIdentity,getSender,onNotify=()=>{},onEvent=()=>{}}={}){
  if([getIdentity,getSender,onNotify,onEvent].some(fn=>typeof fn!=='function'))throw new TypeError('执行反馈参数无效');
  const pending=new Map(),used=new Set(),sessions=new WeakMap();
  function current(entry){
    try{
      const sender=getSender(entry.owner),identity=getIdentity(sender);
      return sender&&(!entry.sender||sender===entry.sender)&&identity?.owner===entry.owner&&identity.epoch===entry.epoch?sender:null;
    }catch{return null;}
  }
  function invoke(callback,...args){
    try{Promise.resolve(callback(...args)).catch(()=>{});}catch{/* Feedback must never break the session result handler. */}
  }
  function prepare(request,{ownerEpoch}={}){
    try{
      const executionId=request?.executionId,owner=request?.owner,target=request?.target??'claude',title=request?.plan?.title;
      if(!validId(executionId)||!validOwner(owner)||!Number.isSafeInteger(ownerEpoch)||ownerEpoch<0||!['claude','codex'].includes(target)||
        typeof title!=='string'||!title.trim()||title.length>400||/[\x00-\x1f\x7f]/u.test(title))return false;
      const entry={executionId,owner,epoch:ownerEpoch,target,title};
      entry.sender=current(entry);if(!entry.sender)return false;
      const previous=pending.get(executionId);
      if(previous)return previous.owner===owner&&previous.epoch===ownerEpoch&&previous.sender===entry.sender&&previous.target===target&&previous.title===title;
      // Keep bounded tombstones as the launcher does; forgotten/completed IDs cannot be revived.
      if(used.has(executionId)||used.size>=LIMIT)return false;
      used.add(executionId);pending.set(executionId,entry);return true;
    }catch{return false;}
  }
  function claim(executionId,session){
    try{
      if(!session||typeof session!=='object'||(sessions.has(session)&&!sessions.get(session).done)||!validRef(session.convKey))return false;
      const entry=pending.get(executionId);if(!entry)return false;
      sessions.set(session,{entry,convKey:session.convKey,done:false});pending.delete(executionId);return true;
    }catch{return false;}
  }
  function forget(executionId){return pending.delete(executionId);}
  function result(session,msg){
    try{
      const binding=sessions.get(session),type=msg?.type;
      if(!binding||binding.done||!['result','app_error','app_exit','app_interrupted'].includes(type))return false;
      // Consume before observers can reenter; a mutable session must not redirect a claimed result.
      binding.done=true;const entry=binding.entry;binding.entry=null;
      if(session.convKey!==binding.convKey)return false;
      const status=type==='app_interrupted'?'cancelled':type==='result'&&msg.is_error!==true&&(msg.subtype===undefined||msg.subtype==='success')?'completed':'failed';
      const event=Object.freeze({executionId:entry.executionId,convKey:binding.convKey,...(validRef(session.sessionId)?{sessionId:session.sessionId}:{}),target:entry.target,status,text:TEXT[status]});
      const metadata=Object.freeze({title:entry.title,originOwner:entry.owner,ownerEpoch:entry.epoch});
      invoke(onNotify,event,metadata);
      // A notification callback can itself close/reload the origin, so check after it too.
      const sender=current(entry);if(sender)invoke(onEvent,sender,event,metadata);
      return true;
    }catch{return false;}
  }
  return {prepare,claim,forget,result};
}

module.exports={createVoiceExecutionFeedback};
