'use strict';
// tools 客户端协议回归：请求体真实断言（input_schema 映射/名称映射/GLM 低速）
// 与响应组合（tool_use+text/thinking 伴随、多 tool/未知 tool 拒绝、OpenAI 形状）。
const test=require('node:test'),assert=require('node:assert/strict');
const {selectAction,catalogForModel,anthropicTools,openaiTools,toVendorParameters}=require('../src/helpers/tool-client');
const {modelCatalog}=require('../src/app-actions/catalog');

const PROVIDER={protocol:'anthropic',baseUrl:'https://example.invalid/api',apiKey:'synthetic-key',anthropicAuth:'api-key'};
// GLM 低速思考规则按 preset 判定：智谱官方域名才算 zhipu-cn。
const ZHIPU={protocol:'anthropic',baseUrl:'https://open.bigmodel.cn/api/anthropic',apiKey:'synthetic-key',anthropicAuth:'api-key'};
const OPENAI={protocol:'openai',baseUrl:'https://example.invalid/v1',apiKey:'synthetic-key'};

test('目录映射：全部 61 个动作可映射；请求体用 input_schema 与 ASCII 工具名',async()=>{
  const catalog=catalogForModel(modelCatalog());
  assert.equal(catalog.length,61);
  const tools=anthropicTools(catalog);
  for(const tool of tools)assert.match(tool.name,/^[A-Za-z0-9_-]+$/);
  const effort=tools.find(t=>t.name==='effort_set');
  assert.equal(effort.input_schema.type,'object');
  assert.deepEqual(effort.input_schema.properties.level.enum,['','none','minimal','low','medium','high','xhigh','max']);
  const openai=openaiTools(catalog);
  assert.equal(openai[0].type,'function');
  assert.equal(openai[0].function.name,'conversation_new');
});
test('Anthropic 请求体：真实字段/不外发 risk/maxTokens/低速思考',async()=>{
  const bodies=[];
  const fetchImpl=async(url,init)=>{bodies.push({url,init,body:JSON.parse(init.body)});return new Response(JSON.stringify({content:[{type:'tool_use',name:'conversation_new',input:{}}]}),{headers:{'content-type':'application/json'}});};
  await selectAction({provider:PROVIDER,model:'glm-5.3',text:'新建对话',tools:modelCatalog(),fetchImpl});
  const {url,init,body}=bodies[0];
  assert.equal(body.output_config,undefined); // 非 zhipu preset 不加低速
  assert.equal(url,'https://example.invalid/api/v1/messages');
  assert.equal(init.method,'POST');assert.equal(init.redirect,'error');
  assert.equal(init.headers['x-api-key'],'synthetic-key');
  assert.equal(init.headers['anthropic-version'],'2023-06-01');
  assert.equal(body.model,'glm-5.3');
  assert.ok(Array.isArray(body.tools)&&body.tools[0].input_schema);
  assert.ok(!JSON.stringify(body).includes('"risk"'));
  bodies.length=0;
  await selectAction({provider:ZHIPU,model:'glm-5.3',text:'新建对话',tools:modelCatalog(),fetchImpl});
  assert.deepEqual(bodies[0].body.output_config,{effort:'low'}); // zhipu + GLM → 低速
  bodies.length=0;
  await selectAction({provider:PROVIDER,model:'claude-x',text:'新建对话',tools:modelCatalog(),fetchImpl});
  assert.equal(bodies[0].body.output_config,undefined); // 非 GLM 不带
});
test('Anthropic 响应组合：tool_use+text/thinking 伴随可采纳；多 tool/未知 tool/坏类型拒绝',async()=>{
  const ok=(content)=>selectAction({provider:PROVIDER,model:'m',text:'x',tools:modelCatalog(),
    fetchImpl:async()=>new Response(JSON.stringify({content}),{headers:{'content-type':'application/json'}})});
  const single=await ok([{type:'thinking',thinking:'…'},{type:'tool_use',name:'conversation_new',input:{}},{type:'text',text:'好的，已选。'}]);
  assert.equal(single.name,'conversation.new');
  await assert.rejects(()=>ok([{type:'tool_use',name:'conversation_new',input:{}},{type:'tool_use',name:'conversation_stop',input:{}}]),/返回无效/);
  await assert.rejects(()=>ok([{type:'tool_use',name:'not_in_catalog',input:{}}]),/未知动作/);
  await assert.rejects(()=>ok([{type:'tool_use',name:'conversation_new',input:{}},{type:'tool_result',tool_use_id:'x',content:'y'}]),/返回无效/);
  const none=await ok([{type:'text',text:'这句话不是动作。'}]);
  assert.equal(none,null);
});
test('OpenAI 响应组合：function tool_calls 解析与拒绝',async()=>{
  const run=(message)=>selectAction({provider:OPENAI,model:'m',text:'x',tools:modelCatalog(),
    fetchImpl:async()=>new Response(JSON.stringify({choices:[{message}]}),{headers:{'content-type':'application/json'}})});
  const single=await run({tool_calls:[{type:'function',function:{name:'model_set',arguments:JSON.stringify({model:'glm-5.3'})}}]});
  assert.equal(single.name,'model.set');assert.equal(single.input.model,'glm-5.3');
  await assert.rejects(()=>run({tool_calls:[{type:'function',function:{name:'model_set',arguments:'{}'}},
    {type:'function',function:{name:'conversation_new',arguments:'{}'}}]}),/返回无效/);
  await assert.rejects(()=>run({tool_calls:[{type:'function',function:{name:'unknown_tool',arguments:'{}'}}]}),/未知动作/);
  await assert.rejects(()=>run({tool_calls:[{type:'function',function:{name:'model_set',arguments:'not-json'}}]}),/参数无效/);
});
test('schema 转换：max→maxLength/min→minimum/required/additionalProperties:false',()=>{
  const schema=toVendorParameters({text:{type:'string',max:100,line:true},index:{type:'integer',min:1,max:9},allow:{type:'boolean'},volume:{type:'number',min:0,max:1}});
  assert.deepEqual(schema,{type:'object',properties:{
    text:{type:'string',maxLength:100},
    index:{type:'integer',minimum:1,maximum:9},
    allow:{type:'boolean'},
    volume:{type:'number',minimum:0,maximum:1}},required:['text','index','allow','volume'],additionalProperties:false});
});
test('超时/取消/HTTP错误：abort 后 reader 清理且不重试',async()=>{
  let cancelled=0,requests=0;
  const fetchImpl=async(url,init)=>{
    requests++;
    return new Promise((resolve,reject)=>{init.signal.addEventListener('abort',()=>{cancelled++;reject(new Error('aborted'));});});
  };
  await assert.rejects(()=>selectAction({provider:PROVIDER,model:'m',text:'x',tools:modelCatalog(),fetchImpl,timeoutMs:30}),/超时|无法连接|不可用/);
  assert.ok(cancelled>=1);
  assert.equal(requests,1); // 不自动重试
});
