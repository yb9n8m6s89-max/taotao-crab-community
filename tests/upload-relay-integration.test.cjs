'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {fixture,sleep}=require('../remote/test/relay-fixture.cjs');
const {createUploads}=require('../src/remote-upload');
const {createBinaryUploadClient}=require('../remote/web/upload-client');
const wire=require('../remote/web/transport');

test('D13/D14 real relay reconnect resumes middle/final ACK losses and publishes exactly one verified file',async t=>{
 const server=await fixture(t),agent=await server.connect('agent'),root=path.join(server.dir,'desktop-files'),temp=path.join(server.dir,'desktop-partials');
 const context={agentEpoch:'fixture-agent-epoch',opWindow:'fixture-window-id',retryMs:120000};
 const pending=new Map(),blocks=[],sources=new Set();let phone,serial=0,online=false,client,attachment,error,reconnecting=false;
 let lostMiddle=false,lostFinal=false;
 const receiver=createUploads({rootDir:root,tempDir:temp,getOperationContext:()=>context,send:ack=>{
   if((ack.nextSeq===1&&!ack.done&&!lostMiddle)||(ack.done&&!lostFinal)){
     if(ack.done)lostFinal=true;else lostMiddle=true;
     reconnect().catch(e=>error=e);return;
   }
   if(agent.ws.readyState===1)agent.send(ack);
 }});
 t.after(async()=>{if(attachment)client?.cancel(attachment);await receiver.reset();});
 agent.ws.on('message',(raw,binary)=>{
   try{
     const {header,payload}=binary?wire.decodeFrame(raw):{header:JSON.parse(raw.toString())};
     if(!header.t.startsWith('upload'))return;sources.add(header.source);
     if(binary)blocks.push(header.offset);
     Promise.resolve(receiver.handle(header,payload)).catch(e=>error=e);
   }catch(e){error=e;}
 });
 async function connect(){
   phone=await server.connect('phone',{v2:true});
   phone.ws.on('message',(raw,binary)=>{
     if(binary)return;const m=JSON.parse(raw.toString()),entry=pending.get(m.reqId);if(!entry)return;
     pending.delete(m.reqId);clearTimeout(entry.timer);entry.callback(null,m);
   });
   phone.send({t:'client_hello',protocol:2,clientId:'9'.repeat(32)});
   const handshake=await phone.next(m=>m.t==='client_ready');context.authContext=handshake.authContext;online=true;
 }
 async function reconnect(){
   assert.equal(reconnecting,false);reconnecting=true;online=false;client.pause(attachment,'fixture disconnect');
   const closed=new Promise(resolve=>phone.ws.once('close',resolve));phone.ws.terminate();await closed;
   await connect();reconnecting=false;client.resume(attachment);
 }
 function request(type,fields,callback,bytes){
   const reqId='request-'+(++serial),timer=setTimeout(()=>{const entry=pending.get(reqId);if(entry){pending.delete(reqId);entry.callback('fixture timeout');}},3000);timer.unref();pending.set(reqId,{callback,timer});
   if(bytes)phone.ws.send(wire.encodeFrame({...fields,t:type,reqId},bytes));else phone.send({t:type,...fields,reqId});return reqId;
 }
 function cancelRequest(id){const entry=pending.get(id);if(entry){clearTimeout(entry.timer);pending.delete(id);}}
 client=createBinaryUploadClient({canSend:()=>online,context:()=>context,crypto:crypto.webcrypto,onChange:()=>{},cancelRequest,
   request:(type,fields,cb)=>request(type,fields,cb),requestBinary:(header,bytes,cb)=>request('upload',header,cb,bytes)});
 await connect();const bytes=Buffer.alloc(2*524288+7);for(let i=0;i<bytes.length;i++)bytes[i]=i%251;
 const file=new File([bytes],'resume-fixture.bin',{type:'application/octet-stream'});attachment={file,name:file.name,size:file.size,status:'queued'};client.start(attachment);
 for(let i=0;i<1000&&!error&&attachment.status!=='done'&&attachment.status!=='failed';i++)await sleep(10);
 if(error)throw error;assert.equal(attachment.status,'done',attachment.error);
 assert.equal(lostMiddle,true);assert.equal(lostFinal,true);assert.equal(sources.size,1);assert.deepEqual(blocks,[0,524288,1048576]);
 const result=fs.readFileSync(attachment.path);assert.equal(crypto.createHash('sha256').update(result).digest('hex'),crypto.createHash('sha256').update(bytes).digest('hex'));
 assert.deepEqual(fs.readdirSync(path.dirname(attachment.path)),['resume-fixture.bin']);assert.equal(attachment.file,null);
 for(const id of pending.keys())cancelRequest(id);
});
