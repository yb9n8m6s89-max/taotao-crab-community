'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
const {snapshot,changes,captureTexts,textDiffs}=require('./helpers/workspace-changes');
const fail=code=>Object.assign(new Error(code),{code});
function createClaudeWindowJobs({getParent,getSettings,getModels,createSession,publish=()=>{},scrub=s=>s,getDeniedPaths=()=>[],log=()=>{},timeoutMs=20*60000}={}){
 const queue=[],active=new Map();let disposed=false;
 function validate(parentKey,args){
  const parent=getParent(parentKey),settings=getSettings();
  if(disposed||!parent)throw fail('CLAUDE_WINDOW_PARENT_GONE');
  if(parent.delegated)throw fail('CLAUDE_WINDOW_NESTED');
  if(args?.read_only!==false||parent.opts?.permissionMode==='plan')throw fail('CLAUDE_WINDOW_READ_ONLY');
  if(!settings?.enabled)throw fail('CLAUDE_WINDOW_DISABLED');
  if(typeof args.task!=='string'||!args.task.trim()||args.task.length>100000)throw fail('CLAUDE_WINDOW_TASK');
  const models=getModels();
  const requested=args.model||settings.model||models.find(m=>m.endsWith('/glm-5.3-flash'));
  let model=requested==='inherit-parent' ? parent.opts?.model : requested;
  if(requested==='inherit-parent'){
    if(!model)throw fail('CLAUDE_WINDOW_MODEL');
  }else if(!models.includes(model)){
    if(typeof args.model!=='string'||args.model.startsWith('ext:'))throw fail('CLAUDE_WINDOW_MODEL');
    const matches=models.filter(ref=>ref.startsWith('ext:')&&ref.slice(ref.indexOf('/')+1)===args.model);
    if(matches.length>1)throw fail('CLAUDE_WINDOW_MODEL_AMBIGUOUS');
    if(!matches.length)throw fail('CLAUDE_WINDOW_MODEL');
    model=matches[0];
  }
  if(settings.allowOfficial===false && !String(model||'').startsWith('ext:'))throw fail('CLAUDE_WINDOW_MODEL');
  let cwd;try{cwd=fs.realpathSync(parent.opts.cwd);if(!fs.statSync(cwd).isDirectory())throw Error();}catch{throw fail('CLAUDE_WINDOW_WORKSPACE');}
  return{parent,model,cwd};
 }
 function metadata(job){return{id:job.id,convKey:job.key,parentKey:job.parentKey,cwd:job.cwd,model:job.model,title:job.title,phase:job.phase};}
 function announce(job,type,extra={}){try{publish({type,...metadata(job),...extra});}catch{}}
 function progress(job,text){const at=Date.now();if(job.lastProgress===text&&at-(job.lastProgressAt||0)<1000)return;job.lastProgress=text;job.lastProgressAt=at;try{job.progress(text);}catch{}}
 function finish(job,msg,cancelled=false){
  if(job.done)return;job.done=true;clearTimeout(job.timer);job.signal?.removeEventListener('abort',job.abort);const at=queue.indexOf(job);if(at>=0)queue.splice(at,1);active.delete(job.id);if(job.session&&job.session.onTerminal===job.terminal)job.session.onTerminal=null;
  let changed=[],diffs=[];try{if(job.before){const after=snapshot(job.cwd);changed=changes(job.before,after,job.cwd);const texts=captureTexts(after.keys(),job.cwd,{denied:getDeniedPaths()});diffs=textDiffs(job.beforeTexts||new Map(),texts,job.cwd,job.before).map(d=>({...d,before:scrub(d.before),after:scrub(d.after)}));}}catch{}
  const failed=cancelled||msg?.type!=='result'||msg.subtype!=='success'||msg.is_error===true;
  const summary=scrub(typeof msg?.result==='string'?msg.result:job.summary||'').slice(-60000),seconds=Math.max(0,Math.round((Date.now()-job.startedAt)/1000));job.phase=cancelled?'cancelled':failed?'failed':'done';
  announce(job,'finished',{cancelled,failed,changed,diffs,durationSec:seconds});log('CLAUDE_WINDOW_FINISHED',cancelled?'CANCELLED':failed?'FAILED':'OK');
  const loginHint=failed&&['haiku','sonnet','opus'].includes(job.model)&&/not logged in|please run \/login/i.test(summary)
    ? '\n这个协作者选的是 Claude 官方模型。可在协作中心的「Claude 窗口」选择「跟随主对话」或已启用的第三方模型，再派任务。' : '';
  const safeChanged=changed.map(scrub);
  job.resolve({failed,cancelled,convKey:job.key,sessionId:job.session?.sessionId||null,changed:safeChanged,text:'【Claude 窗口 · '+job.model+' · '+seconds+' 秒】\n'+(cancelled?'派活已中断，窗口保留供查看。':summary|| (failed?'派活未完成，请查看派活对话。':'已完成。'))+loginHint+'\n\n'+(safeChanged.length?'改动的文件：\n'+safeChanged.join('\n'):'没有改动任何文件。')});pump();
 }
 async function cancel(job){
  if(job.done)return false;job.cancelled=true;
  // 直到实际进程树停止才释放并发/工作区锁，避免下一份任务撞上旧进程。
  try{if(job.session)await job.session.kill();}catch{}finish(job,null,true);return true;
 }
 function launch(job){
  try{
   const fresh=validate(job.parentKey,job.args);if(fresh.parent!==job.parent||fresh.cwd!==job.cwd||fresh.model!==job.model)throw fail('CLAUDE_WINDOW_PARENT_CHANGED');
   active.set(job.id,job);job.phase='running';job.startedAt=Date.now();job.before=snapshot(job.cwd);job.beforeTexts=captureTexts(job.before.keys(),job.cwd,{denied:getDeniedPaths()});
   const permMode = fresh.parent.opts?.permissionMode === 'bypassPermissions' ? 'bypassPermissions' : 'acceptEdits';
   const meta={...metadata(job),task:job.args.task,opts:{cwd:job.cwd,model:job.model,permissionMode:permMode}};
   const session=createSession(meta);if(!session||typeof session.send!=='function'||typeof session.kill!=='function')throw fail('CLAUDE_WINDOW_SESSION');job.session=session;session.lockedPermissionMode=permMode;session.delegated=true;
   job.terminal=msg=>{if(!job.cancelled)finish(job,msg);};session.onTerminal=job.terminal;
   announce(job,'start',{task:job.args.task});log('CLAUDE_WINDOW_STARTED');progress(job,'Claude 窗口已开始工作');
   Promise.resolve(session.send(job.args.task,meta.opts)).catch(()=>{if(!job.cancelled)finish(job,null);});
  }catch(e){finish(job,null);}
 }
 function pump(){
  if(disposed)return;
  for(const job of [...queue]){
   if(active.size>=2)break;if([...active.values()].some(x=>x.cwd===job.cwd))continue;
   queue.splice(queue.indexOf(job),1);launch(job);
  }
 }
 async function submit(parentKey,args,progressFn=()=>{},signal){
  const scope=validate(parentKey,args);if(queue.length>=32)throw fail('CLAUDE_WINDOW_QUEUE_FULL');
  let resolve;const result=new Promise(r=>resolve=r),key='delegate-'+crypto.randomUUID(),job={...scope,args:{task:args.task,model:args.model,read_only:false},parentKey,id:crypto.randomUUID(),key,title:'🤖 派活 · '+scope.model.split('/').at(-1).slice(0,100)+' · '+[...args.task].slice(0,16).join(''),phase:'queued',progress:progressFn,signal,resolve,startedAt:Date.now(),summary:''};
  job.abort=()=>{cancel(job).catch(()=>{});};job.timer=setTimeout(job.abort,timeoutMs);job.timer.unref?.();signal?.addEventListener('abort',job.abort,{once:true});if(signal?.aborted){finish(job,null,true);return result;}
  if([...active.values()].some(x=>x.cwd===job.cwd))progress(job,'同工作区可能互相覆盖，已排队，等前一个派活结束。');else if(active.size>=2)progress(job,'已有两个 Claude 窗口正在工作，已排队。');
  queue.push(job);announce(job,'queued');pump();return result;
 }
 function onEvent(session,msg){
  const job=[...active.values()].find(j=>j.session===session);if(!job||job.done)return;
  if(msg.type==='assistant')job.summary=(job.summary+(msg.message?.content||[]).filter(b=>b.type==='text').map(b=>b.text||'').join('\n')).slice(-60000);
  if(msg.type==='control_request'&&msg.request?.subtype==='can_use_tool'){progress(job,'在等你批准');announce(job,'permission');}
  else if(msg.type==='assistant'||msg.type==='stream_event')progress(job,'Claude 窗口正在工作');
 }
 async function dispose(){disposed=true;await Promise.allSettled([...queue,...active.values()].map(cancel));}
 async function cancelParent(key){await Promise.allSettled([...queue,...active.values()].filter(j=>j.parentKey===key).map(cancel));}
 return{submit,onEvent,dispose,cancelParent,activeCount:()=>active.size};
}
module.exports={createClaudeWindowJobs};
