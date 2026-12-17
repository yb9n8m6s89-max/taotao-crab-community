'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{once}=require('node:events');
const {atomicWriteJson}=require('../src/atomic-file');
const MAX_RESPONSE=4*1024*1024;
class RelayError extends Error{constructor(status){super('测试代理请求失败');this.status=status;}}
const failure=status=>new RelayError(status);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function abortable(promise,signal){
  return new Promise((resolve,reject)=>{
    const abort=()=>{clean();reject(failure(504));},clean=()=>signal.removeEventListener('abort',abort);
    Promise.resolve(promise).then(value=>{clean();resolve(value);},error=>{clean();reject(error);});
    if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
  });
}
function readBody(req,signal,max){
  return new Promise((resolve,reject)=>{
    let chunks=[],size=0,settled=false;
    function finish(error){
      if(settled)return;settled=true;req.off('data',data);req.off('end',end);req.off('error',bad);req.off('aborted',bad);signal.removeEventListener('abort',abort);
      const value=error?null:Buffer.concat(chunks,size);for(const chunk of chunks)chunk.fill(0);chunks=[];
      if(error){req.pause();reject(error);}else resolve(value);
    }
    const data=chunk=>{size+=chunk.length;if(size>max){chunk.fill(0);finish(failure(413));}else chunks.push(chunk);};
    const end=()=>finish(),bad=()=>finish(failure(400)),abort=()=>finish(failure(504));
    req.on('data',data);req.once('end',end);req.once('error',bad);req.once('aborted',bad);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
  });
}
function createRelay({routePath,upstreamUrl,localToken,upstreamToken,models,ledgerPath,limit,fetchImpl=fetch,timeoutMs=90000,maxBodyBytes=600*1024}={}){
  let url;try{url=new URL(upstreamUrl);}catch{throw failure(500);}
  const token=value=>typeof value==='string'&&value.length>0&&value.length<=4096&&!/[\r\n\0]/.test(value);
  if(typeof routePath!=='string'||!/^\/[A-Za-z0-9/_-]*$/.test(routePath)||url.protocol!=='https:'||url.username||url.password||url.hash||!token(localToken)||!token(upstreamToken)||
    !(Array.isArray(models)||models instanceof Set)||![...models].length||[...models].some(v=>typeof v!=='string'||!v||v.length>200)||
    typeof ledgerPath!=='string'||!path.isAbsolute(ledgerPath)||(limit!==null&&(!Number.isInteger(limit)||limit<0||limit>100))||typeof fetchImpl!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<=0||!Number.isSafeInteger(maxBodyBytes)||maxBodyBytes<=0||maxBodyBytes>600*1024)throw failure(500);
  const approved=new Set(models),digest=value=>crypto.createHash('sha256').update(value).digest(),expected=digest(localToken);
  const validLedger=value=>object(value)&&Object.keys(value).length===2&&value.limit===limit&&Number.isSafeInteger(value.used)&&value.used>=0&&(limit===null||value.used<=limit);
  function ledger(initialize=false,reserve=false){
    let lock;
    try{
      fs.mkdirSync(path.dirname(ledgerPath),{recursive:true,mode:0o700});lock=fs.openSync(ledgerPath+'.lock','wx',0o600);
      let value;
      try{const stat=fs.lstatSync(ledgerPath);if(!stat.isFile()||stat.nlink!==1||stat.size>1024)throw failure(503);value=JSON.parse(fs.readFileSync(ledgerPath,'utf8'));}
      catch(error){if(error.code!=='ENOENT'||!initialize)throw error;value={limit,used:0};atomicWriteJson(ledgerPath,value,{backup:false,validate:validLedger});}
      if(!validLedger(value))throw failure(503);
      if(reserve){if(value.used===Number.MAX_SAFE_INTEGER||(limit!==null&&value.used>=limit))throw failure(429);atomicWriteJson(ledgerPath,{limit,used:value.used+1},{backup:false,validate:validLedger});}
    }catch(error){throw error instanceof RelayError?error:failure(503);}
    finally{if(lock!==undefined){fs.closeSync(lock);fs.unlinkSync(ledgerPath+'.lock');}}
  }
  ledger(true);
  const text=value=>typeof value==='string'&&!value.includes('\0');
  // 13A tools 白名单：内部 actionId 的点号在厂商侧映射为下划线。
  const vendorToolName=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value);
  const toolDescription=value=>typeof value==='string'&&value.length<=1024&&!value.includes('\0');
  const toolSchema=value=>object(value)&&Buffer.byteLength(JSON.stringify(value),'utf8')<=8192&&
    value.type==='object'&&object(value.properties)&&Object.keys(value.properties).length<=16&&
    Object.keys(value.properties).every(key=>typeof key==='string'&&key.length<=64&&object(value.properties[key])&&
      ['string','integer','number','boolean'].includes(value.properties[key].type)&&
      Object.keys(value.properties[key]).every(field=>['type','enum','maxLength','minimum','maximum'].includes(field)))&&
    (value.required===undefined||Array.isArray(value.required)&&value.required.length<=16&&value.required.every(item=>typeof item==='string'&&Object.prototype.hasOwnProperty.call(value.properties,item)))&&
    (value.additionalProperties===undefined||value.additionalProperties===false);
  const tools=value=>Array.isArray(value)&&value.length>=1&&value.length<=64&&value.every(entry=>object(entry)&&
    Object.keys(entry).length===3&&vendorToolName(entry.name)&&toolDescription(entry.description)&&toolSchema(entry.input_schema));
  const content=value=>text(value)||Array.isArray(value)&&value.length>0&&value.length<=128&&value.every(block=>object(block)&&(
    Object.keys(block).length===2&&block.type==='text'&&text(block.text)||
    Object.keys(block).length===3&&block.type==='tool_use'&&vendorToolName(block.name)&&typeof block.id==='string'&&block.id.length<=128&&object(block.input)&&Buffer.byteLength(JSON.stringify(block.input||{}),'utf8')<=8192||
    Object.keys(block).length===4&&block.type==='tool_result'&&typeof block.tool_use_id==='string'&&block.tool_use_id.length<=128&&
      (typeof block.content==='string'?text(block.content)&&block.content.length<=8192:Array.isArray(block.content)&&block.content.length<=8&&block.content.every(part=>object(part)&&Object.keys(part).length===2&&part.type==='text'&&text(part.text)&&part.text.length<=8192))));
  function validRequest(value){
    return object(value)&&Object.keys(value).every(key=>['model','max_tokens','messages','system','stream','output_config','tools'].includes(key))&&approved.has(value.model)&&Number.isInteger(value.max_tokens)&&value.max_tokens>=1&&value.max_tokens<=3000&&
      Array.isArray(value.messages)&&value.messages.length>0&&value.messages.length<=40&&value.messages.every(m=>object(m)&&Object.keys(m).length===2&&['user','assistant'].includes(m.role)&&content(m.content))&&
      (!Object.hasOwn(value,'system')||content(value.system))&&(!Object.hasOwn(value,'stream')||typeof value.stream==='boolean')&&
      (!Object.hasOwn(value,'output_config')||object(value.output_config)&&Object.keys(value.output_config).length===1&&value.output_config.effort==='low')&&
      (!Object.hasOwn(value,'tools')||tools(value.tools));
  }
  const discard=body=>{try{Promise.resolve(body?.cancel()).catch(()=>{});}catch{}};
  return http.createServer({requestTimeout:timeoutMs,headersTimeout:Math.min(timeoutMs,10000),maxHeaderSize:16384},async(req,res)=>{
    const controller=new AbortController(),signal=controller.signal;let expired=false,reader,response,cancelReader;
    const timer=setTimeout(()=>{expired=true;controller.abort();},timeoutMs),disconnect=()=>{if(!res.writableFinished)controller.abort();};
    req.once('aborted',disconnect);res.once('close',disconnect);
    try{
      if(req.url!==routePath)throw failure(404);if(req.method!=='POST')throw failure(405);if(Object.hasOwn(req.headers,'origin'))throw failure(403);
      const key=req.headers['x-api-key'],authorization=req.headers.authorization;
      const duplicates=name=>req.rawHeaders.filter((_,i)=>i%2===0&&req.rawHeaders[i].toLowerCase()===name).length>1;
      const supplied=key&&!authorization?key:!key&&typeof authorization==='string'&&authorization.startsWith('Bearer ')?authorization.slice(7):'';
      if(!token(supplied)||duplicates('x-api-key')||duplicates('authorization')||!crypto.timingSafeEqual(digest(supplied),expected))throw failure(401);
      if(typeof req.headers['content-type']!=='string'||req.headers['content-type'].split(';')[0].trim().toLowerCase()!=='application/json')throw failure(415);
      if(req.headers['content-encoding']&&req.headers['content-encoding']!=='identity')throw failure(415);
      if(req.headers['content-length']&&Number(req.headers['content-length'])>maxBodyBytes)throw failure(413);
      const raw=await readBody(req,signal,maxBodyBytes);let value;
      try{value=JSON.parse(raw.toString('utf8'));}catch{throw failure(400);}finally{raw.fill(0);}
      if(!validRequest(value))throw failure(400);if(signal.aborted)throw failure(504);
      ledger(false,true); // A reservation is permanent, including upstream failure or cancellation.
      const pending=Promise.resolve().then(()=>{if(signal.aborted)throw failure(504);return fetchImpl(upstreamUrl,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+upstreamToken,'anthropic-version':'2023-06-01'},body:JSON.stringify(value),signal});});
      pending.then(result=>{if(signal.aborted)discard(result?.body);},()=>{});
      response=await abortable(pending,signal);
      if(!response||!Number.isInteger(response.status)||response.status<200||response.status>=300)throw failure(502);
      const type=response.headers.get('content-type')||'application/octet-stream';if(type.length>200||/[\r\n]/.test(type))throw failure(502);
      res.statusCode=response.status;res.setHeader('Content-Type',type);
      if(response.body){
        reader=response.body.getReader();cancelReader=()=>{try{Promise.resolve(reader.cancel()).catch(()=>{});}catch{}};signal.addEventListener('abort',cancelReader,{once:true});let received=0;
        for(;;){const item=await abortable(reader.read(),signal);if(signal.aborted)throw failure(504);if(item.done)break;
          if(!(item.value instanceof Uint8Array)||(received+=item.value.byteLength)>MAX_RESPONSE)throw failure(502);
          if(!res.write(item.value))await once(res,'drain',{signal});
        }
      }
      const finished=once(res,'finish',{signal});res.end();await finished;
    }catch(error){
      controller.abort();if(!reader)discard(response?.body);
      if(!res.destroyed){if(res.headersSent)res.destroy();else{res.statusCode=expired?504:error instanceof RelayError?error.status:502;res.setHeader('Content-Type','application/json');res.setHeader('Connection','close');res.end(JSON.stringify({type:'error',error:{type:'proxy_error',message:'语音测试请求未完成，请检查测试代理或授权额度'}}));}}
    }finally{
      clearTimeout(timer);req.off('aborted',disconnect);res.off('close',disconnect);if(cancelReader)signal.removeEventListener('abort',cancelReader);try{reader?.releaseLock();}catch{}
    }
  });
}
module.exports={createRelay};
