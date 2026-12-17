'use strict';
// Run with an isolated TMPDIR and a packaged candidate. Only synthetic identities and loopback.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict'),{spawn}=require('node:child_process');
const {fixture}=require('../../remote/test/relay-fixture.cjs');
async function run(){
 const bundle=fs.realpathSync(process.argv[2]);
 assert(!bundle.startsWith('/Applications/'));
 const relay=await fixture(null),root=fs.mkdtempSync(path.join(os.tmpdir(),'paired-')),home=root+'/home',data=root+'/data',cwd=root+'/project',stub=home+'/.config/claude-netguard/claude-taotao';
 const calls=[];
 const model=http.createServer(async(req,res)=>{
  let s='';for await(const chunk of req)s+=chunk;
  const body=JSON.parse(s);calls.push(body);
  console.log('local model',req.url,body.reasoning_effort);
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{role:'assistant',content:'清单核验完毕'}}]}));
 });
 let app,phone;
 try{
  await new Promise(r=>model.listen(0,'127.0.0.1',r));
  for(const p of [path.dirname(stub),data,cwd])fs.mkdirSync(p,{recursive:true});
  fs.writeFileSync(stub,'#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.330 (Claude Code)"; exit 0;fi\nexit 1\n',{mode:0o700});
  fs.writeFileSync(data+'/config.json',JSON.stringify({currentWorkspace:cwd,workspaces:[cwd],remote:{enabled:true,url:'ws://127.0.0.1:'+relay.port+'/tt/ws/agent',token:relay.token},model:'ext:demo/demo',tray:false,hotkey:'',permissionMode:'bypassPermissions',remoteSafeMode:false,claudePath:stub,disableCliUpdates:true,claudeWindowAllowOfficial:false,onboardingDone:false}));
  fs.writeFileSync(data+'/helpers.json',JSON.stringify({providers:[{id:'demo',name:'本机模拟',enabled:true,apiKey:'fixture',protocol:'openai',baseUrl:'http://127.0.0.1:'+model.address().port+'/v1',models:[{id:'demo',kind:'chat',effortLevels:['low','high']}]}],extensions:{computer:false,mac:false,browser:false,glm:false},customMcp:[{id:'test',name:'模拟插件',type:'stdio',enabled:true,command:'/usr/bin/false',args:[]}]}));
  const store=require('../../src/group-chat/store').createGroupChatStore(data);
  store.createGroup({name:'联调协作',cwd,members:[{engineType:'model',engineId:'demo/demo',name:'编辑',roleId:'ceo-pm',isLeader:true}]});
  const env={npm_config_offline:'true',HOME:home,TMPDIR:root,CD_DATA_DIR:data,CD_HELPERS_FILE:data+'/helpers.json',CLAUDE_CONFIG_DIR:home+'/.claude',PATH:'/usr/bin:/bin:/usr/sbin:/sbin',SHELL:'/bin/zsh',LANG:'zh_CN.UTF-8'};
  const flags=['--disable-background-networking','--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=localhost;127.0.0.1'];
  app=spawn(bundle+'/Contents/MacOS/TaotaoCrab',flags,{env,cwd,stdio:'inherit'});
  phone=spawn(require('electron'),[path.join(__dirname,'relay-phone.cjs'),...flags],{cwd,env:{...env,ORIGIN:relay.origin,COOKIE:relay.cookies[0]},stdio:'inherit',timeout:55000});
  const status=await new Promise(r=>phone.on('exit',r));assert.equal(status,0);
  assert(calls.some(body=>body.reasoning_effort==='high'&&JSON.stringify(body.messages).includes('生成核对报告')));
  const file=fs.readdirSync(cwd,{recursive:true}).find(s=>s.endsWith('清单.txt'));assert(file);assert.equal(fs.readFileSync(path.join(cwd,file),'utf8'),'测试文件');
  console.log('PAIRED_PASS');
 }finally{
  for(const child of [phone,app])if(child&&child.exitCode===null&&!child.signalCode){child.kill();const timer=setTimeout(()=>child.kill('SIGKILL'),3500);await new Promise(r=>child.once('exit',r));clearTimeout(timer);}
  model.close();await relay.close();await fs.promises.rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:120});
 }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
