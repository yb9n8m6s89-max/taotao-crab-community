const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const {createRemoteFiles} = require('../src/remote-files');

function fixture(t) {
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'remote-files-')));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const work=path.join(home,'work'), data=path.join(work,'private'), upload=path.join(home,'Downloads','手机上传');
  for(const p of [work,data,upload,path.join(home,'.ssh')]) fs.mkdirSync(p,{recursive:true});
  return {home,work,data,upload};
}
test('A1 remote preview validates cwd, canonical boundary, sensitive directories and special files',t=>{
  const {home,work,data}=fixture(t);
  fs.writeFileSync(path.join(work,'ok.txt'),'你好');
  fs.writeFileSync(path.join(data,'config.json'),'{}');
  fs.writeFileSync(path.join(home,'.ssh','key'),'fixture');
  fs.symlinkSync(home,path.join(work,'escape'));
  require('node:child_process').execFileSync('/usr/bin/mkfifo',[path.join(work,'pipe')]);
  const api=createRemoteFiles({home,dataDir:data,getConfig:()=>({workspaces:[work],currentWorkspace:work})});
  assert.equal(api.read({path:'ok.txt'}).text,'你好');
  for(const p of ['../.ssh/key','escape/.ssh/key','private/config.json','pipe']) assert.ok(api.read({path:p}).error,p);
  assert.ok(api.read({path:path.join(work,'ok.txt'),cwd:home}).error);
  assert.deepEqual(api.read({path:work}).entries.map(x=>x.name),['private','ok.txt']);
});
test('A19 remote attachments only accept ordinary files in upload root, rejecting symlink escape',t=>{
  const {home,work,data,upload}=fixture(t);
  const good=path.join(upload,'ok.txt'), outside=path.join(work,'secret.txt');
  fs.writeFileSync(good,'good');fs.writeFileSync(outside,'fixture');
  fs.symlinkSync(outside,path.join(upload,'escape.txt'));
  const api=createRemoteFiles({home,dataDir:data,getConfig:()=>({workspaces:[work],currentWorkspace:work})});
  assert.deepEqual(api.validateAttachments([good]),[good]);
  for(const paths of [[outside],[path.join(upload,'escape.txt')],[upload],null,Array(21).fill(good)]) assert.throws(()=>api.validateAttachments(paths));
});
test('A1 remote history rejects foreign workspaces and path-shaped session identifiers',t=>{
  const {home,work,data}=fixture(t);
  const api=createRemoteFiles({home,dataDir:data,getConfig:()=>({workspaces:[work],currentWorkspace:work})});
  assert.throws(()=>api.validateCommand({t:'open',cwd:home,sessionId:'known-session'}));
  for(const id of ['../other/session','../../config','/tmp/session','a\\b']) {
    assert.throws(()=>api.validateCommand({t:'open',cwd:work,sessionId:id}));
    assert.throws(()=>api.validateCommand({t:'open',cwd:work,convKey:id}));
  }
  assert.equal(api.validateCommand({t:'open',cwd:work,sessionId:'known-session'}).cwd,work);
});
test('A1 remote history IPC rechecks the resolved workspace after its removal',async t=>{
  const {home,work,data}=fixture(t);let cfg={workspaces:[work],currentWorkspace:work};
  const remoteFiles=createRemoteFiles({home,dataDir:data,getConfig:()=>cfg});
  const src=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
  const start=src.indexOf("handle('sessions:load-remote'");let handler,calls=0;
  const deleteSessionFile=require('../src/session-deletion').createSessionDeletion({resolveFile:()=>path.join(data,'history.jsonl'),getSessions:()=>new Map(),trashItem:async()=>{throw Error('unexpected deletion');}});
  vm.runInNewContext(src.slice(start,src.indexOf('\n});',start)+4),{handle:(name,fn)=>handler=fn,remoteFiles,deleteSessionFile,loadSession:()=>{calls++;return [];}});
  await handler({},work,'known-session');assert.equal(calls,1);
  cfg={workspaces:[],currentWorkspace:''};
  await assert.rejects(handler({},work,'known-session'));
  assert.equal(calls,1);
});
test('A18 foreign phone cannot cancel or replace an upload owned by another phone',t=>{
  const {home}=fixture(t), replies=[];
  const sandbox={module:{exports:{}},Buffer,setTimeout,clearTimeout,require:name=>name==='os'?{...require('node:os'),homedir:()=>home}:require('node:module').createRequire(path.resolve(__dirname,'../src/remote-upload.js'))(name)};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/remote-upload.js'),'utf8'),sandbox);
  const uploads=sandbox.module.exports.createUploads({send:p=>replies.push(p)});
  t.after(()=>uploads.reset());
  const start={t:'upload',from:'owner',id:'upload-123',seq:0,name:'ok.txt',size:4,data:Buffer.from('ab').toString('base64'),last:false};
  uploads.handle(start); assert.equal(replies.at(-1).ok,true);
  uploads.handle({t:'upload_cancel',from:'stranger',id:start.id});assert.equal(replies.at(-1).ok,false);
  uploads.handle({...start,from:'stranger'});assert.equal(replies.at(-1).ok,false);
  uploads.handle({...start,seq:1,data:Buffer.from('cd').toString('base64'),last:true});
  assert.equal(replies.at(-1).ok,true); assert.equal(fs.readFileSync(replies.at(-1).path,'utf8'),'abcd');
});
test('B16 desktop allows at most three active uploads and releases capacity on cancel',t=>{
  const {home}=fixture(t),replies=[];
  const sandbox={module:{exports:{}},Buffer,setTimeout,clearTimeout,require:name=>name==='os'?{...require('node:os'),homedir:()=>home}:require('node:module').createRequire(path.resolve(__dirname,'../src/remote-upload.js'))(name)};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/remote-upload.js'),'utf8'),sandbox);
  const uploads=sandbox.module.exports.createUploads({send:p=>replies.push(p)});t.after(()=>uploads.reset());
  const start={t:'upload',from:'owner',seq:0,name:'ok.txt',size:4,data:'YWI=',last:false};
  for(let i=0;i<3;i++){uploads.handle({...start,id:'upload-'+i});assert.equal(replies.at(-1).ok,true);}
  uploads.handle({...start,id:'upload-extra'});assert.equal(replies.at(-1).ok,false);assert.match(replies.at(-1).error,/3/);
  uploads.handle({t:'upload_cancel',from:'owner',id:'upload-1'});
  uploads.handle({...start,id:'upload-extra'});assert.equal(replies.at(-1).ok,true);
});
