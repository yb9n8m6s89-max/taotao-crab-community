'use strict';
const crypto=require('node:crypto');
function unknown(){return Object.assign(new Error('电脑未能确认操作结果，请先核对对话'),{code:'OPERATION_UNKNOWN'});}
function createRemoteCommandBroker({deliver,timeoutMs=60000,maxPending=32,setTimer=setTimeout,clearTimer=clearTimeout}) {
  const pending=new Map();
  function remove(id,entry){pending.delete(id);clearTimer(entry.timer);}
  function dispatch(command) {
    if(pending.size>=maxPending)return Promise.reject(new Error('电脑繁忙，请稍后重试'));
    return new Promise((resolve,reject)=>{
      const id='remote-'+crypto.randomUUID(),entry={resolve,reject,from:command.from,owner:null};pending.set(id,entry);
      entry.timer=setTimer(()=>{if(pending.get(id)!==entry)return;remove(id,entry);reject(unknown());},timeoutMs);entry.timer?.unref?.();
      try {entry.owner=deliver({...command,reqId:id})||null;}
      catch(error){remove(id,entry);reject(error);}
    });
  }
  function complete(message,sender) {
    if(message?.t!=='ack')return false;
    const entry=pending.get(message.reqId);if(!entry || message.to!==entry.from || (sender!==undefined && sender!==entry.owner))return false;
    remove(message.reqId,entry);
    const {t,to,reqId,...result}=message;entry.resolve(result);return true;
  }
  function dispose(){for(const [id,entry] of pending){remove(id,entry);entry.reject(unknown());}}
  return {dispatch,complete,dispose};
}
module.exports={createRemoteCommandBroker};
