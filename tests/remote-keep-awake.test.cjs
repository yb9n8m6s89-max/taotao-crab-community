'use strict';
// 19.3 回归：远程休眠决策。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRemoteKeepAwake } = require('../src/remote-keep-awake');

test('开着远程且在线时阻止休眠；连不上超过 10 分钟不再阻止', () => {
  let time = 1000;
  const keeper = createRemoteKeepAwake({ now: () => time });
  assert.equal(keeper.shouldKeepAwake({ enabled: true, keepAwake: true }), true);
  keeper.onStatus(true, 'connecting');
  assert.equal(keeper.unreachable(), false);
  time += 9 * 60 * 1000;
  assert.equal(keeper.unreachable(), false, '9 分钟内仍视为正常等待');
  time += 61 * 1000;
  assert.equal(keeper.unreachable(), true, '超过 10 分钟未连上');
  assert.equal(keeper.shouldKeepAwake({ enabled: true, keepAwake: true }), false);
});

test('恢复在线、关闭远程或 keepAwake 关闭都恢复正常休眠', () => {
  let time = 0;
  const keeper = createRemoteKeepAwake({ now: () => time });
  keeper.onStatus(true, 'error');
  time += 11 * 60 * 1000;
  assert.equal(keeper.unreachable(), true);
  keeper.onStatus(true, 'online');
  assert.equal(keeper.unreachable(), false);
  assert.equal(keeper.shouldKeepAwake({ enabled: true, keepAwake: true }), true);
  keeper.onStatus(false, 'off');
  assert.equal(keeper.shouldKeepAwake({ enabled: false, keepAwake: true }), false);
  assert.equal(keeper.shouldKeepAwake({ enabled: true, keepAwake: false }), false, '用户关掉「远程时不休眠」仍然尊重');
  // A2：远程没启动（CD_DISABLE_REMOTE / 启动失败）时，开关开着也不阻止休眠
  assert.equal(keeper.shouldKeepAwake({ started: false, enabled: true, keepAwake: true }), false);
  assert.equal(keeper.shouldKeepAwake({ started: true, enabled: true, keepAwake: true }), true);
});

test('error 与 connecting 交替不会重置计时，参数非法直接报错', () => {
  let time = 0;
  const keeper = createRemoteKeepAwake({ now: () => time });
  keeper.onStatus(true, 'connecting');
  time += 6 * 60 * 1000;
  keeper.onStatus(true, 'error');
  time += 5 * 60 * 1000;
  assert.equal(keeper.unreachable(), true, '失败状态连续累计 11 分钟');
  assert.throws(() => createRemoteKeepAwake({ downMs: 0 }));
});
