'use strict';
const nativeFs=require('node:fs'),path=require('node:path');
const {fileURLToPath}=require('node:url');
const DAY=86400000;
const DEFAULT_LIMITS=Object.freeze({maxEntries:50000,maxFiles:10000,maxDepth:16,maxFileBytes:64*1024*1024,maxTotalBytes:512*1024*1024,maxLineBytes:16*1024*1024,maxNodes:1000000,maxAliases:1024,maxDurationMs:15000});
// Includes both the original paste-<timestamp> names and current UUID names.
const IMAGE=/^paste-(\d{10,16})(?:-[a-f0-9-]{36})?\.(?:png|jpe?g|gif|webp)$/i;
// Match embedded basenames too. A false positive only retains an image; token
// boundaries must not turn URL/prose punctuation into a false orphan.
const REFERENCES=/(paste-\d{10,16}(?:-[a-f0-9-]{36})?\.(?:png|jpe?g|gif|webp))/gi;
// Metadata need not have a message. Scan all their strings too. Future record
// formats fail closed until their semantics (e.g. compressed payloads) are known.
const RECORDS=new Set(['user','assistant','system','progress','summary','custom-title','ai-title','file-history-snapshot','queue-operation','last-prompt','agent-name','agent-color','agent-setting','session-env','compact-boundary']);
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
class Preserve extends Error {constructor(reason,status='skipped'){super(reason);this.reason=reason;this.status=status;}}

function createPastedImageCleanup({imageDir,projectsDir,trashItem,isProtected=()=>false,shouldContinue=()=>true,fs=nativeFs,now=Date.now,clock=()=>performance.now(),limits={}}={}){
  if(typeof imageDir!=='string'||!path.isAbsolute(imageDir)||typeof trashItem!=='function')throw Error('图片清理配置无效');
  const roots=[...new Set((Array.isArray(projectsDir)?projectsDir:[projectsDir]).map(value=>{if(typeof value!=='string'||!path.isAbsolute(value))throw Error('会话历史根目录无效');return path.resolve(value);}))];
  if(!roots.length)throw Error('缺少会话历史根目录');
  const budget={...DEFAULT_LIMITS,...limits};
  for(const value of Object.values(budget))if(!Number.isFinite(value)||value<0)throw Error('图片清理资源限制无效');
  const io=fs.promises;let pending=null;
  async function cleanup(signal){
    const result={status:'complete',reason:null,scannedFiles:0,candidates:0,referenced:0,protected:0,trashed:[]};
    const started=clock(),wall=now(),watches=new Map(),missing=new Set(),seenRoots=new Set(),references=new Set(),names=new Set(),aliasPaths=new Set(),aliases=new Map();
    let entries=0,totalBytes=0,nodes=0;
    function check(){if(signal?.aborted||!shouldContinue())throw new Preserve('interrupted','aborted');if(clock()-started>=budget.maxDurationMs)throw new Preserve('time-limit','aborted');}
    function countEntry(){check();if(++entries>budget.maxEntries)throw new Preserve('entry-limit');}
    async function stat(file){check();return io.lstat(file);}
    async function directory(file){
      const st=await stat(file);if(st.isSymbolicLink()||!st.isDirectory())throw new Preserve('unsafe-directory');
      return {file,st,real:await io.realpath(file),directory:true};
    }
    async function verify(item,identityOnly=false){
      const current=await stat(item.file);
      if(current.isSymbolicLink()||(item.directory?!current.isDirectory():!current.isFile())||current.dev!==item.st.dev||current.ino!==item.st.ino||(!identityOnly&&!same(current,item.st)))throw new Preserve('changed-during-scan');
      if(item.directory&&await io.realpath(item.file)!==item.real)throw new Preserve('changed-during-scan');
    }
    async function verifyHistory(){
      for(const file of missing){check();try{await io.lstat(file);}catch(error){if(error.code==='ENOENT')continue;throw error;}throw new Preserve('changed-during-scan');}
      for(const item of watches.values())await verify(item);
    }
    function verifyHistorySync(){
      // No await may reopen the gap between this final snapshot and trashItem.
      // Another process can still mutate after a stat; filesystem trash is not
      // an atomic transaction with external CLI writers.
      for(const file of missing){check();try{fs.lstatSync(file);}catch(error){if(error.code==='ENOENT')continue;throw error;}throw new Preserve('changed-during-scan');}
      for(const item of watches.values()){
        check();const current=fs.lstatSync(item.file);
        if(current.isSymbolicLink()||(item.directory?!current.isDirectory():!current.isFile())||!same(current,item.st)||(item.directory&&fs.realpathSync(item.file)!==item.real))throw new Preserve('changed-during-scan');
      }
      for(const item of aliases.values()){
        check();if(!same(fs.lstatSync(item.file),item.st)||fs.realpathSync(item.file)!==item.real||!same(fs.lstatSync(item.real),item.target))throw new Preserve('changed-during-scan');
      }
      check();
    }
    function collectPath(value,decoded){
      let file;
      if(/^file:/i.test(value)){
        try{const url=new URL(value);if(url.search||url.hash)throw Error('ambiguous URL');file=fileURLToPath(url);}catch{throw new Preserve('uncertain-path-reference');}
      }else if(path.isAbsolute(decoded)){
        // A native filename can itself contain percent escapes. Do not guess
        // whether an absolute string was URI encoded or literally named so.
        if(path.isAbsolute(value)&&value!==decoded)throw new Preserve('uncertain-path-reference');
        file=decoded;
      }else if(/(?:^|[\s"'`()<>\[\]{}=:,：，（）【】])(?:\/(?!\/)|file:|\.\.?\/|~\/)/i.test(decoded))throw new Preserve('uncertain-path-reference');
      if(file===undefined)return;
      if(file.length>4096||/[\x00-\x1f\x7f]/.test(file)||!path.isAbsolute(file))throw new Preserve('uncertain-path-reference');
      aliasPaths.add(file);if(aliasPaths.size>budget.maxAliases)throw new Preserve('alias-limit');
    }
    async function resolveAliases(candidates){
      const byInode=new Map(candidates.map(item=>[item.st.dev+':'+item.st.ino,item.name.toLowerCase()]));
      for(const file of aliasPaths){
        check();let item;
        try{
          const st=await stat(file),real=await io.realpath(file),target=await stat(real);
          if(target.isSymbolicLink()||(!target.isFile()&&!target.isDirectory()))throw new Preserve('uncertain-path-reference');
          item={file,st,real,target};
        }catch(error){if(error instanceof Preserve)throw error;throw new Preserve('uncertain-path-reference');}
        // Only metadata is read: old attachments may be aliases with any name
        // or extension. Unknown/missing paths retain the entire cleanup round.
        aliases.set(file,item);const name=byInode.get(item.target.dev+':'+item.target.ino);if(name)references.add(name);
      }
    }
    function scanStrings(record){
      const stack=[record];
      while(stack.length){
        if(++nodes>budget.maxNodes)throw new Preserve('record-limit');if(nodes%256===0)check();
        const value=stack.pop();
        if(typeof value==='string'){
          // JSON.parse resolves JSON escapes; percent decoding also catches file
          // URLs and URI-escaped paths without interpreting arbitrary scripts.
          let decoded=value;
          if(value.includes('%'))try{decoded=decodeURIComponent(value);}catch{
            const partial=value.replace(/%([a-f0-9]{2})/gi,(_m,hex)=>String.fromCharCode(parseInt(hex,16)));
            if(/pasted-images|paste-/i.test(partial))throw new Preserve('uncertain-image-reference');
            if(path.isAbsolute(partial)||/file:/i.test(partial))throw new Preserve('uncertain-path-reference');
          }
          REFERENCES.lastIndex=0;let match;
          while((match=REFERENCES.exec(decoded)))if(names.has(match[1].toLowerCase()))references.add(match[1].toLowerCase());
          collectPath(value,decoded);
        }else if(value&&typeof value==='object'){
          const values=Object.entries(value);if(values.length*2+nodes+stack.length>budget.maxNodes)throw new Preserve('record-limit');
          // File-history snapshots use file paths as object keys.
          for(const [key,entry] of values){stack.push(key,entry);}
        }
      }
    }
    function line(text){
      check();if(!text.trim())return false;if(Buffer.byteLength(text)>budget.maxLineBytes)throw new Preserve('line-limit');
      let record;try{record=JSON.parse(text);}catch{throw new Preserve('invalid-history');}
      if(!record||Array.isArray(record)||typeof record!=='object'||!RECORDS.has(record.type))throw new Preserve('unknown-history');
      if(['user','assistant'].includes(record.type)&&(!record.message||typeof record.message!=='object'||(!Array.isArray(record.message.content)&&typeof record.message.content!=='string')))throw new Preserve('unknown-history');
      scanStrings(record);return true;
    }
    async function readHistory(file,st){
      if(!st.isFile()||st.isSymbolicLink())throw new Preserve('unsafe-history');
      if(++result.scannedFiles>budget.maxFiles||st.size>budget.maxFileBytes||(totalBytes+=st.size)>budget.maxTotalBytes)throw new Preserve('history-limit');
      if(st.size===0)throw new Preserve('incomplete-history');
      const item={file,st};watches.set(file,item);
      const flags=fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK;
      let handle;
      try{
        handle=await io.open(file,flags);if(!same(st,await handle.stat()))throw new Preserve('changed-during-scan');
        const buffer=Buffer.alloc(65536),decoder=new TextDecoder('utf-8',{fatal:true});let position=0,pendingText='',lastByte=-1,records=0;
        while(position<st.size){
          check();const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,st.size-position),position);
          if(!bytesRead)throw new Preserve('incomplete-history');position+=bytesRead;lastByte=buffer[bytesRead-1];
          try{pendingText+=decoder.decode(buffer.subarray(0,bytesRead),{stream:true});}catch{throw new Preserve('invalid-encoding');}
          let offset;while((offset=pendingText.indexOf('\n'))>=0){if(line(pendingText.slice(0,offset)))records++;pendingText=pendingText.slice(offset+1);}
          if(Buffer.byteLength(pendingText)>budget.maxLineBytes)throw new Preserve('line-limit');
        }
        try{pendingText+=decoder.decode();}catch{throw new Preserve('invalid-encoding');}
        if(lastByte!==10||pendingText.length||!records)throw new Preserve('incomplete-history');
        if(!same(st,await handle.stat()))throw new Preserve('changed-during-scan');await verify(item);
      }finally{if(handle)await handle.close();}
    }
    async function walk(file,depth=0){
      if(depth>budget.maxDepth)throw new Preserve('depth-limit');
      const dir=await directory(file);watches.set(file,dir);
      const stream=await io.opendir(file);
      for await(const entry of stream){
        countEntry();const full=path.join(file,entry.name),st=await stat(full);
        if(st.isSymbolicLink())throw new Preserve('unsafe-history');
        if(st.isDirectory())await walk(full,depth+1);
        else if(entry.name.endsWith('.jsonl'))await readHistory(full,st);
      }
    }
    try{
      check();if(!Number.isFinite(wall))throw new Preserve('invalid-time');
      let imageRoot;try{imageRoot=await directory(path.resolve(imageDir));}catch(error){if(error.code==='ENOENT')return {...result,reason:'no-images'};throw error;}
      const candidates=[],stream=await io.opendir(imageRoot.file);
      for await(const entry of stream){
        countEntry();const file=path.join(imageRoot.file,entry.name),st=await stat(file);
        if(st.isSymbolicLink())throw new Preserve('unsafe-image');
        const match=IMAGE.exec(entry.name);if(!match||!st.isFile())continue;
        const latest=Math.max(st.mtimeMs,st.birthtimeMs||0,Number(match[1]));
        if(!Number.isFinite(latest)||wall-latest<=30*DAY||st.nlink!==1)continue;
        result.candidates++;
        if(isProtected(file)){result.protected++;continue;}
        candidates.push({file,st,name:entry.name});names.add(entry.name.toLowerCase());
      }
      if(!candidates.length)return {...result,reason:'no-unprotected-expired-images'};
      for(const root of roots){
        check();let info;try{info=await directory(root);}catch(error){if(error.code==='ENOENT'){missing.add(root);continue;}throw error;}
        // Validate aliases too, but read the same physical root only once.
        watches.set(root,info);if(seenRoots.has(info.real))continue;seenRoots.add(info.real);await walk(root);
      }
      await resolveAliases(candidates);
      // No mutations occur until the entire bounded scan and its snapshot pass.
      await verifyHistory();await verify(imageRoot);
      result.referenced=candidates.filter(item=>references.has(item.name.toLowerCase())).length;
      for(const item of candidates){
        if(references.has(item.name.toLowerCase()))continue;
        check();await verifyHistory();await verify(imageRoot,true);
        await verify(item);check();
        if(isProtected(item.file)){result.protected++;continue;}
        // Nothing awaits between the last protection/identity checks and asking
        // Electron to move this exact path. Never act on a replacement inode.
        const current=fs.lstatSync(item.file),root=fs.lstatSync(imageRoot.file);
        if(!current.isFile()||current.isSymbolicLink()||!same(current,item.st)||!root.isDirectory()||root.isSymbolicLink()||root.dev!==imageRoot.st.dev||root.ino!==imageRoot.st.ino||fs.realpathSync(imageRoot.file)!==imageRoot.real)throw new Preserve('changed-during-scan');
        verifyHistorySync();
        check();
        // shell.trashItem is injected. Never unlink images or fall back to rm.
        try{await trashItem(item.file);}catch{throw new Preserve('trash-failed');}
        result.trashed.push(item.name);
      }
      return result;
    }catch(error){
      return {...result,status:error instanceof Preserve?error.status:'skipped',reason:error instanceof Preserve?error.reason:'filesystem-unavailable'};
    }
  }
  function run({signal}={}){
    if(pending)return pending;
    const work=cleanup(signal);pending=work;work.then(()=>{if(pending===work)pending=null;},()=>{if(pending===work)pending=null;});return work;
  }
  return {run,get running(){return pending!==null;}};
}
module.exports={createPastedImageCleanup,DEFAULT_LIMITS};
