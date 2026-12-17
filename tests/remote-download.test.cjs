'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {createDownloads,MAX_SIZE,CHUNK}=require('../src/remote-download');
const base=process.env.CD_TEST_TMP || require('node:os').tmpdir();fs.mkdirSync(base,{recursive:true});
function fixture(t){
 const root=fs.mkdtempSync(path.join(base,'download-test-')),work=path.join(root,'work'),other=path.join(root,'other'),data=path.join(root,'data');for(const d of [work,other,data])fs.mkdirSync(d);
 const helper=path.join(root,'helper');execFileSync('cc',['-std=c11','-D_DARWIN_C_SOURCE','-O2','-Wall','-Wextra','-Werror','scripts/phone-file-helper.c','-o',helper]);
 const messages=[],frames=[];let cfg={workspaces:[work,other],currentWorkspace:other};
 const api=createDownloads({getConfig:()=>cfg,dataDir:data,helper,send:m=>{messages.push(m);return true;},sendBinary:(h,b)=>{frames.push({header:h,payload:Buffer.from(b)});return true;}});
 t.after(async()=>{await api.reset();fs.rmSync(root,{recursive:true,force:true});});
 const msg={t:'download',from:'phone',source:'a'.repeat(64),reqId:'job-1',cwd:work,path:'ok.txt'};
 const ack=(seq,received)=>api.handle({...msg,t:'download_ack',seq,received});
 return {root,work,other,data,api,messages,frames,msg,ack,setConfig:c=>cfg=c};
}
test('download only reads one bounded chunk after each matching phone ACK, then completes',async t=>{
 const f=fixture(t),bytes=Buffer.alloc(CHUNK+17,7);fs.writeFileSync(path.join(f.work,'ok.txt'),bytes);
 await f.api.handle(f.msg);assert.equal(f.messages.at(-1).t,'download_ready');assert.equal(f.frames.length,0);
 await f.ack(-1,0);assert.equal(f.frames.length,1);assert.equal(f.frames[0].payload.length,CHUNK);
 await f.api.handle({...f.msg,t:'download_ack',from:'foreign',seq:0,received:CHUNK});assert.equal(f.frames.length,1);
 await f.ack(0,CHUNK);assert.equal(f.frames.length,2);assert.equal(f.messages.at(-1).t,'download_ready');
 await f.ack(1,bytes.length);assert.equal(f.messages.at(-1).t,'download_complete');assert.deepEqual(Buffer.concat(f.frames.map(x=>x.payload)),bytes);
});
test('download requires explicit workspace, rejects foreign roots, sensitive files, symlinks, hardlinks and >500MB',async t=>{
 const f=fixture(t);fs.writeFileSync(path.join(f.work,'ok.txt'),'ok');fs.writeFileSync(path.join(f.other,'foreign.txt'),'foreign');fs.symlinkSync(f.other,path.join(f.work,'escape'));fs.linkSync(path.join(f.work,'ok.txt'),path.join(f.work,'hard'));
 for(const name of ['.env','.env.local','private.pem','id_rsa.pub','a.key','helpers.json'])fs.writeFileSync(path.join(f.work,name),'fixture');
 const huge=fs.openSync(path.join(f.work,'big'),'w');fs.ftruncateSync(huge,MAX_SIZE+1);fs.closeSync(huge);
 for(const p of ['../other/foreign.txt',path.join(f.other,'foreign.txt'),'escape/foreign.txt','ok.txt','.env','.env.local','private.pem','id_rsa.pub','a.key','helpers.json','big']){
  await f.api.handle({...f.msg,path:p});assert.equal(f.messages.at(-1).t,'download_error',p);assert.ok(f.messages.at(-1).error,p);
 }
 await f.api.handle({...f.msg,cwd:undefined,path:'big'});assert.match(f.messages.at(-1).error,/工作区/);
});
test('folder zip filters secrets/dependencies/links, preserves names and is deleted on success, cancel and disconnect',async t=>{
 const f=fixture(t),folder=path.join(f.work,'代码 空格');fs.mkdirSync(folder);fs.writeFileSync(path.join(folder,'你好.js'),'hello');
 for(const d of ['.git','node_modules']){fs.mkdirSync(path.join(folder,d));fs.writeFileSync(path.join(folder,d,'secret'),'fixture');}
 for(const n of ['.env','helpers.json','x.pem','id_rsa','x.key'])fs.writeFileSync(path.join(folder,n),'fixture');fs.symlinkSync(f.other,path.join(folder,'escape'));
 for(const end of ['success','cancel','disconnect']){
  await f.api.handle({...f.msg,path:'代码 空格'});const ready=f.messages.at(-1);assert.equal(ready.t,'download_ready');assert.match(ready.name,/\.zip$/);
  assert.ok(fs.readdirSync(path.join(f.data,'remote-downloads')).length);
  if(end==='success'){await f.ack(-1,0);let seq=0,received=0;while(f.messages.at(-1).t!=='download_complete'){const frame=f.frames.at(-1);received+=frame.payload.length;await f.ack(seq++,received);}
   const zip=path.join(f.root,'check.zip');fs.writeFileSync(zip,f.frames.at(-1).payload);const names=execFileSync('/usr/bin/unzip',['-Z1',zip],{encoding:'utf8'});assert.match(names,/你好.js/);assert.doesNotMatch(names,/\.env|helpers|\.pem|id_rsa|\.key|node_modules|\.git|escape/);
  }else if(end==='cancel')await f.api.handle({...f.msg,t:'download_cancel'});else await f.api.disconnect({from:f.msg.from,source:f.msg.source});
  assert.deepEqual(fs.readdirSync(path.join(f.data,'remote-downloads')),[]);
 }
});
test('cancel during archive preparation cannot send a late ready and cleans all staging',async t=>{
 const f=fixture(t);fs.mkdirSync(path.join(f.work,'dir'));fs.writeFileSync(path.join(f.work,'dir','one'),Buffer.alloc(CHUNK*2));
 const preparing=f.api.handle({...f.msg,path:'dir'});await f.api.handle({...f.msg,t:'download_cancel'});await preparing;
 assert.ok(!f.messages.some(m=>m.t==='download_ready'));assert.deepEqual(fs.readdirSync(path.join(f.data,'remote-downloads')),[]);
});
test('ancestor swaps, changed file identity and removed workspaces never send a late chunk',async t=>{
 const f=fixture(t),sub=path.join(f.work,'sub');fs.mkdirSync(sub);fs.writeFileSync(path.join(sub,'ok.txt'),'safe');fs.writeFileSync(path.join(f.other,'ok.txt'),'private');
 await f.api.handle({...f.msg,path:'sub/ok.txt'});fs.renameSync(sub,sub+'-moved');fs.symlinkSync(f.other,sub);await f.ack(-1,0);assert.equal(f.messages.at(-1).t,'download_error');assert.equal(f.frames.length,0);
 fs.unlinkSync(sub);fs.renameSync(sub+'-moved',sub);await f.api.handle({...f.msg,path:'sub/ok.txt'});fs.writeFileSync(path.join(sub,'ok.txt'),'changed content');await f.ack(-1,0);assert.equal(f.messages.at(-1).t,'download_error');assert.equal(f.frames.length,0);
 await f.api.handle({...f.msg,path:'sub/ok.txt'});f.setConfig({workspaces:[],currentWorkspace:''});await f.ack(-1,0);assert.equal(f.messages.at(-1).t,'download_error');assert.equal(f.frames.length,0);
});
test('idle timeout and failed binary delivery remove prepared zip files',async t=>{
 const f=fixture(t);fs.mkdirSync(path.join(f.work,'dir'));fs.writeFileSync(path.join(f.work,'dir','ok'),'safe');
 const api=createDownloads({getConfig:()=>({workspaces:[f.work]}),dataDir:f.data,helper:path.join(f.root,'helper'),send:m=>{f.messages.push(m);return true;},sendBinary:()=>false,idleMs:100});t.after(()=>api.reset());
 await api.handle({...f.msg,path:'dir'});await new Promise(r=>setTimeout(r,160));assert.equal(f.messages.at(-1).t,'download_error');assert.match(f.messages.at(-1).error,/超时/);assert.deepEqual(fs.readdirSync(path.join(f.data,'remote-downloads')),[]);
 await api.handle({...f.msg,path:'dir'});await api.handle({...f.msg,t:'download_ack',seq:-1,received:0});assert.equal(f.messages.at(-1).t,'download_error');assert.deepEqual(fs.readdirSync(path.join(f.data,'remote-downloads')),[]);
});
test('directory snapshot retries a partial disk write instead of publishing truncated file contents',async t=>{
 const f=fixture(t);fs.mkdirSync(path.join(f.work,'dir'));const content='0123456789abcdefghijklmnopqrstuv';fs.writeFileSync(path.join(f.work,'dir','ok.txt'),content);
 const original=fs.writeSync;let shortened=false;
 fs.writeSync=function(fd,buffer,offset=0,length=buffer.length-offset,position=null){if(!shortened){shortened=true;return original(fd,buffer,offset,Math.floor(length/2),position);}return original(fd,buffer,offset,length,position);};
 try{await f.api.handle({...f.msg,path:'dir'});}finally{fs.writeSync=original;}
 assert.equal(f.messages.at(-1).t,'download_ready');await f.ack(-1,0);const zip=path.join(f.root,'partial.zip');fs.writeFileSync(zip,f.frames.at(-1).payload);assert.equal(execFileSync('/usr/bin/unzip',['-p',zip,'dir/ok.txt'],{encoding:'utf8'}),content);
});
test('oversized compressed output is rejected and cancelling a running archiver cleans its snapshot',async t=>{
 const f=fixture(t),vm=require('node:vm'),modulePath=require.resolve('../src/remote-download'),realRequire=require('node:module').createRequire(modulePath);fs.mkdirSync(path.join(f.work,'dir'));fs.writeFileSync(path.join(f.work,'dir','ok'),'safe');
 let mode='oversized',entered,childKilled=false;
 const sandbox={module:{exports:{}},__dirname:path.dirname(modulePath),Buffer,setTimeout,clearTimeout,require:name=>name==='node:child_process'?{execFile:(command,args,options,callback)=>{
  if(command!=='/usr/bin/zip')return realRequire(name).execFile(command,args,options,callback);
  if(mode==='oversized'){const fd=fs.openSync(args[2],'w');fs.ftruncateSync(fd,MAX_SIZE+1);fs.closeSync(fd);setImmediate(()=>callback(null,Buffer.alloc(0)));return {kill(){}};}
  entered();return {kill(){childKilled=true;setImmediate(()=>callback(Error('cancelled')));}};
 }}:realRequire(name)};
 vm.runInNewContext(fs.readFileSync(modulePath,'utf8'),sandbox);
 const messages=[],api=sandbox.module.exports.createDownloads({getConfig:()=>({workspaces:[f.work]}),dataDir:f.data,helper:path.join(f.root,'helper'),home:f.root,send:m=>{messages.push(m);return true;},sendBinary:()=>true});t.after(()=>api.reset());
 await api.handle({...f.msg,path:'dir'});assert.match(messages.at(-1).error,/500/);assert.deepEqual(fs.readdirSync(path.join(f.data,'remote-downloads')),[]);
 for(const end of ['cancel','disconnect']){
  mode='waiting';const waiting=new Promise(resolve=>entered=resolve),running=api.handle({...f.msg,path:'dir'});await waiting;
  if(end==='cancel')await api.handle({...f.msg,t:'download_cancel'});else await api.disconnect(f.msg);await running;
  assert.equal(childKilled,true);assert.ok(!messages.some(m=>m.t==='download_ready'));assert.deepEqual(fs.readdirSync(path.join(f.data,'remote-downloads')),[]);
 }
});
test('completion is published only after the temporary zip has been removed',async t=>{
 const f=fixture(t);fs.mkdirSync(path.join(f.work,'dir'));fs.writeFileSync(path.join(f.work,'dir','ok'),'safe');let cleanAtCompletion=false,ready,frame;
 const api=createDownloads({getConfig:()=>({workspaces:[f.work]}),dataDir:f.data,helper:path.join(f.root,'helper'),send:m=>{if(m.t==='download_ready')ready=m;if(m.t==='download_complete')cleanAtCompletion=fs.readdirSync(path.join(f.data,'remote-downloads')).length===0;return true;},sendBinary:(h,b)=>{frame={h,size:b.length};return true;}});t.after(()=>api.reset());
 await api.handle({...f.msg,path:'dir'});assert.ok(ready);await api.handle({...f.msg,t:'download_ack',seq:-1,received:0});await api.handle({...f.msg,t:'download_ack',seq:frame.h.seq,received:frame.size});assert.equal(cleanAtCompletion,true);
});

test('leftover temporary archives from a previous crash are removed when downloads start up',()=>{
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const data=fs.mkdtempSync(path.join(process.env.CD_TEST_TMP||os.tmpdir(),'dl-startup-'));const stale=path.join(data,'remote-downloads','zip-old');fs.mkdirSync(stale,{recursive:true});fs.writeFileSync(path.join(stale,'download.zip'),'x');
  require('../src/remote-download').createDownloads({getConfig:()=>({workspaces:[]}),dataDir:data,send:()=>true,sendBinary:()=>true});
  assert.equal(fs.existsSync(path.join(data,'remote-downloads')),false);fs.rmSync(data,{recursive:true,force:true});
});
