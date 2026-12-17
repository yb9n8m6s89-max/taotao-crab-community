'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Content hash and immutable upstream revision: docs/voice/local-sources.md.
const WHISPER_MODEL = Object.freeze({
  name:'ggml-large-v3-turbo-q5_0.bin',bytes:574041195,
  sha256:'394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
  url:'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo-q5_0.bin',
});
function failure(message,code='VOICE_MODEL_ERROR') { return Object.assign(new Error(message),{code}); }
function createModelDownload({directory,model=WHISPER_MODEL,fetchImpl=fetch,onProgress=()=>{},timeoutMs=30*60*1000,getFreeBytes}) {
  if (!path.isAbsolute(directory || '') || !/^[a-zA-Z0-9_.-]+\.bin$/.test(model.name) ||
    !Number.isSafeInteger(model.bytes) || model.bytes<1 || model.bytes>2*1024**3 || !/^[a-f0-9]{64}$/.test(model.sha256) ||
    new URL(model.url).protocol!=='https:') throw failure('模型下载配置无效');
  model={...model};
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  if(!fs.lstatSync(directory).isDirectory()) throw failure('模型目录不能是链接');
  directory=fs.realpathSync(directory);
  const rootStat=fs.statSync(directory),file=path.join(directory,model.name),partial=file+'.part';
  let state={phase:'idle',bytes:0,total:model.bytes},active=null,controller=null,inspection=null,verifiedStamp;
  const stamp=st=>[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs].join(':');
  const freeBytes=getFreeBytes || (async()=>{const st=await fs.promises.statfs(directory);return st.bavail*st.bsize;});
  const getState=()=>({...state});
  function publish(phase,bytes=state.bytes,error) {
    state={phase,bytes,total:model.bytes,...(error?{error}: {})};
    try{onProgress(getState());}catch{} // UI observers cannot interrupt disk cleanup.
    return getState();
  }
  function checkDirectory() {
    const st=fs.lstatSync(directory);
    if(!st.isDirectory() || st.dev!==rootStat.dev || st.ino!==rootStat.ino) throw failure('模型目录已变化');
  }
  function statFile(name,links=1) {
    checkDirectory();
    try {
      const st=fs.lstatSync(name);
      if(!st.isFile() || st.nlink!==links || st.size>model.bytes) throw failure('模型缓存不是有效的普通文件');
      return st;
    } catch(e) {if(e.code==='ENOENT')return null;throw e;}
  }
  async function verify(name,signal,links=1) {
    const before=statFile(name,links);
    if(!before || before.size!==model.bytes) return false;
    const fd=await fs.promises.open(name,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try {
      const opened=await fd.stat();
      if(opened.ino!==before.ino || opened.dev!==before.dev || !opened.isFile() || opened.nlink!==links) throw failure('模型缓存已变化');
      const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(256*1024);let offset=0;
      while(offset<model.bytes) {
        signal?.throwIfAborted();
        const {bytesRead}=await fd.read(buffer,0,Math.min(buffer.length,model.bytes-offset),offset);
        if(!bytesRead) return false;
        hash.update(buffer.subarray(0,bytesRead));offset+=bytesRead;
      }
      const after=await fd.stat(),current=statFile(name,links);
      if(!current || stamp(current)!==stamp(before) || stamp(after)!==stamp(before)) return false;
      return hash.digest('hex')===model.sha256 ? stamp(before) : false;
    } finally {await fd.close();}
  }
  async function recoverPublication(signal) {
    checkDirectory();
    let finalStat,partialStat;
    try {finalStat=fs.lstatSync(file);} catch(e) {if(e.code==='ENOENT')return;throw e;}
    if(!finalStat.isFile() || finalStat.nlink!==2) return;
    try {partialStat=fs.lstatSync(partial);} catch(e) {if(e.code==='ENOENT')return;throw e;}
    // Exactly these two controlled names must account for both links. Never adopt an external hardlink.
    if(!partialStat.isFile() || partialStat.nlink!==2 || stamp(partialStat)!==stamp(finalStat)) return;
    const checked=await verify(file,signal,2);
    if(!checked || stamp(statFile(partial,2))!==checked) throw failure('中断的模型发布校验失败');
    signal?.throwIfAborted();await fs.promises.unlink(partial);
    // checkExisting hashes the remaining final file; recovery never installs an unchecked cache stamp.
  }
  async function checkExisting(signal) {
    await recoverPublication(signal);
    const exists=statFile(file);
    if(!exists) return false;
    if(verifiedStamp===stamp(exists)) {publish('ready',model.bytes);return true;}
    publish('checking',exists.size);
    const checked=await verify(file,signal);
    if(!checked) throw failure('已保存模型校验失败，请先在设置中处理损坏的模型文件');
    verifiedStamp=checked;publish('ready',model.bytes);return true;
  }
  function inspect() {
    if(active) return active.then(getState,getState);
    if(inspection) return inspection;
    inspection=(async()=>{
      try {if(!await checkExisting()) publish('idle',statFile(partial)?.size || 0);}
      catch {publish('error',0,'模型缓存校验失败或不可访问');}
      return getState();
    })().finally(()=>{inspection=null;});
    return inspection;
  }
  async function transfer(signal,restart) {
    if(inspection) await inspection;
    if(await checkExisting(signal)) return getState();
    let before=statFile(partial);
    if(restart && before) {await fs.promises.unlink(partial);before=null;}
    const headers={'Accept-Encoding':'identity'};
    let offset=before?.size || 0,reader,fd;
    try {
      publish('downloading',offset);
      if(offset<model.bytes) {
        const available=await freeBytes();signal.throwIfAborted();
        if(!Number.isFinite(available) || available<model.bytes-offset+16*1024*1024) throw failure('缓存盘空间不足，请腾出模型下载空间');
        if(offset) headers.Range='bytes='+offset+'-';
        const response=await fetchImpl(model.url,{headers,signal,redirect:'follow'});
        signal.throwIfAborted();
        if(response.status!==200 && response.status!==206) {await response.body?.cancel().catch(()=>{});throw failure('模型服务器暂时不可用，请稍后重试');}
        if(response.status===206) {
          const match=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
          if(!match || Number(match[1])!==offset || Number(match[2])!==model.bytes-1 || Number(match[3])!==model.bytes) {
            await response.body?.cancel().catch(()=>{});throw failure('模型服务器续传范围不匹配');
          }
        } else offset=0;
        const length=response.headers.get('content-length');
        if(length!==null && (!/^\d+$/.test(length) || Number(length)!==model.bytes-offset)) {await response.body?.cancel().catch(()=>{});throw failure('模型下载大小不匹配');}
        if(!response.body) throw failure('模型下载没有返回内容');
        reader=response.body.getReader();
        checkDirectory();
        fd=await fs.promises.open(partial,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK,0o600);
        const opened=await fd.stat();
        if(!opened.isFile() || opened.nlink!==1 || (before && (before.ino!==opened.ino || before.dev!==opened.dev)) || (!before && opened.size!==0)) throw failure('模型缓存已变化');
        if(offset===0) await fd.truncate(0);
        await fd.chmod(0o600);
        publish('downloading',offset);
        for(;;) {
          signal.throwIfAborted();
          const {done,value}=await reader.read();
          signal.throwIfAborted();
          if(done) break;
          if(!(value instanceof Uint8Array) || offset+value.byteLength>model.bytes) throw failure('模型下载超过声明大小');
          let written=0;
          while(written<value.byteLength) {
            const result=await fd.write(value,written,value.byteLength-written,offset+written);
            if(!result.bytesWritten) throw failure('模型缓存写入失败');
            written+=result.bytesWritten;
          }
          offset+=value.byteLength;publish('downloading',offset);
        }
        await fd.sync();await fd.close();fd=null;
        if(offset!==model.bytes) throw failure('模型下载尚未完整，请继续下载');
      }
      publish('verifying',offset);signal.throwIfAborted();
      const checked=await verify(partial,signal);
      if(!checked) throw failure('模型哈希校验失败，未启用该文件');
      signal.throwIfAborted();checkDirectory();
      // Exclusive publication prevents replacing an existing model or a hostile symlink.
      await fs.promises.link(partial,file);await fs.promises.unlink(partial);
      const published=await verify(file,signal);
      if(!published) throw failure('已发布模型校验失败，未启用该文件');
      verifiedStamp=published;
      return publish('ready',model.bytes);
    } finally {
      if(reader) {try{await reader.cancel();}catch{}reader.releaseLock();}
      if(fd) await fd.close();
    }
  }
  function start({confirmed=false,restart=false}={}) {
    if(confirmed!==true) return Promise.reject(failure('请先同意下载本机识别模型'));
    if(active) return active;
    controller=new AbortController();
    let timedOut=false;
    const timer=setTimeout(()=>{timedOut=true;controller?.abort();},timeoutMs);
    active=transfer(controller.signal,restart===true).catch(e=>{
      const aborted=controller.signal.aborted;
      const error=aborted ? failure(timedOut?'模型下载超时，可稍后继续':'已取消下载，可稍后继续',timedOut?'VOICE_TIMEOUT':'VOICE_CANCELLED') :
        failure(e.code==='VOICE_MODEL_ERROR'?e.message:'模型下载失败，请检查网络和缓存盘空间');
      publish(aborted&&!timedOut?'cancelled':'error',state.bytes,error.message);throw error;
    }).finally(()=>{clearTimeout(timer);controller=null;active=null;});
    return active;
  }
  async function cancel() {controller?.abort();if(active)await active.catch(()=>{});return getState();}
  return {start,cancel,inspect,getState,modelPath:file};
}
module.exports={createModelDownload,WHISPER_MODEL};
