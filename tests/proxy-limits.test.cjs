'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {once}=require('node:events');
const {startProxy,UPSTREAM_ERROR_LIMIT,UPSTREAM_JSON_LIMIT}=require('../src/helpers/proxy');

const body={model:'fixture',messages:[{role:'user',content:'hi'}]};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn,label){for(let i=0;i<200;i++){if(fn())return;await sleep(5);}assert.fail(label);}
async function fixture(t,handler,options={}){
  let closed=false;
  const upstream=http.createServer(async(req,res)=>{for await(const c of req){void c;}res.on('close',()=>{closed=true;});handler(req,res);});
  upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
  const proxy=await startProxy(id=>id==='fixture'?{name:'Fixture',baseUrl:`http://127.0.0.1:${upstream.address().port}`,apiKey:'fixture-key'}:null,options);
  t.after(async()=>{proxy.server.closeAllConnections();upstream.closeAllConnections();await Promise.all([new Promise(r=>proxy.server.close(r)),new Promise(r=>upstream.close(r))]);});
  const url=`http://127.0.0.1:${proxy.port}/p/${proxy.token}/fixture/v1/messages`;
  return {closed:()=>closed,post:(payload=body)=>fetch(url,{method:'POST',body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)})};
}
function pumpError(res,prefix,chunk,limit,secret){
  let stopped=false,sent=0;
  res.on('close',()=>{stopped=true;});
  res.on('error',()=>{stopped=true;});
  res.writeHead(502,{'Content-Type':'application/json'});
  res.write(prefix+secret);
  const pump=()=>{
    if(stopped)return;
    while(sent++<limit){if(!res.write(chunk)){res.once('drain',pump);return;}}
    res.end();
  };
  pump();
}
test('F1 oversized upstream error bodies stop at 64 KiB, cancel the fetch and never reflect body or key',async t=>{
  assert.equal(UPSTREAM_ERROR_LIMIT,64*1024);
  const secret='FIXTURE-ERROR-BODY';
  const f=await fixture(t,(_req,res)=>pumpError(res,'{"error":{"message":"fixture-key "}','x'.repeat(1024),80,secret),{maxBodyBytes:1024});
  const response=await f.post();const text=await response.text();
  assert.equal(response.status,502);assert.match(text,/上游响应过大/);
  assert.doesNotMatch(text,/FIXTURE-ERROR-BODY|fixture-key|x{100}/);
  await waitFor(f.closed,'upstream connection must close after the limit is crossed');
});
test('F1 bounded upstream errors use a fixed HTTP message and never echo provider text or the key',async t=>{
  const f=await fixture(t,(_req,res)=>{res.writeHead(429,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'quota exceeded for fixture-key'}}));});
  const response=await f.post();const text=await response.text();
  assert.equal(response.status,429);assert.match(text,/Fixture 返回 HTTP 429/);
  assert.doesNotMatch(text,/quota exceeded|fixture-key|"error":\{"message"/);
});
test('F1 oversized non-stream JSON stops at the 20 MiB default, aborts and leaves the proxy usable',async t=>{
  assert.equal(UPSTREAM_JSON_LIMIT,20*1024*1024);
  const chunk=' '.repeat(64*1024);
  const f=await fixture(t,(_req,res)=>{
    let stopped=false,sent=0;res.on('close',()=>{stopped=true;});res.on('error',()=>{stopped=true;});
    res.writeHead(200,{'Content-Type':'application/json'});res.write('{"choices":[');
    const pump=()=>{if(stopped)return;while(sent++<330){if(!res.write(chunk)){res.once('drain',pump);return;}}res.end();};
    pump();
  });
  const response=await f.post();const text=await response.text();
  assert.equal(response.status,502);assert.match(text,/上游响应过大/);
  await waitFor(f.closed,'oversized JSON must abort the upstream body');
  const ok=await fixture(t,(_req,res)=>res.end(JSON.stringify({choices:[{message:{content:'ok'},finish_reason:'stop'}]})));
  const next=await ok.post();assert.equal(next.status,200);assert.equal((await next.json()).content[0].text,'ok');
});

test('G3 never-ending SSE line aborts after one MiB with a safe stream error',async t=>{
 const f=await fixture(t,(_req,res)=>{res.writeHead(200,{'Content-Type':'text/event-stream'});res.write('data: ');let stopped=false;res.on('close',()=>stopped=true);const timer=setInterval(()=>{if(stopped)return clearInterval(timer);res.write('音'.repeat(8192));},1);});
 const response=await f.post({...body,stream:true});const text=await response.text();assert.match(text,/上游响应过大/);assert.doesNotMatch(text,/音{10}/);await waitFor(f.closed,'overlong line must abort upstream');
});
test('G3 complete overlong lines also fail while many short lines and split UTF8 still stream normally',async()=>{
 const {pipeStream}=require('../src/helpers/proxy');const parts=[];const res={writeHead(){},write:s=>parts.push(s),end:s=>{if(s)parts.push(s);}};
 const bytes=Buffer.from('data: '+JSON.stringify({choices:[{delta:{content:'你好'}}]})+'\n\n');
 await pipeStream({body:new ReadableStream({start(c){for(const byte of bytes)c.enqueue(Uint8Array.of(byte));c.close();}})},res,'fixture');assert.match(parts.join(''),/你好/);
 await assert.rejects(pipeStream({body:new ReadableStream({start(c){c.enqueue(Buffer.from('x'.repeat(1024*1024+1)+'\n'));c.close();}})},res,'fixture'),{code:'UPSTREAM_TOO_LARGE'});
});

test('G6 oversized Content-Length aborts before waiting for any body data',async t=>{
 const f=await fixture(t,(_req,res)=>{res.writeHead(200,{'Content-Type':'application/json','Content-Length':UPSTREAM_JSON_LIMIT+1});res.flushHeaders();});
 const response=await f.post();assert.equal(response.status,502);assert.match(await response.text(),/上游响应过大/);await waitFor(f.closed,'declared oversized body must close');
});
test('G6 a never-settling reader cancellation cannot hold the proxy handler open',async t=>{
 const original=global.fetch;let cancelled=false,signal,released=false;
 global.fetch=(url,options)=>String(url)==='http://127.0.0.1:1/chat/completions'?(signal=options.signal,Promise.resolve({ok:true,headers:new Headers(),body:{getReader:()=>({read:async()=>({done:false,value:new Uint8Array(UPSTREAM_JSON_LIMIT+1)}),cancel:()=>{cancelled=true;return new Promise(()=>{});},releaseLock:()=>released=true})}})):original(url,options);
 const proxy=await startProxy(()=>({name:'fixture',baseUrl:'http://127.0.0.1:1',apiKey:'dummy'}));
 t.after(async()=>{global.fetch=original;proxy.server.closeAllConnections();await new Promise(r=>proxy.server.close(r));});
 const started=Date.now(),response=await original(`http://127.0.0.1:${proxy.port}/p/${proxy.token}/fixture/v1/messages`,{method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(2000)});
 assert.equal(response.status,502);assert.match(await response.text(),/上游响应过大/);assert.equal(cancelled,true);assert.equal(signal.aborted,true);assert.equal(released,true);assert.ok(Date.now()-started<1500,'cleanup must not wait forever');
});
