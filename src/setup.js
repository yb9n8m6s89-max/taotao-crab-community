// 环境检测与自动安装：Node.js、Claude CLI、扩展（MCP）、各编程助手 CLI。
// 缺什么装什么，装好后用户只需要点「登录」。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {installNode,nodeBinDir}=require('./node-installer');
const {assistantEnv,proxyVars,assertAssistantCommand}=require('./third-party-env');
const { spawn } = require('node:child_process');
const {runSetupCommand,installFailure,redact}=require('./setup-process');
const {INSTALL_SOURCES,NPM_COMPONENTS}=require('./setup-sources');
const {claudeInstallProxyEnv}=require('./netguard-browser');
const claudeLoginUnavailable = '这台电脑缺少 Claude 保护入口，无法打开授权窗口，请先完成保护环境安装。';

const MCP_PACKAGES = ['computer-use-mcp@1.8.0', '@steipete/macos-automator-mcp@0.4.7', '@playwright/mcp@0.0.83'];

function createSetup({ useBuiltinProxy=()=>false, probeProxy, guardedClaudePath, dataDir, getEnv: readEnv, findBin, legacyMcpDir, home=os.homedir(), paths=require('./app-paths').resolveAppPaths({env:{...process.env,CD_DATA_DIR:dataDir},home}), buildDir=path.join(__dirname,'../build'), run=runSetupCommand, execFile=require('node:child_process').execFile, fetchImpl=fetch, installNodeImpl=installNode, getModelDownload }) {
  const TOOLS = path.join(dataDir, 'tools');
  const NPM_PREFIX = path.join(TOOLS, 'npm');
  const MCP_DIR = (legacyMcpDir && fs.existsSync(path.join(legacyMcpDir, 'node_modules')) ? legacyMcpDir : (paths.mcpDir||path.join(TOOLS, 'mcp-servers')));
  const LOGIN_DIR = path.join(dataDir, 'login');

  const extraPath = () => [path.join(NPM_PREFIX, 'bin'), nodeBinDir(TOOLS), path.join(home,'.local/bin'), path.join(home,'Library/Python/3.13/bin'), '/Library/Frameworks/Python.framework/Versions/Current/bin'];
  const getEnv=async(official=false,key)=>{const raw=await readEnv();const env=official?raw:await assistantEnv(raw,key,useBuiltinProxy(),probeProxy);return {...env,PATH:[...extraPath(),env.PATH||''].join(path.delimiter),npm_config_cache:path.join(TOOLS,'npm-cache')};};

  const version = (bin, args = ['--version'], env) =>
    new Promise((resolve) => {
      execFile(bin, args, { env, timeout: 20000 }, (err, stdout, stderr) => resolve(err ? null : String(stdout || stderr).trim().split('\n').pop().slice(0, 80)));
    });

  async function npmInstall(pkgs, { global = true, cwd, onLog, key }) {
    const env = await getEnv(false,key);
    const npm = findBin(env, 'npm');
    if (!npm) throw new Error('没有找到 npm，请先安装 Node.js');
    const args = global ? ['i', '-g', '--prefix', NPM_PREFIX, ...pkgs] : ['i', ...pkgs];
    if (!global) {
      fs.mkdirSync(cwd, { recursive: true });
      if (!fs.existsSync(path.join(cwd, 'package.json'))) fs.writeFileSync(path.join(cwd, 'package.json'), '{"name":"claude-desktop-mcp","private":true}');
    }
    const r = await run(npm, args, { env, cwd, onLog });
    if (r.code !== 0 || r.timedOut) throw new Error(r.timedOut?'ETIMEDOUT':r.out);
  }

  async function shellScript(script, onLog, extraEnv = {},key) {
    const env = { ...(await getEnv(false,key)), ...extraEnv };
    const r = await run('/bin/bash', ['-o', 'pipefail', '-c', script], { env, onLog });
    if (r.code !== 0 || r.timedOut) throw new Error(r.timedOut?'ETIMEDOUT':r.out);
  }

  // 打开一个终端窗口运行登录命令（交互式登录必须在终端里完成）
  async function openLoginTerminal(name, command, tips) {
    const env=await getEnv(false,name);
    const bin=findBin(env,command.split(' ')[0]);
    if(!bin)throw Error('请先安装助手');
    assertAssistantCommand(bin,[]);
    // A Terminal window has its own environment. Never source user startup files
    // or serialize inherited credentials to the command file.
    const proxyArgs=env.HTTP_PROXY===proxyVars.HTTP_PROXY ?
      Object.entries(proxyVars).map(([k,v])=>k+'='+v).join(' ') : '';
    const launch='/usr/bin/env -i HOME="$HOME" USER="$USER" PATH="$PATH" TMPDIR="$TMPDIR" TERM="$TERM" LANG=en_US.UTF-8 '+proxyArgs+' '+extras.quote(bin)+command.slice(command.split(' ')[0].length);
    fs.mkdirSync(LOGIN_DIR, { recursive: true });
    const f = path.join(LOGIN_DIR, `${name}-login.command`);
    const pathLine='export PATH='+extras.quote(env.PATH);
    const lines = ['#!/bin/zsh -f',pathLine, 'clear', 'echo "=================================================="', ...tips.map((t) => `echo " ${t.replace(/"/g, '\\"')}"`), 'echo "=================================================="', launch, 'echo', 'echo "完成后可以关闭这个窗口。"'];
    fs.writeFileSync(f, lines.join('\n') + '\n', { mode: 0o700 });
    fs.chmodSync(f,0o700);
    execFile('/usr/bin/open', [f],{env});
  }

  const ZCODE_APP = () => require('./app-paths').zcodeApp(home);
  const extras=require('./setup-extra').createExtraInstallers({toolsDir:TOOLS,paths,buildDir,home,run,getEnv,findBin,fetchImpl});
  const ownBin=(name)=>fs.existsSync(path.join(TOOLS,name))?path.join(TOOLS,name):path.join(buildDir,name);
  const nativeBin=(name)=>fs.existsSync(path.join(TOOLS,'native',name))?path.join(TOOLS,'native',name):path.join(buildDir,name);
  const {createModelDownload}=require('./voice/model-download');
  let modelDownload;
  const model=()=>getModelDownload?.()||modelDownload||(modelDownload=createModelDownload({directory:paths.modelDirectory,fetchImpl,timeoutMs:10*60*1000}));

  // 组件定义
  const components = {
    node: {
      name: 'Node.js',
      desc: '运行扩展和安装各种 CLI 需要它',
      essential: true,
      async check(env) {
        const bin = findBin(env, 'node');
        const v=bin&&await version(bin,['--version'],env);return {installed:!!v&&Number(/^v?(\d+)/.exec(v)?.[1])>=24&&!!findBin(env,'npm'),version:v||null,...(bin?{path:bin}:{})};
      },
      async install(onLog,parent) {
        const env=await getEnv(false,parent);
        const fetchNode=env.HTTP_PROXY===proxyVars.HTTP_PROXY ? (url,{signal})=>new Promise((resolve,reject)=>{
          if(!/^https:\/\/nodejs\.org\/dist\//.test(url))return reject(Error('下载地址无效'));
          execFile('/usr/bin/curl',['-q','--proxy',proxyVars.HTTP_PROXY,'-fsS','--max-time','170',url],
            {env,signal,encoding:'buffer',maxBuffer:300*1024*1024},(err,bytes)=>err?reject(err):resolve(new Response(bytes)));
        }):fetchImpl;
        await installNodeImpl({toolsDir:TOOLS,onLog,fetchImpl:fetchNode});
      },
    },
    claude: {
      name: 'Claude CLI',
      desc: 'Claude Code 本体；使用国产 API 无需 Claude 账号',
      essential: true,
      async check(env) {
        const bin = guardedClaudePath || findBin(env, 'claude');
        if (!bin) return { installed: false };
        if (guardedClaudePath) {
          env = { ...env };
          for (const k of Object.keys(env)) {
            if (k.startsWith('ANTHROPIC_') || k === 'CLAUDE_CODE_OAUTH_TOKEN' || k.startsWith('CLAUDE_CODE_USE_')) delete env[k];
          }
          try { fs.accessSync(bin, fs.constants.X_OK); }
          catch { return { installed: false, installBlocked: true, error: '这台电脑缺少 Claude 保护入口，请先完成保护环境安装。' }; }
        }
        const v = await version(bin, ['--version'], env);
        if (guardedClaudePath && !v) return { installed: false, installBlocked: true, error: 'Claude 保护入口未能启动，请检查保护环境后重新检测。' };
        const st = await new Promise((r) => execFile(bin, ['auth', 'status'], { env, timeout: 20000 }, (err, out) => r({ ok: !err, out: String(out || '') })));
        let loggedIn;
        try {
          const status = JSON.parse(st.out);
          if (status.loggedIn === false) loggedIn = false;
          if (st.ok && status.loggedIn === true) {
            if (!guardedClaudePath) loggedIn = true;
            else if (typeof status.authMethod === 'string' && status.authMethod) loggedIn = status.authMethod === 'claude.ai';
          }
        } catch {
          if (/not logged in/i.test(st.out)) loggedIn = false;
          else if (!guardedClaudePath && st.ok && /logged in/i.test(st.out)) loggedIn = true;
        }
        const notice = loggedIn === undefined ? '暂时查不到 Claude 登录状态，请重新检测。' : '';
        return { installed:!!v, version:v, path:bin, loggedIn, loginBlocked: false, notice };
      },
      async install(onLog) {
        if (guardedClaudePath) throw Error('请先完成 Claude 保护环境安装。');
        await shellScript('curl --connect-timeout 15 --max-time 120 -fsSL https://claude.ai/install.sh | bash', onLog, claudeInstallProxyEnv(home));
      },
      login() {
        throw Error(claudeLoginUnavailable);
      },
    },
    mcp: {
      name: '扩展插件',
      desc: '电脑控制、Mac 自动化、浏览器控制',
      essential: true,
      async check() {
        const ok = fs.existsSync(require('./app-paths').chromeExecutable(home)) && ['computer-use-mcp/dist/main.js', '@steipete/macos-automator-mcp/dist/server.js', '@playwright/mcp/cli.js'].every((e) => fs.existsSync(path.join(MCP_DIR, 'node_modules', e)));
        return { installed: ok, path: MCP_DIR };
      },
      async install(onLog) {
        await npmInstall(MCP_PACKAGES, { global: false, cwd: MCP_DIR, onLog });
      },
    },
    codex: {
      name: 'Codex',optional:true,
      desc: 'OpenAI 编程助手（gpt-5.6-luna），也负责画图',
      async check(env) {
        const bin = findBin(env, 'codex');
        if (!bin) return { installed: false };
        const st = await new Promise((r) => execFile(bin, ['login', 'status'], { env, timeout: 20000 }, (err, out, errOut) => r({ ok: !err, out: String(out || '') + String(errOut || '') })));
        const v=await version(bin,['--version'],env);return { installed:!!v, version:v, path: bin, loggedIn: st.ok && /logged in/i.test(st.out) && !/not logged/i.test(st.out) };
      },
      async install(onLog) {
        await npmInstall(['@openai/codex'], { onLog,key:'codex' });
      },
      login() {
        return openLoginTerminal('codex', 'codex login', ['登录 Codex：会打开浏览器，用你的 ChatGPT 账号登录即可。']);
      },
    },
    codebuddy: {
      name: 'CodeBuddy',optional:true,
      desc: '腾讯编程助手（deepseek-v4.1-flash 等）',
      async check(env) {
        const bin = findBin(env, 'codebuddy');
        const v=bin&&await version(bin,['--version'],env);return {installed:!!v,version:v||null,...(bin?{path:bin}:{})};
      },
      async install(onLog) {
        await npmInstall(['@tencent-ai/codebuddy-code'], { onLog,key:'codebuddy' });
      },
      login() {
        return openLoginTerminal('codebuddy', 'codebuddy', ['登录 CodeBuddy：进入后输入 /login 回车，选择中国版并在浏览器里登录。', '登录成功后输入 /exit 退出。']);
      },
    },
    zcode: {
      name: 'ZCode',optional:true,
      desc: '智谱 GLM 编程套餐（需要先安装 ZCode 桌面版）',
      async check() {
        if (!fs.existsSync(path.join(ZCODE_APP(), 'Contents/Resources/glm/zcode.cjs'))) return { installed: false };
        let loggedIn = false;
        try {
          const d = JSON.parse(fs.readFileSync(path.join(home, '.zcode/v2/provider_config.json'), 'utf8'));
          loggedIn = !!(d.config && d.config.defaultModelSelection);
        } catch {}
        return { installed: true, loggedIn };
      },
      async install(onLog) { await extras.appDmg('zcode','ZCode.app',onLog); },
      async login(ensureShim) {
        const shim = ensureShim();
        if (!shim) throw Error('请先安装 ZCode');
        const env = { ...await getEnv(false,'zcode'), ELECTRON_RUN_AS_NODE: '1' };
        return new Promise((resolve,reject)=>{
          const child=spawn(path.join(ZCODE_APP(), 'Contents/MacOS/ZCode'), [shim, 'login', 'bigmodel'], {env,detached:true,stdio:'ignore'});
          child.once('error',()=>reject(Error('无法启动 ZCode，请检查安装和执行权限')));
          child.once('spawn',()=>{child.unref();resolve();});
        });
      },
    },
    cursor: {
      name: 'Cursor Agent',
      desc: 'Cursor 的命令行助手（可选）',
      optional: true,
      async check(env) {
        const bin = findBin(env, 'cursor-agent');
        if (!bin) return { installed: false };
        // status 可能误报已登录，用列模型（需要登录才能成功）来判断
        const st = await new Promise((r) => execFile(bin, ['models'], { env, timeout: 30000 }, (err, out, errOut) => r({ ok: !err, out: String(out || '') + String(errOut || '') })));
        const v=await version(bin,['--version'],env);return { installed:!!v,version:v, path: bin, loggedIn: st.ok && !/Authentication required/i.test(st.out) };
      },
      async install(onLog) {
        await shellScript('curl --connect-timeout 15 --max-time 120 https://cursor.com/install -fsS | bash', onLog,{},'cursor');
      },
      login() {
        return openLoginTerminal('cursor', 'cursor-agent login', ['登录 Cursor：按提示在浏览器里登录。']);
      },
    },
    agy: {
      name:'Antigravity CLI',desc:'Google Antigravity 命令行助手（agy）',optional:true,
      async check(env) {
        const bin=findBin(env,'agy');
        const v=bin&&await version(bin,['--version'],env);
        return {installed:!!v,version:v||null,...(bin?{path:bin}:{})};
      },
      async install(onLog) {
        await shellScript('curl --connect-timeout 15 --max-time 120 -fsSL https://antigravity.google/cli/install.sh | bash',onLog,{},'agy');
      },
      login() {return openLoginTerminal('agy','agy',['请按提示在浏览器中完成授权。']);},
    },
    gemini: {
      name: 'Gemini CLI',
      desc: 'Google 的命令行助手（可选）',
      optional: true,
      async check(env) {
        const bin = findBin(env, 'gemini');
        const v=bin&&await version(bin,['--version'],env);return {installed:!!v,version:v||null,...(bin?{path:bin}:{})};
      },
      async install(onLog) {
        await npmInstall(['@google/gemini-cli'], { onLog,key:'gemini' });
      },
      login() {
        return openLoginTerminal('gemini', 'gemini', ['登录 Gemini：按提示选择用 Google 账号登录。', '登录成功后按 Ctrl+C 两次退出。']);
      },
    },
    dsh: {
      // 20.4：DeepSeek 官方 dsh（@deepseek-ai/dsh）。安装到缓存盘的 tools/npm，
      // 不装进系统目录；桃桃已装好的（~/.npm-global）不会被重装或改动。
      name: 'DeepSeek Harness（dsh）',
      desc: 'DeepSeek 官方编程助手（可选，密钥走终端或协作中心的 DeepSeek 服务）',
      optional: true,
      async check(env) {
        const bin = findBin(env, 'dsh');
        const v=bin&&await version(bin,['--version'],env);return {installed:!!v,version:v||null,...(bin?{path:bin}:{})};
      },
      async install(onLog) {
        await npmInstall(['@deepseek-ai/dsh'], { onLog });
      },
    },
  };

  Object.assign(components,{
    developer:{name:'Apple 命令行工具',desc:'缺少本机语音引擎时用于编译',optional:true,check:async env=>({installed:!!await version('/usr/bin/xcode-select',['-p'],env)}),install:async log=>{await extras.command('/usr/bin/xcode-select',['--install'],log);throw Error('DEVELOPER_INSTALLER_OPENED');}},
    chrome:{name:'Google Chrome',desc:'浏览器控制扩展的运行环境',optional:true,
      check:async()=>({installed:fs.existsSync(require('./app-paths').chromeExecutable(home))}),install:log=>extras.appDmg('chrome','Google Chrome.app',log)},
    python:{name:'Python 3',desc:'微软朗读客户端的运行环境',optional:true,
      check:async env=>{const bin=findBin(env,'python3'),v=bin&&await version(bin,['--version'],env);return {installed:!!v,version:v||null};},install:extras.python},
    edge:{name:'Edge TTS',desc:'微软在线朗读的社区客户端',optional:true,
      check:async env=>({installed:!!await version(paths.edgePath,['--version'],env)}),install:extras.edge},
    cmake:{name:'CMake',desc:'缺少 Whisper 引擎时用于编译',optional:true,
      check:async env=>({installed:!!await version(findBin(env,'cmake')||extras.cmakeBin,['--version'],env)}),install:extras.cmake},
    whisper:{name:'Whisper 引擎',desc:'在本机把录音转成文字',optional:true,
      check:async env=>({installed:!!await version(ownBin('whisper-cli'),['--version'],env)}),install:extras.whisper},
    whisperModel:{name:'Whisper 模型',desc:'本机准确识别模型（约 574 MB）',optional:true,
      check:async()=>({installed:(await model().inspect()).phase==='ready'}),install:async onLog=>{const d=model(),timer=setInterval(()=>{const st=d.getState?.();if(st)onLog?.('Whisper '+st.phase+' '+st.bytes+'/'+st.total);},1000);try{return await d.start({confirmed:true});}finally{clearInterval(timer);}}},
    native:{name:'Mac 语音组件',desc:'系统识别、唤醒采集和插话识别',optional:true,
      check:async()=>({installed:['speech-helper','wake-capture','voice-interrupt-mac-asr'].every(n=>fs.existsSync(nativeBin(n)))}),install:extras.native},
    wake:{name:'唤醒运行库和模型',desc:'贾维斯唤醒与停止口令（Apple 芯片、macOS 14 起）',optional:true,
      check:async()=>{try{const {verifyDirectory}=require('./voice/wake-engine');await verifyDirectory(path.join(TOOLS,'wake/runtime'),['node_modules/sherpa-onnx-node/package.json','node_modules/pinyin-pro/package.json']).catch(()=>verifyDirectory(path.join(buildDir,'wake-runtime'),['node_modules/sherpa-onnx-node/package.json','node_modules/pinyin-pro/package.json']));await verifyDirectory(paths.wakeModelDirectory,['encoder.onnx','decoder.onnx','joiner.onnx','tokens.txt']);return {installed:true};}catch{return {installed:false};}},
      install:async()=>{const {installWake}=require('./voice/install-wake');await installWake({destination:path.join(TOOLS,'wake'),modelDirectory:paths.wakeModelDirectory,fetch:fetchImpl});}},
  });
  function manual(key){if(key==='claude' && guardedClaudePath)return null;const info=INSTALL_SOURCES[key],pkg=NPM_COMPONENTS[key];return {...info,
    ...(pkg?{command:'npm install -g --prefix '+extras.quote(NPM_PREFIX)+' '+pkg}:{}),
    ...(key==='mcp'?{command:'npm install --prefix '+extras.quote(MCP_DIR)+' '+MCP_PACKAGES.join(' ')}:{}),
    ...(key==='edge'?{command:'python3 -m venv '+extras.quote(path.dirname(path.dirname(paths.edgePath)))+' && '+extras.quote(path.join(path.dirname(paths.edgePath),'python3'))+' -m pip install edge-tts==7.3.1'}:{}),
    ...(key==='whisperModel'?{directory:paths.modelDirectory}:{}),...(key==='wake'?{directory:paths.wakeModelDirectory}:{}),
  };}
  const dependencies={claude:['node'],mcp:['node','chrome'],codex:['node'],codebuddy:['node'],gemini:['node'],dsh:['node'],edge:['python'],whisper:['developer','cmake'],native:['developer']};
  async function installKeys(keys,{onLog=()=>{},refreshEnv=()=>{}}={}){
    if(!Array.isArray(keys)||keys.some(k=>!Object.hasOwn(components,k)))throw Error('未知安装组件');
    const results={},visited=new Set();
    async function install(key,parent){
      if(visited.has(key))return;visited.add(key);const c=components[key];
      try{
        const initial = await c.check(await getEnv(key==='claude',key));
        if(initial.installed){results[key]={ok:true,skipped:true};return;}
        if(initial.installBlocked){results[key]={ok:false,error:initial.error};return;}
        for(const dep of dependencies[key]||[]){await install(dep,key);if(!results[dep]?.ok){results[key]={...results[dep],manual:manual(key),dependency:dep};return;}}
        if((await c.check(await getEnv(key==='claude',key))).installed){results[key]={ok:true,skipped:true};return;}
        onLog(key,'开始安装…');await c.install(line=>onLog(key,redact(line)),parent);await refreshEnv();
        if(!(await c.check(await getEnv(key==='claude',key))).installed)throw Error('安装命令已结束，但重新检测未找到可用组件，请按手动下载说明检查');
        results[key]={ok:true};onLog(key,'✓ 完成');
      }catch(e){results[key]={...installFailure(e),manual:manual(key)};if(e.message==='DEVELOPER_INSTALLER_OPENED')results[key].error='Apple 命令行工具安装向导已打开，请完成系统提示后重新检测。';if(e.message==='PYTHON_INSTALLER_OPENED')results[key].error='Python 安装包已打开，请完成系统安装向导后重新检测。';onLog(key,results[key].error);}
    }
    for(const key of keys)await install(key);return results;
  }

  async function checkAll() {
    const out = {};
    await Promise.all(
      Object.entries(components).map(async ([k, c]) => {
        try {
          out[k] = { ...(await c.check(await getEnv(k==='claude',k))), name: c.name, desc: c.desc, essential: !!c.essential, optional: !!c.optional, canLogin: !!c.login, manual:manual(k) };
        } catch (e) {
          out[k] = { installed: false, error: installFailure(e).error, name: c.name, desc: c.desc, essential:!!c.essential,optional:!!c.optional,manual:manual(k) };
        }
      })
    );
    return out;
  }

  // B4：npm 包名严格校验（不允许 - 开头、网址、路径），并用 '--' 隔开，绝不当作 npm 选项。
  const NPM_PKG = /^(@[a-z0-9~][a-z0-9-._~]*\/)?[a-z0-9~][a-z0-9-._~]*(@[-a-zA-Z0-9._~]+)?$/;
  return { components, checkAll, installKeys,
    installNpmPackage(pkg, onLog) {
      const name = String(pkg || '').trim();
      if (!NPM_PKG.test(name)) throw new Error('npm 包名不合法（不支持网址、git 地址、本地路径或以 - 开头）：' + name);
      return npmInstall(['--', name], { onLog });
    },
    get extraPath(){return extraPath();}, MCP_DIR, TOOLS };
}

module.exports = { createSetup };
