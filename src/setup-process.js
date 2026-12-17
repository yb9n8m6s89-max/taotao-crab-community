'use strict';
const {spawn}=require('node:child_process');
function redact(value,env=process.env){
 let s=String(value||'').replace(/\x1b\[[0-9;?]*[A-Za-z]/g,'');
 for(const [k,v]of Object.entries(env))if(/key|token|password|secret|authorization/i.test(k)&&typeof v==='string'&&v.length>3)s=s.split(v).join('[redacted]');
 return s.replace(/(Bearer\s+)[^\s"']+/gi,'$1[redacted]').replace(/((?:api[_-]?key|token|password|secret|authorization)[=:]\s*)[^\s&"']+/gi,'$1[redacted]').replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi,'$1[redacted]@');
}
function installFailure(e){
 const raw=String(e?.code||'')+' '+String(e?.message||e||''),log=redact(raw).slice(-200000);
 let error='安装没有完成。请重试，或按手动下载说明安装。';
 if(/ENOSPC|no space|空间不足/i.test(raw))error='磁盘空间不足，请腾出空间后重试。';
 else if(/EACCES|EPERM|permission|operation not permitted|权限/i.test(raw))error='没有写入权限，请检查应用数据目录的权限后重试。';
 else if(/timeout|timed?\s*out|ETIMEDOUT|超时|AbortError/i.test(raw))error='下载或安装超时，网络可能较慢或无法访问官方下载站。可重试或手动下载。';
 else if(/ENOTFOUND|ENETUNREACH|ECONN|EAI_AGAIN|fetch failed|curl:|TLS|certificate|网络/i.test(raw))error='网络连接失败，请检查网络；若无法访问官方下载站，请使用手动下载链接。';
 return {ok:false,error,log};
}
function runSetupCommand(cmd,args,{env=process.env,cwd,onLog,timeout=180000,graceMs=1000,spawnImpl=spawn}={}){
 return new Promise(resolve=>{
  let child,out='',pending='',timedOut=false,done=false,timer,forceTimer,settleTimer;
  const finish=(code,error)=>{if(done)return;if(pending)onLog?.(redact(pending,env));done=true;clearTimeout(timer);clearTimeout(forceTimer);clearTimeout(settleTimer);resolve({code,out:error?redact(error.message,env):redact(out,env),timedOut});};
  const feed=b=>{const s=String(b);out=(out+s).slice(-200000);pending+=s;const i=pending.lastIndexOf('\n');if(i>=0){onLog?.(redact(pending.slice(0,i+1),env));pending=pending.slice(i+1);}if(pending.length>200000)pending=pending.slice(-200000);};
  try{child=spawnImpl(cmd,args,{env,cwd,detached:process.platform!=='win32',stdio:['ignore','pipe','pipe']});}catch(e){finish(-1,e);return;}
  const kill=signal=>{try{if(child.pid&&process.platform!=='win32')process.kill(-child.pid,signal);else child.kill(signal);}catch{}};
  child.stdout?.on('data',feed);child.stderr?.on('data',feed);child.on('error',e=>finish(-1,e));child.on('close',code=>finish(code));
  timer=setTimeout(()=>{timedOut=true;feed('\nETIMEDOUT');kill('SIGTERM');forceTimer=setTimeout(()=>{kill('SIGKILL');settleTimer=setTimeout(()=>finish(-1),graceMs);},graceMs);},timeout);
 });
}
module.exports={redact,installFailure,runSetupCommand};
