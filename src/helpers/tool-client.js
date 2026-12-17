'use strict';
// tools 客户端：非流式单动作选择。Anthropic（tools/input_schema/tool_use）与
// OpenAI-compatible（tools/function/tool_calls）按官方协议。凭据留在调用进程；
// 大小/时限/abort/redirect:error/reader 清理与 chat-client 同规。
// 不强制 tool_choice：模型可自然回答“无动作”（返回 null → 非动作 → 普通聊天）。
// 内部 actionId（含点号）↔ 厂商工具名（ASCII [A-Za-z0-9_-]）固定双向映射；
// 内部参数 schema 转成 JSON Schema 才发给厂商；绝不原样传内部 risk 字段。

const {resolveProvider}=require('./providers');
const {ModelProtocolError,nativeProtocol,buildRequest,normalizeResponse,PROTOCOLS}=require('./model-protocol');
const {providerUsable,httpAllowed}=require('../renderer/provider-usable');
const MAX_TOOLS=64,MAX_TOOL_NAME=64,MAX_TOOL_DESC=1024,MAX_SCHEMA_BYTES=8192;
const MAX_MESSAGE_BYTES=32*1024,MAX_INPUT_BYTES=128*1024;
const DEFAULT_TIMEOUT_MS=20000,MAX_RESPONSE_BYTES=256*1024;
class ToolError extends Error{}
const invalid=message=>new ToolError(message||'动作规划请求无效');
const VENDOR_NAME=/^[A-Za-z0-9_-]{1,64}$/;

function toolDescription(value){return typeof value==='string'&&value&&!/\x00/.test(value)&&Buffer.byteLength(value,'utf8')<=MAX_TOOL_DESC?value:null;}

// 内部参数规则 → JSON Schema：max→maxLength、min/max→minimum/maximum，未知规则不外发。
function toVendorParameters(params){
  if(!params||typeof params!=='object'||Array.isArray(params))throw invalid('动作目录无效');
  const properties={},required=[];
  for(const [key,rule] of Object.entries(params)){
    if(!/^[A-Za-z0-9_-]{1,64}$/.test(key))throw invalid('动作目录参数名无效');
    const property={};
    if(rule.type==='string'){property.type='string';if(rule.enum)property.enum=[...rule.enum];if(rule.max)property.maxLength=rule.max;}
    else if(rule.type==='integer'){property.type='integer';if(Number.isFinite(rule.min))property.minimum=rule.min;if(Number.isFinite(rule.max))property.maximum=rule.max;}
    else if(rule.type==='number'){property.type='number';if(Number.isFinite(rule.min))property.minimum=rule.min;if(Number.isFinite(rule.max))property.maximum=rule.max;}
    else if(rule.type==='boolean')property.type='boolean';
    else throw invalid('动作目录参数类型无效');
    properties[key]=property;
    if(!rule.optional)required.push(key);
  }
  return {type:'object',properties,required,additionalProperties:false};
}
// 厂商返回的 input 直接按内部 schema 校验（registry.check），这里只做形状闸门。
function inputShapeOk(value){
  return value!==null&&typeof value==='object'&&!Array.isArray(value)&&
    [null,Object.prototype].includes(Object.getPrototypeOf(value));
}

// 固定双向映射：conversation.new ↔ conversation_new。映射后重名在构建时拒绝。
function vendorName(actionId){
  const name=String(actionId||'').replace(/\./g,'_');
  if(!VENDOR_NAME.test(name)||name.length>MAX_TOOL_NAME)throw invalid('动作名无法映射');
  return name;
}
function internalName(name){return typeof name==='string'?name.replace(/_/g,'.'):null;}
function catalogForModel(entries){
  if(!Array.isArray(entries)||!entries.length||entries.length>MAX_TOOLS)throw invalid();
  const internals=new Set(),vendors=new Set();
  const catalog=entries.map(entry=>{
    if(!entry||typeof entry!=='object'||Array.isArray(entry))throw invalid();
    const keys=Object.keys(entry);
    if(keys.length!==3||!keys.every(k=>['name','description','parameters'].includes(k)))throw invalid('动作目录字段无效');
    // 实际目录含 camelCase（readLastReply/openFolder/showMain…）。
    if(typeof entry.name!=='string'||!/^[a-z][A-Za-z0-9]*(?:\.[a-z][A-Za-z0-9]*)+$/.test(entry.name))throw invalid('动作目录动作名无效');
    const description=toolDescription(entry.description);
    if(!description)throw invalid('动作目录描述无效');
    const parameters=toVendorParameters(entry.parameters);
    const vendor=vendorName(entry.name);
    if(vendors.has(vendor)||internals.has(entry.name))throw invalid('动作名映射冲突');
    internals.add(entry.name);vendors.add(vendor);
    return {internal:entry.name,vendor,description,parameters};
  });
  return catalog;
}
// Anthropic 请求体工具数组：官方字段 input_schema。
function anthropicTools(catalog){return catalog.map(tool=>({name:tool.vendor,description:tool.description,input_schema:tool.parameters}));}
// OpenAI 请求体工具数组。
function openaiTools(catalog){return catalog.map(tool=>({type:'function',function:{name:tool.vendor,description:tool.description,parameters:tool.parameters}}));}

function userMessage(text){
  if(typeof text!=='string'||!text.trim()||text.length>8000)throw invalid('动作规划输入无效');
  return text;
}

// 解析 Anthropic 非流式响应：真实协议常见「1 个 tool_use + text/thinking 说明」，
// 安全采纳唯一白名单 tool_use，不因附带解释整体失败；多 tool/未知 tool 仍拒绝。
function parseAnthropic(data,catalog){
  if(!data||typeof data!=='object'||Array.isArray(data)||data.type==='error')throw new ToolError('动作规划返回无效');
  const content=Array.isArray(data.content)?data.content:null;
  if(!content)throw new ToolError('动作规划返回无效');
  const uses=content.filter(block=>block&&block.type==='tool_use');
  if(uses.length===0){
    // 模型自然回答：仅允许文本/思考块，出现其他类型一律无效。
    return content.every(block=>block&&(block.type==='text'||block.type==='thinking'))?null:null;
  }
  if(uses.length!==1)throw new ToolError('动作规划返回无效');
  // tool_use 之外只允许 text/thinking 伴随块。
  if(!content.every(block=>block&&(block.type==='tool_use'||block.type==='text'||block.type==='thinking')))
    throw new ToolError('动作规划返回无效');
  const use=uses[0];
  const tool=catalog.find(entry=>entry.vendor===use.name);
  if(!tool)throw new ToolError('动作规划返回未知动作');
  if(!inputShapeOk(use.input))throw new ToolError('动作规划参数无效');
  return {name:tool.internal,input:use.input};
}
// 解析 OpenAI-compatible 非流式响应：message.tool_calls 至多一个 function 调用。
function parseOpenAI(data,catalog){
  if(!data||typeof data!=='object'||Array.isArray(data)||data.error)throw new ToolError('动作规划返回无效');
  const message=data.choices?.[0]?.message;
  if(!message||typeof message!=='object')throw new ToolError('动作规划返回无效');
  const calls=Array.isArray(message.tool_calls)?message.tool_calls:[];
  if(!calls.length)return null;
  if(calls.length!==1)throw new ToolError('动作规划返回无效');
  const call=calls[0];
  if(!call||call.type!=='function')throw new ToolError('动作规划返回无效');
  const tool=catalog.find(entry=>entry.vendor===call.function?.name);
  if(!tool)throw new ToolError('动作规划返回未知动作');
  if(typeof call.function.arguments!=='string'||call.function.arguments.length>MAX_SCHEMA_BYTES)throw new ToolError('动作规划参数无效');
  let input;try{input=JSON.parse(call.function.arguments);}catch{throw new ToolError('动作规划参数无效');}
  if(!inputShapeOk(input))throw new ToolError('动作规划参数无效');
  return {name:tool.internal,input};
}

// GLM-5.3 低速思考规则：与 chat-client 相同（zhipu 官方或本机中转均按 preset 判定），
// 否则 tools 请求会等完整思考，慢且浪费。
function glmLowEffort(provider,model,base){
  if(!/^glm-5\.3(?:-flash)?(?:\[1m\])?$/.test(model||''))return false;
  const meta=resolveProvider(provider);
  if(meta.presetId==='zhipu-cn')return true;
  const localZhipu=provider.presetId==='zhipu-cn'&&['localhost','127.0.0.1','[::1]'].includes(base.hostname);
  return localZhipu;
}

// 单次非流式请求。provider 形如 helpers/providers 的条目（protocol/baseUrl/apiKey/model）。
async function selectAction({provider,model,system,text,tools,timeoutMs=DEFAULT_TIMEOUT_MS,
  maxResponseBytes=MAX_RESPONSE_BYTES,signal,fetchImpl=fetch}){
  const catalog=catalogForModel(tools);
  const message=userMessage(text);
  if(Buffer.byteLength(message,'utf8')>MAX_MESSAGE_BYTES||Buffer.byteLength(message,'utf8')>MAX_INPUT_BYTES)throw invalid('动作规划输入过大');
  // 20.3：本机/局域网地址可以不填密钥；公网 http 一律拒绝。
  if(!provider || !providerUsable(provider) || typeof model!=='string'||!model ||
    (system!==undefined&&(typeof system!=='string'||Buffer.byteLength(system,'utf8')>MAX_MESSAGE_BYTES))||
    !Number.isSafeInteger(maxResponseBytes)||maxResponseBytes<=0||
    !Number.isInteger(timeoutMs)||timeoutMs<=0||timeoutMs>2147483647)throw invalid();
  if(!httpAllowed(provider.baseUrl))throw new ToolError('公网地址必须用 https，否则密钥会明文传输');
  let base;
  try{base=new URL(provider.baseUrl);
    if(!['https:','http:'].includes(base.protocol)||base.username||base.password||base.search||base.hash)throw new Error();}
  catch{throw new ToolError('动作规划地址无效');}
  if(!PROTOCOLS.includes(provider.protocol||'openai'))throw new ToolError('模型协议不支持');
  const anthropic=provider.protocol==='anthropic';
  const root=base.href.replace(/\/+$/,'');
  const headers={'content-type':'application/json'};
  const hasKey=typeof provider.apiKey==='string'&&provider.apiKey.length>0;
  let url,body;
  if(anthropic){
    const meta=resolveProvider(provider);
    const auth=provider.anthropicAuth||(meta.presetId?meta.anthropicAuth:'api-key');
    if(hasKey){
      if(auth==='api-key')headers['x-api-key']=provider.apiKey;
      else headers.Authorization='Bearer '+provider.apiKey;
    }
    headers['anthropic-version']='2023-06-01';
    url=root.replace(/\/v1$/,'')+'/v1/messages';
    body={model,max_tokens:1024,...(system?{system}:{}),messages:[{role:'user',content:message}],tools:anthropicTools(catalog)};
    if(glmLowEffort(provider,model,base))body.output_config={effort:'low'};
  }else{
    if(hasKey)headers.Authorization='Bearer '+provider.apiKey;
    url=root+'/chat/completions';
    body={model,messages:[...(system?[{role:'system',content:system}]:[]),{role:'user',content:message}],tools:openaiTools(catalog)};
  }
  if(nativeProtocol(provider)){try{const request=buildRequest(provider,body);url=request.url;body=request.body;Object.keys(headers).forEach(k=>delete headers[k]);Object.assign(headers,request.headers);}catch{throw new ToolError('模型协议配置无效，请检查模型 ID、Azure 部署名和 api-version');}}
  if(signal?.aborted)throw new ToolError('已取消动作规划');
  const controller=new AbortController();
  const deadline=performance.now()+timeoutMs;
  let timedOut=false,reader,responseBody;
  const cancel=target=>{try{Promise.resolve(target?.cancel()).catch(()=>{});}catch{}};
  const onAbort=()=>{controller.abort();cancel(reader||responseBody);};
  signal?.addEventListener('abort',onAbort,{once:true});
  const timer=setTimeout(()=>{timedOut=true;onAbort();},timeoutMs);
  const check=()=>{
    if(signal?.aborted)throw new ToolError('已取消动作规划');
    if(timedOut||performance.now()>=deadline){timedOut=true;throw new ToolError('动作规划超时');}
  };
  try{
    const pending=Promise.resolve(fetchImpl(url,{method:'POST',headers,body:JSON.stringify(body),signal:controller.signal,redirect:'error'}))
      .then(res=>{responseBody=res?.body;if(controller.signal.aborted)cancel(responseBody);return res;});
    let res;
    try{res=await pending;}catch{throw new ToolError('暂时无法连接动作规划模型');}
    check();
    if(!res.ok){cancel(res.body);throw new ToolError('动作规划请求失败');}
    if(Number(res.headers.get('content-length'))>maxResponseBytes){cancel(res.body);throw new ToolError('动作规划返回过大');}
    reader=res.body?.getReader();
    if(!reader)throw new ToolError('动作规划返回为空');
    const chunks=[];let bytes=0;
    for(;;){const item=await Promise.resolve(reader.read()).then(value=>{check();return value;},error=>{check();throw error;});
      if(item.done)break;
      bytes+=item.value.byteLength;if(bytes>maxResponseBytes)throw new ToolError('动作规划返回过大');
      chunks.push(Buffer.from(item.value));}
    check();
    let data;
    try{data=JSON.parse(Buffer.concat(chunks,bytes).toString('utf8'));}catch{throw new ToolError('动作规划返回无效');}
    if(nativeProtocol(provider)){try{data=normalizeResponse(provider,data);}catch{throw new ToolError('动作规划返回无效');}}
    return anthropic?parseAnthropic(data,catalog):parseOpenAI(data,catalog);
  }catch(error){
    controller.abort();cancel(reader||responseBody);
    if(error instanceof ToolError||error instanceof ModelProtocolError)throw new ToolError(error.message);
    check();
    throw new ToolError('动作规划暂时不可用');
  }finally{
    clearTimeout(timer);signal?.removeEventListener('abort',onAbort);
    try{reader?.releaseLock();}catch{}
  }
}
module.exports={selectAction,catalogForModel,anthropicTools,openaiTools,vendorName,internalName,
  parseAnthropic,parseOpenAI,toVendorParameters,glmLowEffort,ToolError,MAX_TOOLS,MAX_SCHEMA_BYTES};
