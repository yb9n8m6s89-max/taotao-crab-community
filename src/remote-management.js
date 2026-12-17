'use strict';
const path=require('node:path'),crypto=require('node:crypto');
const idPattern=/^[\w-]{1,128}$/;
function createRunIdentity(){const identities=new WeakMap();return session=>{if(!session)return null;if(!identities.has(session))identities.set(session,crypto.randomUUID());return identities.get(session)+':'+session.generation+':'+session.turnId;};}
function createRemoteManagement({getConfig,saveConfig,validateCwd,listSessions,isRunning=()=>false,runSchedule,onChange=()=>{},redact=s=>s,hasSession=()=>false,validateSession=()=>{},assertCurrent=()=>{}}) {
  function workspaces(){
    const config=getConfig(),seen=new Set(),out=[];
    for(const value of [...(config.workspaces||[]),config.currentWorkspace].filter(Boolean))try{
      const real=validateCwd(value);if(seen.has(real))continue;seen.add(real);out.push({cwd:value,name:path.basename(value)||value});
    }catch{}
    return out;
  }
  function checkedCwd(value){const cwd=validateCwd(value),workspace=workspaces().find(w=>validateCwd(w.cwd)===cwd);if(!workspace)throw Error('工作区已移除，请重新选择');return workspace.cwd;}
  async function sessions(message){
    const cwd=checkedCwd(message.cwd);let cursor=null;
    if(message.cursor!=null){
      try{
        if(typeof message.cursor!=='string'||message.cursor.length>512||!/^[\w-]+$/.test(message.cursor))throw Error();
        cursor=JSON.parse(Buffer.from(message.cursor,'base64url').toString('utf8'));
        if(!cursor||!Number.isFinite(cursor.mtime)||!idPattern.test(cursor.id||''))throw Error();
      }catch{throw Error('历史分页已失效，请刷新');}
    }
    const order=(a,b)=>b.mtime-a.mtime||(a.id===b.id?0:a.id<b.id?1:-1);
    const history=await listSessions(cwd);checkedCwd(cwd);
    const entries=history.filter(s=>idPattern.test(s.id||'')&&Number.isFinite(s.mtime)).sort(order).filter(s=>!cursor||order(s,cursor)>0);
    const page=entries.slice(0,60).map(s=>({id:s.id,title:redact(String(s.title||'')).slice(0,500),cwd,mtime:s.mtime,pinned:!!s.pinned}));
    const last=page.at(-1),nextCursor=entries.length>60?Buffer.from(JSON.stringify({mtime:last.mtime,id:last.id})).toString('base64url'):null;
    return {cwd,sessions:page,...(nextCursor?{nextCursor}:{})};
  }
  async function sessionAction(m){
    assertCurrent(m);
    const cwd=checkedCwd(m.cwd);
    if(!idPattern.test(m.sessionId||''))throw Error('对话编号无效');
    if(!['rename','pin'].includes(m.action))throw Error('不支持的对话管理操作');
    let title;
    if(m.action==='rename'){
      if(typeof m.title!=='string')throw Error('请输入标题');title=m.title.trim();
      if(!title||Array.from(title).length>120||/[\x00-\x1f\x7f]/.test(title))throw Error('标题须为 1–120 个字且不能包含换行');
    }else if(typeof m.pinned!=='boolean')throw Error('置顶选择无效');
    if(!hasSession(cwd,m.sessionId)&&!(await listSessions(cwd)).some(s=>s.id===m.sessionId))throw Error('这个对话已不存在');
    assertCurrent(m);checkedCwd(cwd);validateSession(cwd,m.sessionId);
    // Read after awaiting history, then persist a single merged update synchronously.
    const config=getConfig(),next={...config};
    if(m.action==='rename')next.titles={...config.titles,[m.sessionId]:title};
    else next.pinned=m.pinned?[m.sessionId,...(config.pinned||[]).filter(id=>id!==m.sessionId)]:(config.pinned||[]).filter(id=>id!==m.sessionId);
    saveConfig(next);
    const result={ok:true,cwd,sessionId:m.sessionId,...(m.action==='rename'?{title}:{pinned:m.pinned})};onChange(result);return result;
  }
  function schedules(){return (getConfig().schedules||[]).map(t=>{
    const out={id:t.id,name:redact(String(t.name||'')).slice(0,200),cwd:t.cwd||getConfig().currentWorkspace||'',enabled:!!t.enabled,running:isRunning(t.id)};
    for(const key of ['repeat','time','date','lastStatus','lastSessionId'])if(typeof t[key]==='string')out[key]=t[key].slice(0,200);
    for(const key of ['weekday','lastRun'])if(Number.isFinite(t[key]))out[key]=t[key];
    if(typeof t.lastSummary==='string')out.lastSummary=redact(t.lastSummary).slice(0,400);return out;
  });}
  async function run(m){
    assertCurrent(m);
    if(typeof m.id!=='string'||!idPattern.test(m.id))throw Error('任务编号无效');
    const task=(getConfig().schedules||[]).find(t=>t.id===m.id);if(!task)throw Error('任务已不存在');
    if(isRunning(task.id))throw Error('任务正在运行');
    checkedCwd(task.cwd||getConfig().currentWorkspace);return runSchedule(task,true,{remote:true,remoteEpoch:m._remoteEpoch});
  }
  return {workspaces,sessions,sessionAction,schedules,run};
}
module.exports={createRemoteManagement,createRunIdentity};
