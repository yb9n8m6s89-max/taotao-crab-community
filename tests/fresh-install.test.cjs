'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const root=process.env.CRAB_PACKED_CODE || path.resolve(__dirname,'..');
const {install,locations,live,clean}=require(root+'/installer/fresh/install');
const {readNodes}=require(root+'/installer/fresh/import');
const sys=require(root+'/installer/fresh/system');
const {createClaudeLogin}=require('../src/claude-login');
const {buildClaudeSb,buildClaudeTaotaoSb}=require('../installer/netguard-templates');
const raw={type:'SS',host:'192.0.2.4',port:'3344',method:'aes-256-gcm',password:'fixture-credential'};
const node=readNodes(JSON.stringify(raw))[0].node;
const probe={ip:'203.0.113.45',loc:'AU',colo:'MEL'};
function workspace(t){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'crab-fresh-check-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const home=path.join(base,'测试 Mac'),payload=path.join(base,'payload');
  fs.mkdirSync(home);fs.mkdirSync(payload);
  const hashes={cliVersion:'2.1.330'},p=locations(home,home,hashes.cliVersion);
  fs.writeFileSync(payload+'/xray','non-executable fixture');
  fs.writeFileSync(payload+'/claude-cli','#!/bin/sh\nexec "'+process.execPath+'" "'+path.resolve(__dirname,'fixtures/claude-login/fake-claude.cjs')+'" "$@"\n');
  const calls=[];
  const platform={
    inspect:async()=>({mac:true,chrome:true,python:true,fresh:true}),freePort:async()=>{},
    integrity:async()=>{},probe:async()=>probe,
    unpack:async(_,dir)=>fs.mkdirSync(path.join(dir,path.basename(p.app))),
    start:async file=>{
      calls.push('start');
      if(file===p.agents[1])fs.writeFileSync(p.guard+'/logs/state.json',JSON.stringify({status:'OPEN',ts:new Date().toISOString(),exit_ip:probe.ip,loc:probe.loc}));
    },
    stop:async()=>calls.push('stop'),trace:async()=>probe,
    activate:async()=>calls.push('admin'),checkCLI:async()=>calls.push('cli'),
  };
  return {args:{home,payload,node,hashes},p,platform,calls};
}
test('JSON file, array, selected node and masked label',()=>{
  for(const list of [[raw],{servers:[raw]},{nodes:[raw]},{proxies:[raw]},{configs:[raw]}]){
    const rows=readNodes('\uFEFF'+JSON.stringify(list));assert.deepEqual(rows[0].node,node);assert(!rows[0].label.includes(raw.password));
  }
  const options=readNodes(JSON.stringify([{...raw,port:0},raw,{...raw,type:'Trojan'},{type:'VLESS',host:raw.host,port:443,password:'11111111-1111-4111-8111-111111111111'}]));
  assert.deepEqual(options.map(x=>x.node?.protocol),[undefined,'shadowsocks','trojan','vless']);
});
test('unsupported and malformed JSON fail closed without echoing secrets',()=>{
  for(const data of [null,{},[],{...raw,type:'unsupported'},{...raw,host:'$(touch x)'},{...raw,port:65536},{...raw,plugin:'foo'},{...raw,obfs:'grpc'},{...raw,allowInsecure:true}]){
    assert.throws(()=>readNodes(JSON.stringify(data)),e=>!e.message.includes(raw.password));
  }
  assert.throws(()=>readNodes('not-json'));assert.throws(()=>readNodes('x'.repeat(1024*1024+1)));
});
test('system script syntax, admin input boundary and plist; never execute privileged commands',()=>{
  const body=sys.systemInstall(node);
  assert(body.includes('to 192.0.2.4 port 3344'));assert(!body.includes(raw.password));assert(!body.includes('$HOME'));assert(body.includes('load anchor'));assert(body.includes('Status: Enabled'));
  assert.throws(()=>sys.systemInstall({...node,host:'192.0.2.1;false'}));
  execFileSync('/bin/sh',['-n'],{input:body});
  if(process.platform==='darwin')execFileSync('/usr/bin/plutil',['-lint','-'],{input:body.split("<<'BOOT'\n")[1].split('\nBOOT')[0]});
});
test('clean Mac, no assistant tools installed, fresh config and automatic background services',async t=>{
  const {args,p,platform,calls}=workspace(t);
  const result=await install(args,platform);
  assert.match(fs.readFileSync(p.guard+'/netguard.env','utf8'),/^NODE_TZ="Australia\/Melbourne"$/m);
  assert(result.ready);assert.deepEqual(calls,['start','start','cli','admin']);assert(fs.existsSync(result.app));
  assert.deepEqual(JSON.parse(fs.readFileSync(p.data+'/config.json')).remote,{enabled:false});
  const conf=JSON.parse(fs.readFileSync(p.data+'/config.json'));
  assert.equal(conf.claudePath,p.guard+'/claude-taotao');assert(conf.disableCliUpdates);assert(!conf.claudeWindowAllowOfficial);
  assert.equal(fs.statSync(p.guard+'/xray.json').mode&511,384);
  for(const file of p.agents){
    assert.match(fs.readFileSync(file,'utf8'),/RunAtLoad.*KeepAlive/);
    if(process.platform==='darwin')execFileSync('/usr/bin/plutil',['-lint',file]);
  }
  for(const f of [p.bin,p.browser,p.guard+'/shim-bin/open',p.guard+'/claude-taotao',p.guard+'/claude-guarded'])execFileSync('/bin/sh',['-n',f]);
  assert.equal(fs.readFileSync(p.guard+'/claude.sb','utf8'),buildClaudeSb());
  assert.equal(fs.readFileSync(p.guard+'/claude-taotao.sb','utf8'),buildClaudeTaotaoSb());
  assert(!live(p,{...probe,ip:'192.0.2.2'}));
  fs.writeFileSync(p.guard+'/logs/state.json',JSON.stringify({ts:new Date(Date.now()-60000).toISOString(),status:'OPEN',exit_ip:probe.ip,loc:probe.loc}));
  assert(!live(p,probe));await assert.rejects(install(args,platform));assert(fs.existsSync(result.app));
});
for(const fn of ['freePort','integrity','probe','unpack','start','trace','checkCLI','activate']){
  test('failure stops installation and rolls back only owned files at '+fn,async t=>{
    const {args,p,platform,calls}=workspace(t);
    platform[fn]=async()=>{throw Error(raw.password);};
    await assert.rejects(install(args,platform),e=>!e.message.includes(raw.password));
    clean(p);assert.equal(calls.filter(x=>x==='stop').length,calls.filter(x=>x==='start').length);
    assert(!fs.existsSync(p.app));assert(!fs.existsSync(p.cli));assert(!fs.existsSync(p.guard));
  });
}
test('existing install and symlinks untouched',async t=>{
  const {args,p,platform,calls}=workspace(t);
  fs.symlinkSync(args.payload,p.home+'/.config');
  await assert.rejects(install(args,platform));assert.deepEqual(calls,[]);
  fs.unlinkSync(p.home+'/.config');fs.mkdirSync(p.guard,{recursive:true});
  fs.writeFileSync(p.guard+'/important','keep');await assert.rejects(install(args,platform));
  assert.equal(fs.readFileSync(p.guard+'/important','utf8'),'keep');
});
test('no Chrome or Python means no install and no login',async t=>{
  for(const k of ['chrome','python','mac','fresh']){
    const {args,platform,calls}=workspace(t);platform.inspect=async()=>({mac:true,chrome:true,fresh:true,python:true,[k]:false});
    await assert.rejects(install(args,platform));assert.deepEqual(calls,[]);
  }
});
for(const channel of ['TaotaoCrab-GPT','Claude-CLI-Desktop','TaotaoCrab-Login'])
test('generated macOS wrapper in real sandbox delivers only mock URL and mock CLI confirms callback '+channel,{skip:process.platform!=='darwin',timeout:30000},async t=>{
  const {args,p,platform}=workspace(t);await install(args,platform);
  const before={...process.env};t.after(()=>{for(const k of Object.keys(process.env))if(!(k in before))delete process.env[k];Object.assign(process.env,before);});
  Object.assign(process.env,{HOME:p.home,FAKE_CLAUDE_STATE:p.home+'/mock-status',FAKE_LOGIN_MODE:'success'});
  let opened=0;
  const fakeChrome=path.join(p.home,'placeholder');fs.writeFileSync(fakeChrome,'');
  const auth=createClaudeLogin({home:p.home,dataDir:path.join(p.home,'Library/Application Support',channel),guardedClaudePath:p.guard+'/claude-taotao',chromePath:fakeChrome,timeoutMs:12500,
    openChromeImpl:async url=>{
      assert.equal(new URL(url).host,'claude.com');opened++;
      const cb=new URL(new URL(url).searchParams.get('redirect_uri'));assert.equal(cb.hostname,'localhost');
      cb.hostname='127.0.0.1';cb.searchParams.set('state','success');assert((await fetch(cb,{redirect:'error'})).ok);
    }});
  const result=await auth.login();
  assert.equal(result.status,'complete',JSON.stringify({result,opened}));assert.equal(opened,1);
  const modes=fs.readFileSync(p.guard+'/logs/taotao-wrapper.log','utf8').trim().split('\n').map(s=>JSON.parse(s).mode);
  assert(modes.length>=2&&modes.every(m=>m==='guarded'));
});
test('network drops during CLI validation, no system changes or exposed application',async t=>{
  const {p,args,calls,platform}=workspace(t);
  platform.checkCLI=async()=>fs.writeFileSync(p.guard+'/logs/state.json',JSON.stringify({status:'CLOSED',ts:new Date().toISOString()}));
  await assert.rejects(install(args,platform),/保护状态已失效/);assert(!calls.includes('admin'));clean(p);
});
test('mismatched proxy check stops before the admin prompt',async t=>{
  const {p,args,calls,platform}=workspace(t);platform.trace=async()=>({...probe,ip:'192.0.2.2'});
  await assert.rejects(install(args,platform),/网络状态已变化/);assert(!calls.includes('admin'));clean(p);
});
test('do not execute optional CLI helpers or mix missing assistant status with account status',t=>{
  const {p}=workspace(t);
  fs.mkdirSync(path.dirname(p.bin),{recursive:true});
  fs.writeFileSync(path.dirname(p.bin)+'/codex','#!/bin/sh\nexit 99\n',{mode:0o700});
  assert.equal(sys.assistants(p.home).find(x=>x.name==='Codex').state,'找到命令行工具');
});
test('only compile administrator confirmation and import gate without starting any service',{skip:process.platform!=='darwin'},t=>{
  const {p}=workspace(t);
  execFileSync('/usr/bin/osacompile',['-o',p.home+'/check.scpt','-e',sys.adminCommand(node)]);
  execFileSync('/usr/bin/python3',['-I','-c','import sys;exec(compile(sys.stdin.read(),"gate.py","exec"),{"__name__":"test_only"})'],{
    input:require(root+'/installer/netguard-templates').buildGatePy(),env:{HOME:p.home,PATH:'/usr/bin:/bin'}});
});
test('新机安装拒绝本地规则不支持及格式异常的地区，尚未写安装目录',async t=>{
 for(const loc of ['HK','CN','RU','','bad']){
  const {args,p,platform,calls}=workspace(t);
  platform.probe=async()=>({...probe,loc});
  await assert.rejects(install(args,platform),/地区/);
  assert(!fs.existsSync(p.guard));assert.deepEqual(calls,[]);
 }
});
test('模拟 CLI 自检写入日志，取消管理员授权后立即重试成功',async t=>{
 const {args,p,platform}=workspace(t);
 platform.checkCLI=async()=>fs.writeFileSync(p.guard+'/logs/taotao-wrapper.log','fixture');
 platform.activate=async()=>{throw Error('cancelled');};
 await assert.rejects(install(args,platform));
 assert(!fs.existsSync(p.guard));clean(p);
 platform.activate=async()=>{};
 assert((await install(args,platform)).ready);
});

test('登录链接只交给应用创建的临时脚本，拒绝越界目录和软链接',{skip:process.platform!=='darwin'},async t=>{
  const {p}=workspace(t);
  const {buildOpenShim}=require(root+'/installer/netguard-templates');
  const open=path.join(p.home,'open'),unexpected=path.join(p.home,'other');
  fs.writeFileSync(open,buildOpenShim({candidateLogin:true}),{mode:0o700});
  const run=browser=>execFileSync(open,['https://claude.com/fixture'],{
    encoding:'utf8',env:{HOME:p.home,PATH:'/usr/bin:/bin',BROWSER:browser},stdio:'pipe'
  });
  fs.writeFileSync(unexpected,'#!/bin/sh\necho unexpected\n',{mode:0o700});
  assert.throws(()=>run(unexpected),{status:78});
  for(const name of ['TaotaoCrab-GPT','Claude-CLI-Desktop','TaotaoCrab-Login']){
    const dir=path.join(p.home,'Library/Application Support',name,'login-XyZ123');
    fs.mkdirSync(dir,{recursive:true});
    const file=path.join(dir,'browser.sh');
    fs.writeFileSync(file,'#!/bin/sh\necho received\n',{mode:0o700});
    assert.equal(run(file),'received\n');
    fs.unlinkSync(file);fs.symlinkSync(unexpected,file);
    assert.throws(()=>run(file),{status:78});
  }
});
test('本地分享链接统一校验，错误不回显',()=>{
 const a='ss://'+Buffer.from(raw.method+':'+raw.password).toString('base64url')+'@'+raw.host+':443/';
 const b='vless://'+require('crypto').randomUUID()+'@'+raw.host+':443';
 const c='trojan://'+raw.password+'@'+raw.host+':443?sni=example.org';
 assert.deepEqual(readNodes([a,b,c].join('\n')).map(x=>x.node.protocol),['shadowsocks','vless','trojan']);
 for(const s of [a+'?plugin=x',b+'?allowInsecure=1',c+'&skip-cert-verify=true',c.replace(raw.host,'example.org'),Array(301).fill(b).join('\n')])assert.throws(()=>readNodes(s),e=>!e.message.includes(raw.password));
});
test('保护新旧应用',t=>{
 const {p}=workspace(t);
 for(const name of ['小螃蟹','小螃蟹 GPT','桃桃的螃蟹']){
  const dir=path.join(p.home,'Applications',name+'.app');fs.mkdirSync(dir,{recursive:true});assert.throws(()=>clean(p));fs.rmdirSync(dir);
 }
});
