'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {loadSettings}=require('../scripts/start-voice-test-relay.cjs');
const http=require('node:http'),{spawnSync}=require('node:child_process');
function fixture(t){
  const dir=fs.mkdtempSync(path.join(process.env.CD_DATA_DIR||(process.env.CD_TEST_TMP || require('node:os').tmpdir()),'relay-launch-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const model=id=>({id,kind:'chat',enabled:true});
  const local={id:'temporary',enabled:true,protocol:'anthropic',anthropicAuth:'api-key',baseUrl:'http://127.0.0.1:56209/',apiKey:'fixture-local-only',models:[model('glm-5.3-flash')]};
  const source={id:'configured',enabled:true,protocol:'anthropic',baseUrl:'https://open.bigmodel.cn/api/anthropic',apiKey:'fixture-upstream-only',models:[model('glm-5.3-flash'),model('glm-5.3')]};
  const tempFile=path.join(dir,'temporary.json'),sourceFile=path.join(dir,'source.json');
  const save=()=>{fs.writeFileSync(tempFile,JSON.stringify({enabled:true,providers:[local]}));fs.writeFileSync(sourceFile,JSON.stringify({enabled:true,providers:[source]}));};save();
  return {local,source,save,tempFile,sourceFile,args:[tempFile,sourceFile,'temporary','configured',path.join(dir,'ledger.json'),'100']};
}
test('launcher reads existing credentials without writing either config and selects only shared enabled chat models',t=>{
  const f=fixture(t),before=[fs.readFileSync(f.tempFile),fs.readFileSync(f.sourceFile)],settings=loadSettings(f.args);
  assert.equal(settings.port,56209);assert.equal(settings.routePath,'/v1/messages');assert.equal(settings.upstreamUrl,'https://open.bigmodel.cn/api/anthropic/v1/messages');
  assert.equal(settings.localToken,f.local.apiKey);assert.equal(settings.upstreamToken,f.source.apiKey);assert.deepEqual(settings.models,['glm-5.3-flash']);assert.equal(settings.limit,100);
  assert.deepEqual(fs.readFileSync(f.tempFile),before[0]);assert.deepEqual(fs.readFileSync(f.sourceFile),before[1]);assert.equal(fs.existsSync(settings.ledgerPath),false);
});
test('launcher rejects misrouted hosts, embedded URL credentials and disabled or unmatched providers with a fixed error',t=>{
  for(const change of [f=>f.local.baseUrl='http://0.0.0.0:56209/',f=>f.source.baseUrl='https://other.invalid/api/anthropic',f=>f.source.baseUrl='https://fixture:fixture@open.bigmodel.cn/api/anthropic',f=>f.source.enabled=false,f=>f.source.models=[],f=>f.local.anthropicAuth='bearer']){
    const f=fixture(t);change(f);f.save();assert.throws(()=>loadSettings(f.args),{message:'测试聊天连接配置无效'});
  }
});
test('launcher requires an explicit bounded new allowance and never creates a ledger while only loading settings',t=>{
  const f=fixture(t);for(const limit of ['','-1','1.5','101','100x'])assert.throws(()=>loadSettings([...f.args.slice(0,5),limit]),{message:'测试聊天连接配置无效'});
  assert.equal(loadSettings([...f.args.slice(0,5),'0']).limit,0);assert.equal(fs.existsSync(f.args[4]),false);
});
test('unlimited testing must be explicitly requested and still keeps a counting ledger path',t=>{
  const f=fixture(t),settings=loadSettings([...f.args.slice(0,5),'unlimited']);assert.equal(settings.limit,null);assert.equal(settings.ledgerPath,f.args[4]);
  assert.throws(()=>loadSettings(f.args.slice(0,5)),{message:'测试聊天连接配置无效'});
});
test('a relay survives its launching process and preserves its ledger across a full process restart without upstream calls',async t=>{
  const f=fixture(t),reservation=http.createServer();await new Promise(resolve=>reservation.listen(0,'127.0.0.1',resolve));
  const port=reservation.address().port;await new Promise(resolve=>reservation.close(resolve));f.local.baseUrl=`http://127.0.0.1:${port}/`;f.save();
  const ledger=f.args[4];fs.writeFileSync(ledger,JSON.stringify({limit:100,used:7}),{mode:0o600});
  const pids=[];t.after(()=>{for(const pid of pids)try{process.kill(pid,'SIGTERM');}catch{}});
  const launch=()=>{
    const parent=spawnSync(process.execPath,['-e',`const {spawn}=require('node:child_process');const child=spawn(process.execPath,process.argv.slice(1),{detached:true,stdio:'ignore'});child.unref();console.log(child.pid);`,path.resolve(__dirname,'../scripts/start-voice-test-relay.cjs'),...f.args],{encoding:'utf8',timeout:3000});
    assert.equal(parent.status,0,parent.stderr);const pid=Number(parent.stdout.trim());assert.ok(pid>0);pids.push(pid);return pid;
  };
  async function responds(expected){for(let i=0;i<100;i++){let online=false;try{const res=await fetch(`http://127.0.0.1:${port}/v1/messages`,{signal:AbortSignal.timeout(300)});await res.text();online=true;}catch{}if(online===expected)return;await new Promise(resolve=>setTimeout(resolve,25));}assert.fail('Detached relay lifecycle did not settle');}
  const first=launch();await responds(true);assert.deepEqual(JSON.parse(fs.readFileSync(ledger)),{limit:100,used:7});process.kill(first,'SIGTERM');await responds(false);
  const second=launch();await responds(true);assert.deepEqual(JSON.parse(fs.readFileSync(ledger)),{limit:100,used:7});process.kill(second,'SIGTERM');await responds(false);
});
test('the real chat client streams a low-latency voice reply and parses a non-streaming plan through the relay',async t=>{
  const f=fixture(t),{createRelay}=require('../scripts/voice-test-relay.cjs'),{chatCompletion}=require('../src/helpers/chat-client'),calls=[];
  const server=createRelay({...loadSettings(f.args),fetchImpl:async(_url,init)=>{
    const body=JSON.parse(init.body);calls.push(body);assert.equal(init.headers.Authorization,'Bearer '+f.source.apiKey);assert.equal(init.headers['x-api-key'],undefined);
    if(body.stream)return new Response('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"合成回复"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',{headers:{'Content-Type':'text/event-stream'}});
    return new Response(JSON.stringify({content:[{type:'text',text:'合成方案'}]}),{headers:{'Content-Type':'application/json'}});
  }});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const provider={...f.local,presetId:'zhipu-cn',baseUrl:`http://127.0.0.1:${server.address().port}/`};
  const chunks=[],reply=await chatCompletion({provider,model:'glm-5.3-flash',prompt:'合成问题',maxTokens:2000,lowLatency:true,onText:delta=>chunks.push(delta),timeoutMs:2000});
  assert.equal(reply.text,'合成回复');assert.deepEqual(chunks,['合成回复']);assert.deepEqual(calls[0].output_config,{effort:'low'});
  const plan=await chatCompletion({provider,model:'glm-5.3-flash',prompt:'合成方案请求',maxTokens:3000,timeoutMs:2000});assert.equal(plan.text,'合成方案');assert.equal(calls[1].max_tokens,3000);assert.equal(calls.length,2);
});
