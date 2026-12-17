'use strict';
const http=require('node:http'),crypto=require('node:crypto');
function createClaudeWindowBridge({getParent,submit,runCli,proxyBrowser,proxyBuiltinBrowser,maxBytes=256*1024}={}){
 const tokens=new Map(),byParent=new Map(),controllers=new Set();let base=null,disposed=false;
 const server=http.createServer((req,res)=>{
  req.on('error',()=>{});res.on('error',()=>{});
  const deny=status=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end('{"error":"CLAUDE_WINDOW_BRIDGE_DENIED"}');req.resume();};
  const match=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization||''),scope=match&&tokens.get(match[1]);
  const isDelegate=req.url==='/delegate',isRunCli=req.url==='/run-cli'&&typeof runCli==='function';
  const isBrowserMcp=(req.url==='/mcp/browser'||req.url.startsWith('/mcp/browser?'))&&typeof proxyBrowser==='function';
  const isBuiltinBrowserMcp=(req.url==='/mcp/builtin-browser'||req.url.startsWith('/mcp/builtin-browser?'))&&typeof proxyBuiltinBrowser==='function';
  const methodOk=(isBrowserMcp||isBuiltinBrowserMcp)?['GET','POST','DELETE'].includes(req.method):req.method==='POST';
  if(disposed||!methodOk||(!isDelegate&&!isRunCli&&!isBrowserMcp&&!isBuiltinBrowserMcp)||Object.hasOwn(req.headers,'origin')||!scope||getParent(scope.key)!==scope.parent)return deny(403);
  if(isBrowserMcp){req.setTimeout?.(0);res.setTimeout?.(0);Promise.resolve(proxyBrowser(req,res)).catch(()=>{if(!res.headersSent&&!res.destroyed){res.writeHead(502,{'content-type':'application/json'});res.end('{"error":"BROWSER_MCP_PROXY_ERROR"}');}});return;}
  if(isBuiltinBrowserMcp){req.setTimeout?.(0);res.setTimeout?.(0);Promise.resolve(proxyBuiltinBrowser(req,res)).catch(()=>{if(!res.headersSent&&!res.destroyed){res.writeHead(502,{'content-type':'application/json'});res.end('{"error":"BUILTIN_BROWSER_MCP_ERROR"}');}});return;}
  const declared=req.headers['content-length'];if(declared!==undefined&&(!/^\d+$/.test(declared)||Number(declared)>maxBytes))return deny(413);
  req.setEncoding('utf8');
  let bytes=0,body='',invalid=false;
  req.on('data',data=>{bytes+=Buffer.byteLength(data);if(bytes>maxBytes){if(!invalid){invalid=true;deny(413);}}else if(!invalid)body+=data;});
  req.on('end',async()=>{
   if(invalid)return;let args;try{args=JSON.parse(body);if(!args||Array.isArray(args)||typeof args!=='object')throw Error();}catch{return deny(400);}
   req.setTimeout?.(0);res.setTimeout?.(0);
   const controller=new AbortController();controllers.add(controller);res.on('close',()=>{if(!res.writableEnded)controller.abort();});
   res.writeHead(200,{'content-type':'application/x-ndjson','cache-control':'no-store'});
   const maxQueue=isRunCli?4*1024*1024:256*1024;
   const write=value=>{if(res.destroyed)return;if(res.writableLength>maxQueue){controller.abort();res.destroy();return;}res.write(JSON.stringify(value)+'\n');};
   try{const result=isRunCli?await runCli(scope.key,args,ev=>write(typeof ev==='object'&&ev?ev:{type:'progress',text:String(ev)}),controller.signal):await submit(scope.key,args,text=>write({type:'progress',text}),controller.signal);write({type:'result',result});}
   catch(e){write({type:'error',code:typeof e.code==='string'&&/^CLAUDE_WINDOW_[A-Z_]+$/.test(e.code)?e.code:'CLAUDE_WINDOW_FAILED',...(isRunCli&&e?.message?{message:String(e.message).slice(0,500)}:{})});}
   finally{controllers.delete(controller);res.end();}
  });
 });
 server.maxConnections=64;server.headersTimeout=5000;server.requestTimeout=15000;server.on('clientError',(_e,socket)=>socket.destroy());
 const ready=new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{base='http://127.0.0.1:'+server.address().port+'/delegate';resolve();});});
 function authFor(key){const parent=getParent(key);if(!base||disposed||!parent||parent.delegated)return{};const old=byParent.get(key);if(old)tokens.delete(old);if(tokens.size>=256){const first=tokens.keys().next().value;const scope=tokens.get(first);tokens.delete(first);byParent.delete(scope.key);}const token=crypto.randomBytes(32).toString('hex');tokens.set(token,{key,parent});byParent.set(key,token);return{CD_CLAUDE_WINDOW_URL:base,CD_CLAUDE_WINDOW_TOKEN:token};}
 async function dispose(){disposed=true;for(const c of controllers)c.abort();tokens.clear();byParent.clear();await ready.catch(()=>{});server.closeAllConnections();await new Promise(resolve=>server.close(()=>resolve()));}
 return{ready,authFor,dispose};
}
module.exports={createClaudeWindowBridge};
