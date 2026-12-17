'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {chainStartBytes,chainNextBytes,MAX_PAYLOAD_BYTES:CHUNK}=require('../remote/web/transport');
const MAX_SIZE=500*1024*1024,IDLE=10*60000,HARD=2*60*60000,MAX_RECORDS=128;
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const uint=value=>Number.isSafeInteger(value)&&value>=0;

function createBinaryUploads({send,rootDir,tempDir,getOperationContext,now=Date.now,safeName,legacyCount,legacyHas,validateOwner=()=>null,onWillPublish=()=>()=>{},onCreated=()=>{},onPartial=()=>{}}) {
  // Records contain a token digest, never the resume token. Terminal records also
  // prevent a delayed init from recreating a cancelled/expired upload in this window.
  const records=new Map();
  const activeCount=()=>[...records.values()].filter(j=>j.status==='active'||j.finishing).length;
  function expires(j){return Math.min(j.lastData+IDLE,j.created+HARD);}
  function removePartial(j){
    if(j.trashing)return;
    clearTimeout(j.timer);j.timer=null;
    if(j.fd!==undefined){try{fs.closeSync(j.fd);}catch{}j.fd=undefined;}
    if(j.partial){try{fs.unlinkSync(j.partial);}catch{}j.partial=null;}
    if(j.directory){try{fs.rmdirSync(j.directory);onPartial(j.directory);}catch{}j.directory=null;}
  }
  function retire(j){j.cancelled=true;if(!j.finishing)removePartial(j);else clearTimeout(j.timer);j.status='missing';j.retainUntil=Math.max(j.retainUntil||0,now()+IDLE);}
  function arm(j){
    clearTimeout(j.timer);
    j.timer=setTimeout(()=>{if(j.status==='active'){if(now()>=expires(j))retire(j);else arm(j);}},Math.max(1,expires(j)-now()));
    j.timer.unref?.();
  }
  function refresh(context){
    const time=now();
    for(const [id,j] of records){
      // Observing rotation late intentionally keeps records longer, never shorter.
      if(j.window!==context.opWindow&&!j.retiredAt){j.retiredAt=time;j.retainUntil=Math.max(j.retainUntil||0,time+IDLE);}
      if(j.status!=='active'&&!j.finishing&&j.retiredAt&&time>=j.retainUntil)records.delete(id);
    }
  }
  function progress(j){return {status:j.status,received:j.received,nextSeq:j.seq,prefixHash:j.prefixHash,expiresAt:j.status==='active'?expires(j):j.retainUntil||null,
    ...(j.status==='complete'?{done:true,path:j.file,name:path.basename(j.file)}:{})};}
  function metadata(m){
    if(!uint(m.size)||m.size>MAX_SIZE||m.chunkSize!==CHUNK||typeof m.name!=='string'||!m.name||Buffer.byteLength(m.name)>1024||typeof m.mime!=='string'||m.mime.length>256||typeof m.opWindow!=='string'||!/^[\w-]{8,128}$/.test(m.opWindow))throw Error('上传信息无效');
    return JSON.stringify([m.name,m.size,m.mime,m.chunkSize,m.opWindow,m.cwd||null,m.sessionId||null]);
  }
  async function writeChunk(j,bytes){
    let written=0;
    while(written<bytes.length){
      if(j.cancelled)throw Error('cancelled');
      const count=await new Promise((resolve,reject)=>fs.write(j.fd,bytes,written,bytes.length-written,j.received+written,(error,count)=>error?reject(error):resolve(count)));
      if(!count)throw Error('short write');written+=count;
    }
    if(j.cancelled)throw Error('cancelled');
  }
  async function publish(j){
    await new Promise((resolve,reject)=>fs.fsync(j.fd,error=>error?reject(error):resolve()));
    fs.closeSync(j.fd);j.fd=undefined;if(j.cancelled)throw Error('cancelled');
    const date=new Date(now()),day=`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
    await fs.promises.mkdir(rootDir,{recursive:true});const realRoot=await fs.promises.realpath(rootDir);
    const dir=path.join(realRoot,day);await fs.promises.mkdir(dir,{recursive:true});
    async function checkDirectory(){
      if(j.cancelled)throw Error('cancelled');
      if((await fs.promises.lstat(dir)).isSymbolicLink()||await fs.promises.realpath(dir)!==dir)throw Error('upload directory changed');
    }
    await checkDirectory();
    const name=safeName(j.name),ext=path.extname(name),base=name.slice(0,name.length-ext.length);
    let source=j.partial,staging;
    try{
      for(let i=0;;i++){
        const file=path.join(dir,i?`${base} (${i})${ext}`:name);
        // link is atomic and exclusive. rename alone could overwrite a file which
        // appeared after existsSync; a cross-volume copy stays hidden until linked.
        let undo;
        try{await checkDirectory();undo=onWillPublish(file,source,j.owner);const identity=fs.lstatSync(source);await fs.promises.link(source,file);j.identity=identity;return file;}
        catch(error){
          undo?.();
          if(error.code==='EEXIST')continue;
          if(error.code==='EXDEV'&&!staging){await checkDirectory();staging=await fs.promises.mkdtemp(path.join(dir,'.upload-'));source=path.join(staging,'data');await fs.promises.copyFile(j.partial,source,fs.constants.COPYFILE_EXCL);i--;continue;}
          throw error;
        }
      }
    }finally{if(staging){try{fs.unlinkSync(path.join(staging,'data'));}catch{}try{fs.rmdirSync(staging);}catch{}}}
  }
  function handle(m,payload){
    const reply=(ok,extra={})=>send({t:'upload_ack',to:m.from,reqId:m.reqId,id:m.id,...(uint(m.seq)?{seq:m.seq}:{}),ok,...extra});
    const error=(code,message,status='missing')=>reply(false,{status,code,error:message});
    if(typeof m.id!=='string'||!/^[\w-]{6,64}$/.test(m.id)||!hex(m.source)||!hex(m.resumeToken)||typeof m.agentEpoch!=='string')return error('invalid','上传身份无效');
    let j=records.get(m.id);const tokenHash=sha(m.resumeToken);
    // Authenticate BEFORE expiry, eviction, cancellation, or metadata validation.
    if(j&&(m.source!==j.source||!crypto.timingSafeEqual(Buffer.from(tokenHash,'hex'),Buffer.from(j.tokenHash,'hex'))||m.agentEpoch!==j.epoch))return error('identity','上传身份不匹配');
    const context=getOperationContext?.();
    if(!context||m.agentEpoch!==context.agentEpoch)return error('stale_epoch','电脑已重新启动，请核对后重新上传');
    refresh(context);j=records.get(m.id);
    if(j?.status==='active'&&now()>=expires(j))retire(j);
    if(legacyHas(m.id))return error('identity','上传编号已被使用');
    if(m.t==='upload_init'){
      let fixed;try{fixed=metadata(m);}catch{return error('invalid','上传信息无效');}
      if(j){if(fixed!==j.metadata)return error('conflict','相同上传编号的信息不一致',j.status);return reply(j.status!=='missing'&&!j.finishing,{...progress(j),...(j.finishing?{code:'pending'}:{})});}
      if(m.opWindow!==context.opWindow)return error('unknown','上传记录不存在，请核对后重新上传');
      if(records.size>=MAX_RECORDS||activeCount()+legacyCount()>=3)return error('busy','上传任务已满，请等待其他文件完成');
      try{
        const owner=validateOwner(m);
        fs.mkdirSync(tempDir,{recursive:true,mode:0o700});const directory=fs.mkdtempSync(path.join(tempDir,'upload-'));
        const partial=path.join(directory,'data.part');let fd;
        try{fd=fs.openSync(partial,'wx',0o600);}catch(e){fs.rmdirSync(directory);throw e;}
        j={owner,from:m.from,source:m.source,tokenHash,epoch:m.agentEpoch,window:m.opWindow,metadata:fixed,name:m.name,size:m.size,status:'active',created:now(),lastData:now(),received:0,seq:0,prefixHash:sha(chainStartBytes(m.size,CHUNK)),directory,partial,fd};
        records.set(m.id,j);try{onCreated(directory,owner);}catch(e){retire(j);throw e;}arm(j);return reply(true,progress(j));
      }catch{return error('io','无法创建上传临时文件');}
    }
    if(!j)return error('unknown','上传记录不存在，请核对后重新上传');
    if(m.t==='upload_status')return reply(j.status!=='missing'&&!j.finishing,{...progress(j),...(j.finishing?{code:'pending'}:{})});
    if(m.t==='upload_cancel'){
      if(j.status==='active')retire(j);
      // Cancelling an already-published file never deletes the user's file.
      return reply(true,progress(j));
    }
    if(m.t!=='upload')return error('invalid','不支持的上传消息');
    if(j.status==='missing')return reply(false,progress(j));
    if(j.finishing)return reply(false,{...progress(j),code:'pending'});
    if(!uint(m.seq)||!uint(m.offset)||typeof m.last!=='boolean'||!hex(m.chunkHash)||!ArrayBuffer.isView(payload)||payload.byteLength>CHUNK)return error('invalid','数据块信息无效',j.status);
    const bytes=Buffer.from(payload.buffer,payload.byteOffset,payload.byteLength);
    if(sha(bytes)!==m.chunkHash)return error('digest','数据块校验失败',j.status);
    if(m.seq<j.seq){
      if(m.seq===j.seq-1&&(m.offset!==j.last.offset||m.chunkHash!==j.last.hash||bytes.length!==j.last.length||m.last!==j.last.final||(m.last&&m.rootHash!==j.prefixHash)))return error('conflict','重复数据块内容不一致',j.status);
      return reply(true,progress(j));
    }
    if(j.status!=='active'||m.seq!==j.seq||m.offset!==j.received)return error('order','数据块进度不一致',j.status);
    const length=Math.min(CHUNK,j.size-j.received),last=j.received+bytes.length===j.size;
    if(bytes.length!==length||(!bytes.length&&j.size!==0)||m.last!==last)return error('size','数据块大小或结束标记不一致',j.status);
    const prefixHash=sha(chainNextBytes(j.prefixHash,m.offset,bytes.length,m.chunkHash));
    if(last&&m.rootHash!==prefixHash)return error('digest','文件完整性校验失败',j.status);
    // The bounded block is still asynchronous: a busy/removable disk can stall
    // even a 512 KiB write. One pending IO promise owns its fd until completion.
    j.finishing=true;
    j.finishPromise=writeChunk(j,bytes).then(async()=>{
      j.received+=bytes.length;j.seq++;j.prefixHash=prefixHash;j.last={offset:m.offset,length:bytes.length,hash:m.chunkHash,final:last};j.lastData=now();
      if(last){
        arm(j);j.file=await publish(j);if(j.cancelled)throw Error('cancelled');j.status='complete';j.retainUntil=Math.max(j.retainUntil||0,now()+IDLE);
      }else arm(j);
      return true;
    }).then(()=>{
      j.finishing=false;if(last)removePartial(j);
      return reply(true,progress(j));
    },()=>{
      const cancelled=j.cancelled;j.finishing=false;retire(j);
      return error(cancelled?'cancelled':'io','文件保存未完成，请核对后重新上传');
    });
    return j.finishPromise;
  }
  async function reset(){
    const finishing=[];
    for(const j of records.values()){if(j.status==='active')retire(j);if(j.finishing)finishing.push(j.finishPromise);}
    // App shutdown waits for owned cross-volume staging to disappear; calling
    // reset again still joins the same in-flight publication/cleanup promises.
    await Promise.allSettled(finishing);
  }
  async function trashSession(cwd,id,trashItem,assertCurrent=()=>{}){
    for(const j of records.values())if(j.owner?.cwd===cwd&&j.owner.id===id&&(j.status==='active'||j.trashing)){
      assertCurrent();j.trashing=true;j.cancelled=true;clearTimeout(j.timer);
      if(j.finishing)await j.finishPromise;
      if(j.fd!==undefined){fs.closeSync(j.fd);j.fd=undefined;}
      if(j.directory){assertCurrent();await trashItem(j.directory);j.directory=null;j.partial=null;}
      j.status='missing';j.trashing=false;assertCurrent();
    }
  }
  function resolveGroupUpload(proof, peer) {
    const j=records.get(proof?.id);
    if (!j || j.status !== 'complete' || j.from !== peer.from || j.source !== peer.source ||
        j.epoch !== getOperationContext?.()?.agentEpoch || !hex(proof.resumeToken) ||
        !crypto.timingSafeEqual(Buffer.from(sha(proof.resumeToken),'hex'),Buffer.from(j.tokenHash,'hex'))) {
      throw Error('上传凭据已失效，请在当前连接重新添加附件');
    }
    return {file:j.file,identity:j.identity};
  }
  return {handle,reset,activeCount,has:id=>records.has(id),trashSession,resolveGroupUpload};
}
module.exports={createBinaryUploads};
