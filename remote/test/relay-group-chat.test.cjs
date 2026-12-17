'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./relay-fixture.cjs');
const { createRemoteGroupChat } = require('../../src/remote-group-chat');

test('closing a paired phone during a group approval stops the action on the desktop', async t => {
  const relay = await fixture(t);
  const desktop = await relay.connect('agent');
  const phone = await relay.connect('phone', {v2:true});
  phone.send({t:'client_hello',protocol:2,clientId:'1'.repeat(32)});
  await phone.next(m => m.t === 'client_ready');

  const group = {id:'room',name:'test',cwd:'/workspace',members:[]};
  const decision = Promise.withResolvers();
  let writes = 0;
  let signal;
  const groups = createRemoteGroupChat({
    store:{getGroup:()=>group, clearMessages:()=>{writes++;}},runner:{isRunning:()=>false},
    makeRedactor:()=>s=>s,workspace:s=>s,
    confirm:(_operation,_group,_detail,abort) => { signal=abort;return decision.promise; },
  });
  phone.send({t:'desktop_panel',reqId:'fixture-clear',action:'group.clear',payload:{id:group.id}});
  const request = await desktop.next(m => m.reqId === 'fixture-clear');
  const pending = groups.handle('clear',request.payload,()=>{},request);
  assert.equal(signal.aborted,false);

  phone.ws.close();
  const disconnect = await desktop.next(m=>m.t==='voice_disconnect');
  assert.equal(disconnect.from,request.from);
  assert.equal(disconnect.source,request.source);
  groups.disconnect(disconnect);
  decision.resolve(true);
  await assert.rejects(pending,/失效/);
  assert.equal(signal.aborted,true);
  assert.equal(writes,0);
});
