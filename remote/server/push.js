// 手机推送（标准 Web Push：RFC 8291 加密 + RFC 8292 VAPID 签名），只用 Node 自带的 crypto，不引入依赖。
// 订阅保存在 data/push-subs.json，VAPID 密钥在 data/vapid.json（都是 600 权限）。
// 用法：const push = createPush({ dataDir, log }); push.send({ title, body, tag, url })
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(String(s || ''), 'base64url');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson600(file, obj) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function pushEndpoint(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('推送地址不正确'); }
  const knownHost = ['web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com'].includes(url.hostname)
    || url.hostname.endsWith('.notify.windows.com');
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || !knownHost) {
    throw new Error('只允许 Apple、Google FCM、Mozilla 或 Microsoft 的 HTTPS 推送地址');
  }
  return url;
}

// 加密推送内容（aes128gcm），返回请求体
function encrypt(payload, p256dh, auth) {
  const uaPublic = fromB64u(p256dh);
  const authSecret = fromB64u(auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error('订阅的密钥不正确');
  const ecdh = crypto.createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const salt = crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, body]);
}

function createPush({ dataDir, log = () => {}, readOnly = false }) {
  const VAPID_FILE = path.join(dataDir, 'vapid.json');
  const SUBS_FILE = path.join(dataDir, 'push-subs.json');

  function vapid() {
    let v = readJson(VAPID_FILE, null);
    if (v && v.publicKey && v.privateJwk) return v;
    if (readOnly) return null;
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = privateKey.export({ format: 'jwk' });
    const pub = publicKey.export({ format: 'jwk' });
    v = { publicKey: b64u(Buffer.concat([Buffer.from([4]), fromB64u(pub.x), fromB64u(pub.y)])), privateJwk: jwk };
    writeJson600(VAPID_FILE, v);
    log('已生成推送密钥（VAPID）');
    return v;
  }

  const subs = () => readJson(SUBS_FILE, []);
  function saveSubs(list) { if (!readOnly) writeJson600(SUBS_FILE, list); }

  function subscribe(sub, label) {
    if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) throw new Error('订阅信息不完整');
    pushEndpoint(sub.endpoint);
    const list = subs().filter((s) => s.endpoint !== sub.endpoint);
    list.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, label: String(label || '').slice(0, 80), at: Date.now(), revision: crypto.randomUUID() });
    saveSubs(list.slice(-20)); // 最多保留 20 台设备
  }
  function unsubscribe(endpoint) {
    saveSubs(subs().filter((s) => s.endpoint !== endpoint));
  }

  function jwtFor(endpoint, v) {
    const aud = new URL(endpoint).origin;
    const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: process.env.TT_VAPID_SUBJECT || (process.env.TT_ALLOWED_ORIGINS||'https://example.invalid').split(',')[0]+'/tt/' }));
    const key = crypto.createPrivateKey({ key: v.privateJwk, format: 'jwk' });
    const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key, dsaEncoding: 'ieee-p1363' });
    return head + '.' + body + '.' + b64u(sig);
  }

  function post(sub, payload, v) {
    return new Promise((resolve) => {
      let body, u;
      // 旧订阅也必须校验，避免升级前保存的地址继续触发任意网络请求。
      try { u = pushEndpoint(sub.endpoint); } catch (e) { return resolve({ status: 0, error: e.message }); }
      try { body = encrypt(payload, sub.keys.p256dh, sub.keys.auth); } catch (e) { return resolve({ status: 0, error: e.message }); }
      const req = https.request(u, {
        method: 'POST',
        timeout: 15000,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          'Content-Length': body.length,
          TTL: '86400',
          Urgency: 'high',
          Authorization: `vapid t=${jwtFor(sub.endpoint, v)}, k=${v.publicKey}`,
        },
      }, (res) => {
        let text = '';
        res.on('data', (c) => { if (text.length < 500) text += c; });
        res.on('end', () => resolve({ status: res.statusCode, error: res.statusCode >= 300 ? text.slice(0, 200) : '' }));
      });
      req.on('timeout', () => req.destroy(new Error('超时')));
      req.on('error', (e) => resolve({ status: 0, error: e.message }));
      req.end(body);
    });
  }

  // 发给所有订阅的设备；设备已取消订阅（404 / 410）就删掉
  async function send(msg) {
    const v = vapid();
    const list = subs();
    if (!v || !list.length) return { sent: 0, removed: 0, total: list.length };
    const payload = JSON.stringify({ title: String(msg.title || '小螃蟹').slice(0, 80), body: String(msg.body || '').slice(0, 300), tag: String(msg.tag || '').slice(0, 60), url: msg.url || './' });
    const results = await Promise.all(list.map((s) => post(s, payload, v)));
    const gone = list.filter((s, i) => results[i].status === 404 || results[i].status === 410);
    let removed = 0;
    if (gone.length && !readOnly) {
      const latest = subs();
      const kept = latest.filter(current => !gone.some(old => current.endpoint === old.endpoint &&
        (old.revision ? current.revision === old.revision : !current.revision && JSON.stringify(current) === JSON.stringify(old))));
      removed = latest.length - kept.length;
      if (removed) saveSubs(kept);
    }
    const sent = results.filter((r) => r.status >= 200 && r.status < 300).length;
    results.forEach((r, i) => {
      if (r.status >= 200 && r.status < 300) return;
      let host = '无效推送地址';
      try { host = new URL(list[i].endpoint).host; } catch {}
      log('推送失败', r.status, r.error, host);
    });
    return { sent, removed, total: list.length };
  }

  return { publicKey: () => (vapid() || {}).publicKey || '', subscribe, unsubscribe, send, count: () => subs().length };
}

module.exports = { createPush, encrypt };
