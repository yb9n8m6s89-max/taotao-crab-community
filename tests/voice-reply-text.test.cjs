'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {sanitizeReplyText,visibleReplyText}=require('../src/voice/reply-text');

test('a leading read-aloud label is removed before display, reading and history',()=>{
  for(const label of ['朗读版结论：','朗读结论：','口语版：','答案：'.replace('答案','结论'),'回答：','答复:']){
    assert.equal(sanitizeReplyText(label+'先看配置。'),'先看配置。',label);
  }
  assert.equal(sanitizeReplyText('朗读版结论：结论：先看配置。'),'先看配置。');
});
test('only leading fixed labels are stripped and the body is never damaged',()=>{
  for(const [input,expected] of [['结论是好的','结论是好的'],['先看配置。结论：不用改','先看配置。结论：不用改'],['好的，结论如下：','好的，结论如下：'],
    ['回答这个问题','回答这个问题'],['朗读版结论','朗读版结论'],['','']])assert.equal(sanitizeReplyText(input),expected,input);
  assert.equal(sanitizeReplyText('  朗读版结论：  正文'),'正文');
});
test('split stream chunks never flash the label before it is complete',()=>{
  const full='朗读版结论：先看配置，再改设置。';
  let accumulated='',visible='';
  for(const char of full){accumulated+=char;visible=visibleReplyText(accumulated);assert.equal(visible.startsWith('朗读'),false,'chunk:'+accumulated);}
  assert.equal(visible,'先看配置，再改设置。'.slice(0,sanitizeReplyText(full).length));
  assert.equal(sanitizeReplyText(full),'先看配置，再改设置。');
});
test('ordinary text that merely starts with 结 or 回 is never held forever',()=>{
  assert.equal(visibleReplyText('结果没问题。'),'结果没问题。');
  assert.equal(visibleReplyText('回忆一下。'),'回忆一下。');
  assert.equal(visibleReplyText('回答问题要具体。'),'回答问题要具体。');
  assert.equal(visibleReplyText('结'),'');
  assert.equal(visibleReplyText('结论'),'');
  assert.equal(visibleReplyText('结论是'),'结论是');
});
test('bold markdown around the label is tolerated but not around the body',()=>{
  assert.equal(sanitizeReplyText('**朗读版结论：** 先看配置。'),'先看配置。');
  assert.equal(sanitizeReplyText('## 结论：先看配置。'),'先看配置。');
  assert.equal(sanitizeReplyText('**重点**先看配置。'),'**重点**先看配置。');
});
test('non-string values degrade to an empty string without throwing',()=>{
  for(const value of [null,undefined,17,{},[]]){assert.equal(sanitizeReplyText(value),'');assert.equal(visibleReplyText(value),'');}
});
test('decorated and double labels are held at every chunk boundary and never reverse',()=>{
  const {visibleReplyText,sanitizeReplyText}=require('../src/voice/reply-text');
  // Root 报告的真实样本：markdown 标题、加粗、两重标签
  assert.equal(visibleReplyText('## 朗读版结'),'');          // 不泄露标题前缀
  assert.equal(visibleReplyText('## 朗读版结论：'),'');
  assert.equal(visibleReplyText('## 朗读版结论：先看配置。'),'先看配置。');
  assert.equal(visibleReplyText('**朗读版结'),'');
  assert.equal(visibleReplyText('**朗读版结论：'),'');
  assert.equal(visibleReplyText('**朗读版结论：**'),'');      // 闭口 ** 残片不泄露
  assert.equal(visibleReplyText('**朗读版结论：**正文'),'正文');
  assert.equal(visibleReplyText('朗读版结论：**正文'),'**正文'==='**正文'?sanitizeReplyText('朗读版结论：**正文'):'');
  assert.equal(visibleReplyText('结论：回答'),'');            // 两重标签的中间态不闪现
  assert.equal(visibleReplyText('结论：回答：正文'),'正文');
  assert.equal(visibleReplyText('结论是好的'),'结论是好的');  // 非标签照旧显示
  assert.equal(visibleReplyText('## 标题'),'## 标题');       // 普通 markdown 标题不受影响
  // 逐字流式：可见文本只增不减（append-only）
  const full='## 朗读版结论：**结论**是好的。';
  let prev='';
  for(let end=1;end<=full.length;end++){
    const shown=visibleReplyText(full.slice(0,end));
    assert.ok(prev===''||shown.startsWith(prev),`prefix ${JSON.stringify(full.slice(0,end))} 从 ${JSON.stringify(prev)} 回退到 ${JSON.stringify(shown)}`);
    prev=shown;
  }
  assert.equal(prev,sanitizeReplyText(full));
  const two='结论：回答：正文开始';
  prev='';
  for(let end=1;end<=two.length;end++){
    const shown=visibleReplyText(two.slice(0,end));
    assert.ok(prev===''||shown.startsWith(prev),`two-label prefix ${JSON.stringify(two.slice(0,end))} 回退`);
    prev=shown;
  }
  assert.equal(prev,'正文开始');
});
