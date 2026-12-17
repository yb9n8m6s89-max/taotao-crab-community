'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {createUploads}=require('../src/remote-upload');
const wire=require('../remote/web/transport');
const CHUNK=524288,source='a'.repeat(64),token='b'.repeat(64),epoch='epoch-one',window='window-one';
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'upload-v2-')),rootDir=path.join(dir,'files'),tempDir=path.join(dir,'partial');
  let time=1000,context={agentEpoch:epoch,opWindow:window,retryMs:120000}; const out=[];
  const u=createUploads({rootDir,tempDir,send:m=>out.push(m),getOperationContext:()=>context,now:()=>time});
  t.after(async()=>{await u.reset();fs.rmSync(dir,{recursive:true,force:true});});
  const call=(m,payload)=>{const before=out.length,result=u.handle({from:'phone-one',reqId:'req',source,...m},payload);const done=()=>{assert.equal(out.length,before+1);return out.at(-1);};return result?.then?result.then(done):done();};
  const init=(id='upload-one',size=CHUNK+1,extra={})=>call({t:'upload_init',id,agentEpoch:epoch,opWindow:window,resumeToken:token,name:'file.bin',mime:'application/octet-stream',size,chunkSize:CHUNK,...extra});
  const status=(id='upload-one',extra={})=>call({t:'upload_status',id,agentEpoch:epoch,resumeToken:token,...extra});
  const block=(id,seq,offset,payload,prefix,last,extra={})=>{const chunkHash=sha(payload),rootHash=sha(wire.chainNextBytes(prefix,offset,payload.length,chunkHash)),ack=call({t:'upload',id,agentEpoch:epoch,resumeToken:token,seq,offset,last,chunkHash,...(last?{rootHash}:{}),...extra},payload);return ack?.then?ack.then(ack=>({ack,rootHash})):{ack,rootHash};};
  return {u,dir,rootDir,tempDir,call,init,status,block,out,setTime:v=>time=v,setWindow:v=>context={...context,opWindow:v}};
}
const allFiles=dir=>fs.existsSync(dir)?fs.readdirSync(dir,{recursive:true}).filter(n=>fs.statSync(path.join(dir,n)).isFile()):[];
test('v2 init is idempotent and resumes across a changed phone routing id',async t=>{
  const f=fixture(t),first=f.init();assert.equal(first.ok,true);assert.equal(first.prefixHash,sha(wire.chainStartBytes(CHUNK+1)));assert.equal(first.nextSeq,0);
  const sent=(await f.block('upload-one',0,0,Buffer.alloc(CHUNK,7),first.prefixHash,false)).ack;assert.equal(sent.received,CHUNK);
  const replay=f.init();assert.equal(replay.received,CHUNK);assert.equal(replay.prefixHash,sent.prefixHash);
  const resumed=f.status('upload-one',{from:'phone-two'});assert.equal(resumed.to,'phone-two');assert.equal(resumed.received,CHUNK);
  assert.equal(allFiles(f.tempDir).length,1);
});
test('source token and epoch are checked before cancel, reinit or touching a job',t=>{
  const f=fixture(t),first=f.init();assert.equal(first.ok,true);f.setTime(100000);
  for(const change of [{source:'c'.repeat(64)},{resumeToken:'d'.repeat(64)},{agentEpoch:'epoch-two'}]){
    assert.equal(f.status('upload-one',change).ok,false);
    assert.equal(f.call({t:'upload_cancel',id:'upload-one',agentEpoch:epoch,resumeToken:token,...change}).ok,false);
    assert.equal(f.init('upload-one',CHUNK+1,change).ok,false);
  }
  assert.equal(f.init('upload-one',99).ok,false);assert.equal(f.status().expiresAt,first.expiresAt);
  assert.equal(allFiles(f.tempDir).length,1);assert.equal(allFiles(f.rootDir).length,0);
});
test('binary hashes, offsets, final size and duplicate replay do not corrupt data',async t=>{
  const f=fixture(t),first=f.init();assert.equal(first.ok,true);const bytes=Buffer.alloc(CHUNK,42);
  assert.equal(f.block('upload-one',0,1,bytes,first.prefixHash,false).ack.ok,false);
  assert.equal(f.block('upload-one',0,0,bytes,first.prefixHash,false,{chunkHash:'0'.repeat(64)}).ack.ok,false);
  const sent=await f.block('upload-one',0,0,bytes,first.prefixHash,false);assert.equal(sent.ack.ok,true);
  f.setTime(60000);const again=f.block('upload-one',0,0,bytes,first.prefixHash,false).ack;assert.equal(again.received,CHUNK);assert.equal(again.expiresAt,sent.ack.expiresAt);
  assert.equal(f.block('upload-one',1,CHUNK,Buffer.from('x'),sent.rootHash,true,{rootHash:'0'.repeat(64)}).ack.ok,false);
  const done=(await f.block('upload-one',1,CHUNK,Buffer.from('x'),sent.rootHash,true)).ack;assert.equal(done.status,'complete');assert.equal(done.done,true);
  assert.deepEqual(fs.readFileSync(done.path),Buffer.concat([bytes,Buffer.from('x')]));assert.equal(allFiles(f.tempDir).length,0);
});
test('last ACK recovery and completed init replay return the same path without rewriting',async t=>{
  const f=fixture(t),init=f.init('upload-one',1);assert.equal(init.ok,true);
  const done=(await f.block('upload-one',0,0,Buffer.from('a'),init.prefixHash,true)).ack;assert.equal(done.ok,true);
  assert.equal(f.status().path,done.path);assert.equal(f.init('upload-one',1).path,done.path);
  assert.equal(f.block('upload-one',0,0,Buffer.from('a'),init.prefixHash,true).ack.path,done.path);
  assert.equal(allFiles(f.rootDir).length,1);
  assert.equal(JSON.stringify(f.out).includes(token),false);assert.equal(JSON.stringify(f.out).includes(source),false);
});
test('completion preserves existing names and unrelated partial files',async t=>{
  const f=fixture(t);fs.mkdirSync(f.tempDir,{recursive:true});fs.writeFileSync(path.join(f.tempDir,'other.part'),'keep');
  for(const id of ['upload-one','upload-two']){const init=f.init(id,1);assert.equal(init.ok,true);assert.equal((await f.block(id,0,0,Buffer.from(id.at(-1)),init.prefixHash,true)).ack.ok,true);}
  assert.equal(allFiles(f.rootDir).length,2);assert.equal(fs.readFileSync(path.join(f.tempDir,'other.part'),'utf8'),'keep');
  f.u.reset();assert.equal(allFiles(f.rootDir).length,2);assert.equal(fs.readFileSync(path.join(f.tempDir,'other.part'),'utf8'),'keep');
});
test('empty files have exactly one zero-length final block; ordinary empty blocks cannot keep alive',async t=>{
  const f=fixture(t),empty=f.init('empty-file',0);assert.equal(empty.ok,true);
  assert.equal((await f.block('empty-file',0,0,Buffer.alloc(0),empty.prefixHash,true)).ack.done,true);
  const regular=f.init();assert.equal(regular.ok,true);f.setTime(60000);
  assert.equal(f.block('upload-one',0,0,Buffer.alloc(0),regular.prefixHash,false).ack.ok,false);assert.equal(f.status().expiresAt,regular.expiresAt);
});
test('three live jobs including paused jobs block a fourth and cancel only removes the owned partial',t=>{
  const f=fixture(t);for(const id of ['file-one','file-two','file-three'])assert.equal(f.init(id).ok,true);
  assert.equal(f.init('file-four').code,'busy');assert.equal(allFiles(f.tempDir).length,3);
  assert.equal(f.call({t:'upload_cancel',id:'file-one',agentEpoch:epoch,resumeToken:token}).ok,true);
  assert.equal(f.init('file-four').ok,true);assert.equal(allFiles(f.tempDir).length,3);
  assert.equal(f.init('file-one').status,'missing'); // Late init after cancellation cannot recreate it.
});
test('ten minute expiry does not move on status, invalid payload or replay',t=>{
  const f=fixture(t),init=f.init();assert.equal(init.ok,true);
  f.setTime(600000);assert.equal(f.status().expiresAt,601000);
  f.setTime(601001);assert.equal(f.status().status,'missing');assert.equal(allFiles(f.tempDir).length,0);
  assert.equal(f.init().status,'missing');
});
test('two hour hard limit applies even when valid chunks keep arriving',async t=>{
  const f=fixture(t);let ack=f.init('upload-one',20*CHUNK);assert.equal(ack.ok,true);
  for(let i=0;i<14;i++){f.setTime(1000+i*9*60000);ack=(await f.block('upload-one',i,i*CHUNK,Buffer.alloc(CHUNK,i),ack.prefixHash,false)).ack;assert.equal(ack.ok,true);}
  assert.equal(ack.expiresAt,7201000);f.setTime(7201001);assert.equal(f.status().status,'missing');
});
test('completed current-window records are never evicted for new uploads; old-window missing ids stay missing',async t=>{
  const f=fixture(t);
  for(let i=0;i<128;i++){const id='completed-'+i,init=f.init(id,0);assert.equal(init.ok,true);assert.equal((await f.block(id,0,0,Buffer.alloc(0),init.prefixHash,true)).ack.ok,true);}
  assert.equal(f.init('extra-upload',0).code,'busy');assert.equal(f.status('completed-0').done,true);
  f.setWindow('window-two');f.setTime(5000000);assert.equal(f.status('completed-0').done,true);
  f.setTime(5600001);assert.equal(f.status('completed-0').status,'missing');
  assert.equal(f.init('completed-0',0).status,'missing');assert.equal(f.init('new-current',0,{opWindow:'window-two'}).ok,true);
});
test('unknown old windows and old epochs never create partials; malformed sizes never reserve tasks',t=>{
  const f=fixture(t);assert.equal(f.init('old-window',1,{opWindow:'old-window'}).status,'missing');assert.equal(f.init('old-epoch',1,{agentEpoch:'old-epoch'}).code,'stale_epoch');
  for(const size of [-1,0.5,Number.MAX_SAFE_INTEGER,Infinity,'1'])assert.equal(f.init('bad-size',size).ok,false);
  assert.equal(allFiles(f.tempDir).length,0);for(const id of ['file-one','file-two','file-three'])assert.equal(f.init(id).ok,true);
});
test('a symlinked date directory cannot publish outside the upload root',async t=>{
  const f=fixture(t),outside=path.join(f.dir,'outside'),day=new Date(1000),name=`${day.getFullYear()}-${String(day.getMonth()+1).padStart(2,'0')}-${String(day.getDate()).padStart(2,'0')}`;
  fs.mkdirSync(outside);fs.mkdirSync(f.rootDir);fs.symlinkSync(outside,path.join(f.rootDir,name));
  const init=f.init('symlink-file',1);assert.equal(init.ok,true);
  assert.equal((await f.block('symlink-file',0,0,Buffer.from('x'),init.prefixHash,true)).ack.ok,false);assert.equal(allFiles(outside).length,0);
});
test('publishing yields the event loop and concurrent status cannot publish twice',async t=>{
  const f=fixture(t),init=f.init('async-file',1);assert.equal(init.ok,true);const chunkHash=sha(Buffer.from('x'));
  const result=f.u.handle({t:'upload',from:'phone-one',reqId:'finish',source,id:'async-file',agentEpoch:epoch,resumeToken:token,seq:0,offset:0,last:true,chunkHash,rootHash:sha(wire.chainNextBytes(init.prefixHash,0,1,chunkHash))},Buffer.from('x'));
  assert.equal(typeof result?.then,'function');assert.equal(f.status('async-file').code,'pending');
  await result;assert.equal(f.status('async-file').done,true);assert.equal(allFiles(f.rootDir).length,1);
});
test('cancel while fsync is pending prevents publication and cleans only this upload',async t=>{
  const f=fixture(t),init=f.init('cancel-pending',1);assert.equal(init.ok,true);
  const original=fs.fsync;let release;const ready=new Promise(resolve=>{fs.fsync=(fd,cb)=>{release=()=>original(fd,cb);resolve();};});t.after(()=>{fs.fsync=original;});
  const hash=sha(Buffer.from('x')),header={t:'upload',id:'cancel-pending',agentEpoch:epoch,resumeToken:token,seq:0,offset:0,last:true,chunkHash:hash,rootHash:sha(wire.chainNextBytes(init.prefixHash,0,1,hash))};
  const finish=f.u.handle({from:'phone-one',source,reqId:'finish',...header},Buffer.from('x'));
  await ready;
  try{assert.equal(f.init('cancel-pending',1).code,'pending');assert.equal(f.call({t:'upload_cancel',id:'cancel-pending',agentEpoch:epoch,resumeToken:token}).ok,true);}finally{release();}
  await finish;assert.equal(allFiles(f.rootDir).length,0);assert.equal(allFiles(f.tempDir).length,0);
});
test('legacy 512KiB base64 chunks still complete and cannot cancel a binary task',t=>{
  const f=fixture(t),bytes=Buffer.alloc(CHUNK,9),first=f.init();assert.equal(first.ok,true);
  assert.equal(f.call({t:'upload_cancel',id:'upload-one'}).ok,false);assert.equal(f.status().ok,true);
  const one=f.call({t:'upload',id:'legacy-one',seq:0,size:CHUNK+1,name:'legacy.txt',data:bytes.toString('base64'),last:false});assert.equal(one.received,CHUNK);
  const done=f.call({t:'upload',id:'legacy-one',seq:1,data:'eA==',last:true});assert.equal(done.done,true);assert.deepEqual(fs.readFileSync(done.path),Buffer.concat([bytes,Buffer.from('x')]));
});
test('cross-volume publication copies asynchronously then links without leaving staging files',async t=>{
  const f=fixture(t),init=f.init('cross-volume',1);assert.equal(init.ok,true);
  const original=fs.promises.link;let first=true,copied=false;
  fs.promises.link=async(source,destination)=>{if(first){first=false;const e=Error('different device');e.code='EXDEV';throw e;}copied=source.includes('.upload-');return original(source,destination);};
  t.after(()=>{fs.promises.link=original;});
  const result=(await f.block('cross-volume',0,0,Buffer.from('x'),init.prefixHash,true)).ack;assert.equal(result.ok,true);assert.equal(copied,true);assert.equal(fs.readFileSync(result.path,'utf8'),'x');
  assert.equal(allFiles(f.rootDir).length,1);assert.equal(fs.readdirSync(path.dirname(result.path)).some(n=>n.startsWith('.upload-')),false);
});
test('repeated reset waits until a pending publish has finished cleaning its partial',async t=>{
  const f=fixture(t),init=f.init('shutdown-file',1),original=fs.fsync;let release,done=false;
  const ready=new Promise(resolve=>{fs.fsync=(fd,cb)=>{release=()=>original(fd,cb);resolve();};});t.after(()=>{fs.fsync=original;});
  const chunkHash=sha(Buffer.from('x'));
  const finish=f.u.handle({t:'upload',id:'shutdown-file',agentEpoch:epoch,resumeToken:token,source,from:'phone-one',seq:0,offset:0,last:true,chunkHash,rootHash:sha(wire.chainNextBytes(init.prefixHash,0,1,chunkHash))},Buffer.from('x'));
  await ready;
  let first,second;
  try{first=f.u.reset();second=f.u.reset();assert.equal(typeof first?.then,'function');assert.equal(typeof second?.then,'function');first.then(()=>{done=true;});await Promise.resolve();assert.equal(done,false);}finally{release();}
  await Promise.all([first,second,finish]);assert.equal(done,true);assert.equal(allFiles(f.tempDir).length,0);assert.equal(allFiles(f.rootDir).length,0);
});
test('a pending chunk write yields, rejects duplicate writes and is joined by cancel/reset',async t=>{
  const f=fixture(t),init=f.init('slow-write',CHUNK+1),original=fs.write;let release,calls=0;
  fs.write=(...args)=>{calls++;release=()=>original(...args);};t.after(()=>{fs.write=original;});
  const bytes=Buffer.alloc(CHUNK,2),header={t:'upload',id:'slow-write',agentEpoch:epoch,resumeToken:token,source,from:'phone-one',seq:0,offset:0,last:false,chunkHash:sha(bytes)};
  let writing,reset;
  try{
    writing=f.u.handle(header,bytes);assert.equal(typeof writing?.then,'function');assert.equal(f.status('slow-write').code,'pending');
    assert.equal(f.call(header,bytes).code,'pending');assert.equal(calls,1);
    assert.equal(f.call({t:'upload_cancel',id:'slow-write',agentEpoch:epoch,resumeToken:token}).ok,true);
    reset=f.u.reset();let settled=false;reset.then(()=>{settled=true;});await Promise.resolve();assert.equal(settled,false);
  }finally{release?.();}
  await Promise.all([writing,reset]);assert.equal(allFiles(f.tempDir).length,0);assert.equal(allFiles(f.rootDir).length,0);
});
