'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {atomicWriteJson}=require('./atomic-file');
const {validSessionId,checkedPath}=require('./session-deletion');
function createUploadOwnership({file,rootDir,tempDir}){
  function load(){
    if(!file)return [];
    let text;try{const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)throw Error('上传归属记录路径无效');text=fs.readFileSync(file,'utf8');}catch(e){if(e.code==='ENOENT')return [];throw e;}
    const saved=JSON.parse(text);if(saved.version!==1||!Array.isArray(saved.entries))throw Error('上传归属记录损坏');
    for(const item of saved.entries)if(!item||typeof item.path!=='string'||!path.isAbsolute(item.path)||!Number.isFinite(item.ino)||!Number.isFinite(item.dev)||!Number.isFinite(item.size)||!Number.isFinite(item.mtimeMs)||(item.partial!==undefined&&item.partial!==true)||(item.growing!==undefined&&item.growing!==true)||(item.owner&&(!validSessionId(item.owner.id)||typeof item.owner.cwd!=='string'||!path.isAbsolute(item.owner.cwd))))throw Error('上传归属记录损坏');
    return saved.entries;
  }
  const save=entries=>{if(file)atomicWriteJson(file,{version:1,entries},{backup:false});};
  function identity(target,partial=false){
    const configured=path.resolve(partial?tempDir:rootDir);
    // Missing roots mean the owned file is already gone; never create them here.
    let root;try{root=fs.realpathSync(configured);}catch(e){if(e.code==='ENOENT')return null;throw e;}
    if(root!==configured&&target.startsWith(configured+path.sep))target=path.join(root,path.relative(configured,target));
    if(target===root)throw Error('上传文件路径无效');
    const s=checkedPath(root,target);
    if(!s)return null;if(partial?!s.isDirectory():!s.isFile())throw Error('上传文件路径无效');return {ino:s.ino,dev:s.dev,size:s.size,mtimeMs:s.mtimeMs};
  }
  const same=(a,b)=>b&&(a.partial||a.growing?['ino','dev']:['ino','dev','size','mtimeMs']).every(k=>a[k]===b[k]);
  function record(target,owner,partial=false,growing=false){
    if(!file)return;
    const item={path:target,...identity(target,partial),owner:owner||null,...(partial?{partial:true}:{}),...(growing?{growing:true}:{})};
    if(owner&&(!validSessionId(owner.id)||typeof owner.cwd!=='string'||!path.isAbsolute(owner.cwd)))throw Error('上传对话归属无效');
    const entries=load().filter(entry=>entry.path!==target);entries.push(item);save(entries);
  }
  function bind(paths,cwd,id){
    if(!file||!paths?.length)return;if(!validSessionId(id)||typeof cwd!=='string'||!path.isAbsolute(cwd))throw Error('上传对话归属无效');
    const entries=load();let changed=false;
    for(const item of entries)if(paths.includes(item.path)){
      if(item.owner&&(item.owner.id!==id||item.owner.cwd!==cwd))throw Error('上传文件已属于其他对话');
      if(!same(item,identity(item.path)))throw Error('上传文件身份发生变化');
      if(!item.owner){item.owner={cwd,id};changed=true;}
    }
    if(changed)save(entries);
  }
  function preflight(cwd,id){
    if(!validSessionId(id))throw Error('上传对话归属无效');
    for(const item of load().filter(item=>item.owner?.cwd===cwd&&item.owner.id===id))verify(item.path,cwd,id);
  }
  async function trash(cwd,id,trashItem,assertCurrent=()=>{}){
    preflight(cwd,id);
    if(!file)return;if(!validSessionId(id))throw Error('上传对话归属无效');
    // Reload after every await so concurrent session deletions preserve each other's updates.
    for(const item of load().filter(item=>item.owner?.cwd===cwd&&item.owner.id===id)){
      assertCurrent();const current=identity(item.path,item.partial===true);
      if(current&&!same(item,current))throw Error('上传文件身份发生变化，请核对后重试');
      if(current)await trashItem(item.path);assertCurrent();
      save(load().filter(entry=>!(entry.path===item.path&&entry.ino===item.ino&&entry.dev===item.dev&&entry.owner?.cwd===item.owner.cwd&&entry.owner?.id===item.owner.id)));
    }
  }
  function reserve(target,source,owner){
    if(!file)return ()=>{};
    identity(target); // Validate destination containment without claiming an existing file.
    const partialRoot=path.resolve(tempDir),inTemp=source.startsWith(partialRoot+path.sep);
    const configured=path.resolve(inTemp?tempDir:rootDir),root=fs.realpathSync(configured);
    if(root!==configured&&source.startsWith(configured+path.sep))source=path.join(root,path.relative(configured,source));
    const s=checkedPath(root,source);
    if(!s?.isFile())throw Error('上传源文件路径无效');
    const reservation=crypto.randomUUID(),item={path:target,ino:s.ino,dev:s.dev,size:s.size,mtimeMs:s.mtimeMs,owner:owner||null,reservation};
    // The intent is durable before the exclusive link. A crash or later manifest
    // failure therefore cannot turn a published file into an unknown old upload.
    save([...load(),item]);
    return ()=>save(load().filter(entry=>entry.reservation!==reservation));
  }
  function verify(target,cwd,id){
    if(!file)return true;
    const item=load().find(entry=>entry.path===target&&entry.owner?.cwd===cwd&&entry.owner.id===id);
    if(!item)throw Error('上传文件归属身份缺失，请核对后重试');
    const current=identity(target,item.partial===true);
    if(current&&!same(item,current))throw Error('上传文件身份发生变化，请核对后重试');
    return !!current;
  }
  const forget=target=>{if(file)save(load().filter(item=>item.path!==target));};
  return {record,bind,trash,forget,reserve,verify,preflight};
}
module.exports={createUploadOwnership};
