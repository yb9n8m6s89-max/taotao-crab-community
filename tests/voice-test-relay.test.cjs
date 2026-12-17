'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {createRelay}=require('../scripts/voice-test-relay.cjs');
const BASE=(process.env.CD_TEST_TMP || require('node:os').tmpdir()),LOCAL='synthetic-local-token',UPSTREAM='synthetic-upstream-token';
const input=()=>({model:'fixture-chat',max_tokens:2000,messages:[{role:'user',content:'合成聊天内容'}],stream:true});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});promise.catch(()=>{});return {promise,resolve,reject};};
async function until(fn){for(let i=0;i<200;i++){if(fn())return;await new Promise(r=>setTimeout(r,5));}assert.fail('Synthetic relay did not reach expected state');}
async function fixture(t,overrides={}){
  const directory=fs.mkdtempSync(path.join(BASE,'voice-test-relay-')),ledgerPath=path.join(directory,'ledger.json'),servers=[];
  const options={routePath:'/v1/messages',upstreamUrl:'https://api.example.invalid/v1/messages',localToken:LOCAL,upstreamToken:UPSTREAM,models:['fixture-chat'],ledgerPath,limit:8,fetchImpl:async()=>new Response('{"ok":true}',{headers:{'Content-Type':'application/json'}}),...overrides};
  async function open(){const server=createRelay(options);servers.push(server);await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});return {server,port:server.address().port};}
  t.after(async()=>{for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}fs.rmSync(directory,{recursive:true,force:true});});
  return {...await open(),directory,ledgerPath,options,open,ledger:()=>JSON.parse(fs.readFileSync(ledgerPath,'utf8'))};
}
function request(f,{method='POST',route='/v1/messages',headers={},body=input()}={}){
  return new Promise((resolve,reject)=>{
    const values={'Content-Type':'application/json','x-api-key':LOCAL,...headers};for(const key of Object.keys(values))if(values[key]===undefined)delete values[key];
    const req=http.request({host:'127.0.0.1',port:f.port,path:route,method,headers:values},res=>{const chunks=[];res.on('data',b=>chunks.push(b));const finish=aborted=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString('utf8'),aborted});res.on('end',()=>finish(false));res.on('aborted',()=>finish(true));res.on('error',()=>finish(true));});
    req.on('error',reject);req.end(typeof body==='string'||Buffer.isBuffer(body)?body:JSON.stringify(body));
  });
}
test('creates a private numeric ledger and a zero authorization budget never invokes upstream',async t=>{
  let calls=0;const f=await fixture(t,{limit:0,fetchImpl:async()=>{calls++;throw Error('unexpected');}});assert.deepEqual(f.ledger(),{limit:0,used:0});assert.equal(fs.statSync(f.ledgerPath).mode&0o777,0o600);
  assert.equal((await request(f)).status,429);assert.equal(calls,0);assert.deepEqual(fs.readdirSync(f.directory),['ledger.json']);
});
test('auth, exact path, Origin and method failures do not consume quota',async t=>{
  let calls=0;const f=await fixture(t,{fetchImpl:async()=>{calls++;throw Error('unexpected');}});
  for(const [options,status]of [[{headers:{'x-api-key':'wrong'}},401],[{headers:{'x-api-key':undefined}},401],[{route:'/v1/messages?x=1'},404],[{route:'/v1/messages/'},404],[{route:'/v1/%6dessages'},404],[{method:'GET'},405],[{headers:{Origin:'null'}},403],[{headers:{Origin:''}},403],[{headers:{'x-api-key':LOCAL,Authorization:'Bearer '+LOCAL}},401]])assert.equal((await request(f,options)).status,status);
  assert.equal(calls,0);assert.equal(f.ledger().used,0);
});
test('only approved text chat models and token limits are forwarded',async t=>{
  let calls=0;const f=await fixture(t,{fetchImpl:async()=>{calls++;return new Response('ok');}});
  for(const patch of [{model:'other'},{max_tokens:0},{max_tokens:3001},{max_tokens:1.2},{tools:[]},{tool_choice:{type:'auto'}},{messages:[{role:'user',content:[{type:'tool_result',tool_use_id:'x',content:'x'}]}]},{messages:[{role:'system',content:'x'}]},{messages:[]},{stream:'true'}])assert.equal((await request(f,{body:{...input(),...patch}})).status,400);
  assert.equal((await request(f,{body:'{'})).status,400);assert.equal((await request(f,{headers:{'Content-Type':'text/plain'}})).status,415);assert.equal(calls,0);assert.equal(f.ledger().used,0);
});
test('accepts either local auth form and forwards only fixed Bearer credentials with the original token budget',async t=>{
  const seen=[];const f=await fixture(t,{fetchImpl:async(url,init)=>{seen.push({url,init});return new Response('ok');}});
  for(const headers of [{},{'x-api-key':undefined,Authorization:'Bearer '+LOCAL,'X-Untrusted':'not-forwarded'}])assert.equal((await request(f,{headers,body:{...input(),max_tokens:3000,system:'合成系统提示'}})).status,200);
  assert.equal(seen.length,2);for(const {url,init}of seen){assert.equal(url,f.options.upstreamUrl);assert.equal(init.method,'POST');assert.equal(init.redirect,'error');assert.equal(init.headers.Authorization,'Bearer '+UPSTREAM);assert.equal(init.headers['anthropic-version'],'2023-06-01');assert.equal(init.headers['x-api-key'],undefined);assert.equal(init.headers['X-Untrusted'],undefined);assert.equal(JSON.parse(init.body).max_tokens,3000);assert.ok(init.signal instanceof AbortSignal);}
  assert.equal(f.ledger().used,2);
});
test('failed upstream requests remain charged and never expose upstream bodies or thrown details',async t=>{
  let calls=0;const secret='synthetic-private-upstream-detail';const f=await fixture(t,{fetchImpl:async()=>{if(++calls===1)return new Response(secret+UPSTREAM,{status:401});throw Error(secret+UPSTREAM);}});
  for(let i=0;i<2;i++){const result=await request(f);assert.equal(result.status,502);assert.doesNotMatch(result.body,/synthetic-private|synthetic-upstream|example\.invalid/);}assert.equal(f.ledger().used,2);
});
test('supports the real low-effort streaming chat and nonstreaming summary shapes without widening output settings',async t=>{
  const bodies=[];const f=await fixture(t,{fetchImpl:async(_url,init)=>{bodies.push(JSON.parse(init.body));return new Response('ok');}});
  for(const [stream,max_tokens]of [[true,2000],[false,3000]]){const body={...input(),stream,max_tokens,output_config:{effort:'low'}};assert.equal((await request(f,{body})).status,200);assert.deepEqual(bodies.at(-1),body);}
  for(const output_config of [{effort:'high'},{effort:'low',extra:true},{},null])assert.equal((await request(f,{body:{...input(),output_config}})).status,400);assert.equal(bodies.length,2);assert.equal(f.ledger().used,2);
});
test('concurrent requests reserve before fetch and cannot exceed one shared ledger budget',async t=>{
  const gate=deferred();let calls=0;const f=await fixture(t,{limit:3,fetchImpl:async()=>{calls++;await gate.promise;return new Response('ok');}}),second=await f.open();
  const all=Promise.all(Array.from({length:10},(_,i)=>request(i%2?second:f)));await until(()=>calls===3);assert.equal(f.ledger().used,3);gate.resolve();const results=await all;
  assert.equal(results.filter(r=>r.status===200).length,3);assert.equal(results.filter(r=>r.status===429).length,7);assert.equal(calls,3);assert.deepEqual(fs.readdirSync(f.directory),['ledger.json']);
});
test('reconstructed servers retain previous charges',async t=>{
  const f=await fixture(t,{limit:2});assert.equal((await request(f)).status,200);await new Promise(resolve=>f.server.close(resolve));const second=await f.open();assert.equal((await request(second)).status,200);assert.equal((await request(second)).status,429);assert.equal(f.ledger().used,2);
});
test('an explicit unlimited ledger still persists every charge across reconstruction',async t=>{
  const f=await fixture(t,{limit:null});assert.deepEqual(f.ledger(),{limit:null,used:0});assert.equal((await request(f)).status,200);await new Promise(resolve=>f.server.close(resolve));const second=await f.open();assert.equal((await request(second)).status,200);assert.deepEqual(f.ledger(),{limit:null,used:2});assert.throws(()=>createRelay({...f.options,limit:undefined}));assert.throws(()=>createRelay({...f.options,limit:100}));assert.deepEqual(f.ledger(),{limit:null,used:2});
});
test('corrupt, changed-limit and nonnumeric ledgers are rejected without backup fallback or reset',async t=>{
  let calls=0;const f=await fixture(t,{fetchImpl:async()=>{calls++;return new Response('ok');}});fs.writeFileSync(f.ledgerPath+'.bak',JSON.stringify({limit:8,used:0}),{mode:0o600});
  for(const bad of ['{','null',JSON.stringify({limit:7,used:0}),JSON.stringify({limit:8,used:'0'}),JSON.stringify({limit:8,used:9}),JSON.stringify({limit:8,used:0,extra:true})]){
    fs.writeFileSync(f.ledgerPath,bad,{mode:0o600});assert.throws(()=>createRelay(f.options));assert.equal((await request(f)).status,503);assert.equal(fs.readFileSync(f.ledgerPath,'utf8'),bad);
  }assert.equal(calls,0);
});
test('a held ledger lock fails closed without charging or contacting upstream',async t=>{
  let calls=0;const f=await fixture(t,{fetchImpl:async()=>{calls++;return new Response('ok');}});fs.writeFileSync(f.ledgerPath+'.lock','fixture-owned',{mode:0o600});assert.equal((await request(f)).status,503);assert.equal(calls,0);assert.equal(f.ledger().used,0);assert.equal(fs.readFileSync(f.ledgerPath+'.lock','utf8'),'fixture-owned');
});
test('oversized request bodies are rejected before reserving quota',async t=>{
  const f=await fixture(t,{maxBodyBytes:256});const r=await request(f,{body:'x'.repeat(257)});assert.equal(r.status,413);assert.equal(f.ledger().used,0);
});
test('SSE bytes and Content-Type pass through but upstream cookies and other headers do not',async t=>{
  const chunks=['event: message_start\ndata: {"type":"message_start"}\n\n','event: message_stop\ndata: {"type":"message_stop"}\n\n'];
  const f=await fixture(t,{fetchImpl:async()=>new Response(new ReadableStream({start(c){for(const text of chunks)c.enqueue(Buffer.from(text));c.close();}}),{headers:{'Content-Type':'text/event-stream; charset=utf-8','Set-Cookie':'secret-cookie','X-Upstream':'private'}})});
  const r=await request(f);assert.equal(r.status,200);assert.equal(r.body,chunks.join(''));assert.equal(r.headers['content-type'],'text/event-stream; charset=utf-8');assert.equal(r.headers['set-cookie'],undefined);assert.equal(r.headers['x-upstream'],undefined);assert.equal(f.ledger().used,1);
});
test('response overflow cancels the upstream and returns only a safe error',async t=>{
  let signal,cancelled=false;const f=await fixture(t,{fetchImpl:async(_url,init)=>{signal=init.signal;return new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(4*1024*1024+1));},cancel(){cancelled=true;}}));}});
  const r=await request(f);assert.equal(r.status,502);assert.equal(signal.aborted,true);await until(()=>cancelled);assert.ok(r.body.length<1024);assert.equal(f.ledger().used,1);
});
test('client disconnect aborts an in-flight upstream call but does not refund its reservation',async t=>{
  let signal;const f=await fixture(t,{fetchImpl:(_url,init)=>{signal=init.signal;return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('synthetic-secret-error')),{once:true}));}});
  const req=http.request({host:'127.0.0.1',port:f.port,path:'/v1/messages',method:'POST',headers:{'Content-Type':'application/json','x-api-key':LOCAL}});req.on('error',()=>{});req.end(JSON.stringify(input()));await until(()=>signal);req.destroy();await until(()=>signal.aborted);assert.equal(f.ledger().used,1);
});
test('total deadline includes a stalled upstream response body and releases its reader',async t=>{
  let signal,cancelled=false;const f=await fixture(t,{timeoutMs:60,fetchImpl:async(_url,init)=>{signal=init.signal;return new Response(new ReadableStream({cancel(){cancelled=true;}}));}});
  const r=await request(f);assert.equal(r.status,504);assert.equal(signal.aborted,true);await until(()=>cancelled);assert.equal(f.ledger().used,1);
});
test('deadline also covers upload bodies and does not charge unfinished input',async t=>{
  const f=await fixture(t,{timeoutMs:60});const result=await new Promise((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port:f.port,path:'/v1/messages',method:'POST',headers:{'Content-Type':'application/json','x-api-key':LOCAL,'Content-Length':'1000'}},res=>{res.resume();res.on('end',()=>{req.destroy();resolve(res.statusCode);});});req.on('error',reject);req.write('{');});
  assert.equal(result,504);assert.equal(f.ledger().used,0);
});
test('a late fetch response after timeout is cancelled and cannot revive the response',async t=>{
  const pending=deferred();let cancelled=false;const f=await fixture(t,{timeoutMs:60,fetchImpl:()=>pending.promise});const r=await request(f);assert.equal(r.status,504);pending.resolve(new Response(new ReadableStream({cancel(){cancelled=true;}})));await until(()=>cancelled);assert.equal(f.ledger().used,1);
});
test('configuration rejects non-HTTPS upstream, credentials in URLs and invalid limits before creating a ledger',async t=>{
  const f=await fixture(t);for(const patch of [{upstreamUrl:'http://example.invalid'},{upstreamUrl:'https://synthetic:secret@example.invalid/'},{upstreamUrl:'https://example.invalid/#fragment'},{routePath:'/v1/messages?x=1'},{limit:-1},{limit:101},{localToken:''},{models:[]}])assert.throws(()=>createRelay({...f.options,...patch}));assert.equal(f.ledger().used,0);
});
