'use strict';
const test=require('node:test'),assert=require('node:assert/strict');const {EventEmitter}=require('node:events');
const {createIdleTracker,waitUntilIdle}=require('../scripts/wait-idle');
test('B10 idle clock requires online, complete, fresh state and resets on offline or stale data',()=>{
  const tracker=createIdleTracker({idleMs:30,freshMs:15});
  tracker.observe({t:'state',complete:true,updatedAt:100,convs:[]},100);assert.equal(tracker.ready(140),false);
  tracker.observe({t:'agent',online:true},140);
  tracker.observe({t:'state',complete:false,updatedAt:140,convs:[]},140);assert.equal(tracker.ready(145),false);
  tracker.observe({t:'state',complete:true,updatedAt:150,convs:[]},150);assert.equal(tracker.ready(170),false);
  tracker.observe({t:'state',complete:true,updatedAt:170,convs:[]},170);assert.equal(tracker.ready(185),false);
  tracker.observe({t:'state',complete:true,updatedAt:180,convs:[]},180);tracker.observe({t:'state',complete:true,updatedAt:195,convs:[]},195);assert.equal(tracker.ready(201),true);
  tracker.observe({t:'agent',online:false},202);assert.equal(tracker.ready(203),false);
});
for(const disconnect of [false,true])test('B10 wait-idle logs out its test session after '+(disconnect?'disconnect':'success'),async()=>{
  const requests=[];
  const fetchImpl=async(url)=>{requests.push(url);return new Response('{}',{status:200,headers:{'set-cookie':'tt_session=fixture; HttpOnly'}});};
  class Socket extends EventEmitter{
    constructor(){super();queueMicrotask(()=>{this.emit('message',Buffer.from(JSON.stringify({t:'agent',online:true})));this.emit('message',Buffer.from(JSON.stringify({t:'state',complete:true,updatedAt:Date.now(),convs:[]})));if(disconnect)this.emit('close');});}
    close(){} terminate(){}
  }
  const run=waitUntilIdle({base:'https://fixture.invalid/tt',password:'fixture-only',fetchImpl,WebSocketImpl:Socket,idleMs:5,tickMs:2,timeoutMs:100,log:()=>{}});
  if(disconnect)await assert.rejects(run,/断开/);else await run;
  assert.deepEqual(requests,['https://fixture.invalid/tt/api/login','https://fixture.invalid/tt/api/logout']);
});
