(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.VoiceStreamSource=factory();})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  // MPEG byte-stream segments may split MP3 frames; MSE retains incomplete frames.
  // https://www.w3.org/TR/mse-byte-stream-format-mpeg-audio/#mime-types
  const MIME='audio/mpeg',MESSAGES={VOICE_STREAM_UNSUPPORTED:'当前环境不支持分片朗读，将使用短句播放',VOICE_STREAM_INVALID:'朗读片段无效',VOICE_STREAM_LIMIT:'朗读缓冲超过上限',VOICE_STREAM_BUSY:'上一段朗读仍在缓冲',VOICE_STREAM_CLOSED:'朗读流已结束',VOICE_STREAM_CANCELLED:'已停止朗读',VOICE_STREAM_FAILED:'朗读流无法播放',VOICE_STREAM_TIMEOUT:'朗读流等待超时'};
  const error=code=>Object.assign(new Error(MESSAGES[code]),{code});
  function isSupported(Media=globalThis.MediaSource){try{return !!Media?.isTypeSupported(MIME);}catch{return false;}}
  function createStreamSource({audio,MediaSource=globalThis.MediaSource,URL=globalThis.URL,timers=globalThis,maxBytes=8*1024*1024,maxChunkBytes=65536,maxAheadSeconds=20,timeoutMs=300000,onError=()=>{}}={}){
    if(!isSupported(MediaSource))throw error('VOICE_STREAM_UNSUPPORTED');
    if(!audio||!URL?.createObjectURL||!URL?.revokeObjectURL||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>8*1024*1024||!Number.isSafeInteger(maxChunkBytes)||maxChunkBytes<1||maxChunkBytes>65536||!Number.isFinite(maxAheadSeconds)||maxAheadSeconds<1||maxAheadSeconds>30||!Number.isFinite(timeoutMs)||timeoutMs<1||timeoutMs>300000||typeof onError!=='function')throw error('VOICE_STREAM_INVALID');
    const media=new MediaSource(),waits=new Set(),listeners=[];let source,url,closed=false,ended=false,ending=false,total=0,segments=0,active=null,endPromise,readyResolve,readyReject,timer;
    const ready=new Promise((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});ready.catch(()=>{});
    const listen=(target,event,fn)=>{target.addEventListener(event,fn);listeners.push(()=>target.removeEventListener(event,fn));};
    function cleanup(reason){
      if(closed)return;closed=true;timers.clearTimeout(timer);readyReject(reason);
      for(const wait of [...waits])wait.reject(reason);
      for(const off of listeners.splice(0))off();
      try{if(source?.updating&&media.readyState==='open')source.abort();}catch{}
      if(url){try{if(audio.src===url){audio.removeAttribute?.('src');audio.load?.();}URL.revokeObjectURL(url);}catch{}url=null;}
    }
    function fail(code){const e=error(code);cleanup(e);try{onError(e);}catch{}}
    function check(){if(closed)throw error('VOICE_STREAM_CANCELLED');}
    function waitUpdate(action){
      check();return new Promise((resolve,reject)=>{
        let done=false;const finish=(failure)=>{if(done)return;done=true;source.removeEventListener('updateend',complete);waits.delete(wait);failure?reject(failure):resolve();};
        const complete=()=>finish(),wait={reject:finish};waits.add(wait);source.addEventListener('updateend',complete);
        try{action();}catch{finish(error('VOICE_STREAM_FAILED'));}
      });
    }
    function delay(){return new Promise((resolve,reject)=>{let id;const done=(e)=>{timers.clearTimeout(id);waits.delete(wait);e?reject(e):resolve();};const wait={reject:done};waits.add(wait);id=timers.setTimeout(()=>done(),100);});}
    listen(media,'sourceopen',()=>{
      if(closed||source)return;
      try{source=media.addSourceBuffer(MIME);listen(source,'error',()=>fail('VOICE_STREAM_FAILED'));readyResolve();}catch{fail('VOICE_STREAM_FAILED');}
    });
    listen(media,'sourceclose',()=>{if(!closed&&!ended)fail('VOICE_STREAM_FAILED');});
    timer=timers.setTimeout(()=>fail('VOICE_STREAM_TIMEOUT'),timeoutMs);
    try{url=URL.createObjectURL(media);audio.src=url;audio.load?.();}catch{fail('VOICE_STREAM_FAILED');}
    function append(bytes){
      if(closed||ending||ended)return Promise.reject(error('VOICE_STREAM_CLOSED'));
      if(!(bytes instanceof Uint8Array)||!bytes.length)return Promise.reject(error('VOICE_STREAM_INVALID'));
      if(bytes.byteLength>maxChunkBytes||total+bytes.byteLength>maxBytes||segments>=65536)return Promise.reject(error('VOICE_STREAM_LIMIT'));
      if(active)return Promise.reject(error('VOICE_STREAM_BUSY'));
      const copy=Uint8Array.from(bytes);total+=copy.byteLength;segments++;
      active=(async()=>{
        try{
          await ready;check();
          while(source.buffered.length&&source.buffered.end(source.buffered.length-1)-audio.currentTime>maxAheadSeconds){await delay();check();}
          const removeBefore=audio.currentTime-10;
          if(source.buffered.length&&removeBefore>0&&source.buffered.start(0)<removeBefore){await waitUpdate(()=>source.remove(0,removeBefore));check();}
          await waitUpdate(()=>source.appendBuffer(copy));check();
        }finally{copy.fill(0);active=null;}
      })();return active;
    }
    function end(){
      if(endPromise)return endPromise;if(closed)return Promise.reject(error('VOICE_STREAM_CLOSED'));if(!total)return Promise.reject(error('VOICE_STREAM_INVALID'));
      ending=true;endPromise=(async()=>{if(active)await active;await ready;check();try{media.endOfStream();ended=true;timers.clearTimeout(timer);}catch{fail('VOICE_STREAM_FAILED');throw error('VOICE_STREAM_FAILED');}})();return endPromise;
    }
    return {ready,append,end,cancel:()=>cleanup(error('VOICE_STREAM_CANCELLED'))};
  }
  return {createStreamSource,isSupported};
});
