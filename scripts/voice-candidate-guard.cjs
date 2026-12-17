'use strict';
// 候选版启动守卫（纯逻辑、依赖注入，可测）：同一隔离 profile 绝不允许新旧两个候选版同时运行。
// 判定只认「解析后的物理主可执行文件路径」精确相等——旧的命令行子串匹配可被任意进程绕过。
// 死 PID 的陈旧锁交给 Electron 处理；无法判读的活动锁一律拒绝启动（fail closed）。
// 守卫只读：绝不写文件、绝不杀进程（唯一的进程探测是 process.kill(pid,0)；只有 ESRCH 可确认死亡）。
const fs=require('node:fs');
const {spawnSync}=require('node:child_process');

const MESSAGES=Object.freeze({
  CANDIDATE_UNRESOLVABLE:'候选版可执行文件无法唯一确定，请回到 Codex 检查。',
  LOCK_UNREADABLE:'运行锁无法判读，请先手动确认旧测试版已退出，再重试。',
  OWNER_UNKNOWN:'无法确认占用测试 profile 的进程，请先手动退出旧的独立测试版再试。',
  OLD_RUNNING:'旧的独立测试版仍在运行。请只退出旧测试版，再双击本入口。不要退出 /Applications 里的正式版。',
});
const PID_TEXT=/^[0-9]{1,9}$/; // Electron 锁目标形如 主机名-PID，取最后一个 '-' 后的纯数字
function createCandidateGuard({lockFile,targetApp,
  readLockTarget=()=>fs.readlinkSync(lockFile),
  resolvePath=value=>fs.realpathSync(value),
  macOSFiles=value=>fs.readdirSync(value+'/Contents/MacOS').filter(name=>!name.startsWith('.')),
  alive=pid=>{try{process.kill(pid,0);return true;}catch(error){if(error&&error.code==='ESRCH')return false;throw error;}},
  executableOf=pid=>{const result=spawnSync('/bin/ps',['-p',String(pid),'-o','comm='],{encoding:'utf8'});
    const out=(result.stdout||'').trim();return result.status===0&&out?out:null;}}={}){
  if(typeof lockFile!=='string'||!lockFile||typeof targetApp!=='string'||!targetApp)throw new Error('守卫参数无效');
  function candidateExecutable(){
    let real;try{real=resolvePath(targetApp);}catch{return {error:MESSAGES.CANDIDATE_UNRESOLVABLE};}
    let files;try{files=macOSFiles(real);}catch{return {error:MESSAGES.CANDIDATE_UNRESOLVABLE};}
    if(files.length!==1)return {error:MESSAGES.CANDIDATE_UNRESOLVABLE};
    return {path:real+'/Contents/MacOS/'+files[0]};
  }
  // 返回 {ok:true} 或 {ok:false,reason}；先解析目标（open 之前），再判锁。
  return function guard(){
    const candidate=candidateExecutable();
    if(candidate.error)return {ok:false,reason:candidate.error};
    let target;
    try{target=readLockTarget();}
    catch(error){if(error&&error.code==='ENOENT')return {ok:true};return {ok:false,reason:MESSAGES.LOCK_UNREADABLE};}
    if(typeof target!=='string')return {ok:false,reason:MESSAGES.LOCK_UNREADABLE};
    const pidText=target.slice(target.lastIndexOf('-')+1);
    if(!PID_TEXT.test(pidText))return {ok:false,reason:MESSAGES.LOCK_UNREADABLE};
    const pid=Number(pidText);
    if(!Number.isSafeInteger(pid)||pid<=0)return {ok:false,reason:MESSAGES.LOCK_UNREADABLE};
    let lockOwnerAlive;
    try{lockOwnerAlive=alive(pid);}
    catch(error){
      if(error&&error.code==='ESRCH')return {ok:true}; // 只有 ESRCH 可确认陈旧死锁：留给 Electron 接管
      if(error&&error.code==='EPERM')lockOwnerAlive=true; // 进程存在但不可判读信号：继续做精确身份验证
      else return {ok:false,reason:MESSAGES.OWNER_UNKNOWN}; // 其他探测错误一律 fail closed
    }
    if(!lockOwnerAlive)return {ok:true};
    let exe;
    try{exe=executableOf(pid);}
    catch{return {ok:false,reason:MESSAGES.OWNER_UNKNOWN};}
    if(!exe)return {ok:false,reason:MESSAGES.OWNER_UNKNOWN};
    if(exe!==candidate.path)return {ok:false,reason:MESSAGES.OLD_RUNNING}; // 物理路径不同＝不同构建（同名不算同一个）
    return {ok:true}; // 同一物理候选版：允许重聚焦/重启
  };
}
module.exports={createCandidateGuard,MESSAGES};
if(require.main===module){
  const [lockFile,targetApp]=process.argv.slice(2);
  if(!lockFile||!targetApp){console.error('用法: voice-candidate-guard.cjs <SingletonLock> <候选版.app>');process.exit(2);}
  const decision=createCandidateGuard({lockFile,targetApp})();
  if(decision.ok)process.exit(0);
  console.log(decision.reason);
  process.exit(1);
}
