'use strict';
// Runs the packaged UI with an isolated, simulated installer bridge. No launchd,
// account operations, administrator commands, live services or internet access.
const {app,BrowserWindow,ipcMain}=require('electron');
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wizard-ui-'));
app.setPath('userData',tmp);
app.whenReady().then(async()=>{
  const ui=process.argv[2];
  const w=new BrowserWindow({show:false,width:790,height:820,webPreferences:{preload:path.join(ui,'preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
  let ready=false,multi=true,fail=true,opens=0,installs=0;
  ipcMain.handle('fresh',(_e,cmd,index)=>{
    if(cmd==='check')return {chrome:ready,python:ready,fresh:true,mac:true,tools:[{name:'Codex',state:'常用目录未找到'}]};
    if(cmd==='file')return {items:multi?[{label:'节点一',ok:true},{label:'节点二',ok:true}]:[{label:'节点一',ok:true}]};
    if(cmd==='install'){
      assert.equal(index.node,multi?1:0);assert.equal(index.volume,0);installs++;w.webContents.send('progress','验证组件');
      return fail?{error:'模拟断网'}:{done:true,ready:true};
    }
    if(cmd==='open'){opens++;return {};}
    throw Error(cmd);
  });
  await w.loadFile(path.join(ui,'index.html'));
  const js=s=>w.webContents.executeJavaScript(s);
  const wait=async q=>{for(let i=0;i<100;i++){if(await js(q))return;await new Promise(r=>setTimeout(r,40));}throw Error(q);};
  const click=async id=>{await js('document.getElementById("'+id+'").click()');await wait('!document.body.classList.contains("busy")');};
  await wait('document.getElementById("checks").children.length===4');
  assert(await js('!document.querySelector("#chrome").hidden && !document.querySelector("#tools").hidden'));
  await click('file');assert(await js('document.querySelector("#install").disabled'));
  ready=true;await click('check');assert(await js('document.querySelector("#install").disabled'));
  await js('document.querySelector("#nodes").value="1";document.querySelector("#nodes").dispatchEvent(new Event("change"))');
  assert(await js('!document.querySelector("#install").disabled'));
  await click('install');assert(await js('document.querySelector("#result").textContent==="模拟断网" && document.querySelector("#open").hidden'));
  multi=false;fail=false;await click('file');assert(await js('document.querySelector("#nodes").value==="0"'));
  await click('install');assert(await js('!document.querySelector("#open").hidden && document.querySelector("#install").hidden'));
  await click('open');assert.equal(opens,1);assert.equal(installs,2);
  assert(await js('document.documentElement.scrollWidth<=innerWidth'));
  console.log('PASS missing dependencies, optional tools, manual selection, failure, retry, single node, finish, open');
  w.destroy();app.exit(0);
}).catch(e=>{console.error(e);app.exit(1);});
