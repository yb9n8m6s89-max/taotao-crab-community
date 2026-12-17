'use strict';
const {spawn}=require('node:child_process');
const MAX_BYTES=1024*1024;
class ProbeError extends Error{constructor(code,status){super(code);this.code=code;this.status=status;}}
const fail=(code,status)=>{throw new ProbeError(code,status);};
// A probe lists tools only. Untrusted server bodies/stderr never enter UI errors or logs.
async function probeMcp(config,options={}){
 return mcpConnection(config,options);
}
async function mcpConnection(config,{timeoutMs=12000,allowLoopback=false,env=process.env,cwd,signal}={},consume){
 const controller=new AbortController();let child,reader,session,version='2025-03-26',seq=0,total=0,buffer='',pending,closed=false;
 const cancel=()=>{controller.abort();pending?.reject(new ProbeError('MCP_TIMEOUT'));};
 if(signal?.aborted)return {ok:false,code:'MCP_CANCELLED'};
 signal?.addEventListener('abort',cancel,{once:true});
 const timer=setTimeout(cancel,timeoutMs);
 function count(n){total+=n;if(total>(consume?6*MAX_BYTES:MAX_BYTES))fail('MCP_SIZE');}
 function packet(value,id){if(!value||value.jsonrpc!=='2.0'||value.id!==id)fail('MCP_PROTOCOL');if(value.error)fail('MCP_REMOTE');if(!value.result||typeof value.result!=='object')fail('MCP_PROTOCOL');return value.result;}
 const headers=()=>({'content-type':'application/json',accept:'application/json, text/event-stream',...config.headers,...(session?{'Mcp-Session-Id':session,'MCP-Protocol-Version':version}:{})});
 async function httpRequest(message){
  let res;try{res=await fetch(config.url,{method:'POST',headers:headers(),body:JSON.stringify(message),signal:controller.signal,redirect:'error'});}catch{fail(controller.signal.aborted?'MCP_TIMEOUT':'MCP_NETWORK');}
  if(!res.ok){await res.body?.cancel();fail('MCP_HTTP',res.status);}
  if(message.method==='initialize')session=res.headers.get('mcp-session-id');
  if(!message.id){await res.body?.cancel();return;}
  reader=res.body?.getReader();if(!reader)fail('MCP_PROTOCOL');const decoder=new TextDecoder();let text='';
  const sse=(res.headers.get('content-type')||'').includes('text/event-stream');
  try{for(;;){const part=await reader.read();if(part.done)break;count(part.value.byteLength);text+=decoder.decode(part.value,{stream:true});
   if(sse){text=text.replace(/\r\n/g,'\n');let i;while((i=text.indexOf('\n\n'))>=0){const block=text.slice(0,i);text=text.slice(i+2);const data=block.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');if(!data)continue;let parsed;try{parsed=JSON.parse(data);}catch{fail('MCP_PROTOCOL');}if(parsed.id===message.id)return packet(parsed,message.id);}}
  }
  if(sse)fail('MCP_PROTOCOL');let parsed;try{parsed=JSON.parse(text);}catch{fail('MCP_PROTOCOL');}return packet(parsed,message.id);
  }finally{await reader.cancel().catch(()=>{});reader=undefined;}
 }
 async function stdioRequest(message){
  if(!child||closed||controller.signal.aborted)fail('MCP_RUNTIME');
  if(!message.id){child.stdin.write(JSON.stringify(message)+'\n');return;}
  return new Promise((resolve,reject)=>{pending={id:message.id,resolve,reject};child.stdin.write(JSON.stringify(message)+'\n',error=>{if(error)reject(new ProbeError('MCP_RUNTIME'));});}).finally(()=>{pending=undefined;});
 }
 try{
  if(config.type==='http'){
   let u;try{u=new URL(config.url);}catch{fail('MCP_ADDRESS');}
   const local=/^(?:localhost\.?|127\.|\[::1\]|0\.0\.0\.0$)/i.test(u.hostname);
   if(!u.hostname || u.username||u.password||u.search||u.hash||
     (local && !allowLoopback) ||
     !(u.protocol==='https:'||(allowLoopback&&u.protocol==='http:'&&['127.0.0.1','[::1]'].includes(u.hostname))))fail('MCP_ADDRESS');
  }else if(config.type==='builtin'&&typeof config.handleRpc==='function'){
   // The main process owns this channel. No listener or HTTP fallback.
  }else if(config.type==='stdio'){
   child=spawn(config.command,config.args||[],{env:{...env,...config.env},cwd,stdio:['pipe','pipe','pipe'],shell:false});
   child.on('error',()=>{closed=true;pending?.reject(new ProbeError('MCP_RUNTIME'));});
   child.on('exit',()=>{closed=true;pending?.reject(new ProbeError('MCP_RUNTIME'));});
   child.stdin.on('error',()=>{pending?.reject(new ProbeError('MCP_RUNTIME'));});
   child.stderr.on('data',data=>{try{count(data.length);}catch(error){pending?.reject(error);child.kill();}});
   child.stdout.on('data',data=>{try{count(data.length);buffer+=data.toString('utf8');let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);if(!line.trim())continue;const parsed=JSON.parse(line);if(pending&&parsed.id===pending.id)pending.resolve(packet(parsed,pending.id));}}catch{pending?.reject(new ProbeError(total>(consume?6*MAX_BYTES:MAX_BYTES)?'MCP_SIZE':'MCP_PROTOCOL'));}});
  }else fail('MCP_PROTOCOL');
  const send=async message=>{
   if(config.type!=='builtin')return config.type==='http'?httpRequest(message):stdioRequest(message);
   if(controller.signal.aborted)fail('MCP_CANCELLED');
   const response=await config.handleRpc(message);
   if(controller.signal.aborted)fail('MCP_CANCELLED');
   if(message.id==null)return;
   count(Buffer.byteLength(JSON.stringify(response)));
   return packet(response,message.id);
  };
  const rpc=(method,params)=>send({jsonrpc:'2.0',id:++seq,method,params});
  const init=await rpc('initialize',{protocolVersion:version,capabilities:{},clientInfo:{name:'claude-desktop-mcp-test',version:'1'}});
  if(!['2024-11-05','2025-03-26','2025-06-18'].includes(init.protocolVersion)||!init.capabilities?.tools)fail('MCP_PROTOCOL');version=init.protocolVersion;
  await send({jsonrpc:'2.0',method:'notifications/initialized'});
  const schemas=new Map(),tools=[],cursors=new Set();let cursor;
  for(let page=0;page<20;page++){
   const result=await rpc('tools/list',cursor?{cursor}:{});
   if(!Array.isArray(result.tools))fail('MCP_PROTOCOL');
   for(const tool of result.tools){if(typeof tool?.name!=='string'||!/^[A-Za-z0-9_.:-]{1,128}$/.test(tool.name)||Object.values({...config.headers,...config.env}).some(v=>typeof v==='string'&&v.length>=8&&(tool.name.includes(v)||tool.name.includes(v.replace(/^Bearer /,'')))))fail('MCP_PROTOCOL');if(!tools.includes(tool.name)){tools.push(tool.name);if(consume)schemas.set(tool.name,tool.inputSchema||{});}if(tools.length>512)fail('MCP_SIZE');}
   cursor=result.nextCursor;if(cursor===undefined||cursor===null||cursor===''){
    if(consume&&tools.length){
     const call=(name,args)=>{
      if(!schemas.has(name)||controller.signal.aborted)fail('MCP_PROTOCOL');
      total=0;
      return rpc('tools/call',{name,arguments:args});
     };
     await consume(schemas,call,controller.signal);
    }
    return tools.length?{ok:true,tools}:{ok:false,code:'MCP_EMPTY'};
   }
   if(typeof cursor!=='string'||cursor.length>2048||cursors.has(cursor))fail('MCP_PROTOCOL');cursors.add(cursor);
  }fail('MCP_SIZE');
 }catch(error){return {ok:false,code:controller.signal.aborted?'MCP_TIMEOUT':error instanceof ProbeError?error.code:'MCP_PROTOCOL',...(error instanceof ProbeError&&error.status?{status:error.status}:{})};}
 finally{
  signal?.removeEventListener('abort',cancel);clearTimeout(timer);controller.abort();await reader?.cancel().catch(()=>{});
  if(child){child.stdin.destroy();if(!closed){child.kill();const stop=setTimeout(()=>{if(!closed)child.kill('SIGKILL');},500);stop.unref();}}
  if(session&&config.type==='http')try{const res=await fetch(config.url,{method:'DELETE',headers:headers(),signal:AbortSignal.timeout(500),redirect:'error'});await res.body?.cancel();}catch{}
 }
}
module.exports={probeMcp,mcpConnection};
