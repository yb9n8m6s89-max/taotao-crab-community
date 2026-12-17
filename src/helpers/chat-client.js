'use strict';
const {resolveProvider}=require('./providers');
const {ModelProtocolError,nativeProtocol,buildRequest,normalizeResponse,adaptStream,PROTOCOLS}=require('./model-protocol');
const {providerUsable,httpAllowed}=require('../renderer/provider-usable');
const {createThinkFilter,stripThink}=require('./think-filter');

const MAX_MESSAGES=40,MAX_MESSAGE_BYTES=128*1024,MAX_INPUT_BYTES=512*1024,MAX_EVENT_BYTES=128*1024;
class ChatError extends Error {}
const invalid=()=>new ChatError('模型返回格式无效');

function inputMessages(prompt,messages,system){
  const history=messages===undefined?[{role:'user',content:prompt}]:messages;
  if(!Array.isArray(history)||!history.length)throw new ChatError('聊天模型配置或消息无效');
  if(history.length>MAX_MESSAGES)throw new ChatError('聊天消息条数过多');
  let size=0;
  const count=text=>{const bytes=Buffer.byteLength(text,'utf8');size+=bytes;if(bytes>MAX_MESSAGE_BYTES||size>MAX_INPUT_BYTES)throw new ChatError('聊天消息内容过大');};
  if(system!==undefined){if(typeof system!=='string')throw new ChatError('聊天模型配置或消息无效');count(system);}
  return history.map(message=>{
    if(!message||!['user','assistant'].includes(message.role)||typeof message.content!=='string')throw new ChatError('聊天模型配置或消息无效');
    count(message.content);return {role:message.role,content:message.content};
  });
}

function mergeUsage(current,value,anthropic){
  if(!value||typeof value!=='object')return current;
  const usage={...current};
  for(const [key,source] of [['input',anthropic?'input_tokens':'prompt_tokens'],['output',anthropic?'output_tokens':'completion_tokens']]){
    if(Number.isSafeInteger(value[source])&&value[source]>=0)usage[key]=value[source];
  }
  return Object.keys(usage).length?usage:undefined;
}

// Parse bytes, not transport chunks: a UTF-8 character and a CRLF delimiter may
// each straddle reads. Count every event byte, including comments and framing.
function sseParser(onEvent,isFinished,check){
  const line=Buffer.alloc(MAX_EVENT_BYTES),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  let length=0,eventBytes=0,pendingCR=false,firstLine=true,data=[],name='';
  const finishLine=async()=>{
    check();
    let text;try{text=decoder.decode(line.subarray(0,length));}catch{throw invalid();}
    length=0;
    if(firstLine){firstLine=false;if(text.charCodeAt(0)===0xfeff)text=text.slice(1);}
    if(!text){
      const eventData=data,eventName=name;data=[];name='';eventBytes=0;
      if(eventData.length)await onEvent(eventName,eventData.join('\n'));
    }else if(text[0]!==':'){
      const colon=text.indexOf(':');const field=colon<0?text:text.slice(0,colon);
      let value=colon<0?'':text.slice(colon+1);if(value[0]===' ')value=value.slice(1);
      if(field==='data')data.push(value);else if(field==='event')name=value;
    }
  };
  return {
    async feed(bytes){
      for(const byte of bytes){
        if(isFinished())return;
        if(pendingCR){
          pendingCR=false;
          if(byte===10){if(++eventBytes>MAX_EVENT_BYTES)throw new ChatError('模型返回内容过大');await finishLine();continue;}
          await finishLine();if(isFinished())return;
        }
        if(++eventBytes>MAX_EVENT_BYTES)throw new ChatError('模型返回内容过大');
        if(byte===13)pendingCR=true;
        else if(byte===10)await finishLine();
        else line[length++]=byte;
      }
    },
    async end(){if(pendingCR){pendingCR=false;await finishLine();}}
  };
}

// Shared by ask_model and automatic conversation titles. Credentials stay in the
// calling process; upstream diagnostics are deliberately not returned to the UI.
async function chatCompletion({provider,model,effort,prompt,messages,system,images,maxTokens,onText,includeStreamUsage=false,lowLatency=false,timeoutMs=300000,
  maxResponseBytes=4*1024*1024,signal,fetchImpl=fetch}) {
  // 20.3：本机/局域网地址可以不填密钥（providerUsable 统一判断）；
  // 公网 http 一律拒绝（密钥会明文传输）。
  if(!provider || !providerUsable(provider) || typeof model!=='string' || !model || (onText!==undefined&&typeof onText!=='function') ||
    typeof includeStreamUsage!=='boolean' || typeof lowLatency!=='boolean' || !Number.isSafeInteger(maxResponseBytes)||maxResponseBytes<=0 ||
    !Number.isInteger(timeoutMs)||timeoutMs<=0||timeoutMs>2147483647)
    throw new ChatError('聊天模型配置或消息无效');
  if(!httpAllowed(provider.baseUrl))throw new ChatError('公网地址必须用 https，否则密钥会明文传输');
  if(!PROTOCOLS.includes(provider.protocol||'openai'))throw new ChatError('模型协议不支持');
  const history=inputMessages(prompt,messages,system),streaming=typeof onText==='function';
  let base;
  try {
    base=new URL(provider.baseUrl);
    if(!['https:','http:'].includes(base.protocol)||base.username||base.password||base.search||base.hash)throw new Error();
  } catch { throw new ChatError('聊天模型地址无效'); }
  const anthropic=provider.protocol==='anthropic';
  if (images?.length) {
    if (!Array.isArray(images) || images.length > 4 || history.at(-1).role !== 'user') throw new ChatError('图片输入无效');
    let total = 0;
    const parts = images.map(({mediaType,bytes})=>{
      if (!['image/jpeg','image/png','image/gif','image/webp'].includes(mediaType) || !Buffer.isBuffer(bytes) ||
          !bytes.length || bytes.length > 4*1024*1024 || (total += bytes.length) > 8*1024*1024) throw new ChatError('图片输入过大或格式无效');
      const data = bytes.toString('base64');
      return anthropic ? {type:'image',source:{type:'base64',media_type:mediaType,data}} :
        {type:'image_url',image_url:{url:'data:'+mediaType+';base64,'+data}};
    });
    const last = history.at(-1);
    last.content = [{type:'text',text:last.content},...parts];
  }
  const root=base.href.replace(/\/+$/,'');
  const headers={'content-type':'application/json'};
  // 20.3：没有密钥（本地模型）就不发 Authorization/x-api-key 头。
  const hasKey=typeof provider.apiKey==='string'&&provider.apiKey.length>0;
  let url,body;
  if(anthropic){
    const meta=resolveProvider(provider);
    // Existing custom providers historically use x-api-key; explicit presets and
    // settings share the native CLI's documented authentication selection.
    const auth=provider.anthropicAuth || (meta.presetId?meta.anthropicAuth:'api-key');
    if(hasKey){
      if(auth==='api-key')headers['x-api-key']=provider.apiKey;
      else headers.Authorization='Bearer '+provider.apiKey;
    }
    headers['anthropic-version']='2023-06-01';
    url=root.replace(/\/v1$/,'')+'/v1/messages';
    body={model,max_tokens:maxTokens||8192,...(system?{system}:{}),messages:history,...(streaming?{stream:true}:{})};
    // GLM-5.3 still thinks at low effort; never send disabled or retry on failure.
    // https://docs.bigmodel.cn/cn/coding-plan/latest-model (Anthropic output_config.effort).
    // Local forwarders must explicitly retain the preset; names/ids are not vendor evidence.
    const localZhipu=provider.presetId==='zhipu-cn'&&['localhost','127.0.0.1','[::1]'].includes(base.hostname);
    if(lowLatency&&/^glm-5\.3(?:-flash)?(?:\[1m\])?$/.test(model)&&(meta.presetId==='zhipu-cn'||localZhipu)){
      body.output_config={effort:'low'};
    }
  }else{
    if(hasKey)headers.Authorization='Bearer '+provider.apiKey;
    url=root+'/chat/completions';
    body={model,messages:[...(system?[{role:'system',content:system}]:[]),...history],...(maxTokens?{max_tokens:maxTokens}:{}),stream:streaming,
      ...(streaming&&includeStreamUsage?{stream_options:{include_usage:true}}:{})};
  }
  if(nativeProtocol(provider)){try{const request=buildRequest(provider,body);url=request.url;body=request.body;Object.keys(headers).forEach(k=>delete headers[k]);Object.assign(headers,request.headers);}catch{throw new ChatError('模型协议配置无效，请检查模型 ID、Azure 部署名和 api-version');}}
  if(effort)require('../renderer/model-effort').apply(provider,model,effort,body);
  if(signal?.aborted)throw new ChatError('已取消模型请求');
  const controller=new AbortController();
  const deadline=performance.now()+timeoutMs;
  let timedOut=false,reader,responseBody;
  const cancel=target=>{try{Promise.resolve(target?.cancel()).catch(()=>{});}catch{}};
  const onAbort=()=>{controller.abort();cancel(reader||responseBody);};
  signal?.addEventListener('abort',onAbort,{once:true});
  const timer=setTimeout(()=>{timedOut=true;onAbort();},timeoutMs);
  const check=()=>{
    if(signal?.aborted)throw new ChatError('已取消模型请求');
    if(timedOut||performance.now()>=deadline){timedOut=true;throw new ChatError('模型请求超时');}
  };
  // The same deadline covers headers, body/idle time and async consumers, even
  // when an injected transport does not itself implement AbortSignal.
  const wait=value=>new Promise((resolve,reject)=>{
    const abort=()=>{try{check();}catch(e){reject(e);}};
    controller.signal.addEventListener('abort',abort,{once:true});
    Promise.resolve(value).then(resolve,reject).finally(()=>controller.signal.removeEventListener('abort',abort));
    if(controller.signal.aborted)abort();
  });
  try{
    const response=Promise.resolve(fetchImpl(url,{method:'POST',headers,body:JSON.stringify(body),signal:controller.signal,redirect:'error'})).then(res=>{
      responseBody=res?.body;if(controller.signal.aborted)cancel(responseBody);return res;
    });
    let res=await wait(response);check();
    if(!res.ok){cancel(res.body);throw new ChatError(Number.isInteger(res.status)&&res.status>=100&&res.status<=599?'模型请求失败（HTTP '+res.status+'）':'模型请求失败');}
    if(Number(res.headers.get('content-length'))>maxResponseBytes){cancel(res.body);throw new ChatError('模型返回内容过大');}
    if(streaming)res=adaptStream(provider,res,{maxBytes:maxResponseBytes,maxEventBytes:MAX_EVENT_BYTES});
    reader=res.body?.getReader();
    if(!reader)throw new ChatError('模型返回内容为空');
    let text='',usage,textBytes=0,finished=false;
    const append=async delta=>{
      check();if(!delta)return;
      textBytes+=Buffer.byteLength(delta,'utf8');if(textBytes>maxResponseBytes)throw new ChatError('模型返回内容过大');
      text+=delta;
      try{await wait(onText(delta,text));}catch(e){check();throw new ChatError('模型文本回调失败');}
      check();
    };
    // 20.3：OpenAI 协议的本地思考模型正文里可能带 <think>…</think>（语音聊天、
    // 直接问模型都不能把思考念出来）；Anthropic 协议由上游 thinking 块表达，不处理。
    const thinkFilter=anthropic?null:createThinkFilter();
    let thinkText='';
    const parser=streaming?sseParser(async(name,eventData)=>{
      check();
      if(name==='error')throw new ChatError('模型流式请求失败');
      if(!anthropic&&eventData==='[DONE]'){finished=true;return;}
      let data;try{data=JSON.parse(eventData);}catch{throw invalid();}
      if(!data||typeof data!=='object'||Array.isArray(data))throw invalid();
      if(data.error||data.type==='error')throw new ChatError('模型流式请求失败');
      if(anthropic){
        if(data.type==='content_block_delta'&&data.delta?.type==='text_delta'){
          if(typeof data.delta.text!=='string')throw invalid();await append(data.delta.text);
        }else if(data.type==='message_start')usage=mergeUsage(usage,data.message?.usage,true);
        else if(data.type==='message_delta')usage=mergeUsage(usage,data.usage,true);
        else if(data.type==='message_stop')finished=true;
      }else{
        usage=mergeUsage(usage,data.usage,false);
        if(data.choices!==undefined&&!Array.isArray(data.choices))throw invalid();
        const choice=data.choices?.find(choice=>choice?.index===0||choice?.index===undefined);
        const delta=choice?.delta?.content;
        // 20.3：本地思考模型把思考写进 <think>…</think>——流式里剥出来不给显示/朗读。
        if(delta!==undefined&&delta!==null){
          if(typeof delta!=='string')throw invalid();
          if(!anthropic){
            const parts=thinkFilter.feed(delta);
            if(parts.thinking)thinkText+=parts.thinking;
            if(parts.visible)await append(parts.visible);
          }else await append(delta);
        }
      }
    },()=>finished,check):null;
    const chunks=[];let size=0;
    while(!finished){
      const {done,value}=await wait(reader.read());check();
      if(done){if(parser)await parser.end();break;}
      size+=value.byteLength;if(size>maxResponseBytes)throw new ChatError('模型返回内容过大');
      if(parser)await parser.feed(value);else chunks.push(Buffer.from(value));
    }
    check();
    if(streaming){
      if(!finished)throw new ChatError('模型返回未完整结束');
      if(thinkFilter){
        const parts=thinkFilter.flush();
        if(parts.visible)await append(parts.visible);
      }
      cancel(reader);return {text,...(usage?{usage}:{})};
    }
    let data;
    try{data=JSON.parse(Buffer.concat(chunks,size).toString('utf8'));}catch{throw invalid();}
    if(!data||typeof data!=='object'||Array.isArray(data))throw invalid();
    if(nativeProtocol(provider)){try{data=normalizeResponse(provider,data);}catch{throw invalid();}}
    if(anthropic){
      text=Array.isArray(data.content)?data.content.filter(b=>b?.type==='text'&&typeof b.text==='string').map(b=>b.text).join('\n'):'';
      usage=mergeUsage(undefined,data.usage,true);
    }else{
      const message=data.choices?.[0]?.message;
      const raw=typeof message?.content==='string'?message.content:Array.isArray(message?.content)?message.content.map(b=>typeof b?.text==='string'?b.text:'').join(''):'';
      // 20.3：非流式同样剥出 <think> 思考段。
      text=stripThink(raw).visible;
      usage=mergeUsage(undefined,data.usage,false);
    }
    if(Buffer.byteLength(text,'utf8')>maxResponseBytes)throw new ChatError('模型返回内容过大');
    check();
    const limitReached = anthropic ? data.stop_reason === 'max_tokens' : data.choices?.[0]?.finish_reason === 'length';
    return {text,...(usage?{usage}:{}),...(limitReached?{limitReached:true}:{})};
  }catch(e){
    controller.abort();cancel(reader||responseBody);check();
    throw new Error(e instanceof ChatError||e instanceof ModelProtocolError?e.message:'暂时无法连接聊天模型');
  }finally{
    clearTimeout(timer);signal?.removeEventListener('abort',onAbort);
    try{reader?.releaseLock();}catch{}
  }
}
module.exports={chatCompletion};
