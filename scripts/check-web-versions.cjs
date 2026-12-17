'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const manifestPath='remote/web/release-versions.json';
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function references(html){const out={};for(const match of html.matchAll(/(?:src|href)="\.\/([^"?]+\.(?:js|css))(?:\?v=([^"&]+))?"/g)){if(!match[2])throw Error(match[1]+' 缺少版本号');if(out[match[1]])throw Error('重复资源 '+match[1]);out[match[1]]=match[2];}return out;}
function validate(html,files,manifest,previous={}){
 const refs=references(html);if(Object.keys(manifest).length!==Object.keys(refs).length)throw Error('网页资源版本登记不完整');
 for(const [name,version]of Object.entries(refs)){
  const item=manifest[name];if(!item||item.version!==version)throw Error(name+' 版本号与登记不一致');
  if(!Buffer.isBuffer(files[name])||digest(files[name])!==item.sha256)throw Error(name+' 内容已改动，请更新版本号和内容登记');
  if(previous[name]&&previous[name].sha256!==item.sha256&&previous[name].version===version)throw Error(name+' 内容已改动但版本号未升级');
 }return Object.keys(refs).length;
}
function check(root=path.resolve(__dirname,'..')){
 const read=ref=>{try{return JSON.parse(execFileSync('git',['show',ref+':'+manifestPath],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}));}catch{return null;}};
 const html=fs.readFileSync(path.join(root,'remote/web/index.html'),'utf8'),manifest=JSON.parse(fs.readFileSync(path.join(root,manifestPath),'utf8'));let previous=read('HEAD');
 if(previous&&JSON.stringify(previous)===JSON.stringify(manifest)){
  try{const commit=execFileSync('git',['log','-1','--format=%H','--',manifestPath],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();previous=read(commit+'^')||{};}catch{previous={};}
 }
 const files={};for(const name of Object.keys(references(html)))files[name]=fs.readFileSync(path.join(root,'remote/web',name));return validate(html,files,manifest,previous||{});
}
module.exports={validate,check,references};
if(require.main===module)console.log('网页版本检查：'+check()+' 个资源通过');
