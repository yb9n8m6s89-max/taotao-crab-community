'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const protectedRanges=new (require('node:net').BlockList)();
protectedRanges.addSubnet('160.79.104.0',23);
protectedRanges.addSubnet('153.61.224.0',22);
protectedRanges.addSubnet('2607:6bc0::',32,'ipv6');
const CLAUDE_DOMAINS = Object.freeze(['claude.ai', 'claude.com', 'anthropic.com']);
const GATE_PROXY_URL = 'http://127.0.0.1:17890';

function isClaudeUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  let u;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  const host = u.hostname.replace(/\.$/, '').toLowerCase();
  if (!host) return false;
  const ip=host.replace(/^\[|\]$/g,'');
  if(require('node:net').isIP(ip))return protectedRanges.check(ip,ip.includes(':')?'ipv6':'ipv4');
  return CLAUDE_DOMAINS.some((domain) => host === domain || host.endsWith('.' + domain));
}

function resolveChromeClaudeBin(home = os.homedir()) {
  if (!home || typeof home !== 'string') return null;
  const bin = path.join(home, '.local/bin/chrome-claude');
  try {
    fs.accessSync(bin, fs.constants.X_OK);
    return bin;
  } catch {
    return null;
  }
}

function hasNetguard(home = os.homedir()) {
  if (!home || typeof home !== 'string') return false;
  return Boolean(resolveChromeClaudeBin(home) && fs.existsSync(path.join(home, '.config/claude-netguard')));
}

function readNetguardTz(home = os.homedir()) {
  if (!home || typeof home !== 'string') return '';
  const envFile = path.join(home, '.config/claude-netguard/netguard.env');
  try {
    const raw = fs.readFileSync(envFile, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*NODE_TZ\s*=\s*["']?([^"'\r\n]+)["']?\s*$/);
      if (m && /^[A-Za-z0-9_/+.-]+$/.test(m[1])) {new Intl.DateTimeFormat('en',{timeZone:m[1]});return m[1];}
    }
  } catch {}
  return '';
}

async function openSafeExternal(rawUrl, { shell, home = os.homedir(), spawnImpl = spawn } = {}) {
  let target;
  try{target=new URL(rawUrl);}catch{throw Error('无效的网页地址');}
  if(!['http:','https:'].includes(target.protocol)||target.username||target.password)throw Error('仅支持 HTTP 或 HTTPS 网页地址');
  if (isClaudeUrl(rawUrl)) {
    const bin = hasNetguard(home) && resolveChromeClaudeBin(home);
    if (!bin) throw new Error('隔离浏览器未就绪，网页未打开');
    const child = spawnImpl(bin, [String(rawUrl)], { detached: true, stdio: 'ignore' });
    await once(child, 'spawn');
    child.unref();
    return true;
  }
  if (shell && typeof shell.openExternal === 'function') {
    await shell.openExternal(rawUrl);
    return true;
  }
  throw new Error('No external browser launcher available');
}

function claudeLoginEnvLines(home = os.homedir()) {
  if (!hasNetguard(home)) return [];
  const lines = [
    'export PATH="$HOME/.config/claude-netguard/shim-bin:$PATH"',
    'export BROWSER="$HOME/.local/bin/chrome-claude"',
    `export HTTP_PROXY="${GATE_PROXY_URL}"`,
    `export HTTPS_PROXY="${GATE_PROXY_URL}"`,
    `export http_proxy="${GATE_PROXY_URL}"`,
    `export https_proxy="${GATE_PROXY_URL}"`,
    `export ALL_PROXY="${GATE_PROXY_URL}"`,
    'export NO_PROXY="127.0.0.1,localhost"',
    'export no_proxy="127.0.0.1,localhost"',
    'export NODE_USE_ENV_PROXY="1"',
    'export DISABLE_AUTOUPDATER="1"',
    'export DISABLE_UPDATES="1"',
    'export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8',
  ];
  const tz = readNetguardTz(home);
  if (tz) lines.push(`export TZ="${tz}"`);
  return lines;
}

function claudeInstallProxyEnv(home = os.homedir()) {
  if (!hasNetguard(home)) throw Error('未安装保护环境，已停止安装');
  const statePath = path.join(home, '.config/claude-netguard/logs/state.json');
  const data = require('./netguard-status').readNetguardStatus(statePath);
  if (data?.status === 'OPEN') {
      return {
        HTTP_PROXY: GATE_PROXY_URL,
        HTTPS_PROXY: GATE_PROXY_URL,
        ALL_PROXY: GATE_PROXY_URL,
        http_proxy: GATE_PROXY_URL,
        https_proxy: GATE_PROXY_URL,
      };
  }
  throw Error('保护未开启或状态过期，已停止安装');
}

module.exports = {
  CLAUDE_DOMAINS,
  GATE_PROXY_URL,
  isClaudeUrl,
  resolveChromeClaudeBin,
  hasNetguard,
  readNetguardTz,
  openSafeExternal,
  claudeLoginEnvLines,
  claudeInstallProxyEnv,
};
