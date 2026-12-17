'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {renderPlan,SECTION_LABELS}=require('./plans');
const MAX_RECORD=8192,MAX_PLANS=500;
const MODES=new Set(['default','acceptEdits','plan','bypassPermissions','dontAsk','auto']);
const DESTINATIONS=new Set(['new-window','current-window','existing-session']);
const TARGETS=new Set(['claude','codex']);
const validId=id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
const validRef=id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(id);
const messages={VOICE_HANDOFF_ARGUMENT:'执行方案参数无效',VOICE_PLAN_UNAVAILABLE:'无法读取已保存的方案',VOICE_PLAN_CHANGED:'方案版本已变化，请刷新后再执行',VOICE_WORKSPACE_DENIED:'此工作区当前不可执行',VOICE_HANDOFF_STORAGE:'执行记录不可用，请先检查记录，不能重复启动',VOICE_HANDOFF_LIMIT:'执行记录已达500份上限，不能启动新方案',VOICE_DESTINATION_BUSY:'这个对话正在执行任务，请等它结束后再交给它',VOICE_DESTINATION_UNAVAILABLE:'这个对话已经不可用，请重新选择'};
function failure(code){return Object.assign(new Error(messages[code]),{code});}
const stampOK=value=>Number.isSafeInteger(value)&&value>=0;
const sameFile=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs&&a.mode===b.mode;

function createPlanHandoff({directory,loadPlan,authorizeWorkspace,resolveDestination,launch,now=()=>Date.now()}={}){
  if(typeof directory!=='string'||!path.isAbsolute(directory)||directory.includes('\0')||[loadPlan,authorizeWorkspace,launch,now].some(fn=>typeof fn!=='function')||
    (resolveDestination!==undefined&&typeof resolveDestination!=='function'))throw failure('VOICE_HANDOFF_ARGUMENT');
  let root;
  try{
    fs.mkdirSync(directory,{recursive:true,mode:0o700});const st=fs.lstatSync(directory);
    if(!st.isDirectory()||st.isSymbolicLink())throw Error();
    directory=fs.realpathSync(directory);fs.chmodSync(directory,0o700);root=fs.lstatSync(directory);
  }catch{throw failure('VOICE_HANDOFF_STORAGE');}
  const inFlight=new Map(),seen=new Map();
  function checkDirectory(){
    const st=fs.lstatSync(directory);
    if(!st.isDirectory()||st.isSymbolicLink()||st.dev!==root.dev||st.ino!==root.ino||fs.realpathSync(directory)!==directory)throw failure('VOICE_HANDOFF_STORAGE');
  }
  function clock(){const value=now();if(!stampOK(value))throw failure('VOICE_HANDOFF_STORAGE');return value;}
  function savedPlan(owner,planId,revision){
    if(!validId(planId))throw failure('VOICE_HANDOFF_ARGUMENT');
    let value,plan;
    try{
      value=loadPlan({owner,planId});
      if(!value||value.id!==planId||!Number.isSafeInteger(value.revision)||value.revision<1||!stampOK(value.createdAt)||!stampOK(value.updatedAt)||
        typeof value.cwd!=='string'||value.cwd.length>4096||!path.isAbsolute(value.cwd)||value.cwd.includes('\0')||typeof value.title!=='string'||!value.title.trim()||value.title.length>400||/[\r\n\0]/.test(value.title)||!value.sections)throw Error();
      let bytes=Buffer.byteLength(value.title);const sections={};
      for(const key of Object.keys(SECTION_LABELS)){
        const text=value.sections[key];if(typeof text!=='string'||text.length>128*1024||text.includes('\0')||(bytes+=Buffer.byteLength(text))>128*1024-1024)throw Error();sections[key]=text;
      }
      plan={id:planId,revision:value.revision,createdAt:value.createdAt,updatedAt:value.updatedAt,cwd:value.cwd,title:value.title,sections:Object.freeze(sections)};
      if(Buffer.byteLength(JSON.stringify(plan))>128*1024)throw Error();
    }catch{throw failure('VOICE_PLAN_UNAVAILABLE');}
    if(revision!==undefined&&plan.revision!==revision)throw failure('VOICE_PLAN_CHANGED');
    try{const allowed=authorizeWorkspace(plan.cwd,owner);if(allowed!==true&&allowed!==plan.cwd)throw Error();}catch{throw failure('VOICE_WORKSPACE_DENIED');}
    return Object.freeze(plan);
  }
  function validateRecord(record,planId){
    const fields=['version','planId','revision','executionId','status','permissionMode','destination','destinationSessionId','target','createdAt','updatedAt','convKey','sessionId'];
    if(!record||Array.isArray(record)||Object.keys(record).some(key=>!fields.includes(key))||record.version!==1||record.planId!==planId||!validId(record.executionId)||
      !Number.isSafeInteger(record.revision)||record.revision<1||!['launching','started','unknown'].includes(record.status)||!MODES.has(record.permissionMode)||!DESTINATIONS.has(record.destination)||
      (record.target!==undefined&&!TARGETS.has(record.target))||
      !stampOK(record.createdAt)||!stampOK(record.updatedAt)||record.updatedAt<record.createdAt||
      (record.convKey!==undefined&&!validRef(record.convKey))||(record.sessionId!==undefined&&!validRef(record.sessionId))||
      (record.destination==='existing-session'?!validRef(record.destinationSessionId):record.destinationSessionId!==undefined)||
      (record.status==='started'?!record.convKey&&!record.sessionId:record.convKey!==undefined||record.sessionId!==undefined))throw failure('VOICE_HANDOFF_STORAGE');
    return {...record,target:record.target??'claude'};
  }
  function read(planId){
    checkDirectory();const file=path.join(directory,planId+'.json');let fd;
    try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}
    catch(error){if(error.code==='ENOENT'){checkDirectory();return null;}throw error;}
    try{
      const before=fs.fstatSync(fd);if(!before.isFile()||before.nlink!==1||before.size<2||before.size>MAX_RECORD||(before.mode&0o777)!==0o600)throw failure('VOICE_HANDOFF_STORAGE');
      const bytes=Buffer.alloc(before.size+1);let used=0,count;while(used<bytes.length&&(count=fs.readSync(fd,bytes,used,bytes.length-used,null)))used+=count;
      const after=fs.fstatSync(fd);checkDirectory();const current=fs.lstatSync(file);
      if(used!==before.size||!sameFile(before,after)||!sameFile(after,current)||current.isSymbolicLink()||current.nlink!==1)throw failure('VOICE_HANDOFF_STORAGE');
      return {record:validateRecord(JSON.parse(bytes.subarray(0,used).toString('utf8')),planId),stat:after};
    }finally{fs.closeSync(fd);}
  }
  function checkRecord(planId,expected){const value=read(planId);if(!value||!sameFile(value.stat,expected.stat))throw failure('VOICE_HANDOFF_STORAGE');return value;}
  function syncDirectory(){const fd=fs.openSync(directory,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
  function write(record,expected){
    checkDirectory();if(expected)checkRecord(record.planId,expected);
    const temporary=path.join(directory,'.handoff-'+crypto.randomUUID()+'.tmp'),file=path.join(directory,record.planId+'.json');let tempStat;
    try{
      const fd=fs.openSync(temporary,'wx',0o600);
      try{tempStat=fs.fstatSync(fd);fs.writeFileSync(fd,JSON.stringify(record)+'\n');fs.fsyncSync(fd);tempStat=fs.fstatSync(fd);}finally{fs.closeSync(fd);}
      checkDirectory();const current=fs.lstatSync(temporary);if(!sameFile(current,tempStat)||current.nlink!==1||!current.isFile())throw failure('VOICE_HANDOFF_STORAGE');
      if(expected){checkRecord(record.planId,expected);fs.renameSync(temporary,file);tempStat=null;}
      else fs.linkSync(temporary,file); // Exclusive publication: another instance cannot claim the same plan.
    }finally{
      if(tempStat){checkDirectory();const current=fs.lstatSync(temporary);if(current.dev!==tempStat.dev||current.ino!==tempStat.ino||!current.isFile()||current.isSymbolicLink())throw failure('VOICE_HANDOFF_STORAGE');fs.unlinkSync(temporary);}
    }
    checkDirectory();syncDirectory();return read(record.planId);
  }
  function capacity(){
    checkDirectory();if(seen.size>=MAX_PLANS)throw failure('VOICE_HANDOFF_LIMIT');const dir=fs.opendirSync(directory);let count=0;
    try{while(dir.readSync())if(++count>=MAX_PLANS)throw failure('VOICE_HANDOFF_LIMIT');}finally{dir.closeSync();}
  }
  function receipt(record){
    const out={...record,target:record.target??'claude'},name=out.target==='codex'?'Codex':'Claude';
    if(out.status==='launching'&&!inFlight.has(out.planId))out.status='unknown';
    if(out.status==='unknown')out.notice=`此方案已经尝试交给 ${name}，结果需要确认。请查看对应对话，系统不会自动重复执行。`;
    else if(out.status==='launching')out.notice=`正在交给 ${name}，请勿重复执行。`;
    return out;
  }
  function publicError(error){return Object.hasOwn(messages,error?.code)?failure(error.code):failure('VOICE_HANDOFF_STORAGE');}
  function getStatus({owner,planId}={}){
    savedPlan(owner,planId);
    try{const current=read(planId);if(!current&&seen.has(planId))return receipt({...seen.get(planId),status:'unknown'});return current?receipt(current.record):null;}catch(error){throw publicError(error);}
  }
  function execute({owner,planId,revision,permissionMode,destination='new-window',target='claude',sessionId}={}){
    try{
      if(!Number.isSafeInteger(revision)||revision<1||!MODES.has(permissionMode)||!DESTINATIONS.has(destination)||!TARGETS.has(target))throw failure('VOICE_HANDOFF_ARGUMENT');
      const plan=savedPlan(owner,planId,revision);if(inFlight.has(planId))return inFlight.get(planId);
      const existing=read(planId);if(existing)return Promise.resolve(receipt(existing.record));
      if(seen.has(planId))return Promise.resolve(receipt({...seen.get(planId),status:'unknown'}));
      const launchReceipt=async(record,claim)=>{
        let final={...record,status:'unknown'};
        try{
          checkRecord(planId,claim);savedPlan(owner,planId,revision);
          const prefix=target==='codex'?'请用 run_agent 把下面的方案交给 Codex 执行，完成后审核结果。':'请按下面的方案执行。';
          const result=await launch({owner,plan,executionId:record.executionId,permissionMode,destination,target,
            ...(destination==='existing-session'?{sessionId}:{}),prompt:prefix+'\n\n'+renderPlan(plan)});
          const refs={};for(const key of ['convKey','sessionId'])if(result?.[key]!==undefined){if(!validRef(result[key]))throw Error();refs[key]=result[key];}
          if(!refs.convKey&&!refs.sessionId)throw Error();final={...record,...refs,status:'started'};
        }catch{/* A rejected launch may already have started Claude. Never retry it automatically. */}
        try{final.updatedAt=Math.max(record.createdAt,clock());write(final,claim);}catch{final={...record,status:'unknown'};}
        seen.set(planId,final);return receipt(final);
      };
      if(destination!=='existing-session'){
        capacity();const time=clock(),record={version:1,planId,revision,executionId:crypto.randomUUID(),status:'launching',permissionMode,destination,target,createdAt:time,updatedAt:time};
        let claim;try{claim=write(record);}catch(error){if(error.code==='EEXIST'){const other=read(planId);if(other)return Promise.resolve(receipt(other.record));}throw error;}
        seen.set(planId,record);
        const pending=Promise.resolve().then(()=>launchReceipt(record,claim)).finally(()=>inFlight.delete(planId));
        inFlight.set(planId,pending);return pending;
      }
      // Existing conversations can only be reached through an injected resolver;
      // without it the path fails closed instead of guessing a target. The
      // resolver may be async and is re-run here, right before the ledger claim.
      if(!validRef(sessionId)||typeof resolveDestination!=='function')throw failure('VOICE_DESTINATION_UNAVAILABLE');
      const guard=Promise.resolve().then(()=>resolveDestination({owner,planId,sessionId,cwd:plan.cwd})).then(resolved=>{
        if(!resolved||resolved.sessionId!==sessionId)throw failure('VOICE_DESTINATION_UNAVAILABLE');
        if(resolved.busy===true)throw failure('VOICE_DESTINATION_BUSY');
        if(resolved.cwd!==undefined&&resolved.cwd!==plan.cwd)throw failure('VOICE_DESTINATION_UNAVAILABLE');
        if(resolved.permissionMode!==undefined&&!MODES.has(resolved.permissionMode))throw failure('VOICE_DESTINATION_UNAVAILABLE');
      }).catch(error=>{
        if(error&&typeof error==='object'&&Object.hasOwn(messages,error.code))throw error;
        throw failure('VOICE_DESTINATION_UNAVAILABLE');
      });
      const pending=guard.then(()=>{
        const raced=read(planId);if(raced)return receipt(raced.record);
        capacity();const time=clock(),record={version:1,planId,revision,executionId:crypto.randomUUID(),status:'launching',permissionMode,destination,target,destinationSessionId:sessionId,createdAt:time,updatedAt:time};
        let claim;try{claim=write(record);}catch(error){if(error.code==='EEXIST'){const other=read(planId);if(other)return receipt(other.record);}throw error;}
        seen.set(planId,record);
        return launchReceipt(record,claim);
      }).finally(()=>inFlight.delete(planId));
      inFlight.set(planId,pending);return pending;
    }catch(error){return Promise.reject(publicError(error));}
  }
  return {execute,getStatus};
}
module.exports={createPlanHandoff};
