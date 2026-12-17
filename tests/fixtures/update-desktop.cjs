'use strict';
// Exercise the signed release, without launching either app or using the network.
const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),assert=require('node:assert/strict');
const {execFileSync:run}=require('node:child_process');
const {createRelease,verify,identity}=require('../../src/application-release');
const [base,next,dist]=process.argv.slice(2);
const root=fs.mkdtempSync(path.join(os.tmpdir(),'release-test-'));
const manifest=JSON.parse(JSON.parse(fs.readFileSync(path.join(dist,'release.json'))).body);
const key=fs.readFileSync(path.join(next,'Contents/Resources/app/build/release.pub'));
const version=JSON.parse(fs.readFileSync(path.join(base,'Contents/Resources/app/package.json'))).version;
async function exercise(kind){
 const dir=path.join(root,kind),bundle=path.join(dir,'桃桃的螃蟹.app');
 fs.mkdirSync(dir);
 run('/usr/bin/ditto',['--norsrc','--noqtn',base,bundle]);
 fs.writeFileSync(path.join(dir,'groups.json'),'test-messages');
 fs.writeFileSync(path.join(dir,'application-update.json'),JSON.stringify({url:'https://example.test/release.json',enabled:true,bucket:0}));
 const files=[];
 const app=createRelease({dir,bundle,version,id:manifest.id,key,fetcher:async url=>{
   const file=path.basename(url);files.push(file);
   const data=fs.readFileSync(path.join(dist,file));
   if(kind==='corrupt'&&file.endsWith('.delta'))data[1]^=1;
   return new Response(data);
 }});
 const delta=require('../../src/application-delta'),original=delta.applyDelta;
 if(kind==='fallback')delta.applyDelta=()=>{throw Error('simulated patch failure');};
 let state;
 try{state=await app.action(kind==='full'?'full':'auto');}finally{delta.applyDelta=original;}
 console.log(kind,state.message,files);
 assert.deepEqual(files,['release.json',kind==='full'?manifest.file:manifest.deltas[0].file,...(kind==='fallback'?[manifest.file]:[])]);
 if(kind==='fallback')assert.match(state.message,/改用整包/);
 assert.equal(identity(bundle),identity(base));
 app.commit();
 assert.equal(fs.readFileSync(path.join(dir,'groups.json'),'utf8'),'test-messages');
 if(kind==='corrupt'){assert.match(state.message,/未更新/);assert.equal(identity(bundle),identity(base));return;}
 verify(bundle,manifest);
 run('/usr/bin/diff',['-qr',next,bundle]);
 const old=fs.readdirSync(dir).find(x=>x.includes('备份'));
 assert.equal(identity(path.join(dir,old)),identity(base));
}
(async()=>{for(const mode of ['corrupt','delta','fallback','full'])await exercise(mode);console.log('signed desktop PASS');})()
.catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(root,{recursive:true,force:true}));
