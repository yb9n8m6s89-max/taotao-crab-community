'use strict';
const {isIP}=require('node:net');
const {isClaudeUrl,openSafeExternal}=require('./netguard-browser');

// Public pages checked with web.open on 2026-10-27, without signing in.
// "opened" includes JavaScript shells; it does not claim login or Electron QA.
// Claude/DeepSeek/StepFun fetch restrictions are recorded, not treated as success.
const checked='2026-10-27';
const presets=[
  {id:'claude',name:'Claude',region:'intl',url:'https://claude.ai/new',logo:'claude',source:'https://claude.com/product/overview',verification:'restricted',verificationDetail:'claude.ai/new 与 /login 抓取受限；已打开的 Anthropic 官网产品页明确链接 Claude 登录与体验。'},
  {id:'chatgpt',name:'ChatGPT',region:'intl',url:'https://chatgpt.com/',logo:'openai',source:'https://chatgpt.com/',verification:'opened',verificationDetail:'打开首页，显示 ChatGPT 对话和登录入口。'},
  {id:'gemini',name:'Gemini',region:'intl',url:'https://gemini.google.com/app',logo:'gemini',source:'https://gemini.google.com/app',verification:'opened',verificationDetail:'打开 Google Gemini 页面，显示 accounts.google.com 登录入口。'},
  {id:'grok',name:'Grok',region:'intl',url:'https://grok.com/',logo:'grok',source:'https://grok.com/',verification:'opened',verificationDetail:'打开对话首页，服务条款与隐私链接指向 x.ai。'},
  {id:'zhipu',name:'智谱清言',region:'cn',url:'https://chatglm.cn/',logo:'zhipu',source:'https://chatglm.cn/',verification:'opened',verificationDetail:'打开官方页面，标题为智谱清言，正文为 JavaScript 应用。'},
  {id:'doubao',name:'豆包',region:'cn',url:'https://www.doubao.com/chat/',source:'https://www.doubao.com/chat/',verification:'opened',verificationDetail:'打开官方页面，标题为豆包／字节跳动旗下 AI 智能助手。'},
  {id:'kimi',name:'Kimi',region:'cn',url:'https://www.kimi.com/',logo:'kimi',source:'https://www.kimi.com/',verification:'opened',verificationDetail:'打开 Kimi 对话首页，显示 New chat 与输入框。'},
  {id:'deepseek',name:'DeepSeek',region:'cn',url:'https://chat.deepseek.com/',logo:'deepseek',source:'https://www.deepseek.com/',verification:'forbidden',verificationDetail:'聊天首页返回 HTTP 403；已打开的 DeepSeek 官网明确提供这一网页版链接，点击核实仍返回 403。'},
  {id:'qwen',name:'通义千问',region:'cn',url:'https://www.qianwen.com/',source:'https://www.qianwen.com/',verification:'opened',verificationDetail:'打开首页，标题与正文明确为千问／阿里旗下 AI 助手。'},
  {id:'yuanbao',name:'腾讯元宝',region:'cn',url:'https://yuanbao.tencent.com/',source:'https://yuanbao.tencent.com/',verification:'opened',verificationDetail:'打开腾讯官方域名页面，显示元宝智能助手。'},
  {id:'wenxin',name:'文心一言',region:'cn',url:'https://wenxin.baidu.com/',source:'https://wenxin.baidu.com/',verification:'opened',verificationDetail:'原 yiyan.baidu.com 重定向至 wenxin.baidu.com；直接打开新入口，标题为百度文心助手。'},
  {id:'minimax',name:'MiniMax',region:'cn',url:'https://agent.minimax.cn/',logo:'minimax',source:'https://agent.minimax.cn/about',verification:'opened',verificationDetail:'MiniMax 中国官网链接 agent.minimax.cn/about，其中“体验网页端”指向 agent.minimax.cn/；两个页面均已打开。',note:'海螺目前是视频产品，这里打开 MiniMax 官方网页助手。'},
  {id:'spark',name:'讯飞星火',region:'cn',url:'https://xinghuo.xfyun.cn/',source:'https://xinghuo.xfyun.cn/',verification:'opened',verificationDetail:'打开讯飞官方页面，标题为讯飞星火／懂我的 AI 助手，需要 JavaScript。'},
  {id:'stepfun',name:'阶跃',region:'cn',url:'https://chat.stepfun.com/',logo:'stepfun',source:'https://www.stepfun.com/',verification:'timeout',verificationDetail:'官方首页可打开（JavaScript 应用）；聊天页直接打开超时，官方聊天页搜索索引显示阶跃 AI，法律页索引确认阶跃星辰运营主体。'},
];
const loginHint='如果网站提示不支持在应用内登录，请用卡片上的“在系统浏览器打开”。';
function getWebChatPresets(){return presets.map(p=>({...p,builtIn:true,verifiedAt:checked,loginHint}));}
const builtinById=new Map(getWebChatPresets().map(p=>[p.id,p]));
const record=value=>value && typeof value==='object' && !Array.isArray(value);

function safeWebURL(value){
  if(typeof value!=='string' || value.length>2048)throw Error('请输入有效的 HTTPS 网址');
  const text=value.trim();
  if(!text || /[\u0000-\u0020\u007f\\]/.test(text))throw Error('请输入有效的 HTTPS 网址');
  let url;try{url=new URL(text);}catch{throw Error('请输入有效的 HTTPS 网址');}
  const hostname=url.hostname.replace(/\.$/,'').toLowerCase();
  const ip=hostname.replace(/^\[|\]$/g,'');
  if(url.protocol!=='https:' || url.username || url.password || !hostname.includes('.') || isIP(ip) ||
    /(^|\.)(localhost|local|localdomain|internal|lan|home|home\.arpa)$/.test(hostname))
    throw Error('网址必须是公开的 HTTPS 网站，不能包含账号密码或本地地址');
  return url.href;
}
function normalizeWebChats(items){
  if(!Array.isArray(items) || items.length>64)throw Error('网页聊天列表格式无效（最多 64 项）');
  const seen=new Set();
  return items.map(item=>{
    if(!record(item) || typeof item.id!=='string' || item.id.length>64 || seen.has(item.id))throw Error('网页聊天标识无效或重复');
    seen.add(item.id);
    const preset=builtinById.get(item.id);
    if(preset){
      if((item.url!==undefined && safeWebURL(item.url)!==preset.url) ||
        (item.name!==undefined && item.name!==preset.name) || (item.region!==undefined && item.region!==preset.region))throw Error('内置网站地址不能修改，请添加自定义网站');
      return {...preset};
    }
    if(!/^custom-[a-z0-9][a-z0-9-]{7,56}$/.test(item.id))throw Error('自定义网站标识无效');
    const name=typeof item.name==='string'?item.name.trim():'';
    if(!name || Array.from(name).length>40 || /[\u0000-\u001f\u007f]/.test(name) || !['cn','intl'].includes(item.region))throw Error('请填写网站名称（最多 40 字）并选择分组');
    return {id:item.id,name,url:safeWebURL(item.url),region:item.region,builtIn:false,loginHint};
  });
}
function validWebChats(items){try{normalizeWebChats(items);return true;}catch{return false;}}

// Site navigation and OAuth stay inside the service's own storage partition.
const siteDomains={
  chatgpt:['chatgpt.com','openai.com'],gemini:['google.com','googleusercontent.com','gstatic.com'],grok:['grok.com','x.ai','x.com'],
  zhipu:['chatglm.cn','bigmodel.cn'],doubao:['doubao.com','bytedance.com','douyin.com'],kimi:['kimi.com','moonshot.cn'],deepseek:['deepseek.com'],
  qwen:['qianwen.com','tongyi.com','aliyun.com'],yuanbao:['yuanbao.tencent.com','qq.com','weixin.qq.com'],wenxin:['baidu.com'],
  minimax:['minimax.cn','minimaxi.com'],spark:['xfyun.cn'],stepfun:['stepfun.com','stepchat.cn'],
};
const oauthHosts=new Set(['accounts.google.com','appleid.apple.com','login.microsoftonline.com','login.live.com','open.weixin.qq.com','graph.qq.com']);
function internalWebURL(card,value){
  let target;try{target=new URL(safeWebURL(value));}catch{return false;}
  if(isClaudeUrl(target.href))return false;
  if(target.origin===new URL(card.url).origin)return true;
  if(target.port)return false;
  const host=target.hostname.toLowerCase();
  if(oauthHosts.has(host))return true;
  return (siteDomains[card.id]||[]).some(domain=>host===domain || host.endsWith('.'+domain));
}
function webPreferences(session){return {session,
  contextIsolation:true,nodeIntegration:false,nodeIntegrationInSubFrames:false,nodeIntegrationInWorker:false,
  sandbox:true,webSecurity:true,allowRunningInsecureContent:false,webviewTag:false,spellcheck:false};}

function createWebChatManager({BrowserWindow,screen,shell,getConfig,saveConfig,backgroundColor,userAgent,preparePartition,home,openExternalImpl=null,spawnImpl}){
  const windows=new Map();
  const opening=new Map();
  const list=()=>getConfig().webChats===undefined?getWebChatPresets():normalizeWebChats(getConfig().webChats);
  function find(id){if(typeof id!=='string')throw Error('网页聊天标识无效');const card=list().find(item=>item.id===id);if(!card)throw Error('这个网页聊天入口已移除');return card;}
  async function save(items,expected){const clean=normalizeWebChats(items);if(expected!==undefined&&JSON.stringify(normalizeWebChats(expected))!==JSON.stringify(list()))throw Error('网页导航已变化，请重新打开后再操作');await saveConfig({webChats:clean});return clean;}
  async function external(url){
    const target=safeWebURL(url);
    if(isClaudeUrl(target)){
      try{
        // Only the isolated launcher is available on this path, even if it disappears.
        await openSafeExternal(target,{home,spawnImpl});
      }catch{throw Error('Claude 隔离浏览器不可用，请检查 chrome-claude 和网络护栏后重试。');}
      return;
    }
    try{
      if(openExternalImpl)await openExternalImpl(target);
      else await openSafeExternal(target,{shell,home});
    }catch{throw Error('无法打开系统浏览器，请稍后重试');}
  }
  function protect(win,card,session){
    const wc=win.webContents;
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.setUserAgent(userAgent());
    const navigate=(event,url)=>{
      if(internalWebURL(card,event.url || url))return;
      event.preventDefault();
    };
    wc.on('will-navigate',navigate);wc.on('will-redirect',navigate);
    wc.on('will-frame-navigate',event=>{
      if(event.isMainFrame)return;
      if(isClaudeUrl(event.url) || !/^(https:|about:(blank|srcdoc)$|blob:|data:)/i.test(event.url))event.preventDefault();
    });
    wc.setWindowOpenHandler(({url})=>{
      if(!internalWebURL(card,url))return {action:'deny'};
      return {
        action:'allow',
        overrideBrowserWindowOptions:{width:520,height:680,webPreferences:webPreferences(session)},
        createWindow(options){
          // Apply the policy before Electron resumes navigation in the new window.
          const child=new BrowserWindow(options);
          protect(child,card,session);
          return child.webContents;
        },
      };
    });
    wc.on('page-title-updated',(event,title)=>{event.preventDefault();if(!win.isDestroyed())win.setTitle(title?card.name+' · '+String(title).slice(0,180):card.name);});
  }
  async function openWindow(card){
    let entry=windows.get(card.id);
    if(entry && !entry.win.isDestroyed()){
      const win=entry.win;
      if(win.isMinimized())win.restore();win.show();win.focus();
      if(entry.loaded)return true;
    }else{
      let session;
      try{
        session=await preparePartition('persist:web-'+card.id);
        if(!session)throw Error();
        session.setPermissionRequestHandler?.((_contents,_permission,reply)=>reply(false));
        session.setPermissionCheckHandler?.(()=>false);
      }catch{throw Error('网页聊天的网络护栏未就绪，请检查代理后重试。');}
      const area=screen.getPrimaryDisplay().workArea;
      const win=new BrowserWindow({width:Math.min(1100,Math.round(area.width*.8)),height:Math.min(820,Math.round(area.height*.9)),minWidth:480,minHeight:400,
        title:card.name,backgroundColor:backgroundColor(),webPreferences:webPreferences(session)});
      protect(win,card,session);
      entry={win,loaded:false};windows.set(card.id,entry);
      win.on('closed',()=>{
        if(windows.get(card.id)===entry){
          windows.delete(card.id);
          opening.delete(card.id);
        }
      });
    }
    try{await entry.win.loadURL(card.url);}
    catch{throw Error('网页暂时无法打开，请检查网络护栏或站点状态后重试。');}
    entry.loaded=true;
    return true;
  }
  async function show(card){
    if(isClaudeUrl(card.url)){await external(card.url);return true;}
    if(opening.has(card.id))return opening.get(card.id);
    const loading=openWindow(card).finally(()=>{
      if(opening.get(card.id)===loading)opening.delete(card.id);
    });
    opening.set(card.id,loading);
    return loading;
  }
  return {list,save,open:async id=>show(find(id)),openExternal:async id=>{await external(find(id).url);return true;},
    openLegacyClaude:async externalMode=>{const card=builtinById.get('claude');if(externalMode){await external(card.url);return true;}return show(card);},
    getWindow:id=>windows.get(id)?.win};
}
module.exports={getWebChatPresets,normalizeWebChats,validWebChats,safeWebURL,createWebChatManager};
