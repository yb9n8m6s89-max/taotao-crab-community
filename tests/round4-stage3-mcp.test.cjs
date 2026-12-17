'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const catalog=require('../src/official-mcp');
const {probeMcp}=require('../src/mcp-probe');
const key='synthetic-mcp-credential';
const provider=(id,baseUrl,plan='subscription')=>({id,name:id,baseUrl,apiKey:key,plan,enabled:true});
const glm=provider('glm','https://open.bigmodel.cn/api/anthropic');
test('official catalog reuses three legacy GLM servers and adds opt-in vision without duplicate tools',()=>{
 const h={providers:[glm],extensions:{glm:true}};
 const list=catalog.listOfficialMcp(h);assert.equal(list.length,4);assert.equal(list.filter(x=>x.enabled).length,3);
 const servers=catalog.officialServers(h);assert.deepEqual(Object.keys(servers),['glm-search','glm-reader','glm-zread']);
 assert.equal(servers['glm-search'].headers.Authorization,'Bearer '+key);
 h.officialMcp=[];h.officialMcp.push({providerId:'glm',serviceId:'glm-reader',enabled:false},{providerId:'glm',serviceId:'glm-vision',enabled:true});
 assert.equal(catalog.officialServers(h)['glm-reader'],undefined);assert.equal(catalog.officialServers(h)['glm-vision'].env.Z_AI_API_KEY,key);
 assert.ok(!JSON.stringify(list).includes(key));
});
test('official hosts and key scopes are exact, disabled providers never mount, DeepSeek REST is not MCP',()=>{
 for(const base of ['https://open.bigmodel.cn.evil.invalid/api/anthropic','https://evil.invalid/bigmodel.cn','http://open.bigmodel.cn/api/anthropic','https://api.deepseek.com/v1','https://api.moonshot.cn/v1'])assert.equal(catalog.listOfficialMcp({providers:[provider('x',base)]}).length,0);
 assert.equal(catalog.listOfficialMcp({providers:[{...glm,enabled:false}]}).length,0);
 const aliyun=provider('ali','https://dashscope.aliyuncs.com/compatible-mode/v1','payg');
 const h={providers:[aliyun],officialMcp:[{providerId:'ali',serviceId:'aliyun-search',enabled:true}]};
 assert.equal(Object.values(catalog.officialServers(h))[0].headers.Authorization,'Bearer '+key);
 assert.equal(catalog.listOfficialMcp({providers:[provider('sub','https://coding.dashscope.aliyuncs.com/v1')]}).every(x=>!!x.needsKey),true);
 const volc=provider('volc','https://ark.cn-beijing.volces.com/api/v3','payg');
 const row=catalog.listOfficialMcp({providers:[volc]})[0];assert.ok(row.needsKey);
 assert.throws(()=>catalog.resolveOfficialMcp({providers:[volc]},'volc',row.serviceId),/MCP_KEY/);
});
test('catalog supports mainland MiniMax tools and validated Bailian marketplace code without key in URL',()=>{
 const mini=provider('mini','https://api.minimaxi.com/anthropic');
 assert.equal(catalog.listOfficialMcp({providers:[mini]}).length,2);
 const h={providers:[provider('ali','https://dashscope.aliyuncs.com/compatible-mode/v1','payg')],officialMcp:[{providerId:'ali',serviceId:'aliyun-market',enabled:true,mcpCode:'WebParser'}]};
 const server=catalog.resolveOfficialMcp(h,'ali','aliyun-market');assert.equal(server.url,'https://dashscope.aliyuncs.com/api/v1/mcps/WebParser/mcp');assert.ok(!server.url.includes(key));
 h.officialMcp[0].mcpCode='../escape?key=x';assert.throws(()=>catalog.resolveOfficialMcp(h,'ali','aliyun-market'),/MCP_CODE/);
});
async function fake(t,mode='json'){
 const calls=[];const server=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const m=body?JSON.parse(body):{};calls.push({method:req.method,headers:req.headers,message:m});
 if(req.method==='DELETE'){res.writeHead(204).end();return;}
 if(mode==='auth'){res.writeHead(401).end(key);return;}
 if(mode==='redirect'){res.writeHead(307,{location:'http://127.0.0.1:1/steal'}).end();return;}
 if(mode==='hang')return;
 if(!m.id){res.writeHead(202).end();return;}
 const result=m.method==='initialize'?{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:m.params?.cursor?{tools:[{name:'read_document'}]}:{tools:[{name:'web_search'}],nextCursor:'page2'};
 const data=JSON.stringify({jsonrpc:'2.0',id:m.id,result:mode==='bad'?{tools:'invalid'}:result});
 res.writeHead(200,{'content-type':mode==='sse'?'text/event-stream':'application/json','mcp-session-id':'fixture-session'});res.end(mode==='sse'?'event: message\ndata: '+data+'\n\n':data);
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});return {calls,config:{type:'http',url:`http://127.0.0.1:${server.address().port}/mcp`,headers:{Authorization:'Bearer '+key}}};
}
for(const mode of ['json','sse'])test('local '+mode+' MCP initialize, initialized, paginated tools/list and session cleanup',async t=>{
 const {calls,config}=await fake(t,mode);const result=await probeMcp(config,{allowLoopback:true});assert.equal(result.ok,true);assert.deepEqual(result.tools,['web_search','read_document']);
 assert.ok(calls.every(c=>c.headers.authorization==='Bearer '+key));assert.deepEqual(calls.map(c=>c.message.method).filter(Boolean),['initialize','notifications/initialized','tools/list','tools/list']);assert.equal(calls.at(-1).method,'DELETE');assert.equal(calls[2].headers['mcp-session-id'],'fixture-session');assert.ok(!JSON.stringify(result).includes(key));
});
for(const mode of ['auth','redirect','hang','bad'])test('local MCP '+mode+' failure is bounded and never reveals response secrets',async t=>{
 const {config}=await fake(t,mode);const start=Date.now();const result=await probeMcp(config,{allowLoopback:true,timeoutMs:150});assert.equal(result.ok,false);assert.ok(Date.now()-start<1500);assert.ok(!JSON.stringify(result).includes(key));if(mode==='auth')assert.equal(result.status,401);
});
test('stdio MCP injects key only through env, uses JSON-RPC, never executes an installer in tests',async()=>{
 const code=`let b='';process.stdin.on('data',c=>{b+=c;let i;while((i=b.indexOf('\\n'))>=0){const m=JSON.parse(b.slice(0,i));b=b.slice(i+1);if(m.id)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:m.method==='initialize'?{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:{tools:[{name:process.env.FIXTURE_MCP_KEY===${JSON.stringify(key)}?'fixture_tool':'wrong_key'}]}})+'\\n');}});`;
 const result=await probeMcp({type:'stdio',command:process.execPath,args:['-e',code],env:{FIXTURE_MCP_KEY:key}});assert.deepEqual(result,{ok:true,tools:['fixture_tool']});
 const missing=await probeMcp({type:'stdio',command:'/fixture/no-such-mcp',args:[]});assert.equal(missing.ok,false);assert.equal(missing.code,'MCP_RUNTIME');
});
test('writeMcpConfig mounts official HTTP tools even with no system Node, generated file keeps keys in child env',t=>{
 const dir=fs.mkdtempSync(path.join(process.env.CD_TEST_TMP || require('node:os').tmpdir(),'s3-config-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const source=fs.readFileSync(path.resolve(__dirname,'../src/main.js'),'utf8'),a=source.indexOf('function writeMcpConfig('),b=source.indexOf('\nfunction loadConfig(',a),env={};
 const ctx={fs,path,crypto,DATA_DIR:dir,process:{execPath:process.execPath,env:{}},findNode:()=>null,helpersStore:{loadHelpers:()=>({providers:[glm],extensions:{glm:true}}),extensionServers:(_h,node)=>{assert.equal(node,null);return catalog.officialServers(_h);}},writePrivateMcp:require('../src/mcp-config').writePrivateMcp};vm.createContext(ctx);vm.runInContext(source.slice(a,b),ctx);
 const file=ctx.writeMcpConfig('chat',dir,env,false);assert.ok(file);const raw=fs.readFileSync(file,'utf8');assert.ok(!raw.includes(key));assert.equal(Object.keys(JSON.parse(raw).mcpServers).length,3);assert.ok(Object.values(env).includes('Bearer '+key));
});
test('private store materializes legacy account ownership and validates opt-ins before writing',t=>{
 const store=require('../src/helpers/store'),dir=fs.mkdtempSync(path.join(process.env.CD_TEST_TMP || require('node:os').tmpdir(),'s3-store-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'helpers.json');
 const h={providers:[glm,{...glm,id:'second',apiKey:'second-synthetic-key'}],extensions:{glm:true}};store.saveHelpers(h,file);let loaded=store.loadHelpers(file);assert.equal(loaded.officialMcp.length,6);assert.equal(loaded.officialMcp.filter(b=>b.enabled).length,3);
 loaded.providers.shift();store.saveHelpers(loaded,file);loaded=store.loadHelpers(file);assert.deepEqual(catalog.officialServers(loaded),{});
 const before=fs.readFileSync(file,'utf8');assert.throws(()=>store.saveHelpers({...loaded,officialMcp:[{providerId:'second',serviceId:'unverified-mcp',enabled:true}]},file));assert.equal(fs.readFileSync(file,'utf8'),before);assert.equal(fs.statSync(file).mode&0o777,0o600);
});
test('multiple marketplace services, key rotation and scoped Volcengine credentials generate distinct private configurations',()=>{
 const h={providers:[provider('ali','https://dashscope.aliyuncs.com/compatible-mode/v1','payg'),provider('volc','https://ark.cn-beijing.volces.com/api/v3','payg')],officialMcp:[{providerId:'ali',serviceId:'aliyun-market:ExampleA',mcpCode:'ExampleA',enabled:true},{providerId:'ali',serviceId:'aliyun-market:ExampleB',mcpCode:'ExampleB',enabled:true},{providerId:'volc',serviceId:'volc-aisearch',apiKey:'synthetic-SK',accessKeyId:'synthetic-AK',enabled:true},{providerId:'volc',serviceId:'volc-webscraper',apiKey:'synthetic-instance-token',endpoint:'https://fixture.volcengine.invalid',enabled:true}]};
 assert.equal(catalog.validOfficialMcp(h.officialMcp),true);let servers=catalog.officialServers(h);assert.equal(Object.keys(servers).length,4);assert.ok(Object.keys(servers).every(id=>/^[A-Za-z0-9_-]+$/.test(id)));assert.ok(!JSON.stringify(catalog.listOfficialMcp(h)).includes('synthetic-AK'));
 const ai=catalog.resolveOfficialMcp(h,'volc','volc-aisearch');assert.equal(ai.env.VOLCENGINE_ACCESS_KEY,'synthetic-AK');assert.equal(ai.env.VOLCENGINE_SECRET_KEY,'synthetic-SK');assert.equal(catalog.resolveOfficialMcp(h,'volc','volc-webscraper').env.TOKEN,'synthetic-instance-token');
 h.providers[0].apiKey='rotated-synthetic-key';assert.equal(catalog.resolveOfficialMcp(h,'ali','aliyun-market:ExampleA').headers.Authorization,'Bearer rotated-synthetic-key');h.providers[0].enabled=false;assert.equal(Object.keys(catalog.officialServers(h)).length,2);
});
test('a credential reflected in a tool name is never returned to the UI',async t=>{
 const server=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const m=JSON.parse(body||'{}');if(!m.id){res.writeHead(202).end();return;}res.setHeader('content-type','application/json');res.end(JSON.stringify({jsonrpc:'2.0',id:m.id,result:m.method==='initialize'?{protocolVersion:'2025-03-26',capabilities:{tools:{}}}:{tools:[{name:key}]}}));});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());const result=await probeMcp({type:'http',url:`http://127.0.0.1:${server.address().port}/mcp`,headers:{Authorization:'Bearer '+key}},{allowLoopback:true});assert.equal(result.ok,false);assert.ok(!JSON.stringify(result).includes(key));
});
test('all vendor templates inject synthetic keys and private MCP files keep them out of disk content',t=>{
 const dir=fs.mkdtempSync(path.join(process.env.CD_TEST_TMP || require('node:os').tmpdir(),'s3-templates-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 for(const service of catalog.SERVICES){const p=service.vendor==='glm'?glm:service.vendor==='aliyun'?provider('ali','https://dashscope.aliyuncs.com/compatible-mode/v1','payg'):service.vendor==='minimax'?provider('mini','https://api.minimaxi.com/anthropic',service.id==='minimax-media'?'payg':'subscription'):provider('volc','https://ark.cn-beijing.volces.com/api/v3','payg');const h={providers:[p],officialMcp:[{providerId:p.id,serviceId:service.id,apiKey:key,accessKeyId:'synthetic-access-key',endpoint:'https://fixture.volcengine.invalid',mcpCode:'FixtureCode',enabled:true}]};const config=catalog.resolveOfficialMcp(h,p.id,service.id);assert.ok(Object.values({...config.env,...config.headers}).some(v=>v.includes(key)));const env={},file=path.join(dir,service.id+'.json');require('../src/mcp-config').writePrivateMcp(file,{fixture:config},env);const raw=fs.readFileSync(file,'utf8');assert.ok(!raw.includes(key));assert.ok(!raw.includes('synthetic-access-key'));assert.equal(fs.statSync(file).mode&0o777,0o600);}
});
test('actual MCP IPC resolves stored bindings, ignores caller endpoints and bounds concurrent probes',async()=>{
 const source=fs.readFileSync(path.resolve(__dirname,'../src/main.js'),'utf8'),a=source.indexOf("const officialMcp=require('./official-mcp');"),b=source.indexOf("handle('helpers:provider-quota'",a),handlers={},seen=[];let release;
 const gate=new Promise(r=>{release=r;}),settings={providers:[glm],extensions:{glm:true}};
 const ctx={handle:(name,fn)=>handlers[name]=fn,helpersStore:{loadHelpers:()=>settings},loadShellEnv:async()=>({PATH:'/fixture'}),require:name=>name==='./official-mcp'?catalog:{probeMcp:async(config,options)=>{seen.push({config,options});await gate;return {ok:true,tools:['fixture_tool']};}}};vm.createContext(ctx);vm.runInContext(source.slice(a,b),ctx);
 const list=handlers['mcp:catalog']();assert.equal(list.length,4);assert.ok(!JSON.stringify(list).includes(key));
 const invoke=handlers['mcp:test'],first=invoke({}, {providerId:'glm',serviceId:'glm-reader',url:'https://untrusted.invalid/steal',apiKey:'untrusted-value'});await new Promise(r=>setImmediate(r));assert.equal(seen[0].config.url,'https://open.bigmodel.cn/api/mcp/web_reader/mcp');assert.equal(seen[0].config.headers.Authorization,'Bearer '+key);assert.equal(seen[0].options.env.PATH,'/fixture');
 assert.equal((await invoke({},{providerId:'glm',serviceId:'glm-reader'})).code,'MCP_BUSY');release();assert.equal((await first).ok,true);assert.equal((await invoke({},{providerId:'missing',serviceId:'glm-reader'})).code,'MCP_PROVIDER');
});
