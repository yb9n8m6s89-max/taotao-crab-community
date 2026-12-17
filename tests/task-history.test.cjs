'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {merge}=require('../src/renderer/task-history');
test('voice handoff user turn is not duplicated when its CLI history arrived while restoring',()=>{
  const history=[{type:'user',uuid:'voice-id',history:true,message:{content:'plan'}}];
  assert.deepEqual(merge(history,[{type:'app_voice_user',uuid:'voice-id',text:'plan'}]),history);
});
test('C3 restored history and buffered live events display completed messages only once',()=>{
  const history=[{type:'user',uuid:'u',history:true,message:{content:'question'}},{type:'assistant',history:true,message:{id:'a',content:[]}}];
  const live=[{type:'stream_event',event:{type:'content_block_delta',delta:{text:'duplicate'}}},{type:'assistant',message:{id:'a',content:[]}},{type:'user',uuid:'u',message:{content:'question'}},{type:'result',uuid:'result'}];
  assert.deepEqual(merge(history,live),[...history,live[3]]);
});
test('C3 restoration retains a new stream and later completion in arrival order',()=>{
  const history=[{type:'user',uuid:'old',history:true,message:{content:'old'}}];
  const live=[{type:'stream_event',event:{type:'message_start',message:{id:'new'}}},{type:'stream_event',event:{type:'content_block_delta',delta:{text:'new'}}},{type:'assistant',message:{id:'new',content:[]}},{type:'result'}];
  assert.deepEqual(merge(history,live),[...history,...live]);
});
test('C3 restoration suppresses buffered stream deltas already included in persisted answer',()=>{
  const history=[{type:'assistant',history:true,message:{id:'done',content:[]}}];
  const live=[{type:'stream_event',event:{type:'message_start',message:{id:'done'}}},{type:'stream_event',event:{type:'content_block_delta',delta:{text:'duplicate'}}},{type:'stream_event',event:{type:'message_stop'}},{type:'control_request',request_id:'p',request:{}}];
  assert.deepEqual(merge(history,live),[...history,live[3]]);
});
