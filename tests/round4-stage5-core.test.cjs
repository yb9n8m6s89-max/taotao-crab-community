'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
function readyDownload(){const states=[],sent=[],client=require('../remote/web/download-client').createDownloadClient({canUse:()=>true,send:m=>{sent.push(m);return true;},onChange:s=>states.push(s)});client.start({path:'result.txt',cwd:'/fixture'});const reqId=sent[0].reqId;client.receive({t:'download_ready',reqId,size:1,name:'result.txt',mime:'text/plain'});client.receiveBinary({header:{t:'download_chunk',reqId,seq:0,offset:0,last:true},payload:Uint8Array.of(65)});client.receive({t:'download_complete',reqId});return {client,states,sent};}
test('stage5 a completed unsaved phone download survives disconnect and remains protected from replacement',async()=>{
 const {client,states,sent}=readyDownload(),ready=states.at(-1);try{client.disconnect();assert.equal(states.at(-1).status,'ready');assert.equal(states.at(-1).file,ready.file);assert.equal(await ready.file.text(),'A');assert.equal(client.start({path:'another.txt',cwd:'/fixture'}),false);assert.equal(sent.filter(m=>m.t==='download').length,1);}finally{client.cancel();}
});
for(const kind of ['disabled','removed','image'])test('stage5 default external model cannot silently use a '+kind+' model',async()=>{
 const models=kind==='removed'?[]:[{id:'deepseek-chat',kind:kind==='image'?'image':'chat',enabled:kind!=='disabled'}];let proxy=0;
 const context={helpersStore:{loadHelpers:()=>({providers:[{id:'p',enabled:true,baseUrl:'http://127.0.0.1',models}]})},providerIdFromModel:()=> 'p',providerUsable:()=>true,ensureProxy:async()=>{proxy++;return {port:1,token:'synthetic'};}};
 context.PLAN_ID='chatgpt-plan';context.catalogProvider=id=>context.helpersStore.loadHelpers().providers.find(p=>p.id===id);
 vm.runInNewContext(source.slice(source.indexOf('async function externalModelEnv('),source.indexOf('\nfunction helpersActive('))+'\nthis.getModel=externalModelEnv;',context);
 const result=await context.getModel('ext:p/deepseek-chat');assert.ok(result.error,'disabled/removed/non-chat default must ask user to pick another model');assert.equal(proxy,0);
});
for(const protocol of ['openai','anthropic'])test('stage5 an enabled domestic chat model still uses the configured '+protocol+' endpoint',async()=>{
 let proxy=0;const provider={id:'p',name:'Domestic fixture',enabled:true,protocol,baseUrl:'https://api.deepseek.com/anthropic',apiKey:'synthetic-not-a-real-key',models:[{id:'deepseek-chat',kind:'chat',enabled:true}]};
 const context={helpersStore:{loadHelpers:()=>({providers:[provider]})},providerIdFromModel:()=> 'p',providerUsable:()=>true,providerCatalog:require('../src/helpers/providers'),ensureProxy:async()=>{proxy++;return {port:12345,token:'local-fixture-token'};}};
 context.PLAN_ID='chatgpt-plan';context.catalogProvider=id=>context.helpersStore.loadHelpers().providers.find(p=>p.id===id);
 vm.runInNewContext(source.slice(source.indexOf('async function externalModelEnv('),source.indexOf('\nfunction helpersActive('))+'\nthis.getModel=externalModelEnv;',context);
 const result=await context.getModel('ext:p/deepseek-chat');assert.equal(result.error,undefined);assert.equal(result.model,'deepseek-chat');assert.equal(proxy,protocol==='anthropic'?0:1);assert.match(result.env.ANTHROPIC_BASE_URL,protocol==='anthropic'?/^https:\/\/api\.deepseek\.com/:/^http:\/\/127\.0\.0\.1:12345/);
});
for(const mode of ['isolated','no-cache-volume','legacy-cache'])test('stage5 default workspace respects '+mode+' instead of inheriting the author project',()=>{
 const c={currentWorkspace:'',workspaces:[]},env=mode==='isolated'?{CD_DATA_DIR:'/fixture/data'}:{};
 const context={localNetguard:false,guardedLauncher:'/fixture/home/.config/claude-netguard/claude-taotao',process:{env},fs:{existsSync:file=>file==='/Volumes/缓存盘'?mode!=='no-cache-volume':true},os:{homedir:()=>'/fixture/home'},CACHE_DISK:'/Volumes/缓存盘',CONFIG_FILE:'/fixture/config.json',DEFAULT_CONFIG:{},DEFAULT_WORKSPACE:'/Volumes/缓存盘/Claude工作区',loadAppConfig:()=>c,console};
 vm.runInNewContext(source.slice(source.indexOf('function loadConfig()'),source.indexOf('\nfunction saveConfig()'))+'\nthis.result=loadConfig();',context);
 assert.equal(context.result.currentWorkspace,'');
});
