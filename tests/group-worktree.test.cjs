'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {createIsolatedGroup} = require('../src/group-chat/worktree');
const {createGroupChatStore} = require('../src/group-chat/store');

function fixture(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'crab-isolated-checkout-')));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const source = path.join(tmp,'源 项目');
  fs.mkdirSync(source);
  const git = (...args) => execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null',...args],{cwd:source,encoding:'utf8',
    env:{HOME:tmp,PATH:'/usr/bin:/bin',LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:''},stdio:['ignore','pipe','pipe']}).trim();
  git('init','--initial-branch=main');
  fs.writeFileSync(path.join(source,'app.js'),'module.exports=1;\n');
  git('add','app.js');git('-c','user.name=test','-c','user.email=test@localhost','commit','-m','fixture');
  const store = createGroupChatStore(path.join(tmp,'data'));
  const input = {cwd:source,name:'Test team',members:[{id:'dev',name:'Dev',engineId:'codex',engineType:'agent'}]};
  return {source,git,input,store,tmp};
}
const local={skip:process.platform!=='darwin'};

test('isolated desktop groups get distinct clean detached worktrees; deleting a chat retains its work',local,async t=>{
  const {source,git,store,input}=fixture(t);
  const hook=path.join(source,'.git','hooks','post-checkout');
  fs.writeFileSync(hook,'#!/bin/sh\ntouch "'+path.join(source,'hook-ran')+'"\n',{mode:0o700});
  const [one,two]=await Promise.all([createIsolatedGroup(input,store.createGroup),createIsolatedGroup(input,store.createGroup)]);
  assert.notEqual(one.cwd,two.cwd);
  assert.equal(path.dirname(one.cwd),path.join(source,'.crab-worktrees'));
  assert.equal(fs.readFileSync(path.join(one.cwd,'app.js'),'utf8'),'module.exports=1;\n');
  fs.writeFileSync(path.join(one.cwd,'app.js'),'modified');
  assert.equal(fs.readFileSync(path.join(two.cwd,'app.js'),'utf8'),'module.exports=1;\n');
  assert.equal(git('status','--porcelain','--untracked-files=all'),'');
  assert.equal(git('branch','--show-current'),'main');
  assert.equal(fs.existsSync(path.join(source,'hook-ran')),false);
  store.deleteGroup(one.id);
  assert.equal(fs.readFileSync(path.join(one.cwd,'app.js'),'utf8'),'modified');
  await assert.rejects(createIsolatedGroup({...input,cwd:one.cwd},store.createGroup),/嵌套/);
});

test('dirty tracked or untracked inputs, linked containers and non-root selections leave the source intact',local,async t=>{
  const {source,git,store,input,tmp}=fixture(t);
  fs.writeFileSync(path.join(source,'pending.txt'),'not committed');
  await assert.rejects(createIsolatedGroup(input,store.createGroup),/未跟踪/);
  fs.unlinkSync(path.join(source,'pending.txt'));
  fs.appendFileSync(path.join(source,'app.js'),'// user edit');
  await assert.rejects(createIsolatedGroup(input,store.createGroup),/未提交/);
  assert.match(fs.readFileSync(path.join(source,'app.js'),'utf8'),/user edit/);
  git('restore','app.js');
  fs.mkdirSync(path.join(source,'sub'));
  await assert.rejects(createIsolatedGroup({...input,cwd:path.join(source,'sub')},store.createGroup),/根目录/);
  const outside = path.join(tmp,'outside');fs.mkdirSync(outside);
  fs.symlinkSync(outside,path.join(source,'.crab-worktrees'));
  await assert.rejects(createIsolatedGroup(input,store.createGroup));
  assert.deepEqual(fs.readdirSync(outside),[]);
  assert.equal(store.listGroups().length,0);
});

test('failed group creation removes only its new clean worktree',local,async t=>{
  const {source,git,store,input}=fixture(t);
  const keep=await createIsolatedGroup(input,store.createGroup);
  const before=git('worktree','list','--porcelain');
  await assert.rejects(createIsolatedGroup({...input,members:[]},store.createGroup),/成员|协作/);
  assert.equal(git('worktree','list','--porcelain'),before);
  assert.deepEqual(fs.readdirSync(path.join(source,'.crab-worktrees')).sort(),['.gitignore',path.basename(keep.cwd)].sort());
});
test('删除隔离群仅回收其未变化且未共享的工作区，保留未提交内容',local,async t=>{
 const {source,store,input}=fixture(t);
 const {retireCheckout}=require('../src/group-chat/worktree');
 const g=await createIsolatedGroup(input,store.createGroup);
 const persisted=store.getGroup(g.id);store.deleteGroup(g.id);
 assert.equal(await retireCheckout(persisted,()=>true),false);
 const notes=path.join(g.cwd,'notes.txt');fs.writeFileSync(notes,'keep');
 assert.equal(await retireCheckout(persisted,()=>false),false);
 assert.equal(fs.readFileSync(notes,'utf8'),'keep');fs.unlinkSync(notes);
 assert.equal(await retireCheckout(persisted,()=>false),true);
 assert(!fs.existsSync(g.cwd));assert(fs.existsSync(path.join(source,'app.js')));
});
