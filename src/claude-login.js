'use strict';

// 官方 Claude CLI 首次登录协调器。
//
// 约束：
// - 授权只由 config.claudePath（claude-taotao）发起并确认，Electron 不接触账号、
//   密码、验证码或令牌；本模块只把 CLI 交给 BROWSER 的授权网址转给隔离 Chrome。
// - 网络护栏未就绪时直接拒绝，绝不退回系统默认浏览器。
// - 授权窗口关闭、CLI 仍在等待时不判定成功；必须由 CLI 退出且 auth status 确认。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { once } = require('node:events');
const { isClaudeUrl, GATE_PROXY_URL, readNetguardTz } = require('./netguard-browser');
const { chromeExecutable } = require('./app-paths');

const READY_FAIL = {
  launcher: '这台电脑缺少 Claude 保护入口，未打开授权窗口。请先完成保护环境安装。',
  netguard: '网络护栏没有安装，未打开授权窗口。请先完成保护环境安装。',
  gate: '网络护栏没有开启，未打开授权窗口。请检查保护环境后重试。',
  chrome: '没有找到 Google Chrome，未打开授权窗口。请先安装 Google Chrome。',
};

const CANCELLED = { status: 'cancelled', message: '已取消登录，账号状态未更改。' };

function cleanEnv(source) {
  const env = { ...source };
  for (const key of Object.keys(env)) {
    if (key.startsWith('ANTHROPIC_') || key === 'CLAUDE_CODE_OAUTH_TOKEN' || key.startsWith('CLAUDE_CODE_USE_')) delete env[key];
  }
  return env;
}

function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

const { readNetguardStatus } = require('./netguard-status');
function gateOpen(home) {
  return readNetguardStatus(path.join(home, '.config/claude-netguard/logs/state.json'))?.status === 'OPEN';
}

function parseAuthStatus(text) {
  try {
    const value = JSON.parse(text);
    return {
      loggedIn: value.loggedIn === true,
      authMethod: typeof value.authMethod === 'string' ? value.authMethod : '',
    };
  } catch {
    return { loggedIn: false, authMethod: '' };
  }
}

function createClaudeLogin({
  guardedClaudePath,
  dataDir,
  home = os.homedir(),
  chromePath = chromeExecutable(home),
  netguardDir = path.join(home, '.config/claude-netguard'),
  spawnImpl = spawn,
  execFileImpl = execFile,
  openChromeImpl = null,
  timeoutMs = 5 * 60 * 1000,
  pollMs = 120,
} = {}) {
  const profileDir = path.join(home, 'Library/Application Support/Google/Chrome-Claude-Isolated');
  let current = null;

  function ready() {
    if (!guardedClaudePath) return { ok: false, error: READY_FAIL.launcher };
    try { fs.accessSync(guardedClaudePath, fs.constants.X_OK); }
    catch { return { ok: false, error: READY_FAIL.launcher }; }
    if (!fs.existsSync(netguardDir)) return { ok: false, error: READY_FAIL.netguard };
    if (!gateOpen(home)) return { ok: false, error: READY_FAIL.gate };
    if (!chromePath || !fs.existsSync(chromePath)) return { ok: false, error: READY_FAIL.chrome };
    return { ok: true };
  }

  function chromeEnv() {
    const env = {
      HOME: home,
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      LANG: 'en_US.UTF-8', LC_ALL:'en_US.UTF-8',
    };
    if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
    const zone = readNetguardTz(home);
    if (zone) {
      new Intl.DateTimeFormat('en', { timeZone: zone });
      env.TZ = zone;
    }
    return env;
  }

  async function openChrome(url) {
    if (openChromeImpl) return openChromeImpl(url);
    preparePreferences(profileDir);
    const args = [
      `--user-data-dir=${profileDir}`,
      `--proxy-server=${GATE_PROXY_URL}`,
      '--proxy-bypass-list=127.0.0.1;localhost',
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--lang=en-US','--accept-lang=en-US,en',
      '--no-first-run',
      '--new-window',
      url,
    ];
    const child = spawnImpl(chromePath, args, { env: chromeEnv(), detached: true, stdio: 'ignore' });
    try { await once(child, 'spawn'); }
    catch { throw new Error('无法打开隔离授权窗口，已停止登录。'); }
    child.unref();
  }

  function authStatus(env) {
    return new Promise((resolve) => {
      execFileImpl(guardedClaudePath, ['auth', 'status'], { env, timeout: 20000 }, (error, stdout) => {
        resolve(error ? { loggedIn: false, authMethod: '' } : parseAuthStatus(String(stdout || '')));
      });
    });
  }

  async function confirmLoggedIn(env, checkProtection) {
    for (let i = 0; i < 4; i++) {
      if (!checkProtection()) return false;
      const status = await authStatus(env);
      if (status.loggedIn && status.authMethod === 'claude.ai') return true;
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
    return false;
  }

  function killTree(child) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    try { process.kill(-child.pid, 'SIGTERM'); }
    catch { try { child.kill('SIGTERM'); } catch {} }
    setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try { process.kill(-child.pid, 'SIGKILL'); }
      catch { try { child.kill('SIGKILL'); } catch {} }
    }, 1500).unref?.();
  }

  async function run(attempt) {
    const pre = ready();
    if (!pre.ok) throw new Error(pre.error);

    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const parent = fs.lstatSync(dataDir);
    if (!parent.isDirectory() || (process.getuid && parent.uid !== process.getuid())) throw Error('登录临时目录无效');
    const runDir = fs.mkdtempSync(path.join(dataDir, 'login-'));
    const urlFile = path.join(runDir, 'browser-url');
    const shim = path.join(runDir, 'browser.sh');
    fs.writeFileSync(shim, [
      '#!/bin/sh',
      'umask 077',
      `printf '%s\\n' "$1" > ${shellQuote(urlFile)}.tmp`,
      `mv ${shellQuote(urlFile)}.tmp ${shellQuote(urlFile)}`,
      '',
    ].join('\n'), { mode: 0o700 });

    const env = cleanEnv(process.env);
    env.LANG=env.LC_ALL='en_US.UTF-8';
    const tz=readNetguardTz(home);
    if(tz)env.TZ=tz;
    env.BROWSER = shim;
    env.TERM = 'dumb';

    let child;
    try {
      child = spawnImpl(guardedClaudePath, ['auth', 'login', '--claudeai'], {
        env, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch {
      try { fs.rmSync(runDir, { recursive: true, force: true }); } catch {}
      throw new Error('官方 CLI 没有启动，登录未完成。请重试。');
    }
    // 保留 stdin 打开的管道，CLI 需要继续等待回环回调；不向其中写入任何内容。
    child.stdin?.on('error', () => {});
    child.stdout?.on('error', () => {});
    child.stderr?.on('error', () => {});
    child.stdout?.resume?.();
    child.stderr?.resume?.();

    let cancelled = false;
    let settled = false;
    let browserOpened = false;
    let opening = false;
    let timeout = null;
    let poll = null;

    return await new Promise((resolve) => {
      const cleanup = () => {
        if (poll) clearInterval(poll);
        if (timeout) clearTimeout(timeout);
        try { fs.rmSync(runDir, { recursive: true, force: true }); } catch {}
      };
      const finish = (result) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      };

      const checkProtection = () => {
        if (settled) return false;
        if (gateOpen(home)) return true;
        killTree(child);
        finish({ status: 'failed', message: '网络保护已失效，已停止登录。请关闭授权页并检查登录状态。' });
        return false;
      };

      const spawnFailed = (error) => {
        // Never include CLI output; it can contain account metadata.
        finish({ status: 'failed', message: '官方 CLI 没有启动，登录未完成。' + (error?.code === 'ENOENT' ? '' : '请重试。') });
      };
      child.on('error', spawnFailed);

      const openUrl = async (url) => {
        if (settled || opening || browserOpened) return;
        opening = true;
        if (!isClaudeUrl(url) || !/^https:/i.test(url)) {
          killTree(child);
          finish({ status: 'failed', message: '官方授权链接无效，已停止登录。' });
          return;
        }
        try {
          await openChrome(url);
          browserOpened = true;
        } catch {
          killTree(child);
          finish({ status: 'failed', message: '无法打开隔离授权窗口，已停止登录。' });
        }
      };

      poll = setInterval(() => {
        if (!checkProtection() || opening || browserOpened) return;
        let url;
        try {
          url = fs.readFileSync(urlFile, 'utf8').trim();
        } catch { return; }
        if (!url || browserOpened) return;
        void openUrl(url);
      }, pollMs);

      timeout = setTimeout(() => {
        killTree(child);
        finish({ status: 'failed', message: '等待授权超时，登录未完成，请重试。' });
      }, timeoutMs);

      child.once('exit', async (code, signal) => {
        if (!checkProtection()) return;
        // CLI 已经退出，等待授权和回调的计时器不再适用；确认状态不能被超时抢先。
        if (poll) { clearInterval(poll); poll = null; }
        if (timeout) { clearTimeout(timeout); timeout = null; }
        if (code === 0) {
          // 退出前再读一次授权链接：轮询可能还没来得及校验，非法链接必须失败关闭。
          let finalUrl = '';
          try { finalUrl = fs.readFileSync(urlFile, 'utf8').trim(); } catch {}
          if (finalUrl && (!isClaudeUrl(finalUrl) || !/^https:/i.test(finalUrl))) {
            finish({ status: 'failed', message: '官方授权链接无效，已停止登录。' });
            return;
          }
          // CLI 已完成授权时，晚到的取消不能把真实结果改写成“未登录”。
          const confirmed = await confirmLoggedIn(env, checkProtection);
          if (!checkProtection()) return;
          if (confirmed) finish({ status: 'complete', message: 'Claude 已登录。' });
          else if (cancelled) finish(CANCELLED);
          else finish({ status: 'failed', message: 'CLI 没有确认登录状态，请重试。' });
          return;
        }
        if (cancelled) {
          finish(CANCELLED);
          return;
        }
        finish({ status: 'failed', message: signal === 'SIGTERM' || signal === 'SIGKILL'
          ? '登录已停止，账号状态未更改。'
          : '官方授权没有完成，账号状态未更改。' });
      });

      // 取消由 cancel() 触发；这里只登记状态，退出事件统一收尾。
      attempt.cancel = () => {
        cancelled = true;
        killTree(child);
      };
      attempt.forceFinish = () => finish(CANCELLED);
    });
  }

  function login() {
    if (current && current.promise) return current.promise;
    const attempt = { cancel: () => {}, forceFinish: () => {} };
    current = attempt;
    attempt.promise = run(attempt).finally(() => { if (current === attempt) current = null; });
    return attempt.promise;
  }

  function cancel() {
    if (!current) return { status: 'idle' };
    current.cancel();
    const attempt = current;
    setTimeout(() => attempt.forceFinish(), 3000).unref?.();
    return { status: 'cancelling' };
  }

  return { ready, login, cancel, chromePath, profileDir };
}

module.exports = { createClaudeLogin, READY_FAIL };

function preparePreferences(profile){
  const dir=path.join(profile,'Default'),file=path.join(dir,'Preferences');
  for(const part of [profile,dir,file]){
    if(fs.lstatSync(part,{throwIfNoEntry:false})?.isSymbolicLink())throw Error('隔离浏览器配置不能使用链接');
  }
  const prefs=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{};
  if(!prefs||typeof prefs!=='object'||Array.isArray(prefs))throw Error('隔离浏览器配置无效');
  prefs.intl={...prefs.intl,accept_languages:'en-US,en',selected_languages:'en-US,en'};
  require('./atomic-file').atomicWriteJson(file,prefs,{backup:false});
}
module.exports.preparePreferences=preparePreferences;
