'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

async function exerciseUI() {
  const until=async probe=>{
    for(let i=0;i<260;i++){ const value=await probe(); if(value) return value; await new Promise(r=>setTimeout(r,40)); }
    throw Error('Account control did not become ready: '+probe.toString()+' / '+section()?.textContent);
  };
  const section=()=>document.querySelector('section[aria-label="ChatGPT"]');
  const btn=label=>[...(section()?.querySelectorAll('button')||[])].find(b=>b.textContent===label&&!b.disabled);
  const select=()=>section()?.querySelector('select[aria-label="ChatGPT 主模型"]');
  await until(()=>document.querySelector('#btn-collab')).then(b=>b.click());
  await until(()=>btn('Continue with ChatGPT')).then(b=>b.click());
  await until(()=>select()?.selectedOptions[0]?.text==='Fixture Alpha');
  await until(()=>btn('设为主模型')).then(b=>b.click());
  await until(async()=>(await window.api.getConfig()).model==='ext:chatgpt-plan/alpha');
  const alphaQuota=await window.api.getProviderQuota('chatgpt-plan');
  if(alphaQuota.windows[0].usedPct!==12 || !section().textContent.includes('已使用 12% · 剩余 88%')) throw Error('Missing account A quota');
  await until(()=>document.querySelector('#usage-card')?.textContent.includes('剩余 88%'));
  const original=await window.api.chatgptAccount('status');
  await window.api.newWindow(); // Window B switches the account through the real IPC below.
  await until(()=>select()?.selectedOptions[0]?.text==='Fixture Beta');
  const stale=await window.api.chatgptAccount('disconnect',{expectedProfileId:original.profileId});
  if (stale.profileId!=='fixture-B' || !stale.sharing || !stale.error) throw Error('A stale window disconnected the active account');
  const picker=await until(()=>{
    const node=section().querySelector('select[aria-label="已保存的 ChatGPT 账户"]');
    return node && !node.disabled && node;
  });
  picker.value='fixture-A'; picker.dispatchEvent(new Event('change'));
  await until(()=>select()?.selectedOptions[0]?.text==='Fixture Alpha');
  await until(()=>btn('断开连接')).then(b=>b.click());
  await until(()=>btn('Continue with ChatGPT'));
  return 'CHATGPT_ELECTRON_ACCOUNT_OK';
}

if (!process.versions.electron) {
  require('node:test')('source Electron uses production IPC, preload and controls to connect, choose, switch and disconnect',t=>{
    const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'crab-account-electron-'));
    t.after(()=>fs.rmSync(scratch,{recursive:true,force:true}));
    const home=path.join(scratch,'home'),data=path.join(scratch,'data'),steps=path.join(scratch,'steps.json');
    fs.mkdirSync(path.join(home,'Library/Application Support'),{recursive:true});fs.mkdirSync(data);
    fs.writeFileSync(path.join(data,'config.json'),JSON.stringify({onboardingDone:true,setupAutoInstalled:true,workspaces:[home],currentWorkspace:home}));
    fs.writeFileSync(steps,JSON.stringify([{wait:600,js:'('+exerciseUI.toString()+')()'}]));
    // Only display/runtime metadata are inherited. The child has disposable homes and no credentials.
    const env={HOME:home,PATH:'/usr/bin:/bin',SHELL:'/bin/zsh',TMPDIR:scratch,CD_DATA_DIR:data,CD_HELPERS_FILE:path.join(data,'helpers.json'),CD_DEV_SCRIPT:steps,CD_DISABLE_REMOTE:'1',CRAB_GPT_WORKBENCH:'1',CLAUDE_CONFIG_DIR:path.join(data,'claude-config')};
    for(const name of ['DISPLAY','LANG','LC_ALL','XDG_RUNTIME_DIR','USER','LOGNAME','__CF_USER_TEXT_ENCODING'])if(process.env[name])env[name]=process.env[name];
    const result=require('node:child_process').spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:45000});
    const logs=path.join(data,'logs');
    const diagnostics=result.status!==0 && fs.existsSync(logs) ? fs.readdirSync(logs).filter(name=>name.endsWith('.log'))
      .map(name=>fs.readFileSync(path.join(logs,name),'utf8').slice(-5000)).join('\n') : '';
    assert.equal(result.status,0,[result.stderr,result.stdout,diagnostics].join('\n'));
    assert.match(result.stdout,/CHATGPT_ELECTRON_ACCOUNT_OK/,result.stdout);
  });
} else {
  const {app,session}=require('electron');
  let opened=0;
  app.on('browser-window-created',(_event,win)=>{
    if(!win.webContents || ++opened===1)return;
    win.webContents.once('did-finish-load',()=>{if(!win.webContents.getURL().includes('/renderer/index.html'))return;return win.webContents.executeJavaScript("(async()=>{const s=await window.api.chatgptAccount('status'); return !!(await window.api.chatgptAccount('add',{expectedProfileId:s.profileId})).sharing;})()").then(result=>console.log('fixture B switched',result));});
  });
  app.setAppPath(path.resolve(__dirname,'..'));app.setPath('appData',path.join(process.env.HOME,'Library/Application Support'));
  app.whenReady().then(()=>{
    session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:! /^(file|data|blob):/.test(d.url)}));
    session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));
  });
  global.fetch=async()=>{throw Error('External network disabled for account GUI test');};
  const accounts=require('../src/chatgpt-account'),create=accounts.createChatGPTAccount;
  const profiles=new Map(); let active;
  const sessionFor=p=>({profileId:p?.id,status:p?.status||'disconnected',sharing:p?.status==='connected',identity:p?.identity});
  const client={
    async getSession(){return sessionFor(profiles.get(active));},
    async listProfiles(){return [...profiles.values()];},
    async signIn(options){active=options.newProfile?'fixture-B':'fixture-A';profiles.set(active,{id:active,label:active,identity:{email:active+'@example.invalid'},status:'connected'});},
    async selectProfile(id){active=id;},
    async disconnect(expected){if(expected!==active)throw Error('Active profile changed');profiles.get(active).status='disconnected';},
    async listModels({onHeaders}){const a=active==='fixture-A';onHeaders(active,new Headers({'x-codex-primary-used-percent':a?'12':'33'}));return [{slug:a?'alpha':'beta',displayName:a?'Fixture Alpha':'Fixture Beta'}];},
    cancelSignIn(){}
  };
  accounts.createChatGPTAccount=opts=>create({...opts,client});
  setTimeout(()=>app.exit(2),39000).unref();
  require('../src/main');
}
