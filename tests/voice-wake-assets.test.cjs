'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),fsp=fs.promises,path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const installer=path.resolve(__dirname,'../scripts/install-wake.cjs'),packer=path.resolve(__dirname,'../scripts/pack-wake.js');
test('verified download rejects bad digest and oversized bytes before publishing an asset',async t=>{
  assert.ok(fs.existsSync(installer),'wake installer must exist');const {downloadVerified}=require(installer),dir=await fsp.mkdtemp(path.join(os.tmpdir(),'wake-assets-'));t.after(()=>fsp.rm(dir,{recursive:true,force:true}));
  const output=path.join(dir,'asset'),body=Buffer.from('public fixture'),digest=crypto.createHash('sha256').update(body).digest('hex');
  await assert.rejects(downloadVerified({url:'https://example.invalid/a',output,digest:'0'.repeat(64),algorithm:'sha256',maxBytes:1024,fetch:async()=>new Response(body)}));assert.equal(fs.existsSync(output),false);
  await assert.rejects(downloadVerified({url:'https://example.invalid/a',output,digest,algorithm:'sha256',maxBytes:3,fetch:async()=>new Response(body)}));assert.equal(fs.existsSync(output),false);
  await downloadVerified({url:'https://example.invalid/a',output,digest,algorithm:'sha256',maxBytes:1024,fetch:async()=>new Response(body)});assert.deepEqual(await fsp.readFile(output),body);
  await assert.rejects(downloadVerified({url:'https://example.invalid/a',output,digest,algorithm:'sha256',maxBytes:1024,fetch:async()=>new Response(body)}));assert.deepEqual(await fsp.readFile(output),body);
});
test('packaging copies runtime licenses and worker but excludes models and refuses escaping symlinks',async t=>{
  assert.ok(fs.existsSync(packer),'wake packer must exist');const {copyWakeEngine}=require(packer),root=await fsp.mkdtemp(path.join(os.tmpdir(),'wake-pack-'));t.after(()=>fsp.rm(root,{recursive:true,force:true}));
  const runtimeDirectory=path.join(root,'runtime');await fsp.mkdir(runtimeDirectory);await fsp.writeFile(path.join(runtimeDirectory,'LICENSE'),'Apache-2.0');await fsp.writeFile(path.join(runtimeDirectory,'data.js'),'module.exports={}');
  const files=[];for(const name of ['LICENSE','data.js']){const b=await fsp.readFile(path.join(runtimeDirectory,name));files.push({path:name,size:b.length,sha256:crypto.createHash('sha256').update(b).digest('hex')});}await fsp.writeFile(path.join(runtimeDirectory,'wake-manifest.json'),JSON.stringify({version:1,files}));
  const captureBin=path.join(root,'capture'),workerPath=path.join(root,'worker.cjs');await fsp.writeFile(captureBin,'bin');await fsp.chmod(captureBin,0o700);await fsp.writeFile(workerPath,'worker');
  const target=path.join(root,'app-build');await copyWakeEngine({runtimeDirectory,captureBin,workerPath,target});assert.equal(await fsp.readFile(path.join(target,'wake-runtime/LICENSE'),'utf8'),'Apache-2.0');assert.equal(await fsp.readFile(path.join(target,'voice-wake-worker.cjs'),'utf8'),'worker');assert.deepEqual((await fsp.readdir(target)).sort(),['voice-wake-worker.cjs','wake-capture','wake-runtime']);
  await fsp.symlink('/etc/passwd',path.join(runtimeDirectory,'escape'));await assert.rejects(copyWakeEngine({runtimeDirectory,captureBin,workerPath,target:path.join(root,'bad')}));
});
test('signature refresh only updates existing safe files and rejects unsafe manifest paths first',async t=>{
  const {refreshWakeManifest}=require(packer);assert.equal(typeof refreshWakeManifest,'function');const root=await fsp.mkdtemp(path.join(os.tmpdir(),'wake-sign-'));t.after(()=>fsp.rm(root,{recursive:true,force:true}));
  await fsp.writeFile(path.join(root,'native.node'),'before');const manifest={version:1,files:[{path:'native.node',size:6,sha256:crypto.createHash('sha256').update('before').digest('hex')}]};await fsp.writeFile(path.join(root,'wake-manifest.json'),JSON.stringify(manifest));await fsp.writeFile(path.join(root,'native.node'),'after signing');await refreshWakeManifest(root);const updated=JSON.parse(await fsp.readFile(path.join(root,'wake-manifest.json'),'utf8'));assert.equal(updated.files[0].size,13);assert.equal(updated.files[0].sha256,crypto.createHash('sha256').update('after signing').digest('hex'));
  updated.files.push({path:'../outside',size:1,sha256:'0'.repeat(64)});const invalid=JSON.stringify(updated);await fsp.writeFile(path.join(root,'wake-manifest.json'),invalid);await assert.rejects(refreshWakeManifest(root));assert.equal(await fsp.readFile(path.join(root,'wake-manifest.json'),'utf8'),invalid);
});
