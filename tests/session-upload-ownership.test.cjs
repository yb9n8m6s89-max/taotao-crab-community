'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {createUploads}=require('../src/remote-upload'),wire=require('../remote/web/transport');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stage4-uploads-')),rootDir=path.join(dir,'files'),tempDir=path.join(dir,'parts'),ownershipFile=path.join(dir,'ownership.json'),out=[];
 const create=()=>createUploads({rootDir,tempDir,ownershipFile,send:m=>out.push(m),getOperationContext:()=>({agentEpoch:'epoch-fixture',opWindow:'window-fixture'}),validateOwner:m=>m.sessionId?{cwd:dir,id:m.sessionId}:null});const uploads=create();
 const call=async(m,payload)=>{await uploads.handle({from:'phone',reqId:'req',source:'a'.repeat(64),agentEpoch:'epoch-fixture',resumeToken:'b'.repeat(64),...m},payload);return out.at(-1);};
 const init=async(id='upload-one',sessionId='chat')=>call({t:'upload_init',id,opWindow:'window-fixture',name:'photo.jpg',size:1,mime:'image/jpeg',chunkSize:524288,...(sessionId?{sessionId,cwd:dir}:{})});
 const finish=async(id='upload-one')=>{const data=Buffer.from('x'),chunkHash=sha(data),prefix=sha(wire.chainStartBytes(1));return call({t:'upload',id,seq:0,offset:0,last:true,chunkHash,rootHash:sha(wire.chainNextBytes(prefix,0,1,chunkHash))},data);};
 const trash=path.join(dir,'trash');fs.mkdirSync(trash);const moved=[],trashItem=async p=>{moved.push(p);fs.renameSync(p,path.join(trash,String(moved.length)));};
 t.after(async()=>{await uploads.reset();fs.rmSync(dir,{recursive:true,force:true});});return {dir,rootDir,ownershipFile,uploads,create,call,init,finish,trashItem,moved};
}
test('stage4 binary upload ownership survives restart and trashes only the exact owned file',async t=>{
 const f=fixture(t);assert.equal((await f.init()).ok,true);const done=await f.finish();assert.equal(done.done,true);
 const other=path.join(path.dirname(done.path),'old-unknown.jpg');fs.writeFileSync(other,'old');const restarted=f.create();await restarted.trashSession(f.dir,'chat',f.trashItem);
 assert.equal(fs.existsSync(done.path),false);assert.equal(fs.readFileSync(other,'utf8'),'old');assert.deepEqual(f.moved,[done.path]);
});
test('stage4 new session attachments bind explicitly on first send without claiming unknown old files',async t=>{
 const f=fixture(t);await f.init('upload-new',null);const done=await f.finish('upload-new');const old=path.join(path.dirname(done.path),'old.jpg');fs.writeFileSync(old,'old');
 f.uploads.bindSession([done.path,old],f.dir,'chat');await f.uploads.trashSession(f.dir,'chat',f.trashItem);assert.equal(fs.existsSync(done.path),false);assert.ok(fs.existsSync(old));
});
test('stage4 replaced upload paths and symlink ancestors cannot remove unrelated files',async t=>{
 const f=fixture(t);await f.init();const done=await f.finish();fs.renameSync(done.path,done.path+'.saved');fs.writeFileSync(done.path,'replacement');
 await assert.rejects(f.uploads.trashSession(f.dir,'chat',f.trashItem),/变化|身份/);assert.equal(fs.readFileSync(done.path,'utf8'),'replacement');assert.equal(f.moved.length,0);
});
test('stage4 upload attribution is immutable and init retries cannot switch sessions',async t=>{
 const f=fixture(t);await f.init();assert.equal((await f.init('upload-one','other')).ok,false);const done=await f.finish();
 assert.throws(()=>f.uploads.bindSession([done.path],f.dir,'other'),/归属|对话/);await f.uploads.trashSession(f.dir,'other',f.trashItem);assert.ok(fs.existsSync(done.path));
});
test('stage4 deleting a session cancels and trashes its active partial upload',async t=>{
 const f=fixture(t);await f.init();await f.uploads.trashSession(f.dir,'chat',f.trashItem);const done=await f.finish();assert.equal(done.ok,false);assert.ok(f.moved.length>=1);
});
test('stage4 legacy uploads record ownership too',async t=>{
 const f=fixture(t);await f.uploads.handle({t:'upload',from:'phone',reqId:'legacy',id:'legacy-upload',seq:0,name:'legacy.txt',size:1,data:'eA==',last:true,sessionId:'chat',cwd:f.dir});
 // Published legacy content is discoverable after receiver restart via the same manifest.
 const restarted=f.create();await restarted.trashSession(f.dir,'chat',f.trashItem);assert.equal(f.moved.length,1);assert.equal(fs.readFileSync(path.join(f.dir,'trash','1'),'utf8'),'x');
});
test('stage4 a restarted receiver recovers ownership of an interrupted partial directory',async t=>{
 const f=fixture(t);await f.init();const restarted=f.create();await restarted.trashSession(f.dir,'chat',f.trashItem);assert.equal(f.moved.length,1);assert.ok(fs.existsSync(path.join(f.dir,'trash','1','data.part')));
});
test('stage4 failed partial trash can be retried without leaving closed or forgotten jobs',async t=>{
 const f=fixture(t);await f.init();await assert.rejects(f.uploads.trashSession(f.dir,'chat',async()=>{throw Error('trash offline');}),/trash offline/);
 await f.uploads.trashSession(f.dir,'chat',f.trashItem);assert.equal(f.moved.length,1);assert.ok(fs.existsSync(path.join(f.dir,'trash','1','data.part')));
});
test('stage4 upload owner manifest rejects path traversal even when the stored identity matches',async t=>{
 const f=fixture(t);await f.init();const done=await f.finish(),manifest=JSON.parse(fs.readFileSync(f.ownershipFile,'utf8')),outside=path.join(f.dir,'outside.jpg');fs.renameSync(done.path,outside);manifest.entries.find(x=>x.path===done.path).path=outside;fs.writeFileSync(f.ownershipFile,JSON.stringify(manifest));
 await assert.rejects(f.uploads.trashSession(f.dir,'chat',f.trashItem),/路径/);assert.equal(fs.readFileSync(outside,'utf8'),'x');assert.equal(f.moved.length,0);
});
test('stage4 a restarted receiver trashes growing legacy partials without losing their owner',async t=>{
 const f=fixture(t);await f.uploads.handle({t:'upload',from:'phone',id:'legacy-partial',seq:0,name:'partial.bin',size:2,data:'eA==',last:false,sessionId:'chat',cwd:f.dir});
 await f.create().trashSession(f.dir,'chat',f.trashItem);assert.equal(f.moved.length,1);assert.equal(fs.readFileSync(path.join(f.dir,'trash','1'),'utf8'),'x');
});
test('stage4 legacy chunks cannot unlink a partial while its trash request is pending or failed',async t=>{
 const f=fixture(t),out=[];const {createUploads}=require('../src/remote-upload');const u=createUploads({rootDir:f.rootDir,tempDir:path.join(f.dir,'legacy-temp'),ownershipFile:f.ownershipFile,validateOwner:()=>({cwd:f.dir,id:'chat'}),send:m=>out.push(m)});t.after(()=>u.reset());
 const msg={t:'upload',from:'phone',id:'legacy-race',name:'race.bin',size:2,seq:0,data:'eA==',last:false};u.handle(msg);let release,entered;const ready=new Promise(r=>entered=r),wait=new Promise(r=>release=r);
 const deleting=u.trashSession(f.dir,'chat',async()=>{entered();await wait;throw Error('trash unavailable');});await ready;
 const partial=fs.readdirSync(f.rootDir,{recursive:true}).find(p=>p.endsWith('.part'));u.handle({...msg,seq:1,last:true});assert.equal(out.at(-1).ok,false);assert.ok(fs.existsSync(path.join(f.rootDir,partial)));
 release();await assert.rejects(deleting,/trash unavailable/);u.handle({...msg,seq:1,last:true});assert.ok(fs.existsSync(path.join(f.rootDir,partial)));await u.trashSession(f.dir,'chat',f.trashItem);assert.equal(f.moved.length,1);
});
test('stage4 lexical traversal in an ownership path cannot trash outside the upload root',async t=>{
 const f=fixture(t);await f.init();const done=await f.finish(),manifest=JSON.parse(fs.readFileSync(f.ownershipFile,'utf8')),outside=path.join(f.dir,'outside.jpg');fs.renameSync(done.path,outside);
 manifest.entries.find(x=>x.path===done.path).path=f.rootDir+'/../outside.jpg';fs.writeFileSync(f.ownershipFile,JSON.stringify(manifest));await assert.rejects(f.uploads.trashSession(f.dir,'chat',f.trashItem),/路径/);assert.equal(f.moved.length,0);assert.equal(fs.readFileSync(outside,'utf8'),'x');
});
test('stage4 a replacement upload published during trash acknowledgement retains its own ownership',async t=>{
 const f=fixture(t);await f.init();const first=await f.finish();let release,entered;const ready=new Promise(r=>entered=r),wait=new Promise(r=>release=r);
 const deleting=f.uploads.trashSession(f.dir,'chat',async p=>{await f.trashItem(p);entered();await wait;});await ready;await f.init('upload-other','other');const second=await f.finish('upload-other');assert.equal(second.path,first.path);release();await deleting;
 await f.uploads.trashSession(f.dir,'other',f.trashItem);assert.equal(fs.existsSync(second.path),false);assert.equal(f.moved.length,2);
});
test('stage4 failure to persist publication ownership cannot leave an untracked final file',async t=>{
 const f=fixture(t);await f.init();const original=fs.renameSync;let fail=true;
 fs.renameSync=(from,to)=>{if(to===f.ownershipFile&&fail){fail=false;throw Error('manifest disk failure');}return original(from,to);};
 try{const done=await f.finish();assert.equal(done.ok,false);}finally{fs.renameSync=original;}
 await f.create().trashSession(f.dir,'chat',f.trashItem);const remaining=fs.existsSync(f.rootDir)?fs.readdirSync(f.rootDir,{recursive:true}).filter(x=>fs.lstatSync(path.join(f.rootDir,x)).isFile()):[];assert.deepEqual(remaining,[]);
});
test('stage4 active binary partial path replacement cannot trash a different directory',async t=>{
 const f=fixture(t);await f.init();const parts=path.join(f.dir,'parts'),directory=path.join(parts,fs.readdirSync(parts)[0]);fs.renameSync(directory,directory+'.saved');fs.mkdirSync(directory);fs.writeFileSync(path.join(directory,'keep'),'other session');
 await assert.rejects(f.uploads.trashSession(f.dir,'chat',f.trashItem),/身份|变化/);assert.equal(fs.readFileSync(path.join(directory,'keep'),'utf8'),'other session');assert.equal(f.moved.length,0);
});
test('stage4 active legacy partial path replacement cannot trash another file',async t=>{
 const f=fixture(t);f.uploads.handle({t:'upload',from:'phone',id:'legacy-replaced',name:'partial.bin',size:2,seq:0,data:'eA==',last:false,sessionId:'chat',cwd:f.dir});
 const relative=fs.readdirSync(f.rootDir,{recursive:true}).find(p=>p.endsWith('.part')),file=path.join(f.rootDir,relative);fs.renameSync(file,file+'.saved');fs.writeFileSync(file,'other session');await assert.rejects(f.uploads.trashSession(f.dir,'chat',f.trashItem),/身份|变化/);assert.equal(fs.readFileSync(file,'utf8'),'other session');assert.equal(f.moved.length,0);
});
test('#1 all upload identities are preflighted before the first owned attachment is trashed',async t=>{
 const f=fixture(t);await f.init('upload-first');const first=await f.finish('upload-first');await f.init('upload-second');const second=await f.finish('upload-second');fs.renameSync(second.path,second.path+'.original');fs.writeFileSync(second.path,'replacement');
 await assert.rejects(f.uploads.trashSession(f.dir,'chat',f.trashItem),/身份|变化/);assert.equal(f.moved.length,0);assert.equal(fs.readFileSync(first.path,'utf8'),'x');assert.equal(fs.readFileSync(second.path,'utf8'),'replacement');
});
test('#1 replaced active v2 directory blocks session deletion before moving valid caches or attachments',async t=>{
 const f=fixture(t);await f.init('upload-completed');const completed=await f.finish('upload-completed');await f.init('upload-active');const parts=path.join(f.dir,'parts'),partial=path.join(parts,fs.readdirSync(parts)[0]);fs.renameSync(partial,partial+'.saved');fs.mkdirSync(partial);fs.writeFileSync(path.join(partial,'keep'),'unrelated');
 const config=path.join(f.dir,'claude'),project=path.join(config,'projects','fixture'),file=path.join(project,'chat.jsonl');fs.mkdirSync(project,{recursive:true});fs.writeFileSync(file,'history');fs.mkdirSync(path.join(config,'debug'));fs.writeFileSync(path.join(config,'debug','chat.txt'),'cache');
 const remove=require('../src/session-deletion').createSessionDeletion({resolveFile:()=>file,getConfigDir:()=>config,getSessions:()=>new Map(),preflightUploads:(cwd,id)=>f.uploads.preflightSession(cwd,id),cleanupUploads:(cwd,id)=>f.uploads.trashSession(cwd,id,f.trashItem),trashItem:f.trashItem});
 await assert.rejects(remove(f.dir,'chat'),/身份|变化/);assert.equal(f.moved.length,0);assert.equal(fs.readFileSync(completed.path,'utf8'),'x');assert.equal(fs.readFileSync(file,'utf8'),'history');assert.equal(fs.readFileSync(path.join(config,'debug','chat.txt'),'utf8'),'cache');
});
