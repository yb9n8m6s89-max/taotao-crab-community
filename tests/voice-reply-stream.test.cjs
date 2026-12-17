'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const file=path.resolve(__dirname,'../src/renderer/voice-reply-stream.js'),web=path.resolve(__dirname,'../remote/web/voice-reply-stream.js');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
function fixture(options={}){assert.ok(fs.existsSync(file),'shared reply stream must exist');const spoken=[],stream=require(file).create({onSentence:async text=>spoken.push(text),...options});return {stream,spoken};}
test('the shared browser and Node module have the same behavior without DOM or audio dependencies',async()=>{
  fixture();assert.equal(fs.readFileSync(file,'utf8'),fs.readFileSync(web,'utf8'));const context={window:{}};vm.runInNewContext(fs.readFileSync(web,'utf8'),context);const heard=[],stream=context.window.VoiceReplyStream.create({onSentence:async text=>heard.push(text)});stream.push('第一句。');await stream.finish('第一句。最后一段');assert.deepEqual(heard,['第一句。','最后一段']);
});
test('a complete ordinary Chinese sentence starts before final text and playback stays serial',async()=>{
  const first=deferred(),heard=[];let running=0,maxRunning=0;const {stream}=fixture({onSentence:async text=>{running++;maxRunning=Math.max(maxRunning,running);heard.push(text);if(heard.length===1)await first.promise;running--;}});
  stream.push('先检查配置。');await tick();assert.deepEqual(heard,['先检查配置。']);stream.push('先检查配置。然后查看结果！尾部');let finished=false;const result=stream.finish('先检查配置。然后查看结果！尾部').then(()=>finished=true);await tick();assert.equal(finished,false);assert.equal(heard.length,1);first.resolve();await result;assert.deepEqual(heard,['先检查配置。','然后查看结果！','尾部']);assert.equal(maxRunning,1);
});
test('repeated cumulative prefixes and repeated finish never replay completed sentences',async()=>{
  const {stream,spoken}=fixture();stream.push('你好。');stream.push('你好。');stream.push('你好。世界');await stream.finish('你好。世界。');await stream.finish('你好。世界。');assert.deepEqual(spoken,['你好。','世界。']);
});
test('ambiguous ASCII punctuation cannot split a filename or path into spoken fragments',async()=>{
  for(const text of ['请查看 config.json 文件。','请查看 src/private.txt。','路径：/tmp/private。','路径：C:\\private\\file。','打开 ../private。']){
    const {stream,spoken}=fixture();let cumulative='';for(const char of text){cumulative+=char;stream.push(cumulative);}await stream.finish(text+'\n安全结论。');assert.deepEqual(spoken,['安全结论。']);
  }
});
test('the whole physical line remains subject to path filtering after an early safe sentence',async()=>{
  const {stream,spoken}=fixture();stream.push('先检查配置。');await tick();await stream.finish('先检查配置。文件 src/private.txt 不应朗读。\n安全的第二行。');assert.deepEqual(spoken,['先检查配置。','安全的第二行。']);
});
test('chunk-split code fences stay suppressed including unmatched and longer delimiters',async()=>{
  for(const fence of ['```','~~~','````']){
    const {stream,spoken}=fixture();const text='普通说明。\n'+fence+'js\n秘密代码。\n'+(fence==='````'?'```\n仍是秘密。\n':'')+fence+'\n安全结论。\n```\n未关闭代码。';let cumulative='';for(const char of text){cumulative+=char;stream.push(cumulative);}await stream.finish(text);assert.deepEqual(spoken,['普通说明。','安全结论。']);
  }
});
test('fenced code only closes on a standalone physical line with at most three spaces',async()=>{
  for(const marker of ['```','~~~']){
    const {stream,spoken}=fixture();
    const text=marker+'js\nconst marker = "'+marker+'";不应朗读的代码。\n    '+marker+'\n仍是缩进内的代码。\n'+marker+'不是闭围栏\n仍是代码。\n   '+marker+'\t\n安全结论。';
    let cumulative='';for(const char of text){cumulative+=char;stream.push(cumulative);}await stream.finish(text);
    assert.deepEqual(spoken,['安全结论。']);
  }
});
test('inline code and markdown links retain their state across chunks and line breaks',async()=>{
  const {stream,spoken}=fixture();const text='开始`不应朗读。\n仍是代码`结束。\n[秘密标签。\n另一行](https://example.invalid/private)\n下一句。';let cumulative='';for(const char of text){cumulative+=char;stream.push(cumulative);}await stream.finish(text);assert.deepEqual(spoken,['开始','结束。','下一句。']);
});
test('indented code and tables are filtered before sentence splitting',async()=>{
  const {stream,spoken}=fixture();await stream.finish('    缩进代码。\n\t另一种代码！\n| 秘密 | 内容 |\n# 安全结论。\n1. 保留这段说明。');assert.deepEqual(spoken,['安全结论。','保留这段说明。']);
});
test('ordinary English waits for a safe line boundary and only the final tail is added',async()=>{
  const {stream,spoken}=fixture();stream.push('Read this sentence.');await tick();assert.deepEqual(spoken,[]);stream.push('Read this sentence.\n最后');await tick();assert.deepEqual(spoken,['Read this sentence.']);await stream.finish('Read this sentence.\n最后一段');assert.deepEqual(spoken,['Read this sentence.','最后一段']);
});
test('non-append revisions fail closed and discard queued speech',async()=>{
  const first=deferred(),heard=[];const {stream}=fixture({onSentence:async text=>{heard.push(text);await first.promise;}});stream.push('已经开始。后续未播放。');await tick();assert.throws(()=>stream.push('修改原来答案。'),e=>e.code==='VOICE_REPLY_REVISED');await assert.rejects(stream.finish('修改原来答案。'),e=>e.code==='VOICE_REPLY_REVISED');first.resolve();await tick();assert.deepEqual(heard,['已经开始。']);
});
test('invalid text and the 16000-character limit reject without retaining queued speech',async()=>{
  for(const value of [null,{},'有\0空字符','字'.repeat(16001)]){const {stream,spoken}=fixture();assert.throws(()=>stream.push(value),e=>e.code==='VOICE_REPLY_INVALID');await assert.rejects(stream.finish('正常文本'),e=>e.code==='VOICE_REPLY_INVALID');assert.deepEqual(spoken,[]);}
  const {stream}=fixture();await stream.finish('字'.repeat(16000));
});
test('cancel immediately settles finish even if the external playback callback is still pending',async()=>{
  const playing=deferred(),heard=[];const {stream}=fixture({onSentence:async text=>{heard.push(text);await playing.promise;}});stream.push('正在播放。后续句子。');await tick();const done=stream.finish('正在播放。后续句子。');stream.cancel();await assert.rejects(done,e=>e.code==='VOICE_REPLY_CANCELLED');stream.cancel();assert.equal(stream.push('迟到结果。'),false);playing.resolve();await tick();assert.deepEqual(heard,['正在播放。']);
});
test('expired identity prevents playback and a throwing identity check is safely contained',async()=>{
  for(const isCurrent of [()=>false,()=>{throw Error('private identity detail');}]){const {stream,spoken}=fixture({isCurrent});stream.push('不应该播放。');await assert.rejects(stream.finish('不应该播放。'),e=>e.code==='VOICE_REPLY_CANCELLED'&&!/private/.test(e.message));assert.deepEqual(spoken,[]);}
});
test('asynchronous playback failure is caught before finish is called and never leaks raw errors',async()=>{
  const unhandled=[],listener=e=>unhandled.push(e);process.on('unhandledRejection',listener);
  try{const {stream}=fixture({onSentence:async()=>{throw Error('private upstream detail');}});stream.push('第一句。后续句子。');await tick();await tick();assert.deepEqual(unhandled,[]);await assert.rejects(stream.finish('第一句。后续句子。'),e=>e.code==='VOICE_REPLY_FAILED'&&!/private/.test(e.message));}finally{process.removeListener('unhandledRejection',listener);}
});
test('synchronous callback failure and reentrant cancellation stop the rest of the queue',async()=>{
  const failed=fixture({onSentence:()=>{throw Error('private');}});failed.stream.push('一句。二句。');await assert.rejects(failed.stream.finish('一句。二句。'),e=>e.code==='VOICE_REPLY_FAILED');
  let stream;const heard=[];({stream}=fixture({onSentence:text=>{heard.push(text);stream.cancel();}}));stream.push('一句。二句。');await assert.rejects(stream.finish('一句。二句。'),e=>e.code==='VOICE_REPLY_CANCELLED');assert.deepEqual(heard,['一句。']);
});
test('long replies retain the existing 600-character speech budget without chopping sentences',async()=>{
  const {stream,spoken}=fixture(),sentence='字'.repeat(299)+'。';await stream.finish(sentence+sentence+'不再朗读。');assert.deepEqual(spoken,[sentence,sentence]);const long=fixture();await long.stream.finish('字'.repeat(601)+'。');assert.deepEqual(long.spoken,[]);
});
test('a sentence arriving while the previous pump settles starts without waiting for finish',async()=>{
  for(let gap=0;gap<12;gap++){
    const spoken=[];let stream;
    ({stream}=fixture({onSentence:text=>{spoken.push(text);if(spoken.length===1){let later=Promise.resolve();for(let n=0;n<gap;n++)later=later.then(()=>{});later.then(()=>stream.push('第一句。第二句。'));}}}));
    stream.push('第一句。');await tick();assert.deepEqual(spoken,['第一句。','第二句。'],'microtask gap '+gap);await stream.finish('第一句。第二句。');
  }
});
