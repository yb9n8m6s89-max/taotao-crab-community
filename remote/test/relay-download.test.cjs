'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {fixture,sleep}=require('./relay-fixture.cjs'),wire=require('../web/transport');
async function setup(t){const f=await fixture(t),agent=await f.connect('agent'),phone=await f.connect('phone',{v2:true});agent.send({t:'hello',capabilities:{binaryDownload:1}});await phone.next(m=>m.t==='hello');phone.send({t:'client_hello',protocol:2,clientId:'6'.repeat(32)});await phone.next(m=>m.t==='client_ready');return {f,agent,phone};}
const inventory=dir=>fs.readdirSync(dir).sort().map(n=>[n,crypto.createHash('sha256').update(fs.readFileSync(path.join(dir,n))).digest('hex')]);
test('relay negotiates binary download, rejects old desktop, and forwards one acknowledged chunk without storage or cache',async t=>{
 const {f,agent,phone}=await setup(t),initial=inventory(f.dir);assert.ok((await phone.next(m=>m.t==='relay')).capabilities.includes('binary-download'));
 phone.send({t:'download',reqId:'dl-1',path:'a.txt',cwd:'/fixture',from:'forged',source:'forged'});const req=await agent.next(m=>m.t==='download');assert.notEqual(req.from,'forged');assert.match(req.source,/^[a-f0-9]{64}$/);
 agent.send({t:'download_ready',to:req.from,reqId:req.reqId,size:3,name:'a.txt',mime:'text/plain',chunkSize:524288});await phone.next(m=>m.t==='download_ready');
 phone.send({t:'download',reqId:'dl-2',path:'b',cwd:'/fixture'});assert.match((await phone.next(m=>m.t==='download_error')).error,/下载/);
 phone.send({t:'download_ack',reqId:req.reqId,seq:-1,received:0});assert.equal((await agent.next(m=>m.t==='download_ack')).seq,-1);
 agent.ws.send(wire.encodeFrame({t:'download_chunk',to:req.from,reqId:req.reqId,seq:0,offset:0,last:true},Uint8Array.of(1,2,3)));assert.equal(wire.decodeFrame((await phone.next(m=>m.binary)).data).payload.length,3);
 phone.send({t:'download_ack',reqId:req.reqId,seq:0,received:3});await agent.next(m=>m.t==='download_ack');agent.send({t:'download_complete',to:req.from,reqId:req.reqId});await phone.next(m=>m.t==='download_complete');
 const fresh=await f.connect('phone',{v2:true});await fresh.next(m=>m.t==='relay');await sleep(20);assert.ok(!fresh.messages.some(m=>m.binary||m.t.startsWith('download_')));assert.deepEqual(inventory(f.dir),initial);
 const old=await f.connect('agent');old.send({t:'hello',name:'old'});await phone.next(m=>m.t==='hello'&&m.name==='old');phone.send({t:'download',reqId:'old',path:'a',cwd:'/fixture'});assert.match((await phone.next(m=>m.t==='download_error')).error,/更新电脑\/中转/);
});
test('relay rejects unacknowledged second chunks and cleans cancellations, phone and desktop disconnects',async t=>{
 const {f,agent,phone}=await setup(t);
 for(const end of ['overrun','cancel','phone-close']){
  phone.send({t:'download',reqId:end,path:'a',cwd:'/fixture'});const req=await agent.next(m=>m.t==='download'&&m.reqId===end);
  if(end==='overrun'){
   agent.send({t:'download_ready',to:req.from,reqId:end,size:524289,name:'a',mime:'application/octet-stream'});await phone.next(m=>m.t==='download_ready');phone.send({t:'download_ack',reqId:end,seq:-1,received:0});await agent.next(m=>m.t==='download_ack');
   const h={t:'download_chunk',to:req.from,reqId:end,seq:0,offset:0,last:false};agent.ws.send(wire.encodeFrame(h,new Uint8Array(524288)));await phone.next(m=>m.binary);agent.ws.send(wire.encodeFrame({...h,seq:1,offset:524288,last:true},Uint8Array.of(1)));
   assert.match((await phone.next(m=>m.t==='download_error')).error,/顺序|确认/);await agent.next(m=>m.t==='download_cancel');
  }else if(end==='cancel'){phone.send({t:'download_cancel',reqId:end});assert.equal((await agent.next(m=>m.t==='download_cancel'&&m.reqId===end)).source,req.source);}
  else{phone.ws.close();const closed=await agent.next(m=>m.t==='download_disconnect');assert.equal(closed.reqId,end);}
 }
 const next=await f.connect('phone',{v2:true});next.send({t:'client_hello',protocol:2,clientId:'7'.repeat(32)});await next.next(m=>m.t==='client_ready');next.send({t:'download',reqId:'desktop-close',path:'a',cwd:'/fixture'});await agent.next(m=>m.t==='download'&&m.reqId==='desktop-close');agent.ws.close();assert.match((await next.next(m=>m.t==='download_error')).error,/断开/);
});
test('real desktop helper, loopback relay and mobile receiver deliver a folder zip end to end',async t=>{
 const {createDownloads,CHUNK}=require('../../src/remote-download'),{createDownloadClient}=require('../web/download-client'),{execFileSync}=require('node:child_process');
 const {f,agent,phone}=await setup(t),root=path.join(f.dir,'desktop-fixture'),work=path.join(root,'work'),data=path.join(root,'data');fs.mkdirSync(work,{recursive:true});fs.mkdirSync(data);fs.mkdirSync(path.join(work,'代码'));fs.writeFileSync(path.join(work,'代码','main.js'),'hello');fs.writeFileSync(path.join(work,'代码','.env'),'fixture-secret');
 const helper=path.join(root,'helper');execFileSync('cc',['-std=c11','-D_DARWIN_C_SOURCE','-O2','-Wall','-Wextra','-Werror','scripts/phone-file-helper.c','-o',helper]);
 const states=[];let chunks=0;
 const desktop=createDownloads({getConfig:()=>({workspaces:[work],currentWorkspace:work}),dataDir:data,helper,send:m=>{agent.send(m);return true;},sendBinary:(h,b)=>{assert.ok(b.length<=CHUNK);chunks++;agent.ws.send(wire.encodeFrame(h,b));return true;}});t.after(()=>desktop.reset());
 agent.ws.on('message',(raw,binary)=>{if(!binary){const m=JSON.parse(raw);if(['download','download_ack','download_cancel'].includes(m.t))desktop.handle(m);else if(m.t==='download_disconnect')desktop.disconnect(m);}});
 const mobile=createDownloadClient({canUse:()=>true,send:m=>{phone.send(m);return true;},onChange:s=>states.push(s)});t.after(()=>mobile.cancel());
 phone.ws.on('message',(raw,binary)=>{if(binary)mobile.receiveBinary(wire.decodeFrame(raw));else mobile.receive(JSON.parse(raw));});
 mobile.start({path:'代码',cwd:work});for(let n=0;n<500&&!states.some(s=>s.status==='ready'||s.status==='failed');n++)await sleep(10);
 const ready=states.at(-1);assert.equal(ready.status,'ready',ready.error);assert.ok(chunks>=1);const saved=path.join(root,'saved.zip');fs.writeFileSync(saved,Buffer.from(await ready.file.arrayBuffer()));const listing=execFileSync('/usr/bin/unzip',['-Z1',saved],{encoding:'utf8'});assert.match(listing,/main.js/);assert.doesNotMatch(listing,/\.env/);assert.deepEqual(fs.readdirSync(path.join(data,'remote-downloads')),[]);
});
test('#14 offline desktop download explains recovery instead of requiring an update',async t=>{
 const f=await fixture(t),phone=await f.connect('phone',{v2:true});phone.send({t:'client_hello',protocol:2,clientId:'9'.repeat(32)});await phone.next(m=>m.t==='client_ready');phone.send({t:'download',reqId:'offline',path:'file.txt',cwd:'/fixture'});const error=(await phone.next(m=>m.t==='download_error'&&m.reqId==='offline')).error;assert.match(error,/电脑不在线.*恢复后再试/);assert.doesNotMatch(error,/更新/);
});
