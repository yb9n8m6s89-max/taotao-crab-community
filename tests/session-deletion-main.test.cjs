'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {createSessionDeletion}=require('../src/session-deletion');
const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function register(name,ctx){const start=source.indexOf("handle('"+name+"'");vm.runInNewContext(source.slice(start,source.indexOf('\n});',start)+4),ctx);}
for(const remote of [false,true])for(const phase of ['resolve','kill'])test(`deletion rechecks other windows after ${phase} for ${remote?'remote':'local'} requests`,async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tt-delete-main-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'chat.jsonl');fs.writeFileSync(file,'history');const held=deferred(),entered=deferred(),handlers={};let views=1,stops=0,trashes=0;
 const sessions=new Map([['chat',{sessionId:'chat',opts:{cwd:dir},kill:async()=>{stops++;if(phase==='kill'){entered.resolve();await held.promise;}}}]]);
 const remove=createSessionDeletion({resolveFile:async()=>{if(phase==='resolve'){entered.resolve();await held.promise;}return file;},getSessions:()=>sessions,trashItem:async()=>{trashes++;}});
 register('sessions:delete',{handle:(n,fn)=>handlers[n]=fn,assertRemoteEpoch:epoch=>assert.equal(epoch,'fixture-epoch'),remoteWindows:{sessionViewCount:()=>views},deleteSessionFile:remove});
 const deletion=handlers['sessions:delete']({},dir,'chat',remote?'fixture-epoch':undefined);
 await entered.promise;views=2;held.resolve();await assert.rejects(deletion,/多个窗口/);
 assert.equal(stops,phase==='kill'?1:0);assert.equal(trashes,0);assert.equal(fs.readFileSync(file,'utf8'),'history');assert.equal(remove.isDeleting(dir,'chat'),false);
});
for(const name of ['sessions:load','sessions:load-remote'])test(`${name} rejects deleting histories before and after loading`,async()=>{
 const handlers={},held=deferred(),entered=deferred();let deleting=true,reads=0;
 const ctx={handle:(n,fn)=>handlers[n]=fn,deleteSessionFile:{isDeleting:()=>deleting},remoteFiles:{validateCommand:m=>m},loadSession:async()=>{reads++;if(deleting)return [];entered.resolve();return held.promise;}};
 register(name,ctx);await assert.rejects(async()=>handlers[name]({},'/fixture','chat'),/正在删除/);assert.equal(reads,0);
 deleting=false;const loading=handlers[name]({},'/fixture','chat');await entered.promise;deleting=true;held.resolve([]);
 await assert.rejects(loading,/正在删除/);assert.equal(reads,1);
});
