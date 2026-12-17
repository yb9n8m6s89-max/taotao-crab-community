'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {describeVoiceError,createVoiceErrorReporter,formatVoiceErrorLine}=require('../src/voice/error-report');

test('every failed step yields time, step and code without reply text or keys',()=>{
  const error=Object.assign(new Error('upstream said: key=sk-private /Users/private/plan.md'),{code:'VOICE_CHAT_FAILED'});
  const record=describeVoiceError('chat',error,1700000000000);
  assert.deepEqual(record,{time:1700000000000,step:'chat',code:'VOICE_CHAT_FAILED',message:'聊天模型没有响应，请检查网络或换一个模型',retry:true});
  assert.doesNotMatch(JSON.stringify(record),/sk-private|private\/plan|upstream/);
});
test('each step keeps its own name and unknown steps or codes fall back safely',()=>{
  for(const step of ['asr','chat','speech','summarize','handoff','permission'])assert.equal(describeVoiceError(step,null,1).step,step);
  const unknown=describeVoiceError('nonsense',{code:'ENOENT'},2);
  assert.equal(unknown.step,'chat');assert.equal(unknown.code,'VOICE_INTERNAL');assert.equal(unknown.retry,false);
  assert.equal(describeVoiceError('chat',{code:'VOICE_HANDOFF_UNKNOWN'},3).retry,false);
  assert.equal(describeVoiceError('handoff',{code:'VOICE_HANDOFF_UNKNOWN'},3).retry,false);
});
test('an unknown handoff is never marked retryable, retryable failures are',()=>{
  for(const code of ['VOICE_CHAT_FAILED','VOICE_INPUT_LIMIT','VOICE_HANDOFF_STORAGE','VOICE_DESTINATION_BUSY','VOICE_DESTINATION_UNAVAILABLE','VOICE_PLAN_UNAVAILABLE'])
    assert.equal(describeVoiceError('chat',{code},1).retry,true,code);
  for(const code of ['VOICE_HANDOFF_UNKNOWN','VOICE_EXECUTION_UNKNOWN','VOICE_EXECUTION_POLICY','VOICE_CANCELLED','VOICE_EXECUTION_UNSUPPORTED','VOICE_PLAN_CHANGED'])
    assert.equal(describeVoiceError('handoff',{code},1).retry,false,code);
});
test('the reporter hands main one line that contains no content',()=>{
  const lines=[],records=[],reporter=createVoiceErrorReporter({now:()=>9,onError:(record,line)=>{records.push(record);lines.push(line);}});
  const record=reporter.report('summarize',Object.assign(new Error('private body'),{code:'VOICE_CHAT_FAILED'}));
  assert.equal(records.length,1);assert.equal(lines.length,1);
  assert.match(lines[0],/^语音错误 /);assert.match(lines[0],/step=summarize/);assert.match(lines[0],/code=VOICE_CHAT_FAILED/);assert.doesNotMatch(lines[0],/private body/);
  assert.equal(record.message,'聊天模型没有响应，请检查网络或换一个模型');
  assert.equal(formatVoiceErrorLine(record),lines[0]);
});
test('a broken logger can never break voice and untrusted getters cannot leak',()=>{
  const reporter=createVoiceErrorReporter({now:()=>1,onError:()=>{throw Error('logger down');}});
  assert.equal(reporter.report('chat',{code:'VOICE_CHAT_FAILED'}).code,'VOICE_CHAT_FAILED');
  const trap=Object.defineProperty({},'code',{get(){throw Error('private getter');}});
  const record=createVoiceErrorReporter({now:()=>2}).report('chat',trap);
  assert.equal(record.code,'VOICE_INTERNAL');assert.equal(record.time,2);
  assert.throws(()=>createVoiceErrorReporter({onError:'not a function'}));
});
