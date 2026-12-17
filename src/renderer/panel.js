/* 右侧工作面板：标签、文件、审查、浏览器与终端。由 app.js 注入现有界面工具。 */
(() => {
  'use strict';
  const tr=(key,params={})=>{key=String(readUI(key));return window.UII18n?.t(key,params) ?? key.replace(/\{(\w+)\}/g,(m,k)=>Object.hasOwn(params,k)?String(params[k]):m);};
  const messageUI=value=>window.UII18n?.message?.(readUI(value)) ?? String(readUI(value));
  const readUI=value=>{while(typeof value==='function')value=value();return value??'';};
  const bindUI=(node,property,read)=>window.UII18n ? window.UII18n.bind(node,property,read) : (property.startsWith('@')?node.setAttribute(property.slice(1),readUI(read)):node[property]=readUI(read));

  // UI event boundary; file reads report errors in their own panel below.
  function uiAction(action) {
    return function (...args) {
      try { return Promise.resolve(action.apply(this, args)).catch((error) => host.toast(error.message || String(error))); }
      catch (error) { host.toast(error.message || String(error)); }
    };
  }
  const listen = (target, event, action, options) => target.addEventListener(event, uiAction(action), options);
  const readError = (error) => ({ error: error.message || String(error) });
  const TYPES = { files: ['文件', 'folder'], review: ['审查', 'gitPr'], terminal: ['终端', 'terminal'], browser: ['浏览器', 'globe'],delegation:['派活','users'] };
  const lines = (s) => String(s || '').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').filter((_, i, a) => a.length > 1 || a[0] !== '');
  const basename = (p) => p.split('/').pop();
  const absolute = (p, cwd) => {
    if (typeof p !== 'string' || !p.trim()) return '';
    const parts = (p.startsWith('/') ? p : cwd + '/' + p).split('/');
    const out = [];
    for (const part of parts) { if (part === '..') out.pop(); else if (part && part !== '.') out.push(part); }
    return '/' + out.join('/');
  };
  function edits(card) {
    const inp = card.input || {};
    if (card.name === 'MultiEdit') return Array.isArray(inp.edits) ? inp.edits : [];
    if (card.name === 'Write') return [{ old_string: '', new_string: inp.content || '' }];
    if (card.name === 'NotebookEdit') return [{ old_string: '', new_string: inp.new_source || '' }];
    return [inp];
  }
  function getChanges(conv, turn = null, pending = false) {
    const files = new Map();
    for (const card of conv?.tools?.values() || []) {
      if (!['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(card.name) || !card.input || card.state === 'error') continue;
      if (card.state === 'done' && card.panelConfirmed === false) continue;
      if (!pending && card.state !== 'done') continue;
      if (turn && card.turn !== turn) continue;
      const path = absolute(card.input.file_path || card.input.notebook_path, conv.cwd);
      if (!path) continue;
      if (!files.has(path)) files.set(path, { path, count: 0, add: 0, del: 0, cards: [] });
      const file = files.get(path);
      file.count++;
      file.cards.push(card);
      for (const e of edits(card)) { file.add += lines(e.new_string).length; file.del += lines(e.old_string).length; }
    }
    if(!turn)for(const diff of conv?.delegationDiffs||[]){
      if(typeof diff.path!=='string'||typeof diff.before!=='string'||typeof diff.after!=='string')continue;
      const p=absolute(diff.path,conv.cwd);if(!p.startsWith(conv.cwd+'/'))continue;
      const card={name:'Edit',state:'done',input:{file_path:p,old_string:diff.before,new_string:diff.after},conv};
      files.set(p,{path:p,count:1,add:lines(diff.after).length,del:lines(diff.before).length,cards:[card]});
    }
    return [...files.values()];
  }
  function browserURL(value) {
    let text = String(value || '').trim();
    if (!text) return 'about:blank';
    if (/^(localhost|127\.0\.0\.1|\[::1\]|[\w.-]+\.[\w.-]+:\d+)(?::\d+)?(?:\/|$)/i.test(text)) text = 'http://' + text;
    else if (!/^[a-z][\w+.-]*:/i.test(text)) {
      if (/^[^\s/]+\.[^\s/]+(?::\d+)?(?:\/[^\s]*)?$/.test(text)) text = 'https://' + text;
      else return 'https://www.google.com/search?q=' + encodeURIComponent(text);
    }
    try { const u = new URL(text); return ['http:', 'https:', 'file:', 'about:'].includes(u.protocol) ? u.href : null; } catch { return null; }
  }

  let host, h, $, I, root, body, tabbar, picker, toggleButton, maximizeButton, quoteButton;
  let opened = false, maximized = false, width = 460, active = null, serial = 0, reviewTimer;
  let pointerStart, draggedSelection = false;
  let tabs = [], currentOwner = null;
  const conversations = new Map(), defaultConversation = Symbol('panel-default');
  const MAX_BROWSER_TABS = 6;
  const pathCache = new Map();
  const icon = (name) => h('span', { class: 'i', html: I[name] || '' });
  const button = (name, title, fn) => h('button', { class: 'icon-btn', title:()=>messageUI(title), 'aria-label': ()=>messageUI(title), html: I[name], onclick: fn });
  const cwd = () => host.activeConv()?.cwd || host.workspace();
  const save = (patch) => host.setConfig(patch).catch(() => host.toast(()=>tr('面板设置保存失败，请稍后重试')));
  const note = (text) => h('div', { class: 'panel-note', text:()=>messageUI(text) });
  const stat = (files) => ({ add: files.reduce((n, f) => n + f.add, 0), del: files.reduce((n, f) => n + f.del, 0) });
  const numbers = (s) => h('span', { class: 'panel-diffstat' }, h('span', { class: 'add', text: ()=>('+' + s.add) }), h('span', { class: 'del', text: ()=>('-' + s.del) }));

  function ownerFor(conversation, workspace, create = true) {
    const selected = host.activeConv();
    const conv = conversation && typeof conversation === 'object' ? conversation
      : selected && selected.key === conversation ? selected : null;
    const key = conv ? conv.key || conv : conversation ?? defaultConversation;
    let owner = conversations.get(key);
    if (!owner && create) {
      owner = { key, conv, cwd: workspace || conv?.cwd || cwd(), tabs: [], active: null, fileOpenRequest: 0, phoneRevision:0 };
      conversations.set(key, owner);
    }
    if (owner && conv) owner.conv = conv;
    if (owner && (workspace || conv?.cwd)) owner.cwd = workspace || conv.cwd;
    return owner;
  }
  function ensureCurrent() {
    if (!currentOwner) {
      currentOwner = ownerFor(host.activeConv());
      tabs = currentOwner.tabs;
    }
    return currentOwner;
  }
  const allTabs = () => [...conversations.values()].flatMap((owner) => owner.tabs);
  const tabConversation = (tab) => tab.sourceConversation || (tab.owner ? tab.owner.conv : host.activeConv());

  const MIN_CHAT = 300;
  const MIN_PANEL = 280;
  let sidebarHiddenByPanel = false;
  let autoSidebar = false; // 只在打开面板、拖窗口大小时自动收侧栏；手动展开的侧栏不去抢
  function init(helpers) {
    host = helpers; ({ h, $, I } = helpers);
    const config = host.cfg();
    width = Number.isFinite(config.panelWidth) ? config.panelWidth : 460;
    const layout = h('div', { id: 'conversation-layout' });
    const conversation = h('div', { id: 'conversation-main' });
    for (const id of ['viewport', 'composer-wrap', 'drop-overlay']) conversation.append($('#' + id));
    tabbar = h('div', { class: 'panel-tabs', role: 'tablist', 'aria-label': ()=>(tr("侧边面板标签")) });
    listen(tabbar, 'keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) || !tabs.length) return;
      e.preventDefault();
      const i = tabs.indexOf(active);
      select(tabs[e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length]);
      active.selectButton.focus();
    });
    body = h('div', { class: 'panel-body' });
    const resizer = h('div', { class: 'panel-resizer', role: 'separator', tabindex: '0', 'aria-label': ()=>(tr("调整面板宽度")), 'aria-orientation': 'vertical' });
    root = h('aside', { id: 'side-panel', class: 'hidden', 'aria-label': ()=>(tr("侧边面板")) }, resizer, body);
    layout.append(conversation, root);
    $('#main').append(layout);
    toggleButton = button('panelRight', "切换面板 ⌥⌘B", () => host.runAppAction?host.runAppAction('panel.toggle',{},()=>toggle()):toggle());
    toggleButton.id = 'btn-panel';
    toggleButton.setAttribute('aria-controls', 'side-panel');
    maximizeButton = button('maximize', "放大面板", () => maximize());
    maximizeButton.id = 'btn-panel-maximize';
    $('#topbar').append(h('div', { class: 'panel-head no-drag' }, tabbar,
      button('plus', "打开标签页", () => { toggle(true); select(null); }), maximizeButton, toggleButton));
    const conversationActions = button('more', "对话操作", (e) => host.openMenu(e.currentTarget,
      [...$('.top-actions').children].filter((el) => el !== conversationActions && !el.classList.contains('hidden'))
        .map((el) => ({ label: el.title, onClick: () => el.click() })), { alignRight: true }));
    conversationActions.id = 'btn-conversation-actions';
    $('.top-actions').append(conversationActions);
    tabbar.addEventListener('wheel', (e) => {
      if (tabbar.scrollWidth <= tabbar.clientWidth || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      e.preventDefault(); tabbar.scrollLeft += e.deltaY;
    }, { passive: false });
    picker = h('div', { class: 'panel-picker' }, h('h2', { text: ()=>(tr("打开标签页")) }), h('p', { text: ()=>(tr("选择要在侧边面板中打开的标签。")) }),
      h('div', { class: 'panel-options' }, Object.entries(TYPES).filter(([type])=>type!=='delegation').map(([type, [label, ic]]) => h('button', { class: 'panel-option', 'data-panel-type': type, onclick: () => addTab(type) }, icon(ic), h('span', { text: ()=>tr(label) }), icon('chevronRight')))));
    body.append(picker);
    resizer.addEventListener('pointerdown', (e) => {
      e.preventDefault(); resizer.setPointerCapture(e.pointerId); document.body.classList.add('panel-dragging');
      const right = $('#main').getBoundingClientRect().right;
      const move = (ev) => { width = right - ev.clientX; fit(); };
      const up = () => {
        resizer.removeEventListener('pointermove', move); resizer.removeEventListener('pointerup', up); resizer.removeEventListener('pointercancel', up);
        document.body.classList.remove('panel-dragging'); save({ panelWidth: root.getBoundingClientRect().width });
      };
      resizer.addEventListener('pointermove', move); resizer.addEventListener('pointerup', up); resizer.addEventListener('pointercancel', up);
    });
    resizer.addEventListener('dblclick', () => { width = 460; fit(); save({ panelWidth: width }); });
    bindUI(resizer,"title",()=>(tr("拖动调整宽度，双击恢复默认")));
    listen(resizer, 'keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault(); width += e.key === 'ArrowLeft' ? 20 : -20; fit(); save({ panelWidth: width });
    });
    new ResizeObserver(fit).observe($('#main'));
    window.addEventListener('resize', () => { autoSidebar = true; fit(); });
    // 桃桃手动开关侧栏后，以桃桃的选择为准，关面板时不再自动还原
    for (const id of ['btn-collapse', 'btn-expand']) $('#' + id)?.addEventListener('click', () => { sidebarHiddenByPanel = false; });
    window.api.onMenu('panel', () => host.runAppAction?host.runAppAction('panel.toggle',{},()=>toggle()):toggle());
    window.api.onPanelNavigate(({ guestId, url }) => {
      const tab = allTabs().find((t) => t.guestId === guestId);
      if (tab) { if (tab.owner === currentOwner) { toggle(true); select(tab); } navigate(tab, url); }
    });
    window.api.onTerminal(terminalEvent);
    // 捕获阶段接管链接，防止 Electron 把普通点击直接交给系统浏览器。
    listen(document, 'click', followLink, true);
    document.addEventListener('pointerdown', (e) => { pointerStart = [e.clientX, e.clientY]; draggedSelection = false; }, true);
    document.addEventListener('pointerup', (e) => {
      draggedSelection = !!pointerStart && Math.hypot(e.clientX - pointerStart[0], e.clientY - pointerStart[1]) > 5 && !!window.getSelection()?.toString().trim();
    }, true);
    initQuoteSelection();
    listen(root, 'keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault(); quoteButton.classList.add('hidden');
        if (!$('#menu').classList.contains('hidden')) host.closeMenu();
      }
      e.stopPropagation();
    });
    // App startup creates the first conversation after Panel.init. Do not allocate
    // an ownerless webview that would become hidden and unreachable afterwards.
    if (host.activeConv() && config.panelTab!=='delegation' && TYPES[config.panelTab]) addTab(config.panelTab, false);
    toggle(!!config.panelOpen, false);
  }
  function fit() {
    if (!root) return;
    const available = $('#main').clientWidth;
    // 像 Codex 一样始终左右分栏，从不盖住对话：
    // 放不下时先自动收起左侧栏（关面板或窗口变宽后再还原），还不够就两边按比例缩小
    const sidebarShown = !document.body.classList.contains('sidebar-hidden');
    if (autoSidebar && opened && !maximized && sidebarShown && available < MIN_CHAT + MIN_PANEL) {
      autoSidebar = false;
      document.body.classList.add('sidebar-hidden'); sidebarHiddenByPanel = true;
      return; // 侧栏收起后 #main 变宽，ResizeObserver 会再调一次
    }
    autoSidebar = false;
    const sidebarW = $('#sidebar')?.getBoundingClientRect().width || 0;
    if (sidebarHiddenByPanel && !sidebarShown && (!opened || maximized || available - sidebarW >= MIN_CHAT + MIN_PANEL + 40)) {
      document.body.classList.remove('sidebar-hidden'); sidebarHiddenByPanel = false;
      return;
    }
    // 侧栏是手动展开的又放不下：侧栏也让一点（按窗口宽度判断，避免来回抖动）
    const fullSidebar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')) || 272;
    document.body.classList.toggle('panel-tight', opened && !maximized && sidebarShown && window.innerWidth < fullSidebar + MIN_CHAT + MIN_PANEL);
    const tight = available < MIN_CHAT + MIN_PANEL;
    const min = tight ? Math.round(available * .5) : MIN_PANEL;
    const max = tight ? min : Math.min(available * .75, available - MIN_CHAT);
    const fittedWidth = Math.min(max, Math.max(min, width));
    root.style.width = (maximized ? available : fittedWidth) + 'px';
    $('#main').style.setProperty('--panel-width', fittedWidth + 'px');
    root.querySelector('.panel-resizer').setAttribute('aria-valuenow', Math.round(fittedWidth));
    root.querySelector('.panel-resizer').setAttribute('aria-valuemin', MIN_PANEL);
    root.querySelector('.panel-resizer').setAttribute('aria-valuemax', Math.round(max));
    if (opened) requestAnimationFrame(() => tabbar.querySelector('.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  }
  function toggle(value = !opened, persist = true) {
    if (!root) return;
    if(value!==opened&&currentOwner)currentOwner.phoneRevision++;
    opened = value; root.classList.toggle('hidden', !opened); autoSidebar = opened;
    document.body.classList.toggle('panel-open', opened);
    document.body.classList.toggle('panel-maximized', opened && maximized);
    toggleButton.classList.toggle('active', opened); toggleButton.setAttribute('aria-expanded', String(opened));
    fit(); if (persist) save({ panelOpen: opened });
    if (opened && active?.type === 'review') renderReview(active);
    if (!opened && root.contains(document.activeElement)) toggleButton.focus();
  }
  function maximize(value = !maximized) {
    maximized = value;
    maximizeButton.innerHTML = I[maximized ? 'restore' : 'maximize'];
    bindUI(maximizeButton,"title",()=>(maximized ? tr("还原面板") : tr("放大面板")));
    maximizeButton.setAttribute('aria-label', maximizeButton.title);
    maximizeButton.setAttribute('aria-pressed', String(maximized));
    toggle(true);
  }
  function drawTabs() {
    const restoreFocus = tabbar.contains(document.activeElement);
    tabbar.replaceChildren();
    for (const tab of tabs) {
      const label = () => tab.type === 'files' && tab.path ? basename(tab.path) || '/' : tab.title || tr(TYPES[tab.type][0]);
      const ic = tab.type === 'files' && tab.path && !tab.isDir ? 'file' : TYPES[tab.type][1];
      const el = h('div', { class: 'panel-tab' + (tab === active ? ' selected' : '') },
        h('button', { class: 'panel-tab-select', role: 'tab', tabindex: tab === active ? '0' : '-1', 'aria-selected': String(tab === active), 'aria-controls': tab.id, title: ()=>(tab.path || label()), onclick: () => { toggle(true); select(tab); } }, icon(ic), h('span', { text: label })),
        button('x', ()=>tr('关闭') + label() + tr('标签'), () => closeTab(tab)));
      tab.selectButton = el.querySelector('.panel-tab-select');
      tabbar.append(el);
    }
    if (restoreFocus) (active?.selectButton || tabbar.nextElementSibling).focus();
    tabbar.querySelector('.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function select(tab, persist = true) {
    const owner = tab?.owner || ensureCurrent();
    owner.phoneRevision++;
    owner.active = tab;
    // A delayed operation may finish in a hidden conversation. Keep it hidden.
    if (owner !== currentOwner) { tab?.el.classList.add('hidden'); return; }
    host.closeMenu();
    quoteButton?.classList.add('hidden');
    active = tab;
    for (const t of allTabs()) t.el.classList.toggle('hidden', t !== active);
    picker.classList.toggle('hidden', !!tab);
    drawTabs();
    if (persist) save({ panelTab: tab?.type==='delegation'?'':tab?.type||'' });
    if (tab?.type === 'review') renderReview(tab);
    if (tab?.type === 'files') updateFileChanges(tab);
    if(tab?.type==='delegation')mountDelegation(tab);
  }
  function addTab(type, persist = true, owner = ensureCurrent()) {
    if (owner.disposed || owner.closing) return null;
    if (type === 'browser' && allTabs().filter((tab) => tab.type === 'browser').length >= MAX_BROWSER_TABS) {
      host.toast(tr('最多同时保留 ') + MAX_BROWSER_TABS + tr(' 个网页，请先关闭不需要的浏览器标签后再打开。'));
      return null;
    }
    const tab = { id: 'panel-tab-' + (++serial), type, owner, cwd: owner.cwd, workspace: owner.cwd, el: h('section', { class: 'panel-content hidden', role: 'tabpanel' }) };
    tab.el.id = tab.id; owner.tabs.push(tab); body.append(tab.el);
    if (type === 'browser') createBrowser(tab);
    else if (type === 'files') createFiles(tab);
    else if (type === 'terminal') createTerminal(tab);
    select(tab, persist); if (persist && owner === currentOwner) toggle(true);
    return tab;
  }
  function openTab(type, conversation) {
    if(type==='delegation')return null;
    const owner = conversation == null ? ensureCurrent() : ownerFor(conversation);
    if (owner.disposed || owner.closing) return null;
    const tab = (owner.active?.type === type ? owner.active : owner.tabs.find((t) => t.type === type)) || addTab(type, true, owner);
    if (tab) { select(tab); if (owner === currentOwner) toggle(true); }
    return tab;
  }
  function closeTab(tab) {
    if (tab.disposed) return;
    const owner = tab.owner || ensureCurrent();
    if (tab.type === 'files') owner.fileOpenRequest++;
    tab.disposed = true; tab.request = (tab.request || 0) + 1;
    if(tab.type==='delegation'){tab.observer?.disconnect();host.parkConversation?.(tab.child);}
    clearTimeout(tab.searchTimer);
    if (tab.running) uiAction(() => stopTerminal(tab))();
    const index = owner.tabs.indexOf(tab);
    if (index >= 0) owner.tabs.splice(index, 1);
    tab.el.remove();
    if (owner.active === tab) owner.active = owner.tabs[Math.min(index, owner.tabs.length - 1)] || null;
    if (owner === currentOwner) { if (active === tab) select(owner.active); else drawTabs(); }
  }

  function mountDelegation(tab) {
    if(!tab.child||tab.disposed)return;
    if(host.activeConv()?.key===tab.child.key){host.parkConversation?.(tab.child);tab.stream.replaceChildren(note("这个派活对话正在主区域显示。"));return;}
    if(tab.child.thread.parentElement!==tab.stream){tab.child.thread.remove();tab.stream.replaceChildren(tab.child.thread);}
    tab.child.thread.classList.remove('hidden');
  }
  function openDelegation(parent,child) {
    const owner=ownerFor(parent);if(!owner||owner.disposed)return null;
    let tab=owner.tabs.find(t=>t.type==='delegation'&&t.child===child);
    if(tab){select(tab);return tab;}
    // 运行中的标签不淘汰；已完成的旧派活可以从侧栏重新打开。
    const old=allTabs().filter(t=>t.type==='delegation'&&!t.child?.running);
    while(allTabs().filter(t=>t.type==='delegation').length>=16&&old.length)closeTab(old.shift());
    tab=addTab('delegation',false,owner);if(!tab)return null;
    tab.child=child;tab.title=child.title||tr('🤖 派活');tab.stream=h('div',{class:'panel-delegation-stream'});
    tab.el.classList.add('panel-delegation');
    tab.el.replaceChildren(h('div',{class:'panel-delegation-controls'},
      h('button',{class:'chip-btn',text:()=>(tr("停止")),onclick:()=>host.stopConversation(child)}),
      h('button',{class:'chip-btn',text:()=>(tr("在主区域打开")),onclick:()=>host.activate(child.key)}),
      h('button',{class:'chip-btn',text:()=>(tr("看改动")),onclick:()=>{let review=owner.tabs.find(t=>t.type==='review'&&t.sourceConversation===child);if(!review)review=addTab('review',false,owner);if(!review)return;review.sourceConversation=child;review.title=tr('派活改动');select(review);}})),tab.stream);
    mountDelegation(tab);
    let follow=true;listen(tab.stream,'scroll',()=>{follow=tab.stream.scrollTop+tab.stream.clientHeight>=tab.stream.scrollHeight-80;});
    if(typeof MutationObserver!=='undefined'){tab.observer=new MutationObserver(()=>{if(follow)requestAnimationFrame(()=>{if(!tab.disposed)tab.stream.scrollTop=tab.stream.scrollHeight;});});tab.observer.observe(child.thread,{childList:true,subtree:true,characterData:true});}
    select(tab,false);if(owner===currentOwner)toggle(true);return tab;
  }

  async function navigateCurrent(operation,{voice=false}={}) {
    const owner=ensureCurrent(),tab=owner.active;
    if(operation==='expand'){maximize();return;}
    if(!tab||tab.disposed||owner!==currentOwner)throw Error('当前对话还没有打开面板标签');
    if(operation==='close'){
      if(voice&&tab.running){if(!host.confirmDialog||!await host.confirmDialog(tr('关闭终端'),tr('这个终端仍在运行，关闭会停止它。是否继续？'),tr('停止并关闭'),true))throw Error('已取消关闭终端');await stopTerminal(tab);}
      closeTab(tab);return;
    }
    if(tab.type==='files'&&operation==='back'){await backFile(tab);return;}
    if(tab.type==='files'&&operation==='refresh'){if(tab.isDir)await showDirectory(tab,tab.path,false);else await previewFile(tab,tab.path,{remember:false});return;}
    if(tab.type!=='browser'||!tab.ready)throw Error('这个操作需要先选中一个网页标签');
    if(operation==='back'){if(!tab.web.canGoBack())throw Error('已经没有上一页');tab.web.goBack();}
    else if(operation==='forward'){if(!tab.web.canGoForward())throw Error('已经没有下一页');tab.web.goForward();}
    else if(operation==='refresh')tab.web.reload();
    else if(operation==='external'){if(!/^https?:/.test(tab.url||''))throw Error('请先打开网页');await window.api.open(tab.url);}
    else throw Error('没有这个面板操作');
  }

  function createBrowser(tab) {
    tab.address = h('input', { class: 'panel-address', placeholder: ()=>(tr("输入网址或搜索词")), 'aria-label': ()=>(tr("网址或搜索词")), spellcheck: 'false' });
    tab.back = button('arrowLeft', "后退", () => { if (tab.ready && tab.web.canGoBack()) tab.web.goBack(); });
    tab.forward = button('arrowRight', "前进", () => { if (tab.ready && tab.web.canGoForward()) tab.web.goForward(); });
    tab.back.disabled = tab.forward.disabled = true;
    tab.progress = h('div', { class: 'panel-progress hidden', role: 'progressbar', 'aria-label': ()=>(tr("网页加载中")) });
    tab.error = note(''); tab.error.classList.add('hidden');
    tab.web = h('webview', { partition: 'persist:panel', allowpopups: true, src: 'about:blank', class: 'panel-webview', 'aria-label': ()=>(tr("面板浏览器")) });
    tab.el.append(h('form', { class: 'panel-browser-bar', onsubmit: (e) => { e.preventDefault(); navigate(tab, tab.address.value); } }, tab.back, tab.forward,
      button('refresh', "刷新网页", (e) => { e.preventDefault(); if (tab.ready) tab.web.reload(); }), tab.address,
      button('external', "用系统浏览器打开", (e) => { e.preventDefault(); const url = tab.url || ''; if (/^https?:/.test(url)) return window.api.open(url); else host.toast(()=>tr('请先打开一个网页')); })), tab.progress, tab.error, tab.web);
    tab.el.querySelectorAll('button').forEach((b) => b.type = 'button');
    const sync = () => {
      if (!tab.ready || tab.disposed) return;
      const currentURL = tab.web.getURL();
      if (currentURL === 'about:blank' && (tab.pendingUrl || tab.navigating)) return;
      tab.url = currentURL; tab.address.value = tab.url === 'about:blank' ? '' : tab.url;
      tab.back.disabled = !tab.web.canGoBack(); tab.forward.disabled = !tab.web.canGoForward();
      const title = tab.web.getTitle() || (tab.url !== 'about:blank' ? new URL(tab.url).hostname : '') || tr('浏览器');
      if (tab.title !== title) { tab.title = title; drawTabs(); }
    };
    tab.sync = sync;
    tab.web.addEventListener('dom-ready', () => {
      tab.ready = true; tab.guestId = tab.web.getWebContentsId();
      if (tab.pendingUrl) { const url = tab.pendingUrl; tab.pendingUrl = null; navigate(tab, url); } else sync();
    });
    tab.web.addEventListener('did-start-loading', () => { tab.progress.classList.remove('hidden'); tab.error.classList.add('hidden'); });
    tab.web.addEventListener('did-stop-loading', () => { tab.progress.classList.add('hidden'); sync(); });
    tab.web.addEventListener('did-navigate', sync);
    tab.web.addEventListener('did-navigate-in-page', sync);
    tab.web.addEventListener('page-title-updated', sync);
    tab.web.addEventListener('did-fail-load', (e) => {
      if (e.errorCode === -3 || e.isMainFrame === false) return;
      tab.progress.classList.add('hidden'); bindUI(tab.error,"textContent",()=>(tr("网页加载失败，请检查地址和网络后刷新（") + e.errorCode + '）')); tab.error.classList.remove('hidden');
    });
    const guestClosed = () => {
      if (tab.disposed) return;
      tab.ready = false;
      tab.guestId = null;
      tab.guestClosed = true;
      tab.progress.classList.add('hidden');
      bindUI(tab.error, 'textContent', () => tr('网页进程已退出，请重新输入地址打开'));
      tab.error.classList.remove('hidden');
    };
    tab.web.addEventListener('render-process-gone', guestClosed);
    tab.web.addEventListener('destroyed', guestClosed);
  }
  function navigate(tab, value) {
    if (tab.disposed || tab.owner?.closing) return;
    const url = browserURL(value);
    if (!url) return host.toast(()=>tr('只支持 http、https、file 和 about 地址'));
    tab.url = url; tab.address.value = url;
    if (!tab.ready) {
      tab.pendingUrl = url;
      if (tab.guestClosed) {
        tab.guestClosed = false;
        tab.web.remove();
        tab.web.setAttribute('src', 'about:blank');
        tab.el.append(tab.web);
      }
      return;
    }
    const request = tab.request = (tab.request || 0) + 1;
    tab.navigating = true;
    tab.web.loadURL(url).catch(() => {}).finally(() => {
      if (tab.disposed || request !== tab.request) return;
      tab.navigating = false; tab.sync();
    }); // 加载失败由 did-fail-load 显示中文提示。
  }
  function openBrowser(url, { conversation } = {}) {
    const target = browserURL(url);
    if (!target) return host.toast(()=>tr('无法识别这个网址'));
    const owner = conversation == null ? ensureCurrent() : ownerFor(conversation);
    if (owner.disposed || owner.closing) return null;
    const tab = owner.tabs.find((t) => t.type === 'browser' && t.url === target)
      || owner.tabs.find((t) => t.type === 'browser' && (!t.url || t.url === 'about:blank')) || addTab('browser', true, owner);
    if (!tab) return null;
    select(tab); if (owner === currentOwner) toggle(true); navigate(tab, target);
    return tab;
  }

  function createFiles(tab) {
    tab.fileHistory = [];
    tab.back = button('arrowLeft', "后退到上一个文件或目录", () => backFile(tab));
    tab.breadcrumb = h('nav', { class: 'panel-breadcrumb', 'aria-label': ()=>(tr("文件路径")) });
    tab.changesButton = h('button', { class: 'panel-changes-button', onclick: () => {
      if(tab.owner)tab.owner.phoneRevision++;
      tab.showChanges = !tab.showChanges; updateFileChanges(tab); drawFile(tab);
    } }, icon('gitPr'), h('span', { text: ()=>(tr("显示更改")) }));
    const more = button('more', "更多文件操作", (e) => fileMenu(tab, e.currentTarget));
    tab.el.append(h('div', { class: 'panel-file-toolbar' }, tab.back, tab.breadcrumb, tab.changesButton, more));
    tab.search = h('input', { class: 'panel-search', placeholder: ()=>(tr("搜索工作区文件…")), 'aria-label': ()=>(tr("搜索工作区文件")), spellcheck: 'false' });
    tab.tree = h('div', { class: 'panel-tree', 'aria-label': ()=>(tr("工作区文件")) });
    tab.preview = h('div', { class: 'panel-preview' }, note("选择文件，在这里预览内容。"));
    tab.el.append(tab.search, tab.tree, tab.preview);
    listen(tab.search, 'input', () => {
      clearTimeout(tab.searchTimer); tab.searchTimer = setTimeout(() => searchFiles(tab), 180);
    });
    showDirectory(tab, tab.cwd, false);
  }
  function rememberFile(tab, path, isDir) {
    if (tab.path && (tab.path !== path || tab.isDir !== isDir)) {
      tab.fileHistory.push({ path: tab.path, isDir: tab.isDir, source: tab.source, showChanges: tab.showChanges,
        scroll: (tab.isDir ? tab.tree : tab.preview.querySelector('.panel-file-content'))?.scrollTop || 0 });
      if (tab.fileHistory.length > 100) tab.fileHistory.shift();
    }
  }
  function showDirectory(tab, path, remember = true) {
    if(tab.owner)tab.owner.phoneRevision++;
    if (remember) rememberFile(tab, path, true);
    tab.request = (tab.request || 0) + 1;
    tab.path = path; tab.isDir = true; tab.cwd = path; tab.result = null; tab.showChanges = false;
    tab.fileList = null; tab.search.value = '';
    tab.preview.replaceChildren(); tab.preview.classList.add('hidden');
    tab.search.classList.remove('hidden'); tab.tree.classList.remove('hidden');
    updateFileToolbar(tab); drawTabs();
    return loadTree(tab);
  }
  async function backFile(tab) {
    const previous = tab.fileHistory.pop();
    if (!previous) return;
    tab.navigationRequest = (tab.navigationRequest || 0) + 1;
    tab.source = previous.source; tab.showChanges = previous.showChanges;
    if (previous.isDir) await showDirectory(tab, previous.path, false);
    else await previewFile(tab, previous.path, { remember: false, changes: previous.showChanges });
    if (tab.disposed || tab.path !== previous.path) return;
    const scroller = tab.isDir ? tab.tree : tab.preview.querySelector('.panel-file-content');
    if (scroller) scroller.scrollTop = previous.scroll;
  }
  function updateFileToolbar(tab) {
    const path = tab.path || tab.workspace;
    tab.back.disabled = !tab.fileHistory.length;
    const workspace = tab.workspace;
    const inside = path === workspace || path.startsWith(workspace + '/');
    const crumbs = [h('button', { text: ()=>(basename(workspace) || tr("工作区")), title: ()=>(tr("工作区：") + workspace),
      onclick: () => openFile(workspace, { tab }) })];
    let prefix = inside ? workspace : '';
    const parts = (inside ? path.slice(workspace.length) : path).split('/').filter(Boolean);
    parts.forEach((part, index) => {
      prefix += '/' + part;
      const target = prefix;
      const last = index === parts.length - 1;
      crumbs.push(icon('chevronRight'), last && !tab.isDir
        ? h('span', { class: 'panel-crumb-current', title: ()=>(path), 'aria-current': 'page', text: ()=>(part) })
        : h('button', { text: ()=>(part), title: ()=>(target), onclick: () => openFile(target, { tab }) }));
    });
    tab.breadcrumb.replaceChildren(...crumbs);
    requestAnimationFrame(() => { tab.breadcrumb.scrollLeft = tab.breadcrumb.scrollWidth; });
    updateFileChanges(tab);
  }
  function updateFileChanges(tab) {
    tab.change = !tab.isDir && getChanges(tabConversation(tab)).find((file) => file.path === tab.path);
    tab.changesButton.disabled = !tab.change;
    bindUI(tab.changesButton,"title",()=>(tab.change ? tr("切换预览与当前对话中的文件更改") : tr("当前对话尚未更改这个文件")));
    if (!tab.change) tab.showChanges = false;
    tab.changesButton.classList.toggle('selected', !!tab.showChanges);
    tab.changesButton.setAttribute('aria-pressed', String(!!tab.showChanges));
    bindUI(tab.changesButton.querySelector('span:last-child'),"textContent",()=>(tab.showChanges ? tr("返回预览") : tr("显示更改")));
  }
  function fileMenu(tab, anchor) {
    const path = tab.path || tab.cwd;
    host.openMenu(anchor, [
      { label: ()=>(tr("在 Finder 中显示")), icon: 'folderOpen', onClick: () => fileAction('reveal', path) },
      { label: ()=>(tr("用默认 App 打开")), icon: 'external', onClick: () => fileAction('open', path) },
      { label: ()=>(tr("复制路径")), icon: 'copy', onClick: () => host.copyText(path) },
      ...(!tab.isDir && /\.md$/i.test(path) ? ['sep', { label: ()=>(tab.source ? tr("切换到预览") : tr("切换到源码")), icon: tab.source ? 'eye' : 'code',
        onClick: () => { if(tab.owner)tab.owner.phoneRevision++;tab.source = !tab.source; tab.showChanges = false; updateFileChanges(tab); drawFile(tab); } }] : []),
      'sep', { label: ()=>(tr("刷新")), icon: 'refresh', onClick: () => {
        pathCache.delete(path);
        if (tab.isDir) { tab.fileList = null; loadTree(tab); }
        else previewFile(tab, path, { remember: false, changes: tab.showChanges });
      } },
    ], { alignRight: true, width: 210 });
  }
  async function loadTree(tab) {
    const request = tab.treeRequest = (tab.treeRequest || 0) + 1;
    tab.tree.replaceChildren(note("正在读取文件…"));
    const entries = await window.api.fsListDir(tab.cwd).catch(readError);
    if (tab.disposed || request !== tab.treeRequest) return;
    if (entries.error) return tab.tree.replaceChildren(note(entries.error));
    tab.tree.replaceChildren();
    appendEntries(tab, tab.tree, entries, tab.cwd);
    if (!entries.length) tab.tree.append(note("文件夹是空的"));
  }
  function appendEntries(tab, parent, entries, dir) {
    for (const entry of entries) {
      const path = absolute(entry.name, dir);
      const row = h('button', { class: 'panel-tree-row', title: ()=>(path), 'data-path': path }, icon(entry.isDir ? 'chevronRight' : 'file'), h('span', { text: ()=>(entry.name) }));
      const children = h('div', { class: 'panel-tree-children hidden' });
      parent.append(row);
      if (entry.isDir) {
        parent.append(children); row.setAttribute('aria-expanded', 'false');
        let loaded = false;
        listen(row, 'click', async () => {
          const expand = children.classList.contains('hidden'); children.classList.toggle('hidden', !expand); row.setAttribute('aria-expanded', String(expand));
          row.firstChild.innerHTML = I[expand ? 'chevronDown' : 'chevronRight'];
          if (!expand || loaded) return;
          loaded = true; children.replaceChildren(note("正在读取…"));
          const result = await window.api.fsListDir(path).catch(readError);
          if (tab.disposed) return;
          children.replaceChildren();
          if (result.error) { loaded = false; children.append(note(result.error)); } else appendEntries(tab, children, result, path);
        });
      } else listen(row, 'click', () => openFile(path, { tab }));
    }
  }
  async function searchFiles(tab) {
    const query = tab.search.value.trim().toLowerCase();
    if (!query) return loadTree(tab);
    const request = tab.treeRequest = (tab.treeRequest || 0) + 1;
    const workspace = tab.cwd;
    tab.tree.replaceChildren(note("正在搜索…"));
    const list = tab.fileList || await window.api.listFiles(workspace).catch(readError);
    if (tab.disposed || request !== tab.treeRequest || workspace !== tab.cwd) return;
    if (list.error) return tab.tree.replaceChildren(note(list.error));
    tab.fileList = list;
    const results = list.filter((p) => !p.endsWith('/') && p.toLowerCase().includes(query));
    tab.tree.replaceChildren();
    appendEntries(tab, tab.tree, results.slice(0, 200).map((name) => ({ name, isDir: false })), workspace);
    if (!results.length) tab.tree.append(note("没有匹配的文件"));
    if (results.length > 200) tab.tree.append(note("仅显示前 200 项，请缩小搜索范围"));
  }
  async function previewFile(tab, path, { remember = true, anchor = '', changes = false } = {}) {
    if(tab.owner)tab.owner.phoneRevision++;
    if (remember) rememberFile(tab, path, false);
    const request = tab.request = (tab.request || 0) + 1;
    tab.treeRequest = (tab.treeRequest || 0) + 1;
    tab.path = path; tab.isDir = false; tab.showChanges = changes; tab.result = null;
    tab.search.classList.add('hidden'); tab.tree.classList.add('hidden'); tab.preview.classList.remove('hidden');
    updateFileToolbar(tab); drawTabs();
    tab.preview.replaceChildren(note("正在读取文件…"));
    const result = await window.api.fsReadFile(path, { maxBytes: 2 * 1024 * 1024 }).catch(readError);
    if (tab.disposed || request !== tab.request) return;
    tab.result = result;
    drawFile(tab);
    if (anchor) scrollAnchor(tab.preview, anchor);
  }
  function drawFile(tab) {
    const result = tab.result, path = tab.path;
    if (!result) return;
    tab.preview.replaceChildren();
    if (tab.showChanges && tab.change) {
      const content = h('div', { class: 'panel-file-content panel-file-diff', 'data-panel-source-path': path });
      for (const card of tab.change.cards) {
        content.append(h('div', { class: 'panel-operation', text: ()=>(card.name === 'Write' ? tr("写入内容（未记录写入前的内容）") : tr("编辑记录")) }));
        for (const edit of edits(card)) content.append(diffView(edit.old_string || '', edit.new_string || ''));
      }
      content.append(note("当前对话中的编辑记录；行号以每次编辑的片段为准。"));
      tab.preview.append(content);
      return;
    }
    if (result.error) return tab.preview.append(note(result.error));
    if (result.dataUrl) {
      const img = h('img', { src: result.dataUrl, alt: ()=>(basename(path)) });
      host.enhanceImage(img);
      tab.preview.append(h('div', { class: 'panel-image' }, img));
      return;
    }
    if (result.binary) {
      tab.preview.append(h('div', { class: 'panel-binary' }, icon('file'), h('p', { text: ()=>(result.truncated ? tr("文件较大，请用默认 App 查看完整内容") : tr("这个文件暂不支持预览")) }), h('span', { text: ()=>(host.fmtSize(result.size)) }), h('button', { class: 'btn', text: ()=>(tr("用默认 App 打开")), onclick: () => fileAction('open', path) })));
      return;
    }
    const text = (result.text || '').replace(/\r\n/g, '\n');
    const display = text.slice(0, 160000).split('\n').slice(0, 4000).join('\n');
    if (result.truncated || display.length < text.length) tab.preview.append(note("文件内容较多，仅预览开头部分。可用默认 App 查看完整文件。"));
    const content = h('div', { class: 'panel-file-content', 'data-panel-source-path': path });
    content.panelSourceText = display;
    if (/\.md$/i.test(path) && !tab.source) {
      const md = h('div', { class: 'md panel-markdown', 'data-panel-base': path.slice(0, path.lastIndexOf('/')) });
      host.renderMarkdown(md, display, true, true); content.append(md);
    } else content.append(codeView(display, path));
    tab.preview.append(content);
  }
  function codeView(text, path) {
    const count = text.split('\n').length;
    return h('div', { class: 'panel-code' }, h('pre', { class: 'panel-line-numbers', 'aria-hidden': 'true', text: ()=>(Array.from({ length: count }, (_, i) => i + 1).join('\n')) }), h('pre', null, h('code', { html: host.highlightCode(text, path, 160001) })));
  }
  async function fileAction(action, path) {
    const result = await window.api[action](path);
    if (result?.error || typeof result === 'string' && result) host.toast(result.error || tr('无法打开文件：') + result);
  }
  async function openFile(path, { tab = null, anchor = '', conversation } = {}) {
    const owner = tab?.owner || (conversation == null ? ensureCurrent() : ownerFor(conversation));
    if (owner.disposed || owner.closing || tab?.disposed) return;
    owner.phoneRevision++;
    const request = tab ? tab.navigationRequest = (tab.navigationRequest || 0) + 1 : ++owner.fileOpenRequest;
    const full = absolute(path, tab?.cwd || owner.cwd);
    const info = await window.api.fsStat(full).catch(readError);
    if (owner.disposed || owner.closing || (tab ? tab.disposed || request !== tab.navigationRequest : request !== owner.fileOpenRequest)) return;
    if (info.error) return host.toast(info.error);
    tab = tab || owner.tabs.find((t) => t.type === 'files' && t.path === full) || addTab('files', true, owner);
    if (!tab) return;
    select(tab); if (owner === currentOwner) toggle(true);
    if (info.isDir) await showDirectory(tab, full);
    else if (tab.path === full && tab.result) { if (anchor) scrollAnchor(tab.preview, anchor); }
    else await previewFile(tab, full, { anchor });
    return tab;
  }
  function phoneFileToken(conversation){const owner=ownerFor(conversation);return {owner,revision:owner.phoneRevision};}
  function openPhoneFile(conversation,result,token) {
    const owner=ownerFor(conversation),full=result?.path;
    if(!owner||owner!==ensureCurrent()||owner.disposed||owner.closing||token?.owner!==owner||token.revision!==owner.phoneRevision||typeof full!=='string')return false;
    let tab=owner.tabs.find(t=>t.type==='files'&&t.path===full)||addTab('files',true,owner);if(!tab||tab.disposed)return false;
    owner.fileOpenRequest++;tab.navigationRequest=(tab.navigationRequest||0)+1;tab.request=(tab.request||0)+1;tab.treeRequest=(tab.treeRequest||0)+1;
    rememberFile(tab,full,false);tab.path=full;tab.isDir=false;tab.showChanges=false;tab.result=result;
    tab.search.classList.add('hidden');tab.tree.classList.add('hidden');tab.preview.classList.remove('hidden');select(tab);toggle(true);updateFileToolbar(tab);drawTabs();drawFile(tab);return true;
  }
  function scrollAnchor(container, value) {
    let id;
    try { id = decodeURIComponent(value.replace(/^#/, '')); } catch { return; }
    if (!id) { container.querySelector('.panel-file-content')?.scrollTo(0, 0); return; }
    const target = [...container.querySelectorAll('[id]')].find((el) => el.id === id);
    if (target) target.scrollIntoView({ block: 'start' });
    else host.toast(tr('未找到这个标题：') + id);
  }

  function renderReview(tab) {
    const previousPath = tab.renderedPath;
    const scrollTop = tab.el.querySelector('.panel-review-detail')?.scrollTop || 0;
    const listScroll = tab.el.querySelector('.panel-change-list')?.scrollTop || 0;
    const focusedPath = tab.el.contains(document.activeElement) ? document.activeElement.dataset.reviewPath : null;
    const conv = tabConversation(tab);
    if (tab.conv !== conv) { tab.conv = conv; tab.turn = null; tab.selectedPath = null; }
    const files = getChanges(conv, tab.turn, true);
    const summary = h('div', { class: 'panel-review-summary' }, h('b', { text: ()=>(tr("共 ") + files.length + tr(" 个文件")) }), numbers(stat(files)));
    const filter = h('div', { class: 'panel-review-filter' }, h('span', { text: ()=>(tab.turn ? tr("这一轮的改动") : tr("当前对话的改动")) }), tab.turn ? h('button', { text: ()=>(tr("查看全部")), onclick: () => { tab.turn = null; renderReview(tab); } }) : null);
    tab.el.replaceChildren(summary, filter);
    if (!files.length) return tab.el.append(h('div', { class: 'panel-blank' }, icon('gitPr'), h('b', { text: ()=>(tr("还没有文件改动")) }), h('p', { text: ()=>(tr("Claude 编辑或写入文件后，改动会显示在这里。")) })));
    const list = h('div', { class: 'panel-change-list' });
    const selected = files.find((f) => f.path === tab.selectedPath) || files[0]; tab.selectedPath = selected.path;
    for (const file of files) {
      list.append(h('button', { class: 'panel-change-row' + (file === selected ? ' selected' : ''), title: ()=>(file.path), 'data-review-path': file.path, onclick: () => { tab.selectedPath = file.path; renderReview(tab); } }, icon('file'),
        h('span', { class: 'panel-change-path' }, h('b', { text: ()=>(basename(file.path)) }), h('span', { text: ()=>(file.path.startsWith(conv.cwd + '/') ? file.path.slice(conv.cwd.length + 1) : file.path) })),
        h('span', { class: 'panel-change-count', text: ()=>(file.count + tr(" 次")) }), numbers(file)));
    }
    tab.el.append(list);
    const detail = h('div', { class: 'panel-review-detail' }, h('div', { class: 'panel-diff-head' }, h('span', { text: ()=>(basename(selected.path)) }), h('button', { text: ()=>(tr("打开文件")), onclick: () => openFile(selected.path, { conversation: tab.owner?.key }) })));
    for (const card of selected.cards) {
      detail.append(h('div', { class: 'panel-operation', text: ()=>((card.name === 'Write' ? tr("写入") : card.name === 'NotebookEdit' ? tr("笔记本编辑") : tr("编辑")) + (card.state === 'running' || card.panelConfirmed === false ? tr(" · 等待工具结果") : '')) }));
      for (const edit of edits(card)) detail.append(diffView(edit.old_string || '', edit.new_string || ''));
    }
    tab.el.append(detail, h('div', { class: 'panel-review-foot', text: ()=>(conv.delegationDiffs?.length?tr("派活前后的文本比较；无法预览的文件请打开检查。"):tr("按工具输入估算行数；重复编辑会累计。")) }));
    if (previousPath === selected.path) detail.scrollTop = scrollTop;
    list.scrollTop = listScroll; tab.renderedPath = selected.path;
    if (focusedPath) [...list.children].find((el) => el.dataset.reviewPath === focusedPath)?.focus({ preventScroll: true });
  }
  function diffView(before, after) {
    const old = lines(before), next = lines(after);
    let start = 0, tail = 0;
    while (start < old.length && start < next.length && old[start] === next[start]) start++;
    while (tail < old.length - start && tail < next.length - start && old[old.length - tail - 1] === next[next.length - tail - 1]) tail++;
    const rows = [];
    const push = (kind, text, n) => { if (rows.length < 2000) rows.push(h('div', { class: 'panel-diff-line ' + kind }, h('span', { class: 'line-no', text: ()=>(n) }), h('span', { class: 'line-sign', text: ()=>(kind === 'add' ? '+' : kind === 'del' ? '−' : ' ') }), h('code', { text: ()=>(text || ' ') }))); };
    for (let i = Math.max(0, start - 3); i < start; i++) push('', old[i], i + 1);
    for (let i = start; i < old.length - tail; i++) push('del', old[i], i + 1);
    for (let i = start; i < next.length - tail; i++) push('add', next[i], i + 1);
    for (let i = next.length - tail; i < Math.min(next.length, next.length - tail + 3); i++) push('', next[i], i + 1);
    return h('div', { class: 'panel-diff' }, rows.length ? rows : note(()=>tr("内容为空或没有变化")), rows.length >= 2000 ? note(()=>tr("改动较多，仅显示前 2000 行")) : null);
  }
  function finishTurn(conv) {
    if (!host || !conv.turn) return;
    const turn = conv.turn, files = getChanges(conv, turn);
    turn.querySelector('.panel-turn-changes')?.remove();
    if (files.length) {
      const card = h('button', { class: 'panel-turn-changes', title: ()=>(tr("在审查面板查看这一轮改动")), onclick: () => {
        const tab = openTab('review', conv);
        if (tab) { tab.conv = conv; tab.turn = turn; tab.selectedPath = null; renderReview(tab); }
      } }, icon('chevronRight'), h('span', { text: ()=>(files.length + tr(" 个文件已更改")) }), numbers(stat(files)));
      const bodies = turn.querySelectorAll('.msg-ai > .body'); (bodies[bodies.length - 1] || turn).append(card);
    }
    bindInlinePaths(conv.thread, conv.cwd); refreshReview();
  }
  function refreshReview() {
    if (!host || reviewTimer) return;
    reviewTimer = setTimeout(() => {
      reviewTimer = null;
      if (opened && active?.type === 'review') renderReview(active);
      for (const tab of allTabs().filter((t) => t.type === 'files')) {
        const wasDiff = tab.showChanges;
        updateFileChanges(tab);
        if (wasDiff) drawFile(tab);
      }
    }, 80);
  }
  function toolChanged(card) {
    if (!host || !card.input) return;
    const path = card.input.file_path || card.input.notebook_path || card.input.path;
    if (path) {
      const full = absolute(path, card.conv.cwd);
      pathCache.delete(full);
      const summary = card.head.querySelector('.tsum');
      if (summary) { summary.dataset.panelPath = full; summary.classList.add('panel-file-link'); summary.setAttribute('role', 'button'); summary.tabIndex = 0; bindUI(summary,"title",()=>(tr("预览 ") + full)); }
      for (const el of card.body.querySelectorAll('.tool-label')) {
        if (el.textContent.includes(basename(full))) { el.dataset.panelPath = full; el.classList.add('panel-file-link'); el.setAttribute('role', 'button'); el.tabIndex = 0; }
      }
    }
    if (['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(card.name)) refreshReview();
  }
  function delegationFinished(conv){for(const tab of allTabs().filter(t=>t.type==='delegation'&&t.child===conv)){if(conv.archived)closeTab(tab);else tab.title=conv.title;}drawTabs();refreshReview();}
  function conversationChanged() {
    if (!host) return;
    return switchConversation(host.activeConv(), cwd());
  }
  function switchConversation(conversation, workspace) {
    if (!host) return;
    currentOwner = ownerFor(conversation, workspace);
    tabs = currentOwner.tabs;
    select(currentOwner.active, false);
    for(const tab of allTabs().filter(t=>t.type==='delegation'))mountDelegation(tab);
    if (currentOwner.conv) bindInlinePaths(currentOwner.conv.thread, currentOwner.cwd);
    refreshReview();
  }
  function canDelete(conversation) {
    const owner = ownerFor(conversation, undefined, false);
    return !owner?.tabs.some((tab) => tab.running);
  }
  async function closeConversation(conversation, { confirmed = false } = {}) {
    const owner = ownerFor(conversation, undefined, false);
    if (!owner || owner.disposed) {for(const tab of allTabs().filter(t=>t.type==='delegation'&&t.child?.key===(conversation?.key||conversation)))closeTab(tab);return true;}
    if (owner.closePromise) return owner.closePromise;
    const running = owner.tabs.filter((tab) => tab.running);
    if (running.length && !confirmed) return false;
    owner.closing = true;
    owner.closePromise = (async () => {
      try {
        await Promise.all(running.map((tab) => stopTerminal(tab)));
        // Stop was acknowledged. Removing this conversation is an explicit user action.
        for (const tab of running) tab.running = false;
        for(const tab of allTabs().filter(t=>t.type==='delegation'&&t.child?.key===(conversation?.key||conversation)))closeTab(tab);
        owner.disposed = true;
        for (const tab of [...owner.tabs]) closeTab(tab);
        conversations.delete(owner.key);
        if (currentOwner === owner) { currentOwner = null; tabs = []; active = null; picker.classList.remove('hidden'); drawTabs(); }
        return true;
      } finally { owner.closing = false; owner.closePromise = null; }
    })();
    return owner.closePromise;
  }

  function createTerminal(tab) {
    tab.workspace = tab.cwd; tab.history = []; tab.historyIndex = 0;
    tab.cwdLabel = h('span', { class: 'panel-terminal-cwd', text: ()=>(tab.cwd), title: ()=>(tab.cwd) });
    tab.stop = button('stop', "停止命令（Ctrl+C）", () => stopTerminal(tab));
    tab.output = h('pre', { class: 'panel-terminal-output', tabindex: '0', 'aria-label': ()=>(tr("终端输出")), text: ()=>(tr("逐条执行命令 · Ctrl+C 停止 · ↑ 查看历史\n")) });
    tab.command = h('input', { class: 'panel-terminal-input', placeholder: ()=>(tr("输入命令，按 Enter 执行")), 'aria-label': ()=>(tr("终端命令")), spellcheck: 'false', autocomplete: 'off' });
    tab.run = button('send', "执行命令", () => runTerminal(tab));
    tab.status = h('span', { class: 'panel-terminal-status', text: ()=>(tr("就绪")) });
    tab.el.classList.add('panel-terminal');
    tab.el.append(h('div', { class: 'panel-toolbar' }, icon('folder'), tab.cwdLabel, button('trash', "清空输出", () => { tab.output.textContent = ''; }), tab.stop), tab.output,
      h('form', { class: 'panel-terminal-command', onsubmit: (e) => { e.preventDefault(); return runTerminal(tab); } }, h('span', { text: ()=>('❯') }), tab.command, tab.run), tab.status);
    tab.el.querySelectorAll('button').forEach((b) => b.type = 'button');
    listen(tab.command, 'keydown', (e) => {
      if (tab.running || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      if (tab.historyIndex === tab.history.length) tab.draft = tab.command.value;
      tab.historyIndex = Math.max(0, Math.min(tab.history.length, tab.historyIndex + (e.key === 'ArrowUp' ? -1 : 1)));
      tab.command.value = tab.history[tab.historyIndex] ?? tab.draft ?? '';
    });
    listen(tab.el, 'keydown', (e) => { if (e.ctrlKey && e.key.toLowerCase() === 'c') { e.preventDefault(); return stopTerminal(tab); } });
    updateTerminal(tab);
  }
  function updateTerminal(tab) {
    tab.cwdLabel.textContent = tab.cwd; tab.cwdLabel.title = tab.cwd;
    tab.stop.disabled = !tab.running; tab.run.disabled = !!tab.running;
    tab.command.readOnly = !!tab.running;
  }
  function terminalAppend(tab, text) {
    const follow = tab.output.scrollHeight - tab.output.scrollTop - tab.output.clientHeight < 80;
    const clean = String(text).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '').replace(/\r(?=\n)/g, '');
    tab.output.append(document.createTextNode(clean));
    if (tab.output.textContent.length > 200000) bindUI(tab.output,"textContent",()=>(tr("…（仅保留最近输出）\n") + tab.output.textContent.slice(-160000)));
    if (follow) tab.output.scrollTop = tab.output.scrollHeight;
  }
  async function runTerminal(tab) {
    const command = tab.command.value.trim();
    if (!command || tab.running || tab.disposed || tab.owner?.closing || tab.owner?.disposed) return;
    tab.command.value = ''; tab.draft = '';
    tab.history.push(command); if (tab.history.length > 100) tab.history.shift(); tab.historyIndex = tab.history.length;
    if (command === 'clear') { tab.output.textContent = ''; return; }
    terminalAppend(tab, '\n❯ ' + command + '\n');
    tab.running = true; tab.jobId = tab.id + '-' + (++serial); bindUI(tab.status,"textContent",()=>(tr("正在执行…"))); updateTerminal(tab);
    try {
      const result = await window.api.terminalRun({ id: tab.jobId, command, cwd: tab.cwd });
      if (tab.disposed) { await window.api.terminalStop(tab.jobId); return; }
      if (result.error) { terminalAppend(tab, result.error + '\n'); tab.running = false; bindUI(tab.status,"textContent",()=>(tr("执行失败"))); updateTerminal(tab); }
    } catch { tab.running = false; bindUI(tab.status,"textContent",()=>(tr("执行失败"))); terminalAppend(tab, tr('无法启动终端，请重试。\n')); updateTerminal(tab); }
  }
  async function stopTerminal(tab) {
    if (!tab.running) return;
    const previous = tab.status.textContent;
    bindUI(tab.status,"textContent",()=>(tr("正在停止…")));
    try {
      const result = await window.api.terminalStop(tab.jobId);
      if (result === false || result?.error) throw new Error(result?.error || '停止请求未送达');
    } catch (error) {
      // The exit event can arrive before the stop reply reports that the job is gone.
      if (!tab.running) return;
      tab.status.textContent = previous;
      throw error;
    }
  }
  function terminalEvent(event) {
    const tab = allTabs().find((t) => t.jobId === event.id);
    if (!tab) return;
    if (event.type === 'data') terminalAppend(tab, event.data || '');
    if (event.type === 'exit') {
      tab.running = false; if (event.cwd) tab.cwd = event.cwd;
      bindUI(tab.status,"textContent",()=>(event.code === 0 ? tr("执行完成") : tr("命令已结束 · ") + (event.code ?? tr("已停止")))); updateTerminal(tab);
    }
  }
  async function bindInlinePaths(el, base) {
    if (!host || !el) return;
    const nodes = [...el.querySelectorAll('code:not(pre code)')].filter((n) => !n.dataset.panelPath && !n.closest('a[href]')).slice(0, 100);
    await Promise.all(nodes.map(async (node) => {
      const value = node.textContent.trim();
      if (value.length > 1000 || /[\n\r]/.test(value) || /^(https?:|[a-z]+:\/\/)/i.test(value) || !(/^(\/|\.\.?\/|~\/)/.test(value) || /^[^<>|]*\.[a-z0-9]{1,12}(?::\d+)?$/i.test(value) || /^[\w.-]+\/[\w./-]+$/.test(value))) return;
      const path = absolute(value.replace(/^~\//, (host.home() || '') + '/').replace(/:\d+(?::\d+)?$/, ''), base);
      if (pathCache.size > 500) pathCache.clear();
      if (!pathCache.has(path)) pathCache.set(path, window.api.fsStat(path));
      const request = pathCache.get(path);
      const info = await request.catch(readError);
      if (info.error) { if (pathCache.get(path) === request) pathCache.delete(path); return; }
      if (info.isDir || !node.isConnected) return;
      node.dataset.panelPath = path; node.classList.add('panel-file-link'); node.tabIndex = 0; node.setAttribute('role', 'button'); bindUI(node,"title",()=>(tr("预览 ") + path));
    }));
  }
  function followLink(e) {
    // 拖选链接文字时不触发导航。
    if (e.detail && draggedSelection && e.target.closest?.('.md a[href], a.pre-link[href], [data-panel-path]')) { e.preventDefault(); e.stopPropagation(); return; }
    const fileTab = allTabs().find((tab) => tab.type === 'files' && tab.el.contains(e.target));
    const conversation = fileTab?.owner?.key ?? host.conversationFor(e.target);
    const path = e.target.closest?.('[data-panel-path]');
    if (path) { e.preventDefault(); e.stopPropagation(); return openFile(path.dataset.panelPath, { tab: fileTab, conversation }); }
    const link = e.target.closest?.('.md a[href], a.pre-link[href]');
    if (!link) return;
    const raw = link.getAttribute('href');
    if (raw.startsWith('#')) { e.preventDefault(); e.stopPropagation(); scrollAnchor(link.closest('.md'), raw); return; }
    const base = link.closest('[data-panel-base]')?.dataset.panelBase || host.conversationFor(link)?.cwd || cwd();
    if (!/^[a-z][\w+.-]*:/i.test(raw) && !raw.startsWith('//')) {
      e.preventDefault(); e.stopPropagation();
      try { return openFile(absolute(decodeURIComponent(raw.split('#')[0]), base), { tab: fileTab, conversation, anchor: raw.includes('#') ? raw.slice(raw.indexOf('#')) : '' }); } catch { host.toast(()=>tr('无法识别这个文件路径')); }
      return;
    }
    const url = raw.startsWith('//') ? 'https:' + raw : link.href;
    if (/^https?:/i.test(url)) {
      e.preventDefault(); e.stopPropagation(); if (e.metaKey || e.ctrlKey) return window.api.open(url); else openBrowser(url, { conversation });
    } else if (/^file:/i.test(url)) {
      e.preventDefault(); e.stopPropagation();
      try { const file = new URL(url); return openFile(decodeURIComponent(file.pathname), { tab: fileTab, conversation, anchor: file.hash }); } catch { host.toast(()=>tr('无法识别这个文件路径')); }
    }
  }
  function relativePath(path, base) {
    const target = path.split('/').filter(Boolean), origin = base.split('/').filter(Boolean);
    while (target.length && origin.length && target[0] === origin[0]) { target.shift(); origin.shift(); }
    return [...origin.map(() => '..'), ...target].join('/') || '.';
  }
  function quoteText(text, path, source, base, sourceRange = '') {
    const selected = text.trim();
    let citation = '';
    if (path) {
      let range = sourceRange ? ':' + sourceRange : '';
      // 只在源码中能唯一定位时附行号，格式化后的 Markdown 或重复文本不猜行号。
      const index = typeof source === 'string' ? source.indexOf(selected) : -1;
      if (!range && index >= 0 && source.indexOf(selected, index + 1) < 0) {
        const start = source.slice(0, index).split('\n').length;
        const end = start + selected.split('\n').length - 1;
        range = ':' + start + (end === start ? '' : '-' + end);
      }
      citation = tr('（来自 ') + relativePath(path, base) + range + '）\n';
    }
    return selected.split('\n').map((line) => '> ' + line).join('\n') + '\n' + citation;
  }
  function initQuoteSelection() {
    let quote = '', frame;
    quoteButton = h('button', { class: 'selection-quote hidden', text: ()=>(tr("添加到对话")),
      onmousedown: (e) => e.preventDefault(), onclick: () => {
        if (!quote) return;
        const value = quote; quote = ''; quoteButton.classList.add('hidden');
        const input = $('#input'), start = input.selectionStart, end = input.selectionEnd;
        window.getSelection()?.removeAllRanges();
        // Chromium 在输入框仍有焦点时清除文档选区会重置光标。
        input.setSelectionRange(start, end);
        if (maximized) maximize(false);
        host.addQuote(value);
      } });
    document.body.append(quoteButton);
    const update = () => {
      frame = null;
      const selection = window.getSelection();
      quoteButton.classList.add('hidden'); quote = '';
      if (!selection || selection.isCollapsed || !selection.rangeCount || !selection.toString().trim()) return;
      const range = selection.getRangeAt(0);
      const element = (node) => node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      const start = element(range.startContainer), end = element(range.endContainer);
      const container = start?.closest('.panel-file-content, .msg-user .bubble, .msg-ai .md, .tool-pre');
      if (!container || !container.contains(end) || container.closest('.hidden') || start.closest('button, input, textarea') || end.closest('button, input, textarea')) return;
      const rect = [...range.getClientRects()].find((r) => r.width && r.height && r.bottom > 60 && r.top < window.innerHeight);
      if (!rect) return;
      const tab = tabs.find((t) => t.el.contains(container));
      const firstBlock = start.closest('[data-source-start]'), lastBlock = end.closest('[data-source-start]');
      let sourceRange = '';
      if (firstBlock && firstBlock === lastBlock && firstBlock.dataset.sourceStart === firstBlock.dataset.sourceEnd) sourceRange = firstBlock.dataset.sourceStart;
      const code = start.closest('.panel-code code');
      if (code?.contains(end)) {
        const prefix = document.createRange(); prefix.selectNodeContents(code); prefix.setEnd(range.startContainer, range.startOffset);
        const selected = selection.toString();
        const first = (prefix.toString() + selected.slice(0, selected.length - selected.trimStart().length)).split('\n').length;
        const last = first + selected.trim().split('\n').length - 1;
        sourceRange = first + (last === first ? '' : '-' + last);
      }
      quote = quoteText(selection.toString(), container.dataset.panelSourcePath, container.panelSourceText, tab?.workspace || cwd(), sourceRange);
      quoteButton.classList.remove('hidden');
      quoteButton.style.left = Math.max(8, Math.min(rect.left + rect.width / 2 - quoteButton.offsetWidth / 2, window.innerWidth - quoteButton.offsetWidth - 8)) + 'px';
      quoteButton.style.top = Math.max(56, rect.top - quoteButton.offsetHeight - 9) + 'px';
    };
    document.addEventListener('selectionchange', () => { if (!frame) frame = requestAnimationFrame(update); });
    document.addEventListener('scroll', () => { quoteButton.classList.add('hidden'); }, true);
    window.addEventListener('resize', () => quoteButton.classList.add('hidden'));
    listen(document, 'keydown', (e) => { if (e.key === 'Escape') quoteButton.classList.add('hidden'); });
  }
  function resolveContextTarget(target, selText) {
    let filePath = '', linkUrl = '';
    const pathEl = target?.closest?.('[data-panel-path]');
    if (pathEl?.dataset.panelPath) filePath = pathEl.dataset.panelPath;
    else {
      const link = target?.closest?.('.md a[href], a.pre-link[href], a[href]');
      const raw = link?.getAttribute('href') || '';
      if (raw) {
        if (/^https?:\/\//i.test(raw) || raw.startsWith('//')) {
          linkUrl = raw.startsWith('//') ? 'https:' + raw : link.href;
        } else if (/^file:/i.test(raw)) {
          try { filePath = decodeURIComponent(new URL(raw).pathname); } catch {}
        } else if (!raw.startsWith('#') && !/^[a-z][\w+.-]*:/i.test(raw)) {
          const base = link.closest('[data-panel-base]')?.dataset.panelBase || host?.conversationFor?.(link)?.cwd || cwd();
          try { filePath = absolute(decodeURIComponent(raw.split('#')[0]), base); } catch {}
        }
      }
    }
    const trimmed = String(selText || '').trim();
    if (!filePath && /^(\/|~\/)[^\n\r]+$/.test(trimmed)) filePath = trimmed;
    return { filePath, linkUrl };
  }
  function bindDesktopContextMenu() {
    if (typeof document === 'undefined' || !window.api?.showContextMenu) return;
    document.addEventListener('contextmenu', (e) => {
      if (e.defaultPrevented) return;
      const target = e.target;
      const editable = target?.closest?.('input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="file"]), textarea, [contenteditable="true"]');
      const isEditable = Boolean(editable);
      let selText = '';
      if (editable && ('selectionStart' in editable)) {
        try { selText = editable.value.slice(editable.selectionStart, editable.selectionEnd); } catch {}
      } else {
        selText = window.getSelection()?.toString() || '';
      }
      const { filePath, linkUrl } = resolveContextTarget(target, selText);
      const codeText = target?.closest?.('pre')?.querySelector('code')?.textContent || '';
      const msgText = target?.closest?.('.msg-ai .md, .msg-user .bubble')?.innerText?.trim() || '';
      const hasText = Boolean(isEditable || target?.closest?.('.msg-ai, .msg-user, .panel-file-content, .tool-pre, pre'));
      if (!isEditable && !selText && !filePath && !linkUrl && !codeText && !msgText) return;
      e.preventDefault();
      quoteButton?.classList.add('hidden');
      window.api.showContextMenu({
        isEditable,
        hasSelection: Boolean(selText),
        hasText,
        selectedText: selText,
        filePath,
        linkUrl,
        codeText,
        msgText,
      });
    });
  }
  bindDesktopContextMenu();
  function enhance(el) {
    if (!host) return;
    // Markdown 可能在加入文档前渲染，下一帧再验证路径。
    requestAnimationFrame(() => {
      const conv = host.conversationFor(el);
      bindInlinePaths(el, el.closest('[data-panel-base]')?.dataset.panelBase || conv?.cwd || cwd());
    });
  }
  window.Panel = { delegationFinished,openDelegation,init, toggle, openTab, openFile, phoneFileToken, openPhoneFile, openBrowser, navigateCurrent, switchConversation, canDelete, closeConversation, conversationChanged, toolChanged, finishTurn, enhance, getChanges, browserURL };
  if (typeof document !== 'undefined') listen(document, 'keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-panel-path]')) {
      e.preventDefault(); e.stopPropagation();
      openFile(e.target.dataset.panelPath, { tab: allTabs().find((t) => t.type === 'files' && t.el.contains(e.target)), conversation: host.conversationFor(e.target) });
    }
  }, true);
})();
