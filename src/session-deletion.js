'use strict';
const fs=require('node:fs'),path=require('node:path');
const {atomicWriteFile,atomicWriteJson}=require('./atomic-file');
// No separators, dots, whitespace or special object keys can become path segments.
const validSessionId=id=>typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)&&!['constructor','prototype','__proto__'].includes(id);
const stat=file=>{try{return fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}};
function checkedPath(root,file){
  if(typeof file!=='string'||!path.isAbsolute(file)||file!==path.resolve(file)||file.includes('\0'))throw Error('对话缓存路径无效');
  if(file!==root&&!file.startsWith(root+path.sep))throw Error('对话缓存路径无效');
  const relative=path.relative(root,file);let current=root;
  for(const name of relative.split(path.sep).filter(Boolean)){
    current=path.join(current,name);const s=stat(current);
    if(s?.isSymbolicLink())throw Error('对话缓存路径不能包含符号链接');
  }
  return stat(file);
}
function cacheFiles(root,file,id){
  const result=[],project=path.dirname(file),projects=path.join(root,'projects');
  checkedPath(root,file);
  const own=path.join(project,id);if(checkedPath(root,own))result.push(own);
  function walk(dir){
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      const target=path.join(dir,entry.name);
      if(target===projects)continue; // Other projects are independent, even with the same ID.
      if(dir===root&&['plugins','skills','agents','commands','hooks'].includes(entry.name))continue;
      const named=entry.name===id||entry.name.startsWith(id+'.')||
        (dir===path.join(root,'todos')&&entry.name===id+'-agent-'+id+'.json');
      if(entry.isSymbolicLink()){
        // Known session cache roots must not silently hide matching files outside config.
        if(named||['file-history','session-env','debug','todos'].includes(entry.name))throw Error('对话缓存路径不能包含符号链接');
        continue;
      }
      if(named){checkedPath(root,target);result.push(target);}
      else if(entry.isDirectory()&&![path.join(root,'file-history'),path.join(root,'session-env')].includes(dir))walk(target);
    }
  }
  walk(root);return [...new Set(result)].filter(p=>p!==file);
}
function cleanHistory(root,id){
  const file=path.join(root,'history.jsonl'),before=checkedPath(root,file);if(!before)return;
  if(!before.isFile()||before.nlink!==1)throw Error('共享历史路径必须是普通文件');
  const raw=fs.readFileSync(file),kept=[];let start=0,changed=false;
  for(let end=0;end<=raw.length;end++)if(end===raw.length||raw[end]===10){
    const line=raw.subarray(start,end<raw.length?end+1:end);let item;
    try{item=JSON.parse(line.toString('utf8'));}catch{}
    if(item?.sessionId===id)changed=true;else kept.push(line);start=end+1;
  }
  if(changed){
    atomicWriteFile(file,Buffer.concat(kept),{mode:before.mode&0o777,beforeRename:()=>{
      const current=checkedPath(root,file);
      if(!current||current.ino!==before.ino||current.dev!==before.dev||current.size!==before.size||current.mtimeMs!==before.mtimeMs||!fs.readFileSync(file).equals(raw))throw Error('共享历史发生变化，请重试');
    }});
  }
}
function deletedSessionConfig(config,cwd,id){
  const titles={...config.titles};delete titles[id];
  return {...config,titles,pinned:(config.pinned||[]).filter(value=>value!==id),delegationArchives:(config.delegationArchives||[]).filter(item=>
    !((item.sessionId===id&&item.cwd===cwd)||(item.parentSessionId===id&&(item.parentCwd||item.cwd)===cwd)))};
}
function validateSessionConfigBackup(file,validate){
  const before=stat(file);if(!before)return;
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1)throw Error('配置备份路径无效');
  const value=JSON.parse(fs.readFileSync(file,'utf8'));
  if(validate&&!validate(value))throw Error('配置备份内容无效');
  return value;
}
function cleanSessionConfigBackup(file,cwd,id,validate){
  const value=validateSessionConfigBackup(file,validate);if(!value)return;
  atomicWriteJson(file,deletedSessionConfig(value,cwd,id),{backup:false,validate});
}
function createSessionDeletion({resolveFile,getConfigDir,getSessions,trashItem,preflightUploads=()=>{},preflightMetadata=()=>{},cleanupUploads=async()=>{},cleanupMetadata=()=>{},onDeleted=()=>{}}){
  const pending=new Map(),stoppedForRetry=new Map();
  function remove(cwd,id,assertCurrent=()=>{}){
    if(typeof cwd!=='string'||!path.isAbsolute(cwd)||cwd.includes('\0')||!validSessionId(id))return Promise.reject(Error('对话路径无效'));
    const key=cwd+'\0'+id;if(pending.has(key))return pending.get(key);
    const work=(async()=>{
      let file=await resolveFile(cwd,id);
      const configuredRoot=getConfigDir?path.resolve(await getConfigDir()):null,root=configuredRoot?fs.realpathSync(configuredRoot):null;
      if(root&&configuredRoot!==root&&file.startsWith(configuredRoot+path.sep))file=path.join(root,path.relative(configuredRoot,file));
      if(root)checkedPath(root,file);
      const before=stat(file),stopped=stoppedForRetry.get(key)||[];
      stoppedForRetry.set(key,stopped);
      if(before&&(!before.isFile()||before.isSymbolicLink()))throw Error('只能将普通对话记录移入废纸篓');
      // Validate shared files and discover caches before stopping processes or moving anything.
      if(root){cacheFiles(root,file,id);const h=checkedPath(root,path.join(root,'history.jsonl'));if(h&&(!h.isFile()||h.nlink!==1))throw Error('共享历史路径必须是普通文件');}
      assertCurrent();await preflightUploads(cwd,id,assertCurrent,stopped);
      assertCurrent();await preflightMetadata(cwd,id);assertCurrent();
      for(const [convKey,session] of getSessions())if(session.sessionId===id&&session.opts.cwd===cwd){
        assertCurrent();await session.kill();stopped.push(session);if(getSessions().get(convKey)===session)getSessions().delete(convKey);assertCurrent();
      }
      const current=stat(file);
      if(before&&(!current||!current.isFile()||current.isSymbolicLink()||current.ino!==before.ino||current.dev!==before.dev))throw Error('对话记录在删除前发生了变化，请重试');
      // Preflight every attachment before the first move; keep metadata until the main move succeeds.
      assertCurrent();await preflightUploads(cwd,id,assertCurrent,stopped);assertCurrent();
      if(root)for(const target of cacheFiles(root,file,id)){
        const identity=checkedPath(root,target);assertCurrent();
        if(identity)await trashItem(target);assertCurrent();
      }
      assertCurrent();await cleanupUploads(cwd,id,assertCurrent,stopped);assertCurrent();
      if(current){
        const final=root?checkedPath(root,file):stat(file);
        if(!final||!final.isFile()||final.isSymbolicLink()||final.ino!==current.ino||final.dev!==current.dev)throw Error('对话记录在删除前发生了变化，请重试');
        await trashItem(file);
      }
      if(root)cleanHistory(root,id);
      assertCurrent();await cleanupMetadata(cwd,id,stopped);assertCurrent();
      await onDeleted(cwd,id,stopped);stoppedForRetry.delete(key);return true;
    })();
    pending.set(key,work);work.then(()=>pending.delete(key),()=>pending.delete(key));return work;
  }
  remove.isDeleting=(cwd,id)=>pending.has(cwd+'\0'+id);
  return remove;
}
module.exports={createSessionDeletion,validSessionId,deletedSessionConfig,cleanSessionConfigBackup,validateSessionConfigBackup,checkedPath};
