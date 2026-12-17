'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const base=process.env.CD_TEST_TMP || require('node:os').tmpdir();
if(!process.versions.electron){
 const test=require('node:test');fs.mkdirSync(base,{recursive:true});const scratch=fs.mkdtempSync(path.join(base,'new-mac-')),home=path.join(scratch,'home');fs.mkdirSync(home);
 const data=path.join(home,'Library/Application Support/Claude-CLI-Desktop'),steps=path.join(scratch,'steps.json');
 const shots=process.argv.includes('--shots'),shotDir=require('node:path').join(require('node:os').tmpdir(), 'round4-stage5/shots');fs.mkdirSync(shotDir,{recursive:true});
 const shot=name=>shots?{shot:path.join(shotDir,name+'.png')}:{};
 const click=selector=>`(()=>{const n=document.querySelector(${JSON.stringify(selector)});if(!n)throw Error('Missing control: '+${JSON.stringify(selector)});n.click();return true;})()`;
 const close=`document.querySelectorAll('.modal-mask').forEach(n=>n.querySelector('.modal-head button').click())`;
 fs.writeFileSync(steps,JSON.stringify([
  {wait:2600,js:`(async()=>({onboarding:!!document.querySelector('#onboarding-root'),home:(await window.api.appInfo()).home,workspace:(await window.api.getConfig()).currentWorkspace}))()`,...shot('01-desktop-first-open')},
  {js:click('.ob-next'),wait:100},
  {wait:200,...shot('02-desktop-engine-choice')},
  {js:`[...document.querySelectorAll('.ob-choice')].find(n=>n.textContent.includes('国产模型')).click()`},
  {wait:800,...shot('03-desktop-domestic-setup'),js:`(async()=>({modals:[...document.querySelectorAll('.modal h2')].map(n=>n.textContent),install:await window.api.setupInstall(['node'])}))()`},
  {js:close},
  {js:click('#btn-collab')},{wait:400,...shot('04-desktop-empty-collab')},{js:close},
  {js:click('#btn-more')},{js:click('#btn-ext')},{wait:400,...shot('05-desktop-mcp')},{js:close},
  {js:click('#btn-library')},{wait:400,...shot('06-desktop-experts')},{js:close},
  {js:click('#btn-voice-chat')},{wait:600,...shot('07-desktop-voice-unconfigured')},
  {js:`window.confirm=()=>true;document.querySelectorAll('.voice-head button')[1]?.click();void 0`},
  {wait:500,js:click('#btn-settings')},{wait:500,js:`({controls:[...document.querySelectorAll('#menu button')].map(n=>n.textContent)})`,...shot('08-desktop-settings-menu')},
  {js:close},{js:click('#btn-new')},{wait:200,js:`document.querySelector('#input').value='新用户离线发送测试';document.querySelector('#input').dispatchEvent(new Event('input',{bubbles:true}));`},
  {js:click('#btn-send')},{wait:600,...shot('09-desktop-offline-send'),js:`({errors:[...document.querySelectorAll('.toast,.error-box,.msg-error')].map(n=>n.textContent),forbidden:false})`}
 ]));
 const env={...process.env,HOME:home,CD_DATA_DIR:data,CD_HELPERS_FILE:path.join(data,'helpers.json'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),CD_DEV_SCRIPT:steps,TMPDIR:scratch,CD_STAGE5_SCRATCH:scratch};delete env.ELECTRON_RUN_AS_NODE;
 const r=require('node:child_process').spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:45000,killSignal:'SIGKILL'});
 fs.writeFileSync(path.join(scratch,'startup.log'),r.stdout+'\n'+r.stderr);
 test('stage5 full App starts in a clean HOME with cache volume hidden, automatic installs disabled and no real config access',()=>{
  assert.equal(r.status,0,r.stdout+'\n'+r.stderr);assert.ok(r.stdout.includes('"home":'+JSON.stringify(home)),r.stdout);assert.ok(r.stdout.includes('开发自测模式已禁用自动安装'));assert.ok(r.stdout.includes('"workspace":'+JSON.stringify(home)),r.stdout);assert.ok(!r.stdout.includes('[dev] error'));assert.ok(fs.existsSync(path.join(data,'voice-models')));assert.ok(!fs.existsSync(path.join(scratch,'blocked-access.json')));
 });
}else{
 const {app,session}=require('electron'),scratch=process.env.CD_STAGE5_SCRATCH;process.prependListener('uncaughtException',error=>{fs.writeFileSync(path.join(scratch,'fatal.log'),error.stack||String(error));app.exit(2);});setTimeout(()=>app.exit(1),35000).unref();fs.mkdirSync(path.join(process.env.HOME,'Library/Application Support'),{recursive:true});assert.ok(scratch.startsWith(base+'/'));app.setPath('appData',path.join(process.env.HOME,'Library/Application Support'));
 // Model a Mac without the author's volume while guarding every forbidden production directory.
 const exists=fs.existsSync;fs.existsSync=file=>String(file)==='/Volumes/缓存盘'||String(file).startsWith('/Applications/ZCode.app')?false:exists(file);
 const protectedPath=file=>typeof file==='string'&&['/Volumes/缓存盘/Claude/desktop-app','/Volumes/缓存盘/Claude/config','/Applications/桃桃的螃蟹.app','/Applications/Claude.app','/Applications/WorkBuddy.app'].some(p=>file===p||file.startsWith(p+'/'));
 for(const method of ['readFileSync','writeFileSync','mkdirSync','chmodSync','statSync','lstatSync','readdirSync','accessSync']){
  const original=fs[method];fs[method]=function(file,...args){if(protectedPath(file)){fs.writeFileSync(path.join(scratch,'blocked-access.json'),JSON.stringify({method,file}));throw Error('PRODUCTION_ACCESS_BLOCKED');}return original.call(this,file,...args);};
 }
 // No outgoing HTTP, installer, login or audio capture is permitted in this startup check.
 global.fetch=async()=>{throw Error('offline startup fixture');};
 const cp=require('node:child_process'),exec=cp.execFile;cp.spawn=()=>{throw Error('No CLI installed in this fresh-Mac fixture');};cp.execFile=(bin,args,opts,callback)=>{
  if(bin==='/bin/zsh'){const child=new (require('node:events').EventEmitter)();process.nextTick(()=>callback(null,'PATH=/usr/bin:/bin\0'));return child;}
  throw Error('Unexpected process in clean startup: '+bin);
 };
 app.whenReady().then(()=>{session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:! /^(file|data|blob):/.test(d.url)}));session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));});
 try{require('../src/main');const {ipcMain}=require('electron');ipcMain.removeHandler('app:info');ipcMain.handle('app:info',()=>({claudePath:'',version:null,configDir:process.env.CLAUDE_CONFIG_DIR,home:process.env.HOME,platform:'darwin',devMode:false}));}catch(e){console.error(e);app.exit(1);}
}
