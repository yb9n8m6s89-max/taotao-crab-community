'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createProviderQuotaBridge,publicQuota,providerIdFromModel}=require('../src/provider-quota');
const provider={id:'a',name:'甲',apiKey:'example-api-private',quotaApiKey:'example-quota-private',balanceAuth:{accessKeyId:'example-access-private',secretAccessKey:'example-secret-private'}};
const sample={providerId:'a',providerName:'甲',title:'甲 · 国内',region:'cn',kind:'balance',windows:[],balance:{amount:42,currency:'CNY'},consoleUrl:'https://example.invalid/console',updatedAt:1000,error:null};
test('额度：public projection discards credentials, upstream bodies and headers and scrubs reflected secrets',()=>{
  const result=publicQuota({...sample,...provider,headers:{Authorization:provider.apiKey},body:provider.quotaApiKey,notice:provider.apiKey,error:provider.balanceAuth.secretAccessKey,consoleUrl:'https://example.invalid/?key='+provider.apiKey},provider);
  const json=JSON.stringify(result);
  for(const value of [provider.apiKey,provider.quotaApiKey,...Object.values(provider.balanceAuth)])assert.ok(!json.includes(value));
  assert.equal(result.balance.amount,42);assert.equal(result.headers,undefined);assert.equal(result.consoleUrl,'');
  assert.equal(publicQuota({...sample,consoleUrl:'http://example.invalid'},provider).consoleUrl,'');
});
test('额度：snapshot rebuilds provider map from trusted main cache and never uses renderer quota values',async()=>{
  let updates=0;const calls=[],cache=new Map();
  const b=createProviderQuotaBridge({getProviders:()=>[provider,{id:'off',enabled:false}],service:{get:async p=>{calls.push(p.id);cache.set(p.id,sample);return sample;},peek:p=>cache.get(p.id)},onUpdate:()=>updates++});
  await b.get('a');assert.equal(updates,1);
  const state={options:{current:{model:'ext:a/model/with/slashes'}},convs:[{key:'1',modelRef:'ext:a/model'}],providerQuotas:{a:{apiKey:provider.apiKey},evil:{balance:{amount:999}}}};
  const result=b.snapshot(state);
  assert.equal(result.providerQuotas.a.balance.amount,42);assert.equal(result.providerQuotas.evil,undefined);
  assert.ok(!JSON.stringify(result).includes(provider.apiKey));
  assert.match((await b.get('off')).error,/不存在|停用/);assert.match((await b.get('../a')).error,/不存在|停用/);
  assert.deepEqual(calls,['a']);
});
test('额度：invalid input cannot throw or manufacture a zero balance; model parsing preserves slash model names',()=>{
  assert.equal(providerIdFromModel('ext:abc/vendor/model'),'abc');
  for(const value of ['opus',null,'ext:/model','ext:missing'])assert.equal(providerIdFromModel(value),null);
  const result=publicQuota({...sample,balance:{amount:NaN,currency:'CNY'}},provider);
  assert.equal(result.balance,null);assert.ok(result.error);
});
test('额度：changing credentials or disabling a provider during a request cannot publish an obsolete result',async()=>{
  for(const change of [{...provider,apiKey:'rotated-fixture'}, {...provider,enabled:false}]){
    let current=provider,finish,updates=0;
    const b=createProviderQuotaBridge({getProviders:()=>[current],service:{get:()=>new Promise(r=>finish=r)},onUpdate:()=>updates++});
    const request=b.get('a');current=change;finish(sample);
    const result=await request;assert.match(result.error,/配置已更新/);assert.equal(result.balance,null);assert.equal(updates,0);
  }
});
