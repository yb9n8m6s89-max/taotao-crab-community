'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
test('额度：a third-party rate event cannot overwrite the saved Claude subscription quota',()=>{
  let saved=0,options;
  const ctx={createClaudeSession:o=>{options=o;},prepareClaudeLaunch(){},emitSessionEvent(){},notifyDone(){},config:{lastRate:{marker:'claude'}},saveConfig:()=>saved++};
  vm.createContext(ctx);vm.runInContext(source.slice(source.indexOf('const ClaudeSession=createClaudeSession({'),source.indexOf('async function prepareClaudeLaunch(')),ctx);
  options.onRate({marker:'third-party'},{opts:{model:'ext:a/model'}});assert.equal(saved,0);assert.equal(ctx.config.lastRate.marker,'claude');
  options.onRate({marker:'updated-claude'},{opts:{model:'sonnet'}});assert.equal(saved,1);assert.equal(ctx.config.lastRate.marker,'updated-claude');
});
test('额度：launch keeps x-api-key credentials and removes inherited OAuth for a native provider',async()=>{
  const ctx={gptWorkbench:false,cliUpdates:null,cliGlobalVersion:null,loadShellEnv:async()=>({CLAUDE_CODE_OAUTH_TOKEN:'example-old-oauth',ANTHROPIC_AUTH_TOKEN:'example-old-token'}),findClaude:()=>'/fixture/claude',externalModelEnv:async()=>({model:'native-model',label:'Example',env:{ANTHROPIC_AUTH_TOKEN:'',ANTHROPIC_API_KEY:'example-api-key'}}),helpersActive:()=>false,config:{},EXTENSIONS_PROMPT:'',DELEGATION_PROMPT:'',DELEGATION_EAGER:'',writeMcpConfig:()=>null};
  vm.createContext(ctx);vm.runInContext(source.slice(source.indexOf('async function prepareClaudeLaunch('),source.indexOf('function emitSessionEvent(')),ctx);
  const r=await ctx.prepareClaudeLaunch({model:'ext:a/native-model',cwd:'/fixture'},null,'fixture');
  assert.equal(r.env.ANTHROPIC_API_KEY,'example-api-key');assert.equal(r.env.ANTHROPIC_AUTH_TOKEN,'');assert.equal(r.env.CLAUDE_CODE_OAUTH_TOKEN,undefined);
  assert.ok(r.args.includes('native-model'));
});
test('额度：phone query uses the main quota service and sends only its normalized result',async()=>{
  const sent=[],ids=[], forces=[];
  let epoch=1;
  const ctx={PLAN_ID:'chatgpt-plan',chatgptSnapshot:{},chatgptSnapshotEpoch:epoch,publicQuota:require('../src/provider-quota').publicQuota,chatgptAccount:{profileEpoch:()=>epoch,quota:async force=>{forces.push(force);return {kind:'window',windows:[{label:'5 小时',usedPct:0}],privateEmail:'private-fixture'};}},validateUploadOwner:()=>null,remoteUploadRoot:'/fixture/uploads',DATA_DIR:'/fixture/data',path,MUTATIONS:require('../src/remote-dispatch').MUTATIONS,process:{env:{}},quitting:false,remote:null,uploads:null,downloads:null,createDownloads:()=>({reset(){}}),config:{},createUploads:()=>({}),createRemote:o=>{ctx.onCommand=o.onCommand;return {send:m=>sent.push(m),refresh(){}};},providerQuota:{get:async id=>{ids.push(id);return {providerId:id,kind:'unsupported',windows:[],balance:null};}},setInterval:()=>({unref(){}}),publishRemoteState(){},applyKeepAwake(){},console};
  vm.createContext(ctx);vm.runInContext(source.slice(source.indexOf('async function getProviderQuota('),source.indexOf("handle('remote:out'"))+'\nstartRemote();',ctx);
  ctx.onCommand({t:'quota',from:'phone1',reqId:'q1',providerId:'a',apiKey:'must-not-forward'});
  await new Promise(r=>setImmediate(r));assert.deepEqual(ids,['a']);assert.equal(sent[0].t,'quota');assert.equal(sent[0].to,'phone1');assert.equal(sent[0].reqId,'q1');assert.ok(!JSON.stringify(sent).includes('must-not-forward'));
  ctx.onCommand({t:'quota',from:'phone1',reqId:{},providerId:'a'});assert.deepEqual(ids,['a']);
  ctx.onCommand({t:'quota',from:'phone1',reqId:'g',providerId:'chatgpt-plan',force:true});
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(forces,[false]);assert.deepEqual(ids,['a']);
  assert.equal(sent.at(-1).quota.windows[0].usedPct,0);assert.ok(!JSON.stringify(sent).includes('private-fixture'));
  await ctx.getProviderQuota('chatgpt-plan',true);assert.deepEqual(forces,[false,true]);
  const cached=ctx.chatgptSnapshot.quota;
  ctx.chatgptAccount.quota=async()=>{epoch++;return {kind:'window',windows:[{label:'previous',usedPct:88}]};};
  assert.match((await ctx.getProviderQuota('chatgpt-plan')).error,/重新查询/);assert.equal(ctx.chatgptSnapshot.quota,cached);
});
test('额度：model discovery respects the selected native authentication and never returns an upstream error body',async()=>{
  let handler,seen;
  // 20.3/B3：list-models 用顶层的 httpAllowed，VM 桩注入同一份实现。
  const ctx={handle:(_name,fn)=>handler=fn,providerCatalog:require('../src/helpers/providers'),helpersStore:{guessKind:()=> 'chat'},httpAllowed:require('../src/renderer/provider-usable').httpAllowed,AbortController,setTimeout,clearTimeout,fetch:async(url,init)=>{seen={url,headers:init.headers};return {ok:false,status:401,text:async()=> 'echoed-fixture-private-key'};}};
  vm.createContext(ctx);vm.runInContext(source.slice(source.indexOf("handle('helpers:list-models'"),source.indexOf("handle('claude:pick-binary'")),ctx);
  const common={protocol:'anthropic',apiKey:'echoed-fixture-private-key'};
  const r=await handler(null,{...common,baseUrl:'https://api.deepseek.com/anthropic/v1'});
  assert.equal(seen.headers.Authorization,'Bearer '+common.apiKey);assert.equal(seen.headers['x-api-key'],undefined);assert.equal(seen.url,'https://api.deepseek.com/anthropic/v1/models');
  assert.ok(!JSON.stringify(r).includes(common.apiKey));
  await handler(null,{...common,baseUrl:'https://apihub.agnes-ai.com',anthropicAuth:'api-key'});
  assert.equal(seen.headers['x-api-key'],common.apiKey);assert.equal(seen.headers.Authorization,undefined);
});
