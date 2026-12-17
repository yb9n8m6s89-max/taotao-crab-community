'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {chatCompletion}=require('../src/helpers/chat-client');
const fixtureKey='fixture-chat-secret-not-a-real-key';
function response(value,status=200){return new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});}
function provider(extra={}){return {protocol:'openai',baseUrl:'https://example.invalid/v1/',apiKey:fixtureKey,...extra};}
test('shared chat client preserves OpenAI system/user payload and normalized usage',async()=>{
  let seen;
  const result=await chatCompletion({provider:provider(),model:'fixture-chat',prompt:'hello',system:'brief',maxTokens:32,fetchImpl:async(url,opts)=>{seen={url,opts};return response({choices:[{message:{content:[{type:'text',text:'OK'}]}}],usage:{prompt_tokens:4,completion_tokens:2}});}});
  assert.equal(seen.url,'https://example.invalid/v1/chat/completions');assert.equal(seen.opts.headers.Authorization,'Bearer '+fixtureKey);assert.equal(seen.opts.redirect,'error');
  assert.deepEqual(JSON.parse(seen.opts.body),{model:'fixture-chat',messages:[{role:'system',content:'brief'},{role:'user',content:'hello'}],max_tokens:32,stream:false});
  assert.deepEqual(result,{text:'OK',usage:{input:4,output:2}});
});
test('Anthropic strips only final /v1 and uses explicitly configured x-api-key',async()=>{
  let seen;const result=await chatCompletion({provider:provider({protocol:'anthropic',baseUrl:'https://example.invalid/anthropic/v1/',anthropicAuth:'api-key'}),model:'fixture',prompt:'hi',fetchImpl:async(url,opts)=>{seen={url,opts};return response({content:[{type:'thinking',thinking:'private'},{type:'text',text:'answer'}],usage:{input_tokens:5,output_tokens:3}});}});
  assert.equal(seen.url,'https://example.invalid/anthropic/v1/messages');assert.equal(seen.opts.headers['x-api-key'],fixtureKey);assert.equal(seen.opts.headers.Authorization,undefined);assert.equal(JSON.parse(seen.opts.body).max_tokens,8192);assert.deepEqual(result,{text:'answer',usage:{input:5,output:3}});
});
test('known Anthropic Bearer provider matches native CLI auth, legacy custom retains x-api-key',async()=>{
  for(const [p,header] of [[provider({protocol:'anthropic',baseUrl:'https://api.deepseek.com/anthropic'}),'Authorization'],[provider({protocol:'anthropic'}),'x-api-key']]){
    let headers;await chatCompletion({provider:p,model:'fixture',prompt:'hi',fetchImpl:async(url,opts)=>{headers=opts.headers;return response({content:[]});}});
    assert.equal(headers[header],header==='Authorization'?'Bearer '+fixtureKey:fixtureKey);
  }
});
test('upstream failures never expose response bodies, keys, request URLs or transport messages',async()=>{
  for(const fetchImpl of [async()=>response({error:fixtureKey},401),async()=>{throw new Error('connection failed '+fixtureKey);},async()=>new Response('not json '+fixtureKey)]){
    await assert.rejects(chatCompletion({provider:provider(),model:'fixture',prompt:'hi',fetchImpl}),e=>!e.message.includes(fixtureKey)&&!e.message.includes('example.invalid'));
  }
});
test('response size bound cancels the upstream stream',async()=>{
  let canceled=false;const body=new ReadableStream({pull(c){c.enqueue(new TextEncoder().encode('x'.repeat(80)));},cancel(){canceled=true;}});
  await assert.rejects(chatCompletion({provider:provider(),model:'fixture',prompt:'hi',maxResponseBytes:100,fetchImpl:async()=>new Response(body)}),/过大/);assert.equal(canceled,true);
});
test('timeout covers waiting for the body, cancellation is propagated',async()=>{
  const fetchImpl=async(_url,{signal})=>new Response(new ReadableStream({start(c){signal.addEventListener('abort',()=>c.error(new Error('aborted '+fixtureKey)),{once:true});}}));
  await assert.rejects(chatCompletion({provider:provider(),model:'fixture',prompt:'hi',timeoutMs:20,fetchImpl}),/超时/);
  const controller=new AbortController();controller.abort();let called=false;
  await assert.rejects(chatCompletion({provider:provider(),model:'fixture',prompt:'hi',signal:controller.signal,fetchImpl:async()=>{called=true;return response({});}}),/取消/);assert.equal(called,false);
});
test('invalid provider URL and invalid prompt fail before any request',async()=>{
  let called=false;for(const input of [{provider:provider({baseUrl:'file:///etc/passwd'}),prompt:'hello'},{provider:provider(),prompt:{text:'hello'}}]){
    await assert.rejects(chatCompletion({...input,model:'fixture',fetchImpl:async()=>{called=true;return response({});}}));
  }assert.equal(called,false);
});

test('reasoning-only output reports the provider token limit without exposing reasoning', async()=>{
  for(const [protocol,body] of [
    ['anthropic',{content:[{type:'thinking',thinking:'private'}],stop_reason:'max_tokens'}],
    ['openai',{choices:[{message:{content:'',reasoning_content:'private'},finish_reason:'length'}]}],
  ]){
    const result=await chatCompletion({provider:provider({protocol}),model:'fixture',prompt:'x',fetchImpl:async()=>response(body)});
    assert.deepEqual(result,{text:'',limitReached:true});
  }
});
