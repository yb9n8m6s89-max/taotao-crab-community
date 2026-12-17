'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createSessionDeletion}=require('../src/session-deletion');
function fixture(t,options={}){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tt-delete-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'chat.jsonl');fs.writeFileSync(file,'fixture');const events=[];const sessions=new Map([['a',{sessionId:'chat',opts:{cwd:dir},kill:async()=>events.push('stop')}]]);const remove=createSessionDeletion({resolveFile:async()=>file,getSessions:()=>sessions,trashItem:async()=>events.push('trash'),onDeleted:()=>events.push('deleted'),...options});return {dir,file,events,sessions,remove};}
test('D5 deletion waits for the matching CLI and only reports success after trash completes',async t=>{const f=fixture(t);assert.equal(await f.remove(f.dir,'chat'),true);assert.deepEqual(f.events,['stop','trash','deleted']);assert.equal(f.sessions.size,0);});
test('D5 trash failure is not swallowed and unrelated sessions remain running',async t=>{const f=fixture(t,{trashItem:async()=>{throw Error('trash unavailable');}});f.sessions.set('other',{sessionId:'chat',opts:{cwd:'/other'},kill:()=>assert.fail('wrong workspace')});await assert.rejects(f.remove(f.dir,'chat'),/trash unavailable/);assert.equal(f.events.includes('deleted'),false);assert.equal(f.sessions.has('other'),true);assert.ok(fs.existsSync(f.file));});
test('D5 malformed ids and symlinked histories never stop processes or move arbitrary targets',async t=>{const f=fixture(t);await assert.rejects(f.remove(f.dir,'../chat'));fs.unlinkSync(f.file);fs.symlinkSync(path.join(f.dir,'missing'),f.file);await assert.rejects(f.remove(f.dir,'chat'));assert.deepEqual(f.events,[]);});
test('D5 concurrent delete attempts share one stop/trash operation',async t=>{let unblock;const f=fixture(t,{trashItem:()=>new Promise(r=>unblock=r)});const a=f.remove(f.dir,'chat'),b=f.remove(f.dir,'chat');await new Promise(r=>setImmediate(r));unblock();assert.deepEqual(await Promise.all([a,b]),[true,true]);assert.deepEqual(f.events,['stop','deleted']);});
test('D5 deleting history stays locked through process cleanup and failed trash releases the lock',async t=>{
 let unblock;const f=fixture(t,{trashItem:()=>{throw Error('disk busy');}});f.sessions.get('a').kill=()=>new Promise(r=>unblock=r);
 const result=f.remove(f.dir,'chat');assert.equal(f.remove.isDeleting(f.dir,'chat'),true);assert.equal(f.remove.isDeleting('/other','chat'),false);
 await new Promise(r=>setImmediate(r));unblock();await assert.rejects(result,/disk busy/);assert.equal(f.remove.isDeleting(f.dir,'chat'),false);
});
test('remote revocation during file resolution cannot later stop or trash a session',async t=>{
 let resolve;const ready=new Promise(r=>resolve=r),f=fixture(t,{resolveFile:()=>ready});let current=true;
 const deleting=f.remove(f.dir,'chat',()=>{if(!current)throw Error('revoked');});current=false;resolve(f.file);
 await assert.rejects(deleting,/revoked/);assert.deepEqual(f.events,[]);assert.equal(f.sessions.size,1);assert.ok(fs.existsSync(f.file));
});
test('remote revocation while stopping a session preserves history and does not stop another session',async t=>{
 const f=fixture(t);let release,started,current=true;
 const stopping=new Promise(r=>started=r),finished=new Promise(r=>release=r);
 f.sessions.get('a').kill=async()=>{f.events.push('stop-first');started();await finished;};
 const second={sessionId:'chat',opts:{cwd:f.dir},kill:async()=>f.events.push('stop-second')};f.sessions.set('b',second);
 const deleting=f.remove(f.dir,'chat',()=>{if(!current)throw Error('revoked');});
 await stopping;assert.equal(f.remove.isDeleting(f.dir,'chat'),true);current=false;release();
 await assert.rejects(deleting,/revoked/);
 assert.deepEqual(f.events,['stop-first']);assert.equal(f.sessions.has('a'),false);assert.equal(f.sessions.get('b'),second);
 assert.equal(fs.readFileSync(f.file,'utf8'),'fixture');assert.equal(f.remove.isDeleting(f.dir,'chat'),false);
 current=true;assert.equal(await f.remove(f.dir,'chat'),true);assert.deepEqual(f.events,['stop-first','stop-second','trash','deleted']);
});
