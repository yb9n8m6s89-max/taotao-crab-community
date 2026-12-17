/* Download bytes live only in this page until saved, cancelled, or disconnected. */
(function(root,factory){'use strict';if(typeof module==='object'&&module.exports)module.exports=factory();else Object.assign(root,factory());})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const MAX=500*1024*1024,CHUNK=524288;
 function canPickSave(win=globalThis){return typeof win?.showSaveFilePicker==='function';}
 function canShareFile(file,nav=globalThis.navigator){try{return typeof nav?.share==='function'&&nav.canShare?.({files:[file]})===true;}catch{return false;}}
 function filePickerTypes(file){
  const m=/(\.[a-z0-9]{1,10})$/i.exec(file?.name||''),ext=m?m[1].toLowerCase():'';
  const mime=typeof file?.type==='string'&&/^[\w.+-]+\/[\w.+-]+$/.test(file.type)?file.type:'application/octet-stream';
  return ext?[{accept:{[mime]:[ext]}}]:undefined;
 }
 async function saveFile(file,deps={}){
  const nav=deps.navigator||globalThis.navigator,doc=deps.document||globalThis.document,urls=deps.URL||globalThis.URL,timer=deps.setTimer||setTimeout,mode=deps.mode||'auto';
  const picker=deps.showSaveFilePicker||(deps.navigator===undefined&&deps.document===undefined?globalThis.showSaveFilePicker:undefined);
  if(mode==='picker'&&typeof picker==='function'){
   try{
    const types=filePickerTypes(file);
    let handle;
    try{handle=await picker({suggestedName:file.name,...(types?{types}:{})});}
    catch(e){if(e?.name==='TypeError'&&types)handle=await picker({suggestedName:file.name});else throw e;}
    const writable=await handle.createWritable();
    try{await writable.write(file);await writable.close();}catch(err){try{await writable.abort();}catch{}throw err;}
    return 'picked';
   }catch(e){if(e?.name==='AbortError')return 'cancelled';throw Error('保存文件失败，请重试或改用直接下载');}
  }
  if(mode!=='download'&&(mode==='share'||(mode==='auto'&&canShareFile(file,nav)))){
   try{await nav.share({files:[file]});return 'shared';}catch(e){if(e?.name==='AbortError')return 'cancelled';throw Error('系统分享失败，请重试或使用浏览器下载');}
  }
  const url=urls.createObjectURL(file),a=doc.createElement('a');a.href=url;a.download=file.name;a.rel='noopener';doc.body.append(a);a.click();a.remove();timer(()=>urls.revokeObjectURL(url),60000);return 'downloaded';
 }
 function createDownloadClient({canUse,send,onChange,setTimer=setTimeout,clearTimer=clearTimeout}){
  let job=null,timer=null;
  const changed=({parts,...state})=>onChange(state);
  function touch(){clearTimer(timer);timer=setTimer(()=>fail('下载超时，请重试'),120000);timer.unref?.();}
  function cancel(){if(!job)return;const j=job;job=null;clearTimer(timer);j.parts=[];if(j.status!=='ready')try{send({t:'download_cancel',reqId:j.reqId});}catch{}changed({...j,file:null,status:'cancelled'});}
  function fail(error,notify=true){if(!job){changed({status:'failed',error});return;}const j=job;job=null;clearTimer(timer);j.parts=[];if(notify)try{send({t:'download_cancel',reqId:j.reqId});}catch{}changed({...j,file:null,status:'failed',error});}
  function start({path,cwd}){
   if(job?.status==='ready'){job.error='请先保存已下载的文件；若要放弃，请点击「放弃未保存文件」后再下载。';changed(job);return false;}
   if(!canUse()){changed({status:'failed',error:'需要更新电脑/中转后才能保存到手机'});return false;}
   cancel();job={reqId:globalThis.crypto.randomUUID(),path,cwd,status:'preparing',parts:[],received:0,seq:0,file:null,error:''};changed(job);touch();
   if(!send({t:'download',reqId:job.reqId,path,cwd}))fail('下载连接已断开');return true;
  }
  function receive(m){
   const j=job;if(!j||m.reqId!==j.reqId)return false;
   if(m.t==='download_error'){fail(m.error||'下载失败',false);return true;}
   if(m.t==='download_ready'){
    if(j.status!=='preparing'||!Number.isSafeInteger(m.size)||m.size<0||m.size>MAX||typeof m.name!=='string'||!m.name||m.name.length>512||/[\/\\\0]/.test(m.name)||typeof m.mime!=='string')return fail('下载文件信息无效');
    j.name=m.name;j.size=m.size;j.mime=m.mime;j.status='receiving';j.warning=m.size>200*1024*1024?'文件超过 200 MB，iPhone 等手机可能内存不足。建议改用电脑下载，或取消后选择较小的文件。':'';changed(j);touch();if(!send({t:'download_ack',reqId:j.reqId,seq:-1,received:0}))fail('下载连接已断开');return true;
   }
   if(m.t==='download_complete'){
    if(j.status!=='confirming'||j.received!==j.size)return fail('下载文件不完整');
    clearTimer(timer);j.file=new File(j.parts,j.name,{type:j.mime});j.parts=[];j.status='ready';changed(j);return true;
   }
   return false;
  }
  function receiveBinary({header:h,payload}){
   const j=job;if(h.t!=='download_chunk'||!j||h.reqId!==j.reqId)return false;
   if(j.status!=='receiving'||h.seq!==j.seq||h.offset!==j.received||typeof h.last!=='boolean'||payload.byteLength>CHUNK||(!payload.byteLength&&j.size!==0)||j.received+payload.byteLength>j.size||h.last!==(j.received+payload.byteLength===j.size))return fail('下载分块不完整或顺序错误');
   j.parts.push(payload.slice());j.received+=payload.byteLength;j.seq++;j.status=h.last?'confirming':'receiving';changed(j);touch();
   if(!send({t:'download_ack',reqId:j.reqId,seq:h.seq,received:j.received}))fail('下载连接已断开');return true;
  }
  async function save(mode='auto'){const j=job;if(!j?.file)return;try{const result=await saveFile(j.file,{mode});if(job!==j)return;if(result==='cancelled'){j.error=mode==='picker'?'已取消另存为，可重新选择保存方式':'已关闭分享，可再次点击保存';changed(j);}else{job=null;changed({...j,file:null,status:'saved',saveMode:result});}}catch(e){if(job===j){j.error=e.message;changed(j);}}}
  const disconnect=()=>{if(job&&job.status!=='ready')fail('连接已断开，请重新下载',false);};
  return {start,cancel,receive,receiveBinary,disconnect,save,canPickSave:()=>canPickSave(),canShareFile:f=>canShareFile(f)};
 }
 return {createDownloadClient,saveFile,canPickSave,canShareFile};
});
