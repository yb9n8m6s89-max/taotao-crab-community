'use strict';
// Only use for children spawned with detached:true (a process group we own).
function stopProcess(child,{graceMs=2000}={}) {
  if(!child) return Promise.resolve();
  if(child._stopPromise) return child._stopPromise;
  const signal=(name)=>{
    try {
      if(process.platform!=='win32' && Number.isInteger(child.pid) && child.pid>0) process.kill(-child.pid,name);
      else child.kill(name);
    } catch(e) { if(e.code!=='ESRCH') {try{child.kill(name);}catch{}} }
  };
  try{child.stdin?.end();}catch{}
  signal('SIGTERM');
  // The leader can exit before its descendants, so keep the group fallback.
  child._stopPromise=new Promise(resolve=>setTimeout(()=>{signal('SIGKILL');resolve();},graceMs));
  return child._stopPromise;
}
module.exports={stopProcess};
