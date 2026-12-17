/* Same-page binary uploads. File handles and resume tokens only live in this closure. */
(function(root,factory){
  'use strict';
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./transport'));
  else root.createBinaryUploadClient=factory(root.TTTransport).createBinaryUploadClient;
})(typeof globalThis!=='undefined'?globalThis:this,function(wire){
  'use strict';
  const CHUNK=524288;
  const MAX_RETRIES=12;
  const MAX_BUSY_RETRIES=8;
  const validAuth=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
  function createBinaryUploadClient({canSend,context,request,requestBinary,cancelRequest,onChange,onComplete,crypto=globalThis.crypto,now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout}){
    const jobs=new WeakMap();
    const hash=async bytes=>wire.bytesToHex(await crypto.subtle.digest('SHA-256',bytes));
    const random=length=>wire.bytesToHex(crypto.getRandomValues(new Uint8Array(length)));
    const changed=a=>onChange(a);
    function invalidate(j){j.generation++;cancelRequest(j.reqId);j.reqId=null;clearTimer(j.timer);j.timer=null;j.working=false;}
    function fail(a,message){const j=jobs.get(a);if(j){invalidate(j);clearTimer(j.deadline);}a.status='failed';a.error=message;changed(a);}
    function authenticationChanged(a,message='登录状态已改变，上传结果未知，请先核对电脑文件再重新上传'){
      const j=jobs.get(a);if(j){invalidate(j);clearTimer(j.deadline);jobs.delete(a);}
      a.status='failed';a.unknown=true;a.error=message;changed(a);
    }
    function identity(j){return {id:j.id,agentEpoch:j.epoch,resumeToken:j.token};}
    function initFields(a,j){return {...identity(j),opWindow:j.window,...j.owner,name:a.name,size:a.size,mime:j.file?.type||'application/octet-stream',chunkSize:CHUNK};}
    function schedule(a,j){
      clearTimer(j.timer);
      if(now()>=j.retryUntil)return fail(a,'恢复上传已暂停，请先核对电脑是否已保存，再重新上传');
      j.timer=setTimer(()=>{j.timer=null;resume(a);},Math.min(j.delay,j.retryUntil-now()));j.delay=Math.min(j.delay*2,8000);
    }
    function pause(a,message='连接已断开，等待恢复上传'){
      const j=jobs.get(a);if(!j||['done','failed'].includes(a.status))return;
      invalidate(j);a.status='paused';a.error=String(message);
      if(!j.retryUntil){
        if(j.retries++>=MAX_RETRIES)return fail(a,'恢复上传重试次数过多，请先核对电脑是否已保存，再重新上传');
        const retry=context()?.retryMs;j.retryUntil=now()+Math.min(Number.isFinite(retry)&&retry>0?retry:120000,120000);j.delay=1000;
        j.deadline=setTimer(()=>{if(jobs.get(a)===j&&a.status==='paused')fail(a,'恢复上传已暂停，请先核对电脑是否已保存，再重新上传');},j.retryUntil-now());
      }
      changed(a);schedule(a,j);
    }
    function validFile(a,j){return a.file===j.file;}
    function accept(a,j,ack){
      if(!ack||ack.id!==j.id||ack.ok!==true||!Number.isSafeInteger(ack.received)||!Number.isSafeInteger(ack.nextSeq)||ack.received<0||ack.received>a.size||ack.nextSeq<0)return false;
      const confirmed=ack.received===j.received&&ack.nextSeq===j.seq&&ack.prefixHash===j.prefix;
      const pending=j.pending&&ack.received===j.pending.end&&ack.nextSeq===j.pending.seq+1&&ack.prefixHash===j.pending.prefix;
      if(!confirmed&&!pending)return false;
      j.started=true;j.replay=null;j.busyRetries=0;
      if(ack.status==='complete'){
        if(ack.received!==a.size||!ack.nextSeq||ack.done!==true||typeof ack.path!=='string'||!ack.path||(!pending&&j.received!==a.size))return false;
        invalidate(j);clearTimer(j.deadline);jobs.delete(a);a.received=ack.received;a.status='done';a.path=ack.path;a.file=null;a.error='';onComplete?.(a,{id:j.id,resumeToken:j.token});changed(a);return true;
      }
      if(ack.status!=='active'||ack.done||pending&&j.pending.last)return false;
      if(pending){j.received=j.pending.end;j.seq=j.pending.seq+1;j.prefix=j.pending.prefix;j.pending=null;}
      a.received=j.received;a.status='uploading';a.error='';clearTimer(j.deadline);j.retryUntil=0;j.delay=1000;changed(a);return true;
    }
    function issue(a,j,type,fields,bytes){
      if(!canSend())return pause(a);
      const current=context();
      if(current?.agentEpoch!==j.epoch)return fail(a,'电脑已重新启动，请先核对文件，再重新上传');
      if(!validAuth(current.authContext)||current.authContext!==j.authContext)return authenticationChanged(a);
      const generation=j.generation;j.working=true;
      const done=(error,ack)=>{
        if(jobs.get(a)!==j||generation!==j.generation)return;
        if(canSend()&&context()?.authContext!==j.authContext)return authenticationChanged(a);
        j.reqId=null;j.working=false;
        // An explicit relay/backend busy reply means this frame was not
        // accepted. Resume from confirmed progress; never count it as written.
        if(ack?.code==='busy'||ack?.status==='busy'){
          if(ack.id!==j.id||(type==='upload'&&ack.seq!==fields.seq))return fail(a,'上传回执身份校验失败');
          // Count every busy reply, not only the first pause. Repeated busy
          // within the same retry window must stop without waiting for time.
          if(++j.busyRetries>MAX_BUSY_RETRIES)return fail(a,'中转持续忙碌，上传已停止，请稍后重新上传');
          // Busy is rejected before forwarding, so a rejected init must be
          // replayed as init. A normal lost init ACK still resumes by status.
          if(type==='upload_init'&&!j.started)j.replay='init';
          return pause(a,'中转忙碌，等待自动重试');
        }
        // A known pending commit or transport failure is queried; never restarted.
        if(ack?.code==='pending')return pause(a,'电脑正在保存文件，等待确认');
        if(ack&&ack.ok!==true)return fail(a,ack.error||'上传记录已失效，请先核对电脑文件，再重新上传');
        if(error)return pause(a,String(error));
        if(type==='upload'&&ack?.seq!==fields.seq)return fail(a,'上传回执顺序校验失败');
        if(!accept(a,j,ack))return fail(a,'上传进度或摘要校验失败，请核对后重新上传');
        if(a.status!=='done')next(a,j);
      };
      try{j.reqId=type==='upload'?requestBinary({t:type,...fields},bytes,done,45000):request(type,fields,done,45000);}
      catch{j.working=false;pause(a,'连接已断开，等待恢复上传');}
    }
    async function next(a,j){
      if(j.working||a.status!=='uploading')return;
      if(!canSend())return pause(a);
      if(!validFile(a,j))return fail(a,'原文件已改变，请重新选择文件');
      const generation=j.generation;j.working=true;
      try{
        if(!j.pending){
          const end=Math.min(a.size,j.received+CHUNK),bytes=new Uint8Array(await j.file.slice(j.received,end).arrayBuffer());
          const chunkHash=await hash(bytes),prefix=await hash(wire.chainNextBytes(j.prefix,j.received,bytes.length,chunkHash));
          if(jobs.get(a)!==j||generation!==j.generation)return;
          j.pending={bytes,chunkHash,prefix,seq:j.seq,offset:j.received,end,last:end===a.size};
        }
        const p=j.pending;j.working=false;
        issue(a,j,'upload',{...identity(j),seq:p.seq,offset:p.offset,last:p.last,chunkHash:p.chunkHash,...(p.last?{rootHash:p.prefix}:{})},p.bytes);
      }catch{if(jobs.get(a)===j&&generation===j.generation)fail(a,'文件读取失败，请重新选择文件');}
    }
    function resume(a){
      const j=jobs.get(a);if(!j||a.status!=='paused'||j.working)return;
      if(!validFile(a,j))return fail(a,'原文件已改变，不能续传，请重新选择文件');
      if(now()>=j.retryUntil)return fail(a,'恢复上传已暂停，请先核对电脑是否已保存，再重新上传');
      clearTimer(j.timer);j.timer=null;
      const current=context();
      if(!canSend()||!current?.agentEpoch||!current.opWindow)return schedule(a,j);
      if(current.agentEpoch!==j.epoch)return fail(a,'电脑已重新启动，请先核对文件，再重新上传');
      if(!validAuth(current.authContext)||current.authContext!==j.authContext)return authenticationChanged(a);
      if(j.replay==='init')return issue(a,j,'upload_init',initFields(a,j));
      issue(a,j,'upload_status',identity(j));
    }
    function cancel(a){
      const j=jobs.get(a);if(!j)return;invalidate(j);clearTimer(j.deadline);jobs.delete(a);
      const current=context();
      if(canSend()&&current?.agentEpoch===j.epoch&&current.authContext===j.authContext)try{request('upload_cancel',identity(j),()=>{},45000);}catch{}
      a.status='cancelled';
    }
    async function start(a){
      cancel(a);
      if(!canSend()||!a.file)return fail(a,'电脑未连接或原文件不可用，请恢复连接后重试');
      const current=context();
      if(!current?.agentEpoch||!current.opWindow)return fail(a,'电脑尚未准备好，请稍后重试');
      if(!validAuth(current.authContext))return fail(a,'登录状态尚未确认，请重新连接后重试');
      const j={owner:{...(a.conv?.cwd?{cwd:a.conv.cwd}:{}),...(a.conv?.sessionId?{sessionId:a.conv.sessionId}:{})},file:a.file,id:random(16),token:random(32),epoch:current.agentEpoch,window:current.opWindow,authContext:current.authContext,received:0,seq:0,generation:0,working:true,retryUntil:0,delay:1000,started:false,retries:0,replay:null,busyRetries:0};
      jobs.set(a,j);a.v2=true;a.id=j.id;a.received=0;a.status='uploading';a.unknown=false;a.error='';changed(a);
      try{
        j.prefix=await hash(wire.chainStartBytes(a.size,CHUNK));
        if(jobs.get(a)!==j||a.status!=='uploading')return;
        issue(a,j,'upload_init',initFields(a,j));
      }catch{if(jobs.get(a)===j)fail(a,'此浏览器无法校验文件，请更新浏览器后重试');}
    }
    return {start,pause,resume,cancel,authenticationChanged};
  }
  return {createBinaryUploadClient};
});
