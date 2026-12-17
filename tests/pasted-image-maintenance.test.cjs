'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createPastedImageMaintenance}=require('../src/pasted-image-maintenance');
function harness(extra={}){
  const timers=[],runs=[],reports=[];
  const maintenance=createPastedImageMaintenance({imageDir:'/fixture/images',getProjectsDir:async()=>['/fixture/projects'],trashItem:async()=>{},
    createCleanup:options=>({run:async({signal})=>{runs.push({options,signal});return {status:'complete',trashed:[]};}}),
    onResult:r=>reports.push(r),setTimer:(fn,ms)=>{const t={fn,ms,unref(){}};timers.push(t);return t;},clearTimer:t=>{if(t)t.cleared=true;},...extra});
  return {maintenance,timers,runs,reports};
}
test('B32 daily maintenance waits for startup, runs once per day and stops its own timer',async()=>{
  const h=harness();h.maintenance.start();h.maintenance.start();assert.equal(h.timers.length,1);assert.equal(h.runs.length,0);
  assert.equal(h.timers[0].ms,60000);await h.timers[0].fn();assert.equal(h.runs.length,1);assert.equal(h.timers[1].ms,86400000);
  await h.timers[1].fn();assert.equal(h.runs.length,2);await h.maintenance.stop();assert.equal(h.timers[2].cleared,true);
  await h.timers[2].fn();assert.equal(h.runs.length,2);
});
test('B32 isolated development and active CLI work never start automatic cleanup',async()=>{
  for(const extra of [{enabled:false},{canRun:()=>false}]){const h=harness(extra);h.maintenance.start();if(h.timers[0])await h.timers[0].fn();assert.equal(h.runs.length,0);await h.maintenance.stop();}
});
test('B32 currently used screenshots stay protected and a full protection set fails closed',async()=>{
  const h=harness({maxProtected:2});h.maintenance.protect('/fixture/images/paste-one.png');h.maintenance.protect('/another/paste-two.png');await h.maintenance.run();
  assert.equal(h.runs[0].options.isProtected('/fixture/images/paste-one.png'),true);assert.equal(h.runs[0].options.isProtected('/fixture/images/paste-two.png'),true);
  assert.equal(h.runs[0].options.isProtected('/fixture/images/PASTE-ONE.PNG'),true,'case-insensitive filesystem aliases must remain protected');
  h.maintenance.protect('/fixture/images/paste-third.png');assert.equal((await h.maintenance.run()).status,'skipped');assert.equal(h.runs.length,1);await h.maintenance.stop();
});
test('B32 shutdown aborts an in-flight scan, awaits it, and concurrent runs share one scan',async()=>{
  let release,signal;const h=harness({createCleanup:()=>({run:input=>{signal=input.signal;return new Promise(r=>release=r);}})});
  const one=h.maintenance.run();assert.equal(h.maintenance.run(),one);await new Promise(r=>setImmediate(r));
  let stopped=false;const stopping=h.maintenance.stop().then(()=>stopped=true);assert.equal(signal.aborted,true);assert.equal(stopped,false);
  release({status:'aborted',trashed:[]});await stopping;assert.equal(stopped,true);assert.equal((await h.maintenance.run()).status,'skipped');
});
test('B32 failure to resolve histories is reported without propagating private error text',async()=>{
  const h=harness({getProjectsDir:async()=>{throw Error('private path or provider detail');}});h.maintenance.start();await h.timers[0].fn();
  assert.equal(h.reports[0].status,'skipped');assert.doesNotMatch(JSON.stringify(h.reports),/private path|provider detail/);assert.equal(h.timers[1].ms,86400000);await h.maintenance.stop();
});
const DAY=86400000;
function realFixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pasted-maintenance-')),imageDir=path.join(root,'images'),projectsDir=path.join(root,'projects'),trashDir=path.join(root,'trash');
  for(const dir of [imageDir,projectsDir,trashDir])fs.mkdirSync(dir);
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const wall=Date.now(),trashed=[];
  function image(days){const file=path.join(imageDir,`paste-${Math.floor(wall-days*DAY)}.png`);fs.writeFileSync(file,'image');fs.utimesSync(file,new Date(wall-days*DAY),new Date(wall-days*DAY));return file;}
  function history(text){fs.writeFileSync(path.join(projectsDir,'session.jsonl'),JSON.stringify({type:'user',message:{role:'user',content:[{type:'text',text}]}})+'\n');}
  function maintenance(){return createPastedImageMaintenance({imageDir,getProjectsDir:async()=>[projectsDir],enabled:true,
    trashItem:async file=>{trashed.push(path.basename(file));fs.renameSync(file,path.join(trashDir,path.basename(file)));}});}
  return {image,history,maintenance,trashed,projectsDir};
}
test('F5 current attachments are protected while the process keeps them in memory',async t=>{
  const f=realFixture(t),active=f.image(31),orphan=f.image(32);f.history('no images');
  const maintenance=f.maintenance();maintenance.protect(active);
  const result=await maintenance.run();
  assert.equal(result.status,'complete');assert.equal(fs.existsSync(active),true,'the active attachment must stay available');
  assert.equal(fs.existsSync(orphan),false);assert.deepEqual(f.trashed,[path.basename(orphan)]);
});
test('F5 restart protection relies on history references and still cleans only unreferenced old images',async t=>{
  const f=realFixture(t),referenced=f.image(31),orphan=f.image(32);f.history(path.basename(referenced));
  const result=await f.maintenance().run();
  assert.equal(result.status,'complete');assert.equal(result.referenced,1);
  assert.equal(fs.existsSync(referenced),true,'history reference survives a restart without in-memory protection');
  assert.equal(fs.existsSync(orphan),false);assert.deepEqual(f.trashed,[path.basename(orphan)]);
});
test('F5 unknown or incomplete history keeps the cleanup round conservative after restart',async t=>{
  const f=realFixture(t),old=f.image(31);f.history('safe');
  fs.writeFileSync(path.join(f.projectsDir,'session.jsonl'),'{broken}\n');
  const result=await f.maintenance().run();
  assert.equal(result.status,'skipped');assert.equal(fs.existsSync(old),true);assert.deepEqual(f.trashed,[]);
});
