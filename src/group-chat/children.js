'use strict';
// A group can outlive its panel. Keep ownership until the child closes or
// the process group has been terminated, including children of a CLI.
function createGroupChildren(){
  const live=new Set();
  let closing=false;
  function track(child) {
    let stopping,finish;
    const closed=new Promise(resolve=>{finish=resolve;});
    const send=signal=>{
      if(!(child.pid>0))return;
      try {
        if(process.platform==='win32')child.kill(signal);
        else process.kill(-child.pid,signal);
      }catch{}
    };
    function stop(){
      if(!live.has(stop))return closed;
      if(!stopping){
        stopping=new Promise(resolve=>{
          send('SIGTERM');
          setTimeout(()=>{send('SIGKILL');live.delete(stop);resolve();},300);
        });
      }
      return stopping;
    }
    live.add(stop);
    child.once('close',()=>{if(!stopping)live.delete(stop);finish();});
    if(closing)stop();
    return stop;
  }
  async function shutdown(){
    closing=true;
    await Promise.allSettled([...live].map(stop=>stop()));
  }
  return {track,shutdown,get closing(){return closing;}};
}
module.exports={createGroupChildren};
