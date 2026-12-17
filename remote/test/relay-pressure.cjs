'use strict';
// Offline loopback only. Run with an explicit disposable TMPDIR; no file payload is written.
// Default: 30 phones, three concurrent 500 MiB uploads, slow reader, fragments and large history.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {fixture,externalFixture,sleep}=require('./relay-fixture.cjs'),codec=require('../web/transport');
const MiB=1024*1024,option=(name,fallback)=>{const arg=process.argv.find(a=>a.startsWith('--'+name+'='));return arg?Number(arg.split('=')[1]):fallback;};
const megabytes=option('megabytes',500),clientCount=option('clients',30);
const external=process.argv.includes('--external'),ackTimeout=external?120000:15000;
assert.ok(Number.isInteger(megabytes)&&megabytes>=1&&megabytes<=500);
assert.ok(Number.isInteger(clientCount)&&clientCount>=8&&clientCount<=30);
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const diskSnapshot=dir=>Object.fromEntries(fs.readdirSync(dir).sort().map(name=>[name,hash(fs.readFileSync(path.join(dir,name)))]));
async function until(predicate){for(let i=0;i<500;i++){if(predicate())return;await sleep(10);}throw Error('Pressure condition timeout');}
(async()=>{
 const f=external?await externalFixture(JSON.parse(fs.readFileSync(0,'utf8'))):await fixture(null,{probe:true});
 const started=Date.now(),phones=[],progress=new Map(),routes=new Map();
 let transferred=0,generatorPeak=process.memoryUsage().rss,failure;
 const phases=[];
 async function mark(name){
  await sleep(25);const m=f.metrics.at(-1);
  phases.push({name,rssMiB:+(m.memory.rss/MiB).toFixed(2),heapMiB:+(m.memory.heapUsed/MiB).toFixed(2),
   externalMiB:+(m.memory.external/MiB).toFixed(2),arrayBuffersMiB:+(m.memory.arrayBuffers/MiB).toFixed(2),
   receiveBytes:m.budget.rxBytes,sendBytes:m.budget.txBytes});
 }
 const sampler=setInterval(()=>{generatorPeak=Math.max(generatorPeak,process.memoryUsage().rss);},20);
 try {
  const initialFiles=f.remote?null:diskSnapshot(f.dir),agent=await f.connect('agent',{collect:false});
  agent.ws.on('message',(raw,binary)=>{
   try {
    if(!binary){const msg=JSON.parse(raw.toString());if(msg.t==='probe'){routes.set(msg.reqId,msg.from);agent.send({t:'probe_ack',to:msg.from,reqId:msg.reqId});}return;}
    const {header:h,payload}=codec.decodeFrame(raw),old=progress.get(h.id)||{received:0,seq:0,chain:hash(codec.chainStartBytes(megabytes*MiB))};
    assert.equal(h.seq,old.seq);assert.equal(h.offset,old.received);assert.equal(hash(payload),h.chunkHash);
    const chain=hash(codec.chainNextBytes(old.chain,h.offset,payload.length,h.chunkHash));
    if(h.last)assert.equal(chain,h.rootHash);
    const next={received:old.received+payload.length,seq:old.seq+1,chain};progress.set(h.id,next);transferred+=payload.length;
    agent.send({t:'upload_ack',to:h.from,reqId:h.reqId,id:h.id,seq:h.seq,ok:true,received:next.received,nextSeq:next.seq,prefixHash:chain,done:h.last});
   } catch(error){failure=error;}
  });
  for(let i=0;i<clientCount;i++){
   const v2=i<clientCount-2,p=await f.connect('phone',{v2,cookie:Math.floor(i/5)});phones.push(p);
   if(v2){p.send({t:'client_hello',protocol:2,clientId:i.toString(16).padStart(32,'0')});await p.next(m=>m.t==='client_ready');}
   p.send({t:'probe',reqId:'phone-'+i});await p.next(m=>m.t==='probe_ack');
  }
  await mark('connected');
  // Leave two partial messages in the receiver while the normal transfers continue.
  phones.at(-1).ws.send(Buffer.alloc(MiB,32),{binary:false,fin:false});
  phones.at(-2).ws.send(Buffer.alloc(MiB,32),{binary:false,fin:false});
  const slow=phones[clientCount-3];slow.ws._socket.pause();
  const block=Buffer.alloc(codec.MAX_PAYLOAD_BYTES,83),chunkHash=hash(block),size=megabytes*MiB;
  async function upload(index){
   const p=phones[index],id='synthetic-'+index;let chain=hash(codec.chainStartBytes(size));
   for(let offset=0,seq=0;offset<size;offset+=block.length,seq++){
    if(failure)throw failure;
    const part=block.subarray(0,Math.min(block.length,size-offset)),digest=part.length===block.length?chunkHash:hash(part);
    chain=hash(codec.chainNextBytes(chain,offset,part.length,digest));const reqId=id+'-'+seq,last=offset+part.length===size;
    const ack=p.next(m=>m.t==='upload_ack'&&m.reqId===reqId,ackTimeout);
    p.ws.send(codec.encodeFrame({t:'upload',id,reqId,seq,offset,last,chunkHash:digest,...(last?{rootHash:chain}:{})},part));
    const result=await ack;assert.equal(result.ok,true);assert.equal(result.received,offset+part.length);assert.equal(result.prefixHash,chain);
   }
  }
  const transfers=Promise.all([upload(0),upload(1),upload(2)]);
  const largeHistory=phones[3].next(m=>m.reqId==='large-history',ackTimeout).then(m=>assert.equal(m.text.length,19*MiB));
  agent.send({t:'history',to:routes.get('phone-3'),reqId:'large-history',text:'h'.repeat(19*MiB)});
  for(let i=0;i<9;i++){agent.send({t:'history',to:routes.get('phone-'+(clientCount-3)),reqId:'slow-'+i,text:'s'.repeat(4*MiB)});await sleep(10);}
  await transfers;await largeHistory;if(failure)throw failure;
  await mark('uploads-complete-with-two-partial-frames');
  slow.ws.terminate();phones.at(-1).ws.terminate();phones.at(-2).ws.terminate();
  await until(()=>f.metrics.at(-1)?.budget?.rxBytes===0);
  await mark('partial-frames-released');
  // Separate overflow attack: partial legacy frames exceed the global receive budget.
  const offenders=[];
  for(let i=0;i<3;i++){
   const p=await f.connect('phone',{cookie:Math.floor((clientCount-1)/5)});offenders.push(p);
   p.ws.send(Buffer.alloc(9*MiB,32),{binary:false,fin:false});await sleep(25);
  }
  await until(()=>f.metrics.some(m=>m.budget?.rxRejected>0));offenders.forEach(p=>p.ws.terminate());
  await until(()=>f.metrics.at(-1)?.budget?.rxBytes===0 && f.metrics.at(-1)?.budget?.txBytes===0);
  await mark('overflow-attack-released');
  if(f.remote)assert.equal(await f.contentUnchanged(),true,'isolated relay must not persist content');
  else assert.deepEqual(diskSnapshot(f.dir),initialFiles,'relay must not persist transferred content');
  const metrics=f.metrics.filter(m=>m.budget),rss=Math.max(...metrics.map(m=>Math.max(m.memory.rss,m.maxRSS*1024)));
  assert.ok(metrics.every(m=>m.budget.rxBytes>=0&&m.budget.rxBytes<=m.budget.rxLimit&&m.budget.txBytes>=0&&m.budget.txBytes<=m.budget.txLimit));
  assert.equal(transferred,3*size);
  const report={generatorPlatform:process.platform,generatorNode:process.version,externalRelay:external,clients:clientCount,uploads:3,megabytesPerUpload:megabytes,transferredBytes:transferred,
   elapsedMs:Date.now()-started,relayPeakRssMiB:+(rss/MiB).toFixed(2),generatorPeakRssMiB:+(Math.max(generatorPeak,process.resourceUsage().maxRSS*1024)/MiB).toFixed(2),
   relayPeakHeapMiB:+(Math.max(...metrics.map(m=>m.memory.heapUsed))/MiB).toFixed(2),relayPeakExternalMiB:+(Math.max(...metrics.map(m=>m.memory.external))/MiB).toFixed(2),
   relayPeakArrayBuffersMiB:+(Math.max(...metrics.map(m=>m.memory.arrayBuffers))/MiB).toFixed(2),phases,
   receivePeakBytes:Math.max(...metrics.map(m=>m.budget.rxPeak)),sendPeakBytes:Math.max(...metrics.map(m=>m.budget.txPeak)),
   sendMessagePeak:Math.max(...metrics.map(m=>m.budget.txMessagePeak)),receiveRejections:Math.max(...metrics.map(m=>m.budget.rxRejected)),sendRejections:Math.max(...metrics.map(m=>m.budget.txRejected)),
   finalReceiveBytes:metrics.at(-1).budget.rxBytes,finalSendBytes:metrics.at(-1).budget.txBytes,contentFilesUnchanged:true,compression:false,
   within200MiB:rss<200*MiB,has20PercentHeadroom:rss<160*MiB};
  console.log(JSON.stringify(report,null,2));if(!report.within200MiB)process.exitCode=2;
 } finally {clearInterval(sampler);await f.close();}
})().catch(error=>{console.error(error.name+': '+error.message);process.exitCode=1;});
