'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const base=process.env.CD_TEST_TMP || require('node:os').tmpdir();
if(!process.versions.electron){
 const test=require('node:test');fs.mkdirSync(base,{recursive:true});const scratch=fs.mkdtempSync(path.join(base,'new-mac-')),home=path.join(scratch,'home');fs.mkdirSync(home);
 const data=path.join(home,'Library/Application Support/Claude-CLI-Desktop'),steps=path.join(scratch,'steps.json');
 fs.writeFileSync(steps,JSON.stringify([{wait:500,js:`(async()=>({home:(await window.api.appInfo()).home,voice:(await window.api.voiceAudioStatus()),install:await window.api.setupInstall(['node'])}))()`}]));
 const env={...process.env,HOME:home,CD_DATA_DIR:data,CD_HELPERS_FILE:path.join(data,'helpers.json'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),CD_DEV_SCRIPT:steps,TMPDIR:scratch,CD_STAGE2_SCRATCH:scratch};delete env.ELECTRON_RUN_AS_NODE;
 const r=require('node:child_process').spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:45000});
 fs.writeFileSync(path.join(scratch,'startup.log'),r.stdout+'\n'+r.stderr);
 test('stage2 full App starts in a clean HOME with cache volume hidden, automatic installs disabled and no real config access',()=>{
  assert.equal(r.status,0,r.stdout+'\n'+r.stderr);assert.ok(r.stdout.includes('"home":'+JSON.stringify(home)),r.stdout);assert.ok(r.stdout.includes('开发自测模式已禁用自动安装'));assert.ok(!r.stdout.includes('[dev] error'));assert.ok(fs.existsSync(path.join(data,'voice-models')));assert.ok(!fs.existsSync(path.join(scratch,'blocked-access.json')));
 });
}else{
 const {app,session}=require('electron'),scratch=process.env.CD_STAGE2_SCRATCH;setTimeout(()=>app.exit(1),20000).unref();fs.mkdirSync(path.join(process.env.HOME,'Library/Application Support'),{recursive:true});assert.ok(scratch.startsWith(base+'/'));app.setPath('appData',path.join(process.env.HOME,'Library/Application Support'));
 // Model a Mac without the author's volume while guarding every forbidden production directory.
 const exists=fs.existsSync;fs.existsSync=file=>String(file)==='/Volumes/缓存盘'?false:exists(file);
 const protectedPath=file=>typeof file==='string'&&['/Volumes/缓存盘/Claude/desktop-app','/Volumes/缓存盘/Claude/config'].some(p=>file===p||file.startsWith(p+'/'));
 for(const method of ['readFileSync','writeFileSync','mkdirSync','chmodSync','statSync','lstatSync','readdirSync']){
  const original=fs[method];fs[method]=function(file,...args){if(protectedPath(file)){fs.writeFileSync(path.join(scratch,'blocked-access.json'),JSON.stringify({method,file}));throw Error('PRODUCTION_ACCESS_BLOCKED');}return original.call(this,file,...args);};
 }
 // No outgoing HTTP, installer, login or audio capture is permitted in this startup check.
 global.fetch=async()=>{throw Error('offline startup fixture');};
 const cp=require('node:child_process'),exec=cp.execFile;cp.execFile=(bin,args,opts,callback)=>{
  if(bin==='/bin/zsh')return exec(bin,args,opts,callback);
  throw Error('Unexpected process in clean startup: '+bin);
 };
 app.whenReady().then(()=>{session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:! /^(file|data|blob):/.test(d.url)}));session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));});
 delete process.env.CD_DATA_DIR;try{require('../src/main');}catch(e){console.error(e);app.exit(1);}
}
