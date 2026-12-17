'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createPastedImageCleanup}=require('../src/pasted-image-cleanup');
const DAY=86400000,BASE=(process.env.CD_TEST_TMP || require('node:os').tmpdir());
function fixture(t,opts={}){
  fs.mkdirSync(BASE,{recursive:true});const root=fs.mkdtempSync(path.join(BASE,'image-cleanup-')),imageDir=path.join(root,'images'),projectsDir=path.join(root,'projects'),trash=path.join(root,'trash');
  for(const dir of [imageDir,projectsDir,trash])fs.mkdirSync(dir);t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const now=Date.now()+90*DAY,trashed=[];
  function image(days=31,suffix=''){const file=path.join(imageDir,'paste-'+Math.floor(now-days*DAY)+(suffix?'-'+suffix:'')+'.png');fs.writeFileSync(file,'image');fs.utimesSync(file,new Date(now-days*DAY),new Date(now-days*DAY));return file;}
  function history(records,relative='project/session.jsonl'){const file=path.join(projectsDir,relative);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,Array.isArray(records)?records.map(r=>JSON.stringify(r)).join('\n')+'\n':records);return file;}
  const make=extra=>createPastedImageCleanup({imageDir,projectsDir,now:()=>now,trashItem:async file=>{trashed.push(file);fs.renameSync(file,path.join(trash,path.basename(file)));},...opts,...extra});
  return {root,imageDir,projectsDir,trash,now,trashed,image,history,make};
}
const user=text=>({type:'user',message:{role:'user',content:[{type:'text',text}]}});
test('B32 only images strictly older than thirty days are trashed and unknown filenames are retained',async t=>{
  const f=fixture(t),old=f.image(31),boundary=f.image(30),young=f.image(29);fs.writeFileSync(path.join(f.imageDir,'other.png'),'keep');f.history([user('no images')]);
  const result=await f.make().run();assert.equal(result.status,'complete');assert.deepEqual(f.trashed,[old]);assert.ok(fs.existsSync(boundary)&&fs.existsSync(young)&&fs.existsSync(path.join(f.imageDir,'other.png')));
});
test('B32 scans all project roots and legitimate nested subagent histories, including escaped paths',async t=>{
  const f=fixture(t),a=f.image(31),b=f.image(32),c=f.image(33),other=path.join(f.root,'other-projects');fs.mkdirSync(other);fs.writeFileSync(path.join(other,'session.jsonl'),JSON.stringify(user(b))+'\n');
  f.history(JSON.stringify(user(a)).replaceAll('/','\\/')+'\n');f.history([user(encodeURIComponent(c))],'project/session/subagents/agent.jsonl');
  const result=await f.make({projectsDir:[f.projectsDir,other,f.projectsDir]}).run();assert.equal(result.status,'complete');assert.equal(result.referenced,3);assert.deepEqual(f.trashed,[]);
});
test('B32 title and summary metadata are valid and their strings also protect image references',async t=>{
  const f=fixture(t),a=f.image(31),b=f.image(32);f.history([{type:'custom-title',customTitle:'renamed'},{type:'summary',summary:path.basename(a)},{type:'ai-title',aiTitle:'title'},user('x'+path.basename(b)+'.bak')]);
  const result=await f.make().run();assert.equal(result.status,'complete');assert.equal(result.referenced,2);assert.deepEqual(f.trashed,[]);
});
for(const [name,data] of [['unfinished',JSON.stringify(user('complete object, missing record terminator'))],['invalid JSON','{broken}\n'],['unknown record',JSON.stringify({type:'compressed',payload:'unknown'})+'\n'],['empty',''],['invalid utf8',Buffer.from([0xff,10])]])test('B32 '+name+' history preserves the whole cleanup round',async t=>{
  const f=fixture(t);f.image();f.history(data);const result=await f.make().run();assert.equal(result.status,'skipped');assert.deepEqual(f.trashed,[]);
});
test('B32 an empty image directory never opens any session history',async t=>{
  const f=fixture(t);const api={...fs,promises:{...fs.promises,opendir:async file=>{assert.equal(file,f.imageDir);return fs.promises.opendir(file);}}};assert.equal((await f.make({fs:api}).run()).status,'complete');
});
test('B32 known missing history roots are empty while denied access preserves images',async t=>{
  const f=fixture(t),a=f.image();const missing=path.join(f.root,'not-present');assert.equal((await f.make({projectsDir:missing}).run()).status,'complete');assert.deepEqual(f.trashed,[a]);
  f.image(32);const api={...fs,promises:{...fs.promises,opendir:async file=>{if(file===f.projectsDir)throw Object.assign(Error('denied'),{code:'EACCES'});return fs.promises.opendir(file);}}};assert.equal((await f.make({fs:api}).run()).status,'skipped');assert.equal(f.trashed.length,1);
});
test('B32 symbolic image or history directories are never followed',async t=>{
  const f=fixture(t);f.image();fs.symlinkSync(f.imageDir,path.join(f.projectsDir,'link'));const r=await f.make().run();assert.equal(r.status,'skipped');assert.deepEqual(f.trashed,[]);
});
test('B32 resource limits preserve the entire round',async t=>{
  for(const limits of [{maxFiles:0},{maxFileBytes:2},{maxTotalBytes:2},{maxLineBytes:2},{maxEntries:0},{maxDepth:0}]){const f=fixture(t);f.image();f.history([user('safe')]);assert.equal((await f.make({limits}).run()).status,'skipped');assert.deepEqual(f.trashed,[]);}
});
test('B32 concurrent runs share one asynchronous trash operation',async t=>{
  let release,entered;const ready=new Promise(r=>entered=r),f=fixture(t);f.image();f.history([user('safe')]);let calls=0;
  const cleaner=f.make({trashItem:async()=>{calls++;entered();await new Promise(r=>release=r);}}),a=cleaner.run(),b=cleaner.run();assert.equal(a,b);await ready;assert.equal(cleaner.running,true);release();await a;assert.equal(calls,1);assert.equal(cleaner.running,false);
});
test('B32 abort and elapsed-time limits stop without trashing',async t=>{
  const f=fixture(t);f.image();f.history([user('safe')]);const abort=new AbortController();abort.abort();assert.equal((await f.make().run({signal:abort.signal})).status,'aborted');
  let clock=0;assert.equal((await f.make({clock:()=>clock++,limits:{maxDurationMs:1}}).run()).status,'aborted');assert.deepEqual(f.trashed,[]);
});
test('B32 the final protection check wins over an earlier unprotected observation',async t=>{
  const f=fixture(t);f.image();f.history([user('safe')]);let calls=0;const result=await f.make({isProtected:()=>++calls>1}).run();assert.equal(result.status,'complete');assert.equal(result.protected,1);assert.deepEqual(f.trashed,[]);
});
test('B32 an image inode replaced at the final check is retained',async t=>{
  const f=fixture(t),file=f.image();f.history([user('safe')]);let calls=0;
  const result=await f.make({isProtected:()=>{if(++calls===2){fs.renameSync(file,file+'.previous');fs.writeFileSync(file,'replacement');}return false;}}).run();assert.equal(result.status,'skipped');assert.deepEqual(f.trashed,[]);assert.equal(fs.readFileSync(file,'utf8'),'replacement');
});
test('B32 a history changed during the scan prevents the first trash',async t=>{
  const f=fixture(t),file=f.image(),history=f.history([user('safe')]);let reads=0;
  const api={...fs,promises:{...fs.promises,open:async(...args)=>{const handle=await fs.promises.open(...args),read=handle.read.bind(handle);handle.read=async(...params)=>{const r=await read(...params);if(++reads===1)fs.appendFileSync(history,JSON.stringify(user(file))+'\n');return r;};return handle;}}};
  assert.equal((await f.make({fs:api}).run()).status,'skipped');assert.deepEqual(f.trashed,[]);
});
test('B32 trash failure preserves remaining images and interruption prevents subsequent trash calls',async t=>{
  const f=fixture(t);f.image(31);f.image(32);f.history([user('safe')]);let calls=0;
  assert.equal((await f.make({trashItem:async()=>{calls++;throw Error('trash failed');}}).run()).status,'skipped');assert.equal(calls,1);assert.equal(fs.readdirSync(f.imageDir).length,2);
  const abort=new AbortController();calls=0;const r=await f.make({trashItem:async()=>{calls++;abort.abort();}}).run({signal:abort.signal});assert.equal(r.status,'aborted');assert.equal(calls,1);
});
test('B32 snapshot object keys and URI-escaped basenames are references too',async t=>{
  const f=fixture(t),a=f.image(31),b=f.image(32);f.history([{type:'file-history-snapshot',snapshot:{trackedFileBackups:{[a]:{version:1}}}},user(require('node:url').pathToFileURL(b).href.replace('paste-','%70aste%2D'))]);
  const r=await f.make().run();assert.equal(r.status,'complete');assert.equal(r.referenced,2);assert.deepEqual(f.trashed,[]);
});
test('B32 malformed percent-encoded image references preserve all candidates',async t=>{
  const f=fixture(t);f.image();f.history([user('file:///pasted-images/paste-%GG123.png')]);assert.equal((await f.make().run()).status,'skipped');assert.deepEqual(f.trashed,[]);
});
test('B32 an image protected while the final asynchronous stat runs is not trashed',async t=>{
  const f=fixture(t),file=f.image();f.history([user('safe')]);let imageStats=0,protectedNow=false;
  const api={...fs,promises:{...fs.promises,lstat:async value=>{const st=await fs.promises.lstat(value);if(value===file&&++imageStats===2)protectedNow=true;return st;}}};
  const r=await f.make({fs:api,isProtected:()=>protectedNow}).run();assert.equal(r.status,'complete');assert.deepEqual(f.trashed,[]);
});
test('B32 read failures and a replaced history directory preserve the round',async t=>{
  for(const mode of ['read','directory']){const f=fixture(t);f.image();const history=f.history([user('safe')]);let changed=false;
    const api={...fs,promises:{...fs.promises,open:async(...args)=>{const handle=await fs.promises.open(...args),read=handle.read.bind(handle);handle.read=async(...params)=>{if(mode==='read')throw Object.assign(Error('unreadable'),{code:'EIO'});const r=await read(...params);if(!changed){changed=true;fs.renameSync(path.dirname(history),path.dirname(history)+'-old');fs.mkdirSync(path.dirname(history));}return r;};return handle;}}};
    assert.equal((await f.make({fs:api}).run()).status,'skipped');assert.deepEqual(f.trashed,[]);
  }
});
test('B32 sentence-ending punctuation and JSON unicode escapes still protect references',async t=>{
  const f=fixture(t),a=f.image(31),b=f.image(32);f.history(JSON.stringify(user('See '+path.basename(a)+'.'))+'\n'+JSON.stringify(user(b)).replace('paste-','\\u0070aste-')+'\n');
  const r=await f.make().run();assert.equal(r.status,'complete');assert.equal(r.referenced,2);assert.deepEqual(f.trashed,[]);
});
test('B32 a symlink image root is never read or trashed',async t=>{
  const f=fixture(t);f.image();const alias=path.join(f.root,'image-alias');fs.symlinkSync(f.imageDir,alias);assert.equal((await f.make({imageDir:alias}).run()).status,'skipped');assert.deepEqual(f.trashed,[]);
});
test('B32 a history append during the final candidate lstat prevents trash',async t=>{
  const f=fixture(t),file=f.image(),history=f.history([user('safe')]);let calls=0;
  const api={...fs,promises:{...fs.promises,lstat:async value=>{const st=await fs.promises.lstat(value);if(value===file&&++calls===2)fs.appendFileSync(history,JSON.stringify(user(file))+'\n');return st;}}};
  assert.equal((await f.make({fs:api}).run()).status,'skipped');assert.deepEqual(f.trashed,[]);
});
test('B32 a missing history root created during the final candidate lstat prevents trash',async t=>{
  const f=fixture(t),file=f.image(),missing=path.join(f.root,'previously-missing');let calls=0;
  const api={...fs,promises:{...fs.promises,lstat:async value=>{const st=await fs.promises.lstat(value);if(value===file&&++calls===2){fs.mkdirSync(missing);fs.writeFileSync(path.join(missing,'new.jsonl'),JSON.stringify(user(file))+'\n');}return st;}}};
  assert.equal((await f.make({fs:api,projectsDir:missing}).run()).status,'skipped');assert.deepEqual(f.trashed,[]);
});
for(const name of ['photo.png','photo.bin','no-extension'])test('B32 an existing alias named '+name+' protects its pasted-image target',async t=>{
  const f=fixture(t),kept=f.image(31),orphan=f.image(32),alias=path.join(f.root,name);fs.symlinkSync(kept,alias);f.history([user(alias)]);
  const r=await f.make().run();assert.equal(r.status,'complete');assert.equal(r.referenced,1);assert.deepEqual(f.trashed,[orphan]);assert.ok(fs.existsSync(kept));
});
test('B32 an encoded file URI alias is resolved without reading its target contents',async t=>{
  const f=fixture(t),file=f.image(),alias=path.join(f.root,'中文 空格.bin');fs.symlinkSync(file,alias);f.history([user(require('node:url').pathToFileURL(alias).href)]);
  const r=await f.make().run();assert.equal(r.status,'complete');assert.equal(r.referenced,1);assert.deepEqual(f.trashed,[]);
});
test('B32 missing aliases and paths embedded in complex text preserve all candidates',async t=>{
  for(const kind of ['missing','text']){const f=fixture(t),file=f.image(),alias=path.join(f.root,'photo.bin');if(kind==='text')fs.symlinkSync(file,alias);f.history([user(kind==='text'?'Read `'+alias+'` before continuing.':alias)]);
    const r=await f.make().run();assert.equal(r.status,'skipped');assert.deepEqual(f.trashed,[]);
  }
});
test('B32 changing a resolved alias during the final candidate stat prevents trash',async t=>{
  const f=fixture(t),a=f.image(31),b=f.image(32),alias=path.join(f.root,'photo.bin');fs.symlinkSync(a,alias);f.history([user(alias)]);let calls=0;
  const api={...fs,promises:{...fs.promises,lstat:async value=>{const st=await fs.promises.lstat(value);if(value===b&&++calls===2){fs.unlinkSync(alias);fs.symlinkSync(b,alias);}return st;}}};
  const r=await f.make({fs:api}).run();assert.equal(r.status,'skipped');assert.deepEqual(f.trashed,[]);
});
test('B32 alias resolution has a strict count budget',async t=>{
  const f=fixture(t),file=f.image(),alias=path.join(f.root,'photo.bin');fs.symlinkSync(file,alias);f.history([user(alias)]);assert.equal((await f.make({limits:{maxAliases:0}}).run()).status,'skipped');assert.deepEqual(f.trashed,[]);
});
test('B32 old renderer image attachment prose with Chinese punctuation preserves both aliases',async t=>{
  const f=fixture(t),a=f.image(31),b=f.image(32),aliasA=path.join(f.root,'photo.png'),aliasB=path.join(f.root,'second.bin');fs.symlinkSync(a,aliasA);fs.symlinkSync(b,aliasB);
  f.history([user('请比较两张截图。\n\n（以上图片的本地路径：'+aliasA+'，'+aliasB+'）\n保留原来的内容。')]);
  const r=await f.make().run();assert.equal(r.status,'skipped');assert.deepEqual(f.trashed,[]);
});
