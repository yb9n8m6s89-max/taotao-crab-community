'use strict';
const fs=require('node:fs'), path=require('node:path');
const {setTimeout:sleep}=require('node:timers/promises');
const {need,Notice}=require('./import');
const sys=require('./system');
const guard=require('../netguard-templates');
const {buildXrayClientConfig,checkAnthropicRegion,coloToTimezone}=require('../node-parser');
const {readNetguardStatus}=require('../../src/netguard-status');
const {validConfig}=require('../../src/app-config');
const APP='小螃蟹.app';
function locations(home,appRoot=home,cliVersion) {
  need(typeof cliVersion==='string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(cliVersion),'安装清单的 CLI 版本无效，请重新获取安装包。');
  const at=(...parts)=>path.join(home,...parts);
  return {
    home, appRoot, guard:at('.config/claude-netguard'), data:at('Library/Application Support/TaotaoCrab-GPT'),
    cliVersion,cli:at('.local/share/claude/versions',cliVersion), bin:at('.local/bin/claude'),
    browser:at('.local/bin/chrome-claude'), app:path.join(appRoot,'Applications',APP),
    agents:['xray','gate'].map(s=>at('Library/LaunchAgents/com.claude.netguard.'+s+'.plist')),
  };
}
function clean(p) {
  const paths=[...[p.home,p.appRoot].flatMap(dir=>[APP,'小螃蟹 GPT.app','桃桃的螃蟹.app'].map(name=>path.join(dir,'Applications',name))),p.guard,p.data,p.app,p.bin,p.browser,...p.agents,path.dirname(p.cli),
    ...['.claude','.claude.json','Applications/桃桃的螃蟹.app','Library/Application Support/Claude-CLI-Desktop',
    'Library/Application Support/Google/Chrome-Claude-Isolated','Library/LaunchAgents/com.claude.netguard.sslocal.plist'].map(x=>path.join(p.home,x))];
  for(const dest of paths){
    need(!sys.exists(dest),'检测到已有安装或账号目录，已停止，不会清理或覆盖。');
    const root=dest.startsWith(p.appRoot+path.sep)?p.appRoot:p.home;
    for(let dir=path.dirname(dest);dir!==root;dir=path.dirname(dir)){
      need(dir.startsWith(root+path.sep),'目录不符合本机安装要求。');
      const st=fs.lstatSync(dir,{throwIfNoEntry:false});
      need(!st || st.isDirectory(),'检测到链接或目录异常，未写入。');
    }
  }
}
function render(p,node,probe,write) {
  const privateFile=(name,content,mode)=>write(path.join(p.guard,name),content,mode);
  // Launchd reads only a Keychain reference. No reusable node credentials on disk.
  privateFile('xray.json',JSON.stringify({service:'local.taotao.crab.proxy'}));
  privateFile('run-xray',`#!/bin/sh
set -eu
/usr/bin/security find-generic-password -s local.taotao.crab.proxy -a xray -w | "$HOME/.config/claude-netguard/xray" run -format json -c stdin:
`,0o700);
  privateFile('netguard.env',guard.buildNetguardEnv({proxyServer:node.host,proxyPort:node.port,
    expectedExitIp:probe.ip,expectedLoc:probe.loc,nodeTz:coloToTimezone(probe.colo,probe.loc)}));
  privateFile('gate.py',guard.buildGatePy());
  privateFile('claude.sb',guard.buildClaudeSb());
  privateFile('claude-taotao.sb',guard.buildClaudeTaotaoSb());
  privateFile('shim-bin/open',guard.buildOpenShim({candidateLogin:true}),0o700);
  privateFile('claude-taotao',guard.buildClaudeTaotao({candidateLogin:true}),0o700);
  privateFile('claude-guarded',guard.buildClaudeGuarded(),0o700);
  write(p.bin,guard.buildClaudeCliWrapper(),0o700);
  write(p.browser,guard.buildChromeClaude(),0o700);
  const config={language:'zh',permissionMode:'default',claudePath:path.join(p.guard,'claude-taotao'),
    disableCliUpdates:true,claudeWindowAllowOfficial:false,remote:{enabled:false},onboardingDone:false};
  need(validConfig(config),'初始配置校验未通过。');
  write(path.join(p.data,'config.json'),JSON.stringify(config,null,2));
  const agents=[[path.join(p.guard,'run-xray')],
    ['/usr/bin/python3','-I','-u',path.join(p.guard,'gate.py')]];
  p.agents.forEach((file,i)=>write(file,sys.plist(path.basename(file,'.plist'),agents[i])));
}
function live(p,probe) {
  const status=readNetguardStatus(path.join(p.guard,'logs/state.json'));
  return status?.status==='OPEN' && status.exitIp===probe.ip && status.loc===probe.loc;
}
async function confirmGate(p,probe,platform){
  for(let n=0;n<120&&!live(p,probe);n++) await sleep(1000);
  need(live(p,probe),'保护服务未能开始转发，已停止。');
  const actual=await platform.trace(17890);
  need(live(p,probe) && actual.ip===probe.ip && actual.loc===probe.loc,'网络状态已变化，请重新检查。');
}
async function install({home,disk,payload,hashes,node,progress=()=>{}},platform=sys) {
  let stored=false;
  const p=locations(home,disk?.root||home,hashes?.cliVersion);
  const checkStorage=()=>{if(!disk)return;try{require('./storage').checkDisk(home,disk);}catch(e){throw new Notice(e.message);}};
  checkStorage();
  let step,stage,committed=false;
  const advance=name=>{step=name;progress(name);};
  const owned=[],started=[];
  const dir=d=>{
    if(sys.exists(d)){need(fs.lstatSync(d).isDirectory(),'目标不是普通目录。');return;}
    dir(path.dirname(d));fs.mkdirSync(d,{mode:0o700});owned.push([d,true]);
  };
  const write=(file,data,mode=0o600)=>{
    dir(path.dirname(file));
    const fd=fs.openSync(file,'wx',mode);
    owned.push([file,false]);try{fs.writeFileSync(fd,data);}finally{fs.closeSync(fd);}
  };
  function copy(name,to){
    dir(path.dirname(to));
    fs.copyFileSync(path.join(payload,name),to,fs.constants.COPYFILE_EXCL);
    owned.push([to,false]);fs.chmodSync(to,0o700);
  }
  try {
    advance('检查新机环境');
    need(node,'请先选择一个节点。');
    clean(p);
    const ready=await platform.inspect(home);
    need(ready.mac&&ready.fresh&&ready.python&&ready.chrome,'请先完成新机检查。');
    await platform.freePort(17890);await platform.freePort(17891);
    advance('核对安装包和官方签名');
    await platform.integrity(payload,hashes);
    advance('检查网络组件与所选节点，首次启动可能需要两分钟');
    const result=await platform.probe(node,path.join(payload,'xray'));
    need(/^[A-Z]{2}$/.test(result?.loc||'') && checkAnthropicRegion(result.loc).supported,
      '当前地区不符合安装条件或无法确认，已停止安装。');
    advance('准备小螃蟹和官方 CLI');
    clean(p);
    checkStorage();
    dir(path.dirname(p.app));
    stage=fs.mkdtempSync(path.join(path.dirname(p.app),'.crab-stage-'));
    await platform.unpack(payload,stage);
    clean(p);
    dir(p.guard);dir(path.join(p.guard,'logs'));
    copy('claude-cli',p.cli);copy('xray',path.join(p.guard,'xray'));
    if(platform.storeProxy){
      await platform.storeProxy(JSON.stringify(buildXrayClientConfig(node)));
      stored=true;
    }
    render(p,node,result,write);
    advance('启动并验证登录后自动运行的保护服务');
    for(const file of p.agents){await platform.start(file);started.push(file);}
    await confirmGate(p,result,platform);
    advance('确认受保护的 CLI 可以启动');
    await platform.checkCLI(p);
    need(live(p,result),'保护状态已失效，未开放登录。');
    need(!sys.exists(p.app),'应用目录发生变化，已停止。');
    advance('等待系统管理员确认并核实防火墙');
    checkStorage();
    await platform.activate(node);
    committed=true;
    need(!sys.exists(p.app),'已有同名应用，未覆盖。');
    fs.renameSync(path.join(stage,APP),p.app);
    progress('安装完成');
    return {app:p.app,ready:live(p,result)};
  } catch(e) {
    if(!committed){
      if(stored)await platform.removeProxy().catch(()=>{});
      for(const file of started.reverse())try{await platform.stop(file);}catch{}
      // Only unlink objects created by this attempt. Never recurse into an existing installation.
      for(const [file,isDir] of owned.reverse()){
        try{isDir?fs.rmdirSync(file):fs.unlinkSync(file);}catch{}
      }
      if(owned.some(([file])=>file===p.guard)) {
        // The new gate can create its logs between bootstrap and a failed check.
        for(const name of ['gate.log','state.json','state.json.tmp','taotao-wrapper.log']){
          try{fs.unlinkSync(path.join(p.guard,'logs',name));}catch{}
        }
        for(const name of ['logs',''])try{fs.rmdirSync(path.join(p.guard,name));}catch{}
      }
    }
    if(e instanceof Notice)throw e;
    throw new Notice(step+'未完成。'+(committed?'已保留本机保护配置，请先检查安装状态。':'请检查环境后重试。'));
  } finally {if(stage)fs.rmSync(stage,{recursive:true,force:true});}
}
module.exports={install,locations,render,live,clean};
