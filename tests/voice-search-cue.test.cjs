'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createSearchCue}=require('../src/voice/search-cue');
test('only the correct owner and request can acknowledge a cue',async()=>{
  const cue=createSearchCue({timeoutMs:1000});let finished=false;
  const pending=cue.begin('desktop:1','first').then(()=>{finished=true;});
  assert.equal(cue.ack('desktop:2','first'),false);assert.equal(cue.ack('desktop:1','other'),false);
  await Promise.resolve();assert.equal(finished,false);assert.equal(cue.ack('desktop:1','first'),true);await pending;
  assert.equal(cue.ack('desktop:1','first'),false);
});
test('a silent or closed renderer cannot indefinitely block a search',async()=>{
  const cue=createSearchCue({timeoutMs:20});await cue.begin('desktop:1','first');
  const abort=new AbortController(),promise=cue.begin('desktop:1','second',abort.signal);abort.abort();await promise;
});
