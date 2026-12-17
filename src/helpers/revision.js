'use strict';
const crypto=require('node:crypto');

// A process-local MAC prevents old editor snapshots from overwriting newer
// settings without revealing a fingerprint of stored provider credentials.
function createHelpersRevision({stripVoiceSecrets,preserveVoiceServices}){
  const key=crypto.randomBytes(32);
  function visible(value){const result=stripVoiceSecrets(value);delete result._revision;return result;}
  function revision(value){return crypto.createHmac('sha256',key).update(JSON.stringify(visible(value))).digest('hex');}
  function present(value){const result=visible(value);return {...result,_revision:revision(value)};}
  function prepare(incoming,current){
    if(!incoming||typeof incoming!=='object'||Array.isArray(incoming)||typeof incoming._revision!=='string'||!/^[a-f0-9]{64}$/.test(incoming._revision))throw Error('协作中心设置已变化，请重新打开后再保存');
    const expected=Buffer.from(incoming._revision,'hex'),actual=Buffer.from(revision(current),'hex');if(!crypto.timingSafeEqual(expected,actual))throw Error('协作中心设置已变化，请重新打开后再保存');
    return preserveVoiceServices(visible(incoming),current);
  }
  return {revision,present,prepare};
}
module.exports={createHelpersRevision};
