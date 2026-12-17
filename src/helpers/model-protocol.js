'use strict';
// Native model wire formats share the existing bounded chat/tool/Claude flows.
// Sources: developers.openai.com/api/docs/guides/function-calling,
// ai.google.dev/api/generate-content, learn.microsoft.com/azure/foundry/openai/reference.
const crypto=require('node:crypto');
const {httpAllowed,PROTOCOL_LABELS}=require('../renderer/provider-usable');
const PROTOCOLS=Object.freeze(Object.keys(PROTOCOL_LABELS));
const nativeProtocol=p=>['gemini','openai-responses','azure-openai'].includes(p?.protocol);
class ModelProtocolError extends Error {}
const invalid=()=>new ModelProtocolError('模型返回格式无效');
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function baseURL(p){
 let u;try{u=new URL(p.baseUrl);}catch{throw new ModelProtocolError('模型地址无效');}
 if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw new ModelProtocolError('模型地址无效');
 if(!httpAllowed(u.href))throw new ModelProtocolError('公网地址必须用 https，否则密钥会明文传输');
 if(!PROTOCOLS.includes(p.protocol||'openai'))throw new ModelProtocolError('模型协议不支持');
 return u.href.replace(/\/+$/,'');
}
function endpoint(p,model,stream=false){
 let root=baseURL(p),url=root+'/chat/completions';
 const headers={'content-type':'application/json'};
 if(p.protocol==='gemini'){
  if(typeof model!=='string'||!/^(?:models\/)?[A-Za-z0-9_.-]+$/.test(model))throw new ModelProtocolError('Gemini 模型 ID 无效');
  if(!/\/v1(?:beta)?$/.test(root))root+='/v1beta';
  url=root+'/models/'+encodeURIComponent(model.replace(/^models\//,''))+':'+(stream?'streamGenerateContent?alt=sse':'generateContent');
  if(p.apiKey)headers['x-goog-api-key']=p.apiKey;
 }else if(p.protocol==='azure-openai'){
  if(typeof p.azureDeployment!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(p.azureDeployment)||!/^\d{4}-\d{2}-\d{2}(?:-preview)?$/.test(p.apiVersion||''))throw new ModelProtocolError('请填写有效的 Azure 部署名和 api-version');
  url=root.replace(/\/openai$/,'')+'/openai/deployments/'+encodeURIComponent(p.azureDeployment)+'/chat/completions?api-version='+encodeURIComponent(p.apiVersion);
  if(p.apiKey)headers['api-key']=p.apiKey;
 }else{
  if(p.protocol==='openai-responses')url=root.replace(/\/v1$/,'')+'/v1/responses';
  if(p.apiKey)headers.Authorization='Bearer '+p.apiKey;
 }
 return {url,headers};
}
// Per-proxy bounded opaque continuation state; credentials only enter a hash.
function createProtocolState(limit=8*1024*1024){
 const groups=new Map(),aliases=new Map();let bytes=0;
 const scope=p=>crypto.createHash('sha256').update(JSON.stringify([p.protocol,p.baseUrl,p.azureDeployment,p.apiVersion,p.apiKey,p.chatgptProfileId])).digest('hex');
 function remove(group){const item=groups.get(group);if(!item)return;for(const key of item.keys)aliases.delete(key);bytes-=item.size;groups.delete(group);}
 return {
  get(p,id){
   const group=aliases.get(scope(p)+':'+id),item=groups.get(group);if(!item)return;
   groups.delete(group);groups.set(group,item);return item.value;
  },
  set(p,ids,value){
   const prefix=scope(p)+':',keys=[...new Set(Array.isArray(ids)?ids:[ids])].map(id=>prefix+id);
   if(!keys.length)return;
   // A parallel model turn is one cache entry: aliases cannot be partly evicted.
   for(const key of keys)remove(aliases.get(key));
   const size=Buffer.byteLength(JSON.stringify(value))+keys.reduce((n,key)=>n+Buffer.byteLength(key),0);
   if(size>limit)return;
   const group=keys[0];groups.set(group,{keys,value,size});for(const key of keys)aliases.set(key,group);bytes+=size;
   while(bytes>limit)remove(groups.keys().next().value);
  }
 };
}

const textOf=value=>typeof value==='string'?value:Array.isArray(value)?value.filter(p=>p?.type==='text').map(p=>p.text).join('\n'):'';
function responsesBody(body,p,state){
 const input=[];
 for(const m of body.messages||[]){
  if(m.role==='tool'){
   const output=Array.isArray(m.content)?m.content.map(part=>part.type==='image_url'
    ? {type:'input_image',image_url:part.image_url.url}
    : {type:'input_text',text:part.text}):textOf(m.content);
   input.push({type:'function_call_output',call_id:m.tool_call_id,output});continue;
  }
  const savedTurns=new Set((m.tool_calls||[]).map(call=>state?.get(p,call.id)).filter(Boolean));
  if(savedTurns.size){for(const saved of savedTurns)input.push(...saved);}
  else if(m.content){const content=typeof m.content==='string'?m.content:m.content.map(part=>part.type==='image_url'?{type:'input_image',image_url:part.image_url.url}:{type:m.role==='assistant'?'output_text':'input_text',text:part.text});input.push({role:m.role,content});}
  for(const call of m.tool_calls||[]){
   if(!state?.get(p,call.id))input.push({type:'function_call',call_id:call.id,name:call.function.name,arguments:call.function.arguments});
  }
 }
 const result={model:body.model,input,stream:!!body.stream,store:false,include:['reasoning.encrypted_content']};
 if(body.max_tokens)result.max_output_tokens=body.max_tokens;
 if(body.temperature!=null)result.temperature=body.temperature;
 if(body.top_p!=null)result.top_p=body.top_p;
 if(body.tools)result.tools=body.tools.map(t=>({type:'function',...t.function,strict:false}));
 if(body.tool_choice)result.tool_choice=object(body.tool_choice)?{type:'function',name:body.tool_choice.function.name}:body.tool_choice;
 return result;
}
function geminiBody(body,p,state){
 const contents=[],system=[],names=new Map();
 for(const m of body.messages||[])for(const call of m.tool_calls||[])names.set(call.id,call.function.name);
 for(const m of body.messages||[]){
  if(m.role==='system'){system.push({text:textOf(m.content)});continue;}
  let parts=[];
  if(m.role==='tool'){
   if(!names.has(m.tool_call_id))throw new ModelProtocolError('工具结果缺少对应调用');
   parts=[{functionResponse:{id:m.tool_call_id,name:names.get(m.tool_call_id),response:{output:textOf(m.content)}}}];
  }else{
   if(typeof m.content==='string'&&m.content)parts.push({text:m.content});
   else if(Array.isArray(m.content))for(const part of m.content){
    if(part.type==='text')parts.push({text:part.text});
    else if(part.type==='image_url'){
     const match=/^data:([^;,]+);base64,(.+)$/s.exec(part.image_url.url);
     if(!match)throw new ModelProtocolError('Gemini 图片需要内嵌数据');
     parts.push({inlineData:{mimeType:match[1],data:match[2]}});
    }
   }
   const restored=new Set(),callParts=[];let hasSaved=false;
   for(const call of m.tool_calls||[]){
    const saved=state?.get(p,call.id);
    if(saved){hasSaved=true;if(!restored.has(saved)){callParts.push(...saved);restored.add(saved);}}
    else callParts.push({functionCall:{id:call.id,name:call.function.name,args:JSON.parse(call.function.arguments)}});
   }
   parts=hasSaved?callParts:[...parts,...callParts];
  }
  if(parts.length){const role=m.role==='assistant'?'model':'user',previous=contents.at(-1);if(previous?.role===role)previous.parts.push(...parts);else contents.push({role,parts:[...parts]});}
 }
 const result={contents};if(system.length)result.systemInstruction={parts:system};
 const generationConfig={};if(body.max_tokens)generationConfig.maxOutputTokens=body.max_tokens;
 if(body.temperature!=null)generationConfig.temperature=body.temperature;if(body.top_p!=null)generationConfig.topP=body.top_p;if(body.stop)generationConfig.stopSequences=body.stop;
 if(Object.keys(generationConfig).length)result.generationConfig=generationConfig;
 if(body.tools)result.tools=[{functionDeclarations:body.tools.map(t=>({name:t.function.name,description:t.function.description,parametersJsonSchema:t.function.parameters}))}];
 if(body.tool_choice){const choice=body.tool_choice;result.toolConfig={functionCallingConfig:{mode:choice==='none'?'NONE':choice==='required'||object(choice)?'ANY':'AUTO',...(object(choice)?{allowedFunctionNames:[choice.function.name]}:{})}};}
 return result;
}
function buildRequest(p,body,state){
 const target=endpoint(p,body.model,body.stream);
 return {...target,body:p.protocol==='gemini'?geminiBody(body,p,state):p.protocol==='openai-responses'?responsesBody(body,p,state):body};
}
function usage(p,data){
 const u=p.protocol==='gemini'?data.usageMetadata:data.usage;
 if(!u)return undefined;
 return {prompt_tokens:(p.protocol==='gemini'?u.promptTokenCount:u.input_tokens)||0,completion_tokens:p.protocol==='gemini'?(u.candidatesTokenCount||0)+(u.thoughtsTokenCount||0):u.output_tokens||0};
}
function normalizeResponse(p,data,state){
 if(!object(data)||data.error)throw invalid();
 let text='',calls=[],finish='stop';
 if(p.protocol==='gemini'){
  const candidate=data.candidates?.find(c=>c.index===0||c.index===undefined);
  if(data.promptFeedback?.blockReason||!candidate||!Array.isArray(candidate.content?.parts)||candidate.finishReason&&!['STOP','MAX_TOKENS'].includes(candidate.finishReason))throw invalid();
  const parts=candidate.content.parts;
  for(const part of parts){
   if(typeof part.text==='string'&&!part.thought)text+=part.text;
   if(part.functionCall){const c=part.functionCall;if(typeof c.name!=='string'||!object(c.args||{}))throw invalid();const id=c.id||'call_'+crypto.randomBytes(12).toString('hex');calls.push({id,type:'function',function:{name:c.name,arguments:JSON.stringify(c.args||{})}});}
  }
  state?.set(p,calls.map(call=>call.id),parts);
  finish=candidate.finishReason==='MAX_TOKENS'?'length':'stop';
 }else if(p.protocol==='openai-responses'){
  if(!Array.isArray(data.output)||!['completed','incomplete'].includes(data.status)||data.status==='incomplete'&&data.incomplete_details?.reason!=='max_output_tokens')throw invalid();
  for(const item of data.output){
   if(item.type==='message')for(const part of item.content||[]){if(part.type==='output_text'&&typeof part.text==='string')text+=part.text;else if(part.type==='refusal')throw new ModelProtocolError('模型拒绝了这次请求');}
   if(item.type==='function_call'){
    if(typeof item.call_id!=='string'||typeof item.name!=='string'||typeof item.arguments!=='string')throw invalid();
    let args;try{args=JSON.parse(item.arguments);}catch{throw invalid();}if(!object(args))throw invalid();
    calls.push({id:item.call_id,type:'function',function:{name:item.name,arguments:item.arguments}});
   }
  }
  state?.set(p,calls.map(call=>call.id),data.output);
  finish=data.status==='incomplete'?'length':'stop';
 }else return data;
 return {id:data.id,choices:[{index:0,message:{content:text,...(calls.length?{tool_calls:calls}:{})},finish_reason:calls.length?'tool_calls':finish}],...(usage(p,data)?{usage:usage(p,data)}:{})};
}
// The generator reads only when downstream asks. Raw bytes, events and accumulated
// function arguments are bounded independently, and cancellation reaches the source.
async function* streamChunks(p,upstream,{maxBytes=20*1024*1024,maxEventBytes=1024*1024,state,onReader,onProgress}={}){
 const reader=upstream.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
 onReader?.(reader);
 let buffer='',data=[],eventBytes=0,total=0,completed=false,sawFinish=false;const calls=new Map();let geminiCallIndex=0;const geminiParts=[],geminiCallIds=[];
 function convert(value){
  if(!object(value)||value.error||['error','response.failed'].includes(value.type))throw new ModelProtocolError('模型流式请求失败');
  if(p.protocol==='gemini'){
   if(value.promptFeedback?.blockReason)throw new ModelProtocolError('模型请求被安全策略阻止');
   const c=value.candidates?.find(c=>c.index===0||c.index===undefined);if(c?.finishReason)sawFinish=true;
   if(!c)return value.usageMetadata?{usage:usage(p,value),choices:[]}:null;
   const normalized=normalizeResponse(p,{...value,candidates:[{...c,content:c.content||{parts:[]}}]}),msg=normalized.choices[0].message;
   geminiParts.push(...(c.content?.parts||[]));geminiCallIds.push(...(msg.tool_calls||[]).map(call=>call.id));
   return {...normalized,choices:[{index:0,delta:{content:msg.content,...(msg.tool_calls?{tool_calls:msg.tool_calls.map((c,i)=>({...c,index:geminiCallIndex++}))}:{})},finish_reason:c.finishReason?normalized.choices[0].finish_reason:null}]};
  }
  if(value.type==='response.output_text.delta'){if(typeof value.delta!=='string')throw invalid();return {choices:[{index:0,delta:{content:value.delta}}]};}
  if(value.type==='response.refusal.delta')throw new ModelProtocolError('模型拒绝了这次请求');
  if(value.type==='response.output_item.added'&&value.item?.type==='function_call'){
   const item=value.item;if(typeof item.call_id!=='string'||typeof item.name!=='string'||calls.has(value.output_index))throw invalid();
   calls.set(value.output_index,{item,args:item.arguments||''});return {choices:[{index:0,delta:{tool_calls:[{index:value.output_index,id:item.call_id,type:'function',function:{name:item.name,arguments:item.arguments||''}}]}}]};
  }
  if(value.type==='response.function_call_arguments.delta'){
   const call=calls.get(value.output_index);if(!call||typeof value.delta!=='string')throw invalid();call.args+=value.delta;if(Buffer.byteLength(call.args)>maxEventBytes)throw new ModelProtocolError('模型返回内容过大');
   return {choices:[{index:0,delta:{tool_calls:[{index:value.output_index,function:{arguments:value.delta}}]}}]};
  }
  if(value.type==='response.output_item.done'&&value.item?.type==='function_call'){
   const call=calls.get(value.output_index);if(!call||typeof value.item.arguments!=='string')throw invalid();
   if(call.args&&call.args!==value.item.arguments)throw invalid();
   if(!call.args&&value.item.arguments){call.args=value.item.arguments;return {choices:[{index:0,delta:{tool_calls:[{index:value.output_index,function:{arguments:call.args}}]}}]};}
  }
  if(value.type==='response.completed'||value.type==='response.incomplete'){
   const normalized=normalizeResponse(p,value.response,state);completed=true;
   // Some forwarders send a complete item without deltas. Emit any missing calls.
   for(const call of calls.values()){const final=normalized.choices[0].message.tool_calls?.find(c=>c.id===call.item.call_id);if(!final||final.function.arguments!==call.args)throw invalid();}
   const missing=(normalized.choices[0].message.tool_calls||[]).filter(c=>![...calls.values()].some(v=>v.item.call_id===c.id));
   return {usage:normalized.usage,choices:[{index:0,delta:missing.length?{tool_calls:missing.map((c,i)=>({...c,index:10000+i}))}:{},finish_reason:normalized.choices[0].finish_reason}]};
  }
  return null;
 }
 const dispatch=()=>{if(!data.length)return null;let value;try{value=JSON.parse(data.join('\n'));}catch{throw invalid();}data=[];return convert(value);};
 try{
  for(;;){
   const {done,value}=await reader.read();if(!done)onProgress?.();
   if(done){buffer+=decoder.decode();if(buffer.endsWith('\r'))buffer+='\n';}
   else {total+=value.byteLength;if(total>maxBytes)throw new ModelProtocolError('模型返回内容过大');buffer+=decoder.decode(value,{stream:true});}
   for(;;){const m=/\r\n|\n|\r/.exec(buffer);if(!m||m[0]==='\r'&&m.index===buffer.length-1)break;
    const line=buffer.slice(0,m.index);buffer=buffer.slice(m.index+m[0].length);eventBytes+=Buffer.byteLength(line)+m[0].length;if(eventBytes>maxEventBytes)throw new ModelProtocolError('模型返回内容过大');
    if(!line){const converted=dispatch();eventBytes=0;if(converted)yield converted;if(completed)return;}
    else if(line.startsWith('data:'))data.push(line.slice(5).replace(/^ /,''));
   }
   if(Buffer.byteLength(buffer)+eventBytes>maxEventBytes)throw new ModelProtocolError('模型返回内容过大');
   if(done)break;
  }
  if(buffer.trim()||data.length||!(completed||p.protocol==='gemini'&&sawFinish))throw new ModelProtocolError('模型返回未完整结束');
  state?.set(p,geminiCallIds,geminiParts);
 }finally{try{await reader.cancel();}catch{}try{reader.releaseLock();}catch{}}
}
function adaptStream(p,upstream,options){
 if(!['gemini','openai-responses'].includes(p.protocol))return upstream;
 let sourceReader;
 const iterator=streamChunks(p,upstream,{...options,onReader:r=>{sourceReader=r;}}),encoder=new TextEncoder();
 const body=new ReadableStream({async pull(c){try{const next=await iterator.next();if(next.done){c.enqueue(encoder.encode('data: [DONE]\n\n'));c.close();}else c.enqueue(encoder.encode('data: '+JSON.stringify(next.value)+'\n\n'));}catch(e){c.error(e);}},async cancel(){try{await sourceReader?.cancel();}catch{}await iterator.return();}},{highWaterMark:0});
 return {body,headers:new Headers({'content-type':'text/event-stream'}),ok:upstream.ok,status:upstream.status};
}

// Azure's inference API has no deployment-list endpoint. Test its configured
// deployment directly; Gemini/Responses keep the existing list-and-pick workflow.
async function testConnection(p,{fetchImpl=fetch,timeoutMs=20000}={}){
 const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),timeoutMs);
 const getJSON=async(url,options={})=>{
  const res=await fetchImpl(url,{...options,signal:ctrl.signal,redirect:'error'});
  if(!res.ok){try{await res.body?.cancel();}catch{}throw new ModelProtocolError('模型连接失败（HTTP '+res.status+'）');}
  if(Number(res.headers.get('content-length'))>1024*1024){await res.body?.cancel();throw invalid();}
  const reader=res.body?.getReader();if(!reader)throw invalid();let size=0;const chunks=[];
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>1024*1024)throw invalid();chunks.push(Buffer.from(value));}return JSON.parse(Buffer.concat(chunks,size).toString('utf8'));}
  finally{try{await reader.cancel();}catch{}reader.releaseLock();}
 };
 try{
  const root=baseURL(p);let ids=[];
  if(p.protocol==='azure-openai'){endpoint(p,p.azureDeployment);ids=(p.models||[]).filter(m=>m.kind==='chat'&&m.enabled!==false).map(m=>m.id);if(!ids.length)ids=[p.azureDeployment];}
  else{
   const {headers}=endpoint(p,'model');let url=p.protocol==='gemini'?( /\/v1(?:beta)?$/.test(root)?root:root+'/v1beta')+'/models':root.replace(/\/v1$/,'')+'/v1/models';
   for(let page=0;page<10;page++){
    const data=await getJSON(url,{headers}),list=p.protocol==='gemini'?data.models:data.data;
    if(!Array.isArray(list))throw invalid();
    ids.push(...list.filter(m=>p.protocol!=='gemini'||m.supportedGenerationMethods?.includes('generateContent')).map(m=>p.protocol==='gemini'?m.name?.replace(/^models\//,''):m.id).filter(id=>typeof id==='string'&&id));
    if(ids.length>500)throw invalid();if(p.protocol!=='gemini'||!data.nextPageToken)break;
    if(typeof data.nextPageToken!=='string'||page===9)throw invalid();url=url.split('?')[0]+'?pageToken='+encodeURIComponent(data.nextPageToken);
   }
  }
  const models=[...new Set(ids)].map(id=>({id,kind:require('./store').guessKind(id)}));
  let toolSupport=null;
  if(models.length&&(p.protocol==='azure-openai'||!p.apiKey)){
   const request=buildRequest(p,{model:models[0].id,messages:[{role:'user',content:'直接回复 ok，不要调用工具。'}],max_tokens:32,tools:[{type:'function',function:{name:'noop',description:'什么都不做',parameters:{type:'object',properties:{}}}}]});
   const data=await getJSON(request.url,{method:'POST',headers:request.headers,body:JSON.stringify(request.body)});
   const normalized=normalizeResponse(p,data);if(!Array.isArray(normalized.choices)||!normalized.choices[0]?.message)throw invalid();toolSupport=true;
  }
  return {ok:true,models,toolSupport,...(p.protocol==='azure-openai'?{notice:'已测试所配置的 Azure 部署；其他部署请手动添加。'}:{})};
 }catch(e){return {ok:false,error:ctrl.signal.aborted?'连接超时':/^模型连接失败（HTTP \d+）$/.test(e.message)?e.message:'无法连接模型服务，请检查协议、地址、模型和 Azure 部署配置。'};}
 finally{clearTimeout(timer);ctrl.abort();}
}
module.exports={ModelProtocolError,PROTOCOLS,nativeProtocol,baseURL,endpoint,buildRequest,normalizeResponse,adaptStream,createProtocolState,testConnection};
