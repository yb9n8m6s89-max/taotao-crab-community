/* 独立演示截图：node remote/web/check.cjs --web4-shots <输出目录> */
module.exports = async function({win, nativeTheme, root, out}) {
  const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
  const {pathToFileURL}=require('node:url');
  fs.mkdirSync(out,{recursive:true});
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const js=code=>win.webContents.executeJavaScript(code);
  const url=pathToFileURL(path.join(root,'index.html')).href+'?demo=1&scene=workspace';
  const errors=[]; win.webContents.on('console-message', e=>{if(e.level==='error') errors.push(e.message);});
  async function load(width,height,theme='light') {
    nativeTheme.themeSource=theme; win.setContentSize(width,height); await win.loadURL(url); await pause(220);
    assert.deepEqual(await js('({width:innerWidth,height:innerHeight})'),{width,height});
  }
  async function point(selector) {
    return js(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('缺少控件');e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`);
  }
  async function click(selector) {
    const p=await point(selector); win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...p}); win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...p}); await pause(160);
  }
  async function shot(name) {
    // 先强制布局，再等手机抽屉动画结束；隐藏的 Electron 窗口可能延迟首帧。
    if (await js("document.querySelector('#drawer').open && innerWidth < 768")) { await js("document.querySelector('#drawer').getBoundingClientRect().x"); await pause(500); }
    await pause(160);
    const fit=await js(`(()=>{const visible=e=>e&&!e.hidden&&e.getBoundingClientRect().width>0;const selectors=document.querySelector('#preview-panel').hidden?['#composer','#send','#todo-dock',...(document.querySelector('#drawer').open&&innerWidth<768?['#drawer']:[])]:['.preview-head','#preview-body'];return {width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth>innerWidth+1,regions:selectors.map(s=>{const e=document.querySelector(s),r=e.getBoundingClientRect();return {s,visible:visible(e),x:r.x,y:r.y,right:r.right,bottom:r.bottom}})};})()`);
    assert.equal(fit.overflow,false,name+' 页面横向溢出');
    for(const r of fit.regions) if(r.visible) assert.ok(r.x>=-1&&r.y>=-1&&r.right<=fit.width+1&&r.bottom<=fit.height+1,name+': '+JSON.stringify(r));
    const popup=await js(`(()=>{for(const id of ['mention-popup','attach-menu','quote-selection']){const e=document.getElementById(id);if(e.hidden)continue;const r=e.getBoundingClientRect();if(r.left<0||r.top<0||r.right>innerWidth+1||r.bottom>innerHeight+1)return id;}return '';})()`); assert.equal(popup,'',name+' 弹层越界');
    const png=(await win.webContents.capturePage()).resize({width:fit.width,height:fit.height,quality:'best'}).toPNG(); fs.writeFileSync(path.join(out,name+'.png'),png);
    console.log('SHOT '+name+' '+fit.width+'×'+fit.height);
  }
  await load(390,844); await shot('phone-changes');
  await click('#attach'); await shot('phone-attach-menu');
  await js(`document.querySelector('#attach').click();(()=>{const dt=new DataTransfer();[[8,'项目资料.zip','application/zip'],[5,'使用说明.pdf','application/pdf'],[6,'会议记录.docx','application/octet-stream']].forEach(([n,name,type])=>dt.items.add(new File([new Uint8Array(n*512*1024)],name,{type})));const el=document.querySelector('#file-input');el.files=dt.files;el.dispatchEvent(new Event('change'));})()`);
  await pause(1700); assert.equal(await js("document.querySelectorAll('.file-attachment.uploading').length"),3); await shot('phone-uploading');
  for(let i=0;i<60;i++){if(await js("document.querySelectorAll('.file-attachment.done').length===3"))break;await pause(150);}
  assert.equal(await js("document.querySelectorAll('.file-attachment.done').length"),3); await shot('phone-uploaded');
  await click('#message'); await win.webContents.insertText('桃桃的资料，帮我看看。'); await click('#send'); await click('#live-stop'); await shot('phone-files-message');
  await load(390,844); await click('#message'); await win.webContents.insertText('/'); await shot('phone-commands');
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Down'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Down'});
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Tab'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Tab'}); await pause(100);
  assert.equal(await js("document.querySelector('#message').value"),'/review ');
  await load(390,844); await click('#todo-dock summary'); await shot('phone-todo');
  await click('#todo-dock summary'); await click('.turn-changes'); await shot('phone-review');
  await click('#preview-back'); assert.equal(await js("document.querySelector('#preview-panel').hidden"),true);
  await click('#thread .md a[data-file-path]'); await pause(200); await shot('phone-markdown');
  // 真正的 Chromium Range 选择，用原生鼠标点击引用气泡。
  await js(`(()=>{const p=document.querySelector('.preview-markdown p');const r=document.createRange();r.selectNodeContents(p);getSelection().removeAllRanges();getSelection().addRange(r);})()`);
  await pause(140); await shot('phone-quote-bubble'); await click('#quote-selection');
  assert.match(await js("document.querySelector('#message').value"),/^> 桃桃/); await shot('phone-quote-inserted');
  await load(390,844); await click('#menu'); await shot('phone-history');
  await load(820,1180); await shot('tablet-light'); await click('#thread .md a[data-file-path]'); await pause(200); await shot('tablet-markdown');
  await load(1440,900); await click('#thread .md a[data-file-path]'); await pause(200); await shot('desktop-markdown');
  const resize=await point('#preview-resizer'); win.webContents.sendInputEvent({type:'mouseDown',button:'left',...resize});
  win.webContents.sendInputEvent({type:'mouseMove',x:resize.x-80,y:resize.y}); win.webContents.sendInputEvent({type:'mouseUp',button:'left',x:resize.x-80,y:resize.y});await pause(150);
  assert.ok(await js("Number(document.querySelector('#preview-resizer').getAttribute('aria-valuenow'))>=500"));
  await load(1440,900,'dark'); await shot('desktop-dark'); await click('.turn-changes'); await shot('desktop-dark-review');
  await load(390,844,'dark'); await shot('phone-dark');
  await load(320,640,'dark'); await shot('narrow-dark');
  assert.equal(errors.length,0,errors.join('\n'));
  console.log('视觉检查素材完成；所有可视区/弹层边界通过，原生点击与键盘流程通过。');
};
