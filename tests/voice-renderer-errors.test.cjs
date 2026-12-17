'use strict';
// 10.4 渲染进程错误隐私：日志只含常量 RENDERER_ERROR 与白名单一方源位置；
// 消息/来源里的密钥、语音内容、路径、URL、编码换行等绝不出现。
const test=require('node:test'),assert=require('node:assert/strict');
const {createRendererErrorLogger}=require('../src/voice/renderer-errors');

function capture(){
  const lines=[];
  return {lines,logger:createRendererErrorLogger({write:line=>lines.push(line)})};
}

test('error-level console messages log only the fixed code and an allowlisted first-party location',()=>{
  const {lines,logger}=capture();
  const message='Uncaught Error: 语音转写内容 桃桃的合成密钥 synthetic-secret\n    at file:///Users/taotao/Private/notes.js?token=abc:1:2';
  const logged=logger({level:'error',message,sourceId:'file:///Volumes/x/Claude/app/src/renderer/voice-panel.js?cache=1',lineNumber:42});
  assert.equal(logged,true);
  assert.deepEqual(lines,['[界面] RENDERER_ERROR voice-panel.js:42']);
  const all=lines.join('\n');
  assert.doesNotMatch(all,/synthetic|桃桃|Uncaught|token|private|Volumes|http|\/|\?|VOICE_/m);
});

test('message text never reaches the log, including VOICE-shaped secrets and user words',()=>{
  const {lines,logger}=capture();
  for(const message of [
    'VOICE_THIS_IS_A_SECRET',
    'VOICE_MYSECRETTOKEN failed',
    'Error: 密钥 SYNTHETIC-KEY-123 泄漏尝试',
    '转写原文：今天中午吃什么？\n第二行',
    'user words in ASCII must not appear',
    'https://evil.example/?secret=1 failed',
    'a\nb\r\nc',
    'file:///etc/passwd 加载失败',
  ]){
    logger({level:'error',message,sourceId:'file:///app/src/renderer/renderer.js',lineNumber:3});
    assert.equal(lines.at(-1),'[界面] RENDERER_ERROR',message); // 非白名单源：无位置，正文绝不出现
  }
});

test('source location only for allowlisted first-party file sources',()=>{
  const {lines,logger}=capture();
  logger({level:'error',message:'x',sourceId:'https://host/PRIVATE_TOKEN.js?auth=secret',lineNumber:5});
  logger({level:'error',message:'x',sourceId:'file:///Users/taotao/MYSECRETTOKEN.js',lineNumber:6});
  logger({level:'error',message:'x',sourceId:'file:///a/not-first-party.js',lineNumber:7});
  logger({level:'error',message:'x',sourceId:'',lineNumber:8});
  logger({level:'error',message:'x',lineNumber:9});
  assert.deepEqual(lines,['[界面] RENDERER_ERROR','[界面] RENDERER_ERROR','[界面] RENDERER_ERROR','[界面] RENDERER_ERROR','[界面] RENDERER_ERROR']);
  const all=lines.join('\n');
  assert.doesNotMatch(all,/PRIVATE_TOKEN|MYSECRETTOKEN|auth|not-first-party|taotao|Users/);
  // 白名单内的一方源照常给出基名
  logger({level:'error',message:'x',sourceId:'file:///app/src/renderer/voice-panel.js',lineNumber:42});
  logger({level:'error',message:'x',sourceId:'file:///app/src/renderer/voice-panel.js?ver=2',lineNumber:43});
  logger({level:'error',message:'x',sourceId:'file:///a/%76oice-panel.js',lineNumber:44});
  assert.deepEqual(lines.slice(5),['[界面] RENDERER_ERROR voice-panel.js:42','[界面] RENDERER_ERROR voice-panel.js:43','[界面] RENDERER_ERROR voice-panel.js:44']);
});

test('URI-encoded newline and traversal tricks in source never leak raw fields',()=>{
  const {lines,logger}=capture();
  logger({level:'error',message:'x',sourceId:'file:///a/voice-panel.js%0Aevil',lineNumber:5});
  logger({level:'error',message:'x',sourceId:'file:///a/voice-panel.js?%0Ax',lineNumber:6}); // 查询串整体丢弃，基名本身干净
  logger({level:'error',message:'x',sourceId:'file:///a/bad%2F%2E%2E/voice-panel.js',lineNumber:7});
  assert.deepEqual(lines,['[界面] RENDERER_ERROR','[界面] RENDERER_ERROR voice-panel.js:6','[界面] RENDERER_ERROR voice-panel.js:7']);
  assert.ok(lines.every(line=>!line.includes('\n')&&!line.includes('evil')));
});

test('line numbers are bounded positive integers only',()=>{
  const {lines,logger}=capture();
  for(const lineNumber of [0,-3,NaN,'3',1e13,Number.MAX_SAFE_INTEGER+1,1.5])logger({level:'error',message:'x',sourceId:'file:///a/app.js',lineNumber});
  assert.ok(lines.every(line=>line==='[界面] RENDERER_ERROR app.js'));
  logger({level:'error',message:'x',sourceId:'file:///a/app.js',lineNumber:1});
  logger({level:'error',message:'x',sourceId:'file:///a/app.js',lineNumber:10000000});
  assert.deepEqual(lines.slice(-2),['[界面] RENDERER_ERROR app.js:1','[界面] RENDERER_ERROR app.js:10000000']);
});

test('non-error levels, non-objects and malformed events log nothing',()=>{
  const {lines,logger}=capture();
  for(const event of [
    {level:'warning',message:'synthetic-secret',sourceId:'a.js',lineNumber:1},
    {level:'info',message:'synthetic-secret'},
    {level:'verbose',message:'synthetic-secret'},
    {level:'log',message:'synthetic-secret'},
    null,undefined,'error',42,
    {},
  ])assert.equal(logger(event),false);
  assert.deepEqual(lines,[]);
});

test('write failures cannot crash the caller and the logger validates its wiring',()=>{
  const logger=createRendererErrorLogger({write:()=>{throw new Error('sink down');}});
  assert.equal(logger({level:'error',message:'x',sourceId:'app.js',lineNumber:1}),false);
  assert.throws(()=>createRendererErrorLogger({write:'nope'}));
});
