'use strict';
const http=require('node:http');
const error=code=>Object.assign(new Error(code),{code});
async function requestBridge({env=process.env,pathname='/delegate',args,onEvent,progress=()=>{},signal,timeoutMs=21*60000,maxResponseBytes=512*1024}={}){
 let url;try{url=new URL(env.CD_CLAUDE_WINDOW_URL);}catch{throw error('CLAUDE_WINDOW_BRIDGE_INVALID');}
 const token=env.CD_CLAUDE_WINDOW_TOKEN;
 if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.pathname!=='/delegate'||url.search||url.hash||url.username||url.password||!/^[a-f0-9]{64}$/.test(token||''))throw error('CLAUDE_WINDOW_BRIDGE_INVALID');
 url.pathname=pathname;
 if(signal?.aborted)throw error('CLAUDE_WINDOW_CANCELLED');
 const body=JSON.stringify(args);if(Buffer.byteLength(body)>256*1024)throw error('CLAUDE_WINDOW_TASK');
 return new Promise((resolve,reject)=>{
  let settled=false,buf='',result,seen=false,req;const done=(e,value)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);e?reject(e):resolve(value);};
  const abort=()=>{req?.destroy();done(error('CLAUDE_WINDOW_CANCELLED'));},timer=setTimeout(()=>{req?.destroy();done(error('CLAUDE_WINDOW_TIMEOUT'));},timeoutMs);timer.unref?.();
  req=http.request(url,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json','content-length':Buffer.byteLength(body)}},res=>{
   if(res.statusCode!==200){res.resume();return done(error('CLAUDE_WINDOW_BRIDGE_DENIED'));}res.setEncoding('utf8');
   res.on('data',d=>{buf+=d;if(Buffer.byteLength(buf)>maxResponseBytes){req.destroy();return done(error('CLAUDE_WINDOW_RESPONSE_TOO_LARGE'));}let i;while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);let m;try{m=JSON.parse(line);}catch{req.destroy();return done(error('CLAUDE_WINDOW_RESPONSE_INVALID'));}if(m.type==='progress'&&typeof m.text==='string'){try{progress(m.text.slice(0,200));}catch{}}else if(m.type==='result'){seen=true;result=m.result;}else if(m.type==='error'){const err=error(/^CLAUDE_WINDOW_[A-Z_]+$/.test(m.code||'')?m.code:'CLAUDE_WINDOW_FAILED');if(typeof m.message==='string'&&m.message)err.message=m.message;done(err);}else if(onEvent){try{onEvent(m);}catch{}}}});
   res.on('error',()=>done(error('CLAUDE_WINDOW_BRIDGE_CLOSED')));res.on('end',()=>done(seen?null:error('CLAUDE_WINDOW_BRIDGE_CLOSED'),result));res.on('aborted',()=>done(error('CLAUDE_WINDOW_BRIDGE_CLOSED')));
  });
  req.on('error',()=>done(error(signal?.aborted?'CLAUDE_WINDOW_CANCELLED':'CLAUDE_WINDOW_BRIDGE_CLOSED')));signal?.addEventListener('abort',abort,{once:true});req.end(body);
 });
}
const requestClaudeWindow=opts=>requestBridge({...opts,pathname:'/delegate'});
const requestRunCli=opts=>requestBridge({...opts,pathname:'/run-cli',maxResponseBytes:4*1024*1024});
module.exports={requestClaudeWindow,requestRunCli};
