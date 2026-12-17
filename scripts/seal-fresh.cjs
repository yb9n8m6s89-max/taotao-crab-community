'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync:run}=require('node:child_process');
const root=path.resolve(__dirname,'..');
function seal(stage){
 const app=path.join(stage,'小螃蟹安装助手.app'),resources=path.join(app,'Contents/Resources'),code=path.join(resources,'app');
 if(!fs.existsSync(path.join(code,'hashes.json')) || !path.basename(stage).startsWith('crab-fresh-'))throw Error('缺少独立的安装材料目录');
 fs.cpSync(path.join(root,'src/vendor/QRCode'),path.join(code,'src/vendor/QRCode'),{recursive:true});
 for(const file of ['src/vps-ssh.js','src/vps-inspect.py','src/vps-ipc.js','src/vps-dialog.js','src/vps.css','src/third-party-env.js','installer/netguard-templates.js','installer/node-parser.js','src/atomic-file.js','src/netguard-browser.js','src/netguard-status.js','src/app-config.js','src/web-chats.js',
    ...['main.js','preload.js','import.js','install.js','storage.js','system.js','index.html','style.css','ui.js'].map(name=>'installer/fresh/'+name)]){
   const dest=path.join(code,file);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(path.join(root,file),dest);
 }
 fs.copyFileSync(path.join(root,'build/logo-small.png'),path.join(code,'installer/fresh/logo.png'));
 fs.writeFileSync(path.join(code,'package.json'),JSON.stringify({name:'crab-first-setup',productName:'小螃蟹安装助手',main:'installer/fresh/main.js',version:'1.1.0'}));
 fs.writeFileSync(path.join(stage,'请先阅读.txt'),[
   '小螃蟹　·　全新 Mac 安装测试版','',
   '仅限没有旧版、Claude 账号和保护配置的 Apple 芯片 Mac。已有电脑请勿运行。',
   '打开「小螃蟹安装助手」，按提示检查 Chrome 和 Apple 命令行工具。缺少时先安装后重新检查。',
   '选择或粘贴小火箭 JSON，也可粘贴分享链接。支持固定 IP 的单个节点或列表。多项需自己选一个，安装前检查连接。',
   '点击「开始安装」，由系统确认管理员权限。会把 App 安装在所选硬盘，官方 CLI、后台服务和数据留在用户目录，并备份系统防火墙配置，添加保护规则。不会清理浏览器或自动上传、部署中转。',
   '安装完成后打开小螃蟹，在「设置 → 环境与登录」中自行授权。中途网络异常请关闭授权页，恢复后再试。',
   '不需要自己打开小火箭，仍需有效的网络连接和配置。其他助手需分别安装、联网并授权。',
   '本包为本地签名测试版，未经过 Apple 公证。若系统拦截，请保留提示并停止，不要关闭系统安全检查。',
 ].join('\n'));
 run('/usr/bin/codesign',['--force','--sign','-','--timestamp=none',app]);
 run('/usr/bin/codesign',['--verify','--deep','--strict',app]);
 console.log('signed',app);
 if(process.argv.includes('--sign-only'))return;
 const output=fs.mkdtempSync(path.join(process.env.CRAB_OFFLINE_OUTPUT||path.join(root,'dist'),'全新安装候选-1212-'));
 const dmg=path.join(output,'小螃蟹-新机安装-arm64.dmg');
 run('/usr/bin/hdiutil',['create','-volname','小螃蟹 新机安装','-srcfolder',stage,'-fs','APFS','-format','UDZO',dmg],{stdio:'inherit'});
 run('/usr/bin/hdiutil',['verify',dmg],{stdio:'inherit'});
 console.log('DMG',dmg);
}
module.exports=seal;
if(require.main===module)seal(process.argv[2]);
