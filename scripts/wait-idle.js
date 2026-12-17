// Wait for a fresh aggregate of all windows; always revoke this script's login.
'use strict';
function createIdleTracker({idleMs=30000,freshMs=12000}={}) {
  let online=false,idleSince=null,lastState=null;
  function reset(){idleSince=null;lastState=null;}
  function observe(m,now=Date.now()){
    if(m.t==='agent'){online=m.online===true;if(!online)reset();return;}
    if(m.t!=='state')return;
    if(!online || m.complete!==true || !Number.isFinite(m.updatedAt) || now-m.updatedAt>freshMs || m.updatedAt-now>30000 || !Array.isArray(m.convs)){reset();return;}
    if(lastState!==null && now-lastState>freshMs)idleSince=null;
    lastState=now;
    idleSince=m.convs.some(c=>c.running)?null:idleSince??now;
  }
  function ready(now=Date.now()){
    if(!online || lastState===null || now-lastState>freshMs){reset();return false;}
    return idleSince!==null && now-idleSince>=idleMs;
  }
  return {observe,ready};
}
async function waitUntilIdle({base,password,fetchImpl=fetch,WebSocketImpl=require('../remote/server/node_modules/ws'),idleMs=30000,tickMs=2000,timeoutMs=24*3600*1000,signal,log=console.log}) {
  let cookie='',ws,timer,deadline,abort;
  try{
    const response=await fetchImpl(base+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password}),signal:AbortSignal.timeout(20000)});
    if(!response.ok)throw new Error('登录失败：HTTP '+response.status);
    cookie=(response.headers.get('set-cookie')||'').split(';')[0];if(!/^tt_session=.+/.test(cookie))throw new Error('登录未返回会话');
    const tracker=createIdleTracker({idleMs});
    await new Promise((resolve,reject)=>{
      abort=()=>reject(new Error('等待已取消'));
      if(signal?.aborted)return abort();
      signal?.addEventListener('abort',abort,{once:true});
      ws=new WebSocketImpl(base.replace(/^http/,'ws')+'/ws/phone',{headers:{cookie,Origin:new URL(base).origin}});
      ws.on('message',data=>{let m;try{m=JSON.parse(data.toString());}catch{return;}if(m && typeof m==='object')tracker.observe(m);});
      ws.on('error',()=>reject(new Error('连接失败')));
      ws.on('close',()=>reject(new Error('连接断开，不能确认空闲')));
      timer=setInterval(()=>{if(tracker.ready()){log('全部窗口已持续空闲 '+Math.round(idleMs/1000)+' 秒');resolve();}},tickMs);
      deadline=setTimeout(()=>reject(new Error('等待空闲超时')),timeoutMs);
    });
  }finally{
    clearInterval(timer);clearTimeout(deadline);if(abort)signal?.removeEventListener('abort',abort);
    if(ws){try{ws.close();ws.terminate?.();}catch{}}
    if(cookie){
      const logout=await fetchImpl(base+'/api/logout',{method:'POST',headers:{cookie},signal:AbortSignal.timeout(15000)});
      if(!logout.ok)throw new Error('测试登录注销失败：HTTP '+logout.status);
    }
  }
}
if(require.main===module){
  const password=process.env.TT_PASSWORD;
  if(!password||!process.env.TT_BASE){console.error('请设置 TT_BASE 和 TT_PASSWORD（网页登录密码）');process.exitCode=2;}
  else{
    const controller=new AbortController();process.once('SIGINT',()=>controller.abort());process.once('SIGTERM',()=>controller.abort());
    waitUntilIdle({base:process.env.TT_BASE,password,signal:controller.signal}).catch(e=>{console.error(e.message);process.exitCode=1;});
  }
}
module.exports={createIdleTracker,waitUntilIdle};
