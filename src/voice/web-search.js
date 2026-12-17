'use strict';
// Official references: https://docs.bigmodel.cn/cn/guide/tools/web-search
// https://docs.tavily.com/documentation/api-reference/endpoint/search
// https://open.bochaai.com/
// Search output is untrusted external data. It never grants permission to act.
const LIMIT=256*1024,MAX_QUERY=200,MAX_CALLS=3;
const invalid=()=>new Error('搜索暂不可用');
function searchKeywords(value,secrets=[]){
  if(typeof value!=='string'||!value.trim()||[...value].length>MAX_QUERY||/[\r\n\x00-\x1f]/u.test(value)||
    /(?:^|\s)(?:~\/|\/[^\s]+|[A-Za-z]:\\)|(?:密码|密钥|令牌|住址|家庭地址|工作区|已脱敏|api[_ -]?key|authorization|bearer\s)|\b\d{11,}\b|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b[\w.-]+\.(?:txt|md|json|pdf|docx|xlsx|env)\b/iu.test(value)||
    secrets.some(secret=>typeof secret==='string'&&secret.length>0&&value.includes(secret)))throw invalid();
  return value.trim().replace(/\s+/gu,' ');
}
function clean(value,max){return typeof value==='string'?value.replace(/[\x00-\x1f\x7f]/gu,' ').slice(0,max):'';}
function safeUrl(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u.href:'';}catch{return '';}}
function createSearchRound({vendor,key,fetchImpl=fetch,timeoutMs=10000,signal}={}){
  if(!['zhipu','zhipu-coding','tavily','bocha'].includes(vendor)||typeof key!=='string'||!key||typeof fetchImpl!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw invalid();
  let calls=0;
  return async function search(input){
    const query=searchKeywords(input,[key]);if(signal?.aborted||calls>=MAX_CALLS)throw invalid();calls++;
    const abort=new AbortController(),onAbort=()=>abort.abort();
    signal?.addEventListener('abort',onAbort,{once:true});if(signal?.aborted)abort.abort();
    const timer=setTimeout(onAbort,timeoutMs);
    const wait=value=>new Promise((resolve,reject)=>{
      const cancel=()=>reject(invalid());abort.signal.addEventListener('abort',cancel,{once:true});
      Promise.resolve(value).then(resolve,reject).finally(()=>abort.signal.removeEventListener('abort',cancel));
      if(abort.signal.aborted)cancel();
    });
    let reader;
    try{
      const read=async (response,expectedId)=>{
        if(!response?.ok||Number(response.headers.get('content-length'))>LIMIT||!response.body)throw invalid();
        if((response.headers.get('content-type')||'').toLowerCase().includes('text/event-stream')){
          if(!Number.isSafeInteger(expectedId))throw invalid();
          reader=response.body.getReader();const stream=reader,decoder=new TextDecoder('utf-8',{fatal:true});let buffer='',bytes=0;
          try{
            for(;;){
              const part=await wait(stream.read());if(part.done)throw invalid();bytes+=part.value.byteLength;if(bytes>LIMIT)throw invalid();buffer+=decoder.decode(part.value,{stream:true});
              for(;;){const match=/\r?\n\r?\n/u.exec(buffer);if(!match)break;const frame=buffer.slice(0,match.index);buffer=buffer.slice(match.index+match[0].length);
                const data=frame.split(/\r?\n/u).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).replace(/^ /u,'')).join('\n');if(!data)continue;
                const value=JSON.parse(data);if(!value||value.jsonrpc!=='2.0')throw invalid();
                // Server notifications do not authorize actions. Server requests are rejected.
                if(typeof value.method==='string'){if(Object.hasOwn(value,'id'))throw invalid();continue;}
                if(value.id!==expectedId)throw invalid();return value;
              }
            }
          }finally{if(reader===stream)reader=null;try{Promise.resolve(stream.cancel()).catch(()=>{});}catch{}}
        }
        reader=response.body.getReader();const chunks=[];let bytes=0;
        while(true){const part=await wait(reader.read());if(part.done)break;bytes+=part.value.byteLength;if(bytes>LIMIT)throw invalid();chunks.push(part.value);}
        const text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks.map(chunk=>Buffer.from(chunk))));
        return JSON.parse(text);
      };
      if(vendor==='zhipu-coding'){
        let session='',version='2025-03-26',rpcId=0;
        const rpc=async(method,params,notify=false)=>{
          const id=++rpcId,headers={'content-type':'application/json',accept:'application/json, text/event-stream',authorization:'Bearer '+key};
          if(session)headers['mcp-session-id']=session;
          if(method!=='initialize')headers['mcp-protocol-version']=version;
          const response=await wait(fetchImpl('https://open.bigmodel.cn/api/mcp/web_search_prime/mcp',{
            method:'POST',headers,redirect:'error',signal:abort.signal,
            body:JSON.stringify({jsonrpc:'2.0',...(notify?{}:{id}),method,params})}));
          const next=response.headers.get('mcp-session-id');
          if(next){if(!/^[\x21-\x7e]{1,256}$/.test(next)||session&&session!==next)throw invalid();session=next;}
          if(notify){if(!response.ok)throw invalid();try{Promise.resolve(response.body?.cancel()).catch(()=>{});}catch{}return null;}
          const msg=await read(response,id);if(msg?.jsonrpc!=='2.0'||msg.id!==id||!msg.result||msg.error)throw invalid();return msg.result;
        };
        const hello=await rpc('initialize',{protocolVersion:version,capabilities:{},clientInfo:{name:'taotao-voice-search',version:'1.0'}});
        if(!['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(hello.protocolVersion))throw invalid();version=hello.protocolVersion;
        await rpc('notifications/initialized',{},true);
        const listed=await rpc('tools/list',{}),tool=listed.tools?.find(item=>item?.name==='web_search_prime');
        const schema=tool?.inputSchema;
        if(schema?.type!=='object'||schema.properties?.search_query?.type!=='string'||!Array.isArray(schema.required)||
          !schema.required.includes('search_query')||schema.required.some(field=>field!=='search_query'))throw invalid();
        const called=await rpc('tools/call',{name:'web_search_prime',arguments:{search_query:query}});
        if(called.isError)throw invalid();
        let result=called.structuredContent;
        if(!result){const texts=called.content?.filter(item=>item?.type==='text'&&typeof item.text==='string');if(texts?.length!==1)throw invalid();result=JSON.parse(texts[0].text);if(typeof result==='string')result=JSON.parse(result);}
        const items=Array.isArray(result)?result:result.search_result;if(!Array.isArray(items))throw invalid();
        return items.flatMap(item=>{
          if(!item||typeof item!=='object')return [];const url=safeUrl(item.link||item.url);if(!url||url.includes(key))return [];
          const strip=value=>clean(value,1200).split(key).join('[已隐藏]');
          return [{title:strip(item.title).slice(0,200),snippet:strip(item.content||item.snippet),url,date:strip(item.publish_date||item.date).slice(0,60)}];
        }).slice(0,5);
      }
      const zhipu=vendor==='zhipu',bocha=vendor==='bocha';
      const response=await wait(fetchImpl(zhipu?'https://open.bigmodel.cn/api/paas/v4/web_search':bocha?'https://api.bochaai.com/v1/web-search':'https://api.tavily.com/search',{
        method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key},redirect:'error',signal:abort.signal,
        body:JSON.stringify(zhipu?{search_query:query,search_engine:'search_std',count:5}:bocha?{query,summary:true,count:5}:{query,max_results:5,include_raw_content:false})
      }));
      const result=await read(response);
      const items=zhipu?result.search_result:bocha?(result.data||result).webPages?.value:result.results;if(!Array.isArray(items))throw invalid();
      return items.slice(0,5).flatMap(item=>{
        if(!item||typeof item!=='object')return [];const url=safeUrl(zhipu?item.link:item.url);if(!url||url.includes(key))return [];
        const strip=value=>clean(value,1200).split(key).join('[已隐藏]');
        return [{title:strip(bocha?item.name:item.title).slice(0,200),snippet:strip(bocha?item.summary||item.snippet:item.content),url,date:strip(bocha?item.datePublished:item.publish_date||item.published_date).slice(0,60)}];
      });
    }catch{throw invalid();}finally{clearTimeout(timer);signal?.removeEventListener('abort',onAbort);if(reader)try{Promise.resolve(reader.cancel()).catch(()=>{});}catch{}}
  };
}
module.exports={createSearchRound,searchKeywords};
