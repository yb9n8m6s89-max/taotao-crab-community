#!/usr/bin/env node
'use strict';

/**
 * 桃桃的螃蟹 · 远程中转服务（relay）
 *
 * 手机浏览器（/tt/ 网页）⇄ 本服务 ⇄ 电脑上的「桃桃的螃蟹」。
 * 协议规范见 ../PROTOCOL.md，本文件是其唯一的服务端实现。
 *
 * 启动：node server.js（或 npm start）
 * 子命令：
 *   node server.js set-password --stdin    设置网页登录密码（同时使所有手机会话失效）
 *   node server.js show-agent-token        查看电脑端连接 token
 *   node server.js rotate-agent-token      更换电脑端 token
 *
 * 环境变量：TT_PORT(18766) TT_HOST(127.0.0.1) TT_DATA_DIR(./data) TT_WEB_DIR(../web) TT_BASE(/tt)
 * TT_ALLOWED_ORIGINS：手机网页来源，逗号分隔；未配置时拒绝浏览器 Origin。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocket, WebSocketServer } = require('ws');
// Receive accounting below is verified against this locked receiver implementation.
// A dependency update must rerun fragmented-frame/close accounting tests before deployment.
if (require('ws/package.json').version !== '8.23.2') throw new Error('Unsupported ws receiver version; expected 8.23.2');
const { createPush } = require('./push');
const transport = require('../web/transport');

/* ========================= 配置 ========================= */

function intOr(v, def) {
  const n = parseInt(v, 10);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : def;
}

// URL 前缀：保证以 / 开头、去掉末尾斜杠（'/tt/' → '/tt'）
function normalizeBase(b) {
  if (typeof b !== 'string' || !b) return '/tt';
  if (!b.startsWith('/')) b = '/' + b;
  while (b.length > 1 && b.endsWith('/')) b = b.slice(0, -1);
  return b;
}

const relayVersion = require('./package.json').version;
const PORT = intOr(process.env.TT_PORT, 18766);
const HOST = process.env.TT_HOST || '127.0.0.1';
const DATA_DIR = path.resolve(process.env.TT_DATA_DIR || './data');
const WEB_DIR = path.resolve(process.env.TT_WEB_DIR || '../web');
const BASE = normalizeBase(process.env.TT_BASE || '/tt');
const ROUTE_BASE = BASE === '/' ? '' : BASE; // 拼 Cookie Path 等时用，避免根前缀出现 '//'
const ALLOWED_ORIGINS = new Set((process.env.TT_ALLOWED_ORIGINS ?? (fs.existsSync(path.join(__dirname,'relay-origin.json'))?JSON.parse(fs.readFileSync(path.join(__dirname,'relay-origin.json'),'utf8')):''))
  .split(',').map((origin) => origin.trim()).filter(Boolean));

/*
 * HTTP 写接口的来源校验（和 /ws/phone 的 allowlist 同一份列表）。
 * 浏览器发起的跨站写请求一定会带 Origin（表单、fetch 都一样），所以来源不在列表里就拒绝；
 * 本机的巡检脚本（monitor.js）和不带浏览器头的工具不会带 Origin / Sec-Fetch-Site，照常放行。
 * 浏览器就算不走 CORS 也一定带 Sec-Fetch-Site，因此「没有 Origin 但自称跨站」同样拒绝。
 * 注意：/api/alert 走 Bearer 令牌，不属于这里——浏览器无法伪造该头给跨站请求。
 */
function writeOriginAllowed(req) {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin) return ALLOWED_ORIGINS.has(origin);
  const site = req.headers['sec-fetch-site'];
  if (typeof site !== 'string' || !site) return true;
  return site === 'same-origin' || site === 'none';
}

const SESSION_COOKIE = 'tt_session';
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000; // 会话有效期 30 天
const MAX_SESSIONS = 200;                     // sessions.json 条数上限：超出淘汰创建时间最早的会话
const LOGIN_WINDOW_MS = 60 * 1000;            // 登录失败统计窗口：1 分钟
const LOGIN_FAIL_LIMIT = 5;                   // 每 IP 每分钟最多 5 次登录失败
const BODY_LIMIT = 64 * 1024;                 // HTTP 请求体上限（登录接口用不了这么大）
const WS_MAX_PAYLOAD = 20 * 1024 * 1024;      // 单条 WebSocket 消息上限 20MB
const SLOW_CLIENT_BYTES = WS_MAX_PAYLOAD;
const RECEIVE_BUDGET = 24 * 1024 * 1024;
const SEND_BUDGET = 22 * 1024 * 1024;
// 只有会改状态的请求方法才做来源校验；GET/HEAD 保持原语义（例如 push 公钥）。
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const AUDIO_PENDING_BYTES = 256 * 1024;
const STATE_CACHE_BYTES = 2 * 1024 * 1024;
const VOICE_MESSAGE_BYTES = 256 * 1024;
const BIG_MESSAGE_BYTES = 256 * 1024;        // 超过这个大小的电脑端消息只看开头来路由    // 发送缓冲超过 8MB 判为慢客户端，断开
const PING_EVERY_MS = 25 * 1000;              // 心跳间隔 25 秒
const PONG_TIMEOUT_MS = 60 * 1000;            // 60 秒无响应断开
const SCRYPT = { N: 16384, r: 8, p: 1, keyLen: 64 };

const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
// agentToken 明文单独放这个文件（权限 600），只服务于 show-agent-token 命令；
// 连接验证走的是 config.json 里的 SHA-256 哈希 + 恒定时间比较。
const AGENT_TOKEN_FILE = path.join(DATA_DIR, 'agent-token');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
// 服务器巡检脚本（monitor.js）发提醒用的令牌，root 才能读
const ALERT_TOKEN_FILE = path.join(DATA_DIR, 'alert-token');
let push = null; // 手机推送，启动时创建

/* ========================= 日志 ========================= */

// 一行一条，带 ISO 时间，写 stdout 由 systemd/journald 收集；绝不打印密码和 token
function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

/* ========================= 通用小工具 ========================= */

function sha256Hex(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

// 32 字节随机数的 base64url（43 字符），放 Cookie 和请求头都安全
function newToken() {
  return crypto.randomBytes(32).toString('base64url');
}

// 恒定时间比较两个 hex 串（先转等长 Buffer，长度不等直接失败）
function safeEqHex(aHex, bHex) {
  try {
    const a = Buffer.from(String(aHex), 'hex');
    const b = Buffer.from(String(bHex), 'hex');
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function statMtimeMs(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

function readJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') log('读取文件失败 ' + path.basename(file) + ':', e.message);
    return fallback;
  }
}

// 原子写入：先写 .tmp 再改名；新建文件权限一律 600
function writeFile600(file, content) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  try {
    fs.chmodSync(DATA_DIR, 0o700);
  } catch {}
}

/* ========================= config.json ========================= */
// 结构：{ password: {algo,N,r,p,salt,hash}, agentTokenHash: "<sha256 hex>" }
// 密码和 agentToken 在这里都只有哈希，没有明文。

function loadConfig() {
  return readJsonFile(CONFIG_FILE, null);
}

function saveConfig(cfg) {
  writeFile600(CONFIG_FILE, JSON.stringify(cfg, null, 2) + '\n');
}

function passwordValid(value){
  return typeof value==='string'&&value.trim().length>=8&&value.length<=128&&!/[\r\n\0]/.test(value);
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keyLen,
    { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return {
    algo: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p,
    salt: salt.toString('hex'), hash: hash.toString('hex'),
  };
}

async function verifyPassword(password, rec) {
  try {
    if (!rec || rec.algo !== 'scrypt' || !rec.salt || !rec.hash) return false;
    const expect = Buffer.from(rec.hash, 'hex');
    if (expect.length === 0) return false;
    const got = await new Promise((resolve, reject) => {
      crypto.scrypt(String(password), Buffer.from(rec.salt, 'hex'), expect.length,
        { N: rec.N, r: rec.r, p: rec.p }, (err, key) => err ? reject(err) : resolve(key));
    });
    return crypto.timingSafeEqual(got, expect);
  } catch {
    return false;
  }
}

function readAgentTokenFile() {
  try {
    return fs.readFileSync(AGENT_TOKEN_FILE, 'utf8').trim();
  } catch {
    return '';
  }
}

function writeAgentTokenFile(token) {
  writeFile600(AGENT_TOKEN_FILE, token + '\n');
}

// 首次启动自动生成 agentToken；已有配置缺什么补什么（幂等）
function ensureConfig() {
  ensureDataDir();
  const cfg = loadConfig() || {};
  if (!cfg.agentTokenHash) {
    const t = newToken();
    writeAgentTokenFile(t);
    cfg.agentTokenHash = sha256Hex(t);
    saveConfig(cfg);
    log('已自动生成电脑端 agentToken（用 show-agent-token 查看）');
  }
  return cfg;
}

// 每次电脑端连接时重新读盘验证，rotate-agent-token 不用重启服务就能生效
function verifyAgentToken(presented) {
  const cfg = loadConfig();
  return !!(cfg && cfg.agentTokenHash && safeEqHex(sha256Hex(presented), cfg.agentTokenHash));
}

/* ========================= 会话（sessions.json） ========================= */
// 内存里只存 token 的 SHA-256；落盘到 data/sessions.json，重启不掉登录。
// 每次校验会话时顺带看一眼文件 mtime，被别的进程改过（比如 set-password 清空）就重新加载。

const sessions = new Map(); // sha256(token) -> 创建时间 ms
let sessionsMtime = -1;

function loadSessionsFromDisk() {
  const obj = readJsonFile(SESSIONS_FILE, {}) || {};
  const now = Date.now();
  const live = [];
  for (const [k, v] of Object.entries(obj)) {
    const created = typeof v === 'number' ? v : Number(v && v.c) || 0;
    if (created && now - created < SESSION_TTL_MS) live.push([k, created]);
  }
  // 旧版本可能已经把文件写到无限大：载入时只保留最新的 MAX_SESSIONS 条。
  // 这里只裁剪内存、不落盘——落盘发生在 createSession，它先重新读盘，
  // 保证并发执行的 set-password 清空不会被这份旧数据覆盖回去。
  if (live.length > MAX_SESSIONS) {
    live.sort((a, b) => b[1] - a[1]);
    live.length = MAX_SESSIONS;
  }
  sessions.clear();
  for (const [k, created] of live) sessions.set(k, created);
  sessionsMtime = statMtimeMs(SESSIONS_FILE);
}

function saveSessions() {
  const obj = {};
  for (const [k, created] of sessions) obj[k] = created;
  writeFile600(SESSIONS_FILE, JSON.stringify(obj));
  sessionsMtime = statMtimeMs(SESSIONS_FILE);
}

function reloadSessionsIfChanged() {
  const m = statMtimeMs(SESSIONS_FILE);
  if (m !== sessionsMtime) {
    loadSessionsFromDisk();
    log('sessions.json 已重新加载，当前会话数=' + sessions.size);
  }
}

function createSession() {
  loadSessionsFromDisk(); // 改密码后可能尚未收到任何会话查询，不能把旧缓存写回。
  const token = newToken();
  sessions.set(sha256Hex(token), Date.now());
  // 条数上限：持正确密码反复登录不能让文件无限长大。超出就淘汰创建时间最早的一条，
  // 并立刻断开它名下的手机连接（不等下一次心跳）。
  while (sessions.size > MAX_SESSIONS) {
    let oldestHash = null;
    let oldestAt = Infinity;
    for (const [hash, created] of sessions) {
      if (created < oldestAt) { oldestAt = created; oldestHash = hash; }
    }
    if (!oldestHash) break;
    sessions.delete(oldestHash);
    closeSessionPhones(oldestHash);
  }
  saveSessions();
  return token;
}

function sessionValid(token) {
  if (!token) return false;
  return sessionHashValid(sha256Hex(token));
}

function sessionHashValid(hash) {
  reloadSessionsIfChanged();
  const created = sessions.get(hash);
  return !!created && Date.now() - created < SESSION_TTL_MS;
}

function destroySession(token) {
  loadSessionsFromDisk();
  const hash = sha256Hex(token);
  if (sessions.delete(hash)) saveSessions();
  closeSessionPhones(hash);
}

// 会话失效（注销 / 改密码 / 被上限淘汰）后，立刻断开用该凭证连上的手机
function closeSessionPhones(hash) {
  for (const ws of phones.values()) {
    if (ws._sessionHash === hash) ws.close(1008, 'session revoked');
  }
}

/* ========================= 登录限流 ========================= */
// 同一 IP 最多 5 次待处理或一分钟内失败的请求；成功只退还本次预留额度。

const loginAttempts = new Map(); // ip -> { at, pending }[]

function recentAttempts(ip) {
  const now = Date.now();
  const arr = (loginAttempts.get(ip) || []).filter((entry) => entry.pending || now - entry.at < LOGIN_WINDOW_MS);
  if (arr.length) loginAttempts.set(ip, arr);
  else loginAttempts.delete(ip);
  return arr;
}

function reserveLoginAttempt(ip) {
  const arr = recentAttempts(ip);
  if (arr.length >= LOGIN_FAIL_LIMIT) return null;
  const entry = { at: Date.now(), pending: true };
  arr.push(entry);
  loginAttempts.set(ip, arr);
  return entry;
}

function finishLoginAttempt(ip, entry, success) {
  entry.pending = false;
  entry.at = Date.now();
  if (success) {
    const remaining = recentAttempts(ip).filter((item) => item !== entry);
    if (remaining.length) loginAttempts.set(ip, remaining);
    else loginAttempts.delete(ip);
  }
}

/* ========================= 在线状态与转发 ========================= */

let agent = null;         // 当前电脑端 { ws, name }
let agentName = '';       // 电脑端最近一次 hello 报的名字（断线重连也保留）
let cachedState = null;   // 电脑端最近一条 state 消息的原文，手机连上时补发
const phones = new Map(); // phoneId -> ws
const phoneAdmissions = new Map(); // transport socket -> session hash, including upgrades and closing sockets
const MAX_PHONES_PER_SESSION = 5;
const MAX_PHONES = 30;
const allSockets = new Set(); // 所有 ws（手机 + 电脑端），心跳和退出时用
let rxBytes = 0, txBytes = 0, rxPeak = 0, txPeak = 0, txMessages = 0, txMessagePeak = 0, rxRejected = 0, txRejected = 0;

function transportStats() {
  return { rxBytes, txBytes, rxPeak, txPeak, txMessages, txMessagePeak, rxRejected, txRejected,
    rxLimit: RECEIVE_BUDGET, txLimit: SEND_BUDGET,
    cachedBytes: cachedState?.length || 0, sockets: allSockets.size };
}

function guardReceive(ws) {
  const receiver = ws._receiver;
  if (!receiver || typeof receiver.write !== 'function' || receiver._allowSynchronousEvents !== true ||
      Object.keys(receiver._extensions).length || !Number.isInteger(receiver._bufferedBytes) ||
      !Number.isInteger(receiver._messageLength)) throw new Error('Unsupported ws receiver layout');
  const write = receiver.write;
  let held = 0, stopped = false;
  function retain(n) { rxBytes += n - held; held = n; rxPeak = Math.max(rxPeak, rxBytes); }
  ws.once('close', () => { stopped = true; retain(0); });
  // Hook before receiver.write stores even an unfinished WebSocket frame. Compression and
  // deferred events are disabled, so processing and its message callback complete synchronously.
  receiver.write = function(chunk, ...args) {
    if (stopped) return false;
    if (rxBytes + chunk.length > RECEIVE_BUDGET) { rxRejected++; ws.terminate(); return false; }
    retain(held + chunk.length);
    try {
      const result = write.call(this, chunk, ...args);
      if (this._writableState.length !== 0) { ws.terminate(); return false; }
      retain(this._bufferedBytes + this._messageLength);
      return result;
    } catch { ws.terminate(); return false; }
  };
}

function agentOnline() {
  return !!(agent && agent.ws.readyState === WebSocket.OPEN);
}

// 电脑端上/下线通知（name 知道就带上）
function agentEvent(online) {
  const evt = { t: 'agent', online };
  if (agentName) evt.name = agentName;
  return evt;
}

// 发送并顺手处理慢客户端：发送缓冲超过 8MB 说明对端收不动了，直接断开
function sendWs(ws, data, binary = false, pendingLimit = SLOW_CLIENT_BYTES) {
  let release;
  try {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    const parts = binary && Array.isArray(data) ? data : null;
    const payload = parts || (typeof data === 'string' || ArrayBuffer.isView(data) ? data : JSON.stringify(data));
    const size = parts ? parts.reduce((sum, part) => sum + part.byteLength, 0)
      : typeof payload === 'string' ? Buffer.byteLength(payload) : payload.byteLength;
    const pending = Math.max(ws._txBytes || 0, ws.bufferedAmount);
    const queueTooLarge = size > 64 * 1024 && size <= 8 * 1024 * 1024 && pending + size > 8 * 1024 * 1024;
    if (txBytes + size > SEND_BUDGET || txMessages >= 8192 || (ws._txReservations?.size || 0) >= 2048 ||
        pending + size > Math.min(SLOW_CLIENT_BYTES, pendingLimit) || queueTooLarge) {
      txRejected++;
      // An overloaded upstream is not queued: the caller can return a retryable rejection.
      if (ws._phoneId) {
        ws.close(1013, 'relay busy');
        setTimeout(() => { if (ws.readyState !== WebSocket.CLOSED) ws.terminate(); }, 250).unref();
      }
      return false;
    }
    if (!ws._txReservations) {
      ws._txReservations = new Set();
      ws.once('close', () => { for (const release of [...ws._txReservations]) release(); });
    }
    let active = true;
    release = () => {
      if (!active) return; active = false;
      txBytes -= size; txMessages--; ws._txBytes -= size; ws._txReservations.delete(release);
    };
    txBytes += size; txMessages++; txMessagePeak = Math.max(txMessagePeak, txMessages);
    txPeak = Math.max(txPeak, txBytes); ws._txBytes = (ws._txBytes || 0) + size;
    ws._txReservations.add(release);
    if (parts) {
      // Two wire fragments form one TTB1 message; avoid copying the complete raw upload
      // just to add the small trusted routing header. No other send can interleave here.
      parts.forEach((part, index) => ws.send(part, { binary: true, compress: false, fin: index === parts.length - 1 }, error => {
        if (error || index === parts.length - 1) release(); if (error) ws.terminate();
      }));
    } else ws.send(payload, { binary, compress: false }, error => { release(); if (error) ws.terminate(); });
    return true;
  } catch (e) {
    if (release) release();
    log('WebSocket 发送失败');
    return false;
  }
}

function broadcastToPhones(data) {
  for (const ws of phones.values()) sendWs(ws, data);
}

// 解析出合法的转发消息；不是「带非空字符串 t 的 JSON 对象」就返回 null
function parseRelayMessage(data) {
  try {
    const msg = JSON.parse(Buffer.isBuffer(data) ? data.toString('utf8') : String(data));
    if (msg && typeof msg === 'object' && !Array.isArray(msg) &&
        typeof msg.t === 'string' && msg.t) return msg;
  } catch {}
  return null;
}

// Validate JSON syntax and structure without allocating its strings/objects. Large legacy
// base64 fields stay in their original Buffer; only bounded routing values are decoded.
function inspectJson(raw, maxNodes = 4096) {
  let i = 0, nodes = 0;
  const entries = [], info = {}, keys = new Set(), length = raw.length;
  function fail(excess = false) { const error = new Error('Invalid or excessive JSON'); error.code = excess ? 'json_limit' : 'json_invalid'; throw error; }
  function white() { while (i < length && (raw[i] === 32 || raw[i] === 9 || raw[i] === 10 || raw[i] === 13)) i++; }
  function string() {
    if (raw[i++] !== 34) fail();
    while (i < length) {
      const c = raw[i++]; if (c === 34) return;
      if (c < 32) fail();
      if (c === 92) {
        const escape = raw[i++];
        if (escape === 117) {
          for (let n = 0; n < 4; n++) { const h = raw[i++]; if (!(h >= 48 && h <= 57 || h >= 65 && h <= 70 || h >= 97 && h <= 102)) fail(); }
        } else if (![34,92,47,98,102,110,114,116].includes(escape)) fail();
      }
    } fail();
  }
  function value(depth) {
    if (++nodes > maxNodes || depth > 32) fail(true);
    white(); const c = raw[i];
    if (c === 34) { string(); return; }
    if (c === 123 || c === 91) {
      i++; white(); const end = c === 123 ? 125 : 93;
      if (raw[i] === end) { i++; return; }
      for (;;) {
        if (c === 123) { string(); white(); if (raw[i++] !== 58) fail(); }
        value(depth + 1); white(); if (raw[i] === end) { i++; return; }
        if (raw[i++] !== 44) fail(); white();
      }
    }
    for (const word of ['true','false','null']) if (c === word.charCodeAt(0)) {
      for (let n = 0; n < word.length; n++) if (raw[i++] !== word.charCodeAt(n)) fail(); return;
    }
    if (raw[i] === 45) i++;
    if (raw[i] === 48) i++;
    else { if (!(raw[i] >= 49 && raw[i] <= 57)) fail(); while (raw[i] >= 48 && raw[i] <= 57) i++; }
    if (raw[i] === 46) { i++; if (!(raw[i] >= 48 && raw[i] <= 57)) fail(); while (raw[i] >= 48 && raw[i] <= 57) i++; }
    if (raw[i] === 101 || raw[i] === 69) { i++; if (raw[i] === 43 || raw[i] === 45) i++; if (!(raw[i] >= 48 && raw[i] <= 57)) fail(); while (raw[i] >= 48 && raw[i] <= 57) i++; }
  }
  white(); if (raw[i++] !== 123) fail(); white();
  if (raw[i] !== 125) for (;;) {
    const start = i; string();
    if (i - start > 256) fail(true);
    const key = JSON.parse(raw.subarray(start, i).toString('utf8'));
    if (keys.has(key)) fail(); keys.add(key);
    white(); if (raw[i++] !== 58) fail(); white(); const valueStart = i;
    value(1); const end = i;
    entries.push({ key, start, end });
    if (['t','to','reqId','id','seq','opId','agentEpoch','opWindow','voiceId'].includes(key) && end - valueStart <= 512) {
      const v = JSON.parse(raw.subarray(valueStart, end).toString('utf8'));
      if (typeof v === 'string' || typeof v === 'number') info[key] = v;
    }
    white(); if (raw[i] === 125) break; if (raw[i++] !== 44) fail(); white();
  }
  i++; white(); if (i !== length || typeof info.t !== 'string' || !info.t || info.t.length > 64) fail();
  return { entries, info };
}

function withPhoneSource(raw, entries, ws) {
  const parts = [Buffer.from('{')];
  for (const entry of entries) if (entry.key !== 'from' && entry.key !== 'source') {
    if (parts.length > 1) parts.push(Buffer.from(','));
    parts.push(raw.subarray(entry.start, entry.end));
  }
  const identity = { from: ws._phoneId };
  if (ws._clientId) identity.source = phoneSource(ws);
  parts.push(Buffer.from(',' + JSON.stringify(identity).slice(1)));
  return Buffer.concat(parts);
}

function rejectBusy(ws, msg) {
  const voice = msg.t === 'voice' || msg.t === 'voice_audio';
  const reply = { t: voice ? 'voice_ack' : msg.t.startsWith('upload') ? 'upload_ack' : 'ack', ok: false,
    ...(voice ? { code: 'VOICE_REMOTE_BUSY' } : { status: 'busy', code: 'busy' }), error: '中转忙碌，请稍后重试' };
  for (const key of voice ? ['reqId','agentEpoch','voiceId'] : ['reqId','id','seq','opId','agentEpoch','opWindow','voiceId']) if (msg[key] !== undefined) reply[key] = msg[key];
  if (voice) reply.to = ws._phoneId;
  sendWs(ws, reply);
}

function wsDesc(ws) {
  return ws._phoneId ? '手机 ' + ws._phoneId : '电脑端';
}

/* ========================= 静态文件 ========================= */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

// 只允许访问 TT_WEB_DIR 里的文件（防目录穿越）；html 不缓存，其他短缓存 5 分钟
function serveStatic(req, res, subPath) {
  let rel;
  try {
    rel = decodeURIComponent(subPath);
  } catch {
    return sendText(res, 400, 'Bad Request');
  }
  if (rel.includes('\0')) return sendText(res, 400, 'Bad Request');

  const full = path.normalize(path.join(WEB_DIR, rel));
  if (full !== WEB_DIR && !full.startsWith(WEB_DIR + path.sep)) {
    log('已拒绝目录穿越请求 ip=' + clientIp(req) + ' path=' + subPath);
    return sendText(res, 403, 'Forbidden');
  }

  fs.stat(full, (err, st) => {
    if (!err && st.isDirectory()) {
      const indexFile = path.join(full, 'index.html');
      return fs.stat(indexFile, (e2, st2) => {
        if (e2 || !st2.isFile()) return sendText(res, 404, 'Not Found');
        streamStatic(req, res, indexFile, st2);
      });
    }
    if (err || !st.isFile()) return sendText(res, 404, 'Not Found');
    streamStatic(req, res, full, st);
  });
}

function streamStatic(req, res, filePath, st) {
  const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const etag = '"' + st.size.toString(16) + '-' + st.mtimeMs.toFixed(0) + '"';
  const headers = {
    'Content-Type': type,
    'ETag': etag,
    'Cache-Control': type.startsWith('text/html') ? 'no-cache' : 'public, max-age=300',
  };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(filePath);
  stream.on('error', (e) => {
    log('读取静态文件失败 ' + filePath + ':', e.message);
    try {
      res.destroy();
    } catch {}
  });
  stream.pipe(res);
}

/* ========================= HTTP 工具 ========================= */

// 客户端 IP：优先 nginx 传来的 X-Real-IP，其次 X-Forwarded-For 第一个，最后 socket 地址
function clientIp(req) {
  const xr = req.headers['x-real-ip'];
  if (typeof xr === 'string' && xr.trim()) return xr.trim();
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || '?';
}

function parseCookie(header, name) {
  if (typeof header !== 'string') return '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

function cookieStr(value, maxAgeSec) {
  // HttpOnly 防 XSS 读取；SameSite=Lax；Path 圈定在前缀内
  return SESSION_COOKIE + '=' + value + '; Path=' + (BASE === '/' ? '/' : BASE + '/') +
    '; HttpOnly; SameSite=Lax; Secure; Max-Age=' + maxAgeSec;
}

function readBody(req, cb) {
  const chunks = [];
  let size = 0;
  let done = false;
  req.on('data', (c) => {
    if (done) return;
    size += c.length;
    if (size > BODY_LIMIT) {
      done = true;
      cb(new Error('请求体过大'), null);
      req.destroy();
      return;
    }
    chunks.push(c);
  });
  req.on('end', () => {
    if (!done) {
      done = true;
      cb(null, Buffer.concat(chunks));
    }
  });
  req.on('error', () => {
    if (!done) {
      done = true;
      cb(new Error('读取请求体失败'), null);
    }
  });
}

function sendJson(res, status, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  const headers = Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  }, extraHeaders || {});
  res.writeHead(status, headers);
  res.end(body);
}

function sendText(res, status, text) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

/* ========================= HTTP 路由 ========================= */

// 把 pathname 变成去掉 BASE 前缀的路由；不在前缀之下返回 null
function routeOf(pathname) {
  if (BASE === '/') return pathname;
  if (pathname === BASE) return '/';
  if (pathname.startsWith(BASE + '/')) return pathname.slice(BASE.length);
  return null;
}

function handleRequest(req, res) {
  const t0 = Date.now();
  res.on('error', () => {}); // 客户端提前断开不算服务错误
  req.on('error', () => {});

  let pathname = '/';
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {}

  res.on('finish', () => {
    log(req.method, pathname, res.statusCode, 'ip=' + clientIp(req), (Date.now() - t0) + 'ms');
  });

  // /tt → 301 /tt/（nginx 也会做这个，直连时兜底，保证页面里的相对路径正确）
  if (BASE !== '/' && pathname === BASE) {
    res.writeHead(301, { Location: BASE + '/' });
    return res.end();
  }

  const sub = routeOf(pathname);
  if (sub === null) return sendJson(res, 404, { ok: false, error: 'Not Found' });

  if (sub === '/healthz') {
    return sendJson(res, 200, { ok: true, version:relayVersion, agentOnline: agentOnline(), phones: phones.size });
  }
  // 写接口先校验来源，再谈认证：坏来源连密码校验和限流额度都不消耗。
  // 只约束会改状态的请求方法；GET（比如 push 公钥）语义保持原样。
  if (WRITE_METHODS.has(req.method) &&
      (sub === '/api/login' || sub === '/api/logout' || sub.startsWith('/api/push/'))) {
    if (!writeOriginAllowed(req)) {
      // 固定短提示：Origin 原文、路径、IP 都是客户端可控值，不写进日志。
      log('已拒绝来源不符的写请求');
      return sendJson(res, 403, { ok: false, error: '来源不被允许' });
    }
  }
  if(sub==='/api/change-password'){
    if(req.method!=='POST')return sendJson(res,405,{ok:false});
    if(!req.headers.origin||!writeOriginAllowed(req))return sendJson(res,403,{ok:false});
    if(!loggedIn(req))return sendJson(res,401,{ok:false});
    return handleLogin(req,res,true);
  }
  if (sub === '/api/login') return handleLogin(req, res);
  if (sub === '/api/logout') return handleLogout(req, res);
  if (sub === '/api/me') return handleMe(req, res);
  if (sub.startsWith('/api/push/')) return handlePush(req, res, sub.slice('/api/push/'.length));
  if (sub === '/api/alert') return handleAlert(req, res);
  if (sub.startsWith('/ws/')) {
    // WebSocket 端点收到普通 HTTP 请求
    return sendJson(res, 426, { ok: false, error: '请用 WebSocket 连接本地址' }, { Upgrade: 'websocket' });
  }
  if (sub.startsWith('/api/')) return sendJson(res, 404, { ok: false, error: 'Not Found' });

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  }
  serveStatic(req, res, sub === '/' ? '/index.html' : sub);
}

function handleLogin(req, res, changing=false) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  const ip = clientIp(req);
  const attempt = reserveLoginAttempt(ip); // 读请求体前预留，防止并发请求一起穿过检查。
  if (!attempt) {
    log('登录被限流 ip=' + ip);
    return sendJson(res, 429, { ok: false, error: '尝试太频繁，请一分钟后再试' });
  }
  readBody(req, async (err, body) => {
    let success = false;
    try {
      if (err) return sendJson(res, 413, { ok: false, error: '请求体过大' });
      let password = null, next;
      try {
        const data=JSON.parse(body.toString('utf8')||'{}');
        password=changing?data.oldPassword:data.password;next=data.newPassword;
      } catch {}
      if (typeof password !== 'string' || !password) {
        return sendJson(res, 400, { ok: false, error: '请输入密码' });
      }
      const cfg = loadConfig(); // 每次读盘，set-password 立即生效，不用重启
      if (!cfg || !cfg.password) {
        return sendJson(res, 401, { ok: false, error: '尚未设置密码，请先在服务器上运行 set-password' });
      }
      if (!await verifyPassword(password, cfg.password)) {
        log('登录失败 ip=' + ip);
        return sendJson(res, changing?403:401, { ok: false, error: '密码错误' });
      }
      // 异步校验期间可能已经改密码；旧密码的在途请求不能创建新会话。
      if (JSON.stringify(loadConfig()?.password) !== JSON.stringify(cfg.password)) {
        return sendJson(res, 401, { ok: false, error: '密码已变更，请重新登录' });
      }
      if(changing){
        if(!loggedIn(req))return sendJson(res,401,{ok:false});
        if(!passwordValid(next)||next===password)return sendJson(res,400,{ok:false});
        const latest=loadConfig();
        const fresh=hashPassword(next);
        sessions.clear();saveSessions();
        saveConfig({...latest,password:fresh});
        for(const phone of phones.values())phone.close(1008,'session revoked');
        success=true;
        res.setHeader('Set-Cookie',cookieStr('',0));
        return sendJson(res,200,{ok:true,relogin:true});
      }
      const token = createSession();
      success = true;
      log('登录成功 ip=' + ip);
      res.setHeader('Set-Cookie',
        cookieStr(token, Math.floor(SESSION_TTL_MS / 1000)));
      sendJson(res, 200, { ok: true });
    } catch (e) {
      log('登录处理异常:', e.message);
      sendJson(res, 500, { ok: false, error: '服务器内部错误' });
    } finally {
      finishLoginAttempt(ip, attempt, success);
    }
  });
}

function handleLogout(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  try {
    const token = parseCookie(req.headers.cookie, SESSION_COOKIE);
    if (token) destroySession(token);
    res.setHeader('Set-Cookie', cookieStr('', 0));
    sendJson(res, 200, { ok: true });
  } catch (e) {
    log('注销处理异常:', e.message);
    sendJson(res, 500, { ok: false, error: '服务器内部错误' });
  }
}

function handleMe(req, res) {
  if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  const ok = sessionValid(parseCookie(req.headers.cookie, SESSION_COOKIE));
  sendJson(res, ok ? 200 : 401, ok ? { ok: true } : { ok: false, error: '未登录' });
}

/* ========================= 手机推送 ========================= */

function loggedIn(req) {
  return sessionValid(parseCookie(req.headers.cookie, SESSION_COOKIE));
}

function readJsonBody(req, cb) {
  readBody(req, (err, buf) => {
    if (err) return cb(err);
    try { cb(null, JSON.parse(buf.toString('utf8') || '{}') || {}); } catch { cb(new Error('请求格式不对')); }
  });
}

// key：取推送公钥；subscribe / unsubscribe：手机开关提醒；test：发一条测试
function handlePush(req, res, action) {
  if (!loggedIn(req)) return sendJson(res, 401, { ok: false, error: '未登录' });
  if (action === 'key' && req.method === 'GET') return sendJson(res, 200, { ok: true, key: push.publicKey(), count: push.count() });
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  readJsonBody(req, async (err, body) => {
    if (err) return sendJson(res, 400, { ok: false, error: err.message });
    try {
      if (action === 'subscribe') { push.subscribe(body.subscription, body.label); log('手机开启了提醒，设备数=' + push.count()); return sendJson(res, 200, { ok: true }); }
      if (action === 'unsubscribe') { push.unsubscribe(String(body.endpoint || '')); return sendJson(res, 200, { ok: true }); }
      if (action === 'test') { const r = await push.send({ title: '小螃蟹提醒', body: '提醒已经开好了，服务器出问题或任务完成时会通知你。', tag: 'test' }); return sendJson(res, 200, { ok: r.sent > 0, ...r }); }
      sendJson(res, 404, { ok: false, error: 'Not Found' });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e.message });
    }
  });
}

// 服务器巡检脚本发来的提醒（Authorization: Bearer <alert-token>）
function handleAlert(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  const m = /^Bearer\s+(\S+)$/.exec(req.headers.authorization || '');
  let want = '';
  try { want = fs.readFileSync(ALERT_TOKEN_FILE, 'utf8').trim(); } catch {}
  if (!m || !want || !safeEqHex(sha256Hex(m[1]), sha256Hex(want))) return sendJson(res, 401, { ok: false, error: '令牌不对' });
  readJsonBody(req, async (err, body) => {
    if (err) return sendJson(res, 400, { ok: false, error: err.message });
    try {
      const msg = { title: body.title || '服务器提醒', body: body.body || '', tag: body.tag || 'server' };
      broadcastToPhones({ t: 'alert', ...msg });
      if (agentOnline()) sendWs(agent.ws, { t: 'alert', ...msg });
      const r = await push.send(msg);
      log('服务器提醒：' + msg.title + ' 推送 ' + r.sent + '/' + r.total);
      sendJson(res, 200, { ok: r.sent > 0, ...r });
    } catch (e) {
      log('服务器提醒失败:', e.message);
      sendJson(res, 500, { ok: false, error: '提醒发送失败，请稍后重试' });
    }
  });
}

function ensureAlertToken() {
  try { if (fs.readFileSync(ALERT_TOKEN_FILE, 'utf8').trim()) return; } catch {}
  writeFile600(ALERT_TOKEN_FILE, newToken() + '\n');
}

/* ========================= HTTP 服务器 ========================= */

const server = http.createServer((req, res) => {
  try {
    handleRequest(req, res);
  } catch (e) {
    log('HTTP 处理异常:', e.message);
    try {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: '服务器内部错误' });
      else res.end();
    } catch {}
  }
});

// 畸形 HTTP 请求（协议层错误）回 400，不让进程出问题
server.on('clientError', (err, socket) => {
  try {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  } catch {}
});

server.on('error', (e) => {
  log('服务器出错（多半是端口被占用）:', e.message);
  process.exit(1);
});

/* ========================= WebSocket ========================= */

// maxPayload 由 ws 库强制执行：单条消息超过 20MB 自动以 1009 关闭连接。
// maxFragments / maxBufferedChunks 是 ws 8.23.2 的真实选项（lib/receiver.js 里
// _maxFragments / _maxBufferedChunks，由 WebSocketServer 透传），不是无效配置：
// 它们限住分片数（默认 16384）和缓冲块数（默认 262144），删掉等于放宽上限，
// 因此必须保留。改动 ws 版本前先重跑 relay-ws-options.test.cjs 和分片/关闭计数用例。
const wsOptions = { noServer: true, perMessageDeflate: false, allowSynchronousEvents: true,
  maxFragments: 2048, maxBufferedChunks: 2048 };
const wss = new WebSocketServer({ ...wsOptions, maxPayload: WS_MAX_PAYLOAD });
const wssV2 = new WebSocketServer({ ...wsOptions, maxPayload: transport.MAX_FRAME_BYTES,
  handleProtocols: protocols => protocols.has('tt-v2') ? 'tt-v2' : false });

server.on('upgrade', (req, socket, head) => {
  try {
    let pathname = '/';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {}
    const sub = routeOf(pathname);
    if (sub === '/ws/phone') {
      if (!ALLOWED_ORIGINS.has(req.headers.origin)) return rejectSocket(socket, 403);
      const token = parseCookie(req.headers.cookie, SESSION_COOKIE);
      if (!sessionValid(token)) {
        log('手机 WebSocket 认证失败 ip=' + clientIp(req));
        return rejectSocket(socket, 401);
      }
      const hash = sha256Hex(token);
      const owned = [...phoneAdmissions.values()].filter(value => value === hash).length;
      if (phoneAdmissions.size >= MAX_PHONES || owned >= MAX_PHONES_PER_SESSION) return rejectSocket(socket, 429);
      // Reserve before the upgrade. The transport close also covers malformed or aborted handshakes.
      phoneAdmissions.set(socket, hash);
      socket.once('close', () => phoneAdmissions.delete(socket));
      const v2 = String(req.headers['sec-websocket-protocol'] || '').split(',').map(s => s.trim()).includes('tt-v2');
      (v2 ? wssV2 : wss).handleUpgrade(req, socket, head, (ws) => setupPhone(ws, req));
    } else if (sub === '/ws/agent') {
      const m = /^Bearer\s+(.+)$/.exec(String(req.headers.authorization || ''));
      if (!m || !verifyAgentToken(m[1].trim())) {
        log('电脑端 WebSocket 认证失败 ip=' + clientIp(req));
        return rejectSocket(socket, 401);
      }
      wss.handleUpgrade(req, socket, head, (ws) => setupAgent(ws, req));
    } else {
      rejectSocket(socket, 404);
    }
  } catch (e) {
    phoneAdmissions.delete(socket);
    log('WebSocket 升级异常:', e.message);
    rejectSocket(socket, 500);
  }
});

// 不升级就直接回 HTTP 状态码并断开
function rejectSocket(socket, code) {
  const reason = code === 401 ? 'Unauthorized' : code === 403 ? 'Forbidden' : code === 404 ? 'Not Found' : code === 429 ? 'Too Many Requests' : 'Internal Server Error';
  try {
    socket.end('HTTP/1.1 ' + code + ' ' + reason +
      '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  } catch {}
}

// One bounded download per phone and desktop connection; no file bodies are retained.
function clearDownload(phone) {
  const d=phone._download;if(!d)return;
  clearTimeout(d.timer);phone._download=null;
  if(d.agent._downloadPhone===phone)d.agent._downloadPhone=null;
}
function stopDownload(phone,error,notify=true) {
  const d=phone._download;if(!d)return;
  if(error)sendWs(phone,{t:'download_error',reqId:d.reqId,error});
  if(notify&&agent?.ws===d.agent)sendWs(d.agent,{t:'download_cancel',from:phone._phoneId,source:d.source,reqId:d.reqId});
  clearDownload(phone);
}
function touchDownload(phone) {
  const d=phone._download;clearTimeout(d.timer);
  d.timer=setTimeout(()=>stopDownload(phone,'下载超时，请重试'),120000);d.timer.unref();
}
function phoneDownload(phone,raw) {
  const fail=error=>sendWs(phone,{t:'download_error',reqId:raw.reqId,error});
  if(!agentOnline())return fail('电脑不在线，恢复后再试');
  if(phone.protocol!=='tt-v2'||!phone._clientId||!agent.ws._binaryDownload)return fail('需要更新电脑/中转后才能下载');
  if(typeof raw.reqId!=='string'||!/^[\w-]{1,128}$/.test(raw.reqId))return;
  let d=phone._download;
  if(raw.t==='download'){
    if(d||agent.ws._downloadPhone)return fail('已有下载进行中，请先完成或取消');
    if(typeof raw.path!=='string'||!raw.path||raw.path.length>4096||typeof raw.cwd!=='string'||!raw.cwd||raw.cwd.length>4096)return fail('请先选择工作区和文件');
    d={reqId:raw.reqId,source:phoneSource(phone),agent:agent.ws,stage:'preparing',seq:-1,received:0};phone._download=d;agent.ws._downloadPhone=phone;touchDownload(phone);
    if(!sendWs(d.agent,{t:'download',from:phone._phoneId,source:d.source,reqId:d.reqId,path:raw.path,cwd:raw.cwd}))stopDownload(phone,'电脑连接忙碌，请重试');
    return;
  }
  if(!d||d.reqId!==raw.reqId||d.agent!==agent.ws)return;
  if(raw.t==='download_cancel')return stopDownload(phone,null);
  if(raw.t!=='download_ack'||d.stage!=='ack'||raw.seq!==d.seq||raw.received!==d.received)return stopDownload(phone,'下载确认顺序错误，请重试');
  d.stage=d.seq>=0&&d.received===d.size?'complete':'chunk';touchDownload(phone);
  if(!sendWs(d.agent,{t:'download_ack',from:phone._phoneId,source:d.source,reqId:d.reqId,seq:raw.seq,received:raw.received}))stopDownload(phone,'电脑连接忙碌，请重试');
}
function agentDownload(ws,msg,payload) {
  const phone=phones.get(msg.to),d=phone?._download;
  if(!d||d.agent!==ws||d.reqId!==msg.reqId||!ws._binaryDownload)return;
  if(msg.t==='download_error') {sendWs(phone,{t:msg.t,reqId:d.reqId,error:typeof msg.error==='string'?msg.error.slice(0,500):'下载失败'});return clearDownload(phone);}
  if(msg.t==='download_ready'){
    if(d.stage!=='preparing'||!Number.isSafeInteger(msg.size)||msg.size<0||msg.size>500*1024*1024||typeof msg.name!=='string'||!msg.name||msg.name.length>512||typeof msg.mime!=='string'||msg.mime.length>128)return stopDownload(phone,'下载文件信息无效');
    d.size=msg.size;d.stage='ack';touchDownload(phone);
    if(!sendWs(phone,{t:msg.t,reqId:d.reqId,size:msg.size,name:msg.name,mime:msg.mime,chunkSize:524288}))stopDownload(phone,'手机连接忙碌，请重试');return;
  }
  if(msg.t==='download_complete'){
    if(d.stage!=='complete')return stopDownload(phone,'下载尚未确认完整，请重试');
    sendWs(phone,{t:msg.t,reqId:d.reqId});return clearDownload(phone);
  }
  if(msg.t==='download_chunk'){
    if(d.stage!=='chunk'||msg.seq!==d.seq+1||msg.offset!==d.received||payload.byteLength!==Math.min(524288,d.size-d.received)||msg.last!==(d.received+payload.byteLength===d.size))return stopDownload(phone,'下载分块顺序错误，请等待手机确认');
    d.seq=msg.seq;d.received+=payload.byteLength;d.stage='ack';touchDownload(phone);
    if(!sendWs(phone,[transport.encodePrefix(msg),payload],true,transport.MAX_FRAME_BYTES))stopDownload(phone,'手机连接忙碌，请重试');
  }
}

function setupPhone(ws, req) {
  guardReceive(ws);
  ws._sessionHash = sha256Hex(parseCookie(req.headers.cookie, SESSION_COOKIE));
  let id;
  do {
    id = 'p' + crypto.randomBytes(5).toString('hex');
  } while (phones.has(id));
  ws._phoneId = id;
  ws._aliveAt = Date.now();
  allSockets.add(ws);
  phones.set(id, ws);
  log('手机已连接 id=' + id + ' ip=' + clientIp(req) + ' 在线手机=' + phones.size);

  // 连上先告知电脑端在线状态；电脑在线的话再补发缓存的 state
  sendWs(ws, agentEvent(agentOnline()));
  sendWs(ws, { t: 'relay', protocol: 2, capabilities: ['stable-source', 'binary-upload', 'voice-text', 'binary-voice', 'binary-download'] });
  if (agentOnline() && cachedState) sendWs(ws, cachedState);

  ws.on('pong', () => {
    ws._aliveAt = Date.now();
  });

  ws.on('message', (data, binary) => {
    if (!sessionHashValid(ws._sessionHash)) return ws.close(1008, 'session revoked');
    ws._aliveAt = Date.now();
    if (binary) {
      if (ws.protocol !== 'tt-v2' || !ws._clientId) return ws.close(1008, 'client handshake required');
      let frame;
      try { frame = transport.decodeFrame(data); } catch { return ws.close(1008, 'invalid binary frame'); }
      if (!agentOnline()) return sendWs(ws, { t: 'error', error: '电脑不在线' });
      if(frame.header.t==='download_chunk')return ws.close(1008,'invalid download direction');
      const audio = frame.header.t === 'voice_audio';
      if (audio && (frame.header.kind !== 'asr' || !agent.ws._binaryVoice || ws._voiceAgent !== agent.ws)) return ws.close(1008, 'invalid audio transport');
      try {
        frame.header.from = id;
        frame.header.source = phoneSource(ws);
        const prefix = transport.encodePrefix(frame.header);
        if (!sendWs(agent.ws, [prefix, frame.payload], true, audio ? AUDIO_PENDING_BYTES : SLOW_CLIENT_BYTES)) rejectBusy(ws, frame.header);
      }
      catch { ws.close(1008, 'invalid binary header'); }
      return;
    }
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data);
    let parsed;
    try { parsed = inspectJson(raw); } catch (error) {
      if (error.code === 'json_limit') ws.close(1008, 'excessive JSON');
      return; // Keep legacy clients connected after harmless malformed text.
    }
    let msg = parsed.info;
    if (msg.t.startsWith('_') || ['voice_disconnect','voice_ack','voice_state','voice_audio_text','voice_audio','download_disconnect','download_chunk','download_ready','download_error','download_complete'].includes(msg.t)) {
      return ws.close(1008, 'reserved message type');
    }
    if (msg.t === 'client_hello') {
      if (raw.length > 1024) return ws.close(1008, 'invalid client identity');
      msg = parseRelayMessage(raw);
      if (ws.protocol !== 'tt-v2' || msg.protocol !== 2 || typeof msg.clientId !== 'string' ||
          !/^[a-f0-9]{32}$/.test(msg.clientId) || (ws._clientId && ws._clientId !== msg.clientId)) {
        return ws.close(1008, 'invalid client identity');
      }
      ws._clientId = msg.clientId;
      try {
        const key = loadConfig()?.agentTokenHash;
        if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid credential state');
        const authContext = crypto.createHmac('sha256', key)
          .update(JSON.stringify(['tt-auth-context-v1', ws._sessionHash])).digest('hex');
        if (sendWs(ws, { t: 'client_ready', protocol: 2, clientId: ws._clientId, authContext })) {
          ws._voiceAgent = agentOnline() ? agent.ws : null;
        }
        return;
      } catch { return ws.close(1008, 'invalid relay identity'); }
    }
    if (ws.protocol === 'tt-v2' && !ws._clientId) return ws.close(1008, 'client handshake required');
    if (msg.t === 'voice' && (ws.protocol !== 'tt-v2' || !ws._clientId || raw.length > VOICE_MESSAGE_BYTES)) {
      return ws.close(1008, 'invalid voice transport');
    }
    if(['download','download_ack','download_cancel'].includes(msg.t)){if(raw.length>10000)return ws.close(1008,'download request too large');return phoneDownload(ws,parseRelayMessage(raw));}
    if (!agentOnline()) return sendWs(ws, { t: 'error', error: '电脑不在线' });
    try {
      const forwarded = withPhoneSource(raw, parsed.entries, ws);
      if (msg.t === 'voice' && forwarded.length > VOICE_MESSAGE_BYTES) return ws.close(1008, 'voice message too large');
      if (!sendWs(agent.ws, forwarded)) rejectBusy(ws, msg);
      else if (msg.t === 'voice') ws._voiceAgent = agent.ws;
    }
    catch { ws.close(1008, 'invalid relay identity'); }
  });

  ws.on('close', () => {
    const download=ws._download;
    if(download){if(agent?.ws===download.agent)sendWs(download.agent,{t:'download_disconnect',from:id,source:download.source,reqId:download.reqId});clearDownload(ws);}
    phones.delete(id);
    allSockets.delete(ws);
    // A surviving phone must not silently borrow a replacement desktop's credential.
    // A fresh hello or successfully forwarded voice command explicitly binds that generation.
    if (ws.protocol === 'tt-v2' && ws._clientId && agentOnline() && ws._voiceAgent === agent.ws) {
      try { sendWs(agent.ws, { t: 'voice_disconnect', from: id, source: phoneSource(ws) }); } catch {}
    }
    ws._voiceAgent = null;
    log('手机断开 id=' + id + ' 在线手机=' + phones.size);
  });

  ws.on('error', (e) => log('手机连接出错 id=' + id + ':', e.message));
}

function phoneSource(ws) {
  // JSON tuple removes separator ambiguity. Neither credential hash nor this source is sent to phones.
  const key = agent?.ws._agentTokenHash;
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid credential state');
  return crypto.createHmac('sha256', key).update(JSON.stringify([ws._sessionHash, ws._clientId])).digest('hex');
}

function setupAgent(ws, req) {
  guardReceive(ws);
  ws._binaryVoice = false;
  ws._binaryDownload = false;
  ws._agentTokenHash = sha256Hex(/^Bearer\s+(.+)$/.exec(req.headers.authorization)[1].trim());
  ws._aliveAt = Date.now();
  if (agent && agent.ws !== ws) {
    if(agent.ws._downloadPhone)stopDownload(agent.ws._downloadPhone,'电脑连接已改变，请重试');
    log('新电脑端连入，关闭旧连接');
    try {
      agent.ws.close(1000, 'replaced');
    } catch {}
  }
  agent = { ws, name: agentName };
  cachedState = null;
  allSockets.add(ws);
  log('电脑端已连接 ip=' + clientIp(req));
  broadcastToPhones(agentEvent(true));
  sendWs(ws,{t:'relay',version:relayVersion,protocol:2,capabilities:['binary-download']});

  ws.on('pong', () => {
    ws._aliveAt = Date.now();
  });

  ws.on('message', (data, binary) => {
    ws._aliveAt = Date.now();
    if (!agent || agent.ws !== ws) return; // 已被更新的连接替换，忽略残余消息
    if (binary) {
      let frame;
      try { frame = transport.decodeFrame(data); } catch { return ws.close(1008, 'invalid agent binary'); }
      if(frame.header.t==='download_chunk')return agentDownload(ws,frame.header,frame.payload);
      if (!ws._binaryVoice || frame.header.t !== 'voice_audio' || frame.header.kind !== 'tts') return ws.close(1008, 'unexpected agent binary');
      const target = phones.get(frame.header.to);
      if (target?.protocol === 'tt-v2' && target._clientId && target._voiceAgent === ws) {
        sendWs(target, [transport.encodePrefix(frame.header), frame.payload], true, AUDIO_PENDING_BYTES);
      }
      return;
    }
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    // 大消息（历史记录等）不整条解析：电脑端把 t、to 放在最前面，看开头就够了
    let inspected;
    try { inspected = inspectJson(raw, 200000); } catch (error) {
      if (error.code === 'json_limit') ws.close(1008, 'excessive JSON');
      return;
    }
    // Large messages use bounded routing metadata only, regardless of property ordering.
    let msg = raw.length > BIG_MESSAGE_BYTES ? inspected.info : parseRelayMessage(raw);
    if (!msg) {
      log('丢弃电脑端的无效 JSON 消息');
      return;
    }
    if(msg.t.startsWith('download')){if(['download_ready','download_error','download_complete'].includes(msg.t)&&raw.length<=4096)agentDownload(ws,msg);return;}
    if (msg.t === 'voice_audio') return; // Audio bodies must never travel as JSON/base64.
    if (msg.t === 'voice_audio_text') {
      const fields = ['t','to','voiceId','agentEpoch','requestId','text','final'];
      const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
      if (!ws._binaryVoice || raw.length > 64 * 1024 || Object.keys(msg).some(key => !fields.includes(key)) ||
          typeof msg.to !== 'string' || !msg.to || typeof msg.text !== 'string' || Array.from(msg.text).length > 16000 || typeof msg.final !== 'boolean' ||
          typeof msg.voiceId !== 'string' || !uuid.test(msg.voiceId) || typeof msg.requestId !== 'string' || !uuid.test(msg.requestId) ||
          typeof msg.agentEpoch !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(msg.agentEpoch)) return;
      const target = phones.get(msg.to);
      if (target?.protocol === 'tt-v2' && target._clientId && target._voiceAgent === ws) sendWs(target, raw, false, AUDIO_PENDING_BYTES);
      return;
    }
    if (msg.t === 'voice_ack' || msg.t === 'voice_state') {
      if (raw.length > VOICE_MESSAGE_BYTES || typeof msg.to !== 'string' || !msg.to) return;
      const target = phones.get(msg.to);
      if (target?.protocol === 'tt-v2' && target._clientId) sendWs(target, raw);
      return; // Voice content is never broadcast, cached, or queued for offline phones.
    }
    // 旧订阅无法与在线标签页可靠对应；不让一台在线手机阻断其他手机的提醒。
    if (msg.t === 'notify') {
      push.send({ title: msg.title, tag: msg.tag || 'task' }).catch(() => {});
      return;
    }
    if (msg.t === 'hello') {
      ws._binaryVoice = msg.capabilities?.binaryVoice === 1;
      ws._binaryDownload = msg.capabilities?.binaryDownload === 1;
      if(!ws._binaryDownload&&ws._downloadPhone)stopDownload(ws._downloadPhone,'需要更新电脑/中转后才能下载');
      if (typeof msg.name === 'string') agentName = msg.name;
    }
    if (msg.t === 'state') cachedState = raw.length <= STATE_CACHE_BYTES ? raw : null;
    // 有 to 的只发那一台手机，否则广播给所有手机
    if (typeof msg.to === 'string' && msg.to) {
      const target = phones.get(msg.to);
      if (target) sendWs(target, raw);
      else log('目标手机不在线 to=' + msg.to);
    } else {
      broadcastToPhones(raw);
    }
  });

  ws.on('close', () => {
    if(ws._downloadPhone)stopDownload(ws._downloadPhone,'电脑连接已断开，请重试',false);
    allSockets.delete(ws);
    if (agent && agent.ws === ws) {
      agent = null;
      cachedState = null;
      log('电脑端断开');
      broadcastToPhones(agentEvent(false));
    }
  });

  ws.on('error', (e) => log('电脑端连接出错:', e.message));
}

// 统一心跳：每 25 秒 ping 一轮；60 秒内没有任何响应（pong 或消息）就断开
const heartbeat = setInterval(() => {
  const now = Date.now();
  reloadSessionsIfChanged();
  const agentTokenHash = agent ? loadConfig()?.agentTokenHash : null;
  for (const ws of allSockets) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    const revoked = ws._phoneId
      ? !sessionHashValid(ws._sessionHash)
      : !safeEqHex(ws._agentTokenHash, agentTokenHash);
    if (revoked) {
      ws.close(1008, 'credential revoked');
      continue;
    }
    if (now - ws._aliveAt > PONG_TIMEOUT_MS) {
      log('心跳超时，断开 ' + wsDesc(ws));
      try {
        ws.terminate();
      } catch {}
    } else {
      try {
        ws.ping();
      } catch {}
    }
  }
  // 顺手清掉登录限流表里的过期项，防止内存慢慢变大
  for (const ip of [...loginAttempts.keys()]) recentAttempts(ip);
}, PING_EVERY_MS);
heartbeat.unref(); // 不阻止进程退出（命令行子命令模式用不到心跳）

/* ========================= 退出与兜底 ========================= */

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return; // SIGTERM 之后又收到 SIGINT 时不能重复 close
  shuttingDown = true;
  log('收到 ' + signal + '，正在关闭');
  for (const ws of allSockets) {
    try {
      ws.close(1001, 'server shutdown');
    } catch {}
  }
  // 只调用一次 close：重复调用会拿到 ERR_SERVER_NOT_RUNNING，属于无意义的状态错误。
  try {
    server.close(() => process.exit(0));
  } catch {
    process.exit(0);
  }
  setTimeout(() => process.exit(0), 2000).unref(); // 兜底：最多 2 秒后强制退出
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// 兜底：未捕获的异常只记一行日志，绝不让进程崩溃（外层还有 systemd Restart=always）
process.on('uncaughtException', (e) => log('未捕获异常:', (e && e.stack) || e));
process.on('unhandledRejection', (e) => log('未处理的 Promise 拒绝:', (e && e.message) || e));

/* ========================= 命令行子命令 ========================= */

function cliUsage() {
  console.error('用法:');
  console.error('  node server.js                          启动服务');
  console.error('  node server.js set-password --stdin     设置网页登录密码（所有手机会掉线）');
  console.error('  node server.js show-agent-token         查看电脑端连接 token');
  console.error('  node server.js rotate-agent-token       更换电脑端连接 token');
}

function runCli(argv) {
  const cmd = argv[2];
  if (!cmd || cmd === 'start') return false;
  if (cmd === 'help' || cmd === '-h' || cmd === '--help') {
    cliUsage();
    process.exit(0);
  }

  if (cmd === 'set-password') {
    const password=argv.length===4&&argv[3]==='--stdin'?fs.readFileSync(0,'utf8').replace(/\r?\n$/,''):'';
    if (!passwordValid(password)) {
      console.error('请通过标准输入提供 8 至 128 位密码');
      cliUsage();
      process.exit(1);
    }
    ensureDataDir();
    const cfg = loadConfig() || {};
    cfg.password = hashPassword(password);
    if (!cfg.agentTokenHash) {
      const t = newToken();
      writeAgentTokenFile(t);
      cfg.agentTokenHash = sha256Hex(t);
    }
    saveConfig(cfg);
    writeFile600(SESSIONS_FILE, '{}\n'); // 清空所有手机会话；运行中的服务会自动感知
    console.log('密码已更新，所有手机端会话已失效。');
  } else if (cmd === 'show-agent-token') {
    ensureConfig();
    const token = readAgentTokenFile();
    if (!token) {
      console.error('找不到 agent-token 文件，请运行 rotate-agent-token 生成新的。');
      process.exit(1);
    }
    console.log(token);
  } else if (cmd === 'rotate-agent-token') {
    ensureDataDir();
    const cfg = loadConfig() || {};
    const t = newToken();
    writeAgentTokenFile(t);
    cfg.agentTokenHash = sha256Hex(t);
    saveConfig(cfg);
    console.log('已生成新的 agentToken:');
    console.log(t);
    console.log('旧 token 的新连接会被拒绝；旧连接将在下一次心跳（25 秒内）断开。');
  } else {
    console.error('未知命令: ' + cmd);
    cliUsage();
    process.exit(1);
  }
  return true;
}

/* ========================= 启动 ========================= */

// Read-only in-process diagnostics for isolated tests; never exposed over HTTP/WebSocket.
module.exports = { transportStats };

if (require.main === module && !runCli(process.argv)) {
  ensureConfig();         // 首次启动自动生成 agentToken
  ensureAlertToken();
  push = createPush({ dataDir: DATA_DIR, log });
  loadSessionsFromDisk(); // 恢复会话，重启不掉登录
  server.listen(PORT, HOST, () => {
    log('relay 已启动 ' + HOST + ':' + PORT + ' base=' + BASE + ' data=' + DATA_DIR + ' web=' + WEB_DIR);
  });
}
