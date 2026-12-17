/* 桃桃的螃蟹 · 远程网页；通信格式仅以 remote/PROTOCOL.md 为准。 */
(() => {
  'use strict';
  const tr=(key,params={})=>{key=String(readUI(key));return window.UII18n?.t(key,params) ?? key.replace(/\{(\w+)\}/g,(m,k)=>Object.hasOwn(params,k)?String(params[k]):m);};
  const messageUI=value=>window.UII18n?.message?.(readUI(value)) ?? String(readUI(value));
  const readUI=value=>{while(typeof value==='function')value=value();return value??'';};
  const bindUI=(node,property,read)=>window.UII18n ? window.UII18n.bind(node,property,read) : (property.startsWith('@')?node.setAttribute(property.slice(1),readUI(read)):node[property]=readUI(read));

  const $ = (s, root = document) => root.querySelector(s);
  const I = window.Icons;
  const COMPACT_COMMAND = '/compact 务必完整保留以下关键信息，主任务绝对不能丢失：1) 用户的核心主任务目标与最终验收标准；2) 所有已确认的约束、禁止事项和用户偏好；3) 已修改/新建/相关的关键文件路径、核心结论与关键数据；4) 当前已完成进度、正在进行的步骤以及剩余待办事项。只压缩冗余中间日志、重复试错和过长工具原始输出。';
  const demo = new URLSearchParams(location.search).get('demo') === '1';
  const basePath=location.pathname.endsWith('/')?location.pathname:location.pathname.slice(0,location.pathname.lastIndexOf('/')+1);
  const store = {
    get(key, fallback = '') { try { return localStorage.getItem('tt.' + key) || fallback; } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem('tt.' + key, value); } catch { /* 隐私浏览禁用存储时仍可使用。 */ } }
  };
  const state = { convs: new Map(), liveKeys: new Set(), sessions: [], active: null, workspace: '', selectedWorkspace:'',workspaces:[],capabilities:{},operationsReady:false,usage: null, providerQuotas: {}, options: null, mentions: [], commands: [], online: null, connected: false, synced: false, authenticated: false, agentJobs: [], netguard: null, officialSafeMode: true, collabCount: 0, workDot: 'gray', cliVersion: '', sidebarAllWorkspaces: false };
  let desktopLanguage=store.get('desktopLanguage','zh');
  function applyLanguage(){
    const preference=store.get('language','follow');
    window.UII18n?.setLanguage(['zh','en'].includes(preference)?preference:desktopLanguage);
    document.querySelectorAll('[data-language-select]').forEach(node=>{node.value=['zh','en'].includes(preference)?preference:'follow';});
  }
  applyLanguage();
  const wideScreen = matchMedia('(min-width: 768px)');
  const desktopScreen = matchMedia('(min-width: 1200px)');
  const physicalKeyboard = matchMedia('(hover: hover) and (pointer: fine)');
  let sidebarCollapsed = false, composing = false;
  let optionKind = null, mentionPopup = null, filesTimer, filesRequest;
  let voiceSession = null, dragDepth = 0;
  const optionKinds = {model: ['models', '选择模型', 'cpu', 'pill-model'], effort: ['efforts', '思考强度', 'brain', 'pill-effort'], permissionMode: ['perms', '权限模式', 'shield', 'pill-perm']};
  let socket, reconnectTimer, reconnectAttempt = 0, authCheck, socketGeneration = 0;
  let relayCapabilities=[],clientReady=false,desiredV2=false,connectionV2=false,authContext=null,protocolError='';
  let needsResync = false, lastServerPacketAt = 0, wakeInFlight = false, lastWakeAt = 0;
  const operationTypes=new Set(['send','interrupt','permission','new','setopt','session_action','schedule_run']);
  const clientId=(()=>{let id;try{id=sessionStorage.getItem('tt.clientId');}catch{}if(!/^[a-f0-9]{32}$/.test(id||'')){id=Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('');try{sessionStorage.setItem('tt.clientId',id);}catch{}}return id;})();
  let activePermission, toastTimer, renderTimer, followBottom = true, installPrompt;
  const pending = new Map();
  const dirty = new Set();
  const number = n => Number.isFinite(Number(n)) ? Math.max(0, Number(n)) : 0;
  const fmtTokens = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(Math.round(n));
  const fmtDur = ms => { const s = Math.floor(number(ms) / 1000); return s < 60 ? s + tr(' 秒') : Math.floor(s / 60) + tr(' 分 ') + s % 60 + tr(' 秒'); };
  const uid = () => window.crypto?.randomUUID ? window.crypto.randomUUID() : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  const canSend = () => demo || (state.connected && state.online && state.synced&&(!connectionV2||clientReady));
  const connectionHint = () => protocolError || (state.connected && state.online === false ? tr('电脑暂时离线，恢复在线后就能继续。') : tr('正在连接电脑…'));
  const downloadPanel=h('section',{class:'phone-download',hidden:true,'aria-label':()=>(tr("下载文件"))});
  document.body.append(downloadPanel);
  const downloadClient=window.createDownloadClient({
    canUse:()=>!!(canSend()&&clientReady&&connectionV2&&relayCapabilities.includes('binary-download')&&state.capabilities?.binaryDownload===1),
    send:m=>{if(socket?.readyState!==WebSocket.OPEN)return false;try{socket.send(JSON.stringify(m));return true;}catch{return false;}},
    onChange:s=>{
      downloadPanel.hidden=false;downloadPanel.replaceChildren();
      const size=n=>(n/1024/1024).toFixed(1)+' MB';
      const text=s.status==='preparing'?tr('正在准备文件，文件夹需要先打包…'):s.status==='receiving'||s.status==='confirming'?tr("正在下载 {0} / {1}",{0:(size(s.received)),1:(size(s.size))}):s.status==='ready'?tr('下载完成，请选择保存位置或下载方式'):s.status==='saved'?(s.saveMode==='picked'?tr('已保存到你选择的文件夹'):s.saveMode==='downloaded'?tr('已开始浏览器下载'):tr('已交给系统保存')):s.status==='cancelled'?tr('下载已取消'):s.error||tr('下载失败');
      downloadPanel.append(h('p',{text:()=>(s.name||tr("下载文件"))}),h('p',{role:'status',text:()=>messageUI(text)}));
      if(['receiving','confirming'].includes(s.status))downloadPanel.append(h('progress',{max:Math.max(1,s.size),value:s.received,'aria-label':()=>(tr("下载进度"))}));
      if(s.warning)downloadPanel.append(h('p',{role:'alert',text:()=>messageUI(s.warning)}));
      if(s.error&&s.status!=='failed')downloadPanel.append(h('p',{role:'alert',text:()=>messageUI(s.error)}));
      const active=['preparing','receiving','confirming','ready'].includes(s.status);
      const actions=h('div',{class:'phone-download-actions'});
      if(s.status==='ready'){
        const canPick=downloadClient.canPickSave?.();
        if(canPick)actions.append(h('button',{class:'btn primary',text:()=>(tr("另存为（选文件夹）")),onclick:()=>downloadClient.save('picker')}));
        actions.append(h('button',{class:canPick?'btn':'btn primary',text:()=>(tr("直接下载")),onclick:()=>downloadClient.save('download')}));
        actions.append(h('button',{class:'btn',text:()=>(tr("保存到手机")),onclick:()=>downloadClient.save('auto')}));
      }
      actions.append(h('button',{class:'btn',text:()=>(s.status==='ready'?tr("放弃未保存文件"):active?tr("取消"):tr("关闭")),onclick:()=>{downloadClient.cancel();downloadPanel.hidden=true;}}));
      downloadPanel.append(actions);
    }
  });
  function clearDownload(){downloadClient.cancel();downloadPanel.replaceChildren();downloadPanel.hidden=true;}
  const work = window.createWorkspace({$, h, icon: (name, cls) => icon(name, cls), state, request, canSend, toast, demo, store,
    getCwd:()=>state.active?.cwd||state.selectedWorkspace||state.workspace,
    download:(path,cwd)=>downloadClient.start({path,cwd}),
    canBinaryUploads,uploadContext:()=>({...state.operations,authContext}),requestBinary,
    addImages, renderAttachments, renderComposer, autoHeight, positionPopups, markdown, stopVoice, hideMentions, closeOptions,
    cancelRequest: id => { const p = pending.get(id); if (p) clearTimeout(p.timer); pending.delete(id); reliable.cancel(id); }
  });
  function h(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'text') bindUI(el,'textContent',value);
      else if (typeof value === 'function' && ['title','placeholder','aria-label','alt'].includes(key)) bindUI(el,'@'+key,value);
      // html 只接收本地 SVG 或经 DOMPurify 清洗后的 Markdown。
      else if (key === 'html') el.innerHTML = value;
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else el.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child != null && child !== false) {
      if(typeof child==='function'){const value=readUI(child);if(value instanceof Node)el.append(value);else if(value!==null&&value!==false){const node=document.createTextNode('');bindUI(node,'nodeValue',child);el.append(node);}}
      else el.append(child instanceof Node ? child : String(child));
    }
    return el;
  }
  const icon = (name, cls = 'i') => h('span', { class: cls, html: I[name] || I.tool, 'aria-hidden': 'true' });
  const crabIcon = cls => h('span', { html: window.crab(cls), 'aria-hidden': 'true' });
  const mobileTools = window.createMobileTools({$,h,icon,state,store,copyText,toast,renderComposer,autoHeight,stopVoice,
    stopAlerts:()=>stopAlertAudio(),stopFollowing:()=>{followBottom=false;$('#jump-bottom').hidden=false;}});
  const mobileManagement=window.createMobileManagement({$,h,icon,state,request,canSend,toast,demo,createConv,selectConv,openConv,renderSidebar,renderHeader,canMutate:()=>demo||state.operationsReady});
  const canVoice=()=>!demo&&canSend()&&clientReady&&!!authContext&&relayCapabilities.includes('voice-text')&&state.capabilities?.voice===1&&!!state.operations?.agentEpoch;
  const canVoiceAudio=()=>!!(canVoice()&&relayCapabilities.includes('binary-voice')&&state.capabilities?.binaryVoice===1&&typeof CompressionStream==='function'&&typeof DecompressionStream==='function'&&(window.AudioContext||window.webkitAudioContext));
  const canLocalTts=()=>canVoiceAudio()&&state.capabilities?.voiceLocalTts===1;
  const canDesktopTts=()=>canVoiceAudio()&&state.capabilities?.voiceDesktopTts===1;
  let phoneVoice;
  const voiceClient=window.createRemoteVoiceClient({getContext:()=>({agentEpoch:state.operations?.agentEpoch,authContext}),canSend:canVoice,canSendAudio:canVoiceAudio,canLocalTts,canDesktopTts,
    send:packet=>{if(!canVoice()||socket?.readyState!==WebSocket.OPEN)return false;try{socket.send(JSON.stringify(packet));return true;}catch{return false;}},
    sendBinary:(header,payload)=>{if(!canVoiceAudio()||socket?.readyState!==WebSocket.OPEN)return false;try{const frame=window.TTTransport.encodeFrame(header,payload);if(socket.bufferedAmount+frame.byteLength>256*1024)return false;socket.send(frame);return true;}catch{return false;}},
    onState:value=>phoneVoice?.receiveState(value),onDisconnect:reason=>phoneVoice?.disconnected(reason)});
  phoneVoice=window.createPhoneVoicePanel({client:voiceClient,getCwd:()=>state.selectedWorkspace||state.active?.cwd||state.workspace,getTargetKey:()=>state.active?.key||null,canUse:canVoice,canActions:()=>state.capabilities?.phoneActions===1,canOnline:canVoiceAudio,canLocalTts,canDesktopTts,store,
    renderQuota:(root,key)=>{const id=providerForModel(key);if(!id){root.replaceChildren();return;}refreshProviderQuota(id);renderProviderQuota(root,id);},
    isMuted:()=>mobileTools.muted,setMuted:value=>mobileTools.setMuted(value),stopOtherAudio:()=>{stopVoice();stopAlertAudio();},
    onJump:jumpToVoiceConversation});
  $('#phone-voice-chat').addEventListener('click',()=>{closeMobileDrawer();phoneVoice.open().catch(()=>toast(()=>(tr("语音面板暂时无法打开"))));});
  function insertMention(token) {
    if (!token) return;
    const input = $('#message');
    const c = state.active;
    const cur = input.value;
    const prefix = cur && !/\s$/.test(cur) ? ' ' : '';
    const ins = prefix + '@' + token + ' ';
    const at = input.selectionStart ?? cur.length;
    input.value = cur.slice(0, at) + ins + cur.slice(input.selectionEnd ?? at);
    if (c) c.draft = input.value;
    autoHeight();
    renderComposer();
    input.focus({ preventScroll: true });
    const pos = at + ins.length;
    input.setSelectionRange(pos, pos);
  }
  const desktopPanels = window.createDesktopPanels?.({
    $, h, icon, I, state, request, canSend, toast, applyTheme, applyLanguage,
    openSchedules: () => mobileManagement.openSchedules(),
    insertMention, selectConv, openConv,
    logout: () => $('#logout')?.click(),
    mobileTools, demo, store,
  });
  const groupChat = window.createRemoteGroupChat({
    request, toast, tr, renderMarkdown: safeMarkdown, closeDrawer: () => {
      closeMobileDrawer();
      if (!$('#preview-panel').hidden) work.closePanel();
    },
    downloadPanel, download:(path,cwd)=>downloadClient.start({path,cwd}),
    getConnection:()=>socketGeneration, groupDictate,
    enhanced:()=>state.capabilities.groupWork === 1,
    deskEnabled:()=>state.capabilities.groupDesk === 1,
    uploadOptions: {
      canSend:canBinaryUploads, context:()=>({...state.operations,authContext}),
      request,requestBinary,cancelRequest: id => {
        const entry = pending.get(id);
        if (entry) clearTimeout(entry.timer);
        pending.delete(id);
      }
    },
    supported: () => !demo && canSend() && connectionV2 && clientReady && !!authContext && relayCapabilities.includes('stable-source') && state.capabilities.groupChat === 1,
    getWorkspace: () => state.selectedWorkspace || state.active?.cwd || state.workspace,
  });
  const reliable=window.createReliableOperations({uuid:uid,getContext:()=>({...state.operations,authContext}),canTransmit:()=>state.operationsReady&&canSend()&&socket?.readyState===WebSocket.OPEN,
    transmit:packet=>socket.send(JSON.stringify(packet)),onProgress:(id,message)=>{for(const c of state.convs.values())for(const u of c.users)if(u.uuid===id&&!u.confirmed){u.status=message;paintDelivery(u);}const c=state.active;if(c&&!c.key)for(const u of c.users)if(u.uuid===id&&!u.confirmed){u.status=message;paintDelivery(u);}}});
  function canBinaryUploads(){return !!(canSend()&&clientReady&&authContext&&relayCapabilities.includes('binary-upload')&&state.capabilities?.uploads===2&&state.capabilities?.binaryUpload===1&&state.operations?.agentEpoch);}
  function updateProtocolReady(){
    state.operationsReady=!!(canSend()&&clientReady&&authContext&&relayCapabilities.includes('stable-source')&&state.capabilities?.operations===2&&state.operations?.agentEpoch&&state.operations?.opWindow);
    reliable.changed();if(canBinaryUploads())work.reconnected?.();
    voiceClient.changed();phoneVoice.refreshConnection();$('#phone-voice-chat').hidden=!canVoice();
  }
  function maybeSwitchProtocol(){
    if(demo||!state.synced||!socket)return;
    const supported=relayCapabilities.includes('stable-source')&&relayCapabilities.includes('binary-upload')&&state.capabilities?.operations===2&&state.capabilities?.uploads===2&&state.capabilities?.binaryUpload===1&&state.operations?.agentEpoch&&state.operations?.opWindow;
    if(!connectionV2&&supported){if(pending.size||reliable.hasPending())return;desiredV2=true;}
    else if(connectionV2&&!supported){desiredV2=false;reliable.reset(tr('电脑能力已变化，操作结果未确认，请先核对'));}
    else return;
    socketGeneration++;socket.close();socket=null;state.connected=false;state.online=false;state.synced=false;state.operationsReady=false;clientReady=false;relayCapabilities=[];
    failPending(tr('正在更新连接，未确认的操作请先核对'));connect();
  }
  function toast(message) {
    const el = $('#toast');
    if (!el) return;
    bindUI(el, 'textContent', () => messageUI(message));
    el.hidden = false;
    try { el.showPopover?.(); } catch {}
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      try { el.hidePopover?.(); } catch {}
      el.hidden = true;
    }, 4200);
  }
  // 复制：HTTPS 下用剪贴板接口，http 访问时退回到传统做法
  async function copyText(text, msg = tr('已复制')) {
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else {
        const ta = h('textarea', {style: 'position:fixed;top:-1000px;opacity:0', readonly: true}); ta.value = text;
        document.body.append(ta); ta.select(); ta.setSelectionRange(0, text.length);
        const ok = document.execCommand('copy'); ta.remove();
        if (!ok) throw new Error('copy');
      }
      toast(msg);
    } catch { toast(()=>(tr("复制失败，请长按文字手动复制"))); }
  }
  // 用户交互后启用本地提示音。主动开启语音播报时优先使用所选声音。
  let audioCtx = null;
  const alertSources = new Set();
  function stopAlertAudio() {
    for(const source of alertSources){try{source.stop();source.disconnect();}catch{}}
    alertSources.clear();try{navigator.vibrate?.(0);}catch{}
  }
  function trackAlert(source) { alertSources.add(source);source.onended=()=>alertSources.delete(source);return source; }
  function unlockAudio() {
    if(mobileTools.muted)return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch {}
  }
  function notifyDone(failed, chimeOnly) {
    if(mobileTools.muted)return;
    const announced=!chimeOnly&&phoneVoice.announce?.(failed?tr('任务出了问题，请查看。'):tr('任务完成了。'));
    try { navigator.vibrate?.(failed ? [80, 60, 80] : [60, 40, 120]); } catch {}
    if(announced||phoneVoice.audioActive())return;
    if (!audioCtx || audioCtx.state !== 'running') return;
    const now = audioCtx.currentTime;
    (failed ? [523.25, 392] : [659.25, 987.77]).forEach((freq, i) => {
      const osc = trackAlert(audioCtx.createOscillator()), gain = audioCtx.createGain(), t = now + i * 0.14;
      osc.type = 'sine'; osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t); gain.gain.exponentialRampToValueAtTime(0.18, t + 0.02); gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
      osc.connect(gain).connect(audioCtx.destination); osc.start(t); osc.stop(t + 0.5);
    });
  }
  // 工具输出里的网址变成可点的链接（新标签页打开）。localhost 是电脑上的地址，手机上打不开，所以不变成链接。
  const URL_RE = /\bhttps?:\/\/[^\s"'<>`]+/g;
  function linkPre(text, cls = 'tool-pre') {
    const pre = h('pre', {class: cls});
    let last = 0;
    String(text).replace(URL_RE, (m, at) => {
      const url = m.replace(/[.,;:!?。，；：！？)\]}）】」]+$/, '');
      if (/^https?:\/\/(localhost|127\.|0\.0\.0\.0)/i.test(url)) return m;
      pre.append(String(text).slice(last, at), h('a', {class: 'pre-link', href: url, target: '_blank', rel: 'noopener noreferrer', text: ()=>(url)}));
      last = at + url.length;
      return m;
    });
    pre.append(String(text).slice(last));
    return pre;
  }
  // 工具卡片每一段的标题，右边带一键复制（复制这一段的内容）
  function toolLabel(label, text) {
    return h('div', {class: 'tool-label'}, h('span', {text: ()=>tr(label)}),
      h('button', {type: 'button', class: 'tool-copy', 'aria-label': ()=>(tr("复制") + label), title: ()=>(tr("复制")), html: I.copy, onclick: e => { e.stopPropagation(); copyText(text, tr('已复制') + label); }}));
  }
  function applyTheme(mode) {
    if (!['auto', 'light', 'dark'].includes(mode)) mode = 'auto';
    store.set('theme', mode);
    document.documentElement.dataset.theme = mode;
    const dark = mode === 'dark' || (mode === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    $('meta[name="theme-color"]').content = dark ? '#1f1f1d' : '#ffffff';
    document.querySelectorAll('.theme-seg button, .desk-theme-switch button').forEach(el => {
      el.classList.toggle('on', el.dataset.theme === mode);
      el.setAttribute('aria-pressed', String(el.dataset.theme === mode));
    });
    $('[data-theme-cycle]').innerHTML = I[dark ? 'moon' : 'sun'];
    bindUI($('[data-theme-cycle]'),"@aria-label",()=>(tr("外观：") + ({auto: tr("跟随系统"), light: tr("浅色"), dark: tr("深色")})[mode] + tr("，点击切换")));
  }
  function viewport() {
    const v = window.visualViewport;
    if (v && v.scale !== 1) return; // 保留系统缩放及辅助功能行为。
    // 从主屏幕打开或从后台切回时，iOS 偶尔会报一个偏小的可见高度（比如还算着已经收起的键盘），
    // 页面就只显示一半。只有输入框获得焦点时才可能有键盘；没有焦点时一律按整屏高度排版。
    const typing = !!document.activeElement?.matches?.('input:not([type=checkbox]):not([type=radio]):not([type=button]), textarea, [contenteditable="true"]');
    const height = v && typing ? v.height : Math.max(innerHeight, v ? v.height : 0);
    document.documentElement.style.setProperty('--viewport-height', height + 'px');
    document.documentElement.style.setProperty('--viewport-top', (v && typing ? v.offsetTop : 0) + 'px');
    document.body.classList.toggle('keyboard-open', !!v && typing && innerHeight - v.height > 120);
    autoHeight();
    positionPopups();
    scrollBottom();
  }
  function autoHeight() {
    const el = $('#message');
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 160, (window.visualViewport?.height || innerHeight) * .25) + 'px';
  }
  function scrollBottom(force = false) {
    if (!force && !followBottom) return;
    requestAnimationFrame(() => { const el = $('#chat-scroll'); el.scrollTop = el.scrollHeight; });
    if (force) { followBottom = true; $('#jump-bottom').hidden = true; }
  }
  function safeMarkdown(el, text) {
    // 禁止模型注入样式、表单和远程图片，避免影响界面或产生额外联网。
    el.innerHTML = DOMPurify.sanitize(marked.parse(String(text || ''), { breaks: true, gfm: true, async: false }), {
      USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'img', 'video', 'audio'],
      FORBID_ATTR: ['style', 'id', 'name'], ALLOW_DATA_ATTR: false,
      ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|file):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i
    });
    el.querySelectorAll('a').forEach(a => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
  }
  function markdown(el, text) {
    safeMarkdown(el,text);
    work.enhance(el);
    mobileTools.enhanceMarkdown(el,text);
  }
  function scheduleBlock(block) {
    dirty.add(block);
    if (renderTimer) return;
    renderTimer = setTimeout(() => {
      renderTimer = null;
      for (const b of dirty) paintBlock(b);
      dirty.clear();
      scrollBottom();
    }, 40);
  }
  function paintBlock(b) {
    if (b.type === 'text') markdown(b.el, b.text);
    if (b.type === 'thinking') b.body.textContent = b.text;
  }
  function createConv(meta = {}) {
    return Object.assign({ key: null, sessionId: null, title: '新对话', cwd: '', running: false, model: '', modelRef: null, phase: '', phaseLogo: '', startedAt: 0, outTokens: 0, cost: 0,
      thread: h('div'), messages: new Map(), tools: new Map(), results: new Map(), streams: new Map(), users: [], perms: new Map(), permIds: new Set(), queue: [], loading: false, loaded: false, draft: '', attachments: [], files: [], todos: [], turn: null, imageJobs: 0, ai: null, unread: false, sendPending: false, stopPending: false, finished: 0 }, meta);
  }
  function bindConv(c, key) {
    if (!key || c.key === key) return;
    if(state.active===c)phoneVoice?.targetChanged();
    const other = state.convs.get(key);
    if (other && other !== c) {
      for (const prop of ['title', 'cwd', 'sessionId', 'composer', 'model', 'modelRef', 'running', 'phase', 'phaseLogo', 'startedAt', 'outTokens', 'cost', 'context', 'contextWindow']) if (other[prop]) c[prop] = other[prop];
      for (const [id, perm] of other.perms) c.perms.set(id, perm);
      c.permIds = other.permIds;
      c.finished = Math.max(c.finished, other.finished);
      // 新对话广播可能比 ack 更早到达，合并临时对象里已经收到的回复。
      for (const u of other.users) {
        const own = c.users.find(v => (u.uuid && v.uuid === u.uuid) || (v.optimistic && !v.confirmed && (sameUserText(u, v.text) || sameUserText(v, u.text))));
        if (own) { own.uuid = u.uuid; own.confirmed = true; own.status = ''; paintDelivery(own); u.el.remove(); }
        else c.users.push(u);
      }
      for (const key of ['messages', 'tools', 'results', 'streams']) for (const [id, value] of other[key]) c[key].set(id, value);
      for (const card of other.tools.values()) card.c = c;
      if (other.thread.childNodes.length) { c.thread.append(...other.thread.childNodes); c.ai = other.ai; c.turn = other.turn || c.turn; }
      if (other.todos.length) c.todos = other.todos;
      c.queue.push(...other.queue);
    }
    if (c.key) state.convs.delete(c.key);
    c.key = key;
    state.convs.set(key, c);
    if (state.active === c) rememberConv(c);
  }
  function rememberConv(c) {
    if (demo) return;
    store.set('active', c.key || '');
    store.set('activeSession', c.sessionId || '');
  }
  function ensureConv(key, sessionId, cwd) {
    const matching=c=>c?.sessionId===sessionId&&(!cwd||c.cwd===cwd)
      && (!c.key || c.key===key || !state.liveKeys.has(c.key));
    const existing = sessionId && (matching(state.active) ? state.active : [...state.convs.values()].find(matching));
    if (existing) bindConv(existing, key);
    if (!state.convs.has(key)) state.convs.set(key, createConv({key}));
    return state.convs.get(key);
  }
  function ensureAI(c, parent) {
    if (parent) return parent.children;
    if (!c.ai) {
      const name = h('div', {class: 'ai-name'}, crabIcon(c.running ? 'working' : ''), ()=>(tr("小螃蟹")), h('span', {class: 'model', text: ()=>(c.model || 'Claude')}));
      c.ai = h('div', {class: 'blocks'});
      const section=h('section', {class: 'msg-ai'}, name, c.ai);c.thread.append(section);mobileTools.enhanceReply(section);
      c.turn ||= c.ai;
    }
    return c.ai;
  }
  function greeting() {
    const hr = new Date().getHours();
    if (hr < 5) return tr('夜深了，一起把它搞定？');
    if (hr < 11) return tr('早上好，今天要做点什么？');
    if (hr < 14) return tr('中午好，有什么要我帮忙的？');
    if (hr < 18) return tr('下午好，今天要做点什么？');
    return tr('晚上好，有什么要我帮忙的？');
  }
  function emptyState() {
    const cards = [
      ['map', '梳理这个项目', '解释代码结构、关键模块和它们之间的关系', '请梳理一下这个项目：解释整体代码结构、关键模块以及它们之间的关系。'],
      ['bug', '找出并修复 bug', '运行测试，定位失败原因并修好它', '请运行项目的测试，找出失败的用例，定位原因并修复。'],
      ['flask', '补充测试', '为核心逻辑编写单元测试并运行', '请为这个项目的核心逻辑补充单元测试，并运行确认通过。'],
      ['gitPr', '审查最近的改动', '检查 git diff，指出问题和可改进之处', '请审查最近的代码改动（git diff），指出潜在的问题和可以改进的地方。'],
    ];
    const cwd = state.active?.cwd || state.selectedWorkspace || state.workspace || '';
    const sub = cwd ? h('div', {class: 'empty-sub'}, icon('folder'), h('span', {text: () => cwd})) : h('p', {text: () => tr('你来想，小螃蟹来忙。')});
    return h('section', {class: 'empty'}, crabIcon('hello'), h('h1', {text: () => (wideScreen.matches ? greeting() : tr('想做点什么？'))}), sub,
      h('div', {class: 'suggestions'}, ...cards.map(([i, title, desc, prompt]) => h('button', {class: 'suggestion', onclick: () => { $('#message').value = prompt; state.active.draft = prompt; renderComposer(); autoHeight(); $('#message').focus(); }}, icon(i), h('div', {}, h('b', {text: () => tr(title)}), h('span', {text: () => tr(desc)}))))));
  }
  function renderThread() {
    const c = state.active;
    const root = $('#thread');
    if (!c) { root.replaceChildren(h('div', {class: 'history-loading', role: 'status'}, h('span', {class: 'spinner'}), connectionHint())); return; }
    if (c.thread.parentNode !== root) root.replaceChildren(c.thread);
    root.querySelectorAll(':scope > .history-loading, :scope > .notice, :scope > .empty').forEach(el => el.remove());
    const awaitingHistory = !c.loaded && !!(c.key || c.sessionId);
    root.setAttribute('aria-busy', String(c.loading || (awaitingHistory && !c.loadError)));
    if (c.loading || (awaitingHistory && !c.loadError)) root.prepend(h('div', {class: 'history-loading', role: 'status'}, h('span', {class: 'spinner'}), ()=>(canSend() ? tr("正在同步对话…") : connectionHint())));
    if (c.loadError) root.prepend(h('button', {class: 'notice', text: ()=>(tr("同步未完成，轻点重试")), onclick: () => openConv(c)}));
    if (!c.thread.childNodes.length && !c.loading && !c.loadError && !awaitingHistory) root.append(emptyState());
  }
  let selectionRevision = 0;
  function selectConv(c,{preserveVoice=false}={}) {
    if (c !== state.active) selectionRevision++;
    if(!preserveVoice&&state.active&&state.active!==c)phoneVoice?.targetChanged();
    stopVoice(); closeOptions(); hideMentions();
    if (state.active) state.active.draft = $('#message').value;
    else c.draft = $('#message').value;
    state.active = c;
    mobileManagement.selected(c);
    work.selected();
    c.unread = false;
    $('#message').value = c.draft;
    renderAttachments();
    closeMobileDrawer();
    rememberConv(c);
    if (!c.loaded && !c.loadError) openConv(c);
    followBottom = true;
    renderThread(); renderHeader(); renderSidebar(); renderComposer(); renderPermissions(false); autoHeight(); scrollBottom(true);
    refreshProviderQuota();
  }
  function jumpToVoiceConversation(value){const c=ensureConv(value.convKey);c.cwd=value.cwd;if(value.fromNewVoice!==true||!c.title)c.title=value.title;selectConv(c,{preserveVoice:value.fromNewVoice===true});openConv(c);closeMobileDrawer();}
  function sameUserText(u, text) {
    const clean = String(text || '').replace(/(?:\n\n)?附件：\n(?:- [^\n]+(?:\n|$))+/g, '').replace(/(?:\n\n)?（以上图片的本地路径：[^）]+）/g, '');
    return u.text === text || u.text === clean || (!u.text && (u.images?.length || u.files?.length) && text === [...(u.images || []), ...(u.files || [])].map(a => '[' + a.name + ']').join(' '));
  }
  function userMessage(c, text, uuid, optimistic = false, images = [], files = []) {
    images = validImages(images); files = work.normalizeFiles(files);
    if (!text && !images.length && !files.length) return;
    let existing = uuid && c.users.find(u => u.uuid === uuid);
    if (!existing && !optimistic) existing = c.users.find(u => u.optimistic && !u.confirmed && sameUserText(u, text));
    if (existing) {
      if (uuid) existing.uuid = uuid;
      existing.confirmed = true; existing.status = '';
      if (!existing.images.length && images.length) { existing.images = images; paintUser(existing); }
      paintDelivery(existing);
      return existing;
    }
    work.finishTurn(c); c.ai = null;
    const el = h('div', {class: 'msg-user'});
    const u = {text, images, files, cwd: c.cwd || state.workspace, uuid, el, optimistic, confirmed: !optimistic, status: optimistic ? tr('发送中…') : ''};
    c.users.push(u); c.thread.append(el); paintUser(u); paintDelivery(u);
    return u;
  }
  function paintDelivery(u) {
    $('.delivery', u.el)?.remove();
    if (!u.status) return;
    const el = h('div', {class: 'delivery' + (u.uncertain ? ' error' : ''), text: ()=>(u.status)});
    if (u.uncertain) el.append(h('button', {text: ()=>(tr("恢复到输入框")), onclick: () => {
      $('#message').value = ($('#message').value ? $('#message').value + '\n' : '') + u.text;
      const c = state.active;
      c.draft = $('#message').value;
      const existing = [...c.attachments];
      for (const img of u.images) {
        const index = existing.findIndex(a => a.data === img.data);
        if (index >= 0) existing.splice(index, 1);
        else if (c.attachments.length + c.imageJobs < 6) c.attachments.push({...img, id: uid()});
      }
      work.restoreFiles(c, u.files);
      renderAttachments(); autoHeight(); renderComposer(); toast(()=>(tr("草稿已恢复，请先核对消息是否已送达")));
    }}));
    u.el.append(el);
  }
  function renderNetguard(snap = state.netguard) {
    const el = $('#netguard-badge');
    if (!el) return;
    if (!snap) {
      el.hidden = true;
      el.className = 'netguard-badge';
      el.textContent = '';
      el.title = '';
      return;
    }
    el.hidden = false;
    const curModel = activeOptions()?.current?.model || '';
    const onOfficial = !curModel.startsWith('ext:');
    const safeTag = onOfficial && state.officialSafeMode ? ' · 安全' : '';
    if (snap.status === 'OPEN') {
      const place = [snap.loc, snap.colo].filter(Boolean).join('/');
      if (!snap.exitIp) {
        el.className = 'netguard-badge closed';
        el.textContent = el.title = tr('出口地址未确认');
        return;
      }
      el.className = 'netguard-badge ok';
      el.textContent = snap.exitIp + (snap.colo ? ' · ' + snap.colo : '') + safeTag;
      const lat = snap.latencyMs != null ? ' · ' + snap.latencyMs + ' ms' : '';
      el.title = tr('出口地址') + ' · ' + snap.exitIp + (place ? ' (' + place + ')' : '') + lat + safeTag;
    } else {
      el.className = 'netguard-badge closed';
      el.textContent = snap.status === 'STALE' ? tr('护栏超时') : tr('护栏已熔断');
      el.title = `护栏 ${snap.status}${snap.reason ? ' · ' + snap.reason : ''}${snap.ts ? ' · ' + snap.ts : ''}`;
    }
  }
  function renderHeader() {
    groupChat.updateAvailability();
    const c = state.active;
    const label = demo ? tr('电脑在线 · 本地演示') : canSend() ? tr('电脑在线') : connectionHint();
    $('#connection').className = canSend() ? 'online' : state.connected && state.online === false ? 'offline' : '';
    bindUI($('#connection span'),'textContent',()=>messageUI(label));
    renderNetguard();
    bindUI($('#chat-title'),"textContent",()=>(c?.title || (state.synced ? tr("新对话") : tr("正在连接电脑…"))));
    if (wideScreen.matches) {
      const subParts = [];
      const cwdText = c?.cwd || state.selectedWorkspace || state.workspace;
      if (cwdText) subParts.push(cwdText);
      if (c?.model) subParts.push(c.model);
      $('#chat-model').textContent = subParts.join(' · ');
    } else {
      $('#chat-model').textContent = c?.model || '';
    }
    const banner = $('#connection-banner');
    banner.hidden = canSend();
    bindUI(banner,'textContent',connectionHint);
    $('#new-chat').disabled = $('#new-chat-top').disabled = !canSend();
    const deskNew = $('#desk-new-chat');
    if (deskNew) deskNew.disabled = !canSend();
    const badge = $('#desk-collab-badge');
    if (badge) {
      const n = Number(state.collabCount) || 0;
      badge.hidden = !state.synced && !demo;
      bindUI(badge, 'textContent', () => n > 0 ? tr('{0} 个助手', { 0: n }) : tr('未配置'));
    }
    const dotCls = 'work-dot ' + (state.workDot || 'gray');
    const workDot = $('#desk-work-dot');
    if (workDot) workDot.className = dotCls;
    const moreDot = $('#desk-more-dot');
    if (moreDot) moreDot.className = dotCls;
    const cwdFoot = $('#desk-cwd-foot');
    if (cwdFoot) {
      const cwdText = c?.cwd || state.selectedWorkspace || state.workspace || '';
      cwdFoot.textContent = cwdText ? '📁 ' + cwdText : '';
    }
    const cliVer = $('#desk-cli-ver');
    if (cliVer) cliVer.textContent = state.cliVersion ? 'CLI ' + state.cliVersion : '';
    const vSub = $('#desk-voice-sub');
    if (vSub) bindUI(vSub, 'textContent', () => canVoice() ? tr('点击开启实时语音对话') : canSend() ? tr('可使用输入框语音') : tr('连接电脑后可用'));
    const allWsBtn = $('#all-workspaces-toggle');
    if (allWsBtn) {
      const on = mobileManagement.getAllWorkspaces?.() || false;
      allWsBtn.setAttribute('aria-checked', String(on));
      allWsBtn.classList.toggle('on', on);
    }
  }
  function activityAge(item, field) {
    return Math.max(0, Math.floor((Number(item[field]) || 0) + Math.max(0, Date.now() - (item.activityReceivedAt ?? Date.now())) / 1000));
  }
  function activityReceivedAt(item, packet) {
    // 电脑和手机可能不同时钟：只用电脑的两个时间相减，再从本地接收时刻计时。
    return Date.now() - (Number.isFinite(packet.updatedAt) && Number.isFinite(item.activitySampleAt) ? Math.max(0, packet.updatedAt - item.activitySampleAt) : 0);
  }
  function updateComposerActivity() {
    const c = state.active, hint = $('#composer-hint');
    if (!hint) return;
    const pendingFile = c?.files.some(a => a.status !== 'done');
    bindUI(hint,"textContent",()=>(!canSend() || !c ? connectionHint() : c.stopPending ? tr("正在中断…") : c.sendPending ? tr("正在送达电脑…") : c.loading ? tr("正在同步历史…") : c.loadError ? tr("历史同步未完成，请重试") : c?.running ? (physicalKeyboard.matches ? tr("小螃蟹忙着呢 · 可以继续发消息 · Esc 中断") : tr("小螃蟹忙着呢 · 可以继续发消息，清空输入框可中断")) : demo ? tr("本地演示 · 不会连接电脑") : physicalKeyboard.matches ? tr("Enter 发送 · Shift+Enter 换行") : tr("换行后也能接着写，点按钮发送")));
    // 15.3/15.5：主对话静默时长与派活动静也显示在手机上（数据由电脑推送，不含正文）。
    const extras = [];
    if (c?.running && typeof c.lastMessageAgoSec === 'number') {
      const age = activityAge(c, 'lastMessageAgoSec');
      extras.push(age < 5 ? tr('刚收到消息') : tr("最近收到消息 {0} 秒前",{0:(age)}));
      if (age >= (state.stuckAfterSec || 180)) extras.push(tr('可能卡住了'));
    }
    for (const j of (state.agentJobs || []).slice(0, 2)) {
      const age = activityAge(j, 'lastAgoSec');
      extras.push(tr("{0}：{1} · 最近动静 {2} 秒前{3}",{0:(j.name),1:(tr(j.interrupted ? '已中断' : j.running ? (age >= (state.stuckAfterSec || 180) ? '可能卡住' : '正在干活') : (j.exitCode === 0 ? '完成' : '出错'))),2:(age),3:(j.lazy?.length ? ' · ⚠ ' + j.lazy[0] : '')}));
    }
    if (extras.length && canSend()) bindUI(hint,'textContent',()=>extras.map(value=>messageUI(value)).join(' · '));
    if (state.active?.optionPending) bindUI(hint,"textContent",()=>(tr("正在确认输入设置…")));
    if (c?.imageJobs) bindUI(hint,"textContent",()=>(tr("正在处理图片…")));
    if (pendingFile) bindUI(hint,"textContent",()=>(c.files.some(a => a.status === 'failed') ? tr("有文件上传失败，请重试或移除后发送") : tr("还在上传，完成后就可以发送")));
    hint.classList.toggle('composer-hint-idle', !!(canSend() && c && !c.stopPending && !c.sendPending && !c.loading && !c.loadError && !state.active?.optionPending && !c.imageJobs && !pendingFile && !c.running && !extras.length));
  }
  function renderComposer() {
    mobileTools.refresh();
    const c = state.active;
    // 运行中：输入框有内容时按钮是「发送」（插进当前任务），空的时候是「中断」
    const stopping = !!c?.running && !$('#message').value.trim() && !c.attachments.length && !c.files.length;
    const send = $('#send');
    send.innerHTML = I[stopping ? 'stop' : 'send'];
    send.classList.toggle('stop', stopping);
    bindUI(send,"@aria-label",()=>(stopping ? tr("中断当前任务") : tr("发送消息")));
    send.disabled = !canSend() || !c || c.sendPending || c.stopPending || (!stopping && (c.loading || c.loadError || (!c.loaded && (c.key || c.sessionId)) || c.imageJobs || c.files.some(a => a.status !== 'done') || state.active?.optionPending || (!$('#message').value.trim() && !c.attachments.length && !c.files.length)));
    bindUI($('#message'),"placeholder",()=>(c?.running ? tr("补充说明会直接插进当前任务…") : physicalKeyboard.matches ? tr("让 Claude 帮你做点什么… 输入 / 查看命令，@ 引用文件") : tr("今天想做点什么？")));
    updateComposerActivity();
    work.renderTodo();
    renderOptionPills();
    const meter = $('#ctx-meter'), used = number(c?.context), total = number(c?.contextWindow);
    meter.hidden = !used || !total;
    let highCtx = false;
    if (!meter.hidden) {
      const ratio = used / total;
      highCtx = ratio >= 0.5 || used >= 200000;
      meter.classList.toggle('warn', highCtx);
      const label = tr("上下文已用 {0} / {1}",{0:(used.toLocaleString()),1:(total.toLocaleString())}) + (highCtx ? tr("（上下文偏高，点击右侧「压缩」可省额度）") : '');
      meter.title = label; meter.setAttribute('aria-label', label);
      const fill = h('i'); fill.style.width = Math.min(100, ratio * 100) + '%';
      meter.replaceChildren(h('span', {text: ()=>(fmtTokens(used))}), h('span', {class: 'context-bar', 'aria-hidden': 'true'}, fill));
    } else {
      meter.classList.remove('warn');
    }
    const compactBtn = $('#btn-compact');
    if (compactBtn) {
      const showCompact = !!(c && (c.sessionId || c.thread?.childNodes?.length || used > 0));
      const compacting = !!(c && c.running && c.phase === tr('压缩上下文中'));
      compactBtn.hidden = !showCompact;
      compactBtn.classList.toggle('warn', !!(showCompact && highCtx));
      compactBtn.classList.toggle('busy', !!c?.running);
      compactBtn.disabled = !canSend() || !c || c.sendPending || c.stopPending || c.loading || c.loadError || state.active?.optionPending || compacting || (!c.loaded && (c.key || c.sessionId));
      compactBtn.replaceChildren(icon('zap'), h('span', {class: 'compact-label', text: () => (compacting ? tr('压缩上下文中') : tr('压缩'))}));
      bindUI(compactBtn, 'title', () => (c?.running ? tr('任务进行中，等这一轮完成后再压缩') : tr('压缩上下文（/compact），保留主任务与关键信息')));
      bindUI(compactBtn, '@aria-label', () => tr('压缩上下文'));
    }
    updateStatus();
    requestAnimationFrame(positionPopups);
  }
  function renderOptionPills() {
    const current = activeOptions()?.current || {};
    for (const [kind, [, title, glyph, id]] of Object.entries(optionKinds)) {
      const button = $('#' + id);
      const items = optionItems(kind), selected = items.find(x => x.id === current[kind]);
      const label = selected?.name || current[kind] || (kind === 'model' ? tr('模型') : kind === 'effort' ? '默认' : tr('权限'));
      button.replaceChildren(icon(selected?.icon || glyph), h('span', {class: 'pill-label', text: ()=>(kind === 'effort' ? tr("思考 · ") + tr(label) : tr(label))}), icon('chevronDown', 'pill-chevron'));
      button.hidden = false;
      button.disabled = !canSend() || state.active?.optionPending || !items.length;
      button.classList.toggle('warn', kind === 'permissionMode' && current.permissionMode === 'bypassPermissions');
      const accessibleLabel=()=>tr('{0}：{1}',{0:tr(title),1:tr(label)})+(state.active?.optionPending?tr('，正在确认'):'');
      bindUI(button,'@aria-label',accessibleLabel);
      bindUI(button,'title',accessibleLabel);
      button.setAttribute('aria-expanded', String(kind === optionKind));
      button.setAttribute('aria-busy', String(state.active?.optionPending));
    }
  }
  function activeOptions(c=state.active) {
    const options=state.options;
    if (!options) return null;
    return {...options,...(c?.composer || options.defaults)};
  }
  function optionItems(kind) {
    const items = activeOptions()?.[optionKinds[kind][0]];
    return (Array.isArray(items) ? items : []).filter(x => x && typeof x.id === 'string' && typeof x.name === 'string');
  }
  function closeOptions() {
    optionKind = null;
    $('#option-menu').close();
    renderOptionPills();
  }
  function openOptions(kind) {
    if (optionKind === kind) return closeOptions();
    hideMentions(); stopVoice();
    optionKind = kind;
    drawOptions();
    const menu = $('#option-menu');
    if (!menu.open) menu.showModal();
    positionPopups(); renderOptionPills();
    ($('#option-items [aria-checked="true"]') || $('#option-items button'))?.focus({preventScroll: true});
  }
  function drawOptions() {
    if (!optionKind) return;
    const kind = optionKind, [, title, glyph] = optionKinds[kind];
    bindUI($('#option-title'),'textContent',()=>tr(title));
    const root = $('#option-items'); root.replaceChildren();
    if(kind==='effort' && window.CrabWorkbench && optionItems(kind).some(item=>item.id)){
      const target=state.active,current=activeOptions()?.current;
      const label=optionItems('model').find(m=>m.id===current?.model)?.name || current?.model || tr('默认模型');
      root.append(window.CrabWorkbench.slider({label,choices:optionItems(kind),value:current?.effort||'',tr,
        apply:id=>{
          if(target!==state.active || activeOptions()?.current?.model!==current?.model)throw Error(tr('对话已切换，请重新选择'));
          chooseOption(kind,id);
        }}));
      positionPopups();return;
    }
    const groups = new Map();
    for (const item of optionItems(kind)) {
      const group = item.group || title;
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(item);
    }
    for (const [group, items] of groups) {
      root.append(h('div', {class: 'menu-group', text: ()=>tr(group), role: 'presentation'}));
      for (const item of items) {
        const checked = item.id === activeOptions()?.current?.[kind];
        root.append(h('button', {type: 'button', class: 'menu-item' + (checked ? ' selected' : ''), role: 'menuitemradio', 'aria-checked': String(checked), onclick: () => chooseOption(kind, item.id)},
          icon(item.icon || glyph), h('span', {class: 'menu-copy'}, h('b', {text: ()=>tr(item.name)}), item.desc ? h('span', {text: ()=>item.providerName&&item.protocolLabel?item.providerName+' · '+tr(item.protocolLabel):messageUI(item.desc)}) : null), checked ? icon('check', 'menu-check') : null));
      }
    }
    if (!groups.size) root.append(h('p', {class: 'menu-empty', text: ()=>(tr("电脑还没有发来这些选项"))}));
    positionPopups();
  }
  function chooseOption(kind, id) {
    if (!canSend() || state.active?.optionPending || !optionItems(kind).some(x => x.id === id)) return;
    closeOptions();
    if (activeOptions()?.current?.[kind] === id) return;
    const target = state.active;
    if (!target || (!demo && !target.key && !target.sessionId)) return toast(tr('请先打开目标对话，再修改设置'));
    target.optionPending = true; renderComposer();
    if (kind === 'model' && target && !target.running) target.quotaSelection = id;
    const done = error => {
      target.optionPending = false;
      if (error) {
        if (kind === 'model' && target?.quotaSelection === id) delete target.quotaSelection;
        if (state.active===target) toast(()=>(tr("没切换成功：") + error));
      }
      else if (kind === 'model') {
        if (target && !target.running && target.quotaSelection === id) target.modelRef = id;
        refreshProviderQuota();
      }
      renderComposer();
    };
    if (demo) {
      setTimeout(() => {
        const o=activeOptions(target);
        target.composer={efforts:o.efforts,current:{...o.current,[kind]:id}};
        done(null);
      }, 180);
    } else request('setopt', {
      ...(target.key ? {convKey:target.key} : {}), ...(target.sessionId ? {sessionId:target.sessionId} : {}),
      ...(target.cwd ? {cwd:target.cwd} : {}), [kind]:id,
      ...(kind==='effort' ? {expectedModel:activeOptions(target).current.model} : {})
    }, done);
  }
  function positionPopups() {
    work.positionAttach();
    const v = window.visualViewport, top = v?.offsetTop || 0, left = v?.offsetLeft || 0;
    const width = v?.width || innerWidth, height = v?.height || innerHeight;
    const menu = $('#option-menu');
    if (optionKind) {
      const anchor = $('#' + optionKinds[optionKind][3]).getBoundingClientRect();
      const w = wideScreen.matches ? Math.min(340, width - 16) : width;
      menu.style.width = w + 'px';
      menu.style.left = (wideScreen.matches ? Math.max(left + 8, Math.min(anchor.left, left + width - w - 8)) : left) + 'px';
      menu.style.top = 'auto';
      menu.style.bottom = Math.max(0, innerHeight - (wideScreen.matches ? anchor.top - 8 : top + height)) + 'px';
      menu.style.maxHeight = Math.max(80, wideScreen.matches ? Math.min(520, anchor.top - top - 16) : height * .8) + 'px';
    }
  }
  function mentionContext() {
    const input = $('#message'), pos = input.selectionStart;
    if (input.selectionEnd !== pos) return null;
    const slash = input.value.slice(0, pos).match(/^\/([^\s/]*)$/);
    if (slash) return {query: slash[1], start: 0, end: pos, command: true};
    const m = input.value.slice(0, pos).match(/(^|\s)@([^\s@]*)$/);
    return m ? {query: m[2], start: pos - m[2].length - 1, end: pos} : null;
  }
  function cancelFiles() {
    clearTimeout(filesTimer);
    if (filesRequest) { const p = pending.get(filesRequest); if (p) clearTimeout(p.timer); pending.delete(filesRequest); filesRequest = null; }
  }
  function hideMentions() {
    cancelFiles(); mentionPopup = null;
    $('#mention-popup').hidden = true;
    document.body.classList.remove('mentions-open');
    $('#message').setAttribute('aria-expanded', 'false');
    $('#message').removeAttribute('aria-activedescendant');
  }
  function updateMentions() {
    if (composing) return hideMentions();
    const ctx = mentionContext();
    if (!ctx || !state.active) return hideMentions();
    if (mentionPopup && JSON.stringify(mentionPopup.ctx) === JSON.stringify(ctx)) return;
    cancelFiles();
    const p = mentionPopup = {ctx, items: [], files: [], index: 0, loading: true, error: ''};
    if (ctx.command) { p.loading = false; drawMentions(); return; }
    drawMentions();
    filesTimer = setTimeout(() => {
      const done = (error, msg) => {
        if (mentionPopup !== p) return;
        if (!error && msg?.q !== ctx.query) return;
        p.loading = false; p.error = error ? tr('文件暂时查不到，稍后再试') : '';
        p.files = !error && Array.isArray(msg?.files) ? msg.files.filter(f => typeof f === 'string' && f && f !== ctx.query).slice(0, 40) : [];
        drawMentions();
      };
      if (demo) done(null, {q: ctx.query, files: demoFiles.filter(f => f.toLowerCase().includes(ctx.query.toLowerCase()))});
      else filesRequest = request('files', {q: ctx.query,cwd:state.active?.cwd||mobileManagement.cwd()}, done, 10000);
    }, 150);
  }
  function drawMentions() {
    const p = mentionPopup;
    if (!p) return;
    const previous = p.items[p.index]?.token;
    const q = p.ctx.query.toLowerCase(), items = [];
    if (p.ctx.command) items.push(...state.commands.filter(c => c.name.toLowerCase().includes(q) || String(c.desc || '').toLowerCase().includes(q)).map(c => ({token: c.name, desc: c.desc, cat: '命令', icon: 'terminal', command: true})));
    else for (const cat of ['扩展', '助手', '技能', '子代理']) {
      items.push(...state.mentions.filter(m => m.cat === cat && (m.token.toLowerCase().includes(q) || String(m.desc || '').toLowerCase().includes(q))).map(m => ({...m})));
    }
    items.push(...p.files.map(token => ({token, cat: '工作区文件', icon: token.endsWith('/') ? 'folder' : 'file', file: true, desc: token.endsWith('/') ? tr('打开这个文件夹') : ''})));
    p.items = items;
    p.index = Math.max(0, previous ? items.findIndex(x => x.token === previous) : Math.min(p.index, items.length - 1));
    const box = $('#mention-popup'); bindUI(box,"@aria-label",()=>(p.ctx.command ? tr("Claude 命令") : tr("提及或文件"))); box.replaceChildren(); box.hidden = false;
    document.body.classList.add('mentions-open');
    box.append(h('div', {class: 'popup-title', role: 'presentation'}, h('span', {text: ()=>(p.ctx.command ? tr("命令") : tr("@ 扩展 · 助手 · 技能 · 文件"))}), wideScreen.matches ? h('kbd', {text: ()=>(tr("↑↓ 选择 · 回车确定 · Esc 关闭"))}) : null));
    let group;
    items.forEach((item, index) => {
      if (item.cat !== group) { group = item.cat; if (!item.command) box.append(h('div', {class: 'menu-group', text: ()=>tr(group), role: 'presentation'})); }
      box.append(h('button', {id: 'mention-' + index, type: 'button', class: 'menu-item' + (index === p.index ? ' selected' : ''), role: 'option', 'aria-selected': String(index === p.index), tabindex: '-1', onpointerdown: e => e.preventDefault(), onclick: () => pickMention(index)},
        icon(item.icon || 'at'), h('span', {class: 'menu-copy'}, h('b', {text: ()=>((item.command ? '/' : item.file ? '' : '@') + item.token)}), item.desc ? h('span', {text: ()=>item.providerName&&item.protocolLabel?item.providerName+' · '+tr(item.protocolLabel):messageUI(item.desc)}) : null), item.file && item.token.endsWith('/') ? icon('chevronRight') : null));
    });
    if (p.loading || p.error || !items.length) box.append(h('div', {class: 'menu-empty', role: 'presentation', text: ()=>(p.loading ? tr("正在找工作区文件…") : messageUI(p.error) || (p.ctx.command && !state.commands.length ? tr("电脑还没有发来命令列表") : tr("没有找到，换个词试试")))}));
    $('#message').setAttribute('aria-expanded', 'true');
    if (items.length) $('#message').setAttribute('aria-activedescendant', 'mention-' + p.index);
    else $('#message').removeAttribute('aria-activedescendant');
    box.querySelector('.menu-item.selected')?.scrollIntoView({block: 'nearest'});
    scrollBottom();
  }
  function pickMention(index) {
    const p = mentionPopup, item = p?.items[index], input = $('#message');
    if (!item || composing) return;
    if (JSON.stringify(mentionContext()) !== JSON.stringify(p.ctx)) return hideMentions();
    const directory = item.file && item.token.endsWith('/');
    const value = (item.command ? '/' : '@') + item.token + (directory ? '' : ' ');
    input.value = input.value.slice(0, p.ctx.start) + value + input.value.slice(p.ctx.end);
    const pos = p.ctx.start + value.length;
    hideMentions(); input.focus({preventScroll: true}); input.setSelectionRange(pos, pos);
    state.active.draft = input.value; autoHeight(); renderComposer();
    if (directory) updateMentions();
  }
  function highlightMentions(el, text) {
    el.replaceChildren();
    const pattern = /(^|\s)(@[^\s@]+)/g;
    let last = 0;
    for (const m of text.matchAll(pattern)) {
      const at = m.index + m[1].length;
      el.append(text.slice(last, at), h('span', {class: 'mention', text: ()=>(m[2])}));
      last = at + m[2].length;
    }
    el.append(text.slice(last));
  }
  function validImages(images) {
    return (Array.isArray(images) ? images : []).filter(x => x && /^image\/(png|jpeg|gif|webp)$/.test(x.mediaType) && typeof x.data === 'string' && x.data.length < 14e6 && /^[A-Za-z0-9+/]+={0,2}$/.test(x.data)).slice(0, 6);
  }
  function paintUser(u) {
    $('.bubble', u.el)?.remove();
    const bubble = h('div', {class: 'bubble'});
    if (u.images.length) bubble.append(h('div', {class: 'user-images'}, ...u.images.map(img => h('img', {src: `data:${img.mediaType};base64,${img.data}`, alt: ()=>(img.name || tr("发送的图片")), loading: 'lazy'}))));
    work.paintFiles(bubble, u.files, u.cwd);
    if (u.text) { const text = h('div'); highlightMentions(text, u.text); bubble.append(text); }
    work.enhance(bubble, u.cwd);
    u.el.prepend(bubble);
  }
  function renderAttachments() {
    const box = $('#attachments'), c = state.active;
    box.replaceChildren(); box.hidden = !c?.attachments.length && !c?.files.length;
    for (const img of c?.attachments || []) box.append(h('div', {class: 'attachment'},
      h('img', {src: `data:${img.mediaType};base64,${img.data}`, alt: ()=>(img.name)}),
      h('button', {type: 'button', class: 'attachment-remove', 'aria-label': ()=>(tr("移除图片：") + img.name), onclick: () => {
        c.attachments = c.attachments.filter(x => x !== img); renderAttachments(); renderComposer();
      }}, icon('x'))));
    work.renderFiles(box, c);
    requestAnimationFrame(positionPopups);
  }
  function imageModel(c) {
    const ref=c?.running?c.modelRef:c?.quotaSelection??activeOptions(c)?.current?.model??c?.modelRef;
    if(typeof ref==='string'&&ref.startsWith('ext:'))return ref;
    return c?.running&&typeof ref==='string'&&['','sonnet','opus','haiku'].includes(ref)&&c.model?c.model:ref||'';
  }
  async function imageAttachment(file) {
    const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reader.onabort=()=>reject(Error('图片读取失败'));reader.readAsDataURL(file);});
    return {id:uid(),mediaType:file.type,data,name:file.name};
  }
  async function compressImage(file,{modelRef='',binary=false}={}) {
    const url=URL.createObjectURL(file),img=new Image();
    try {
      await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(Error('这张图片读不了，换成 PNG 或 JPG 再试试'));img.src=url;});
      const policy=window.TTImagePolicy.imagePolicy(modelRef),size=window.TTImagePolicy.resizedSize(img.naturalWidth,img.naturalHeight,policy);
      const canvas=document.createElement('canvas');[canvas.width,canvas.height]=size;
      const ctx=canvas.getContext('2d');if(!ctx)throw Error('这个浏览器暂时处理不了图片');
      ctx.imageSmoothingQuality='high';ctx.drawImage(img,0,0,canvas.width,canvas.height);
      // Screenshots and transparency stay lossless. Only original JPEG photographs use JPEG.
      const mediaType=file.type==='image/jpeg'?'image/jpeg':'image/png';
      const encode=()=>new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('图片处理失败，请再试一次')),mediaType,.92));
      let blob=await encode();
      // A local 5 MiB byte safeguard, separate from the model's resolution tier.
      while(blob.size>5*1024*1024){
        const smaller=document.createElement('canvas');smaller.width=Math.max(1,Math.floor(canvas.width*.85));smaller.height=Math.max(1,Math.floor(canvas.height*.85));
        const down=smaller.getContext('2d');down.imageSmoothingQuality='high';down.drawImage(canvas,0,0,smaller.width,smaller.height);
        canvas.width=smaller.width;canvas.height=smaller.height;ctx.drawImage(smaller,0,0);blob=await encode();
      }
      const name=(file.name||tr('粘贴的图片')).replace(/\.(png|jpe?g|webp|gif)$/i,'')+(mediaType==='image/png'?'.png':'.jpg');
      const output=new File([blob],name,{type:mediaType});
      return binary?output:imageAttachment(output);
    } finally {URL.revokeObjectURL(url);}
  }
  async function addImages(files, c=state.active) {
    if(!c)return toast(()=>(tr("请先等电脑连接好，再添加图片")));
    const images=[...files].filter(f=>f.type.startsWith('image/'));
    if(images.length!==files.length)toast(()=>(tr("这里只能添加图片")));
    const available=Math.max(0,6-c.attachments.length-c.files.filter(f=>f.file?.type?.startsWith('image/')).length-c.imageJobs);
    if(images.length>available)toast(()=>(tr("一次最多放 6 张图片")));
    const selected=images.slice(0,available),modelRef=imageModel(c);
    if(selected.length&&images.length<=available&&window.TTImagePolicy.imagePolicy(modelRef).tier==='unknown')toast(()=>(tr("未确认当前模型的图片规格，先按本地 2000 像素上限处理；截图保留 PNG")));
    c.imageJobs+=selected.length;renderComposer();
    for(const file of selected){
      try{
        const output=await compressImage(file,{modelRef,binary:true});
        if(!canBinaryUploads()||!work.addBinaryImages(c,[output]))c.attachments.push(await imageAttachment(output));
      }catch(error){toast(()=>(error.message||tr("图片处理失败，换一张试试")));}
      finally{c.imageJobs--;if(c===state.active){renderAttachments();renderComposer();}}
    }
  }
  function stageExistingImages(c) {
    if(!canBinaryUploads()){toast(()=>(tr("正在恢复图片上传连接，草稿已保留")));return;}
    try{
      const files=c.attachments.map(img=>{const raw=atob(img.data),bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);return new File([bytes],img.name||tr('图片.png'),{type:img.mediaType});});
      const count=work.addBinaryImages(c,files)||0;c.attachments.splice(0,count);
      renderAttachments();renderComposer();if(count)toast(()=>(tr("图片正在上传，完成后可发送；草稿已保留")));
    }catch{toast(()=>(tr("图片准备失败，草稿已保留，请重新添加图片")));}
  }
  let finishingSession = null;
  const isIOSMic = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function resetMicUi() {
    $('#mic').classList.remove('recording'); $('#mic').setAttribute('aria-pressed', 'false');
    bindUI($('#mic'),"@aria-label",()=>(tr("语音输入"))); bindUI($('#mic'),"title",()=>(tr("语音输入")));
  }
  function setMicActiveUi(label = tr("正在听，点击停止")) {
    $('#mic').classList.add('recording'); $('#mic').setAttribute('aria-pressed', 'true');
    bindUI($('#mic'),"@aria-label",()=>(tr("停止语音输入"))); bindUI($('#mic'),"title",()=>label);
  }
  function applyVoiceText(session, text) {
    if (session?.group) {
      if (!session.cancelled) session.group.onText?.(String(text || ''));
      return;
    }
    if (!session || session.c !== state.active) return;
    const input = $('#message');
    const clean = String(text || '');
    input.value = session.before + clean + session.after;
    const pos = session.before.length + clean.length;
    input.setSelectionRange(pos, pos);
    session.c.draft = input.value; autoHeight(); renderComposer();
  }
  function canRemoteMic() {
    return !!(canVoiceAudio() && navigator.mediaDevices?.getUserMedia && window.VoiceMedia?.create && window.PhoneOnlineAudio?.create);
  }
  async function startRemoteMic(session) {
    if (voiceSession !== session) return;
    if (!window.isSecureContext) { stopVoice(true); toast(()=>(tr("语音输入需要 HTTPS 安全连接"))); return; }
    let media = null, online = null;
    try {
      media = window.VoiceMedia.create({
        webAudioPlayback: false,
        onError: error => {
          if (voiceSession === session && error?.source === 'microphone') {
            stopVoice(true);
            toast(()=>(messageUI(error.message) || tr("麦克风没能开启，请检查浏览器的麦克风权限")));
          }
        },
      });
      online = window.PhoneOnlineAudio.create({
        client: voiceClient, media,
        onNotice: text => { if (voiceSession === session || finishingSession === session) toast(()=>(messageUI(text))); },
      });
      session.remote = { media, online, capturing: false, finishing: false };
      setMicActiveUi(tr("正在录音，点击停止并识别"));
      const data = await voiceClient.request('audio-services', {});
      if (voiceSession !== session) { media.dispose(); await online.dispose(); return; }
      const choices = (data?.items || []).filter(s => s.canAsr !== false);
      const selected = choices.find(s => s.id === 'phone-whisper-local') || choices[0];
      if (!selected) throw new Error(tr('电脑没有可用的语音识别服务，请确认已开启麦克风或 Whisper'));
      const input = await online.startRecognition({
        serviceId: selected.id,
        valid: () => voiceSession === session || finishingSession === session,
        onPartial: part => { if ((voiceSession === session || finishingSession === session) && typeof part?.text === 'string') applyVoiceText(session, part.text); },
      });
      if (voiceSession !== session) { media.dispose(); await online.dispose(); return; }
      await media.startMicrophone({ onChunk: input.onChunk });
      if (voiceSession !== session) { media.dispose(); await online.dispose(); return; }
      session.remote.capturing = true;
    } catch (error) {
      try { media?.dispose(); } catch {}
      try { await online?.dispose(); } catch {}
      if (voiceSession === session) {
        voiceSession = null; endGroupVoice(session); resetMicUi();
        toast(()=>(messageUI(error?.message) || tr("语音暂时用不了，可以用输入法自带的语音")));
      }
    }
  }
  async function finishRemoteMic(session) {
    const r = session.remote;
    if (!r || r.finishing) return;
    r.finishing = true;
    finishingSession = session;
    let recording;
    try {
      if (!r.capturing) { await r.online.cancel(); return; }
      recording = r.media.stopMicrophone();
      bindUI($('#mic'), "title", ()=>(tr("正在识别…")));
      const result = await r.online.finishRecognition(recording);
      const text = typeof result?.text === 'string' ? result.text.trim() : '';
      if (text && (session.group || session.c === state.active) && finishingSession === session) applyVoiceText(session, text);
      else if (!text) toast(()=>(tr("没听清，再点一次麦克风试试")));
    } catch (error) {
      if (error?.code !== 'VOICE_AUDIO_CANCELLED') toast(()=>(messageUI(error?.message) || tr("语音识别未完成，请重试")));
    } finally {
      if (finishingSession === session) { finishingSession = null; endGroupVoice(session); }
      recording?.audio?.fill?.(0);
      try { r.media.dispose(); } catch {}
      try { await r.online.dispose(); } catch {}
      resetMicUi();
    }
  }
  function stopVoice(forceAbort = false) {
    const session = voiceSession; voiceSession = null;
    if (forceAbort && finishingSession && (!session || finishingSession === session)) {
      const f = finishingSession; finishingSession = null; f.cancelled = true; endGroupVoice(f);
      try { f.remote?.media?.dispose(); } catch {}
      Promise.resolve(f.remote?.online?.dispose()).catch(() => {});
    }
    if (session?.remote) {
      if (forceAbort) {
        try { session.remote.media.dispose(); } catch {}
        Promise.resolve(session.remote.online.dispose()).catch(() => {});
        endGroupVoice(session); resetMicUi();
      } else {
        finishRemoteMic(session);
      }
      return;
    }
    if (session?.recognition) {
      if (session.group && !forceAbort) {
        // Browser ASR can deliver the final phrase after stop() is called.
        voiceSession = session;
        try { session.recognition.stop(); return; } catch { voiceSession = null; }
      }
      try {
        if (!forceAbort && typeof session.recognition.stop === 'function') session.recognition.stop();
        else session.recognition.abort();
      } catch { /* 已停止。 */ }
    }
    endGroupVoice(session);
    resetMicUi();
  }
  function endGroupVoice(session) {
    if (session?.group && !session.ended) {
      session.ended = true;
      session.group.onEnd?.();
    }
  }
  function groupDictate(onText,onError,onEnd) {
    if (voiceSession || finishingSession) throw Error(tr('请先结束当前语音输入'));
    const session = startComposerVoice({onText,onError,onEnd});
    return cancel => {
      if (!session || (voiceSession !== session && finishingSession !== session)) return;
      if (cancel) session.cancelled = true;
      stopVoice(!!cancel);
    };
  }
  function toggleVoice() {
    return startComposerVoice(null);
  }
  function startComposerVoice(group) {
    if (voiceSession) { stopVoice(); return; }
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const remoteReady = canRemoteMic();
    if (!Recognition && !remoteReady) {
      const reason = !window.isSecureContext && canVoiceAudio() ? tr('语音输入需要 HTTPS 安全连接') : tr('这个浏览器不支持语音输入，可以用输入法自带的语音');
      if (group) throw Error(reason);
      return toast(reason);
    }
    if (!group && !state.active) return toast(()=>(tr("请先等电脑连接好")));
    const input = $('#message');
    const session = { group, c: state.active, before: input.value.slice(0, input.selectionStart), after: input.value.slice(input.selectionEnd) };
    voiceSession = session;
    hideMentions();
    if (!Recognition) {
      phoneVoice.interruptInput();
      startRemoteMic(session);
      return session;
    }
    try {
      phoneVoice.interruptInput();
      const recognition = new Recognition();
      session.recognition = recognition;
      recognition.lang = 'zh-CN'; recognition.interimResults = true; recognition.continuous = !isIOSMic();
      recognition.onresult = event => {
        if (voiceSession !== session || (!group && session.c !== state.active)) return;
        let text = '';
        for (let i = 0; i < event.results.length; i++) text += event.results[i][0].transcript;
        applyVoiceText(session, text);
      };
      recognition.onerror = event => {
        if (voiceSession !== session) return;
        const err = event?.error;
        if (remoteReady && ['network', 'service-not-allowed', 'audio-capture', 'language-not-supported'].includes(err)) {
          try { recognition.abort(); } catch {}
          session.recognition = null;
          toast(()=>(tr("已自动切换电脑本机语音识别，请继续说话")));
          startRemoteMic(session);
          return;
        }
        stopVoice(true);
        if (err !== 'aborted') toast(()=>(['not-allowed', 'service-not-allowed'].includes(err) ? tr("麦克风没能开启，请检查浏览器的麦克风权限") : err === 'no-speech' ? tr("没听清，再点一次麦克风试试") : tr("语音暂时用不了，可以用输入法自带的语音")));
      };
      recognition.onend = () => { if (voiceSession === session && session.recognition === recognition) stopVoice(true); };
      recognition.start();
      setMicActiveUi();
    } catch {
      if (remoteReady) {
        session.recognition = null;
        startRemoteMic(session);
      } else {
        stopVoice(true);
        toast(()=>(tr("语音暂时用不了，可以用输入法自带的语音")));
      }
    }
    return session;
  }
  function updateStatus() {
    const c = state.active;
    const live = $('#live-status');
    live.hidden = !c?.running;
    if (!c?.running) return;
    const phase = c.stopPending ? tr('正在中断') : c.phase || tr('小螃蟹正在努力');
    bindUI($('.verb',live),'textContent',()=>messageUI(phase).replace(/[…\.]+$/, '') + '…');
    $('.verb', live).title = phase;
    const logo = $('.phase-logo', live);
    if (logo.dataset.brand !== c.phaseLogo) { logo.dataset.brand = c.phaseLogo || ''; logo.innerHTML = logoHtml(c.phaseLogo); }
    const streams = [...c.messages.values()].filter(m => m.live);
    const estimate = streams.reduce((sum, m) => sum + ([...m.blocks.values()].reduce((n,b) => n + (b.final ? 0 : b.text?.length || b.json?.length || 0),0) / 3.2), 0);
    const tokens = Math.max(number(c.outTokens), streams.reduce((sum,m) => sum + number(m.tokens), 0));
    const elapsed = c.startedAt ? fmtDur(Date.now() - (Number(c.startedAt) || Date.parse(c.startedAt) || Date.now())) : tr('计时同步中');
    bindUI($('.meta', live),"textContent",()=>(elapsed + ' · ↓ ' + (!tokens && estimate ? tr("约 ") + fmtTokens(estimate) : fmtTokens(tokens)) + ' tokens' + (!canSend() ? tr(" · 连接已断开") : '')));
    $('#live-stop').disabled = !canSend() || c.stopPending;
  }
  function renderSidebar() {
    mobileTools.refresh();mobileManagement.renderSidebar();renderUsage();
  }
  function dateLabel(value) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? tr('历史对话') : d.toLocaleDateString(document.documentElement.lang, {month: 'short', day: 'numeric'});
  }
  const providerForModel = model => /^ext:([^/]+)\//.exec(String(model || ''))?.[1] || null;
  const currentProviderId = () => providerForModel(typeof state.active?.modelRef === 'string' ? state.active.modelRef : activeOptions()?.current?.model);
  const providerQueries = new Map();
  const quotaNumber = value => Number.isFinite(value) ? new Intl.NumberFormat(document.documentElement.lang, {maximumFractionDigits: 8}).format(value) : '';
  function refreshProviderQuota(id=currentProviderId()) {
    if (!id || !canSend() || demo) { renderUsage(); return; }
    const existing = providerQueries.get(id), cached = state.providerQuotas[id];
    if (existing?.pending || (existing && Date.now() - existing.at < 60000) || (cached?.providerId === id && Date.now() - cached.updatedAt < 60000)) { renderUsage(); return; }
    const query = {at: Date.now(), pending: true}; providerQueries.set(id, query);
    request('quota', {providerId: id}, (error, packet) => {
      if (providerQueries.get(id) !== query) return;
      query.pending = false;
      const result = packet?.quota;
      state.providerQuotas[id] = !error && result?.providerId === id ? result : {providerId: id, kind: 'unsupported', error: error || tr('额度查询返回了不匹配的服务商'), updatedAt: Date.now()};
      if (currentProviderId() === id) renderUsage();
      phoneVoice.refreshQuota();
    }, 15000);
    renderUsage();
  }
  function renderProviderQuota(root, id) {
    const result = state.providerQuotas[id];
    const region = {cn:'国内',intl:'国际',global:'全球'}[result?.region];
    const isGPT = id === 'chatgpt-plan';
    root.replaceChildren(h('div', {class:'usage-head'}, h('span', {text:()=>result?.title ? messageUI(result.title) : isGPT ? tr('ChatGPT 套餐额度') : [result?.providerName||state.options?.models?.find(m=>providerForModel(m.id)===id)?.desc||id,tr(region)].filter(Boolean).join(' · ')})));
    if (providerQueries.get(id)?.pending || !result) root.append(h('div', {class:'quota-message',role:'status',text:()=>(canSend()?tr("正在查询额度…"):connectionHint())}));
    else if (result.error) root.append(h('div', {class:'quota-message quota-error',role:'status',text:()=>(messageUI(result.error))}), h('div', {class:'quota-note',text:()=>(tr("稍后自动重试"))}));
    else if (result.kind === 'window') {
      let count = 0;
      for (const window of Array.isArray(result.windows)?result.windows:[]) {
        if (!Number.isFinite(window.usedPct)) continue;
        count++;
        const pct = Math.min(100,Math.max(0,window.usedPct));
        const row = h('div', {class:'usage-row provider-usage-row'}, h('span',{text:()=>tr(window.label)}), h('div',{class:'usage-bar',role:'progressbar','aria-label':()=>(tr(window.label)+tr("已使用")),'aria-valuemin':0,'aria-valuemax':100,'aria-valuenow':pct},h('i',{style:'width:'+pct+'%'})),h('span',{text:()=>((isGPT?quotaNumber(pct):Math.round(pct))+'%')}));
        root.append(row);
        if (isGPT) root.append(h('div',{class:'quota-note',text:()=>tr('剩余 {0}%',{0:quotaNumber(100-pct)})}));
        if (Number.isFinite(window.resetsAt) && window.resetsAt > 0) root.append(h('div',{class:'quota-note',text:()=>(tr("重置时间：")+new Date(window.resetsAt*1000).toLocaleString(document.documentElement.lang))}));
      }
      if (!count) root.append(h('div',{class:'quota-message',text:()=>(tr("暂未返回可显示的额度"))}));
    } else if (result.kind === 'balance') {
      const balances = result.balances?.length ? result.balances : result.balance ? [result.balance] : [];
      let count = 0;
      for (const balance of balances) {
        if (!Number.isFinite(balance.amount)) continue;
        count++;
        root.append(h('div',{class:'quota-balance'},h('span',{text:()=>(tr(balance.label)||tr("账户余额"))}),h('b',{text:()=>(quotaNumber(balance.amount)+(balance.currency?' '+balance.currency:''))})));
        if (!balance.currency) root.append(h('div',{class:'quota-note',text:()=>(tr("单位以控制台为准"))}));
      }
      if (!count) root.append(h('div',{class:'quota-message',text:()=>(tr("暂未返回可显示的余额"))}));
    } else if (!result.notice) root.append(h('div',{class:'quota-message',text:()=>(tr("这家暂不支持查询"))}));
    if (result?.notice) root.append(h('div',{class:'quota-note',text:()=>(messageUI(result.notice))}));
    if (result?.updatedAt && !result.error) root.append(h('div',{class:'quota-note',text:()=>(tr("更新于 ")+new Date(result.updatedAt).toLocaleTimeString(document.documentElement.lang,{hour:'2-digit',minute:'2-digit'}))}));
    try {
      const url = new URL(result?.consoleUrl);
      if (url.protocol === 'https:' && !url.username && !url.password) root.append(h('a',{class:'quota-console',href:url.href,target:'_blank',rel:'noopener noreferrer',text:()=>(tr("去控制台查看"))}));
    } catch { /* 没有已核实的控制台入口时不生成链接。 */ }
  }
  function renderUsage() {
    const root = $('#usage');
    const id = currentProviderId();
    if (id) return renderProviderQuota(root, id);
    root.replaceChildren(h('div', {class: 'usage-head'}, h('span', {text: ()=>(tr("Claude 使用额度"))}), h('span', {text: ()=>(state.usage ? tr("已使用") : tr("等待电脑同步"))})));
    let maxPct = 0;
    for (const [key, label] of [['five_hour','5 小时'], ['seven_day','7 天']]) {
      const u = state.usage?.[key];
      if (!u || !Number.isFinite(Number(u.pct))) continue;
      const pct = Math.min(100, number(u.pct));
      if (pct > maxPct) maxPct = pct;
      const bar = h('div', {class: 'usage-bar', role: 'progressbar', 'aria-label': ()=>(label + tr("已用额度")), 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct});
      const fill = h('i'); fill.style.width = pct + '%'; bar.append(fill);
      root.append(h('div', {class: 'usage-row', title: ()=>(u.resetsAt ? tr("重置时间：") + new Date(u.resetsAt * 1000).toLocaleString(document.documentElement.lang) : '')}, h('span', {text: ()=>tr(label)}), bar, h('span', {text: ()=>(Math.round(pct) + '%')})));
    }
    if (maxPct >= 80) root.append(h('div', {class: 'usage-tip'}, `额度已达 ${Math.round(maxPct)}%，请核对服务商的用量限制。`));
  }

  // 以下工具名及品牌映射沿用桌面版；协议未提供助手配置时不猜测默认模型。
  const activeConv = () => state.active;
  const workspace = () => state.workspace;
  const shortPath = p => String(p || "");
  const SKILL_CN = {
    'anthropic-skills:pdf': ['PDF', '读取、合并、拆分、生成 PDF'],
    'anthropic-skills:docx': ['Word', '生成和编辑 Word 文档'],
    'anthropic-skills:pptx': ['PPT', '生成和编辑 PPT 演示文稿'],
    'anthropic-skills:xlsx': ['Excel', '处理 Excel 表格'],
    'anthropic-skills:deep-research': ['深度调研', '多来源搜索并写成调研报告'],
    'anthropic-skills:computer-use': ['电脑操控说明', '官方电脑操控技能说明'],
    'anthropic-skills:chrome-browser': ['Chrome插件', 'Claude in Chrome 浏览器扩展'],
    'anthropic-skills:built-in-browser': ['内置浏览器', '官方桌面版的内置浏览器'],
    'anthropic-skills:skill-creator': ['创建技能', '创建和优化新技能'],
    'anthropic-skills:setup-writing-style': ['写作风格', '学习你的写作风格'],
    'anthropic-skills:import-memory': ['导入记忆', '从其他 AI 导入记忆'],
    'anthropic-skills:morning': ['晨报', '生成每日晨报'],
    'anthropic-skills:docs': ['在线文档', '创建可分享的在线文档'],
    'anthropic-skills:google-workspace': ['谷歌文档', '编辑 Google 文档 / 表格 / 幻灯片'],
    dataviz: ['图表', '做漂亮的图表和数据可视化'],
    'code-review': ['代码审查', '审查改动里的 bug'],
    simplify: ['代码精简', '清理和简化代码'],
    debug: ['排查问题', '系统地定位 bug'],
    verify: ['验证改动', '确认改动真的生效'],
    run: ['运行项目', '启动并操作项目看效果'],
    'claude-api': ['ClaudeAPI', 'Claude API 参考'],
    design: ['设计', '做视觉设计'],
    loop: ['循环执行', '定时重复执行任务'],
    schedule: ['定时任务', '创建云端定时任务'],
    batch: ['批量任务', '批量处理任务'],
    doctor: ['诊断', '诊断 Claude Code 配置'],
    'update-config': ['修改配置', '修改 Claude Code 设置'],
  };

  const AGENT_BRAND = { codex: ['codex', 'Codex'], codebuddy: ['codebuddy', 'CodeBuddy'], zcode: ['zhipu', 'ZCode'], cursor: ['cursor', 'Cursor'], gemini: ['gemini', 'Gemini'] };
  function modelBrand(id) {
    const s = String(id || '').toLowerCase();
    const rules = [[/agnes/, 'agnes'], [/glm|zhipu|cogview|cogvideo/, 'zhipu'], [/grok/, 'grok'], [/deepseek/, 'deepseek'], [/kimi|moonshot/, 'kimi'], [/claude|opus|sonnet|haiku|fable/, 'claude'], [/gemini/, 'gemini'], [/minimax/, 'minimax'], [/^hy\d|hunyuan/, 'hunyuan'], [/step/, 'stepfun'], [/mimo/, 'xiaomimimo'], [/gpt|^o\d|codex|openai/, 'openai']];
    for (const [re, b] of rules) if (re.test(s)) return b;
    return null;
  }
  const logoHtml = (b) => (b && window.LOGOS && window.LOGOS[b]) || '';
  function agentDefaultModel(agent) {
    const a = ((state.helpers || {}).agents || {})[agent];
    return (a && a.model) || '';
  }
  function providerOfModel(id) {
    for (const p of (state.helpers || {}).providers || []) if ((p.models || []).some((m) => m.id === id)) return p.name;
    return '';
  }

  function toolMeta(name, inp) {
    const f = (p) => (p ? shortRel(p) : '');
    const n = name || '';
    if (n === 'mcp__computer__computer') {
      const acts = { get_screenshot: '截屏', left_click: '点击', right_click: '右键', double_click: '双击', middle_click: '中键', type: '输入文字', key: '按键', mouse_move: '移动鼠标', scroll: '滚动', left_click_drag: '拖拽', get_cursor_position: '读取鼠标位置' };
      const a = acts[inp.action] || inp.action || tr('操作');
      return { icon: 'monitor', get label(){return tr('电脑控制 · ') + tr(a);}, summary: inp.text || (inp.coordinate ? '(' + inp.coordinate.join(', ') + ')' : ''), get running(){return tr('正在') + tr(a);} };
    }
    if (n.startsWith('mcp__mac__')) return { icon: 'sparkle', get label(){return tr('Mac 自动化');}, summary: (inp.script_content || inp.kb_script_id || inp.script_path || '').split('\n')[0], get running(){return tr('控制 Mac 应用');} };
    if (n.startsWith('mcp__browser__')) {
      const t = n.slice('mcp__browser__browser_'.length);
      const acts = { navigate: '打开网页', click: '点击', type: '输入', take_screenshot: '截图', snapshot: '读取页面', fill_form: '填表', press_key: '按键', select_option: '选择', hover: '悬停', tabs: '标签页', wait_for: '等待', navigate_back: '后退', close: '关闭', evaluate: '执行脚本', file_upload: '上传文件' };
      const a = acts[t] || t;
      return { icon: 'globe', get label(){return tr('浏览器 · ') + tr(a);}, summary: inp.url || inp.element || inp.text || '', get running(){return tr('浏览器') + tr(a);} };
    }
    if (n.startsWith('mcp__helpers__')) {
      const t = n.slice('mcp__helpers__'.length);
      const firstLine = (s) => String(s || '').split('\n').find((x) => x.trim()) || '';
      if (t === 'ask_model') {
        const pn = providerOfModel(inp.model);
        const who = (pn ? pn + ' · ' : '') + (inp.model || tr('模型'));
        return { icon: 'bot', logo: modelBrand(inp.model), get label(){return who;}, summary: firstLine(inp.prompt), get running(){return who + tr(' 正在回答');} };
      }
      if (t === 'run_agent') {
        const [logo, nm] = AGENT_BRAND[inp.agent] || [null, inp.agent || '助手'];
        const model = inp.model || agentDefaultModel(inp.agent);
        const who = nm + (model ? ' · ' + model : '');
        return { icon: 'users', logo, get label(){return who;}, summary: firstLine(inp.task), get running(){return who + tr(' 正在干活');} };
      }
      if (t === 'generate_image' || t === 'generate_video') {
        const img = t === 'generate_image';
        const codex = img && (!inp.model || inp.model === 'codex') && !!(((state.helpers || {}).agents || {}).codex || {}).enabled;
        const model = codex ? 'Codex · ' + (agentDefaultModel('codex') || 'gpt-5.6-luna') : (providerOfModel(inp.model) ? providerOfModel(inp.model) + ' · ' : '') + (inp.model || '默认模型');
        const logo = codex ? 'codex' : modelBrand(inp.model) || 'agnes';
        const act = img ? tr('生成图片') : tr('生成视频');
        return { icon: img ? 'image' : 'film', logo, get label(){return act + ' · ' + model;}, summary: inp.output_path || firstLine(inp.prompt), get running(){return model + ' ' + act + (img ? '' : tr('（需要几分钟）'));} };
      }
    }
    if (n.startsWith('mcp__')) {
      const parts = n.split('__');
      return { icon: 'tool', get label(){return parts.slice(2).join('__') || n;}, summary: parts[1] + ' · ' + summarizeObj(inp), get running(){return tr('调用 ') + parts.slice(2).join('__');} };
    }
    switch (n) {
      case 'Bash':
        return { icon: 'terminal', get label(){return tr('运行命令');}, summary: inp.description || inp.command || '', get running(){return tr('运行命令');} };
      case 'BashOutput':
        return { icon: 'terminal', get label(){return tr('读取输出');}, summary: inp.bash_id || '', get running(){return tr('读取输出');} };
      case 'KillShell':
      case 'KillBash':
        return { icon: 'terminal', get label(){return tr('结束进程');}, summary: inp.shell_id || '', get running(){return tr('结束进程');} };
      case 'Read':
        return { icon: 'eye', get label(){return tr('读取');}, summary: f(inp.file_path), get running(){return tr('读取文件');} };
      case 'Write':
        return { icon: 'file', get label(){return tr('写入');}, summary: f(inp.file_path), get running(){return tr('写入文件');} };
      case 'Edit':
      case 'MultiEdit':
        return { icon: 'pencil', get label(){return tr('编辑');}, summary: f(inp.file_path), get running(){return tr('编辑文件');} };
      case 'NotebookEdit':
        return { icon: 'pencil', get label(){return tr('编辑笔记本');}, summary: f(inp.notebook_path), get running(){return tr('编辑笔记本');} };
      case 'Glob':
        return { icon: 'search', get label(){return tr('查找文件');}, summary: inp.pattern || '', get running(){return tr('查找文件');} };
      case 'Grep':
        return { icon: 'search', get label(){return tr('搜索');}, summary: (inp.pattern || '') + (inp.path ? '  in ' + f(inp.path) : ''), get running(){return tr('搜索代码');} };
      case 'WebFetch':
        return { icon: 'globe', get label(){return tr('访问网页');}, summary: inp.url || '', get running(){return tr('访问网页');} };
      case 'WebSearch':
      case 'web_search':
        return { icon: 'globe', get label(){return tr('搜索网页');}, summary: inp.query || '', get running(){return tr('搜索网页');} };
      case 'TodoWrite':
        return { icon: 'list', get label(){return tr('更新待办');}, summary: todoSummary(inp.todos), get running(){return tr('规划任务');} };
      case 'Task':
      case 'Agent':
        return { icon: 'bot', get label(){return tr('子代理');}, summary: inp.description || inp.subagent_type || '', get running(){return tr('子代理工作');} };
      case 'Skill':
        return { icon: 'sparkle', get label(){return tr('技能');}, summary: (SKILL_CN[inp.skill] || [inp.skill || inp.command || ''])[0], get running(){return tr('加载技能');} };
      case 'ExitPlanMode':
        return { icon: 'map', get label(){return tr('计划');}, get summary(){return tr('提交执行计划');}, get running(){return tr('制定计划');} };
      case 'AskUserQuestion':
        return { icon: 'alert', get label(){return tr('提问');}, summary: ((inp.questions || [])[0] || {}).question || '', get running(){return tr('等待你的回答');} };
      default:
        return { icon: 'tool', get label(){return n;}, summary: summarizeObj(inp), get running(){return tr('调用 ') + n;} };
    }
  }
  function shortRel(p) {
    const c = activeConv();
    const cwd = c ? c.cwd : workspace();
    if (p.startsWith(cwd + '/')) return p.slice(cwd.length + 1);
    return shortPath(p);
  }
  function summarizeObj(o) {
    if (!o || typeof o !== 'object') return '';
    const v = Object.values(o).find((x) => typeof x === 'string');
    return v ? v.slice(0, 120) : '';
  }
  function todoSummary(todos) {
    if (!Array.isArray(todos)) return '';
    const done = todos.filter((t) => t.status === 'completed').length;
    const cur = todos.find((t) => t.status === 'in_progress');
    return tr("{0}/{1} 完成",{0:(done),1:(todos.length)}) + (cur ? ' · ' + (cur.activeForm || cur.content) : '');
  }


  function toolCard(c, block, container, history) {
    if (c.tools.has(block.id)) return c.tools.get(block.id);
    const head = h('summary', {class: 'tool-head'}, h('span', {class: 'ticon'}), h('span', {class: 'tool-caption'}, h('span', {class: 'tname'}), h('span', {class: 'tsum'})), h('span', {class: 'tstat'}), icon('chevronRight', 'chev'));
    const body = h('div', {class: 'tool-body'}), children = h('div', {class: 'tool-children'});
    const el = h('details', {class: 'tool'}, head, body, children);
    const card = {id: block.id, name: block.name, input: block.input || {}, turn: c.turn, el, head, body, children, c, state: history ? 'recorded' : 'running'};
    c.tools.set(block.id, card); container.append(el); setToolInput(card, card.input); setToolState(card, card.state);
    if (c.results.has(card.id)) applyToolResult(c, c.results.get(card.id));
    return card;
  }
  function setToolInput(card, input) {
    card.input = input && typeof input === 'object' ? input : {};
    const meta = toolMeta(card.name, card.input);
    const logo = logoHtml(meta.logo);
    $('.ticon', card.head).innerHTML = logo || I[meta.icon] || I.tool;
    $('.ticon', card.head).classList.toggle('logo', !!logo);
    bindUI($('.tname', card.head),'textContent',()=>meta.label);
    bindUI($('.tsum', card.head),'textContent',()=>meta.summary);
    $('.tsum', card.head).title = meta.summary;
    let section = $('.tool-input', card.body);
    if (!section) { section = h('div', {class: 'tool-section tool-input'}); card.body.prepend(section); }
    const inputText = card.name === 'Bash' ? String(card.input.command || '') : JSON.stringify(card.input, null, 2);
    section.replaceChildren(toolLabel(tr('输入'), inputText), h('pre', {class: 'tool-pre', text: ()=>(card.name === 'Bash' ? '$ ' + inputText : inputText)}));
    if (card.name === 'TodoWrite' && Array.isArray(card.input.todos)) {
      const items = card.input.todos.map(t => h('li', {class: ['pending', 'in_progress', 'completed'].includes(t.status) ? t.status : 'pending'}, h('span', {class: 'box', html: t.status === 'completed' ? I.check : '', 'aria-label': ()=>(({completed: tr("已完成"), in_progress: tr("进行中"), pending: tr("待办")})[t.status] || tr("待办"))}), h('span', {text: ()=>(t.status === 'in_progress' ? t.activeForm || t.content : t.content)})));
      section.replaceChildren(h('ul', {class: 'todos'}, items));
      card.el.open = true;
    }
    work.toolChanged(card);
    card.body.querySelector('.generated-download')?.remove();
    if(/(?:^|__)(generate_image|generate_video)$/.test(card.name)&&typeof card.input.output_path==='string'){
      const path=card.input.output_path;
      card.body.append(h('button',{class:'btn generated-download',text:()=>(tr("下载")),onclick:()=>downloadClient.start({path,cwd:card.c.cwd||state.selectedWorkspace||state.workspace})}));
    }
  }
  function setToolState(card, status) {
    card.state = status;
    card.el.className = 'tool ' + status;
    const stat = $('.tstat', card.head);
    stat.replaceChildren(status === 'running' ? h('span', {class: 'spinner'}) : icon(status === 'done' ? 'check' : status === 'error' ? 'alert' : 'clock'));
    bindUI(stat,"@aria-label",()=>(({running: tr("运行中"), done: tr("已完成"), error: tr("出错"), recorded: tr("历史调用"), ended: tr("已结束")})[status]));
  }
  function resultText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(b => b.type === 'text' ? b.text : b.type === 'image' ? tr('［图片结果］') : JSON.stringify(b)).join('\n');
    return content == null ? '' : JSON.stringify(content, null, 2);
  }
  function applyToolResult(c, result) {
    c.results.set(result.tool_use_id, result);
    const card = c.tools.get(result.tool_use_id);
    if (!card) return;
    setToolState(card, result.is_error ? 'error' : 'done');
    let section = $('.tool-result', card.body);
    if (!section) { section = h('div', {class: 'tool-section tool-result'}); card.body.append(section); }
    card.el.querySelector(':scope > .tool-images')?.remove();
    const images=validImages(Array.isArray(result.content) ? result.content.filter(b=>b?.type==='image')
      .map(b=>({mediaType:b.source?.media_type,data:b.source?.data})) : []);
    if (images.length) card.el.append(h('div',{class:'tool-images'},...images.map(image=>
      h('img',{src:'data:'+image.mediaType+';base64,'+image.data,alt:()=>tr('工具返回的图片'),loading:'lazy'}))));
    const out = resultText(result.content);
    section.replaceChildren(toolLabel(result.is_error ? tr('执行失败') : tr('结果'), out), linkPre(out || tr('已完成，无文本输出')));
  }
  function getMessage(c, id, parentId, history = false) {
    if (!c.messages.has(id)) {
      const parent = parentId && c.tools.get(parentId);
      const el = h('div', {class: parentId ? 'sub-message' : 'assistant-message'});
      ensureAI(c, parent).append(el);
      c.messages.set(id, {id, el, parentId, blocks: new Map(), complete: false, tokens: 0, history, live: !history});
    }
    return c.messages.get(id);
  }
  function createBlock(c, m, index, content) {
    if (m.blocks.has(index)) return m.blocks.get(index);
    let b;
    if (content.type === 'text') {
      b = {type: 'text', text: content.text || '', el: h('div', {class: 'md'})};
      m.el.append(b.el);
    } else if (content.type === 'thinking' || content.type === 'redacted_thinking') {
      const label = h('span', {class: 'label', text: ()=>(tr("思考过程"))}), body = h('div', {class: 'thinking-body'});
      const el = h('details', {class: 'thinking'}, h('summary', {}, icon('brain'), label, icon('chevronRight', 'chev')), body);
      b = {type: 'thinking', text: content.thinking || (content.type === 'redacted_thinking' ? tr('这段思考未提供明文。') : ''), el, label, body};
      m.el.append(el);
    } else if (content.type === 'tool_use' || content.type === 'server_tool_use') {
      b = {type: 'tool', json: '', card: toolCard(c, content, m.el, m.history)};
    } else return null;
    m.blocks.set(index, b); paintBlock(b); return b;
  }
  function finishBlock(b) {
    if (!b) return;
    dirty.delete(b);
    paintBlock(b);
    if (b.type === 'text') b.el.classList.remove('streaming-caret');
    if (b.type === 'thinking') bindUI(b.label,"textContent",()=>(tr("思考过程")));
    if (b.type === 'tool' && b.json) {
      try { setToolInput(b.card, JSON.parse(b.json)); } catch {
        // 不完整的参数保留原文，等 assistant 完整消息补齐。
        $('.tool-input', b.card.body).replaceChildren(h('div', {class: 'tool-label', text: ()=>(tr("正在接收参数"))}), h('pre', {class: 'tool-pre', text: ()=>(b.json)}));
      }
    }
  }
  function beginRun(c) {
    if (!c.running) { c.startedAt = Date.now(); c.outTokens = 0; c.phase = ''; c.phaseLogo = ''; }
    c.running = true;
  }
  function finishRun(c, failed = false) {
    c.running = false; c.stopPending = false; c.finished++;
    for (const m of c.messages.values()) { m.live = false; for (const b of m.blocks.values()) finishBlock(b); }
    for (const card of c.tools.values()) if (card.state === 'running') setToolState(card, failed ? 'error' : 'ended');
    c.thread.querySelectorAll('.crab.working').forEach(el => el.classList.remove('working'));
    work.finishTurn(c);
    c.perms.clear(); c.permIds.clear(); c.ai = null;
    renderPermissions(false); renderComposer(); renderSidebar();
  }
  function handleEvent(c, msg) {
    if (msg?.type === 'app_title') {
      if ((msg.cwd && c.cwd && msg.cwd !== c.cwd) || (msg.sessionId && c.sessionId && msg.sessionId !== c.sessionId)) return;
      if (typeof msg.title === 'string' && msg.title.trim()) c.title = msg.title;
      renderSidebar(); renderHeader();
      return;
    }
    if (msg?.type === 'app_model_ref') {
      c.modelRef = typeof msg.modelRef === 'string' ? msg.modelRef : '';
      delete c.quotaSelection;
      if (c === state.active) refreshProviderQuota();
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    const history = !!msg.history;
    if (msg.type === 'system' && msg.subtype === 'init') {
      beginRun(c); c.model = msg.model || c.model; c.sessionId = msg.session_id || c.sessionId;
    } else if (msg.type === 'system' && msg.subtype === 'status') {
      c.phase = msg.status === 'compacting' ? tr('压缩上下文中') : '';
      if (c === state.active) { updateComposerActivity(); renderComposer(); }
    } else if (msg.type === 'system' && msg.subtype === 'compact_boundary') {
      c.phase = '';
      const pre = msg.compact_metadata?.pre_tokens;
      c.thread.append(h('div', {class: 'compact-divider', text: () => (pre ? tr('上下文已压缩（压缩前 {0}）', {0: fmtTokens(pre)}) : tr('上下文已压缩'))}));
      if (c === state.active) { renderThread(); renderComposer(); scrollBottom(); }
    } else if (msg.type === 'stream_event') {
      const ev = msg.event;
      if (!ev) return;
      const lane = msg.parent_tool_use_id || '';
      if (ev.type === 'message_start') {
        const id = ev.message?.id;
        if (!id) return;
        c.streams.set(lane, id);
        beginRun(c);
        if (!lane) c.model = ev.message.model || c.model;
        getMessage(c, id, lane);
      } else {
        const m = c.messages.get(c.streams.get(lane));
        if (!m) return;
        let b = m.blocks.get(ev.index);
        // 已经由完整消息补齐的块，不再接收流式增量
        if (b?.final && ev.type !== 'message_delta') return;
        if (ev.type === 'content_block_start' && ev.content_block) {
          b = createBlock(c, m, ev.index, ev.content_block);
          if (b?.type === 'text') b.el.classList.add('streaming-caret');
          if (b?.type === 'thinking') { bindUI(b.label,"textContent",()=>(tr("思考中…"))); if (!lane) c.phase = tr('正在思考'); }
          if (b?.type === 'tool' && !lane) { c.phase = tr('准备 ') + toolMeta(b.card.name, b.card.input).label; c.phaseLogo = ''; }
        } else if (ev.type === 'content_block_delta' && b && ev.delta) {
          const d = ev.delta;
          if (d.type === 'text_delta' && b.type === 'text') { b.text += d.text || ''; if (!lane) { c.phase = tr('正在回复'); c.phaseLogo = ''; } scheduleBlock(b); }
          if (d.type === 'thinking_delta' && b.type === 'thinking') { b.text += d.thinking || ''; scheduleBlock(b); }
          if (d.type === 'input_json_delta' && b.type === 'tool') { b.json += d.partial_json || ''; $('.tool-input .tool-pre', b.card.body).textContent = b.json; }
        } else if (ev.type === 'content_block_stop') {
          finishBlock(b);
          if (b?.card && !lane) { const meta = toolMeta(b.card.name, b.card.input); c.phase = meta.running; c.phaseLogo = meta.logo || ''; }
        } else if (ev.type === 'message_delta') m.tokens = number(ev.usage?.output_tokens);
        else if (ev.type === 'message_stop') for (const block of m.blocks.values()) finishBlock(block);
      }
    } else if (msg.type === 'assistant') {
      const value = msg.message || {}, id = value.id || msg.uuid || uid();
      const m = getMessage(c, id, msg.parent_tool_use_id, history);
      const blocks = Array.isArray(value.content) ? value.content : [];
      if (value.model && value.model !== '<synthetic>' && !msg.parent_tool_use_id) c.model = value.model;
      // Claude CLI 会把同一条消息按块拆成多条 assistant 发出（先思考、再工具……），每条只带一个块。
      // 按出现顺序对应流式的 block index；工具按 id 对账，不重复追加。
      blocks.forEach((content) => {
        const isTool = content.type === 'tool_use' || content.type === 'server_tool_use';
        let index;
        // 同一条消息整条重发时，已有的文字/思考块不再重复显示
        if (!isTool && [...m.blocks.values()].some(x => x.final && x.type === content.type && x.text === (content.text ?? content.thinking))) return;
        if (isTool) for (const [k, x] of m.blocks) if (x.card && x.card.id === content.id) index = k;
        if (index === undefined) {
          index = m.ordinal || 0;
          const kind = isTool ? 'tool' : content.type === 'redacted_thinking' ? 'thinking' : content.type;
          const old = m.blocks.get(index);
          if (old && (old.final || old.type !== kind)) index = 'x' + index + ':' + m.blocks.size;
        }
        if (typeof index === 'number') m.ordinal = Math.max(m.ordinal || 0, index + 1);
        const b = createBlock(c, m, index, content);
        if (!b) return;
        b.final = true;
        if (b.type === 'text') b.text = content.text || '';
        if (b.type === 'thinking') b.text = content.thinking || b.text;
        if (b.type === 'tool') { b.json = ''; setToolInput(b.card, content.input); }
        finishBlock(b);
      });
      m.complete = true; m.tokens = number(value.usage?.output_tokens);
      if (!history) {
        beginRun(c);
        const lastTool = [...m.blocks.values()].reverse().find(b => b.card);
        if (lastTool && !msg.parent_tool_use_id) { const meta = toolMeta(lastTool.card.name, lastTool.card.input); c.phase = meta.running; c.phaseLogo = meta.logo || ''; }
      }
    } else if (msg.type === 'user') {
      const content = msg.message?.content;
      const blocks = typeof content === 'string' ? [{type: 'text', text: content}] : Array.isArray(content) ? content : [];
      for (const b of blocks) if (b.type === 'tool_result') applyToolResult(c, b);
      if (history && !msg.parent_tool_use_id) userMessage(c, blocks.filter(b => b.type === 'text').map(b => b.text).join('\n'), msg.uuid || msg.message?.id, false, blocks.filter(b => b.type === 'image' && b.source?.type === 'base64').map(b => ({mediaType: b.source.media_type, data: b.source.data, name: '对话图片'})));
    } else if (msg.type === 'control_request' && msg.request?.subtype === 'can_use_tool' && msg.request_id) {
      const fresh=!c.perms.has(msg.request_id);if (fresh) c.perms.set(msg.request_id, {id: msg.request_id, request: msg.request, dismissed: false, pending: false});
      if(fresh&&!history)phoneVoice.announce?.(tr('有任务正在等待你确认。'));
      if (c.permIds.has(msg.request_id)) { c.phase = tr('等待你确认'); c.phaseLogo = ''; }
      renderPermissions(true);
    } else if (msg.type === 'result') {
      const identity = msg.uuid || JSON.stringify([msg.duration_ms, msg.num_turns, msg.total_cost_usd, msg.result]);
      if (c.lastResult === identity && !c.running) return;
      c.lastResult = identity;
      const target = ensureAI(c);
      if (msg.is_error) target.append(h('div', {class: 'err-box', text: ()=>(msg.result || msg.subtype || tr("任务执行失败"))}));
      else if (msg.result && ![...c.messages.values()].some(m => [...m.blocks.values()].some(b => b.type === 'text' && b.text))) {
        const el = h('div', {class: 'md'}); markdown(el, msg.result); target.append(el);
      }
      const stats = [tr('用时 ') + fmtDur(msg.duration_ms), number(msg.num_turns) + tr(' 步'), '↓ ' + fmtTokens(number(msg.usage?.output_tokens)) + ' tokens'];
      if (msg.total_cost_usd != null) stats.push(tr('约 $') + number(msg.total_cost_usd).toFixed(4));
      target.append(h('div', {class: 'turn-foot', text: ()=>(stats.join(' · '))}));
      if (!history && c.running) notifyDone(!!msg.is_error);
      c.cost = number(msg.total_cost_usd); finishRun(c, !!msg.is_error);
    } else if (['app_error', 'app_exit', 'app_interrupted'].includes(msg.type)) {
      if(!history&&msg.type==='app_error'&&c.running)phoneVoice.announce?.(tr('任务出了问题，请查看。'));
      const text = msg.type === 'app_interrupted' ? tr('已中断，随时可以继续。') : msg.type === 'app_exit' ? tr('电脑上的任务进程已退出。') : String(msg.error || msg.message || tr('任务出错了'));
      if (msg.type !== 'app_exit' || c.running) ensureAI(c).append(h('div', {class: msg.type === 'app_error' ? 'err-box' : 'notice', text:()=>messageUI(text)}));
      finishRun(c, msg.type === 'app_error');
    }
    if (!history && c !== state.active) c.unread = true;
  }

  // 详情可以先于 state 到达；仅显示两者的交集，避免自动放行的请求误弹窗。
  const visiblePermissions = c => c ? [...c.perms.values()].filter(p => c.permIds.has(p.id)) : [];
  function renderPermissions(autoOpen) {
    const c = state.active;
    const permission = visiblePermissions(c)[0];
    $('#permission-reminder').hidden = !c?.permIds.size;
    bindUI($('#permission-reminder > span:nth-child(2)'),"textContent",()=>(permission ? tr("有一个操作需要你确认") : tr("电脑正在等待确认，操作详情尚未收到")));
    if (activePermission && (!activePermission.c.perms.has(activePermission.p.id) || !activePermission.c.permIds.has(activePermission.p.id) || activePermission.c !== c)) {
      $('#permission-dialog').close(); activePermission = null;
    }
    if (permission && autoOpen && !permission.dismissed && (wideScreen.matches || !$('#drawer').open)) showPermission(c, permission);
    if (activePermission) {
      $('#permission-dialog').querySelectorAll('button:not(#permission-later), input').forEach(control => { control.disabled = !canSend() || !state.synced || activePermission.p.pending; });
      bindUI($('#permission-error'),"textContent",()=>(messageUI(activePermission?.p?.error) || (!canSend() || !state.synced ? tr("等待电脑同步权限状态。") : '')));
    }
  }
  function showPermission(c, p) {
    closeOptions(); hideMentions(); stopVoice();
    // State snapshots arrive while the user types; keep the current card and focus.
    if (activePermission?.c === c && activePermission.p === p) { renderPermissions(false); return; }
    activePermission = {c, p};
    const tool = p.request.tool_name, inp = p.request.input || {};
    const question = tool === 'AskUserQuestion', plan = tool === 'ExitPlanMode';
    const meta = toolMeta(tool, inp);
    $('#permission-dialog .permission-icon').innerHTML = I[question ? 'alert' : plan ? 'map' : 'shield'];
    $('#permission-dialog .sheet-note').hidden = question || plan;
    bindUI($('#permission-conv'),"textContent",()=>(c.title || tr("当前对话")));
    bindUI($('#permission-title'),"textContent",()=>(question ? tr("Claude 有问题想问你") : plan ? tr("Claude 制定了执行计划") : tr("帮我确认一下")));
    bindUI($('#permission-description'),"textContent",()=>(question ? tr("选择选项，或者输入你自己的回答。") : plan ? tr("查看计划后，批准执行或请 Claude 继续完善。") : tr("小螃蟹需要你的允许，才能继续这个操作。")));
    bindUI($('#allow'),"textContent",()=>(question ? tr("提交回答") : plan ? tr("批准并开始执行") : tr("允许")));
    bindUI($('#deny'),"textContent",()=>(question ? tr("跳过") : plan ? tr("继续完善计划") : tr("拒绝")));
    $('#permission-tool').hidden = question || plan;
    $('#permission-tool').replaceChildren(h('span', {html: logoHtml(meta.logo) || I[meta.icon] || I.tool}), h('span', {text: ()=>meta.label}));
    $('#permission-input').hidden = question || plan;
    $('#permission-input').textContent = question || plan ? '' : tool === 'Bash' ? '$ ' + (inp.command || '') : JSON.stringify(inp, null, 2);
    const content = $('#permission-content'); content.replaceChildren();
    if (question) {
      p.questionDrafts ||= (inp.questions || []).map(() => ({selected: [], other: ''}));
      for (const [index, q] of (inp.questions || []).entries()) {
        const draft = p.questionDrafts[index];
        const opts = h('div', {class:'q-opts',role:'group','aria-label':()=>(q.question)});
        const other = h('input', {class:'text-input',placeholder:()=>(tr("或者输入你自己的回答…")),'aria-label':()=>(q.question + tr("：自己的回答")),value:draft.other});
        other.addEventListener('input', () => { draft.other = other.value; });
        for (const o of q.options || []) {
          const btn = h('button', {class:'q-opt' + (draft.selected.includes(o.label) ? ' sel' : ''),'aria-pressed':String(draft.selected.includes(o.label))}, h('b',{text:()=>(o.label)}), o.description ? h('span',{text:()=>(o.description)}) : null);
          btn.addEventListener('click', () => {
            if (!q.multiSelect) draft.selected = [o.label];
            else if (draft.selected.includes(o.label)) draft.selected = draft.selected.filter(label => label !== o.label);
            else draft.selected.push(o.label);
            draft.other = ''; other.value = '';
            [...opts.children].forEach((button, i) => {
              const selected = draft.selected.includes(q.options[i].label);
              button.classList.toggle('sel', selected); button.setAttribute('aria-pressed', String(selected));
            });
          });
          opts.append(btn);
        }
        content.append(h('div',{class:'q-block'},h('div',{class:'q',text:()=>(q.question)}),opts,other));
      }
    } else if (plan) {
      const md = h('div',{class:'md plan-box'}); markdown(md, inp.plan || ''); content.append(md);
    }
    $('#message').blur();
    if (!$('#permission-dialog').open) $('#permission-dialog').showModal();
    renderPermissions(false);
  }
  function dismissPermission() {
    if (activePermission) activePermission.p.dismissed = true;
    $('#permission-dialog').close(); activePermission = null;
  }
  function answerPermission(allow) {
    if (!activePermission || !canSend() || !state.synced || !activePermission.c.permIds.has(activePermission.p.id) || activePermission.p.pending) return;
    const {c, p} = activePermission;
    if (demo) { c.perms.delete(p.id); c.permIds.delete(p.id); renderPermissions(false); c.phase = allow ? 'Cursor · cursor-grok-4.6-high-fast 正在干活' : tr('已拒绝操作，继续整理结果'); c.phaseLogo = allow ? 'cursor' : ''; renderComposer(); toast(()=>(allow ? tr("演示：已允许这一次操作") : tr("演示：已拒绝这一次操作"))); return; }
    p.pending = true; p.error = ''; renderPermissions(false);
    const answers = allow && p.request.tool_name === 'AskUserQuestion' ? Object.fromEntries((p.request.input?.questions || []).map((q, i) => [q.question, p.questionDrafts[i].other.trim() || p.questionDrafts[i].selected.join(', ')])) : undefined;
    request('permission', {convKey: c.key, requestId: p.id, allow, ...(answers ? {answers} : {})}, (error) => {
      p.pending = false;
      if (error) p.error = error;
      else { c.perms.delete(p.id); c.permIds.delete(p.id); c.phase = tr('继续工作'); }
      renderPermissions(!error); renderComposer(); renderSidebar();
    });
  }
  function request(type, fields, callback, timeout = 18000) {
    if (!canSend() || (!demo && (!socket || socket.readyState !== WebSocket.OPEN))) { callback?.(tr('电脑未连接，请稍后再试')); return null; }
    if(!demo&&operationTypes.has(type)){
      if(state.operationsReady)return reliable.request(type,fields,callback,timeout);
      if(connectionV2){callback?.(tr('正在确认可靠连接，请稍后再试'));return null;}
    }
    const reqId = uid();
    const timer = setTimeout(() => {
      if (!pending.has(reqId)) return;
      pending.delete(reqId); callback?.(type === 'send' ? tr('尚未确认是否送达，请先核对对话') : tr('电脑未确认，请恢复连接后重试'));
    }, timeout);
    pending.set(reqId, {type, fields, callback, timer});
    if (demo) { setTimeout(() => receive(demoResponse(type, fields, reqId)), type === 'upload' ? 750 : 120); return reqId; }
    try { socket.send(JSON.stringify({t: type, reqId, ...fields})); }
    catch { clearTimeout(timer); pending.delete(reqId); callback?.(tr('连接已断开')); }
    return reqId;
  }
  function requestBinary(header,bytes,callback,timeout=45000){
    if(!canBinaryUploads()||socket?.readyState!==WebSocket.OPEN){callback?.(tr('上传连接尚未就绪'));return null;}
    const reqId=uid(),timer=setTimeout(()=>{if(!pending.has(reqId))return;pending.delete(reqId);callback?.(tr('上传回执尚未确认'));},timeout);
    pending.set(reqId,{type:'upload',fields:header,callback,timer});
    try{socket.send(window.TTTransport.encodeFrame({...header,reqId},bytes));}catch{clearTimeout(timer);pending.delete(reqId);callback?.(tr('上传连接已断开'));}
    return reqId;
  }
  function openConv(c) {
    if (demo || !canSend() || (!c.key && !c.sessionId)) return;
    if (c.openId && pending.has(c.openId)) return;
    c.loading = true; c.loadError = false; c.queue = [];
    const fields = {...(c.key ? {convKey: c.key} : {}), ...(c.sessionId ? {sessionId: c.sessionId} : {}), ...(c.cwd ? {cwd: c.cwd} : {})};
    c.openId = request('open', fields, (error, msg) => {
      if (error) { c.loading = false; c.loadError = true; c.openId = null; if (c === state.active) { renderThread(); renderComposer(); toast(error); } return; }
      replayHistory(c, msg);
    }, 25000);
    if (c === state.active) { renderThread(); renderComposer(); }
  }
  function maybeResyncActive() {
    if (!needsResync || !canSend() || !state.active) return;
    const c = state.active;
    if (!c.key && !c.sessionId) { needsResync = false; return; }
    needsResync = false;
    openConv(c);
  }
  function replayHistory(c, msg) {
    if (!Array.isArray(msg.events) || !msg.convKey) { c.loading = false; c.loadError = true; c.openId = null; if (c === state.active) { renderThread(); renderComposer(); } return; }
    // open 发出后，历史会话可能已被电脑激活；保留较新的运行中 key。
    if (!(state.liveKeys.has(c.key) && c.sessionId && c.sessionId === msg.sessionId)) bindConv(c, msg.convKey);
    c.sessionId = msg.sessionId || c.sessionId;
    if (c === state.active) rememberConv(c);
    const optimistic = c.users.filter(u => u.optimistic);
    const queue = c.queue;
    const wasRunning = c.running;
    // history 只有用户/助手消息；保留已收到的权限请求，重新构建可重放部分。
    c.thread.replaceChildren(); c.ai = null; c.turn = null; c.todos = []; c.messages.clear(); c.tools.clear(); c.results.clear(); c.streams.clear(); c.users = [];
    for (const event of msg.events) handleEvent(c, {...event, history: true});
    if (!wasRunning) { work.finishTurn(c); c.ai = null; }
    const unmatched = [...c.users];
    for (const u of optimistic) {
      const index = unmatched.findIndex(v => u.uuid ? v.uuid === u.uuid : (sameUserText(u, v.text) || sameUserText(v, u.text)));
      if (index >= 0) {
        const restored = unmatched.splice(index, 1)[0];
        if (u.images.length || u.files?.length) { restored.images = u.images; restored.files = u.files; restored.text = u.text; restored.cwd = u.cwd; restored.optimistic = true; paintUser(restored); }
        continue;
      }
      c.users.push(u); c.thread.append(u.el); c.ai = null;
    }
    c.loading = false; c.loaded = true; c.loadError = false; c.openId = null; c.queue = [];
    for (const event of queue) processConversation(c, event);
    if (!wasRunning && !c.running) for (const card of c.tools.values()) if (card.state === 'running') setToolState(card, 'ended');
    if (c === state.active) { renderThread(); renderHeader(); renderComposer(); renderPermissions(true); scrollBottom(true); }
    renderSidebar();
  }
  function processConversation(c, packet) {
    if (packet.t === 'user') userMessage(c, packet.text, packet.uuid, false, packet.images, packet.files);
    else handleEvent(c, packet.msg);
  }
  function receive(packet) {
    if (!packet || typeof packet !== 'object') return;
    if(voiceClient.receive(packet))return;
    if(packet.t?.startsWith('download_')){downloadClient.receive(packet);return;}
    if(packet.t==='relay'&&packet.protocol===2){relayCapabilities=Array.isArray(packet.capabilities)?packet.capabilities:[];if(connectionV2&&relayCapabilities.includes('stable-source')&&socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify({t:'client_hello',protocol:2,clientId}));else maybeSwitchProtocol();return;}
    if(packet.t==='client_ready'&&packet.protocol===2&&packet.clientId===clientId&&connectionV2){
      const incoming=/^[a-f0-9]{64}$/.test(packet.authContext||'')?packet.authContext:null;
      if(authContext&&incoming!==authContext){groupChat.reset();clearDownload();const reason=tr('登录身份已变化，未确认的操作和上传请先核对');reliable.reset(reason);work.authenticationChanged?.(reason);}
      authContext=incoming;clientReady=!!incoming;protocolError=incoming?'':tr('中转连接缺少登录校验信息，请更新中转后重新连接');
      updateProtocolReady();
      if(clientReady){
        mobileManagement.loadSessions();
        if(needsResync) maybeResyncActive();
        else if(state.active&&!state.active.loaded&&!state.active.loadError) openConv(state.active);
      }
      renderHeader();renderThread();renderComposer();return;
    }
    if(packet.t==='ack'&&reliable.receive(packet))return;
    if (packet.t === 'alert') { toast(()=>((packet.title || tr("服务器提醒")) + '：' + String(packet.body || '').split('\n')[0])); notifyDone(/有问题/.test(packet.title || ''), true); return; }
    if (packet.t === 'agent') {
      const wasOnline = state.online;
      state.online = !!packet.online;
      if (!state.online) state.synced = false;
      if (!state.online) {
        needsResync = true;
        state.operationsReady=false;reliable.pause();downloadClient.disconnect();
        failPending(tr('电脑已离线，操作结果尚未确认'));
      } else if (!wasOnline) {
        needsResync = true;
        maybeResyncActive();
      }
      renderHeader(); renderThread(); renderComposer(); renderPermissions(false);
    } else if (packet.t === 'state') {
      const resync = !state.synced;
      state.synced = true;
      state.operations=packet.operations||null;state.capabilities=packet.capabilities||{};
      const workspaceChanged = state.workspace !== (packet.workspace || '');
      state.workspace = packet.workspace || '';
      state.sessions = Array.isArray(packet.sessions) ? packet.sessions : [];
      // 15.5：派活的轻量状态（名字/状态/动静秒数），只显示，不含任务正文。
      state.stuckAfterSec = Number.isFinite(packet.stuckAfterSec) && packet.stuckAfterSec > 0 ? packet.stuckAfterSec : 180;
      state.agentJobs = Array.isArray(packet.agentJobs) ? packet.agentJobs.filter(j => j && typeof j.name === 'string').map(j => ({...j, activityReceivedAt: activityReceivedAt(j, packet)})) : [];
      if (state.agentJobs.length) renderComposer();
      state.usage = packet.usage || null;
      state.netguard = packet.netguard || null;
      state.officialSafeMode = packet.officialSafeMode !== false;
      state.collabCount = Number(packet.collabCount) || 0;
      state.workDot = packet.workDot || 'gray';
      state.cliVersion = packet.cliVersion || '';
      state.sidebarAllWorkspaces = !!packet.sidebarAllWorkspaces;
      state.providerQuotas = packet.providerQuotas && typeof packet.providerQuotas === 'object' && !Array.isArray(packet.providerQuotas) ? packet.providerQuotas : {};
      const optionsChanged = JSON.stringify(state.options) !== JSON.stringify(packet.options || null);
      const mentionsChanged = JSON.stringify(state.mentions) !== JSON.stringify(packet.mentions || []);
      state.options = packet.options || null;
      desktopLanguage=packet.language==='en'?'en':'zh';store.set('desktopLanguage',desktopLanguage);applyLanguage();
      state.commands = (Array.isArray(packet.commands) ? packet.commands : []).filter(c => c && typeof c.name === 'string' && /^[^\s/]+$/.test(c.name));
      if (mentionPopup?.ctx.command) drawMentions();
      state.mentions = (Array.isArray(packet.mentions) ? packet.mentions : []).filter(m => m && typeof m.token === 'string' && m.token);
      const oldComposer=JSON.stringify(state.active?.composer);
      if (workspaceChanged && mentionPopup) { hideMentions(); updateMentions(); }
      if (mentionsChanged) {
        for (const conv of new Set([...state.convs.values(), state.active])) if (conv) for (const u of conv.users) paintUser(u);
        if (mentionPopup) drawMentions();
      }
      const liveKeys = new Set((Array.isArray(packet.convs) ? packet.convs : []).map(c => c.key));
      state.liveKeys = liveKeys;
      for (const [key, c] of state.convs) if (!liveKeys.has(key) && !c.sendPending && !c.loading) {
        if (c.running) finishRun(c);
        c.perms.clear(); c.permIds.clear();
        if (c !== state.active && !c.files.length && !c.attachments.length && !c.imageJobs && !work.pickerOpenFor(c) && !c.draft) state.convs.delete(key);
      }
      for (const meta of Array.isArray(packet.convs) ? packet.convs : []) {
        if (!meta.key) continue;
        const c = ensureConv(meta.key, meta.sessionId,meta.cwd), wasRunning = c.running;
        c.composer=meta.composer;
        if (meta.running || meta.modelRef === c.quotaSelection) delete c.quotaSelection;
        for (const prop of ['sessionId','title','cwd','running','runId','model','modelRef','phase','phaseLogo','startedAt','outTokens','cost','context','contextWindow','lastMessageAgoSec']) if (meta[prop] != null && !(prop === 'modelRef' && !meta.running && c.quotaSelection != null)) c[prop] = meta[prop];
        if (typeof meta.lastMessageAgoSec === 'number') c.activityReceivedAt = activityReceivedAt(meta, packet);
        const ids = new Set(Array.isArray(meta.perms) ? meta.perms : []);
        for (const id of c.permIds) if (!ids.has(id)) c.perms.delete(id);
        c.permIds = ids;
        if (wasRunning && !c.running) finishRun(c);
      }
      if (optionKind && (optionsChanged || oldComposer!==JSON.stringify(state.active?.composer))) drawOptions();
      mobileManagement.receiveState(packet);
      updateProtocolReady();
      if (!state.active) {
        const resolve = (key, sessionId = key) => {
          const existing = state.convs.get(key) || [...state.convs.values()].find(c => c.sessionId && (c.sessionId === sessionId || c.sessionId === key));
          if (existing) return existing;
          const s = state.sessions.find(s => s.id === sessionId || s.id === key);
          return s && createConv({sessionId: s.id, title: s.title, cwd: s.cwd});
        };
        const chosen = resolve(store.get('active'), store.get('activeSession')) || resolve(packet.active) || [...state.convs.values()][0] || createConv({loaded: true,cwd:mobileManagement.cwd()});
        selectConv(chosen);
      }
      const c = state.active;
      rememberConv(c);
      if (resync) needsResync = true;
      if (needsResync) maybeResyncActive();
      else if (!c.loaded && !c.loadError) openConv(c);
      renderThread(); renderHeader(); renderSidebar(); renderComposer(); renderPermissions(true);
      refreshProviderQuota();
      maybeSwitchProtocol();
    } else if (['history','ack','files','file','upload_ack','quota','sessions','schedules','desktop_panel'].includes(packet.t)) {
      const p = pending.get(packet.reqId);
      if (!p) return;
      const expected = {open: 'history', files: 'files', readfile: 'file', upload: 'upload_ack', upload_init:'upload_ack',upload_status:'upload_ack',upload_cancel: 'upload_ack', quota: 'quota',sessions:'sessions',schedules:'schedules',desktop_panel:'desktop_panel'}[p.type] || 'ack';
      if (packet.t === 'ack' && packet.ok && expected !== 'ack') return;
      if (packet.t !== expected && !(packet.t === 'ack' && packet.ok === false)) return;
      if (packet.t === 'quota' && packet.providerId !== p.fields.providerId) return;
      if (packet.t === 'sessions' && packet.cwd !== p.fields.cwd) return;
      if (packet.t === 'upload_ack' && (packet.id !== p.fields.id || (p.type === 'upload' && packet.seq !== p.fields.seq))) return;
      clearTimeout(p.timer); pending.delete(packet.reqId);
      p.callback(packet.error || (packet.ok === false ? tr('电脑未完成操作') : null), packet);
      maybeSwitchProtocol();
    } else if (packet.t === 'event' || packet.t === 'user') {
      if (!packet.convKey) return;
      let c = state.convs.get(packet.convKey);
      // 首条发送可能先收到广播再收到 ack，用本机待确认消息关联新对话。
      if (packet.t === 'user') {
        const candidate = state.active;
        if (candidate && !candidate.key && candidate.sendPending && candidate.users.some(u => u.optimistic && sameUserText(u, packet.text))) { c = candidate; bindConv(c, packet.convKey); }
      }
      c ||= ensureConv(packet.convKey);
      if (packet.t === 'event' && !packet.msg?.history) { c.lastMessageAgoSec = 0; c.activityReceivedAt = Date.now(); }
      if (c.loading) c.queue.push(packet);
      else processConversation(c, packet);
      if (c === state.active) { renderThread(); renderHeader(); renderComposer(); scrollBottom(); }
      if (packet.t === 'user' || packet.msg?.type !== 'stream_event') renderSidebar();
    } else if (packet.t === 'error') {
      toast(()=>(packet.error || tr("连接出现错误")));
      if (/不在线|离线/.test(packet.error || '')) { state.online = false; failPending(packet.error); renderHeader(); renderComposer(); }
    }
  }
  function failPending(reason) {
    state.operationsReady=false;reliable.pause();downloadClient.disconnect();
    voiceClient.disconnect(reason);$('#phone-voice-chat').hidden=true;
    work.disconnected(reason);
    const requests = [...pending.values()]; pending.clear();
    for (const p of requests) { clearTimeout(p.timer); p.callback(reason); }
  }
  async function api(path, options = {}) {
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(basePath+'api/' + path, {...options, credentials: 'same-origin', cache: 'no-store', signal: controller.signal});
      if (response.status === 401 && path !== 'login') showLogin(tr('登录已过期，请重新连接。'));
      return response;
    } finally { clearTimeout(timeout); }
  }
  function showLogin(message = '') {
    groupChat.reset();
    stopVoice(); closeOptions(); hideMentions(); work.closePanel();
    clearDownload();
    state.authenticated = false; state.connected = false; state.online = false; state.synced = false;
    state.operationsReady=false;clientReady=false;relayCapabilities=[];desiredV2=false;reliable.reset(tr('登录已变化，操作结果未确认，请先核对'));work.authenticationChanged?.(tr('登录已变化，上传结果请先核对'));authContext=null;protocolError='';
    socketGeneration++; clearTimeout(reconnectTimer); socket?.close(); socket = null;
    failPending(tr('登录已失效，操作结果尚未确认'));
    $('#drawer').close(); $('#management-dialog').close(); $('#desktop-modal')?.close(); dismissPermission();
    $('#shell').hidden = true; $('#login').hidden = false; $('#boot').hidden = true;
    syncSidebar();
    bindUI($('#login-error'),'textContent',()=>messageUI(message));
    $('#password').value = '';
  }
  function showShell() {
    state.authenticated = true;
    $('#shell').hidden = false; $('#login').hidden = true; $('#boot').hidden = true;
    renderHeader(); renderThread(); renderComposer(); syncSidebar(); viewport();
  }
  async function verifySession() {
    if (authCheck) return authCheck;
    authCheck = (async () => {
      try {
        const response = await api('me');
        if (response.status === 401) return false;
        if (!response.ok) return null;
        return (await response.json()).ok === true;
      }
      catch { return null; }
      finally { authCheck = null; }
    })();
    return authCheck;
  }
  function connect() {
    if (demo || !state.authenticated || socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return;
    clearTimeout(reconnectTimer);
    const generation = ++socketGeneration;
    clientReady=false;protocolError='';relayCapabilities=[];state.operationsReady=false;state.synced=false;needsResync=true;lastServerPacketAt=0;
    connectionV2=desiredV2;const url=(location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + basePath+'ws/phone';
    const ws = connectionV2?new WebSocket(url,'tt-v2'):new WebSocket(url);
    socket = ws;ws.binaryType='arraybuffer';
    const connectTimeout = setTimeout(() => { if (ws.readyState === WebSocket.CONNECTING) ws.close(); }, 12000);
    ws.addEventListener('open', () => {
      if (generation !== socketGeneration) return;
      clearTimeout(connectTimeout); lastServerPacketAt = Date.now(); state.connected = true; state.online = null; state.synced = false; reconnectAttempt = 0;
      renderHeader(); renderComposer();
    });
    ws.addEventListener('message', event => {
      if (generation !== socketGeneration) return;
      lastServerPacketAt = Date.now();
      try { if(typeof event.data==='string')receive(JSON.parse(event.data));else {const frame=window.TTTransport.decodeFrame(event.data);if(frame.header.t==='download_chunk')downloadClient.receiveBinary(frame);else voiceClient.receiveBinary(frame);} }
      catch (error) { console.error('收到无法处理的消息', error.name); toast(()=>(tr("一条消息未能显示，请重新打开对话同步"))); }
    });
    ws.addEventListener('close', () => {
      clearTimeout(connectTimeout);
      if (generation !== socketGeneration) return;
      socket = null; state.connected = false; state.online = false; state.synced = false; needsResync = true; lastServerPacketAt = 0;
      failPending(tr('连接中断，操作结果尚未确认'));
      renderHeader(); renderComposer(); renderPermissions(false);
      scheduleReconnect();
    });
    ws.addEventListener('error', () => { if (ws.readyState === WebSocket.OPEN) ws.close(); });
  }
  function scheduleReconnect() {
    if (!state.authenticated || demo) return;
    clearTimeout(reconnectTimer);
    const delay = Math.min(10000, 500 * 2 ** Math.min(reconnectAttempt++, 5));
    reconnectTimer = setTimeout(async () => {
      const authenticated = await verifySession();
      if (authenticated === false || !state.authenticated) return;
      connect();
    }, delay);
  }
  function sendMessage(event) {
    event.preventDefault();
    const c = state.active;
    if (!c || !canSend()) return;
    const text = $('#message').value.trim();
    if (c.running && !text && !c.attachments.length && !c.files.length) return interrupt(c);
    if (c.running && text.startsWith('/')) { toast(()=>(tr("任务进行中不能用 / 命令，等它完成或先中断"))); return; }
    stopVoice();
    const files = c.files.filter(a => a.status === 'done').map(({path, name, size}) => ({path, name, size}));
    const images = c.attachments.map(({mediaType, data, name}) => ({mediaType, data, name}));
    if ((!text && !images.length && !files.length) || c.imageJobs || c.files.some(a => a.status !== 'done') || state.active?.optionPending || c.sendPending || c.loading || c.loadError || (!c.loaded && (c.key || c.sessionId))) return;
    if(connectionV2&&images.length){stageExistingImages(c);return;}
    const fields = {text,cwd:c.cwd||mobileManagement.cwd(), ...(images.length ? {images} : {}), ...(files.length ? {files: files.map(f => f.path)} : {})};
    if(connectionV2&&new Blob([JSON.stringify(fields)]).size>510*1024){toast(()=>(tr("消息超过当前连接的大小限制，请缩短文字或改为文件附件；草稿已保留")));return;}
    // base64 会膨胀约三分之一；为 reqId、路由字段和中文留出余量。
    if (new Blob([JSON.stringify(fields)]).size > 19 * 1024 * 1024) { toast(()=>(tr("消息太大了，请减少图片或文字再发送"))); return; }
    hideMentions(); c.attachments = []; c.files = []; renderAttachments();
    if (demo) {
      userMessage(c, text, uid(), false, images, files); c.draft = ''; $('#message').value = ''; beginRun(c); c.phase = tr('正在整理思路');
      renderThread(); renderComposer(); autoHeight(); scrollBottom(true); toast(()=>(tr("演示消息已显示，没有发送到电脑"))); return;
    }
    if(state.operationsReady)fields.opId=uid();
    const u = userMessage(c, text, fields.opId||null, true, images, files);
    const finished = c.finished;
    c.sendPending = true; c.draft = ''; $('#message').value = '';
    if (c.key) fields.convKey = c.key;
    if (c.sessionId) { fields.sessionId = c.sessionId; if (c.cwd) fields.cwd = c.cwd; }
    if (!c.key && !c.sessionId) fields.title=text.slice(0,40)||files[0]?.name||tr('聊聊这几张图片');
    request('send', fields, (error, ack) => {
      c.sendPending = false;
      if (error) {
        if (!u.confirmed) { u.uncertain = true; u.status = error; }
      } else {
        bindConv(c, ack.convKey); u.status = '';
        if (c.finished === finished) beginRun(c);
      }
      paintDelivery(u); renderSidebar(); renderComposer();
    });
    renderThread(); renderComposer(); autoHeight(); scrollBottom(true);
  }
  function compactConversation() {
    const c = state.active;
    if (!c || !canSend()) return;
    if (c.running) { toast(() => tr('任务进行中，等这一轮完成后再压缩')); return; }
    if (c.sendPending || c.stopPending || c.loading || c.loadError || state.active?.optionPending || (!c.loaded && (c.key || c.sessionId))) return;
    stopVoice(); hideMentions();
    const text = COMPACT_COMMAND;
    if (demo) {
      userMessage(c, text, uid(), false, [], []);
      const pre = number(c.context) || 60000;
      c.context = Math.max(8000, Math.round(pre * 0.15));
      c.thread.append(h('div', {class: 'compact-divider', text: () => tr('上下文已压缩（压缩前 {0}）', {0: fmtTokens(pre)})}));
      renderThread(); renderComposer(); scrollBottom(true);
      toast(() => tr('演示：上下文已压缩'));
      return;
    }
    const fields = {text, cwd: c.cwd || mobileManagement.cwd()};
    if (state.operationsReady) fields.opId = uid();
    const u = userMessage(c, text, fields.opId || null, true, [], []);
    const finished = c.finished;
    c.sendPending = true;
    if (c.key) fields.convKey = c.key;
    if (c.sessionId) { fields.sessionId = c.sessionId; if (c.cwd) fields.cwd = c.cwd; }
    request('send', fields, (error, ack) => {
      c.sendPending = false;
      if (error) {
        if (!u.confirmed) { u.uncertain = true; u.status = error; }
      } else {
        bindConv(c, ack.convKey); u.status = '';
        if (c.finished === finished) { beginRun(c); c.phase = tr('压缩上下文中'); }
      }
      paintDelivery(u); renderSidebar(); renderComposer();
    });
    renderThread(); renderComposer(); scrollBottom(true);
  }
  function interrupt(c) {
    if (!c?.running || c.stopPending || !canSend()) return;
    if (demo) { finishRun(c); toast(()=>(tr("演示：任务已中断"))); return; }
    const startedAt = c.startedAt;
    c.stopPending = true; renderComposer();
    request('interrupt', {convKey: c.key,...(state.operationsReady?{runId:c.runId}:{})}, error => {
      c.stopPending = false;
      if (error) toast(error);
      else if (c.startedAt === startedAt) finishRun(c);
      renderComposer();
    });
  }
  function newChat() {
    if (!canSend()) return;
    if (demo) { const c = createConv({key: 'demo-' + uid(), cwd: mobileManagement.cwd?.() || state.selectedWorkspace || state.workspace, loaded: true}); state.convs.set(c.key, c); selectConv(c); return; }
    $('#new-chat').disabled = $('#new-chat-top').disabled = true;
    const dn = $('#desk-new-chat');
    if (dn) dn.disabled = true;
    const cwd=mobileManagement.cwd(), revision=selectionRevision;
    request('new', {cwd}, (error, ack) => {
      if (error) toast(error);
      else if (ack.convKey) {
        const c = ensureConv(ack.convKey);
        c.cwd ||= cwd;
        c.loaded = true;
        if (selectionRevision === revision) selectConv(c);
        else renderSidebar();
      }
      renderHeader();
    });
  }

  function demoResponse(type, fields, reqId) {
    if (type === 'upload') return {t: 'upload_ack', reqId, id: fields.id, seq: fields.seq, ok: true, received: Math.min(fields.size, (fields.seq + 1) * 512 * 1024), ...(fields.last ? {done: true, path: '/Users/桃桃/Downloads/手机上传/演示/' + fields.name, name: fields.name} : {})};
    if (type === 'upload_cancel') return {t: 'upload_ack', reqId, id: fields.id, ok: true};
    if (type === 'readfile') {
      const path = fields.path, base = {t: 'file', reqId, path, size: 2486, mtime: Date.now()};
      if (/不存在/.test(path)) return {...base, error: '文件不存在，请检查电脑上的路径'};
      if (/\.(md|markdown)$/i.test(path)) return {...base, text: '# 小螃蟹，随时接着聊\n\n桃桃，手机上的照片和文件，现在也能交给电脑上的小螃蟹。\n\n> 演示文档：上传文件通过服务器转发，保存在你的电脑上。\n\n## 这一轮完成了什么\n\n| 功能 | 使用方式 | 状态 |\n| --- | --- | --- |\n| 照片与截图 | 点击回形针 → 照片/截图 | 可用 |\n| 任意文件 | 逐块上传到电脑 | 可用 |\n| 文件预览 | 点击对话中的路径 | 可用 |\n\n## 接着看\n\n- [上传使用说明](./上传说明.md)\n- [查看源代码](../src/app.js)\n- [打开文档目录](./)\n\n```javascript\nconst chunkSize = 512 * 1024;\nawait upload(file.slice(0, chunkSize));\n```\n\n选中这段文字，点“添加到对话”，就能带着引用继续聊。'};
      if (/\.(js|ts|css|json)$/i.test(path)) return {...base, text: '// 演示文件：逐块上传，等待电脑确认\nconst chunkSize = 512 * 1024;\nasync function upload(file) {\n  for (let offset = 0; offset < file.size; offset += chunkSize) {\n    await sendChunk(file.slice(offset, offset + chunkSize));\n  }\n}\n'};
      if (/\.(png|jpg)$/i.test(path)) return {...base, mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='};
      if (!/\.[^/]+$/.test(path)) return {...base, dir: true, entries: [{name: '文档', isDir: true}, {name: '使用说明.md', isDir: false}, {name: 'app.js', isDir: false}, {name: '截图.png', isDir: false}]};
      return {...base, binary: true};
    }
    if (type === 'schedules') return {t: 'schedules', reqId, items: []};
    if (type === 'sessions') {
      const target = fields.cwd || state.selectedWorkspace || state.workspace;
      return {t: 'sessions', reqId, cwd: target, sessions: (state.sessions || []).filter(s => s.cwd === target)};
    }
    return {t: 'ack', reqId, ok: true};
  }
  function workspaceDemo(c) {
    c.cwd = '/Users/桃桃/小螃蟹'; state.workspace = c.cwd;
    userMessage(c, '帮我整理手机上传的使用说明，再检查文件预览。', 'demo-workspace-user');
    handleEvent(c, {type: 'assistant', message: {id: 'demo-workspace-tools', content: [
      {type: 'tool_use', id: 'demo-edit', name: 'Edit', input: {file_path: 'src/app.js', old_string: 'const chunkSize = 1024 * 1024;\nawait send(file);', new_string: 'const chunkSize = 512 * 1024;\nawait uploadInChunks(file);\nawait waitForAck();'}},
      {type: 'tool_use', id: 'demo-write', name: 'Write', input: {file_path: '文档/使用说明.md', content: '# 手机上传\n\n文件上传到你的电脑，服务器只做转发。\n\n点击文件路径，就能预览内容。'}},
      {type: 'tool_use', id: 'demo-workspace-todo', name: 'TodoWrite', input: {todos: [
        {content: '整理手机上传使用说明', status: 'completed'}, {content: '补齐上传分块与回执', status: 'completed'}, {content: '检查文件预览', activeForm: '检查文件预览', status: 'in_progress'}, {content: '核对深浅色布局', status: 'pending'}, {content: '在手机上联调', status: 'pending'}]}}
    ]}});
    handleEvent(c, {type: 'user', message: {content: ['demo-edit','demo-write','demo-workspace-todo'].map(id => ({type: 'tool_result', tool_use_id: id, content: '演示：操作完成'}))}});
    handleEvent(c, {type: 'assistant', message: {id: 'demo-workspace-reply', content: [{type: 'text', text: '桃桃，上传说明已经整理好了。\n\n文件会保存在电脑的「下载 → 手机上传」里。你可以先看看 [使用说明](文档/使用说明.md)，也可以打开 `src/app.js` 检查改动。\n\n选中说明里的文字，还能直接添加到对话。'}]}});
    handleEvent(c, {type: 'result', duration_ms: 42000, num_turns: 3, usage: {output_tokens: 1280}, total_cost_usd: .012});
    for (const card of c.tools.values()) card.el.open = false;
    renderHeader(); renderSidebar(); renderThread(); renderComposer(); scrollBottom(true);
  }
  const demoFiles = ['src/', 'src/renderer/', 'src/renderer/app.js', 'src/renderer/styles.css', 'src/renderer/icons.js', 'remote/', 'remote/web/', 'remote/web/app.js', 'remote/web/style.css', 'remote/PROTOCOL.md', '文档/', '文档/使用说明.md', 'README.md', 'package.json'];
  function startDemo() {
    state.commands = [{name:'compact',desc:'压缩对话上下文，保留重要信息'}, {name:'review',desc:'审查当前项目的代码改动'}, {name:'clear',desc:'清空当前上下文，重新开始'}, {name:'help',desc:'查看可用命令与使用帮助'}];
    state.options = {
      models: [
        {id: '', name: '默认模型', desc: '跟随电脑上的设置', group: 'Claude（订阅额度）'},
        {id: 'opus', name: 'Opus', desc: '适合复杂编程和推理', group: 'Claude（订阅额度）'},
        {id: 'sonnet', name: 'Sonnet', desc: '能力与速度兼顾', group: 'Claude（订阅额度）'},
        {id: 'haiku', name: 'Haiku', desc: '轻巧快捷，适合简单任务', group: 'Claude（订阅额度）'},
        {id: 'ext:demo/外部模型', name: '外部模型', desc: '演示用的其他对话模型', group: '其他模型（单独使用）'}
      ],
      efforts: [{id: '', name: '默认', desc: '跟随电脑上的设置'}, {id: 'low', name: '低', desc: '快一点回答'}, {id: 'medium', name: '中', desc: '速度和思考兼顾'}, {id: 'high', name: '高', desc: '多想一会儿'}, {id: 'xhigh', name: '超高', desc: '适合复杂问题'}],
      perms: [{id: 'default', name: '每次询问', desc: '操作前先确认', icon: 'shield'}, {id: 'acceptEdits', name: '允许编辑', desc: '编辑文件直接做，其他操作再确认', icon: 'edit'}, {id: 'bypassPermissions', name: '完全放行', desc: '所有操作直接执行，不再逐次询问', icon: 'zap'}, {id: 'plan', name: '只做计划', desc: '先讨论方案，暂不动手', icon: 'list'}],
      current: {model: 'haiku', effort: '', permissionMode: 'bypassPermissions'}
    };
    state.mentions = [
      {token: '浏览器控制', cat: '扩展', desc: '打开网页、点击和填表', icon: 'globe'},
      {token: '电脑控制', cat: '扩展', desc: '截屏、点鼠标和敲键盘', icon: 'monitor'},
      {token: 'Cursor', cat: '助手', desc: '交给 Cursor 编码，小螃蟹来审核', icon: 'users'},
      {token: '页面设计', cat: '技能', desc: '整理页面布局和视觉细节', icon: 'sparkle'},
      {token: '代码审查', cat: '子代理', desc: '检查改动，找出遗漏', icon: 'bot'}
    ];
    showShell(); state.connected = true; state.online = true; state.synced = true;
    state.collabCount = 19; state.workDot = 'green'; state.cliVersion = '2.1.330';
    state.netguard = { status: 'OPEN', exitIp: '203.0.113.42', colo: 'DEMO', loc: '', latencyMs: 142 };
    const demoCwd = '/Users/桃桃/小螃蟹';
    state.workspace = demoCwd;
    state.workspaces = [{ cwd: demoCwd, name: '小螃蟹' }, { cwd: '/Users/桃桃/示例工作区', name: '示例工作区' }];
    state.selectedWorkspace = demoCwd;
    $('#demo-badge').hidden = false;
    const c = createConv({key: 'demo-current', title: '把小螃蟹装进口袋里', model: 'Claude Opus', cwd: demoCwd, running: true, startedAt: Date.now() - 87000, outTokens: 2846, context: 25700, contextWindow: 200000, loaded: true});
    state.convs.set(c.key, c);
    state.convs.set('demo-plan', createConv({key: 'demo-plan', title: '周末的小计划', model: 'Claude Sonnet', cwd: demoCwd, loaded: true}));
    state.sessions = [{id: 'demo-today', title: '手机截图与上传说明', cwd: demoCwd, mtime: Date.now()}, {id: 'demo-history', title: '给工作室整理一个新首页', cwd: demoCwd, mtime: Date.now() - 86400000}, {id: 'demo-earlier', title: '小螃蟹的下一步计划', cwd: demoCwd, mtime: Date.now() - 4 * 86400000}];
    mobileManagement.receiveState?.({workspaces: state.workspaces, selectedWorkspace: state.selectedWorkspace, workspace: state.workspace, sessions: state.sessions});
    state.usage = {five_hour: {pct: 28}, seven_day: {pct: 16}};
    selectConv(c);
    if (new URLSearchParams(location.search).get('scene') === 'workspace') { workspaceDemo(c); return; }
    const emit = msg => { handleEvent(c, msg); renderThread(); renderComposer(); scrollBottom(); };
    userMessage(c, '帮我把小螃蟹装进手机里吧。\n出门也能看进度，顺便请 @Cursor 帮忙检查一下。', 'demo-user');
    emit({type: 'assistant', message: {id: 'demo-intro', content: [{type: 'thinking', thinking: '先保持桌面版的配色和像素螃蟹，再为手机收好导航与输入框。把实时进度留在手边，让桃桃随时知道电脑正在做什么。'}, {type: 'text', text: '好呀，桃桃。让小螃蟹陪你出门。\n\n我已经把手机界面整理好了，正在检查连接和实时进度：'}]}});
    emit({type: 'assistant', message: {id: 'demo-bash-message', content: [{type: 'tool_use', id: 'demo-bash', name: 'Bash', input: {command: 'node --check remote/web/app.js', description: '检查手机界面脚本'}}]}});
    emit({type: 'user', message: {content: [{type: 'tool_result', tool_use_id: 'demo-bash', content: '语法检查通过，退出码 0。\n（本地演示数据）'}]}});
    emit({type: 'assistant', message: {id: 'demo-todo-message', content: [{type: 'tool_use', id: 'demo-todo', name: 'TodoWrite', input: {todos: [{content: '沿用桌面版的配色与螃蟹动画', status: 'completed'}, {content: '检查手机上的实时进度', activeForm: '检查手机上的实时进度', status: 'in_progress'}, {content: '核对权限确认与断线恢复', status: 'pending'}]}}]}});
    emit({type: 'user', message: {content: [{type: 'tool_result', tool_use_id: 'demo-todo', content: '进度已更新'}]}});
    emit({type: 'assistant', message: {id: 'demo-agent-message', content: [{type: 'tool_use', id: 'demo-agent', name: 'mcp__helpers__run_agent', input: {agent: 'cursor', model: 'cursor-grok-4.6-high-fast', task: '检查手机页面的断线重连、消息去重和 375px 窄屏布局。'}}]}});
    const streamId = 'demo-stream';
    emit({type: 'stream_event', event: {type: 'message_start', message: {id: streamId}}});
    emit({type: 'stream_event', event: {type: 'content_block_start', index: 0, content_block: {type: 'text', text: ''}}});
    const sentence = 'Cursor 正在帮我做最后一轮检查。你可以展开上面的卡片，看看它正在忙什么。';
    let index = 0;
    const timer = setInterval(() => {
      if (!c.running || index >= sentence.length) {
        clearInterval(timer);
        emit({type: 'stream_event', event: {type: 'content_block_stop', index: 0}});
        c.phase = 'Cursor · cursor-grok-4.6-high-fast 正在干活'; c.phaseLogo = 'cursor';
        renderComposer();
        return;
      }
      emit({type: 'stream_event', event: {type: 'content_block_delta', index: 0, delta: {type: 'text_delta', text: sentence[index++]}}});
    }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 10 : 65);
    setTimeout(() => {
      if (!c.running) return;
      c.permIds.add('demo-permission');
      emit({type: 'control_request', request_id: 'demo-permission', request: {subtype: 'can_use_tool', tool_name: 'Bash', input: {command: 'node --check remote/web/app.js', description: '检查手机端 JavaScript 语法'}}});
      c.phase = 'Cursor · cursor-grok-4.6-high-fast 等待确认'; c.phaseLogo = 'cursor'; renderComposer();
    }, 4500);
    renderHeader(); renderSidebar(); renderThread(); renderComposer(); scrollBottom(true);
  }

  function updateMenu() {
    const open = $('#drawer').open;
    $('#menu').setAttribute('aria-expanded', String(open));
    bindUI($('#menu'),"@aria-label",()=>(open ? tr("收起对话菜单") : tr("打开对话菜单")));
  }
  function closeMobileDrawer() { if (!wideScreen.matches) $('#drawer').close(); }
  function syncSidebar() {
    const drawer = $('#drawer');
    const usage = $('#usage'), footer = $('.drawer-footer'), settings = $('#drawer-settings'), settingsBody = $('.drawer-settings-body'), deskFoot = $('#desk-sidebar-foot');
    if (usage && footer && settings && settingsBody) {
      if (wideScreen.matches) {
        if (settings.open) settings.open = false;
        if (usage.parentNode !== footer || usage.nextElementSibling !== deskFoot) footer.insertBefore(usage, deskFoot || settings);
      } else if (usage.parentNode !== settingsBody) {
        settingsBody.prepend(usage);
      }
    }
    const netguard = $('#netguard-badge'), conn = $('#connection'), actions = $('.chat-heading .reading-actions'), jumpTop = $('#jump-top'), topbar = $('.topbar'), brand = $('.topbar .brand'), demoBadge = $('#demo-badge');
    if (netguard && conn && actions && topbar && brand) {
      if (wideScreen.matches) {
        if (netguard.parentNode !== actions) actions.insertBefore(netguard, jumpTop);
        if (conn.parentNode !== actions) actions.insertBefore(conn, jumpTop);
        if (demoBadge && demoBadge.parentNode !== actions) actions.insertBefore(demoBadge, jumpTop);
      } else {
        const menuBtn = $('#menu', topbar);
        if (conn.parentNode !== brand) brand.append(conn);
        if (demoBadge && demoBadge.parentNode !== topbar) topbar.insertBefore(demoBadge, menuBtn);
        if (netguard.parentNode !== topbar) topbar.insertBefore(netguard, demoBadge?.parentNode === topbar ? demoBadge : menuBtn);
      }
    }
    const visible = state.authenticated && wideScreen.matches && (desktopScreen.matches || !sidebarCollapsed);
    const focused = document.activeElement, inside = drawer.contains(focused);
    drawer.close();
    document.body.classList.toggle('sidebar-visible', visible);
    drawer.setAttribute('role', wideScreen.matches ? 'navigation' : 'dialog');
    bindUI($('#close-drawer'),"@aria-label",()=>(wideScreen.matches ? tr("收起侧栏") : tr("关闭菜单")));
    if (visible) drawer.show(); // 非模态侧栏，不锁住右侧聊天区的焦点。
    if (!inside && focused !== document.body) focused.focus({preventScroll: true});
    else if (!visible && inside && state.authenticated) $('#menu').focus();
    updateMenu();
    renderHeader();
  }

  document.querySelectorAll('[data-language-select]').forEach(node=>node.addEventListener('change',()=>{store.set('language',node.value);applyLanguage();}));

  // 手机菜单与权限用模态 dialog；大屏侧栏使用同一 DOM 的非模态模式。
  document.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = I[el.dataset.icon] || ''; });
  document.querySelectorAll('[data-crab]').forEach(el => { el.innerHTML = window.crab(el.dataset.crab); });
  document.querySelectorAll('[data-icon-label]').forEach(el => el.prepend(icon(el.dataset.iconLabel)));
  document.querySelectorAll('.theme-seg button, .desk-theme-switch button').forEach(el => el.addEventListener('click', () => applyTheme(el.dataset.theme)));
  $('#desk-new-chat')?.addEventListener('click', newChat);
  $('#desk-voice-chat')?.addEventListener('click', () => {
    if (canVoice()) phoneVoice.open().catch(() => toast(() => tr('语音面板暂时无法打开')));
    else if (canSend()) $('#mic')?.click();
    else toast(() => tr('请先等待电脑连接就绪'));
  });
  $('#desk-settings-btn')?.addEventListener('click', () => desktopPanels?.open('settings'));
  $('#all-workspaces-toggle')?.addEventListener('click', () => {
    const next = !(mobileManagement.getAllWorkspaces?.() || false);
    mobileManagement.setAllWorkspaces?.(next);
  });
  document.querySelectorAll('[data-desk-panel]').forEach(btn => {
    btn.addEventListener('click', () => {
      closeMobileDrawer();
      desktopPanels?.open(btn.dataset.deskPanel);
    });
  });
  const dModal = $('#desktop-modal');
  let dModalBackdropDown = false;
  dModal?.addEventListener('pointerdown', event => {
    if (event.target !== dModal) { dModalBackdropDown = false; return; }
    const r = dModal.getBoundingClientRect();
    dModalBackdropDown = event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom;
  });
  dModal?.addEventListener('click', event => {
    if (event.target === dModal && dModalBackdropDown) dModal.close();
    dModalBackdropDown = false;
  });
  const deskMore = $('#desk-more');
  if (deskMore) {
    if (window.innerHeight >= 860 && store.get('deskMoreOpen') === '1') deskMore.open = true;
    deskMore.addEventListener('toggle', () => store.set('deskMoreOpen', deskMore.open ? '1' : '0'));
  }
  $('#desk-collapse-btn')?.addEventListener('click', () => {
    if (wideScreen.matches) { sidebarCollapsed = true; syncSidebar(); }
    else $('#drawer').close();
  });
  $('#desk-expand-btn')?.addEventListener('click', () => {
    if (!wideScreen.matches) return;
    if (!desktopScreen.matches && document.body.classList.contains('preview-wide')) work.closePanel();
    sidebarCollapsed = false;
    syncSidebar();
  });
  $('[data-theme-cycle]').addEventListener('click', () => { const options = ['auto', 'light', 'dark']; applyTheme(options[(options.indexOf(store.get('theme', 'auto')) + 1) % 3]); });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(store.get('theme', 'auto')));
  applyTheme(store.get('theme', 'auto'));
  $('#show-password').addEventListener('click', () => {
    const visible = $('#password').type === 'password';
    $('#password').type = visible ? 'text' : 'password';
    bindUI($('#show-password'),"@aria-label",()=>(visible ? tr("隐藏密码") : tr("显示密码")));
    $('#show-password').setAttribute('aria-pressed', String(visible));
  });
  $('#login-form').addEventListener('submit', async event => {
    event.preventDefault();
    if ($('#login-submit').disabled) return;
    if (demo) { $('#password').value = ''; showShell(); toast(()=>(tr("本地演示，无需登录"))); return; }
    $('#login-submit').disabled = true; $('#login-error').textContent = '';
    try {
      const response = await api('login', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({password: $('#password').value})});
      if (!response.ok) {
        let reason='';try{const body=await response.json();if(typeof body.error==='string')reason=body.error.slice(0,500);}catch{}
        bindUI($('#login-error'),"textContent",()=>(reason?messageUI(reason):response.status === 429 ? tr("尝试次数较多，请一分钟后再试。") : response.status === 401 ? tr("密码不对，再检查一下吧。") : tr("暂时无法连接，请稍后再试。")));
      } else {
        $('#password').value = '';
        showShell(); reconnectAttempt = 0; connect();
      }
    } catch { bindUI($('#login-error'),"textContent",()=>(tr("连接失败，请检查网络后重试。"))); }
    finally { $('#login-submit').disabled = false; }
  });
  $('#menu').addEventListener('click', () => {
    closeOptions(); hideMentions(); stopVoice();
    renderSidebar();
    if (wideScreen.matches) { sidebarCollapsed = !sidebarCollapsed; syncSidebar(); }
    else { $('#message').blur(); $('#drawer').showModal(); updateMenu(); }
  });
  $('#close-drawer').addEventListener('click', () => { if (wideScreen.matches) { sidebarCollapsed = true; syncSidebar(); } else $('#drawer').close(); });
  $('#drawer').addEventListener('close', updateMenu);
  wideScreen.addEventListener('change', syncSidebar);
  desktopScreen.addEventListener('change', syncSidebar);
  $('#drawer').addEventListener('click', event => { if (event.target === $('#drawer') && event.clientX > $('#drawer').getBoundingClientRect().right) $('#drawer').close(); });
  $('#new-chat').addEventListener('click', newChat); $('#new-chat-top').addEventListener('click', newChat);
  $('#composer').addEventListener('submit', sendMessage);
  $('#btn-compact').addEventListener('click', compactConversation);
  $('#message').addEventListener('input', event => {
    stopVoice();
    if (state.active) state.active.draft = $('#message').value;
    autoHeight(); renderComposer();
    if (event.isComposing || composing) hideMentions(); else updateMentions();
  });
  $('#message').addEventListener('compositionstart', () => { composing = true; stopVoice(); hideMentions(); });
  $('#message').addEventListener('compositionend', () => { composing = false; updateMentions(); });
  $('#message').addEventListener('click', updateMentions);
  $('#message').addEventListener('keyup', event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) updateMentions(); });
  $('#message').addEventListener('blur', () => setTimeout(() => { if (!$('#mention-popup').contains(document.activeElement) && document.activeElement !== $('#message')) hideMentions(); }, 120));
  $('#message').addEventListener('keydown', event => {
    if (event.isComposing || composing || event.keyCode === 229) return;
    if (mentionPopup) {
      const p = mentionPopup;
      if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault();
        if (!p.items.length) return;
        p.index = (p.index + (event.key === 'ArrowDown' ? 1 : -1) + p.items.length) % p.items.length;
        const box = $('#mention-popup');
        box.querySelectorAll('[role="option"]').forEach((el, i) => { el.classList.toggle('selected', i === p.index); el.setAttribute('aria-selected', String(i === p.index)); });
        $('#message').setAttribute('aria-activedescendant', 'mention-' + p.index);
        $('#mention-' + p.index)?.scrollIntoView({block: 'nearest'});
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault(); if (!event.repeat) pickMention(p.index); return;
      }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); hideMentions(); return; }
    }
    if (event.key !== 'Enter' || !physicalKeyboard.matches || event.shiftKey) return;
    event.preventDefault();
    if (!event.repeat && (!state.active?.running || $('#message').value.trim())) sendMessage(event);
  });
  document.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
      const k = event.key.toLowerCase();
      if (!document.querySelector('dialog[open]:not(#drawer)')) {
        if (k === 'k' && state.authenticated) {
          event.preventDefault();
          if (wideScreen.matches && sidebarCollapsed && !desktopScreen.matches) { sidebarCollapsed = false; syncSidebar(); }
          else if (!wideScreen.matches && !$('#drawer').open) { renderSidebar(); $('#drawer').showModal(); updateMenu(); }
          $('#session-search')?.focus(); $('#session-search')?.select();
          return;
        }
        if (k === 'n' && state.authenticated && canSend()) { event.preventDefault(); newChat(); return; }
      }
    }
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || composing || event.keyCode === 229 || event.repeat) return;
    if ($('#desktop-modal')?.open) { event.preventDefault(); $('#desktop-modal').close(); return; }
    if (optionKind) { event.preventDefault(); closeOptions(); return; }
    if (mentionPopup) { event.preventDefault(); hideMentions(); return; }
    if ($('#permission-dialog').open || $('#management-dialog').open || (!wideScreen.matches && $('#drawer').open)) return;
    if (!$('#preview-panel').hidden) { event.preventDefault(); work.closePanel(); return; }
    if ($('#group-chat-view').open) {
      if (groupChat.escape()) event.preventDefault();
      return;
    }
    if (voiceSession) { event.preventDefault(); stopVoice(); return; }
    if (state.active?.running) { event.preventDefault(); interrupt(state.active); }
  });
  for (const [kind, [, , , id]] of Object.entries(optionKinds)) $('#' + id).addEventListener('click', () => openOptions(kind));
  $('#option-close').addEventListener('click', closeOptions);
  $('#option-menu').addEventListener('cancel', event => { event.preventDefault(); closeOptions(); });
  $('#option-menu').addEventListener('click', event => {
    if (event.target !== $('#option-menu')) return;
    const r = event.target.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) closeOptions();
  });
  $('#option-items').addEventListener('keydown', event => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...$('#option-items').querySelectorAll('button')];
    const i = buttons.indexOf(document.activeElement), n = buttons.length;
    buttons[event.key === 'Home' ? 0 : event.key === 'End' ? n - 1 : (i + (event.key === 'ArrowDown' ? 1 : -1) + n) % n]?.focus();
  });
  document.addEventListener('pointerdown', event => { if (!$('#mention-popup').contains(event.target) && event.target !== $('#message')) hideMentions(); });
  $('#message').addEventListener('paste', event => {
    const files = [...(event.clipboardData?.items || [])].filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
    if (!files.length) return;
    event.preventDefault(); addDroppedFiles(files);
    const text = event.clipboardData.getData('text/plain');
    if (text) { const input = $('#message'); input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end'); input.dispatchEvent(new Event('input')); }
  });
  window.addEventListener('dragenter', event => {
    if ($('#shell').hidden || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault(); dragDepth++; $('#drop-overlay').hidden = false;
  });
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#drop-overlay').hidden = true; });
  window.addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); });
  window.addEventListener('drop', event => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault(); dragDepth = 0; $('#drop-overlay').hidden = true;
    if (!$('#shell').hidden) addDroppedFiles([...event.dataTransfer.files]);
  });
  function addDroppedFiles(files) { addImages(files.filter(f => f.type.startsWith('image/'))); work.addFiles(files.filter(f => !f.type.startsWith('image/'))); }
  $('#session-search').addEventListener('input', renderSidebar);
  $('#mic').addEventListener('click', toggleVoice);
  physicalKeyboard.addEventListener('change', renderComposer);
  $('#live-stop').addEventListener('click', () => interrupt(state.active));
  $('#chat-scroll').addEventListener('scroll', () => {
    const el = $('#chat-scroll'); followBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    $('#jump-bottom').hidden = followBottom;
  }, {passive: true});
  $('#jump-bottom').addEventListener('click', () => scrollBottom(true));
  $('#permission-reminder').addEventListener('click', () => { const c = state.active; const p = visiblePermissions(c)[0]; if (p) showPermission(c, p); else toast(()=>(tr("这次操作的详情还未收到，请在电脑上确认。"))); });
  $('#permission-later').addEventListener('click', dismissPermission);
  $('#permission-dialog').addEventListener('cancel', event => { event.preventDefault(); dismissPermission(); });
  $('#allow').addEventListener('click', () => answerPermission(true)); $('#deny').addEventListener('click', () => answerPermission(false));
  const passDialog=$('#pass-dialog'),passForm=$('#pass-form');
  $('#change-pass').onclick=()=>passDialog.showModal();
  $('#pass-cancel').onclick=()=>passDialog.close();
  passDialog.onclose=()=>passForm.reset();
  passForm.onsubmit=async e=>{
    e.preventDefault();
    const button=passForm.querySelector('[type=submit]');if(button.disabled)return;
    button.disabled=true;
    try{
      const r=await api('change-password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(passForm)))});
      if(r.ok||r.status===401){passDialog.close();location.reload();return;}
      $('#pass-note').textContent=r.status===429?tr('尝试太频繁，请一分钟后再试'):tr('请检查原密码，新密码须不同且为 8 至 128 位');
    }catch{$('#pass-note').textContent=tr('连接失败，请稍后重试');}
    finally{button.disabled=false;}
  };
  $('#logout').addEventListener('click', async () => {
    if (demo) { dismissPermission(); state.authenticated = false; syncSidebar(); $('#shell').hidden = true; $('#login').hidden = false; return; }
    $('#logout').disabled = true;
    try {
      const response = await api('logout', {method: 'POST'});
      if (!response.ok && response.status !== 401) throw new Error('logout');
      showLogin(); state.convs.clear(); state.active = null; state.sessions = []; state.usage = null; state.providerQuotas = {}; providerQueries.clear(); store.set('active', ''); store.set('activeSession', ''); $('#thread').replaceChildren(); $('#message').value = '';
    } catch { toast(()=>(tr("退出失败，请检查网络后重试"))); }
    finally { $('#logout').disabled = false; }
  });
  // 手机提醒（Web Push）：服务器出问题、或网页没开着时任务完成，都会推送到手机。
  // iPhone 必须先「添加到主屏幕」，再从主屏幕打开才能开启；http 地址也不行，要用 https。
  const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && window.isSecureContext;
  const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  async function pushRegistration() {
    return navigator.serviceWorker.register(basePath+'sw.js', {scope: basePath});
  }
  async function paintPush() {
    const btn = $('#push-toggle'), st = $('#push-state'), test = $('#push-test');
    let on = false, text;
    if (demo) text = tr('演示模式不可用');
    else if (!window.isSecureContext) text = tr('请用 https 地址打开才能开启');
    else if (!pushSupported()) text = isIOS() && !isStandalone() ? tr('先「添加到主屏幕」，再从主屏幕打开') : tr('这个浏览器不支持推送');
    else if (Notification.permission === 'denied') text = tr('通知被关闭了，请到系统设置里允许');
    else {
      try { const reg = await navigator.serviceWorker.getRegistration(basePath); on = !!(reg && await reg.pushManager.getSubscription()); } catch { bindUI(st,"textContent",()=>(tr("提醒状态读取失败，请重试"))); return; }
      text = on ? tr('已开启 · 服务器出问题或任务完成会通知你') : tr('未开启 · 点一下开启');
    }
    btn.classList.toggle('on', on); bindUI(st,'textContent',()=>tr(text)); test.hidden = !on;
  }
  async function togglePush() {
    if (demo || !pushSupported()) { await paintPush(); toast($('#push-state').textContent); return; }
    const btn = $('#push-toggle'); btn.disabled = true;
    try {
      const reg = await pushRegistration(); await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        const response = await api('push/unsubscribe', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({endpoint: existing.endpoint})});
        if (!response.ok) throw new Error('服务器退订失败，请重试');
        if (!await existing.unsubscribe()) throw new Error('手机退订失败，请重试');
        toast(()=>(tr("手机提醒已关闭")));
      } else {
        if (await Notification.requestPermission() !== 'granted') throw new Error('没有允许通知');
        const keyRes = await api('push/key');
        if (!keyRes.ok) throw new Error('无法读取推送配置，请重试');
        const {key} = await keyRes.json();
        if (!key) throw new Error('服务器还没准备好推送');
        const sub = await reg.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))});
        try {
          const r = await api('push/subscribe', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({subscription: sub.toJSON(), label: (isIOS() ? 'iPhone/iPad' : navigator.platform || '') + ' ' + new Date().toLocaleDateString()})});
          if (!r.ok) throw new Error('服务器没有保存成功，请重新设置提醒');
        } catch (error) {
          await sub.unsubscribe().catch(() => false);
          throw error;
        }
        toast(()=>(tr("手机提醒已开启，可以点「测试」试一下")));
      }
    } catch (e) { toast(()=>(tr("提醒设置失败：") + (e.message || e))); }
    finally { btn.disabled = false; await paintPush(); }
  }
  $('#push-toggle').addEventListener('click', togglePush);
  $('#push-test').addEventListener('click', async () => {
    try { const r = await (await api('push/test', {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'})).json(); toast(()=>(r.sent ? tr("已发出测试提醒，锁屏看看有没有收到") : tr("发送失败，请关掉再重新开启提醒"))); }
    catch { toast(()=>(tr("发送失败，请检查网络"))); }
  });
  paintPush();
  window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); installPrompt = event; });
  $('#install-help').addEventListener('click', async () => {
    if (installPrompt) {
      try { await installPrompt.prompt(); installPrompt = null; }
      catch (error) { toast(()=>(tr("安装提示未能打开：") + (error.message || error))); }
    }
    else { closeMobileDrawer(); toast(()=>(matchMedia('(display-mode: standalone)').matches || navigator.standalone ? tr("小螃蟹已经在主屏幕里啦") : tr("在浏览器的分享菜单中，选择“添加到主屏幕”"))); }
  });
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, unlockAudio, {capture: true, passive: true});
  window.visualViewport?.addEventListener('resize', viewport);
  window.visualViewport?.addEventListener('scroll', viewport);
  window.addEventListener('resize', viewport);
  // 启动、切回前台、转屏、收起键盘后，等系统动画结束再量几次，避免卡在半屏。
  const remeasure = () => { viewport(); for (const ms of [60, 300, 800]) setTimeout(viewport, ms); };
  window.addEventListener('pageshow', remeasure);
  window.addEventListener('orientationchange', remeasure);
  window.addEventListener('focus', remeasure);
  document.addEventListener('focusout', remeasure);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) remeasure(); });
  remeasure();
  $('#shell').addEventListener('transitionend', event => { if (event.propertyName === 'left') { autoHeight(); positionPopups(); scrollBottom(); } });
  window.addEventListener('offline', () => {
    if (demo) return;
    state.connected = false; state.online = false; state.synced = false; work.disconnected(tr('网络已断开，请重试')); socket?.close();
    renderHeader(); renderComposer(); renderPermissions(false);
  });
  async function wakeResync(forceReconnect = false) {
    if (demo || !state.authenticated) return;
    const now = Date.now();
    if (!forceReconnect && (wakeInFlight || now - lastWakeAt < 1200)) return;
    wakeInFlight = true;
    lastWakeAt = now;
    needsResync = true;
    try {
      const ok = await verifySession();
      if (ok === false || !state.authenticated) return;
      const stale = forceReconnect || !socket || socket.readyState !== WebSocket.OPEN || !canSend() || (lastServerPacketAt && Date.now() - lastServerPacketAt > 12000);
      if (stale) {
        if (socket) {
          socketGeneration++;
          try { socket.close(); } catch {}
          socket = null;
          state.connected = false; state.online = false; state.synced = false;
          failPending(tr('已恢复页面，请核对操作是否完成'));
        }
        reconnectAttempt = 0;
        renderHeader(); renderComposer(); renderPermissions(false);
        if (ok === null) scheduleReconnect();
        else connect();
      } else {
        maybeResyncActive();
      }
    } finally {
      wakeInFlight = false;
    }
  }
  window.addEventListener('online', () => { wakeResync(true); });
  window.addEventListener('pageshow', (event) => { if (event.persisted) wakeResync(true); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wakeResync(true); });
  $('#connection')?.addEventListener('click', () => {
    if (demo || !state.authenticated) return;
    toast(() => tr('正在同步对话…'));
    if (canSend() && state.active && (state.active.key || state.active.sessionId) && lastServerPacketAt && Date.now() - lastServerPacketAt <= 12000) {
      openConv(state.active);
    } else {
      wakeResync(true);
    }
  });
  setInterval(() => {
    if (!document.hidden) {
      updateStatus(); updateComposerActivity();
      if (!demo && state.authenticated && socket?.readyState === WebSocket.OPEN && state.connected && state.online && lastServerPacketAt > 0 && Date.now() - lastServerPacketAt > 30000) {
        wakeResync(true);
      }
    }
  }, 1000);
  setInterval(() => { if (!document.hidden) refreshProviderQuota(); }, 60000);
  viewport();
  if (demo) startDemo();
  else (async () => {
    const ok = await verifySession();
    if (ok) { showShell(); connect(); }
    else showLogin(ok === null ? tr('暂时连不上服务器，请检查网络。') : '');
  })();
})();
