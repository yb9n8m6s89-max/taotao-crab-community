'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),temp=process.env.CD_TEST_TMP || require('node:os').tmpdir();
if(!process.versions.electron){
  fs.mkdirSync(temp,{recursive:true});const scratch=fs.mkdtempSync(path.join(temp,'interface-language-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),TMPDIR:scratch};delete env.ELECTRON_RUN_AS_NODE;
  const result=require('node:child_process').spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:100000});
  const test=require('node:test'),line=result.stdout?.split('\n').find(s=>s.startsWith('LANGUAGE_RESULTS='));
  test('interface language browser harness stays offline and isolated',()=>{assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line);});
  for(const item of line?JSON.parse(line.slice('LANGUAGE_RESULTS='.length)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
  const {app,BrowserWindow,session,ipcMain}=require('electron'),scratch=process.env.CD_DATA_DIR;
  if(!scratch?.startsWith(temp+'/'))throw Error('isolated data required');
  app.setPath('userData',scratch);app.setPath('sessionData',scratch);app.setPath('crashDumps',path.join(scratch,'crashes'));
  setTimeout(()=>app.exit(1),90000).unref();
  app.whenReady().then(async()=>{
    session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:!/^(file|data|blob):/.test(details.url)}));
    const win=new BrowserWindow({show:false,width:1280,height:900,useContentSize:true,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});
    ipcMain.handle('language:resize',async(_e,width,height)=>{win.setContentSize(width,height);await new Promise(r=>setTimeout(r,120));});
    ipcMain.handle('language:shot',async(_e,name,width,height)=>{
      assert.match(name,/^[a-z0-9-]+$/);win.setContentSize(width,height);await new Promise(r=>setTimeout(r,100));
      const out=process.env.CD_I18N_SHOTS||path.join(scratch,'shots');fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,name+'.png'),(await win.webContents.capturePage()).toPNG());
    });
    try{await win.loadURL('data:text/html,<html><body></body></html>');const results=await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)},${JSON.stringify(scratch)})`);console.log('LANGUAGE_RESULTS='+JSON.stringify(results));app.exit(0);}catch(e){console.error(e);app.exit(1);}
  });
}
async function checks(root,scratch){
  const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{ipcRenderer}=require('electron'),results=[],storage=new Map();
  document.body.style.cssText='margin:0;overflow:hidden';
  const tick=()=>new Promise(r=>setTimeout(r,25));
  async function check(name,run){try{await run();results.push({name});}catch(error){results.push({name,error:error.stack||String(error)});}finally{document.querySelectorAll('iframe').forEach(n=>n.remove());}}
  async function boot(mobile=false){
    const base=mobile?'remote/web':'src/renderer',frame=document.createElement('iframe');frame.style.cssText='position:fixed;inset:0;width:100%;height:100%;border:0';document.body.append(frame);const w=frame.contentWindow;
    const original=fs.readFileSync(path.join(root,base,'index.html'),'utf8'),html=original.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi,'');
    w.document.open();w.document.write(html);w.document.close();
    for(const link of w.document.querySelectorAll('link[rel=stylesheet]')){const style=w.document.createElement('style');style.textContent=fs.readFileSync(path.resolve(root,base,link.getAttribute('href').split('?')[0]),'utf8');link.replaceWith(style);}
    Object.defineProperty(w,'localStorage',{value:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)}});
    Object.defineProperty(w.crypto,'randomUUID',{value:require('node:crypto').randomUUID});
    const sent=[],handlers={},configFile=path.join(scratch,'config-language.json'),saved=fs.existsSync(configFile)?JSON.parse(fs.readFileSync(configFile,'utf8')):{};
    const config={model:'sonnet',currentWorkspace:scratch,workspaces:[scratch],permissionMode:'default',theme:'light',effort:'',pinned:[],fontSize:14,language:'zh',...saved};
    const info={home:scratch,version:'test',claudePath:'',configDir:scratch,devMode:true};
    const api={setConfig:async patch=>{Object.assign(config,patch);fs.writeFileSync(configFile,JSON.stringify(config));return config;},appInfo:async()=>info,remoteStatus:async()=>({state:'off'}),remoteOut:value=>sent.push(value),appActionInvalidate:()=>true,listSessions:async()=>[],getProviderQuota:async()=>({kind:'unsupported'}),getHelpers:async()=>({agents:{},providers:[]}),detectAgents:async()=>({}),agentModels:async()=>[],getProviderPresets:async()=>[],listWebChats:async()=>[]};
    w.api=new Proxy(api,{get:(obj,key)=>key in obj?obj[key]:String(key).startsWith('on')?(fn)=>{handlers[key]=fn;return()=>{};}:()=>{throw Error('Unexpected API: '+String(key));}});
    w.Panel={enhance(){},conversationChanged(){},finishTurn(){},getChanges:()=>[]};
    const scripts=mobile?[...original.matchAll(/<script\b[^>]*src="([^"]+)"[^>]*>/g)].map(m=>path.join(base,m[1].replace(/^\.\//,'').split('?')[0])).filter(f=>!f.endsWith('/app.js')):['src/renderer/i18n/zh.js','src/renderer/i18n/en.js','src/renderer/i18n/index.js','src/renderer/icons.js','src/renderer/logos.js','src/renderer/provider-usable.js','src/renderer/model-effort.js','node_modules/marked/lib/marked.umd.js','node_modules/dompurify/dist/purify.min.js','node_modules/@highlightjs/cdn-assets/highlight.min.js','src/renderer/task-history.js','src/renderer/web-chat-nav.js'];
    for(const file of scripts)w.eval(fs.readFileSync(path.join(root,file),'utf8'));
    let source=fs.readFileSync(path.join(root,base,'app.js'),'utf8');
    source=mobile?source.slice(0,source.lastIndexOf('  viewport();\n  if (demo)'))+`window.languageUI={state,createConv,selectConv,receive,handleEvent,applyLanguage,drawOptions,showShell,showPermission,dismissPermission,setToolInput,toolMeta,downloadClient,showLogin,renderProviderQuota,setSocket(value){socket=value;}};})();`:source.slice(0,source.lastIndexOf('  init().catch('))+`window.languageUI={state,makeConv,activate,newConversation,openSettings,setConfig,applyLanguage,renderComposer,pushRemoteState,handleEvent,modelMenu,openCollab,toast,showError,toolMeta,renderCliUpdateCard,openSchedules,openExtensions,paintToolHead,openMenu,renderProviderQuota};})();`;
    w.eval(source);const ui=w.languageUI;
    if(mobile){ui.state.connected=ui.state.online=ui.state.synced=ui.state.authenticated=true;ui.state.options={models:[],efforts:[],perms:[],current:{model:'sonnet'}};ui.setSocket({readyState:1,close(){},send:raw=>sent.push(JSON.parse(raw))});ui.showShell();}
    else{Object.assign(ui.state,{config,helpers:{providers:[]},info});ui.applyLanguage();}
    await tick();return{w,ui,config,api,sent,frame,handlers};
  }
  const pick=async(w,selector,value)=>{const n=w.document.querySelector(selector);assert.ok(n,selector);n.value=value;n.dispatchEvent(new w.Event('change'));await tick();};
  function chineseUI(w){
    const walker=w.document.createTreeWalker(w.document.body,w.NodeFilter.SHOW_TEXT),found=[];
    while(walker.nextNode()){
      const n=walker.currentNode,p=n.parentElement;
      if(!p||!p.getClientRects().length||p.closest('script,style,textarea,[data-user-content],option[value=zh]'))continue;
      const value=n.nodeValue.trim().replace(/@电脑控制|@Mac自动化|@浏览器控制|@智谱联网/g,'');if(/[\u3400-\u9fff]/.test(value))found.push(value);
    }
    return [...new Set(found)];
  }
  await check('desktop settings switch immediately, persist after restart, and preserve drafts and conversation text',async()=>{
    let{w,ui,config,frame,sent}=await boot();ui.newConversation();await ui.openSettings();
    assert.equal(w.document.documentElement.lang,'zh-CN');assert.equal(w.document.querySelector('.brand-name').textContent,'小螃蟹');
    const system=w.document.querySelector('.modal-body textarea');system.value='设置 小螃蟹 中文 <draft>';const chat=w.document.createElement('p');chat.dataset.userContent='1';chat.textContent='小螃蟹 设置 English';w.document.querySelector('#threads').append(chat);
    await pick(w,'[data-interface-language]','en');assert.equal(config.language,'en');assert.equal(w.document.documentElement.lang,'en');assert.equal(w.document.querySelector('.brand-name').textContent,'Little Crab');assert.equal(w.document.querySelector('.brand-tag').textContent,'Claude CLI Collaboration Edition');
    assert.equal(system.value,'设置 小螃蟹 中文 <draft>');assert.equal(chat.textContent,'小螃蟹 设置 English');assert.equal(w.document.querySelector('.modal-head h2').textContent,'Settings');
    ui.pushRemoteState({immediate:true});assert.equal(sent.filter(x=>x.t==='state').at(-1).language,'en');
    frame.remove();({w,ui}=await boot());assert.equal(w.document.documentElement.lang,'en');await ui.openSettings();assert.equal(w.document.querySelector('[data-interface-language]').value,'en');
    await pick(w,'[data-interface-language]','zh');assert.equal(w.document.querySelector('.brand-name').textContent,'小螃蟹');
  });
  await check('phone follows the computer, persists local override, and returns to follow without modifying conversation content',async()=>{
    let{w,ui,frame}=await boot(true);const c=ui.createConv({key:'language',loaded:true,title:'设置',cwd:scratch});ui.selectConv(c);
    const draft=w.document.querySelector('#message');draft.value='小螃蟹 中文';
    await ui.receive({t:'state',language:'en',convs:[],sessions:[],options:null});assert.equal(w.document.documentElement.lang,'en');
    await pick(w,'[data-language-select]','zh');assert.equal(w.document.documentElement.lang,'zh-CN');assert.equal(draft.value,'小螃蟹 中文');
    await ui.receive({t:'state',language:'en',convs:[],sessions:[],options:null});assert.equal(w.document.documentElement.lang,'zh-CN');
    frame.remove();({w,ui}=await boot(true));assert.equal(w.document.documentElement.lang,'zh-CN');assert.equal(w.document.querySelector('[data-language-select]').value,'zh');
    await pick(w,'[data-language-select]','follow');assert.equal(w.document.documentElement.lang,'en');
    await ui.receive({t:'state',language:'zh',convs:[],sessions:[],options:null});assert.equal(w.document.documentElement.lang,'zh-CN');
    await pick(w,'[data-language-select]','en');frame.remove();({w}=await boot(true));assert.equal(w.document.documentElement.lang,'en');
  });
  await check('switching language after dismissing permission preserves tool input and never evaluates a released request',async()=>{
    const{w,ui}=await boot(true),c=ui.createConv({key:'permission-language',title:'设置',loaded:true,cwd:scratch});ui.state.convs.set(c.key,c);ui.selectConv(c);
    const p={id:'language-test',request:{tool_name:'Bash',input:{command:'printf fixture'}},error:''};c.perms.set(p.id,p);c.permIds.add(p.id);const raw=JSON.stringify(p.request);
    ui.showPermission(c,p);w.UII18n.setLanguage('en');assert.equal(w.document.querySelector('#permission-conv').textContent,'设置');assert.equal(JSON.stringify(p.request),raw);
    ui.dismissPermission();assert.doesNotThrow(()=>w.UII18n.setLanguage('zh'));assert.equal(JSON.stringify(p.request),raw);
  });
  await check('desktop primary UI and settings have no untranslated copy or horizontal overflow in both languages',async()=>{
    const{w,ui}=await boot();ui.newConversation();await ui.openSettings();
    for(const language of ['zh','en']){await pick(w,'[data-interface-language]',language);await ipcRenderer.invoke('language:shot','desktop-'+language,1280,900);await tick();if(language==='en')assert.deepEqual(chineseUI(w),[]);assert.ok(w.document.documentElement.scrollWidth<=w.innerWidth);const modal=w.document.querySelector('.modal');assert.ok(modal.scrollWidth<=modal.clientWidth+1);}
  });
  await check('desktop model menu and collaboration stay translated when opened before and after a switch',async()=>{
    const{w,ui,api}=await boot();api.getHelpers=async()=>({agents:{},providers:[{id:'fixture-language',name:'Fixture',protocol:'gemini',baseUrl:'http://127.0.0.1:9/v1',models:[{id:'fixture-chat',kind:'chat',enabled:true}]}]});ui.newConversation();await ui.setConfig({language:'en'});await ui.modelMenu(w.document.querySelector('#pill-model'));
    assert.deepEqual(chineseUI(w),[]);w.document.querySelector('#menu').classList.add('hidden');
    await ui.openCollab();await tick();assert.deepEqual(chineseUI(w),[]);
    const add=[...w.document.querySelectorAll('button')].find(n=>n.textContent==='Add service');assert.ok(add);add.click();await tick();assert.deepEqual(chineseUI(w),[]);
    await w.WebChatNav.open();await tick();assert.deepEqual(chineseUI(w),[]);
  });
  await check('phone drawer fits narrow screens in both languages without untranslated fixed copy',async()=>{
    const{w}=await boot(true);w.document.querySelector('#drawer').close();w.document.querySelector('#drawer').showModal();w.document.querySelector('#drawer-settings').open=true;
    for(const width of [320,390,430])for(const language of ['zh','en']){await ipcRenderer.invoke('language:resize',width,844);w.document.querySelector('#drawer').close();w.document.querySelector('#drawer').showModal();w.document.querySelector('#drawer-settings').open=true;await pick(w,'[data-language-select]',language);await Promise.all(w.document.querySelector('#drawer').getAnimations().map(a=>a.finished));await ipcRenderer.invoke('language:shot','phone-'+width+'-'+language,width,844);await tick();if(language==='en')assert.deepEqual(chineseUI(w),[]);assert.ok(w.document.documentElement.scrollWidth<=w.innerWidth);const drawer=w.document.querySelector('#drawer');assert.ok(drawer.open);assert.ok(drawer.getBoundingClientRect().left>=0&&drawer.getBoundingClientRect().right<=w.innerWidth);assert.ok(drawer.scrollWidth<=drawer.clientWidth+1);const control=w.document.querySelector('[data-language-select]').getBoundingClientRect();assert.ok(control.width>0&&control.bottom<=w.innerHeight&&control.left>=0);}
    w.document.querySelector('#drawer').close();w.document.querySelector('#shell').hidden=true;w.document.querySelector('#login').hidden=false;
    for(const language of ['zh','en']){await pick(w,'[data-language-select]',language);await ipcRenderer.invoke('language:shot','phone-login-'+language,320,844);if(language==='en')assert.deepEqual(chineseUI(w),[]);assert.ok(w.document.documentElement.scrollWidth<=w.innerWidth);}
  });

  await check('desktop dynamic tools, update states and main-process notices switch live without changing user content',async()=>{
    const{w,ui}=await boot();ui.newConversation();const title='设置',raw='设置';const c=ui.state.convs.get(ui.state.active);c.title=title;
    const host=w.document.createElement('section');w.document.body.append(host);
    const cards=[];for(const [name,input]of [['Bash',{command:raw}],['mcp__computer__computer',{action:'right_click',text:raw}],['mcp__helpers__generate_image',{prompt:raw}]]){const head=w.document.createElement('div');head.innerHTML='<i class="ticon"></i><b class="tname"></b><span class="tsum"></span>';host.append(head);const card={name,input,head};ui.paintToolHead(card);cards.push(card);}
    ui.state.cliUpdates={phase:'waiting',waiting:2,current:'fixture'};host.append(ui.renderCliUpdateCard());
    ui.toast('唤醒设置未能保存，请检查语音设置');ui.showError(c,'文件太大了（最大 500 MB）');
    for(const language of ['en','zh','en']){await ui.setConfig({language});assert.equal(c.title,title);assert.equal(cards[0].input.command,raw);ui.openMenu(w.document.querySelector('#pill-model'),[{label:title,onClick(){}}]);assert.equal(w.document.querySelector('.menu-item b').textContent,title);assert.equal(cards[0].head.querySelector('.tsum').textContent,raw);if(language==='en'){
      assert.equal(cards[0].head.querySelector('.tname').textContent,'Run command');assert.equal(cards[1].head.querySelector('.tname').textContent,'Computer use · Right click');assert.match(cards[2].head.querySelector('.tname').textContent,/Generate image/);
      assert.match(host.textContent,/Checks passed/);assert.match(w.document.querySelector('.toast').textContent,/Could not save wake settings/);assert.match(w.document.querySelector('.err-box').textContent,/File too large/);
    }else{assert.equal(cards[0].head.querySelector('.tname').textContent,'运行命令');assert.match(host.textContent,/自检通过/);}}
    await ipcRenderer.invoke('language:shot','desktop-dynamic-en',1280,900);
  });
  await check('phone download errors and login notices translate locally while tool inputs retain their original bytes',async()=>{
    const{w,ui}=await boot(true);await pick(w,'[data-language-select]','en');ui.downloadClient.start({path:'fixture',cwd:scratch});assert.match(w.document.querySelector('.phone-download').textContent,/Update the computer and relay/);
    ui.showLogin('登录已过期，请重新连接。');assert.equal(w.document.querySelector('#login-error').textContent,'Sign-in expired. Reconnect.');await pick(w,'[data-language-select]','zh');assert.equal(w.document.querySelector('#login-error').textContent,'登录已过期，请重新连接。');
    const head=w.document.createElement('div'),body=w.document.createElement('div');head.innerHTML='<i class="ticon"></i><b class="tname"></b><span class="tsum"></span>';w.document.body.append(head,body);const card={name:'Bash',head,body};const input={command:'设置 这是原始命令'};ui.setToolInput(card,input);await pick(w,'[data-language-select]','en');assert.equal(head.querySelector('.tname').textContent,'Run command');assert.equal(card.input.command,input.command);assert.match(body.textContent,/设置 这是原始命令/);assert.match(body.textContent,/Input/);
  });

  await check('desktop and phone quota labels translate live while configured provider names remain unchanged',async()=>{
    for(const mobile of [false,true]){const{w,ui}=await boot(mobile),box=w.document.createElement('section'),providerName='设置';w.document.body.append(box);
      const result={providerName,region:'cn',kind:'window',windows:[{label:'MCP 月度额度',usedPct:20}]};if(mobile)ui.state.providerQuotas.fixture=result;else ui.state.providerQuotas.set('fixture',{result});ui.renderProviderQuota(box,'fixture');
      for(const lang of ['en','zh','en']){w.UII18n.setLanguage(lang);assert.match(box.textContent,lang==='en'?/Monthly MCP quota/:/MCP 月度额度/);assert.match(box.textContent,/设置/);assert.ok(!box.textContent.includes('Settings'));}
    }
  });
  return results;
}
