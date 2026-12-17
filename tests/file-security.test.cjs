const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createPathPolicy} = require('../src/path-policy');
const {atomicWriteJson, readJsonWithBackup} = require('../src/atomic-file');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crab-path-test-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const root = path.join(dir, 'workspace'); fs.mkdirSync(root);
  return {dir, root};
}
test('A1/A3/A4 realpath rejects escapes, sibling prefixes, symlinks and sensitive directories', t => {
  const {dir,root} = fixture(t);
  const outside = path.join(dir, 'outside.txt'); fs.writeFileSync(outside, 'outside');
  fs.writeFileSync(path.join(root,'ok.txt'),'ok');
  fs.symlinkSync(dir,path.join(root,'escape'));
  const secret = path.join(root,'.ssh'); fs.mkdirSync(secret); fs.writeFileSync(path.join(secret,'key'),'fixture');
  const p = createPathPolicy({roots:[root],denied:[secret]});
  assert.equal(p.resolveRead('ok.txt',{cwd:root}), fs.realpathSync(path.join(root,'ok.txt')));
  for (const value of [outside,'../outside.txt','escape/outside.txt','.ssh/key']) assert.throws(() => p.resolveRead(value,{cwd:root}));
  assert.throws(() => p.resolveRead('ok.txt',{cwd:dir}));
  assert.throws(() => p.resolveWrite('escape/new.txt',{cwd:root}));
  assert.equal(p.resolveWrite('new/sub/out.png',{cwd:root}),path.join(fs.realpathSync(root),'new/sub/out.png'));
});
test('A1 rejects FIFO without opening it and rejects directories as file reads', t => {
  const {root} = fixture(t);
  const fifo = path.join(root,'pipe');
  require('node:child_process').execFileSync('/usr/bin/mkfifo',[fifo]);
  const p = createPathPolicy({roots:[root]});
  assert.throws(() => p.resolveRead(fifo));
  assert.throws(() => p.resolveRead(root));
  assert.equal(p.resolveRead(root,{kind:'directory'}),fs.realpathSync(root));
});
test('A8/A9 atomic JSON is 0600 and preserves last valid backup', t => {
  const {dir} = fixture(t); const file = path.join(dir,'data','config.json');
  atomicWriteJson(file,{permissionMode:'default'});
  atomicWriteJson(file,{permissionMode:'acceptEdits'});
  assert.equal(fs.statSync(file).mode & 0o777,0o600);
  assert.equal(fs.statSync(file+'.bak').mode & 0o777,0o600);
  fs.writeFileSync(file,'{broken');
  let reported = false;
  const recovered = readJsonWithBackup(file,{fallback:{disabled:true},onError:()=>reported=true});
  assert.equal(recovered.permissionMode,'default'); assert.equal(reported,true);
  fs.writeFileSync(file+'.bak','broken');
  assert.deepEqual(readJsonWithBackup(file,{fallback:{disabled:true}}),{disabled:true});
});
