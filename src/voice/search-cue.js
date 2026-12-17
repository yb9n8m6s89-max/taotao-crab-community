'use strict';
function createSearchCue({timeoutMs=2000}={}){
  const pending=new Map();
  function begin(owner,id,signal){
    if(typeof owner!=='string'||!owner.startsWith('desktop:')||typeof id!=='string'||!id||signal?.aborted)return Promise.resolve();
    const prior=pending.get(owner);if(prior)prior.finish();
    return new Promise(resolve=>{
      let done=false,timer;
      const finish=()=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',finish);if(pending.get(owner)?.finish===finish)pending.delete(owner);resolve();};
      pending.set(owner,{id,finish});timer=setTimeout(finish,timeoutMs);signal?.addEventListener('abort',finish,{once:true});if(signal?.aborted)finish();
    });
  }
  function ack(owner,id){const item=pending.get(owner);if(!item||item.id!==id)return false;item.finish();return true;}
  return {begin,ack};
}
module.exports={createSearchCue};
