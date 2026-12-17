(function(root){
  'use strict';
  function merge(history,live){
    const uuids=new Set(history.map(m=>m.uuid).filter(Boolean));
    const messages=new Set(history.filter(m=>m.type==='assistant').map(m=>m.message?.id).filter(Boolean));
    let streamAllowed=false;
    const events=live.filter(msg=>{
      if(msg.type==='stream_event'){
        if(msg.event?.type==='message_start')streamAllowed=!messages.has(msg.event.message?.id);
        const keep=streamAllowed;
        if(msg.event?.type==='message_stop')streamAllowed=false;
        return keep;
      }
      if((msg.type==='user'||msg.type==='assistant'||msg.type==='app_voice_user') && msg.uuid && uuids.has(msg.uuid))return false;
      if(msg.type==='assistant' && messages.has(msg.message?.id))return false;
      return true;
    });
    return [...history,...events];
  }
  const api={merge};if(typeof module==='object'&&module.exports)module.exports=api;else root.TaskHistory=api;
})(typeof window==='object'?window:globalThis);
