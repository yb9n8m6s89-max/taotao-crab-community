'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {selectTitleModel,titlePrompt,titleSecrets,generateTitleTask}=require('../src/title-model');
const fakeKey='fixture-title-key-not-real';
const provider={id:'fixture',baseUrl:'https://apihub.agnes-ai.com/v1',protocol:'openai',apiKey:fakeKey,
  models:[{id:'agnes-2.5-pro-beta',kind:'chat'},{id:'agnes-2.5-flash',kind:'chat'},{id:'agnes-3.0-flash',kind:'chat'}]};
test('C5 selects an enabled, documented low-cost configured model, never an image or unknown host',()=>{
  assert.equal(selectTitleModel({providers:[provider]}).id,'agnes-3.0-flash');
  assert.equal(selectTitleModel({providers:[provider],enabled:false}),null);
  assert.equal(selectTitleModel({providers:[{...provider,enabled:false}]}),null);
  assert.equal(selectTitleModel({providers:[{...provider,baseUrl:'https://apihub.agnes-ai.com.attacker.invalid/v1'}]}),null);
  assert.equal(selectTitleModel({providers:[{...provider,models:[{id:'agnes-3.0-flash',kind:'image'}]}]}),null);
});
test('C5 clips Unicode first-message input and redacts known keys before clipping',()=>{
  assert.equal(Array.from(titlePrompt('😀'.repeat(800))).length,500);
  assert.equal(titlePrompt('x'.repeat(490)+fakeKey,[fakeKey]).includes('fixture'),false);
  assert.equal(titlePrompt('api_key=sk-example-not-real-secret-value').includes('example'),false);
  const secrets=titleSecrets({providers:[{apiKey:fakeKey,quotaApiKey:'fixture-quota',balanceAuth:{accessKeyId:'fixture-id',secretAccessKey:'fixture-secret'}}]});
  assert.equal(secrets.includes('fixture-secret'),true);
  assert.equal(secrets.includes('fixture-quota'),true);
});
test('C5 sends only bounded first-message text, one request and no configured secrets in the body',async()=>{
  let count=0,body;
  const title=await generateTitleTask({helpers:{providers:[provider]},firstMessage:'请审查项目 '+fakeKey+'😀'.repeat(800),fetchImpl:async(_url,opts)=>{count++;body=JSON.parse(opts.body);return new Response(JSON.stringify({choices:[{message:{content:'全面代码审查'}}]}));}});
  assert.equal(count,1);assert.equal(title,'全面代码审查');assert.equal(body.messages.length,2);assert.equal(body.max_tokens,64);
  assert.ok(Array.from(body.messages[1].content).length<=500);assert.equal(JSON.stringify(body).includes(fakeKey),false);
});
test('C5 no configured supported model means no request',async()=>{
  let called=false;assert.equal(await generateTitleTask({helpers:{providers:[]},firstMessage:'hello',fetchImpl:async()=>{called=true;}}),'');assert.equal(called,false);
});
