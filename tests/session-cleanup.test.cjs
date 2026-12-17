'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createSessionDeletion}=require('../src/session-deletion');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stage4-cleanup-')),configDir=path.join(dir,'config'),project=path.join(configDir,'projects','proj'),trash=path.join(dir,'trash');
 fs.mkdirSync(project,{recursive:true});fs.mkdirSync(trash);t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const put=(name,text='fixture')=>{const file=path.join(configDir,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);return file;};
 const file=put('projects/proj/chat.jsonl');const moved=[],events=[];let fail='';
 const remove=createSessionDeletion({resolveFile:async(_cwd,id)=>path.join(project,id+'.jsonl'),getConfigDir:async()=>configDir,getSessions:()=>new Map(),trashItem:async p=>{if(p===fail)throw Error('trash failed');moved.push(p);fs.renameSync(p,path.join(trash,String(moved.length)));},onDeleted:()=>events.push('deleted')});
 return {dir,configDir,project,file,put,moved,events,remove,setFail:p=>fail=p};
}
test('stage4 trashes only exact session caches including nested project results and unknown named caches',async t=>{
 const f=fixture(t),owned=['projects/proj/chat/tool-results/a','projects/proj/chat/subagents/b','file-history/chat/checkpoint','session-env/chat/env','debug/chat.txt','todos/chat-agent-chat.json','new-cache/nested/chat.json'];
 for(const p of owned)f.put(p);
 const keep=['projects/other/chat.jsonl','projects/other/chat/x','file-history/chat-other/a','session-env/other/env','debug/chat-other.txt','todos/chat-other-agent-chat.json','new-cache/nested/other.json'];for(const p of keep)f.put(p,'keep');
 await f.remove(f.dir,'chat');for(const p of ['projects/proj/chat.jsonl',...owned])assert.equal(fs.existsSync(path.join(f.configDir,p)),false,p);for(const p of keep)assert.equal(fs.readFileSync(path.join(f.configDir,p),'utf8'),'keep',p);
 assert.ok(f.moved.includes(path.join(f.project,'chat')));assert.deepEqual(f.events,['deleted']);
});
test('stage4 history filters exact sessionId only and preserves every other byte with atomic replacement',async t=>{
 const f=fixture(t),keep='{"sessionId":"other","display":"chat"}\r\ninvalid JSON\n\n{"sessionId":"chat-other"}';
 const h=f.put('history.jsonl','{"sessionId":"chat"}\n'+keep+'\n{"sessionId":"chat"}'),before=fs.statSync(h).ino;
 await f.remove(f.dir,'chat');assert.equal(fs.readFileSync(h,'utf8'),keep+'\n');assert.notEqual(fs.statSync(h).ino,before);assert.equal(f.moved.includes(h),false);
});
test('stage4 validates identifiers strictly before resolving any paths',async t=>{
 const f=fixture(t);for(const id of ['..','.','../chat','chat/else','chat\\else','chat\0x','chat\n','chat\r','chat%2f..','-chat','_chat','a'.repeat(129)])await assert.rejects(f.remove(f.dir,id),/无效/);assert.equal(f.moved.length,0);assert.ok(fs.existsSync(f.file));
});
test('stage4 rejects symlink cache ancestors and preserves external targets',async t=>{
 const f=fixture(t),outside=path.join(f.dir,'outside');fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,'chat'),'keep');fs.symlinkSync(outside,path.join(f.configDir,'file-history'));
 await assert.rejects(f.remove(f.dir,'chat'),/链接|路径/);assert.equal(fs.readFileSync(path.join(outside,'chat'),'utf8'),'keep');assert.equal(f.moved.length,0);
});
test('stage4 shared history symlink cannot overwrite outside files',async t=>{
 const f=fixture(t),out=path.join(f.dir,'shared');fs.writeFileSync(out,'{"sessionId":"chat"}');fs.symlinkSync(out,path.join(f.configDir,'history.jsonl'));
 await assert.rejects(f.remove(f.dir,'chat'),/链接|路径/);assert.equal(fs.readFileSync(out,'utf8'),'{"sessionId":"chat"}');assert.equal(f.moved.length,0);
});
test('stage4 a failed cache trash is surfaced and the main record remains available for retry',async t=>{
 const f=fixture(t),cache=f.put('file-history/chat');f.setFail(cache);await assert.rejects(f.remove(f.dir,'chat'),/trash failed/);assert.ok(fs.existsSync(f.file));assert.deepEqual(f.events,[]);f.setFail('');await f.remove(f.dir,'chat');assert.equal(fs.existsSync(cache),false);assert.equal(fs.existsSync(f.file),false);
});
test('stage4 concurrent sessions cannot resurrect each other in shared history',async t=>{
 const f=fixture(t);f.put('projects/proj/other.jsonl');const h=f.put('history.jsonl','{"sessionId":"chat"}\n{"sessionId":"other"}\n{"sessionId":"keep"}\n');await Promise.all([f.remove(f.dir,'chat'),f.remove(f.dir,'other')]);assert.equal(fs.readFileSync(h,'utf8'),'{"sessionId":"keep"}\n');
});
test('stage4 revocation between trash operations halts subsequent cleanup',async t=>{
 const f=fixture(t);f.put('file-history/chat');f.put('session-env/chat');let calls=0;
 await assert.rejects(f.remove(f.dir,'chat',()=>{if(++calls>4)throw Error('revoked');}),/revoked/);assert.ok(fs.existsSync(f.file));assert.deepEqual(f.events,[]);
});
test('stage4 history append during temporary fsync is preserved and deletion can be retried',async t=>{
 const f=fixture(t),h=f.put('history.jsonl','{"sessionId":"chat"}\n{"sessionId":"keep"}\n'),original=fs.fsyncSync;let append=true;
 fs.fsyncSync=fd=>{original(fd);if(append){append=false;fs.appendFileSync(h,'{"sessionId":"other","display":"new"}\n');}};
 try{await assert.rejects(f.remove(f.dir,'chat'),/历史发生变化/);}finally{fs.fsyncSync=original;}
 assert.equal(fs.readFileSync(h,'utf8'),'{"sessionId":"chat"}\n{"sessionId":"keep"}\n{"sessionId":"other","display":"new"}\n');assert.equal(fs.existsSync(f.file),false,'main record is already in trash before shared metadata cleanup');await f.remove(f.dir,'chat');assert.equal(fs.readFileSync(h,'utf8'),'{"sessionId":"keep"}\n{"sessionId":"other","display":"new"}\n');
});
test('stage4 shared plugin content and another session checkpoint tree are never inferred as owned caches',async t=>{
 const f=fixture(t),keep=['plugins/vendor/chat.json','skills/example/chat.md','commands/chat.md','agents/chat.json','hooks/chat.json','file-history/other/chat','session-env/other/chat'];for(const p of keep)f.put(p,'keep');
 await f.remove(f.dir,'chat');for(const p of keep)assert.equal(fs.readFileSync(path.join(f.configDir,p),'utf8'),'keep',p);
});
