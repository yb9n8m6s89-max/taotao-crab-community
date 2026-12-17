'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { sensitiveName, redactSecrets } = require('../voice/safety');

const ignored = new Set(['.git', '.crab-worktrees', 'node_modules', '群聊附件', 'dist', 'coverage', '.venv', 'venv', '__pycache__', '.next', '.DS_Store', 'target', '.cache']);
const maxFiles = 40000;
const maxBytes = 2 * 1024 ** 3;

// Compare contents, including uncommitted files, without reading across links.
async function begin(cwd) {
  const root = await fs.promises.realpath(cwd);
  const files = Object.create(null);
  let entries = 0;
  let bytes = 0;
  async function walk(dir) {
    for (const item of await fs.promises.readdir(dir, {withFileTypes:true})) {
      const file = path.join(dir,item.name);
      if (ignored.has(item.name) || item.name.endsWith('.app') || sensitiveName(file)) continue;
      if (++entries > maxFiles) throw Error('项目文件过多，请选定具体的项目目录再验证');
      if (item.isDirectory()) {
        if (await fs.promises.realpath(file) !== file) throw Error('项目目录在验收期间发生变化');
        await walk(file); continue;
      }
      if (!item.isFile()) continue;
      const fd = await fs.promises.open(file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        const stat = await fd.stat();
        if (!stat.isFile() || stat.nlink !== 1) continue;
        if ((bytes += stat.size) > maxBytes) throw Error('项目超过 2 GB，请选定具体的源码目录再验证');
        const hash = crypto.createHash('sha256');
        for await (const chunk of fd.createReadStream({autoClose:false})) hash.update(chunk);
        files[path.relative(root,file)] = hash.digest('hex');
      } finally { await fd.close(); }
    }
  }
  await walk(root);
  return {root, files};
}

function changedFiles(before,after) {
  before = Object.assign(Object.create(null), before);
  after = Object.assign(Object.create(null), after);
  return [...new Set([...Object.keys(before),...Object.keys(after)])].sort().filter(p=>before[p]!==after[p])
    .map(p=>({path:p,status:!Object.hasOwn(before,p)?'added':!Object.hasOwn(after,p)?'deleted':'modified'}));
}

function runtimeDirs(){
  const local=path.join(os.homedir(),'.local','bin');
  return [...(local.includes(':')?[]:[local]),'/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin'];
}
// The verifier may read installed runtimes, never the entire real home.
function runtimeAccess(){
  const local=path.join(os.homedir(),'.local');
  const defs=[],rules=[];
  function allow(kind,file) {
    const key='TOOL'+rules.length;
    defs.push('-D',key+'='+file);
    rules.push('('+kind+' (param "' +key+'"))');
  }
  for(const name of ['npm','node','python3']){
    const bin=path.join(local,'bin',name);
    try {
      const real=fs.realpathSync(bin);
      if(!fs.statSync(real).isFile()) continue;
      fs.accessSync(real,fs.constants.X_OK);
      allow('literal',real);
      if(name==='npm' && real.endsWith('/node_modules/npm/bin/npm-cli.js')){
        allow('subpath',path.dirname(path.dirname(real)));
      }
    } catch {}
  }
  return {defs,profile:rules.length?'(allow file-read* '+rules.join(' ')+')':''};
}

function testCommand(root, files) {
  const paths = Object.keys(files);
  const find = name => runtimeDirs().map(d=>path.join(d,name)).find(f=>{
    try {fs.accessSync(f,fs.constants.X_OK);return fs.statSync(f).isFile();}catch{return false;}
  });
  if (files['package.json']) {
    let pkg;
    try {
      pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8').replace(/^\uFEFF/,''));
      if (!pkg || typeof pkg!=='object' || Array.isArray(pkg)) throw Error();
    } catch {return {error:'package.json 无法读取或格式不正确，请修复后重新验收'};}
    if (pkg.scripts?.test) return {command:'npm test --offline',bin:find('npm'),args:['test','--offline']};
  }
  const jsTests = paths.filter(p=>/(?:^|\/)[^/]+\.test\.(?:cjs|mjs|js)$/.test(p));
  if (jsTests.length) return {command:'node --test -- ' + jsTests.map(p => JSON.stringify(p)).join(' '),bin:find('node'),args:['--test','--',...jsTests]};
  if (paths.some(p=>/(?:^|\/)test[^/]*\.py$/.test(p))) {
    const dir=fs.existsSync(path.join(root,'tests'))?'tests':'.';
    return {command:'python3 -m unittest discover -s '+dir,bin:find('python3'),args:['-m','unittest','discover','-s',dir]};
  }
  return null;
}

// Project tests execute as a local verifier with no provider credentials or network.
// No fallback to an unconfined shell when the verifier cannot start.
async function runTest(root, test, signal) {
  if (process.platform !== 'darwin' || !test.bin) throw Error('这台电脑没有可用的隔离测试运行器');
  const temp = await fs.promises.mkdtemp(path.join(os.tmpdir(),'crab-delivery-'));
  try {
    const scratch = await fs.promises.realpath(temp);
    const runtime=runtimeAccess();
    const profile = [
      '(version 1)(deny default)',
      '(import "dyld-support.sb")',
      '(allow process-exec process-fork sysctl-read file-read-metadata)',
      '(allow signal (target self))',
      '(allow file-read* (subpath (param "PROJECT")) (subpath (param "TMP")) (subpath "/System") (subpath "/usr") (subpath "/bin") (subpath "/Library/Developer") (subpath "/Applications/Xcode.app") (subpath "/opt/homebrew") (subpath "/private/var/db/dyld") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random") (literal "/private/etc/localtime"))',
      runtime.profile,
      '(allow file-write* (subpath (param "TMP")) (literal "/dev/null"))',
      '(allow mach-lookup (global-name "com.apple.system.logger"))'
    ].join('\n');
    const env = {HOME:scratch,TMPDIR:scratch,PATH:runtimeDirs().join(':'),LANG:'en_US.UTF-8',CI:'1',PYTHONDONTWRITEBYTECODE:'1',npm_config_offline:'true',npm_config_cache:scratch};
    return await new Promise((resolve,reject)=>{
      signal?.throwIfAborted();
      const child=spawn('/usr/bin/sandbox-exec',['-D','PROJECT='+root,'-D','TMP='+scratch,...runtime.defs,'-p',profile,test.bin,...test.args],{cwd:root,env,detached:true,stdio:['ignore','pipe','pipe']});
      let output='', expired=false;
      const collect=data=>{output=(output+data.toString()).slice(-8192);};
      child.stdout.on('data',collect); child.stderr.on('data',collect);
      const stop=()=>{try {process.kill(-child.pid,'SIGKILL');} catch {}};
      const timer=setTimeout(()=>{expired=true;stop();},120000);
      signal?.addEventListener('abort',stop,{once:true});
      function clean(){clearTimeout(timer);signal?.removeEventListener('abort',stop);stop();}
      child.once('error',err=>{clean();reject(err);});
      child.once('close',(code,reason)=>{
        clean();
        if (signal?.aborted) return reject(Error('验证已停止'));
        resolve({command:test.command,code:code??null,output:redactSecrets(output,[],4096),reason:expired?'验证超时':reason||''});
      });
    });
  } finally {await fs.promises.rm(temp,{recursive:true,force:true});}
}

function fingerprint(snapshot) {
  const hash = crypto.createHash('sha256');
  for (const name of Object.keys(snapshot.files).sort()) hash.update(name).update('\0').update(snapshot.files[name]);
  return hash.digest('hex');
}
async function isCurrent(cwd,receipt) {
  return !!receipt?.snapshotFingerprint && fingerprint(await begin(cwd)) === receipt.snapshotFingerprint;
}

async function verify(cwd,baseline,{signal}={}) {
  const now=await begin(cwd);
  if (!baseline || baseline.root !== now.root) throw Error('缺少本轮改动前的记录，请重新派发实现任务');
  const files=changedFiles(baseline.files,now.files);
  const test=testCommand(now.root,now.files);
  if (test?.error) return {files,tests:[],passed:false,reason:test.error};
  if (!test) return {files,tests:[],passed:false,reason:'项目没有可识别的自动化测试，请补充项目测试后重试'};
  const receipt=await runTest(now.root,test,signal);
  return {files,tests:[receipt],snapshotFingerprint:fingerprint(now),passed:files.length>0 && receipt.code===0,reason:files.length===0?'未检测到本轮项目文件改动':receipt.code!==0?'实际测试未通过':''};
}

module.exports={begin,verify,isCurrent};
