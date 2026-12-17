'use strict';
const crypto=require('node:crypto');
const fields={
  send:['convKey','sessionId','cwd','title','text','images','files'],
  interrupt:['convKey','sessionId','cwd','runId'],
  permission:['convKey','sessionId','cwd','requestId','allow','answers'],
  new:['cwd'],setopt:['convKey','sessionId','cwd','model','effort','permissionMode','expectedModel'],
  session_action:['cwd','sessionId','action','title','pinned','confirmed','stopTerminals'],
  schedule_run:['id'],
};
function canonical(value,depth=0) {
  if(depth>32)throw Error('操作内容层级过深');
  if(Array.isArray(value))return value.map(v=>canonical(v,depth+1));
  if(value && typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k],depth+1)]));
  return value;
}
function commandDigest(message) {
  if(!fields[message?.t])throw Error('不支持的可靠操作');
  const payload={t:message.t};
  for(const key of fields[message.t])if(message[key]!==undefined)payload[key]=message[key];
  const text=JSON.stringify(canonical(payload));
  if(Buffer.byteLength(text)>20*1024*1024)throw Error('操作内容过大');
  return crypto.createHash('sha256').update(text).digest('hex');
}
function createOperationLedger({now=Date.now,epoch=crypto.randomUUID(),windowMs=600000,retainMs=300000,maxEntries=2048,maxPending=32,maxPerSource=256}={}) {
  const entries=new Map(),tickets=new Map(),sourceCounts=new Map();
  let window={id:crypto.randomUUID(),ends:now()+windowMs},pendingCount=0;
  function drop(key,entry) {
    entries.delete(key);tickets.delete(entry.ticket);
    const count=(sourceCounts.get(entry.source)||1)-1;
    if(count)sourceCounts.set(entry.source,count);else sourceCounts.delete(entry.source);
  }
  function refresh() {
    const time=now();
    if(time>=window.ends)window={id:crypto.randomUUID(),ends:time+windowMs};
    for(const [key,entry] of entries)if(entry.state!=='pending' && time>=entry.expires)drop(key,entry);
  }
  function context(){refresh();return {agentEpoch:epoch,opWindow:window.id,retryMs:120000};}
  function begin(m) {
    refresh();
    if(!m || !/^[a-f0-9]{64}$/.test(m.source||'') || typeof m.opId!=='string' || !/^[\w-]{8,128}$/.test(m.opId) ||
       typeof m.opWindow!=='string' || !/^[\w-]{8,128}$/.test(m.opWindow) || typeof m.agentEpoch!=='string' ||
       !Object.hasOwn(fields,m.kind) || !/^[a-f0-9]{64}$/.test(m.digest||''))return {status:'invalid'};
    if(m.agentEpoch!==epoch)return {status:'stale_epoch'};
    const key=m.source+'\0'+m.opId,entry=entries.get(key);
    if(entry) {
      if(entry.kind!==m.kind || entry.digest!==m.digest || entry.window!==m.opWindow)return {status:'conflict'};
      return entry.state==='done'?{status:'done',result:structuredClone(entry.result)}:{status:entry.state};
    }
    // A missing record from an old window is never a new operation, even after eviction.
    if(m.opWindow!==window.id)return {status:'unknown'};
    if(entries.size>=maxEntries || pendingCount>=maxPending || (sourceCounts.get(m.source)||0)>=maxPerSource)return {status:'busy'};
    const ticket=crypto.randomUUID();
    const next={source:m.source,kind:m.kind,digest:m.digest,window:m.opWindow,state:'pending',ticket,expires:window.ends+retainMs};
    entries.set(key,next);tickets.set(ticket,next);sourceCounts.set(m.source,(sourceCounts.get(m.source)||0)+1);pendingCount++;
    return {status:'execute',ticket};
  }
  function finish(ticket,result) {
    const entry=tickets.get(ticket);if(!entry || entry.state!=='pending')return false;
    const clean={ok:result?.ok===true};
    for(const key of ['error','convKey','sessionId','cwd','title'])if(typeof result?.[key]==='string')clean[key]=result[key].slice(0,key==='error'?1000:4096);
    for(const key of ['needsTerminalConfirmation','deleted','pinned'])if(typeof result?.[key]==='boolean')clean[key]=result[key];
    if(Buffer.byteLength(JSON.stringify(clean))>8192)return markUnknown(ticket);
    entry.result=clean;entry.state='done';pendingCount--;return true;
  }
  function markUnknown(ticket) {
    const entry=tickets.get(ticket);if(!entry || entry.state!=='pending')return false;
    entry.state='unknown';pendingCount--;return true;
  }
  function invalidate(){
    epoch=crypto.randomUUID();window={id:crypto.randomUUID(),ends:now()+windowMs};
    entries.clear();tickets.clear();sourceCounts.clear();pendingCount=0;
  }
  return {context,begin,finish,markUnknown,invalidate};
}
module.exports={createOperationLedger,commandDigest};
