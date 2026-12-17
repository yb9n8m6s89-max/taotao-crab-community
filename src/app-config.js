'use strict';
const {readJsonWithBackup}=require('./atomic-file');
const {validWebChats}=require('./web-chats');
const record=v=>v && typeof v==='object' && !Array.isArray(v);
function validSchedule(t) {
  if(!record(t)) return false;
  for(const key of ['id','name','prompt','cwd','permissionMode']) if(t[key]!==undefined && typeof t[key]!=='string') return false;
  if(t.enabled!==undefined && typeof t.enabled!=='boolean') return false;
  if(t.time!==undefined && (typeof t.time!=='string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t.time))) return false;
  if(t.date!==undefined && (typeof t.date!=='string' || (t.date!=='' && !/^\d{4}-\d{2}-\d{2}$/.test(t.date)))) return false;
  if(t.repeat!==undefined && !['daily','weekdays','weekly','hourly','once'].includes(t.repeat)) return false;
  for(const key of ['lastRun','createdAt']) if(t[key]!==undefined && !Number.isFinite(t[key])) return false;
  return true;
}
function validConfig(c) {
  if(!record(c)) return false;
  if(c.language!==undefined && !['zh','en'].includes(c.language)) return false;
  if(c.onboardingDone!==undefined && typeof c.onboardingDone!=='boolean') return false;
  if(c.permissionMode!==undefined && !['default','acceptEdits','plan','bypassPermissions','dontAsk','auto',''].includes(c.permissionMode)) return false;
  if(c.browserControlMode!==undefined && !['both','builtin','chrome'].includes(c.browserControlMode)) return false;
  for(const field of ['workspaces','pinned']) if(c[field]!==undefined && (!Array.isArray(c[field]) || !c[field].every(v=>typeof v==='string'))) return false;
  for(const key of ['delegationAutoOpen','delegationAutoArchive','disableCliUpdates','claudeWindowAllowOfficial','officialSafeMode','remoteAllowModelSwitch','assistantsUseBuiltinProxy'])if(c[key]!==undefined&&typeof c[key]!=='boolean')return false;
  if(c.delegationArchives!==undefined&&(!Array.isArray(c.delegationArchives)||c.delegationArchives.length>200||!c.delegationArchives.every(a=>record(a)&&typeof a.sessionId==='string'&&/^[\w-]{1,128}$/.test(a.sessionId)&&typeof a.cwd==='string'&&a.cwd.startsWith('/')&&a.cwd.length<=4096&&!a.cwd.includes('\0')&&typeof a.title==='string'&&a.title.length<=300&&Number.isFinite(a.at))))return false;
  if(c.schedules!==undefined && (!Array.isArray(c.schedules) || !c.schedules.every(validSchedule))) return false;
  if(c.webChats!==undefined && !validWebChats(c.webChats)) return false;
  if(c.titles!==undefined && !record(c.titles)) return false;
  if(c.remote!==undefined && !record(c.remote)) return false;
  if(c.currentWorkspace!==undefined && typeof c.currentWorkspace!=='string') return false;
  return true;
}
function loadAppConfig(file,defaults,onWarning=()=>{}) {
  let damaged=false,failedClosed=false;
  const stored=readJsonWithBackup(file,{validate:validConfig,onError:()=>{damaged=true;},fallback:()=>{
    failedClosed=damaged;
    return damaged ? {permissionMode:'default',remote:{enabled:false},schedules:[],delegationMode:'balanced'} : {};
  }});
  if(damaged) onWarning(failedClosed ? '配置及备份无法读取：已关闭远程控制和定时任务，并改为每次询问。请检查设置。' : '配置损坏，已恢复最后一份有效备份。请检查设置。');
  return {...structuredClone(defaults),...stored};
}
module.exports={loadAppConfig,validConfig};
