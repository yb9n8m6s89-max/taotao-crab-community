'use strict';
// Updates are separate from CLI updates. Only a verified application bundle is swapped.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {atomicWriteJson}=require('./atomic-file');
const {isClaudeUrl}=require('./netguard-browser');
function requireOK(ok,text){if(!ok)throw Error(text);}
function source(raw){
 if(!raw)return '';
 let u;try{u=new URL(raw);}catch{}
 requireOK(u?.protocol==='https:'&&!u.username&&!u.password&&!u.hash&&!u.search&&!isClaudeUrl(u.href),'请选择有效的 HTTPS 发布清单地址。');
 return u.href;
}
const versionOK=v=>typeof v==='string'&&/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v);
function newer(a,b){const x=a.split('.').map(Number),y=b.split('.').map(Number);return x[0]-y[0]||x[1]-y[1]||x[2]-y[2];}
const official='local.taotao.crab',candidate=official+'.gpt';
const validBucket=n=>Number.isInteger(n)&&n>=0&&n<100;
function validate(doc,key,version,bucket,full=false,id=candidate){
 requireOK(key&&doc&&typeof doc.body==='string'&&typeof doc.signature==='string'&&crypto.verify(null,Buffer.from(doc.body),key,Buffer.from(doc.signature,'base64')),'发布签名无效。');
 const m=JSON.parse(doc.body);
 requireOK([official,candidate].includes(id)&&m.id===id&&m.platform==='darwin-arm64'&&versionOK(m.version)&&versionOK(version)&&
  Number.isInteger(m.percent)&&m.percent>=0&&m.percent<=100&&/^[a-f0-9]{64}$/.test(m.sha256)&&
  Number.isSafeInteger(m.bytes)&&m.bytes>0&&m.bytes<1024**3&&/^[\w.-]+\.zip$/.test(m.file)&&/^[0-9a-f]{40}$/.test(m.cdhash),'更新包格式或平台不符。');
 const delta=newer(m.version,version);
 if(delta<0||(!full&&!delta))return null;
 if(!m.percent||(!full&&(!validBucket(bucket)||bucket>=m.percent)))return null;
 return m;
}
async function download(url,limit,write,fetcher){
 const res=await fetcher(url,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(240000)});
 requireOK(res.ok&&res.body,'无法下载发布文件。');
 let count=0;
 for await(const b of res.body){count+=b.length;requireOK(count<=limit,'更新文件过大。');write(b);}
 return count;
}
function identity(bundle){
 const info=require('node:child_process').spawnSync('/usr/bin/codesign',['--display','-vvvv',bundle],{encoding:'utf8'});
 return info.status===0?info.stderr.match(/^CDHash=([a-f0-9]{40})$/m)?.[1]:null;
}
function verify(bundle,m){
 requireOK(fs.lstatSync(bundle).isDirectory(),'应用包路径不安全。');
 execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',bundle],{timeout:120000,stdio:'pipe'});
 const info=require('node:child_process').spawnSync('/usr/bin/codesign',['--display','-vvvv',bundle],{encoding:'utf8'}).stderr;
 const pkg=JSON.parse(fs.readFileSync(path.join(bundle,'Contents/Resources/app/package.json'),'utf8'));
 requireOK(info?.split('\n').includes('Identifier='+m.id)&&info.split('\n').includes('CDHash='+m.cdhash)&&(pkg.crabWorkbench===true)===(m.id===candidate)&&pkg.version===m.version,'安装内容与发布信息不符。');
}
function swap(current,ready,old,rename=fs.renameSync){
 requireOK(!fs.existsSync(old)&&fs.lstatSync(current).isDirectory()&&fs.lstatSync(ready).isDirectory(),'保留版本名称冲突或程序目录已更改。');
 rename(current,old);
 try{rename(ready,current);}catch(e){rename(old,current);throw e;}
}
function createRelease({dir,bundle,version,appName,key,id=candidate,fetcher=fetch,verifyBundle=verify,unzip}){
 const settings=path.join(dir,'application-update.json');
 const journal=path.join(dir,'application-stage.json');
 function cleanupStage(stage){
   if(stage)fs.rmSync(stage,{recursive:true,force:true});
   fs.rmSync(journal,{force:true});
 }
 function recover(){
   if(!bundle||!fs.existsSync(journal))return;
   const {stage,dev,ino,owner}=JSON.parse(fs.readFileSync(journal,'utf8'));
   const base=path.dirname(bundle);
   requireOK(owner===bundle&&path.dirname(stage)===base&&/^\.crab-update-[a-z0-9]{6}$/i.test(path.basename(stage)),'更新目录记录异常');
   const st=fs.lstatSync(stage,{throwIfNoEntry:false});
   requireOK(!st||(st.isDirectory()&&st.dev===dev&&st.ino===ino&&st.uid===process.getuid()),'更新目录已被替换');
   cleanupStage(stage);
 }

 const read=()=>{try{return JSON.parse(fs.readFileSync(settings,'utf8'));}catch{return {};}};
 let busy=false,pending=null,message='';
 const state=()=>{const s=read();return {url:s.url||'',version,...(appName?{appName}:{}),enabled:s.enabled===true,message:message||s.message||''};};
 const persist=v=>atomicWriteJson(settings,v,{backup:false});
 const put=text=>{message=text;return state();};
 async function action(kind,data={}){
  if(kind==='state')return state();
  if(busy||pending)return put(pending?'已准备好，正常退出后安装。':'正在检查更新。');
  const cfg=read();
  if(kind==='save'){
   const url=source(data.url?.trim());
   requireOK(url||!data.enabled,'请先填写发布清单地址。');
   persist({url,enabled:!!data.enabled,bucket:validBucket(cfg.bucket)?cfg.bucket:crypto.randomInt(100)});
   return put('设置已保存。');
  }
  requireOK(['auto','check','full'].includes(kind),'不支持的更新操作。');
  try{recover();}catch{return put('上次更新目录无法安全清理，请检查后重试。');}
  if(kind==='auto'&&(!cfg.enabled||!cfg.url))return state();
  if(!cfg.url)return put('尚未配置发布服务，未联网。');
  if(!bundle||!key)return put('请使用已安装的新机候选版。');
  const url=source(cfg.url);
  busy=true;let stage;
  try{
   if(!validBucket(cfg.bucket)){cfg.bucket=crypto.randomInt(100);persist(cfg);}
   const pieces=[];await download(url,65536,b=>pieces.push(b),fetcher);
   const doc=JSON.parse(Buffer.concat(pieces).toString('utf8'));
   const m=validate(doc,key,version,cfg.bucket,kind==='full',id);
   if(!m)return put('暂无适用更新，或尚未轮到这台设备。');
   const {selectDelta,applyDelta}=require('./application-delta');
   const hashId=kind!=='full'&&m.deltas?.length?identity(bundle):null;
   const patch=hashId&&selectDelta(m,version,hashId);
   if(patch)verifyBundle(bundle,{id,version,cdhash:hashId});
   const base=path.dirname(bundle),space=fs.statfsSync(base);
   requireOK(space.bavail*space.bsize>m.bytes*4+512*1024**2,'应用所在磁盘空间不足，已保留当前版本。');
   stage=fs.mkdtempSync(path.join(base,'.crab-update-'));
   const {dev,ino}=fs.lstatSync(stage);
   atomicWriteJson(journal,{stage,dev,ino,owner:bundle},{backup:false});
   const ready=path.join(stage,id===official?'桃桃的螃蟹.app':'小螃蟹.app');
   const file=path.join(stage,'update.zip');
   const ditto=require('node:util').promisify(require('node:child_process').execFile);
   async function receive(asset){
    const hash=crypto.createHash('sha256'),fd=fs.openSync(file,'wx',0o600);
    let size;
    try{size=await download(new URL(asset.file,url).href,asset.bytes,b=>{hash.update(b);fs.writeFileSync(fd,b);},fetcher);}finally{fs.closeSync(fd);}
    requireOK(size===asset.bytes&&hash.digest('hex')===asset.sha256,'下载不完整或文件校验失败。');
    return size;
   }
   let total=0,mode='整包',applied=false;
   if(patch){
    total=await receive(patch);
    await ditto('/usr/bin/ditto',['--noqtn','--norsrc',bundle,ready],{timeout:180000});
    const bytes=fs.readFileSync(file);fs.unlinkSync(file);
    try{applyDelta(ready,bytes);applied=true;mode='增量';}
    catch{
      // Only fall back after authenticating the delta. Never ignore a signature or hash failure.
      fs.rmSync(ready,{recursive:true,force:true});
      mode='增量无法应用，已改用整包';
    }
   }
   if(!applied){
    total+=await receive(m);
    if(unzip)await unzip(file,stage);
    else await ditto('/usr/bin/ditto',['-x','-k',file,stage],{timeout:180000});
    fs.unlinkSync(file);
    // Signed pre-rename candidates may still contain the original directory.
    // Normalize only inside staging. Never move another installed application.
    if(id===candidate&&!fs.existsSync(ready)){
     const previous=path.join(stage,'小螃蟹 GPT.app');
     requireOK(fs.lstatSync(previous).isDirectory(),'候选包目录无效。');
     fs.renameSync(previous,ready);
    }
   }
   verifyBundle(ready,m);
   pending={ready,stage,m};
   return put('已准备 '+m.version+'（'+mode+'，'+Math.ceil(total/1024)+' KB），将在正常退出时更新。');
  }catch(e){
   if(stage)try{cleanupStage(stage);}catch{}
   return put('未更新，当前版本不变。'+(e.message?.match(/^[\u4e00-\u9fff]/)?e.message:'请检查网络与发布包。'));
  }finally{busy=false;}
 }
 function commit(){
  if(!pending)return;
  const {ready,m,stage}=pending;pending=null;
  const old=path.join(path.dirname(bundle),path.basename(bundle,'.app')+' 备份 '+version+' '+Date.now()+'.app');
  try{
   verifyBundle(ready,m);
   swap(bundle,ready,old);
   message='已更新到 '+m.version+'。上一版保存在 '+old;
  }catch{message='切换失败，请检查应用所在目录及备份。';}
  try{cleanupStage(stage);persist({...read(),message});}catch{}
 }
 return {action,commit};
}
module.exports={createRelease,validate,swap,source,verify,identity};
