'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function build(root,out){
 require('./check-web-versions.cjs').check(root);
 const files={},version=require(path.join(root,'remote/server/package.json')).version;
 function copy(name){
  const file=path.join(root,'remote',name),dest=path.join(out,name),st=fs.lstatSync(file);
  if(st.isDirectory()){
   for(const k of fs.readdirSync(file).sort())if(!k.startsWith('.')&&!/\.(cjs|md)$/.test(k))copy(name+'/'+k);
  }else{
   if(!st.isFile())throw Error('拒绝链接或特殊文件');
   fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(file,dest);
   files[name]=sha(fs.readFileSync(dest));
  }
 }
 for(const f of ['server.js','atomic-file.js','push.js','monitor.js','package.json','package-lock.json','taotao-crab.service','node_modules/ws'])copy('server/'+f);
 copy('web');
 fs.writeFileSync(path.join(out,'bundle-manifest.json'),JSON.stringify({version,files},null,2));
}
module.exports={build};
