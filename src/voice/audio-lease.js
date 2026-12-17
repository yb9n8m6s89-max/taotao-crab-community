'use strict';
function createAudioLease({maxOwners=8}={}){
  const owners=new Map();
  function claim(owner){
    if(typeof owner!=='string'||!owner||owner.length>200)throw Object.assign(new Error('语音窗口身份无效'),{code:'VOICE_OWNER_INVALID'});
    if(owners.has(owner)||owners.size>=maxOwners)throw Object.assign(new Error('此窗口已有语音任务，请先停止或等待完成'),{code:'VOICE_BUSY'});
    const token={};owners.set(owner,token);return ()=>{if(owners.get(owner)===token)owners.delete(owner);};
  }
  return {claim,get size(){return owners.size;}};
}
module.exports={createAudioLease};
