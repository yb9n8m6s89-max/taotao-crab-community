'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {isIP}=require('node:net');
const {randomUUID}=require('node:crypto');
const {checkAnthropicRegion,coloToTimezone}=require('../installer/node-parser');
const {statusFromData}=require('./netguard-status');
const {readNetguardTz}=require('./netguard-browser');

// Only an in-memory, offline page. Neither login cookies nor a remote probe.
async function offlinePage(BrowserWindow,tz){
  const window=new BrowserWindow({show:false,webPreferences:{
    partition:'check-'+randomUUID(),sandbox:true,nodeIntegration:false,contextIsolation:true
  }});
  let timer,attempts=0;
  try{
    const wc=window.webContents;
    wc.session.setPermissionRequestHandler((_wc,_p,done)=>done(false));
    wc.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_r,done)=>{
      attempts++;done({cancel:true});
    });
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    await require('./browser-session-guard').localize(wc,tz);
    await Promise.race([
      window.loadURL('data:text/html,<meta charset=utf-8><title>Local check</title>'),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout')),5000);})
    ]);
    const zone=await wc.executeJavaScript('Intl.DateTimeFormat().resolvedOptions().timeZone');
    const language=await wc.executeJavaScript("navigator.language==='en-US' && navigator.languages[0]==='en-US' && navigator.languages.every(x=>['en','en-US'].includes(x))");
    return {language,zone,attempts,rtc:wc.getWebRTCIPHandlingPolicy()==='disable_non_proxied_udp'};
  }finally{clearTimeout(timer);if(!window.isDestroyed())window.destroy();}
}

async function inspect({home,config,versions,BrowserWindow,measure=offlinePage}){
  const base=path.join(home,'.config/claude-netguard');
  let raw={},ip='',loc='',tz='';
  try{raw=JSON.parse(fs.readFileSync(path.join(base,'logs/state.json'),'utf8'))||{};}catch{}
  const snap=statusFromData(raw);
  const envFile=path.join(base,'netguard.env');
  try{
    const env=fs.readFileSync(envFile,'utf8');
    ip=env.match(/^EXPECTED_EXIT_IP=["']?([\da-fA-F:.]+)["']?\s*$/m)?.[1]||'';
    loc=env.match(/^EXPECTED_LOC=["']?([A-Z]{2})["']?\s*$/m)?.[1]||'';
    tz=readNetguardTz(home);
  }catch(err){
    // Only legacy installs lack the file. Never override invalid settings.
    if(err.code==='ENOENT' && !fs.lstatSync(envFile,{throwIfNoEntry:false}) && snap){
      ip=typeof raw.expected_exit_ip==='string'?raw.expected_exit_ip:'';
      loc=/^[A-Z]{2}$/.test(snap.loc)?snap.loc:'';
      if(loc)tz=coloToTimezone(snap.colo,loc);
    }
  }
  const page=await measure(BrowserWindow,tz).catch(()=>({}));
  const live=snap?.status==='OPEN';
  const gate=live && !!isIP(ip) && raw.exit_ip===ip && raw.expected_exit_ip===ip;
  const region=live && snap.loc===loc && checkAnthropicRegion(loc).supported;
  const timezone=Boolean(live && tz && tz===page.zone && tz===coloToTimezone(snap.colo,snap.loc));
  const rtc=page.rtc===true && page.attempts===0;
  const launcher=path.join(base,'claude-taotao');
  let locked=false;
  try{
    fs.accessSync(launcher,fs.constants.X_OK);
    locked=fs.statSync(launcher).isFile() && config.claudePath===launcher && config.disableCliUpdates===true &&
      config.claudeWindowAllowOfficial===false && !fs.lstatSync(path.join(versions,'.pinned-version'),{throwIfNoEntry:false});
  }catch{}
  return {gate,region,timezone,language:page.language===true,rtc,locked};
}
module.exports={inspect};
