'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {begin,verify,isCurrent}=require('../src/group-chat/delivery-evidence');
function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'crab-proof-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const cwd=path.join(dir,'project'); fs.mkdirSync(cwd);
  return {dir,cwd,write:(name,text)=>fs.writeFileSync(path.join(cwd,name),text)};
}

test('verification runs an offline project command with a fresh home and blocks external writes and network', {skip:process.platform!=='darwin'}, async t=>{
  const {dir,cwd,write}=fixture(t), outside=path.join(dir,'unrelated-file');
  write('package.json',JSON.stringify({scripts:{test:'node --test verify.test.cjs'}}));
  const baseline=await begin(cwd);
  write('verify.test.cjs',`const {test}=require('node:test'), fs=require('node:fs'), net=require('node:net'), assert=require('node:assert/strict');
test('local protection', async () => {
  assert.throws(()=>fs.writeFileSync(${JSON.stringify(outside)},'changed'), {code:'EPERM'});
  assert.ok(!process.env.CLAUDE_CODE_OAUTH_TOKEN);
  fs.writeFileSync(require('node:path').join(process.env.TMPDIR,'scratch'),'ok');
  await new Promise((resolve,reject)=>{const socket=net.connect(443,'127.0.0.1');socket.once('connect',()=>{socket.destroy();reject(Error('network allowed'))});socket.once('error',e=>{if(e.code==='EPERM'||e.code==='EACCES') resolve();else reject(e)});});
});`);
  const receipt=await verify(cwd,baseline);
  assert.equal(receipt.passed,true,JSON.stringify(receipt));
  assert.equal(receipt.tests[0].command,'npm test --offline');
  assert.equal(fs.existsSync(outside),false);
  assert.equal(await isCurrent(cwd,receipt),true);
  write('changed.md','outside edit'); assert.equal(await isCurrent(cwd,receipt),false);
});

test('failed project checks and missing tests leave delivery open', {skip:process.platform!=='darwin'}, async t=>{
  const {cwd,write}=fixture(t); const baseline=await begin(cwd);
  write('result.cjs','exports.price=0;');
  assert.deepEqual((await verify(cwd,baseline)).tests,[]);
  write('price.test.cjs',"require('node:assert/strict').equal(require('./result.cjs').price,100)");
  const receipt=await verify(cwd,baseline);
  assert.equal(receipt.passed,false); assert.notEqual(receipt.tests[0].code,0);
  assert.match(receipt.tests[0].command,/price\.test\.cjs/);
});

test('损坏的 package.json 给出未通过的原因，不能误报交付',async t=>{
 const {cwd,write}=fixture(t),base=await begin(cwd);
 write('package.json','{"scripts":');
 write('empty.test.cjs','');
 const result=await verify(cwd,base);
 assert.equal(result.passed,false);
 assert.match(result.reason,/package.json/);
 assert.deepEqual(result.tests,[]);
});

test('本地 Node 和 npm 可运行，验证进程仍不能读取个人文件',{skip:process.platform!=='darwin'},async t=>{
 const {cwd,write}=fixture(t),old=process.env.HOME;
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'isolated-home-'));
 t.after(()=>{if(old===undefined)delete process.env.HOME;else process.env.HOME=old;fs.rmSync(home,{recursive:true,force:true});});
 process.env.HOME=home;
 const bin=path.join(home,'.local/bin');
 fs.mkdirSync(bin,{recursive:true});
 fs.writeFileSync(path.join(home,'private.txt'),'fixture');
 fs.copyFileSync(process.execPath,path.join(bin,'node'),fs.constants.COPYFILE_FICLONE);
 fs.chmodSync(path.join(bin,'node'),0o700);
 fs.writeFileSync(path.join(bin,'npm'),'#!/bin/sh\nexport USED_LOCAL_NPM=1\nexec node --test local.test.cjs\n',{mode:0o700});
 const base=await begin(cwd);
 for(const npm of [false,true]){
   if(npm)write('package.json',JSON.stringify({scripts:{test:'node --test local.test.cjs'}}));
   write('local.test.cjs',"const assert=require('node:assert/strict');assert.equal(process.execPath,"+JSON.stringify(fs.realpathSync(path.join(bin,'node')))+");"+
     (npm?'assert(process.env.USED_LOCAL_NPM);':'')+
     "assert.throws(()=>require('node:fs').readFileSync("+JSON.stringify(path.join(home,'private.txt'))+"),{code:'EPERM'});");
   const result=await verify(cwd,base);
   assert.equal(result.passed,true,JSON.stringify(result));
 }
});

test('unsupported platforms reject delivery instead of executing without isolation', {skip:process.platform==='darwin'}, async t=>{
  const {cwd,write}=fixture(t);
  const baseline=await begin(cwd);
  write('project.test.cjs',"require('node:fs').writeFileSync('unprotected.txt','ran')");
  await assert.rejects(verify(cwd,baseline),/隔离测试运行器/);
  assert.equal(fs.existsSync(path.join(cwd,'unprotected.txt')),false);
});
