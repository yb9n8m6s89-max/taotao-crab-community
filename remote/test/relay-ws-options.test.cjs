'use strict';

/**
 * F6 的事实核对：ws 8.23.2 里 maxFragments / maxBufferedChunks 是真实生效的选项。
 *
 * server.js 的 wsOptions 里这两个值不是无效配置，删掉会把上限放宽到 ws 的默认值
 * （16384 个分片、262144 个缓冲块）。这个测试直接对着 remote/server/node_modules 里
 * 安装的那一份 ws 验证：
 *   1. WebSocketServer 会把这两个选项透传给每个连接的 Receiver；
 *   2. 超过 maxFragments 的帧序列真的会被以 1008 关闭；
 *   3. 超过 maxBufferedChunks 的半截帧真的会被以 1008 关闭。
 * server.js 的自定义接收预算（guardReceive）依赖 _allowSynchronousEvents 为 true、
 * 且不协商压缩扩展，这里一并固定住，避免升级 ws 之后预算静默失效。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const WS_DIR = path.resolve(__dirname, '..', 'server', 'node_modules', 'ws');
const { WebSocketServer } = require(WS_DIR);
const WebSocket = require(WS_DIR);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withServer(options, run) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1', perMessageDeflate: false, ...options });
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const { port } = server.address();
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { perMessageDeflate: false });
  ws.on('error', () => {});
  let peer = null;
  try {
    peer = await new Promise((resolve, reject) => {
      server.once('connection', resolve);
      ws.once('error', reject);
    });
    peer.on('error', () => {}); // 接收上限触发时 peer 会 emit 'error'，不接会变成未捕获异常
    // 服务端 'connection' 早于客户端 'open'：不等 open 就 send 会丢掉前几帧。
    if (ws.readyState !== WebSocket.OPEN) {
      await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
    }
    await run({ ws, peer });
  } finally {
    try { if (peer) peer.terminate(); } catch {}
    try { ws.terminate(); } catch {}
    await new Promise((resolve) => server.close(resolve));
  }
}

test('F6 ws 8.23.2 支持 maxFragments / maxBufferedChunks，超出分片上限以 1008 关闭', { timeout: 20000 }, async () => {
  await withServer({ allowSynchronousEvents: true, maxFragments: 2048, maxBufferedChunks: 2048, maxPayload: 65536 }, async ({ ws, peer }) => {
    const receiver = peer._receiver;
    assert.ok(receiver, 'ws 连接对象上应有 _receiver');
    assert.strictEqual(receiver._maxFragments, 2048, 'maxFragments 必须被 ws 接收并生效');
    assert.strictEqual(receiver._maxBufferedChunks, 2048, 'maxBufferedChunks 必须被 ws 接收并生效');
    assert.strictEqual(receiver._maxPayload, 65536, 'maxPayload 必须被 ws 接收并生效');
    assert.strictEqual(receiver._allowSynchronousEvents, true, '服务端接收预算依赖同步消息投递');
    assert.strictEqual(Object.keys(receiver._extensions).length, 0, '接收预算要求没有协商压缩扩展');

    // 分片上限是真实行为，不只是配置字段：2049 个分片必须被拒绝
    const received = [];
    peer.on('message', (data) => received.push(data));
    const closed = new Promise((resolve) => ws.once('close', (code) => resolve(code)));
    for (let i = 0; i < 2049; i += 1) {
      try {
        ws.send(Buffer.from([0x61]), { binary: true, fin: i === 2048, compress: false });
      } catch {
        break;
      }
    }
    const code = await closed;
    assert.strictEqual(code, 1008, `超过 maxFragments 应以 1008 关闭，实际 ${code}`);
    assert.strictEqual(received.length, 0, '被拒绝的分片消息不能投递给业务代码');
  });
});

test('F6 maxBufferedChunks 真的会拒绝堆积的半截帧', { timeout: 20000 }, async () => {
  await withServer({ maxBufferedChunks: 8, maxFragments: 2048, maxPayload: 65536 }, async ({ ws, peer }) => {
    const received = [];
    peer.on('message', (data) => received.push(data));
    const closed = new Promise((resolve) => ws.once('close', (code) => resolve(code)));

    // 直接在客户端 socket 上写一个「声明 65535 字节、实际只给几个字节」的掩码帧。
    // 每 2ms 写 1 字节，让每个字节成为一个独立缓冲块；攒够 9 块（>8）必须报错。
    const socket = ws._socket;
    socket.setNoDelay(true);
    const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
    socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | 126, 0xff, 0xff]), mask]));
    for (let i = 0; i < 40; i += 1) {
      if (ws.readyState !== WebSocket.OPEN) break;
      socket.write(Buffer.from([0x61 ^ mask[i % 4]]));
      await sleep(2);
    }

    const code = await closed;
    assert.strictEqual(code, 1008, `超过 maxBufferedChunks 应以 1008 关闭，实际 ${code}`);
    assert.strictEqual(received.length, 0, '半截帧不能投递给业务代码');
  });
});
