'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createPlanStore,renderPlan,SECTION_LABELS}=require('../src/voice/plans');
const {createVoiceContext}=require('../src/voice/safety');
function fixture(t,extra={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'voice-plans-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const cwd=path.join(root,'project'),dataDir=path.join(root,'data');fs.mkdirSync(cwd);fs.mkdirSync(dataDir);
  const directory=path.join(dataDir,'plans'),policy=createVoiceContext({home:path.join(root,'home'),dataDir});
  const store=createPlanStore({directory,contextPolicy:policy,...extra});
  const draft={title:'测试方案',cwd,sections:{goal:'写一行 hello',background:'临时项目',steps:'1. 写入 test.txt',files:'test.txt',constraints:'不改其他文件',acceptance:'内容是 hello'}};
  return {root,cwd,dataDir,directory,store,draft,policy};
}
test('voice plans have six fixed sections, private persistence and no implicit project export',t=>{
  const h=fixture(t),plan=h.store.save(h.draft);assert.match(plan.id,/^[0-9a-f-]{36}$/);assert.equal(plan.revision,1);
  assert.deepEqual(Object.keys(plan.sections),Object.keys(SECTION_LABELS));assert.deepEqual(h.store.read(plan.id),plan);
  assert.equal(fs.statSync(path.join(h.directory,plan.id+'.json')).mode&0o777,0o600);assert.equal(fs.statSync(h.directory).mode&0o777,0o700);
  assert.deepEqual(fs.readdirSync(h.cwd),[]);assert.equal(h.store.list()[0].id,plan.id);
  const doc=renderPlan(plan);for(const label of Object.values(SECTION_LABELS))assert.ok(doc.includes('## '+label));
});
test('voice plans use revisions to reject stale edits without losing saved work',t=>{
  const h=fixture(t),one=h.store.save(h.draft),two=h.store.save({...one,title:'修改后'});
  assert.equal(two.revision,2);assert.equal(two.id,one.id);assert.throws(()=>h.store.save({...one,title:'stale'}),/版本/);
  const restarted=createPlanStore({directory:h.directory,contextPolicy:h.policy});assert.equal(restarted.read(one.id).title,'修改后');
  assert.throws(()=>h.store.read('../config'));assert.throws(()=>h.store.save({...h.draft,id:'not-id'}));
});
test('voice plan validation redacts known secrets and rejects malformed or unbounded drafts',t=>{
  const h=fixture(t),secret='synthetic-plan-secret';const plan=h.store.save({...h.draft,title:secret,sections:{...h.draft.sections,background:secret}},{secrets:[secret]});
  assert.doesNotMatch(fs.readFileSync(path.join(h.directory,plan.id+'.json'),'utf8'),/synthetic-plan-secret/);
  assert.throws(()=>h.store.save({...h.draft,title:'x'.repeat(201)}));assert.throws(()=>h.store.save({...h.draft,sections:{goal:'missing'}}));
  assert.throws(()=>h.store.save({...h.draft,sections:{...h.draft.sections,steps:'x'.repeat(128*1024)}}));
  assert.throws(()=>h.store.save({...h.draft,cwd:h.dataDir}));
});
test('explicit project export is private, cannot overwrite a file and rejects symlink folders',t=>{
  const h=fixture(t),plan=h.store.save(h.draft);assert.throws(()=>h.store.export(plan.id,{revision:1}));
  const out=h.store.export(plan.id,{revision:1,confirmed:true});assert.ok(out.startsWith(path.join(h.cwd,'docs/plans')+path.sep));assert.equal(fs.statSync(out).mode&0o777,0o600);
  assert.throws(()=>h.store.export(plan.id,{revision:1,confirmed:true}));assert.match(fs.readFileSync(out,'utf8'),/写一行 hello/);
  const h2=fixture(t);fs.symlinkSync(h.root,path.join(h2.cwd,'docs'));const two=h2.store.save(h2.draft);assert.throws(()=>h2.store.export(two.id,{revision:1,confirmed:true}));
});
test('plan limits never evict existing records and corrupt or substituted files are not accepted',t=>{
  const h=fixture(t,{maxPlans:1}),one=h.store.save(h.draft);assert.throws(()=>h.store.save(h.draft),/上限/);assert.equal(h.store.read(one.id).title,h.draft.title);
  const target=path.join(h.directory,one.id+'.json');fs.writeFileSync(target,'{');assert.throws(()=>h.store.read(one.id));assert.equal(h.store.list().length,0);
  fs.unlinkSync(target);fs.symlinkSync(path.join(h.cwd,'private.json'),target);assert.throws(()=>h.store.read(one.id));
});
test('raw draft size is rejected before secret processing or workspace access',t=>{
  const h=fixture(t);let called=false;
  const guard=createPlanStore({directory:path.join(h.dataDir,'bounded'),contextPolicy:{resolveWorkspace(){called=true;throw Error('workspace accessed');}}});
  const huge='x'.repeat(1024*1024);
  assert.throws(()=>guard.save({...h.draft,sections:{...h.draft.sections,steps:huge}},{secrets:[null]}),/上限/);
  assert.equal(called,false);assert.throws(()=>guard.save({...h.draft,title:huge}),/标题/);
});
