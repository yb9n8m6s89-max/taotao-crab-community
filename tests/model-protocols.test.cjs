'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {once}=require('node:events');
const {chatCompletion}=require('../src/helpers/chat-client');
const {selectAction}=require('../src/helpers/tool-client');
const {startProxy}=require('../src/helpers/proxy');
const {saveHelpers,loadHelpers}=require('../src/helpers/store');
const fs=require('node:fs'),path=require('node:path');
const tools=[{name:'conversation.new',description:'新建对话',parameters:{title:{type:'string'}}}];
const vendorTools=[{name:'conversation_new',description:'新建对话',input_schema:{type:'object',properties:{title:{type:'string'}},required:['title']}}];
const dataFor=(protocol,tool=false)=>protocol==='gemini'?{candidates:[{content:{parts:tool?[{functionCall:{name:'conversation_new',args:{title:'你好'},id:'call_1'},thoughtSignature:'opaque-signature'}]:[{text:'你好'}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:3,candidatesTokenCount:2}}:protocol==='openai-responses'?{id:'resp_1',status:'completed',output:tool?[{type:'function_call',call_id:'call_1',name:'conversation_new',arguments:'{"title":"你好"}'}]:[{type:'message',role:'assistant',content:[{type:'output_text',text:'你好'}]}],usage:{input_tokens:3,output_tokens:2}}:{choices:[{message:tool?{tool_calls:[{id:'call_1',type:'function',function:{name:'conversation_new',arguments:'{"title":"你好"}'}}]}:{content:'你好'},finish_reason:tool?'tool_calls':'stop'}],usage:{prompt_tokens:3,completion_tokens:2}};
function frames(protocol,tool=false){
 if(protocol==='gemini')return [dataFor(protocol,tool)];
 if(protocol==='openai-responses')return tool?[{type:'response.output_item.added',output_index:0,item:{type:'function_call',id:'fc_1',call_id:'call_1',name:'conversation_new',arguments:''}},{type:'response.function_call_arguments.delta',output_index:0,delta:'{"title":"你好"}'},{type:'response.completed',response:dataFor(protocol,true)}]:[{type:'response.output_text.delta',delta:'你'},{type:'response.output_text.delta',delta:'好'},{type:'response.completed',response:dataFor(protocol)}];
 return [{choices:[{index:0,delta:tool?{tool_calls:[{index:0,...dataFor(protocol,true).choices[0].message.tool_calls[0]}]}:{content:'你好'},finish_reason:tool?'tool_calls':'stop'}],usage:{prompt_tokens:3,completion_tokens:2}},'[DONE]'];
}
async function fixture(t,protocol){
 const requests=[];let mode='chat';
 const server=http.createServer(async(req,res)=>{
  let raw='';for await(const part of req)raw+=part;
  const body=raw?JSON.parse(raw):{};requests.push({url:req.url,headers:req.headers,body});
  if(mode==='error'){res.writeHead(401);return res.end('private upstream diagnostic');}
  const tool=!!body.tools;
  if(body.stream||req.url.includes('streamGenerateContent')){
   res.writeHead(200,{'content-type':'text/event-stream'});
   for(const frame of frames(protocol,tool)){
    const s='data: '+(typeof frame==='string'?frame:JSON.stringify(frame))+'\r\n\r\n';
    // UTF-8 and CRLF are split across transport writes.
    const b=Buffer.from(s);for(let i=0;i<b.length;i+=7)res.write(b.subarray(i,i+7));
   }return res.end();
  }res.end(JSON.stringify(dataFor(protocol,tool)));
 });server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
 const provider={id:'fixture',name:'测试',protocol,baseUrl:'http://127.0.0.1:'+server.address().port,azureDeployment:'deploy-name',apiVersion:'2024-10-21'};
 return {provider,requests,setMode:m=>mode=m};
}
for(const protocol of ['gemini','openai-responses','azure-openai']){
 test(protocol+' config validation accepts the protocol',t=>{const dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'stage5-config-')),file=path.join(dir,'provider-config.json');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));saveHelpers({providers:[{id:'fixture',protocol}]},file);assert.equal(loadHelpers(file).providers[0].protocol,protocol);});
 test(protocol+' native chat / stream / action selection via real local HTTP',async t=>{
  const f=await fixture(t,protocol);const opts={provider:f.provider,model:'fixture-model',messages:[{role:'user',content:'前文'},{role:'assistant',content:'回答'},{role:'user',content:'hi'}],system:'system',maxTokens:15};
  assert.deepEqual(await chatCompletion(opts),{text:'你好',usage:{input:3,output:2}});
  let text='';assert.deepEqual(await chatCompletion({...opts,onText:d=>{text+=d;}}),{text:'你好',usage:{input:3,output:2}});assert.equal(text,'你好');
  assert.deepEqual(await selectAction({provider:f.provider,model:'fixture-model',text:'hi',system:'system',tools}),{name:'conversation.new',input:{title:'你好'}});
  const [a,b,c]=f.requests;
  if(protocol==='gemini'){assert.equal(a.url,'/v1beta/models/fixture-model:generateContent');assert.equal(b.url,'/v1beta/models/fixture-model:streamGenerateContent?alt=sse');assert.equal(a.body.systemInstruction.parts[0].text,'system');assert.deepEqual(a.body.contents.map(m=>m.role),['user','model','user']);assert.equal(c.body.tools[0].functionDeclarations[0].name,'conversation_new');}
  if(protocol==='openai-responses'){assert.equal(a.url,'/v1/responses');assert.equal(a.body.store,false);assert.equal(a.body.max_output_tokens,15);assert.equal(a.body.input[0].role,'system');assert.equal(c.body.tools[0].name,'conversation_new');assert.equal(c.body.tools[0].strict,false);}
  if(protocol==='azure-openai'){assert.equal(a.url,'/openai/deployments/deploy-name/chat/completions?api-version=2024-10-21');assert.equal(a.body.messages[0].role,'system');}
  f.setMode('error');await assert.rejects(chatCompletion(opts),e=>/401/.test(e.message)&&!e.message.includes('private'));await assert.rejects(selectAction({provider:f.provider,model:'fixture',text:'hi',tools}),e=>!e.message.includes('private'));
 });
 test(protocol+' Claude proxy handles native text, tool stream and tool result continuation',async t=>{
  const f=await fixture(t,protocol),proxy=await startProxy(()=>f.provider);
  t.after(()=>{proxy.server.closeAllConnections();return new Promise(r=>proxy.server.close(r));});
  const post=body=>fetch('http://127.0.0.1:'+proxy.port+'/p/'+proxy.token+'/fixture/v1/messages',{method:'POST',body:JSON.stringify({model:'fixture-model',...body})});
  const first=await post({messages:[{role:'user',content:'hi'}]});assert.equal(first.status,200);assert.equal((await first.json()).content[0].text,'你好');
  const r=await post({stream:true,tools:vendorTools,messages:[{role:'user',content:'hi'}]});const stream=await r.text();assert.match(stream,/event: content_block_start/);assert.match(stream,/conversation_new/);assert.match(stream,/input_json_delta/);assert.match(stream,/event: message_stop/);
  const tool=await (await post({tools:vendorTools,messages:[{role:'user',content:'hi'}]})).json();assert.equal(tool.stop_reason,'tool_use');
  await (await post({messages:[{role:'user',content:'hi'},{role:'assistant',content:tool.content},{role:'user',content:[{type:'tool_result',tool_use_id:tool.content.find(b=>b.type==='tool_use').id,content:'done'}]}]})).text();
  const last=f.requests.at(-1).body;
  if(protocol==='gemini'){assert.equal(last.contents[1].parts[0].thoughtSignature,'opaque-signature');assert.equal(last.contents[2].parts[0].functionResponse.name,'conversation_new');}
  if(protocol==='openai-responses')assert.ok(last.input.some(i=>i.type==='function_call_output'&&i.call_id==='call_1'&&i.output==='done'));
  f.setMode('error');const err=await post({messages:[{role:'user',content:'hi'}]});assert.equal(err.status,401);assert.doesNotMatch(await err.text(),/private/);
 });
}

for(const protocol of ['gemini','openai-responses','azure-openai']){
 test(protocol+' connection/list follows native routes, headers and tool probe; main IPC delegates',async t=>{
  const {testNativeProvider}=require('../src/helpers/providers');const f=await fixture(t,protocol),seen=[];
  const key=require('node:crypto').randomBytes(24).toString('hex');
  const provider={...f.provider,apiKey:key};
  const fetchImpl=async(url,init)=>{
   const u=new URL(url);seen.push({url:u,init});
   const header=protocol==='gemini'?'x-goog-api-key':protocol==='azure-openai'?'api-key':'Authorization';
   assert.ok(!init.headers[header]||init.headers[header]===(header==='Authorization'?'Bearer '+key:key),'uses only the selected authentication header');
   assert.ok(!u.href.includes(key),'credential stays out of the URL');assert.equal(init.redirect,'error');
   if(init.method==='POST'){const body=JSON.parse(init.body);assert.ok(body.tools);return new Response(JSON.stringify(dataFor(protocol)));}
   if(protocol==='gemini')return new Response(JSON.stringify({models:[{name:'models/embed',supportedGenerationMethods:['embedContent']},{name:'models/fixture-model',supportedGenerationMethods:['generateContent']}]}));
   return new Response(JSON.stringify({data:[{id:'fixture-model'}]}));
  };
  const result=await testNativeProvider(provider,{fetchImpl});assert.equal(result.ok,true);assert.equal(result.toolSupport,protocol==='azure-openai'?true:null);assert.equal(result.models[0].id,protocol==='azure-openai'?'deploy-name':'fixture-model');
  const local=await testNativeProvider({...provider,apiKey:''},{fetchImpl:async(url,init)=>{if(init.method==='POST'){assert.ok(JSON.parse(init.body).tools);return new Response(JSON.stringify(dataFor(protocol)));}return fetchImpl(url,init);}});assert.equal(local.toolSupport,true);
  assert.ok(seen[0].url.pathname.includes(protocol==='gemini'?'/models':protocol==='openai-responses'?'/v1/models':'/deployments/deploy-name/chat/completions'));
  const error=await testNativeProvider(provider,{fetchImpl:async()=>new Response('private',{status:403})});assert.equal(error.ok,false);assert.match(error.error,/403/);assert.ok(!JSON.stringify(error).includes(key));
  let handler,called=false;const vm=require('node:vm'),source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
  const ctx={handle:(_n,fn)=>handler=fn,providerCatalog:{testNativeProvider:p=>{assert.equal(p,provider);called=true;return result;}}};vm.runInNewContext(source.slice(source.indexOf("handle('helpers:list-models'"),source.indexOf("handle('claude:pick-binary'")),ctx);
  assert.equal((await handler(null,provider)).ok,true);assert.equal(called,true);
 });
}
for(const protocol of ['gemini','openai-responses']){
 test(protocol+' rejects truncated, malformed, oversized, failed streams and cancels the source',async()=>{
  const p={protocol,baseUrl:'http://127.0.0.1'};
  const encode=frames=>new TextEncoder().encode(frames.map(v=>'data: '+JSON.stringify(v)+'\n\n').join(''));
  const partial=protocol==='gemini'?{candidates:[{content:{parts:[{text:'partial'}]}}]}:{type:'response.output_text.delta',delta:'partial'};
  for(const payload of [encode([partial]),new TextEncoder().encode('data: nope\n\n'),encode([{error:{message:'private'}}]),new TextEncoder().encode('data: '+ 'x'.repeat(500))]){
   let canceled=false;
   const fetchImpl=async()=>new Response(new ReadableStream({start(c){c.enqueue(payload);c.close();},cancel(){canceled=true;}}));
   await assert.rejects(chatCompletion({provider:p,model:'fixture',prompt:'hi',onText(){},maxResponseBytes:300,fetchImpl}),e=>!e.message.includes('private'));
  }
  let canceled=false,reads=0;
  const fetchImpl=async()=>new Response(new ReadableStream({pull(c){reads++;c.enqueue(new Uint8Array(501));},cancel(){canceled=true;}},{highWaterMark:0}));
  await assert.rejects(chatCompletion({provider:p,model:'fixture',prompt:'hi',onText(){},maxResponseBytes:300,fetchImpl}));assert.equal(canceled,true);assert.ok(reads<=2);
 });
 test(protocol+' timeout / abort of an idle native stream closes its source',async()=>{
  let canceled=0;
  const fetchImpl=async(_url,{signal})=>new Response(new ReadableStream({start(c){signal.addEventListener('abort',()=>c.error(new Error('private')),{once:true});},cancel(){canceled++;}}));
  await assert.rejects(chatCompletion({provider:{protocol,baseUrl:'http://127.0.0.1'},model:'fixture',prompt:'hi',onText(){},timeoutMs:20,fetchImpl}),/超时/);
  const abort=new AbortController();const pending=chatCompletion({provider:{protocol,baseUrl:'http://127.0.0.1'},model:'fixture',prompt:'hi',onText(){},signal:abort.signal,fetchImpl});setTimeout(()=>abort.abort(),10);await assert.rejects(pending,/取消/);
 });
}
test('native protocol settings and desktop/phone model descriptions share accurate labels',()=>{
 const {protocolLabel}=require('../src/renderer/provider-usable');
 const source=fs.readFileSync(path.join(__dirname,'../src/renderer/app.js'),'utf8');
 const labels=['gemini','openai-responses','azure-openai'].map(protocolLabel);assert.deepEqual(labels,['Gemini 原生协议','OpenAI Responses 协议','Azure OpenAI 协议']);
 assert.match(source,/Object.entries\(window.ProviderUsable.PROTOCOL_LABELS\)/);
 const vm=require('node:vm');const context={MODELS:[],EFFORTS:[],PERMS:[],state:{helpers:{providers:labels.map((_,i)=>({id:'p'+i,name:'测试',protocol:['gemini','openai-responses','azure-openai'][i],baseUrl:'http://127.0.0.1',models:[{id:'fixture',kind:'chat'}]}))}},window:{ProviderUsable:require('../src/renderer/provider-usable')},cfg:()=>({})};
 context.window.ModelEffort=require('../src/renderer/model-effort');
 vm.runInNewContext(source.slice(source.indexOf('  const EFFORTS'),source.indexOf('  const PERMS'))+source.slice(source.indexOf('  function planModels('),source.indexOf('  function acceptChatGPT(')),context);
 vm.runInNewContext(source.slice(source.indexOf('  function remoteComposer('),source.indexOf('  function remoteFindConv('))+'\nresult=remoteOptions();',context);
 for(let i=0;i<labels.length;i++)assert.match(context.result.models[i].desc,new RegExp(labels[i]));
});
test('configuration rejects malformed Azure fields without altering a valid saved file',t=>{
 const dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'stage5-config-')),file=path.join(dir,'provider-config.json');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 saveHelpers({providers:[{id:'a',protocol:'openai'}]},file);const before=fs.readFileSync(file);
 for(const azureDeployment of [[],{},12])assert.throws(()=>saveHelpers({providers:[{id:'a',protocol:'azure-openai',azureDeployment}]},file));
 assert.deepEqual(fs.readFileSync(file),before);
});

test('Gemini parallel tool continuations retain every call and its thought signature',()=>{
 const {buildRequest,normalizeResponse,createProtocolState}=require('../src/helpers/model-protocol');
 const p={protocol:'gemini',baseUrl:'http://127.0.0.1'},state=createProtocolState();
 const a=normalizeResponse(p,{candidates:[{content:{parts:[{functionCall:{id:'first',name:'one',args:{}},thoughtSignature:'sig-one'}]},finishReason:'STOP'}]},state).choices[0].message.tool_calls[0];
 const b=normalizeResponse(p,{candidates:[{content:{parts:[{functionCall:{id:'second',name:'two',args:{}},thoughtSignature:'sig-two'}]},finishReason:'STOP'}]},state).choices[0].message.tool_calls[0];
 const body=buildRequest(p,{model:'fixture',messages:[{role:'assistant',tool_calls:[a,b]},{role:'tool',tool_call_id:'first',content:'1'},{role:'tool',tool_call_id:'second',content:'2'}]},state).body;
 assert.deepEqual(body.contents[0].parts.map(p=>p.functionCall.name),['one','two']);assert.deepEqual(body.contents[0].parts.map(p=>p.thoughtSignature),['sig-one','sig-two']);
});
test('Responses preserves encrypted reasoning, multiple tool items and tool results once per assistant turn',()=>{
 const {buildRequest,normalizeResponse,createProtocolState}=require('../src/helpers/model-protocol');
 const p={protocol:'openai-responses',baseUrl:'http://127.0.0.1'},state=createProtocolState();
 const output=[{type:'reasoning',id:'r',encrypted_content:'opaque-reasoning',summary:[]},...['one','two'].map(call_id=>({type:'function_call',id:'fc_'+call_id,call_id,name:call_id,arguments:'{}'}))];
 const calls=normalizeResponse(p,{status:'completed',output},state).choices[0].message.tool_calls;
 const messages=[{role:'assistant',tool_calls:calls},...calls.map(c=>({role:'tool',tool_call_id:c.id,content:'done'}))];
 const body=buildRequest(p,{model:'fixture',messages},state).body;
 assert.deepEqual(body.input.slice(0,3),output);assert.equal(body.input.length,5);
 const rotated=buildRequest({...p,apiKey:'different-fixture'}, {model:'fixture',messages},state).body;assert.equal(rotated.input.some(i=>i.type==='reasoning'),false);
});
test('Responses streaming completion with a full-only tool item emits all arguments once',async()=>{
 const {adaptStream}=require('../src/helpers/model-protocol');
 const p={protocol:'openai-responses'};
 const frames=[{type:'response.output_item.added',output_index:0,item:{type:'function_call',id:'fc_1',call_id:'call_1',name:'conversation_new',arguments:''}},{type:'response.output_item.done',output_index:0,item:{type:'function_call',id:'fc_1',call_id:'call_1',name:'conversation_new',arguments:'{"title":"你好"}'}},{type:'response.completed',response:dataFor(p.protocol,true)}];
 const upstream=new Response(frames.map(f=>'data: '+JSON.stringify(f)+'\n\n').join(''));
 const adapted=adaptStream(p,upstream);const text=await new Response(adapted.body).text();assert.equal(text.split('你好').length-1,1);
});
for(const protocol of ['gemini','openai-responses'])test(protocol+' native parser handles byte-split UTF-8 and CR-only SSE terminators',async()=>{
 const p={protocol,baseUrl:'http://127.0.0.1'},data=Buffer.from(frames(protocol).map(v=>'data: '+JSON.stringify(v)+'\r\r').join(''));
 let i=0,text='';const fetchImpl=async()=>new Response(new ReadableStream({pull(c){if(i===data.length)c.close();else c.enqueue(data.subarray(i,i+=1));}}));
 const result=await chatCompletion({provider:p,model:'fixture',prompt:'hi',onText:d=>text+=d,fetchImpl});assert.equal(result.text,'你好');assert.equal(text,'你好');
});
test('Responses stream preserves the same max-output-token stop reason as JSON',async()=>{
 const {adaptStream}=require('../src/helpers/model-protocol');
 const response={...dataFor('openai-responses'),status:'incomplete',incomplete_details:{reason:'max_output_tokens'}};
 const frames=[{type:'response.output_text.delta',delta:'你好'},{type:'response.incomplete',response}];
 const text=await new Response(adaptStream({protocol:'openai-responses'},new Response(frames.map(f=>'data: '+JSON.stringify(f)+'\n\n').join(''))).body).text();
 assert.match(text,/"finish_reason":"length"/);
});
test('Responses replays mixed reasoning, commentary phase and function items in original order exactly once',()=>{
 const {buildRequest,normalizeResponse,createProtocolState}=require('../src/helpers/model-protocol');
 const p={protocol:'openai-responses',baseUrl:'http://127.0.0.1'},state=createProtocolState();
 const output=[{type:'reasoning',id:'rs1',summary:[],encrypted_content:'opaque'}, {type:'message',id:'msg1',role:'assistant',phase:'commentary',status:'completed',content:[{type:'output_text',text:'先查一下',annotations:[]}]}, {type:'function_call',id:'fc1',call_id:'call1',name:'lookup',arguments:'{}',status:'completed'}];
 const message=normalizeResponse(p,{status:'completed',output},state).choices[0].message;
 const request=buildRequest(p,{model:'fixture',messages:[{role:'user',content:'hi'},{role:'assistant',...message},{role:'tool',tool_call_id:'call1',content:'done'}]},state);
 assert.deepEqual(request.body.input.slice(1,4),output);assert.equal(request.body.input.length,5);
});
test('Gemini stream continuation retains the complete original model parts across chunks',async()=>{
 const {buildRequest,adaptStream,createProtocolState}=require('../src/helpers/model-protocol');
 const p={protocol:'gemini',baseUrl:'http://127.0.0.1'},state=createProtocolState();
 const parts=[{text:'签名思考',thought:true,thoughtSignature:'opaque-original'},{functionCall:{id:'call1',name:'lookup',args:{}}}];
 const frames=parts.map((part,i)=>({candidates:[{content:{parts:[part]},...(i?{finishReason:'STOP'}:{})}]}));
 await new Response(adaptStream(p,new Response(frames.map(f=>'data: '+JSON.stringify(f)+'\n\n').join('')),{state}).body).text();
 const request=buildRequest(p,{model:'fixture',messages:[{role:'assistant',tool_calls:[{id:'call1',function:{name:'lookup',arguments:'{}'}}]},{role:'tool',tool_call_id:'call1',content:'done'}]},state);
 assert.deepEqual(request.body.contents[0].parts,parts);
});
for(const protocol of ['gemini','openai-responses'])test(protocol+' bounded continuation eviction never retains only one alias of a parallel turn',()=>{
 const {buildRequest,normalizeResponse,createProtocolState}=require('../src/helpers/model-protocol');
 const p={protocol,baseUrl:'http://127.0.0.1'};
 const data=protocol==='gemini'?{candidates:[{content:{parts:['one','two'].map(id=>({functionCall:{id,name:id,args:{}},thoughtSignature:'signature-'+id}))},finishReason:'STOP'}]}:{status:'completed',output:['one','two'].map(id=>({type:'function_call',call_id:id,name:id,arguments:'{}'}))};
 const original=protocol==='gemini'?data.candidates[0].content.parts:data.output;
 const state=createProtocolState(Buffer.byteLength(JSON.stringify(original))+1),calls=normalizeResponse(p,data,state).choices[0].message.tool_calls;
 assert.equal(!!state.get(p,'one'),!!state.get(p,'two'),'parallel aliases must be retained or evicted together');
 const body=buildRequest(p,{model:'fixture',messages:[{role:'assistant',tool_calls:calls},...calls.map(c=>({role:'tool',tool_call_id:c.id,content:'done'}))]},state).body;
 const ids=protocol==='gemini'?body.contents[0].parts.map(p=>p.functionCall.id):body.input.filter(i=>i.type==='function_call').map(i=>i.call_id);
 assert.deepEqual(ids,['one','two']);
});
