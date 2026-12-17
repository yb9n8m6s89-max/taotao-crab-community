'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const {fixture,WebSocket}=require('./relay-fixture.cjs'),codec=require('../web/transport');
const clientId='1'.repeat(32);
async function ready(phone,id=clientId){phone.send({t:'client_hello',protocol:2,clientId:id});return phone.next(m=>m.t==='client_ready');}
test('D14 relay announces support, fixes device identity across reconnects and separates same-cookie tabs',async t=>{
 const f=await fixture(t),agent=await f.connect('agent'),p=await f.connect('phone',{v2:true});
 assert.equal(p.ws.protocol,'tt-v2');assert.equal((await p.next(m=>m.t==='relay')).protocol,2);await ready(p);
 p.send({t:'open',reqId:'one',source:'forged',from:'forged'});const first=await agent.next(m=>m.reqId==='one');
 const expected=crypto.createHmac('sha256',f.sha(f.token)).update(JSON.stringify([f.sha(f.cookies[0]),clientId])).digest('hex');
 assert.equal(first.source,expected);assert.match(first.from,/^p/);assert.notEqual(first.from,'forged');
 const closed=new Promise(r=>p.ws.once('close',r));p.ws.close();await closed;
 const second=await f.connect('phone',{v2:true});await ready(second);second.send({t:'open',reqId:'two'});const repeat=await agent.next(m=>m.reqId==='two');
 assert.equal(repeat.source,first.source);assert.notEqual(repeat.from,first.from);
 const tab=await f.connect('phone',{v2:true});await ready(tab,'2'.repeat(32));tab.send({t:'open',reqId:'other'});assert.notEqual((await agent.next(m=>m.reqId==='other')).source,first.source);
 assert.ok([...second.messages,...tab.messages].every(m=>!Object.hasOwn(m,'source')));
});
test('D14 only handshaken v2 phones can forward binary, routing is rebuilt and payload stays exact',async t=>{
 const f=await fixture(t),agent=await f.connect('agent'),p=await f.connect('phone',{v2:true});await ready(p);
 const payload=crypto.randomBytes(524288);p.ws.send(codec.encodeFrame({t:'upload',id:'test-upload',reqId:'binary',source:'evil',from:'evil',seq:0,offset:0,last:true},payload));
 const received=codec.decodeFrame((await agent.next(m=>m.binary)).data);assert.deepEqual(Buffer.from(received.payload),payload);assert.match(received.header.source,/^[a-f0-9]{64}$/);assert.notEqual(received.header.from,'evil');
 const raw=await f.connect('phone',{v2:true});const closed=new Promise(r=>raw.ws.once('close',(code)=>r(code)));raw.ws.send(codec.encodeFrame({t:'upload'},new Uint8Array()));assert.equal(await closed,1008);
});
test('D14 a v2 client cannot change identity and v1 forgery never creates a stable source',async t=>{
 const f=await fixture(t),agent=await f.connect('agent'),p=await f.connect('phone',{v2:true});await ready(p);
 const closed=new Promise(r=>p.ws.once('close',r));p.send({t:'client_hello',protocol:2,clientId:'2'.repeat(32)});await closed;
 const old=await f.connect('phone');old.send({t:'open',reqId:'legacy',source:'a'.repeat(64),from:'evil'});const msg=await agent.next(m=>m.reqId==='legacy');assert.equal(msg.source,undefined);assert.notEqual(msg.from,'evil');
});
test('D14 v2 enforces the fragmented wire cap while legacy 512KiB base64 upload still works',async t=>{
 const f=await fixture(t),agent=await f.connect('agent'),old=await f.connect('phone');
 old.send({t:'upload',reqId:'legacy-block',id:'upload-old',seq:0,size:524288,data:Buffer.alloc(524288).toString('base64'),last:true});assert.equal((await agent.next(m=>m.reqId==='legacy-block')).data.length,699052);
 const p=await f.connect('phone',{v2:true});await ready(p);const closed=new Promise(r=>p.ws.once('close',code=>r(code)));
 p.ws.send(Buffer.alloc(300000),{fin:false});p.ws.send(Buffer.alloc(300000),{fin:true});assert.equal(await closed,1009);
});
test('D14 token rotation cannot change source before the authenticated desktop is replaced',async t=>{
 const f=await fixture(t),agent=await f.connect('agent'),p=await f.connect('phone',{v2:true});await ready(p);
 p.send({t:'open',reqId:'before-rotation'});const before=await agent.next(m=>m.reqId==='before-rotation');
 fs.writeFileSync(path.join(f.dir,'config.json'),JSON.stringify({agentTokenHash:'c'.repeat(64)}));
 p.send({t:'open',reqId:'during-rotation'});assert.equal((await agent.next(m=>m.reqId==='during-rotation')).source,before.source);
 fs.writeFileSync(path.join(f.dir,'config.json'),'null');
 p.send({t:'open',reqId:'bad-config'});assert.equal((await agent.next(m=>m.reqId==='bad-config')).source,before.source);
});
test('D11 public auth context is stable per login, domain-separated, and cannot be supplied by the phone',async t=>{
 const f=await fixture(t),a=await f.connect('phone',{v2:true});
 a.send({t:'client_hello',protocol:2,clientId,authContext:'forged',source:'forged'});const first=await a.next(m=>m.t==='client_ready');
 assert.match(first.authContext||'',/^[a-f0-9]{64}$/);
 const expected=crypto.createHmac('sha256',f.sha(f.token)).update(JSON.stringify(['tt-auth-context-v1',f.sha(f.cookies[0])])).digest('hex');
 assert.ok(first.authContext===expected);assert.equal(first.source,undefined);assert.equal(first.sessionHash,undefined);
 const same=await f.connect('phone',{v2:true});assert.ok((await ready(same,'2'.repeat(32))).authContext===first.authContext);
 const other=await f.connect('phone',{v2:true,cookie:1});assert.ok((await ready(other)).authContext!==first.authContext);
 const agent=await f.connect('agent');a.send({t:'open',reqId:'domain-check'});assert.ok((await agent.next(m=>m.reqId==='domain-check')).source!==first.authContext);
 const stopped=new Promise(r=>a.ws.once('close',r));a.ws.close();await stopped;
 const reconnected=await f.connect('phone',{v2:true});assert.ok((await ready(reconnected)).authContext===first.authContext);
});
