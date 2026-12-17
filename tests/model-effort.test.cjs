'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {once} = require('node:events');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const effort = require('../src/renderer/model-effort');
const {startProxy} = require('../src/helpers/proxy');
const native = require('../src/helpers/providers');
const main = readFileSync(require.resolve('../src/main'),'utf8');
function launchFixture(provider,port,token) {
  const scope = {PLAN_ID:'chatgpt-plan',chatgptSnapshot:{},catalogProvider:()=>provider,
    providerIdFromModel:()=>provider.id,providerUsable:()=>true,providerCatalog:native,
    ensureProxy:async()=>({port,token}),modelEffort:effort};
  vm.runInNewContext(main.slice(main.indexOf('async function externalModelEnv('),main.indexOf('\nfunction helpersActive(')),scope);
  return scope.externalModelEnv;
}
test('known levels, model catalog and custom override distinguish actual effort from aliases',()=>{
  const ds = {baseUrl:'https://api.deepseek.com/anthropic',protocol:'anthropic'};
  assert.deepEqual(effort.supported(ds,'deepseek-flash[1m]'),['none','low','high','max']);
  assert.deepEqual(effort.apply(ds,'deepseek-flash','none',{}),{thinking:{type:'disabled'}});
  assert.throws(()=>effort.apply(ds,'deepseek-flash','medium',{}));
  assert.deepEqual(effort.supported({baseUrl:'https://api.openai.com/v1'},'gpt-5.4-pro'),['medium','high','xhigh']);
  assert.deepEqual(effort.supported({baseUrl:'https://example.test'},'gpt-5.4-pro'),[]);
  assert.deepEqual(effort.supported({chatgptPlan:true},{id:'gpt-6-astra',supported_reasoning_levels:[{effort:'low'},{effort:'none'},{effort:'invalid'}]}),['none','low']);
  assert.deepEqual(effort.supported({baseUrl:'https://open.bigmodel.cn/api/anthropic'},'glm-5.3[1m]'),['low','high','max']);
  assert.deepEqual(effort.supported(null,'claude-haiku-4-5-20251001'),[]);
  assert.deepEqual(effort.supported(null,'claude-opus-4-6'),['low','medium','high','max']);
});
test('per-model changes migrate the original CLI selection, survive serialization and reject unsupported writes',()=>{
  const levels=['low','high','max'], a='ext:custom/alpha',b='ext:custom/beta';
  let config={model:'opus',effort:'high'};
  for(const [patch,expected] of [[{model:a},''],[{effort:'low'},'low'],[{model:b},''],[{effort:'max'},'max'],[{model:a},'low'],[{model:'opus'},'high']]){
    config=JSON.parse(JSON.stringify(effort.update(config,patch,levels)));
    assert.equal(effort.current(config),expected);
  }
  assert.equal(effort.current(config,b),'max');
  assert.equal(effort.current({model:a,effort:'high'}),'');
  assert.throws(()=>effort.update(config,{effort:'xhigh'},levels),/不支持/);
});
test('native Anthropic launch embeds the selected wire fields in the CLI request body environment',async()=>{
  for(const [url,id,level,extra] of [
    ['https://api.deepseek.com/anthropic','deepseek-flash[1m]','none',{thinking:{type:'disabled'}}],
    ['https://api.deepseek.com/anthropic','deepseek-flash[1m]','max',{thinking:{type:'enabled'},output_config:{effort:'max'}}],
    ['https://open.bigmodel.cn/api/anthropic','glm-5.3','high',{output_config:{effort:'high'}}]
  ]){
    const provider={id:'native',protocol:'anthropic',baseUrl:url,models:[{id,kind:'chat'}]};
    const launch=launchFixture(provider),ref='ext:native/'+id;
    assert.equal((await launch(ref)).env.CLAUDE_CODE_EXTRA_BODY,undefined);
    assert.deepEqual(JSON.parse((await launch(ref,level)).env.CLAUDE_CODE_EXTRA_BODY),extra);
  }
});
test('wire requests from concurrent launches of the same model retain independent levels, including retries',async t=>{
  const seen=[],up=http.createServer(async(req,res)=>{
    const chunks=[];for await (const c of req)chunks.push(c);
    const body=JSON.parse(Buffer.concat(chunks));seen.push({path:req.url,body});
    if(req.url.includes('/chat/completions') && body.messages.some(m=>m.role==='assistant' && m.reasoning_content===undefined)){
      res.writeHead(400);return res.end('reasoning_content required');
    }
    const data=req.url.includes('/responses')?{id:'r',status:'completed',output:[{type:'message',content:[{type:'output_text',text:'ok'}]}]}:
      req.url.includes('generateContent')?{candidates:[{content:{parts:[{text:'ok'}]},finishReason:'STOP'}]}:{choices:[{message:{content:'ok'}}]};
    res.end(JSON.stringify(data));
  });
  up.listen(0,'127.0.0.1');await once(up,'listening');
  const baseUrl='http://127.0.0.1:'+up.address().port;
  const providers=['openai','openai-responses','azure-openai','gemini'].map(protocol=>({id:protocol,protocol,baseUrl,azureDeployment:'custom',apiVersion:'2024-10-21',models:[{id:'demo',kind:'chat',effortLevels:['low','high']}]}));
  const proxy=await startProxy(id=>providers.find(p=>p.id===id));t.after(()=>{proxy.server.closeAllConnections();proxy.server.close();up.closeAllConnections();up.close();});
  const call=async (p,level)=>{
    const ref='ext:'+p.id+'/demo',env=(await launchFixture(p,proxy.port,proxy.token)(ref,level)).env;
    const res=await fetch(env.ANTHROPIC_BASE_URL+'/v1/messages',{method:'POST',body:JSON.stringify({model:'demo',messages:[{role:'assistant',content:'history'},{role:'user',content:level||'default'}]})});
    assert.equal(res.status,200,await res.text());
  };
  await Promise.all(providers.flatMap(p=>['low','high',''].map(level=>call(p,level))));
  for(const {path,body} of seen){
    const prompt=body.messages?.at(-1)?.content||body.input?.at(-1)?.content||body.contents.at(-1).parts.at(-1).text;
    const actual=path.includes('/responses')?body.reasoning?.effort:path.includes('generateContent')?body.generationConfig?.thinkingConfig?.thinkingLevel?.toLowerCase():body.reasoning_effort;
    assert.equal(actual,prompt==='default'?undefined:prompt,path);
  }
  assert.ok(seen.length>12,'retry exercised');
  const deny=await fetch('http://127.0.0.1:'+proxy.port+'/p/'+proxy.token+'/openai/effort/max/v1/messages',{method:'POST',body:'{"model":"demo","messages":[]}'});
  assert.equal(deny.status,400);
});

test('DeepSeek Chat Completions encodes thinking and effort independently',()=>{
  const p={protocol:'openai',baseUrl:'https://api.deepseek.com/v1'};
  assert.deepEqual(effort.apply(p,'deepseek-v4-pro','none',{reasoning_effort:'high'}),{thinking:{type:'disabled'}});
  assert.deepEqual(effort.apply(p,'deepseek-v4-pro','max',{}),{thinking:{type:'enabled'},reasoning_effort:'max'});
});
