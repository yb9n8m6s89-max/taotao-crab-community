'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {createRequire}=require('node:module'),root=path.resolve(__dirname,'..');
const tempRoot='/Volumes/缓存盘/Claude/tmp/round4-stage1';fs.mkdirSync(tempRoot,{recursive:true});
function temp(t){const dir=fs.mkdtempSync(path.join(tempRoot,'r4-stage1-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
const source=fs.readFileSync(path.join(root,'src/main.js'),'utf8');
test('#1 failed main trash preserves metadata and a retry cleans it only after trash',async t=>{
 const dir=temp(t),file=path.join(dir,'chat.jsonl'),history=path.join(dir,'history.jsonl');fs.writeFileSync(file,'chat');fs.writeFileSync(history,'{"sessionId":"chat"}\n');let title='Title',pinned=true,fail=true;const events=[];
 const remove=require('../src/session-deletion').createSessionDeletion({resolveFile:async()=>file,getConfigDir:()=>dir,getSessions:()=>new Map(),trashItem:async p=>{events.push('trash');if(fail)throw Error('busy');fs.unlinkSync(p);},cleanupMetadata:()=>{events.push('metadata');title='';pinned=false;}});
 await assert.rejects(remove(dir,'chat'),/busy/);assert.equal(title,'Title');assert.equal(pinned,true);assert.equal(fs.readFileSync(history,'utf8'),'{"sessionId":"chat"}\n');
 fail=false;await remove(dir,'chat');assert.equal(title,'');assert.equal(pinned,false);assert.equal(fs.readFileSync(history,'utf8'),'');assert.deepEqual(events,['trash','trash','metadata']);
});
test('#1 invalid later attachment prevents every cache or attachment move',async t=>{
 const dir=temp(t),file=path.join(dir,'chat.jsonl');fs.writeFileSync(file,'chat');fs.mkdirSync(path.join(dir,'debug'));fs.writeFileSync(path.join(dir,'debug/chat.txt'),'cache');let moved=0;
 const remove=require('../src/session-deletion').createSessionDeletion({resolveFile:()=>file,getConfigDir:()=>dir,getSessions:()=>new Map(),preflightUploads:()=>{throw Error('attachment identity changed');},cleanupUploads:()=>{throw Error('attachment identity changed');},trashItem:async()=>moved++});
 await assert.rejects(remove(dir,'chat'),/identity/);assert.equal(moved,0);assert.ok(fs.existsSync(file));
});
for(const result of [401,403,'network',404])test('#6 provider connection cannot succeed on '+result,async()=>{
 let handler;const ctx={handle:(_n,f)=>handler=f,providerCatalog:require('../src/helpers/providers'),helpersStore:{guessKind:()=> 'chat'},httpAllowed:()=>true,AbortController,setTimeout,clearTimeout,fetch:async()=>{if(result==='network')throw Error('network');return {ok:false,status:result,text:async()=> 'synthetic-secret'};}};
 vm.runInNewContext(source.slice(source.indexOf("handle('helpers:list-models'"),source.indexOf("handle('claude:pick-binary'")),ctx);
 const r=await handler(null,{protocol:'anthropic',baseUrl:'https://api.deepseek.com/anthropic',apiKey:'synthetic-secret'});assert.equal(r.ok,false);assert.ok(r.error);assert.doesNotMatch(JSON.stringify(r),/synthetic-secret/);if(result===404)assert.ok(r.models.length>0,'recommended models remain available separately');
});
test('#7 successful stop emits a terminal event before delete can fail',async()=>{
 const events=[],Session=require('../src/claude-session').createClaudeSession({prepareLaunch:async()=>{},signature:()=>'',onEvent:(_s,e)=>events.push(e),stopProcess:async()=>{}}),s=new Session('chat',{cwd:'/fixture'});s.busy=true;s.proc={};await s.kill();assert.equal(s.busy,false);assert.equal(events.filter(e=>e.type==='app_interrupted').length,1);
});
for(const config of [{enabled:true,url:'',token:'fixture'},{enabled:true,url:'wss://example.invalid',token:''},{enabled:true,url:'',token:''}])test('#9 enabled remote identifies missing configuration '+JSON.stringify(config),t=>{
 const r=require('../src/remote').createRemote({getConfig:()=>config,onStatus:()=>{},onCommand:()=>{}});t.after(()=>r.stop());r.refresh();assert.equal(r.status().state,'incomplete');assert.match(r.status().error,/服务器地址|电脑令牌/);
});
function readyDownload(){const sent=[],states=[],client=require('../remote/web/download-client').createDownloadClient({canUse:()=>true,send:m=>{sent.push(m);return true;},onChange:s=>states.push(s)});client.start({path:'a',cwd:'/fixture'});const reqId=sent[0].reqId;client.receive({t:'download_ready',reqId,size:1,name:'a.txt',mime:'text/plain'});client.receiveBinary({header:{t:'download_chunk',reqId,seq:0,offset:0,last:true},payload:Uint8Array.of(1)});client.receive({t:'download_complete',reqId});return {client,sent,states};}
test('#12 ready unsaved file survives a new download request until explicit discard',()=>{
 const {client,sent,states}=readyDownload(),file=states.at(-1).file;try{assert.equal(client.start({path:'b',cwd:'/fixture'}),false);assert.equal(states.at(-1).status,'ready');assert.equal(states.at(-1).file,file);assert.match(states.at(-1).error,/保存|放弃/);assert.equal(sent.filter(m=>m.t==='download').length,1);}finally{client.cancel();}
});
test('#19 download over 200 MB warns before first ACK and public state never retains chunk buffers',()=>{
 const states=[],sent=[],client=require('../remote/web/download-client').createDownloadClient({canUse:()=>true,send:m=>{sent.push(m);return true;},onChange:s=>states.push(s)});try{client.start({path:'large',cwd:'/fixture'});const reqId=sent[0].reqId;client.receive({t:'download_ready',reqId,size:201*1024*1024,name:'large.bin',mime:'application/octet-stream'});assert.match(states.at(-1).warning,/200 MB|iPhone|内存/);}finally{client.cancel();}
 const f=readyDownload();try{assert.ok(f.states.every(s=>!Object.hasOwn(s,'parts')),'onChange must not retain old parts arrays');assert.equal(f.states.at(-1).file.size,1);}finally{f.client.cancel();}
});
function helpers(t,readOnly=false,onChat=()=>assert.fail('denied file must never reach a model')){
 const dir=temp(t),work=path.join(dir,'work');fs.mkdirSync(work);const providers=[{id:'fixture',name:'fixture',baseUrl:'http://127.0.0.1:1',models:[{id:'fixture-chat',kind:'chat',enabled:true}]}];
 const req=createRequire(path.join(root,'src/helpers/mcp-server.js')),store={...req('./store'),loadHelpers:()=>({providers,agents:{zcode:{enabled:true},codex:{enabled:true},codebuddy:{enabled:true}}})};
 const ctx={require:n=>n==='./store'?store:n==='./chat-client'?{chatCompletion:onChat}:req(n),process:{env:{CD_WORKSPACE:work,CD_HELPER_READ_ONLY:readOnly?'1':'0',CD_DATA_DIR:path.join(dir,'data')},cwd:()=>work,pid:123},console,setTimeout,clearTimeout,setInterval,clearInterval,AbortController,Buffer,URL};
 const script=fs.readFileSync(path.join(root,'src/helpers/mcp-server.js'),'utf8');vm.runInNewContext(script.slice(0,script.indexOf("let buf = '';"))+'\nthis.api={askModel,runAgentOnce,toolList};',ctx);return {dir,work,api:ctx.api};
}
test('#20 ask_model explains rejected file path, allowed workspace, and remediation',async t=>{
 const f=helpers(t),outside=path.join(f.dir,'notes.txt');fs.writeFileSync(outside,'text');await assert.rejects(f.api.askModel({model:'fixture-chat',prompt:'read',files:[outside]}),e=>e.message.includes(outside)&&e.message.includes(f.work)&&/prompt/.test(e.message)&&/工作区/.test(e.message));
});
for(const name of ['helpers.json','.env','.env.local','id_rsa','private.pem','.ssh/id_ed25519','helpers.json.bak','secrets.txt','api-key.txt','api_key.json','secret.txt','credentials-prod.json','auth.json'])test('#20 sensitive workspace file stays denied: '+name,async t=>{const f=helpers(t),file=path.join(f.work,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'synthetic-private');await assert.rejects(f.api.askModel({model:'fixture-chat',prompt:'read',files:[file]}),/敏感|不允许|拒绝/);});
test('#21 unsupported read-only helper names alternatives and explicit writable fallback',t=>{
 const f=helpers(t);assert.throws(()=>f.api.runAgentOnce({agent:'zcode',task:'read',read_only:true}),e=>/read_only:false/.test(e.message)&&/只分析不改文件/.test(e.message)&&/codex/.test(e.message));
 const desc=f.api.toolList().find(t=>t.name==='run_agent');assert.match(desc.description,/codex[^\n]*支持只读/);assert.match(desc.description,/zcode[^\n]*不支持只读/);
 const ro=helpers(t,true);assert.throws(()=>ro.api.runAgentOnce({agent:'zcode',task:'read',read_only:false}),/不能放宽/);
});

test('#20 ordinary source files with API key terminology can still be attached',async t=>{let request;const f=helpers(t,false,async value=>{request=value;return {text:'fixture answer'};}),file=path.join(f.work,'api-key-dialog.js');fs.writeFileSync(file,'// ordinary settings UI source');const result=await f.api.askModel({model:'fixture-chat',prompt:'review',files:[file]});assert.equal(result.isError,false);assert.match(request.prompt,/ordinary settings UI source/);assert.match(result.content[0].text,/fixture answer/);});
for(const [name,body] of [['private_key.txt','synthetic credential'],['private-key.json','{}'],['renamed.txt','-----BEGIN PRIVATE KEY-----\nSYNTHETIC-NOT-A-KEY\n-----END PRIVATE KEY-----'],['service-account.json','{"type":"service_account","private_key":"SYNTHETIC-NOT-A-KEY"}']])test('#20 renamed private key content stays denied: '+name,async t=>{const f=helpers(t),file=path.join(f.work,name);fs.writeFileSync(file,body);await assert.rejects(f.api.askModel({model:'fixture-chat',prompt:'read',files:[file]}),/敏感|拒绝/);});
