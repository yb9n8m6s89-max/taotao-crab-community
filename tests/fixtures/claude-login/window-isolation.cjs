'use strict';
// Real windows in the candidate app, isolated home and data. No live model calls.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process'),assert=require('node:assert/strict');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'crab-windows-'));
const data=path.join(root,'data'),home=path.join(root,'home'),steps=path.join(root,'steps.json');
fs.mkdirSync(home);fs.mkdirSync(data);
fs.writeFileSync(path.join(data,'config.json'),JSON.stringify({currentWorkspace:root,workspaces:[root],remote:{enabled:false},
  model:'sonnet',permissionMode:'default',effort:'',hotkey:'',disableCliUpdates:true,onboardingDone:true}));
async function exercise(stage){
  const w=window.__panelDev,$=s=>document.querySelector(s);
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  const check=(ok,msg)=>{if(!ok)throw Error(stage+' '+msg);};
  const prefs=()=>w.sendPreferences(w.activeConv());
  const expect=(model,effort,perm)=>{
    const p=prefs();
    check(p.model===model && p.effort===effort && p.permissionMode===perm,JSON.stringify(p));
  };
  async function choose(kind,label,field,expected){
    $('#pill-'+kind).click();
    for(let i=0;i<50 && !document.querySelector('#menu:not(.hidden) .mi-text b');i++)await wait(50);
    const item=[...document.querySelectorAll('#menu .mi-text b')].find(n=>n.textContent===label);
    check(item,'missing menu '+label);
    item.click();
    for(let i=0;i<50 && prefs()[field]!==expected;i++)await wait(70);
    check(prefs()[field]===expected,'menu '+field+'='+prefs()[field]);
  }
  function draft(text){$('#input').value=text;$('#input').dispatchEvent(new Event('input',{bubbles:true}));}
  if(stage===1){
    expect('sonnet','','default');
    await choose('model','Opus','model','opus');
    await choose('effort','高','effort','high');
    document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));
    await choose('perm','计划模式','permissionMode','plan');
    draft('窗口 A');
    window.first=w.activeConv().key;
    const canvas=document.createElement('canvas');
    canvas.width=2000;canvas.height=1400;
    const src=canvas.toDataURL();
    w.addAttachments([{mediaType:'image/png',data:src.split(',')[1],name:'large.png'}]);
    const file=$('#attachments img');check(file,'missing image');file.click();
    await wait(120);
    const buttons=document.querySelectorAll('.crab-viewer button');
    check(buttons.length===5,'toolbar');
    buttons[2].click();check(buttons[1].textContent==='125%','zoom in');
    buttons[0].click();check(buttons[1].textContent==='100%','zoom out');
    buttons[3].click();check(parseInt(buttons[1].textContent)>100,'actual size');
    $('.crab-stage').dispatchEvent(new WheelEvent('wheel',{deltaY:120,bubbles:true,cancelable:true}));
    buttons[1].click();check(buttons[1].textContent==='100%','reset');buttons[4].click();
    check(!$('.crab-viewer'),'close');
    await window.api.newWindow();
  }
  if(stage===2){
    expect('sonnet','','default');check(!$('#input').value && !$('#attachments img'),'draft/attachment leaked');
    await choose('model','Haiku','model','haiku');await w.setConfig({effort:'low'});
    draft('窗口 B');expect('haiku','low','default');
  }
  if(stage===3){
    expect('opus','high','plan');check($('#input').value==='窗口 A' && $('#attachments img'),'A was overwritten');
    $('#btn-new').click();await wait(800);
    check(window.first!==w.activeConv().key,'new conversation');
    expect('sonnet','','default');check(!$('#input').value && !$('#attachments img'),'new draft leaked');
    draft('窗口 A 的新对话');w.activate(window.first);expect('opus','high','plan');
    check($('#input').value==='窗口 A' && $('#attachments img'),'return A');
  }
  if(stage===4){
    expect('haiku','low','default');check($('#input').value==='窗口 B','return B');
    w.activeConv().model='haiku';
    await choose('model','默认模型','model','');
    check($('#pill-model').textContent.includes('默认模型'),'stale model label');
    const cfg=await window.api.getConfig();check(cfg.model==='sonnet' && cfg.permissionMode==='default' && !cfg.effort,'defaults overwritten');
  }
  return 'PASS-'+stage;
}
fs.writeFileSync(steps,JSON.stringify([1,2,3,4].map(i=>({wait:i<3?2800:400,window:(i-1)%2,js:'('+exercise+')('+i+')',countWindows:true}))));
const run=spawnSync(path.join(process.argv[2],'Contents/MacOS/TaotaoCrab'),['--disable-background-networking','--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=<-loopback>'],{
  env:{HOME:home,TMPDIR:root,CD_DEV_SCRIPT:steps,CD_DATA_DIR:data,CD_HELPERS_FILE:path.join(root,'invalid','helpers.json'),PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'zh_CN.UTF-8'},
  timeout:65000,encoding:'utf8'});
console.log(run.stdout);
assert.ifError(run.error);assert.equal(run.status,0,run.stderr);
assert.equal((run.stdout.match(/PASS-[1-4]/g)||[]).length,4);
assert.equal((run.stdout.match(/windows=2/g)||[]).length,4);
assert.equal(fs.existsSync(path.join(root,'invalid')),false);
