'use strict';
// 18.6 回归：TTS 回声防护。
//   - 长输入（≥6 字）沿用原 overlap 判断；
//   - 短确认词只在开麦与朗读重叠时比对，念完再开麦的确认不受影响；
//   - 短朗读记录不参与长输入的 overlap，避免「确定」误伤包含它的长句。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEchoGuard, wavSeconds, overlap } = require('../src/app-actions/echo');

const wav = (seconds) => {
  const rate = 16000, samples = Math.round(seconds * rate);
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const text = (at, s) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true);
  text(36, 'data'); view.setUint32(40, samples * 2, true);
  return bytes;
};

test('A6：Mac say的4044字节FLLR不计入声音时长，念完29ms后能确认', () => {
  const original=wav(2),padding=new Uint8Array(4052),header=new DataView(padding.buffer);
  padding.set(Buffer.from('FLLR'));header.setUint32(4,4044,true);
  const padded=Buffer.concat([original.subarray(0,36),padding,original.subarray(36)]);
  padded.writeUInt32LE(padded.length-8,4);
  assert.equal(wavSeconds(padded),2);
  const guard=createEchoGuard({now:()=>1000});
  guard.noteSpoken({spokenText:'发送验收收到，确定吗？',bytes:padded});
  assert.equal(guard.isEcho('确定',{micOpenAt:3029}),false);
  assert.equal(guard.isEcho('确定',{micOpenAt:2999}),true,'播放中的尾音仍要拒绝');
});

test('WAV按chunk跳转：奇数填充、非音频尾块不算时长，截断格式拒绝猜测', () => {
  const original=wav(1),junk=Buffer.from([74,85,78,75,1,0,0,0,9,0]);
  const padded=Buffer.concat([original.subarray(0,36),junk,original.subarray(36),junk]);
  padded.writeUInt32LE(padded.length-8,4);
  assert.equal(wavSeconds(padded),1);
  const broken=Buffer.from(original);broken.writeUInt32LE(0xffffffff,40);
  assert.equal(wavSeconds(broken),null);
});

test('A6：念完以后再开的麦，短确认词一律放行；播放中开麦才算回声', () => {
  let time = 1000;
  const guard = createEchoGuard({ now: () => time });
  // 朗读了一段 2 秒、以「确定吗」结尾的问题（短片段也被记录）
  guard.noteSpoken({ spokenText: '要执行「发送消息」，确定吗？', bytes: wav(2) });
  const endAt = 1000 + 2000;
  // 念完 50/200/399ms 后开麦（正常自动开麦时序）：真人说的「确定」必须执行
  for (const gap of [50, 200, 399]) assert.equal(guard.isEcho('确定', { micOpenAt: endAt + gap }), false, 'gap=' + gap);
  // 播放还没结束就开麦（收音与播放重叠）：录到「确定吗」→ 回声忽略
  assert.equal(guard.isEcho('确定吗', { micOpenAt: endAt - 500 }), true);
  assert.equal(guard.isEcho('确定', { micOpenAt: endAt - 500 }), true);
  // 没有开麦时刻：保守放行
  assert.equal(guard.isEcho('确定'), false);
  // 短确认词不在刚念的内容里：放行
  assert.equal(guard.isEcho('取消', { micOpenAt: endAt - 500 }), false);
});

test('长输入沿用 overlap 判断；短记录不参与长输入比对', () => {
  let time = 0;
  const guard = createEchoGuard({ now: () => time });
  // 先记一条短朗读「确定」
  guard.noteSpoken({ spokenText: '确定', bytes: wav(0.5) });
  // 长输入包含「确定」：短记录不参与 overlap → 不是回声
  assert.equal(guard.isEcho('请帮我确定一下明天天气怎么样', { micOpenAt: 1 }), false);
  // 再记一条长朗读：高度重合 → 回声
  guard.noteSpoken({ spokenText: '我要把这份方案发给克劳德去执行了', bytes: wav(3) });
  time += 1000;
  assert.equal(guard.isEcho('把这份方案发给克劳德去执行', { micOpenAt: 1 }), true);
});

test('窗口到期后长输入不再算回声；WAV 时长决定窗口', () => {
  let time = 0;
  const guard = createEchoGuard({ now: () => time });
  guard.noteSpoken({ spokenText: '这是很长的一段朗读内容会被当成回声', bytes: wav(1) });
  time += 2000;
  assert.equal(guard.isEcho('这是很长的一段朗读内容会被当成回声', { micOpenAt: 1 }), true);
  time += 20000; // 窗口=1 秒+6 秒缓冲（至少 8 秒）→ 21 秒后过期
  assert.equal(guard.isEcho('这是很长的一段朗读内容会被当成回声', { micOpenAt: 1 }), false);
});

test('短确认词兜底也有时限：朗读记录过期后不再比对', () => {
  let time = 0;
  const guard = createEchoGuard({ now: () => time });
  guard.noteSpoken({ spokenText: '确定吗', bytes: wav(0.5) });
  time += 60000;
  assert.equal(guard.isEcho('确定吗', { micOpenAt: 100 }), false);
});

test('wavSeconds 与 overlap 保持原行为', () => {
  assert.equal(wavSeconds(wav(2.5)), 2.5);
  assert.equal(wavSeconds(new Uint8Array([1, 2, 3])), null);
  assert.equal(overlap('abc', 'abc'), 1);
  assert.equal(overlap('', 'abc'), 0);
});
