'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),acorn=require('acorn'),{execFile}=require('node:child_process');
const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8'),ast=acorn.parse(source,{ecmaVersion:'latest'});
const code=name=>{const n=ast.body.find(n=>n.type==='FunctionDeclaration'&&n.id.name===name);assert.ok(n,name);return source.slice(n.start,n.end);};
const until=async fn=>{const end=Date.now()+6000;while(!fn()){if(Date.now()>end)throw Error('fixture deadline');await new Promise(r=>setTimeout(r,20));}};
test('16.3a real main wiring selects isolated versions, rechecks and broadcasts updated and rolled-back version to every window',async t=>{
 const root=fs.mkdtempSync(path.join(process.env.CD_TEST_TMP||os.tmpdir(),'cli-main-')),dir=path.join(root,'claude','versions');fs.mkdirSync(dir,{recursive:true});const write=(p,v)=>fs.writeFileSync(p,'#!/bin/sh\necho "'+v+' (Claude Code)"\n',{mode:0o700});write(path.join(dir,'2.1.310'),'2.1.310');const serviceModule=require('../src/claude-updates'),events=[],ctx={gptWorkbench:false,cliUpdates:null,cliUpdatesPromise:null,cliGlobalVersion:null,cliInfoPromise:null,cliInfoAgain:false,DATA_DIR:root,CACHE_DISK:'/Volumes/缓存盘',fs,path,os,console:{log(){},warn(){}},sessions:new Map(),process:{platform:'darwin',env:{CD_DATA_DIR:root}},config:{claudePath:path.join(dir,'2.1.310')},execFile,loadShellEnv:async()=>({PATH:'/usr/bin:/bin'}),claudeConfigDir:()=>path.join(root,'config'),broadcast:(channel,info)=>events.push({channel,info}),require:name=>{if(name==='./claude-launcher-status')return require('../src/claude-launcher-status');assert.equal(name,'./claude-updates');return{createClaudeUpdates:opts=>{assert.equal(opts.versionsDir,dir);return serviceModule.createClaudeUpdates({...opts,fetchImpl:async()=>new Response('2.1.312'),downloadImpl:async({destination})=>write(destination,'2.1.312'),checkImpl:async()=>({ok:true}),verifyImpl:async()=>{}});}}}};
 vm.createContext(ctx);vm.runInContext(['findClaude','cliVersionsDir','ensureCliUpdates','refreshCliInfo'].map(code).join('\n'),ctx);t.after(async()=>{await ctx.cliUpdates?.stop();while(ctx.cliInfoPromise)await ctx.cliInfoPromise;fs.rmSync(root,{recursive:true,force:true});});const service=await ctx.ensureCliUpdates();await service.checkOnce();await until(()=>events.some(e=>e.info.version==='2.1.310 (Claude Code)'));await service.update();await until(()=>events.some(e=>e.info.version==='2.1.312 (Claude Code)'));assert.equal(ctx.findClaude({PATH:''}),path.join(dir,'2.1.312'));assert.equal(events.at(-1).info.updates.current,'2.1.312');await service.rollback();await until(()=>events.at(-1)?.info.version==='2.1.310 (Claude Code)');assert.ok(events.every(e=>e.channel==='claude:info'));
});
test('16.3 update IPC rejects unknown operations before any lookup or network work',async()=>{
 const start=source.indexOf("handle('claude:updates'"),end=source.indexOf('\n});',start)+4;let callback,calls=0;vm.runInNewContext(source.slice(start,end),{handle:(_n,f)=>callback=f,ensureCliUpdates:async()=>{calls++;return{status:()=>({phase:'idle'})};}});await assert.rejects(callback({},'arbitrary-command'),/无效/);assert.equal(calls,0);assert.equal((await callback({},'status')).phase,'idle');assert.equal(calls,1);
});
test('disableCliUpdates skips background update fetch and keeps config.claudePath over pinned versions',async t=>{
 const root=fs.mkdtempSync(path.join(process.env.CD_TEST_TMP||os.tmpdir(),'cli-main-disabled-')),dir=path.join(root,'claude','versions');fs.mkdirSync(dir,{recursive:true});const guarded=path.join(root,'claude-taotao');fs.writeFileSync(guarded,'#!/bin/sh\necho "2.1.330 (Claude Code)"\n',{mode:0o700});fs.writeFileSync(path.join(dir,'2.1.999'),'#!/bin/sh\necho "2.1.999"\n',{mode:0o700});fs.writeFileSync(path.join(dir,'.pinned-version'),'2.1.999\n');let fetched=0;const serviceModule=require('../src/claude-updates'),ctx={gptWorkbench:false,cliUpdates:null,cliUpdatesPromise:null,cliGlobalVersion:null,cliInfoPromise:null,cliInfoAgain:false,DATA_DIR:root,CACHE_DISK:'/Volumes/缓存盘',fs,path,os,console:{log(){},warn(){}},sessions:new Map(),process:{platform:'darwin',env:{CD_DATA_DIR:root}},config:{claudePath:guarded,disableCliUpdates:true},execFile,loadShellEnv:async()=>({PATH:'/usr/bin:/bin'}),claudeConfigDir:()=>path.join(root,'config'),broadcast:()=>{},require:name=>{if(name==='./claude-launcher-status')return require('../src/claude-launcher-status');assert.equal(name,'./claude-updates');return{createClaudeUpdates:opts=>serviceModule.createClaudeUpdates({...opts,fetchImpl:async()=>{fetched++;return new Response('2.1.999');}})};}};
 vm.createContext(ctx);vm.runInContext(['findClaude','cliVersionsDir','ensureCliUpdates','refreshCliInfo'].map(code).join('\n'),ctx);t.after(async()=>{await ctx.cliUpdates?.stop();while(ctx.cliInfoPromise)await ctx.cliInfoPromise;fs.rmSync(root,{recursive:true,force:true});});
 await ctx.ensureCliUpdates();await new Promise(r=>setTimeout(r,40));
 assert.equal(fetched,0);
 assert.equal(ctx.findClaude({PATH:''}),guarded);
});

test('a protected installation always resolves the configured wrapper even if missing', () => {
  const launcher = '/fixture/.config/claude-netguard/claude-taotao';
  const ctx = { localNetguard: true, guardedLauncher: launcher,
    config: { claudePath: launcher }, cliUpdates: { selectedPath: () => '/fixture/native' } };
  vm.runInNewContext(code('findClaude'), ctx);
  assert.equal(ctx.findClaude({ PATH: '/fixture/bin' }), launcher);
  ctx.config.claudePath = '/fixture/native';
  assert.throws(() => ctx.findClaude({ PATH: '' }), /隔离入口/);
});
