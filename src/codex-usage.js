'use strict';
const {spawn}=require('node:child_process');

// Codex owns its authentication. Only request the public rate-limit snapshot.
function readCodexUsage(bin, env, options={}) {
  return new Promise((resolve,reject)=>{
    const child=(options.spawn || spawn)(bin,['app-server','--listen','stdio://'],{
      env,cwd:options.cwd,stdio:['pipe','pipe','ignore'],
    });
    let buffer='',bytes=0,initialized=false,finished=false;
    const timer=setTimeout(()=>finish(new Error('Codex CLI 额度查询超时')),options.timeoutMs || 12000);
    function finish(error,result) {
      if(finished)return;
      finished=true;clearTimeout(timer);
      child.stdin.end();
      child.kill();
      if(error)reject(error);else resolve(result);
    }
    const send=value=>child.stdin.write(JSON.stringify(value)+'\n');
    child.on('error',()=>finish(new Error('无法启动 Codex CLI')));
    child.on('close',()=>finish(new Error('Codex CLI 在返回额度前已退出')));
    child.stdin.on('error',()=>finish(new Error('Codex CLI 连接已关闭')));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      bytes+=Buffer.byteLength(chunk);
      if(bytes>1024*1024)return finish(new Error('Codex CLI 返回的数据过大'));
      buffer+=chunk;
      let start;
      while(!finished && (start=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,start);buffer=buffer.slice(start+1);
        let msg;
        try{msg=JSON.parse(line);}catch{continue;}
        if(msg.id!==1 && msg.id!==2)continue;
        if(msg.error)return finish(new Error('Codex CLI 未返回额度，请检查 Codex 的登录状态和版本。'));
        if(msg.id===1 && !initialized){
          initialized=true;
          send({method:'initialized'});
          send({id:2,method:'account/rateLimits/read',params:{}});
        }else if(msg.id===2 && initialized){
          const snapshot=msg.result?.rateLimitsByLimitId?.codex ?? msg.result?.rateLimits;
          const windows=[snapshot?.primary,snapshot?.secondary].filter(w=>w && Number.isFinite(w.usedPercent) && w.usedPercent>=0 && w.usedPercent<=100)
            .map(w=>({remaining:100-w.usedPercent,minutes:Number.isSafeInteger(w.windowDurationMins)?w.windowDurationMins:null,
              resetsAt:Number.isSafeInteger(w.resetsAt)?w.resetsAt:null}));
          if(!windows.length)return finish(new Error('此 Codex CLI 账号没有返回额度窗口。'));
          finish(null,{windows,updatedAt:Date.now()});
        }
      }
    });
    child.once('spawn',()=>send({id:1,method:'initialize',params:{clientInfo:{name:'taotao_crab',title:'小螃蟹',version:'1.1.0'},capabilities:{}}}));
  });
}
module.exports={readCodexUsage};
