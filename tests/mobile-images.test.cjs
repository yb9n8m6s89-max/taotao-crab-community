'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),temp=(process.env.CD_TEST_TMP || require('node:os').tmpdir());
if(!process.versions.electron){
  fs.mkdirSync(temp,{recursive:true});const scratch=fs.mkdtempSync(path.join(temp,'mobile-images-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),TMPDIR:scratch,XDG_CACHE_HOME:scratch};delete env.ELECTRON_RUN_AS_NODE;
  const result=require('node:child_process').spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:60000});
  const line=result.stdout?.split('\n').find(s=>s.startsWith('MOBILE_IMAGES=')),test=require('node:test');
  test('D12 mobile image browser harness completes',()=>{assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line);});
  for(const item of line?JSON.parse(line.slice('MOBILE_IMAGES='.length)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
  const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_DATA_DIR;
  if(!scratch?.startsWith(temp+'/'))throw Error('isolated data required');app.setPath('userData',scratch);app.setPath('sessionData',scratch);app.setPath('crashDumps',path.join(scratch,'crashes'));
  setTimeout(()=>app.exit(1),50000).unref();app.whenReady().then(async()=>{
    session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:!/^(file|data|blob):/.test(details.url)}));
    const win=new BrowserWindow({show:false,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});
    try{await win.loadURL('data:text/html,<html><body></body></html>');const result=await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)})`);console.log('MOBILE_IMAGES='+JSON.stringify(result));app.exit(0);}catch(error){console.error(error);app.exit(1);}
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
      for(const file of scriptPaths){let source=fs.readFileSync(file,'utf8');if(file.endsWith('/app.js'))source=source.slice(0,source.lastIndexOf('  viewport();\n  if (demo)'))+'window.mobileTest={state,createConv,selectConv,handleEvent,markdown,notifyDone,unlockAudio,renderSidebar,renderComposer,imageModel,compressImage,addImages,sendMessage,work,clientId,receive,setTransport(value){connectionV2=value;},setSocket(value){socket=value;}};})();';w.eval('(function(module,exports,require){'+source+'\n})(undefined,undefined,undefined);');}
      const ui=w.mobileTest;ui.state.authenticated=ui.state.connected=ui.state.online=ui.state.synced=true;const c=ui.createConv({key:'a',sessionId:'s',loaded:true,cwd:'/fixture'});ui.state.convs.set(c.key,c);ui.selectConv(c);
      await run({w,ui,c,values,copied,vibrations,nodes});results.push({name});
    }catch(error){results.push({name,error:error.stack||String(error)});}finally{frame.remove();}
  }
  async function screenshot(w,width=1920,height=1080){
    const canvas=w.document.createElement('canvas');canvas.width=width;canvas.height=height;const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);ctx.fillStyle='#222';ctx.font='28px sans-serif';ctx.fillText('手机截图清晰度验收 · 合成数据',40,52);ctx.font='20px sans-serif';for(let y=100;y<height;y+=72){ctx.fillText('工作区：小螃蟹 · 状态：已完成 · 更新时间 09:41',40,y);ctx.font='16px monospace';ctx.fillText('const image = { width: 1920, height: 1080 }; // 中文注释保留 PNG',40,y+28);ctx.font='20px sans-serif';}
    return new w.File([await new Promise(r=>canvas.toBlob(r,'image/png'))],'screenshot.png',{type:'image/png'});
  }
  async function dimensions(w,blob){const image=await w.createImageBitmap(blob);const result=[image.width,image.height];image.close();return result;}
  await check('D12 a model reported by an unknown or external provider is not treated as verified Claude',async({ui,c})=>{
    c.running=true;c.model='claude-opus-4-7';c.modelRef=null;assert.equal(ui.imageModel(c),'');c.modelRef='ext:custom:claude-opus-4-7';assert.equal(ui.imageModel(c),c.modelRef);c.modelRef='sonnet';assert.equal(ui.imageModel(c),'claude-opus-4-7');c.modelRef='claude-sonnet-4-6';assert.equal(ui.imageModel(c),'claude-sonnet-4-6');
  });
  await check('D12 screenshots keep PNG text and use exact standard-tier dimensions',async({w,ui})=>{
    const file=await screenshot(w),out=await ui.compressImage(file,{modelRef:'claude-sonnet-4-6',binary:true});assert.ok(out instanceof w.File);assert.equal(out.type,'image/png');assert.deepEqual(await dimensions(w,out),[1456,819]);
    fs.writeFileSync('/Volumes/缓存盘/Claude/tmp/shots/d12-screenshot-standard.png',Buffer.from(await out.arrayBuffer()));fs.writeFileSync('/Volumes/缓存盘/Claude/tmp/shots/d12-text-after.png',Buffer.from(await out.arrayBuffer()));fs.writeFileSync('/Volumes/缓存盘/Claude/tmp/shots/d12-text-before.png',Buffer.from(await file.arrayBuffer()));
  });
  await check('D12 known high-resolution models preserve detail while aliases use the local bound',async({w,ui})=>{
    const file=await screenshot(w,2000,1500);const out=await ui.compressImage(file,{modelRef:'claude-opus-4-7',binary:true});assert.deepEqual(await dimensions(w,out),[2000,1500]);
    fs.writeFileSync('/Volumes/缓存盘/Claude/tmp/shots/d12-screenshot-high.png',Buffer.from(await out.arrayBuffer()));
    const legacy=await ui.compressImage(file);assert.equal(legacy.mediaType,'image/png');assert.ok(legacy.data);
  });
  await check('D14 modern image staging uses a File directly and keeps the original conversation',async({w,ui,c})=>{
    ui.setSocket({readyState:1,send(){}});ui.setTransport(true);ui.receive({t:'relay',protocol:2,capabilities:['stable-source','binary-upload']});ui.receive({t:'client_ready',protocol:2,clientId:ui.clientId,authContext:'a'.repeat(64)});ui.state.capabilities={uploads:2,binaryUpload:1};ui.state.operations={agentEpoch:'e',opWindow:'w'};
    const received=[];ui.work.addBinaryImages=(target,files)=>{received.push({target,files});return files.length;};const original=w.FileReader;w.FileReader=class{constructor(){throw Error('binary image must not use base64');}};
    const job=ui.addImages([await screenshot(w,400,300)]);const other=ui.createConv({key:'b',cwd:'/other',loaded:true});ui.state.convs.set('b',other);ui.selectConv(other);await job;w.FileReader=original;
    assert.equal(received.length,1);assert.equal(received[0].target,c);assert.ok(received[0].files[0] instanceof w.File);assert.equal(c.attachments.length,0);assert.equal(other.attachments.length,0);
  });
  await check('D14 a legacy image selected before an upgrade is staged for binary upload without losing the draft',async({w,ui,c})=>{
    ui.setSocket({readyState:1,send(){}});ui.setTransport(true);ui.receive({t:'relay',protocol:2,capabilities:['stable-source','binary-upload']});ui.receive({t:'client_ready',protocol:2,clientId:ui.clientId,authContext:'a'.repeat(64)});ui.state.capabilities={uploads:2,binaryUpload:1};ui.state.operations={agentEpoch:'e',opWindow:'w'};
    c.attachments.push({mediaType:'image/png',data:'aGVsbG8=',name:'sample.png'});const input=w.document.querySelector('#message');input.value='keep draft';let captured;ui.work.addBinaryImages=(target,files)=>{captured=files;return files.length;};ui.sendMessage({preventDefault(){}});
    assert.equal(input.value,'keep draft');assert.equal(c.attachments.length,0);assert.ok(captured[0] instanceof w.File);assert.equal(c.sendPending,false);
  });
  await check('remote native pickers keep their opening conversation when the user changes chat before confirming', async ({w,ui,c}) => {
    const doc=w.document, input=doc.querySelector('#message');
    const other=ui.createConv({key:'b',cwd:'/other',loaded:true});
    ui.state.convs.set('b',other);
    const screenshotFile=await screenshot(w,40,30);
    for (const [buttonId,inputId,file] of [
      ['choose-files','file-input',new w.File(['local file'],'a.txt')],
      ['choose-photos','image-input',screenshotFile]
    ]) {
      ui.selectConv(c);
      const picker=doc.getElementById(inputId);
      picker.click=()=>{};
      doc.getElementById(buttonId).click();
      ui.selectConv(other);
      input.value='B 的草稿';input.dispatchEvent(new w.Event('input'));
      const transfer=new w.DataTransfer();transfer.items.add(file);
      picker.files=transfer.files;picker.dispatchEvent(new w.Event('change'));
      for(let n=0;n<100 && (c.imageJobs || other.imageJobs);n++) await new Promise(r=>setTimeout(r,10));
      assert.equal(input.value,'B 的草稿');
      assert.equal(other.files.length+other.attachments.length,0);
    }
    assert.equal(c.files[0].name,'a.txt');
    assert.equal(c.attachments.length,1);
  });
  await check('pending pasted screenshot survives a desktop state refresh while a different chat is selected', async ({w,ui,c}) => {
    const input=w.document.querySelector('#message');
    const clip=new w.DataTransfer();
    clip.items.add(await screenshot(w,40,30));
    const event=new w.Event('paste',{bubbles:true,cancelable:true});
    Object.defineProperty(event,'clipboardData',{value:clip});input.dispatchEvent(event);
    assert.equal(c.imageJobs,1);
    const b=ui.createConv({key:'b',loaded:true,cwd:'/other'});
    ui.state.convs.set('b',b);ui.selectConv(b);
    ui.receive({t:'state',active:'b',convs:[{key:'b',cwd:'/other'}],sessions:[]});
    assert.equal(ui.state.convs.get('a'),c);
    for(let n=0;n<100 && c.imageJobs;n++) await new Promise(r=>setTimeout(r,10));
    assert.equal(c.attachments.length,1);
    assert.equal(b.attachments.length,0);
    assert.equal(w.document.querySelectorAll('#attachments img').length,0);
    ui.selectConv(c);
    assert.equal(w.document.querySelectorAll('#attachments img').length,1);
  });
  await check('remote new chat and late send replies leave the selected conversation draft alone', async ({w,ui,c}) => {
    const sent=[],doc=w.document,input=doc.querySelector('#message');
    ui.setSocket({readyState:1,send:raw=>sent.push(JSON.parse(raw))});
    const type=text=>{input.value=text;input.dispatchEvent(new w.Event('input'));};
    type('A 的草稿');
    doc.querySelector('#new-chat-top').click();
    const fresh=sent.find(p=>p.t==='new');
    ui.receive({t:'ack',reqId:fresh.reqId,ok:true,convKey:'b'});
    const b=ui.state.active;
    assert.equal(input.value,'');
    type('B 的草稿');
    for(const ok of [false,true]) {
      ui.selectConv(c);
      type('A 发送的消息');
      ui.sendMessage({preventDefault(){}});
      const message=sent.filter(p=>p.t==='send').at(-1);
      assert.equal(message.convKey,'a');
      ui.selectConv(b);
      ui.receive({t:'ack',reqId:message.reqId,ok,convKey:'a',error:ok?undefined:'offline fixture'});
      assert.equal(input.value,'B 的草稿');
      assert.equal(ui.state.active,b);
    }
    ui.selectConv(c);
    doc.querySelector('#new-chat-top').click();
    const pending=sent.findLast(p=>p.t==='new');
    ui.selectConv(b);
    ui.receive({t:'ack',reqId:pending.reqId,ok:true,convKey:'late-new'});
    assert.equal(ui.state.active,b);
    assert.equal(input.value,'B 的草稿');
    assert.ok(ui.state.convs.has('late-new'));
  });
  return results;
}
