'use strict';
// Build exclusively from previously signed local components. Never run the payload.
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const {execFileSync:run}=require('node:child_process');
const root=path.resolve(__dirname,'..'), dist=path.join(root,'dist');
const legacy=path.join(dist,'桃桃的螃蟹 · 一键部署管家.app','Contents');
const candidate=process.env.CRAB_SIGNED_CANDIDATE||path.join(dist,'小螃蟹.app');
const read=p=>fs.readFileSync(p,'utf8');
const copy=(a,b)=>run('/usr/bin/ditto',['--norsrc','--noqtn',a,b]);
const verify=p=>run('/usr/bin/codesign',['--verify','--deep','--strict',p]);
const stage=fs.mkdtempSync(path.join(process.env.TMPDIR||'/tmp','crab-fresh-'));
console.log(stage);
const app=path.join(stage,'小螃蟹安装助手.app'), contents=path.join(app,'Contents'), res=path.join(contents,'Resources');
const code=path.join(res,'app'), payload=path.join(res,'payload');
fs.mkdirSync(code,{recursive:true});fs.mkdirSync(payload);
for(const name of ['Frameworks','Info.plist','MacOS','PkgInfo']) copy(path.join(legacy,name),path.join(contents,name));
for(const name of fs.readdirSync(path.join(legacy,'Resources')).filter(n=>/\.(icns|lproj)$/.test(n)))copy(path.join(legacy,'Resources',name),path.join(res,name));
for(const [k,v] of Object.entries({CFBundleIdentifier:'local.taotao.crab.fresh',CFBundleName:'小螃蟹安装助手',CFBundleDisplayName:'小螃蟹安装助手'}))
 run('/usr/libexec/PlistBuddy',['-c','Set :'+k+' '+v,path.join(contents,'Info.plist')]);
verify(candidate);
run('/usr/bin/diff',['-qr','-x','login-window-test','-x','login-window-test.js',path.join(root,'src'),path.join(candidate,'Contents/Resources/app/src')]);
const bin=path.join(legacy,'Resources/payload/claude-cli');
// Read the version from the signed bundle, without launching the CLI.
const cliVersion=require('./signed-cli-version.cjs')(bin);
for(const name of ['claude-cli','xray']){
 const original=path.join(legacy,'Resources/payload',name); verify(original);
 copy(original,path.join(payload,name));
}
run('/usr/bin/ditto',['-c','-k','--keepParent','--norsrc','--noqtn',candidate,path.join(payload,'app.zip')]);
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
fs.writeFileSync(path.join(code,'hashes.json'),JSON.stringify({cliVersion,...Object.fromEntries(fs.readdirSync(payload).map(n=>[n,sha(path.join(payload,n))]))}));
console.log('payload ready');
if(process.argv.includes('--stage'))process.exit(0);
require('./seal-fresh.cjs')(stage);
