'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {classifyHandoff,classifyDestinationReply,requiresIntentReview}=require('../src/voice/handoff-intent');

test('11.1 ordinary words containing 别 do not negate a handoff; actual negation still does',()=>{
  for(const text of ['特别好，交给Claude去做','识别好了发给Claude执行吧','级别确定后交给Claude去做','区别清楚交给Claude去做','告别之后交给Claude去做'])assert.deepEqual(classifyHandoff(text),{target:'claude'},text);
  for(const text of ['我们别发给Claude','你别去交给Claude','我们别再交给Claude','大家别让Claude执行'])assert.equal(classifyHandoff(text),null,text);
});

test('ordinary spoken requests reach Claude/Codex without an exact command phrase',()=>{
  const cases=[
    ['我们讨论的这个方案不错，能不能发给 Claude 让他去执行','claude'],
    ['就按这个做吧，交给 Claude','claude'],
    ['帮我发给cloud的去执行','claude'],
    ['帮我发给clouded去执行','claude'],
    ['这个让 cloud code 去做吧','claude'],
    ['请把这个方案交给克劳德去做','claude'],
    ['发给克洛德执行','claude'],
    ['让可劳德去做','claude'],
    ['科劳德来做吧','claude'],
    ['交给科德克斯执行吧','codex'],
    ['帮我发给扣得克斯去执行','codex'],
    ['让 codex 去做','codex']
  ];
  for(const [text,target] of cases)assert.deepEqual(classifyHandoff(text),{target},text);
});
test('negation, quotation, reporting and questions never become a handoff',()=>{
  for(const text of ['不要交给 Claude 去做','别发给 Claude','不用给 Claude 做了','先别交给 Claude','不能交给 Claude 执行','我不想交给 Claude',
    '我们别发给Claude了','别再交给 Claude 了','我不让Claude执行','不许交给 Claude 做','不该交给 Claude 执行',
    '“交给 Claude 去做”','「交给 Codex 去做」','他说交给 Claude 去做','模型说：交给 Claude 去做','克劳德说确定','我觉得交给 Claude 不错',
    '讨论交给 Codex 去做好吗','交给科德克斯可以吗','是不是要交给 Claude','去执行','cloud 是什么','这个方案交给谁'])
    assert.equal(classifyHandoff(text),null,text);
});
test('mid-sentence 别 before a Chinese character is also a negation (10.4)',()=>{
  for(const text of ['我们别发给 Claude 了','大家别交给克劳德','你别让 Codex 执行这个'])assert.equal(classifyHandoff(text),null,text);
  for(const text of ['我们别照这个做','别再让克劳德处理了'])assert.equal(requiresIntentReview(text),false,text);
});
test('polite requests with 能不能 stay positive (regression)',()=>{
  assert.deepEqual(classifyHandoff('能不能发给Claude'),{target:'claude'});
  assert.deepEqual(classifyHandoff('能不能发给 Claude 让他去执行'),{target:'claude'});
  assert.deepEqual(classifyHandoff('可不可以交给 Codex 执行'),{target:'codex'});
});
test('a bare assistant name or a bare execution verb is not a command',()=>{
  for(const text of ['claude','codex','cloud','去执行','执行这个方案','发给','交给'])assert.equal(classifyHandoff(text),null,text);
});
test('non-string, empty and oversized input is ignored instead of throwing',()=>{
  for(const value of [null,undefined,17,{},[],'', '   ', '交给 Claude 去做'.repeat(40)])
    assert.equal(classifyHandoff(value),null,String(value).slice(0,20));
});
test('exact cancel forms survive the negation guard; longer negatives stay null',()=>{
  for(const [text,expected] of [['不要了',{choice:'cancel'}],['不用了',{choice:'cancel'}],['不要了。',{choice:'cancel'}],
    ['不用了，',{choice:'cancel'}],['不要了吧',{choice:'cancel'}],['不执行。',{choice:'cancel'}],['不要了不要了',null],
    ['不要发到桃桃那个对话',null],['先别放到桃桃的那个对话',null],['不用发到桃桃那个对话了',null]])
    assert.deepEqual(classifyDestinationReply(text),expected,text);
});
test('spoken picker answers map to list positions with the new window first',()=>{
  for(const [text,index] of [['新建',0],['新建窗口',0],['第一个',0],['第1个',0],['第一个吧',0],['第二个',1],['第2个',1],['第三个',2],['第十个',9]])assert.deepEqual(classifyDestinationReply(text),{choice:'index',index},text);
  assert.deepEqual(classifyDestinationReply('取消'),{choice:'cancel'});
  assert.deepEqual(classifyDestinationReply('取消吧'),{choice:'cancel'});
  assert.deepEqual(classifyDestinationReply('确定'),{choice:'confirm'});
  assert.deepEqual(classifyDestinationReply('确认。'),{choice:'confirm'});
  for(const text of ['随便','第一个窗口怎么样','第十一个','之后再说','交给 Claude'])assert.equal(classifyDestinationReply(text),null,text);
});
test('only an ambiguous, safe, short action sentence is sent to the model for a yes/no review',()=>{
  for(const text of ['让他去执行','就按这个做吧','这个方案帮我跑一下','接着做吧'])assert.equal(requiresIntentReview(text),true,text);
  for(const text of ['交给 Claude 去做','帮我发给cloud的去执行','不要交给他','“让他去做”','让他去做可以吗','是不是让他去做','今天天气怎么样','执行结果怎么样，我们聊聊这个功能的设计细节和后面的安排吧'])
    assert.equal(requiresIntentReview(text),false,text);
  for(const value of [null,17,'','   '])assert.equal(requiresIntentReview(value),false);
});
