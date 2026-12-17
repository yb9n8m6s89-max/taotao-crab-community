// 服务器巡检：每 5 分钟由 systemd 定时器运行一次（root），只读检查，不碰任何程序。
// 有问题就推送到桃桃手机；同一问题 6 小时内只提醒一次；问题恢复后再发一条「已恢复」。
// 检查项和阈值在下面 CHECKS 里改。
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { X509Certificate } = require('crypto');
const { createPush } = require('./push');
const { atomicWriteJson, readJsonWithBackup } = require('./atomic-file');

const DATA_DIR = process.env.TT_DATA_DIR || '/opt/taotao-crab/data';
const STATE_FILE = process.env.TT_MONITOR_STATE || '/var/lib/taotao-monitor/state.json';
const RELAY = process.env.TT_RELAY || 'http://127.0.0.1:18766/tt';
const REPEAT_MS = 6 * 3600 * 1000;

// 要盯的程序（systemd 服务名 → 显示名）
const SERVICES = {
  'fxb-license': '风向标',
  lexileap: '背单词 LexiLeap',
  'starflame-h': '星焰游戏 /h/',
  xray: 'xray',
  nginx: 'nginx',
  'taotao-crab': '远程控制中转',
};
// 证书（路径 → [显示名, 少于几天就提醒]）
function certs() {
  const list = { '/opt/fxb-license/tls/fullchain.pem': ['风向标证书', 2] };
  try {
    for (const d of fs.readdirSync('/etc/letsencrypt/live')) {
      const f = path.join('/etc/letsencrypt/live', d, 'fullchain.pem');
      if (fs.existsSync(f)) list[f] = [d + ' 证书', 10];
    }
  } catch {}
  return list;
}

function check() {
  const problems = {}; // key -> 描述
  for (const [unit, name] of Object.entries(SERVICES)) {
    let st = '';
    try { st = execFileSync('systemctl', ['is-active', unit], { encoding: 'utf8' }).trim(); } catch (e) { st = String(e.stdout || '').trim() || 'unknown'; }
    if (st !== 'active') problems['svc:' + unit] = `${name} 没在运行（${st}）`;
  }
  for (const [file, [name, days]] of Object.entries(certs())) {
    try {
      const left = (new Date(new X509Certificate(fs.readFileSync(file)).validTo).getTime() - Date.now()) / 86400000;
      if (left < days) problems['cert:' + file] = left < 0 ? `${name}已过期 ${Math.ceil(-left)} 天` : `${name}还剩 ${left.toFixed(1)} 天到期，自动续期可能失败了`;
    } catch (e) {
      problems['cert:' + file] = `${name}读不出来：${e.message}`;
    }
  }
  try {
    const st = fs.statfsSync('/');
    const used = 1 - st.bavail / st.blocks;
    if (used > 0.9) problems.disk = `硬盘快满了（已用 ${Math.round(used * 100)}%）`;
  } catch {}
  try {
    const mem = Object.fromEntries(fs.readFileSync('/proc/meminfo', 'utf8').split('\n').filter(Boolean).map((l) => { const [k, v] = l.split(':'); return [k, parseInt(v, 10)]; }));
    const avail = (mem.MemAvailable || 0) / 1024;
    const swapUsed = ((mem.SwapTotal || 0) - (mem.SwapFree || 0)) / 1024;
    if (avail < 60) problems.mem = `内存快不够了（剩 ${Math.round(avail)}MB，swap 已用 ${Math.round(swapUsed)}MB）`;
  } catch {}
  return problems;
}

async function notify(msg) {
  let token = '';
  try { token = fs.readFileSync(path.join(DATA_DIR, 'alert-token'), 'utf8').trim(); } catch {}
  try {
    const r = await fetch(RELAY + '/api/alert', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(msg), signal: AbortSignal.timeout(20000) });
    if (r.ok && (await r.json()).sent > 0) return 'relay';
  } catch {}
  // 中转服务挂了也要能提醒：直接推送（只读，不改订阅文件）
  const result = await createPush({ dataDir: DATA_DIR, readOnly: true, log: (...a) => console.log(...a) }).send(msg);
  if (result.sent > 0) return 'direct';
  throw new Error('没有设备成功收到推送');
}

async function main() {
  const now = Date.now();
  const state = readJsonWithBackup(STATE_FILE, {fallback: {}, validate: validState, onError: message => console.warn('巡检：' + message)});
  const problems = check();
  const fresh = [];
  const recovered = [];
  for (const [key, text] of Object.entries(problems)) {
    if (!state[key]) state[key] = { since: now, notified: 0, text };
    state[key].text = text;
    if (!state[key].notified || now - state[key].notified > REPEAT_MS) fresh.push(key);
  }
  for (const key of Object.keys(state)) if (!problems[key]) recovered.push(key);
  let failed = false;
  async function deliver(title, body) {
    try {
      const via = await notify({ title, body, tag: 'server' });
      console.log(title + '（' + via + '）：' + body.replace(/\n/g, '；'));
      return true;
    } catch (e) { failed = true; console.warn('推送未成功，下次巡检重试：' + e.message); return false; }
  }
  if (fresh.length && await deliver('服务器有问题', fresh.map(key => state[key].text).join('\n'))) {
    for (const key of fresh) state[key].notified = now;
  }
  if (recovered.length && await deliver('服务器已恢复', recovered.map(key => '✓ ' + state[key].text).join('\n'))) {
    for (const key of recovered) delete state[key];
  }
  if (!fresh.length && !recovered.length) console.log(Object.keys(problems).length ? '问题仍在，已提醒过' : '一切正常');
  atomicWriteJson(STATE_FILE, state, {validate: validState});
  if (failed) throw new Error('巡检提醒未全部送达，已保留待重试状态');
}

function validState(state) {
  return state !== null && typeof state === 'object' && !Array.isArray(state) && Object.values(state).every(entry =>
    entry !== null && typeof entry === 'object' && !Array.isArray(entry) &&
    Number.isFinite(entry.since) && Number.isFinite(entry.notified) && typeof entry.text === 'string');
}

if (process.argv[2] === '--dry-run') console.log(JSON.stringify(check(), null, 2));
else main().catch((e) => { console.error('巡检出错：', e.message); process.exit(1); });
