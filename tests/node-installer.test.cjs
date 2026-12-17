'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {installNode,nodeBinDir}=require('../src/node-installer');
function fixture(t){const toolsDir=fs.mkdtempSync(path.join(os.tmpdir(),'node-install-'));t.after(()=>fs.rmSync(toolsDir,{recursive:true,force:true}));fs.mkdirSync(path.join(toolsDir,'node/bin'),{recursive:true});fs.writeFileSync(path.join(toolsDir,'node/bin/node'),'existing');return toolsDir;}
function remote({badHash=false}={}){const archive=Buffer.from('fixture archive'),hash=crypto.createHash('sha256').update(archive).digest('hex');return async url=>new Response(url.endsWith('index.json')?JSON.stringify([{version:'v26.0.0',lts:'fixture'}]):url.endsWith('SHASUMS256.txt')?`${badHash?'0'.repeat(64):hash}  node-v26.0.0-darwin-${process.arch==='arm64'?'arm64':'x64'}.tar.gz\n`:archive);}
test('B20 failed checksum or extraction keeps the existing Node installation usable',async t=>{
  const toolsDir=fixture(t);let extracted=false;
  await assert.rejects(installNode({toolsDir,fetchImpl:remote({badHash:true}),extract:async()=>{extracted=true;}}),/SHA|校验/);assert.equal(extracted,false);
  await assert.rejects(installNode({toolsDir,fetchImpl:remote(),extract:async()=>{throw new Error('fixture extraction failure');}}),/extraction/);
  assert.equal(fs.readFileSync(path.join(nodeBinDir(toolsDir),'node'),'utf8'),'existing');
  assert.equal(fs.existsSync(path.join(toolsDir,'node-current.json')),false);
  assert.equal(fs.readdirSync(path.join(toolsDir,'node-versions')).length,0);
});
test('B20 a verified usable Node becomes current atomically while the old binary stays intact',async t=>{
  const toolsDir=fixture(t);
  await installNode({toolsDir,fetchImpl:remote(),extract:async(_archive,dir)=>{fs.mkdirSync(path.join(dir,'bin'));fs.writeFileSync(path.join(dir,'bin/node'),'replacement');},check:async()=>true});
  assert.equal(fs.readFileSync(path.join(nodeBinDir(toolsDir),'node'),'utf8'),'replacement');assert.equal(fs.readFileSync(path.join(toolsDir,'node/bin/node'),'utf8'),'existing');
  assert.equal(fs.statSync(path.join(toolsDir,'node-current.json')).mode&0o777,0o600);
  assert.equal(fs.readdirSync(toolsDir).some(x=>x.endsWith('.tar.gz')),false);
});
test('B20 installation pipelines enable pipefail so download errors cannot look successful',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../src/setup.js'),'utf8');assert.match(source,/run\('\/bin\/bash',\s*\['-o',\s*'pipefail',\s*'-c',\s*script\]/);
});
