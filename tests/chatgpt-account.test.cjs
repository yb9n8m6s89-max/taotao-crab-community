'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {createChatGPTAccount,PLAN_ID,quotaWindows} = require('../src/chatgpt-account');
const {startProxy} = require('../src/helpers/proxy');
const {planRequest} = require('../src/chatgpt-transport');

const sse = (events,headers={})=>new Response(events.map(e=>'data: '+JSON.stringify(e)+'\r\n\r\n').join(''),{headers:{'content-type':'text/event-stream',...headers}});
const textMessage = {type:'message',role:'assistant',content:[{type:'output_text',text:'done'}]};

test('stub client starts disconnected and refuses sign-in cleanly', async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'crab-account-stub-'));
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}));
  const shell={openExternal:async()=>{throw Error('unexpected browser open');}};
  const safeStorage={
    isEncryptionAvailable:()=>{throw Error('unexpected keychain probe');},
    encryptString:()=>{throw Error('unexpected encrypt');},
    decryptString:()=>{throw Error('unexpected decrypt');}
  };
  const app=createChatGPTAccount({dataDir,safeStorage,shell});
  const initial=await app.action('status');
  assert.equal(initial.status,'disconnected');
  assert.equal(initial.sharing,false);
  assert.deepEqual(initial.profiles,[]);
  const attempt=await app.action('login',{expectedProfileId:null});
  assert.equal(attempt.sharing,false);
  assert.match(attempt.error,/OpenAI 非商业许可限制/);
  assert.equal(await app.provider(),null);
  await app.dispose();
});

test('Claude proxy routes tools, resumed state, vision and effort with only the launching profile', async t=>{
  let profile='account-A',sequence=0;
  const c={
    async getSession(){return {status:'connected',sharing:true,profileId:profile};},
    async listModels(){return [{slug:'fixture',displayName:'Fixture',supported_reasoning_levels:[{effort:'high'}]}];},
    async listProfiles(){return [];},
    async withSession(op,signal){return op('fixture-token',signal,profile);},cancelSignIn(){},
  };
  const fixture=async(url,init)=>{
    ++sequence;
    assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(init.headers.authorization,'Bearer fixture-token');
    const b=JSON.parse(init.body);
    assert.equal(b.stream,true);assert.equal(b.store,false);
    assert.equal(b.max_output_tokens,undefined);assert.equal(b.temperature,undefined);assert.equal(b.top_p,undefined);
    assert.equal(b.reasoning.effort,'high');
    const tool=b.tools[0].tools[0].name;
    assert.equal(b.tools[0].type,'namespace'); assert.equal(b.tools[0].name,'crab');
    assert.ok(tool.length<=64);
    assert.equal(b.input[0].role,'developer');
    if(sequence===1){
      const call={id:'fc_1',type:'function_call',namespace:'crab',name:tool,call_id:'call123',arguments:'{}'};
      const reasoning={id:'rs_1',type:'reasoning',summary:[],encrypted_content:'synthetic-cipher'};
      return sse([{type:'response.output_item.added',output_index:1,item:{...call,arguments:''}},
        {type:'response.function_call_arguments.delta',output_index:1,delta:'{}'},
        {type:'response.output_item.done',output_index:1,item:call},
        {type:'response.completed',response:{id:'one',status:'completed',output:[reasoning,call],usage:{input_tokens:2,output_tokens:5}}}],
        {'x-codex-primary-used-percent':'12.5','x-codex-primary-window-minutes':'300','x-codex-primary-reset-at':'2100000000'});
    }
    if(sequence===2){
      assert.ok(b.input.some(i=>i.type==='reasoning' && i.encrypted_content==='synthetic-cipher'));
      const fc=b.input.find(i=>i.type==='function_call');assert.equal(fc.name,tool);assert.equal(fc.namespace,'crab');
      const result=b.input.find(i=>i.type==='function_call_output');
      assert.equal(result.call_id,'call123');
      assert.ok(result.output.some(p=>p.type==='input_image' && p.image_url==='data:image/png;base64,YQ=='));
      return sse([{type:'response.output_text.delta',delta:'done'},{type:'response.completed',response:{status:'completed',output:[textMessage]}}]);
    }
    if(sequence===3)return sse([{type:'response.failed',response:{error:{code:'subscription_sharing_usage_limit_exceeded',message:'synthetic private prompt'}}}]);
    return sse([{type:'response.output_text.delta',delta:'partial'}]);
  };
  const account=createChatGPTAccount({client:c,fetchImpl:fixture});
  const proxy=await startProxy(()=>account.provider());
  t.after(()=>{proxy.server.closeAllConnections();proxy.server.close();});
  const origin='http://127.0.0.1:'+proxy.port+'/p/'+proxy.token+'/'+PLAN_ID+'/effort/high';
  const name='mcp__tool__'+'x'.repeat(80);
  const request={model:'fixture',system:'fixture system',temperature:0.4,top_p:0.2,max_tokens:128,tools:[{name,input_schema:{type:'object',properties:{}}}],messages:[{role:'user',content:'test'}],stream:true};
  const post=(body,profileSegment='/profile/account-A')=>fetch(origin+profileSegment+'/v1/messages',{method:'POST',body:JSON.stringify(body)});
  const r1=await post(request);const data=await r1.text();
  assert.equal(r1.status,200,data);assert.ok(data.includes('"name":"'+name+'"') && data.includes('"stop_reason":"tool_use"'));
  const r2=await post({...request,stream:false,messages:[...request.messages,{role:'assistant',content:[{type:'tool_use',id:'call123',name,input:{}}]},{role:'user',content:[{type:'tool_result',tool_use_id:'call123',content:[{type:'text',text:'screen'},{type:'image',source:{type:'base64',media_type:'image/png',data:'YQ=='}}]}]}]});
  const result=await r2.json();assert.equal(result.content?.[0].text,'done',JSON.stringify(result));
  assert.equal((await account.quota()).windows[0].usedPct,12.5);
  const limit=await(await post(request)).text();
  assert.ok(limit.includes('event: error') && limit.includes('此应用使用 ChatGPT 套餐已达上限') && !limit.includes('synthetic private prompt') && !limit.includes('event: message_stop'));
  assert.match((await account.quota()).notice,/已达上限/);
  const interrupted=await(await post(request)).text();
  assert.ok(interrupted.includes('event: error') && !interrupted.includes('event: message_stop'));
  assert.equal((await post(request,'')).status,409);
  profile='account-B';
  assert.equal((await post(request)).status,409);
  assert.equal(sequence,4);
  assert.equal((await account.quota()).windows,undefined);
  await account.dispose();
});

test('quota stays unknown for malformed headers and named tool choice exposes only the requested tool',()=>{
  assert.deepEqual(quotaWindows(new Headers({'x-codex-primary-used-percent':'','x-codex-secondary-used-percent':'101'})),[]);
  const {value}=planRequest({model:'fixture',input:[],tools:[{type:'function',name:'Read'},{type:'function',name:'Edit'}],tool_choice:{type:'function',name:'Edit'}});
  assert.equal(value.tool_choice,'required');assert.deepEqual(value.tools[0].tools.map(t=>t.name),['Edit']);
});

test('first launch without credentials leaves the OS keychain untouched', async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'crab-keychain-test-'));
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}));
  const probes=[];
  const safeStorage={
    isEncryptionAvailable(){probes.push('isEncryptionAvailable');return false;},
    encryptString(){probes.push('encrypt');throw Error('unexpected encryption');},
    decryptString(){probes.push('decrypt');throw Error('unexpected decryption');}
  };
  const app=createChatGPTAccount({dataDir,safeStorage});
  const fresh=await app.action('status');
  assert.deepEqual(probes,[]);
  assert.equal(fresh.status,'disconnected');
  assert.equal(fresh.error,undefined);
  assert.deepEqual(fresh.profiles,[]);
  assert.equal((await app.action('refresh')).sharing,false);
  assert.equal((await app.quota()).kind,'unsupported');
  assert.equal(await app.provider(),null);
  assert.deepEqual(probes,[]);
  await app.dispose();
});

test('quota performs a profile-scoped GET, shares in-flight refreshes, and invalidates a missing or failed catalog sample', async t=>{
  let read, release, requests=0;
  const client={
    async getSession(){return {sharing:true,profileId:'test-profile'};},
    async listModels({onHeaders}){
      requests++;
      if (release) await release;
      if (read instanceof Error) {
        onHeaders('test-profile',new Headers(read.headers));
        throw read;
      }
      onHeaders('test-profile',new Headers(read));
      return [{slug:'fixture',displayName:'Fixture'}];
    },
    async listProfiles(){return [];},cancelSignIn(){},
  };
  const account=createChatGPTAccount({client});
  t.after(()=>account.dispose());
  read={'x-codex-primary-used-percent':'100','x-codex-primary-window-minutes':'300'};
  let finish;
  release=new Promise(resolve=>{finish=resolve;});
  const calls=[account.quota(), account.quota(true), account.action('refresh')];
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests,1);
  finish();
  const [first,second,status]=await Promise.all(calls);
  assert.deepEqual(first,second);
  assert.deepEqual(second,status.quota);
  assert.equal(first.windows[0].usedPct,100);
  assert.equal((await account.quota()).updatedAt,first.updatedAt);
  assert.equal(requests,1);
  read={'x-ratelimit-remaining-tokens':'500'};
  assert.equal((await account.quota(true)).windows,undefined,'ordinary API token headers are not plan windows');
  read=Object.assign(Error('fixture-private-error-body'),{status:403,code:'chatpass_v2_scope_not_authorized'});
  const failed=await account.quota(true);
  assert.match(failed.error,/HTTP 403 · chatpass_v2_scope_not_authorized/);
  assert.ok(!JSON.stringify(failed).includes('fixture-private-error-body'));
  assert.equal((await account.quota()).error,failed.error);
  read=Object.assign(Error('quota'),{status:429,code:'subscription_sharing_usage_limit_exceeded',headers:{'x-codex-secondary-used-percent':'92'}});
  const limited=await account.quota(true);
  assert.deepEqual(limited.windows,[{label:'次要额度',usedPct:92}]);
  assert.match(limited.notice,/已达上限/);
  read={'x-codex-secondary-used-percent':'88'};
  assert.equal((await account.quota(true)).notice,undefined);
  read={};
  const recovered=await account.quota(true);
  assert.equal(recovered.error,undefined);
  assert.equal(recovered.kind,'unsupported');
  assert.equal(recovered.consoleUrl,'https://chatgpt.com/settings/usage');
});

test('account quota observes only its own default Responses meter, expires at reset or sample age, and preserves model output', async t=>{
  const now=Date.now();
  let clock=now;
  t.mock.method(Date,'now',()=>clock);
  const events=[
    {type:'codex.rate_limits',rate_limits:{primary:{used_percent:12.5,window_minutes:300,reset_at:Math.floor(now/1000)+2},secondary:{used_percent:0,window_minutes:10080}}},
    {type:'codex.rate_limits',metered_limit_name:'some-other-model',rate_limits:{primary:{used_percent:100,window_minutes:300}}},
    {type:'codex.rate_limits',rate_limits:{primary:{used_percent:null},secondary:{used_percent:'95'}}},
    {type:'response.completed',response:{status:'completed',output:[textMessage]}}
  ];
  const client={
    async getSession(){return {sharing:true,profileId:'P'};},
    async listModels(){return [{slug:'fixture',displayName:'Fixture'}];},
    async withSession(op,signal){return op('synthetic-token',signal,'P');},
    cancelSignIn(){},
  };
  const account=createChatGPTAccount({client,fetchImpl:async(url,init)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(init.method,'POST');
    return sse(events);
  }});
  t.after(()=>account.dispose());
  const p=await account.provider();
  const reply=await p.chatgptRequest({model:'fixture',input:[]},new AbortController().signal,false);
  assert.deepEqual((await reply.json()).output,[textMessage]);
  const measured=await account.quota(true);
  assert.deepEqual(measured.windows.map(w=>w.usedPct),[12.5,0]);
  clock+=3000;
  const afterReset=await account.quota();
  assert.deepEqual(afterReset.windows,[{label:'7 天',usedPct:0}]);
  assert.equal(afterReset.updatedAt,measured.updatedAt);
  clock+=300000;
  assert.equal((await account.quota()).kind,'unsupported');
});

test('quota discards late model results across an account switch', async t=>{
  let profile='A', release, started;
  const pending=new Promise(resolve=>{started=resolve;});
  const client={
    async getSession(){return {sharing:true,profileId:profile};},
    async listModels({onHeaders}){
      const id=profile;
      if(id==='A'){started();await new Promise(resolve=>{release=resolve;});}
      onHeaders(id,new Headers({'x-codex-primary-used-percent':id==='A'?'99':'1'}));
      return [{slug:'fixture',displayName:'Fixture'}];
    },
    async selectProfile(id){profile=id;},
    async listProfiles(){return [];},cancelSignIn(){},
  };
  const account=createChatGPTAccount({client});
  t.after(()=>account.dispose());
  const old=account.quota();
  await pending;
  const b=await account.action('select',{expectedProfileId:'A',profileId:'B'});
  release();
  assert.equal(b.profileId,'B');
  assert.equal((await old).windows[0].usedPct,1);
  assert.equal((await account.quota()).windows[0].usedPct,1);
});
