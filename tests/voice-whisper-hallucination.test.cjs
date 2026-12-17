'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {dropHallucination}=require('../src/voice/whisper');
test('Whisper subtitle-credit hallucinations from silence are dropped, real speech is kept',()=>{
  for(const t of ['字幕志愿者 杨茜茜','字幕志愿者 李宗盛','请不吝点赞 订阅 转发 打赏支持明镜与点点栏目','谢谢观看'])assert.equal(dropHallucination(t),'');
  assert.equal(dropHallucination('帮我查天气 字幕志愿者 李宗盛'),'帮我查天气');
  assert.equal(dropHallucination('帮我查询一下北京的天气'),'帮我查询一下北京的天气');
  assert.equal(dropHallucination('谢谢观看这个方案以后再改'),'谢谢观看这个方案以后再改');
});
