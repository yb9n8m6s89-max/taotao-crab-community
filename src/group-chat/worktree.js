'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn, execFileSync} = require('node:child_process');

const managedName = '.crab-worktrees';
const ignoreFile = '# TaotaoCrab group worktrees\n*\n';
const profile = [
  '(version 1)(allow default)(deny network*)',
  '(deny process-exec)',
  '(allow process-exec (literal (param "GIT")))',
  '(deny file-write*)',
  '(allow file-write* (subpath (param "ADMIN")) (subpath (param "CANDIDATES")) (subpath (param "TMP")) (literal "/dev/null"))'
].join('\n');

// Apple Git can launch a second git for checkout. Kill that process group with its parent on timeout.
function git(source, args, {admin, candidates, scratch, bin}) {
  const argv = ['-D','ADMIN='+admin,'-D','CANDIDATES='+candidates,'-D','TMP='+scratch,'-D','GIT='+bin,'-p',profile,bin,
    '-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false','-c','core.untrackedCache=false','-c','submodule.recurse=false',...args];
  const env = {HOME:scratch,TMPDIR:scratch,PATH:path.dirname(bin)+':/usr/bin:/bin',GIT_EXEC_PATH:path.dirname(bin),LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
    GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'',GIT_OPTIONAL_LOCKS:'0'};
  return new Promise((resolve,reject) => {
    const child = spawn('/usr/bin/sandbox-exec',argv,{cwd:source,env,detached:true,stdio:['ignore','pipe','pipe']});
    let stdout='', stderr='', failure;
    function stop(message) {
      failure = Error(message);
      try { process.kill(-child.pid,'SIGKILL'); } catch {}
    }
    const timer = setTimeout(()=>stop('Git 操作超时，请稍后重试'),30000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (failure) return;
      stdout += chunk;
      if (stdout.length > 1024 * 1024) stop('Git 输出过多，请检查源工作区是否干净');
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-1200);});
    child.once('error',err=>{clearTimeout(timer);reject(err);});
    child.once('close',code=>{
      clearTimeout(timer);
      if (failure) reject(failure);
      else if (code !== 0) reject(Error('Git 无法完成操作：'+(stderr.trim() || code)));
      else resolve(stdout);
    });
  });
}

function candidateDirectory(source) {
  const dir = path.join(source,managedName), marker = path.join(dir,'.gitignore');
  const stat = fs.lstatSync(dir,{throwIfNoEntry:false});
  if (!stat) {
    fs.mkdirSync(dir,{mode:0o700});
    fs.writeFileSync(marker,ignoreFile,{flag:'wx',mode:0o600});
  } else {
    const markerStat = stat.isDirectory() && fs.lstatSync(marker,{throwIfNoEntry:false});
    if (!markerStat?.isFile?.() || markerStat.nlink !== 1 || markerStat.size !== Buffer.byteLength(ignoreFile) ||
        fs.readFileSync(marker,'utf8') !== ignoreFile) throw Error('隔离目录已被其他文件占用，请保留已有内容并选择其他源项目');
  }
  return dir;
}

async function createIsolatedGroup(input, createGroup) {
  if (process.platform !== 'darwin') throw Error('当前系统没有可用的隔离 Git 执行器');
  if (typeof input?.cwd !== 'string' || !path.isAbsolute(input.cwd)) throw Error('请先选择本机 Git 项目根目录');
  const source = fs.realpathSync(input.cwd);
  if (!fs.statSync(source).isDirectory() || source.split(path.sep).includes(managedName)) throw Error('请选择原始 Git 项目根目录，不能嵌套创建隔离工作区');
  const developer = execFileSync('/usr/bin/xcode-select',['-p'],{encoding:'utf8',timeout:3000,env:{PATH:'/usr/bin:/bin'}}).trim();
  const bin = fs.realpathSync(path.join(developer,'usr/bin/git'));
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'crab-worktree-')));
  const policy = {bin,admin:scratch,candidates:path.join(source,managedName),scratch};
  const run = (...args) => git(source,args,policy);
  let target, allocated, registered = false;
  try {
    const top = (await run('rev-parse','--show-toplevel')).trim();
    if (fs.realpathSync(top) !== source) throw Error('请选择 Git 项目根目录');
    const admin = fs.realpathSync((await run('rev-parse','--path-format=absolute','--git-common-dir')).trim());
    if (fs.realpathSync((await run('rev-parse','--absolute-git-dir')).trim()) === source || admin === source || admin === path.dirname(admin)) {
      throw Error('无效的 Git 管理目录');
    }
    const commit = (await run('rev-parse','--verify','HEAD^{commit}')).trim();
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw Error('源项目还没有可用提交');
    if (await run('ls-files','-z','--',managedName)) throw Error('源项目跟踪了隔离目录，请选择其他源项目');
    async function requireClean() {
      if (await run('status','--porcelain=v1','--untracked-files=all','--ignore-submodules=none','-z')) {
        throw Error('源项目有未提交或未跟踪的文件，请先处理后再创建隔离工作区');
      }
    }
    await requireClean();
    const dir = candidateDirectory(source);
    target = fs.mkdtempSync(path.join(dir,'group-'));
    allocated = fs.lstatSync(target);
    policy.admin = admin;
    await run('worktree','add','--detach',target,commit);
    registered = true;
    await requireClean();
    if ((await run('rev-parse','--verify','HEAD')).trim() !== commit) throw Error('创建期间源项目提交发生变化，请重试');
    return await createGroup({...input,cwd:target},{source,target,admin,commit,dev:allocated.dev,ino:allocated.ino});
  } catch (err) {
    if (target && allocated) {
      const current = fs.lstatSync(target,{throwIfNoEntry:false});
      if (current && current.dev === allocated.dev && current.ino === allocated.ino) {
        if (registered || fs.existsSync(path.join(target,'.git'))) {
          try { await run('worktree','remove',target); }
          catch { throw Error(err.message+'。隔离目录已变化，请检查 '+target); }
        } else if (current.isDirectory() && !fs.readdirSync(target).length) fs.rmdirSync(target);
        else throw Error(err.message+'。保留不完整的工作区，请检查 '+target);
      }
    }
    throw err;
  } finally { fs.rmSync(scratch,{recursive:true,force:true}); }
}

// Only remove an app-created, detached, unmodified checkout. Git's ordinary
// remove also discards ignored files, so check those explicitly beforehand.
async function retireCheckout(group,shared){
  const row=group?.checkout;
  if(!row)return false;
  const {source,target,admin,commit,dev,ino}=row;
  if(group.cwd!==target||shared()||path.dirname(target)!==path.join(source,managedName)||
     !/^group-[a-z0-9]{6}$/i.test(path.basename(target)))return false;
  const owned=()=>{
    const st=fs.lstatSync(target,{throwIfNoEntry:false});
    return st?.isDirectory()&&st.dev===dev&&st.ino===ino&&fs.realpathSync(target)===target&&
      fs.lstatSync(path.join(target,'.git')).isFile()&&fs.realpathSync(source)===source;
  };
  if(!owned())return false;
  const developer=execFileSync('/usr/bin/xcode-select',['-p'],{encoding:'utf8',timeout:3000,env:{PATH:'/usr/bin:/bin'}}).trim();
  const bin=fs.realpathSync(path.join(developer,'usr/bin/git'));
  const scratch=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'crab-retire-')));
  try{
    const policy={bin,admin:scratch,candidates:path.dirname(target),scratch};
    const run=(cwd,...args)=>git(cwd,args,policy);
    for(const cwd of [source,target]){
      const common=(await run(cwd,'rev-parse','--path-format=absolute','--git-common-dir')).trim();
      if(fs.realpathSync(common)!==admin)return false;
    }
    if((await run(target,'rev-parse','--verify','HEAD')).trim()!==commit ||
       (await run(target,'rev-parse','--abbrev-ref','HEAD')).trim()!=='HEAD' ||
       (await run(target,'status','--porcelain=v1','--ignored','--untracked-files=all','--ignore-submodules=none','-z'))||
       !owned()||shared())return false;
    policy.admin=admin;
    await run(source,'worktree','remove',target);
    return true;
  }finally{fs.rmSync(scratch,{recursive:true,force:true});}
}
module.exports={createIsolatedGroup,retireCheckout};
