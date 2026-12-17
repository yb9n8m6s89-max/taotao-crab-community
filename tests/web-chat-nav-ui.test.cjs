'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), temp = (process.env.CD_TEST_TMP || require('node:os').tmpdir());
const mode = process.argv.includes('--fixture') ? 'fixture' : process.argv.includes('--shots') ? 'shots' : '';
if (!process.versions.electron) {
  fs.mkdirSync(temp, {recursive:true});
  const scratch = fs.mkdtempSync(path.join(temp, 'web-chat-ui-'));
  const env = {...process.env, CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'), TMPDIR:scratch, XDG_CACHE_HOME:scratch}; delete env.ELECTRON_RUN_AS_NODE;
  const result = require('node:child_process').spawnSync(require('electron'), [__filename, ...(mode ? ['--'+mode] : [])], {env, encoding:mode==='fixture'?undefined:'utf8', stdio:mode==='fixture'?'inherit':'pipe', ...(mode==='fixture'?{}:{timeout:60000})});
  if (mode==='fixture') process.exit(result.status??1);
  const test = require('node:test'), line = result.stdout?.split('\n').find(s=>s.startsWith('WEB_CHAT_RESULTS='));
  test('C7 isolated navigation harness completes',()=>{assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line);});
  for (const item of line ? JSON.parse(line.slice('WEB_CHAT_RESULTS='.length)) : []) test(item.name,()=>{if(item.error)assert.fail(item.error);});
} else {
  const {app,BrowserWindow,session,ipcMain} = require('electron'), scratch=process.env.CD_DATA_DIR;
  if (!scratch?.startsWith(temp+'/')) throw Error('isolated data required');
  app.setPath('userData',scratch);app.setPath('sessionData',scratch);app.setPath('crashDumps',path.join(scratch,'crashes'));
  if (mode!=='fixture') setTimeout(()=>app.exit(1),55000).unref();
  app.whenReady().then(async()=>{
    session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:!/^(file|data|blob):/.test(details.url)}));
    const win=new BrowserWindow({show:mode==='fixture',width:1200,height:900,useContentSize:true,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});
    ipcMain.handle('web-chat-ui:shot',async(_e,theme,width,height)=>{
      win.setContentSize(width,height);await new Promise(r=>setTimeout(r,150));
      fs.mkdirSync('/Volumes/缓存盘/Claude/tmp/shots',{recursive:true});fs.writeFileSync('/Volumes/缓存盘/Claude/tmp/shots/c7-web-chat-'+theme+'.png',(await win.webContents.capturePage()).toPNG());
    });
    try {
      await win.loadURL('data:text/html,<html><body></body></html>');
      const results=await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)},${JSON.stringify(mode)})`);
      console.log('WEB_CHAT_RESULTS='+JSON.stringify(results));
      if(mode==='fixture'){win.show();win.on('closed',()=>app.quit());}else app.exit(0);
    }catch(error){console.error(error);app.exit(1);}
  });
}
async function checks(root,mode) {
  const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),results=[];
  const names=['Claude','ChatGPT','Gemini','Grok','智谱清言','豆包','Kimi','DeepSeek','通义千问','腾讯元宝','文心一言','MiniMax（海螺）','讯飞星火','阶跃'];
  const ids=['claude','chatgpt','gemini','grok','zhipu','doubao','kimi','deepseek','qwen','yuanbao','wenxin','minimax','spark','stepfun'];
  const fixtures=mode ? require(path.join(root,'src/web-chats.js')).getWebChatPresets() : names.map((name,i)=>({id:ids[i],name,url:'https://'+ids[i]+'.invalid/',region:i<4?'intl':'cn',logo:{chatgpt:'openai',yuanbao:'hunyuan'}[ids[i]]||ids[i],builtIn:true,...(ids[i]==='minimax'?{note:'海螺以视频创作为主，这里打开官方 Agent。<b>说明</b>'}:{})}));
  const tick=()=>new Promise(r=>setTimeout(r,0));
  async function check(name,run) {
    const frame=document.createElement('iframe');frame.style.cssText='position:fixed;inset:0;width:100%;height:100%;border:0';document.body.append(frame);const w=frame.contentWindow;
    const html=fs.readFileSync(path.join(root,'src/renderer/index.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi,'');
    w.document.open();w.document.write(html);w.document.close();
    for(const link of w.document.querySelectorAll('link[rel="stylesheet"]')){const style=w.document.createElement('style');style.textContent=fs.readFileSync(path.join(root,'src/renderer',link.getAttribute('href')),'utf8');link.replaceWith(style);}
    Object.defineProperty(w.crypto,'randomUUID',{value:require('node:crypto').randomUUID});
    let saved=JSON.parse(JSON.stringify(fixtures));const opens=[],external=[],saves=[];
    const api={listWebChats:async()=>JSON.parse(JSON.stringify(saved)),saveWebChats:async items=>{saves.push(JSON.parse(JSON.stringify(items)));saved=JSON.parse(JSON.stringify(items));return saved;},openWebChat:async id=>{opens.push(id);return true;},openWebChatExternal:async id=>{external.push(id);return true;}};w.api=api;
    try {
      for(const file of ['icons.js','logos.js','web-chat-nav.js'])w.eval(fs.readFileSync(path.join(root,'src/renderer',file),'utf8'));
      w.document.querySelector('#btn-web').onclick=()=>w.WebChatNav.open();
      const page=()=>w.document.querySelector('#web-chat-nav'),card=id=>page().querySelector('[data-chat-id="'+id+'"]');
      await run({w,api,opens,external,saves,page,card});results.push({name});
    }catch(error){results.push({name,error:error.stack||String(error)});}finally{if(!mode)frame.remove();}
  }
  if(!mode){
    await check('C7 navigation opens fourteen grouped cards and restores focus without leaving the main page',async({w,page,card})=>{
      const entry=w.document.querySelector('#btn-web');entry.focus();entry.click();await tick();
      assert.equal(page().hidden,false);assert.equal(page().querySelectorAll('[data-chat-id]').length,14);assert.equal(page().querySelector('[data-region="cn"]').querySelectorAll('[data-chat-id]').length,10);assert.ok(card('claude').querySelector('svg'));assert.equal(w.document.querySelector('#app').inert,true);
      page().querySelector('[data-action="back"]').click();assert.equal(page().hidden,true);assert.equal(w.document.activeElement,entry);assert.equal(w.document.querySelector('#app').inert,false);
    });
    await check('C7 each card opens its own saved id and system browser action never opens the embedded window',async({w,page,card,opens,external})=>{
      await w.WebChatNav.open();for(const id of ids){card(id).querySelector('[data-action="open"]').click();await tick();card(id).querySelector('[data-action="external"]').click();await tick();}
      assert.deepEqual(opens,ids);assert.deepEqual(external,ids);assert.match(page().textContent,/Google.*系统浏览器/);
      assert.match(card('minimax').textContent,/海螺以视频创作为主/);assert.equal(card('minimax').querySelector('b'),null);
    });
    await check('C7 adding validates HTTPS and renders custom labels as text',async({w,page,card,saves})=>{
      await w.WebChatNav.open();page().querySelector('[data-action="add"]').click();const form=page().querySelector('form');
      form.elements.name.value='<img onerror=alert(1)>';form.elements.url.value='javascript:alert(1)';form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await tick();assert.equal(saves.length,0);assert.match(page().textContent,/https/i);
      form.elements.url.value='https://custom.invalid/chat';form.elements.region.value='intl';form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await tick();
      const item=saves.at(-1).at(-1);assert.match(item.id,/^custom-/);assert.equal(item.region,'intl');assert.equal(card(item.id).querySelector('img'),null);assert.match(card(item.id).textContent,/<img/);
    });
    await check('C7 remove only saves the navigation list after confirmation',async({w,page,card,saves})=>{
      await w.WebChatNav.open();page().querySelector('[data-action="manage"]').click();card('claude').querySelector('[data-action="remove"]').click();assert.match(card('claude').textContent,/登录.*保留/);assert.equal(saves.length,0);
      card('claude').querySelector('[data-action="confirm-remove"]').click();await tick();assert.equal(card('claude'),null);assert.equal(saves.at(-1).length,13);assert.equal(saves.at(-1).some(x=>x.id==='claude'),false);
    });
    await check('C7 drag ordering persists stable ids within each group and rejects a cross-group drop',async({w,page,card,saves})=>{
      await w.WebChatNav.open();page().querySelector('[data-action="manage"]').click();
      const drag=(from,to)=>{card(from).dispatchEvent(new w.Event('dragstart',{bubbles:true,cancelable:true}));card(to).dispatchEvent(new w.Event('drop',{bubbles:true,cancelable:true}));};
      drag('claude','grok');await tick();assert.deepEqual(saves.at(-1).filter(x=>x.region==='intl').map(x=>x.id),['chatgpt','gemini','grok','claude']);assert.equal(saves.at(-1).find(x=>x.id==='claude').url,'https://claude.invalid/');
      drag('claude','zhipu');await tick();assert.equal(saves.length,1);
    });
    await check('C7 failed changes retain the current navigation and draft, while errors stay visible',async({w,api,page,card})=>{
      await w.WebChatNav.open();api.saveWebChats=async()=>{throw Error('保存失败示例');};page().querySelector('[data-action="add"]').click();const form=page().querySelector('form');form.elements.name.value='待保存';form.elements.url.value='https://draft.invalid';form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await tick();assert.equal(page().querySelector('form').elements.name.value,'待保存');assert.match(page().textContent,/保存失败示例/);assert.ok(card('claude'));
      api.openWebChat=async()=>{throw Error('网页打开失败');};card('claude').querySelector('[data-action="open"]').click();await tick();assert.match(page().textContent,/网页打开失败/);
    });
    await check('C7 a late list response cannot reopen a closed navigation page',async({w,api,page})=>{
      let resolve;api.listWebChats=()=>new Promise(r=>resolve=r);const pending=w.WebChatNav.open();page().querySelector('[data-action="back"]').click();resolve(fixtures);await pending;assert.equal(page().hidden,true);assert.equal(w.document.querySelector('#app').inert,false);
    });
    await check('C7 late embedded or browser-open results cannot change a reopened page status',async({w,api,page,card})=>{
      for(const [method,action] of [['openWebChat','open'],['openWebChatExternal','external']]){
        await w.WebChatNav.open();let resolve;api[method]=()=>new Promise(r=>resolve=r);card('claude').querySelector('[data-action="'+action+'"]').click();page().querySelector('[data-action="back"]').click();await w.WebChatNav.open();
        const before=page().querySelector('[role="status"]').textContent;resolve(true);await tick();assert.equal(page().querySelector('[role="status"]').textContent,before);w.WebChatNav.close();
      }
    });
    await check('C7 loading blocks changes and a pending save cannot overwrite newer navigation edits',async({w,api,page,saves})=>{
      let resolve;api.listWebChats=()=>new Promise(r=>resolve=r);const pending=w.WebChatNav.open();assert.equal(page().querySelector('[data-action="add"]').disabled,true);resolve(fixtures);await pending;
      api.saveWebChats=items=>{saves.push(JSON.parse(JSON.stringify(items)));return new Promise(r=>resolve=()=>r(items));};
      page().querySelector('[data-action="add"]').click();const form=page().querySelector('form');form.elements.name.value='慢保存';form.elements.url.value='https://slow.invalid';
      for(let i=0;i<2;i++)form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await tick();assert.equal(saves.length,1);assert.equal(page().querySelector('[data-action="manage"]').disabled,true);resolve();await tick();assert.equal(page().querySelector('[data-action="manage"]').disabled,false);
    });
    await check('C7 keyboard ordering persists the requested position and preserves focus',async({w,page,card,saves})=>{
      await w.WebChatNav.open();page().querySelector('[data-action="manage"]').click();const sort=card('gemini').querySelector('[data-action="sort"]');sort.focus();sort.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowLeft',altKey:true,bubbles:true,cancelable:true}));await tick();
      assert.deepEqual(saves.at(-1).filter(x=>x.region==='intl').map(x=>x.id),['claude','gemini','chatgpt','grok']);assert.equal(w.document.activeElement,card('gemini').querySelector('[data-action="sort"]'));
    });
    await check('13B an open desktop navigation cannot overwrite a later phone reorder',async({w,api,page,card})=>{
      const {createWebChatManager}=require(path.join(root,'src/web-chats.js'));let config={};const manager=createWebChatManager({getConfig:()=>config,saveConfig:patch=>{config={...config,...patch};}});
      api.listWebChats=async()=>manager.list();api.saveWebChats=(next,expected)=>manager.save(next,expected);await w.WebChatNav.open();page().querySelector('[data-action="manage"]').click();
      const before=manager.list(),phone=before.slice();[phone[0],phone[1]]=[phone[1],phone[0]];await manager.save(phone,before);
      card('gemini').querySelector('[data-action="sort"]').dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowLeft',altKey:true,bubbles:true,cancelable:true}));await tick();await tick();
      assert.match(page().textContent,/网页导航已变化/);assert.deepEqual(manager.list().map(site=>site.id),phone.map(site=>site.id));
    });
    await check('C7 keyboard navigation stays inside the page and Escape does not stop the active task',async({w,page})=>{
      await w.WebChatNav.open();let backgroundKeys=0;w.document.addEventListener('keydown',()=>backgroundKeys++);const controls=[...page().querySelectorAll('button:not(:disabled)')];controls.at(-1).focus();w.document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));assert.equal(w.document.activeElement,controls[0]);
      w.document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));assert.equal(page().hidden,true);assert.equal(backgroundKeys,0);
    });
  } else await check('C7 offline navigation visual fixture',async({w,page})=>{
    await w.WebChatNav.open();if(mode==='shots')for(const [theme,width,height] of [['light',1200,900],['dark',1200,900],['light-small',780,780]]){w.document.documentElement.dataset.theme=theme.startsWith('dark')?'dark':'light';await require('electron').ipcRenderer.invoke('web-chat-ui:shot',theme,width,height);assert.ok(page().scrollWidth<=w.innerWidth);}
  });
  return results;
}
