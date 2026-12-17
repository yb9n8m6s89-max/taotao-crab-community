'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
const pkg = require('../package.json');
const fail = (file, issue) => { console.error(file, issue); process.exitCode = 1; };
const read = file => fs.readFileSync(path.join(root, file));
function walk(dir, skip = []) {
  return fs.readdirSync(dir,{withFileTypes:true}).flatMap(entry => {
    if (skip.includes(entry.name)) return [];
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) { fail(file, 'unexpected link'); return []; }
    return entry.isDirectory() ? walk(file,skip) : [path.relative(root,file)];
  });
}
const files = new Set(fs.existsSync(path.join(root,'.git'))
  ? execFileSync('git',['ls-files','-z','--cached','--others','--exclude-standard'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean)
  : walk(root,['node_modules','dist','.git']));
const forbidden = /(^|\/)(?:\.env(?!\.example$)(?:\..*)?|\.DS_Store|\.npmrc|id_rsa|id_ed25519|helpers\.json|config\.json|release\.pub|antigravity\.png|(?:done|fail)\.mp3|chatgpt-devkit|data|[^/]+\.app)(\/|$)|\.(?:p12|p8|pfx|key|pem|cred|mobileprovision|dmg|zip|sqlite\d*|db|log)$/i;
const secret = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk-(?:proj-)?)[A-Za-z0-9_-]{30,}|AKIA[A-Z0-9]{16}/;
const urlCredentials = /https?:\/\/[^/\s:@]+:[^/\s@]+@/;
const decoder = new TextDecoder('utf-8',{fatal:true});
let count=0,chars=0;
function inspect(file,bundle=false) {
  if (forbidden.test(bundle ? file.split('Resources/app/').pop() : file)) fail(file,'unexpected file');
  const location=path.join(root,file);
  if(!fs.existsSync(location)){fail(file,'missing');return;}
  if(fs.lstatSync(location).isSymbolicLink()){fail(file,'unexpected link');return;}
  const md=!bundle && /\.md$/i.test(file);
  const bytes=read(file);
  if (!md && bytes.includes(0)) return;
  const text=md ? decoder.decode(bytes) : bytes.toString('utf8');
  // One negative test uses a fake header. jose checks an input for the header string.
  let candidate = text;
  const marker = '-----BEGIN ' + 'PRIVATE KEY-----';
  if(file==='tests/round4-stage1-core.test.cjs') candidate=text.replace(marker+'\\nSYNTHETIC','');
  if(file.endsWith('/node_modules/jose/dist/webapi/key/import.js')) candidate=text.replace("pkcs8.indexOf('"+marker+"')","");
  if(secret.test(candidate) || (!/^(?:tests|remote\/test)\//.test(file) && urlCredentials.test(text))) fail(file,'possible embedded credential');
  if(!md) return;
  count++; chars+=[...text].length;
  if(/[\u202a-\u202e\u2066-\u2069\u200b\0\ufffd]|\/Users\/|\/Volumes\/|防封|防风控|免封|零延迟|百分百安全|绝对安全|anti[- ]?ban|unbannable|official partner|xattr -|__TAOTAO_DOMAIN__/i.test(text)) fail(file,'review text');
  for (const [,link] of text.matchAll(/!?\[[^\]\n]*\]\(([^)\s]+)\)/g)) {
    if (/^(?:https?:|mailto:|#)/.test(link)) continue;
    const ref=path.normalize(path.join(path.dirname(file),decodeURIComponent(link.split('#')[0])));
    if (!files.has(ref) && ![...files].some(f=>f.startsWith(ref.replace(/\/$/,'')+'/'))) fail(file,'missing local reference '+ref);
  }
}
for(const file of files) inspect(file);
require('./check-artwork.cjs')(files, read, fail);
for(const row of require('../resources/library.json')){
  if(!files.has('resources/'+row.resource)) fail(row.id,'missing library entry');
}
if(process.argv.includes('--bundle')){
  const contents='dist/'+pkg.productName+'.app/Contents/';
  const resources=contents+'Resources/', app=resources+'app/';
  const info=JSON.parse(execFileSync('plutil',['-convert','json','-o','-',path.join(root,contents,'Info.plist')]));
  if(info.CFBundleIdentifier!=='org.taotao.crab.community'||info.CFBundleName!==pkg.productName||JSON.parse(read(app+'package.json')).version!==pkg.version) fail(contents,'wrong identity');
  for(const file of walk(path.join(root,app))) inspect(file,true);
  for(const name of ['LICENSE','NOTICE','build/icon.png','build/logo-small.png','build/trayTemplate.png','build/trayTemplate@2x.png',...Array.from(files).filter(f=>f.startsWith('src/renderer/'))]){
    if(!read(app+name).equals(read(name)))fail(name,'bundle and source differ');
  }
  if(!read(resources+'electron.icns').equals(read('build/icon.icns')))fail(resources,'wrong icon');
  for (const name of ['LICENSE.electron','LICENSES.chromium.html','src/vendor/QRCode/LICENSE','src/vendor/QRCode/LICENSE-MIT','remote-bundle/web/vendor/marked.LICENSE','remote-bundle/web/vendor/purify.LICENSE']) if(!read(app+name).length)fail(name,'notice missing');
}
console.log('Community review:',files.size,'files,',count,'Markdown files,',chars,'Unicode code points');
