'use strict';
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), net=require('node:net');
const {promisify}=require('node:util');
const {spawn,execFile}=require('node:child_process');
const {setTimeout:sleep}=require('node:timers/promises');
const {createHash}=require('node:crypto');
const {buildInstallPfSh}=require('../netguard-templates');
const {buildXrayClientConfig}=require('../node-parser');
const {Notice,need}=require('./import');
const localEnv=()=>({HOME:os.homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'en_US.UTF-8',TMPDIR:os.tmpdir()});
async function run(bin,args,timeout=30000) {
  return (await promisify(execFile)(bin,args,{timeout,env:localEnv(),maxBuffer:1024*1024})).stdout;
}
async function digest(file) {
  const h=createHash('sha256');
  for await(const data of fs.createReadStream(file))h.update(data);
  return h.digest('hex');
}
const exists=p=>!!fs.lstatSync(p,{throwIfNoEntry:false});
async function freePort(port) {
  const server=net.createServer(s=>s.destroy());
  return new Promise((resolve,reject)=>{
    server.on('error',()=>reject(new Notice('本机网络端口已使用，未安装第二套服务。')));
    server.listen(port,'127.0.0.1',()=>{const actual=server.address().port;server.close(()=>resolve(actual));});
  });
}
function assistants(home) {
  const dirs=['/opt/homebrew/bin','/usr/local/bin',path.join(home,'.local/bin'),path.join(home,'.npm-global/bin')];
  return [['Cursor',['cursor-agent','agent']],['Codex',['codex']],['agy',['agy']]].map(([name,bins])=>{
    const cli=dirs.some(dir=>bins.some(bin=>{try{fs.accessSync(path.join(dir,bin),fs.constants.X_OK);return true;}catch{return false;}}));
    const app=['/Applications',path.join(home,'Applications')].some(dir=>exists(path.join(dir,name+'.app')));
    return {name,state:cli?'找到命令行工具':app?'仅找到桌面应用':'常用目录未找到'};
  });
}
async function inspect(home){
  const chrome=['/Applications',path.join(home,'Applications')].some(dir=>exists(path.join(dir,'Google Chrome.app/Contents/MacOS/Google Chrome')));
  let python=false;
  try {
    await run('/usr/bin/xcode-select',['-p']);
    await run('/usr/bin/python3',['-I','-c','import asyncio,ssl;assert hasattr(asyncio,"to_thread");ssl.create_default_context()']);
    python=true;
  } catch {}
  const fresh=![...['/Applications',path.join(home,'Applications')].flatMap(dir=>['小螃蟹.app','小螃蟹 GPT.app','桃桃的螃蟹.app'].map(name=>path.join(dir,name))),'/etc/pf.anchors/com.claude.guard','/etc/pf.conf.bak.claude-netguard',
    '/Library/LaunchDaemons/com.claude.netguard.pf.plist'].some(exists);
  return {chrome,python,fresh,mac:process.platform==='darwin' && process.arch==='arm64' && exists('/usr/bin/sandbox-exec'),
    tools:assistants(home)};
}
// A proxy-only health check. No Claude requests, no credentials in argv or logs.
async function trace(port){
  const body=await run('/usr/bin/curl',['-q','-fsS','--noproxy','','--max-time','12','--proxy','http://127.0.0.1:'+port,'https://1.1.1.1/cdn-cgi/trace']);
  const ip=body.match(/^ip=([^\s]+)$/m)?.[1],loc=body.match(/^loc=([A-Z]{2})$/m)?.[1];
  need(net.isIP(ip||'') && loc,'未取得有效的转发测试结果，已停止。');
  const colo=body.match(/^colo=([A-Z]{3})\r?$/m)?.[1];
  return {ip,loc,...(colo?{colo}:{})};
}
async function probe(node,xray) {
  const port=await freePort(0);
  let child;
  try {
    const config=JSON.stringify(buildXrayClientConfig(node,{localPort:port}));
    child=spawn(xray,['run','-format','json','-c','stdin:'],{env:localEnv(),stdio:['pipe','ignore','ignore']});
    child.stdin.on('error',()=>{});child.stdin.end(config);
    let failed=false;child.once('error',()=>{failed=true;});
    await sleep(1400);
    if(failed || child.exitCode!==null)throw Error();
    const result=await trace(port);
    if(child.exitCode!==null || child.signalCode)throw Error();
    return result;
  }catch(error){if(error instanceof Notice)throw error;throw new Notice('连接检查未通过。请检查所选的 JSON 节点和网络，没有安装或访问 Claude。');}
  finally{if(child?.pid && child.exitCode===null)child.kill();}
}
function plist(name,args) {
  const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  return '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Label</key><string>'+name+
    '</string><key>ProgramArguments</key><array>'+args.map(s=>'<string>'+escape(s)+'</string>').join('')+
    '</array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/></dict></plist>\n';
}
// Use only the original rule literals and boot plist. Never execute scripts or
// read configuration files in a writable home directory with admin privileges.
function systemInstall(node){
  need(net.isIP(node.host) && !node.host.includes('%') && Number.isInteger(node.port) && node.port>0 && node.port<=65535,'节点地址不符合要求');
  const src=buildInstallPfSh();
  const extract=tag=>{
    const marker=tag==='PF_EOF'?tag:"'"+tag+"'";
    const start=src.split('<<'+marker+'\n')[1];
    need(start?.includes('\n'+tag+'\n'),'缺少预期的系统模板。');
    return start.split('\n'+tag+'\n')[0];
  };
  const rules=extract('PF_EOF').replace('$EXIT_IP',node.host).replace('$EXIT_PORT',String(node.port));
  const boot=extract('PLIST_EOF'), anchor=extract('PFCONF_EOF');
  need(rules.includes('block drop out') && anchor.includes('load anchor') && boot.includes('<plist'),'系统规则模板不完整');
  return `set -eu
export PATH=/usr/bin:/usr/sbin:/bin:/sbin
umask 022
conf=/etc/pf.conf
bak=/etc/pf.conf.bak.claude-netguard
rule=/etc/pf.anchors/com.claude.guard
daemon=/Library/LaunchDaemons/com.claude.netguard.pf.plist
[ -f "$conf" ] && [ ! -L "$conf" ] || exit 1
for file in "$bak" "$rule" "$daemon"; do
  if [ -e "$file" ] || [ -L "$file" ]; then exit 1; fi
done
if grep -q 'com[.]claude[.]guard' "$conf"; then exit 1; fi
if launchctl print system/com.claude.netguard.pf >/dev/null 2>&1; then exit 1; fi
cp -p "$conf" "$bak"
rollback() {
  launchctl bootout system/com.claude.netguard.pf >/dev/null 2>&1 || :
  cp -p "$bak" "$conf" && pfctl -f "$conf" && rm -f "$bak" "$daemon" "$rule"
}
trap rollback EXIT
cat > "$rule" <<'RULE'
${rules}
RULE
cat >> "$conf" <<'ENTRY'

${anchor}
ENTRY
cat > "$daemon" <<'BOOT'
${boot}
BOOT
plutil -lint "$daemon"
pfctl -nf "$conf"
launchctl bootstrap system "$daemon"
for n in 1 2 3 4 5; do
 sleep 1
 if pfctl -s info 2>/dev/null | grep -q 'Status: Enabled' && pfctl -a com.claude.guard -sr 2>/dev/null | grep -q 'block drop out'; then
  trap - EXIT
  exit 0
 fi
done
exit 1`;
}
function adminCommand(node){
  const script=systemInstall(node);
  const literal=script.replaceAll('\\','\\\\').replaceAll('"','\\"');
  return 'do shell script "'+literal+'" with administrator privileges';
}
async function activate(node){
  try{await run('/usr/bin/osascript',['-e',adminCommand(node)],180000);}
  catch{throw new Notice('系统保护未通过检查或已取消管理员授权，未开放登录。');}
}
async function checkCLI(p) {
  const v=await run(p.guard+'/claude-taotao',['--version'],150000);
  need(v.trim().split(/\s+/)[0]===p.cliVersion,'受保护的 CLI 版本校验失败。');
}
const domain='gui/'+process.getuid();
async function start(file){await run('/bin/launchctl',['bootstrap',domain,file]);}
async function stop(file){await run('/bin/launchctl',['bootout',domain,file]);}
async function verify(p){
  await run('/usr/bin/codesign',['--verify','--deep','--strict',p],120000);
}
async function integrity(payload,hashes) {
  for(const name of ['app.zip','claude-cli','xray']){
    const file=path.join(payload,name);
    need(fs.lstatSync(file).isFile() && hashes[name] && hashes[name]===await digest(file),'安装包不完整，请重新复制。');
  }
  await run('/usr/bin/codesign',['--verify','--strict','-R=identifier "com.anthropic.claude-code" and certificate leaf[subject.OU] = "Q6L2SF6YDW"',path.join(payload,'claude-cli')]);
  await verify(path.join(payload,'xray'));
}
async function unpack(payload,dir) {
  await run('/usr/bin/ditto',['-x','-k',path.join(payload,'app.zip'),dir],180000);
  await verify(path.join(dir,'小螃蟹.app'));
}
module.exports={adminCommand,run,inspect,probe,trace,plist,systemInstall,activate,checkCLI,start,stop,verify,integrity,unpack,freePort,exists,assistants};

module.exports.storeProxy=async text=>{
  const script=`import ctypes as c,sys
api=c.CDLL('/System/Library/Frameworks/Security.framework/Security')
s=b'local.taotao.crab.proxy'
data=sys.stdin.buffer.read()
if api.SecKeychainAddGenericPassword(None,len(s),s,4,b'xray',len(data),data,None):sys.exit(1)`;
  await require('../../src/vps-ssh').run('/usr/bin/python3',['-I','-c',script],localEnv(),text);
};
module.exports.removeProxy=()=>run('/usr/bin/security',['delete-generic-password','-s','local.taotao.crab.proxy','-a','xray']);
