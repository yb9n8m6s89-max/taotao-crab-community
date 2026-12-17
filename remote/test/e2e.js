'use strict';

/**
 * 中转服务端到端测试（严格按 remote/PROTOCOL.md 断言）。
 *
 * 运行方式：
 *   cd remote/server && npm install
 *   cd ../test && node --test e2e.js
 *
 * 每个用例都会：创建临时 TT_DATA_DIR、取随机空闲端口作为 TT_PORT、
 * 用 child_process 启动 remote/server/server.js；结束后杀掉进程并删掉临时目录。
 * 用例之间完全隔离，互不影响。
 */

const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { test } = require('node:test');

const SERVER_DIR = path.resolve(__dirname, '..', 'server');
const SERVER_JS = path.join(SERVER_DIR, 'server.js');
const DEFAULT_PASSWORD = require('node:crypto').randomBytes(16).toString('hex');
// 协议规定的单条消息上限
const MAX_PAYLOAD = 20 * 1024 * 1024;

if (!fs.existsSync(SERVER_JS)) {
  console.error(`[e2e] 找不到中转服务：${SERVER_JS}`);
  console.error('[e2e] 测试已写好，等 remote/server/server.js 就绪后再运行。');
  process.exit(1);
}

// ---------------------------------------------------------------- ws 依赖

/**
 * ws 只从 remote/server/node_modules 取（和线上部署保持同一份依赖）。
 * require.resolve 优先，取不到再用普通 require 兜底，最后给出安装提示。
 */
function loadWs() {
  const bases = [SERVER_DIR, path.join(SERVER_DIR, 'node_modules')];
  for (const base of bases) {
    try {
      return require(require.resolve('ws', { paths: [base] }));
    } catch {
      // 换下一个候选位置继续找
    }
  }
  try {
    return require('ws');
  } catch {
    // 落到下面的提示
  }
  console.error('[e2e] 找不到 ws 依赖，请先在 remote/server 下安装：');
  console.error('      cd remote/server && npm install');
  process.exit(1);
}

const WebSocket = loadWs();

// ---------------------------------------------------------------- 小工具

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 取一个当前空闲的本地端口（监听 0 让系统分配，随后立即释放） */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// 兜底：进程退出时确保没有遗留的子进程
const liveChildren = new Set();
process.on('exit', () => {
  for (const child of liveChildren) {
    try {
      child.kill('SIGKILL');
    } catch {
      // 忽略
    }
  }
});

// ---------------------------------------------------------------- 服务生命周期

/** 执行 server.js 的子命令（set-password / show-agent-token 等） */
function runCli(args, ctx) {
  const input=args[0]==='set-password'?args[1]:undefined;
  if(input)args=['set-password','--stdin'];
  const result = spawnSync(process.execPath, [SERVER_JS, ...args], {input,
    cwd: SERVER_DIR,
    env: { ...process.env, TT_DATA_DIR: ctx.dataDir, TT_PORT: String(ctx.port) },
    encoding: 'utf8',
    timeout: 20000,
  });
  if (result.error) throw new Error(`执行 server.js ${args.join(' ')} 失败：${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(
      `命令 node server.js ${args.join(' ')} 退出码 ${result.status}\n` +
        `${result.stdout || ''}${result.stderr || ''}`,
    );
  }
  return (result.stdout || '').trim();
}

/** 从 CLI 输出里解析 agentToken（兼容纯文本与 JSON 两种输出） */
function parseAgentToken(output) {
  const text = output.trim();
  try {
    const parsed = JSON.parse(text);
    const token = parsed.agentToken || parsed.token;
    if (typeof token === 'string' && token) return token;
  } catch {
    // 不是 JSON，按纯文本处理
  }
  // 优先取带 token 字样的那一行，避免误把日志里的路径当 token
  const pickLast = (s) => {
    const matches = s.match(/[A-Za-z0-9\-_+/=.]{16,}/g);
    return matches && matches.length ? matches[matches.length - 1] : null;
  };
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const tokenLine = lines.find((line) => /token/i.test(line));
  const fromLine = tokenLine ? pickLast(tokenLine) : null;
  if (fromLine) return fromLine;
  const anywhere = pickLast(text);
  if (anywhere) return anywhere;
  throw new Error(`无法从 show-agent-token 输出中解析 token：${text}`);
}

/** 收集子进程日志（只留最后 20KB，出错时附在断言信息里） */
function pushLog(ctx, chunk) {
  ctx.logs.push(chunk.toString());
  let total = ctx.logs.reduce((sum, s) => sum + s.length, 0);
  while (total > 20000 && ctx.logs.length > 1) total -= ctx.logs.shift().length;
}

/** 轮询 /tt/healthz，直到服务真正可用 */
async function waitReady(ctx, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (ctx.child && ctx.child.exitCode !== null) {
      throw new Error(`服务进程启动即退出（code=${ctx.child.exitCode}）\n${ctx.logs.join('')}`);
    }
    try {
      const res = await httpRequest(ctx, 'GET', '/tt/healthz', { timeout: 1000 });
      if (res.status === 200) return;
    } catch {
      // 还没监听，继续等
    }
    await sleep(100);
  }
  throw new Error(`等待服务启动超时\n${ctx.logs.join('')}`);
}

/**
 * 起一套独立环境跑用例：
 *   fn(ctx) 里 ctx.dataDir / ctx.port / ctx.token / ctx.base / ctx.wsBase 可用。
 */
async function withServer(fn, options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-e2e-'));
  const port = await freePort();
  const ctx = {
    dataDir,
    port,
    base: `http://127.0.0.1:${port}`,
    wsBase: `ws://127.0.0.1:${port}`,
    password: options.password === null ? null : options.password || DEFAULT_PASSWORD,
    token: '',
    child: null,
    logs: [],
    clients: [],
  };

  ctx.start = async () => {
    const child = spawn(process.execPath, [...(options.preload ? ['--require', path.join(__dirname, 'relay-test-preload.cjs')] : []), SERVER_JS], {
      cwd: SERVER_DIR,
      env: { ...process.env, TT_ALLOWED_ORIGINS: ctx.base, ...(options.env || {}), TT_HOST: '127.0.0.1', TT_DATA_DIR: ctx.dataDir, TT_PORT: String(ctx.port), TT_WEB_DIR: path.resolve(SERVER_DIR, '../web'), TT_BASE: '/tt' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    liveChildren.add(child);
    child.once('exit', () => liveChildren.delete(child));
    child.on('error', (err) => pushLog(ctx, `[spawn error] ${err.message}\n`));
    child.stdout.on('data', (chunk) => pushLog(ctx, chunk));
    child.stderr.on('data', (chunk) => pushLog(ctx, chunk));
    ctx.child = child;
    await waitReady(ctx);
  };

  ctx.stop = async () => {
    for (const client of ctx.clients.splice(0)) {
      try {
        client.ws.terminate();
      } catch {
        // 忽略
      }
    }
    const child = ctx.child;
    ctx.child = null;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    const killer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // 忽略
      }
    }, 2000);
    await exited;
    clearTimeout(killer);
  };

  ctx.restart = async () => {
    await ctx.stop();
    await ctx.start();
  };

  try {
    if (ctx.password) runCli(['set-password', ctx.password], ctx);
    await ctx.start();
    ctx.token = parseAgentToken(runCli(['show-agent-token'], ctx));
    await fn(ctx);
  } catch (err) {
    if (ctx.logs.length) err.message += `\n\n--- 服务输出 ---\n${ctx.logs.join('')}`;
    throw err;
  } finally {
    try {
      await ctx.stop();
    } catch {
      // 清理失败不影响断言结果
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- HTTP

/** 原始 HTTP 请求；path 原样发出（目录穿越用例需要保留 ../） */
function httpRequest(ctx, method, rawPath, options = {}) {
  const { headers = {}, body = null, timeout = 10000 } = options;
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: ctx.port,
        method,
        path: rawPath,
        agent: false,
        headers: {
          ...(payload ? { 'content-length': payload.length } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // 非 JSON 响应保留 text
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.setTimeout(timeout, () => req.destroy(new Error(`HTTP 请求超时：${method} ${rawPath}`)));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** 发 JSON 请求，返回 {status, headers, text, json} */
function api(ctx, method, rawPath, options = {}) {
  const { headers = {}, json } = options;
  const body = json === undefined ? null : JSON.stringify(json);
  return httpRequest(ctx, method, rawPath, {
    headers: { ...(body != null ? { 'content-type': 'application/json' } : {}), ...headers },
    body,
  });
}

/** 登录并返回 tt_session Cookie（形如 tt_session=xxx） */
async function loginAndGetCookie(ctx, password = ctx.password) {
  const res = await api(ctx, 'POST', '/tt/api/login', { json: { password } });
  const raw = res.headers['set-cookie'] || [];
  const cookie = raw.map((line) => line.split(';')[0].trim()).find((c) => c.startsWith('tt_session='));
  assert.ok(cookie, `登录成功应设置 tt_session Cookie（HTTP ${res.status}）`);
  return cookie;
}

// ---------------------------------------------------------------- WebSocket

/** 给已建立的连接挂上消息收集与等待能力 */
function attachClient(ctx, ws, kind) {
  const client = {
    kind,
    ws,
    msgs: [],
    closed: false,
    closeInfo: null,
    _msgWaiters: [],
    _closeWaiters: [],
  };
  ctx.clients.push(client);

  ws.on('message', (data) => {
    const text = data.toString();
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      msg = { __raw: text };
    }
    client.msgs.push(msg);
    const index = client.msgs.length - 1;
    for (const waiter of [...client._msgWaiters]) {
      if (index < waiter.minIndex || !waiter.pred(msg)) continue;
      client._msgWaiters.splice(client._msgWaiters.indexOf(waiter), 1);
      clearTimeout(waiter.timer);
      waiter.resolve(msg);
    }
  });

  ws.on('close', (code, reason) => {
    client.closed = true;
    client.closeInfo = { code, reason: reason ? reason.toString() : '' };
    for (const waiter of client._closeWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.resolve(client.closeInfo);
    }
    // 连接已断，还在等消息的用例直接失败，避免挂到超时
    for (const waiter of client._msgWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`连接已关闭，未等到消息：${waiter.label || '未命名'}`));
    }
  });

  // 关闭阶段的网络错误无需处理，等待逻辑由 close 事件兜底
  ws.on('error', () => {});
  return client;
}

/** 等待一条满足条件的消息；minIndex 用于只看某个时刻之后到达的消息 */
function waitFor(client, pred, options = {}) {
  const { timeout = 5000, label = '', minIndex = 0 } = options;
  for (let i = minIndex; i < client.msgs.length; i += 1) {
    if (pred(client.msgs[i])) return Promise.resolve(client.msgs[i]);
  }
  if (client.closed) {
    return Promise.reject(new Error(`连接已关闭，未等到消息：${label || '未命名'}`));
  }
  return new Promise((resolve, reject) => {
    const waiter = { pred, minIndex, label, resolve, reject, timer: null };
    waiter.timer = setTimeout(() => {
      const index = client._msgWaiters.indexOf(waiter);
      if (index >= 0) client._msgWaiters.splice(index, 1);
      reject(new Error(`等待消息超时（${timeout}ms）：${label || '未命名'}`));
    }, timeout);
    client._msgWaiters.push(waiter);
  });
}

/** 在指定时间内确认没有收到匹配的消息 */
async function expectNoMessage(client, pred, waitMs, label = '') {
  await sleep(waitMs);
  const hit = client.msgs.find(pred);
  assert.ok(
    !hit,
    `不应收到消息${label ? `（${label}）` : ''}，实际收到：${JSON.stringify(hit)}`,
  );
}

function waitClosed(client, timeout = 5000) {
  if (client.closeInfo) return Promise.resolve(client.closeInfo);
  return new Promise((resolve, reject) => {
    const waiter = { resolve, timer: null };
    waiter.timer = setTimeout(() => reject(new Error('等待连接关闭超时')), timeout);
    client._closeWaiters.push(waiter);
  });
}

function send(client, payload) {
  const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    if (client.ws.readyState !== WebSocket.OPEN) {
      reject(new Error('WebSocket 未处于打开状态'));
      return;
    }
    client.ws.send(data, (err) => (err ? reject(err) : resolve()));
  });
}

/** 建立连接，先同步安装收集器，open 时 resolve，其余情况 reject */
function openSocket(url, headers, label, initialize = (ws) => ws) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: headers || {} });
    // 握手后的首帧可能在 await 恢复前到达，不能等 open 后再监听 message。
    const client = initialize(ws);
    // 连接失败后 ws 仍可能抛 error，兜底避免进程崩溃
    ws.on('error', () => {});
    const onError = (err) => reject(new Error(`${label} 连接失败：${err.message}`));
    ws.once('open', () => {
      ws.off('error', onError);
      resolve(client);
    });
    ws.once('error', onError);
    ws.once('unexpected-response', (req, res) => {
      ws.off('error', onError);
      try {
        ws.terminate();
      } catch {
        // 忽略
      }
      reject(new Error(`${label} 被拒绝：HTTP ${res.statusCode}`));
    });
  });
}

async function connectPhone(ctx, cookie) {
  return openSocket(
    `${ctx.wsBase}/tt/ws/phone`,
    { Cookie: cookie, Origin: ctx.base },
    '手机端 /tt/ws/phone',
    (ws) => attachClient(ctx, ws, 'phone'),
  );
}

async function connectAgent(ctx) {
  return openSocket(
    `${ctx.wsBase}/tt/ws/agent`,
    { Authorization: `Bearer ${ctx.token}` },
    '电脑端 /tt/ws/agent',
    (ws) => attachClient(ctx, ws, 'agent'),
  );
}

/** 期望被拒绝（401）的连接：返回 {opened, status} */
function connectExpectRejected(url, headers) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers: headers || {} });
    ws.on('error', () => {}); // 兜底，避免拒绝后的 error 变成未捕获异常
    let settled = false;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        ws.terminate();
      } catch {
        // 忽略
      }
      resolve(result);
    };
    ws.once('open', () => finish({ opened: true }));
    ws.once('unexpected-response', (req, res) => finish({ opened: false, status: res.statusCode }));
    ws.once('error', (err) => finish({ opened: false, status: err.statusCode, message: err.message }));
    timer = setTimeout(() => finish({ opened: false, timeout: true }), 5000);
  });
}

// ---------------------------------------------------------------- 测试用例

test('B16 同凭证并发最多 5 个连接，关闭后归还额度且不同凭证独立', { timeout: 30000 }, async () => {
  await withServer(async ctx => {
    const cookie = await loginAndGetCookie(ctx);
    const outcomes = await Promise.allSettled(Array.from({length: 8}, () => connectPhone(ctx, cookie)));
    const opened = outcomes.filter(r => r.status === 'fulfilled').map(r => r.value);
    assert.strictEqual(opened.length, 5);
    assert.ok(outcomes.filter(r => r.status === 'rejected').every(r => /HTTP 429/.test(r.reason.message)));
    const other = await connectPhone(ctx, await loginAndGetCookie(ctx));
    assert.strictEqual(other.closed, false);
    opened[0].ws.close(); await waitClosed(opened[0]);
    const replacement = await connectPhone(ctx, cookie);
    assert.strictEqual(replacement.closed, false);
  });
});

test('B16 全部手机最多 30 个连接，关闭后可以重新连接', { timeout: 40000 }, async () => {
  await withServer(async ctx => {
    const phones = [];
    for (let i = 0; i < 6; i++) {
      const cookie = await loginAndGetCookie(ctx);
      phones.push(...await Promise.all(Array.from({length: 5}, () => connectPhone(ctx, cookie))));
    }
    const cookie = await loginAndGetCookie(ctx);
    const rejected = await connectExpectRejected(`${ctx.wsBase}/tt/ws/phone`, {Cookie: cookie, Origin: ctx.base});
    assert.strictEqual(rejected.status, 429);
    phones[0].ws.close(); await waitClosed(phones[0]);
    assert.strictEqual((await connectPhone(ctx, cookie)).closed, false);
    assert.strictEqual((await api(ctx, 'GET', '/tt/healthz')).json.phones, 30);
    assert.strictEqual((await connectAgent(ctx)).closed, false, 'phone capacity must not block the desktop agent');
  });
});

test('B19 提醒处理抛错仍返回 500 JSON 且健康检查正常', { timeout: 30000 }, async () => {
  await withServer(async ctx => {
    const crypto = require('node:crypto'), ecdh = crypto.createECDH('prime256v1');
    fs.writeFileSync(path.join(ctx.dataDir, 'vapid.json'), JSON.stringify({publicKey: 'fixture', privateJwk: {}}));
    fs.writeFileSync(path.join(ctx.dataDir, 'push-subs.json'), JSON.stringify([{endpoint: 'https://fcm.googleapis.com/fixture',
      keys: {p256dh: ecdh.generateKeys().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url')}}]));
    const token = fs.readFileSync(path.join(ctx.dataDir, 'alert-token'), 'utf8').trim();
    const result = await httpRequest(ctx, 'POST', '/tt/api/alert', {timeout: 1500,
      headers: {'content-type': 'application/json', authorization: 'Bearer ' + token}, body: JSON.stringify({title: 'fixture'})});
    assert.strictEqual(result.status, 500); assert.strictEqual(result.json.ok, false);
    assert.strictEqual((await api(ctx, 'GET', '/tt/healthz')).status, 200);
  });
});

test('GET /tt/healthz 返回服务状态', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const res = await httpRequest(ctx, 'GET', '/tt/healthz');
    assert.strictEqual(res.status, 200);
    assert.ok(res.json, `healthz 应返回 JSON，实际：${res.text}`);
    assert.strictEqual(res.json.ok, true);
    assert.strictEqual(res.json.agentOnline, false, '未连接电脑端时应为 false');
    assert.strictEqual(typeof res.json.phones, 'number');
    assert.strictEqual(res.json.phones, 0);
  });
});

test('登录成功：返回 ok 与 Cookie，/tt/api/me 可通过', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const res = await api(ctx, 'POST', '/tt/api/login', { json: { password: ctx.password } });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json && res.json.ok, true);

    const setCookie = (res.headers['set-cookie'] || []).join(' | ');
    assert.match(setCookie, /tt_session=/, '应设置 tt_session Cookie');
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.match(setCookie, /Path=\/tt\//i);
    // 明文密码绝不能出现在响应里
    assert.ok(!res.text.includes(ctx.password), '响应不应包含明文密码');

    const cookie = await loginAndGetCookie(ctx);
    const me = await api(ctx, 'GET', '/tt/api/me', { headers: { Cookie: cookie } });
    assert.strictEqual(me.status, 200);
    assert.strictEqual(me.json.ok, true);
  });
});

test('登录失败 401；未登录访问 /tt/api/me 也是 401', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const bad = await api(ctx, 'POST', '/tt/api/login', { json: { password: 'wrong-password' } });
    assert.strictEqual(bad.status, 401);
    assert.strictEqual(bad.json && bad.json.ok, false);
    assert.strictEqual(typeof bad.json.error, 'string');
    assert.ok(
      !(bad.headers['set-cookie'] || []).some((line) => line.startsWith('tt_session=')),
      '登录失败不应下发 tt_session Cookie',
    );

    const me = await api(ctx, 'GET', '/tt/api/me');
    assert.strictEqual(me.status, 401);

    // 伪造的 session 同样不能通过
    const fake = await api(ctx, 'GET', '/tt/api/me', {
      headers: { Cookie: 'tt_session=not-a-real-token' },
    });
    assert.strictEqual(fake.status, 401);
  });
});

test('错误密码连续尝试：前 5 次 401，第 6 次 429', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const statuses = [];
    for (let i = 0; i < 6; i += 1) {
      const res = await api(ctx, 'POST', '/tt/api/login', { json: { password: `wrong-${i}` } });
      statuses.push(res.status);
    }
    assert.deepStrictEqual(
      statuses.slice(0, 5),
      [401, 401, 401, 401, 401],
      `同一 IP 每分钟前 5 次应为 401，实际：${statuses.join(',')}`,
    );
    assert.strictEqual(statuses[5], 429, `第 6 次应被限流为 429，实际：${statuses.join(',')}`);
  });
});

test('未登录（或伪造 Cookie）连接 /tt/ws/phone 被拒绝', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const noCookie = await connectExpectRejected(`${ctx.wsBase}/tt/ws/phone`, { Origin: ctx.base });
    assert.strictEqual(noCookie.opened, false, '没有 Cookie 不应允许升级');
    if (noCookie.status !== undefined) assert.strictEqual(noCookie.status, 401);

    const fakeCookie = await connectExpectRejected(`${ctx.wsBase}/tt/ws/phone`, {
      Cookie: 'tt_session=forged-token',
      Origin: ctx.base,
    });
    assert.strictEqual(fakeCookie.opened, false, '伪造 Cookie 不应允许升级');
    if (fakeCookie.status !== undefined) assert.strictEqual(fakeCookie.status, 401);
  });
});

test('错误 agent token 连接 /tt/ws/agent 被拒绝', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const wrong = await connectExpectRejected(`${ctx.wsBase}/tt/ws/agent`, {
      Authorization: `Bearer ${'x'.repeat(43)}`,
    });
    assert.strictEqual(wrong.opened, false, '错误 token 不应允许升级');
    if (wrong.status !== undefined) assert.strictEqual(wrong.status, 401);

    const none = await connectExpectRejected(`${ctx.wsBase}/tt/ws/agent`);
    assert.strictEqual(none.opened, false, '缺少 Authorization 头不应允许升级');
  });
});

test('静态文件可访问，目录穿越拿不到源码', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const index = await httpRequest(ctx, 'GET', '/tt/');
    assert.strictEqual(index.status, 200, 'GET /tt/ 应返回手机页面');
    assert.match(String(index.headers['content-type'] || ''), /text\/html/i);

    // 原始路径直接发出，不做任何归一化，模拟真实攻击
    const attacks = [
      '/tt/../server.js',
      '/tt/%2e%2e/server.js',
      '/tt/..%2fserver.js',
      '/tt/../package.json',
      '/tt/../data/config.json',
      '/tt/..%5cserver.js',
    ];
    for (const target of attacks) {
      const res = await httpRequest(ctx, 'GET', target);
      const body = res.text || '';
      const leakedSource = /require\s*\(|createServer|agentToken|scrypt/.test(body);
      const leakedType = /javascript|json/i.test(String(res.headers['content-type'] || ''));
      assert.ok(
        !(res.status === 200 && (leakedSource || leakedType)),
        `目录穿越未被拦截：${target}（HTTP ${res.status}，Content-Type ${res.headers['content-type']}）`,
      );
      // 无论如何都不能出现配置里的敏感关键字
      assert.ok(!/agentToken/.test(body), `响应泄露了 agentToken：${target}`);
    }
  });
});

test('手机 → 电脑：转发时附带 from，内容原样', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    const agent = await connectAgent(ctx);
    const phone = await connectPhone(ctx, cookie);

    // 手机连上后先收到上线通知
    await waitFor(phone, (m) => m.t === 'agent' && m.online === true, {
      label: '手机收到电脑上线通知',
    });

    await send(phone, { t: 'send', reqId: 'req-1', convKey: 'conv-1', text: '你好呀' });
    const forwarded = await waitFor(agent, (m) => m.t === 'send' && m.reqId === 'req-1', {
      label: '电脑端收到手机消息',
    });
    assert.strictEqual(forwarded.text, '你好呀', '正文应原样转发');
    assert.strictEqual(forwarded.convKey, 'conv-1');
    assert.strictEqual(typeof forwarded.from, 'string', '转发消息必须带 from');
    assert.ok(forwarded.from.length > 0, 'from 不能为空');
  });
});

test('电脑 → 指定手机：带 to 只发给那一台', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    const agent = await connectAgent(ctx);
    const phoneA = await connectPhone(ctx, cookie);
    const phoneB = await connectPhone(ctx, cookie);

    // 借一条手机消息拿到 relay 分配的 phoneId
    await send(phoneA, { t: 'open', reqId: 'who-am-i' });
    const echo = await waitFor(agent, (m) => m.t === 'open' && m.reqId === 'who-am-i', {
      label: '电脑端收到手机消息',
    });
    const phoneId = echo.from;
    assert.ok(typeof phoneId === 'string' && phoneId.length > 0, '手机消息应带 from');

    await send(agent, { t: 'event', to: phoneId, convKey: 'only-a', msg: { marker: 'only-a' } });
    await waitFor(phoneA, (m) => m.t === 'event' && m.convKey === 'only-a', {
      label: '指定手机收到定向消息',
    });
    await expectNoMessage(
      phoneB,
      (m) => m.t === 'event' && m.convKey === 'only-a',
      600,
      '另一台手机不应收到定向消息',
    );
  });
});

test('电脑 → 手机：没有 to 时广播给所有手机', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    const agent = await connectAgent(ctx);
    const phoneA = await connectPhone(ctx, cookie);
    const phoneB = await connectPhone(ctx, cookie);

    await send(agent, { t: 'event', convKey: 'broadcast', msg: { marker: 'broadcast' } });
    const pred = (m) => m.t === 'event' && m.convKey === 'broadcast';
    await waitFor(phoneA, pred, { label: '手机 A 收到广播' });
    await waitFor(phoneB, pred, { label: '手机 B 收到广播' });
  });
});

test('电脑离线时手机发消息收到 error', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    const phone = await connectPhone(ctx, cookie);

    await waitFor(phone, (m) => m.t === 'agent' && m.online === false, {
      label: '手机连上后收到离线通知',
    });
    await send(phone, { t: 'send', reqId: 'offline-1', text: '有人在吗' });

    const err = await waitFor(phone, (m) => m.t === 'error', { label: '手机收到错误消息' });
    assert.match(String(err.error), /不在线/, `错误文案应说明电脑不在线，实际：${err.error}`);
  });
});

test('电脑端上线 / 下线都会通知手机', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    const phone = await connectPhone(ctx, cookie);

    await waitFor(phone, (m) => m.t === 'agent' && m.online === false, {
      label: '初始离线通知',
    });

    const agent = await connectAgent(ctx);
    await waitFor(phone, (m) => m.t === 'agent' && m.online === true, {
      label: '电脑上线通知',
    });

    // 只看这之后到达的消息，避免匹配到之前的离线通知
    const mark = phone.msgs.length;
    agent.ws.close();
    await waitFor(phone, (m) => m.t === 'agent' && m.online === false, {
      label: '电脑下线通知',
      minIndex: mark,
    });
  });
});

test('手机后连上能收到缓存的最新 state', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    const agent = await connectAgent(ctx);

    await send(agent, { t: 'state', workspace: '/tmp/v1', convs: [], sessions: [] });
    await send(agent, { t: 'state', workspace: '/tmp/v2', convs: [], sessions: [] });
    await sleep(300); // 给 relay 一点时间更新缓存

    const phone = await connectPhone(ctx, cookie);
    await waitFor(phone, (m) => m.t === 'agent' && m.online === true, {
      label: '手机收到上线通知',
    });
    const state = await waitFor(phone, (m) => m.t === 'state', { label: '手机收到缓存的 state' });
    assert.strictEqual(state.workspace, '/tmp/v2', '应补发最新一条 state');
    await expectNoMessage(
      phone,
      (m) => m.t === 'state' && m.workspace === '/tmp/v1',
      300,
      '旧的 state 不应再补发',
    );
  });
});

test('额度：查询定向转发、状态只留内存且重启后不恢复', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    const agent = await connectAgent(ctx);
    const phoneA = await connectPhone(ctx, cookie), phoneB = await connectPhone(ctx, cookie);
    const providerId = 'quota-no-disk-fixture';
    const quota = { providerId, kind: 'balance', windows: [], balance: { amount: 12.34, currency: 'CNY' }, updatedAt: 12345, error: null };
    await send(phoneA, { t: 'quota', reqId: 'quota-1', providerId, from: 'forged' });
    const request = await waitFor(agent, m => m.t === 'quota', { label: '主进程收到额度查询' });
    assert.notStrictEqual(request.from, 'forged');
    await send(agent, { t: 'quota', to: request.from, reqId: request.reqId, providerId, quota });
    const reply = await waitFor(phoneA, m => m.t === 'quota', { label: '请求手机收到额度' });
    assert.deepStrictEqual(reply.quota, quota);
    await expectNoMessage(phoneB, m => m.t === 'quota', 250, '查询回复不能串到另一手机');
    await send(agent, { t: 'state', convs: [{ key: 'q', modelRef: 'ext:' + providerId + '/model' }], sessions: [], providerQuotas: { [providerId]: quota } });
    const state = await waitFor(phoneB, m => m.t === 'state', { label: '手机收到安全额度状态' });
    assert.deepStrictEqual(state.providerQuotas[providerId], quota);
    function assertNotSaved(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) assertNotSaved(file);
        else assert.ok(!fs.readFileSync(file, 'utf8').includes(providerId), '中转数据目录不得落盘额度内容');
      }
    }
    assertNotSaved(ctx.dataDir);
    assert.ok(!ctx.logs.join('').includes(providerId), '日志不得包含额度内容');
    await ctx.stop(); await ctx.start(); await connectAgent(ctx);
    const after = await connectPhone(ctx, cookie);
    await expectNoMessage(after, m => m.t === 'state', 250, '重启后没有持久化额度状态');
  });
});

test('新电脑端连上会踢掉旧电脑端', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const first = await connectAgent(ctx);
    const second = await connectAgent(ctx);

    const info = await waitClosed(first, 5000);
    assert.ok(info, '旧连接应被服务端关闭');
    assert.strictEqual(second.closed, false, '新连接不应被关闭');

    const health = await httpRequest(ctx, 'GET', '/tt/healthz');
    assert.strictEqual(health.json.agentOnline, true);

    // 新连接仍可正常接收手机消息
    const cookie = await loginAndGetCookie(ctx);
    const phone = await connectPhone(ctx, cookie);
    await send(phone, { t: 'open', reqId: 'after-kick' });
    await waitFor(second, (m) => m.t === 'open' && m.reqId === 'after-kick', {
      label: '新电脑端收到手机消息',
    });
  });
});

test('set-password 后旧 Cookie 立即失效', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const oldCookie = await loginAndGetCookie(ctx);
    const before = await api(ctx, 'GET', '/tt/api/me', { headers: { Cookie: oldCookie } });
    assert.strictEqual(before.status, 200);

    runCli(['set-password', 'new-password-2'], ctx);

    const after = await api(ctx, 'GET', '/tt/api/me', { headers: { Cookie: oldCookie } });
    assert.strictEqual(after.status, 401, '改密码后旧会话必须失效');

    const oldPwd = await api(ctx, 'POST', '/tt/api/login', { json: { password: ctx.password } });
    assert.strictEqual(oldPwd.status, 401, '旧密码不应再能登录');

    const newPwd = await api(ctx, 'POST', '/tt/api/login', { json: { password: 'new-password-2' } });
    assert.strictEqual(newPwd.status, 200, '新密码应能登录');
  });
});

test('服务重启后 Cookie 仍然有效（sessions 持久化）', { timeout: 40000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);

    await ctx.restart();

    const me = await api(ctx, 'GET', '/tt/api/me', { headers: { Cookie: cookie } });
    assert.strictEqual(me.status, 200, '重启后会话应仍然有效');
    assert.strictEqual(me.json.ok, true);
  });
});

test('超过 20MB 的消息被拒绝且服务不崩', { timeout: 90000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    const agent = await connectAgent(ctx);
    const phone = await connectPhone(ctx, cookie);

    const big = JSON.stringify({ t: 'send', reqId: 'too-big', text: 'x'.repeat(MAX_PAYLOAD + 1024 * 1024) });
    assert.ok(big.length > MAX_PAYLOAD, '测试数据必须超过 20MB');
    try {
      await send(phone, big);
    } catch {
      // 服务端可能直接断开连接，这是符合预期的拒绝方式
    }

    await expectNoMessage(agent, (m) => m.t === 'send' && m.reqId === 'too-big', 1500, '超大消息不应被转发');

    const health = await httpRequest(ctx, 'GET', '/tt/healthz');
    assert.strictEqual(health.status, 200, '超大消息后服务必须仍然存活');
    assert.strictEqual(health.json.ok, true);
  });
});

test('大消息（历史记录、state）只看开头路由，按文本原样转发', { timeout: 60000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    const agent = await connectAgent(ctx);
    const phoneA = await connectPhone(ctx, cookie);
    const phoneB = await connectPhone(ctx, cookie);
    send(phoneA, { t: 'open', reqId: 'r-big' });
    const open = await waitFor(agent, (m) => m.t === 'open' && m.reqId === 'r-big', { label: '电脑收到 open' });

    // 约 3MB、含中文的历史，只发给 phoneA
    const events = Array.from({ length: 300 }, (_, i) => ({ type: 'user', message: { content: '第' + i + '条：' + '螃蟹'.repeat(5000) } }));
    await send(agent, { t: 'history', to: open.from, reqId: 'r-big', events });
    const h = await waitFor(phoneA, (m) => m.t === 'history' && m.reqId === 'r-big', { label: 'phoneA 收到大历史', timeout: 20000 });
    assert.strictEqual(h.events.length, 300);
    assert.strictEqual(h.events[299].message.content.slice(0, 6), '第299条：');
    await expectNoMessage(phoneB, (m) => m.t === 'history', 500, '大历史不应发给其他手机');

    // 大 state 广播 + 缓存给后连上的手机
    const sessions = Array.from({ length: 4000 }, (_, i) => ({ id: 's' + i, title: '标题'.repeat(40) }));
    await send(agent, { t: 'state', workspace: '/tmp/big', convs: [], sessions });
    const sb = await waitFor(phoneB, (m) => m.t === 'state' && m.workspace === '/tmp/big', { label: 'phoneB 收到大 state', timeout: 20000 });
    assert.strictEqual(sb.sessions.length, 4000);
    const phoneC = await connectPhone(ctx, cookie);
    const sc = await waitFor(phoneC, (m) => m.t === 'state', { label: '后连上的手机收到缓存的大 state', timeout: 20000 });
    assert.strictEqual(sc.workspace, '/tmp/big');
  });
});

test('手机推送：订阅、测试推送（加密与 VAPID 签名可校验）、巡检提醒令牌、任务完成提醒', { timeout: 60000 }, async () => {
  const crypto = require('crypto');
  const https = require('https');
  const { execFileSync } = require('child_process');
  // 本地假推送服务（自签名 HTTPS），记录收到的推送
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-push-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=fcm.googleapis.com', '-addext', 'subjectAltName=DNS:fcm.googleapis.com', '-keyout', path.join(certDir, 'k.pem'), '-out', path.join(certDir, 'c.pem')], { stdio: 'ignore' });
  const got = [];
  const fake = https.createServer({ key: fs.readFileSync(path.join(certDir, 'k.pem')), cert: fs.readFileSync(path.join(certDir, 'c.pem')) }, (req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => { got.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(req.url.includes('gone') ? 410 : 201); res.end(); });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const fakePort = fake.address().port;
  try {
    await withServer(async (ctx) => {
      const cookie = await loginAndGetCookie(ctx);
      assert.strictEqual((await api(ctx, 'GET', '/tt/api/push/key')).status, 401, '未登录不能取公钥');
      const keyRes = await api(ctx, 'GET', '/tt/api/push/key', { headers: { cookie } });
      const vapidPub = Buffer.from(keyRes.json.key, 'base64url');
      assert.strictEqual(vapidPub.length, 65);
      // 模拟手机浏览器的订阅
      const ua = crypto.createECDH('prime256v1'); const uaPub = ua.generateKeys(); const auth = crypto.randomBytes(16);
      const sub = (name) => ({ endpoint: `https://fcm.googleapis.com/${name}`, keys: { p256dh: uaPub.toString('base64url'), auth: auth.toString('base64url') } });
      assert.strictEqual((await api(ctx, 'POST', '/tt/api/push/subscribe', { headers: { cookie }, json: { subscription: sub('ok') } })).status, 200);
      assert.strictEqual((await api(ctx, 'POST', '/tt/api/push/subscribe', { headers: { cookie }, json: { subscription: sub('gone') } })).status, 200);
      const t = await api(ctx, 'POST', '/tt/api/push/test', { headers: { cookie }, json: {} });
      assert.strictEqual(t.json.sent, 1); assert.strictEqual(t.json.removed, 1, '410 的订阅应被删除');
      const p = got.find((g) => g.url === '/ok');
      assert.strictEqual(p.headers['content-encoding'], 'aes128gcm');
      // 校验 VAPID JWT 签名
      const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(p.headers.authorization);
      assert.strictEqual(k, keyRes.json.key);
      const [h, b, sig] = jwt.split('.');
      const pubKey = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: vapidPub.subarray(1, 33).toString('base64url'), y: vapidPub.subarray(33).toString('base64url') }, format: 'jwk' });
      assert.ok(crypto.verify('sha256', Buffer.from(h + '.' + b), { key: pubKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')), 'JWT 签名应能用公钥验证');
      assert.strictEqual(JSON.parse(Buffer.from(b, 'base64url')).aud, 'https://fcm.googleapis.com');
      // 按 RFC 8291 解密
      const body = p.body, salt = body.subarray(0, 16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
      const ikm = Buffer.from(crypto.hkdfSync('sha256', ua.computeSecret(asPub), auth, Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]), 32));
      const d = crypto.createDecipheriv('aes-128-gcm', Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16)), Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12)));
      d.setAuthTag(ct.subarray(ct.length - 16));
      const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
      assert.strictEqual(JSON.parse(pt.subarray(0, pt.length - 1)).title, '小螃蟹提醒');

      // 巡检提醒：令牌不对 401，对了推送 + 通知在线手机和电脑
      assert.strictEqual((await api(ctx, 'POST', '/tt/api/alert', { headers: { authorization: 'Bearer wrong' }, json: { title: 'x' } })).status, 401);
      const alertToken = fs.readFileSync(path.join(ctx.dataDir, 'alert-token'), 'utf8').trim();
      const agent = await connectAgent(ctx);
      const phone = await connectPhone(ctx, cookie);
      const n0 = got.length;
      const a = await api(ctx, 'POST', '/tt/api/alert', { headers: { authorization: 'Bearer ' + alertToken }, json: { title: '服务器有问题', body: '风向标 没在运行' } });
      assert.strictEqual(a.json.sent, 1);
      await waitFor(phone, (m) => m.t === 'alert' && /风向标/.test(m.body), { label: '在线手机收到提醒' });
      await waitFor(agent, (m) => m.t === 'alert', { label: '电脑收到提醒' });
      assert.strictEqual(got.length, n0 + 1);

      // 不因某台手机在线而屏蔽其他旧订阅；正文不进入推送内容。
      await send(agent, { t: 'notify', title: '小螃蟹完成了任务', body: 'fixture-private-body' });
      await expectNoMessage(phone, (m) => m.t === 'notify', 400, 'notify 不转发给手机');
      for (let i = 0; i < 40 && got.length < n0 + 2; i++) await sleep(100);
      assert.strictEqual(got.length, n0 + 2, '手机在线时仍通知其他订阅');
      const payload=got.at(-1).body, psalt=payload.subarray(0,16), plen=payload[20], epub=payload.subarray(21,21+plen), encrypted=payload.subarray(21+plen);
      const pikm=Buffer.from(crypto.hkdfSync('sha256',ua.computeSecret(epub),auth,Buffer.concat([Buffer.from('WebPush: info\0'),uaPub,epub]),32));
      const dec=crypto.createDecipheriv('aes-128-gcm',Buffer.from(crypto.hkdfSync('sha256',pikm,psalt,Buffer.from('Content-Encoding: aes128gcm\0'),16)),Buffer.from(crypto.hkdfSync('sha256',pikm,psalt,Buffer.from('Content-Encoding: nonce\0'),12)));
      dec.setAuthTag(encrypted.subarray(encrypted.length-16));const plain=Buffer.concat([dec.update(encrypted.subarray(0,-16)),dec.final()]);
      const sent=JSON.parse(plain.subarray(0,plain.length-1));assert.equal(sent.title,'小螃蟹完成了任务');assert.equal(sent.body,'');
      phone.ws.close(); await sleep(300);
      await send(agent, { t: 'notify', title: '小螃蟹完成了任务', body: 'ok' });
      for (let i = 0; i < 40 && got.length < n0 + 3; i++) await sleep(100);
      assert.strictEqual(got.length, n0 + 3, '手机都离线时推送');
    }, { preload: true, env: { TT_TEST_PUSH_PORT: String(fakePort), NODE_EXTRA_CA_CERTS: path.join(certDir, 'c.pem') } });
  } finally {
    fake.close();
    fs.rmSync(certDir, { recursive: true, force: true });
  }
});

test('非 JSON 垃圾数据不会让服务崩溃', { timeout: 40000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    const agent = await connectAgent(ctx);
    const phone = await connectPhone(ctx, cookie);

    const garbage = [
      'this is not json at all {{{',
      '{"t":"unknown"',
      '\u0000\u0001\u0002',
      '[]',
      'null',
    ];
    for (const item of garbage) {
      try {
        await send(phone, item);
      } catch {
        // 服务端选择断开也属于健壮处理
      }
    }

    const health = await httpRequest(ctx, 'GET', '/tt/healthz');
    assert.strictEqual(health.status, 200, '收到垃圾数据后服务必须仍然存活');
    assert.strictEqual(health.json.ok, true);

    // 连接还在的话，垃圾数据之后必须仍能正常转发
    if (!phone.closed && !agent.closed) {
      await send(phone, { t: 'open', reqId: 'after-garbage' });
      await waitFor(agent, (m) => m.t === 'open' && m.reqId === 'after-garbage', {
        label: '垃圾数据后仍能正常转发',
      });
    }
  });
});

test('A6 改密码后先直接登录，不得复活旧 Cookie', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const oldCookie = await loginAndGetCookie(ctx);
    runCli(['set-password', 'replacement-password'], ctx);
    const fresh = await api(ctx, 'POST', '/tt/api/login', { json: { password: 'replacement-password' } });
    assert.strictEqual(fresh.status, 200);
    const old = await api(ctx, 'GET', '/tt/api/me', { headers: { Cookie: oldCookie } });
    assert.strictEqual(old.status, 401, '直接登录不应将旧会话写回');
  });
});

test('A6 改密码后先注销，不得复活其他旧 Cookie', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const first = await loginAndGetCookie(ctx);
    const second = await loginAndGetCookie(ctx);
    runCli(['set-password', 'replacement-password'], ctx);
    await api(ctx, 'POST', '/tt/api/logout', { headers: { Cookie: first } });
    const old = await api(ctx, 'GET', '/tt/api/me', { headers: { Cookie: second } });
    assert.strictEqual(old.status, 401);
  });
});

test('A6 注销立即关闭同凭证的全部连接，保留其他登录设备', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    const otherCookie = await loginAndGetCookie(ctx);
    const one = await connectPhone(ctx, cookie);
    const two = await connectPhone(ctx, cookie);
    const other = await connectPhone(ctx, otherCookie);
    await api(ctx, 'POST', '/tt/api/logout', { headers: { Cookie: cookie } });
    await Promise.all([waitClosed(one, 1500), waitClosed(two, 1500)]);
    assert.strictEqual(other.closed, false, '其他登录设备不能被误踢');
  });
});

test('A6 心跳关闭改密后的手机连接', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const phone = await connectPhone(ctx, await loginAndGetCookie(ctx));
    runCli(['set-password', 'replacement-password'], ctx);
    await waitClosed(phone, 1500);
  }, { preload: true, env: { TT_TEST_FAST_HEARTBEAT: '1' } });
});

test('A6 心跳关闭已到期的手机连接', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const phone = await connectPhone(ctx, await loginAndGetCookie(ctx));
    const file = path.join(ctx.dataDir, 'sessions.json');
    const sessions = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const key of Object.keys(sessions)) sessions[key] = Date.now() - 31 * 86400000;
    fs.writeFileSync(file, JSON.stringify(sessions));
    await waitClosed(phone, 1500);
  }, { preload: true, env: { TT_TEST_FAST_HEARTBEAT: '1' } });
});

test('A6 轮换 agent token 后心跳关闭旧电脑连接', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const agent = await connectAgent(ctx);
    runCli(['rotate-agent-token'], ctx);
    await waitClosed(agent, 1500);
    const old = await connectExpectRejected(`${ctx.wsBase}/tt/ws/agent`, { Authorization: `Bearer ${ctx.token}` });
    assert.strictEqual(old.status, 401);
    ctx.token = parseAgentToken(runCli(['show-agent-token'], ctx));
    const current = await connectAgent(ctx);
    assert.strictEqual(current.closed, false);
  }, { preload: true, env: { TT_TEST_FAST_HEARTBEAT: '1' } });
});

test('A7 所有登录和注销 Cookie 都带 Secure', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    for (const proto of [undefined, 'http', 'https']) {
      const headers = proto ? { 'x-forwarded-proto': proto } : {};
      const response = await api(ctx, 'POST', '/tt/api/login', { headers, json: { password: ctx.password } });
      assert.strictEqual(response.status, 200);
      assert.ok((response.headers['set-cookie'] || []).every((v) => /; Secure(?:;|$)/.test(v)), '登录 Cookie 必须仅经 HTTPS 发送');
    }
    const response = await api(ctx, 'POST', '/tt/api/logout');
    assert.ok((response.headers['set-cookie'] || []).every((v) => /; Secure(?:;|$)/.test(v)), '注销 Cookie 同样带 Secure');
  });
});

test('A15 订阅只接受指定推送提供方，拒绝内网和伪装域名', { timeout: 30000 }, async () => {
  const crypto = require('node:crypto');
  const ecdh = crypto.createECDH('prime256v1');
  const keys = { p256dh: ecdh.generateKeys().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    const rejected = ['https://127.0.0.1/push', 'https://[::1]/push', 'https://10.0.0.1/push',
      'https://example.invalid/push', 'https://fcm.googleapis.com.attacker.invalid/push',
      'https://attacker-notify.windows.com/push', 'https://user:pass@fcm.googleapis.com/push',
      'https://fcm.googleapis.com:8443/push', 'http://fcm.googleapis.com/push', 'https://'];
    for (const endpoint of rejected) {
      const response = await api(ctx, 'POST', '/tt/api/push/subscribe', { headers: { Cookie: cookie }, json: { subscription: { endpoint, keys } } });
      assert.strictEqual(response.status, 400, '不允许的推送地址应在订阅时拒绝：' + endpoint);
    }
    for (const endpoint of ['https://web.push.apple.com/push', 'https://fcm.googleapis.com/push',
      'https://updates.push.services.mozilla.com/push', 'https://wns2-test.notify.windows.com/push']) {
      const response = await api(ctx, 'POST', '/tt/api/push/subscribe', { headers: { Cookie: cookie }, json: { subscription: { endpoint, keys } } });
      assert.strictEqual(response.status, 200, '已知提供方应能订阅');
    }
  });
});

test('A16 手机连接必须携带精确允许的 Origin', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    for (const origin of [undefined, 'null', 'https://attacker.invalid', ctx.base + '.attacker.invalid', ctx.base + '/']) {
      const result = await connectExpectRejected(`${ctx.wsBase}/tt/ws/phone`, { Cookie: cookie, ...(origin === undefined ? {} : { Origin: origin }) });
      assert.strictEqual(result.opened, false, '错误或缺失 Origin 不应升级');
      assert.strictEqual(result.status, 403);
    }
    const allowed = await connectPhone(ctx, cookie);
    assert.strictEqual(allowed.closed, false);
  });
});

test('A15 升级前已保存的非提供方订阅也不得发出请求', async () => {
  const crypto = require('node:crypto');
  const https = require('node:https');
  const { createPush } = require('../server/push');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-push-policy-'));
  const ecdh = crypto.createECDH('prime256v1');
  fs.writeFileSync(path.join(dir, 'push-subs.json'), JSON.stringify([{ endpoint: 'https://127.0.0.1/private',
    keys: { p256dh: ecdh.generateKeys().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } }]));
  const request = https.request;
  let requested = false;
  https.request = () => { requested = true; throw new Error('测试拦截了不允许的网络请求'); };
  try {
    await createPush({ dataDir: dir }).send({ title: 'synthetic' }).catch(() => {});
    assert.strictEqual(requested, false, '旧订阅必须在网络请求前重新经过地址校验');
  } finally {
    https.request = request;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A16 仅接受已配置的 HTTPS Origin，不默认接受本地或无 Origin', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    const rejected = await connectExpectRejected(`${ctx.wsBase}/tt/ws/phone`, { Cookie: cookie, Origin: ctx.base });
    assert.strictEqual(rejected.status, 403);
    await openSocket(`${ctx.wsBase}/tt/ws/phone`, { Cookie: cookie, Origin: 'https://relay.example.org:8443' }, '默认允许来源', (ws) => attachClient(ctx, ws, 'phone'));
  }, { env: { TT_ALLOWED_ORIGINS: 'https://relay.example.org:8443' } });
});

test('A17 请求体尚未结束时也预留额度，并发第六次开始拒绝', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const pending = [];
    const responses = [];
    for (let i = 0; i < 7; i++) {
      const body = JSON.stringify({ password: 'wrong-password' });
      const req = http.request({ hostname: '127.0.0.1', port: ctx.port, path: '/tt/api/login', method: 'POST',
        agent: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } });
      const done = new Promise((resolve, reject) => {
        req.on('error', reject);
        req.on('response', (res) => { res.resume(); responses.push(res.statusCode); res.on('end', () => resolve(res.statusCode)); });
      });
      req.flushHeaders();
      pending.push({ req, body, done });
    }
    await sleep(200);
    const rejectedBeforeBodies = responses.filter((s) => s === 429).length;
    for (const item of pending) item.req.end(item.body);
    const statuses = await Promise.all(pending.map((item) => item.done));
    assert.strictEqual(rejectedBeforeBodies, 2, '必须在读取请求体前占用额度');
    assert.strictEqual(statuses.filter((s) => s === 401).length, 5);
    assert.strictEqual(statuses.filter((s) => s === 429).length, 2);
  });
});

test('A17 成功只退还本次额度，不清除其他失败记录', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const attempt = (password) => api(ctx, 'POST', '/tt/api/login', { json: { password } });
    for (let i = 0; i < 3; i++) assert.strictEqual((await attempt('wrong-password')).status, 401);
    assert.strictEqual((await attempt(ctx.password)).status, 200);
    for (let i = 0; i < 2; i++) assert.strictEqual((await attempt('wrong-password')).status, 401);
    assert.strictEqual((await attempt('wrong-password')).status, 429);
  });
});

test('A17 校验使用异步 scrypt，验证中健康检查仍可响应', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    let finished = false;
    const login = api(ctx, 'POST', '/tt/api/login', { json: { password: ctx.password } }).then((r) => { finished = true; return r; });
    await sleep(50);
    const health = await api(ctx, 'GET', '/tt/healthz');
    assert.strictEqual(health.status, 200);
    assert.strictEqual(finished, false, '健康检查不能排在密码验证之后');
    assert.strictEqual((await login).status, 200, '异步验证必须仍可正确验证密码');
  }, { preload: true, env: { TT_TEST_ASYNC_SCRYPT: '1' } });
});

// ---------------------------------------------------------------- F2 会话上限

// loginAndGetCookie 返回的是 "tt_session=<token>"，会话文件里存的是 token 的 sha256
const sessionHash = (cookie) => require('node:crypto').createHash('sha256')
  .update(String(cookie).replace(/^tt_session=/, '')).digest('hex');
const sessionsOnDisk = (ctx) => JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'sessions.json'), 'utf8'));

test('F2 会话上限 200：超出淘汰最旧的一条并立即断开它的手机连接', { timeout: 60000 }, async () => {
  await withServer(async (ctx) => {
    const crypto = require('node:crypto');
    // 真实路径：两条真登录 + 真连接，其余 198 条用等价的前置状态（旧版本已经写大的文件）。
    const oldestCookie = await loginAndGetCookie(ctx);
    const oldestPhone = await connectPhone(ctx, oldestCookie);
    const keepCookie = await loginAndGetCookie(ctx);
    const keepPhone = await connectPhone(ctx, keepCookie);
    const agent = await connectAgent(ctx);

    const now = Date.now();
    const seeded = {
      [sessionHash(oldestCookie)]: now - 60000,
      [sessionHash(keepCookie)]: now - 30000,
    };
    for (let i = 0; i < 198; i += 1) seeded[crypto.randomBytes(32).toString('hex')] = now - 20000 + i;
    fs.writeFileSync(path.join(ctx.dataDir, 'sessions.json'), JSON.stringify(seeded));
    assert.strictEqual(Object.keys(seeded).length, 200, '前置条件：文件里正好 200 条');

    // 第 201 次登录：不能变成 201 条
    const freshCookie = await loginAndGetCookie(ctx);

    await waitClosed(oldestPhone, 3000);
    assert.strictEqual(oldestPhone.closeInfo && oldestPhone.closeInfo.code, 1008, '被淘汰会话的手机连接应被立刻关闭，而不是等心跳');

    const saved = sessionsOnDisk(ctx);
    assert.strictEqual(Object.keys(saved).length, 200, 'sessions.json 不能超过 200 条');
    assert.ok(!Object.prototype.hasOwnProperty.call(saved, sessionHash(oldestCookie)), '最旧的会话应被淘汰');
    assert.strictEqual((await api(ctx, 'GET', '/tt/api/me', { headers: { Cookie: oldestCookie } })).status, 401, '被淘汰的会话立即失效');

    for (const cookie of [keepCookie, freshCookie]) {
      assert.strictEqual((await api(ctx, 'GET', '/tt/api/me', { headers: { Cookie: cookie } })).status, 200, '其余会话必须仍然有效');
    }
    assert.strictEqual(keepPhone.closed, false, '未被淘汰的手机连接不能被误踢');
    await send(agent, { t: 'event', convKey: 'f2-survivor', msg: { ok: true } });
    await waitFor(keepPhone, (m) => m.t === 'event' && m.convKey === 'f2-survivor', { label: '剩余会话的手机仍能正常工作' });

    // 持久化：重启不能把淘汰掉的会话复活
    await ctx.restart();
    assert.strictEqual((await api(ctx, 'GET', '/tt/api/me', { headers: { Cookie: oldestCookie } })).status, 401, '重启后被淘汰的会话仍是失效的');
    assert.strictEqual((await api(ctx, 'GET', '/tt/api/me', { headers: { Cookie: freshCookie } })).status, 200, '重启后其余会话仍有效');
    assert.strictEqual(Object.keys(sessionsOnDisk(ctx)).length, 200);
  });
});

test('F2 载入时把超过 200 条的旧文件裁剪到最新 200 条', { timeout: 60000 }, async () => {
  await withServer(async (ctx) => {
    const crypto = require('node:crypto');
    const newestCookie = await loginAndGetCookie(ctx);
    const now = Date.now();
    const seeded = { [sessionHash(newestCookie)]: now };
    for (let i = 0; i < 249; i += 1) seeded[crypto.randomBytes(32).toString('hex')] = now - 100000 + i;
    fs.writeFileSync(path.join(ctx.dataDir, 'sessions.json'), JSON.stringify(seeded));
    assert.strictEqual(Object.keys(seeded).length, 250, '前置条件：旧文件已经有 250 条');

    await ctx.restart();
    assert.strictEqual((await api(ctx, 'GET', '/tt/api/me', { headers: { Cookie: newestCookie } })).status, 200, '最新的一条会话必须保留');

    await loginAndGetCookie(ctx);
    assert.strictEqual(Object.keys(sessionsOnDisk(ctx)).length, 200, '下一次登录应把裁剪后的 200 条写回');
  });
});

// ---------------------------------------------------------------- F6 关停

test('F6 收到 SIGTERM 只关停一次：连接全部关闭、进程干净退出、端口不残留', { timeout: 30000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    const agent = await connectAgent(ctx);
    const phone = await connectPhone(ctx, cookie);
    const child = ctx.child;
    const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));

    child.kill('SIGTERM');
    child.kill('SIGTERM'); // 重复信号不能触发第二次 server.close
    await Promise.all([waitClosed(phone, 5000), waitClosed(agent, 5000)]);
    const result = await exited;
    ctx.child = null; // 已经退出，finally 里的 stop() 不用再动它

    assert.strictEqual(result.signal, null, '进程应自己退出，而不是被杀掉');
    assert.strictEqual(result.code, 0, `关停应以 0 退出，实际 code=${result.code} signal=${result.signal}\n${ctx.logs.join('')}`);
    const shutdownRuns = (ctx.logs.join('').match(/正在关闭/g) || []).length;
    assert.strictEqual(shutdownRuns, 1, `重复信号只能触发一次关停，实际 ${shutdownRuns} 次`);
    assert.ok(!/ERR_SERVER_NOT_RUNNING|Not running/i.test(ctx.logs.join('')), '关停不应产生重复 close 的状态错误');

    const stillListening = await new Promise((resolve) => {
      const socket = net.connect(ctx.port, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', () => resolve(false));
    });
    assert.strictEqual(stillListening, false, '退出后端口不应残留监听');
  });
});

// ---------------------------------------------------------------- F7 HTTP 写接口来源校验

test('F7 写接口校验 Origin：坏来源 403、缺失来源按浏览器合同收紧、机器端 alert 不受影响', { timeout: 40000 }, async () => {
  await withServer(async (ctx) => {
    const cookie = await loginAndGetCookie(ctx);
    const badOrigins = ['https://attacker.invalid', 'null', ctx.base + '.attacker.invalid'];

    for (const origin of badOrigins) {
      const login = await api(ctx, 'POST', '/tt/api/login', { headers: { Origin: origin }, json: { password: ctx.password } });
      assert.strictEqual(login.status, 403, '坏来源不能登录：' + origin);
      const logout = await api(ctx, 'POST', '/tt/api/logout', { headers: { Origin: origin, Cookie: cookie } });
      assert.strictEqual(logout.status, 403, '坏来源不能注销：' + origin);
      const subscribe = await api(ctx, 'POST', '/tt/api/push/subscribe', {
        headers: { Origin: origin, Cookie: cookie },
        json: { subscription: { endpoint: 'https://fcm.googleapis.com/f7', keys: { p256dh: 'x', auth: 'y' } } },
      });
      assert.strictEqual(subscribe.status, 403, '坏来源不能改推送订阅：' + origin);
    }

    // 被拒绝的注销不能真的把会话注销掉
    assert.strictEqual((await api(ctx, 'GET', '/tt/api/me', { headers: { Cookie: cookie } })).status, 200, '坏来源的注销请求不能生效');
    // 被拒绝的登录不能消耗限流额度
    assert.strictEqual((await api(ctx, 'POST', '/tt/api/login', { json: { password: ctx.password } })).status, 200, '坏来源的登录不应占用限流额度');

    // 缺失 Origin：浏览器一定带 Sec-Fetch-Site，跨站一律拒绝；脚本两个头都不带才放行
    assert.strictEqual((await api(ctx, 'POST', '/tt/api/login', {
      headers: { 'Sec-Fetch-Site': 'cross-site' }, json: { password: ctx.password },
    })).status, 403, '自称跨站的浏览器请求不能只靠缺失 Origin 绕过');
    assert.strictEqual((await api(ctx, 'POST', '/tt/api/login', {
      headers: { 'Sec-Fetch-Site': 'same-origin' }, json: { password: ctx.password },
    })).status, 200, '同源浏览器请求（无 Origin）必须放行');

    // 来源合法也不能绕过认证
    const anonymous = await api(ctx, 'POST', '/tt/api/push/subscribe', {
      headers: { Origin: ctx.base },
      json: { subscription: { endpoint: 'https://fcm.googleapis.com/f7', keys: { p256dh: 'x', auth: 'y' } } },
    });
    assert.strictEqual(anonymous.status, 401, '合法来源不能顶替登录');
    assert.strictEqual((await api(ctx, 'POST', '/tt/api/push/test', { headers: { Origin: ctx.base }, json: {} })).status, 401);
    assert.strictEqual((await api(ctx, 'POST', '/tt/api/logout', { headers: { Origin: ctx.base } })).status, 200, '合法的注销请求照常可用');

    // 只对写方法校验：GET push 公钥语义原样保留（即便是坏来源）
    assert.strictEqual((await api(ctx, 'GET', '/tt/api/push/key', {
      headers: { Origin: 'https://attacker.invalid', Cookie: cookie },
    })).status, 200, 'GET 公钥语义不能因为来源校验而改变');

    // 机器端 alert 明确用 Bearer 令牌，不受 Origin 规则限制；令牌错了仍然是 401
    const alertToken = fs.readFileSync(path.join(ctx.dataDir, 'alert-token'), 'utf8').trim();
    const alert = await api(ctx, 'POST', '/tt/api/alert', {
      headers: { Origin: 'https://attacker.invalid', authorization: 'Bearer ' + alertToken }, json: { title: 'f7' },
    });
    assert.notStrictEqual(alert.status, 403, '机器端 alert 不能被 Origin 规则挡住');
    assert.strictEqual((await api(ctx, 'POST', '/tt/api/alert', {
      headers: { 'Sec-Fetch-Site': 'cross-site', authorization: 'Bearer wrong' }, json: { title: 'f7' },
    })).status, 401, 'alert 仍然只认令牌');
  });
});
