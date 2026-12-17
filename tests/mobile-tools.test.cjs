'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),temp=(process.env.CD_TEST_TMP || require('node:os').tmpdir());
if(!process.versions.electron){
  fs.mkdirSync(temp,{recursive:true});const scratch=fs.mkdtempSync(path.join(temp,'mobile-tools-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),TMPDIR:scratch,XDG_CACHE_HOME:scratch};delete env.ELECTRON_RUN_AS_NODE;
  const result=require('node:child_process').spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:60000});
  const line=result.stdout?.split('\n').find(s=>s.startsWith('MOBILE_TOOLS=')),test=require('node:test');
  test('D mobile tools isolated browser harness completes',()=>{assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line);});
  for(const item of line?JSON.parse(line.slice('MOBILE_TOOLS='.length)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
  const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_DATA_DIR;
  if(!scratch?.startsWith(temp+'/'))throw Error('isolated data required');app.setPath('userData',scratch);app.setPath('sessionData',scratch);app.setPath('crashDumps',path.join(scratch,'crashes'));
  setTimeout(()=>app.exit(1),50000).unref();app.whenReady().then(async()=>{
    session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:!/^(file|data|blob):/.test(details.url)}));
    const win=new BrowserWindow({show:false,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});
    try{await win.loadURL('data:text/html,<html><body></body></html>');const result=await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)})`);console.log('MOBILE_TOOLS='+JSON.stringify(result));app.exit(0);}catch(error){console.error(error);app.exit(1);}
  });
}
async function checks(root){
  const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),results=[],tick=()=>new Promise(r=>setTimeout(r,0));
  async function check(name,run){
    const frame=document.createElement('iframe');document.body.append(frame);const w=frame.contentWindow;
    const html=fs.readFileSync(path.join(root,'remote/web/index.html'),'utf8');w.document.open();w.document.write(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi,''));w.document.close();
    const values=new Map(),copied=[],vibrations=[],nodes=[];Object.defineProperty(w,'localStorage',{value:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,String(v))}});Object.defineProperty(w.navigator,'vibrate',{value:v=>vibrations.push(v),configurable:true});
    Object.defineProperty(w,'isSecureContext',{value:true});Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async text=>copied.push(text)},configurable:true});w.fetch=()=>Promise.reject(Error('offline fixture'));
    w.AudioContext=class{constructor(){this.state='running';this.currentTime=0;this.destination={};}createOscillator(){const n={frequency:{},connect:()=>n,start(){n.started=true;},stop(){n.stopped=true;},disconnect(){}};nodes.push(n);return n;}createGain(){return {gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}},connect:()=>({})};}};
    try{
      const scriptPaths=[...html.matchAll(/<script\b[^>]*src="([^"]+)"/g)].map(m=>path.resolve(root,'remote/web',m[1].split(/[?#]/)[0]));
      for(const file of scriptPaths){let source=fs.readFileSync(file,'utf8');if(file.endsWith('/app.js'))source=source.slice(0,source.lastIndexOf('  viewport();\n  if (demo)'))+'window.mobileTest={state,createConv,selectConv,handleEvent,markdown,notifyDone,unlockAudio,renderSidebar,renderComposer};})();';w.eval('(function(module,exports,require){'+source+'\n})(undefined,undefined,undefined);');}
      const ui=w.mobileTest;ui.state.authenticated=ui.state.connected=ui.state.online=ui.state.synced=true;const c=ui.createConv({key:'a',sessionId:'s',loaded:true,cwd:'/fixture'});ui.state.convs.set(c.key,c);ui.selectConv(c);
      await run({w,ui,c,values,copied,vibrations,nodes});results.push({name});
    }catch(error){results.push({name,error:error.stack||String(error)});}finally{frame.remove();}
  }
  await check('D1 mute is persistent, stops active sound and vibration, and suppresses later alerts',async({w,ui,values,nodes,vibrations})=>{
    ui.unlockAudio();ui.notifyDone(false);assert.ok(nodes.length);nodes.forEach(n=>n.stopped=false);w.document.querySelector('#mute-toggle').click();assert.equal(values.get('tt.muted'),'true');assert.ok(nodes.every(n=>n.stopped));assert.equal(vibrations.at(-1),0);const before=nodes.length;ui.notifyDone(false);ui.unlockAudio();assert.equal(nodes.length,before);w.document.querySelector('#mute-toggle').click();ui.notifyDone(false);assert.ok(nodes.length>before);
  });
  await check('D2 copying code excludes the button and uses safe original text',async({w,ui,copied})=>{
    const el=w.document.createElement('div');ui.markdown(el,'```html\n<button>text</button>\n```');assert.equal(el.querySelectorAll('.code-copy').length,1);el.querySelector('.code-copy').click();await tick();assert.equal(copied.at(-1),'<button>text</button>\n');assert.equal(el.querySelectorAll('pre button').length,1);
  });
  await check('D4 whole reply copy includes text blocks while excluding thinking and tool details',async({w,ui,c,copied})=>{
    ui.handleEvent(c,{type:'assistant',message:{id:'reply',content:[{type:'thinking',thinking:'private reasoning'},{type:'text',text:'**第一段**'},{type:'text',text:'第二段'}]}});c.thread.querySelector('.reply-copy').click();await tick();assert.equal(copied.at(-1),'**第一段**\n\n第二段');
  });
  await check('D7 font preference changes only conversation content and stays in range',async({w,values})=>{
    const control=w.document.querySelector('#font-size');control.value='18';control.dispatchEvent(new w.Event('change'));assert.equal(w.document.documentElement.style.getPropertyValue('--chat-font-size'),'18px');assert.equal(values.get('tt.fontSize'),'18');
  });
  await check('D8 locating a previous user message scrolls the current thread rather than a hidden conversation',async({w,ui,c})=>{
    const scroll=w.document.querySelector('#chat-scroll');Object.defineProperty(scroll,'scrollTop',{value:500,writable:true});scroll.getBoundingClientRect=()=>({top:0});let target='';
    for(const [label,top] of [['first',-400],['second',-100]]){const el=w.document.createElement('div');el.className='msg-user';el.getBoundingClientRect=()=>({top});el.scrollIntoView=()=>{target=label;};c.thread.append(el);}
    w.document.querySelector('#previous-user').click();assert.equal(target,'second');w.document.querySelector('#jump-top').click();assert.equal(scroll.scrollTop,0);
  });
  await check('D9 quick replies preserve an existing draft and never send automatically',async({w,ui,c})=>{
    const input=w.document.querySelector('#message');input.value='原有草稿';c.draft=input.value;ui.renderComposer();w.document.querySelector('[data-quick-reply="继续"]').click();assert.equal(input.value,'原有草稿\n继续');assert.equal(c.draft,input.value);assert.equal(c.sendPending,false);
  });
  return results;
}
