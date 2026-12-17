'use strict';
function createRemoteGuard({getEpoch,isEnabled}){
  function assertCurrent(epoch){
    if(typeof epoch!=='string'||!isEnabled()||epoch!==getEpoch())throw Object.assign(new Error('远程连接身份已改变，此操作未执行'),{code:'REMOTE_REVOKED'});
  }
  function stamp(command){const epoch=getEpoch();assertCurrent(epoch);return {...command,_remoteEpoch:epoch};}
  return {assertCurrent,stamp};
}
module.exports={createRemoteGuard};
