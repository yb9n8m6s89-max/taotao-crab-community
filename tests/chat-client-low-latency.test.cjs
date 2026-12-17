'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {chatCompletion}=require('../src/helpers/chat-client');

const zhipu={id:'fixture-zhipu',protocol:'anthropic',baseUrl:'https://open.bigmodel.cn/api/anthropic',apiKey:'synthetic-low-latency-key'};
async function request({provider=zhipu,model='glm-5.3-flash',...options}={}){
  let sent;
  const result=await chatCompletion({provider,model,prompt:'简短回答',...options,fetchImpl:async(url,init)=>{
    sent={url,headers:init.headers,body:JSON.parse(init.body)};
    return Response.json(provider.protocol==='anthropic'?{content:[{type:'text',text:'收到'}]}:{choices:[{message:{content:'收到'}}]});
  }});
  assert.equal(result.text,'收到');return sent;
}

test('explicit low latency adds documented low effort only to supported Zhipu Anthropic models',async()=>{
  for(const model of ['glm-5.3','glm-5.3[1m]','glm-5.3-flash','glm-5.3-flash[1m]']){
    const sent=await request({model,lowLatency:true});
    assert.deepEqual(sent.body.output_config,{effort:'low'},model);
    assert.equal(sent.body.thinking,undefined);assert.equal(sent.body.reasoning_effort,undefined);
    assert.equal(sent.url,'https://open.bigmodel.cn/api/anthropic/v1/messages');
    assert.equal(sent.headers.Authorization,'Bearer '+zhipu.apiKey);
  }
});

test('ordinary callers retain their original Zhipu payload unless explicitly opting in',async()=>{
  for(const option of [{},{lowLatency:false}]){
    const sent=await request(option);
    assert.deepEqual(sent.body,{model:'glm-5.3-flash',max_tokens:8192,messages:[{role:'user',content:'简短回答'}]});
  }
});

test('explicit Zhipu preset survives a local proxy without changing its URL or authentication',async()=>{
  for(const baseUrl of ['http://localhost:43210/api/anthropic','http://127.0.0.1:43210/proxy','http://[::1]:43210/proxy']){
    const sent=await request({provider:{...zhipu,id:'voice8-zhipu',presetId:'zhipu-cn',baseUrl,anthropicAuth:'api-key'},lowLatency:true});
    assert.deepEqual(sent.body.output_config,{effort:'low'});
    assert.equal(sent.url,baseUrl+'/v1/messages');assert.equal(sent.headers['x-api-key'],zhipu.apiKey);assert.equal(sent.headers.Authorization,undefined);
  }
});

test('low latency never infers Zhipu from a display name, arbitrary id, remote preset claim or another protocol/model',async()=>{
  const variants=[
    {provider:{...zhipu,id:'voice8-zhipu',name:'智谱',baseUrl:'http://localhost:43210/api/anthropic'}},
    {provider:{...zhipu,vendorId:'zhipu',quotaAdapter:'zhipu-cn',baseUrl:'https://custom.invalid/anthropic'}},
    {provider:{...zhipu,presetId:'zhipu-cn',baseUrl:'https://custom.invalid/anthropic'}},
    // 20.3 之后 http 公网一律被拒绝（由 local-models 回归单独覆盖），这里改用 https 继续验证「非智谱主机不套低延迟」。
    {provider:{...zhipu,presetId:'zhipu-cn',baseUrl:'https://localhost.evil.invalid:43210/anthropic'}},
    {provider:{...zhipu,presetId:'zhipu-cn',baseUrl:'https://192.168.1.10:43210/anthropic'}},
    {provider:{...zhipu,baseUrl:'https://api.z.ai/api/anthropic'}},
    {provider:{...zhipu,baseUrl:'https://api.deepseek.com/anthropic'}},
    {provider:{...zhipu,protocol:'openai'}},
    ...['glm-5.2','glm-5.3-flashx','glm-5.3-flash-other','claude-sonnet'].map(model=>({model})),
  ];
  for(const variant of variants){const sent=await request({...variant,lowLatency:true});assert.equal(sent.body.output_config,undefined,JSON.stringify(variant));assert.equal(sent.body.thinking,undefined);}
});

test('invalid low-latency option fails before fetch and an upstream rejection is never retried',async()=>{
  let calls=0;
  for(const lowLatency of ['true',1,null,{}])await assert.rejects(chatCompletion({provider:zhipu,model:'glm-5.3-flash',prompt:'hi',lowLatency,fetchImpl:async()=>{calls++;return Response.json({content:[]});}}),/配置或消息无效/);
  assert.equal(calls,0);
  await assert.rejects(chatCompletion({provider:zhipu,model:'glm-5.3-flash',prompt:'hi',lowLatency:true,fetchImpl:async()=>{calls++;return Response.json({error:'synthetic private error'},{status:400});}}),/HTTP 400/);
  assert.equal(calls,1);
});
