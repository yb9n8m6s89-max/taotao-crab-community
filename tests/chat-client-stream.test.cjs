'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {chatCompletion}=require('../src/helpers/chat-client');
const secret='fixture-only-stream-secret';
const provider=protocol=>({protocol,baseUrl:'https://fixture.invalid/v1',apiKey:secret});
const json=value=>new Response(JSON.stringify(value));
const oa=text=>'data: '+JSON.stringify({choices:[{index:0,delta:{content:text},finish_reason:null}]})+'\n\n';
const event=(name,value)=>'event: '+name+'\ndata: '+JSON.stringify(value)+'\n\n';
const done='data: [DONE]\n\n';
const messages=[{role:'user',content:'你好'},{role:'assistant',content:'你好！'},{role:'user',content:'继续'}];
function stream(chunks,{open=false,fail=false}={}){
  let canceled=false,index=0;
  const body=new ReadableStream({pull(c){if(index<chunks.length)c.enqueue(Buffer.from(chunks[index++]));else if(fail)c.error(new Error(secret+' https://fixture.invalid/private'));else if(!open)c.close();},cancel(){canceled=true;}});
  return {response:new Response(body),canceled:()=>canceled};
}
const invoke=(overrides={})=>chatCompletion({provider:provider('openai'),model:'fixture',prompt:'hello',onText:()=>{},...overrides});
const safeError=e=>{assert.doesNotMatch(e.message,/fixture|secret|https?:|private/);assert.match(e.message,/[\u4e00-\u9fff]/);return true;};

for(const protocol of ['openai','anthropic'])test(protocol+' multi-turn messages preserve history and non-stream payload',async()=>{
  let body;const result=await chatCompletion({provider:provider(protocol),model:'fixture',messages,system:'brief',fetchImpl:async(_url,opts)=>{body=JSON.parse(opts.body);return json(protocol==='openai'?{choices:[{message:{content:'ok'}}]}:{content:[{type:'text',text:'ok'}]});}});
  assert.deepEqual(body.messages,protocol==='openai'?[{role:'system',content:'brief'},...messages]:messages);
  assert.equal(body.stream,protocol==='openai'?false:undefined);assert.equal(result.text,'ok');
});

test('invalid histories and callback options reject before contacting a provider',async()=>{
  let calls=0;
  for(const input of [{messages:[]},{messages:null},{messages:'history'},{messages:[{role:'system',content:'bad'}]},{messages:[null]},{messages:[{role:'user',content:2}]},{messages:[{role:'tool',content:'bad'}]},{onText:true},{includeStreamUsage:'yes'}]){
    await assert.rejects(chatCompletion({provider:provider('openai'),model:'fixture',...input,fetchImpl:async()=>{calls++;return json({});}}),safeError);
  }
  assert.equal(calls,0);
});

test('history count and UTF-8 byte limits accept exact boundaries and reject excess without truncating',async()=>{
  const accepted=[Array.from({length:40},()=>({role:'user',content:'x'})),[{role:'user',content:'x'.repeat(128*1024)}],Array.from({length:4},()=>({role:'user',content:'x'.repeat(128*1024)}))];
  for(const history of accepted){let sent;await chatCompletion({provider:provider('openai'),model:'fixture',messages:history,fetchImpl:async(_u,o)=>{sent=JSON.parse(o.body).messages;return json({choices:[]});}});assert.deepEqual(sent,history);}
  let calls=0;
  for(const input of [{messages:Array.from({length:41},()=>({role:'user',content:'x'}))},{messages:[{role:'user',content:'x'.repeat(128*1024+1)}]},{messages:[{role:'user',content:'你'.repeat(43691)}]},{messages:[...accepted[2],{role:'user',content:'x'}]},{messages:accepted[2],system:'x'},{prompt:'x'.repeat(128*1024+1)},{prompt:'hi',system:'x'.repeat(128*1024+1)}]){
    await assert.rejects(chatCompletion({provider:provider('openai'),model:'fixture',...input,fetchImpl:async()=>{calls++;return json({});}}),/消息.*过大|消息.*过多/);
  }assert.equal(calls,0);
});

test('OpenAI SSE survives byte-at-a-time UTF-8, CRLF, BOM and multiline data without merging choices',async()=>{
  const wire='\uFEFF: keepalive\r\nid: ignored\r\ndata: {"choices":[\r\ndata: {"index":0,"delta":{"role":"assistant","content":null}}]}\r\n\r\n'+
    oa('你好').replace(/\n/g,'\r\n')+'data: {"choices":[{"index":1,"delta":{"content":"other"}},{"index":0,"delta":{"content":"🙂"}}]}\r\n\r\n'+
    'data: {"choices":[],"usage":{"prompt_tokens":9,"completion_tokens":3,"total_tokens":12}}\r\n\r\n'+done.replace(/\n/g,'\r\n');
  const fixture=stream([...Buffer.from(wire)].map(b=>Buffer.from([b])));const seen=[];let sent;
  const result=await invoke({messages,onText:(delta,text)=>seen.push([delta,text]),fetchImpl:async(_u,o)=>{sent=JSON.parse(o.body);return fixture.response;}});
  assert.deepEqual(result,{text:'你好🙂',usage:{input:9,output:3}});assert.deepEqual(seen,[['你好','你好'],['🙂','你好🙂']]);
  assert.equal(sent.stream,true);assert.deepEqual(sent.messages,messages);assert.equal(sent.stream_options,undefined);
});

test('OpenAI usage request is opt-in and Anthropic never receives stream_options',async()=>{
  for(const protocol of ['openai','anthropic']){
    let sent;await invoke({provider:provider(protocol),includeStreamUsage:true,fetchImpl:async(_u,o)=>{sent=JSON.parse(o.body);return stream([protocol==='openai'?done:event('message_stop',{type:'message_stop'})]).response;}});
    assert.deepEqual(sent.stream_options,protocol==='openai'?{include_usage:true}:undefined);
  }
});

test('Anthropic streams only text deltas and replaces cumulative usage',async()=>{
  const wire=event('message_start',{type:'message_start',message:{id:'fixture',role:'assistant',content:[],usage:{input_tokens:8,output_tokens:1}}})+
    event('content_block_start',{type:'content_block_start',index:0,content_block:{type:'text',text:''}})+
    event('content_block_delta',{type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'never expose'}})+
    event('content_block_delta',{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'一'}})+
    event('ping',{type:'ping'})+event('future_event',{type:'future_event',private:secret})+
    event('content_block_delta',{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'二'}})+
    event('content_block_stop',{type:'content_block_stop',index:0})+
    event('message_delta',{type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:4}})+event('message_stop',{type:'message_stop'});
  const chunks=[];const bytes=Buffer.from(wire.replace(/\n/g,'\r'));for(let i=0;i<bytes.length;i+=7)chunks.push(bytes.subarray(i,i+7));
  const fixture=stream(chunks);const seen=[];let sent;
  const result=await invoke({provider:provider('anthropic'),onText:(delta,text)=>seen.push([delta,text]),fetchImpl:async(_u,o)=>{sent=JSON.parse(o.body);return fixture.response;}});
  assert.equal(sent.stream,true);assert.equal(sent.max_tokens,8192);assert.deepEqual(result,{text:'一二',usage:{input:8,output:4}});assert.deepEqual(seen,[['一','一'],['二','一二']]);
});

test('usage is omitted when absent, invalid token counts are not fabricated',async()=>{
  for(const usage of [undefined,null,{}, {prompt_tokens:-1,completion_tokens:secret},{prompt_tokens:NaN,completion_tokens:1.5}]){
    const result=await invoke({fetchImpl:async()=>stream(['data: '+JSON.stringify({choices:[],usage})+'\n\n'+done]).response});assert.deepEqual(result,{text:''});
  }
  assert.deepEqual(await invoke({fetchImpl:async()=>stream(['data: {"choices":[],"usage":{"prompt_tokens":0}}\n\n'+done]).response}),{text:'',usage:{input:0}});
});

test('explicit completion marker closes a still-open reader and ignores later text',async()=>{
  const fixture=stream([oa('ok')+done+oa('must not emit')],{open:true});const seen=[];
  assert.deepEqual(await invoke({onText:t=>seen.push(t),fetchImpl:async()=>fixture.response}),{text:'ok'});assert.deepEqual(seen,['ok']);assert.equal(fixture.canceled(),true);
});

test('EOF and finish_reason or block_stop cannot substitute for the protocol end marker',async()=>{
  for(const [protocol,wire] of [['openai',oa('partial')],['openai','data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n'],['openai','data: [DONE]'],['anthropic',event('content_block_stop',{type:'content_block_stop',index:0})],['anthropic','event: message_stop\ndata: {"type":"message_stop"}']]){
    await assert.rejects(invoke({provider:provider(protocol),fetchImpl:async()=>stream([wire]).response}),/未完整结束/);
  }
});

test('SSE bad JSON and HTTP-200 error events are safe failures that cancel the reader',async()=>{
  for(const [protocol,wire] of [['openai','data: invalid '+secret+'\n\n'],['openai','data: '+JSON.stringify({error:{message:secret,url:'https://fixture.invalid/private'}})+'\n\n'],['openai','event: error\ndata: '+secret+'\n\n'],['anthropic',event('error',{type:'error',error:{type:'overloaded_error',message:secret}})],['openai','data: null\n\n'],['openai','data: {"choices":[{"delta":{"content":123}}]}\n\n'],['anthropic',event('content_block_delta',{type:'content_block_delta',delta:{type:'text_delta',text:42}})]]){
    const fixture=stream([wire],{open:true});await assert.rejects(invoke({provider:provider(protocol),fetchImpl:async()=>fixture.response}),safeError);assert.equal(fixture.canceled(),true);
  }
});

test('SSE event byte cap includes comments and CRLF delimiters at the exact boundary',async()=>{
  const allowed=':'+ 'x'.repeat(128*1024-5)+'\r\n\r\n';
  assert.deepEqual(await invoke({fetchImpl:async()=>stream([allowed,done]).response}),{text:''});
  for(const wire of [':'+ 'x'.repeat(128*1024-4)+'\r\n\r\n','data: '+ ' '.repeat(128*1024)]){
    const fixture=stream([wire],{open:true});await assert.rejects(invoke({fetchImpl:async()=>fixture.response}),/过大/);assert.equal(fixture.canceled(),true);
  }
});

test('stream wire-byte budget counts framing and heartbeat bytes, not only returned text',async()=>{
  const fixture=stream([': heartbeats\n\n'.repeat(30)],{open:true});
  await assert.rejects(invoke({maxResponseBytes:100,fetchImpl:async()=>fixture.response}),/过大/);assert.equal(fixture.canceled(),true);
});

test('malformed UTF-8 fails safely rather than corrupting text',async()=>{
  const fixture=stream([Buffer.concat([Buffer.from('data: {"choices":[{"delta":{"content":"'),Buffer.from([0xc3,0x28]),Buffer.from('"}}]}\n\n')])],{open:true});
  await assert.rejects(invoke({fetchImpl:async()=>fixture.response}),/格式无效/);assert.equal(fixture.canceled(),true);
});

test('abort during a callback prevents every remaining delta in the same chunk',async()=>{
  const controller=new AbortController();const fixture=stream([oa('first')+oa('second')+done],{open:true});const seen=[];
  await assert.rejects(invoke({signal:controller.signal,onText:t=>{seen.push(t);controller.abort();},fetchImpl:async()=>fixture.response}),/取消/);
  assert.deepEqual(seen,['first']);assert.equal(fixture.canceled(),true);
});

test('abort closes an idle reader even when the fake transport ignores AbortSignal',async()=>{
  const controller=new AbortController();const fixture=stream([],{open:true});const pending=invoke({signal:controller.signal,fetchImpl:async()=>fixture.response,timeoutMs:1000});
  setTimeout(()=>controller.abort(),10);await assert.rejects(pending,/取消/);assert.equal(fixture.canceled(),true);
});

test('abort while awaiting headers rejects promptly and cancels a late response',async()=>{
  const controller=new AbortController();let resolveFetch;const fixture=stream([],{open:true});
  const pending=invoke({signal:controller.signal,fetchImpl:()=>new Promise(resolve=>{resolveFetch=resolve;}),timeoutMs:1000});
  controller.abort();await assert.rejects(pending,/取消/);resolveFetch(fixture.response);await new Promise(resolve=>setImmediate(resolve));assert.equal(fixture.canceled(),true);
});

test('one total deadline covers headers and body together',async()=>{
  let canceled=false;
  const pending=invoke({timeoutMs:60,fetchImpl:async()=>{await new Promise(resolve=>setTimeout(resolve,35));return new Response(new ReadableStream({start(c){setTimeout(()=>{if(!canceled){c.enqueue(Buffer.from(done));c.close();}},40);},cancel(){canceled=true;}}));}});
  await assert.rejects(pending,/超时/);assert.equal(canceled,true);
});

test('heartbeat traffic does not renew the total timeout',async()=>{
  let interval,canceled=false;
  const fixture=new Response(new ReadableStream({start(c){interval=setInterval(()=>c.enqueue(Buffer.from(': ping\n\n')),5);},cancel(){canceled=true;clearInterval(interval);}}));
  try{await assert.rejects(invoke({timeoutMs:35,fetchImpl:async()=>fixture}),/超时/);assert.equal(canceled,true);}finally{clearInterval(interval);}
});

test('buffered heartbeat microtasks cannot starve the deadline and return success',async()=>{
  const fixture=stream([':x\n\n'.repeat(150000)+done],{open:true});
  await assert.rejects(invoke({timeoutMs:1,fetchImpl:async()=>fixture.response}),/超时/);assert.equal(fixture.canceled(),true);
});

test('synchronous callback work crossing the deadline suppresses later callbacks',async()=>{
  const fixture=stream([oa('first')+oa('second')+done],{open:true});let calls=0;
  await assert.rejects(invoke({timeoutMs:10,onText:()=>{calls++;const until=performance.now()+20;while(performance.now()<until){}},fetchImpl:async()=>fixture.response}),/超时/);
  assert.equal(calls,1);assert.equal(fixture.canceled(),true);
});

test('a response arriving after a synchronously delayed fetch is canceled before a reader is acquired',async()=>{
  const fixture=stream([],{open:true});
  await assert.rejects(invoke({timeoutMs:10,fetchImpl:()=>{const until=performance.now()+20;while(performance.now()<until){}return fixture.response;}}),/超时/);
  assert.equal(fixture.canceled(),true);
});

for(const asyncCallback of [false,true])test((asyncCallback?'rejected async':'throwing sync')+' onText cancels upstream without leaking callback diagnostics',async()=>{
  const fixture=stream([oa('first')+oa('never')+done],{open:true});let calls=0;
  const fail=()=>{calls++;throw new Error(secret+' https://fixture.invalid/private');};
  await assert.rejects(invoke({onText:asyncCallback?async()=>fail():fail,fetchImpl:async()=>fixture.response}),safeError);assert.equal(calls,1);assert.equal(fixture.canceled(),true);
});

test('abort while awaiting an async callback finishes without later callbacks',async()=>{
  const controller=new AbortController();const fixture=stream([oa('first')+oa('second')+done],{open:true});let calls=0;
  const pending=invoke({signal:controller.signal,onText:()=>{calls++;setTimeout(()=>controller.abort(),5);return new Promise(()=>{});},fetchImpl:async()=>fixture.response});
  await assert.rejects(pending,/取消/);assert.equal(calls,1);assert.equal(fixture.canceled(),true);
});

test('network failure after partial text remains a fixed error, never a successful partial result',async()=>{
  await assert.rejects(invoke({fetchImpl:async()=>stream([oa('partial')],{fail:true}).response}),safeError);
});

test('HTTP failure and content-length overflow cancel unread bodies without exposing diagnostics',async()=>{
  for(const status of [401,200]){
    const fixture=stream([],{open:true});const response=new Response(fixture.response.body,{status,headers:{'content-length':status===200?'101':'10'}});
    await assert.rejects(invoke({maxResponseBytes:100,fetchImpl:async()=>response}),safeError);assert.equal(fixture.canceled(),true);
  }
});
