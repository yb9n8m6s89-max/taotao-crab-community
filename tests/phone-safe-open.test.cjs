'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
test('native phone file helper refuses link escapes and substituted roots',t=>{
 if(process.platform!=='darwin')return t.skip('requires macOS openat');
 const root=process.env.CD_TEST_TMP || require('node:os').tmpdir();fs.mkdirSync(root,{recursive:true});const dir=fs.mkdtempSync(path.join(root,'phone-open-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const helper=path.join(dir,'helper'),build=spawnSync('sh',[path.join(__dirname,'../scripts/build-phone-file.sh')],{env:{...process.env,TMPDIR:dir,CD_PHONE_HELPER_OUTPUT:helper},encoding:'utf8'});assert.equal(build.status,0,build.stderr);
 const workspace=path.join(dir,'workspace'),outside=path.join(dir,'outside');fs.mkdirSync(workspace);fs.mkdirSync(outside);fs.mkdirSync(path.join(workspace,'ok'));fs.writeFileSync(path.join(workspace,'ok','file.txt'),'safe example');fs.writeFileSync(path.join(outside,'secret.txt'),'private example');
 const stat=fs.statSync(workspace,{bigint:true}),run=(rel,ino=stat.ino)=>spawnSync(helper,[workspace,rel,String(stat.dev),String(ino)],{encoding:null,maxBuffer:3*1024*1024});
 const good=run('ok/file.txt');assert.equal(good.status,0);assert.equal(good.stdout.readBigUInt64BE(),12n);assert.equal(good.stdout.subarray(8).toString(),'safe example');
 fs.symlinkSync(outside,path.join(workspace,'link'));assert.notEqual(run('link/secret.txt').status,0);fs.symlinkSync(path.join(outside,'secret.txt'),path.join(workspace,'file-link'));assert.notEqual(run('file-link').status,0);
 fs.linkSync(path.join(outside,'secret.txt'),path.join(workspace,'hard-link'));assert.notEqual(run('hard-link').status,0);assert.notEqual(run('../outside/secret.txt').status,0);assert.notEqual(run('ok').status,0);assert.notEqual(run('ok/file.txt',stat.ino+1n).status,0);
 fs.writeFileSync(path.join(workspace,'ok','large.txt'),Buffer.alloc(2*1024*1024+7,65));const large=run('ok/large.txt');assert.equal(large.status,0);assert.equal(large.stdout.readBigUInt64BE(),BigInt(2*1024*1024+7));assert.equal(large.stdout.length,2*1024*1024+8);
});
test('phone reader validates workspace and never returns a late result after authorization is revoked',async t=>{
 const {createPhoneFile}=require('../src/app-actions/phone-file'),root=process.env.CD_TEST_TMP || require('node:os').tmpdir();fs.mkdirSync(root,{recursive:true});const dir=fs.mkdtempSync(path.join(root,'phone-read-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let active=true,callback;const read=createPhoneFile({helper:'/fixture',resolveWorkspace:()=>dir,allowed:p=>p===path.join(dir,'a.txt'),execute:(_bin,_args,_options,cb)=>{callback=cb;}}),guard=()=>{if(!active)throw Error('revoked');};
 await assert.rejects(read({cwd:dir,file:'../outside',guard}));
 const pending=read({cwd:dir,file:'a.txt',guard});active=false;const header=Buffer.alloc(8);header.writeBigUInt64BE(2n);callback(null,Buffer.concat([header,Buffer.from('ok')]));await assert.rejects(pending,/revoked/);
 active=true;const success=read({cwd:dir,file:'a.txt',guard});callback(null,Buffer.concat([header,Buffer.from('ok')]));assert.equal((await success).text,'ok');
});
test('panel read proof binds path and phone target and is revoked before display',async()=>{
 const {createPhoneActions}=require('../src/app-actions/phone'),{createAppActionRegistry}=require('../src/app-actions/registry');let proof,release;const waiting=new Promise(r=>release=r);
 const registry=createAppActionRegistry({executors:new Map([['panel.openFile',async input=>{proof=input.phoneProof;await waiting;return {status:'ok'};}]]),assessNative:()=> 'voice'});
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'panel.openFile',params:{path:'a.txt'}}),resolve:({params})=>({ok:true,params,targetRef:'c:one'}),bind:(_owner,key)=>({owner:'desktop:1',epoch:1,cwd:'/safe',activeRef:'c:one',mobileTargetKey:key}),isCurrent:()=>true});
 const running=gate.intent('phone:one','打开文件','one');await new Promise(r=>setImmediate(r));assert.ok(proof);const info={owner:'desktop:1',epoch:1,cwd:'/safe',convKey:'one',file:'a.txt'};
 assert.throws(()=>gate.claimPanel(proof,{...info,file:'secret.txt'}));const grant=gate.claimPanel(proof,info);grant.assertCurrent();assert.equal(gate.validatePanel(proof,info),true);gate.invalidateDesktop('desktop:1',1);assert.equal(gate.validatePanel(proof,info),false);assert.throws(()=>grant.assertCurrent());grant.release();release();await running;
});
test('real panel IPC refuses a result when the phone authorization disappears during the read',async()=>{
 const vm=require('node:vm'),source=fs.readFileSync(require.resolve('../src/main.js'),'utf8'),start=source.indexOf("handle('phone:panel-read',"),end=source.indexOf('\n});',start)+4;assert.ok(start>=0&&end>start);
 let handler,release,valid=true,released=0;const pending=new Promise(r=>release=r),sender={id:1};const grant={assertCurrent(){if(!valid)throw Error('revoked');},release(){released++;}};
 const scope={handle:(_name,fn)=>handler=fn,rendererEpochs:new Map([[sender,1]]),phoneActionGate:{claimPanel:()=>grant},require:()=>({createPhoneFile:()=>async({guard})=>{await pending;guard();return {text:'private fixture'};}}),path,__dirname:'/fixture/src',voiceContext:{resolveWorkspace:x=>x},appActions:{voicePathAllowed:()=>true}};vm.runInNewContext(source.slice(start,end),scope);
 const running=handler({sender},{proof:'p',convKey:'one',cwd:'/safe',file:'a.txt'});valid=false;release();await assert.rejects(running,/revoked/);assert.equal(released,1);
});
