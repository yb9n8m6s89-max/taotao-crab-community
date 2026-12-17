/* Claude 桌面客户端 —— 渲染进程 */
(() => {
  'use strict';
  const tr=(key,params={})=>{key=String(readUI(key));return window.UII18n?.t(key,params) ?? key.replace(/\{(\w+)\}/g,(m,k)=>Object.hasOwn(params,k)?String(params[k]):m);};
  const messageUI=value=>window.UII18n?.message?.(readUI(value)) ?? String(readUI(value));
  const readUI=value=>{while(typeof value==='function')value=value();return value??'';};
  const bindUI=(node,property,read)=>window.UII18n ? window.UII18n.bind(node,property,read) : (property.startsWith('@')?node.setAttribute(property.slice(1),readUI(read)):node[property]=readUI(read));


  // ================= 基础工具 =================
  const $ = (sel, root = document) => root.querySelector(sel);
  const I = window.Icons;

  // Catch failures only at UI entry points. Core operations keep rejecting for remote acknowledgements.
  const uiActions = new WeakMap();
  function uiAction(action) {
    if (uiActions.has(action)) return uiActions.get(action);
    const wrapped = function (...args) {
      try { return Promise.resolve(action.apply(this, args)).then((result) => {
        if (result?.error) throw new Error(result.error);
        return result;
      }).catch(reportError); }
      catch (error) { reportError(error); }
    };
    uiActions.set(action, wrapped);
    return wrapped;
  }
  // 发给手机的数据必须能被 IPC 结构化克隆：界面里的翻译函数在这里求值成字符串，其他函数丢弃。
  const remoteSafe = (value, depth = 0) => {
    if (typeof value === 'function') { try { const v = readUI(value); return typeof v === 'function' ? undefined : remoteSafe(v, depth + 1); } catch { return undefined; } }
    if (!value || typeof value !== 'object' || depth > 40 || value instanceof Uint8Array || value instanceof ArrayBuffer) return value;
    if (Array.isArray(value)) return value.map((v) => remoteSafe(v, depth + 1));
    const out = {};
    for (const [k, v] of Object.entries(value)) { const r = remoteSafe(v, depth + 1); if (r !== undefined) out[k] = r; }
    return out;
  };
  const remoteOut = (message) => window.api.remoteOut(remoteSafe(message));
  const listen = (target, event, action, options) => target.addEventListener(event, uiAction(action), options);
  const unlisten = (target, event, action, options) => target.removeEventListener(event, uiAction(action), options);
  function reportError(error) { toast(error?.message || String(error)); }
  function accepted(result, message) {
    if (result === false || result?.ok === false || result?.error) throw new Error(result?.error || message);
    return result;
  }

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'html') el.innerHTML = v;
        else if (k === 'text') bindUI(el,'textContent',v);
        else if (typeof v === 'function' && ['title','placeholder','aria-label','alt'].includes(k)) bindUI(el,'@'+k,v);
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), uiAction(v));
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      if(typeof c==='function'){const value=readUI(c);if(value instanceof Node)el.append(value);else if(value!==null&&value!==false){const node=document.createTextNode('');bindUI(node,'nodeValue',c);el.append(node);}}
      else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }
  const icon = (name, cls = 'i') => h('span', { class: cls, html: I[name] || '' });
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const basename = (p) => (p || '').replace(/\/+$/, '').split('/').pop() || p;
  const uid = () => Math.random().toString(36).slice(2, 10);
  const fmtTokens = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(Math.round(n)));
  const fmtDur = (ms) => {
    const s = Math.round(ms / 1000);
    if (s < 60) return s + tr(' 秒');
    const m = Math.floor(s / 60);
    return m + tr(' 分 ') + (s % 60) + tr(' 秒');
  };
  const fmtSize = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b > 1024 ? Math.round(b / 1024) + ' KB' : b + ' B');
  const shortPath = (p) => (state.info && state.info.home && p.startsWith(state.info.home) ? '~' + p.slice(state.info.home.length) : p);

  function toast(text) {
    const t = h('div', { class: 'toast', text:()=>messageUI(text) });
    $('#toast-root').append(t);
    setTimeout(() => t.remove(), Math.max(2200, String(readUI(text)).length * 90));
  }
  // 工具输出里的网址变成可点的链接（点了在右侧浏览器打开，⌘ 点用系统浏览器）
  const URL_RE = /\b(?:https?:\/\/[^\s"'<>`]+|(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d{2,5}(?:\/[^\s"'<>`]*)?)/g;
  function linkifyPre(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) if (!walker.currentNode.parentElement.closest('a') && walker.currentNode.data.search(URL_RE) >= 0) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const frag = document.createDocumentFragment();
      let last = 0;
      node.data.replace(URL_RE, (m, at) => {
        const url = m.replace(/[.,;:!?。，；：！？)\]}）】」]+$/, '');
        frag.append(node.data.slice(last, at), h('a', { class: 'pre-link', href: (/^https?:/i.test(url) ? '' : 'http://') + url.replace(/^0\.0\.0\.0/, 'localhost'), text: ()=>(url) }));
        last = at + url.length;
        return m;
      });
      frag.append(node.data.slice(last));
      node.replaceWith(frag);
    }
  }
  // 工具卡片里的一段（参数 / 结果 / 输出），标题右边带一键复制
  function toolSection(label, ...content) {
    const el = h('div', { class: 'tool-section' }, label ? h('div', { class: 'tool-label' }, h('span', { text: ()=>tr(label) }),
      h('button', { class: 'tool-copy', title: ()=>(tr("复制") + tr(label)), 'aria-label': ()=>(tr("复制") + tr(label)), html: I.copy, onclick: (e) => {
        e.stopPropagation();
        const text = [...el.children].slice(1).map((c) => c.innerText).join('\n').trim();
        return copyText(el.querySelector('.prompt') ? text.replace(/^\$ /gm, '') : text, tr("已复制") + tr(label));
      } })) : null, ...content);
    el.querySelectorAll('.tool-pre').forEach(linkifyPre);
    return el;
  }
  async function copyText(text, msg = tr('已复制'), phoneAuthorization) {
    await window.api.copy(text,phoneAuthorization);
    toast(msg);
  }

  // ================= 常量 =================
  const MODELS = [
    { id: '', name: '默认模型', desc: '跟随 Claude CLI 的设置' },
    { id: 'opus', name: 'Opus', desc: '最强大，适合复杂编程与推理' },
    { id: 'sonnet', name: 'Sonnet', desc: '能力与速度兼顾，日常首选' },
    { id: 'haiku', name: 'Haiku', desc: '最快最省，适合简单任务' },
    { id: 'fable', name: 'Fable', desc: 'Fable 系列模型' },
  ];
  const EFFORTS = [
    { id: '', name: '默认', desc: '跟随模型默认设置' },
    { id: 'none', name: '关闭思考', desc: '' },
    { id: 'minimal', name: '极低', desc: '' },
    { id: 'low', name: '低', desc: '快速回答，少思考' },
    { id: 'medium', name: '中', desc: '平衡' },
    { id: 'high', name: '高', desc: '更深入地思考' },
    { id: 'xhigh', name: '超高', desc: '复杂问题' },
    { id: 'max', name: '极限', desc: '不计成本地深度思考' },
  ];
  function effortOptions(ref = cfg().model || '') {
    const split = ref.indexOf('/',4);
    const providerId = ref.slice(4,split);
    const account = providerId === 'chatgpt-plan';
    const provider = account ? {chatgptPlan:true, models:state.chatgptAccount?.models}
      : state.helpers?.providers?.find(p=>p.id === providerId);
    const model = ref.startsWith('ext:') ? ref.slice(split+1) : ref;
    const levels = ref.startsWith('ext:') && !provider ? [] : window.ModelEffort.supported(provider,model);
    return EFFORTS.filter(e=>!e.id || levels.includes(e.id));
  }
  function selectedEffort(options = effortOptions(), prefs = cfg()) {
    const value = window.ModelEffort.current(prefs);
    return options.find(e=>e.id === value) || options[0];
  }
  const PERMS = [
    { id: 'bypassPermissions', name: '完全放行', desc: '直接执行所有操作，不再询问', icon: 'zap' },
    { id: 'acceptEdits', name: '自动编辑', desc: '自动接受文件修改，其他操作需确认', icon: 'pencil' },
    { id: 'default', name: '每次询问', desc: '每个敏感操作都先问你', icon: 'shield' },
    { id: 'plan', name: '计划模式', desc: '只读分析并给出计划，不修改文件', icon: 'map' },
    { id: 'auto', name: '智能判断', desc: '由 Claude 自动判断哪些操作需要确认', icon: 'sparkle' },
  ];
  const COMPACT_COMMAND = '/compact 务必完整保留以下关键信息，主任务绝对不能丢失：1) 用户的核心主任务目标与最终验收标准；2) 所有已确认的约束、禁止事项和用户偏好；3) 已修改/新建/相关的关键文件路径、核心结论与关键数据；4) 当前已完成进度、正在进行的步骤以及剩余待办事项。只压缩冗余中间日志、重复试错和过长工具原始输出。';
  const SLASH_DESC = {
    compact: '压缩对话上下文，释放空间',
    context: '查看上下文占用情况',
    cost: '查看本次会话的花费',
    init: '分析项目并生成 CLAUDE.md',
    review: '审查代码改动',
    'code-review': '审查当前改动中的 bug',
    'security-review': '对当前分支做安全审查',
    'pr-comments': '获取 PR 的评论',
    simplify: '简化与清理改动的代码',
    memory: '编辑记忆文件',
    todos: '查看当前待办',
    release_notes: '查看更新日志',
    usage: '查看用量',
  };
  const APP_COMMANDS = [
    { name: 'new', desc: '开始一个新对话', run: ({remote=false}={}) => remote?newConversation():runAppAction('conversation.new',{},()=>newConversation()) },
    { name: 'clear', desc: '清空并开始新对话', run: ({remote=false}={}) => remote?newConversation():runAppAction('conversation.new',{},()=>newConversation()) },
    { name: 'model', desc: '切换模型', run: () => modelMenu($('#pill-model')) },
    { name: 'theme', desc: '切换深色 / 浅色主题', run: ({remote=false}={}) => remote?toggleTheme():runAppAction('theme.set',{theme:document.documentElement.dataset.theme==='dark'?'light':'dark'},()=>toggleTheme()) },
    { name: 'settings', desc: '打开设置', run: ({remote=false}={}) => remote?openSettings():runAppAction('settings.open',{},()=>openSettings()) },
  ];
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
  const AGENT_CN = { Explore: ['代码探索', '快速搜索和定位代码'], Plan: ['方案规划', '设计实现方案'], 'general-purpose': ['通用助手', '处理复杂的多步任务'], claude: ['通用代理', '默认子代理'] };
  const EXT_ICON = { window: 'monitor', computer: 'monitor', mac: 'sparkle', browser: 'globe', glm: 'search' };
  const VERBS = ['思考中', '琢磨中', '推敲中', '酝酿中', '构思中', '钻研中', '编织中', '打磨中', '运算中', '捣鼓中', '梳理中', '探索中'];
  const SUGGESTIONS = [
    { icon: 'map', title: '梳理这个项目', text: '解释代码结构、关键模块和它们之间的关系' },
    { icon: 'bug', title: '找出并修复 bug', text: '运行测试，定位失败原因并修好它' },
    { icon: 'flask', title: '补充测试', text: '为核心逻辑编写单元测试并运行' },
    { icon: 'gitPr', title: '审查最近的改动', text: '检查 git diff，指出问题和可改进之处' },
  ];
  const SUGGESTION_PROMPTS = [
    '请梳理一下这个项目：解释整体代码结构、关键模块以及它们之间的关系。',
    '请运行项目的测试，找出失败的用例，定位原因并修复。',
    '请为这个项目的核心逻辑补充单元测试，并运行确认通过。',
    '请审查最近的代码改动（git diff），指出潜在的问题和可以改进的地方。',
  ];

  // ================= 状态 =================
  const defaultCommands = ['compact', 'context', 'cost', 'init', 'review', 'security-review', 'pr-comments', 'memory'];
  const state = {
    config: null,
    info: null,
    sessions: [],
    convs: new Map(), // key -> conv
    active: null, // conv key
    attachments: [],
    slashCommands: defaultCommands,
    files: { cwd: null, list: [], at: 0 },
    rate: null,
    lastRateWarnAt: 0,
    netguard: null,
    claudeAuth: null,
    providerQuotas: new Map(),
    tasks: [],
    sessionCache: new Map(),
    stick: true,
    history: [],
    historyIdx: -1,
    popup: null, // { kind, items, index, onPick }
  };

  // Defaults belong to settings. Each conversation (including an empty draft)
  // gets its own copy, even when two windows share the same workspace.
  function defaultPreferences() {
    const {model='',effort='',effortByModel,permissionMode='default'}=state.config;
    return {model,effort,effortByModel:{...effortByModel},permissionMode};
  }
  const cfg = () => {
    const prefs=state.convs.get(state.active)?.preferences;
    return prefs ? {...state.config,...prefs} : state.config;
  };
  function sendPreferences(c, override) {
    const prefs=c.preferences || cfg();
    return {model:prefs.model,effort:selectedEffort(effortOptions(prefs.model),prefs).id,
      permissionMode:override ?? prefs.permissionMode};
  }
  async function updatePreferences(target,patch,remoteEpoch,phoneAuthorization) {
    if (!target || state.convs.get(target.key)!==target) throw Error('这个对话已经不可用');
    const previous=target.preferenceUpdate;
    const expected='effort' in patch ? target.preferences.model : undefined;
    const update=async()=>{
      if (previous) await previous.catch(()=>{});
      if (state.convs.get(target.key)!==target) throw Error('这个对话已经不可用');
      const preferences=await window.api.setConfig(patch,remoteEpoch,phoneAuthorization,expected,
        {key:target.key,preferences:target.preferences});
      if (state.convs.get(target.key)!==target) return;
      target.preferences=preferences;
      target.customPreferences=true;
      if (!target.running) target.modelRef=preferences.model;
      if (target===activeConv()) { refreshProviderQuota(); renderComposer(); renderSidebar(false); }
      publishActionContext();
      pushRemoteState();
      return preferences;
    };
    const pending=target.preferenceUpdate=update();
    try { return await pending; }
    finally { if (target.preferenceUpdate===pending) target.preferenceUpdate=null; }
  }
  async function setConfig(patch, remoteEpoch, phoneAuthorization) {
    if ('model' in patch || 'effort' in patch || 'permissionMode' in patch)
      return updatePreferences(activeConv(),patch,remoteEpoch,phoneAuthorization);
    const saved=await window.api.setConfig(patch,remoteEpoch,phoneAuthorization);
    state.config='currentWorkspace' in patch ? saved : {...saved,currentWorkspace:state.config.currentWorkspace};
    if ('language' in patch) { applyLanguage(); pushRemoteState(); }
    return state.config;
  }
  async function saveDefaults(patch) {
    const saved=await window.api.setConfig(patch,undefined,undefined,'effort' in patch ? state.config.model : undefined);
    state.config={...saved,currentWorkspace:state.config.currentWorkspace};
    pushRemoteState();
  }
  const workspace = () => cfg().currentWorkspace || (state.info && state.info.home) || '/';

  // One fixed set of UI executors is called by both buttons and authorized voice actions.
  let appActions=null,appContextTimer=null,uiActionTarget=null;
  const conversationVisits=new Map();
  const convRef=c=>(c.started?'c:':'new:')+c.key;
  function planModels(){
    const p={id:'chatgpt-plan',name:'ChatGPT',protocol:'openai-responses'};
    return (state.chatgptAccount?.models || []).map(m=>({id:'ext:chatgpt-plan/'+m.id,name:m.name || m.id,p,m}));
  }
  function acceptChatGPT(snapshot){
    if(!snapshot || !Array.isArray(snapshot.models))return;
    state.chatgptAccount=snapshot;
    if(snapshot.quota?.providerId==='chatgpt-plan') state.providerQuotas.set('chatgpt-plan',{result:snapshot.quota,attemptAt:Date.now()});
    else state.providerQuotas.delete('chatgpt-plan');
    if(!state.config)return;
    renderComposer();
    refreshProviderQuota();
    pushRemoteState();
  }
  function availableModels(helpers=state.helpers){
    return [...MODELS,...planModels(),...(helpers?.providers||[]).filter(p=>window.ProviderUsable.providerUsable(p)).flatMap(p=>(p.models||[]).filter(m=>m.kind==='chat'&&m.enabled!==false).map(m=>({id:`ext:${p.id}/${m.id}`,name:p.name+' · '+m.id,p,m})))];
  }
  function appModels(){
    const seen=new Set(),out=[];
    for(const {id,name}of availableModels()){
      if(out.length>=100)break;
      if(typeof id!=='string'||(id!==''&&!/^[A-Za-z0-9][A-Za-z0-9._:/@+\[\]~-]{0,199}$/.test(id))||seen.has(id))continue;
      const clean=String(name||'').replace(/[\r\n\0]/g,' ').trim().slice(0,200);
      if(!clean)continue;
      seen.add(id);out.push({id,name:clean});
    }
    return out;
  }
  function actionContext(){
    const local=[...state.convs.values()],current=activeConv(),rows=[];
    const add=c=>{if(!rows.some(r=>r.ref===convRef(c)))rows.push({ref:convRef(c),...(c.sessionId?{sessionId:c.sessionId}:{}),title:String(c.title||'新对话').replace(/[\r\n\0]/g,' ').slice(0,200),cwd:c.cwd,modelRef:c.modelRef||'',permissionMode:c.permissionMode||cfg().permissionMode,running:!!c.running,updatedAt:conversationVisits.get(c.key)||0,messageIds:[...(c.thread?.querySelectorAll('[data-user-message-id]')||[])].slice(-50).map(n=>n.dataset.userMessageId)});};
    if(current)add(current);
    if(uiActionTarget){const c=local.find(c=>convRef(c)===uiActionTarget);if(c)add(c);else{const s=state.sessions.find(s=>'session:'+s.id===uiActionTarget);if(s)rows.push({ref:uiActionTarget,sessionId:s.id,title:String(s.title||'对话').replace(/[\r\n\0]/g,' ').slice(0,200),cwd:s.cwd||workspace(),modelRef:'',permissionMode:cfg().permissionMode,running:false,updatedAt:s.mtime||0});}}
    for(const c of local)add(c);
    for(const s of state.sessions){if(rows.length>=50)break;if(local.some(c=>c.sessionId===s.id&&c.cwd===s.cwd)||rows.some(r=>r.ref==='session:'+s.id))continue;rows.push({ref:'session:'+s.id,sessionId:s.id,title:String(s.title||'对话').replace(/[\r\n\0]/g,' ').slice(0,200),cwd:s.cwd||workspace(),modelRef:'',permissionMode:cfg().permissionMode,running:false,updatedAt:s.mtime||0});}
    const permissions=[];for(const c of local)for(const [id,p]of c.perms)if(!p.settled&&permissions.length<50)permissions.push({ref:id,convRef:convRef(c),toolName:p.toolName||'工具'});
    return {cwd:workspace(),activeConversation:current?rows.find(r=>r.ref===convRef(current)):null,conversations:rows.slice(0,50),models:appModels(),workspaces:[...new Set([workspace(),...(cfg().workspaces||[])])].slice(0,50).map(path=>({path,name:basename(path)})),permissions};
  }
  function publishActionContext(){if(appActions&&!appContextTimer)appContextTimer=setTimeout(()=>{appContextTimer=null;appActions.refresh().catch(()=>{});},50);}
  async function runAppAction(id,params={},fallback){
    if(!appActions){if(typeof window.api.appActionInvoke==='function')throw Error('动作系统正在准备，请稍后再试');return fallback?.();}
    const previousTarget=uiActionTarget;uiActionTarget=params.ref||null;let result;
    try{result=accepted(await appActions.run(id,params),tr('这个操作没有完成'));}finally{uiActionTarget=previousTarget;}
    // Main-owned actions may update config/workspace/preferences outside the renderer.
    if(['theme.set','workspace.switch','remote.toggle'].includes(id)){
      state.config=await window.api.getConfig();applyTheme();if(id==='workspace.switch')await afterWorkspaceChange();
    }
    publishActionContext();return result;
  }
  function currentForAction(meta){
    const c=activeConv();if(!c||meta?.targetRef&&convRef(c)!==meta.targetRef)throw Error('当前对话已切换，请重新说一次');return c;
  }
  function targetForAction(ref,meta){
    if(!ref)return currentForAction(meta);
    if(['voice','phone'].includes(meta?.origin)&&meta.targetRef&&meta.targetRef!==ref)throw Error('对话目标已变化，请重新说一次');
    const local=[...state.convs.values()].find(c=>convRef(c)===ref);if(local)return local;
    const s=state.sessions.find(s=>'session:'+s.id===ref);if(!s)throw Error('这个对话已经不可用');
    return {sessionId:s.id,cwd:s.cwd||workspace(),title:s.title};
  }
  function lastReply(c){const live=(c?.aiTexts||[]).map(x=>x.text||'').join('\n').trim();if(live)return live;const last=[...(c?.thread?.querySelectorAll('.msg-ai')||[])].at(-1);return [...(last?.querySelectorAll('.blocks > .md')||[])].map(n=>n.textContent).join('\n').trim();}
  async function sendActionText(text,meta){
    const c=currentForAction(meta);if(c.running)throw Error('这个对话正在运行，请先停止');
    if(meta?.origin==='phone'&&(typeof meta.phoneProof!=='string'||!/^[a-f0-9-]{36}$/.test(meta.phoneProof)))throw Error('手机确认已失效');
    await sendMessage({automated:true, destination:c, textOverride:text, attachmentsOverride:[],
      permissionMode:meta?.origin==='phone'?(meta.permissionMode||'default'):meta?.origin==='voice'?(!c.started?'acceptEdits':meta.permissionMode||c.permissionMode||'default'):undefined,
      strict:true,...(meta?.origin==='phone'?{phoneProof:meta.phoneProof}:{})});
    return {text:'消息已经发给当前对话'};
  }
  function appActionHandlers(){return {
    'conversation.new':(_,meta)=>{const phone=meta?.origin==='phone';if(phone&&(!meta.phoneProof||!window.api.appActionInvalidate(meta.phoneProof)))throw Error('手机授权已失效');const c=newConversation(undefined,{transitionApproved:phone});if(phone)return Promise.all([appActions.refresh({force:true}),pushRemoteState({immediate:true})]).then(()=>({text:'已新建对话',targetKey:c.key}));return {text:'已新建对话'};},
    'conversation.switch':async (args,meta)=>{
      const all=actionContext().conversations;let target;
      if(args.ref)target=all.filter(c=>c.ref===args.ref);
      else if(args.name)target=all.filter(c=>c.title===args.name||c.ref===args.name);
      else if(args.index)target=[all[args.index-1]].filter(Boolean);
      else if(args.recent)target=all.filter(c=>c.ref!==convRef(activeConv())).sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,1);
      if(target?.length!==1)throw Error('请选择具体的对话');target=target[0];
      const phone=meta?.origin==='phone';if(phone&&(!meta.phoneProof||target.cwd!==workspace()))throw Error('请在电脑上切换工作区');
      const c=[...state.convs.values()].find(c=>convRef(c)===target.ref);
      const transition=phone?{transitionProof:meta.phoneProof,transitionTarget:target.ref}:{};
      const selected=c?await focusTaskView({convKey:c.key,cwd:c.cwd,...transition}):await openSession(target.sessionId,target.title,target.cwd,transition);
      if(phone){if(!selected){const current=activeConv();if(target.sessionId&&current?.sessionId===target.sessionId&&current.cwd===target.cwd)return {status:'failed',text:'电脑可能已切换，但历史未加载，请在电脑检查'};throw Error('对话已变化，请重新选择');}if(activeConv()!==selected)throw Error('对话已变化，请重新选择');await Promise.all([appActions.refresh({force:true}),pushRemoteState({immediate:true})]);return {text:'已切换对话',targetKey:selected.key};}
      return {text:'已切换对话'};
    },
    'conversation.rename':async({name,ref},meta)=>{const c=targetForAction(ref,meta);await renameConversation(c,name);return {text:'对话已改名'};},
    'conversation.pin':async({ref},meta)=>{const c=targetForAction(ref,meta);if(!c.sessionId)throw Error('请先发出第一条消息');await togglePin(c.sessionId);return {text:'已更新置顶状态'};},
    'conversation.delete':async({ref},meta)=>{const c=targetForAction(ref,meta);if(['voice','phone'].includes(meta?.origin)&&!meta.nativeConfirmed)throw Error('请先在电脑确认');const result=await deleteSession(c.sessionId,c.key?c:undefined,c.cwd,{actionConfirmed:meta?.nativeConfirmed===true});return result?.deleted?{text:'对话已移到废纸篓'}:{status:'cancelled',text:'已取消删除'};},
    'conversation.list':({kind}={})=>{const list=kind==='tasks'?state.tasks.filter(t=>t.running):actionContext().conversations;return {text:list.length?'当前列表共有 '+list.length+' 个'+(kind==='tasks'?'任务':'对话'):'当前列表为空',readText:list.slice(0,20).map((c,n)=>(n+1)+'，'+c.title).join('。')||'当前列表为空'};},
    'conversation.search':({query=''})=>{$('#search').value=query;if(document.body.classList.contains('sidebar-hidden'))toggleSidebar();renderSidebar();$('#search').focus();return {text:'已显示搜索结果'};},
    'conversation.readLastReply':(_,meta)=>{const text=lastReply(currentForAction(meta));return {text:text?'正在念最后一条回复':'这个对话还没有回复',...(text?{readText:text.slice(0,24000)}:{})};},
    'conversation.summarize':(_,meta)=>{const text=lastReply(currentForAction(meta));return {text:text?'下面是最近回复的摘要':'这个对话还没有回复',...(text?{readText:((text.match(/[^。！？\n]+[。！？]?/gu)||[]).slice(0,3).join('')).slice(0,1200)}:{})};},
    'conversation.copyReply':async({kind='reply',index=1},meta)=>{const c=currentForAction(meta);let text;
      if(kind==='sessionId')text=c.sessionId;
      else if(kind==='resume')text=c.sessionId?resumeCommand(c.sessionId,c.cwd):'';
      else if(kind==='reply')text=lastReply(c);
      else {const selector={code:'.msg-ai .md pre code',tool:'.tool-section',user:'.msg-user .bubble'}[kind];if(!selector)throw Error('请说要复制回复、代码还是消息');text=[...c.thread.querySelectorAll(selector)].at(-index)?.textContent;}
      if(!text)throw Error('没有找到要复制的内容');if(meta?.origin==='phone'&&!meta.phoneProof)throw Error('手机授权已失效');await copyText(text,'已复制',meta?.origin==='phone'?{proof:meta.phoneProof,convKey:c.key,cwd:c.cwd}:undefined);return {text:'已复制到电脑剪贴板'};},
    'conversation.rewind':async({messageId},meta)=>{const c=currentForAction(meta);if(!messageId||![...c.thread.querySelectorAll('[data-user-message-id]')].some(n=>n.dataset.userMessageId===messageId))throw Error('没有找到这个消息检查点');if(['voice','phone'].includes(meta?.origin)&&!meta.nativeConfirmed)throw Error('回退文件需要在电脑确认');await rewindTo(c,messageId,{actionConfirmed:meta?.nativeConfirmed===true});return {text:'回退检查已完成，请查看对话结果'};},
    'conversation.export':async(_,meta)=>{const c=currentForAction(meta);if(meta?.origin==='phone'&&!meta.phoneProof)throw Error('手机授权已失效');const saved=await exportConversation({conversation:c,phoneProof:meta?.origin==='phone'?meta.phoneProof:undefined});return {text:saved?'已导出对话':'已取消导出'};},
    'conversation.close':async(_,meta)=>{const c=currentForAction(meta);if(meta?.origin==='phone'&&!meta.phoneProof)throw Error('手机授权已失效');accepted(await window.api.close(c.key,meta?.origin==='phone'?meta.phoneProof:undefined),'会话未能关闭');if(c.running)endRun(c);return {text:'已关闭运行会话，对话记录保留'};},
    'conversation.send':({text},meta)=>meta?.origin==='ui'?(text===COMPACT_COMMAND?compactConversation():sendMessage({strict:true,textOverride:text})).then(()=>({text:'消息已发送'})):sendActionText(text,meta),
    'conversation.stop':async(_,meta)=>{const c=currentForAction(meta),running=c.running;if(meta?.origin==='phone'&&!meta.phoneProof)throw Error('手机授权已失效');if(running)await stopConv(c,undefined,undefined,meta?.origin==='phone'?meta.phoneProof:undefined);return {text:running?'已请求停止任务':'当前没有在运行的任务'};},
    'conversation.retry':(_,meta)=>sendActionText('继续',meta),
    'permission.respond':async({allow},meta)=>{
      // Main binds a permission request id, not the conversation ref. A later
      // request or a sidebar switch must never receive this approval.
      let pending;
      if(meta?.targetRef&&!/^(?:c|new|session):/.test(meta.targetRef))pending=[...state.convs.values()].flatMap(c=>{const p=c.perms.get(meta.targetRef);return p&&!p.settled?[p]:[];});
      else pending=[...currentForAction(meta).perms.values()].filter(p=>!p.settled);
      if(pending.length!==1)throw Error('这个权限请求已经处理或不明确，请重新选择');const p=pending[0];
      if(['voice','phone'].includes(meta?.origin)&&allow&&/Bash|command|terminal/i.test(p.toolName||'')&&!meta.nativeConfirmed)throw Error('运行命令需要在电脑确认');await (allow?p.allow():p.deny());return {text:allow?'已允许这一次请求':'已拒绝这一次请求'};
    },
    'model.set':async({model},meta)=>{
      const c=currentForAction(meta);let selected=model;
      if(['voice','phone'].includes(meta?.origin)){
        const query=String(model).normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
        const aliases={'默认':'','默认模型':'','海酷':'haiku','俳句':'haiku','sonet':'sonnet','索奈特':'sonnet','奥普斯':'opus'};
        const wanted=Object.hasOwn(aliases,query)?aliases[query]:query;
        const found=appModels().filter(m=>m.id.toLowerCase()===wanted||m.name.toLowerCase().replace(/\s+/gu,'')===wanted);
        if(found.length!==1)throw Error('请说清楚要换成哪个已添加的模型');selected=found[0].id;
      }
      await setConfig({model:selected},undefined,meta?.origin==='phone'?{proof:meta.phoneProof,cwd:c.cwd}:undefined);renderComposer();return {text:c.running?'已选择下一条消息使用的模型':'对话模型已切换'};
    },
    'effort.set':async({level},meta)=>{const c=currentForAction(meta);await setConfig({effort:level},undefined,meta?.origin==='phone'?{proof:meta.phoneProof,cwd:c.cwd}:undefined);renderComposer();return {text:'思考强度已切换'};},
    'permission.mode.set':async({mode},meta)=>{currentForAction(meta);await setConfig({permissionMode:mode});renderComposer();return {text:'权限模式已切换'};},
    'settings.open':async({group})=>{if(group==='语音'||group==='voice')await voiceSettingsPanel.openSettings();else if(group==='协作中心')await openCollab();else if(group==='扩展')await openExtensions();else if(group==='任务')await openSchedules();else if(group==='侧边栏')toggleSidebar();else openSettings(typeof group==='string'?group:'');return {text:'已打开'+(group||'设置')};},
    'settings.option.set':async({key,boolValue,numberValue,stringValue})=>{const booleans=['notify','openingEnabled','remoteSafeMode'];
      if(key==='launchAtLogin'){if(typeof boolValue!=='boolean')throw Error('请说开启或关闭');accepted(await window.api.setLoginItem(boolValue),'开机启动设置未生效');}
      else if(booleans.includes(key)){if(typeof boolValue!=='boolean')throw Error('请说开启或关闭');await setConfig({[key]:boolValue});}
      else if(key==='keepAwakeWhileRemote'){if(typeof boolValue!=='boolean')throw Error('请说开启或关闭');await setConfig({remote:{...cfg().remote,keepAwake:boolValue}});}
      else if(key==='fontSize'){if(!Number.isInteger(numberValue)||numberValue<11||numberValue>24)throw Error('字号应为11到24');await setConfig({fontSize:numberValue});applyTheme();}
      else if(key==='delegationMode'){if(!['eager','balanced'].includes(stringValue))throw Error('请说积极或平衡');await setConfig({delegationMode:stringValue});}
      else throw Error('这个设置需要在设置页面手动操作');return {text:'设置已生效'};},
    'workspace.openFolder':async({kind='folder',path})=>{const target=path||activeConv()?.cwd||workspace();if(kind==='terminal')accepted(await window.api.openTerminal(target),'终端未能打开');else if(kind==='reveal')accepted(await window.api.reveal(target),'访达未能打开');else accepted(await window.api.open(target),'文件夹未能打开');return {text:kind==='terminal'?'已打开系统终端':'已打开访达'};},
    'workspace.remove':async({name},meta)=>{const found=cfg().workspaces.filter(w=>w===name||basename(w)===name);if(found.length!==1)throw Error('请说清楚要移除的工作区');if(['voice','phone'].includes(meta?.origin)&&!meta.nativeConfirmed)throw Error('移除工作区需要在电脑确认');state.config=accepted(await window.api.removeWorkspace(found[0]),'工作区未能移除');await afterWorkspaceChange();return {text:'已从工作区列表移除，磁盘文件保留'};},
    'panel.toggle':()=>{window.Panel.toggle();return {text:'已切换右侧面板'};},
    'panel.openFile':async({path},meta)=>{const c=currentForAction(meta);if(meta?.origin==='phone'){
      if(!meta.phoneProof)throw Error('手机授权已失效');const token=window.Panel.phoneFileToken(c),request={proof:meta.phoneProof,convKey:c.key,cwd:c.cwd,file:path};const result=await window.api.phonePanelRead(request);
      if(currentForAction(meta)!==c||!window.api.phonePanelCheck(request)||!window.Panel.openPhoneFile(c,result,token))throw Error('手机授权已失效');
    }else await window.Panel.openFile(path);return {text:'已打开文件预览'};},
    'panel.tab':({tab},meta)=>{window.Panel.openTab(tab,currentForAction(meta));return {text:'已打开面板标签'};},
    'panel.navigate':async({operation},meta)=>{currentForAction(meta);await window.Panel.navigateCurrent(operation,{voice:['voice','phone'].includes(meta?.origin)});return {text:'面板操作已完成'};},
    'agent.delegate':({agent,task},meta)=>sendActionText(`请用协作中心的 ${agent} 助手完成以下任务：\n${task}`,meta).then(()=>({text:'委托请求已交给 Claude，请在对话中查看助手启动结果'})),
    'agent.status':({agent}={})=>{const wanted=String(agent||'').toLowerCase(),known=['codex','cursor','zcode','codebuddy','gemini'];if(wanted&&!known.includes(wanted))throw Error('请说具体的助手名称');const cards=[...state.convs.values()].flatMap(c=>[...(c.tools?.values()||[])].filter(t=>t.name==='mcp__helpers__run_agent'&&(!wanted||String(t.input?.agent).toLowerCase()===wanted)));if(!cards.length)return {text:'当前窗口没有'+(wanted?'这个助手的':'助手')+'执行记录，请在协作中心查看'};const counts={running:0,done:0,error:0};for(const card of cards)if(Object.hasOwn(counts,card.state))counts[card.state]++;return {readText:'当前窗口已收到的助手记录：运行中 '+counts.running+' 个，已返回 '+counts.done+' 个，出错 '+counts.error+' 个。'};},
    'agent.manage':async({operation,name},meta)=>{if(!['enable','disable'].includes(operation))throw Error('请说启用或停用');if(operation==='enable'&&['voice','phone'].includes(meta?.origin)&&!meta.nativeConfirmed)throw Error('启用助手需要在电脑确认');const helpers=state.helpers||await window.api.getHelpers(),known=['codex','cursor','zcode','codebuddy','gemini'],matches=known.filter(k=>k===name.toLowerCase());if(matches.length!==1)throw Error('请说具体的助手名称');const key=matches[0];state.helpers=accepted(await window.api.saveHelpers({...helpers,agents:{...helpers.agents,[key]:{...helpers.agents[key],enabled:operation==='enable'}}}),'助手设置未保存');renderCollabBadge(state.helpers);return {text:'助手开关已更新'};},
    'quota.check':async()=>{await refreshProviderQuota(true);return {text:$('#usage-card')?.textContent?.trim()?.slice(0,1000)||$('#usage')?.textContent?.trim()?.slice(0,1000)||'当前暂时没有可查询的额度，请在侧边栏查看'};},
    'quota.console':async()=>{const link=$('#usage-card .quota-console');if(!link)throw Error('当前模型没有可打开的控制台链接');link.click();return {text:'已请求打开官方控制台'};},
    'schedule.result':async({name})=>{const rows=await window.api.listSchedules(),hits=rows.filter(t=>t.id===name||t.name===name);if(hits.length!==1||!hits[0].lastSessionId)throw Error('没有找到唯一的上次运行结果');const t=hits[0];await openSession(t.lastSessionId,t.name,t.cwd);return {text:'已打开上次运行结果'};},
    'web.open':async({site})=>{if(!site){await window.WebChatNav.open();return {text:'已打开网页聊天导航'};}const sites=await window.api.listWebChats(),hits=sites.filter(s=>s.name===site||s.id===site);if(hits.length!==1)throw Error('请说导航中具体的站点名称');accepted(await window.api.openWebChat(hits[0].id),'站点未打开');return {text:'已打开网页聊天'};},
    'web.openChat':async({name})=>{const sites=await window.api.listWebChats(),hits=sites.filter(s=>s.name===name||s.id===name);if(hits.length!==1)throw Error('请说导航中具体的站点名称');accepted(await window.api.openWebChat(hits[0].id),'站点未打开');return {text:'已打开网页聊天'};},
    'web.manage':async({operation,name,url},meta)=>{let sites=await window.api.listWebChats();const original=sites.slice(),hits=sites.filter(s=>s.name===name||s.id===name);
      if(operation==='add'){if(hits.length)throw Error('已有同名站点');let address;try{address=new URL(url);}catch{throw Error('请提供完整https网址');}if(address.protocol!=='https:'||address.username||address.password)throw Error('只允许不含账号密码的https网址');sites=[...sites,{id:'custom-'+crypto.randomUUID(),name,url:address.href,region:'cn'}];}
      else {if(hits.length!==1)throw Error('请说唯一的站点名称');const target=hits[0],at=sites.indexOf(target);if(operation==='remove'){if(['voice','phone'].includes(meta?.origin)&&!meta.nativeConfirmed)throw Error('移除导航项需要在电脑确认');sites=sites.filter(s=>s!==target);}else if(['up','down'].includes(operation)){const same=sites.filter(s=>s.region===target.region),next=same[same.indexOf(target)+(operation==='up'?-1:1)];if(!next)throw Error('已经到达分组边界');const other=sites.indexOf(next);[sites[at],sites[other]]=[sites[other],sites[at]];}else throw Error('没有这个导航操作');}
      accepted(await window.api.saveWebChats(sites,original),'导航未保存');return {text:'网页导航已更新，登录状态保留'};},
    'voice.chat.control':async(args,meta)=>voiceSettingsPanel.control(args,{defer:['voice','phone'].includes(meta?.origin)}),
    'voice.end':async()=>{await voiceSettingsPanel.surfaceAction({type:'end',confirmed:true});return {text:'语音已结束'};},
    'voice.settings.open':async()=>{await voiceSettingsPanel.openSettings();return {text:'已打开语音设置'};}
  };}
  function mainActionRequest(value){return {...value,args:value.params||{},meta:{origin:value.origin,...(typeof value.targetRef==='string'?{targetRef:value.targetRef}:{}),nativeConfirmed:value.nativeConfirmed===true,...(typeof value.permissionMode==='string'?{permissionMode:value.permissionMode}:{}),...(typeof value.phoneProof==='string'?{phoneProof:value.phoneProof}:{})}};}
  async function publishActionContextSafe(value){try{return await window.api.appActionPublishContext(value);}catch{throw new Error('操作暂时不可用，请稍后重试');}}
  async function installAppActions(){
    if(typeof window.api.appActionInvoke!=='function'||!window.AppActionsRenderer)return;
    const catalog=accepted(await window.api.appActionCatalog(),tr('动作目录未能读取'));
    const actions=Array.isArray(catalog)?catalog.map(x=>typeof x==='string'?x:x.id):catalog.actions?.map(x=>typeof x==='string'?x:x.id);
    appActions=window.AppActionsRenderer.create({actions,handlers:appActionHandlers(),
      invoke:({actionId,args})=>window.api.appActionInvoke({actionId,params:args}),
      subscribe:fn=>window.api.onAppActionRequest(value=>fn(mainActionRequest(value))),
      reply:({requestId,actionId,result,error})=>window.api.appActionAck({requestId,actionId,ok:!error,...(error?{errorCode:error==='APP_ACTION_LIMIT'?'busy':'failed'}:{result})}),
      getContext:actionContext,publish:publishActionContextSafe});
    await appActions.refresh();
    const heartbeat=setInterval(()=>appActions.refresh({force:true}).catch(()=>{}),3000);
    window.addEventListener('beforeunload',()=>{clearInterval(heartbeat);clearTimeout(appContextTimer);appActions.dispose();},{once:true});
  }
  async function renameConversation(c,title){
    if(c.sessionId)state.config=await window.api.setSessionTitle({sessionId:c.sessionId,title});
    c.title=title;c.customTitle=true;await refreshSessions();renderTopbar();publishActionContext();
  }

  // ================= 主题 =================
  const darkMQ = window.matchMedia('(prefers-color-scheme: dark)');
  function applyLanguage() {
    window.UII18n?.setLanguage(cfg().language);
    document.querySelectorAll('[data-interface-language]').forEach(node=>{node.value=cfg().language==='en'?'en':'zh';});
  }
  function applyTheme() {
    const t = cfg().theme;
    const resolved = t === 'system' ? (darkMQ.matches ? 'dark' : 'light') : t;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.setProperty('--fs', (cfg().fontSize || 14) + 'px');
    const seg = $('#theme-seg');
    seg.innerHTML = '';
    for (const [id, ic, label] of [['light', 'sun', '浅色'], ['dark', 'moon', '深色'], ['system', 'monitor', '跟随系统']]) {
      seg.append(h('button', { class: t === id ? 'on' : '', title: ()=>tr(label), html: I[ic], onclick: () => runAppAction('theme.set',{theme:id},()=>setTheme(id)) }));
    }
  }
  async function setTheme(t) {
    await setConfig({ theme: t });
    applyTheme();
  }
  function toggleTheme() {
    return setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  }
  listen(darkMQ, 'change', applyTheme);

  // ================= 弹出菜单 =================
  let menuClose = null;
  function openMenu(anchor, items, opts = {}) {
    closeMenu();
    const menu = $('#menu');
    menu.innerHTML = '';
    if(opts.component)menu.append(opts.component);
    for (const it of items) {
      if (it === 'sep') {
        menu.append(h('div', { class: 'menu-sep' }));
        continue;
      }
      if (it.title) {
        menu.append(h('div', { class: 'menu-title', text: ()=>tr(it.title) }));
        continue;
      }
      menu.append(
        h(
          'button',
          {
            class: 'menu-item' + (it.danger ? ' danger' : ''),
            onclick: (e) => {
              e.stopPropagation();
              closeMenu();
              return it.onClick && it.onClick();
            },
          },
          it.icon ? icon(it.icon) : null,
          h('span', { class: 'mi-text' }, h('b', { style: { fontWeight: 500 }, class: it.mono ? 'mono' : '', text: ()=>(it.label) }), it.desc ? h('span', { text: ()=>(it.desc) }) : null),
          it.right ? h('span', { class: 'mi-right', text: ()=>(it.right) }) : null,
          it.checked ? icon('check', 'mi-check') : null
        )
      );
    }
    menu.classList.remove('hidden');
    menu.style.minWidth = (opts.width || 240) + 'px';
    const r = anchor.getBoundingClientRect();
    const mh = menu.offsetHeight;
    const mw = menu.offsetWidth;
    let top = r.bottom + 6;
    if (opts.above || top + mh > window.innerHeight - 10) top = Math.max(10, r.top - mh - 6);
    let left = opts.alignRight ? r.right - mw : r.left;
    left = Math.min(Math.max(10, left), window.innerWidth - mw - 10);
    menu.style.top = top + 'px';
    menu.style.left = left + 'px';
    anchor.classList.add('open');
    const onDoc = (e) => {
      if (!menu.contains(e.target)) closeMenu();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') closeMenu();
    };
    const register = setTimeout(() => document.addEventListener('mousedown', onDoc), 0);
    listen(document, 'keydown', onKey);
    menuClose = () => {
      clearTimeout(register);
      anchor.classList.remove('open');
      document.removeEventListener('mousedown', onDoc);
      unlisten(document, 'keydown', onKey);
    };
  }
  function closeMenu() {
    $('#menu').classList.add('hidden');
    if (menuClose) menuClose();
    menuClose = null;
  }

  // ================= 弹窗 =================
  function openModal(title, body, { width, onClose } = {}) {
    const root = $('#modal-root');
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      onClose?.();
      mask.remove();
      unlisten(document, 'keydown', onKey);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    const modal = h('div', { class: 'modal', style: width ? { width: `min(${width}px, calc(100vw - 48px))` } : null },
      h('div', { class: 'modal-head' }, h('h2', { text: ()=>(title) }), h('button', { class: 'icon-btn', html: I.x, onclick: () => close() })),
      h('div', { class: 'modal-body' }, body)
    );
    const mask = h('div', { class: 'modal-mask', onmousedown: (e) => e.target === mask && close() }, modal);
    mask.closeDialog = close;
    root.append(mask);
    listen(document, 'keydown', onKey);
    return close;
  }
  function confirmDialog(title, text, okLabel = tr('确定'), danger = false) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        close();
        resolve(v);
      };
      const body = h('div', null,
        h('p', { style: { margin: '4px 0 18px', color: 'var(--text-2)', lineHeight: 1.6, whiteSpace: 'pre-line' }, text:()=>(text) }),
        h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
          h('button', { class: 'btn', text: ()=>(tr("取消")), onclick: () => finish(false) }),
          h('button', { class: 'btn ' + (danger ? 'accent' : 'primary'), text: ()=>(okLabel), onclick: () => finish(true) })
        )
      );
      const close = openModal(title, body, { width: 420, onClose: () => { if (!done) { done = true; resolve(false); } } });
    });
  }
  function lightbox(src) { window.CrabImageViewer.open(src); }
  function enhanceImage(img) {
    img.tabIndex = 0;
    img.setAttribute('role', 'button');
    bindUI(img,"@aria-label",()=>(tr("放大预览：") + (img.alt || tr("图片"))));
    listen(img, 'click', () => lightbox(img.src));
    listen(img, 'keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); lightbox(img.src); }
    });
    return img;
  }

  // ================= Markdown =================
  marked.setOptions({ gfm: true, breaks: false });
  function renderMarkdown(el, text, final = true, sourceLines = false, group = false) {
    const content = DOMPurify.sanitize(marked.parse(text || ''), {
      USE_PROFILES: { html: true }, RETURN_DOM_FRAGMENT: true,
      FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'video', 'audio', 'source'],
      FORBID_ATTR: ['style', 'id', 'name', 'srcset', ...(group?['class','contenteditable','autofocus','tabindex']:[])], ALLOW_DATA_ATTR: false,
      ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|file|blob):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
    });
    // 在挂进页面前处理图片；远程图片只留链接，本地生成图和粘贴图照常显示。
    for (const img of content.querySelectorAll('img')) {
      try {
        const src = (img.getAttribute('src') || '').trim();
        if (!src) { img.remove(); continue; }
        const url = new URL(src.startsWith('//') ? 'https:' + src : src, document.baseURI);
        if (/^https?:$/.test(url.protocol)) img.replaceWith(h('a', { href: url.href, text: ()=>(img.alt || tr("查看远程图片")) }));
        else if (!['file:', 'data:', 'blob:'].includes(url.protocol) || (url.protocol === 'file:' && url.hostname)) img.remove();
      } catch { img.remove(); }
    }
    el.replaceChildren(content);
    enhance(el, final);
    if (sourceLines) {
      // 顶层 Markdown 块一一对应时记录源码位置；原始 HTML 等复杂情况不推测。
      const tokens = marked.lexer(text || '');
      const blocks = tokens.filter((token) => token.type !== 'space');
      const tags = { heading: /^H[1-6]$/, paragraph: /^P$/, code: /^DIV$/, list: /^(UL|OL)$/, table: /^TABLE$/, blockquote: /^BLOCKQUOTE$/, hr: /^HR$/ };
      if (blocks.length === el.children.length && blocks.every((token, i) => tags[token.type]?.test(el.children[i].tagName))) {
        let line = 1, index = 0;
        for (const token of tokens) {
          if (token.type !== 'space') {
            const block = el.children[index++];
            block.dataset.sourceStart = line;
            block.dataset.sourceEnd = line + token.raw.trimEnd().split('\n').length - 1;
          }
          line += (token.raw.match(/\n/g) || []).length;
        }
      }
    }
    window.Panel?.enhance(el);
  }
  function enhance(el, final) {
    const headingIds = new Set();
    el.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((heading) => {
      const slug = heading.id || heading.textContent.trim().toLowerCase().replace(/[^\p{L}\p{N}_\s-]/gu, '').replace(/\s/g, '-') || 'section';
      let id = slug, n = 0;
      while (headingIds.has(id)) id = slug + '-' + (++n);
      headingIds.add(id); heading.id = id;
    });
    el.querySelectorAll('a[href]').forEach((a) => { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener noreferrer'); });
    el.querySelectorAll('pre > code').forEach((code) => {
      const pre = code.parentElement;
      if (pre.parentElement.classList.contains('code-block')) return;
      const lang = ((code.className.match(/language-([\w+#.-]+)/) || [])[1] || '').toLowerCase();
      const block = h('div', { class: 'code-block' });
      const copyBtn = h('button', { onclick: () => copyText(code.textContent) }, h('span', { html: I.copy }), ()=>(tr("复制")));
      block.append(h('div', { class: 'code-head' }, h('span', { text: ()=>(lang || 'text') }), copyBtn));
      pre.replaceWith(block);
      block.append(pre);
      try {
        if (lang && hljs.getLanguage(lang)) hljs.highlightElement(code);
        else if (final && code.textContent.length < 8000) {
          const r = hljs.highlightAuto(code.textContent);
          if (r.relevance > 5) {
            code.innerHTML = r.value;
            code.classList.add('hljs');
          }
        }
      } catch {}
    });
    el.querySelectorAll('img').forEach(enhanceImage);
  }
  function highlightCode(text, filePath, maxLength = 60000) {
    const ext = (filePath || '').split('.').pop().toLowerCase();
    const map = { js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', tsx: 'typescript', jsx: 'javascript', py: 'python', rb: 'ruby', rs: 'rust', go: 'go', sh: 'bash', zsh: 'bash', md: 'markdown', yml: 'yaml', h: 'c', hpp: 'cpp', cc: 'cpp', kt: 'kotlin', vue: 'xml', html: 'xml', svelte: 'xml' };
    const lang = map[ext] || ext;
    try {
      if (lang && hljs.getLanguage(lang) && text.length < maxLength) return hljs.highlight(text, { language: lang }).value;
    } catch {}
    return esc(text);
  }

  // ================= 侧边栏：会话列表 =================
  let sessionsRequest = 0;
  async function refreshSessions() {
    const request = ++sessionsRequest, cwd = workspace(), all = !!cfg().sidebarAllWorkspaces;
    const paths = all ? [...new Set([cwd, ...(cfg().workspaces || [])])] : [cwd];
    const groups = new Map(), errors = []; let next = 0;
    const worker = async () => {
      while (next < paths.length) {
        const path = paths[next++], cached = state.sessionCache.get(path);
        if (path !== cwd && cached && Date.now() - cached.at < 60000) { groups.set(path, cached.items); continue; }
        try {
          const result = await window.api.listSessions(path);
          if (!Array.isArray(result)) throw new Error('对话列表格式不正确');
          const items = result.map(s => ({...s, cwd:path}));
          state.sessionCache.set(path, {items, at:Date.now()}); groups.set(path, items);
        } catch (error) { errors.push(error); groups.set(path, cached?.items || state.sessions.filter(s => (s.cwd || cwd) === path)); }
      }
    };
    await Promise.all([worker(), worker()]);
    if (request !== sessionsRequest || cwd !== workspace() || all !== !!cfg().sidebarAllWorkspaces) return;
    state.sessions = paths.flatMap(path => groups.get(path) || []).sort((a,b) => (b.mtime || 0) - (a.mtime || 0));
    if (errors.length) reportError(errors[0]);
    for (const s of state.sessions) {
      const c = findConvBySession(s.id, s.cwd);
      if (c && !c.customTitle) c.title = s.title;
    }
    renderSidebar();
    renderTopbar();
  }

  function findConvBySession(id, cwd) {
    for (const c of state.convs.values()) if (c.sessionId === id && (!cwd || c.cwd === cwd)) return c;
    return null;
  }

  async function setAllWorkspaces(value) {
    await setConfig({sidebarAllWorkspaces:!!value});
    await refreshSessions();
  }
  function receiveTaskList(tasks) {
    state.tasks = Array.isArray(tasks) ? tasks : [];
    renderSidebar(false);
  }

  function isDelegationArchived(s){return (cfg().delegationArchives||[]).some(a=>a.cwd===(s.cwd||workspace())&&a.sessionId===(s.sessionId||s.id));}
  function renderSidebar(publish = true) {
    if (publish) pushRemoteState();
    $('#ws-name').textContent = basename(workspace());
    $('#btn-workspace').title = workspace();
    const list = $('#conv-list');
    list.innerHTML = '';
    const q = $('#search').value.trim().toLowerCase();
    const active = state.convs.get(state.active);
    const all = !!cfg().sidebarAllWorkspaces;
    $('#all-workspaces').checked = all;
    const tasks = new Map(state.tasks.map(t => [t.key,t]));
    for (const c of state.convs.values()) if (c.started) tasks.set(c.key,{...c});
    const matches = s => !q || String(s.title || '').toLowerCase().includes(q) || (all && String(s.cwd || '').toLowerCase().includes(q));
    const running = [...tasks.values()].filter(c => c.running && !c.archived && !isDelegationArchived(c) && matches(c));
    if (running.length) {
      list.append(h('div', {class:'group-label',text:()=>(tr("进行中"))}));
      for (const c of running) list.append(convItem({id:c.sessionId||c.key,convKey:c.key,title:c.title||tr('运行中的对话'),cwd:c.cwd,task:true,running:true},active));
    }
    const items = state.sessions.map((s) => ({ ...s }));
    // 还没有落盘的新对话（刚发出第一条消息）
    for (const c of state.convs.values()) {
      if (!all && c.cwd !== workspace()) continue;
      const draft = c === active ? input.value : c.draftText;
      const attachments = c === active ? state.attachments : c.draftAttachments;
      if (!c.started && !draft && !attachments?.length && !c.customPreferences && !c.preferenceUpdate) continue;
      if (c.sessionId && items.some((s) => s.id === c.sessionId && (s.cwd || workspace()) === c.cwd)) continue;
      items.unshift({ id: c.sessionId || c.key, title: (!c.started && draft ? draft.trim().slice(0, 48) : c.title) || tr('新对话'), cwd:c.cwd, mtime: Date.now(), pinned: false, convKey: c.key });
    }
    const filtered = items.filter(s => !isDelegationArchived(s) && matches(s) && !running.some(c => (c.key === s.convKey || c.sessionId === s.id) && c.cwd === (s.cwd || workspace())));
    sidebarTitlePrefixes = new Map();
    for (const s of [...items, ...running]) { const p = titlePrefix(s.title); if (p) { const k = (s.cwd || workspace()) + '\0' + p; sidebarTitlePrefixes.set(k, (sidebarTitlePrefixes.get(k) || 0) + 1); } }
    if (!filtered.length) {
      if (!running.length) list.append(h('div', { class: 'conv-empty', text: ()=>q?tr('没有匹配的对话'):all?tr('工作区中还没有对话'):tr('这个工作区还没有对话')+'\n'+tr('发送第一条消息开始吧') }));
      return;
    }
    const now = new Date();
    const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const groups = [['置顶', []], ['今天', []], ['昨天', []], ['最近 7 天', []], ['最近 30 天', []], ['更早', []]];
    for (const s of filtered) {
      const g = s.pinned ? 0 : s.mtime >= day0 ? 1 : s.mtime >= day0 - 864e5 ? 2 : s.mtime >= day0 - 7 * 864e5 ? 3 : s.mtime >= day0 - 30 * 864e5 ? 4 : 5;
      groups[g][1].push(s);
    }
    for (const [label, arr] of groups) {
      if (!arr.length) continue;
      list.append(h('div', { class: 'group-label', text: ()=>tr(label) }));
      for (const s of arr) list.append(convItem(s, active));
    }
  }

  // 标题形如「项目 · 任务」：同一工作区里重复出现的项目名在侧栏省掉，只显示任务（完整标题仍在悬停提示里）。
  let sidebarTitlePrefixes = new Map();
  function titlePrefix(title) { const m = /^(.{1,48}?) · (.+)$/u.exec(String(title || '')); return m ? m[1] : ''; }
  function sidebarTitle(title, cwd) {
    const p = titlePrefix(title);
    if (!p || !(p === basename(cwd) || (sidebarTitlePrefixes.get(cwd + '\0' + p) || 0) >= 2)) return title;
    return String(title).slice(p.length + 3);
  }
  function convItem(s, active) {
    const cwd = s.cwd || workspace();
    const conv = s.convKey ? state.convs.get(s.convKey) : findConvBySession(s.id,cwd);
    const foreign = !conv && state.tasks.find(c => c.cwd === cwd && (c.key === s.convKey || c.sessionId === s.id));
    const showWorkspace = s.task || cfg().sidebarAllWorkspaces;
    const isActive = active && ((conv && conv.key === active.key) || (active.sessionId && active.sessionId === s.id && active.cwd === cwd));
    const moreBtn = h('button', { class: 'icon-btn more', html: I.more, title: ()=>(tr("更多")) });
    const el = h('div', { class: 'conv-item' + (isActive ? ' active' : '') + (showWorkspace ? ' with-workspace' : ''), title: ()=>(s.title + '\n' + cwd), role:'button',tabindex:0 },
      conv?.running || s.running ? h('span', { class: 'run-crab', html: crab('working') }) : null,
      s.pinned ? icon('pin', 'pin-mark') : null,
      h('span', {class:'conv-copy'},h('span', { class: 'title', text: ()=>(sidebarTitle(s.title, cwd)) }),showWorkspace ? h('span',{class:'conv-workspace',text:()=>(basename(cwd)),title:()=>(cwd)}) : null),
      conv && conv.unread && !isActive ? h('span', { class: 'unread' }) : null,
      foreign ? null : moreBtn
    );
    listen(el, 'click', (e) => {
      if (moreBtn.contains(e.target)) return;
      if (foreign || (s.task && !conv)) return window.api.focusTask(foreign?.key || s.convKey);
      return runAppAction('conversation.switch',{ref:conv?convRef(conv):'session:'+s.id},()=>focusTaskView({convKey:conv?.key,sessionId:s.id,title:s.title,cwd}));
    });
    listen(el,'keydown',e=>{if(e.target===el && ['Enter',' '].includes(e.key)){e.preventDefault();el.click();}});
    listen(moreBtn, 'click', (e) => {
      e.stopPropagation();
      const sid = conv ? conv.sessionId : s.id;
      openMenu(moreBtn, [
        { label: ()=>tr("重命名"), icon: 'edit', onClick: () => renameItem(el, s, conv) },
        sid && { label: ()=>(s.pinned ? tr("取消置顶") : tr("置顶")), icon: 'pin', onClick: () => runAppAction('conversation.pin',{ref:conv?convRef(conv):'session:'+sid},()=>togglePin(sid)) },
        sid && { label: ()=>tr("在终端中继续"), icon: 'terminal', onClick: () => copyText(resumeCommand(sid, cwd), tr('命令已复制，粘贴到终端即可继续')) },
        sid && { label: ()=>tr("复制会话 ID"), icon: 'copy', onClick: () => copyText(sid) },
        'sep',
        sid && { label: ()=>tr("删除对话"), icon: 'trash', danger: true, onClick: () => runAppAction('conversation.delete',{ref:conv?convRef(conv):'session:'+sid},()=>deleteSession(sid,conv,cwd)) },
      ].filter(Boolean));
    });
    return el;
  }

  function renameItem(el, s, conv) {
    const titleEl = el.querySelector('.title');
    const input = h('input', { class: 'conv-rename', value: s.title });
    titleEl.replaceWith(input);
    input.focus();
    input.select();
    const commit = async (save) => {
      const v = input.value.trim();
      if (save && v) {
        const sid = conv ? conv.sessionId : s.id;
        await runAppAction('conversation.rename',{name:v,ref:conv?convRef(conv):'session:'+sid},async()=>{
          if(sid)state.config=await window.api.setSessionTitle({sessionId:sid,title:v});
          if(conv){conv.title=v;conv.customTitle=true;}
        });
      }
      refreshSessions();
    };
    listen(input, 'keydown', (e) => {
      if (e.key === 'Enter') return commit(true);
      if (e.key === 'Escape') return commit(false);
    });
    listen(input, 'blur', () => commit(true));
    listen(input, 'click', (e) => e.stopPropagation());
  }

  async function togglePin(sid) {
    const pinned = cfg().pinned.includes(sid) ? cfg().pinned.filter((x) => x !== sid) : [sid, ...cfg().pinned];
    await setConfig({ pinned });
    refreshSessions();
  }

  async function deleteSession(sid, conv, cwd = conv?.cwd || workspace(), {remote=false,confirmed=false,stopTerminals=false,remoteEpoch,actionConfirmed=false}={}) {
    if(remote)await window.api.validateRemoteEpoch(remoteEpoch);
    const terminalRunning = conv && window.Panel?.canDelete?.(conv) === false;
    if(remote&&!confirmed)return {ok:false,error:'请先在手机上确认删除'};
    if(remote&&terminalRunning&&!stopTerminals)return {ok:false,needsTerminalConfirmation:true,error:'这个对话的终端仍在运行，删除会停止终端'};
    const ok = remote || actionConfirmed || await confirmDialog(()=>(tr("删除对话")), ()=>(tr("对话记录会被移到废纸篓（终端里的 claude --resume 也将看不到它）。") + (terminalRunning ? tr("终端仍在运行，删除会停止终端。") : '') + tr("确定删除吗？")), ()=>(tr("删除")), true);
    if (!ok) return;
    if(conv?.deleting)throw new Error('这个对话正在删除');
    if(conv)conv.deleting=true;
    try{
      if (conv && window.Panel?.closeConversation && await window.Panel.closeConversation(conv,{confirmed:true}) === false) throw new Error('终端未能停止，对话未删除');
      // Main owns the complete stop-and-trash transaction; a send cannot restart
      // the CLI between separate close and delete IPC requests.
      await window.api.deleteSession(cwd, sid, remote?remoteEpoch:undefined);
      if(conv)endRun(conv);
    }finally{if(conv)conv.deleting=false;}
    state.sessionCache.delete(cwd);
    if (conv) {
      conv.thread.remove();
      state.convs.delete(conv.key);
      if (state.active === conv.key) newConversation();
    }
    await refreshSessions();
    return {ok:true,deleted:true,sessionId:sid,cwd};
  }

  const shellQuote = (value) => "'" + String(value).replace(/'/g, "'\\''") + "'";
  const resumeCommand = (sid, cwd) => `cd ${shellQuote(cwd)} && claude --resume ${shellQuote(sid)}`;

  // ================= 工作区 =================
  function workspaceMenu(anchor) {
    const items = [{ title: '最近的工作区' }];
    for (const w of cfg().workspaces) {
      items.push({ label: basename(w), desc: shortPath(w), icon: 'folder', checked: w === workspace(), onClick: () => runAppAction('workspace.switch',{name:w},()=>switchWorkspace(w)) });
    }
    if (!cfg().workspaces.length) items.push({ label: shortPath(workspace()), icon: 'folder', checked: true });
    items.push('sep', { label: ()=>tr("打开文件夹…"), icon: 'folderOpen', right: '⌘O', onClick: pickWorkspace });
    if (cfg().workspaces.includes(workspace())) items.push({ label: ()=>tr("从列表移除当前工作区"), icon: 'x', onClick: removeWorkspace });
    openMenu(anchor, items, { width: 280 });
  }
  async function pickWorkspace() {
    const p = await window.api.pickWorkspace();
    if (!p) return;
    state.config = await window.api.getConfig();
    afterWorkspaceChange();
  }
  async function switchWorkspace(w) {
    if (w === workspace()) return;
    await setConfig({ currentWorkspace: w, workspaces: [w, ...cfg().workspaces.filter((x) => x !== w)] });
    afterWorkspaceChange();
  }
  async function removeWorkspace() {
    state.config = await window.api.removeWorkspace(workspace());
    afterWorkspaceChange();
  }
  function afterWorkspaceChange() {
    state.files = { cwd: null, list: [], at: 0 };
    newConversation();
    refreshSessions();
  }

  // ================= 对话对象 =================
  function makeConv({ key, sessionId = null, title = '', cwd = workspace() }) {
    const conv = {
      key,
      sessionId,
      title,
      cwd,
      thread: h('div', { class: 'thread' }),
      started: !!sessionId,
      running: false,
      historyLoad: null,
      historyError: '',
      historyNotice: null,
      contentRevision: 0,
      turn: null,
      aiBody: null,
      aiBlocks: null,
      thinking: new Set(),
      live: new Map(), // `${msgId}:${index}` -> block
      streamed: new Set(),
      tools: new Map(), // tool_use_id -> card
      perms: new Map(),
      model: '',
      preferences: defaultPreferences(),
      modelRef: sessionId ? null : state.config.model || '',
      inputHistory: [],
      slashCommands: defaultCommands,
      todos: null,
      outTokens: 0,
      msgTokens: 0,
      liveChars: 0,
      thinkTokens: 0,
      startedAt: 0,
      status: null,
      phase: '',
      context: 0,
      contextWindow: 200000,
      cost: 0,
      unread: false,
      customTitle: false,
    };
    state.convs.set(key, conv);
    $('#threads').append(conv.thread);
    return conv;
  }

  function newConversation(cwd,{transitionApproved=false,reuseEmpty=true}={}) {
    if(typeof cwd!=='string')cwd=workspace();
    // 复用一个空的新对话
    for (const c of state.convs.values()) {
      const active = c.key === state.active;
      const hasDraft = active ? input.value || state.attachments.length : c.draftText || c.draftAttachments?.length;
      if (reuseEmpty && !c.started && !c.running && !hasDraft && !c.customPreferences && !c.preferenceUpdate && !c.pendingAttachments && !c.recording && c.cwd === cwd && c.key===state.active) {
        c.preferences=defaultPreferences();
        c.modelRef=c.preferences.model;
        activate(c.key,{transitionApproved});
        $('#input').focus();
        return c;
      }
    }
    const c = makeConv({ key: 'new-' + uid(),cwd });
    renderEmpty(c);
    activate(c.key,{transitionApproved});
    $('#input').focus();
    return c;
  }

  async function openSession(sessionId, title, cwd, { remote = false,transitionProof,transitionTarget } = {}) {
    const transitionApproved=transitionProof!==undefined;
    if(transitionApproved&&!window.api.appActionInvalidate(transitionProof,transitionTarget))throw Error('手机授权已失效');
    const existing = findConvBySession(sessionId, cwd);
    if (existing && !existing.historyError && !existing.evicted) { activate(existing.key,{transitionApproved}); return existing; }
    const c = existing || makeConv({ key: 'history-' + uid(), sessionId, title, cwd: cwd || workspace() });
    const request = { revision: c.contentRevision };
    c.evicted = false;
    c.historyLoad = request;
    c.historyError = '';
    c.historyNotice?.remove();
    const status = h('div', { class: 'live-status' }, h('span', { class: 'spinner' }), ()=>(tr("加载对话记录…")));
    c.historyNotice = status;
    activate(c.key,{transitionApproved});
    c.thread.append(status);
    try {
      const events = await (remote ? window.api.loadRemoteSession(c.cwd, sessionId) : window.api.loadSession(c.cwd, sessionId));
      if (state.convs.get(c.key) !== c || c.historyLoad !== request) return null;
      if (c.contentRevision !== request.revision) throw new Error('对话已有新内容，已保留新消息。请重试加载历史记录。');
      if (!Array.isArray(events)) throw new Error('对话记录格式不正确');
      c.thread.innerHTML = '';
      c.historyNotice = null;
      for (const ev of events) handleEvent(c, ev);
      closeAI(c);
      c.turn = null;
      if (!events.length) c.thread.append(h('div', { class: 'divider', text: ()=>(tr("这个对话没有可显示的消息")) }));
      if (state.active === c.key) {renderComposer();scrollToBottom(true);}
      return c;
    } catch (error) {
      if (state.convs.get(c.key) !== c || c.historyLoad !== request) return null;
      c.historyError = error?.message || String(error);
      c.historyNotice = h('div', { class: 'err-box', role: 'alert' }, icon('alert'), h('div', null,
        h('div', { text: ()=>(tr("加载对话记录失败：") + c.historyError) }),
        h('button', { class: 'btn', text: ()=>(tr("重试加载")), onclick: () => {
          // 失败已在对话中展示；手机来源的重试仍走专用路径校验。
          openSession(sessionId, title, c.cwd, { remote }).catch(() => {});
        } })
      ));
      c.thread.append(c.historyNotice);
      if (remote) throw error;
      return null;
    } finally {
      status.remove();
      if (c.historyLoad === request) c.historyLoad = null;
      if (state.convs.get(c.key) === c && state.active === c.key) renderComposer();
    }
  }

  let taskFocusRequest = 0, selectionRevision = 0;
  async function focusTaskView(meta) {
    if (typeof meta === 'string') meta = {convKey:meta};
    const request = ++taskFocusRequest, selection = selectionRevision;
    let c = state.convs.get(meta.convKey) || (meta.sessionId && findConvBySession(meta.sessionId,meta.cwd));
    const restore = !!meta.restore && (!c || c.restoreError);
    if (restore) {
      c ||= makeConv({key:meta.convKey,sessionId:meta.sessionId,title:meta.title,cwd:meta.cwd});
      c.started = true; c.restoreQueue = []; c.restoreBytes = 0; c.awaitStreamStart = true;
      c.permissionMode = meta.permissionMode || 'default'; c.modelRef = meta.modelRef || null;
      c.preferences={...c.preferences,model:meta.modelRef??c.preferences.model,permissionMode:c.permissionMode};
      c.historyLoad = {restore:true}; c.restoreError = false; c.historyError = '';
      c.running = !!meta.running;
    }
    const cwd = c?.cwd || meta.cwd || workspace();
    try {
      if (cwd !== workspace()) { await setConfig({currentWorkspace:cwd}); state.files = {cwd:null,list:[],at:0}; }
      if (request === taskFocusRequest && selection === selectionRevision) {
        if (c) activate(c.key,{transitionProof:meta.transitionProof,transitionTarget:meta.transitionTarget});
        else return await openSession(meta.sessionId,meta.title,cwd,{transitionProof:meta.transitionProof,transitionTarget:meta.transitionTarget});
      }
      if (!restore) return c;
      c.historyNotice?.remove();
      const notice = h('div',{class:'live-status',text:()=>(tr("正在恢复任务记录…"))}); c.historyNotice=notice; c.thread.append(notice);
      const history = meta.sessionId ? await window.api.loadSession(cwd,meta.sessionId) : [];
      if (state.convs.get(c.key) !== c || !c.restoreQueue) return c;
      if (!Array.isArray(history)) throw new Error('对话记录格式不正确');
      const events = window.TaskHistory.merge(history,c.restoreQueue);
      c.restoreQueue = null; c.thread.replaceChildren(); c.historyNotice = null;
      clearInterval(c.timer);c.status=null;
      for(const block of c.thinking)finishThinking(block);
      closeAI(c); c.turn=null; c.tools.clear(); c.live.clear(); c.streamed.clear();c.perms.clear();
      for (const event of events) deliverConversationEvent(c,event);
      if (c.running && !c.status) beginRun(c);
      if (!events.length) c.thread.append(h('div',{class:'divider',text:()=>(tr("任务仍在运行，等待后续回复…"))}));
    } catch (error) {
      if (c && restore && state.convs.get(c.key) === c) {
        const events=c.restoreQueue || []; c.restoreQueue=null;
        c.historyNotice?.remove();c.restoreError=true;c.historyError=error.message||String(error);
        for (const event of window.TaskHistory.merge([],events)) deliverConversationEvent(c,event);
        c.historyNotice=h('div',{class:'err-box',role:'alert'},h('span',{text:()=>(tr("恢复历史失败：")+(messageUI(error.message)||error))}),h('button',{class:'btn',text:()=>(tr("重试恢复")),onclick:()=>focusTaskView({...meta,restore:true})}));
        c.thread.append(c.historyNotice);
      } else throw error;
    } finally {
      if (c && restore) { c.historyLoad=null; if(state.active===c.key)renderComposer(); }
      refreshSessions();
    }
    return c;
  }

  function evictInactiveConvDoms(maxMounted = 6) {
    const candidates = [...state.convs.values()].filter((c) =>
      c && c.key !== state.active && !c.evicted && !c.running && !c.historyLoad && !c.deleting
      && !c.delegated && !(c.perms && c.perms.size) && c.started && c.sessionId
    );
    if (candidates.length <= maxMounted) return 0;
    candidates.sort((a, b) => (conversationVisits.get(b.key) || 0) - (conversationVisits.get(a.key) || 0));
    let evicted = 0;
    for (const c of candidates.slice(maxMounted)) {
      clearInterval(c.timer);
      c.status = null;
      c.thread.innerHTML = '';
      c.tools.clear();
      c.live.clear();
      c.streamed.clear();
      c.evicted = true;
      evicted++;
    }
    return evicted;
  }

  function activate(key,{transitionApproved=false,transitionProof,transitionTarget}={}) {
    if(transitionProof!==undefined){if(!window.api.appActionInvalidate(transitionProof,transitionTarget))throw Error('手机授权已失效');}
    else if(state.active!==key&&!transitionApproved&&typeof window.api.appActionInvalidate==='function'&&!window.api.appActionInvalidate())throw Error('对话切换前无法撤销手机授权');
    if (state.active !== key) {
      closeMenu();
      const previous = activeConv();
      if (previous) {
        previous.draftText = input.value;
        previous.draftAttachments = state.attachments;
      }
      const next = state.convs.get(key);
      if (previous?.recording) window.api.voiceStop().catch(reportError);
      state.history = next?.inputHistory || [];
      state.slashCommands = next?.slashCommands || defaultCommands;
      input.value = next?.draftText || '';
      state.attachments = next?.draftAttachments || [];
      state.historyIdx = -1;
      hidePopup();
      renderAttachments();
      autosize();
    }
    selectionRevision++;
    state.active = key;
    const opening=state.convs.get(key);if(opening?.delegated)parkDelegatedConversation(opening);
    conversationVisits.set(key,Date.now());if(conversationVisits.size>256)conversationVisits.delete(conversationVisits.keys().next().value);
    evictInactiveConvDoms();
    if (opening && opening.evicted && !opening.historyLoad && !opening.running && opening.sessionId) {
      Promise.resolve().then(() => openSession(opening.sessionId, opening.title, opening.cwd, { transitionApproved: true }).catch(() => {}));
    }
    publishActionContext();
    for (const c of state.convs.values()) c.thread.classList.toggle('hidden', c.key !== key);
    const c = state.convs.get(key);
    if (c) c.unread = false;
    state.stick = true;
    renderSidebar();
    renderTopbar();
    renderComposer();
    renderTodoDock();
    scrollToBottom(true);
    if (window.Panel?.switchConversation) window.Panel.switchConversation(c,c?.cwd);
    else window.Panel?.conversationChanged();
    refreshProviderQuota();
  }
  function parkDelegatedConversation(c){
    if(!c||state.convs.get(c.key)!==c)return;
    c.thread.remove();$('#threads').append(c.thread);c.thread.classList.toggle('hidden',state.active!==c.key);
  }
  function receiveDelegation(event){
    if(!event||typeof event.convKey!=='string')return;
    if(event.type==='start'){
      let c=state.convs.get(event.convKey);if(c)return;
      c=makeConv({key:event.convKey,title:event.title,cwd:event.cwd});c.started=true;c.customTitle=true;c.delegated=true;c.delegationBaseTitle=event.title;c.permissionMode='acceptEdits';c.modelRef=event.model;c.preferences={...c.preferences,model:event.model,permissionMode:c.permissionMode};
      c.thread.classList.add('hidden');c.turn=h('div',{class:'turn'});c.thread.append(c.turn);c.turn.append(h('div',{class:'divider',text:()=>(tr("来自 Claude 的派活"))}),userMessage(event.task));beginRun(c);c.unread=true;
      const parent=state.convs.get(event.parentKey);if(parent&&cfg().delegationAutoOpen!==false)window.Panel?.openDelegation(parent,c);
      renderSidebar();pushRemoteState();return;
    }
    const c=state.convs.get(event.convKey);if(!c)return;
    if(event.type==='permission'){c.phase=tr('在等你批准');updateStatus(c);}
    if(event.type==='finished'){
      c.delegationResult=event;c.delegationDiffs=event.diffs||[];
      if(event.archived){cfg().delegationArchives=[event.archived,...(cfg().delegationArchives||[]).filter(x=>x.sessionId!==event.archived.sessionId||x.cwd!==event.archived.cwd)].slice(0,200);c.archived=true;}
      if(c.title===c.delegationBaseTitle)c.title=c.delegationBaseTitle+(event.cancelled?tr(' · 已中断'):event.failed?tr(' · 出错'):tr(' · 已完成'));
      renderSidebar();window.Panel?.delegationFinished?.(c);pushRemoteState();
    }
  }
  window.api.onDelegation?.(receiveDelegation);
  const activeConv = () => state.convs.get(state.active);

  function renderEmpty(conv) {
    conv.thread.innerHTML = '';
    const sugg = h('div', { class: 'suggestions' });
    SUGGESTIONS.forEach((s, i) =>
      sugg.append(
        h('button', { class: 'suggestion', onclick: () => {
          $('#input').value = SUGGESTION_PROMPTS[i];
          autosize();
          $('#input').focus();
          renderComposer();
        } }, icon(s.icon), h('div', null, h('b', { text: ()=>tr(s.title) }), h('span', { text: ()=>tr(s.text) })))
      )
    );
    conv.thread.append(
      h('div', { class: 'empty' },
        h('div', { class: 'walker', html: crab('hello') }),
        h('h1', { text: ()=>(greeting()) }),
        h('div', { class: 'sub' }, icon('folder'), h('button', { text: ()=>(shortPath(conv.cwd)), title: ()=>(tr("切换工作区")), onclick: (e) => workspaceMenu(e.currentTarget) })),
        sugg
      )
    );
  }
  function greeting() {
    const hr = new Date().getHours();
    if (hr < 5) return tr('夜深了，一起把它搞定？');
    if (hr < 11) return tr('早上好，今天要做点什么？');
    if (hr < 14) return tr('中午好，有什么要我帮忙的？');
    if (hr < 18) return tr('下午好，今天要做点什么？');
    return tr('晚上好，有什么要我帮忙的？');
  }

  // ================= 顶栏 / 底栏 =================
  function prettyModel(id) {
    if (!id) return '';
    if (id.startsWith('ext:')) return id.slice(id.indexOf('/') + 1);
    const m = id.match(/claude-([a-z]+)-(\d+)-(\d+)/);
    if (m) return m[1][0].toUpperCase() + m[1].slice(1) + ' ' + m[2] + '.' + m[3] + (id.includes('[1m]') ? ' (1M)' : '');
    const found = MODELS.find((x) => x.id === id);
    return found ? found.name : id;
  }
  function renderTopbar() {
    const c = activeConv();
    bindUI($('#conv-title'),"textContent",()=>(c && c.started ? c.title || tr("新对话") : tr("新对话")));
    const parts = [];
    if (c && c.model) parts.push(prettyModel(c.model));
    parts.push(shortPath(c ? c.cwd : workspace()));
    $('#conv-sub').textContent = parts.join(' · ');
    const rb = $('#btn-resume');
    rb.classList.toggle('hidden', !(c && c.sessionId));
    rb.replaceChildren(h('span',{html:I.terminal}),h('span',{text:()=>tr('终端继续')}));
  }

  function renderFoot() {
    const c = activeConv();
    const left = $('#foot-left');
    left.innerHTML = '';
    left.append(
      h('button', { html: I.folder, title: ()=>(tr("在 Finder 中显示")), onclick: () => window.api.open(c ? c.cwd : workspace()) }),
      h('span', { text: ()=>(shortPath(c ? c.cwd : workspace())) })
    );
    const right = $('#foot-right');
    right.innerHTML = '';
    if (c && c.cost) right.append(h('span', { title: ()=>(tr("按 API 价格估算；订阅用户消耗的是额度，不会按此扣费")), text: ()=>(tr("本对话约 $") + c.cost.toFixed(3) + tr("（估算）")) }));
    const globalVersion=state.cliUpdates?.current||state.info?.version?.split(' ')[0];
    const version=c?.cliVersion||globalVersion,targetVersion=state.cliUpdates?.pendingVersion||globalVersion;
    let movement='换成';
    if(version&&targetVersion){const from=version.split('.').map(Number),to=targetVersion.split('.').map(Number);for(let i=0;i<3;i++){if(to[i]===from[i])continue;if(to[i]<from[i])movement='换回';break;}}
    if(version)right.append(h('span',{text:()=>((c?.cost?'· ':'')+'CLI '+version+(c?.cliVersion&&targetVersion&&c.cliVersion!==targetVersion?(c.running?tr(" · 这轮结束后"):tr(" · 下次发送"))+tr(movement)+' '+targetVersion:''))}));
    if(state.cliUpdates?.available)right.append(h('button',{class:'chip-btn',style:{color:'var(--danger,#c44)'},text:()=>(tr("● 有新版 ")+state.cliUpdates.latest),onclick:()=>openSettings('Claude CLI')}));
  }

  // ================= 官方 Claude 登录（真实授权） =================
  // 授权由受保护的官方 CLI 发起并在 CLI 内确认；这里只负责入口、进度和返回原对话。
  let claudeLoginPromise = null;

  function claudeLoginErrorText(error) {
    const text = String(error?.message || '');
    const tail = text.split('Error: ').pop().trim();
    return /授权窗口|网络护栏|保护入口|Google Chrome/.test(tail) ? tail : '';
  }

  async function refreshClaudeAuth() {
    try {
      const status = await window.api.setupCheck();
      state.claudeAuth = status.claude || null;
    } catch { state.claudeAuth = null; }
    window.crabClaudeAuth = state.claudeAuth;
    renderComposer();
    return state.claudeAuth;
  }

  function performClaudeLogin() {
    if (claudeLoginPromise) return claudeLoginPromise;
    claudeLoginPromise = (async () => {
      try {
        const result = await window.api.setupLogin('claude');
        if (result && typeof result.status === 'string') return result;
        return { status: 'failed', message: '登录未完成，请重试。' };
      } catch (error) {
        return { status: 'failed', message: claudeLoginErrorText(error) || '登录未完成，请重试。' };
      } finally {
        claudeLoginPromise = null;
      }
    })();
    return claudeLoginPromise;
  }

  function claudeLoginResultText(result) {
    if (result?.status === 'complete') return 'Claude 已登录。';
    if (result?.status === 'cancelled') return '已取消登录，账号状态未更改。';
    return (result && result.message) || '登录未完成，请重试。';
  }

  function setClaudeLoginUi(pending, message) {
    document.querySelectorAll('[data-claude-login]').forEach((button) => { button.disabled = pending; });
    document.querySelectorAll('[data-claude-login-cancel]').forEach((button) => {
      button.disabled = !pending;
      button.classList.toggle('hidden', !pending);
    });
    document.querySelectorAll('[data-claude-login-status]').forEach((node) => {
      bindUI(node, 'textContent', () => tr(message || ''));
      node.classList.toggle('hidden', !message);
    });
    renderComposer();
  }

  function focusConversationInput() {
    if (document.querySelector('.modal-mask')) return;
    const group = document.querySelector('#group-chat-view:not([hidden]) .gc-input-box textarea:not(:disabled)');
    (group?.getClientRects().length ? group : $('#input'))?.focus({preventScroll:true});
  }

  async function runClaudeLoginFromSettings(button) {
    if (claudeLoginPromise) return;
    const dialog = button?.closest?.('.modal-mask');
    setClaudeLoginUi(true, '请在授权窗口完成登录，完成后会自动返回。');
    const result = await performClaudeLogin();
    toast(() => tr(claudeLoginResultText(result)));
    if (result.status === 'complete') {
      setClaudeLoginUi(false, '');
      // 收起「环境与登录」，以及它下面那层设置页；回到原来的对话。
      const underlying = dialog?.previousElementSibling;
      dialog?.closeDialog?.();
      if (underlying?.classList?.contains('modal-mask')) underlying.closeDialog?.();
      await refreshClaudeAuth();
      focusConversationInput();
    } else {
      setClaudeLoginUi(false, claudeLoginResultText(result));
      await refreshClaudeAuth();
    }
  }

  async function openClaudeLoginPanel() {
    if (claudeLoginPromise) { toast(() => tr('正在等待授权完成…')); return; }
    const status = h('p', { class: 'hint', role: 'status', text: () => tr('正在启动官方授权…') });
    const close = openModal(() => tr('登录 Claude'), h('div', null,
      h('p', { text: () => tr('会打开独立的 Google Chrome 授权窗口，请在那里用你的 Claude 账号完成授权。') }),
      status,
      h('div', { class: 'row-ctrl', style: { marginTop: '14px' } },
        h('button', { class: 'btn', text: () => tr('取消登录'), onclick: () => { window.api.claudeLoginCancel(); } })
      )
    ), { width: 480, onClose: () => { if (claudeLoginPromise) window.api.claudeLoginCancel(); } });
    const result = await performClaudeLogin();
    close();
    toast(() => tr(claudeLoginResultText(result)));
    await refreshClaudeAuth();
    focusConversationInput();
  }

  let claudeLoginTestPending = false;
  let claudeLoginTestMessage = '';

  function showClaudeLoginTestState(pending, message) {
    claudeLoginTestPending = pending;
    claudeLoginTestMessage = message;
    document.querySelectorAll('[data-claude-login-test]').forEach(button => { button.disabled = pending; });
    document.querySelectorAll('[data-claude-login-test-status]').forEach(node => {
      bindUI(node, 'textContent', () => tr(claudeLoginTestMessage));
    });
  }

  async function runClaudeLoginTest(event) {
    if (!state.info?.loginWindowFixture || claudeLoginTestPending) return;
    const originDialog = event?.currentTarget?.closest('.modal-mask');
    showClaudeLoginTestState(true, '请在测试窗口完成模拟登录。');
    let result;
    try {
      result = await window.api.setupLogin('claude-test');
    } catch {
      // A closed IPC connection and a rejected test both leave account state unchanged.
    }
    const messages = { complete: '模拟登录测试通过。Claude 账号登录状态未更改。', cancelled: '已取消登录测试。' };
    const message = !result?.error && Object.hasOwn(messages, result?.status) && messages[result.status];
    const notice = message || '登录测试未完成，请重试。';
    showClaudeLoginTestState(false, notice);
    if (originDialog?.isConnected && originDialog === $('#modal-root').lastElementChild) {
      originDialog.closeDialog();
      toast(() => tr(notice));
    }
  }

  function claudeLoginTestButton() {
    return state.info?.loginWindowFixture ? h('button', {
      class: 'chip-btn', type: 'button', 'data-claude-login-test': '1', disabled: claudeLoginTestPending,
      text: () => tr('登录 Claude（测试）'), onclick: runClaudeLoginTest,
    }) : null;
  }

  function claudeLoginTestStatus() {
    return state.info?.gptWorkbench ? h('span', {
      role: 'status', 'data-claude-login-test-status': '1', text: () => tr(claudeLoginTestMessage),
    }) : null;
  }

  function renderCliUpdateCard(target, setup = target?.setup) {
    const node=target||h('div',{'data-cli-updates':'1'}),s=state.cliUpdates||{},phase=s.phase||'idle';
    const phases={downloading:'下载中…',verifying:'自检中…',get waiting(){return tr('自检通过，等待 ')+(s.waiting||0)+tr(' 个对话空闲后切换');},switching:'正在切换…',get idle(){return s.previous?tr('已切换到 ')+s.current:s.current||setup?.status.installed||state.info?.version?tr('已就绪'):tr('未安装，请在环境与登录中安装。');},failed:'更新未完成'};
    const reasons={CLI_SELF_CHECK_FAILED:'新版自检没有通过，继续使用原版。',CLI_SIGNATURE_INVALID:'发布者签名验证失败，已拒绝该文件。',CLI_CHECKSUM_MISMATCH:'下载文件校验失败，请重试。',CLI_VERSION_EXISTS:'这个版本文件已存在，未覆盖。',CLI_SWITCH_FAILED:'版本切换未完成，继续使用原版。'};
    Object.assign(reasons,{
      CLI_NO_PREVIOUS:'没有可退回的已安装版本，请继续使用当前版本。',
      CLI_NATIVE_FILE_MISSING:'目标版本文件已不在了，请重新检查更新。',
      CLI_UPDATE_BUSY:'正在更新或等待对话结束，请稍后再试。',
      CLI_NO_NEW_VERSION:'当前没有需要切换的新版，请先检查更新。',
      CLI_DOWNLOAD_FAILED:'下载未完成，原版仍可使用，请检查网络后重试。',
      CLI_MANIFEST_UNAVAILABLE:'暂时拿不到官方版本清单，请稍后重试。',
      CLI_MANIFEST_INVALID:'官方版本清单格式不符合要求，已停止更新。',
      CLI_PLATFORM_UNSUPPORTED:'当前系统暂不支持自动更新，请使用原版。',
      CLI_INITIALIZE_TIMEOUT:'新版启动后没有回应。',
      CLI_HISTORY_NOT_RESTORED:'新版没有恢复样例历史。',
      CLI_PERMISSION_CONTRACT_FAILED:'新版未通过拒绝权限检查。',
      CLI_VERSION_MISMATCH:'新版版本号与目标不一致。',
    });
    const busy=['downloading','verifying','waiting','switching'].includes(phase);
    const action=async kind=>{try{state.cliUpdates=await window.api.cliUpdates(kind);updateCliInfoUi();}catch(error){const code=String(error?.message||'').match(/CLI_[A-Z0-9_]+/)?.[0];toast(()=>(tr(reasons[code])||tr("CLI 更新操作未完成，请检查后重试")));}};
    node.setup=setup;
    const label=h('div',{class:setup?'ext-body':'lbl'},h('b',null,()=>('Claude CLI '+(s.current||setup?.status.version||state.info?.version||tr("未检测到"))),setup?h('span',{class:'tag ok',text:()=>tr('已安装')}):null,setup?.loginTag),setup?h('span',{text:()=>tr(setup.status.desc)}):null,setup?.status.notice?h('span',{role:'status',text:()=>tr(setup.status.notice)}):null,setup?h('span',{role:'status',class:'hint hidden','data-claude-login-status':'1'}):null,h('span',{text:()=>(tr(phases[phase])||tr("已就绪"))}),s.available?h('span',{text:()=>(tr("● 有新版 ")+s.latest),style:{color:'var(--danger,#c44)'}}):null,phase==='failed'?h('span',{text:()=>(tr(reasons[s.error])||tr("下载或自检未完成，原版仍可使用。"))}):null,s.failures?.length?h('span',{text:()=>(tr("未通过：")+s.failures.join('、'))}):null,s.previous&&!s.launcherSupportsPin?h('span',{class:'hint',text:()=>(tr("终端里的 claude 仍会用最新版，需要先更新启动器"))}):null);
    const controls=h('div',{class:'row-ctrl'},h('button',{class:'chip-btn',text:()=>(tr("检查更新")),disabled:busy,onclick:()=>action('check')}),s.available?h('button',{class:'chip-btn',text:()=>(phase==='failed'?tr("重试"):s.latestInstalled?tr("切回 ")+s.latest:tr("更新")),disabled:busy,onclick:()=>action('update')}):null,s.previous?h('button',{class:'chip-btn',text:()=>(tr("退回上一版")),disabled:busy,onclick:()=>action('rollback')}):null,h('button',{class:'chip-btn',text:()=>(tr("更新说明")),onclick:()=>window.api.open('https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md')}),setup?h('button',{class:'chip-btn hidden','data-claude-login-cancel':'1',text:()=>(tr("取消登录")),onclick:()=>{window.api.claudeLoginCancel();}}):null,setup?.loginButton);
    if (state.info?.gptWorkbench) {
      label.append(claudeLoginTestStatus());
      controls.append(claudeLoginTestButton());
    }
    node.replaceChildren(...(setup?[h('span',{class:'ext-icon',html:I.sparkle}),label,controls]:[h('div',{class:'set-row'},label,controls)]));
    return node;
  }
  function updateCliInfoUi() {
    renderFoot();
    document.querySelectorAll('[data-cli-updates]').forEach(node=>renderCliUpdateCard(node));
    document.querySelectorAll('[data-cli-about]').forEach(node=>{bindUI(node,"textContent",()=>('Claude Code '+(state.info?.version||tr("未检测到"))+' · '+shortPath(state.info?.claudePath||'')));});
  }

  // ================= 订阅额度卡片 =================
  function fmtReset(sec) {
    const ms = sec * 1000 - Date.now();
    if (ms <= 0) return tr('已重置');
    const min = Math.round(ms / 60000);
    if (min < 60) return min + tr(' 分钟后重置');
    if (min < 24 * 60) return Math.floor(min / 60) + tr(' 小时 ') + (min % 60) + tr(' 分后重置');
    const d = new Date(sec * 1000);
    return tr('{day} {time} 重置',{day:d.toLocaleDateString(document.documentElement.lang,{weekday:'short'}),time:String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')});
  }
  function fmtAgo(ts) {
    const min = Math.floor((Date.now() - ts) / 60000);
    if (min < 1) return tr('刚刚更新');
    if (min < 60) return min + tr(' 分钟前更新');
    if (min < 24 * 60) return Math.floor(min / 60) + tr(' 小时前更新');
    return Math.floor(min / 1440) + tr(' 天前更新');
  }
  const REGION_LABELS = { cn: '国内', intl: '国际', global: '全球' };
  const PLAN_LABELS = { subscription: '订阅套餐', payg: '按量付费' };
  const providerForModel = (model) => /^ext:([^/]+)\//.exec(String(model || ''))?.[1] || null;
  const currentModelRef = () => typeof activeConv()?.modelRef === 'string' ? activeConv().modelRef : cfg()?.model || '';
  const currentProviderId = () => providerForModel(currentModelRef());
  const officialUrl = (value) => {
    try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password ? u.href : null; }
    catch { return null; }
  };
  const quotaNumber = (value) => Number.isFinite(value) ? new Intl.NumberFormat(document.documentElement.lang, { maximumFractionDigits: 8 }).format(value) : '';
  async function refreshProviderQuota(force = false, readLatest = false) {
    const id = currentProviderId();
    if (!id) { renderUsage(); return; }
    let entry = state.providerQuotas.get(id);
    if (entry?.pending) { renderUsage(); return entry.pending; }
    if (!force && !readLatest && entry && Date.now() - entry.attemptAt < 60000) { renderUsage(); return entry.result; }
    entry = { result: null, pending: null, attemptAt: Date.now() };
    state.providerQuotas.set(id, entry);
    const query = async () => {
      try {
        const result = await window.api.getProviderQuota(id,force);
        if (!result || result.providerId !== id) throw new Error('额度查询返回了不匹配的服务商');
        entry.result = result;
      } catch (error) {
        entry.result = { providerId: id, kind: 'unsupported', error: error?.message || tr('额度查询失败，请稍后重试'), updatedAt: Date.now() };
      } finally {
        entry.pending = null;
        if (state.providerQuotas.get(id) === entry && currentProviderId() === id) renderUsage();
      }
      return entry.result;
    };
    entry.pending = query();
    renderUsage();
    return entry.pending;
  }
  function renderProviderQuota(card, id) {
    const provider = (state.helpers?.providers || []).find((p) => p.id === id);
    const entry = state.providerQuotas.get(id), result = entry?.result;
    const isGPT = id === 'chatgpt-plan';
    card.append(h('div', { class: 'usage-head' }, icon('gauge'), h('b', { text: ()=>result?.title ? messageUI(result.title) : isGPT ? tr('ChatGPT 套餐额度') : [result?.providerName||provider?.name||id,tr(REGION_LABELS[result?.region||provider?.region])].filter(Boolean).join(' · ') })));
    if (!result || entry.pending) card.append(h('div', { class: 'usage-empty', role: 'status', text: ()=>(tr("正在查询额度…")) }));
    else if (result.error) card.append(h('div', { class: 'usage-warn', role: 'status', text: ()=>(messageUI(result.error)) }));
    else if (result.kind === 'window') {
      let count = 0;
      for (const window of Array.isArray(result.windows) ? result.windows : []) {
        if (!Number.isFinite(window.usedPct)) continue;
        count++;
        const pct = Math.min(100, Math.max(0, window.usedPct));
        const remaining = ()=>isGPT ? tr('剩余 {0}%',{0:quotaNumber(100-pct)}) : '';
        const reset = Number.isFinite(window.resetsAt) && window.resetsAt > 0 ? fmtReset(window.resetsAt) : '';
        card.append(h('div', { class: 'quota-window', title: ()=>(reset) },
          h('div', { class: 'usage-row' + (pct >= 80 ? ' high' : '') }, h('span', { class: 'usage-lbl', text: ()=>tr(window.label) }),
            h('div', { class: 'usage-bar', role: 'progressbar', 'aria-label': ()=>(tr(window.label) + tr("已使用")), 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct }, h('i', { style: { width: pct + '%' } })),
            h('b', { class: 'usage-pct', text: ()=>((isGPT?quotaNumber(pct):Math.round(pct)) + '%') })), (isGPT || reset) ? h('div', { class: 'quota-reset', text: ()=>[remaining(),reset].filter(Boolean).join(' · ') }) : null));
      }
      if (!count) card.append(h('div', { class: 'usage-empty', text: ()=>(tr("暂未返回可显示的额度")) }));
    } else if (result.kind === 'balance') {
      const balances = result.balances?.length ? result.balances : result.balance ? [result.balance] : [];
      let count = 0;
      for (const balance of balances) {
        if (!Number.isFinite(balance.amount)) continue;
        count++;
        card.append(h('div', { class: 'quota-balance' }, h('span', { text: ()=>(tr(balance.label) || tr("账户余额")) }), h('b', { text: ()=>(quotaNumber(balance.amount) + (balance.currency ? ' ' + balance.currency : '')) }),
          !balance.currency ? h('span', { class: 'quota-reset', text: ()=>(tr("单位以控制台为准")) }) : null));
      }
      if (!count) card.append(h('div', { class: 'usage-empty', text: ()=>(tr("暂未返回可显示的余额")) }));
    } else if (!result.notice) card.append(h('div', { class: 'usage-empty', text: ()=>(tr("这家暂不支持查询")) }));
    if (result?.notice) card.append(h('div', { class: 'quota-notice', text: ()=>(messageUI(result.notice)) }));
    const url = officialUrl(result?.consoleUrl || provider?.consoleUrl);
    const footer = h('div', { class: 'quota-footer' });
    if (result?.updatedAt && !result.error) footer.append(h('span', { text: ()=>(fmtAgo(result.updatedAt)) }));
    if (result?.error) footer.append(h('span', { text: ()=>(tr("稍后自动重试")) }));
    if (isGPT) footer.append(h('button',{class:'chip-btn',disabled:!!entry?.pending,text:()=>tr('刷新'),onclick:()=>refreshProviderQuota(true)}));
    if (url) footer.append(h('button', { class: 'quota-console', text: ()=>(tr("去控制台查看")), onclick: () => id==='chatgpt-plan' ? window.api.chatgptAccount('usage') : window.api.openProviderLink(url) }));
    if (footer.childNodes.length) card.append(footer);
  }
  function renderNetguard(snap = state.netguard) {
    const el = $('#netguard-badge');
    if (!el) return;
    if (!snap) {
      el.className = 'netguard-badge hidden';
      el.textContent = '';
      el.title = '';
      return;
    }
    const onOfficial = !currentProviderId();
    const safeTag = onOfficial && cfg()?.officialSafeMode ? ' · 安全' : '';
    if (snap.status === 'OPEN') {
      el.className = 'netguard-badge ok';
      el.textContent = (snap.exitIp || 'OPEN') + (snap.colo ? ' · ' + snap.colo : '') + safeTag;
      const lat = snap.latencyMs != null ? ` · 延迟 ${snap.latencyMs}ms` : '';
      const safeDesc = cfg()?.officialSafeMode ? ' · 任务分配偏好已开' : '';
      el.title = `护栏 OPEN · 出口 ${snap.exitIp} (${snap.loc}/${snap.colo})${lat}${safeDesc}`;
    } else {
      el.className = 'netguard-badge closed';
      el.textContent = snap.status === 'STALE' ? '护栏超时' : '护栏已熔断';
      el.title = `护栏 ${snap.status}${snap.reason ? ' · ' + snap.reason : ''}${snap.ts ? ' · ' + snap.ts : ''}`;
    }
  }
  function renderUsage() {
    const card = $('#usage-card');
    card.innerHTML = '';
    const providerId = currentProviderId();
    if (providerId) return renderProviderQuota(card, providerId);
    const r = state.rate;
    const w = r && r.unifiedWindows;
    const five = w && w.five_hour;
    const fiveLive = five && five.resetsAt && five.resetsAt * 1000 > Date.now();
    const resetTxt = fiveLive ? fmtReset(five.resetsAt) : r && r.at ? fmtAgo(r.at) : '';
    card.append(h('div', { class: 'usage-head' }, h('span', { html: I.gauge }), h('b', { text: ()=>(tr("订阅额度")) }), h('span', { class: 'usage-ago', text: ()=>(resetTxt) })));
    if (!w) {
      card.append(h('div', { class: 'usage-empty', text: ()=>(tr("发送一条消息后显示")) }));
      return;
    }
    const rows = [['5 小时', w.five_hour], ['7 天', w.seven_day]];
    let maxPct = 0;
    for (const [label, win] of rows) {
      if (!win) continue;
      const expired = win.resetsAt && win.resetsAt * 1000 < Date.now();
      const pct = expired ? 0 : Math.round((win.utilization || 0) * 100);
      if (pct > maxPct) maxPct = pct;
      card.append(
        h('div', { class: 'usage-row' + (pct >= 80 ? ' high' : ''), title: ()=>(win.resetsAt ? fmtReset(win.resetsAt) : '') },
          h('span', { class: 'usage-lbl', text: ()=>tr(label) }),
          h('div', { class: 'usage-bar' }, h('i', { style: { width: Math.max(pct, 1.5) + '%' } })),
          h('b', { class: 'usage-pct', text: ()=>(pct + '%') })
        )
      );
    }
    if (r.status && r.status !== 'allowed' && fiveLive) card.append(h('div', { class: 'usage-warn', text: ()=>(tr("额度已用尽，请等待重置")) }));
    else if (maxPct >= 80) card.append(h('div', { class: 'usage-tip' }, `额度已达 ${maxPct}%，请检查剩余额度与计费设置。`));
  }

  // ================= 输入框 =================
  const input = $('#input');
  function autosize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 280) + 'px';
  }

  function renderComposer() {
    const c = activeConv();
    // 运行中：输入框有内容时按钮是「发送」（插进当前任务），空的时候是「停止」
    $('#btn-mic').classList.toggle('rec',!!c?.recording);
    const running = c && c.running && !input.value.trim() && !state.attachments.length;
    const send = $('#btn-send');
    const historyBlocked = c && (c.historyLoad || c.historyError);
    send.classList.toggle('stop', !!running);
    send.innerHTML = running ? I.stop : I.send;
    bindUI(send,"title",()=>(running ? tr("停止 (Esc)") : c && c.historyLoad ? tr("正在加载对话记录，请稍候") : c && c.historyError ? tr("请先重试加载对话记录") : c && c.running ? tr("发送，插入当前任务 (Enter)") : tr("发送 (Enter)")));
    send.disabled = !running && (!!historyBlocked || (!input.value.trim() && !state.attachments.length));

    const m = cfg().model;
    $('#pill-model').replaceChildren(icon('cpu'),h('span',{text:()=>m?prettyModel(m):tr('默认模型')}),h('span',{class:'chev',html:I.chevronDown}));
    const ef = selectedEffort();
    $('#pill-effort').replaceChildren(icon('brain'),h('span',{text:()=>tr('思考')+' · '+tr(ef.name)}),h('span',{class:'chev',html:I.chevronDown}));
    const pm = PERMS.find((p) => p.id === cfg().permissionMode) || PERMS[0];
    const pp = $('#pill-perm');
    pp.replaceChildren(icon(pm.icon),h('span',{text:()=>tr(pm.name)}),h('span',{class:'chev',html:I.chevronDown}));
    pp.classList.toggle('warn', pm.id === 'bypassPermissions');
    bindUI(pp,'title',()=>tr(pm.name));
    bindUI($('#pill-model'),"title",()=>(m ? prettyModel(m) : tr("默认模型")));
    bindUI($('#pill-effort'),"title",()=>(tr("思考强度：") + tr(ef.name)));

    const meter = $('#ctx-meter');
    if (c && c.context) {
      const pct = Math.min(100, (c.context / c.contextWindow) * 100);
      const ctxWarn = c.context >= 200000 || pct >= 50;
      meter.classList.remove('hidden');
      meter.classList.toggle('warn', ctxWarn);
      bindUI(meter,"title",()=>(tr("上下文：{0} / {1} tokens",{0:(c.context.toLocaleString()),1:(c.contextWindow.toLocaleString())}) + (ctxWarn ? tr("（上下文偏高，点击右侧「压缩」可省额度）") : '')));
      meter.innerHTML = `<span>${fmtTokens(c.context)}</span><span class="bar"><i style="width:${pct.toFixed(1)}%"></i></span>`;
    } else {
      meter.classList.remove('warn');
      meter.classList.add('hidden');
    }
    const compactBtn = $('#btn-compact');
    if (compactBtn) {
      const showCompact = !!(c && (c.started || c.sessionId || c.context > 0));
      const compacting = !!(c && c.running && c.phase === tr('压缩上下文中'));
      compactBtn.classList.toggle('hidden', !showCompact);
      compactBtn.classList.toggle('warn', !!(c && c.context && (c.context >= 200000 || (c.context / c.contextWindow) >= 0.5)));
      compactBtn.classList.toggle('busy', !!(c && c.running));
      compactBtn.disabled = !!historyBlocked || compacting;
      compactBtn.replaceChildren(icon('zap'), h('span', { text: () => (compacting ? tr('压缩上下文中') : tr('压缩')) }));
      bindUI(compactBtn, 'title', () => (c && c.running ? tr('任务进行中，等这一轮完成后再压缩') : tr('压缩上下文（/compact），保留主任务与关键信息')));
    }
    const loginPill = $('#pill-login');
    if (loginPill) {
      const auth = state.claudeAuth;
      const show = !!(auth && auth.installed && auth.loggedIn === false && !String(m || '').startsWith('ext:'));
      loginPill.classList.toggle('hidden', !show);
      loginPill.classList.toggle('warn', show);
      loginPill.disabled = !!claudeLoginPromise;
      if (show) loginPill.replaceChildren(icon('sparkle'), h('span', { text: () => tr(claudeLoginPromise ? '等待授权…' : '登录 Claude') }));
      bindUI(loginPill, 'title', () => tr(show ? '由官方 CLI 发起授权，登录后回到当前对话' : '登录 Claude'));
    }
    renderNetguard();
    renderFoot();
  }

  async function modelMenu(anchor) {
    const owner=activeConv();
    const items = [{ title: ()=>tr("Claude（订阅额度）") }];
    for (const m of MODELS) items.push({ label: ()=>tr(m.name), desc: ()=>tr(m.desc), checked: cfg().model === m.id, onClick: () => runAppAction('model.set',{model:m.id},()=>setConfig({model:m.id}).then(renderComposer)) });
    const known = MODELS.some((m) => m.id === cfg().model) || cfg().model.startsWith('ext:');
    if (!known && cfg().model) items.push({ label: cfg().model, desc: ()=>tr("自定义模型"), checked: true, mono: true });
    // 协作中心里添加的对话模型，可以直接单独使用（同样能读写文件、运行命令）
    const hs = await window.api.getHelpers();
    if (activeConv()!==owner) return;
    const ext = availableModels(hs).filter(m=>m.p);
    if (ext.length) {
      items.push('sep', { title: ()=>tr("其他模型（单独使用）") });
      for (const { p, m } of ext) {
        const id = `ext:${p.id}/${m.id}`;
        const isLocal = p.id!=='chatgpt-plan' && !p.apiKey; // 20.3：无密钥 = 本机/局域网本地模型
        items.push({ label: m.id, desc: ()=>(`${p.name} · ${tr(window.ProviderUsable.protocolLabel(p.protocol))}${m.note ? ' · ' + m.note : ''}${isLocal ? tr(" · 本地") : ''}`), checked: cfg().model === id, onClick: () => {
          // 20.3：选本地模型给 Claude 对话用时提示一次——上下文和工具调用要求。
          if (isLocal && !state.localModelHintShown) {
            state.localModelHintShown = true;
            toast(()=>(tr("本地模型注意：Claude Code 的系统提示很长，模型上下文至少要 32K，而且要支持工具调用，否则可能答非所问。")));
          }
          return runAppAction('model.set',{model:id},()=>setConfig({model:id}).then(renderComposer));
        } });
      }
    }

    items.push('sep', { label: ()=>tr("添加模型 / 服务…"), desc: ()=>tr("在协作中心添加任意 OpenAI 或 Claude 协议的模型"), icon: 'plus', onClick: openCollab }, { label: ()=>tr("自定义 Claude 模型 ID…"), icon: 'edit', onClick: customModel });
    openMenu(anchor, items, { above: true, width: 280 });
  }
  function customModel() {
    const owner=activeConv();
    const inp = h('input', { class: 'text-input', style: { width: '100%' }, value: cfg().model, placeholder: ()=>(tr("例如 claude-opus-5-5 或 opus[1m]")) });
    const body = h('div', null,
      h('p', { style: { margin: '2px 0 10px', color: 'var(--text-2)' }, text: ()=>(tr("输入 Claude CLI --model 支持的任意模型名或别名：")) }),
      inp,
      h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' } },
        h('button', { class: 'btn', text: ()=>(tr("取消")), onclick: () => close() }),
        h('button', { class: 'btn primary', text: ()=>(tr("使用")), onclick: async () => {
          if(activeConv()!==owner)return toast(()=>tr('对话已切换，请重新选择'));
          await runAppAction('model.set',{model:inp.value.trim()},()=>setConfig({model:inp.value.trim()}));
          renderComposer();
          close();
        } })
      )
    );
    const close = openModal(()=>(tr("自定义模型")), body, { width: 440 });
    setTimeout(() => inp.focus(), 50);
  }
  function effortMenu(anchor) {
    const conversation=activeConv(),model=cfg().model||'';
    const card=window.CrabWorkbench.slider({label:model?prettyModel(model):tr('默认模型'),
      choices:effortOptions(),value:selectedEffort().id,tr,modelMenu:()=>modelMenu($('#pill-model')),
      apply:async level=>{
        if(activeConv()!==conversation||(cfg().model||'')!==model)throw Error(tr('对话已切换，请重新选择'));
        await runAppAction('effort.set',{level},()=>setConfig({effort:level}).then(renderComposer));
        // Keep the slider open for repeated adjustments and keyboard navigation.
      }});
    openMenu(anchor,[],{above:true,width:275,component:card});
  }
  function openWorkbench(group,initial=group?'members':'personal'){
    const owner=activeConv();
    return window.CrabWorkbench.open({group,openModal,choices:EFFORTS,initial,extensions:openExtensions,
      confirmAction:message=>confirmDialog(tr('我的工作台'),message,'确定',true),
      insert:text=>{
        const root=$('#group-chat-view');
        const field=group?root.querySelector('.gc-input-box textarea'):input;
        if(!field||field.readOnly||field.disabled||(group?root.dataset.groupId!==group.id:owner!==activeConv()))throw Error(tr('当前对话已变化，请重新打开'));
        field.value+=(field.value?'\n':'')+text;field.dispatchEvent(new Event('input',{bubbles:true}));field.focus();
      }});
  }
  function permMenu(anchor) {
    const items = [{ title: '权限模式' }];
    for (const p of PERMS) items.push({ label: ()=>tr(p.name), desc: ()=>tr(p.desc), icon: p.icon, checked: cfg().permissionMode === p.id, onClick: () => runAppAction('permission.mode.set',{mode:p.id},()=>setConfig({permissionMode:p.id}).then(renderComposer)) });
    openMenu(anchor, items, { above: true, width: 300 });
  }

  // ---- 附件 ----
  async function addFilesByPaths(paths, owner = activeConv()) {
    if (!paths.length) return;
    if (owner) owner.pendingAttachments=(owner.pendingAttachments||0)+1;
    try { addAttachments(await window.api.describeFiles(paths),owner); }
    finally { if(owner)owner.pendingAttachments--; }
  }
  function addAttachments(items, owner = activeConv()) {
    if (!owner && activeConv()) return;
    const active = owner === activeConv();
    const destination = active ? state.attachments : (owner.draftAttachments ||= []);
    for (const it of items) {
      if (destination.some((a) => a.path && a.path === it.path)) continue;
      destination.push({ ...it, id: uid() });
    }
    renderAttachments();
    renderComposer();
  }
  function renderAttachments() {
    const box = $('#attachments');
    box.innerHTML = '';
    for (const a of state.attachments) {
      const isImg = a.mediaType && a.data;
      box.append(
        h('div', { class: 'att', title: ()=>(a.path || a.name) },
          isImg ? h('img', { src: `data:${a.mediaType};base64,${a.data}`, onclick: () => lightbox(`data:${a.mediaType};base64,${a.data}`) }) : h('span', { class: 'ficon', html: a.isDir ? I.folder : I.file }),
          h('span', { class: 'meta' }, h('b', { text: ()=>(a.name) }), h('span', { text: ()=>(isImg ? tr("图片 · ") + fmtSize(a.size || a.data.length * 0.75) : a.isDir ? tr("文件夹") : fmtSize(a.size)) })),
          h('button', { class: 'rm', html: I.x, onclick: () => {
            state.attachments = state.attachments.filter((x) => x.id !== a.id);
            renderAttachments();
            renderComposer();
          } })
        )
      );
    }
  }

  listen(input, 'paste', async (e) => {
    const owner = activeConv();
    const items = [...(e.clipboardData && e.clipboardData.items || [])];
    const imgs = items.filter((i) => i.kind === 'file');
    if (!imgs.length) return;
    e.preventDefault();
    if (owner) owner.pendingAttachments=(owner.pendingAttachments||0)+1;
    try { for (const it of imgs) {
      const file = it.getAsFile();
      if (!file) continue;
      let p = '';
      try { p = window.api.pathForFile(file); } catch {}
      if (p) {
        await addFilesByPaths([p], owner);
        continue;
      }
      if (!file.type.startsWith('image/')) continue;
      const data = await new Promise((res, reject) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(',')[1]);
        r.onerror = r.onabort = () => reject(new Error('图片读取失败，请重新粘贴'));
        r.readAsDataURL(file);
      });
      const mediaType = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type) ? file.type : 'image/png';
      const saved = await window.api.saveTempImage({ data, mediaType });
      addAttachments([{ name: '粘贴的图片', mediaType, data, size: file.size, path: saved, pasted: true }], owner);
    } } finally { if(owner)owner.pendingAttachments--; }
  });

  // 拖放
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
    dragDepth++;
    $('#drop-overlay').classList.remove('hidden');
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $('#drop-overlay').classList.add('hidden');
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  listen(window, 'drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('#drop-overlay').classList.add('hidden');
    const paths = [...e.dataTransfer.files].map((f) => {
      try { return window.api.pathForFile(f); } catch { return ''; }
    }).filter(Boolean);
    input.focus();
    return addFilesByPaths(paths);
  });

  // ---- / 命令 与 @ 文件 ----
  function popupContext() {
    const v = input.value;
    const pos = input.selectionStart;
    const before = v.slice(0, pos);
    let m = before.match(/^\/([\w:.-]*)$/);
    if (m) return { kind: 'slash', query: m[1], start: 0, end: pos };
    m = before.match(/(^|\s)@([^\s@]*)$/);
    if (m) return { kind: 'at', query: m[2], start: pos - m[2].length - 1, end: pos };
    return null;
  }

  let popupRequest = 0;
  async function updatePopup() {
    const request = ++popupRequest;
    const ctx = popupContext();
    if (!ctx) return hidePopup();
    let items = [];
    if (ctx.kind === 'slash') {
      const q = ctx.query.toLowerCase();
      const app = APP_COMMANDS.map((c) => ({ label: '/' + c.name, desc: ()=>tr(c.desc), app: c }));
      const cli = state.slashCommands
        .filter((n) => !APP_COMMANDS.some((a) => a.name === n))
        .map((n) => ({ label: '/' + n, desc: ()=>tr(SLASH_DESC[n] || 'Claude CLI 命令'), value: '/' + n + ' ' }));
      items = [...app, ...cli].filter((it) => it.label.slice(1).toLowerCase().includes(q));
      items.sort((a, b) => a.label.slice(1).toLowerCase().startsWith(q) === b.label.slice(1).toLowerCase().startsWith(q) ? 0 : a.label.slice(1).toLowerCase().startsWith(q) ? -1 : 1);
      items = items.slice(0, 40);
    } else {
      const q = ctx.query.toLowerCase();
      const mentions = mentionRegistry()
        .filter((m) => !q || m.token.toLowerCase().includes(q) || m.desc.toLowerCase().includes(q))
        .slice(0, 30)
        .map((m) => ({ label: '@' + m.token, desc: ()=>tr(m.cat)+' · '+messageUI(m.desc), value: '@' + m.token + ' ', mention: m }));
      let files;
      try { files = await getFiles(); }
      catch (error) { if (request === popupRequest) hidePopup(); throw error; }
      if (request !== popupRequest || JSON.stringify(popupContext()) !== JSON.stringify(ctx)) return;
      const scored = [];
      for (const f of files) {
        const lf = f.toLowerCase();
        if (q && !lf.includes(q)) continue;
        const base = basename(lf);
        const score = !q ? f.split('/').length : base.startsWith(q) ? 0 : base.includes(q) ? 1 : 2 + lf.length / 1000;
        scored.push([score, f]);
      }
      scored.sort((a, b) => a[0] - b[0]);
      items = [...mentions, ...scored.slice(0, 40).map(([, f]) => ({ label: f, file: true, value: '@' + f + ' ' }))];
    }
    if (!items.length) return hidePopup();
    const prev = state.popup;
    state.popup = { ctx, items, index: prev && prev.ctx.kind === ctx.kind ? Math.min(prev.index, items.length - 1) : 0 };
    drawPopup();
  }

  function drawPopup() {
    const p = state.popup;
    const box = $('#popup');
    box.innerHTML = '';
    box.append(h('div', { class: 'menu-title', text: ()=>(p.ctx.kind === 'slash' ? tr("命令") : tr("@ 扩展 · 助手 · 技能 · 文件")) }));
    p.items.forEach((it, i) => {
      const el = h('button', { class: 'menu-item' + (i === p.index ? ' hl' : ''), onmousedown: (e) => {
        e.preventDefault();
        return pickPopup(i);
      } },
        icon(it.mention ? it.mention.icon : it.file ? (it.label.endsWith('/') ? 'folder' : 'file') : it.app ? 'sparkle' : 'slash'),
        h('span', { class: 'mi-text' }, h('b', { class: 'mono', style: { fontWeight: 500 }, text: ()=>(it.label) }), it.desc ? h('span', { text: ()=>(it.desc) }) : null)
      );
      box.append(el);
    });
    box.classList.remove('hidden');
    const hl = box.querySelector('.hl');
    if (hl) hl.scrollIntoView({ block: 'nearest' });
  }
  function hidePopup() {
    popupRequest++;
    state.popup = null;
    $('#popup').classList.add('hidden');
  }
  function pickPopup(i) {
    const p = state.popup;
    if (!p) return;
    const it = p.items[i];
    hidePopup();
    if (it.app) {
      input.value = '';
      autosize();
      renderComposer();
      return it.app.run();
    }
    const v = input.value;
    input.value = v.slice(0, p.ctx.start) + it.value + v.slice(p.ctx.end);
    const pos = p.ctx.start + it.value.length;
    input.setSelectionRange(pos, pos);
    autosize();
    renderComposer();
    input.focus();
    if (it.file && it.label.endsWith('/')) {
      // 继续深入目录
      input.value = input.value.slice(0, pos - 1) + input.value.slice(pos);
      input.setSelectionRange(pos - 1, pos - 1);
      return updatePopup();
    }
  }
  async function getFiles() {
    const cwd = workspace();
    if (state.files.cwd === cwd && Date.now() - state.files.at < 30000) return state.files.list;
    const list = await window.api.listFiles(cwd);
    if (cwd === workspace()) state.files = { cwd, list, at: Date.now() };
    return list;
  }

  listen(input, 'input', () => {
    autosize();
    renderComposer();
    return updatePopup();
  });
  function addQuote(text) {
    const start = input.selectionStart, end = input.selectionEnd;
    const before = start && input.value[start - 1] !== '\n' ? '\n' : '';
    input.setRangeText(before + text + (input.value.slice(end) && input.value[end] !== '\n' ? '\n' : ''), start, end, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  }
  input.addEventListener('focus', () => $('#composer').classList.add('focus'));
  listen(input, 'blur', () => {
    $('#composer').classList.remove('focus');
    setTimeout(hidePopup, 120);
  });
  listen(input, 'keydown', (e) => {
    const p = state.popup;
    if (p) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        p.index = (p.index + (e.key === 'ArrowDown' ? 1 : -1) + p.items.length) % p.items.length;
        drawPopup();
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (!e.isComposing) {
          e.preventDefault();
          return pickPopup(p.index);
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        hidePopup();
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      return runAppAction('conversation.send',{text:input.value.trim()},()=>sendMessage());
    }
    if (e.key === 'Escape') {
      const c = activeConv();
      if (c && c.running) {
        e.preventDefault();
        return stopConv(c);
      }
      return;
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && state.history.length) {
      const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
      const empty = !input.value || state.historyIdx >= 0;
      if (e.key === 'ArrowUp' && (empty || atStart) && !input.value.includes('\n')) {
        e.preventDefault();
        state.historyIdx = Math.min(state.history.length - 1, state.historyIdx + 1);
        input.value = state.history[state.history.length - 1 - state.historyIdx];
        autosize();
        renderComposer();
      } else if (e.key === 'ArrowDown' && state.historyIdx >= 0) {
        e.preventDefault();
        state.historyIdx--;
        input.value = state.historyIdx >= 0 ? state.history[state.history.length - 1 - state.historyIdx] : '';
        autosize();
        renderComposer();
      }
    }
  });

  // ================= @ 提及：扩展 / 助手 / 技能 / 子代理 =================
  function mentionRegistry() {
    const items = [];
    const seen = new Set();
    const add = (it) => {
      if (seen.has(it.token)) return;
      seen.add(it.token);
      items.push(it);
    };
    const hs = state.helpers || {};
    const builtin = { window: '后台窗口控制', computer: '电脑控制', mac: 'Mac自动化', browser: '浏览器控制', glm: '智谱联网' };
    const bdesc = { window: '在指定窗口读取控件、点击、填写和截图', computer: '优先用应用命令或窗口控件，也可操作鼠标键盘', mac: '用 AppleScript 控制备忘录、日历、Finder 等 App', browser: '打开 Chrome 浏览网页、点击、填表', glm: '用 GLM 套餐联网搜索、读网页、读 GitHub 仓库' };
    const btools = { glm: 'mcp__glm-search__*、mcp__glm-reader__*、mcp__glm-zread__*' };
    for (const [id, label] of Object.entries(builtin)) {
      const enabled = id === 'glm' && Array.isArray(hs.officialMcp)
        ? hs.officialMcp.some(b => b.enabled && ['glm-search','glm-reader','glm-zread'].includes(b.serviceId) && (hs.providers || []).some(p => p.id === b.providerId && p.enabled !== false))
        : id === 'window' ? (hs.extensions?.window ?? hs.extensions?.computer) : (hs.extensions || {})[id];
      const directive = id === 'computer'
        ? '按任务选择已启用的控制方式：播放音乐等优先用 Mac自动化，网页优先用浏览器，已有窗口优先读控件。需要视觉定位时再用 mcp__computer__*；用户明确指定鼠标、截图或特定工具时遵从。'
        : `请使用「${label}」扩展（MCP 工具 ${btools[id] || `mcp__${id}__*`}）来完成这个任务。`;
      if (enabled) add({ token: label, cat: '扩展', desc: bdesc[id], icon: EXT_ICON[id], directive });
    }
    for (const c of hs.customMcp || []) if (c.enabled !== false) add({ token: c.name.replace(/\s+/g, ''), cat: '扩展', desc: '自定义 MCP 服务', icon: 'tool', directive: `请使用 MCP 服务「${c.name}」（mcp__${c.id}__*）的工具来完成。` });
    const cli = cfg().cliInfo || {};
    for (const s of cli.mcp_servers || []) {
      if (['helpers', 'window', 'computer', 'mac', 'browser'].includes(s.name) || (hs.customMcp || []).some((c) => c.id === s.name)) continue;
      add({ token: s.name.replace(/\s+/g, ''), cat: '扩展', desc: 'CLI 已连接的 MCP 服务', icon: 'tool', directive: `请使用 MCP 服务「${s.name}」的工具来完成。` });
    }
    const agentNames = {
      'claude-window': 'Claude窗口',
      zcode: 'ZCode',
      codebuddy: 'CodeBuddy',
      codex: 'Codex',
      cursor: 'Cursor',
      gemini: 'Gemini',
      dsh: 'DeepSeek',
      agy: 'Antigravity',
    };
    if (hs.enabled) {
      for (const [k, a] of Object.entries(hs.agents || {})) {
        if (!a.enabled) continue;
        add({ token: agentNames[k] || k, cat: '助手', desc: `把活交给 ${agentNames[k] || k}${a.model ? '（' + a.model + '）' : ''}，Claude 审核`, icon: 'users', directive: `请把这个任务（或其中合适的部分）用协作中心的 run_agent 交给 ${k} 完成，然后审核结果。` });
      }
      for (const c of hs.customAgents || []) {
        if (!c || c.enabled === false || !c.id || !c.name) continue;
        const token = String(c.name).replace(/\s+/g, '');
        if (!token) continue;
        add({
          token,
          cat: '助手',
          desc: `把活交给自定义助手 ${c.name}，Claude 审核`,
          icon: 'users',
          directive: `请把这个任务（或其中合适的部分）用协作中心的 run_agent（agent="${c.id}"）交给 ${c.name} 完成，然后审核结果。`,
        });
      }
      for (const p of hs.providers || []) {
        if (!window.ProviderUsable.providerUsable(p)) continue;
        for (const m of p.models || []) {
          if (m.enabled === false) continue;
          const tool = m.kind === 'image' ? 'generate_image' : m.kind === 'video' ? 'generate_video' : 'ask_model';
          add({ token: m.id, cat: '助手', desc: `${p.name} 的${{ chat: '对话', image: '图片', video: '视频' }[m.kind]}模型`, icon: m.kind === 'image' ? 'image' : m.kind === 'video' ? 'film' : 'bot', directive: `请用协作中心的 ${tool}（model=${m.id}）来完成相应部分。` });
        }
      }
    }
    const library = state.expertLibrary || [];
    for (const item of library) if (item.status === 'enabled') add({
      token: tr(item.title), cat: item.kind === 'expert' ? '专家' : '技能', desc: tr(item.description), icon: item.kind === 'expert' ? 'bot' : 'sparkle',
      directive: item.kind === 'expert' ? tr('请使用可用的 Agent 或 Task 工具调用子代理「{0}」完成任务；若当前会话尚未加载，请提示新建对话，不要声称已调用。', { 0: item.id }) : tr('请先用 Skill 工具加载技能「{0}」，按其说明完成；若当前会话尚未加载，请提示新建对话。', { 0: item.id }),
    });
    for (const sk of cli.skills || []) {
      if (library.some(item => item.id === sk && item.status === 'enabled')) continue;
      const [cn, d] = SKILL_CN[sk] || [sk.replace(/^anthropic-skills:/, ''), '技能'];
      add({ token: cn, cat: '技能', desc: d, icon: 'sparkle', directive: `请先用 Skill 工具加载技能「${sk}」，按它的说明完成。` });
    }
    for (const ag of cli.agents || []) {
      if (library.some(item => item.id === ag && item.status === 'enabled')) continue;
      const [cn, d] = AGENT_CN[ag] || [ag, '子代理'];
      add({ token: cn, cat: '子代理', desc: d, icon: 'bot', directive: `请用 Task 工具调用子代理「${ag}」来完成。` });
    }
    return items;
  }

  function findMentions(text) {
    const reg = mentionRegistry().sort((a, b) => b.token.length - a.token.length);
    const found = [];
    for (const it of reg) {
      if (text.includes('@' + it.token) && !found.some((f) => f.token.includes(it.token))) found.push(it);
    }
    return found;
  }

  function highlightMentions(text) {
    let html = esc(text);
    const reg = mentionRegistry().sort((a, b) => b.token.length - a.token.length);
    for (const it of reg) {
      const t = esc('@' + it.token);
      if (html.includes(t)) html = html.split(t).join(`\u0000${it.token}\u0001`);
    }
    return html.replace(/\u0000([^\u0001]*)\u0001/g, (_, t) => `<span class="mention">@${esc(t)}</span>`);
  }

  // ================= 语音输入 =================
  const voice = { on: false, base: '' };
  let groupVoice = null;
  function groupDictate(onText, onError, onEnd) {
    if (voice.on || groupVoice) throw Error(tr('请先结束当前语音输入'));
    const session = {onText,onError,onEnd};
    groupVoice = session;
    Promise.resolve(window.api.voiceStart()).then(result => {
      accepted(result, tr('语音输入未能启动'));
      if (groupVoice === session && session.stopping) return window.api.voiceStop();
    }).catch(error => {
      if (groupVoice !== session) return;
      groupVoice = null;
      if (!session.cancelled) { onError?.(error); onEnd?.(); }
    });
    return cancel => {
      if (session !== groupVoice) return;
      session.stopping = true;
      session.cancelled ||= !!cancel;
      window.api.voiceStop().catch(reportError);
    };
  }
  async function toggleVoice() {
    if (groupVoice) return toast(() => tr('请先结束群聊语音输入'));
    if (voice.on) return voice.owner===activeConv()?window.api.voiceStop():toast(()=>tr('请先结束语音输入'));
    voice.on = true;
    voice.owner = activeConv();
    if (voice.owner) voice.owner.recording=true;
    voice.base = input.value ? input.value.replace(/\s*$/, '') + ' ' : '';
    $('#btn-mic').classList.add('rec');
    bindUI($('#btn-mic'),"title",()=>(tr("点击停止语音输入")));
    try { accepted(await window.api.voiceStart(), tr('语音输入未能启动')); }
    catch (error) {
      if (voice.owner) voice.owner.recording=false;
      voice.on = false; $('#btn-mic').classList.remove('rec'); bindUI($('#btn-mic'),"title",()=>(tr("语音输入")));
      throw error;
    }
  }
  window.api.onVoice((ev) => {
    if (groupVoice) {
      const session = groupVoice;
      if (!session.cancelled && (ev.type === 'partial' || ev.type === 'final')) session.onText?.(ev.text || '');
      if (ev.type === 'end' || ev.type === 'error') {
        groupVoice = null;
        if (!session.cancelled) {
          if (ev.type === 'error') session.onError?.(new Error(ev.message || tr('语音识别未完成')));
          session.onEnd?.();
        }
      }
      return;
    }
    const btn = $('#btn-mic');
    if (ev.type === 'partial' || ev.type === 'final') {
      if (voice.owner && voice.owner !== activeConv()) voice.owner.draftText = voice.base + ev.text;
      else input.value = voice.base + ev.text;
      autosize();
      renderComposer();
    }
    if (ev.type === 'level' && voice.owner===activeConv()) btn.style.setProperty('--lvl', ev.value.toFixed(2));
    if (ev.type === 'ready') toast(()=>(tr("🎙️ 开始说话吧，说完再点一下麦克风")));
    if (ev.type === 'error') {
      // 系统「听写」没开时，macOS 的语音识别不能用：弹窗教怎么开
      if (/Siri and Dictation are disabled|Dictation/i.test(ev.message)) {
        confirmDialog(()=>(tr("需要先打开 Mac 的「听写」")), ()=>(tr("语音输入用的是 Mac 自带的语音识别，需要先在系统里打开「听写」：\n\n1. 系统设置 → 键盘\n2. 找到「听写」，打开开关（语言选 普通话）\n3. 回来再点麦克风就能用了")), ()=>(tr("打开键盘设置"))).then((ok) => ok && window.api.openKeyboardSettings()).catch(reportError);
      } else if (/语音识别权限/.test(ev.message)) {
        confirmDialog(()=>(tr("需要语音识别权限")), ev.message, ()=>(tr("打开隐私设置"))).then((ok) => ok && window.api.openPrivacy('Privacy_SpeechRecognition')).catch(reportError);
      } else if (/麦克风权限/.test(ev.message)) {
        confirmDialog(()=>(tr("需要麦克风权限")), ev.message, ()=>(tr("打开隐私设置"))).then((ok) => ok && window.api.openPrivacy('Privacy_Microphone')).catch(reportError);
      } else toast(ev.message);
      window.api.voiceStop().catch(reportError);
    }
    if (ev.type === 'final' || ev.type === 'end' || ev.type === 'error') {
      if (voice.owner) voice.owner.recording=false;
      voice.on = false;
      btn.classList.remove('rec');
      bindUI(btn,"title",()=>(tr("语音输入")));
      if(!ev.interrupted && voice.owner===activeConv())input.focus();
    }
  });

  // ================= 发送 =================
  async function sendMessage({ permissionMode, remote = false, messageUuid, remoteEpoch, strict = false, textOverride,phoneProof,automated = false, destination, attachmentsOverride } = {}) {
    let c = destination || activeConv();
    const keyboard=attachmentsOverride===undefined;
    while (c?.preferenceUpdate) {
      await c.preferenceUpdate;
      if ((keyboard && c!==activeConv()) || state.convs.get(c.key)!==c) throw Error('当前对话已切换，请重新说一次');
    }
    if(c?.deleting){const error=new Error('这个对话正在删除，请稍后新建对话');if(remote)throw error;return toast(error.message);}
    if (c && (c.historyLoad || c.historyError)) {
      const error = new Error(c.historyLoad ? '正在加载对话记录，请稍后再发送' : '对话记录加载失败，请先重试加载');
      if (remote) throw error;
      return toast(error.message);
    }
    const text = (textOverride ?? input.value).trim();
    const atts = attachmentsOverride ?? state.attachments;
    if (!text && !atts.length) return;
    // 任务进行中也能发：消息直接插进正在跑的任务（Claude 会在下一步看到），和终端里的 Claude Code 一样
    const midRun = !!(c && c.running);
    if (midRun && text.startsWith('/')) throw new Error('任务进行中不能用 / 命令，等它完成或先停止');

    const appCmd = text.match(/^\/(\w+)\s*$/);
    if (appCmd&&!phoneProof) {
      const cmd = APP_COMMANDS.find((a) => a.name === appCmd[1]);
      if (cmd) {
        if (keyboard) { input.value = ''; autosize(); renderComposer(); }
        await cmd.run({remote});
        return;
      }
    }

    if (!c) c = newConversation();
    // Commands, voice and phone sends must never stage through another draft.
    const typedDraft = keyboard ? input.value : '';
    if (keyboard) {
      state.attachments = [];
      renderAttachments();
      input.value = '';
      autosize();
      hidePopup();
      if (text) {
        state.history.push(text);
        if (state.history.length > 100) state.history.shift();
      }
      state.historyIdx = -1;
    }
    const selection=sendPreferences(c,permissionMode);

    const firstMsg = !c.started && !midRun;
    const content = [];
    for (const a of atts) {
      if (a.mediaType && a.data) content.push({ type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.data } });
    }
    let fullText = text;
    const refs = atts.filter((a) => a.path && !(a.mediaType && a.data));
    const imgRefs = atts.filter((a) => a.path && a.mediaType && a.data);
    if (refs.length) fullText += (fullText ? '\n\n' : '') + '附件：\n' + refs.map((a) => `- ${a.path}${a.isDir ? '（文件夹）' : ''}`).join('\n');
    if (imgRefs.length) fullText += (fullText ? '\n\n' : '') + '（以上图片的本地路径：' + imgRefs.map((a) => a.path).join('，') + '）';
    const mentions = phoneProof?[]:findMentions(text);
    if (mentions.length) fullText += '\n\n（指定使用：\n' + mentions.map((m) => `- @${m.token}：${m.directive}`).join('\n') + '）';
    const opening = !phoneProof && firstMsg && !text.startsWith('/') && cfg().openingEnabled && cfg().openingPrompt ? cfg().openingPrompt.trim() : '';
    if (opening && fullText) fullText = opening + '\n\n' + fullText;
    if (fullText) content.push({ type: 'text', text: fullText });

    const recoverSwitchDraft = (err, node) => {
      const match = String(err?.message || err).match(/CRAB_SWITCH_NOT_SENT[:：]?\s*([\s\S]*)/);
      if (!match) return false;
      const reason = match[1].trim() || tr('消息未发送成功');
      const restore = () => {
        if (activeConv() !== c) return;
        input.value = [input.value, typedDraft || text].filter(Boolean).join('\n');
        state.attachments = [...new Set([...state.attachments, ...atts])];
        renderAttachments();
        autosize();
        renderComposer();
        input.focus();
        node.remove();
      };
      // A remote or voice request must never replace the keyboard user's draft.
      if (keyboard && !remote && !phoneProof && !automated) {
        if (activeConv() === c && !input.value && !state.attachments.length) restore();
        else node.replaceChildren(h('div',{class:'err-box'},reason,
          h('button',{class:'btn',text:()=>tr('编辑后重新发送'),onclick:restore})));
      } else node.remove();
      toast(reason);
      return true;
    };

    if (midRun) {
      const uuid = messageUuid || crypto.randomUUID();
      const userNode = userMessage(text, atts, null, false, uuid, c);
      const phoneStatus = phoneProof ? h('div', { class: 'msg-phone-status' }, ()=>(tr("正在确认发送"))) : null;
      if (phoneStatus) userNode.append(phoneStatus);
      c.turn.append(userNode);
      const publishUser = () => remoteOut({ t: 'user', convKey: c.key, text: text || atts.map((a) => '[' + a.name + ']').join(' '), uuid });
      // 之后的回复接在这条消息下面，状态行也跟过去
      c.aiBody = null; c.aiBlocks = null; c.aiEl = null;
      ensureAI(c);
      if (c.status) c.aiBody.append(c.status);
      if (activeConv()===c) { state.stick=true; scrollToBottom(true); }
      try {
        accepted(await window.api.send({ convKey: c.key, content, titleSeed: text || atts.map(a=>a.name).join('、'), opts: { cwd: c.cwd, resumeId: c.sessionId, ...selection, remote, remoteEpoch,localModelSwitch:!remote && !phoneProof && !automated,uploadPaths:atts.filter(a=>a.path).map(a=>a.path),...(phoneProof?{phoneProof}:{}) }, uuid }), tr('消息未发送成功'));
        phoneStatus?.remove();
        publishUser();
      } catch (err) {
        if (recoverSwitchDraft(err,userNode)) {
          if (remote || strict) throw err;
          return;
        }
        if (phoneStatus) bindUI(phoneStatus,"textContent",()=>(tr("发送结果待核对，请查看对话后再试")));
        toast(()=>(tr("发送失败：") + err.message));
        if (remote || strict) throw err;
      }
      return;
    }

    const previousModel = c.modelRef;
    c.permissionMode = selection.permissionMode;
    c.modelRef = selection.model;
    if (activeConv()===c) refreshProviderQuota();
    if (!c.started) {
      c.thread.innerHTML = '';
      c.started = true;
      c.title = (text || atts.map((a) => a.name).join('、')).replace(/\s+/g, ' ').slice(0, 40);
    }
    closeAI(c);
    const pendingTurn = h('div', { class: 'turn' });
    c.turn = pendingTurn;
    c.thread.append(pendingTurn);
    const turnUuid = messageUuid || crypto.randomUUID();
    const userNode = userMessage(text, atts, null, !!opening, turnUuid, c);
    const phoneStatus = phoneProof ? h('div', { class: 'msg-phone-status' }, ()=>(tr("正在确认发送"))) : null;
    if (phoneStatus) userNode.append(phoneStatus);
    c.turn.append(userNode);
    const publishUser = () => remoteOut({ t: 'user', convKey: c.key, text: text || atts.map((a) => '[' + a.name + ']').join(' '), uuid: turnUuid });
    beginRun(c);
    if (activeConv()===c) { state.stick=true; scrollToBottom(true); }
    renderSidebar();
    renderTopbar();
    try {
      accepted(await window.api.send({ convKey: c.key, content, titleSeed: text || atts.map(a=>a.name).join('、'), opts: { cwd: c.cwd, resumeId: c.sessionId, ...selection, remote, remoteEpoch,localModelSwitch:!remote && !phoneProof && !automated,uploadPaths:atts.filter(a=>a.path).map(a=>a.path),...(phoneProof?{phoneProof}:{}) }, uuid: turnUuid }), tr('消息未发送成功'));
      phoneStatus?.remove();
      publishUser();
    } catch (err) {
      if (recoverSwitchDraft(err,userNode)) {
        c.modelRef = previousModel;
        endRun(c);
        if (!userNode.isConnected) pendingTurn.remove();
        refreshProviderQuota();
        if (remote || strict) throw err;
        return;
      }
      if (phoneStatus) bindUI(phoneStatus,"textContent",()=>(tr("发送结果待核对，请查看对话后再试")));
      showError(c, tr('发送失败：') + err.message);
      endRun(c);
      if (remote || strict) throw err;
    }
  }

  async function compactConversation() {
    const c = activeConv();
    if (!c || (!c.started && !c.sessionId && !c.context)) return;
    if (c.deleting) return toast(tr('这个对话正在删除，请稍后新建对话'));
    if (c.historyLoad || c.historyError) return toast(c.historyLoad ? tr('正在加载对话记录，请稍后再发送') : tr('对话记录加载失败，请先重试加载'));
    if (c.running) return toast(tr('任务进行中，等这一轮完成后再压缩'));
    await sendMessage({destination:c,textOverride:COMPACT_COMMAND,attachmentsOverride:[],strict:true});
  }

  function userMessage(text, atts = [], cmd = null, withOpening = false, uuid = null, conv = null) {
    const wrap = h('div', { class: 'msg-user' });
    if(uuid)wrap.dataset.userMessageId=uuid;
    if (atts.length) {
      const row = h('div', { class: 'att-row' });
      for (const a of atts) {
        if (a.mediaType && a.data) {
          const src = `data:${a.mediaType};base64,${a.data}`;
          row.append(enhanceImage(h('img', { src, alt: ()=>(a.name || tr("用户图片")) })));
        } else row.append(h('span', { class: 'file-chip', title: ()=>(a.path) }, h('span', { html: a.isDir ? I.folder : I.file }), a.name));
      }
      wrap.append(row);
    }
    if (cmd) wrap.append(h('div', { class: 'bubble' }, h('span', { class: 'cmd-chip' }, cmd)));
    else if (text) wrap.append(h('div', { class: 'bubble', html: highlightMentions(text) }));
    if (withOpening) wrap.append(h('div', { class: 'opening-tag', title: ()=>(cfg().openingPrompt), text: ()=>(tr("已附加开场提示")) }));
    if (text) {
      wrap.append(
        h('div', { class: 'u-actions' },
          h('button', { class: 'icon-btn', title: ()=>(tr("复制")), html: I.copy, onclick: () => copyText(text) }),
          h('button', { class: 'icon-btn', title: ()=>(tr("编辑后重新发送")), html: I.edit, onclick: () => {
            input.value = text;
            autosize();
            renderComposer();
            input.focus();
          } }),
          uuid && conv ? h('button', { class: 'icon-btn', title: ()=>(tr("回退：把文件恢复到这条消息发送之前")), html: I.undo, onclick: () => runAppAction('conversation.rewind',{messageId:uuid},()=>rewindTo(conv,uuid)) }) : null
        )
      );
    }
    return wrap;
  }

  // ================= 对话回退 =================
  async function rewindTo(c, uuid, {actionConfirmed=false}={}) {
    if (c.running) return toast(()=>(tr("先停止当前任务，再回退")));
    toast(()=>(tr("正在检查可以回退的文件…")));
    const dry = await window.api.rewind({ convKey: c.key, sessionId: c.sessionId, cwd: c.cwd, ...sendPreferences(c), userMessageId: uuid, dryRun: true });
    if (dry.error) return toast(()=>(tr("无法回退：") + dry.error));
    if (dry.canRewind === false) return toast(()=>(tr("无法回退：") + (dry.error || tr("这条消息没有检查点"))));
    const files = dry.filesChanged || [];
    if (!files.length) return toast(()=>(tr("这条消息之后没有用编辑工具改过文件（通过命令改的文件无法回退）")));
    const list = files.slice(0, 12).map((f) => '· ' + shortRel(f)).join('\n') + (files.length > 12 ? tr("\n…等 {0} 个文件",{0:(files.length)}) : '');
    const ok = actionConfirmed || await confirmDialog(()=>(tr("回退文件")), ()=>(tr("会把下面这些文件恢复到这条消息发送之前的样子（+{0} / -{1} 行），对话记录保留：\n\n{2}",{0:(dry.insertions || 0),1:(dry.deletions || 0),2:(list)})), ()=>(tr("回退")), true);
    if (!ok) return;
    const r = await window.api.rewind({ convKey: c.key, sessionId: c.sessionId, cwd: c.cwd, ...sendPreferences(c), userMessageId: uuid });
    if (r.error) return toast(()=>(tr("回退失败：") + r.error));
    closeAI(c);
    c.thread.append(h('div', { class: 'divider', text: ()=>(tr("已把 {0} 个文件回退到「{1}…」这条消息之前",{0:(files.length),1:((c.title || '').slice(0, 16))})) }));
    scrollToBottom(true);
    toast(()=>(tr("已回退 {0} 个文件",{0:(files.length)})));
  }

  async function prepareAgentRedo(c, card) {
    if (state.convs.get(c.key) !== c) throw new Error('这张卡所属的对话已关闭');
    const draft = input.value, active = state.active;
    if (draft.trim() && !await confirmDialog(()=>(tr("保留现有草稿？")), ()=>(tr("重做会替换输入框的草稿，并切换到这张派活卡所属的对话。")), ()=>(tr("替换草稿")))) return false;
    if (input.value !== draft || state.active !== active || state.convs.get(c.key) !== c) throw new Error('草稿或对话已变化，请重新选择');
    activate(c.key);
    input.value = '刚才派给 ' + (card.input?.agent || '助手') + ' 的活可能卡住了。请先停下它、检查它已改动的文件，然后换一个助手重做这个任务：' + [...String(card.input?.task || '')].slice(0, 200).join('');
    autosize(); input.focus(); renderComposer();
    return true;
  }

  async function stopConv(c,runId,remoteEpoch,phoneProof) {
    if (!c || !c.running) throw new Error('这个任务已经结束或不在当前窗口');
    accepted(await window.api.interrupt(c.key,runId,remoteEpoch,phoneProof), tr('中断请求未送达'));
    if (c.running) { c.phase = tr('正在中断…'); updateStatus(c); }
  }

  async function interruptOverviewTask(t) {
    const changed = tr('这一轮已经变了，请刷新总览后再试');
    if (!t?.running || typeof t.runId !== 'string' || !t.runId) throw new Error(changed);
    try {
      accepted(await window.api.interrupt(t.key, t.runId), tr('中断请求未送达'));
    } catch (error) {
      const message = String(error?.message || '').replace(/^Error invoking remote method[^:]*:\s*(?:Error:\s*)?/, '');
      if (/任务.*(?:结束|改变|切换)|没有正在运行/.test(message)) throw new Error(changed);
      throw new Error('中断请求未送达，请刷新总览后再试');
    }
  }

  // ================= 运行状态 =================
  function beginRun(c) {
    c.running = true;
    c.startedAt = Date.now();
    c.outTokens = 0;
    c.msgTokens = 0;
    c.liveChars = 0;
    c.thinkTokens = 0;
    c.phase = '';
    c.stuckDismissed = false;
    c.lastStreamAt = Date.now();
    c.verbIdx = Math.floor(Math.random() * VERBS.length);
    ensureAI(c);
    const av = c.aiEl && c.aiEl.querySelector('.avatar .crab');
    if (av) av.classList.add('working');
    c.status = h('div', { class: 'live-status' },
      h('span', { html: crab('working') }),
      h('span', { class: 'phase-logo' }),
      h('span', { class: 'verb', text: ()=>(VERBS[c.verbIdx] + '…') }),
      h('span', { class: 'meta' }),
      h('kbd', { text: ()=>(tr("esc 中断")) })
    );
    c.aiBody.append(c.status);
    clearInterval(c.timer);
    c.timer = setInterval(() => updateStatus(c), 500);
    updateStatus(c);
    renderComposer();
  }
  // 15.3：卡住阈值 3 分钟（配置可改）；最近一条消息的相对时间文案。
  const stuckMs = () => (Number(cfg().stuckMinutes) > 0 ? Number(cfg().stuckMinutes) : 3) * 60 * 1000;
  const runningStuckWorthy = (silentMs) => silentMs >= stuckMs();
  function lastMessageText(c) {
    if (!c.lastStreamAt) return '';
    const ago = Math.max(0, Math.round((Date.now() - c.lastStreamAt) / 1000));
    return ago < 5 ? tr(' · 刚收到消息') : tr(" · 最近收到消息 {0} 秒前",{0:(ago)});
  }
  function updateStatus(c) {
    if (!c.status) return;
    const sec = (Date.now() - c.startedAt) / 1000;
    if (Math.floor(sec) % 4 === 0 && Math.floor(sec) !== c.lastVerbSec) {
      c.lastVerbSec = Math.floor(sec);
      if (sec > 1) c.verbIdx = (c.verbIdx + 1) % VERBS.length;
    }
    const tokens = c.outTokens + c.msgTokens + c.thinkTokens + c.liveChars / 3.2;
    const verbKey = c.phase || VERBS[c.verbIdx];
    if (c._lastVerb !== verbKey) {
      c._lastVerb = verbKey;
      bindUI(c.status.querySelector('.verb'),'textContent',()=>messageUI(c.phase || VERBS[c.verbIdx]) + '…');
    }
    const pl = c.status.querySelector('.phase-logo');
    const want = (c.phase && c.phaseLogo) || '';
    if (pl && pl.dataset.b !== want) { pl.dataset.b = want; pl.innerHTML = logoHtml(want); }
    if (c.remotePhase !== c.phase) { c.remotePhase = c.phase; pushRemoteState(); }
    c.status.querySelector('.meta').textContent = `${Math.floor(sec)}s · ↓ ${fmtTokens(tokens)} tokens` + lastMessageText(c);
    // 15.3：超过 3 分钟既没有新消息，提示「Claude 可能卡住了」，给「继续等」「中断」。
    const stuckEl = c.status.parentElement?.querySelector('.stream-stuck');
    const silentMs = c.lastStreamAt ? Date.now() - c.lastStreamAt : Date.now() - (c.startedAt || Date.now());
    if (runningStuckWorthy(silentMs) && !c.stuckDismissed) {
      if (!stuckEl) {
        const row = h('div', { class: 'stream-stuck' },
          h('span', { text: ()=>(tr("Claude 可能卡住了：") + Math.round(silentMs / 60000) + tr(" 分钟没有任何新消息。")) }),
          h('button', { class: 'chip-btn', text: ()=>(tr("继续等")), onclick: () => { c.stuckDismissed = true; row.remove(); } }),
          h('button', { class: 'chip-btn danger', text: ()=>(tr("中断")), onclick: () => stopConv(c) }));
        c.status.parentElement?.append(row);
      } else {
        bindUI(stuckEl.querySelector('span'),"textContent",()=>(tr("Claude 可能卡住了：") + Math.round(silentMs / 60000) + tr(" 分钟没有任何新消息。")));
      }
    } else stuckEl?.remove();
    // 让状态行始终在最后
    if (c.aiBody && c.status.parentElement === c.aiBody && c.aiBody.lastElementChild !== c.status) c.aiBody.append(c.status);
  }
  function endRun(c) {
    c.running = false;
    c.thread.querySelectorAll('.stream-stuck').forEach(el => el.remove());
    c.stuckDismissed = false;
    c.thread.querySelectorAll('.avatar .crab.working').forEach((el) => el.classList.remove('working'));
    clearInterval(c.timer);
    for (const block of c.thinking) finishThinking(block);
    if (c.status) c.status.remove();
    c.status = null;
    for (const p of c.perms.values()) settlePerm(p, tr('已取消'));
    c.perms.clear();
    for (const card of c.tools.values()) if (card.state === 'running') setToolState(card, 'done');
    window.Panel?.finishTurn(c);
    if (state.active !== c.key) c.unread = true;
    renderComposer();
    renderSidebar();
    setTimeout(refreshSessions, 600);
  }

  // ================= 事件处理 =================
  window.api.onEvent(({ convKey, msg }) => {
    const c = state.convs.get(convKey) || (msg.type === 'app_title' && msg.sessionId && findConvBySession(msg.sessionId,msg.cwd));
    if (!c) return;
    if (msg.type === 'app_title' && ((c.sessionId && msg.sessionId && c.sessionId !== msg.sessionId) || (msg.cwd !== undefined && msg.cwd !== c.cwd))) return;
    if (c.restoreQueue) {
      c.restoreQueue.push(msg);c.restoreBytes += JSON.stringify(msg).length;
      if(c.restoreQueue.length>4000 || c.restoreBytes>4*1024*1024){
        const buffered=c.restoreQueue;c.restoreQueue=null;c.historyLoad=null;c.restoreError=true;
        c.historyError=tr('恢复期间消息过多，历史记录未加载');
        c.historyNotice?.remove();
        for(const event of window.TaskHistory.merge([],buffered))deliverConversationEvent(c,event);
        showError(c,tr('恢复期间消息过多，已保留实时回复；历史记录未加载。'));
      }
      return;
    }
    deliverConversationEvent(c,msg);
    if (state.active === c.key && msg.type !== 'app_title') scrollToBottom();
  });

  function deliverConversationEvent(c,msg) {
    if (msg.type==='stream_event' && c.awaitStreamStart) {
      if(msg.event?.type!=='message_start')return;
      c.awaitStreamStart=false;
    }
    if(msg.type==='assistant' && !msg.history)c.awaitStreamStart=false;
    handleEvent(c,msg);
  }

  function ensureAI(c) {
    if (c.aiBody) return c.aiBody;
    if (!c.turn) {
      c.turn = h('div', { class: 'turn' });
      c.thread.append(c.turn);
    }
    const name = h('div', { class: 'ai-name' }, 'Claude', h('span', { class: 'model', text: ()=>(c.model ? prettyModel(c.model) : '') }));
    c.aiBlocks = h('div', { class: 'blocks' });
    c.aiBody = h('div', { class: 'body' }, name, c.aiBlocks);
    c.aiEl = h('div', { class: 'msg-ai' }, h('div', { class: 'avatar', html: crab(c.running ? 'working' : '') }), c.aiBody);
    c.aiTexts = [];
    c.turn.append(c.aiEl);
    return c.aiBody;
  }
  function closeAI(c) {
    window.Panel?.finishTurn(c);
    c.aiBody = null;
    c.aiBlocks = null;
    c.aiEl = null;
  }

  // A voice plan delivered into an existing conversation needs its own user turn;
  // the CLI's ordinary live user echoes are deliberately ignored by onUser().
  function showExistingVoiceMessage(c,msg) {
    if(msg.sessionId!==c.sessionId||msg.cwd!==c.cwd||typeof msg.text!=='string'||!msg.text.trim()||msg.text.length>132*1024||typeof msg.uuid!=='string'||!/^[0-9a-f-]{36}$/.test(msg.uuid))return;
    const seen=c.voiceMessageIds||(c.voiceMessageIds=new Set());if(seen.has(msg.uuid))return;
    if(seen.size>=128)seen.delete(seen.values().next().value);seen.add(msg.uuid);
    closeAI(c);c.turn=h('div',{class:'turn'});c.thread.append(c.turn);
    c.turn.append(userMessage(msg.text,[],null,false,msg.uuid,c));
    beginRun(c);renderSidebar();
    remoteOut({t:'user',convKey:c.key,text:msg.text,uuid:msg.uuid});
  }

  function handleEvent(c, msg) {
    if (!msg.history && !['app_permission_mode', 'app_model_ref', 'app_title', 'rate_limit_event'].includes(msg.type)) c.contentRevision++;
    // 15.3：每条真实流事件都刷新「最近收到 Claude 的消息」时间戳。
    if (!msg.history && !['app_permission_mode', 'app_model_ref', 'app_title', 'rate_limit_event'].includes(msg.type)) c.lastStreamAt = Date.now();
    switch (msg.type) {
      case 'app_cli_version':
        if(typeof msg.version==='string'&&/^\d+\.\d+\.\d+$/.test(msg.version)){c.cliVersion=msg.version;renderFoot();}
        return;
      case 'app_voice_user':
        return showExistingVoiceMessage(c,msg);
      case 'app_title': {
        if (c.customTitle || typeof msg.title !== 'string' || !msg.title.trim()) return;
        const custom = cfg().titles?.[c.sessionId] || cfg().titles?.[msg.sessionId];
        c.title = custom || msg.title.trim();
        const sid = c.sessionId || msg.sessionId;
        for (const item of state.sessions) if (item.id === sid && (item.cwd || workspace()) === c.cwd) item.title = c.title;
        const cached = state.sessionCache.get(c.cwd);
        for (const item of cached?.items || []) if (item.id === sid) item.title = c.title;
        renderSidebar();renderTopbar();pushRemoteState();
        return;
      }
      case 'app_model_ref':
        c.modelRef = typeof msg.modelRef === 'string' ? msg.modelRef : '';
        if(c.historyLoad && !c.historyLoad.restore && !c.customPreferences && !c.preferenceUpdate && typeof msg.modelRef==='string')c.preferences={...c.preferences,model:c.modelRef};
        if (state.active === c.key) refreshProviderQuota();
        pushRemoteState();
        return;
      case 'app_permission_mode':
        c.permissionMode = msg.permissionMode || 'default';
        return;
      case 'system':
        return onSystem(c, msg);
      case 'stream_event':
        if (msg.parent_tool_use_id) return;
        // 一轮结束后又开始输出（中途插入的消息被 CLI 当成新一轮处理）：重新进入运行状态
        if (!c.running && !msg.history && msg.event && msg.event.type === 'message_start') beginRun(c);
        return onStream(c, msg.event);
      case 'assistant':
        return onAssistant(c, msg);
      case 'user':
        return onUser(c, msg);
      case 'control_request':
        return onControl(c, msg);
      case 'rate_limit_event':
        if (providerForModel(c.modelRef)) return;
        state.rate = { ...msg.rate_limit_info, at: Date.now() };
        renderUsage();
        {
          const uw = state.rate.unifiedWindows;
          const nowMs = Date.now();
          const liveMax = ['five_hour', 'seven_day'].reduce((mx, k) => {
            const win = uw?.[k];
            if (!win || (win.resetsAt && win.resetsAt * 1000 < nowMs)) return mx;
            return Math.max(mx, Number(win.utilization) || 0);
          }, 0);
          if (liveMax >= 0.8 && nowMs - (state.lastRateWarnAt || 0) > 30 * 60 * 1000) {
            state.lastRateWarnAt = nowMs;
            toast(`Claude 官方额度已达 ${Math.round(liveMax * 100)}%，请核对服务商的用量限制。`);
          }
        }
        return;
      case 'result':
        if (!msg.history && state.active === c.key && providerForModel(c.modelRef) === 'chatgpt-plan') {
          // This turn may have supplied real usage windows or a limit in its response.
          refreshProviderQuota(false,true);
        }
        return onResult(c, msg);
      case 'app_error':
        showError(c, msg.message);
        return endRun(c);
      case 'app_exit':
        if (c.running) {
          showError(c, tr("Claude CLI 意外退出（code {0}）{1}",{0:(msg.code ?? msg.signal),1:(msg.stderr ? '\n' + msg.stderr : '')}));
          endRun(c);
        }
        return;
      case 'app_interrupted':
        if (c.running) {
          ensureAI(c);
          c.aiBlocks.append(h('div', { class: 'divider', text: ()=>(tr("已中断")) }));
          endRun(c);
        }
        return;
    }
  }

  function onSystem(c, msg) {
    if (msg.subtype === 'init') {
      const first = !c.sessionId;
      c.sessionId = msg.session_id;
      c.model = msg.model || c.model;
      if (Array.isArray(msg.slash_commands) && msg.slash_commands.length) {
        c.slashCommands = msg.slash_commands.map((s) => String(s).replace(/^\//, ''));
        if (c===activeConv()) state.slashCommands=c.slashCommands;
      }
      const info = { skills: msg.skills || [], agents: msg.agents || [], mcp_servers: msg.mcp_servers || [], plugins: msg.plugins || [], at: Date.now() };
      if (JSON.stringify(info.skills) + JSON.stringify(info.mcp_servers) !== JSON.stringify((cfg().cliInfo || {}).skills) + JSON.stringify((cfg().cliInfo || {}).mcp_servers)) setConfig({ cliInfo: info }).catch(reportError);
      if (c.aiEl) c.aiEl.querySelector('.ai-name .model').textContent = prettyModel(c.model);
      if (first) setTimeout(refreshSessions, 1500);
      renderTopbar();
      if (state.active === c.key) renderComposer();
    } else if (msg.subtype === 'thinking_tokens') {
      if (c.liveThinking) {
        c.liveThinking.tokens = msg.estimated_tokens || c.liveThinking.tokens;
        updateThinking(c.liveThinking);
      }
    } else if (msg.subtype === 'status') {
      c.phase = msg.status === 'compacting' ? tr('压缩上下文中') : '';
    } else if (msg.subtype === 'compact_boundary') {
      ensureAI(c);
      const pre = msg.compact_metadata?.pre_tokens;
      c.aiBlocks.append(h('div', { class: 'divider', text: () => (pre ? tr('上下文已压缩（压缩前 {0}）', { 0: fmtTokens(pre) }) : tr('上下文已压缩')) }));
    }
  }

  function onStream(c, ev) {
    if (!ev) return;
    const msgId = c.curMsgId;
    switch (ev.type) {
      case 'message_start': {
        c.curMsgId = ev.message.id;
        c.streamed.add(ev.message.id);
        c.outTokens += c.msgTokens;
        c.msgTokens = 0;
        c.liveChars = 0;
        const u = ev.message.usage || {};
        const ctx = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        if (ctx) c.context = ctx;
        if (ev.message.model) c.model = ev.message.model;
        ensureAI(c);
        break;
      }
      case 'content_block_start': {
        ensureAI(c);
        const cb = ev.content_block;
        const key = msgId + ':' + ev.index;
        if (cb.type === 'text') {
          const el = h('div', { class: 'md streaming-caret' });
          c.aiBlocks.append(el);
          const blk = { type: 'text', el, text: '' };
          c.live.set(key, blk);
          c.aiTexts.push(blk);
        } else if (cb.type === 'thinking' || cb.type === 'redacted_thinking') {
          const blk = thinkingBlock(c, true);
          c.live.set(key, blk);
          c.liveThinking = blk;
        } else if (cb.type === 'tool_use' || cb.type === 'server_tool_use') {
          const card = toolCard(c, cb.id, cb.name, c.aiBlocks);
          card.json = '';
          c.live.set(key, { type: 'tool', card });
          c.phase = tr('准备 ') + toolMeta(cb.name, {}).label;
        }
        break;
      }
      case 'content_block_delta': {
        const blk = c.live.get(msgId + ':' + ev.index);
        if (!blk) return;
        const d = ev.delta;
        if (d.type === 'text_delta') {
          blk.text += d.text;
          c.liveChars += d.text.length;
          scheduleRender(blk);
        } else if (d.type === 'thinking_delta') {
          blk.text += d.thinking || '';
          c.liveChars += (d.thinking || '').length;
          updateThinking(blk);
        } else if (d.type === 'input_json_delta' && blk.card) {
          blk.card.json += d.partial_json || '';
          c.liveChars += (d.partial_json || '').length;
          livePreviewTool(blk.card);
        }
        break;
      }
      case 'content_block_stop': {
        const key = msgId + ':' + ev.index;
        const blk = c.live.get(key);
        if (!blk) return;
        if (blk.type === 'text') {
          blk.el.classList.remove('streaming-caret');
          renderMarkdown(blk.el, blk.text, true);
        } else if (blk.type === 'thinking') {
          finishThinking(blk);
          if (c.liveThinking === blk) c.liveThinking = null;
        } else if (blk.type === 'tool' && blk.card.json) {
          try {
            setToolInput(blk.card, JSON.parse(blk.card.json));
          } catch {}
          const tm = toolMeta(blk.card.name, blk.card.input || {});
          c.phase = tm.running;
          c.phaseLogo = tm.logo || '';
        }
        c.live.delete(key);
        break;
      }
      case 'message_delta':
        if (ev.usage && ev.usage.output_tokens) {
          c.msgTokens = ev.usage.output_tokens;
          c.liveChars = 0;
          c.thinkTokens = 0;
        }
        break;
    }
  }

  // 渲染节流
  const dirty = new Set();
  let rafPending = false;
  function scheduleRender(blk) {
    dirty.add(blk);
    if (rafPending) return;
    rafPending = true;
    setTimeout(() => requestAnimationFrame(() => {
      rafPending = false;
      for (const b of dirty) renderMarkdown(b.el, b.text, false);
      dirty.clear();
      const c = activeConv();
      if (c) scrollToBottom();
    }), 50);
  }

  function onAssistant(c, msg) {
    const m = msg.message || {};
    const content = Array.isArray(m.content) ? m.content : [];
    if (msg.parent_tool_use_id) {
      const parent = c.tools.get(msg.parent_tool_use_id);
      if (!parent) return;
      for (const b of content) {
        if (b.type === 'tool_use') {
          const card = c.tools.get(b.id) || toolCard(c, b.id, b.name, parent.children, true);
          setToolInput(card, b.input);
        } else if (b.type === 'text' && b.text.trim()) {
          const el = h('div', { class: 'md sub-text' });
          renderMarkdown(el, b.text);
          parent.children.append(el);
        }
      }
      return;
    }
    if (m.model && m.model !== '<synthetic>') c.model = m.model;
    const streamed = c.streamed.has(m.id);
    for (const b of content) {
      if (b.type === 'tool_use' || b.type === 'server_tool_use') {
        ensureAI(c);
        const card = c.tools.get(b.id) || toolCard(c, b.id, b.name, c.aiBlocks);
        setToolInput(card, b.input);
      } else if (b.type === 'text' && !streamed) {
        if (!b.text || !b.text.trim()) continue;
        if (m.model === '<synthetic>' && /^No response requested/.test(b.text)) continue;
        ensureAI(c);
        const el = h('div', { class: 'md' });
        renderMarkdown(el, b.text);
        c.aiBlocks.append(el);
        c.aiTexts.push({ text: b.text });
      } else if (b.type === 'thinking' && !streamed && b.thinking) {
        ensureAI(c);
        const blk = thinkingBlock(c, false);
        blk.text = b.thinking;
        finishThinking(blk);
      }
    }
    if (c.aiEl && c.model) c.aiEl.querySelector('.ai-name .model').textContent = prettyModel(c.model);
  }

  function onUser(c, msg) {
    const m = msg.message || {};
    const content = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : Array.isArray(m.content) ? m.content : [];
    const results = content.filter((b) => b.type === 'tool_result');
    for (const r of results) applyToolResult(c, r, msg.tool_use_result);
    if (!msg.history || msg.parent_tool_use_id) return;
    // 历史记录中的用户消息
    const texts = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    const images = content.filter((b) => b.type === 'image' && b.source && b.source.data);
    if (!texts.trim() && !images.length) return;
    if (/^\[Request interrupted/.test(texts)) {
      ensureAI(c);
      c.aiBlocks.append(h('div', { class: 'divider', text: ()=>(tr("已中断")) }));
      return;
    }
    let cmd = null;
    const cm = texts.match(/<command-name>([^<]+)<\/command-name>/);
    if (cm) {
      const args = (texts.match(/<command-args>([^<]*)<\/command-args>/) || [])[1] || '';
      cmd = cm[1] + (args ? ' ' + args : '');
    } else if (/^\s*<(local-command|system-reminder|user-memory|bash-|task-notification)/.test(texts) || texts.startsWith('Caveat:')) return;
    let shown = texts;
    let hadOpening = false;
    const op = (cfg().openingPrompt || '').trim();
    if (op && shown.startsWith(op)) {
      shown = shown.slice(op.length).trim();
      hadOpening = true;
    }
    shown = shown.replace(/\n\n（指定使用：[\s\S]*）$/, '').replace(/\n\n（以上图片的本地路径：[^）]*）$/, '');
    closeAI(c);
    c.turn = h('div', { class: 'turn' });
    c.thread.append(c.turn);
    const atts = images.map((b) => ({ mediaType: b.source.media_type, data: b.source.data }));
    c.turn.append(userMessage(cmd ? '' : shown, atts, cmd, hadOpening, msg.uuid, c));
  }

  function onResult(c, msg) {
    ensureAI(c);
    if (msg.is_error || (msg.subtype && msg.subtype !== 'success')) {
      const text = typeof msg.result === 'string' && msg.result ? msg.result : (msg.errors || []).join('\n') || msg.subtype || tr('出错了');
      if (!/interrupt/i.test(text) && msg.subtype !== 'error_during_execution') showError(c, text + (/login|api key|auth/i.test(text) && !String(c.modelRef||cfg().model).startsWith('ext:') ? tr('\n\n提示：请先在终端运行 claude 并完成登录。') : ''));
      else c.aiBlocks.append(h('div', { class: 'divider', text: ()=>(tr("已中断")) }));
    }
    // CLI 按 Claude 价格估算花费，其他模型的估算没有意义，不显示
    const isClaude = !c.model || /claude|opus|sonnet|haiku|fable/i.test(c.model);
    if (isClaude) c.cost += msg.total_cost_usd || 0;
    if (msg.modelUsage) {
      for (const mu of Object.values(msg.modelUsage)) if (mu && mu.contextWindow) c.contextWindow = mu.contextWindow;
    }
    // 回合底部：复制 + 统计
    const texts = (c.aiTexts || []).map((t) => t.text).join('\n\n').trim();
    const stats = [];
    if (msg.duration_ms) stats.push(tr('用时 ') + fmtDur(msg.duration_ms));
    if (msg.num_turns > 1) stats.push(msg.num_turns + tr(' 步'));
    const out = msg.usage && msg.usage.output_tokens;
    if (out) stats.push('↓ ' + fmtTokens(out) + ' tokens');
    if (msg.total_cost_usd && isClaude) stats.push(tr('约 $') + msg.total_cost_usd.toFixed(4));
    c.aiBody.append(
      h('div', { class: 'turn-foot' },
        texts ? h('button', { class: 'icon-btn', title: ()=>(tr("复制回复")), html: I.copy, onclick: () => copyText(texts) }) : null,
        h('span', { class: 'stats', text: ()=>(stats.join(' · ')) })
      )
    );
    endRun(c);
    closeAI(c);
    if (state.active === c.key) scrollToBottom();
  }

  function showError(c, text) {
    ensureAI(c);
    c.aiBlocks.append(h('div', { class: 'err-box' }, icon('alert'), h('div', { text:()=>messageUI(text) })));
  }

  // ================= 思考块 =================
  function thinkingBlock(c, live) {
    const label = h('span', { class: 'label', text: ()=>(live ? tr("思考中") : tr("已思考")) });
    const meta = h('span', { class: 'tmeta' });
    const head = h('div', { class: 'thinking-head' }, icon('brain'), label, meta, h('span', { class: 'chev', html: I.chevronRight }));
    const body = h('div', { class: 'thinking-body' });
    const el = h('div', { class: 'thinking' + (live ? ' live' : '') }, head, body);
    const blk = { type: 'thinking', el, label, meta, body, text: '', tokens: 0, start: Date.now(), live };
    listen(head, 'click', () => {
      if (blk.text) el.classList.toggle('open');
    });
    c.aiBlocks.append(el);
    if (live) {
      blk.owner = c; c.thinking.add(blk);
      blk.timer = setInterval(() => updateThinking(blk), 500);
    }
    return blk;
  }
  function updateThinking(blk) {
    const sec = Math.floor((Date.now() - blk.start) / 1000);
    if (blk.live) {
      bindUI(blk.label,"textContent",()=>(tr("思考中 {0}s",{0:(sec)})));
      blk.meta.textContent = blk.tokens ? `· ~${fmtTokens(blk.tokens)} tokens` : '';
    }
    if (blk.text) {
      blk.el.classList.add('has-text');
      blk.body.textContent = blk.text;
      if (blk.live && !blk.el.dataset.userToggled) {
        blk.el.classList.add('open');
        blk.body.scrollTop = blk.body.scrollHeight;
      }
    }
  }
  function finishThinking(blk) {
    clearInterval(blk.timer);
    blk.owner?.thinking.delete(blk);
    const sec = Math.max(1, Math.round((Date.now() - blk.start) / 1000));
    blk.el.classList.remove('live');
    bindUI(blk.label,"textContent",()=>(blk.live ? tr("已思考 {0} 秒",{0:(sec)}) : tr("思考过程")));
    blk.meta.textContent = blk.tokens ? `· ~${fmtTokens(blk.tokens)} tokens` : '';
    if (blk.text) {
      blk.el.classList.add('has-text');
      blk.body.textContent = blk.text;
      blk.el.classList.remove('open');
    } else {
      blk.el.querySelector('.chev')?.remove();
      bindUI(blk.el,"title",()=>(tr("CLI 未返回思考内容的明文")));
    }
    blk.live = false;
  }

  // ================= 工具卡片 =================
  // 助手 / 模型的品牌：logo + 显示名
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
    if (n.startsWith('mcp__builtin_browser__')) {
      const t = n.slice('mcp__builtin_browser__builtin_browser_'.length);
      const acts = { navigate: '打开网页', snapshot: '读取页面', click: '点击', type: '输入', scroll: '滚动', screenshot: '截图', eval: '执行脚本', tabs: '标签页', wait: '等待', back: '后退', reload: '刷新', close: '关闭' };
      const a = acts[t] || t;
      return { icon: 'globe', get label(){return tr('内置浏览器 · ') + tr(a);}, summary: inp.url || inp.selector || inp.text || inp.action || '', get running(){return tr('内置浏览器') + tr(a);} };
    }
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
        const act = img ? '生成图片' : '生成视频';
        return { icon: img ? 'image' : 'film', logo, get label(){return tr(act) + ' · ' + messageUI(model);}, summary: inp.output_path || firstLine(inp.prompt), get running(){return messageUI(model) + ' ' + tr(act) + (img ? '' : tr('（需要几分钟）'));} };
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
        return { icon: 'sparkle', get label(){return tr('技能');}, get summary(){return SKILL_CN[inp.skill]?tr(SKILL_CN[inp.skill][0]):inp.skill||inp.command||'';}, get running(){return tr('加载技能');} };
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

  function toolCard(c, id, name, container, nested = false) {
    const head = h('div', { class: 'tool-head' },
      h('span', { class: 'ticon' }),
      h('span', { class: 'tname' }),
      h('span', { class: 'tsum' }),
      h('span', { class: 'tstat' }, h('span', { class: 'spinner' })),
      h('span', { class: 'chev', html: I.chevronRight })
    );
    const body = h('div', { class: 'tool-body' });
    const children = h('div', { class: 'tool-children' });
    const el = h('div', { class: 'tool running' + (nested ? ' nested' : '') }, head, body, children);
    const card = { id, name, el, head, body, children, activityCreatedAt: Date.now(), input: null, state: 'running', conv: c, turn: c.turn, panelConfirmed: false };
    listen(head, 'click', () => el.classList.toggle('open'));
    container.append(el);
    c.tools.set(id, card);
    paintToolHead(card);
    return card;
  }
  function paintToolHead(card) {
    const meta = toolMeta(card.name, card.input || {});
    const logo = logoHtml(meta.logo);
    const ic = card.head.querySelector('.ticon');
    ic.innerHTML = logo || I[meta.icon] || I.tool;
    ic.classList.toggle('logo', !!logo);
    bindUI(card.head.querySelector('.tname'),'textContent',()=>meta.label);
    bindUI(card.head.querySelector('.tsum'),'textContent',()=>meta.summary);
    card.head.querySelector('.tsum').title = meta.summary;
  }
  function livePreviewTool(card) {
    // 输入还在流式生成时，尽量提取命令 / 路径做预览
    const m = card.json.match(/"(command|file_path|pattern|url|query|description)"\s*:\s*"((?:[^"\\]|\\.)*)/);
    if (m) {
      let v = m[2];
      try { v = JSON.parse('"' + v.replace(/\\$/, '') + '"'); } catch {}
      card.head.querySelector('.tsum').textContent = m[1] === 'file_path' ? shortRel(v) : v;
    }
  }

  function setToolInput(card, inp) {
    if (!inp) return;
    card.input = inp;
    paintToolHead(card);
    const b = card.body;
    b.innerHTML = '';
    const sec = toolSection;
    switch (card.name) {
      case 'Bash':
        b.append(sec(null, h('pre', { class: 'tool-pre', html: `<span class="prompt">$ </span>${esc(inp.command || '')}` })));
        break;
      case 'Edit': {
        const d = diffView(inp.old_string || '', inp.new_string || '');
        b.append(sec(shortRel(inp.file_path || '') + (inp.replace_all ? tr('（全部替换）') : ''), d.el));
        setDiffStat(card, d.add, d.del);
        card.el.classList.add('open');
        break;
      }
      case 'MultiEdit': {
        let add = 0, del = 0;
        const box = h('div');
        for (const e of inp.edits || []) {
          const d = diffView(e.old_string || '', e.new_string || '');
          add += d.add;
          del += d.del;
          box.append(d.el, h('div', { class: 'sep' }));
        }
        b.append(sec(shortRel(inp.file_path || ''), box));
        setDiffStat(card, add, del);
        card.el.classList.add('open');
        break;
      }
      case 'Write': {
        const text = inp.content || '';
        const lines = text ? text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length : 0;
        b.append(sec(shortRel(inp.file_path || ''), h('pre', { class: 'tool-pre', html: highlightCode(text.length > 30000 ? text.slice(0, 30000) + '\n…' : text, inp.file_path) })));
        setDiffStat(card, lines, 0);
        break;
      }
      case 'TodoWrite': {
        b.append(todoList(inp.todos || []));
        card.el.classList.add('open');
        card.conv.todos = inp.todos;
        if (state.active === card.conv.key) renderTodoDock();
        break;
      }
      case 'Task':
      case 'Agent':
        b.append(sec(tr('任务说明'), h('pre', { class: 'tool-pre', text: ()=>(inp.prompt || '') })));
        break;
      case 'mcp__helpers__ask_model':
      case 'mcp__helpers__run_agent':
      case 'mcp__helpers__generate_image':
      case 'mcp__helpers__generate_video':
        b.append(sec(card.name.endsWith('run_agent') ? tr('任务说明') : card.name.endsWith('ask_model') ? tr('交给 ') + (inp.model || '') + tr(' 的任务') : tr('提示词'), h('pre', { class: 'tool-pre', text: ()=>(inp.task || inp.prompt || '') })));
        break;
      case 'Read':
        b.append(sec(null, h('div', { class: 'tool-pre', text: ()=>(inp.file_path + (inp.offset ? tr("  (从第 {0} 行{1})",{0:(inp.offset),1:(inp.limit ? '，' + inp.limit + tr(' 行') : '')}) : '')) })));
        break;
      default:
        b.append(sec(tr('参数'), h('pre', { class: 'tool-pre', text: ()=>(JSON.stringify(inp, null, 2)) })));
    }
    window.Panel?.toolChanged(card);
  }
  function setDiffStat(card, add, del) {
    const stat = card.head.querySelector('.tstat');
    let ds = stat.querySelector('.diffstat');
    if (!ds) {
      ds = h('span', { class: 'diffstat' });
      stat.prepend(ds);
    }
    ds.innerHTML = (add ? `<span class="a">+${add}</span> ` : '') + (del ? `<span class="d">-${del}</span>` : '');
  }

  function setToolState(card, st) {
    card.state = st;
    card.el.classList.remove('running', 'done', 'error');
    card.el.classList.add(st);
    const stat = card.head.querySelector('.tstat');
    const sp = stat.querySelector('.spinner, .ok, .err');
    if (sp) sp.remove();
    if (st === 'done') stat.append(h('span', { class: 'ok', html: I.check }));
    if (st === 'error') stat.append(h('span', { class: 'err', html: I.x }));
    if (st === 'running') stat.append(h('span', { class: 'spinner' }));
  }

  function applyToolResult(c, r, extra) {
    const card = c.tools.get(r.tool_use_id);
    if (!card) return;
    const isErr = !!r.is_error;
    card.panelConfirmed = !isErr;
    setToolState(card, isErr ? 'error' : 'done');
    c.phase = '';
    let text = '';
    const imgs = [];
    if (typeof r.content === 'string') text = r.content;
    else if (Array.isArray(r.content)) {
      for (const b of r.content) {
        if (b.type === 'text') text += (text ? '\n' : '') + b.text;
        else if (b.type === 'image' && b.source && b.source.data) imgs.push(`data:${b.source.media_type};base64,${b.source.data}`);
      }
    }
    text = text.replace(/<\/?tool_use_error>/g, '');
    const sec = toolSection;
    const pre = (t) => h('pre', { class: 'tool-pre' + (isErr ? ' err' : ''), text: ()=>(t.length > 40000 ? t.slice(0, 40000) + tr("\n…（已截断）") : t) });
    const name = card.name;
    if (isErr) {
      card.body.append(sec(tr('错误'), pre(text)));
      card.el.classList.add('open');
    } else if (name === 'Edit' || name === 'MultiEdit' || name === 'Write' || name === 'TodoWrite' || name === 'ExitPlanMode') {
      // 已经在输入里展示
    } else if (name === 'Task' || name === 'Agent' || name === 'mcp__helpers__ask_model' || name === 'mcp__helpers__run_agent') {
      const md = h('div', { class: 'md' });
      renderMarkdown(md, text);
      card.body.append(sec(tr('结果'), md));
      if (name !== 'Task' && name !== 'Agent') card.el.classList.add('open');
    } else if (name === 'mcp__helpers__generate_image' || name === 'mcp__helpers__generate_video') {
      card.body.append(sec(tr('结果'), h('div', { class: 'tool-pre', text:()=>(text) })));
      const vid = text.match(/保存到：(\/[^\s（]+\.(mp4|mov|webm))/i);
      if (vid) card.body.append(sec(null, h('video', { class: 'tool-img', src: 'file://' + vid[1], controls: true })));
      card.el.classList.add('open');
    } else if (name === 'Read') {
      const lines = text ? text.split('\n').length : 0;
      const stat = card.head.querySelector('.tstat');
      if (lines && !imgs.length) stat.prepend(h('span', { text: ()=>(lines + tr(" 行")) }));
      if (text) card.body.append(sec(tr('内容'), pre(text)));
    } else if (text || imgs.length) {
      if (text) card.body.append(sec(name === 'Bash' ? tr('输出') : tr('结果'), pre(text)));
    } else if (name === 'Bash') {
      card.body.append(sec(tr('输出'), h('pre', { class: 'tool-pre', style: { color: 'var(--text-3)' }, text: ()=>(tr("（无输出）")) })));
    }
    if (imgs.length) {
      const gallery = h('div', { class: 'tool-images' }, imgs.map((src) => enhanceImage(h('img', { class: 'tool-img', src, alt: ()=>(tr("工具返回的图片")) }))));
      card.el.querySelector(':scope > .tool-images')?.remove();
      card.el.insertBefore(gallery, card.children);
    }
    window.Panel?.toolChanged(card);
  }

  function todoList(todos) {
    const ul = h('ul', { class: 'todos' });
    for (const t of todos) {
      ul.append(h('li', { class: t.status }, h('span', { class: 'box', html: t.status === 'completed' ? I.check : '' }), h('span', { text: ()=>(t.status === 'in_progress' ? t.activeForm || t.content : t.content) })));
    }
    return ul;
  }
  function renderTodoDock() {
    const c = activeConv();
    const dock = $('#todo-dock');
    const todos = c && c.todos;
    if (!todos || !todos.length || todos.every((t) => t.status === 'completed') && !(c && c.running)) {
      dock.classList.add('hidden');
      return;
    }
    dock.classList.remove('hidden');
    dock.innerHTML = '';
    dock.append(h('div', { class: 'todo-sum', onclick: () => dock.classList.toggle('open') }, h('span', { html: I.list }), todoSummary(todos), h('span', { html: I.chevronDown })));
    dock.append(todoList(todos));
  }

  // 简单的行级 diff（LCS）
  function diffView(a, b) {
    const A = a.split('\n');
    const B = b.split('\n');
    const el = h('div', { class: 'diff' });
    let add = 0, del = 0;
    const rows = [];
    if (A.length * B.length > 250000) {
      A.forEach((l) => rows.push(['del', l]));
      B.forEach((l) => rows.push(['add', l]));
    } else {
      const n = A.length, m = B.length;
      const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      let i = 0, j = 0;
      while (i < n || j < m) {
        if (i < n && j < m && A[i] === B[j]) { rows.push(['ctx', A[i]]); i++; j++; }
        else if (i < n && (j >= m || dp[i + 1][j] >= dp[i][j + 1])) { rows.push(['del', A[i]]); i++; }
        else { rows.push(['add', B[j]]); j++; }
      }
    }
    for (const [t, l] of rows) {
      if (t === 'add') add++;
      if (t === 'del') del++;
      el.append(h('div', { class: 'ln ' + t, text: ()=>(l || ' ') }));
    }
    return { el, add, del };
  }

  // ================= 权限请求 / 提问 / 计划 =================
  function onControl(c, msg) {
    const req = msg.request || {};
    if (req.subtype !== 'can_use_tool') {
      // 其他控制请求暂不支持，返回错误避免 CLI 卡住
      return;
    }
    const tool = req.tool_name;
    const inp = req.input || {};
    // 「完全放行」：任何权限请求都直接允许，不打扰用户（只有需要用户回答的问题和计划审批除外）
    if (c.permissionMode === 'bypassPermissions' && tool !== 'AskUserQuestion' && tool !== 'ExitPlanMode') {
      uiAction(async () => accepted(await window.api.permission({ convKey: c.key, requestId: msg.request_id, response: { behavior: 'allow', updatedInput: inp } }), tr('权限回应未送达')))();
      return;
    }
    ensureAI(c);
    const respond = async (response, label, remoteEpoch) => {
      if (p.settled || p.pending) throw new Error('这个请求已经处理或正在提交');
      p.pending = true;
      const controls = [...p.el.querySelectorAll('button, input')];
      controls.forEach((button) => { button.disabled = true; });
      try {
        accepted(await window.api.permission({ convKey: c.key, requestId: msg.request_id, response, remoteEpoch }), tr('权限回应未送达'));
        settlePerm(p, label); c.perms.delete(msg.request_id); c.phase = '';
        pushRemoteState();
      } finally {
        p.pending = false;
        if (!p.settled) controls.forEach((button) => { button.disabled = false; });
      }
    };
    const allow = (updatedInput = inp, extra = {}, remoteEpoch) => respond({ behavior: 'allow', updatedInput, ...extra }, extra.updatedPermissions ? tr('已允许（本会话不再询问）') : tr('已允许'), remoteEpoch);
    const deny = (message = '用户拒绝了这个操作', remoteEpoch) => respond({ behavior: 'deny', message }, tr('已拒绝'), remoteEpoch);

    const approvePlan = async (remoteEpoch) => {
      await allow(inp, {}, remoteEpoch);
      await updatePreferences(c,{ permissionMode: 'acceptEdits' }, remoteEpoch);
      renderComposer();
    };
    const answerQuestion = (answers, remoteEpoch) => {
      const questions = new Set((inp.questions || []).map(q => q.question));
      if (!answers || typeof answers !== 'object' || Array.isArray(answers) ||
          Object.entries(answers).some(([q, a]) => !questions.has(q) || typeof a !== 'string' || a.length > 100000)) {
        throw new Error('问题回答格式无效，请重新提交');
      }
      return allow({ ...inp, answers }, {}, remoteEpoch);
    };
    const el = h('div', { class: 'perm' });
    const p = { el, toolName:tool, settled: false, allow: epoch => allow(inp,{},epoch), deny: epoch => deny('用户在手机上拒绝了这个操作',epoch) };
    p.answerPhone = (m) => {
      if (tool === 'AskUserQuestion') return m.allow ? answerQuestion(m.answers, m._remoteEpoch) : deny('用户跳过了这个问题', m._remoteEpoch);
      if (tool === 'ExitPlanMode') return m.allow ? approvePlan(m._remoteEpoch) : deny('用户希望继续完善计划，暂不执行', m._remoteEpoch);
      if (m.answers !== undefined) throw new Error('这个操作不接受问题回答');
      return m.allow ? p.allow(m._remoteEpoch) : p.deny(m._remoteEpoch);
    };
    c.perms.set(msg.request_id, p);
    pushRemoteState();
    const actions = h('div', { class: 'perm-actions' });

    if (tool === 'AskUserQuestion') {
      el.append(h('div', { class: 'perm-title' }, icon('alert'), ()=>(tr("Claude 有问题想问你"))));
      const answers = {};
      for (const q of inp.questions || []) {
        const opts = h('div', { class: 'q-opts' });
        const selected = new Set();
        for (const o of q.options || []) {
          const btn = h('button', { class: 'q-opt' }, h('b', { text: ()=>(o.label) }), o.description ? h('span', { text: ()=>(o.description) }) : null);
          listen(btn, 'click', () => {
            if (!q.multiSelect) {
              selected.clear();
              opts.querySelectorAll('.q-opt').forEach((x) => x.classList.remove('sel'));
            }
            if (selected.has(o.label)) {
              selected.delete(o.label);
              btn.classList.remove('sel');
            } else {
              selected.add(o.label);
              btn.classList.add('sel');
            }
            answers[q.question] = [...selected].join(', ');
          });
          opts.append(btn);
        }
        const other = h('input', { class: 'text-input', placeholder: ()=>(tr("或者输入你自己的回答…")), style: { marginTop: '6px', width: '100%' } });
        listen(other, 'input', () => {
          if (other.value.trim()) answers[q.question] = other.value.trim();
        });
        el.append(h('div', { class: 'q-block' }, h('div', { class: 'q', text: ()=>(q.question) }), opts, other));
      }
      actions.append(
        h('button', { class: 'btn accent', text: ()=>(tr("提交回答")), onclick: () => answerQuestion(answers) }),
        h('button', { class: 'btn', text: ()=>(tr("跳过")), onclick: () => deny('用户跳过了这个问题') })
      );
    } else if (tool === 'ExitPlanMode') {
      el.append(h('div', { class: 'perm-title' }, icon('map'), ()=>(tr("Claude 制定了执行计划"))));
      const md = h('div', { class: 'md plan-box' });
      renderMarkdown(md, inp.plan || '');
      el.append(md);
      actions.append(
        h('button', { class: 'btn accent', text: ()=>(tr("批准并开始执行")), onclick: () => approvePlan() }),
        h('button', { class: 'btn', text: ()=>(tr("继续完善计划")), onclick: () => deny('用户希望继续完善计划，暂不执行') })
      );
    } else {
      const meta = toolMeta(tool, inp);
      el.append(h('div', { class: 'perm-title' }, icon('shield'), ()=>(tr("Claude 请求「{0}」权限",{0:(meta.label)}))));
      if (req.description || inp.description) el.append(h('div', { style: { color: 'var(--text-2)', marginBottom: '8px', fontSize: '13px' }, text: ()=>(req.description || inp.description) }));
      if (tool === 'Bash') el.append(h('pre', { class: 'tool-pre', html: `<span class="prompt">$ </span>${esc(inp.command || '')}` }));
      else if (tool === 'Edit') el.append(h('div', { class: 'tool-pre' }, shortRel(inp.file_path || ''), diffView(inp.old_string || '', inp.new_string || '').el));
      else if (tool === 'Write') el.append(h('pre', { class: 'tool-pre', text: ()=>((inp.file_path || '') + '\n\n' + (inp.content || '').slice(0, 3000)) }));
      else el.append(h('pre', { class: 'tool-pre', text: ()=>(JSON.stringify(inp, null, 2)) }));
      actions.append(h('button', { class: 'btn accent', onclick: () => allow() }, ()=>(tr("允许"))));
      if (Array.isArray(req.permission_suggestions) && req.permission_suggestions.length) {
        actions.append(h('button', { class: 'btn', onclick: () => allow(inp, { updatedPermissions: req.permission_suggestions }) }, ()=>(tr("允许，且本会话不再询问"))));
      }
      actions.append(h('button', { class: 'btn danger', onclick: () => deny() }, ()=>(tr("拒绝"))));
    }
    el.append(actions);
    p.actions = actions;
    c.aiBlocks.append(el);
    c.phase = tr('等待你的确认');
    if (!document.hasFocus()) {
      try {
        new Notification(tr('Claude 需要你的确认'), { body: toolMeta(tool, inp).label + '：' + (toolMeta(tool, inp).summary || '') });
      } catch {}
    }
    if (state.active === c.key) scrollToBottom(true);
  }
  function settlePerm(p, label) {
    if (p.settled) return;
    p.settled = true;
    p.el.classList.add('settled');
    if (p.actions) p.actions.remove();
    p.el.querySelectorAll('button, input').forEach((b) => (b.disabled = true));
    p.el.append(h('div', { class: 'perm-result', text: ()=>tr(label) }));
  }

  // ================= 滚动 =================
  const viewport = $('#viewport');
  function scrollToBottom(force) {
    if (force) state.stick = true;
    if (!state.stick) return;
    viewport.scrollTop = viewport.scrollHeight;
  }
  viewport.addEventListener('scroll', () => {
    const gap = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
    state.stick = gap < 80;
    $('#scroll-bottom').classList.toggle('hidden', gap < 200);
    $('#topbar').classList.toggle('scrolled', viewport.scrollTop > 4);
  });
  viewport.addEventListener('wheel', (e) => {
    if (e.deltaY < 0) state.stick = false;
  });

  // ================= 设置 =================
  let voiceSettingsPanel=null;
  async function openSettings(groupName = '') {
    const info = state.info || (await window.api.appInfo());
    const c = state.config;
    let disposed = false, offRemote = () => {};
    const seg = (options, value, onPick) => {
      const s = h('div', { class: 'seg' });
      for (const [id, label, ic] of options) {
        const b = h('button', { class: value === id ? 'on' : '' }, ic ? h('span', { html: I[ic] }) : null, ()=>tr(label));
        listen(b, 'click', async () => {
          await onPick(id);
          s.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
          b.classList.add('on');
        });
        s.append(b);
      }
      return s;
    };
    const select = (options, value, onPick) => {
      const s = h('select', { class: 'select', onchange: () => onPick(s.value) });
      for (const o of options) s.append(h('option', { value: o.id, text: ()=>(tr(o.name) + (o.desc ? ' — ' + tr(o.desc) : '')), selected: o.id === value }));
      return s;
    };
    const sw = (on, onPick) => {
      const s = h('button', { class: 'switch' + (on ? ' on' : '') });
      listen(s, 'click', async () => {
        const next = !s.classList.contains('on');
        s.disabled = true;
        try { await onPick(next); s.classList.toggle('on', next); }
        finally { s.disabled = false; }
      });
      return s;
    };
    const row = (title, desc, control) => h('div', { class: 'set-row' }, h('div', { class: 'lbl' }, h('b', { text: ()=>(title) }), desc ? h('span', { text: ()=>(desc) }) : null), control);

    const pathInput = h('input', { class: 'text-input', style: { width: '260px' }, value: c.claudePath, placeholder: ()=>(info.claudePath || tr("自动探测")) });
    listen(pathInput, 'change', () => setConfig({ claudePath: pathInput.value.trim() }));
    const sys = h('textarea', { class: 'textarea', placeholder: ()=>(tr("例如：始终用中文回答；提交代码前先运行测试。")) });
    sys.value = c.appendSystemPrompt || '';
    listen(sys, 'change', () => setConfig({ appendSystemPrompt: sys.value }));
    const models=availableModels(await window.api.getHelpers());
    const modelOpts = models.some((m) => m.id === c.model) ? models : [...models, { id: c.model, name: c.model, desc: '自定义' }];

    const effortControl = h('span');
    const drawEffort = () => {
      const levels=effortOptions(state.config.model);
      effortControl.replaceChildren(select(levels,selectedEffort(levels,state.config).id,v=>saveDefaults({effort:v})));
    };
    const defaultMode=select(PERMS,c.permissionMode,async v=>{
      const before=state.config.permissionMode;
      if (v!==before && !await confirmDialog(()=>tr('权限模式'),()=>tr('之后新建的对话将使用「{0}」。',{0:tr(PERMS.find(p=>p.id===v).name)}),tr('确定'),v==='bypassPermissions')) {
        defaultMode.value=before;
        return;
      }
      try { await saveDefaults({permissionMode:v}); }
      catch(error) { defaultMode.value=before; throw error; }
    });
    drawEffort();
    const body = h('div', null,
      h('div',{class:'set-group'},h('h3',{text:tr('我的工作台')}),h('div',{class:'set-card'},
        row(tr('偏好、技能与使用情况'),tr('管理个人记录和应用更新'),h('button',{class:'btn',text:tr('打开工作台'),onclick:()=>{closeSettings();return openWorkbench(null);}})))),
      h('div', { class: 'set-group' }, h('h3', { text: ()=>(tr("外观")) }), h('div', { class: 'set-card' },
        row(()=>tr('界面语言'), ()=>tr('立即生效，重启后保留'), (()=>{
          const language=h('select',{class:'select','data-interface-language':'1','aria-label':()=>tr('界面语言'),onchange:async()=>{language.disabled=true;try{await setConfig({language:language.value});}finally{language.disabled=false;applyLanguage();}}},h('option',{value:'zh',text:()=> '中文'}),h('option',{value:'en',text:()=> 'English'}));
          language.value=c.language==='en'?'en':'zh';return language;
        })()),
        row(()=>(tr("主题")), ()=>(tr("浅色、深色，或跟随系统")), seg([['light', '浅色', 'sun'], ['dark', '深色', 'moon'], ['system', '系统', 'monitor']], c.theme, (v) => setTheme(v))),
        row(()=>(tr("字号")), ()=>(tr("对话正文的字体大小")), seg([[13, '小'], [14, '中'], [15, '大'], [16, '特大']], c.fontSize, async (v) => {
          await setConfig({ fontSize: v });
          applyTheme();
        }))
      )),
      h('div', { class: 'set-group' }, h('h3', { text: ()=>(tr("语音")) }), h('div', { class: 'set-card' }, row(()=>(tr("语音助手设置")), ()=>(tr("唤醒、听说、交接、光球与快捷键")), h('button', { class:'btn', text:()=>(tr("打开语音设置")), onclick:()=>voiceSettingsPanel?.openSettings() })))),
      h('div', { class: 'set-group' }, h('h3', { text: ()=>(tr("模型与行为")) }), h('div', { class: 'set-card' },
        row(()=>(tr("默认模型")), ()=>(tr("仅用于之后新建的对话")), select(modelOpts, c.model, async (v) => { await saveDefaults({model:v}); drawEffort(); })),
        row(()=>(tr("思考强度")), ()=>tr("为每个模型分别保存"), effortControl),
        row(()=>(tr("权限模式")), ()=>(tr("对应 claude --permission-mode")), defaultMode),
        row(()=>(tr("完成时通知")), ()=>(tr("窗口不在前台时，任务完成或需要确认会发系统通知")), sw(c.notify, (v) => setConfig({ notify: v })))
      )),
      h('div', { class: 'set-group' }, h('h3', { text: ()=>(tr("快捷与启动")) }), h('div', { class: 'set-card' },
        row(()=>(tr("主窗口快捷键")), ()=>(tr("打开或隐藏主窗口；与语音快捷键相同时优先叫出光球")), (() => {
          const opts = [['Alt+Space', '⌥ Option + 空格'], ['Control+Space', '⌃ Control + 空格'], ['CommandOrControl+Shift+Space', '⌘ ⇧ 空格'], ['Alt+C', '⌥ Option + C'], ['CommandOrControl+Shift+C', '⌘ ⇧ C'], ['', '关闭']];
          const s = h('select', { class: 'select' }, ...opts.map(([v, l]) => h('option', { value: v, text: ()=>tr(l), selected: (c.hotkey ?? 'Alt+Space') === v })));
          listen(s, 'change', async () => {
            const r = await window.api.setHotkey(s.value);
            toast(()=>(r.ok ? (s.value ? tr("快捷键已生效") : tr("已关闭全局快捷键")) : r.error));
          });
          return s;
        })()),
        row(()=>(tr("开机自动启动")), ()=>(tr("登录 Mac 后在菜单栏静默运行（定时任务需要）")), sw(c.openAtLogin, (v) => window.api.setLoginItem(v))),
        row(()=>(tr("环境与登录")), ()=>(tr("检测、安装 Claude CLI 和各个助手，并登录账号")), h('button', { class: 'btn', text: ()=>(tr("打开")), onclick: () => openSetup(false) })),
        row(()=>(tr("新手引导")), ()=>(tr("重新看一遍小螃蟹的使用介绍")), h('button', { class: 'btn', text: ()=>(tr("查看")), onclick: () => { $('#modal-root').replaceChildren(); openOnboarding({ fromSettings: true }); } }))
      )),
      (() => {
        // 远程控制：电脑连到服务器，手机打开网页就能用
        const rc = { enabled: false, url: '', token: '', ...(c.remote || {}) };
        const save = () => setConfig({ remote: { ...rc } });
        const st = h('span', { class: 'remote-st' });
        const paint = (s) => {
          if (disposed) return;
          const map = { off: ['未开启', ''], connecting: ['连接中…', 'warn'], online: ['已连接，手机可以用了', 'ok'], incomplete: ['配置不完整：{0}', 'err'], error: ['未连接：{0}', 'err'] };
          const [txt, cls] = s.state==='online'&&s.relayUpdate?['中转版本较旧，可在下方升级','warn']:map[s.state] || map.off;
          bindUI(st,'textContent',()=>tr(txt,{0:messageUI(s.error||'')}));
          st.className = 'remote-st ' + cls;
        };
        window.api.remoteStatus().then(paint).catch((error) => { if (!disposed) paint({state: 'error', error: error.message}); });
        offRemote = window.api.onRemoteStatus(paint);
        const url = h('input', { class: 'text-input', value: rc.url, placeholder: ()=>('wss://…/tt/ws/agent') });
        listen(url, 'change', () => { rc.url = url.value.trim(); return save(); });
        const tok = h('input', { class: 'text-input', type: 'password', value: rc.token, placeholder: ()=>(tr("服务器上 show-agent-token 显示的令牌")) });
        listen(tok, 'change', () => { rc.token = tok.value.trim(); return save(); });
        const group = h('div', { class: 'set-group' }, h('h3', { text: ()=>(tr("远程控制（手机）")) }), h('div', { class: 'set-card' },
          h('div', { class: 'set-row' }, h('div', { class: 'lbl' }, h('b', { text: ()=>(tr("允许手机远程控制")) }), st), sw(rc.enabled, (v) => { rc.enabled = v; return save(); })),
          row(()=>(tr("手机发起的任务不自动放行命令和文件修改")), ()=>(tr("开启后使用「每次询问」；已有任务需先完成或中断才能切换权限")), sw(!!c.remoteSafeMode, (v) => setConfig({ remoteSafeMode: v }))),
          row(()=>tr('部署 / 升级 VPS 中转'),()=>tr('先核对指纹和现有站点，再确认操作'),h('button',{class:'btn',text:()=>tr('检查中转'),onclick:async()=>{
            window.openCrabVps({relay:true,defaults:await window.api.vps({action:'defaults'}),invoke:window.api.vps,selected:r=>{
              url.value=rc.url=r.url;if(r.token)tok.value=rc.token=r.token;save();
            }});
          }})),
          row(()=>(tr("服务器地址")), ()=>(tr("电脑连接的中转服务")), url),
          row(()=>(tr("电脑令牌")), ()=>(tr("只给这台电脑用，不要告诉别人")), tok),
          row(()=>(tr("远程时不休眠")), ()=>(tr("开着远程控制时电脑不进入睡眠（屏幕照常熄灭、可以锁屏）；笔记本合盖仍会休眠")), sw(rc.keepAwake !== false, (v) => { rc.keepAwake = v; return save(); }))
        ));
        return group;
      })(),
      h('div', { class: 'set-group' }, h('h3', { text: ()=>(tr("个性化")) }), h('div', { class: 'set-card' },
        row(()=>(tr("你的名字")), ()=>(tr("Claude 每次回答都会这样称呼你")), (() => {
          const i = h('input', { class: 'text-input', value: c.userName || '', placeholder: ()=>(tr("例如 小明")) });
          listen(i, 'change', () => setConfig({ userName: i.value.trim() }));
          return i;
        })()),
        row(()=>(tr("新对话开场提示")), ()=>(tr("每个新对话的第一句话前自动加上这段要求")), sw(c.openingEnabled, (v) => setConfig({ openingEnabled: v }))),
        h('div', { style: { padding: '0 14px 12px' } }, (() => {
          const t = h('textarea', { class: 'textarea' });
          t.value = c.openingPrompt || '';
          listen(t, 'change', () => setConfig({ openingPrompt: t.value }));
          return t;
        })())
      )),
      h('div', { class: 'set-group' }, h('h3', { text: ()=>(tr("附加系统提示词")) }), h('div', { class: 'set-card', style: { padding: '12px 14px' } },
        h('div', { style: { fontSize: '12px', color: 'var(--text-3)', marginBottom: '8px' }, text: ()=>(tr("通过 --append-system-prompt 追加到每个对话（修改后对新消息生效）")) }),
        sys
      )),
      h('div', { class: 'set-group' }, h('h3', { text: ()=>('Claude CLI') }), h('div', { class: 'set-card' },
        renderCliUpdateCard(),
        row(()=>(tr("可执行文件路径")), ()=>(tr("留空则自动从 PATH 查找")), h('div', { style: { display: 'flex', gap: '6px' } }, pathInput, h('button', { class: 'btn', text: ()=>(tr("浏览")), onclick: async () => {
          const p = await window.api.pickBinary();
          if (p) {
            pathInput.value = p;
            await setConfig({ claudePath: p });
          }
        } }))),
        row(()=>(tr("配置目录")), ()=>(tr("会话历史从这里读取，与终端完全互通")), h('button', { class: 'chip-btn', text: ()=>(shortPath(info.configDir || '')), onclick: () => window.api.open(info.configDir) }))
      )),
      h('div', { class: 'set-group' }, h('h3', { text: ()=>(tr("关于")) }), h('div', { class: 'set-card' },
        h('div', { class: 'about' }, h('span', { html: crab('hello') }), h('div', null, h('b', { text: ()=>tr('小螃蟹') }), h('span',{text:()=>tr('社区版 Beta')}), h('span', { 'data-cli-about':'1',text: ()=>(`Claude Code ${info.version || tr("未检测到")} · ${shortPath(info.claudePath || '')}`) })))
      ))
    );
    const closeSettings=openModal(()=>(tr("设置")), body, { onClose: () => { disposed = true; offRemote(); } });
    if(typeof groupName==='string'&&groupName){const group=[...body.querySelectorAll('.set-group')].find(n=>n.querySelector('h3')?.textContent===tr(groupName));group?.scrollIntoView({block:'start'});}
  }

  // ================= 协作中心 =================
  let providerPresetsPromise;
  function getProviderPresets() {
    if (!providerPresetsPromise) providerPresetsPromise = window.api.getProviderPresets().then((list) => {
      if (!Array.isArray(list)) throw new Error('模型厂商目录读取失败');
      return list;
    }).catch((error) => { providerPresetsPromise = null; throw error; });
    return providerPresetsPromise;
  }
  let closeProviderDirectory = null;
  function openProviderDirectory(presets, onPick) {
    closeProviderDirectory?.();
    closeMenu();
    const page = $('#provider-directory'), previousFocus = document.activeElement;
    const backgrounds = [$('#app'), $('#modal-root')].map((el) => [el, el.inert]);
    for (const [el] of backgrounds) el.inert = true;
    const close = () => {
      if (closeProviderDirectory !== close) return;
      closeProviderDirectory = null; page.hidden = true; page.replaceChildren();
      for (const [el, inert] of backgrounds) el.inert = inert;
      unlisten(document, 'keydown', onKey, true);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
    const onKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); return; }
      if (event.key === 'Tab') {
        const controls = [...page.querySelectorAll('button:not(:disabled), input')];
        const index = controls.indexOf(document.activeElement);
        if (event.shiftKey && index <= 0) { event.preventDefault(); controls.at(-1)?.focus(); }
        else if (!event.shiftKey && (index < 0 || index === controls.length - 1)) { event.preventDefault(); controls[0]?.focus(); }
      }
    };
    closeProviderDirectory = close;
    const back = h('button', { class: 'btn', text: ()=>(tr("返回添加服务")), onclick: close });
    const list = h('div', { class: 'provider-directory-list' });
    const groups = new Map();
    for (const preset of presets) {
      const id = preset.vendorId || preset.id;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(preset);
    }
    for (const [vendor, entries] of groups) {
      const plans = h('div', { class: 'provider-directory-plans' });
      for (const preset of entries) {
        const links = h('div', { class: 'provider-directory-links' });
        for (const link of preset.navigationLinks || []) {
          const url = officialUrl(link.url); if (!url) continue;
          links.append(h('button', { class: 'chip-btn', text: ()=>tr(link.label), title: ()=>(url), onclick: () => window.api.openProviderLink(url) }));
        }
        plans.append(h('article', { class: 'provider-plan' },
          h('div', { class: 'provider-plan-title' }, h('h3', { text: ()=>(tr(REGION_LABELS[preset.region]) || tr("地区未标注")) }), h('span', { class: 'tag', text: ()=>(tr(PLAN_LABELS[preset.plan]) || tr("自定义")) })),
          h('p', { class: 'provider-plan-name', text: ()=>(preset.name) }),
          h('span', { class: 'provider-plan-protocol', text: ()=>tr(window.ProviderUsable.protocolLabel(preset.protocol)) }),
          preset.note ? h('p', { class: 'provider-plan-note', text: ()=>(preset.note) }) : null,
          links,
          h('button', { class: 'btn primary', 'data-preset-id': preset.id, text: ()=>(tr("添加这家")), onclick: () => { close(); onPick(preset); } })));
      }
      list.append(h('section', { class: 'provider-vendor', 'data-vendor': vendor }, h('h2', { text: ()=>(entries[0].vendorName || entries[0].name) }), plans));
    }
    if (!groups.size) list.append(h('p', { class: 'usage-empty', text: ()=>(tr("暂无可用的厂商目录，你仍可以返回手动填写服务。")) }));
    page.replaceChildren(h('header', { class: 'provider-directory-head drag' }, back, h('h1', { id: 'provider-directory-title', text: ()=>(tr("模型厂商")) })),
      h('div', { class: 'provider-directory-body' }, h('p', { class: 'provider-directory-intro', text: ()=>(tr("选择厂商与地区，前往官网办理账号、套餐或密钥，再添加到协作中心。")) }), list));
    page.hidden = false;
    listen(document, 'keydown', onKey, true);
    back.focus();
  }
  const KIND_LABEL = { chat: '对话', image: '图片', video: '视频' };
  function openDelegationArchives(){
    const body=h('div',{class:'set-card'}),items=cfg().delegationArchives||[];
    if(!items.length)body.append(h('div',{class:'set-row',text:()=>(tr("还没有归档派活。"))}));
    for(const item of items)body.append(h('div',{class:'set-row'},h('div',{class:'lbl'},h('b',{text:()=>(item.title)}),h('span',{text:()=>(shortPath(item.cwd))})),h('button',{class:'chip-btn',text:()=>(tr("重新打开")),onclick:async()=>{await setConfig({delegationArchives:(cfg().delegationArchives||[]).filter(x=>x.sessionId!==item.sessionId||x.cwd!==item.cwd)});const c=findConvBySession(item.sessionId,item.cwd);if(c)c.archived=false;await openSession(item.sessionId,item.title,item.cwd);renderSidebar();}})));
    openModal(()=>(tr("归档派活")),body);
  }
  const AGENT_INFO = {
    'claude-window':{name:'Claude 窗口',desc:'新建真实 Claude 对话，由所选模型在同一工作区干活；固定自动编辑、命令先问，最多两个，结果回到主对话。'},
    zcode: { name: 'ZCode', desc: '智谱 GLM 编程套餐。GLM-5.3-Flash 便宜快速，GLM-5.3 更强更贵，Claude 按难度自动选', models: ['GLM-5.3-Flash', 'GLM-5.3'] },
    codebuddy: { name: 'CodeBuddy', desc: '腾讯 CodeBuddy，可选 gpt-5.6-luna、GLM、Kimi、DeepSeek 等模型', models: ['fast-model', 'gpt-5.6-luna', 'glm-5.3-flash', 'deepseek-v4.1-flash', 'kimi-k3'] },
    codex: { name: 'Codex', desc: 'OpenAI 的编程助手，用你的 ChatGPT 订阅（如 gpt-5.6-luna）' },
    cursor: { name: 'Cursor Agent', desc: 'Cursor 的命令行助手，用你的 Cursor 账号' },
    gemini: { name: 'Gemini CLI', desc: 'Google 的命令行助手' },
    // 20.1：可写模式不限制写入范围的提醒要写在显眼位置。
    dsh: { name: 'DeepSeek Harness（dsh）', desc: 'DeepSeek 官方 dsh。注意：可写模式不会把写入限制在工作区里（和 ZCode 的完全放开一样）；只读派活安全。', models: ['deepseek-flash'] },
    agy: { name: 'Antigravity CLI', desc: 'Google Antigravity 命令行助手（agy），支持 Gemini / Claude 多模型与自动执行', models: ['gemini-4-neon-high', 'gemini-4-carbon-medium', 'gemini-4-hydrogen-high', 'claude-sonnet-5-5-high', 'claude-opus-5-5-high'] },
  };

  // 编程助手的模型下拉框（协作中心和环境与登录共用）：列表从助手本身读取，最后一项「自定义…」可手填
  function agentModelPicker(k, getHs, save, disabled) {
    const info = AGENT_INFO[k] || {};
    const cur0 = () => getHs().agents[k] || { enabled: false, model: '' };
    const a = cur0();
    const model = h('select', { class: 'select small', disabled, title: ()=>(a.model || '') });
    const custom = h('input', { class: 'text-input small hidden', placeholder: ()=>(tr("输入模型名，回车保存")), value: a.model || '' });
    const pick = (v) => { getHs().agents[k] = { ...cur0(), model: v }; model.title = v; return save(); };
    const fallback = (info.models || []).map((id) => ({ id }));
    const fill = (list) => {
      const cur = cur0().model || '';
      model.innerHTML = '';
      model.append(h('option', { value: '', text: ()=>(k==='claude-window'?tr("默认（优先 GLM-5.3-Flash）"):tr("默认（助手自己决定）")), selected: !cur }));
      if (k === 'claude-window') model.append(h('option', {value:'inherit-parent',text:()=>tr('跟随主对话'),selected:cur==='inherit-parent'}));
      if (cur && (k !== 'claude-window' || cur !== 'inherit-parent') && !list.some((m) => m.id === cur)) model.append(h('option', { value: cur, text: ()=>(cur), selected: true }));
      for (const m of list) model.append(h('option', { value: m.id, text: ()=>(m.label && m.label !== m.id ? `${m.id} — ${m.label}` : m.id), selected: m.id === cur }));
      if(k!=='claude-window')model.append(h('option', { value: '__custom', text: ()=>(tr("自定义…")) }));
    };
    const load = () => {
      state.agentModels = state.agentModels || {};
      const request = state.agentModels[k] ||= window.api.agentModels(k);
      return request.then((list) => (list && list.length ? list : fallback), (error) => {
        if (state.agentModels[k] === request) delete state.agentModels[k];
        throw error;
      });
    };
    fill(fallback);
    if (!disabled) load().then(fill).catch(reportError);
    listen(model, 'change', () => {
      if (model.value !== '__custom') return pick(model.value);
      model.classList.add('hidden');
      custom.classList.remove('hidden');
      custom.focus();
    });
    listen(custom, 'change', async () => {
      const v = custom.value.trim();
      if (v) await pick(v);
      custom.classList.add('hidden');
      model.classList.remove('hidden');
      load().then(fill).catch(reportError);
    });
    return [model, custom];
  }

  function codexUsageRow(separateAccount = false) {
    const output = h('span',{role:'status','aria-live':'polite'});
    const refresh = h('button',{class:'chip-btn',text:()=>tr(separateAccount?'查询 Codex CLI 额度':'查询生图账号额度'),onclick:async()=>{
      refresh.disabled = true;
      output.textContent = tr('正在查询额度…');
      try {
        const {windows} = await window.api.codexUsage();
        output.textContent = windows.map(w=>{
          const label = w.minutes===10080?tr('每周'):w.minutes==null?tr('使用窗口'):tr('{0} 小时',{0:w.minutes/60});
          return tr('{0}剩余 {1}%',{0:label,1:w.remaining})+(w.resetsAt?' · '+fmtReset(w.resetsAt):'');
        }).join(' / ');
      } catch(error) { output.textContent = messageUI(error.message); }
      finally { refresh.disabled = false; }
    }});
    return h('div',{class:'set-row'},h('div',{class:'lbl'},h('b',{text:()=>tr(separateAccount?'本机 Codex CLI 额度':'Codex CLI 生图账号')}),
      separateAccount ? h('span',{text:()=>tr('由本机 Codex CLI 查询，登录账号可能与上方的 ChatGPT 账号不同。')}) : null,output),refresh);
  }
  async function openCollab({focusModels=false}={}) {
    const providerPresets = await getProviderPresets();
    let hs = await window.api.getHelpers();
    let savedHs = structuredClone(hs);
    let agentPaths = await window.api.detectAgents();
    let collabBusy = false;
    const body = h('div', { class: 'collab' });
    const save = async () => {
      try { hs = await window.api.saveHelpers(hs); savedHs = structuredClone(hs); }
      catch (error) { hs = structuredClone(savedHs); if (body.isConnected) draw(); throw error; }
      state.helpers = hs;
      renderComposer();
      pushRemoteState();
      renderCollabBadge(hs);
      state.providerQuotas.clear();
      refreshProviderQuota();
    };
    const sw = (on, onPick) => {
      const s = h('button', { class: 'switch' + (on ? ' on' : '') });
      listen(s, 'click', async () => {
        const next = !s.classList.contains('on');
        s.disabled = true;
        try { await onPick(next); s.classList.toggle('on', next); }
        finally { s.disabled = false; }
      });
      return s;
    };
    const row=(title,desc,control)=>h('div',{class:'set-row'},h('div',{class:'lbl'},h('b',{text:()=>(title)}),h('span',{text:()=>(desc)})),control);
    const mask = (k) => (k ? k.slice(0, 4) + '••••' + k.slice(-4) : tr('未填写'));

    const draw = async () => {
      body.innerHTML = '';
      body.append(h('div',{class:'set-card'},codexUsageRow()));
      body.append(
        h('div',{class:'set-card'}, assistantProxyToggle(),
          h('button',{class:'btn',text:()=>tr('助手与模型安装授权向导'),onclick:()=>openFirstSetup()})),
        h('div', { class: 'set-card collab-intro' },
          h('div', { class: 'set-row' },
            h('div', { class: 'lbl' }, h('b', { text: ()=>(tr("允许主模型自动派活")) }), h('span', { text: ()=>(tr("主模型把重复任务交给已启用的助手，并检查结果。")) })),
            sw(hs.enabled, (v) => { hs.enabled = v; return save(); })
          ),
          h('div', { class: 'set-row' },
            h('div', { class: 'lbl' }, h('b', { text: ()=>(tr("派活积极程度")) }), h('span', { text: ()=>(tr("积极模式会拆分编码、测试和文档任务；平衡模式只派发简单重复的工作。")) })),
            (() => {
              const seg = h('div', { class: 'seg' });
              for (const [id, label] of [['eager', '积极'], ['balanced', '平衡']]) {
                const b = h('button', { class: (cfg().delegationMode || 'eager') === id ? 'on' : '', text: ()=>tr(label) });
                listen(b, 'click', async () => {
                  seg.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
                  b.classList.add('on');
                  await setConfig({ delegationMode: id });
                });
                seg.append(b);
              }
              return seg;
            })()
          )
        )
      );

      // 编程助手
      const agentsCard = h('div', { class: 'set-card' });
      for (const [k, info] of Object.entries(AGENT_INFO)) {
        const a = hs.agents[k] || { enabled: false, model: '' };
        const installed = agentPaths[k];
        const [model, custom] = agentModelPicker(k, () => hs, save, !installed);
        const installBtn = !installed ? h('button', {
          class: 'chip-btn', text: ()=>tr('一键安装'),disabled:collabBusy,
          onclick:async()=>{await openSetup(false,{requestedKeys:[k]});}
        }) : null;
        agentsCard.append(
          h('div', { class: 'set-row' },
            h('div', { class: 'lbl' }, h('b', null, ()=>tr(info.name), h('span', { class: 'tag ' + (installed ? 'ok' : 'off'), text: ()=>(installed ? tr("已安装") : tr("未安装")) })), h('span', { text: ()=>tr(info.desc) })),
            h('div', { class: 'row-ctrl' }, installBtn, model, custom, installed ? sw(a.enabled, (v) => { hs.agents[k] = { ...(hs.agents[k] || a), enabled: v }; return save(); }) : null)
          )
        );
      }
      if(agentPaths.codex && window.api.codexUsage) agentsCard.append(codexUsageRow());
      agentsCard.append(row(()=>(tr("派活时自动打开右侧面板")),()=>(tr("只改变展示，关掉后仍可从侧栏打开派活对话。")),sw(cfg().delegationAutoOpen!==false,value=>setConfig({delegationAutoOpen:value}))));
      agentsCard.append(row(()=>(tr("完成后自动归档")),()=>(tr("默认关闭；归档仅收起列表，内容保留，可从下方重新打开。")),sw(cfg().delegationAutoArchive===true,value=>setConfig({delegationAutoArchive:value}))));
      agentsCard.append(h('div',{class:'set-row'},h('button',{class:'chip-btn',text:()=>(tr("查看归档派活")),onclick:openDelegationArchives})));
      // 20.2：自定义命令行助手（桃桃自己加，不改代码）
      const customCard = h('div', { class: 'set-card' });
      let customPaths = {};
      try { customPaths = await window.api.detectCustomAgents(); } catch {}
      for (const c of hs.customAgents || []) {
        const found = customPaths[c.id];
        customCard.append(h('div', { class: 'set-row' },
          h('div', { class: 'lbl' }, h('b', null, c.name, h('span', { class: 'tag ' + (found ? 'ok' : 'off'), text: ()=>(found ? tr("命令已找到") : tr("命令未找到")) })), h('span', { text: ()=>(c.command + ' ' + (c.args || []).join(' ')) })),
          h('div', { class: 'row-ctrl' },
            sw(c.enabled !== false, (v) => { hs.customAgents = (hs.customAgents || []).map((x) => x.id === c.id ? { ...x, enabled: v } : x); return save(); }),
            h('button', { class: 'chip-btn', text: ()=>(tr("编辑")), onclick: () => customAgentDialog(c) }),
            h('button', { class: 'chip-btn', text: ()=>(tr("删除")), onclick: async () => {
              if (!confirm(tr("删除自定义助手「{0}」？只删配置，不卸载命令。",{0:(c.name)}))) return;
              try { await window.api.customAgents({ operation: 'remove', id: c.id }); hs = await window.api.getHelpers(); draw(); }
              catch (error) { reportError(error); }
            } })
          )));
      }
      if (!(hs.customAgents || []).length) customCard.append(h('div', { class: 'set-row' }, h('div', { class: 'lbl' }, h('span', { text: ()=>(tr("还没有自定义助手。添加后它会出现在 Claude 的派活列表里。")) }))));
      customCard.append(h('div', { class: 'set-row' }, h('button', { class: 'chip-btn', onclick: () => customAgentDialog(null) }, h('span', { html: I.plus }), ()=>(tr("添加命令行助手")))));
      body.append(h('div', { class: 'set-group' }, h('h3', { text: ()=>(tr("编程助手（在你的项目里直接干活，Claude 审核）")) }), agentsCard, customCard,
        h('div', { class: 'hint', text: ()=>(tr("Trae 和 WorkBuddy 是图形界面编辑器，没有可供调用的命令行助手，暂时无法接入。命令行助手的密钥请在终端配置（如环境变量），不要填在这里。")) })));

      // 模型服务
      const provBox = h('div', { class: 'prov-list' });
      if (!hs.providers.length) provBox.append(h('div', { class: 'conv-empty', text: ()=>(tr("还没有添加模型服务。点「从本机导入」可直接导入你 Codex 里配置过的 Agnes、智谱密钥。")) }));
      hs.providers.forEach((p, pi) => provBox.append(providerCard(p, pi)));
      body.append(
        h('div', { class: 'set-group' },
          h('div', { class: 'group-head' }, h('h3', { text: ()=>(tr("模型服务（对话 / 图片 / 视频）")) }),
            h('div', { class: 'group-actions' },
              h('button', { class: 'btn', onclick: importLocal }, h('span', { html: I.download }), ()=>(tr("从本机导入"))),
              h('button', { class: 'btn primary', onclick: () => editProvider(null) }, h('span', { html: I.plus }), ()=>(tr("添加服务")))
            )
          ),
          provBox
        )
      );
    };

    function editEffortLevels(provider, model) {
      const allowed = window.ModelEffort.supported(provider,model);
      const choices = new Map();
      const body = h('div', null, h('p',{text:()=>tr('勾选服务商文档列出的档位。留空只显示默认。')}));
      for (const option of EFFORTS.filter(e=>e.id)) {
        const box = h('input',{type:'checkbox',checked:allowed.includes(option.id)});
        choices.set(option.id,box);
        body.append(h('label',{class:'rm-row'},box,()=>tr(option.name),' · '+option.id));
      }
      const close = openModal(()=>model.id+' · '+tr('思考强度'),body,{width:400});
      body.append(h('div',{class:'modal-foot'},
        h('button',{class:'btn',text:()=>tr('自动识别'),onclick:async()=>{delete model.effortLevels;await save();close();draw();}}),
        h('button',{class:'btn primary',text:()=>tr('保存'),onclick:async()=>{model.effortLevels=[...choices].filter(([,box])=>box.checked).map(([id])=>id);await save();close();draw();}})
      ));
    }

    const providerCard = (p, pi) => {
      const status = h('span', { class: 'prov-status' });
      const models = h('div', { class: 'model-chips' });
      (p.models || []).forEach((m, mi) => {
        const chip = h('span', { class: 'mchip' + (m.enabled === false ? ' off' : ''), title: ()=>((m.note || '') + tr("（点击启用/停用）")) },
          h('i', { class: 'k-' + m.kind, text: ()=>tr(KIND_LABEL[m.kind]) }), m.id,
          m.kind === 'chat' ? h('button',{class:'chip-btn',title:()=>tr('配置支持的思考档位'),text:()=>tr('思考强度'),onclick:e=>{e.stopPropagation();editEffortLevels(p,m);}}) : null,
          h('button', { class: 'x', html: I.x, title: ()=>(tr("移除")), onclick: (e) => { e.stopPropagation(); p.models.splice(mi, 1); return save().then(draw); } })
        );
        listen(chip, 'click', () => { m.enabled = m.enabled === false; return save().then(draw); });
        models.append(chip);
      });
      const addId = h('input', { class: 'text-input small', placeholder: ()=>(tr("添加模型 ID")) });
      const addKind = h('select', { class: 'select small' }, ...Object.entries(KIND_LABEL).map(([k, v]) => h('option', { value: k, text: ()=>tr(v) })));
      listen(addId, 'input', () => { addKind.value = guessKindLocal(addId.value); });
      const addModel = () => {
        const id = addId.value.trim();
        if (!id) return;
        if ((p.models || []).some(m => m.id === id)) return toast(() => tr('这个模型 ID 已存在，请直接使用已有模型。'));
        p.models = [...(p.models || []), { id, kind: addKind.value, note: '', enabled: true }];
        return save().then(draw);
      };
      listen(addId, 'keydown', (e) => { if(e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && !e.repeat) { e.preventDefault(); return addModel(); } });
      return h('div', { class: 'prov-card' + (p.enabled === false ? ' disabled' : '') },
        h('div', { class: 'prov-head' },
          h('div', { class: 'prov-title' }, h('b', { text: ()=>tr(p.name) }), h('span', { class: 'tag', text: ()=>tr(window.ProviderUsable.protocolLabel(p.protocol)) })),
          h('div', { class: 'prov-actions' },
            h('button', { class: 'chip-btn', text: ()=>(tr("测试")), onclick: async () => {
              bindUI(status,"textContent",()=>(tr("连接中…")));
              status.className = 'prov-status';
              let r;
              try { r = await window.api.listModels(p); }
              catch (error) { r = { ok: false, error: error.message || String(error) }; }
              bindUI(status,"textContent",()=>(r.ok ? tr("连接正常 · {0} 个模型",{0:(r.models.length)}) + (r.toolSupport === true ? tr(" · 支持工具调用 ✓") : r.toolSupport === false ? tr(" · 支持工具调用 ✗（给 Claude 用可能答非所问）") : '') : tr("失败：") + messageUI(r.error)));
              status.className = 'prov-status ' + (r.ok ? 'ok' : 'err');
            } }),
            h('button', { class: 'chip-btn', text: ()=>(tr("获取模型")), onclick: () => pickRemoteModels(p.id) }),
            h('button', { class: 'chip-btn', text: ()=>(tr("编辑")), onclick: () => editProvider(pi) }),
            sw(p.enabled !== false, (v) => { p.enabled = v; return save().then(draw); })
          )
        ),
        h('div', { class: 'prov-meta' }, h('span', { text: ()=>(p.baseUrl) }), h('span', { text: ()=>(tr("密钥 ") + mask(p.apiKey)) }), status),
        models,
        h('div', { class: 'add-model' }, addId, addKind, h('button', { class: 'chip-btn', text: ()=>(tr("添加")), onclick: addModel }))
      );
    };

    const importLocal = async () => {
      const found = await window.api.detectProviders();
      if (!found.length) return toast(()=>(tr("本机没有找到可导入的配置")));
      let added = 0;
      for (const f of found) {
        if (hs.providers.some((p) => p.baseUrl === f.baseUrl)) continue;
        hs.providers.push(f);
        added++;
      }
      await save();
      draw();
      toast(()=>(added ? tr("已导入 {0} 个服务：{1}",{0:(added),1:(found.map((f) => f.name).join('、'))}) : tr("这些服务已经导入过了")));
    };

    const pickRemoteModels = async (providerId) => {
      const p=hs.providers.find(item=>item.id===providerId);
      if(!p)return;
      toast(()=>(tr("正在获取模型列表…")));
      const r = await window.api.listModels(p);
      if (!r.ok && !r.models?.length) return toast(()=>(tr("获取失败：") + messageUI(r.error)));
      if(!hs.providers.some(item=>item.id===providerId))return;
      const have = new Set((p.models || []).map((m) => m.id));
      const list = h('div', { class: 'remote-models' });
      const picks = new Map();
      for (const m of r.models) {
        const cb = h('input', { type: 'checkbox', checked: have.has(m.id) });
        const kind = h('select', { class: 'select small' }, ...Object.entries(KIND_LABEL).map(([k, v]) => h('option', { value: k, text: ()=>tr(v), selected: k === m.kind })));
        picks.set(m.id, { cb, kind });
        list.append(h('label', { class: 'rm-row' }, cb, h('span', { class: 'mono', text: ()=>(m.id) }), kind));
      }
      const close = openModal(()=>(tr("{0} 的模型",{0:(p.name)})), h('div', null, !r.ok?h('p',{role:'alert',text:()=>tr('连接尚未验证：{0}',{0:messageUI(r.error)})}):null, r.notice?h('p',{text:()=>messageUI(r.notice)}):null, list,
        h('div', { class: 'modal-foot' },
          h('button', { class: 'btn', text: ()=>(tr("取消")), onclick: () => close() }),
          h('button', { class: 'btn primary', text: ()=>(tr("保存")), onclick: async () => {
            const current=hs.providers.find(item=>item.id===providerId);
            if(!current)throw Error('模型服务已移除，请重新打开协作中心');
            const keep = (current.models || []).filter((m) => !picks.has(m.id));
            for (const [id, { cb, kind }] of picks) {
              if (!cb.checked) continue;
              const old = (current.models || []).find((m) => m.id === id);
              keep.push({ ...(old || { note: '', enabled: true }), id, kind: kind.value });
            }
            current.models = keep;
            await save();
            close();
            draw();
          } })
        )), { width: 560 });
    };

    const editProvider = (pi) => {
      const p = pi == null ? { id: 'p-' + uid(), name: '', protocol: 'openai', baseUrl: '', apiKey: '', videoApi: 'agnes', models: [], enabled: true } : { ...hs.providers[pi] };
      const name = h('input', { class: 'text-input', value: p.name, placeholder: ()=>(tr("例如 Agnes AI")) });
      const proto = h('select', { class: 'select' }, ...Object.entries(window.ProviderUsable.PROTOCOL_LABELS).map(([value,text])=>h('option',{value,text:()=>tr(text),selected:(p.protocol||'openai')===value})));
      const base = h('input', { class: 'text-input', value: p.baseUrl, placeholder: ()=>('https://…/v1') });
      const deployment = h('input', { class: 'text-input', value: p.azureDeployment || '', placeholder: ()=>(tr("Azure 部署名")) });
      const apiVersion = h('input', { class: 'text-input', value: p.apiVersion || '2024-10-21', placeholder: ()=>(tr("YYYY-MM-DD 或 YYYY-MM-DD-preview")) });
      const key = h('input', { class: 'text-input', type: 'password', value: p.apiKey, placeholder: ()=>('API Key') });
      const video = h('select', { class: 'select' }, h('option', { value: 'agnes', text: ()=>(tr("Agnes 格式（/v1/videos）")), selected: p.videoApi !== 'ark' }), h('option', { value: 'ark', text: ()=>(tr("火山方舟格式（Seedance）")), selected: p.videoApi === 'ark' }));
      const selectValue = (options, value, defaultLabel = tr('自动识别')) => {
        const list = [...options];
        if (value && !list.some(([id]) => id === value)) list.push([value, value]);
        return h('select', { class: 'select' }, h('option', { value: '', text: ()=>tr(defaultLabel), selected: !value }), ...list.map(([id, text]) => h('option', { value: id, text:()=>tr(text), selected: value === id })));
      };
      const region = selectValue(Object.entries(REGION_LABELS), p.region);
      const plan = selectValue(Object.entries(PLAN_LABELS), p.plan);
      const adapters = new Map([['auto', '自动识别（根据服务地址）'], ['unsupported', '不查询']]);
      for (const preset of providerPresets) if (preset.quotaAdapter && !adapters.has(preset.quotaAdapter)) adapters.set(preset.quotaAdapter, [preset.vendorName || preset.name, REGION_LABELS[preset.region], PLAN_LABELS[preset.plan]].filter(Boolean).join(' · '));
      const adapter = selectValue([...adapters], p.quotaAdapter || 'auto');
      const consoleUrl = h('input', { class: 'text-input', value: p.consoleUrl || '', placeholder: ()=>('https://…') });
      const auth = selectValue([['auth-token', 'ANTHROPIC_AUTH_TOKEN'], ['api-key', 'ANTHROPIC_API_KEY']], p.anthropicAuth, "跟随默认鉴权");
      const quotaKey = h('input', { class: 'text-input', type: 'password', autocomplete: 'off', value: p.quotaApiKey || '', placeholder: ()=>(tr("留空则使用服务的 API Key")) });
      const accessId = h('input', { class: 'text-input', autocomplete: 'off', value: p.balanceAuth?.accessKeyId || '', placeholder: ()=>('AccessKey ID') });
      const accessSecret = h('input', { class: 'text-input', type: 'password', autocomplete: 'off', value: p.balanceAuth?.secretAccessKey || '', placeholder: ()=>('Secret AccessKey') });
      const vendor = selectValue([...new Map(providerPresets.map((pr) => [pr.vendorId || pr.id, pr.vendorName || pr.name]))], '', "手动填写");
      const presetRegion = selectValue(Object.entries(REGION_LABELS), '', "选择地区");
      const presetPlan = selectValue([], '', "选择方案");
      const applyPreset = (preset) => {
        name.value = preset.name; proto.value = preset.protocol; base.value = preset.baseUrl;
        updateProtocolFields();
        region.value = preset.region || ''; plan.value = preset.plan || ''; adapter.value = preset.quotaAdapter || 'auto';
        consoleUrl.value = preset.consoleUrl || ''; auth.value = preset.anthropicAuth || '';
        p.models = structuredClone(preset.models || []);
        p.vendorId = preset.vendorId; p.presetId = preset.id;
        if (preset.videoApi) video.value = preset.videoApi;
        key.value = ''; quotaKey.value = ''; accessId.value = ''; accessSecret.value = '';
        vendor.value = preset.vendorId || preset.id; presetRegion.value = preset.region || '';
        drawPresetPlans(preset.id);
        key.focus();
      };
      const drawPresetPlans = (selected = '') => {
        const matching = providerPresets.filter((pr) => (pr.vendorId || pr.id) === vendor.value && (!presetRegion.value || pr.region === presetRegion.value));
        presetPlan.replaceChildren(h('option', { value: '', text: ()=>(tr("选择方案")) }), ...matching.map((pr) => h('option', { value: pr.id, text: ()=>([tr(REGION_LABELS[pr.region]), tr(PLAN_LABELS[pr.plan]), pr.name].filter(Boolean).join(' · ')), selected: pr.id === selected })));
      };
      listen(vendor, 'change', () => drawPresetPlans());
      listen(presetRegion, 'change', () => drawPresetPlans());
      listen(presetPlan, 'change', () => { const selected = providerPresets.find((pr) => pr.id === presetPlan.value); if (selected) applyPreset(selected); });
      const presets = h('div', { class: 'provider-preset-controls' }, vendor, presetRegion, presetPlan,
        h('button', { class: 'btn provider-directory-entry', text: ()=>(tr("浏览模型厂商")), onclick: () => openProviderDirectory(providerPresets, applyPreset) }));
      const field = (label, el, hint) => h('label', { class: 'field' }, h('span', { text: ()=>tr(label) }), el, hint ? h('em', { text: ()=>(hint) }) : null);
      const azureFields=h('div', null, field(()=>(tr("Azure 部署名")), deployment, ()=>(tr("调用此部署，而非模型展示名"))), field('Azure api-version', apiVersion, ()=>(tr("请按部署支持的版本填写"))));
      const updateProtocolFields=()=>{azureFields.hidden=proto.value!=='azure-openai';};
      listen(proto,'change',updateProtocolFields);updateProtocolFields();
      const close = openModal(()=>(pi == null ? tr("添加模型服务") : tr("编辑 ") + p.name), h('div', null,
        ()=>(pi == null ? field(()=>(tr("快速选择")), presets) : null),
        field(()=>(tr("名称")), name),
        field(()=>(tr("地区")), region),
        field(()=>(tr("计费方式")), plan),
        field(()=>(tr("接口协议")), proto, ()=>(tr("选择官方预设时优先使用厂商支持的 Claude 协议"))),
        field('Base URL', base, ()=>(tr("Gemini 填 https://generativelanguage.googleapis.com/v1beta；Responses 填 https://api.openai.com/v1；Azure 填资源根地址 https://资源名.openai.azure.com"))),
        azureFields,
        field('API Key', key, ()=>(tr("本机或局域网模型可留空；公网服务需要密钥。仅保存在本机的私有配置中。"))),
        field(()=>(tr("Claude 协议鉴权")), auth),
        field(()=>(tr("额度查询方式")), adapter),
        field(()=>(tr("控制台地址")), consoleUrl, ()=>(tr("仅支持已核实的官方 HTTPS 地址"))),
        field(()=>(tr("额度查询专用 Key（可选）")), quotaKey, ()=>(tr("只有厂商需要独立额度密钥时填写，例如 OpenRouter 管理密钥"))),
        h('details', { class: 'quota-credentials' }, h('summary', { text: ()=>(tr("余额查询密钥（可选）")) }),
          h('p', { class: 'hint', text: ()=>(tr("仅在厂商需要云账户密钥时填写。请使用只授予余额/账单查看权限的 RAM/IAM/CAM 子账号，详见交付报告。不要使用主账号密钥。")) }),
          field('AccessKey ID', accessId), field('Secret AccessKey', accessSecret)),
        field(()=>(tr("视频接口格式")), video, ()=>(tr("只在这个服务有视频模型时用到"))),
        h('div', { class: 'modal-foot' },
          pi != null ? h('button', { class: 'btn danger', text: ()=>(tr("删除")), style: { marginRight: 'auto' }, onclick: async () => {
            if (!(await confirmDialog(()=>(tr("删除服务")), ()=>(tr("确定删除「{0}」吗？",{0:(p.name)})), ()=>(tr("删除")), true))) return;
            hs.providers.splice(pi, 1);
            await save();
            close();
            draw();
          } }) : null,
          h('button', { class: 'btn', text: ()=>(tr("取消")), onclick: () => close() }),
          h('button', { class: 'btn primary', text: ()=>(tr("保存")), onclick: async () => {
            if (!name.value.trim() || !base.value.trim()) return toast(()=>(tr("名称和 Base URL 都要填")));
            if (!/^https?:\/\//i.test(base.value.trim()) || !window.ProviderUsable.httpAllowed(base.value.trim())) return toast(()=>(tr("公网地址必须用 HTTPS，本机或局域网可使用 HTTP")));
            if (!window.ProviderUsable.providerUsable({baseUrl:base.value.trim(),apiKey:key.value.trim()})) return toast(()=>(tr("公网模型需要 API Key，本机或局域网模型可留空")));
            if (consoleUrl.value.trim() && !officialUrl(consoleUrl.value.trim())) return toast(()=>(tr("控制台地址必须是有效的 HTTPS 链接")));
            if(proto.value==='azure-openai'&&(!/^[A-Za-z0-9_-]{1,128}$/.test(deployment.value.trim())||!/^\d{4}-\d{2}-\d{2}(?:-preview)?$/.test(apiVersion.value.trim())))return toast(()=>(tr("请填写有效的 Azure 部署名和 api-version")));
            if(proto.value==='azure-openai'){p.azureDeployment=deployment.value.trim();p.apiVersion=apiVersion.value.trim();}
            Object.assign(p, { name: name.value.trim(), protocol: proto.value, baseUrl: base.value.trim(), apiKey: key.value.trim(), videoApi: video.value, quotaAdapter: adapter.value || 'auto', consoleUrl: consoleUrl.value.trim(), quotaApiKey: quotaKey.value.trim(), balanceAuth: { accessKeyId: accessId.value.trim(), secretAccessKey: accessSecret.value.trim() } });
            if (!p.consoleUrl) delete p.consoleUrl;
            for (const [field, value] of [['region', region.value], ['plan', plan.value], ['anthropicAuth', auth.value]]) { if (value) p[field] = value; else delete p[field]; }
            if (pi == null) hs.providers.push(p);
            else hs.providers[pi] = p;
            await save();
            close();
            draw();
            if (pi == null && !p.models.length) await pickRemoteModels(p.id);
          } })
        )
      ), { width: 560 });
    };

    await draw();
    openModal(()=>(tr("协作中心")), body, { width: 720 });
    if(focusModels)body.querySelector('.prov-list')?.closest('.set-group')?.scrollIntoView({block:'start'});
  }

  // 20.2：添加/编辑自定义命令行助手。参数模板每行一个参数，占位符 {task}/{cwd}/{model}
  // 只能单独占一行；启动一律 spawn 数组、不经 shell；环境变量不允许带密钥字样。
  async function customAgentDialog(entry) {
    const isNew = !entry;
    const cur = entry || { id: '', name: '', command: '', args: [], readOnlyArgs: [], models: [], timeoutMin: 20, env: {}, output: 'text', npmPackage: '', enabled: true };
    const name = h('input', { class: 'text-input', value: cur.name, placeholder: ()=>(tr("例如 我的 gpt 客户端")) });
    const command = h('input', { class: 'text-input', value: cur.command, placeholder: ()=>(tr("绝对路径，或 PATH 里的命令名（如 dsh）")), style: { fontFamily: 'var(--mono, monospace)' } });
    const args = h('textarea', { class: 'text-input', rows: 4, placeholder: ()=>(tr("每行一个参数，支持整行占位符 {task} {cwd} {model}")) });
    args.value = (cur.args || []).join('\n');
    const readOnlyArgs = h('textarea', { class: 'text-input', rows: 2, placeholder: ()=>(tr("可选。不填就不支持只读派活")) });
    readOnlyArgs.value = (cur.readOnlyArgs || []).join('\n');
    const models = h('input', { class: 'text-input', value: (cur.models || []).join(', '), placeholder: ()=>(tr("可选，用逗号分隔，如 fast,large")) });
    const timeoutMin = h('input', { class: 'text-input', type: 'number', min: '1', max: '240', value: String(cur.timeoutMin || 20) });
    const envBox = h('textarea', { class: 'text-input', rows: 2, placeholder: ()=>(tr("可选。每行一个 名字=值（不能是密钥）")) });
    envBox.value = Object.entries(cur.env || {}).map(([k, v]) => `${k}=${v}`).join('\n');
    const npmPackage = h('input', { class: 'text-input', value: cur.npmPackage || '', placeholder: ()=>(tr("可选。填了就提供「一键安装」，如 @scope/some-cli")) });
    const output = h('select', { class: 'select' },
      h('option', { value: 'text', text: ()=>(tr("纯文本 stdout")), selected: cur.output !== 'json-lines' }),
      h('option', { value: 'json-lines', text: ()=>(tr("每行 JSON，取最后一个 type=final 的 text")), selected: cur.output === 'json-lines' }));
    const lines = (node) => String(node.value || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const testResult = h('div', { class: 'prov-status', style: { margin: '4px 0' } });
    const testBtn = h('button', { class: 'chip-btn', text: ()=>(tr("测试命令能否运行")), onclick: async () => {
      bindUI(testResult,"textContent",()=>(tr("检查中…"))); testResult.className = 'prov-status';
      const r = await window.api.customAgentTest(command.value.trim()).catch((error) => ({ ok: false, error: error.message }));
      bindUI(testResult,"textContent",()=>(r.ok ? tr("✓ 找到命令：") + r.path : '✗ ' + (messageUI(r.error) || tr("没有找到"))));
      testResult.className = 'prov-status ' + (r.ok ? 'ok' : 'err');
    } });
    const body = h('div', null,
      h('p', { class: 'hint', style: { margin: '0 0 10px' }, text: ()=>(tr("命令会以数组参数直接启动（不经过 shell），在派活的对话工作区里运行。")) }),
      fieldRow('名称', name), fieldRow('命令', command, testBtn), testResult,
      fieldRow('参数模板', args), fieldRow('只读参数模板', readOnlyArgs),
      fieldRow('可选模型', models), fieldRow('超时（分钟）', timeoutMin),
      fieldRow('附加环境变量', envBox), fieldRow('npm 包名（可选）', npmPackage),
      fieldRow('输出方式', output),
      h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '14px' } },
        h('button', { class: 'btn', text: ()=>(tr("取消")), onclick: () => close() }),
        h('button', { class: 'btn primary', text: ()=>(isNew ? tr("添加") : tr("保存")), onclick: async () => {
          const envObject = {};
          for (const line of lines(envBox)) {
            const eq = line.indexOf('=');
            if (eq <= 0) return reportError(new Error('环境变量每行必须是 名字=值：' + line));
            envObject[line.slice(0, eq).trim()] = line.slice(eq + 1);
          }
          const payload = {
            id: cur.id || 'custom-' + crypto.randomUUID(),
            name: name.value.trim(),
            command: command.value.trim(),
            args: lines(args),
            ...(lines(readOnlyArgs).length ? { readOnlyArgs: lines(readOnlyArgs) } : {}),
            ...(models.value.trim() ? { models: models.value.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
            timeoutMin: Number(timeoutMin.value) || 20,
            ...(Object.keys(envObject).length ? { env: envObject } : {}),
            output: output.value,
            ...(npmPackage.value.trim() ? { npmPackage: npmPackage.value.trim() } : {}),
          };
          try {
            await window.api.customAgents({ operation: isNew ? 'add' : 'update', entry: payload });
            hs = await window.api.getHelpers();
            close();
            draw();
          } catch (error) { reportError(error); }
        } })
      )
    );
    const close = openModal(()=>(isNew ? tr("添加命令行助手") : tr("编辑 ") + (cur.name || tr("命令行助手"))), body, { width: 560 });
    setTimeout(() => name.focus(), 50);
  }
  function fieldRow(label, node, extra) {
    return h('div', { class: 'set-row', style: { gridTemplateColumns: '110px 1fr' } },
      h('div', { class: 'lbl' }, h('b', { text: ()=>tr(label) })),
      extra ? h('div', null, node, extra) : node);
  }

  // ================= 插件与扩展 =================
  const libraryError = (error) => {
    const code = error?.message || '';
    if (code === 'LIBRARY_CONFLICT' || error?.code === 'EEXIST') return tr('同名、已修改或链接文件已保留，请自行备份整理后重试。');
    if (code === 'LIBRARY_MANIFEST') return tr('安装清单无法核验，已保留所有文件；请恢复清单后重试。');
    return tr('无法更新专家和技能，请检查配置目录权限与磁盘空间后重试。');
  };
  async function refreshExpertLibrary() {
    const result = await window.api.getExpertLibrary();
    if (!Array.isArray(result)) throw new Error(libraryError(new Error(result?.code)));
    state.expertLibrary = result;
  }
  async function openExpertLibrary() {
    await refreshExpertLibrary();
    const body = h('div', { class: 'expert-library' });
    const search = h('input', { type: 'search', class: 'set-input', 'data-library-search': true, placeholder: () => tr('搜索名称、用途或关键词'), 'aria-label': () => tr('搜索专家和技能') });
    const categories = [...new Set(state.expertLibrary.map(item => item.category))];
    const category = h('select', { class: 'set-input', 'data-library-category': true, 'aria-label': () => tr('专家和技能分类') },
      h('option', { value: '', text: () => tr('全部分类') }), categories.map(value => h('option', { value, text: () => tr(value) })));
    const kind = h('select', { class: 'set-input', 'aria-label': () => tr('内容类型') },
      h('option', { value: '', text: () => tr('全部类型') }), h('option', { value: 'expert', text: () => tr('专家') }), h('option', { value: 'skill', text: () => tr('技能') }));
    const list = h('div', { class: 'library-list' });
    const error = h('p', { class: 'library-error', role: 'alert' });
    let busy = false;
    const disclaimer = (item) => item.category === '投资分析' ? tr('仅供研究和教育，不构成投资建议。') : item.category === '法律' ? tr('法律信息不替代执业律师；具体案件请咨询律师。') : '';
    function details(item) {
      const content = h('div', { class: 'library-detail' },
        h('p', { text: () => tr(item.description) }),
        h('p', { class: 'library-warning', text: () => disclaimer(item) }),
        h('p', { text: () => tr('原创提示词以中文编写，可按用户指定语言输出。') }),
        h('code', { text: item.id }),
        h('pre', { 'data-library-preview': true, text: item.content }));
      openModal(() => tr(item.title), content, { width: 760 });
    }
    function draw() {
      list.replaceChildren();
      const query = search.value.trim().toLocaleLowerCase();
      const filtered = state.expertLibrary.filter(item => (!category.value || category.value === item.category) && (!kind.value || kind.value === item.kind) &&
        (!query || [item.id, item.title, item.titleEn, item.description, item.descriptionEn, tr(item.category)].join(' ').toLocaleLowerCase().includes(query)));
      if (!filtered.length) list.append(h('p', { text: () => tr('没有匹配的专家或技能，请换个关键词。') }));
      for (const item of filtered) {
        const status = () => tr(item.status === 'enabled' ? '已启用' : item.status === 'conflict' ? '文件冲突，已保留' : '未启用');
        const toggle = h('button', { class: 'chip-btn', disabled: busy || item.status === 'conflict', text: () => tr(item.status === 'enabled' ? '停用' : '启用'), onclick: async () => {
          if (busy) return;
          busy = true; error.textContent = ''; draw();
          try {
            const result = await window.api.setExpertLibrary({ id: item.id, enabled: item.status !== 'enabled' });
            if (result?.ok === false) throw new Error(result.code);
            await refreshExpertLibrary();
          } catch (failure) {
            bindUI(error, 'textContent', () => libraryError(failure));
            // The file may have appeared or changed since this page was opened.
            await refreshExpertLibrary().catch(() => {});
          }
          finally { busy = false; draw(); }
        } });
        list.append(h('article', { class: 'set-card library-card', 'data-library-id': item.id },
          h('div', { class: 'library-summary' },
            h('div', { class: 'library-heading' }, h('h3', { text: () => tr(item.title) }), h('span', { class: 'tag', text: status })),
            h('p', { class: 'library-meta', text: () => tr(item.category) + ' · ' + tr(item.kind === 'expert' ? '专家' : '技能') }),
            h('p', { text: () => tr(item.description) }),
            h('p', { class: 'library-warning', text: () => disclaimer(item) })),
          h('div', { class: 'library-controls' }, h('button', { class: 'chip-btn', text: () => tr('查看说明'), onclick: () => details(item) }), toggle)));
      }
    }
    listen(search, 'input', draw); listen(category, 'change', draw); listen(kind, 'change', draw);
    const onLanguage = () => draw();
    window.addEventListener('ui-language-changed', onLanguage);
    body.append(h('p', { class: 'library-intro', text: () => tr('原创专家与技能，按需启用。启用后请新建对话，输入 @ 选用，也可让 Claude 自动选择。') }),
      h('p', { class: 'library-meta', text: () => tr('专家使用原生子代理，技能使用原生 Skills；沿用当前模型，不额外开通服务。') }),
      h('div', { class: 'library-filters' }, search, category, kind), error, list);
    draw(); openModal(() => tr('专家·技能'), body, { width: 850, onClose: () => window.removeEventListener('ui-language-changed', onLanguage) });
  }

  async function openExtensions() {
    let hs = await window.api.getHelpers();
    let savedHs = structuredClone(hs);
    let official = await window.api.getOfficialMcp();
    const probeResults = new Map();
    const probeMessage = (result) => {
      if (result.ok) return tr('连接正常，可用工具：{0}', { 0: result.tools.join('、') });
      const errors = {
        MCP_PROVIDER: '服务商已停用或不支持此 MCP，请重新打开页面。', MCP_KEY: '请先配置此服务所需的 MCP 密钥。',
        MCP_CODE: '请填写官方 MCP 广场提供的 mcpCode。', MCP_BUSY: '连接测试正在进行，请稍后重试。',
        MCP_RUNTIME: '无法启动 MCP，请按官方文档检查 Node.js、uvx 和 Python。', MCP_TIMEOUT: '连接超时，请检查网络或稍后重试。',
        MCP_NETWORK: '网络连接失败，请检查网络；服务重定向也会被拒绝。', MCP_ADDRESS: 'MCP 地址无效，请检查官方配置。',
        MCP_PROTOCOL: '服务返回的 MCP 协议或工具列表无效。', MCP_REMOTE: 'MCP 服务拒绝请求，请检查密钥、套餐和开通状态。',
        MCP_EMPTY: '服务已连接，但没有可用工具，请检查服务是否已开通。', MCP_SIZE: 'MCP 返回内容过大或分页过多。',
      };
      if (result.code === 'MCP_HTTP') return tr('连接失败（HTTP {0}），请检查密钥、套餐、额度和服务开通状态。', { 0: result.status });
      return tr(errors[result.code] || 'MCP 连接测试失败，请稍后重试。');
    };
    const saveOfficial = async (item, patch) => {
      const entries = [...(hs.officialMcp || [])];
      const index = entries.findIndex(b => b.providerId === item.providerId && b.serviceId === item.serviceId);
      const entry = { providerId: item.providerId, serviceId: item.serviceId, enabled: item.enabled, ...(entries[index] || {}), ...patch };
      if (entry.serviceId.startsWith('aliyun-market') && patch.mcpCode) entry.serviceId = 'aliyun-market:' + patch.mcpCode;
      if (index < 0) entries.push(entry); else entries[index] = entry;
      hs.officialMcp = entries;
      await save();
      probeResults.delete(item.providerId + ':' + item.serviceId);
      official = await window.api.getOfficialMcp();
      draw();
    };
    const drawOfficial = () => {
      const list = h('div', { class: 'set-card' });
      for (const item of official) {
        const identity = item.providerId + ':' + item.serviceId;
        const incomplete = item.needsKey || (item.requiresCode && !item.mcpCode) || (item.requiresAccessKey && !item.hasAccessKey) || (item.requiresEndpoint && !item.endpoint);
        const result = h('div', { class: 'hint', role: 'status', text: () => probeResults.has(identity) ? probeMessage(probeResults.get(identity)) : '' });
        const enabled = h('input', { type: 'checkbox', checked: item.enabled, disabled: incomplete && !item.enabled, 'aria-label': () => tr('启用 {0}', { 0: tr(item.name) }) });
        listen(enabled, 'click', async () => {
          enabled.disabled = true;
          try { await saveOfficial(item, { enabled: enabled.checked }); }
          catch { enabled.checked = item.enabled; enabled.disabled = false; toast(() => tr('MCP 配置保存失败，请重新打开页面后重试。')); }
        });
        const code = item.requiresCode ? h('input', { class: 'text-input', type: 'text', value: item.mcpCode, placeholder: () => tr('从官方广场复制 mcpCode') }) : null;
        const key = h('input', { class: 'text-input', type: 'password', autocomplete: 'new-password', placeholder: () => tr(item.hasSeparateKey ? '已保存专用密钥；留空保留' : item.canReuseKey ? '留空复用服务商密钥' : '填写此 MCP 的专用密钥') });
        const accessKey = item.requiresAccessKey ? h('input', { class: 'text-input', type: 'password', autocomplete: 'new-password', placeholder: () => tr('Access Key ID（留空保留）') }) : null;
        const endpoint = item.requiresEndpoint ? h('input', { class: 'text-input', type: 'url', value: item.endpoint, placeholder: () => tr('官方控制台中的实例 HTTPS 地址') }) : null;
        const settings = h('details', { open: incomplete },
          h('summary', { text: () => tr('MCP 配置') }),
          accessKey ? h('label', { class: 'field' }, h('span', { text: () => tr('Access Key ID') }), accessKey) : null,
          endpoint ? h('label', { class: 'field' }, h('span', { text: () => tr('实例地址') }), endpoint) : null,
          code ? h('label', { class: 'field' }, h('span', { text: () => tr('服务 mcpCode') }), code) : null,
          h('label', { class: 'field' }, h('span', { text: () => tr(item.requiresAccessKey ? 'Secret Access Key（SK）' : item.canReuseKey ? '专用密钥（可选）' : '专用密钥（必填）') }), key),
          h('button', { class: 'chip-btn', text: () => tr('保存配置'), onclick: async () => {
            const patch = { ...(accessKey?.value.trim() ? { accessKeyId: accessKey.value.trim() } : {}), ...(endpoint ? { endpoint: endpoint.value.trim() } : {}), ...(code ? { mcpCode: code.value.trim() } : {}), ...(key.value.trim() ? { apiKey: key.value.trim() } : {}) };
            if (code && !/^[A-Za-z0-9_-]{1,120}$/.test(patch.mcpCode)) return toast(() => tr('请填写官方 MCP 广场提供的 mcpCode。'));
            try { await saveOfficial(item, patch); } catch { toast(() => tr('MCP 配置保存失败，请重新打开页面后重试。')); }
          } }),
          item.hasSeparateKey ? h('button', { class: 'chip-btn', text: () => tr('清除专用密钥'), onclick: async () => {
            try { await saveOfficial(item, { apiKey: '', accessKeyId: '', enabled: false }); } catch { toast(() => tr('MCP 配置保存失败，请重新打开页面后重试。')); }
          } }) : null
        );
        const test = h('button', { class: 'chip-btn', text: () => tr('测试连接'), disabled: incomplete, onclick: async () => {
          test.disabled = true;
          result.textContent = tr('正在测试连接…');
          try { probeResults.set(identity, await window.api.testOfficialMcp({ providerId: item.providerId, serviceId: item.serviceId })); }
          catch { probeResults.set(identity, { ok: false, code: 'MCP_NETWORK' }); }
          result.textContent = probeMessage(probeResults.get(identity));
          test.disabled = false;
        } });
        list.append(h('div', { class: 'ext-card', 'data-official-mcp': item.serviceId },
          h('span', { class: 'ext-icon', html: I.tool }),
          h('div', { class: 'ext-body' }, h('b', { text: () => tr(item.name) }), h('span', { text: item.providerName + (item.mcpCode ? ' · ' + item.mcpCode : '') }),
            h('span', { text: () => tr(item.desc) }), h('span', { class: 'hint', text: () => tr(item.notice) }),
            h('div', { class: 'ext-actions' }, test, h('button', { class: 'chip-btn', text: () => tr('官方文档'), onclick: () => window.api.open(item.docs) })),
            settings, result), h('label', { title: () => tr('启用 {0}', { 0: tr(item.name) }) }, enabled)));
      }
      if (!official.length) list.append(h('div', { class: 'conv-empty', text: () => tr('添加支持的国内服务商后，这里会显示有官方来源的 MCP。') }));
      return h('div', { class: 'set-group' }, h('h3', { text: () => tr('国产模型官方 MCP（新对话生效）') }),
        h('div', { class: 'hint', text: () => tr('复用协作中心的密钥；需要独立开通或专用密钥的服务请先配置。测试只列出工具，不执行工具。') }), list);
    };
    const body = h('div', { class: 'collab' });
    const save = async () => {
      try { hs = await window.api.saveHelpers(hs); savedHs = structuredClone(hs); }
      catch (error) { hs = structuredClone(savedHs); if (body.isConnected) draw(); throw error; }
      state.helpers = hs;
    };
    const sw = (on, onPick) => {
      const s = h('button', { class: 'switch' + (on ? ' on' : '') });
      listen(s, 'click', async () => {
        const next = !s.classList.contains('on');
        s.disabled = true;
        try { await onPick(next); s.classList.toggle('on', next); }
        finally { s.disabled = false; }
      });
      return s;
    };
    const BUILTIN = [
      { id: 'window', name: '后台窗口控制', desc: '选择一个应用窗口，读取控件、点击按钮、填写文本并复查结果。需要辅助功能权限；单窗口截图需要 macOS 14 或更高版本及屏幕录制权限。', perms: true },
      { id: 'computer', name: '电脑控制', desc: '截屏、移动和点击鼠标、键盘输入、滚动，像人一样操作这台 Mac。对话里输入 @电脑控制 就能用。', perms: true },
      { id: 'mac', name: 'Mac 自动化', desc: '用 AppleScript 直接控制各种 App：备忘录、日历、提醒事项、Finder、Safari、音乐、系统设置…（@Mac自动化）', perms: true },
      { id: 'browser', name: '浏览器控制', desc: '同时支持「内置浏览器」（不用开 Google Chrome 就能直接控制）和外部 Google Chrome，可按需要切换控制模式。（@浏览器控制）' },
    ];
    const draw = () => {
      body.innerHTML = '';
      const card = h('div', { class: 'set-card' });
      for (const b of BUILTIN) {
        const modeSelect = b.id === 'browser' ? h('select', {
          class: 'select',
          style: { width: 'auto', minWidth: '210px' },
          'aria-label': () => tr('浏览器控制模式'),
          onchange: async (e) => {
            await setConfig({ browserControlMode: e.target.value });
            toast(() => tr('浏览器模式已保存，新对话生效'));
          },
        },
          h('option', { value: 'both', text: () => tr('双模式：内置浏览器 + 外部 Chrome') }),
          h('option', { value: 'builtin', text: () => tr('仅内置浏览器（不开外部 Chrome）') }),
          h('option', { value: 'chrome', text: () => tr('仅外部 Chrome') })
        ) : null;
        if (modeSelect) modeSelect.value = cfg().browserControlMode || 'both';
        card.append(
          h('div', { class: 'ext-card' },
            h('span', { class: 'ext-icon', html: I[EXT_ICON[b.id]] }),
            h('div', { class: 'ext-body' }, h('b', { text: ()=>tr(b.name) }), h('span', { text: ()=>tr(b.desc) }),
              b.id === 'browser' ? h('div', { class: 'ext-actions' },
                modeSelect,
                h('button', { class: 'chip-btn', text: () => tr('打开内置浏览器'), onclick: () => window.api.openBuiltinBrowser?.().catch(reportError) })
              ) : null,
              b.perms ? h('div', { class: 'ext-actions' },
                h('button', { class: 'chip-btn', text: ()=>(tr("打开「辅助功能」权限")), onclick: () => window.api.openPrivacy('Privacy_Accessibility') }),
                ['computer', 'window'].includes(b.id) ? h('button', { class: 'chip-btn', text: ()=>(tr("打开「屏幕录制」权限")), onclick: () => window.api.openPrivacy('Privacy_ScreenCapture') }) : null,
                b.id === 'mac' ? h('button', { class: 'chip-btn', text: ()=>(tr("打开「自动化」权限")), onclick: () => window.api.openPrivacy('Privacy_Automation') }) : null
              ) : null
            ),
            sw(!!(b.id === 'window' ? (hs.extensions?.window ?? hs.extensions?.computer) : hs.extensions?.[b.id]), (v) => {
              const previous = hs.extensions || {};
              hs.extensions = { ...previous, window: previous.window ?? !!previous.computer, [b.id]: v };
              return save();
            })
          )
        );
      }
      body.append(h('div', { class: 'set-group' }, h('h3', { text: ()=>(tr("内置扩展（新对话生效）")) }), h('div', { class: 'hint', style: { margin: '0 0 8px' }, text: ()=>(tr("打开后 Claude 会在需要时自动调用，不用你操心；想指定时在对话里输入 @扩展名。")) }), card,
        h('div', { class: 'hint', text: ()=>(tr("第一次使用电脑控制时，macOS 会要求给「桃桃的螃蟹」开启辅助功能和屏幕录制权限。开启后重启一下 App。用的时候按 Esc 可以随时让它停下。")) })));

      body.append(drawOfficial());

      // 自定义 MCP
      const list = h('div', { class: 'set-card' });
      if (!(hs.customMcp || []).length) list.append(h('div', { class: 'conv-empty', text: ()=>(tr("还没有自定义 MCP 服务")) }));
      (hs.customMcp || []).forEach((c, i) => {
        list.append(h('div', { class: 'ext-card' },
          h('span', { class: 'ext-icon', html: I.tool }),
          h('div', { class: 'ext-body' }, h('b', { text: ()=>(c.name) }), h('span', { class: 'mono', text: ()=>(c.type === 'http' ? c.url : [c.command, ...(c.args || [])].join(' ')) }),
            h('div', { class: 'ext-actions' }, h('button', { class: 'chip-btn', text: ()=>(tr("删除")), onclick: async () => {
              if (!(await confirmDialog(()=>(tr("删除 MCP 服务")), ()=>(tr("确定删除「{0}」吗？",{0:(c.name)})), ()=>(tr("删除")), true))) return;
              hs.customMcp.splice(i, 1);
              await save();
              draw();
            } }))),
          sw(c.enabled !== false, (v) => { c.enabled = v; return save(); })
        ));
      });
      body.append(h('div', { class: 'set-group' },
        h('div', { class: 'group-head' }, h('h3', { text: ()=>(tr("自定义 MCP 服务")) }), h('div', { class: 'group-actions' }, h('button', { class: 'btn primary', onclick: addMcp }, h('span', { html: I.plus }), ()=>(tr("添加"))))),
        list));

      // CLI 自带
      const cli = cfg().cliInfo;
      const cloud = (arr, fmt) => h('div', { class: 'chip-cloud' }, ...arr.map(fmt));
      if (cli) {
        body.append(h('div', { class: 'set-group' }, h('h3', { text: ()=>(tr("Claude CLI 自带的技能（{0}）· 输入 @ 选用",{0:((cli.skills || []).length)})) }),
          h('div', { class: 'set-card' }, cloud(cli.skills || [], (s) => h('span', { class: 'mchip', title: ()=>(s) }, ()=>tr((SKILL_CN[s] || [s.replace(/^anthropic-skills:/, '')])[0]))))));
        body.append(h('div', { class: 'set-group' }, h('h3', { text: ()=>(tr("CLI 的 MCP 服务 · 插件 · 子代理")) }),
          h('div', { class: 'set-card' },
            cloud(cli.mcp_servers || [], (s) => h('span', { class: 'mchip' }, h('i', { class: 'dot' + (s.status === 'connected' ? '' : s.status === 'pending' ? ' wait' : ' bad') }), s.name)),
            cloud(cli.plugins || [], (p) => h('span', { class: 'mchip', title: ()=>(p.source) }, ()=>(tr("插件 · ") + p.name.replace(/^cc-plugin-/, '')))),
            cloud(cli.agents || [], (a) => h('span', { class: 'mchip' }, ()=>(tr("子代理 · ") + tr((AGENT_CN[a] || [a])[0]))))
          ),
          h('div', { class: 'hint', text: ()=>(tr("在终端里用 claude mcp add / claude plugin install 安装的东西，也会自动出现在这里，并能用 @ 调用。")) })));
      } else body.append(h('div', { class: 'hint', text: ()=>(tr("发送一条消息后，这里会列出 Claude CLI 自带的技能、插件和 MCP 服务。")) }));
    };

    const addMcp = () => {
      const name = h('input', { class: 'text-input', placeholder: ()=>(tr("例如 高德地图")) });
      const type = h('select', { class: 'select' }, h('option', { value: 'stdio', text: ()=>(tr("本地命令（stdio）")) }), h('option', { value: 'http', text: ()=>(tr("远程地址（HTTP）")) }));
      const cmd = h('input', { class: 'text-input', placeholder: ()=>(tr("例如 npx -y @amap/amap-maps-mcp-server")) });
      const url = h('input', { class: 'text-input', placeholder: ()=>('https://…/mcp') });
      const envs = h('textarea', { class: 'textarea', placeholder: ()=>(tr("环境变量，每行一个：KEY=VALUE")) });
      const cmdField = h('label', { class: 'field' }, h('span', { text: ()=>(tr("启动命令")) }), cmd);
      const urlField = h('label', { class: 'field hidden' }, h('span', { text: ()=>(tr("服务地址")) }), url);
      listen(type, 'change', () => {
        cmdField.classList.toggle('hidden', type.value === 'http');
        urlField.classList.toggle('hidden', type.value !== 'http');
      });
      const close = openModal(()=>(tr("添加 MCP 服务")), h('div', null,
        h('label', { class: 'field' }, h('span', { text: ()=>(tr("名称")) }), name),
        h('label', { class: 'field' }, h('span', { text: ()=>(tr("类型")) }), type),
        cmdField, urlField,
        h('label', { class: 'field' }, h('span', { text: ()=>(tr("环境变量（可选）")) }), envs),
        h('div', { class: 'modal-foot' },
          h('button', { class: 'btn', text: ()=>(tr("取消")), onclick: () => close() }),
          h('button', { class: 'btn primary', text: ()=>(tr("保存")), onclick: async () => {
            const n = name.value.trim();
            if (!n) return toast(()=>(tr("请填写名称")));
            const id = 'mcp-' + (n.replace(/[^\w-]/g, '').toLowerCase() || uid());
            const env = {};
            for (const line of envs.value.split('\n')) {
              const i = line.indexOf('=');
              if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1).trim();
            }
            const parts = cmd.value.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
            const item = type.value === 'http' ? { id, name: n, type: 'http', url: url.value.trim(), enabled: true } : { id, name: n, type: 'stdio', command: (parts[0] || '').replace(/^["']|["']$/g, ''), args: parts.slice(1).map((a) => a.replace(/^["']|["']$/g, '')), env, enabled: true };
            if (item.type === 'stdio' && !item.command) return toast(()=>(tr("请填写启动命令")));
            if (item.type === 'http' && !item.url) return toast(()=>(tr("请填写服务地址")));
            hs.customMcp = [...(hs.customMcp || []), item];
            await save();
            close();
            draw();
          } })
        )), { width: 520 });
    };

    draw();
    openModal(()=>(tr("插件与扩展")), body, { width: 700 });
  }

  function guessKindLocal(id) {
    if (/image|seedream|dall-?e|gpt-image|flux|imagen|cogview/i.test(id)) return 'image';
    if (/video|seedance|veo|sora|kling|hailuo|vidu/i.test(id)) return 'video';
    return 'chat';
  }

  function renderCollabBadge(hs) {
    const n = hs.enabled
      ? hs.providers.filter((p) => p.enabled !== false).reduce((a, p) => a + (p.models || []).filter((m) => m.enabled !== false).length, 0) + Object.values(hs.agents).filter((a) => a.enabled).length
      : 0;
    const b = $('#collab-count');
    bindUI(b,"textContent",()=>(hs.enabled ? (n ? n + tr(" 个助手") : tr("未配置")) : tr("已关闭")));
    b.classList.toggle('on', hs.enabled && n > 0);
  }

  // ================= 定时任务 =================
  const REPEAT = { daily: '每天', weekdays: '工作日', weekly: '每周', hourly: '每小时', once: '只一次' };
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  let schedRedraw = null;
  async function openSchedules() {
    let list = await window.api.listSchedules();
    let savedList = structuredClone(list);
    const body = h('div', { class: 'collab' });
    const save = async () => {
      try { list = await window.api.saveSchedules(list); savedList = structuredClone(list); }
      catch (error) { list = structuredClone(savedList); if (body.isConnected) draw(); throw error; }
    };
    const sw = (on, onPick) => {
      const s = h('button', { class: 'switch' + (on ? ' on' : '') });
      listen(s, 'click', async () => {
        const next = !s.classList.contains('on');
        s.disabled = true;
        try { await onPick(next); s.classList.toggle('on', next); }
        finally { s.disabled = false; }
      });
      return s;
    };
    const when = (t) => (t.repeat === 'hourly' ? tr("每小时第 {0} 分",{0:(t.time.split(':')[1])}) : t.repeat === 'once' ? `${t.date} ${t.time}` : t.repeat === 'weekly' ? `${tr(WEEK[t.weekday ?? 1])} ${t.time}` : `${tr(REPEAT[t.repeat])} ${t.time}`);
    const draw = () => {
      body.innerHTML = '';
      body.append(h('div', { class: 'hint', style: { marginTop: 0 }, text: ()=>(tr("到点后 Claude 会自动开一个新对话执行任务，完成后发通知。App 开着就会按时运行（关掉窗口也会留在菜单栏继续运行）。")) }));
      const card = h('div', { class: 'set-card', style: { marginTop: '12px' } });
      if (!list.length) card.append(h('div', { class: 'conv-empty', text: ()=>(tr("还没有定时任务，点右上角「添加」或用下面的模板。")) }));
      list.forEach((t, i) => {
        card.append(h('div', { class: 'ext-card' },
          h('span', { class: 'ext-icon', html: I.alarm }),
          h('div', { class: 'ext-body' },
            h('b', null, t.name, h('span', { class: 'tag', text: ()=>(when(t)) })),
            h('span', { text: ()=>(t.prompt.slice(0, 120)) }),
            h('span', { text: ()=>(tr("工作区：{0}{1}",{0:(shortPath(t.cwd || workspace())),1:(t.lastRun ? tr(' · 上次运行：') + new Date(t.lastRun).toLocaleString() + (t.lastStatus === 'error' ? tr('（出错）') : '') : '')})) }),
            t.lastStatus === 'interrupted' ? h('span', { text: ()=>(tr("上次被打断，可以手动再运行；不会自动重跑。")) }) : null,
            h('div', { class: 'ext-actions' },
              h('button', { class: 'chip-btn', text: ()=>(tr("立即运行")), onclick: async () => { accepted(await window.api.runSchedule(t.id), tr('定时任务未开始')); toast(()=>(tr("已开始运行「") + t.name + '」')); } }),
              h('button', { class: 'chip-btn', text: ()=>(tr("编辑")), onclick: () => editSchedule(i) }),
              t.lastSessionId ? h('button', { class: 'chip-btn', text: ()=>(tr("查看上次结果")), onclick: () => { closeModal(); openSession(t.lastSessionId, t.name, t.cwd); } }) : null,
              h('button', { class: 'chip-btn', text: ()=>(tr("删除")), onclick: async () => { if (await confirmDialog(()=>(tr("删除定时任务")), ()=>(tr("确定删除「{0}」吗？",{0:(t.name)})), ()=>(tr("删除")), true)) { list.splice(i, 1); await save(); draw(); } } })
            )
          ),
          sw(t.enabled, (v) => { t.enabled = v; return save(); })
        ));
      });
      body.append(h('div', { class: 'set-group' },
        h('div', { class: 'group-head' }, h('h3', { text: ()=>(tr("我的定时任务")) }), h('div', { class: 'group-actions' }, h('button', { class: 'btn primary', onclick: () => editSchedule(null) }, h('span', { html: I.plus }), ()=>(tr("添加"))))),
        card));
      const tpl = [
        { name: '每日工作总结', repeat: 'daily', time: '09:00', prompt: '请总结这个工作区昨天的工作：查看最近 24 小时的 git 提交和改动过的文件，用几句大白话告诉我昨天做了什么、还有什么没做完、今天建议先做什么。' },
        { name: '每周项目体检', repeat: 'weekly', weekday: 1, time: '10:00', prompt: '请给这个项目做一次体检：运行测试，检查依赖有没有明显过期或安全问题，列出最需要处理的 3 件事。' },
        { name: '下班前整理', repeat: 'weekdays', time: '18:00', prompt: '请整理今天这个工作区的改动，提醒我有没有忘记提交的文件，并写一段今天的工作小结。' },
      ];
      body.append(h('div', { class: 'set-group' }, h('h3', { text: ()=>(tr("模板")) }), h('div', { class: 'presets' }, ...tpl.map((t) => h('button', { class: 'chip-btn', text: ()=>('+ ' + tr(t.name)), onclick: () => editSchedule(null, t) })))));
    };
    const editSchedule = (i, tpl) => {
      const t = i == null ? { id: 's-' + uid(), name: '', prompt: '', cwd: workspace(), repeat: 'daily', time: '09:00', weekday: 1, date: new Date().toISOString().slice(0, 10), model: '', permissionMode: '', enabled: true, createdAt: Date.now(), ...(tpl || {}) } : { ...list[i] };
      const name = h('input', { class: 'text-input', value: t.name, placeholder: ()=>(tr("例如 每日工作总结")) });
      const prompt = h('textarea', { class: 'textarea', placeholder: ()=>(tr("让 Claude 做什么")) });
      prompt.value = t.prompt;
      const repeat = h('select', { class: 'select' }, ...Object.entries(REPEAT).map(([k, v]) => h('option', { value: k, text: ()=>tr(v), selected: k === t.repeat })));
      const time = h('input', { class: 'text-input', type: 'time', value: t.time });
      const weekday = h('select', { class: 'select' }, ...WEEK.map((w, d) => h('option', { value: d, text: ()=>(w), selected: d === Number(t.weekday ?? 1) })));
      const date = h('input', { class: 'text-input', type: 'date', value: t.date });
      const permission = h('select', { class: 'select' }, ...[{ id: '', name: '跟随全局设置' }, ...PERMS].map((p) => h('option', { value: p.id, text: ()=>tr(p.name), selected: p.id === (t.permissionMode || '') })));
      const cwdBtn = h('button', { class: 'chip-btn', text: ()=>(shortPath(t.cwd || workspace())) });
      listen(cwdBtn, 'click', () => openMenu(cwdBtn, (cfg().workspaces.length ? cfg().workspaces : [workspace()]).map((w) => ({ label: basename(w), desc: shortPath(w), checked: w === t.cwd, onClick: () => { t.cwd = w; cwdBtn.textContent = shortPath(w); } }))));
      const wdField = h('label', { class: 'field' }, h('span', { text: ()=>(tr("星期")) }), weekday);
      const dateField = h('label', { class: 'field' }, h('span', { text: ()=>(tr("日期")) }), date);
      const sync = () => {
        wdField.classList.toggle('hidden', repeat.value !== 'weekly');
        dateField.classList.toggle('hidden', repeat.value !== 'once');
      };
      listen(repeat, 'change', sync);
      sync();
      const close = openModal(()=>(i == null ? tr("添加定时任务") : tr("编辑定时任务")), h('div', null,
        h('label', { class: 'field' }, h('span', { text: ()=>(tr("名称")) }), name),
        h('label', { class: 'field' }, h('span', { text: ()=>(tr("要做的事")) }), prompt),
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' } }, h('label', { class: 'field' }, h('span', { text: ()=>(tr("重复")) }), repeat), h('label', { class: 'field' }, h('span', { text: ()=>(tr("时间")) }), time)),
        wdField, dateField,
        h('label', { class: 'field' }, h('span', { text: ()=>(tr("工作区")) }), cwdBtn),
        h('label', { class: 'field' }, h('span', { text: ()=>(tr("权限")) }), permission),
        h('div', { class: 'modal-foot' },
          h('button', { class: 'btn', text: ()=>(tr("取消")), onclick: () => close() }),
          h('button', { class: 'btn primary', text: ()=>(tr("保存")), onclick: async () => {
            if (!name.value.trim() || !prompt.value.trim()) return toast(()=>(tr("名称和要做的事都要填")));
            Object.assign(t, { name: name.value.trim(), prompt: prompt.value.trim(), repeat: repeat.value, time: time.value || '09:00', weekday: Number(weekday.value), date: date.value, permissionMode: permission.value });
            if (i == null) {
              t.lastRun = Date.now(); // 从现在开始计时，不立即补跑
              list.push(t);
            } else list[i] = t;
            await save();
            close();
            draw();
          } })
        )), { width: 520 });
    };
    schedRedraw = (l) => {
      list = l; savedList = structuredClone(l);
      if (body.isConnected) draw();
    };
    draw();
    closeModal = openModal(()=>(tr("定时任务")), body, { width: 640 });
  }
  let closeModal = () => {};
  window.api.onSchedUpdated((l) => schedRedraw && schedRedraw(l));
  // 定时任务开始运行：在界面上建一个对话，实时显示过程
  window.api.onSchedStart(({ convKey, title, cwd, prompt, permissionMode }) => {
    const c = makeConv({ key: convKey, title, cwd });
    c.started = true;
    c.permissionMode = permissionMode || c.preferences.permissionMode;
    c.preferences.permissionMode=c.permissionMode;
    c.thread.classList.toggle('hidden', state.active !== c.key);
    c.turn = h('div', { class: 'turn' });
    c.thread.append(c.turn);
    c.turn.append(userMessage(prompt));
    beginRun(c);
    c.unread = true;
    renderSidebar();
  });

  // A prepared voice plan always owns a separate conversation, including in this window.
  window.api.onVoiceExecution(uiAction(async ({executionId,convKey,title,cwd,prompt,permissionMode})=>{
    let c=state.convs.get(convKey);
    if(c && c.voiceExecutionId!==executionId)throw new Error('语音方案对话编号冲突，未开始执行');
    if(c?.voiceAcknowledged||c?.voiceAckPending)return;
    if(!c){
      c=makeConv({key:convKey,title,cwd});c.voiceExecutionId=executionId;
      c.started=true;c.customTitle=true;c.permissionMode=permissionMode;c.modelRef='';c.preferences={...c.preferences,permissionMode,model:''};
      c.turn=h('div',{class:'turn'});c.thread.append(c.turn);c.turn.append(userMessage(prompt));
      activate(c.key);beginRun(c);renderSidebar();
    }
    let acknowledged=false;c.voiceAckPending=true;
    try{acknowledged=await window.api.voiceExecutionAck({executionId,convKey});}catch{}finally{c.voiceAckPending=false;}
    c.voiceAcknowledged=acknowledged===true;
    if(!acknowledged){endRun(c);showError(c,tr('方案执行确认未完成，请检查语音面板；系统不会自动重复执行。'));}
  }));

  // ================= 环境与登录（自动安装） =================
  async function openSetup(autoInstall = false, {skipClaudeLogin=false,essentialOnly=false,requestedKeys=[]}={}) {
    const body = h('div', { class: 'collab' });
    const logs = {}, failures={},manualOpen=new Set();
    let status = await window.api.setupCheck();
    let hs = await window.api.getHelpers();
    const saveHs = async () => { hs = await window.api.saveHelpers(hs); state.helpers = hs; };
    let busy = false;
    const order = essentialOnly?['node','claude','mcp']:[...new Set(['node','claude','mcp',...Object.keys(status)])];
    const recheck=async()=>{busy=true;draw();try{status=await window.api.setupCheck();for(const k of Object.keys(failures))if(status[k]?.installed)delete failures[k];}finally{busy=false;draw();}};
    const draw = () => {
      state.claudeAuth = status.claude || state.claudeAuth;
      body.innerHTML = '';
      const missing = order.filter((k) => status[k] && !status[k].installed);
      const required=missing.filter(k=>status[k].essential||!status[k].optional),optional=missing.length-required.length;
      body.append(h('div', { class: 'setup-head'+(required.length?' needs-required':'') },
        h('div', null, h('b', { text: ()=>required.length?tr('必需组件 {0} 个未安装 · 可选组件 {1} 个未安装',{0:required.length,1:optional}):tr('必需组件已就绪 ✓ · 可选组件 {0} 个未安装',{0:optional}) }), h('span', { text: ()=>tr('首次自动安装必需组件；可选组件按需安装，也可一键安装全部。') })),
        h('div', { class: 'group-actions' },
          h('button',{class:'btn',text:()=>tr('网络与隔离检查'),onclick:()=>openFirstSetup(true)}),
          h('button', { class: 'btn', text: ()=>tr('我装好了，重新检测'), disabled: busy, onclick:recheck }),
          missing.some(k=>!status[k].installBlocked) ? h('button', { class: 'btn'+(required.length?' accent':''), disabled: busy, onclick: () => install(missing.filter(k=>!status[k].installBlocked)) }, busy ? tr("安装中…") : tr("一键安装全部")) : null
        )));
      const card = h('div', { class: 'set-card', style: { marginTop: '12px' } });
      for (const k of order) {
        const st = status[k];
        if (!st) continue;
        const tag = st.installed ? h('span', { class: 'tag ok', text: ()=>(tr("已安装") + (st.version && /\d+\.\d+/.test(st.version) ? ' ' + st.version.match(/\d+\.\d+(\.\d+)?/)[0] : '')) }) : h('span', { class: 'tag off', text: ()=>(st.optional ? tr("可选 · 未安装") : tr("未安装")) });
        const loginTag = st.installed && st.canLogin && !(skipClaudeLogin&&k==='claude') && st.loggedIn !== undefined ? h('span', { class: 'tag ' + (st.loggedIn ? 'ok' : 'warn'), text: ()=>(st.loggedIn ? tr("已登录") : tr("未登录")) }) : null;
        const failure=failures[k]||(st.error?{error:st.error}:null),manual=failure?.manual||st.manual;
        const loginButton=st.installed && st.canLogin && (!st.loginBlocked || k==='claude') && !(skipClaudeLogin&&k==='claude') ? h('button', { class: 'chip-btn', ...(k==='claude'?{'data-claude-login':'1'}:{}), text: ()=>(st.loggedIn ? tr("重新登录") : k==='claude' ? tr("登录 Claude") : tr("登录")), onclick: async (event) => { if (k==='claude') return runClaudeLoginFromSettings(event.currentTarget); accepted(await window.api.setupLogin(k), tr("登录窗口未打开")); toast(()=>(tr("已打开登录窗口，登录完成后回来点「重新检测」"))); } }) : null;
        if(k==='claude'&&st.installed){
          card.append(renderCliUpdateCard(h('div',{class:'ext-card setup-component','data-cli-updates':'1','data-setup-key':k}),{status:st,loginTag,loginButton}));
          continue;
        }
        const expanded=!!failure||manualOpen.has(k);
        const instructions=!st.installed&&manual&&expanded ? h('div', {class:'setup-manual',id:'setup-manual-'+k},
          h('div',{class:'ext-actions'},...(manual.links||[{name:'官方下载页',url:manual.url}]).map(link=>h('button',{class:'chip-btn',text:()=>tr(link.name),onclick:()=>window.api.open(link.url)}))),
          ...(manual.steps||[]).map(text=>h('p',{text:()=>tr(text)})),
          manual.command?h('div',null,h('button',{class:'chip-btn',text:()=>tr('复制命令'),onclick:()=>copyText(manual.command)}),h('pre',{class:'setup-log',text:manual.command})):null,
          manual.directory?h('p',{text:()=>tr('模型目录：{0}',{0:manual.directory})}):null
        ):null;
        const diagnostic=(logs[k]||'')+(failure?.log?'\n'+failure.log:'');
        const log=diagnostic?h('details',{class:'setup-diagnostic'},h('summary',{text:()=>tr('查看完整安装日志')}),h('pre',{class:'setup-log',text:diagnostic})):null;
        card.append(h('div', { class: 'ext-card setup-component','data-setup-key':k },
          h('span', { class: 'ext-icon', html: I[({claude:'sparkle',mcp:'tool',node:'box',zcode:'monitor',chrome:'globe',native:'mic',whisper:'mic',wake:'mic',edge:'mic',whisperModel:'brain',cmake:'tool',developer:'tool',python:'code'})[k]||'terminal'] }),
          h('div', { class: 'ext-body' }, h('b', null, ()=>tr(st.name), tag, loginTag), h('span', { text: ()=>tr(st.desc) }),
            failure?h('p',{role:'status',class:'setup-failure',text:()=>tr(failure.error)}):null,
            k==='claude'?h('span', { role: 'status', class: 'hint hidden', 'data-claude-login-status': '1' }):null,
            k==='claude'?claudeLoginTestStatus():null),
          h('div', { class: 'row-ctrl' },
            ...(st.installed && AGENT_INFO[k] ? agentModelPicker(k, () => hs, saveHs, false) : []),
            !st.installed && !st.installBlocked ? h('button', { class: 'chip-btn', disabled: busy, text: ()=>tr('安装'), onclick: () => install([k]) }) : null,
            !st.installed&&manual ? h('button',{class:'chip-btn',text:()=>tr('手动下载'),'aria-expanded':String(expanded),'aria-controls':'setup-manual-'+k,onclick:()=>{manualOpen.add(k);draw();window.api.open(manual.url);}}):null,
            loginButton, k==='claude'?claudeLoginTestButton():null
          ),instructions,log
        ));
      }
      body.append(card);
    };
    const install = async (keys) => {
      busy = true;for(const k of keys){delete failures[k];logs[k]='';}draw();
      const off = window.api.onSetupLog(({ key, line }) => {
        logs[key]=((logs[key]||'')+line+'\n').slice(-200000);
        if (body.isConnected) draw();
      });
      try {
        const r = await window.api.setupInstall(keys);
        if(r?.error||r?.busy)throw Error('setup unavailable');
        for(const [k,v]of Object.entries(r||{}))if(v?.ok===false)failures[k]=v;
        status = await window.api.setupCheck();
        for(const k of Object.keys(failures))if(status[k]?.installed)delete failures[k];
        toast(()=>Object.keys(failures).length?tr("有 {0} 个没装好，看下面的提示",{0:Object.keys(failures).length}):tr('安装完成，可选组件按需安装。'));
        state.info = await window.api.appInfo();renderComposer();
      } catch {
        for(const k of keys)failures[k]={ok:false,error:'安装没有完成。请重试，或按手动下载说明安装。',manual:status[k]?.manual};
      } finally {
        off?.(); busy = false;if (body.isConnected) draw();
      }
    };
    draw();openModal(()=>tr("环境与登录"), body, { width: 760 });
    if (autoInstall||requestedKeys.length) {
      const missing = requestedKeys.length?requestedKeys.filter(k=>status[k]&&!status[k].installed):order.filter(k=>status[k]&&!status[k].installed&&(status[k].essential||['node','claude','mcp'].includes(k)||hs.agents?.[k]?.enabled));
      const installable = missing.filter(k=>!status[k].installBlocked);
      if (installable.length) await install(installable);
    }
    return status;
  }

  // 启动时检测：缺 Claude CLI 等必要组件就自动打开安装向导并开始安装
  async function autoSetupCheck({skipClaudeLogin=false,essentialOnly=false}={}) {
    const st = await window.api.setupCheck();
    const essentialMissing = ['claude', 'node', 'mcp'].some((k) => st[k] && !st[k].installed);
    const needLogin = st.claude && st.claude.installed && st.claude.loggedIn === false;
    if (essentialMissing || (!essentialOnly && !cfg().setupAutoInstalled && Object.values(st).some((v) => !v.installed && !v.optional))) {
      await setConfig({ setupAutoInstalled: true });
      const installed = await openSetup(true,{skipClaudeLogin,essentialOnly});
      return ['claude','node','mcp'].every(k => !installed[k] || installed[k].installed);
    } else if (!skipClaudeLogin && needLogin && !String(cfg().model || '').startsWith('ext:')) await openSetup(false);
    return true;
  }

  // ================= 新手引导 =================
  // 第一次打开时弹出；设置里可以随时重新查看。只写 onboardingDone，不碰其他设置。
  function assistantProxyToggle(){
    const checkbox=h('input',{type:'checkbox'});
    checkbox.checked=cfg().assistantsUseBuiltinProxy===true;
    checkbox.onchange=async()=>{
      checkbox.disabled=true;
      try{await setConfig({assistantsUseBuiltinProxy:checkbox.checked});}
      catch{checkbox.checked=!checkbox.checked;toast(()=>tr('设置未保存'));}
      finally{checkbox.disabled=false;}
    };
    return h('label',{class:'set-row'},checkbox,h('span',{class:'lbl',text:()=>tr('海外助手（Codex / agy / Gemini / Cursor）无梯子时自动走内置代理')}));
  }
  function openFirstSetup(diagnosticsOnly=false) {
    const body=h('div',{class:'first-setup'});
    const key=h('input',{class:'text-input',type:'password',autocomplete:'off',placeholder:'API Key'});
    const close=openModal(()=>diagnosticsOnly?tr('网络与隔离检查'):tr('助手与模型安装授权向导'),body,
      {width:530,onClose:()=>{key.value='';}});
    const action=(label,onclick,primary=false)=>h('button',{class:primary?'btn primary':'btn',text:()=>tr(label),onclick});
    const bar=(...nodes)=>h('div',{class:'row-ctrl'},...nodes);
    const later=async()=>{await setConfig({onboardingDone:true});close();};
    const note=h('p',{role:'status',class:'hint'});
    const title=text=>h('h3',{text:()=>tr(text)});
    const agents={codebuddy:'CodeBuddy',codex:'Codex',agy:'agy',cursor:'Cursor',gemini:'Gemini'};
    function network(){
      const status=h('p',{class:'hint',role:'status'});
      const refresh=async()=>{
        status.textContent=tr('正在检查本地环境…');
        const r=await window.api.guardCheck().catch(()=>({}));
        status.textContent=r.gate&&r.region?tr('闸门开启，最近出口符合配置'):tr('闸门关闭、记录过期或出口不符');
      };
      body.replaceChildren(title('1 / 4 · 代理与护栏'),status,assistantProxyToggle(),
        h('p',{class:'hint',text:()=>tr('国产助手默认直连。可以先配置助手，登录 Claude 前必须通过体检。')}),
        bar(action('重新检查',refresh)),
        bar(action('稍后设置',later),action('下一步',providers,true)));
      refresh();
    }
    function assistantRows(){
      const list=h('div',{class:'set-card'});
      for(const [id,name] of Object.entries(agents)){
        const status=h('span',{class:'hint',role:'status'});
        const install=action('安装',async()=>{
          install.disabled=login.disabled=true;
          status.textContent=tr('正在安装…');
          try{
            const result=await window.api.setupInstall([id]);
            status.textContent=result?.[id]?.ok?tr('已安装'):result?.[id]?.error||result?.error||tr('安装未完成，请稍后重试');
          }catch{status.textContent=tr('安装未完成，请稍后重试');}
          finally{install.disabled=login.disabled=false;}
        });
        const login=action('登录',async()=>{
          login.disabled=true;
          try{
            const result=await window.api.setupLogin(id);
            status.textContent=result===true?tr('已打开登录窗口，登录完成后回来点「重新检测」'):tr('登录窗口未打开');
          }catch{status.textContent=tr('请先安装助手');}
          finally{login.disabled=false;}
        });
        list.append(h('div',{class:'set-row'},h('div',{class:'lbl'},h('b',{text:name}),status),bar(install,login)));
      }
      return list;
    }
    function providers(){
      const select=h('select',{class:'select','aria-label':()=>tr('模型服务商')});
      const detected=h('div',{role:'status'});
      const scan=action('扫描本机助手',async()=>{
        const found=await window.api.detectAgents();
        detected.textContent=Object.values(agents).map(name=>name+' · '+
          (found[name.toLowerCase()]?tr('已安装'):tr('未找到'))).join('   ');
      });
      const save=action('保存服务商',async()=>{
        const preset=(await getProviderPresets()).find(x=>x.id===select.value);
        if(!preset || !key.value.trim())return void(note.textContent=tr('请先选择服务商并填写 API Key'));
        save.disabled=true;
        try{
          const hs=await window.api.getHelpers();
          if(!body.isConnected)return;
          if(hs.providers.some(p=>p.presetId===preset.id||p.baseUrl===preset.baseUrl)){
            note.textContent=tr('已配置这个服务，请在协作中心编辑');return;
          }
          hs.providers.push({...preset,id:'p-'+crypto.randomUUID(),presetId:preset.id,apiKey:key.value.trim(),enabled:true});
          state.helpers=await window.api.saveHelpers(hs);
          key.value='';note.textContent=tr('已保存，可继续添加其他模型');
          renderCollabBadge(state.helpers);
        }finally{save.disabled=false;}
      });
      select.onchange=()=>{key.value='';note.textContent='';};
      body.replaceChildren(title('2 / 4 · 模型与助手（各项可跳过）'),
        h('p',{text:()=>tr('用其他模型聊天和讨论，可以节省 Claude 额度。也可以跳过这一步。')}),
        bar(select,key),bar(save,scan),detected,note,assistantRows(),bar(action('稍后设置',later),action('下一步',check,true)));
      getProviderPresets().then(list=>{
        for(const preset of list.filter(p=>['zhipu-cn','deepseek','moonshot-cn'].includes(p.id)))
          select.append(h('option',{value:preset.id,text:preset.name}));
      }).catch(()=>{note.textContent=tr('模型厂商目录读取失败');});
    }
    async function check(){
      key.value='';
      const list=h('div',{class:'guard-report',role:'status',text:()=>tr('正在检查本地环境…')});
      const retry=action('重新检查',check);
      const next=action('下一步',login,true);
      retry.disabled=next.disabled=true;
      body.replaceChildren(...(diagnosticsOnly?[]:[title('3 / 4 · 网络与隔离检查')]),list,
        h('p',{class:'hint',text:()=>tr('仅检查本地记录和离线测试页。未访问 Claude，不能判断账号风险或真实登录窗口的全部流量。')}),
        bar(retry,...(diagnosticsOnly?[]:[action('稍后设置',later),next])));
      const ok=await report(list);
      retry.disabled=false;next.disabled=!ok;
    }
    async function report(list){
      const items=[
        ['gate','闸门开启，最近出口符合配置','闸门关闭、记录过期或出口不符'],
        ['region','地区通过本地规则检查','地区不符或无法确认'],
        ['timezone','离线页时区与配置及地区一致','无法确认离线页时区一致'],
        ['language','浏览器语言为美式英语','浏览器语言检查未通过'],
        ['rtc','离线页禁用非代理 UDP，未尝试外连','离线页网络策略未通过检查'],
        ['locked','CLI 入口和更新限制正常','请检查 CLI 入口、版本锁和更新限制']
      ];
      const result=await window.api.guardCheck().catch(()=>({}));
      list.replaceChildren(...items.map(([name,yes,no])=>h('div',{class:result[name]?'pass':'fail',text:()=>result[name]?'✓  '+tr(yes):'×  '+tr(no)})));
      return items.every(([name])=>result[name]===true);
    }
    function login(){
      const list=h('div',{class:'guard-report',role:'status'});
      const start=action('登录 Claude',async()=>{
        start.disabled=true;
        if(!await report(list)){start.disabled=false;return;}
        if(!start.isConnected)return;
        try{
          await openClaudeLoginPanel();
          if(state.claudeAuth?.loggedIn)await later();
        }finally{start.disabled=false;}
      },true);
      body.replaceChildren(title('4 / 4 · 登录 Claude'),h('p',{text:()=>tr('点击后会再次检查环境。请在独立 Chrome 窗口亲自授权。')}),list,
        bar(action('稍后设置',later),action('重新检查',check),start));
    }
    if(diagnosticsOnly)check();else network();
  }

  function openOnboarding({ fromSettings = false } = {}) {
    if ($('#onboarding-root')) return;
    let index = 0, closed = false;
    const finish = async (after) => {
      if (closed) return;
      closed = true;
      unlisten(document, 'keydown', onKey, true);
      unlisten(document, 'focusin', onFocus, true);
      for(const [node,inert] of background)node.inert=inert;
      root.inert=true;
      previousFocus?.focus?.();
      root.classList.add('leaving');
      setTimeout(() => root.remove(), 220);
      await setConfig({ onboardingDone: true });
      if (after) await after();
      else if (!fromSettings) await autoSetupCheck();
    };
    const nameInput = h('input', { class: 'text-input ob-name', value: cfg().userName || '', placeholder: ()=>(tr("例如 小明")), maxlength: '20' });
    listen(nameInput, 'change', () => setConfig({ userName: nameInput.value.trim() }));
    const choice = (iconName, title, text, onPick) => h('button', { class: 'ob-choice', onclick: onPick }, icon(iconName), h('div', null, h('b', { text: ()=>tr(title) }), h('span', { text: ()=>tr(text) })), icon('chevronRight', 'i ob-go'));
    const tip = (iconName, title, text) => h('div', { class: 'ob-tip' }, icon(iconName), h('div', null, h('b', { text: ()=>tr(title) }), h('span', { text: ()=>tr(text) })));
    const steps = [
      { hero: () => h('div', { class: 'ob-hero walker', html: crab('hello') }), kicker: '欢迎', title: '你好，我是小螃蟹',
        text: '把 Claude CLI 装进一个好用的窗口里：能写代码、改文件、查资料，还能指挥其他 AI 助手一起干活。花一分钟，带你看看怎么用。',
        extra: () => h('div', { class: 'ob-tips' },
          tip('code', '会动手的 AI', '直接读写你电脑上的项目文件、运行命令'),
          tip('users', '一群助手', 'Claude 当总指挥，把活分给更便宜的模型'),
          tip('phone', '随身带着', '手机网页、语音聊天，离开电脑也能用')) },
      { icon: 'zap', kicker: '第 1 步', title: '接上 AI 引擎',
        text: '请选择主模型的来源，以后可以随时切换。',
        extra: () => h('div', { class: 'ob-choices' },

          choice('shield', '用 Claude 官方账号', '安装 Claude CLI 并用 Pro / Max 订阅登录，效果最好', () => finish(() => openSetup(true))),
          choice('globe', '用国产模型 API', '智谱、DeepSeek、Kimi 等，填地址和密钥，无需 Claude 账号', () => finish(async () => { if(!await autoSetupCheck({skipClaudeLogin:true,essentialOnly:true})) return toast(()=>tr('请先完成必需组件安装，再从协作中心添加模型。')); await openCollab({focusModels:true}); toast(()=>tr('添加好模型后，到「设置 → 默认模型」选它')); }))),
        note: '不确定？先点「下一步」，看完引导再来设置。' },
      { icon: 'sparkle', kicker: '第 2 步', title: '我该怎么称呼你？',
        text: 'AI 每次回答都会这样称呼你。不想填可以留空。',
        extra: () => nameInput },
      { icon: 'users', kicker: '第 3 步', title: '协作中心：让 AI 带团队',
        text: '在左侧「协作中心」里添加编程助手（Codex、CodeBuddy 等）和各家模型。Claude 会自己判断：简单的活派给便宜的助手，难的自己做，做完还会帮你审核。',
        extra: () => h('div', { class: 'ob-tips' },
          tip('bot', '编程助手', '写代码、写测试、批量改文件'),
          tip('image', '画图和视频', '让它生成图标、配图、短视频'),
          tip('gauge', '省额度', '能派出去的活就不占你的 Claude 额度')) },
      { icon: 'mic', kicker: '第 4 步', title: '张嘴就能聊',
        text: '点左侧「语音聊天」，或按全局快捷键呼出语音光球。说完一句话自动识别，回答会读给你听；也可以设置唤醒词，喊一声就开始。',
        extra: () => h('div', { class: 'ob-tips' },
          tip('mic', '第一次使用', 'macOS 会请你允许麦克风，点「好」即可'),
          tip('settings', '想换声音', '在「设置 → 语音助手设置」里挑声音和唤醒词')) },
      { icon: 'phone', kicker: '第 5 步', title: '用手机遥控电脑（可选）',
        text: '有自己的服务器的话，可以在「设置 → 远程控制（手机）」填服务器地址和电脑令牌，然后用手机浏览器打开网页，随时给电脑派活、看进度、下载做好的文件。',
        note: '没有服务器就跳过，不影响在电脑上使用。部署方法见随安装包附带的说明文档。' },
      { hero: () => h('div', { class: 'ob-hero ob-done', html: I.check }), kicker: '准备好了', title: '开始第一个任务吧',
        text: '在下方输入框里直接说你想做什么。几个常用的开场：',
        extra: () => h('div', { class: 'ob-choices' },
          choice('map', '介绍一下这个项目', '让它读懂当前文件夹并讲给你听', () => finish(async () => { await autoSetupCheck(); fill(tr('请帮我梳理一下这个项目：整体结构、主要模块和它们之间的关系。')); })),
          choice('bug', '帮我找找问题', '运行测试，找出失败原因并修好', () => finish(async () => { await autoSetupCheck(); fill(tr('请运行这个项目的测试，找出失败的地方并修复。')); })),
          choice('chatBubble', '随便聊聊', '先问它一个问题试试', () => finish(async () => { await autoSetupCheck(); fill(tr('你好！你能帮我做哪些事？')); }))) },
    ];
    const fill = (text) => { const input = $('#input'); if (!input) return; input.value = text; autosize(); input.focus(); renderComposer(); };
    const stage = h('div', { class: 'ob-stage' });
    const dots = h('div', { class: 'ob-dots' });
    const back = h('button', { class: 'btn ob-back', text: ()=>(tr("上一步")), onclick: () => go(index - 1) });
    const next = h('button', { class: 'btn accent ob-next', onclick: () => (index === steps.length - 1 ? finish() : go(index + 1)) });
    const skip = h('button', { class: 'ob-skip', text: ()=>(tr("跳过引导")), onclick: () => finish() });
    const card = h('div', { class: 'ob-card', tabindex:'-1', role: 'dialog', 'aria-modal': 'true', 'aria-label': ()=>(tr("新手引导")) },
      h('div', { class: 'ob-glow' }), skip, stage,
      h('div', { class: 'ob-foot' }, dots, h('div', { class: 'ob-actions' }, back, next)));
    const root = h('div', { id: 'onboarding-root', class: 'ob-mask' }, card);
    function go(to, dir = to >= index ? 1 : -1) {
      if (to < 0 || to >= steps.length) return;
      index = to;
      const s = steps[index];
      const pane = h('div', { class: 'ob-pane ' + (dir > 0 ? 'from-right' : 'from-left') },
        s.hero ? s.hero() : h('div', { class: 'ob-icon', html: I[s.icon] || '' }),
        h('div', { class: 'ob-kicker', text: ()=>tr(s.kicker) }),
        h('h2', { class: 'ob-title', text: ()=>tr(s.title) }),
        h('p', { class: 'ob-text', text: ()=>tr(s.text) }),
        s.extra ? s.extra() : null,
        s.note ? h('p', { class: 'ob-note', text: ()=>tr(s.note) }) : null);
      stage.replaceChildren(pane);
      dots.replaceChildren(...steps.map((_, i) => h('button', { class: 'ob-dot' + (i === index ? ' on' : i < index ? ' done' : ''), 'aria-label': ()=>tr('第 {0} 页', { 0: i + 1 }), onclick: () => go(i) })));
      back.style.visibility = index === 0 ? 'hidden' : 'visible';
      bindUI(next, 'textContent', () => (index === 0 ? tr('开始了解') : index === steps.length - 1 ? tr('完成') : tr('下一步')));
      skip.style.visibility = index === steps.length - 1 ? 'hidden' : 'visible';
      if(!card.contains(document.activeElement))card.focus();
      if (index === 2) setTimeout(() => {if(!closed&&index===2)nameInput.focus();}, 260);
    }
    const previousFocus=document.activeElement;
    const background=[...document.body.children].map(node=>[node,node.inert]);
    const onFocus=e=>{if(!closed&&!card.contains(e.target))card.focus();};
    const onKey = (e) => {
      if(closed)return;
      if(!card.contains(e.target)){e.preventDefault();e.stopImmediatePropagation();card.focus();return;}
      if(e.isComposing||e.keyCode===229)return;
      if(e.key==='Tab'){
        const focusable=[...card.querySelectorAll('button,input,select,textarea,a[href],[tabindex]')].filter(node=>!node.disabled&&node.tabIndex>=0&&node.getClientRects().length&&getComputedStyle(node).visibility!=='hidden');
        const first=focusable[0],last=focusable.at(-1);
        if(e.shiftKey&&(e.target===first||e.target===card)){e.preventDefault();(last||card).focus();}
        else if(!e.shiftKey&&(e.target===last||e.target===card)){e.preventDefault();(first||card).focus();}
        return;
      }
      if(e.target===nameInput&&e.key!=='Enter'&&e.key!=='Escape')return;
      if(e.key==='Enter'&&e.target.closest('button'))return;
      if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();finish();}
      else if(e.key==='ArrowRight'||e.key==='Enter'){e.preventDefault();if(e.target===nameInput)nameInput.blur();index===steps.length-1?finish():go(index+1);}
      else if(e.key==='ArrowLeft'){e.preventDefault();go(index-1);}
    };
    listen(document, 'keydown', onKey, true);
    listen(document, 'focusin', onFocus, true);
    for(const [node] of background)node.inert=true;
    document.body.append(root);
    go(0);
  }
  // 全新安装第一次打开才弹出（老用户在主进程加载配置时已标记为看过）。
  const shouldOnboard = () => cfg().onboardingDone === false;

  // ================= 导出对话为 Markdown =================
  async function exportConversation({conversation,phoneProof}={}) {
    const c = conversation || activeConv();
    if (!c || !c.started) return toast(()=>(tr("还没有可以导出的对话")));
    const lines = [`# ${c.title || tr('对话')}`, '', `> 工作区：${c.cwd}　导出时间：${new Date().toLocaleString()}`, ''];
    for (const turn of c.thread.querySelectorAll('.turn')) {
      const u = turn.querySelector('.msg-user .bubble');
      if (u) lines.push('## 🧑 '+(cfg().userName||tr('我')), '', u.innerText.trim(), '');
      const ai = turn.querySelector('.msg-ai .blocks');
      if (!ai) continue;
      lines.push('## 🦀 Claude', '');
      for (const el of ai.children) {
        if (el.classList.contains('md')) lines.push(el.innerText.trim(), '');
        else if (el.classList.contains('tool')) {
          const name = el.querySelector('.tname').textContent;
          const sum = el.querySelector('.tsum').textContent;
          lines.push(`- 🔧 **${name}** ${sum ? '`' + sum.replace(/`/g, "'") + '`' : ''}`, '');
        }
      }
    }
    if(!phoneProof)await window.api.copy(lines.join('\n'));
    const saved = await window.api.saveText({ name: (c.title || tr('对话')).replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) + '.md', text: lines.join('\n'),...(phoneProof?{phoneProof,convKey:c.key,cwd:c.cwd}:{}) });
    toast(()=>(saved ? tr("已导出：") + saved : phoneProof ? tr("已取消导出") : tr("已复制到剪贴板")));
    return saved;
  }

  // ================= 初始化 =================
  // ================= 远程控制（手机） =================
  // 手机的命令由主进程转过来，在这里像用户亲手操作一样执行，电脑上同步可见
  let remoteStateTimer = null;
  function pushRemoteState({immediate=false}={}) {
    if (remoteStateTimer) { if(!immediate)return;clearTimeout(remoteStateTimer);remoteStateTimer=null; }
    const publish = () => {
      remoteStateTimer = null;
      const w = state.rate && state.rate.unifiedWindows;
      const win = (x) => (x ? { pct: Math.round((x.utilization || 0) * 100), resetsAt: x.resetsAt || 0 } : null);
      return remoteOut({
        t: 'state',
        workspace: workspace(),
        active: state.active,
        convs: [...state.convs.values()].map((c) => ({
          key: c.key, sessionId: c.sessionId, composer:c.preferences && remoteComposer(c.preferences), title: c.title || tr('新对话'), cwd: c.cwd, running: c.running, model: c.model, modelRef: c.modelRef,
          phase: c.phase, phaseLogo: c.phaseLogo || '', startedAt: c.startedAt, outTokens: Math.round(c.outTokens + c.msgTokens + c.thinkTokens), cost: c.cost,
          perms: [...c.perms.keys()],
          context: c.context || 0, contextWindow: c.contextWindow || 0,
          // 15.3：手机也显示「最近收到消息 N 秒前」（相对秒数，不推正文）。
          activitySampleAt: Date.now(),
          lastMessageAgoSec: c.lastStreamAt ? Math.max(0, Math.round((Date.now() - c.lastStreamAt) / 1000)) : null,
        })),
        // 15.5：手机总览——派活的轻量状态（名字/状态/动静秒数/改动文件数）。
        stuckAfterSec: stuckMs() / 1000,
        agentJobs: (state.agentActivity || []).slice(0, 8).map((j) => ({
          name: j.name, activitySampleAt: Date.now(), running: j.running === true, stuck: j.running === true && Date.now() - j.lastAt >= stuckMs(),
          interrupted: j.interrupted === true, exitCode: j.failed && j.exitCode === 0 ? 1 : j.exitCode, changedCount: j.changedCount, lastAgoSec: Math.max(0, Math.round((Date.now() - j.lastAt) / 1000)),
          lazy: Array.isArray(j.lazy) ? j.lazy.slice(0, 2) : [],
        })),
        language: cfg().language==='en'?'en':'zh',
        options: remoteOptions(),
        mentions: mentionRegistry().map(({ token, cat, desc, icon }) => ({ token, cat, desc, icon })),
        // 只给 Claude CLI 自己的 / 命令（电脑界面专用的命令在手机上没意义）
        commands: (state.slashCommands || []).filter((n) => !APP_COMMANDS.some((a) => a.name === n)).map((n) => ({ name: n, desc: tr(SLASH_DESC[n] || 'Claude CLI 命令') })),
        sessions: (state.sessions || []).slice(0, 60).map((s) => ({ id: s.id, title: s.title, cwd: s.cwd || workspace(), mtime: s.mtime, pinned:!!s.pinned })),
        usage: w ? { five_hour: win(w.five_hour), seven_day: win(w.seven_day) } : null,
        netguard: state.netguard || null,
        officialSafeMode: typeof cfg === 'function' ? cfg().officialSafeMode !== false : true,
        collabCount: (() => {
          const hs = state.helpers;
          if (!hs || hs.enabled === false) return 0;
          return (hs.providers || []).filter((p) => p && p.enabled !== false).reduce((a, p) => a + (p.models || []).filter((x) => x && x.enabled !== false).length, 0) + Object.values(hs.agents || {}).filter((x) => x && x.enabled).length;
        })(),
        workDot: (() => {
          const dotEl = typeof document !== 'undefined' ? document.querySelector('#work-dot') : null;
          if (dotEl) {
            if (dotEl.classList.contains('dot-red')) return 'red';
            if (dotEl.classList.contains('dot-yellow')) return 'yellow';
            if (dotEl.classList.contains('dot-green')) return 'green';
          }
          const jobs = state.agentActivity || [];
          const running = jobs.filter((j) => j && j.running === true);
          const stuck = running.filter((j) => Date.now() - j.lastAt >= stuckMs());
          const errored = jobs.filter((j) => j && j.running === false && !j.interrupted && (j.failed || j.exitCode !== 0) && Date.now() - (j.endedAt || j.lastAt || 0) < 10 * 60 * 1000);
          const tasksRunning = (state.tasks || []).filter((t) => t && t.running);
          return errored.length ? 'red' : stuck.length ? 'yellow' : (running.length || tasksRunning.length) ? 'green' : 'gray';
        })(),
        cliVersion: (state.info && state.info.version) ? String(state.info.version).replace(/\s*\(Claude Code\)$/i, '') : '',
        sidebarAllWorkspaces: typeof cfg === 'function' ? !!cfg().sidebarAllWorkspaces : false,
      });
    };
    if(immediate)return publish();
    remoteStateTimer = setTimeout(publish, 300);
  }
  // 手机输入栏的选项：模型 / 思考强度 / 权限模式，和电脑输入栏一样
  function remoteComposer(prefs=cfg()) {
    const efforts=effortOptions(prefs.model).map(({id,name,desc})=>({id,name,desc}));
    return {efforts,current:{model:prefs.model,effort:selectedEffort(efforts,prefs)?.id || '',permissionMode:prefs.permissionMode}};
  }
  function remoteOptions(prefs=cfg()) {
    const models = MODELS.map(({ id, name, desc }) => ({ id, name, desc, group: 'Claude（订阅额度）' }));
    for(const {id,name} of planModels())models.push({id,name,providerName:'ChatGPT',desc:'ChatGPT',group:'ChatGPT'});
    const cur = prefs.model || '';
    for (const p of (state.helpers || {}).providers || []) {
      if (!window.ProviderUsable.providerUsable(p)) continue;
      for (const m of p.models || []) if (m.kind === 'chat' && m.enabled !== false) models.push({ id: `ext:${p.id}/${m.id}`, name: m.id, providerName:p.name, protocolLabel:window.ProviderUsable.protocolLabel(p.protocol), desc: p.name + ' · ' + window.ProviderUsable.protocolLabel(p.protocol), group: '其他模型（单独使用）' });
    }
    if (cur && !models.some((m) => m.id === cur)) models.push({ id: cur, name: cur, desc: '自定义模型', group: 'Claude（订阅额度）' });
    return {
      models,
      ...remoteComposer(prefs), defaults:remoteComposer(state.config),
      perms: PERMS.map(({ id, name, desc, icon }) => ({ id, name, desc, icon })),

    };
  }
  function remoteFindConv(m) {
    const c=(m.convKey && (state.convs.get(m.convKey) || findConvBySession(m.convKey,m.cwd))) || (m.sessionId && findConvBySession(m.sessionId,m.cwd)) || null;
    if(c&&m.cwd&&c.cwd!==m.cwd)throw new Error('对话不属于所选工作区');
    return c;
  }
  // 历史里的用户消息按电脑界面的方式清理：去掉开场提示、附加说明，跳过系统注入的内容
  function remoteHistoryTarget(m, c) {
    if (c) return { sid: c.sessionId, cwd: c.cwd };
    const known = state.sessions.find((session) => session.id === m.convKey && (!m.cwd||session.cwd===m.cwd));
    const sid = m.sessionId || known?.id;
    if (!sid) throw new Error('这个对话已失效，请重新打开历史对话或新建对话');
    return { sid, cwd: m.cwd || known?.cwd || workspace() };
  }
  function remoteCleanHistory(events) {
    const op = (cfg().openingPrompt || '').trim();
    const out = [];
    for (const e of events) {
      const content = e.message && e.message.content;
      if (e.type !== 'user' || !Array.isArray(content) && typeof content !== 'string') { out.push(e); continue; }
      const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
      if (blocks.some((b) => b.type === 'tool_result')) { out.push(e); continue; }
      const texts = blocks.filter((b) => b.type === 'text').map((b) => b.text || '').join('\n');
      if (/^\s*<(local-command|system-reminder|user-memory|bash-|task-notification|command-)/.test(texts) || texts.startsWith('Caveat:')) continue;
      const clean = blocks.map((b) => {
        if (b.type !== 'text') return b;
        let t = b.text || '';
        if (op && t.startsWith(op)) t = t.slice(op.length).trim();
        t = t.replace(/\n\n（指定使用：[\s\S]*）$/, '').replace(/\n\n（以上图片的本地路径：[^）]*）$/, '');
        return { ...b, text: t };
      });
      out.push({ ...e, message: { ...e.message, content: clean } });
    }
    return out;
  }
  // 发给手机的历史要瘦身：超长的工具输出 / 写文件内容截短、大图换成提示，整段历史控制在 4MB 内。
  // 否则长对话的历史有几十 MB，服务器中转时内存会被撑爆，手机也收不动。
  const REMOTE_TEXT_MAX = 30000;
  const REMOTE_IMG_MAX = 400000;
  const REMOTE_HISTORY_MAX = 4 * 1024 * 1024;
  function remoteSlim(v) {
    if (typeof v === 'string') return v.length > REMOTE_TEXT_MAX ? v.slice(0, REMOTE_TEXT_MAX) + tr("\n…（内容太长，手机上只显示前 {0} 字，共 {1} 字）",{0:(REMOTE_TEXT_MAX),1:(v.length)}) : v;
    if (Array.isArray(v)) return v.map(remoteSlim);
    if (!v || typeof v !== 'object') return v;
    if (v.type === 'image' && v.source && typeof v.source.data === 'string' && v.source.data.length > REMOTE_IMG_MAX) return { type: 'text', text: '［图片较大，没有发到手机，请在电脑上查看］' };
    const out = {};
    for (const k in v) out[k] = k === 'source' ? v[k] : remoteSlim(v[k]);
    return out;
  }
  function remoteSlimHistory(events) {
    const out = [];
    const enc = new TextEncoder();
    let total = 0;
    // 从最新往前装，装满 4MB（按 UTF-8 字节算）就停，更早的在电脑上看
    for (let i = events.length - 1; i >= 0; i--) {
      const e = remoteSlim(events[i]);
      total += enc.encode(JSON.stringify(e)).length;
      if (total > REMOTE_HISTORY_MAX && out.length) break;
      out.push(e);
    }
    return out.reverse();
  }
  async function onRemoteCmd(m) {
    const ack = (ok, extra = {}) => remoteOut({ t: 'ack', to: m.from, reqId: m.reqId, ok, ...extra });
    const checkEpoch=()=>window.api.validateRemoteEpoch(m._remoteEpoch);
    try {
      if (m.t === '_sync') return refreshSessions();
      if(m.t==='_session_changed'){
        const latest=await window.api.getConfig();state.config=latest;
        for(const c of state.convs.values())if(c.sessionId===m.sessionId&&c.cwd===m.cwd&&typeof m.title==='string'){c.title=m.title;c.customTitle=true;}
        state.sessionCache.delete(m.cwd);await refreshSessions();renderTopbar();pushRemoteState();return;
      }
      if(m.t==='_sessions_refresh'){state.sessionCache.delete(m.cwd);return refreshSessions();}
      if (m.t === '_helpers_changed') {
        state.helpers = await window.api.getHelpers();
        try { if (typeof renderCollabBadge === 'function') renderCollabBadge(state.helpers); } catch {}
        renderComposer();
        pushRemoteState({ immediate: true });
        return;
      }
      if (m.t === '_library_changed') {
        try { if (typeof refreshExpertLibrary === 'function') await refreshExpertLibrary(); } catch {}
        renderComposer();
        pushRemoteState({ immediate: true });
        return;
      }
      if (m.t === '_config_changed') {
        state.config = await window.api.getConfig();
        applyTheme();
        applyLanguage();
        renderComposer();
        pushRemoteState({ immediate: true });
        return;
      }
      await checkEpoch();
      if(m.t==='session_action'){
        if(m.action!=='delete')return ack(false,{error:'不支持的管理操作'});
        const c=remoteFindConv(m),result=await deleteSession(m.sessionId,c,m.cwd,{remote:true,confirmed:m.confirmed===true,stopTerminals:m.stopTerminals===true,remoteEpoch:m._remoteEpoch});
        return ack(result?.ok===true,result||{error:'删除未完成'});
      }
      if (m.t === 'open') {
        const c = remoteFindConv(m);
        const { sid, cwd } = remoteHistoryTarget(m, c);
        const events = remoteSlimHistory(remoteCleanHistory(sid ? await window.api.loadRemoteSession(cwd, sid) : []));
        return remoteOut({ t: 'history', to: m.from, reqId: m.reqId, convKey: c ? c.key : sid, sessionId: sid || null, events });
      }
      if (m.t === 'files') {
        const q = String(m.q || '').toLowerCase();
        const scored = [];
        for (const f of await (m.cwd ? window.api.listFiles(m.cwd) : getFiles())) {
          const lf = f.toLowerCase();
          if (q && !lf.includes(q)) continue;
          const base = basename(lf);
          scored.push([!q ? f.split('/').length : base.startsWith(q) ? 0 : base.includes(q) ? 1 : 2 + lf.length / 1000, f]);
        }
        scored.sort((a, b) => a[0] - b[0]);
        return remoteOut({ t: 'files', to: m.from, reqId: m.reqId, q: m.q || '', files: scored.slice(0, 40).map(([, f]) => f) });
      }
      if (m.t === 'setopt') {
        const patch = {};
        let target=remoteFindConv(m);
        if (!target && m.sessionId && (!m.convKey || m.convKey===m.sessionId)) {
          const {sid,cwd}=remoteHistoryTarget(m,null);
          target=await openSession(sid,m.title||'',cwd,{remote:true});
          await checkEpoch();
        }
        if (!target || (m.convKey && m.convKey!==target.key && m.convKey!==target.sessionId)) return ack(false,{error:'请先打开目标对话，再修改设置'});
        const o = remoteOptions(target.preferences);
        if (typeof m.model === 'string' && o.models.some((x) => x.id === m.model)) patch.model = m.model;
        if ('effort' in m) {
          if (m.expectedModel !== undefined && m.expectedModel !== o.current.model || !effortOptions(patch.model ?? o.current.model).some(x=>x.id === m.effort)) return ack(false,{error:'模型或思考档位已变化，请重新选择'});
          patch.effort = m.effort;
        }
        if (typeof m.permissionMode === 'string' && PERMS.some((x) => x.id === m.permissionMode)) patch.permissionMode = m.permissionMode;
        if (!Object.keys(patch).length) return ack(false, { error: '不支持的选项' });
        await updatePreferences(target,patch,m._remoteEpoch);
        renderComposer();
        pushRemoteState();
        return ack(true);
      }
      if (m.t === 'new') {
        const c = newConversation(m.cwd,{reuseEmpty:false});
        return ack(true, { convKey: c.key, cwd:c.cwd });
      }
      if (m.t === 'interrupt') {
        const c = remoteFindConv(m);
        await stopConv(c,m.runId,m._remoteEpoch);
        return ack(true);
      }
      if (m.t === 'permission') {
        if (typeof m.allow !== 'boolean') return ack(false, { error: '权限回应必须是允许或拒绝' });
        const c = remoteFindConv(m);
        const p = c && c.perms.get(m.requestId);
        if (!p || p.settled) return ack(false, { error: '这个请求已经处理过了' });
        await p.answerPhone(m);
        pushRemoteState();
        return ack(true);
      }
      if (m.t === 'send') {
        const text = String(m.text || '').trim();
        // 手机发来的图片：[{mediaType, data(base64), name}]，最多 6 张
        const imgs = (Array.isArray(m.images) ? m.images : [])
          .filter((x) => x && /^image\/(png|jpeg|gif|webp)$/.test(x.mediaType) && typeof x.data === 'string' && x.data.length < 14e6)
          .slice(0, 6)
          .map((x, i) => ({ id: uid(), name: String(x.name || tr("手机图片{0}",{0:(i + 1)})).slice(0, 80), mediaType: x.mediaType, data: x.data }));
        // 主进程校验附件真实路径；拒绝时向手机反馈，不能悄悄丢掉附件继续发。
        if (m.files != null && (!Array.isArray(m.files) || m.files.length > 20)) return ack(false, { error: '附件列表无效，最多添加 20 个文件' });
        const upPaths = m.files || [];
        if (upPaths.length) imgs.push(...(await window.api.describeRemoteFiles(upPaths)).map((it) => ({ ...it, id: uid() })));
        await checkEpoch();
        if (!text && !imgs.length) return ack(false, { error: '消息是空的' });
        let c = remoteFindConv(m);
        if (c && c.historyLoad) return ack(false, { error: '正在加载对话记录，请稍后再发送', convKey: c.key });
        if ((!c && (m.sessionId || m.convKey)) || (c && c.historyError)) {
          const { sid, cwd } = remoteHistoryTarget(m, c);
          const loaded = await openSession(sid, m.title || '', cwd, { remote: true });
          c = findConvBySession(sid,cwd);
          if (!loaded || c !== loaded) return ack(false, { error: '对话已关闭，请重新打开后再发送' });
        }
        await checkEpoch();
        if (!c) c = newConversation(m.cwd,{reuseEmpty:false});
        if (c.running && /^\s*\//.test(text)) return ack(false, { error: '任务进行中不能用 / 命令，等它完成或先中断', convKey: c.key });
        if (cfg().remoteSafeMode && c.running && c.permissionMode !== 'default') return ack(false, { error: '当前任务的权限较宽，请等它完成或先中断，再从手机发送', convKey: c.key });
        while (c.preferenceUpdate) {
          await c.preferenceUpdate;
          await checkEpoch();
        }
        if(state.convs.get(c.key)!==c)return ack(false,{error:'这个对话已经不可用'});
        await sendMessage({destination:c,textOverride:text,attachmentsOverride:imgs,
          permissionMode:cfg().remoteSafeMode?'default':undefined,remote:true,messageUuid:m.opId,remoteEpoch:m._remoteEpoch});
        return ack(true, { convKey: c.key });
      }
    } catch (e) {
      ack(false, { error: e.message || String(e) });
    }
  }
  window.api.onRemoteCmd(onRemoteCmd);

  async function init() {
    state.config = await window.api.getConfig();
    applyLanguage();
    $('#netguard-badge')?.addEventListener('click',()=>openFirstSetup(true));
    window.api.onModelPreferences?.(preferences=>{
      Object.assign(state.config,preferences);
      renderComposer();
      pushRemoteState();
    });
    window.api.onLanguageUpdated?.(language=>{state.config.language=language;applyLanguage();pushRemoteState();});
    state.info = await window.api.appInfo();
    state.cliUpdates=state.info.updates||null;
    state.netguard=state.info.netguard||null;
    renderNetguard(state.netguard);
    window.api.onCliInfo?.(info=>{state.info=info;state.cliUpdates=info.updates||null;if(info.netguard!==undefined){state.netguard=info.netguard;renderNetguard(state.netguard);}updateCliInfoUi();});
    window.api.onNetguardStatus?.(snap=>{
      const prev=state.netguard;
      state.netguard=snap;
      renderNetguard(snap);
      if(!prev||prev.status!==snap?.status||prev.exitIp!==snap?.exitIp||prev.colo!==snap?.colo)pushRemoteState();
    });
    if (!cfg().currentWorkspace) await setConfig({ currentWorkspace: state.info.home });
    applyTheme();
    $('#btn-new .i').innerHTML = I.newChat;
    $('#btn-workspace .i').innerHTML = I.folder;
    $('#btn-workspace .chev').innerHTML = I.chevronDown;
    $('.search-box .i').innerHTML = I.search;
    $('#btn-settings .i').innerHTML = I.settings;
    $('#btn-collapse').innerHTML = I.sidebar;
    $('#btn-expand').innerHTML = I.sidebar;
    $('#btn-finder').innerHTML = I.folderOpen;
    $('#btn-export').innerHTML = I.download;
    listen($('#btn-export'), 'click', () => runAppAction('conversation.export',{},exportConversation));
    $('#btn-terminal').innerHTML = I.terminal;
    $('#btn-attach').innerHTML = I.paperclip;
    $('#scroll-bottom').innerHTML = I.chevronDown;
    $('#drop-overlay .i').innerHTML = I.image;
    document.documentElement.style.setProperty('--sidebar-w', (cfg().sidebarWidth || 272) + 'px');

    listen($('#btn-new'), 'click', () => runAppAction('conversation.new',{},newConversation));
    $('#btn-web .web-logo').innerHTML = I.globe;
    const openWebChats = () => { closeMenu(); return runAppAction('web.open',{},()=>window.WebChatNav.open()); };
    listen($('#btn-web'), 'click', openWebChats);
    window.api.onMenu('web-chats', uiAction(openWebChats));
    $('#btn-collab .i').innerHTML = I.users;
    listen($('#btn-collab'), 'click', () => runAppAction('settings.open',{group:'协作中心'},openCollab));
    const groupChatIcon = $('#btn-group-chat .i');
    if (groupChatIcon) groupChatIcon.innerHTML = I.chatBubble || I.users;
    let restoreFilePanel = false;
    const groupChatUI = window.GroupChatUI?.create?.({ api: { ...window.api, groupDictate,openWorkbench }, renderMarkdown:(body,text)=>renderMarkdown(body,text,true,false,true), getWorkspace: () => activeConv()?.cwd || workspace(), openModal, confirmDialog, toast,
      onClose: () => {
        document.body.classList.remove('group-nav-open');
        if (restoreFilePanel) window.Panel?.toggle(true, false);
        restoreFilePanel = false;
        $('#btn-group-chat').setAttribute('aria-expanded', 'false');
        $('#btn-group-chat').focus();
      },
    });
    listen($('#btn-group-chat'), 'click', () => {
      closeMenu();
      if (!$('#group-chat-view').hidden) return groupChatUI.close();
      restoreFilePanel = document.body.classList.contains('panel-open');
      if (restoreFilePanel) window.Panel?.toggle(false, false);
      $('#btn-group-chat').setAttribute('aria-expanded', 'true');
      groupChatUI.open().catch(error => { groupChatUI.close(); reportError(error); });
    });
    const voicePanel=window.VoicePanel.create({api:window.api,getWorkspace:()=>activeConv()?.cwd||workspace(),onQuietAnnouncement:text=>toast(text),onOpenSettings:()=>{voicePanel.collapse(true);return openCollab();},onActionResult:async event=>{if(['theme.set','workspace.switch','remote.toggle'].includes(event.actionId)){state.config=await window.api.getConfig();applyTheme();if(event.actionId==='workspace.switch')await afterWorkspaceChange();}publishActionContext();}});
    voiceSettingsPanel=voicePanel;
    let wakeStatusRevision=0;
    const renderWakeStatus=value=>{
      const node=$('#voice-home-status');if(!node)return;
      const labels={cooldown:'连续空唤醒，冷却 30 秒后自动恢复',starting:'唤醒准备中…',disabled:'唤醒已关闭',error:'唤醒暂不可用',paused:'唤醒已暂停',waking:'语音聊天中',engaged:'语音聊天中',sleeping:'正在恢复待命…',disposed:'唤醒已停止'};
      const phase=value?.phase,word=value?.settings?.word;
      bindUI(node,"textContent",()=>(phase==='standby'?(typeof word==='string'&&/^\p{Script=Han}{2,16}$/u.test(word)?tr("待命 · 直接喊“")+word+'”':tr("待命 · 可喊唤醒词")):Object.hasOwn(labels,phase)?tr(labels[phase]):tr("唤醒状态待确认")));
      node.dataset.phase=phase==='standby'||Object.hasOwn(labels,phase)?phase:'unknown';
    };
    window.api.onVoiceWake?.(uiAction(event=>{
      if(!event||!['wake','sleep','state'].includes(event.type))return;
      wakeStatusRevision++;
      if(event.type==='state'){renderWakeStatus(event.state);return voicePanel.setWakeState(event.state);}
      renderWakeStatus({phase:event.type==='wake'?'waking':'sleeping',settings:event.settings});
      return event.type==='wake'?voicePanel.wake(event):voicePanel.sleep(event);
    }));
    // Subscribe first; a late initial snapshot must never replace a newer live event.
    Promise.resolve().then(()=>window.api.voiceWakeState?.()).then(value=>{
      if(wakeStatusRevision===0)renderWakeStatus(value&&typeof value.error!=='string'?value:{phase:'error'});
    }).catch(()=>{if(wakeStatusRevision===0)renderWakeStatus({phase:'error'});});
    window.api.onVoiceCommand?.(uiAction(event=>event.type==='state'?voicePanel.setCommandState(event.state):undefined));
    window.api.onVoiceExecutionResult?.(uiAction(event=>voicePanel.executionResult(event)));
    window.api.onVoiceAnnouncement?.(uiAction(event=>voicePanel.proactiveAnnouncement(event)));
    $('#btn-voice-chat .i').innerHTML=I.mic;
    listen($('#btn-voice-chat'),'click',()=>runAppAction('voice.chat.control',{operation:'open'},()=>voicePanel.open()));
    $('#btn-ext .i').innerHTML = I.tool;
    listen($('#btn-ext'), 'click', () => runAppAction('settings.open',{group:'扩展'},openExtensions));
    $('#btn-library .i').innerHTML = I.sparkle;
    listen($('#btn-library'), 'click', openExpertLibrary);
    refreshExpertLibrary().catch(() => {});
    window.api.onLibraryChanged?.(() => refreshExpertLibrary().catch(() => {}));
    $('#btn-sched .i').innerHTML = I.alarm;
    listen($('#btn-sched'), 'click', () => runAppAction('settings.open',{group:'任务'},openSchedules));
    $('#btn-mic').innerHTML = I.mic;
    listen($('#btn-mic'), 'click', toggleVoice);
    $('#btn-newwin').innerHTML = I.windows;
    listen($('#btn-newwin'), 'click', () => runAppAction('window.new',{},()=>window.api.newWindow()));
    // 19.3：远程开着但连续 10 分钟以上连不上——首页顶栏提示，点击进远程设置。
    const remoteDownPill = $('#remote-down');
    if (remoteDownPill && window.api.onRemoteStatus) {
      listen(remoteDownPill, 'click', () => runAppAction('settings.open',{group:'远程'},openSettings));
      const paintRemoteDown = (s) => remoteDownPill.classList.toggle('hidden', !(s && s.unreachable));
      window.api.onRemoteStatus(paintRemoteDown);
      window.api.remoteStatus().then(paintRemoteDown).catch(() => {});
    }
    const refreshChatGPT=()=>window.api.chatgptAccount?.('status').then(acceptChatGPT).catch(reportError);
    window.api.onChatGPTChanged?.(refreshChatGPT);
    refreshChatGPT();
    window.api.onHelpersChanged?.(()=>{window.api.getHelpers().then(hs=>{state.helpers=hs;renderCollabBadge(hs);renderComposer();pushRemoteState();toast(()=>(tr("助手设置已更新；已打开的协作中心请重新打开。")));}).catch(reportError);});
    window.api.getHelpers().then((hs) => {
      state.helpers = hs;
      renderComposer();
      pushRemoteState();
      renderCollabBadge(hs);
      refreshProviderQuota();
    }).catch(reportError);
    // 窗口变窄时自动收起侧边栏，变宽后自动展开
    let autoHidden = false;
    const fitSidebar = () => {
      const narrow = window.innerWidth < 780;
      const hidden = document.body.classList.contains('sidebar-hidden');
      if (narrow && !hidden) {
        document.body.classList.add('sidebar-hidden');
        autoHidden = true;
      } else if (!narrow && hidden && autoHidden) {
        document.body.classList.remove('sidebar-hidden');
        autoHidden = false;
      }
    };
    window.addEventListener('resize', fitSidebar);
    fitSidebar();
    listen($('#btn-workspace'), 'click', (e) => workspaceMenu(e.currentTarget));
    listen($('#search'), 'input', renderSidebar);
    listen($('#all-workspaces'),'change',e=>setAllWorkspaces(e.target.checked));
    window.api.onTasksUpdated(receiveTaskList);
    window.api.listTasks().then(receiveTaskList).catch(reportError);
    // ---------- 15.1/15.2/15.5/15.6：工作状态（派活实时步骤 + 卡住 + 总览圆点） ----------
    state.agentActivity = [];
    const stuckMsAgent = () => (Number(cfg().stuckMinutes) > 0 ? Number(cfg().stuckMinutes) : 3) * 60 * 1000;
    const agoText = (ts) => { const s = Math.max(0, Math.round((Date.now() - ts) / 1000)); return s < 5 ? tr('刚刚') : s < 60 ? s + tr(' 秒前') : Math.floor(s / 60) + tr(' 分钟前'); };
    const agentStatus = (j) => !j ? '' : j.interrupted ? tr('已中断') : j.running === false ? (!j.failed && j.exitCode === 0 ? tr('完成') : tr('出错')) : (Date.now() - j.lastAt >= stuckMsAgent() ? tr('等待助手输出') : tr('正在干活'));
    function matchJob(card) {
      const jobs = state.agentActivity || [];
      if (card.activityJobKey) return jobs.find(j => j.key === card.activityJobKey) || null;
      if (!Number.isFinite(card.activityCreatedAt)) return null;
      const claimed = new Set();
      for (const c of state.convs.values()) for (const other of c.tools?.values() || [])
        if (other !== card && other.activityJobKey) claimed.add(other.activityJobKey);
      const head = [...String(card.input?.task || '')].slice(0, 60).join('');
      const job = jobs.filter(j => j && !claimed.has(j.key) && j.agent === card.input?.agent && j.taskHead === head
        && j.startAt >= card.activityCreatedAt && j.startAt <= card.activityCreatedAt + 10000)
        .sort((a, b) => a.startAt - b.startAt)[0] || null;
      if (job) card.activityJobKey = job.key;
      return job;
    }
    function updateAgentCards() {
      for (const c of state.convs.values()) for (const card of (c.tools?.values() || [])) {
        if (card.name !== 'mcp__helpers__run_agent' || !card.input) continue;
        const job = matchJob(card);
        let live = card.head.querySelector('.tool-live');
        if (!job) { if (live) live.textContent = ''; continue; }
        if (!live) { live = h('span', { class: 'tool-live' }); card.head.append(live); }
        const parts = [agentStatus(job)];
        parts.push(job.running ? tr('最近动静 ') + agoText(job.lastAt) : tr('用时 ') + (job.durationSec ?? '?') + tr(' 秒'));
        if (job.changedCount != null) parts.push(tr('改了 ') + job.changedCount + tr(' 个文件'));
        if (job.lazy?.length) parts.push(job.lazy[0]);
        live.textContent = parts.filter(Boolean).join(' · ');
        live.title = (job.lines || []).slice(-5).map((l) => l.text).join('\n');
        const stuck = job.running === true && Date.now() - job.lastAt >= stuckMsAgent() && !card.stuckDismissed;
        card.el.classList.toggle('stuck', !!stuck);
        let row = card.el.querySelector(':scope > .tool-stuck-row');
        if (stuck && !row) {
          row = h('div', { class: 'tool-stuck-row' },
            h('span', { text: ()=>(tr("等待助手输出：") + Math.max(1, Math.round((Date.now() - job.lastAt) / 60000)) + tr(" 分钟未收到新步骤。")) }),
            h('button', { class: 'chip-btn', text: ()=>(tr("继续等")), onclick: () => { card.stuckDismissed = true; updateAgentCards(); } }),
            h('button', { class: 'chip-btn', text: ()=>(tr("中断")), onclick: () => stopConv(c) }),
            h('button', { class: 'chip-btn', text: ()=>(tr("换助手重做")), onclick: () => prepareAgentRedo(c, card) }));
          card.el.insertBefore(row, card.body);
        } else if (!stuck && row) row.remove();
        if (card.el.classList.contains('open') && job.lines?.length) {
          let logEl = card.body.querySelector('.tool-live-log');
          if (!logEl) { logEl = h('div', { class: 'tool-live-log' }, h('div', { class: 'tool-label' }, h('span', { text: ()=>(tr("实时记录（最近 ") + Math.min(30, job.lines.length) + tr(" 行）")) })), h('pre', { class: 'tool-pre' })); card.body.prepend(logEl); }
          const want = job.lines.slice(-30).map((l) => new Date(l.at).toLocaleTimeString(document.documentElement.lang, { hour12: false }) + ' ' + l.text).join('\n');
          const pre = logEl.querySelector('pre');
          if (pre.textContent !== want) pre.textContent = want;
        }
      }
    }
    let lastWorkDotSig = '';
    function renderWorkDot() {
      const dot = $('#work-dot');
      if (!dot) return;
      const jobs = state.agentActivity || [];
      const running = jobs.filter((j) => j.running === true);
      const stuck = running.filter((j) => Date.now() - j.lastAt >= stuckMsAgent());
      const errored = jobs.filter((j) => j.running === false && !j.interrupted && (j.failed || j.exitCode !== 0) && Date.now() - (j.endedAt || j.lastAt || 0) < 10 * 60 * 1000);
      const tasksRunning = (state.tasks || []).filter((t) => t.running);
      const cls = errored.length ? 'dot-red' : stuck.length ? 'dot-yellow' : (running.length || tasksRunning.length) ? 'dot-green' : 'dot-gray';
      const sig = `${cls}|${running.length}|${tasksRunning.length}|${stuck.length}|${errored.length}`;
      if (sig === lastWorkDotSig) return;
      lastWorkDotSig = sig;
      dot.className = 'work-dot ' + cls;
      const moreDot = typeof document !== 'undefined' ? document.querySelector('#more-dot') : null; if (moreDot) { moreDot.className = 'work-dot ' + cls; bindUI(moreDot,"title",()=>(cls === 'dot-gray' ? '' : tr("工作状态有动静，点开「更多」查看"))); }
      bindUI(dot,"title",()=>(errored.length ? tr("有派活出错，请查看") : stuck.length ? tr("有助手长时间没有新输出") : (running.length || tasksRunning.length) ? running.length + tr(" 个派活 · ") + tasksRunning.length + tr(" 个对话正在干活") : tr("没有在干活的任务")));
    }
    let activityRemoteTimer = null;
    function receiveAgentActivity(jobs) {
      state.agentActivity = Array.isArray(jobs) ? jobs : [];
      updateAgentCards(); renderWorkDot();
      if (!activityRemoteTimer) activityRemoteTimer = setTimeout(() => {
        activityRemoteTimer = null; pushRemoteState();
      }, 2000);
    }
    window.api.onAgentActivity(receiveAgentActivity);
    window.api.agentActivity?.().then(receiveAgentActivity).catch(() => {});
    setInterval(() => {
      if ((state.agentActivity || []).some((j) => j && j.running === true)) updateAgentCards();
      renderWorkDot();
    }, 1000);
    $('#btn-workstatus .i').innerHTML = I.pulse;
    $('#btn-more .i').innerHTML = I.more;
    $('#btn-more .chev').innerHTML = I.chevronRight;
    const setNavMore = (open) => { $('#nav-more').hidden = !open; $('#btn-more').setAttribute('aria-expanded', String(open)); $('#btn-more').classList.toggle('open', open); };
    setNavMore(cfg().sidebarMoreOpen === true);
    listen($('#btn-more'), 'click', () => { const open = $('#nav-more').hidden; setNavMore(open); window.api.setConfig({ sidebarMoreOpen: open }); });
    listen($('#btn-workstatus'), 'click', openWorkStatus);
    // 15.5：总览页——所有窗口的 Claude 对话、派活、定时任务、语音和后台部件。
    async function openWorkStatus() {
      const render = async () => {
        const rows = h('div', { class: 'set-card' });
        const jobs = state.agentActivity || [];
        const tasks = state.tasks || [];
        let count = 0;
        for (const t of tasks) {
          count++;
          rows.append(h('div', { class: 'set-row' },
            h('div', { class: 'lbl' }, h('b', null, h('span', { class: 'ws-ico', html: I.chatBubble }), ()=>((t.title || tr("对话")) + (t.running ? '' : tr("（空闲）")))), h('span', { text: ()=>((t.phase ? tr("当前：") + messageUI(t.phase) + ' · ' : '') + tr("工作区 ") + basename(t.cwd || '')) })),
            h('div', { class: 'row-ctrl' },
              t.running ? h('button', { class: 'chip-btn', text: ()=>(tr("中断")), onclick: async () => { await interruptOverviewTask(t); render(); } }) : null,
              h('button', { class: 'chip-btn', text: ()=>(tr("打开看详情")), onclick: () => { close(); window.api.focusTask?.(t.key).catch(() => {}); } }))));
        }
        for (const j of jobs.slice().sort((a, b) => b.startAt - a.startAt)) {
          count++;
          const stuck = j.running === true && Date.now() - j.lastAt >= stuckMsAgent();
          rows.append(h('div', { class: 'set-row' },
            h('div', { class: 'lbl' },
              h('b', null, h('span', { class: 'ws-ico', html: I.bot }), j.name + ' ', h('span', { class: 'tag ' + (j.running === false ? (!j.failed && j.exitCode === 0 ? 'ok' : 'off') : stuck ? 'warn' : 'ok'), text: ()=>(agentStatus(j)) })),
              h('span', { text: ()=>(tr("任务：") + (j.taskHead || '') + (j.readOnly ? tr(" · 只读") : '') + (j.lazy?.length ? ' · ⚠ ' + j.lazy.join('；') : '')) }),
              h('span', { text: ()=>((j.lines?.length ? tr("最近动静：") + (j.lines.at(-1)?.text || '') + '（' + agoText(j.lastAt) + '）' : tr("还没有输出")) + (j.changedCount != null ? tr(" · 改了 ") + j.changedCount + tr(" 个文件") : '')) })),
            h('div', { class: 'row-ctrl' },
              j.running === true ? h('button', { class: 'chip-btn', text: ()=>(tr("打开派活所在对话")), title: ()=>(tr("在侧栏找到发起这次派活的对话")), onclick: () => { close(); openCollab(); } }) : null)));
        }
        for (const s of (cfg().schedules || []).filter((x) => x.enabled)) {
          count++;
          rows.append(h('div', { class: 'set-row' },
            h('div', { class: 'lbl' }, h('b', null, h('span', { class: 'ws-ico', html: I.alarm }), ()=>(tr("定时任务 · ") + s.name)), h('span', { text: ()=>(tr("已启用（到点自动运行；上次结果在「定时任务」页看）")) })),
            h('div', { class: 'row-ctrl' }, h('button', { class: 'chip-btn', text: ()=>(tr("打开定时任务")), onclick: () => { close(); runAppAction('settings.open',{group:'任务'},openSchedules); } }))));
        }
        { // 语音与后台部件
          const wake = document.querySelector('#voice-home-status')?.textContent || '';
          count++;
          rows.append(h('div', { class: 'set-row' },
            h('div', { class: 'lbl' }, h('b', null, h('span', { class: 'ws-ico', html: I.mic }), ()=>(tr("语音"))), h('span', { text: ()=>(wake || tr("状态未知")) })),
            h('div', { class: 'row-ctrl' })));
          window.api.remoteStatus().then((s) => {
            if (!rows.isConnected) return;
            count++;
            rows.append(h('div', { class: 'set-row' },
              h('div', { class: 'lbl' }, h('b', null, h('span', { class: 'ws-ico', html: I.phone }), ()=>(tr("手机远程控制"))), h('span', { text: ()=>(s?.state === 'online' ? tr("已连接") : s?.state === 'off' ? tr("未开启") : tr("连接中/连不上") + (s?.unreachable ? tr("（超过 10 分钟，电脑不再因此保持唤醒）") : '')) }))));
          }).catch(() => {});
        }
        if (!count) rows.append(h('div', { class: 'set-row' }, h('div', { class: 'lbl' }, h('span', { text: ()=>(tr("现在没有在干活的任务。")) }))));
        list.replaceChildren(rows);
      };
      const body = h('div', { class: 'collab' }, h('p', { class: 'hint', style: { margin: '0 0 8px' }, text: ()=>(tr("所有窗口的任务都在这里。黄色表示等待进度，红色表示出错。")) }));
      const list = h('div');
      body.append(list);
      const closer = openModal(()=>(tr("工作状态")), body, { width: 680 });
      const close = () => closer();
      const refresh = setInterval(() => { if (!body.isConnected) { clearInterval(refresh); return; } render(); }, 2000);
      await render();
    }
    listen($('#btn-settings'), 'click', () => runAppAction('settings.open',{},openSettings));
    listen($('#btn-collapse'), 'click', toggleSidebar);
    listen($('#btn-expand'), 'click', toggleSidebar);
    listen($('#btn-finder'), 'click', () => runAppAction('workspace.openFolder',{},()=>window.api.open(activeConv() ? activeConv().cwd : workspace())));
    listen($('#btn-terminal'), 'click', () => runAppAction('workspace.openFolder',{kind:'terminal'},()=>window.api.openTerminal(activeConv() ? activeConv().cwd : workspace())));
    listen($('#btn-resume'), 'click', () => {
      const c = activeConv();
      if (c && c.sessionId) return copyText(resumeCommand(c.sessionId, c.cwd), tr('命令已复制，粘贴到终端即可继续这个对话'));
    });
    listen($('#btn-attach'), 'click', async () => {
      const owner = activeConv();
      if (!owner) return;
      owner.pendingAttachments=(owner.pendingAttachments||0)+1;
      try {
        addAttachments(await window.api.pickFiles(),owner);
        if (activeConv()===owner) input.focus();
      } finally { if(owner)owner.pendingAttachments--; }
    });
    listen($('#pill-model'), 'click', (e) => modelMenu(e.currentTarget));
    listen($('#pill-effort'), 'click', (e) => effortMenu(e.currentTarget));
    listen($('#pill-perm'), 'click', (e) => permMenu(e.currentTarget));
    listen($('#btn-send'), 'click', () => {
      const c = activeConv();
      if (c && c.running && !input.value.trim() && !state.attachments.length) return runAppAction('conversation.stop',{},()=>stopConv(c));
      else return runAppAction('conversation.send',{text:input.value.trim()},()=>sendMessage());
    });
    listen($('#btn-compact'), 'click', () => runAppAction('conversation.send', { text: COMPACT_COMMAND }, () => compactConversation()));
    listen($('#scroll-bottom'), 'click', () => scrollToBottom(true));

    // 侧边栏拖拽宽度
    const resizer = $('#resizer');
    resizer.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const move = (ev) => {
        const w = Math.min(420, Math.max(220, ev.clientX));
        document.documentElement.style.setProperty('--sidebar-w', w + 'px');
      };
      const up = (ev) => {
        document.removeEventListener('mousemove', move);
        unlisten(document, 'mouseup', up);
        return setConfig({ sidebarWidth: Math.min(420, Math.max(220, ev.clientX)) });
      };
      document.addEventListener('mousemove', move);
      listen(document, 'mouseup', up);
    });

    window.api.onMenu('new', uiAction(()=>runAppAction('conversation.new',{},newConversation)));
    window.api.onMenu('settings', uiAction(()=>runAppAction('settings.open',{},openSettings)));
    window.api.onMenu('open-workspace', uiAction(pickWorkspace));
    window.api.onMenu('toggle-sidebar', toggleSidebar);
    window.api.onMenu('toggle-theme', uiAction(()=>runAppAction('theme.set',{theme:document.documentElement.dataset.theme==='dark'?'light':'dark'},toggleTheme)));
    window.api.onMenu('search', () => {
      if (document.body.classList.contains('sidebar-hidden')) toggleSidebar();
      $('#search').focus();
      $('#search').select();
    });
    window.api.onFocusConv(uiAction(focusTaskView));
    window.api.onFocusInput(() => input.focus());
    window.api.onToast((t) => toast(t));
    window.api.onMenu('schedules', uiAction(openSchedules));
    listen(document, 'keydown', (e) => {
      if ($('#group-chat-view').contains(e.target)) return;
      if (e.key === 'Escape' && document.activeElement !== input) {
        const c = activeConv();
        if (c && c.running && !document.querySelector('.modal-mask') && $('#menu').classList.contains('hidden')) return stopConv(c);
      }
      // 随手敲字自动聚焦到输入框
      if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.length === 1 && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) && !document.querySelector('.modal-mask')) input.focus();
    });

    state.rate = cfg().lastRate || null;
    renderUsage();
    setInterval(() => { renderUsage(); refreshProviderQuota(); }, 60000);
    window.Panel.init({ h, $, I, cfg, setConfig, workspace, activeConv, renderMarkdown, highlightCode, toast, copyText, fmtSize, openMenu, closeMenu, confirmDialog, addQuote, enhanceImage, home: () => state.info.home, runAppAction, activate,parkConversation:parkDelegatedConversation,stopConversation:stopConv,conversationFor: (el) => [...state.convs.values()].find((c) => c.thread.contains(el)) });
    if (state.info.devMode) window.__panelDev = { openFirstSetup, newConversation, activeConv, handleEvent, activate, setTheme, renderComposer, setConfig, sendPreferences, addAttachments };
    newConversation();
    refreshSessions();
    if (!state.info.version && !state.info.devMode) {
      const c = activeConv();
      showError(c, tr("没有找到 Claude CLI（尝试的路径：{0}）。\n请确认已安装 claude，或在「设置 → Claude CLI」里手动指定路径。",{0:(state.info.claudePath)}));
    }
    $('#pill-login')?.addEventListener('click', openClaudeLoginPanel);
    renderComposer();
    if (state.info.gptWorkbench) refreshClaudeAuth().catch(() => {});
    if (!state.info.devMode) setTimeout(uiAction(() => (shouldOnboard() ? openFirstSetup() : state.info.gptWorkbench ? undefined : autoSetupCheck())), 1200);
    // 定时刷新列表，与终端里的会话保持同步
    setInterval(() => {
      if (document.hasFocus()) refreshSessions();
    }, 20000);
    await installAppActions();
    await window.api.voiceRendererReady();
  }

  function toggleSidebar() {
    if (!$('#group-chat-view').hidden && window.matchMedia('(max-width: 1000px)').matches) {
      document.body.classList.toggle('group-nav-open');
      return;
    }
    document.body.classList.toggle('sidebar-hidden');
  }

  init().catch((error) => {
    reportError(error);
    $('#conv-list').replaceChildren(h('button', { class: 'btn', text: ()=>(tr("重新加载")), onclick: () => location.reload() }));
  });
})();
