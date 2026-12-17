// Claude 桌面客户端 —— 主进程
// 负责：窗口、读取登录 shell 环境、驱动 claude CLI（stream-json 双向流）、读取 CLI 会话历史、工作区与设置。
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, Notification, Menu, clipboard, screen, globalShortcut, Tray, nativeImage, powerSaveBlocker, powerMonitor } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { pathToFileURL } = require('node:url');
const { atomicWriteJson } = require('./atomic-file');
const { createRemoteFiles } = require('./remote-files');
const { writePrivateMcp } = require('./mcp-config');
const { isDue } = require('./schedule-time');
const {loadAppConfig,validConfig} = require('./app-config');
const {localizeMenu,text:languageText}=require('./ui-language');
const nativeText=(key,params)=>languageText(key,config.language,params);
const {createWebChatManager} = require('./web-chats');
const { createRendererErrorLogger } = require('./voice/renderer-errors');
const { readNetguardStatus } = require('./netguard-status');
const { openSafeExternal, isClaudeUrl } = require('./netguard-browser');
const { prepareGuardedSession } = require('./browser-session-guard');
const { createBuiltinBrowserMcp } = require('./builtin-browser-mcp');
const { createGroupChatStore } = require('./group-chat/store');
const { createGroupChatOrchestrator } = require('./group-chat/orchestrator');
const { chatCompletion } = require('./helpers/chat-client');
const { createCodeBuddyOutput } = require('./helpers/codebuddy-output');
const { createSearchRound } = require('./voice/web-search');

const gptWorkbench=require('./gpt-workbench').configureWorkbench(app,process.env);
require('./helpers-isolation').assertHelpersIsolation(process.env);
const appPaths=require('./app-paths').resolveAppPaths({appData:app.getPath('appData')});
const bundledOrInstalled=name=>{const installed=path.join(DATA_DIR,'tools',name),bundled=path.join(__dirname,'..','build',name);return fs.existsSync(installed)||!fs.existsSync(bundled)?installed:bundled;};
const nativeComponent=name=>{const bundled=path.join(__dirname,'..','build',name);return fs.existsSync(bundled)?bundled:path.join(DATA_DIR,'tools/native',name);};
app.setName(gptWorkbench?'小螃蟹':'桃桃的螃蟹社区版');
const DEFAULT_WORKSPACE = path.join(appPaths.dataDir,'workspace');
const LEGACY_DATA_DIR = path.join(app.getPath('appData'), 'Claude-CLI-Desktop');
const DATA_DIR = appPaths.dataDir;
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
fs.chmodSync(DATA_DIR, 0o700);
for (const name of ['config.json', 'helpers.json', 'config.json.bak', 'helpers.json.bak']) {
  try { fs.chmodSync(path.join(DATA_DIR, name), 0o600); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}
const existingMcpDir = path.join(DATA_DIR, 'mcp');
if (fs.existsSync(existingMcpDir)) {
  fs.chmodSync(existingMcpDir, 0o700);
  for (const entry of fs.readdirSync(existingMcpDir, {withFileTypes:true})) if (entry.isFile()) fs.chmodSync(path.join(existingMcpDir, entry.name), 0o600);
}
app.setPath('userData', DATA_DIR);
app.setPath('sessionData', DATA_DIR);
app.setPath('crashDumps', path.join(DATA_DIR, 'crashes'));
app.setAppLogsPath(path.join(DATA_DIR, 'logs'));
require('./applog').setupLogging(path.join(DATA_DIR, 'logs'));
console.log('启动', app.getVersion(), 'pid=' + process.pid);
migrateLegacyData();

function migrateLegacyData() {
  if (process.env.CD_DATA_DIR || DATA_DIR === LEGACY_DATA_DIR || !fs.existsSync(LEGACY_DATA_DIR)) return;
  console.warn('发现旧版数据目录，已完整保留；请确认后手动迁移：' + LEGACY_DATA_DIR);
}

const CONFIG_FILE = path.join(app.getPath('userData'), 'config.json');
const guardedLauncher = path.join(os.homedir(), '.config/claude-netguard/claude-taotao');
let localNetguard = gptWorkbench || fs.existsSync(path.dirname(guardedLauncher));
const DEFAULT_CONFIG = {
  theme: 'system',              // system | light | dark
  language: 'zh',               // interface only; conversation content stays unchanged
  model: '',                    // '' = CLI 默认
  effort: '',                   // '' = CLI 默认
  permissionMode: 'default',
  remoteSafeMode: true,
  remoteAllowModelSwitch: true,
  officialSafeMode: false,
  disableCliUpdates: false,
  assistantsUseBuiltinProxy: false,
  claudeWindowAllowOfficial: !localNetguard,
  claudePath: '',               // '' = 自动探测
  workspaces: [],
  currentWorkspace: '',
  titles: {},                   // sessionId -> 自定义标题
  pinned: [],                   // 置顶的 sessionId
  notify: true,
  fontSize: 14,
  sidebarWidth: 272,
  sidebarAllWorkspaces: false,
  appendSystemPrompt: '',
  // 新对话第一句话自动附加的提示
  userName: '',
  openingEnabled: true,
  openingPrompt: '回答问题简短回答，用大白话回答我！只说重点，我如果追问了再详细告诉我。',
  delegationAutoOpen:true,delegationAutoArchive:false,delegationArchives:[],
  delegationMode: 'eager',      // 派活积极程度
  browserControlMode: 'both',   // 'both' | 'builtin' | 'chrome'
  hotkey: '',          // 全局快捷键，'' = 关闭
  schedules: [],                // 定时任务
  openAtLogin: false,
  setupAutoInstalled: false,
};

let configWarning = '';
let config = loadConfig();
let shellEnv = null;
const windows = new Set();
const rendererEpochs = new WeakMap();
let voiceWake=null;
let voiceCommands=null;
let lastFocused = null;
const liveWindows = () => [...windows].filter((w) => !w.isDestroyed());
const activeWindow = () => {
  const f = BrowserWindow.getFocusedWindow();
  if (f && windows.has(f)) return f;
  if (lastFocused && !lastFocused.isDestroyed()) return lastFocused;
  return liveWindows()[0] || null;
};
const broadcast = (ch, payload) => liveWindows().forEach((w) => w.webContents.send(ch, payload));
const winOf = (e) => BrowserWindow.fromWebContents(e.sender);
const sessions = new Map(); // convKey -> ClaudeSession
let cliUpdates=null,cliUpdatesPromise=null,cliGlobalVersion=null,cliInfoPromise=null,cliInfoAgain=false;
function cliVersionsDir(){return process.env.CD_CLAUDE_VERSIONS||path.join(DATA_DIR,'claude','versions');}
async function ensureCliUpdates(){
  if(cliUpdates)return cliUpdates;if(cliUpdatesPromise)return cliUpdatesPromise;
  cliUpdatesPromise=(async()=>{
    const env=await loadShellEnv(),bin=findClaude(env);
    const raw=await new Promise(resolve=>execFile(bin,['--version'],{env,timeout:15000,maxBuffer:65536},(e,out)=>resolve(e?'':out.trim())));
    cliGlobalVersion=/^(\d+\.\d+\.\d+)/.exec(raw)?.[1]||null;
    const {createClaudeUpdates}=require('./claude-updates');
    cliUpdates=createClaudeUpdates({versionsDir:cliVersionsDir(),tempRoot:path.join(DATA_DIR,'cli-selfcheck'),currentVersion:()=>cliGlobalVersion,launcherSupportsPin:()=>require('./claude-launcher-status').launcherSupportsPin(env),occupied:()=>[...sessions.values()].filter(s=>s.occupied).length,log:(...codes)=>console.log(...codes)});
    cliUpdates.subscribe(s=>{if(s.current)cliGlobalVersion=s.current;refreshCliInfo().catch(()=>{});});
    if(!gptWorkbench && !config.disableCliUpdates)cliUpdates.start();return cliUpdates;
  })();return cliUpdatesPromise;
}
async function refreshCliInfo(){
  if(cliInfoPromise){cliInfoAgain=true;return cliInfoPromise;}
  cliInfoPromise=(async()=>{
    let info;
    do {
      cliInfoAgain=false;
      const env=await loadShellEnv(),bin=findClaude(env);
      const version=await new Promise(resolve=>execFile(bin,['--version'],{env,timeout:15000,maxBuffer:65536},(e,out)=>resolve(e?null:out.trim())));
      if(bin!==findClaude(env)){cliInfoAgain=true;continue;}
      const actual=/^(\d+\.\d+\.\d+)(?:\s+\(Claude Code\))?$/.exec(version||'')?.[1];
      if(actual)cliGlobalVersion=actual;
      info={claudePath:bin,version:actual?actual+' (Claude Code)':null,configDir:claudeConfigDir(env),home:os.homedir(),platform:process.platform,gptWorkbench,devMode:false,updates:cliUpdates?.status()||null,netguard:typeof readNetguardStatus==='function'?readNetguardStatus():null};
      broadcast('claude:info',info);
    } while(cliInfoAgain);
    return info;
  })();
  try{return await cliInfoPromise;}finally{cliInfoPromise=null;}
}

// ---------- 工具目录（自动安装的 CLI / 扩展放在数据目录里） ----------
process.env.CD_ZCODE_SHIM = process.env.CD_ZCODE_SHIM || appPaths.zcodeShim;
// 官方 Claude 首次登录：授权只由受保护的 CLI 发起。测试替身仅在候选版开发自测
// （CD_DEV_SCRIPT）里生效，正常运行时始终使用 config.claudePath 对应的保护入口。
const claudeLoginTestBin = process.env.CD_DEV_SCRIPT && gptWorkbench ? process.env.CD_CLAUDE_LOGIN_TEST_BIN : '';
const claudeCliPath = claudeLoginTestBin || guardedLauncher;
const { createSetup } = require('./setup');
const setup = createSetup({ useBuiltinProxy:()=>config.assistantsUseBuiltinProxy===true, guardedClaudePath: claudeCliPath, dataDir: DATA_DIR, getEnv: () => loadShellEnv(), findBin: (env, name) => findBin(env, name), paths:appPaths,getModelDownload:()=>voiceDownload });
process.env.CD_MCP_MODULES = path.join(setup.MCP_DIR, 'node_modules');

const claudeLogin = require('./claude-login').createClaudeLogin({
  guardedClaudePath: claudeCliPath,
  // Keep temporary links off removable data drives.
  dataDir:DATA_DIR,
  home: os.homedir(),
  ...(claudeLoginTestBin && process.env.CD_CLAUDE_LOGIN_TEST_CHROME ? { chromePath: process.env.CD_CLAUDE_LOGIN_TEST_CHROME } : {}),
});

// ---------- 协作中心 ----------
process.env.CD_HELPERS_FILE = process.env.CD_HELPERS_FILE || path.join(DATA_DIR, 'helpers.json');
const helpersStore = require('./helpers/store');
if(gptWorkbench)require('./gpt-workbench').initialHelpers(helpersStore,process.env.CD_HELPERS_FILE);
const { providerUsable, httpAllowed } = require('./renderer/provider-usable');
const {createTitleService,projectName}=require('./session-titles');
const {titlePrompt,titleSecrets,generateTitleTask}=require('./title-model');
const TITLE_CACHE_FILE=path.join(DATA_DIR,'session-titles.json');
const sessionTitles=createTitleService({
  readCache:()=>{try{if(fs.statSync(TITLE_CACHE_FILE).size>1024*1024)return [];return JSON.parse(fs.readFileSync(TITLE_CACHE_FILE,'utf8'));}catch{return [];}},
  writeCache:records=>atomicWriteJson(TITLE_CACHE_FILE,records,{backup:false}),
  generate:firstMessage=>generateTitleTask({helpers:helpersStore.loadHelpers(),firstMessage}),
});
const providerCatalog = require('./helpers/providers');
const {createQuotaService} = require('./helpers/quota');
const {createProviderQuotaBridge,providerIdFromModel,publicQuota} = require('./provider-quota');
const providerQuotaService = createQuotaService();
const providerQuota = createProviderQuotaBridge({getProviders:()=>helpersStore.loadHelpers().providers||[],service:providerQuotaService,onUpdate:()=>publishRemoteState()});
const { createRemote, slim: remoteSlim } = require('./remote');
const { createUploads, uploadRoot } = require('./remote-upload');
const {createDownloads}=require('./remote-download');
const MCP_SERVER = path.join(__dirname, 'helpers', 'mcp-server.js');
let helpersVersion = 0;

// 派活积极程度：eager（积极，默认）= 能派的都派；balanced（平衡）= 只派简单重复的活
const MODEL_CODING_ROUTE = '需要协作中心的对话模型亲自写代码、改文件或跑测试时，直接用 mcp__helpers__run_agent，agent="claude-window"，model 选工具列出的该模型 ID，read_only=false。指定 CLI 助手时，agent 填该 CLI 名称。ask_model 用于文字咨询或审阅。主模型检查实际改动和测试结果。';
const DELEGATION_EAGER = `你运行在「小螃蟹」中，配有「协作中心」工具（mcp__helpers__*），可以调用其他 AI 编程助手和模型一起干活。用户希望你【尽量调用它们】，你当总指挥：
【最高原则：质量和稳定第一，省 token 第二】由当前主模型负责拆分任务和验收。派活是为了省额度，但绝不能以出 bug 为代价：
- 架构设计、核心逻辑、跨多个文件的改动、安全相关、难排查的 bug，由你亲自做，或交给最强的模型并严格审核；
- 派出去的活必须验收：读改动、跑测试/构建，确认没问题才算完成；助手做不好就换人或自己改，不要将就；
- 大项目先想清楚方案、分步做、每步验证，宁可多花一点 token，也要保证系统稳定可靠。
- 边界清楚、能验证的写代码、写测试、写文档、批量处理、生成图片的活，优先用 run_agent 派给编程助手去做：
  · 普通编码 / 测试 / 文档：优先已启用的便宜快速助手（如 zcode、dsh 等）；
  · 较难的编码子任务：codex 或其他更强的助手；
  · 【模型以用户的设置为准】：每个助手用的模型是用户在协作中心选的（见 run_agent 工具说明）。派活时不要传 model，就用用户选的模型；只有用户在对话里点名「用某某助手 + 某某模型」时，才把那个模型填进 model 参数；
  · 图片、图标、logo、PNG：generate_image（默认 Codex 画图）；视频：generate_video；
  · 纯文本类杂活（翻译、改写、总结、出测试数据）：ask_model 交给便宜的对话模型。
- 【一个任务只交给一个助手】：从上面挑一个最合适（够用里最便宜）的助手，把整个任务交给它，不要同时派给多个助手；只有它失败或做不好时，才换另一个助手重做。需要图片时可以另外用 generate_image 画图。派活时把目标、文件路径、约束和验收标准写清楚。
- 你负责：拆任务、审核结果（读改动的文件、跑测试）、发现问题就让助手重做或亲自修正、最后汇总。
- 只有纯聊天问答、一两行的小改动、或者助手失败了，才由你亲自动手。
- 回复里说明每部分是哪个助手做的、你审核的结论。`;

// 扩展工具：Claude 按需自动调用，不必等用户 @
const EXTENSIONS_PROMPT = `你还配有一些扩展工具，遇到合适的场景请【主动直接调用】，不需要等用户 @ 或确认：
- 联网搜索、查资料、看网页：优先用 mcp__glm-search__*（搜索）、mcp__glm-reader__*（读网页），读 GitHub 开源仓库用 mcp__glm-zread__*（都走智谱套餐额度，省 Claude 额度）；
- 需要操作网页（登录后的页面、点击、填表、截图）：优先使用内置浏览器工具 mcp__builtin_browser__*（不用打开外部 Google Chrome 即可直接在小螃蟹里开网页、点击、填表、截图和测试 localhost）；只有需要外部独立 Google Chrome 扩展或用户明确指定外部浏览器时才用 mcp__browser__*；
- 操作 Mac 时遵守用户明确指定的方式。普通任务和 @电脑控制 优先用已启用的 App 自带命令或窗口控件。打开 App 可按名称启动，不用截屏找 Dock。网页优先读页面结构。
- 播放系统“音乐”里的歌曲时，如 Mac 自动化已启用，直接调用 mcp__mac__execute_script，language=javascript，script_path=${JSON.stringify(path.join(__dirname,'window-control','play-music.js'))}，arguments=[歌名,歌手（未知传空字符串）]，timeout_seconds=15。它会启动音乐、在资料库匹配并核实播放状态。playing 才算成功。not_in_library 仅表示本地资料库没找到，可在该 App 的在线曲库按名称查找；权限、登录或订阅拦住时告诉用户具体原因。
- @后台窗口控制 限定目标窗口。目标 App 未运行可用 launch_app 按标识后台启动（系统音乐是 com.apple.Music），再 list_windows、read_window；重复同类按钮用 compact=true 读一次，核对组内的名称和数量，目标涵盖整组才用 press_many，再读一次验收。控件树只有标题栏或空分组时，截一次目标窗口，直接读工具返回的 window_ocr 文字；文字不是可点击控件。仅有图片占位、OCR 没读到文字或截图报错时，说明拿到了什么，不能断言窗口空白或猜测是移出屏幕所致。权限报错直接说明；同一画面连续两次没有新信息就停止盲试，不能改用命令行截屏或再找视觉模型猜坐标。
- 测试和修复 Mac 软件时，通过 mcp__window__* 选择测试窗口、检查控件或截图、后台操作并读回结果。后台不支持某一步时说明具体原因，不要自行切换到全局鼠标、AppleScript、快捷键或剪贴板。网页测试优先用浏览器工具。
- 修复界面故障时先从正常入口复现，修复后重新启动或刷新，用相同步骤复测。汇报原错误、改动和复测观察；单元测试与实际界面结果分别说明。
- 用户需要 App logo、图标或图片素材时，调用 mcp__helpers__generate_image，已启用 Codex 时选择 model=codex，指定项目文件路径，并检查返回的图片。视频用 generate_video。`;

const DELEGATION_PROMPT = `你运行在「Claude 桌面版」中，并配有「协作中心」工具（mcp__helpers__*），可以调用其他模型和编程助手。你是主力和总负责人：
【最高原则：质量和稳定第一，省 token 第二】由当前主模型负责拆分任务和验收。派活是为了省额度，但绝不能以出 bug 为代价：
- 架构设计、核心逻辑、跨多个文件的改动、安全相关、难排查的 bug，由你亲自做，或交给最强的模型并严格审核；
- 派出去的活必须验收：读改动、跑测试/构建，确认没问题才算完成；助手做不好就换人或自己改，不要将就；
- 大项目先想清楚方案、分步做、每步验证，宁可多花一点 token，也要保证系统稳定可靠。
- 简单、重复、量大、边界清晰的工作（批量改写/翻译/总结、样板代码、测试数据、按明确规格的小功能、补测试和文档等），优先交给更便宜的助手完成，节省额度；架构设计、关键逻辑、需要完整上下文的复杂问题由你亲自完成。
- 需要图片素材（图标、logo、按钮图、插画）时用 generate_image 生成并保存到项目里；需要视频时用 generate_video。
- 派出去的结果必须审核：run_agent 返回后检查它改动的文件（读文件、看 diff、运行测试），ask_model 的输出核对后再采用；发现问题就修正或让它重做。
- 回复里简要说明哪些部分交给了哪个助手、你审核后的结论。`;

const OFFICIAL_SAFE_PROMPT = `【官方 Claude 安全节奏模式】当前为官方订阅主会话：保持正常人类交互节奏，避免无意义的高频连续试错或盲目并发；大批量改写、样板代码、重复测试等重活优先通过 run_agent(agent="claude-window") 交给第三方模型完成，你负责关键设计与最终验收。`;

const SANDBOX_DELEGATION_PROMPT = `【安全沙箱能力边界与自动委派】为保护官方 Claude 账号不漏 IP、不被封，本主会话运行在严格的网络隔离沙箱内：普通 HTTPS 外网请求（curl / npm / git https / python urllib / node fetch）自动走护栏代理；但直接 SSH/SCP、访问本机服务端口（localhost / 127.0.0.1 开发服务器或数据库）、局域网地址或原始 TCP/DNS 会被沙箱内核拦截（Operation not permitted / Connection refused）。遇到任何因沙箱权限受限无法直接完成的操作时，不要放弃也不要推给用户手动去终端执行：
- 需要 SSH/SCP 连接服务器、访问 localhost 调试端口/数据库、或执行需要直连网络的命令与集成测试：主动调用 mcp__helpers__run_agent 派给沙箱外的已启用助手完成（首选 codex 且 read_only 必须为 false；或 zcode / cursor / agy / dsh / claude-window 第三方模型）。如只需只读排查，在 task 中明确要求不修改本地与远端文件；完成后由你验收结果。
- 需要打开浏览器访问网页、操作页面、截图或测试 localhost 网页：优先直接调用内置浏览器 mcp__builtin_browser__*（无需打开外部 Chrome），或根据需要调用外部 Chrome 浏览器 mcp__browser__*（两者均已在沙箱外桥接运行，可直接访问公网与 localhost）。
- 【账号安全铁律】严禁要求任何沙箱外助手执行官方 claude 命令、登录官方 Claude 账号或读取 ~/.claude 凭证。`;

// ---- 其他模型单独使用 ----
const {startProxy} = require('./helpers/proxy');
const {createChatGPTAccount,PLAN_ID}=require('./chatgpt-account');
const chatgptAccount=createChatGPTAccount({dataDir:DATA_DIR,safeStorage:require('electron').safeStorage,shell});
const chatgptOwnership=require('./chatgpt-ownership').createChatGPTOwnership({file:path.join(DATA_DIR,'chatgpt-session-owners.json'),activeProfile:()=>chatgptAccount.activeProfile()});
let chatgptSnapshot={models:[]}, chatgptSnapshotEpoch;
function catalogProvider(id){
  if(id===PLAN_ID)return chatgptAccount.provider();
  return (helpersStore.loadHelpers().providers||[]).find(p=>p.id===id && p.enabled!==false);
}
const modelEffort = require('./renderer/model-effort');
const personal=require('./personal-workbench').personalWorkbench(DATA_DIR);
// Community betas do not trust the private installer or its update signing key.
const managedInstall=false;
const appRelease=require('./application-release').createRelease({dir:DATA_DIR,version:app.getVersion(),appName:app.getName(),
  id:'org.taotao.crab.community',bundle:null,key:null});
handle('app:release',(_e,kind,options)=>appRelease.action(kind,options));
let proxyPromise = null;
function ensureProxy() {
  if (!proxyPromise) {
    proxyPromise = startProxy(catalogProvider);
  }
  return proxyPromise;
}

async function externalModelEnv(model, effort = '') {
  if (!model || !model.startsWith('ext:')) return null;
  const pid = providerIdFromModel(model);
  const mid = model.slice(model.indexOf('/',4)+1);
  const prov = await catalogProvider(pid);
  if(pid===PLAN_ID && !prov)return {error:'请在协作中心连接 ChatGPT 账号并授权套餐用量。'};
  if(pid===PLAN_ID && prov)chatgptSnapshot={...chatgptSnapshot,models:prov.models};
  // 20.3：本机/局域网地址可以不填密钥（providerUsable 统一判断）。
  if (!prov || (pid!==PLAN_ID && !providerUsable(prov))) return { error: '找不到已启用的模型服务，请在协作中心检查配置，或换回 Claude 模型。' };
  const entry = (prov.models || []).find(m => m.id === mid && m.kind === 'chat' && m.enabled !== false);
  if (!entry) return { error: '当前模型已停用或移除，请在模型菜单重新选择已启用的对话模型。' };
  if (effort && !modelEffort.supported(prov,mid).includes(effort)) return {error:'当前模型不支持这个思考档位'};
  let base;
  if (prov.protocol !== 'anthropic') {
    const { port, token } = await ensureProxy();
    base = `http://127.0.0.1:${port}/p/${token}/${encodeURIComponent(prov.id)}` + (effort ? `/effort/${effort}` : '')
      + (pid===PLAN_ID ? '/profile/'+encodeURIComponent(prov.chatgptProfileId) : '');
  }
  return {
    model: mid,
    label: `${mid} · ${prov.name}`,
    chatgptProfileId: pid===PLAN_ID ? prov.chatgptProfileId : null,
    env: prov.protocol === 'anthropic' ? {
      ...providerCatalog.nativeClaudeEnv(prov,mid),
      ...(effort ? {CLAUDE_CODE_EXTRA_BODY:JSON.stringify(modelEffort.apply(prov,mid,effort,{}))} : {})
    } : {
      ANTHROPIC_BASE_URL: base,
      ANTHROPIC_AUTH_TOKEN: 'local-proxy',
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_MODEL: mid,
      ANTHROPIC_DEFAULT_OPUS_MODEL: mid,
      ANTHROPIC_DEFAULT_SONNET_MODEL: mid,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: mid,
      ANTHROPIC_SMALL_FAST_MODEL: mid,
      CLAUDE_CODE_SUBAGENT_MODEL: mid,
      ...(Number.isSafeInteger(entry.contextWindow) && entry.contextWindow >= 16000 ? {
        CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(entry.contextWindow),
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(entry.contextWindow),
      } : {}),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    },
  };
}

function helpersActive() {
  const h = helpersStore.loadHelpers();
  if (!h.enabled) return false;
  // 20.3：无密钥的本地模型（本机/局域网）也算可用。
  const hasModels = (h.providers || []).some((p) => providerUsable(p) && (p.models || []).some((m) => m.enabled !== false));
  const hasAgents = Object.values(h.agents || {}).some((a) => a.enabled);
  // B2：启用中的自定义命令行助手也算——只配了自定义助手时 MCP 也要挂载。
  const hasCustomAgents = (h.customAgents || []).some((c) => c && c.enabled !== false);
  return hasModels || hasAgents || hasCustomAgents;
}

function findBin(env, name) {
  for (const dir of (env.PATH || '').split(':')) {
    const p = path.join(dir, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {}
  }
  return null;
}

function findNode(env) {
  for (const dir of (env.PATH || '').split(':')) {
    const p = path.join(dir, 'node');
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {}
  }
  return null;
}

// 挂到 claude 上的 MCP 服务：协作中心 + 内置扩展（电脑控制等）+ 自定义 MCP。没有任何服务时返回 null
function writeMcpConfig(convKey, cwd, env, useHelpers, live = false) {
  const servers = {};
  const helpersAuth = useHelpers && typeof claudeWindowBridge !== 'undefined' ? claudeWindowBridge.authFor(convKey) : {};
  if (useHelpers) {
    servers.helpers = {
      type: 'stdio',
      command: process.execPath,
      args: [MCP_SERVER],
      // B1：显式传数据目录（CD_DATA_DIR 在别处有「测试模式」含义，不复用）——
      // mcp-server 的待安装通知与派活实时步骤都写到这里。
      env: { ELECTRON_RUN_AS_NODE: '1', CD_HELPERS_FILE: process.env.CD_HELPERS_FILE, CD_WORKSPACE: cwd, CD_ZCODE_SHIM: process.env.CD_ZCODE_SHIM, CD_MCP_MODULES: process.env.CD_MCP_MODULES, CD_HELPER_READ_ONLY: env.CD_HELPER_READ_ONLY || '0', CD_HELPER_DATA_DIR: DATA_DIR, CD_ASSISTANT_PROXY:typeof config!=='undefined'&&config.assistantsUseBuiltinProxy===true?'1':'0', ...helpersAuth, CD_NO_CLAUDE_WINDOW:typeof sessions!=='undefined'&&sessions.get(convKey)?.delegated?'1':'0',CD_CLAUDE_WINDOW_NO_OFFICIAL:typeof config!=='undefined'&&config.claudeWindowAllowOfficial===false?'1':'0',CD_CLAUDE_WINDOW_EXTRA_MODELS:typeof claudeWindowPlanModels==='function'?claudeWindowPlanModels().join(','):'' },
    };
  }
  // 扩展里有原生模块，用系统 Node 运行（Electron 自带的 Node 版本不同）
  const nodeBin = findNode(env);
  Object.assign(servers, helpersStore.extensionServers(helpersStore.loadHelpers(), nodeBin, DATA_DIR, env.CD_HELPER_READ_ONLY === '1'));
  const hExt = helpersStore.loadHelpers().extensions || {};
  const browserMode = typeof config !== 'undefined' && config.browserControlMode ? config.browserControlMode : 'both';
  if ((hExt.browser || browserMode === 'builtin') && browserMode !== 'chrome' && env.CD_HELPER_READ_ONLY !== '1' && helpersAuth.CD_CLAUDE_WINDOW_URL && helpersAuth.CD_CLAUDE_WINDOW_TOKEN) {
    servers.builtin_browser = {
      type: 'http',
      url: helpersAuth.CD_CLAUDE_WINDOW_URL.replace(/\/delegate$/, '/mcp/builtin-browser'),
      headers: { Authorization: 'Bearer ' + helpersAuth.CD_CLAUDE_WINDOW_TOKEN },
    };
  }
  if (browserMode === 'builtin') {
    delete servers.browser;
  } else if (servers.browser && env.CD_HELPER_READ_ONLY !== '1' && helpersAuth.CD_CLAUDE_WINDOW_URL && helpersAuth.CD_CLAUDE_WINDOW_TOKEN && !env.ANTHROPIC_BASE_URL) {
    // 官方 Claude 在 Seatbelt 沙箱内运行，Chrome 会在沙箱中崩溃；把 mcp__browser__* 桥接到主进程外的 @playwright/mcp HTTP 守护进程。
    servers.browser = {
      type: 'http',
      url: helpersAuth.CD_CLAUDE_WINDOW_URL.replace(/\/delegate$/, '/mcp/browser'),
      headers: { Authorization: 'Bearer ' + helpersAuth.CD_CLAUDE_WINDOW_TOKEN },
    };
  }
  if (live) {
    // The original CLI process was launched in plan mode. Its replacement
    // window server must receive the newly approved mode explicitly.
    if (servers.window) servers.window.env={...servers.window.env,CD_HELPER_READ_ONLY:'0'};
    return servers;
  }
  if (!Object.keys(servers).length) return null;
  const dir = path.join(DATA_DIR, 'mcp');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const file = path.join(dir, convKey.replace(/[^\w-]/g, '_') + '.' + crypto.randomUUID() + '.json');
  writePrivateMcp(file, servers, env);
  return file;
}

function loadConfig() {
  const existed=fs.existsSync(CONFIG_FILE);
  const c=loadAppConfig(CONFIG_FILE,DEFAULT_CONFIG,message=>{configWarning=message;console.warn(message);});
  // 新手引导只给全新安装：升级上来的老用户已有配置文件，直接视为看过。
  localNetguard ||= c.claudePath === guardedLauncher;
  if (localNetguard) {
    c.claudePath = guardedLauncher;
    c.disableCliUpdates = true;
    c.claudeWindowAllowOfficial = false;
  }
  if(c.onboardingDone===undefined)c.onboardingDone=existed;
  return c;
}

function saveConfig() {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  atomicWriteJson(CONFIG_FILE, config, {validate:validConfig});
}

// ---------- 环境 ----------
// 从 Finder 启动的 App 拿不到 shell 里的 PATH / CLAUDE_CONFIG_DIR，所以从登录 shell 里读一次
function fixMojibake(v) {
  if (typeof v !== 'string' || !/[\u0080-\u00ff]/.test(v) || /[^\u0000-\u00ff]/.test(v)) return v;
  const fixed = Buffer.from(v, 'latin1').toString('utf8');
  return fixed.includes('\ufffd') ? v : fixed;
}

function loadShellEnv() {
  if (shellEnv) return Promise.resolve(shellEnv);
  return new Promise((resolve) => {
    const sh = process.env.SHELL || '/bin/zsh';
    execFile(sh, ['-ilc', 'env -0'], { timeout: 8000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout) => {
      const env = { ...process.env };
      if (!err && stdout) {
        for (const part of stdout.split('\0')) {
          const i = part.indexOf('=');
          if (i > 0) env[part.slice(0, i)] = part.slice(i + 1);
        }
      }
      // 从命令行用 open 启动时，带中文的环境变量可能被转成乱码（UTF-8 被当成 Latin-1），这里还原
      for (const k of Object.keys(env)) env[k] = fixMojibake(env[k]);
      if (env.CLAUDE_CONFIG_DIR && !fs.existsSync(env.CLAUDE_CONFIG_DIR)) delete env.CLAUDE_CONFIG_DIR;
      // 开发时可能从 Claude Code 里启动，去掉嵌套标记
      for (const k of Object.keys(env)) {
        if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_') || k === 'ELECTRON_RUN_AS_NODE') delete env[k];
      }
      const extra = [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', ...setup.extraPath];
      env.PATH = [...new Set([...setup.extraPath,...extra,...(env.PATH || '').split(':')].filter(Boolean))].join(':');
      // A login shell must not restore the parent App's production helper/config paths.
      for(const key of ['CD_DATA_DIR','CD_HELPERS_FILE','CD_MCP_MODULES','CD_ZCODE_SHIM','HOME','CLAUDE_CONFIG_DIR'])if(process.env[key]!==undefined)env[key]=process.env[key];
      require('./helpers-isolation').assertHelpersIsolation(env);
      shellEnv = env;
      resolve(env);
    });
  });
}

function findClaude(env) {
  if (typeof localNetguard !== 'undefined' && localNetguard) {
    if (config.claudePath !== guardedLauncher) throw new Error('官方 CLI 隔离入口配置无效');
    return config.claudePath;
  }
  if(!config.disableCliUpdates && typeof cliUpdates!=='undefined' && cliUpdates?.selectedPath())return cliUpdates.selectedPath();
  if (config.claudePath && fs.existsSync(config.claudePath)) return gptWorkbench ? require('./gpt-workbench').workbenchClaude(config.claudePath) : config.claudePath;
  for (const dir of env.PATH.split(':')) {
    const p = path.join(dir, 'claude');
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return gptWorkbench ? require('./gpt-workbench').workbenchClaude(p) : p;
    } catch {}
  }
  return 'claude';
}

function claudeConfigDir(env) {
  const selected=!config.disableCliUpdates && typeof cliUpdates!=='undefined'?cliUpdates?.selectedPath?.():null;
  if(selected && !gptWorkbench)env=require('./claude-native-env').nativeLaunchContext(selected,env||{},env?.HOME||os.homedir()).env;
  return (env && env.CLAUDE_CONFIG_DIR) || path.join(os.homedir(), '.claude');
}

function projectDirFor(cwd, env) {
  return path.join(claudeConfigDir(env), 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
}

// ---------- Claude 会话（一个 CLI 进程 = 一个对话） ----------
const {createClaudeSession}=require('./claude-session');
const ClaudeSession=createClaudeSession({
  prepareLaunch:prepareClaudeLaunch,
  signature:o=>[o.cwd,o.model,o.effort,o.permissionMode,config.appendSystemPrompt, typeof personal!=='undefined'?personal.profileKey:'', config.userName,config.delegationMode,config.officialSafeMode?'1':'0',helpersVersion,typeof cliUpdates!=='undefined'?cliUpdates?.status().current:'',
    (o.model||'').startsWith('ext:')&&providerIdFromModel(o.model)===PLAN_ID?chatgptAccount.profileEpoch():''].join('|'),
  accountEpoch:()=>chatgptAccount.profileEpoch(),
  authorize:(accountId,sessionId,...context)=>(accountId||sessionId)&&chatgptOwnership.authorize(accountId,sessionId,...context),
  bindNew:(id,profileId,model)=>chatgptOwnership.bind(id,profileId,model),
  onEvent:emitSessionEvent,
  onUnknownType:type=>console.warn('CLI_UNKNOWN_MESSAGE_TYPE',type),
  onInterrupt:session=>typeof claudeWindowJobs!=='undefined'?claudeWindowJobs.cancelParent(session.convKey):undefined,
  onRate:(info,session)=>{if(!(session.opts.model||'').startsWith('ext:')){config.lastRate={...info,at:Date.now()};saveConfig();}},
  notifyDone,
});
async function prepareClaudeLaunch(opts,sessionId,convKey) {
    if(typeof claudeWindowBridge!=='undefined')await claudeWindowBridge.ready;
    const baseEnv = { ...(await loadShellEnv()) };
    const bin = findClaude(baseEnv);
    const launchContext=!gptWorkbench && !config.disableCliUpdates && cliUpdates?.selectedPath?.()?require('./claude-native-env').nativeLaunchContext(bin,baseEnv,opts.cwd):{env:baseEnv,cwd:opts.cwd};
    const env=launchContext.env;
    // 「其他模型」：model 形如 ext:<服务商 id>/<模型 id>，让 Claude CLI 改连这个服务商
    const ext = await externalModelEnv(opts.model,opts.effort);
    if (ext && ext.error) {
      throw new Error(ext.error);
    }
    const args = [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-prompt-tool', 'stdio',
    ];
    if (ext) {
      delete env.CLAUDE_CODE_OAUTH_TOKEN;
      Object.assign(env, ext.env);
      args.push('--model', ext.model);
    } else {
      delete env.ANTHROPIC_BASE_URL;
      if (opts.model) args.push('--model', opts.model);
      if (opts.effort) args.push('--effort', opts.effort);
    }
    if (opts.permissionMode) args.push('--permission-mode', opts.permissionMode);
    if (sessionId) args.push('--resume', sessionId);
    const useHelpers = helpersActive();
    const officialSafe = !ext && typeof config !== 'undefined' && config.officialSafeMode === true && !sessions.get(convKey)?.delegated;
    const namePrompt = config.userName ? `用户的名字叫「${config.userName}」。每次回答都要亲切地称呼用户为「${config.userName}」。` : '';
    let delegation = '';
    if (useHelpers) {
      delegation = sessions.get(convKey)?.delegated
        ? '你是接单的编程协作者。在当前工作区亲自使用工具完成分配的修改和测试，向主对话报告实际改动、测试结果和阻碍。'
        : [officialSafe || config.delegationMode === 'balanced' ? DELEGATION_PROMPT : DELEGATION_EAGER, MODEL_CODING_ROUTE].join('\n');
    }
    const phoneFilesPrompt='用户要从手机拿文件或打包代码时，把文件或文件夹的工作区相对路径写成 Markdown 链接回复即可，手机上可以直接下载；不要上传到任何外部网站。';
    const compactPreservePrompt='每次压缩上下文（无论是自动压缩还是 /compact）时，必须完整保留：1) 用户的核心主任务目标与验收标准（主任务绝不能丢失）；2) 所有已确认的约束与禁止事项；3) 关键文件路径与核心结论；4) 当前进度与剩余待办。';
    const sandboxPrompt = !ext && useHelpers && !sessions.get(convKey)?.delegated && typeof SANDBOX_DELEGATION_PROMPT === 'string' ? SANDBOX_DELEGATION_PROMPT : '';
    const systemPrompt = [phoneFilesPrompt,compactPreservePrompt,namePrompt, config.appendSystemPrompt, typeof personal!=='undefined'&&!String(convKey).startsWith('group-')?personal.prompt(false):'', officialSafe && typeof OFFICIAL_SAFE_PROMPT === 'string' ? OFFICIAL_SAFE_PROMPT : '', sandboxPrompt, delegation, EXTENSIONS_PROMPT].filter(Boolean).join('\n\n');
    if (systemPrompt) args.push('--append-system-prompt', systemPrompt);
    env.CD_HELPER_READ_ONLY = opts.permissionMode === 'plan' ? '1' : '0';
    if(typeof chatgptAccount!=='undefined' && typeof chatgptSnapshot!=='undefined' && (!Array.isArray(chatgptSnapshot?.models) || !chatgptSnapshot.models.length)){
      try{const snap=await chatgptAccount.action('status');if(snap&&Array.isArray(snap.models)){chatgptSnapshot=snap;chatgptSnapshotEpoch=chatgptAccount.profileEpoch();}}catch{}
    }
    const mcpFile = writeMcpConfig(convKey, launchContext.cwd, env, useHelpers);
    if (mcpFile) args.push('--mcp-config', mcpFile);
    let approvedServers;
    if (opts.permissionMode === 'plan') {
      // Plan mode exposes only explicitly read-only servers. After the user
      // approves ExitPlanMode, reconnect tools in the same live conversation.
      args.push('--strict-mcp-config');
      approvedServers = () => writeMcpConfig(convKey,launchContext.cwd,{...env,CD_HELPER_READ_ONLY:'0'},helpersActive(),true);
    }
    // 派给编程助手 / 生成视频可能要很久，放宽 MCP 工具超时
    env.MCP_TOOL_TIMEOUT = env.MCP_TOOL_TIMEOUT || String(40 * 60 * 1000);
    // 打开文件检查点，才能「对话回退」
    env.CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING = '1';
    env.DISABLE_AUTOUPDATER='1';env.DISABLE_UPDATES='1';
    return {bin,args,env,cwd:launchContext.cwd,mcpFile,approvedServers,external:ext ? ext.label : null,accountId:ext?.chatgptProfileId||null,version:cliUpdates?.status().current||cliGlobalVersion};


}
function emitSessionEvent(session,msg) {
    if(session.pendingUploadPaths?.size&&session.sessionId){
      try{bindSessionUploads(session);}catch{console.warn('SESSION_UPLOAD_OWNERSHIP_SAVE_FAILED');}
    }
    if(typeof claudeWindowJobs!=='undefined')claudeWindowJobs.onEvent(session,msg);
    if(session.voiceFeedbackPending&&['app_error','app_exit','app_interrupted'].includes(msg.type)&&typeof voiceExecutionFeedback!=='undefined'){
      session.voiceFeedbackPending=false;voiceExecutionFeedback.result(session,msg);
    }
    if(session.voicePlanTitle && session.sessionId)persistVoicePlanTitle(session);
    if(msg.type==='stream_event' && msg.event?.type==='message_start')session.currentStreamId=msg.event.message?.id||null;
    if (msg.type === 'result') console.log(`对话 ${session.convKey} 本轮结束：${msg.subtype}${msg.is_error ? '（出错）' : ''} 用时 ${Math.round((msg.duration_ms || 0) / 1000)}s`);
    else if (msg.type === 'control_request' && msg.request && msg.request.subtype === 'can_use_tool'){
      // 13A 权限播报：真实 can_use_tool 控制事件（permissions.set 之后必 emit）。
      // 固定工具分类概述，绝不进工具参数/命令正文；key 每请求唯一。
      if (typeof appActions!=='undefined'&&appActions?.announceEvent) try {
        const toolName=msg.request.tool_name;
        appActions.announceEvent('permission',{key:'perm:'+session.convKey+':'+msg.request_id,toolName:typeof toolName==='string'?toolName:''});
      } catch {}
      if(remote&&remote.online())remote.send({t:'notify',title:'有任务需要确认',tag:'permission-'+session.convKey});
    }
    else if (msg.type === 'app_error' || msg.type === 'app_exit'){
      console.log(`对话 ${session.convKey} ${msg.type}`, msg.message || msg.error || '');
      // 13A 出错播报：固定概述（不念错误正文，正文可能带路径/参数）。
      // app_interrupted 与用户刚中断的这一轮都不算出错，不播。
      if (typeof appActions!=='undefined'&&appActions?.announceEvent&&!userInterruptedTurn(session)) try { appActions.announceEvent('task-error',{key:'err:'+session.convKey+':'+runIdentity(session),title:session.displayTitle||config.titles[session.sessionId]||'小螃蟹'}); } catch {}
      if(remote&&remote.online()&&!userInterruptedTurn(session))remote.send({t:'notify',title:'任务遇到了问题',tag:'task-'+session.convKey});
    }
    const payload = { convKey: session.convKey, msg };
    if (remote && remote.online()) remote.send({ t: 'event', convKey: session.convKey, msg: msg.type === 'user' || msg.type === 'assistant' ? remoteSlim(msg) : msg });
    if (msg.type==='app_title') broadcast('claude:event',payload);
    else if (session.owner && !session.owner.isDestroyed()) session.owner.send('claude:event', payload);
    else broadcast('claude:event', payload); // 发起的窗口已关闭：交给其他窗口
    publishTaskState();
    if(msg.type==='result' && session.titleSeed!==undefined && !session.titleAttemptStarted){
      session.titleAttemptStarted=true;
      completeSessionTitle(session).catch(()=>{}); // Optional title failure never affects the conversation.
    }
}

// 用户刚中断的这一轮：CLI 可能以出错结束，但这不是故障，不播报出错。
function userInterruptedTurn(session){return session.userInterruptTurn!==undefined&&session.userInterruptTurn===session.turnId;}
function persistVoicePlanTitle(session){
  if(!session.sessionId || !session.voicePlanTitle)return;
  try{
    if(!config.titles[session.sessionId]){
      config.titles[session.sessionId]=session.voicePlanTitle;
      try{saveConfig();}catch(error){delete config.titles[session.sessionId];throw error;}
    }
    delete session.voicePlanTitle;
  }catch{
    if(!session.voiceTitleWarned){session.voiceTitleWarned=true;console.warn('语音方案标题尚未保存，将在下一条会话事件重试');}
  }
}
function announceSessionTitle(session,title){
  session.displayTitle=title;
  emitSessionEvent(session,{type:'app_title',title,sessionId:session.sessionId||null,cwd:session.opts.cwd});
}
function initializeSessionTitle(session,content,titleSeed){
  let first=typeof titleSeed==='string'?titleSeed:extractUserText(content);
  if(config.openingPrompt && first.startsWith(config.openingPrompt))first=first.slice(config.openingPrompt.length).trim();
  session.titleSeed=titlePrompt(first,titleSecrets(helpersStore.loadHelpers()));
  announceSessionTitle(session,sessionTitles.get({cwd:session.opts.cwd,id:session.sessionId||session.convKey,firstMessage:session.titleSeed}));
}
async function completeSessionTitle(session){
  const id=session.sessionId,cwd=session.opts.cwd;
  if(!id || quitting || sessions.get(session.convKey)!==session)return;
  const hints=new Map();
  await listSessions(cwd,hints);
  // A ChatGPT-owned conversation never sends its first message to the title model's provider.
  const input={...(hints.get(id)||{}),id,cwd,firstMessage:session.titleSeed,isNew:!session.accountId,firstTurnComplete:true};
  const isCurrent=()=>!quitting && sessions.get(session.convKey)===session && !config.titles[id] && !session.titleDeleted;
  await sessionTitles.afterFirstTurn(input,{isCurrent});
  if(quitting || sessions.get(session.convKey)!==session || session.titleDeleted)return;
  // Re-read CLI metadata so an externally renamed conversation wins even if the
  // rename happened while the title model was answering.
  const latest=(await listSessions(cwd)).find(item=>item.id===id);
  if(quitting || sessions.get(session.convKey)!==session || session.titleDeleted)return;
  if(latest)announceSessionTitle(session,config.titles[id] || latest.title);
  delete session.titleSeed;
}

function notifyDone(session, result, title) {
  // 13A 主动播报：任务完成/出错 → 固定概述（无正文/参数），锁屏/静音/关闭播报不念。
  if (typeof appActions!=='undefined'&&appActions?.announceEvent&&!(result.is_error&&userInterruptedTurn(session))) try { appActions.announceEvent(result.is_error?'task-error':'task-done',{key:'task:'+runIdentity(session),title:title||(session.displayTitle||'小螃蟹')}); } catch {}
  // 手机提醒：交给中转服务，手机网页没开着时推送到手机（定时任务等用 title 的情况也一样）
  if (remote && remote.online()) {
    remote.send({ t: 'notify', title: title || (result.is_error ? '小螃蟹遇到了问题' : '小螃蟹完成了任务'), tag: 'task-' + session.convKey });
  }
  if(session.voiceFeedbackPending&&typeof voiceExecutionFeedback!=='undefined'){
    session.voiceFeedbackPending=false;voiceExecutionFeedback.result(session,result);return;
  }
  const ownerWin = session.owner && !session.owner.isDestroyed() ? BrowserWindow.fromWebContents(session.owner) : null;
  if (!config.notify || (ownerWin && ownerWin.isFocused())) return;
  if (!Notification.isSupported()) return;
  const text = typeof result.result === 'string' ? result.result.replace(/\s+/g, ' ').slice(0, 120) : '';
  const n = new Notification({ title: title || nativeText(result.is_error ? 'Claude 遇到了问题' : 'Claude 完成了任务'), body: text || nativeText('回复已就绪'), silent: false });
  n.on('click', () => {
    const w = ownerWin || activeWindow() || createWindow();
    w.show();
    w.webContents.send('app:focus-conv', { convKey: session.convKey, sessionId: session.sessionId, cwd: session.opts.cwd });
  });
  n.show();
  if (process.platform === 'darwin') app.dock.bounce('informational');
}

// ---------- 会话历史（直接读取 CLI 的 jsonl，和终端完全互通） ----------
function extractUserText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  return '';
}

function isNoiseText(t) {
  if (!t) return true;
  const s = t.trim();
  return s.startsWith('<') || s.startsWith('Caveat:') || s.startsWith('[Request interrupted');
}

function cleanTitle(t) {
  return t.replace(/\s+/g, ' ').trim().slice(0, 80);
}

async function listSessions(cwd, titleHints = null) {
  if (process.env.CD_DEV_SCRIPT) return [];
  const env = await loadShellEnv();
  const knownTitleSecrets=titleSecrets(helpersStore.loadHelpers());
  const project=projectName(cwd);
  const dir = projectDirFor(cwd, env);
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    const full = path.join(dir, f);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    const id = f.slice(0, -6);
    let title = '';
    let aiTitle = '';
    let customTitle = '';
    let hasMessages = false;
    try {
      const text = fs.readFileSync(full, 'utf8');
      for (const line of text.split('\n')) {
        if (!line) continue;
        if (line.includes('"custom-title"')) {
          try { customTitle = JSON.parse(line).customTitle || customTitle; } catch {}
        } else if (line.includes('"ai-title"')) {
          try { aiTitle = JSON.parse(line).aiTitle || aiTitle; } catch {}
        } else if (line.startsWith('{"parentUuid"') || line.includes('"type":"user"') || line.includes('"type":"assistant"')) {
          if (title && hasMessages) continue;
          try {
            const o = JSON.parse(line);
            if (o.isSidechain) continue;
            if (o.type === 'assistant') hasMessages = true;
            if (o.type === 'user' && !o.isMeta && !title) {
              let t = extractUserText(o.message && o.message.content);
              if (config.openingPrompt && t.startsWith(config.openingPrompt)) t = t.slice(config.openingPrompt.length).trim();
              if (!isNoiseText(t)) {
                title = titlePrompt(t,knownTitleSecrets);
                hasMessages = true;
              }
            }
          } catch {}
        }
      }
    } catch {}
    if (!hasMessages) continue;
    const titleInput={id,cwd,project,configTitle:config.titles[id],customTitle,aiTitle,firstMessage:title};
    titleHints?.set(id,titleInput);
    out.push({
      id,
      title: sessionTitles.get(titleInput),
      mtime: stat.mtimeMs,
      pinned: config.pinned.includes(id),
    });
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out;
}

async function loadSession(cwd, id) {
  if (process.env.CD_DEV_SCRIPT) return [];
  const env = await loadShellEnv();
  const full = path.join(projectDirFor(cwd, env), id + '.jsonl');
  const events = [];
  let text;
  try {
    text = fs.readFileSync(full, 'utf8');
  } catch {
    return events;
  }
  for (const line of text.split('\n')) {
    if (!line) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.type !== 'user' && o.type !== 'assistant') continue;
    if (o.isSidechain || o.isMeta || o.isCompactSummary || o.isVisibleInTranscriptOnly) continue;
    if (!o.message) continue;
    events.push({ type: o.type, message: o.message, parent_tool_use_id: null, timestamp: o.timestamp, uuid: o.uuid, history: true });
  }
  return events;
}

// ---------- 工作区文件列表（@ 提及用） ----------
const IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.venv', 'venv', '__pycache__', '.cache', 'out', 'target', '.DS_Store', '.idea', '.vscode']);
function listFiles(root, limit = 4000) {
  const out = [];
  const walk = (dir, rel, depth) => {
    if (out.length >= limit || depth > 8) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= limit) return;
      if (IGNORE_DIRS.has(e.name)) continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) {
        out.push(r + '/');
        walk(path.join(dir, e.name), r, depth + 1);
      } else {
        out.push(r);
      }
    }
  };
  walk(root, '', 0);
  return out;
}

// ---------- 右侧面板：本地文件与终端 ----------
const PANEL_MAX_BYTES = 2 * 1024 * 1024;
const PANEL_IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const terminalJobs = new Map(); // webContents id -> Map<tab id, job>
let panelPty = null;
try { panelPty = require('node-pty'); } catch {} // 已安装时才使用，不在运行时安装依赖。

function panelError(err) {
  const messages = { ENOENT: '路径不存在', EACCES: '没有权限访问此路径', EPERM: '没有权限访问此路径', ENOTDIR: '此路径不是文件夹', EISDIR: '此路径是文件夹', ELOOP: '不支持访问符号链接' };
  return { error: messages[err.code] || (err.panelMessage ? err.message : '操作失败，请检查路径或重试') };
}

function panelFail(message) {
  const error = new Error(message);
  error.panelMessage = true;
  throw error;
}

function panelPath(value) {
  if (typeof value !== 'string' || value.length > 4096 || value.includes('\0') || !path.isAbsolute(value)) panelFail('请提供有效的本地绝对路径');
  return path.resolve(value);
}

function isMainRenderer(e) {
  const win = winOf(e);
  if (!win || !windows.has(win) || win.isDestroyed() || e.sender !== win.webContents || e.senderFrame !== e.sender.mainFrame) return false;
  return e.sender.getURL().split(/[?#]/)[0] === pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).href;
}

function handle(channel, fn) {
  ipcMain.handle(channel, (e, ...args) => {
    if (!isMainRenderer(e)) throw new Error('此页面没有操作权限');
    return fn(e, ...args);
  });
}

function panelHandle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!isMainRenderer(e)) return { error: '此页面没有操作权限' };
    try { return await fn(e, ...args); } catch (err) { return panelError(err); }
  });
}

async function panelStat(value) {
  const full = panelPath(value);
  const stat = await fs.promises.lstat(full);
  if (stat.isSymbolicLink()) panelFail('不支持访问符号链接');
  if (!stat.isDirectory() && !stat.isFile()) panelFail('只支持普通文件和文件夹');
  return { path: full, isDir: stat.isDirectory(), size: stat.size };
}

panelHandle('fs:stat', (_e, value) => panelStat(value));
panelHandle('fs:listDir', async (_e, value) => {
  const info = await panelStat(value);
  if (!info.isDir) panelFail('此路径不是文件夹');
  const entries = await fs.promises.readdir(info.path, { withFileTypes: true });
  const result = [];
  for (const entry of entries) {
    if (IGNORE_DIRS.has(entry.name) || entry.isSymbolicLink()) continue;
    try {
      const st = await fs.promises.lstat(path.join(info.path, entry.name));
      if (st.isDirectory() || st.isFile()) result.push({ name: entry.name, isDir: st.isDirectory(), size: st.size });
    } catch {} // 文件可能在列目录期间被移走。
  }
  return result.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
});
panelHandle('fs:readFile', async (_e, value, options = {}) => {
  const full = panelPath(value);
  const requested = options && options.maxBytes;
  if (requested !== undefined && (!Number.isInteger(requested) || requested < 1)) panelFail('读取大小必须为正整数');
  const maxBytes = Math.min(requested || PANEL_MAX_BYTES, PANEL_MAX_BYTES);
  const handle = await fs.promises.open(full, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) panelFail('只支持读取普通文件');
    const mediaType = PANEL_IMAGE_TYPES[path.extname(full).toLowerCase()];
    const result = { path: full, size: stat.size, truncated: stat.size > maxBytes, binary: !!mediaType, mediaType: mediaType || 'application/octet-stream' };
    if (mediaType && result.truncated) return result;
    const buffer = Buffer.alloc(Math.min(stat.size, maxBytes));
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const read = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (!read.bytesRead) break;
      bytesRead += read.bytesRead;
    }
    const data = buffer.subarray(0, bytesRead);
    if (mediaType) return { ...result, dataUrl: `data:${mediaType};base64,${data.toString('base64')}` };
    if (!data.includes(0)) {
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(data, { stream: result.truncated });
        return { ...result, binary: false, mediaType: 'text/plain', text };
      } catch {}
    }
    return { ...result, binary: true };
  } finally { await handle.close(); }
});

function terminalEmit(job, event) {
  if (!job.owner.isDestroyed()) job.owner.send('terminal:event', { id: job.id, ...event });
}

function killTerminal(job) {
  job.stopped = true;
  if (!job.process) return;
  try { process.kill(-job.process.pid, 'SIGKILL'); }
  catch { try { job.process.kill('SIGKILL'); } catch {} }
}

function stopWindowTerminals(ownerId) {
  const jobs = terminalJobs.get(ownerId);
  if (jobs) for (const job of jobs.values()) killTerminal(job);
}

function terminalData(job, text) {
  if (!text || job.capped || job.finished) return;
  const buffer = Buffer.from(text);
  const left = PANEL_MAX_BYTES - job.bytes;
  if (buffer.length <= left) {
    job.bytes += buffer.length;
    terminalEmit(job, { type: 'data', data: text });
  } else {
    const data = new TextDecoder().decode(buffer.subarray(0, left), { stream: true });
    terminalEmit(job, { type: 'data', data: data + '\r\n[输出已达 2 MB，命令已停止]\r\n' });
    job.capped = true;
    killTerminal(job);
  }
}

function finishTerminal(job, code) {
  if (job.finished) return;
  job.finished = true;
  if (job.cwdFile) {
    try {
      const fd = fs.openSync(job.cwdFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const data = Buffer.alloc(4097);
        job.cwdData = data.subarray(0, fs.readSync(fd, data, 0, data.length, 0)).toString('utf8');
      } finally { fs.closeSync(fd); }
    } catch {}
    try { fs.rmSync(path.dirname(job.cwdFile), { recursive: true, force: true }); } catch {}
  }
  const nextCwd = job.cwdData.split('\0')[0];
  try { if (nextCwd && nextCwd.length <= 4096 && path.isAbsolute(nextCwd) && fs.statSync(nextCwd).isDirectory()) job.cwd = nextCwd; } catch {}
  const jobs = terminalJobs.get(job.ownerId);
  if (jobs && jobs.get(job.id) === job) {
    jobs.delete(job.id);
    if (!jobs.size) terminalJobs.delete(job.ownerId);
  }
  terminalEmit(job, { type: 'exit', code: Number.isInteger(code) ? code : -1, cwd: job.cwd });
}

panelHandle('terminal:run', async (e, payload = {}) => {
  if(quitting)panelFail('应用正在退出，未启动终端命令');
  const { id, command, cwd } = payload || {};
  if (typeof id !== 'string' || !/^[\w-]{1,100}$/.test(id)) panelFail('终端标识无效');
  if (typeof command !== 'string' || !command.trim() || command.length > 65536 || command.includes('\0')) panelFail('请输入有效命令（最多 65536 字符）');
  const full = panelPath(cwd);
  const ownerId = e.sender.id;
  let jobs = terminalJobs.get(ownerId);
  if (!jobs) { jobs = new Map(); terminalJobs.set(ownerId, jobs); }
  if (jobs.has(id)) panelFail('此终端仍有命令在运行');
  if (jobs.size >= 8) panelFail('每个窗口最多同时运行 8 个终端命令');
  const job = { id, owner: e.sender, ownerId, cwd: full, cwdData: '', bytes: 0, process: null, pty: !!panelPty };
  // 首次 await 前登记，让关闭标签或窗口能取消仍在验证目录的任务。
  jobs.set(id, job);
  try {
    const info = await panelStat(full);
    if (!info.isDir) panelFail('终端工作目录必须是文件夹');
    const env = { ...(await loadShellEnv()), TERM: 'xterm-256color', SHELL_SESSIONS_DISABLE: '1' };
    if (quitting || job.stopped || e.sender.isDestroyed()) { finishTerminal(job, -1); return { error: '命令已停止' }; }
    // 独立通道记录 cwd；关闭 eval 的 fd 3，避免后台子进程持有管道导致无法退出。
    const script = 'eval "$1" 3>&-; __cd_panel_status=$?; builtin printf \'%s\\0\' "$PWD" >&3; exit "$__cd_panel_status"';
    if (panelPty) {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-panel-cwd-'));
      job.cwdFile = path.join(tempDir, 'cwd');
      fs.writeFileSync(job.cwdFile, '', { mode: 0o600 });
      job.process = panelPty.spawn('/bin/zsh', ['-ilc', 'exec 3>"$2"; ' + script, 'panel-terminal', command, job.cwdFile], { cwd: job.cwd, env, name: 'xterm-256color', cols: 100, rows: 28 });
      job.process.onData((data) => terminalData(job, data));
      job.process.onExit(({ exitCode }) => finishTerminal(job, exitCode));
    } else {
      job.process = spawn('/bin/zsh', ['-ilc', script, 'panel-terminal', command], { cwd: job.cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
      for (const stream of [job.process.stdout, job.process.stderr]) {
        const decoder = new StringDecoder('utf8');
        stream.on('data', (data) => terminalData(job, decoder.write(data)));
        stream.on('end', () => terminalData(job, decoder.end()));
      }
      const cwdDecoder = new StringDecoder('utf8');
      job.process.stdio[3].on('data', (data) => {
        if (job.cwdData.length < 4097) job.cwdData += cwdDecoder.write(data).slice(0, 4097 - job.cwdData.length);
      });
      job.process.once('error', () => { terminalData(job, '无法启动终端命令\r\n'); finishTerminal(job, -1); });
      job.process.once('close', (code) => finishTerminal(job, code));
    }
    return { ok: true, pty: job.pty };
  } catch (err) { finishTerminal(job, -1); throw err; }
});
panelHandle('terminal:stop', (e, id) => {
  const job = terminalJobs.get(e.sender.id)?.get(id);
  if (!job) return { error: '此终端没有运行中的命令' };
  killTerminal(job);
  return { ok: true };
});
panelHandle('terminal:input', (e, payload = {}) => {
  const job = terminalJobs.get(e.sender.id)?.get(payload.id);
  if (!job || !job.process || !job.pty) return { error: '当前终端不支持交互输入' };
  if (typeof payload.data !== 'string' || payload.data.length > 65536) panelFail('终端输入无效或过长');
  job.process.write(payload.data);
  return { ok: true };
});

function panelUrlAllowed(value) {
  try { return ['http:', 'https:', 'file:', 'about:'].includes(new URL(value).protocol); } catch { return false; }
}

const PANEL_PARTITION = 'persist:panel';
let panelBrowserSession;
async function preparePanelBrowser() {
  try {
    panelBrowserSession = await prepareBrowserPartition(PANEL_PARTITION);
  } catch {
    console.warn('PANEL_BROWSER_PROXY_INIT_FAILED');
  }
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event, prefs, params) => {
    if (![...windows].some((w) => !w.isDestroyed() && w.webContents === contents) || !panelUrlAllowed(params.src || 'about:blank')) {
      event.preventDefault();
      return;
    }
    // Electron creates the guest synchronously after this hook, then loads its src.
    if (!panelBrowserSession) {
      event.preventDefault();
      void preparePanelBrowser();
      return;
    }
    delete prefs.preload;
    delete prefs.preloadURL;
    delete params.preload;
    Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false, contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, partition: PANEL_PARTITION, session: panelBrowserSession });
    params.partition = PANEL_PARTITION;
  });
  if (contents.getType() !== 'webview') return;
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  const guard = (event, url) => { if (!panelUrlAllowed(url || event.url)) event.preventDefault(); };
  contents.on('will-navigate', guard);
  contents.on('will-frame-navigate', guard);
  contents.on('will-redirect', guard);
  contents.on('did-start-navigation', (event, url) => { if (!panelUrlAllowed(url || event.url)) contents.stop(); });
  contents.setWindowOpenHandler(({ url }) => {
    const host = contents.hostWebContents;
    if (panelUrlAllowed(url) && host && !host.isDestroyed()) host.send('panel:navigate', { guestId: contents.id, url });
    return { action: 'deny' };
  });
});

// ---------- 窗口 ----------
function bgColor() {
  const dark = config.theme === 'dark' || (config.theme === 'system' && nativeTheme.shouldUseDarkColors);
  return dark ? '#1a1a18' : '#f7f6f2';
}

// 窗口大小：优先恢复上次的位置和大小；否则按屏幕可用区域留出边距，避免窗口顶满屏幕后边缘拖不动
function initialBounds() {
  const saved = config.windowBounds;
  if (saved && ['x','y','width','height'].every(key=>Number.isInteger(saved[key]) && Math.abs(saved[key])<=1000000) && saved.width>0 && saved.height>0) {
    const area = screen.getDisplayMatching(saved).workArea;
    const visible = saved.x < area.x + area.width - 100 && saved.x + saved.width > area.x + 100 && saved.y >= area.y - 10 && saved.y < area.y + area.height - 100;
    if (visible) return { ...saved, width: Math.min(saved.width, area.width), height: Math.min(saved.height, area.height) };
  }
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(1280, Math.round(area.width * 0.88));
  const height = Math.min(840, Math.round(area.height * 0.9));
  return { width, height, x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2) };
}

function createWindow(options = {}) {
  nativeTheme.themeSource = config.theme;
  const showOnReady = options.show !== false; // 语音快捷键/唤醒需要隐藏建窗时传 {show:false}，避免 ready-to-show 抢焦点
  let bounds = initialBounds();
  const prev = activeWindow();
  if (prev) {
    // 多开：新窗口在上一个窗口基础上错开一点
    const b = prev.getBounds();
    bounds = { ...bounds, x: b.x + 32, y: b.y + 32, width: b.width, height: b.height };
  }
  const mainWindow = new BrowserWindow({
    ...bounds,
    enableLargerThanScreen: !!process.env.CD_DEV_SCRIPT,
    minWidth: 640,
    minHeight: 460,
    title: '小螃蟹',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: bgColor(),
    show: false,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      backgroundThrottling: !process.env.CD_DEV_SCRIPT,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      spellcheck: false,
    },
  });
  windows.add(mainWindow);
  rendererEpochs.set(mainWindow.webContents,0);
  lastFocused = mainWindow;
  if (showOnReady && config.windowMaximized && windows.size === 1) mainWindow.maximize();
  mainWindow.on('focus', () => {
    lastFocused = mainWindow;
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => { if (showOnReady) mainWindow.show(); });
  mainWindow.on('close', (event) => {
    config.windowMaximized = mainWindow.isMaximized();
    if (!mainWindow.isMaximized() && !mainWindow.isFullScreen()) config.windowBounds = mainWindow.getBounds();
    saveConfig();
    // 浮窗聊天中关主窗口：隐藏主窗口保留控制器，语音继续；退出不受影响。
    if (!quitting) {
      const bound=typeof voiceSurface!=='undefined'?voiceSurface?.debug?.bound:null;
      if (bound && bound.wc === mainWindow.webContents && !mainWindow.isDestroyed()) {
        event.preventDefault();
        mainWindow.hide();
        return;
      }
    }
  });
  if (process.env.CD_DEV_SCRIPT && windows.size === 1) runDevScript(mainWindow);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) openSafeExternal(url, { shell }).catch(() => {});
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (url !== pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).href) {
      e.preventDefault();
      if (/^https?:/.test(url)) openSafeExternal(url, { shell }).catch(() => {});
    }
  });
  // 窗口关闭后就不能再访问它的属性，所以先记下 webContents 的 id
  const voiceContents=mainWindow.webContents;
  const wcId = voiceContents.id;
  const closeVoiceChat=()=>{
    const epoch=rendererEpochs.get(voiceContents)||0;
    voiceCommands?.closeOwner(voiceContents,epoch);
    voiceSurface?.closeOwner(voiceContents,epoch); // 主窗口销毁/导航/崩溃：解绑浮窗，绝不向旧 WC 继续发送
    // 停止口令监听同样贯穿导航/崩溃；closeOwner 接收 owner 字符串并返回自行完成的 promise。
    try{Promise.resolve(voiceInterrupt?.closeOwner?.('desktop:'+wcId)).catch(()=>{});}catch{}
    rendererEpochs.set(voiceContents,epoch+1);
    microphoneLeases.delete(wcId);
    voiceLauncher.closeWindow(wcId);try{voiceChat.end('desktop:'+wcId);}catch{}
    voices.closeWindow(wcId).catch(()=>console.warn('语音进程清理失败'));
    closeVoiceAudioOwner('desktop:'+wcId).then(result=>{if(result.code)console.warn('语音临时任务清理失败');}).catch(()=>console.warn('语音临时任务清理失败'));
    voiceWake?.closeOwner(voiceContents,epoch).catch(()=>console.warn('唤醒窗口清理失败'));
  };
  mainWindow.webContents.on('did-start-loading',closeVoiceChat);
  mainWindow.webContents.on('render-process-gone',closeVoiceChat);
  mainWindow.on('closed', () => {
    stopWindowTerminals(wcId);
    closeVoiceChat();
    windows.delete(mainWindow);
    remoteWindows.remove(wcId);
    publishRemoteState();
    publishTaskState();
    if (lastFocused === mainWindow) lastFocused = null;
    // 关闭窗口时，结束这个窗口里没在运行的对话进程（正在跑的任务继续，结果会转给其他窗口或发通知）
    for (const [k, s] of sessions) {
      if (s.owner && (s.owner.isDestroyed() || s.owner.id === wcId) && !s.busy) {
        s.kill();
        sessions.delete(k);
      }
    }
  });
  return mainWindow;
}

// 开发自测：CD_DEV_SCRIPT 指向一个 JSON 步骤文件 [{wait, js?, shot?}]，按步骤在页面里执行脚本并截图
function runDevScript(mainWindow) {
  const steps = JSON.parse(fs.readFileSync(process.env.CD_DEV_SCRIPT, 'utf8'));
  // 渲染进程 console 一律走 web-contents-created 的脱敏日志器；此处不再裸中继消息文本。
  mainWindow.webContents.once('did-finish-load', async () => {
    for (const step of steps) {
      await new Promise((r) => setTimeout(r, step.wait || 0));
      try {
        const target=step.window===undefined ? mainWindow : liveWindows()[step.window];
        if (step.js) console.log('[dev]', JSON.stringify(await target.webContents.executeJavaScript(step.js)));
        if (step.shot) fs.writeFileSync(step.shot, (await mainWindow.webContents.capturePage()).toPNG());
        if (step.resize) {
          target.setSize(step.resize[0],step.resize[1]);
          // In background windows macOS can dispatch the layout change asynchronously.
          for (let i=0;i<40;i++) {
            if (await target.webContents.executeJavaScript('window.innerWidth')===step.resize[0]) break;
            await new Promise(resolve=>setTimeout(resolve,75));
          }
        }
        if (step.closeOthers) liveWindows().filter((w) => w !== mainWindow).forEach((w) => w.close());
        if (step.countWindows) console.log('[dev] windows=' + liveWindows().length);
        if (step.webShot && webChats.getWindow('claude')) fs.writeFileSync(step.webShot, (await webChats.getWindow('claude').webContents.capturePage()).toPNG());
      } catch (e) {
        console.log('[dev] error', e.message);
      }
    }
    app.quit();
  });
}

function buildMenu() {
  const send = (ch) => () => {
    const w = activeWindow();
    if (w) w.webContents.send(ch);
  };
  const template = [
    {
      label: '小螃蟹',
      submenu: [
        { role: 'about', label: '关于 小螃蟹' },
        { type: 'separator' },
        { id: 'menu:settings', label: '设置…', accelerator: 'CmdOrCtrl+,', click: send('menu:settings') },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 小螃蟹' },
        { role: 'hideOthers', label: '隐藏其他' },
        { type: 'separator' },
        { role: 'quit', label: '退出 小螃蟹' },
      ],
    },
    {
      label: '文件',
      submenu: [
        { id: 'menu:new', label: '新对话', accelerator: 'CmdOrCtrl+N', click: send('menu:new') },
        { id: 'menu:new-window', label: '新窗口', accelerator: 'CmdOrCtrl+Shift+N', click: () => createWindow() },
        { id: 'menu:open-workspace', label: '打开工作区…', accelerator: 'CmdOrCtrl+O', click: send('menu:open-workspace') },
        { type: 'separator' },
        { role: 'close', label: '关闭窗口' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '拷贝' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '显示',
      submenu: [
        { id: 'menu:web-chats', label: '网页聊天', accelerator: 'CmdOrCtrl+Shift+O', click: send('menu:web-chats') },
        { type: 'separator' },
        { id: 'menu:toggle-sidebar', label: '切换侧边栏', accelerator: 'CmdOrCtrl+B', click: send('menu:toggle-sidebar') },
        { id: 'toggle-panel', label: '切换右侧面板', accelerator: 'CmdOrCtrl+Alt+B', click: send('menu:panel') },
        { id: 'menu:toggle-theme', label: '切换深色 / 浅色', accelerator: 'CmdOrCtrl+Shift+L', click: send('menu:toggle-theme') },
        { id: 'menu:search', label: '搜索对话', accelerator: 'CmdOrCtrl+K', click: send('menu:search') },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
        { role: 'toggleDevTools', label: '开发者工具' },
      ],
    },
    { role: 'windowMenu', label: '窗口' },
  ];
  localizeMenu(template,config.language);
  app.setAboutPanelOptions({applicationName:nativeText('小螃蟹')});
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- 网页聊天 ----------
function prepareBrowserPartition(name) {
  return prepareGuardedSession(require('electron').session.fromPartition(name));
}

function webUserAgent() {
  // 去掉 Electron 标识，避免部分登录页把它当成不受支持的浏览器
  return app.userAgentFallback.replace(/\s?(Electron|claude-desktop|Claude)\/[\d.]+/g, '');
}

const webChats=createWebChatManager({BrowserWindow,screen,shell,getConfig:()=>config,
  preparePartition: name => prepareBrowserPartition(name),
  saveConfig:patch=>{
    const next={...config,...patch};
    atomicWriteJson(CONFIG_FILE,next,{validate:validConfig});
    config=next;
  },backgroundColor:bgColor,userAgent:webUserAgent,notify:message=>broadcast('app:toast',message),
  home:typeof os==='object'?os.homedir():null,openExternalImpl:typeof openSafeExternal==='function'?url=>openSafeExternal(url,{shell}):null});

// ---------- IPC ----------
handle('web:open', (_e, mode) => webChats.openLegacyClaude(mode==='browser'));
handle('web:list', () => webChats.list());
handle('web:save', (_e, items, expected) => {if(!Array.isArray(expected))throw Error('网页导航已变化，请重新打开后再操作');return webChats.save(items,expected);});
handle('web:open-chat', (_e, id) => webChats.open(id));
handle('web:open-external', (_e, id) => webChats.openExternal(id));

function effortLevelsFor(model) {
  if (!model.startsWith('ext:')) return modelEffort.supported(null,model);
  const id = providerIdFromModel(model);
  const provider = id === 'chatgpt-plan' ? {chatgptPlan:true,models:chatgptSnapshot.models}
    : (helpersStore.loadHelpers().providers || []).find(p=>p.id === id && p.enabled !== false);
  const mid = model.slice(model.indexOf('/',4)+1);
  const entry = provider?.models?.find(m=>m.id === mid && m.enabled !== false);
  return entry ? modelEffort.supported(provider,entry) : [];
}
function sessionOpts(o) {
  const model = o.model ?? config.model;
  const saved = modelEffort.current(config,model);
  // The account catalog is loaded asynchronously. externalModelEnv validates
  // the selection against the active profile before spawning its CLI.
  const allowed = saved && (providerIdFromModel(model) === PLAN_ID || effortLevelsFor(model).includes(saved));
  return {
    cwd: o.cwd || config.currentWorkspace || os.homedir(),
    model,
    effort: o.effort ?? (allowed ? saved : ''),
    permissionMode: o.permissionMode ?? config.permissionMode,
  };
}

handle('config:get', () => config);
handle('config:set', (_e, patch, remoteEpoch, phoneAuthorization, expectedModel, scope) => {
  if(remoteEpoch!==undefined)assertRemoteEpoch(remoteEpoch);
  const grant=phoneAuthorization?phoneActionGate?.claimSetting(phoneAuthorization.proof,{owner:'desktop:'+_e.sender.id,epoch:rendererEpochs.get(_e.sender),cwd:phoneAuthorization.cwd,patch}):null;
  if(phoneAuthorization&&!grant)throw Error('手机授权已失效');
  try {
  grant?.assertCurrent();
  // Composer edits are validated under the same phone grant and epoch as settings,
  // but never persisted or broadcast to other conversations.
  if (scope !== undefined) {
    if (!scope || typeof scope.key!=='string' || !scope.key ||
        !Object.keys(patch).every(k=>['model','effort','permissionMode'].includes(k))) throw Error('对话设置无效');
    const base=scope.preferences;
    const model=patch.model ?? base?.model;
    if(typeof model!=='string' || (expectedModel!==undefined && expectedModel!==base?.model)) throw Error('模型已切换，请重新选择思考强度');
    const next=modelEffort.update(base,patch,effortLevelsFor(model));
    if(!validConfig(next)) throw Error('对话设置无效');
    const session=sessions.get(scope.key);
    if(session?.owner===_e.sender && 'model' in patch) session.selectedModel=next.model;
    return next;
  }
  if (expectedModel !== undefined && expectedModel !== (config.model || '')) throw Error('模型已切换，请重新选择思考强度');
  const next = 'effort' in patch || 'model' in patch
    ? modelEffort.update(config,patch,effortLevelsFor(patch.model ?? config.model ?? ''))
    : {...config,...patch};
  if (typeof localNetguard !== 'undefined' && localNetguard && (next.claudePath !== guardedLauncher || !next.disableCliUpdates || next.claudeWindowAllowOfficial!==false)) {
    throw new Error('本机官方 CLI 使用固定隔离入口，并已停用应用内更新');
  }
  const remoteIdentityChanged=patch.remote&&['enabled','url','token'].some(key=>config.remote?.[key]!==next.remote?.[key]);
  if(Object.prototype.hasOwnProperty.call(patch,'webChats'))throw new Error('请在网页导航中修改站点');
  if(!validConfig(next)) throw new Error('设置格式无效，未保存');
  atomicWriteJson(CONFIG_FILE,next,{validate:validConfig});
  config = next;
  if ('model' in patch || 'effort' in patch || 'permissionMode' in patch) broadcast('model:preferences',{model:config.model,permissionMode:config.permissionMode,effort:config.effort,effortByModel:config.effortByModel});
  if (patch.theme) nativeTheme.themeSource = patch.theme;
  if ('language' in patch) { buildMenu();refreshTray();broadcast('language:updated', config.language); }
  if (patch.remote && remote) {
    if(remoteIdentityChanged){remoteBroker.dispose();operationLedger.invalidate();remoteVoice?.closeAll();if(typeof remoteGroupChat!=='undefined')remoteGroupChat?.reset();uploads?.reset();downloads?.reset();}
    remote.refresh(); applyKeepAwake();
  }
  return config;
  } finally { grant?.release(); }
});

// ---- 远程控制（手机通过服务器中转来控制） ----
// 手机发来的命令交给一个窗口的界面去执行，这样电脑上也能同步看到
let remote = null;
let remoteVoice = null;
let remoteGroupChat = null;
let remoteAudio = null;
let phoneActionGate = null;
let remoteStatus = { state: 'off', error: '' };
const {createRemoteWindows}=require('./remote-windows');
const {createOperationLedger}=require('./remote-operations');
const {createRemoteCommandBroker}=require('./remote-command-broker');
const {createReliableDispatch,MUTATIONS}=require('./remote-dispatch');
const {createRemoteManagement,createRunIdentity}=require('./remote-management');
const operationLedger=createOperationLedger(),runIdentity=createRunIdentity();
const remoteGuard=require('./remote-guard').createRemoteGuard({getEpoch:()=>operationLedger.context().agentEpoch,isEnabled:()=>!quitting&&config.remote?.enabled===true});
const assertRemoteEpoch=remoteGuard.assertCurrent;
const remoteCapabilities={operations:2,management:1,uploads:2,binaryUpload:1,binaryDownload:1,voice:1,binaryVoice:1,voiceLocalTts:1,voiceDesktopTts:1,phoneActions:1,desktopPanels:1,groupChat:1,groupWork:1,groupDesk:1};
let remoteDesktopPanels=null;
function getRemoteDesktopPanels(){
  return (remoteDesktopPanels ||= require('./remote-desktop-panels').createRemoteDesktopPanels({
    helpersStore,
    providerUsable,
    officialMcp,
    expertLibrary,
    readAgentActivity,
    remoteManagement,
    webChats,
    getConfig:()=>config,
    saveConfigPatch:async patch=>{
      const next={...config,...patch};
      if(!validConfig(next))throw new Error('设置格式无效，未保存');
      atomicWriteJson(CONFIG_FILE,next,{validate:validConfig});
      config=next;
      return config;
    },
    detectAgents:()=>detectBuiltinAgents(),
    getAgentModels:k=>getBuiltinAgentModels(k),
    getChatgptSnapshot:()=>chatgptSnapshot,
    getSnapshot:()=>remoteWindows.snapshot(),
    getNetguard:()=>typeof readNetguardStatus==='function'?readNetguardStatus():null,
    getCliVersion:()=>cliGlobalVersion||cliUpdates?.status()?.current||'',
    getAppVersion:()=>app.getVersion(),
    onHelpersChanged:()=>{providerQuotaService.invalidate();helpersVersion++;broadcast('helpers:changed');remoteWindows.broadcast({t:'_helpers_changed'});},
    onLibraryChanged:()=>{broadcast('library:changed');remoteWindows.broadcast({t:'_library_changed'});},
    onConfigChanged:patch=>{if(patch?.language){buildMenu();refreshTray();broadcast('language:updated',config.language);}broadcast('config:updated',config);remoteWindows.broadcast({t:'_config_changed'});},
    dataDir:DATA_DIR,
  }));
}
const remoteWindows=createRemoteWindows({getWindows:liveWindows,getSessions:()=>sessions,activeWindow,createWindow,send:sendRemoteResponse,getRunId:runIdentity,validateCommand:cmd=>{if(!cmd.t.startsWith('_'))assertRemoteEpoch(cmd._remoteEpoch);}});
const remoteBroker=createRemoteCommandBroker({deliver:deliverRemote});
function sendRemoteResponse(obj,sender){if(remoteBroker.complete(obj,sender))return true;return remote?.send(obj)||false;}
function publishRemoteState(){
  if(!remote?.online())return;
  const snapshot=providerQuota.snapshot(remoteWindows.snapshot());
  if(chatgptSnapshot.quota && chatgptSnapshotEpoch===chatgptAccount.profileEpoch() && [snapshot.options?.current?.model,...(snapshot.convs||[]).map(c=>c.modelRef)].some(ref=>providerIdFromModel(ref)===PLAN_ID)){
    snapshot.providerQuotas[PLAN_ID]=publicQuota(chatgptSnapshot.quota,{id:PLAN_ID,name:'ChatGPT'});
  }
  remote.send({...snapshot,operations:operationLedger.context(),capabilities:remoteCapabilities,
    workspaces:remoteManagement.workspaces(),currentWorkspace:config.currentWorkspace||''});
}
function deliverRemote(cmd) {
  if(quitting){if(cmd.reqId)sendRemoteResponse({t:cmd.t==='open'?'history':'ack',to:cmd.from,reqId:cmd.reqId,ok:false,error:'应用正在退出，请稍后重试'});return;}
  if(!cmd.t.startsWith('_'))assertRemoteEpoch(cmd._remoteEpoch);
  const session=remoteWindows.findSession(cmd);
  if(session && !remoteWindows.owner(cmd)){
    const ack=(ok,error)=>sendRemoteResponse({t:'ack',to:cmd.from,reqId:cmd.reqId,convKey:session.convKey,ok,...(error?{error}:{})});
    if(cmd.t==='interrupt' || cmd.t==='permission'){
      const run=async()=>{
        if(cmd.t==='interrupt'){session.userInterruptTurn=session.turnId;await session.interrupt();}
        else{
          if(typeof cmd.allow!=='boolean')throw new Error('权限选择无效');
          const request=session.permissions.get(cmd.requestId);
          if(!request)throw new Error('这个请求已处理或失效');
          const tool=request.tool_name,input=request.input||{};
          let updatedInput=input,message='用户在手机上拒绝了这个操作';
          if(tool==='AskUserQuestion'){
            message='用户跳过了这个问题';
            if(cmd.allow){
              const questions=new Set((input.questions||[]).map(q=>q.question));
              if(!cmd.answers||typeof cmd.answers!=='object'||Array.isArray(cmd.answers)||Object.entries(cmd.answers).some(([q,a])=>!questions.has(q)||typeof a!=='string'||a.length>100000))throw Error('问题回答格式无效，请重新提交');
              updatedInput={...input,answers:cmd.answers};
            }
          }else if(tool==='ExitPlanMode')message='用户希望继续完善计划，暂不执行';
          else if(cmd.answers!==undefined)throw Error('这个操作不接受问题回答');
          await session.respondPermission(cmd.requestId,cmd.allow?{behavior:'allow',updatedInput}:{behavior:'deny',message});
          if(tool==='ExitPlanMode'&&cmd.allow){
            assertRemoteEpoch(cmd._remoteEpoch);
            const next={...config,permissionMode:'acceptEdits'};
            atomicWriteJson(CONFIG_FILE,next,{validate:validConfig});config=next;
          }
        }
        ack(true);publishRemoteState();
      };
      run().catch(e=>ack(false,e.message));return;
    }
    if(cmd.t==='send' && (session.busy || session.starting)){ack(false,'原对话窗口已关闭，任务仍在运行；请等待完成或先中断，再重新打开');return;}
  }
  return remoteWindows.deliver(cmd);
}
let uploads = null;
let downloads = null, relayDownloads = false;
// 手机上预览电脑里的文件（md、代码、图片）。文本最多 2MB，图片最多 8MB
const remoteUploadRoot=process.env.CD_DATA_DIR?path.join(path.dirname(DATA_DIR),path.basename(DATA_DIR)+'-uploads'):path.join(os.homedir(),'Downloads','手机上传');
const remoteFiles = createRemoteFiles({getConfig:()=>config, dataDir:DATA_DIR, uploadRoot:remoteUploadRoot, ignored:IGNORE_DIRS});
const remoteManagement=createRemoteManagement({getConfig:()=>config,validateCwd:cwd=>remoteFiles.validateCwd(cwd),listSessions,
  assertCurrent:cmd=>assertRemoteEpoch(cmd._remoteEpoch),
  saveConfig:next=>{atomicWriteJson(CONFIG_FILE,next,{validate:validConfig});config=next;},
  isRunning:id=>runningSchedules.has(id),runSchedule,
  hasSession:(cwd,id)=>[...sessions.values()].some(s=>s.sessionId===id&&s.opts.cwd===cwd),
  validateSession:(cwd,id)=>{
    if(deleteSessionFile.isDeleting(cwd,id))throw Error('这个对话正在删除，请稍后再试');
    if([...sessions.values()].some(s=>s.sessionId===id&&s.opts.cwd===cwd))return;
    let stat;try{stat=fs.lstatSync(path.join(projectDirFor(cwd,shellEnv),id+'.jsonl'));}catch{}
    if(!stat?.isFile()||stat.isSymbolicLink())throw Error('这个对话已不存在');
  },
  redact:text=>titlePrompt(text,[...titleSecrets(helpersStore.loadHelpers()),config.remote?.token].filter(Boolean)),
  onChange:result=>{remoteWindows.broadcast({t:'_session_changed',...result});publishRemoteState();}});
function checkedRemoteCommand(message){
  const cmd=remoteFiles.validateCommand(remoteGuard.stamp(message)),snapshot=remoteWindows.snapshot();
  const direct=cmd.convKey?snapshot.convs.find(c=>c.key===cmd.convKey):null;
  const sameCwd=cwd=>{try{return remoteFiles.validateCwd(cwd)===cmd.cwd;}catch{return false;}};
  const target=direct||snapshot.convs.find(c=>(!cmd.cwd||sameCwd(c.cwd))&&((cmd.sessionId&&c.sessionId===cmd.sessionId)||(cmd.convKey&&c.sessionId===cmd.convKey)));
  if(target){
    if(cmd.cwd&&!sameCwd(target.cwd))throw Error('对话不属于所选工作区，请重新打开');
    if(cmd.sessionId&&target.sessionId&&cmd.sessionId!==target.sessionId)throw Error('对话编号不一致，请重新打开');
    remoteFiles.validateCwd(target.cwd);cmd.cwd=target.cwd;cmd.convKey=target.key;
  }else if(['open','send','new','files','session_action'].includes(cmd.t)){
    cmd.cwd=remoteFiles.validateCwd(cmd.cwd||config.currentWorkspace);
    cmd.cwd=remoteManagement.workspaces().find(w=>sameCwd(w.cwd))?.cwd||cmd.cwd;
  }
  if(cmd.opId&&cmd.t==='interrupt'){
    const session=remoteWindows.findSession(cmd);
    if(!session||(!session.busy&&!session.starting)||cmd.runId!==runIdentity(session))throw Error('这一轮任务已结束或改变，请刷新后再中断');
  }
  if(cmd.opId&&cmd.t==='permission'){
    const session=remoteWindows.findSession(cmd);
    if(!session?.permissions.has(cmd.requestId)||typeof cmd.allow!=='boolean')throw Error('权限请求已处理或失效');
  }
  return cmd;
}
const reliableRemote=createReliableDispatch({ledger:operationLedger,send:obj=>remote?.send(obj),execute:async raw=>{
  if(quitting)throw Error('应用正在退出，请稍后重试');
  const cmd=checkedRemoteCommand(raw);
  if(cmd.t==='schedule_run')return remoteManagement.run(cmd);
  if(cmd.t==='session_action'&&cmd.action!=='delete')return remoteManagement.sessionAction(cmd);
  return remoteBroker.dispatch(cmd);
}});
function remoteReadFile(m) { return remoteFiles.read(m); }
const {createDesktopTasks}=require('./desktop-tasks');
const desktopTasks=createDesktopTasks({snapshot:()=>remoteWindows.snapshot(),getSession:key=>sessions.get(key),owner:cmd=>remoteWindows.owner(cmd),windowFor:wc=>BrowserWindow.fromWebContents(wc),broadcast,validateCwd:cwd=>{
  const full=remoteFiles.validateCwd(cwd);
  const allowed=[...(config.workspaces||[]),config.currentWorkspace].filter(Boolean).some(root=>{try{const real=fs.realpathSync(root);return full===real||full.startsWith(real+path.sep);}catch{return false;}});
  if(!allowed)throw Error('任务工作区已移除');return full;
}});
let taskStateTimer=null;
function publishTaskState(){if(taskStateTimer)return;taskStateTimer=setTimeout(()=>{taskStateTimer=null;desktopTasks.publish();},100);taskStateTimer.unref();}
handle('tasks:list',()=>desktopTasks.list());
handle('tasks:focus',(event,key)=>desktopTasks.focus(event.sender,key));
// 开着远程控制时不让电脑休眠（屏幕可以照常熄灭、锁屏），否则电脑一睡着手机就连不上了。
// 注意：笔记本合上盖子仍会休眠，这是 macOS 的规定。
// 19.3：测试启动脚本可用 CD_DISABLE_REMOTE=1 默认关掉远程控制（只影响本次运行，
// 不写配置）；远程连续连不上超过 10 分钟也不再阻止休眠（决策在 remote-keep-awake.js）。
let keepAwakeId = null;
const remoteKeepAwake = require('./remote-keep-awake').createRemoteKeepAwake();
function applyKeepAwake() {
  // A2：远程进程没有启动（CD_DISABLE_REMOTE 或启动失败）时绝不阻止休眠。
  const started = !!remote && process.env.CD_DISABLE_REMOTE !== '1';
  const want = !!(config.remote && remoteKeepAwake.shouldKeepAwake({ started, enabled: config.remote.enabled, keepAwake: config.remote.keepAwake }));
  const active = keepAwakeId !== null && powerSaveBlocker.isStarted(keepAwakeId);
  if (want && !active) { keepAwakeId = powerSaveBlocker.start('prevent-app-suspension'); console.log('远程控制：已阻止电脑休眠'); }
  else if (!want && active) { powerSaveBlocker.stop(keepAwakeId); keepAwakeId = null; console.log('远程控制：恢复正常休眠'); }
}

function validateUploadOwner(message){
  if(!message.sessionId)return null;
  const checked=remoteFiles.validateCommand({cwd:message.cwd,sessionId:message.sessionId});
  if(!require('./session-deletion').validSessionId(checked.sessionId))throw Error('上传对话编号无效');
  if(deleteSessionFile.isDeleting(message.cwd,checked.sessionId))throw Error('这个对话正在删除');
  const exists=[...sessions.values()].some(s=>s.sessionId===checked.sessionId&&s.opts.cwd===message.cwd)||
    fs.existsSync(path.join(projectDirFor(message.cwd,shellEnv),checked.sessionId+'.jsonl'));
  if(!exists)throw Error('上传对话已不存在');
  return {cwd:message.cwd,id:checked.sessionId};
}
function bindSessionUploads(session,paths=[]){
  if(!Array.isArray(paths)||paths.length>20||paths.some(p=>typeof p!=='string'||!path.isAbsolute(p)||p.includes('\0')))throw Error('上传附件路径无效');
  if(!uploads)return;
  session.pendingUploadPaths=session.pendingUploadPaths||new Set();
  for(const file of paths)session.pendingUploadPaths.add(file);
  if(session.sessionId&&session.pendingUploadPaths.size){
    uploads.bindSession([...session.pendingUploadPaths],session.opts.cwd,session.sessionId);
    session.pendingUploadPaths.clear();
  }
}
async function getProviderQuota(id, force = false) {
  if (id !== PLAN_ID) return providerQuota.get(id);
  const epoch = chatgptAccount.profileEpoch();
  const provider = {id:PLAN_ID,name:'ChatGPT'};
  let quota;
  try { quota = await chatgptAccount.quota(force); }
  catch { quota = {title:'ChatGPT 套餐额度',error:'ChatGPT 暂时无法查询套餐用量，请稍后重试。'}; }
  if (epoch !== chatgptAccount.profileEpoch()) {
    return publicQuota({error:'服务配置已更新，请重新查询额度'},provider);
  }
  const result = publicQuota(quota,provider);
  chatgptSnapshot = {...chatgptSnapshot,quota:result};
  chatgptSnapshotEpoch = epoch;
  publishRemoteState();
  return result;
}
function startRemote() {
  if (process.env.CD_DISABLE_REMOTE === '1') { console.log('远程控制：测试启动已默认关闭（CD_DISABLE_REMOTE）'); return; }
  if (process.env.CD_DEV_SCRIPT) return;
  uploads = createUploads({ ownershipFile:path.join(DATA_DIR,'remote-upload-ownership.json'),validateOwner:validateUploadOwner,send:o=>remote?.send(o),log:s=>console.log(s),getOperationContext:()=>operationLedger.context(),rootDir:remoteUploadRoot,tempDir:path.join(DATA_DIR,'remote-uploads') });
  downloads=createDownloads({getConfig:()=>config,dataDir:DATA_DIR,send:o=>remote?.send(o),sendBinary:(h,b)=>remote?.sendBinary(h,b)});
  remote = createRemote({
    getConfig: () => config.remote || {},
    onStatus: (s) => {
      if (s.state !== remoteStatus.state) console.log('远程控制：' + s.state + (s.error ? '（' + s.error + '）' : ''));
      if (s.state === 'off') uploads.reset();
      if (s.state !== 'online') {remoteVoice?.closeAll();remoteGroupChat?.reset();downloads?.reset();relayDownloads=false;}
      remoteStatus = s;
      // 19.3：开着远程但一直连不上（connecting/error）超过 10 分钟，不再阻止休眠。
      remoteKeepAwake.onStatus(config.remote?.enabled === true, s.state);
      broadcast('remote:status', { ...s, unreachable: remoteKeepAwake.unreachable() });
    },
    onCommand: (m,payload) => {
      if(m.t==='relay'){relayDownloads=m.protocol===2&&m.capabilities?.includes('binary-download')===true;return;}
      if(m.t==='download_disconnect')return downloads?.disconnect(m);
      if(['download','download_ack','download_cancel'].includes(m.t)){
        if(!relayDownloads)return remote?.send({t:'download_error',to:m.from,reqId:m.reqId,error:'需要更新电脑/中转后才能下载'});
        return downloads?.handle(m);
      }
      if(m.t==='voice')return remoteVoice?.dispatch(m);
      if(m.t==='voice_disconnect') {
        remoteGroupChat?.disconnect(m);
        return remoteVoice?.disconnect(m);
      }
      if(m.t==='voice_audio')return remoteAudio?.dispatchBinary(m,payload);
      if (m.t === '_online') {
        remote.send({ t: 'hello', name: '小螃蟹', version: app.getVersion(), userName: config.userName || '', capabilities:remoteCapabilities });
        return deliverRemote({ t: '_sync' });
      }
      if (m.t === 'alert') {
        const key = `${m.title || ''}\n${m.body || ''}`;
        const now = Date.now();
        const last = lastAlertShown.get(key) || 0;
        if (now - last < 30 * 60 * 1000) return;
        lastAlertShown.set(key, now);
        if (lastAlertShown.size > 64) lastAlertShown.delete(lastAlertShown.keys().next().value);
        console.log('服务器提醒：', m.title, m.body);
        if (Notification.isSupported()) new Notification({ title: String(m.title || '服务器提醒'), body: String(m.body || ''), silent: false }).show();
        return;
      }
      if (['upload','upload_init','upload_status','upload_cancel'].includes(m.t)) return uploads.handle(m,payload);
      if(MUTATIONS.has(m.t)&&(m.opId!==undefined||m.agentEpoch!==undefined||['session_action','schedule_run'].includes(m.t)))return reliableRemote.handle(m);
      if(m.t==='sessions'||m.t==='schedules'){
        const result=m.t==='sessions'?remoteManagement.sessions(m):Promise.resolve({items:remoteManagement.schedules()});
        return Promise.resolve(result).then(data=>remote?.send({t:m.t,to:m.from,reqId:m.reqId,...data})).catch(e=>remote?.send({t:m.t,to:m.from,reqId:m.reqId,ok:false,error:e.message}));
      }
      if (m.t === 'readfile') return remote.send(remoteReadFile(m));
      if (m.t === 'quota') {
        if(quitting || typeof m.reqId!=='string' || m.reqId.length>128 || typeof m.from!=='string')return;
        getProviderQuota(m.providerId).then(quota=>remote?.send({t:'quota',to:m.from,reqId:m.reqId,providerId:quota.providerId,quota})).catch(()=>{});
        return;
      }
      if (m.t === 'desktop_panel') {
        if (quitting || config.remote?.enabled !== true || typeof m.reqId !== 'string' || m.reqId.length > 128 || typeof m.from !== 'string') return;
        if (typeof m.action === 'string' && m.action.startsWith('group.')) {
          const epoch = operationLedger.context().agentEpoch;
          const link = remote;
          const checkConnection = () => {
            assertRemoteEpoch(epoch);
            if (!link || link !== remote || !link.online() || !/^[a-f0-9]{64}$/.test(m.source || '')) throw Error('请重新连接已配对的电脑');
          };
          return getRemoteGroupChat().handle(m.action.slice(6), m.payload || {}, checkConnection, {from:m.from, source:m.source})
            .then(data => { checkConnection(); link.send({t:'desktop_panel',to:m.from,reqId:m.reqId,ok:true,data}); })
            .catch(error => { if (link === remote) link?.send({t:'desktop_panel',to:m.from,reqId:m.reqId,ok:false,error:error.message}); });
        }
        return Promise.resolve()
          .then(() => getRemoteDesktopPanels().handle(m))
          .then(data => remote?.send({ t: 'desktop_panel', to: m.from, reqId: m.reqId, ok: true, data }))
          .catch(e => remote?.send({ t: 'desktop_panel', to: m.from, reqId: m.reqId, ok: false, error: e?.message || String(e) }));
      }
      if (['open', 'send', 'interrupt', 'permission', 'new', 'files', 'setopt'].includes(m.t)) {
        try { deliverRemote(checkedRemoteCommand(m)); }
        catch(e) { remote.send({t:m.t === 'open' ? 'history' : 'ack',to:m.from,reqId:m.reqId,ok:false,error:e.message}); }
      }
    },
    log: (s) => console.log(s),
  });
  remote.refresh();
  const stateHeartbeat=setInterval(()=>{publishRemoteState();applyKeepAwake();broadcast('remote:status',{...remoteStatus,unreachable:remoteKeepAwake.unreachable()});},5000);stateHeartbeat.unref();
  applyKeepAwake();
}
handle('remote:out',(e,obj)=>{
  if(!obj)return false;
  if(obj.t==='state'){remoteWindows.update(e.sender,obj);publishRemoteState();publishTaskState();return true;}
  return sendRemoteResponse(obj,e.sender);
});
handle('remote:status', () => remoteStatus);
handle('remote:validate', (_e,epoch) => {assertRemoteEpoch(epoch);return true;});

handle('app:info', async () => {
  if (process.env.CD_DEV_SCRIPT) return { claudePath: '', version: null, configDir: path.join(DATA_DIR, 'dev-history'), home: os.homedir(), platform: process.platform, gptWorkbench, loginWindowFixture:gptWorkbench && !app.isPackaged, devMode: true };
  await ensureCliUpdates();return refreshCliInfo();
});
handle('claude:updates',async(_e,action='status')=>{
  if(!['status','check','update','rollback'].includes(action))throw new Error('CLI 更新操作无效');
  if (action !== 'status' && typeof localNetguard !== 'undefined' && localNetguard) throw new Error('官方 CLI 由本机隔离入口管理');
  const service=await ensureCliUpdates();
  if(action==='status')return service.status();
  if(action==='check')return service.checkOnce();
  if(action==='update')return service.update();
  if(action==='rollback')return service.rollback();
  throw new Error('CLI 更新操作无效');
});

handle('workspace:pick', async (_e) => {
  const r = await dialog.showOpenDialog(winOf(_e), { title: nativeText('选择工作区文件夹'), properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  config.workspaces = [p, ...config.workspaces.filter((w) => w !== p)].slice(0, 20);
  config.currentWorkspace = p;
  saveConfig();
  return p;
});
handle('workspace:remove', (_e, p) => {
  config.workspaces = config.workspaces.filter((w) => w !== p);
  if (config.currentWorkspace === p) config.currentWorkspace = config.workspaces[0] || '';
  saveConfig();
  return config;
});
handle('workspace:files', (_e, cwd) => listFiles(cwd));

handle('sessions:list', (_e, cwd) => listSessions(cwd));
handle('sessions:load', async (_e, cwd, id) => {
  if(deleteSessionFile.isDeleting(cwd,id))throw Error('这个对话正在删除，请稍后再试');
  const events=await loadSession(cwd,id);
  if(deleteSessionFile.isDeleting(cwd,id))throw Error('这个对话正在删除，请稍后再试');
  return events;
});
handle('sessions:load-remote', async (_e, cwd, id) => {
  const checked=remoteFiles.validateCommand({cwd,sessionId:id});
  // Claude's history directory is keyed by the configured spelling, including
  // macOS aliases such as /var. Validate its real target without renaming it.
  if(deleteSessionFile.isDeleting(cwd,checked.sessionId))throw Error('这个对话正在删除，请稍后再试');
  const events=await loadSession(cwd,checked.sessionId);
  if(deleteSessionFile.isDeleting(cwd,checked.sessionId))throw Error('这个对话正在删除，请稍后再试');
  return events;
});
const deleteSessionFile=require('./session-deletion').createSessionDeletion({
  resolveFile:async(cwd,id)=>path.join(projectDirFor(cwd,await loadShellEnv()),id+'.jsonl'),
  getConfigDir:async()=>claudeConfigDir(await loadShellEnv()),getSessions:()=>sessions,
  preflightMetadata:()=>require('./session-deletion').validateSessionConfigBackup(CONFIG_FILE+'.bak',validConfig),
  preflightUploads:(cwd,id,_assertCurrent,stopped)=>{
    uploads ||= createUploads({rootDir:remoteUploadRoot,tempDir:path.join(DATA_DIR,'remote-uploads'),ownershipFile:path.join(DATA_DIR,'remote-upload-ownership.json'),send:()=>{}});
    for(const session of sessions.values())if(session.sessionId===id&&session.opts.cwd===cwd&&session.pendingUploadPaths?.size)bindSessionUploads(session);
    for(const session of stopped)if(session.pendingUploadPaths?.size)bindSessionUploads(session);
    return uploads.preflightSession(cwd,id);
  },
  cleanupUploads:(cwd,id,assertCurrent,stopped)=>{
    for(const session of stopped)if(session.pendingUploadPaths?.size)bindSessionUploads(session);
    return (uploads||createUploads({rootDir:remoteUploadRoot,tempDir:path.join(DATA_DIR,'remote-uploads'),ownershipFile:path.join(DATA_DIR,'remote-upload-ownership.json'),send:()=>{}})).trashSession(cwd,id,file=>shell.trashItem(file),assertCurrent);
  },
  cleanupMetadata:(cwd,id,stopped)=>{
    for(const s of stopped)s.titleDeleted=true;
    const {deletedSessionConfig,cleanSessionConfigBackup}=require('./session-deletion');
    cleanSessionConfigBackup(CONFIG_FILE+'.bak',cwd,id,validConfig);
    sessionTitles.invalidate(cwd,id,{strict:true});
    const next=deletedSessionConfig(config,cwd,id);
    atomicWriteJson(CONFIG_FILE,next,{validate:validConfig,backup:false});config=next;
  },
  trashItem:file=>shell.trashItem(file),onDeleted:(cwd,id)=>remoteWindows.broadcast({t:'_sessions_refresh',cwd,sessionId:id})
});
handle('sessions:delete',(_e,cwd,id,remoteEpoch)=>{
  const assertCurrent=()=>{
    if(remoteEpoch!==undefined)assertRemoteEpoch(remoteEpoch);
    // Another view can own terminals that this window has not confirmed stopping.
    if(remoteWindows.sessionViewCount(cwd,id)>1)throw Error('这个对话同时在多个窗口打开，请先关闭其他窗口再删除');
  };
  assertCurrent();return deleteSessionFile(cwd,id,assertCurrent);
});

handle('sessions:set-title',(_e,payload)=>{
  const {sessionId,title}=payload||{};
  if(typeof sessionId!=='string'||!/^[a-zA-Z0-9][\w-]{0,127}$/.test(sessionId)||typeof title!=='string'||!title.trim()||title.length>400||/[\r\n\0]/.test(title))throw Error('对话标题无效');
  const next={...config,titles:{...config.titles,[sessionId]:title.trim()}};
  atomicWriteJson(CONFIG_FILE,next,{validate:validConfig});config=next;return config;
});

function remoteModelConfirmation(event,session,model,remoteEpoch){
  const sender=event.sender,epoch=rendererEpochs.get(sender);
  return async({id})=>{
    const check=()=>{
      assertRemoteEpoch(remoteEpoch);
      if(quitting||!isMainRenderer(event)||rendererEpochs.get(sender)!==epoch||sessions.get(session.convKey)!==session||
        session.owner!==sender||session.sessionId!==id||(session.selectedModel ?? config.model)!==model||deleteSessionFile.isDeleting(session.opts.cwd,id))
        throw require('./chatgpt-ownership').notSent('对话窗口或目标模型已变化，请重新发送。');
      if([...sessions.values()].some(other=>other!==session&&other.sessionId===id&&other.occupied))
        throw require('./chatgpt-ownership').notSent('另一个窗口还在使用这个对话，请等待本轮完成或停止后再切换。');
    };
    check();
    return check;
  };
}

function desktopModelConfirmation(event,session,model){
  const sender=event.sender,epoch=rendererEpochs.get(sender);
  const display=route=>{
    if(!route)return nativeText('旧对话（模型服务未记录）');
    const ref=route.model??nativeText('ChatGPT（型号未记录）');
    const name=ref.startsWith('ext:')?ref.slice(4):ref||nativeText('Claude（默认模型）');
    if(!route.profileId)return name;
    const profile=chatgptSnapshot.profiles?.find(p=>p.id===route.profileId);
    return name+' · '+(profile?.identity?.email||profile?.label||route.profileId);
  };
  return async({id,source,target})=>{
    const window=BrowserWindow.fromWebContents(sender);
    const check=()=>{
      if(quitting||!isMainRenderer(event)||rendererEpochs.get(sender)!==epoch||sessions.get(session.convKey)!==session||
        session.owner!==sender||session.sessionId!==id||(session.selectedModel ?? config.model)!==model||deleteSessionFile.isDeleting(session.opts.cwd,id))
        throw require('./chatgpt-ownership').notSent('对话窗口或目标模型已变化，请重新发送。');
      if([...sessions.values()].some(other=>other!==session&&other.sessionId===id&&other.occupied))
        throw require('./chatgpt-ownership').notSent('另一个窗口还在使用这个对话，请等待本轮完成或停止后再切换。');
    };
    check();
    const result=await dialog.showMessageBox(window,{type:'question',buttons:['取消','切换并发送'].map(key=>nativeText(key)),defaultId:0,cancelId:0,noLink:true,
      message:nativeText('允许用新模型服务继续这个对话吗？'),
      detail:nativeText('对话：{0}\n原服务：{1}\n目标服务：{2}\n\n继续后，已有对话内容和本条消息可发送到目标服务。',
        {0:session.displayTitle||id,1:display(source),2:display(target)})});
    check();
    return result.response===1?check:false;
  };
}

handle('claude:send', async (_e, { convKey, content, opts, uuid, titleSeed }) => {
  if(quitting)throw new Error('应用正在退出，未启动新任务');
  if (process.env.CD_DEV_SCRIPT) return { error: '开发自测模式已禁用真实对话发送' };
  let s = sessions.get(convKey);
  const o = sessionOpts(opts || {});
  let phoneGrant=null;
  if(opts?.phoneProof!==undefined){
    if(opts.remote||!phoneActionGate||!_e.sender||_e.sender.isDestroyed())throw Error('手机授权已失效');
    phoneGrant=phoneActionGate.claim(opts.phoneProof,{owner:'desktop:'+_e.sender.id,epoch:rendererEpochs.get(_e.sender),convKey,cwd:o.cwd,content});
  }
  try{
  if(phoneGrant){
    phoneGrant.assertCurrent();if(s?.owner&&s.owner!==_e.sender)throw Error('对话所属窗口已变化');
    const mode=s?(s.opts.permissionMode||'default'):(config.remoteSafeMode?'default':'acceptEdits');
    if(!['default','plan','acceptEdits'].includes(mode)||config.remoteSafeMode&&mode!=='default'||mode!==phoneGrant.permissionMode)throw Error('请在电脑上确认');
    o.permissionMode=mode;o.requiredPermissionMode=mode;
  }
  if(deleteSessionFile.isDeleting(o.cwd,s?.sessionId||opts?.resumeId))throw new Error('这个对话正在删除，请稍后新建对话');
  if (opts && opts.remote) {
    assertRemoteEpoch(opts.remoteEpoch);
    remoteFiles.validateCwd(o.cwd);
    if (config.remoteSafeMode) {
      o.permissionMode = 'default';
      o.requiredPermissionMode = 'default';
      if (s && (s.occupied || s.busy || s.starting) && s.opts.permissionMode !== 'default') throw new Error('当前任务使用较宽权限，请停止后再从手机发送');
    }
  }
  if (!s) {
    s = new ClaudeSession(convKey, { ...o, resumeId: opts && opts.resumeId });
    sessions.set(convKey, s);
  }
  if (s.owner && s.owner!==_e.sender && s.owner.isDestroyed?.()===false) throw Error('对话所属窗口已变化');
  s.owner = _e.sender;
  s.selectedModel=o.model;
  if(opts?.uploadPaths?.length)bindSessionUploads(s,opts.uploadPaths);
  if(!s.sessionId && s.titleSeed===undefined && !s.titleAttemptStarted)initializeSessionTitle(s,content,titleSeed);
  // The queue announces the actual mode when this message is dispatched.
  const confirm=opts?.localModelSwitch===true&&!phoneGrant&&!opts.remote&&!s.delegated
    ?desktopModelConfirmation(_e,s,o.model)
    :opts?.remote===true&&config.remoteAllowModelSwitch===true&&!phoneGrant&&!s.delegated
      ?remoteModelConfirmation(_e,s,o.model,opts.remoteEpoch):undefined;
  const sending=s.send(content, o, uuid,phoneGrant?()=>{phoneGrant.assertCurrent();if((s.opts.permissionMode||'default')!==phoneGrant.permissionMode)throw Error('对话权限已变化');}:opts?.remote?()=>assertRemoteEpoch(opts.remoteEpoch):undefined,undefined,confirm);publishTaskState();
  await sending;
  if(typeof personal!=='undefined')personal.record('单聊',o.model);
  publishTaskState();
  return true;
  }finally{phoneGrant?.release();}
});
// 对话回退：把文件恢复到某条消息发送之前（dryRun 只预览会改哪些文件）
handle('claude:rewind', async (_e, { convKey, sessionId, cwd, userMessageId, dryRun, model, effort, permissionMode }) => {
  if(quitting)throw new Error('应用正在退出，未启动回退');
  let s = sessions.get(convKey);
  if (!s) {
    if (!sessionId) return { error: '这个对话还没有开始' };
    s = new ClaudeSession(convKey, { ...sessionOpts({ cwd, model, effort, permissionMode }), resumeId: sessionId });
    sessions.set(convKey, s);
  }
  s.owner = _e.sender;
  await s.ensureStarted();
  const r = await s.request({ subtype: 'rewind_files', user_message_id: userMessageId, ...(dryRun ? { dry_run: true } : {}) });
  if (r.subtype !== 'success') return { error: r.error || '回退失败' };
  return r.response || {};
});
handle('claude:interrupt', async (_e, convKey, runId, remoteEpoch, phoneProof) => {
  if(remoteEpoch!==undefined)assertRemoteEpoch(remoteEpoch);
  const s = sessions.get(convKey);
  if (!s) throw new Error('此对话没有正在运行的进程');
  const grant=phoneProof?phoneActionGate?.claimControl(phoneProof,{actionId:'conversation.stop',owner:'desktop:'+_e.sender.id,epoch:rendererEpochs.get(_e.sender),convKey,cwd:s.opts.cwd,runId:runIdentity(s)}):null;
  if(phoneProof&&(!grant||s.owner!==_e.sender))throw Error('手机授权已失效');
  try {
  grant?.assertCurrent();
  if((runId!==undefined||phoneProof)&&((!s.busy&&!s.starting)||(runId!==undefined&&runId!==runIdentity(s))))throw new Error('这一轮任务已结束或改变，请刷新后再中断');
  s.userInterruptTurn=s.turnId;
  await s.interrupt();
  return true;
  } finally { grant?.release(); }
});
handle('claude:permission', async (_e, { convKey, requestId, response, remoteEpoch }) => {
  if(remoteEpoch!==undefined)assertRemoteEpoch(remoteEpoch);
  const s = sessions.get(convKey);
  if (!s) throw new Error('此权限请求已失效');
  await s.respondPermission(requestId, response);
  return true;
});
handle('claude:close', async (_e, convKey, phoneProof) => {
  const s = sessions.get(convKey);
  const grant=phoneProof?phoneActionGate?.claimControl(phoneProof,{actionId:'conversation.close',owner:'desktop:'+_e.sender.id,epoch:rendererEpochs.get(_e.sender),convKey,cwd:s?.opts.cwd,runId:s?runIdentity(s):null}):null;
  if(phoneProof&&(!grant||!s||s.owner!==_e.sender))throw Error('手机授权已失效');
  try {
  grant?.assertCurrent();
  if (s) {
    await s.kill();
    if(sessions.get(convKey)===s)sessions.delete(convKey);
  }
  return true;
  } finally { grant?.release(); }
});

const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const pastedImageMaintenance=require('./pasted-image-maintenance').createPastedImageMaintenance({
  imageDir:path.join(DATA_DIR,'pasted-images'),
  getProjectsDir:async()=>[path.join(os.homedir(),'.claude','projects'),path.join(claudeConfigDir(await loadShellEnv()),'projects')],
  enabled:!process.env.CD_DATA_DIR&&!process.env.CD_DEV_SCRIPT,
  canRun:()=>!quitting&&![...sessions.values()].some(s=>s.busy||s.starting||s.occupied),
  trashItem:file=>shell.trashItem(file),
  onResult:result=>{if(result.trashed?.length)console.log('截图整理：已将 '+result.trashed.length+' 张超过30天且无会话引用的图片移入废纸篓');},
});
function describeFile(p) {
  const displayName=path.basename(p);
  pastedImageMaintenance.protect(p);
  try {
    const real=fs.realpathSync(p);
    pastedImageMaintenance.protect(real);
    // Keep the screenshot's real name in history even if it was picked through
    // a renamed symlink; ordinary attachments retain their selected path.
    const imageRoot=fs.realpathSync(path.join(DATA_DIR,'pasted-images'));
    if(path.dirname(real)===imageRoot)p=real;
  } catch {}
  const ext = path.extname(p).toLowerCase();
  let size = 0;
  let isDir = false;
  try {
    const st = fs.statSync(p);
    size = st.size;
    isDir = st.isDirectory();
  } catch {}
  const item = { path: p, name: displayName, size, isDir, mediaType: IMAGE_TYPES[ext] || null };
  if (item.mediaType && size < 15 * 1024 * 1024) item.data = fs.readFileSync(p).toString('base64');
  return item;
}
handle('files:pick', async (_e) => {
  const r = await dialog.showOpenDialog(winOf(_e), { title: nativeText('添加图片或文件'), properties: ['openFile', 'multiSelections'] });
  if (r.canceled) return [];
  return r.filePaths.map(describeFile);
});
handle('files:describe', (_e, paths) => paths.map(describeFile));
handle('files:describe-remote', (_e, paths) => remoteFiles.validateAttachments(paths).map(describeFile));
const savePastedImage=require('./pasted-images').createPastedImages({dir:path.join(DATA_DIR,'pasted-images')});
handle('files:save-temp-image',(_e,payload)=>{const file=savePastedImage(payload);pastedImageMaintenance.protect(file);return file;});

panelHandle('shell:open', async (_e, target) => {
  if (typeof target === 'string' && /^https?:\/\//i.test(target)) {
    const url = new URL(target);
    await openSafeExternal(url.href, { shell });
    return { ok: true };
  }
  const info = await panelStat(target);
  const error = await shell.openPath(info.path);
  return error ? { error: '无法打开此文件，请检查是否已安装对应应用' } : { ok: true };
});
panelHandle('shell:reveal', async (_e, target) => {
  const info = await panelStat(target);
  shell.showItemInFolder(info.path);
  return { ok: true };
});
panelHandle('shell:terminal', async (_e, cwd) => {
  const info = await panelStat(cwd);
  if (!info.isDir) panelFail('终端工作目录必须是文件夹');
  await new Promise((resolve, reject) => execFile('open', ['-a', 'Terminal', info.path], (err) => err ? reject(err) : resolve()));
  return { ok: true };
});
handle('clipboard:write', (_e, text, phoneAuthorization) => {
  const grant=phoneAuthorization?phoneActionGate?.claimCopy(phoneAuthorization.proof,{owner:'desktop:'+_e.sender.id,epoch:rendererEpochs.get(_e.sender),convKey:phoneAuthorization.convKey,cwd:phoneAuthorization.cwd}):null;
  if(phoneAuthorization&&!grant)throw Error('手机授权已失效');
  try{if(phoneAuthorization){if(typeof text!=='string'||Buffer.byteLength(text)>1024*1024)throw Error('请在电脑上检查复制内容');let candidate=text;const secrets=voiceSecrets();for(let depth=0;depth<=4;depth++){if(redactSecrets(candidate,secrets)!==candidate)throw Error('请在电脑上检查复制内容');const decoded=candidate.replace(/(?:%[0-9a-f]{2})+/gi,part=>{try{return decodeURIComponent(part);}catch{return part;}});if(decoded===candidate)break;if(depth===4)throw Error('请在电脑上检查复制内容');candidate=decoded;}}grant?.assertCurrent();return clipboard.writeText(text);}finally{grant?.release();}
});
handle('file:save-text', async (_e, { name, text, phoneProof, convKey, cwd }) => {
  const grant=phoneProof?phoneActionGate?.claimExport(phoneProof,{owner:'desktop:'+_e.sender.id,epoch:rendererEpochs.get(_e.sender),convKey,cwd}):null;
  if(phoneProof&&(!grant||typeof text!=='string'||Buffer.byteLength(text)>10*1024*1024))throw Error('手机授权已失效');
  try {
    const checkSecrets=()=>{if(phoneProof&&voiceSecrets().some(secret=>typeof secret==='string'&&secret&&text.includes(secret)))throw Error('请在电脑上检查导出内容');};
    grant?.assertCurrent();
    checkSecrets();
    const r = await dialog.showSaveDialog(winOf(_e), { title: nativeText('导出对话'), defaultPath: path.join(config.currentWorkspace || os.homedir(), name), filters: [{ name: 'Markdown', extensions: ['md'] }] });
    if (r.canceled || !r.filePath) return null;
    grant?.assertCurrent();
    checkSecrets();
    fs.writeFileSync(r.filePath, text);
    return r.filePath;
  } finally { grant?.release(); }
});
handle('ui:context-menu', async (_e, payload = {}) => {
  const win = winOf(_e);
  if (!win || win.isDestroyed()) return { ok: false };
  const isEditable = Boolean(payload?.isEditable);
  const hasSelection = Boolean(payload?.hasSelection);
  const hasText = Boolean(payload?.hasText);
  const rawFilePath = typeof payload?.filePath === 'string' ? payload.filePath.trim() : '';
  const rawLinkUrl = typeof payload?.linkUrl === 'string' ? payload.linkUrl.trim() : '';
  const linkUrl = /^https?:\/\//i.test(rawLinkUrl) ? rawLinkUrl : '';
  const codeText = typeof payload?.codeText === 'string' ? payload.codeText.slice(0, 512 * 1024) : '';
  const msgText = typeof payload?.msgText === 'string' ? payload.msgText.slice(0, 512 * 1024) : '';
  const selectedText = typeof payload?.selectedText === 'string' ? payload.selectedText.slice(0, 512 * 1024) : '';
  let filePath = '';
  let fileExists = false;
  let fileIsDir = false;
  if (rawFilePath) {
    try {
      const expanded = rawFilePath.startsWith('~/') ? path.join(os.homedir(), rawFilePath.slice(2)) : rawFilePath;
      filePath = panelPath(expanded);
      const info = await panelStat(filePath);
      fileExists = true;
      fileIsDir = info.isDir;
    } catch {}
  }
  const shortPath = filePath.length > 64 ? filePath.slice(0, 26) + '…' + filePath.slice(-34) : filePath;
  const hasEditOrSel = hasSelection || isEditable || hasText;
  const template = [
    { label: shortPath, enabled: false, visible: Boolean(filePath) },
    { id: 'ctx:copy', label: nativeText('复制'), visible: hasSelection, click: () => { if (selectedText) { clipboard.writeText(selectedText); if (!win.isDestroyed()) win.webContents.send('app:toast', nativeText('已复制')); } else if (!win.isDestroyed()) win.webContents.copy(); } },
    { id: 'ctx:cut', label: nativeText('剪切'), role: 'cut', visible: isEditable && hasSelection },
    { id: 'ctx:paste', label: nativeText('粘贴'), role: 'paste', visible: isEditable },
    { id: 'ctx:select-all', label: nativeText('全选'), role: 'selectAll', visible: isEditable || hasText },
    { type: 'separator', visible: Boolean((hasEditOrSel || filePath) && (filePath || linkUrl)) },
    { id: 'ctx:open-file', label: nativeText('打开文件'), visible: Boolean(filePath && fileExists), click: () => { shell.openPath(filePath).then((err) => { if (err && !win.isDestroyed()) win.webContents.send('app:toast', nativeText('无法打开此文件')); }).catch(() => {}); } },
    { id: 'ctx:reveal-file', label: nativeText('在访达中显示（查看路径）'), visible: Boolean(filePath && fileExists), click: () => { shell.showItemInFolder(filePath); } },
    { id: 'ctx:save-file-as', label: nativeText('另存为…'), visible: Boolean(filePath && fileExists && !fileIsDir), click: async () => { const r = await dialog.showSaveDialog(win, { title: nativeText('另存为'), defaultPath: path.basename(filePath) }); if (!r.canceled && r.filePath) { try { await fs.promises.copyFile(filePath, r.filePath); if (!win.isDestroyed()) win.webContents.send('app:toast', nativeText('已保存到：') + r.filePath); } catch (err) { if (!win.isDestroyed()) win.webContents.send('app:toast', nativeText('保存失败：') + (err.message || err)); } } } },
    { id: 'ctx:copy-path', label: nativeText('复制文件路径'), visible: Boolean(filePath), click: () => { clipboard.writeText(filePath); if (!win.isDestroyed()) win.webContents.send('app:toast', nativeText('已复制路径')); } },
    { id: 'ctx:open-link', label: nativeText('在浏览器中打开链接'), visible: Boolean(linkUrl), click: () => { openSafeExternal(linkUrl, { shell }).catch(() => {}); } },
    { id: 'ctx:copy-link', label: nativeText('复制链接地址'), visible: Boolean(linkUrl), click: () => { clipboard.writeText(linkUrl); if (!win.isDestroyed()) win.webContents.send('app:toast', nativeText('已复制链接')); } },
    { type: 'separator', visible: Boolean((hasEditOrSel || filePath || linkUrl) && (codeText || (msgText && !hasSelection))) },
    { id: 'ctx:copy-code', label: nativeText('复制代码块'), visible: Boolean(codeText), click: () => { clipboard.writeText(codeText); if (!win.isDestroyed()) win.webContents.send('app:toast', nativeText('已复制代码块')); } },
    { id: 'ctx:copy-msg', label: nativeText('复制整条内容'), visible: Boolean(msgText && !hasSelection), click: () => { clipboard.writeText(msgText); if (!win.isDestroyed()) win.webContents.send('app:toast', nativeText('已复制内容')); } },
  ];
  if (template.some((item) => item.type !== 'separator' && item.visible)) {
    Menu.buildFromTemplate(template).popup({ window: win });
  }
  return { ok: true };
});
handle('system:privacy', (_e, pane) => shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`));
handle('system:keyboard', () => shell.openExternal('x-apple.systempreferences:com.apple.Keyboard-Settings.extension'));
handle('helpers:get', () => {
  const helpers=helpersStore.loadHelpers();
  if(helpers.configWarning) broadcast('app:toast',helpers.configWarning);
  return helpersRevision.present(helpers);
});
handle('helpers:save', (_e, h) => {
  // 20.3：公网地址一律必须 https（http 只允许本机/局域网——本地模型）。
  for (const p of (h && h.providers) || []) {
    if (p && typeof p.baseUrl === 'string' && !httpAllowed(p.baseUrl))
      throw new Error('公网地址必须用 https，否则密钥会明文传输：' + p.baseUrl);
  }
  helpersStore.saveHelpers(helpersRevision.prepare(h,helpersStore.loadHelpers()));
  providerQuotaService.invalidate();
  helpersVersion++;
  return helpersRevision.present(helpersStore.loadHelpers());
});
handle('helpers:provider-presets', () => providerCatalog.getProviderPresets());
const {createLibrary}=require('./expert-library');
async function expertLibrary(){return createLibrary(claudeConfigDir(await loadShellEnv()));}
const libraryFailure=error=>({ok:false,code:['LIBRARY_CONFLICT','LIBRARY_MANIFEST','LIBRARY_INPUT'].includes(error.message)?error.message:error.code==='EEXIST'?'LIBRARY_CONFLICT':'LIBRARY_IO'});
handle('library:list',async()=>{try{return (await expertLibrary()).list();}catch(error){return libraryFailure(error);}});
handle('library:set',async(_e,input)=>{
  try{
    const result=(await expertLibrary()).set(input?.id,input?.enabled);
    broadcast('library:changed');return result;
  }catch(error){return libraryFailure(error);}
});
const officialMcp=require('./official-mcp');
const {probeMcp}=require('./mcp-probe');
const mcpProbes=new Set();
handle('mcp:catalog',()=>officialMcp.listOfficialMcp(helpersStore.loadHelpers()));
handle('mcp:test',async(_e,input)=>{
  if(!input||typeof input.providerId!=='string'||typeof input.serviceId!=='string')return {ok:false,code:'MCP_PROVIDER'};
  const id=JSON.stringify([input.providerId,input.serviceId]);
  if(mcpProbes.has(id)||mcpProbes.size>=3)return {ok:false,code:'MCP_BUSY'};
  mcpProbes.add(id);
  try{
    const server=officialMcp.resolveOfficialMcp(helpersStore.loadHelpers(),input.providerId,input.serviceId);
    return await probeMcp(server,{env:await loadShellEnv()});
  }catch(error){return {ok:false,code:['MCP_PROVIDER','MCP_KEY','MCP_CODE','MCP_ADDRESS'].includes(error.message)?error.message:'MCP_RUNTIME'};}
  finally{mcpProbes.delete(id);}
});
handle('helpers:provider-quota', (_e,id,force) => getProviderQuota(id,force === true));
handle('chatgpt:account',async(_e,action,arg)=>{
  const snapshot=await chatgptAccount.action(action,arg);
  if(snapshot && Array.isArray(snapshot.models)){
    chatgptSnapshot=snapshot;
    chatgptSnapshotEpoch=chatgptAccount.profileEpoch();
    // Account sessions restart through their profile epoch in the session signature.
    if(!['status','usage'].includes(action)) broadcast('chatgpt:changed');
  }
  return snapshot;
});
let codexUsageInFlight=null;
handle('helpers:codex-usage',async()=>{
  if(codexUsageInFlight)return codexUsageInFlight;
  const env=await loadShellEnv();
  const bin=helpersStore.loadHelpers().agents?.codex?.path || findBin(env,'codex');
  if(!bin)throw new Error('请先安装 Codex CLI。');
  codexUsageInFlight ||= require('./codex-usage').readCodexUsage(bin,env,{cwd:DATA_DIR}).finally(()=>{codexUsageInFlight=null;});
  return codexUsageInFlight;
});
handle('helpers:provider-link', async (_e,url) => {
  const {allowedProviderLink} = require('./provider-links');
  if(!allowedProviderLink(url,providerCatalog.getProviderPresets(),helpersStore.loadHelpers().providers||[]))throw new Error('只支持已配置的官方 HTTPS 链接');
  try{await openSafeExternal(url, { shell });return true;}catch{throw new Error('无法打开浏览器，请稍后重试');}
});
handle('helpers:detect-providers', () => helpersStore.detectLocalProviders());
// ---------- 20.2 自定义命令行助手 ----------
const CUSTOM_AGENT_LIMIT = 20;
// 命令存在性：绝对路径直接查；命令名沿 PATH 找。
function findCustomCommand(command, env) {
  if (typeof command !== 'string' || !command.trim() || command.includes('\0')) return null;
  if (path.isAbsolute(command)) {
    try { fs.accessSync(command, fs.constants.X_OK); return command; } catch { return null; }
  }
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, command);
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {}
  }
  return null;
}
handle('helpers:detect-custom-agents', async () => {
  const env = await loadShellEnv();
  const h = helpersStore.loadHelpers();
  const out = {};
  for (const c of h.customAgents || []) out[c.id] = findCustomCommand(c.command, env);
  return out;
});
handle('helpers:custom-agent-test', async (_e, command) => {
  const env = await loadShellEnv();
  const found = findCustomCommand(typeof command === 'string' ? command.trim() : '', env);
  if (!found) return { ok: false, error: '没有找到这个命令：请填绝对路径，或确认它已安装并在 PATH 里。' };
  return { ok: true, path: found };
});
handle('helpers:custom-agents', async (_e, input) => {
  if (!input || typeof input !== 'object' || !['add', 'update', 'remove'].includes(input.operation)) throw new Error('自定义助手请求无效');
  const h = helpersStore.loadHelpers();
  const list = [...(h.customAgents || [])];
  if (input.operation === 'remove') {
    const id = typeof input.id === 'string' ? input.id : '';
    const index = list.findIndex((c) => c && c.id === id);
    if (index < 0) throw new Error('没有找到这个自定义助手');
    list.splice(index, 1);
  } else {
    const entry = input.entry;
    const problems = helpersStore.customAgentProblems(entry || null);
    if (problems.length) throw new Error(problems[0]);
    if (input.operation === 'add') {
      if (list.length >= CUSTOM_AGENT_LIMIT) throw new Error('自定义助手最多 20 个，请先删掉不用的');
      list.push({ ...entry, args: entry.args || [], enabled: entry.enabled !== false });
    } else {
      const index = list.findIndex((c) => c && c.id === entry.id);
      if (index < 0) throw new Error('没有找到这个自定义助手');
      list[index] = { ...list[index], ...entry, args: entry.args || list[index].args || [] };
    }
    // 保存前检查命令真实存在且可执行（绝对路径或 PATH 里）。
    const env = await loadShellEnv();
    for (const c of list) {
      if (c.enabled === false) continue;
      if (!findCustomCommand(c.command, env)) throw new Error(`没有找到命令「${c.command}」：请填绝对路径，或确认它已安装并在 PATH 里。`);
    }
  }
  const latest=helpersStore.loadHelpers();
  if(JSON.stringify(latest.customAgents||[])!==JSON.stringify(h.customAgents||[]))throw Error('自定义助手已变化，请重新打开后再操作');
  const next = { ...latest, customAgents: list };
  helpersStore.saveHelpers(next);
  helpersVersion++;
  return helpersRevision.present(helpersStore.loadHelpers());
});
// 20.4：run_agent 遇到未安装的助手会把请求写进数据目录的有界通知文件；
// 这里周期性读取并弹「一键安装」——安装软件必须桃桃点一下，语音和手机都不触发。
// 15.1/15.5：同一入口周期读取 mcp-server 的派活实时步骤（helpers-activity.json）
// 并广播给所有窗口；新窗口用 helpers:activity:get 拉一次初始值。
const {createClaudeWindowJobs}=require('./claude-window');
const {createClaudeWindowBridge}=require('./claude-window-bridge');
function claudeWindowPlanModels(){
  const pid=typeof PLAN_ID==='string'?PLAN_ID:'chatgpt-plan';
  return (typeof chatgptSnapshot!=='undefined' && Array.isArray(chatgptSnapshot?.models) ? chatgptSnapshot.models : [])
    .filter(m => m && typeof m.id === 'string' && m.id && m.kind === 'chat' && m.enabled !== false)
    .map(m => 'ext:' + pid + '/' + m.id);
}
function claudeWindowModels(){const ext=[...helpersStore.chatModels(helpersStore.loadHelpers()).map(m=>'ext:'+m.provider.id+'/'+m.id),...claudeWindowPlanModels()];return config.claudeWindowAllowOfficial===false?ext:['haiku','sonnet','opus',...ext];}
const claudeWindowJobs=createClaudeWindowJobs({
  getParent:key=>sessions.get(key),
  getSettings:()=>{const h=helpersStore.loadHelpers();return{...h.agents?.['claude-window'],enabled:h.enabled!==false&&h.agents?.['claude-window']?.enabled===true,allowOfficial:config.claudeWindowAllowOfficial!==false};},
  getModels:claudeWindowModels,
  getDeniedPaths:()=>[DATA_DIR,process.env.CD_HELPERS_FILE].filter(Boolean),
  createSession:meta=>{const session=new ClaudeSession(meta.convKey,meta.opts);session.delegated=true;session.parentSessionId=sessions.get(meta.parentKey)?.sessionId;session.parentCwd=sessions.get(meta.parentKey)?.opts.cwd;session.displayTitle=meta.title;session.titleSeed=undefined;session.owner=sessions.get(meta.parentKey)?.owner||activeWindow()?.webContents||null;sessions.set(meta.convKey,session);return session;},
  publish:event=>{
    const session=sessions.get(event.convKey);
    if(event.type==='finished'&&session?.sessionId){
      const sid=session.sessionId;
      if(!config.titles[sid])config.titles[sid]=event.title+(event.cancelled?' · 已中断':event.failed?' · 出错':' · 已完成');
      if(config.delegationAutoArchive===true&&!event.failed&&!event.cancelled){
        const item={sessionId:sid,cwd:session.opts.cwd,title:config.titles[sid],at:Date.now(),...(session.parentSessionId?{parentSessionId:session.parentSessionId,parentCwd:session.parentCwd}:{})};
        config.delegationArchives=[item,...(config.delegationArchives||[]).filter(x=>x.sessionId!==sid||x.cwd!==item.cwd)].slice(0,200);event={...event,archived:item};
        queueMicrotask(()=>{if(!session.occupied)session.kill().catch(()=>console.warn('CLAUDE_WINDOW_ARCHIVE_STOP_FAILED'));});
      }
      saveConfig();
    }
    const owner=session?.owner||sessions.get(event.parentKey)?.owner;if(owner&&!owner.isDestroyed())owner.send('claude:delegation',event);publishTaskState();
  },
  scrub:text=>{const secrets=[...collectSecrets(helpersStore.loadHelpers()),...Object.entries(process.env).filter(([k,v])=>/(?:key|token|secret|password|auth)/i.test(k)&&typeof v==='string'&&v.length>=8).map(([,v])=>v)];let out=String(text);for(const secret of secrets)out=out.split(secret).join('[已脱敏]');return out;},
  log:(...codes)=>console.log(...codes),
});
async function runBridgedCli(parentKey, args, emit, signal) {
  const parent = sessions.get(parentKey);
  if (!parent) throw Object.assign(new Error('CLAUDE_WINDOW_PARENT_GONE'), { code: 'CLAUDE_WINDOW_PARENT_GONE' });
  const agent = String(args?.agent || '');
  const h = helpersStore.loadHelpers();
  const def = agent !== 'claude-window' ? helpersStore.AGENTS[agent] : null;
  const conf = def ? (h.agents || {})[agent] : null;
  const custom = !def && agent.startsWith('custom-') ? (h.customAgents || []).find((c) => c && c.enabled !== false && c.id === agent) : null;
  if ((!def || !conf?.enabled) && !custom) throw new Error(`编程助手 ${agent} 未启用`);
  const expectedCwd = path.resolve(parent.opts.cwd);
  const reqCwd = path.resolve(String(args?.cwd || expectedCwd));
  if (reqCwd !== expectedCwd) throw new Error('工作区路径不一致');
  if (!Array.isArray(args?.argv) || args.argv.some((a) => typeof a !== 'string' || a.includes('\0'))) throw new Error('CLI 参数无效');
  const rawEnv = require('./third-party-env').thirdPartyEnv(await loadShellEnv(),custom?.env);
  delete rawEnv.CLAUDE_CODE_OAUTH_TOKEN;
  delete rawEnv.ANTHROPIC_API_KEY;
  delete rawEnv.ANTHROPIC_AUTH_TOKEN;
  delete rawEnv.ANTHROPIC_BASE_URL;
  delete rawEnv.NODE_USE_ENV_PROXY;
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
    if (String(rawEnv[k] || '').includes('127.0.0.1:17890')) delete rawEnv[k];
  }
  const childEnv = { ...rawEnv };
  for (const [k, v] of Object.entries(args?.extraEnv || {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k)) continue;
    if (/^(?:PATH|HOME|NODE_OPTIONS|DYLD_[A-Z_]*|LD_[A-Z_]*|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_.*)$/i.test(k)) continue;
    if (typeof v === 'string') childEnv[k] = v;
  }
  const filteredEnv = await assistantEnv(childEnv,agent,config.assistantsUseBuiltinProxy);
  const rawBin = def ? def.bin(conf || {}) : custom.command;
  const binPath = findCustomCommand(rawBin, filteredEnv) || rawBin;
  assertAssistantCommand(binPath,args.argv);
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error('CLAUDE_WINDOW_CANCELLED'), { code: 'CLAUDE_WINDOW_CANCELLED' }));
    let p;
    try {
      p = spawn(binPath, args.argv, { cwd: expectedCwd, env: assistantLaunchEnv(filteredEnv,agent), detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ exitCode: 1, out: '', err: e.message, launchErrorCode: e.code || 'ERR', stopReason: '无法启动助手：' + e.message });
    }
    let out = '', err = '', launchErrorCode = '', stopReason = '', killed = false;
    const stopProc = (reason = '') => {
      if (reason && !stopReason) stopReason = reason;
      if (killed) return;
      killed = true;
      try { if (p.pid > 0) process.kill(-p.pid, 'SIGTERM'); } catch {}
      setTimeout(() => { try { if (p.pid > 0) process.kill(-p.pid, 'SIGKILL'); } catch {} }, 250).unref?.();
    };
    const onAbort = () => stopProc('请求已取消，助手已停止');
    signal?.addEventListener('abort', onAbort, { once: true });
    const timeoutMs = Math.max(60000, Math.min(240 * 60000, Number(args?.timeoutMs) || 38 * 60000));
    const timer = setTimeout(() => stopProc('助手运行超时，已停止'), timeoutMs);
    timer.unref?.();
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      out += d;
      if (out.length > 400000) out = out.slice(-400000);
      emit?.({ type: 'cli', stream: 'out', data: String(d) });
    });
    p.stderr.on('data', (d) => {
      err += d;
      if (err.length > 50000) err = err.slice(-50000);
      emit?.({ type: 'cli', stream: 'err', data: String(d) });
    });
    p.on('error', (e) => {
      launchErrorCode = e.code || 'ERR';
      stopProc(e.code === 'ENOENT' ? '命令不存在' : '启动失败：' + e.message);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ exitCode: code == null ? 1 : code, out, err, launchErrorCode, stopReason });
    });
  });
}
const builtinBrowserMcp = createBuiltinBrowserMcp({
  BrowserWindow,
  screen,
  guardedSession: () => require('electron').session.fromPartition('builtin-browser-guarded'),
  isBlockedUrl: isClaudeUrl,
  log: (code, info) => console.log(code, info || ''),
});
handle('builtin-browser:open', (_e, targetUrl) => builtinBrowserMcp.openWindow(targetUrl));
const claudeWindowBridge=createClaudeWindowBridge({getParent:key=>sessions.get(key),submit:(...args)=>claudeWindowJobs.submit(...args),runCli:runBridgedCli,proxyBrowser:(req,res)=>browserMcpBridge.proxy(req,res),proxyBuiltinBrowser:(req,res)=>builtinBrowserMcp.proxy(req,res)});
claudeWindowBridge.ready.catch(()=>console.warn('CLAUDE_WINDOW_BRIDGE_START_FAILED'));
const {readAgentActivity} = require('./helpers/agent-activity');
let lastActivityMerged = '';
function pollAgentActivity() {
  const jobs = readAgentActivity(DATA_DIR);
  const serialized = JSON.stringify(jobs);
  if (serialized !== lastActivityMerged) {
    lastActivityMerged = serialized;
    broadcast('helpers:activity', jobs);
  }
}
handle('helpers:activity:get', () => readAgentActivity(DATA_DIR));
const {createBrowserMcpBridge}=require('./browser-mcp-bridge');
const browserMcpBridge=createBrowserMcpBridge({
  getLaunchSpec: async () => {
    const env = await loadShellEnv();
    const nodeBin = findNode(env);
    const def = helpersStore.BUILTIN_EXTENSIONS?.browser;
    if (!nodeBin || !def) return null;
    const mcpModules = process.env.CD_MCP_MODULES || path.join(setup.MCP_DIR, 'node_modules');
    const entry = path.join(mcpModules, def.entry);
    return { command: nodeBin, entry, args: def.args(DATA_DIR) };
  },
  getEnv: () => loadShellEnv(),
  log: (code, info) => console.log(code, info || ''),
});

// ---------- 21：AI 群聊 / 多角色协作圆桌 ----------
const {thirdPartyEnv,assistantEnv,assistantLaunchEnv,assertAssistantCommand}=require('./third-party-env');
const groupChildren=require('./group-chat/children').createGroupChildren();
const groupChatStore = createGroupChatStore(DATA_DIR);
async function runGroupChatModel({ engineId, system, prompt, signal, group, attachments,effort }) {
  const h = helpersStore.loadHelpers();
  const slash = String(engineId || '').indexOf('/');
  const pid = slash > 0 ? engineId.slice(0, slash) : '';
  const mid = slash > 0 ? engineId.slice(slash + 1) : engineId;
  const prov = (h.providers || []).find((p) => p && p.id === pid && p.enabled !== false);
  if (!prov) throw new Error(`找不到已启用的模型服务商：${engineId}`);
  const input = attachments?.length ? await require('./group-chat/attachments').modelAttachmentInput(group,attachments,{
    vision:prov.models?.find(m=>m.id === mid)?.supportsVision === true,prompt,
  }) : {prompt};
  const result = await chatCompletion({ provider: prov, model: mid, system, ...input, signal, effort });
  const text = result.text.trim();
  if (!text) throw new Error(result.limitReached ? '模型已达输出上限，尚无回复正文' : '模型未返回回复正文');
  return { text };
}
// 群聊工作区：目录不存在时 spawn 会误报「命令 ENOENT」，这里先建好或给出明确提示
function ensureGroupWorkDir(cwd) {
  const workDir = path.resolve(String(cwd || '').trim() || DEFAULT_WORKSPACE);
  try {
    fs.mkdirSync(workDir, { recursive: true });
    if (!fs.statSync(workDir).isDirectory()) throw new Error('不是文件夹');
  } catch (e) {
    throw new Error(`群聊工作区不可用：${workDir}（${e.code || e.message}）。请在「管理成员与分工」里换一个存在的文件夹。`);
  }
  return workDir;
}
async function runGroupAgentTask({ agent, prompt, cwd, readOnly, signal, effort, effortRef }) {
  const h = helpersStore.loadHelpers();
  const workDir = ensureGroupWorkDir(cwd);
  const def = helpersStore.AGENTS[agent];
  const conf = def ? (h.agents || {})[agent] : null;
  const custom = !def && String(agent).startsWith('custom-')
    ? (h.customAgents || []).find((c) => c && c.enabled !== false && c.id === agent)
    : null;
  if ((!def || !conf?.enabled) && !custom) throw new Error(`助手 ${agent} 未启用`);
  const env = thirdPartyEnv(await loadShellEnv(),custom?.env);
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  delete env.CLAUDE_CONFIG_DIR;
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.ANTHROPIC_BASE_URL;
  delete env.NODE_USE_ENV_PROXY;
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
    if (String(env[k] || '').includes('127.0.0.1:17890')) delete env[k];
  }
  const model = conf?.model || custom?.models?.[0] || '';
  if(readOnly && (def?.readOnlySupported===false || (custom&&!custom.readOnlyArgs?.length))){
    throw Error('该助手未配置只读模式，不能参与只读讨论。');
  }
  const effectiveReadOnly=!!readOnly;
  const finalTask=prompt;
  let outFile = null;
  let binPath;
  let argv;
  if (def) {
    if (agent === 'codex') {
      fs.mkdirSync(path.join(DATA_DIR, 'tmp'), { recursive: true });
      outFile = path.join(DATA_DIR, 'tmp', `grp-codex-${crypto.randomUUID()}.txt`);
    }
    const extra = typeof def.env === 'function' ? def.env(model, effectiveReadOnly) : {};
    Object.assign(env, extra);
    binPath = findCustomCommand(def.bin(conf || {}), env) || def.bin(conf || {});
    argv = def.args({ task: finalTask, model, cwd: workDir, readOnly: effectiveReadOnly, outFile });
    if(agent==='codex' && effort && model && effortRef==='codex:'+model && modelEffort.levels.includes(effort)){
      argv.splice(1,0,'-c','model_reasoning_effort='+JSON.stringify(effort));
    }
  } else {
    binPath = findCustomCommand(custom.command, env) || custom.command;
    const tmpl = (effectiveReadOnly && Array.isArray(custom.readOnlyArgs) && custom.readOnlyArgs.length) ? custom.readOnlyArgs : (custom.args || []);
    const values = { '{task}': finalTask, '{cwd}': workDir, '{model}': model };
    argv = tmpl.map((part) => (Object.prototype.hasOwnProperty.call(values, part) ? values[part] : part));
  }
  assertAssistantCommand(binPath,argv);
  const safeEnv=await assistantEnv(env,agent,config.assistantsUseBuiltinProxy);
  const cbParser = agent === 'codebuddy' ? createCodeBuddyOutput(() => {}) : null;
  const jsonEvents = def?.jsonEvents || custom?.output === 'json-lines';
  return new Promise((resolve, reject) => {
    if (groupChildren.closing || signal?.aborted) {
      if (outFile) fs.rmSync(outFile, { force: true });
      return reject(Object.assign(new Error('群聊任务已取消'), { code: 'GROUP_ABORTED' }));
    }
    let child;
    try {
      child = spawn(binPath, argv, { cwd: workDir, env:assistantLaunchEnv(safeEnv,agent), detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      if (outFile) fs.rmSync(outFile, { force: true });
      return reject(e);
    }
    let stdout = '', stderr = '';
    const killChild = groupChildren.track(child);
    const onAbort = () => killChild();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(killChild, 25 * 60 * 1000);
    let pendingLine = '', jsonReply = '';
    const readLine = (line) => {
      if (cbParser) return cbParser.line(line);
      try {
        const event = JSON.parse(line);
        if (event?.type === 'final' && typeof event.text === 'string') jsonReply = event.text.trim();
      } catch {}
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      const s = String(d);
      stdout = (stdout + s).slice(-120000);
      if (cbParser || jsonEvents) {
        const lines = (pendingLine + s).split('\n');
        pendingLine = lines.pop().slice(-120000);
        for (const line of lines) readLine(line);
      }
    });
    child.stderr.on('data', (d) => { stderr = (stderr + String(d)).slice(-20000); });
    child.on('error', (err) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (outFile) fs.rmSync(outFile, { force: true });
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) {
        if (outFile) fs.rmSync(outFile, { force: true });
        return reject(Object.assign(new Error('群聊任务已取消'), { code: 'GROUP_ABORTED' }));
      }
      let text = '';
      if (outFile && fs.existsSync(outFile)) {
        try { text = fs.readFileSync(outFile, 'utf8').trim(); } catch {}
        fs.rmSync(outFile, { force: true });
      }
      if (pendingLine) readLine(pendingLine);
      if (cbParser) {
        const result = cbParser.finish();
        if (result.failed) return reject(new Error(result.text));
        text = result.text.trim();
      }
      if (jsonEvents) text = jsonReply;
      if (code !== 0) {
        const diagnostic = text || stderr || (!jsonEvents && !cbParser && stdout) || '';
        return reject(new Error(`助手退出 (${code})：${diagnostic.trim().slice(-300)}`));
      }
      if (!text && !cbParser && !jsonEvents) text = (def?.parse ? def.parse(stdout) : stdout).trim();
      if (!text) return reject(new Error('助手退出时没有提交结果'));
      resolve({ text: text.slice(0, 20000) });
    });
  });
}
async function runGroupClaudeTurn({ system, prompt, cwd, readOnly, signal,effort }) {
  const workDir = ensureGroupWorkDir(cwd);
  const convKey = 'group-' + crypto.randomUUID();
  if(!localNetguard || config.claudePath!==guardedLauncher)throw Error('群聊 Claude 需要先完成保护环境安装，其他助手仍可使用。');
  let terminate=()=>{};
  const tempParent = { kill:()=>terminate(), convKey, opts: { cwd: workDir }, delegated: false, busy: true, occupied: true };
  sessions.set(convKey, tempParent);
  const clearTempParent = () => {
    if (sessions.get(convKey) === tempParent) sessions.delete(convKey);
  };
  let launch;
  try {
    const baseModel = String(config.model || '').startsWith('ext:') ? '' : (config.model || '');
    launch = await prepareClaudeLaunch({
      cwd: workDir,
      model: baseModel,
      effort: effort || '',
      permissionMode: readOnly?'plan':'default',
    }, null, convKey);
  } catch (e) {
    clearTempParent();
    throw e;
  }
  const cleanupMcp = () => {
    if (launch.mcpFile) { try { fs.unlinkSync(launch.mcpFile); } catch {} }
  };
  if (launch.external || launch.bin !== guardedLauncher || config.claudePath !== guardedLauncher) {
    cleanupMcp();
    clearTempParent();
    throw new Error('网络护栏拦截：官方 Claude 必须通过 claude-netguard 隔离入口启动');
  }
  const finalArgs = [...launch.args];
  if (system) {
    const idx = finalArgs.indexOf('--append-system-prompt');
    if (idx >= 0 && idx + 1 < finalArgs.length) finalArgs[idx + 1] = `${finalArgs[idx + 1]}\n\n${system}`;
    else finalArgs.push('--append-system-prompt', system);
  }
  return new Promise((resolve, reject) => {
    if (groupChildren.closing || signal?.aborted) {
      cleanupMcp();
      clearTempParent();
      return reject(Object.assign(new Error('群聊任务已取消'), { code: 'GROUP_ABORTED' }));
    }
    let child;
    try {
      child = spawn(launch.bin, finalArgs, { cwd: launch.cwd || workDir, env: launch.env, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      cleanupMcp();
      clearTempParent();
      return reject(e);
    }
    let buf = '', stderr = '', finalText = '', settled = false, terminalResult = null;
    const stopChild = groupChildren.track(child);
    terminate=stopChild;
    const onAbort = () => stopChild();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(stopChild, 20 * 60 * 1000);
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      cleanupMcp();
      clearTempParent();
      if (err) reject(err);
      else resolve(val);
    };
    child.stdout.setEncoding('utf8');
    const readEvents = (chunk) => {
      if (settled) return;
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === 'control_request' && ev.request) {
          let resp;
          if (ev.request.subtype === 'can_use_tool') {
            const toolName = String(ev.request.tool_name || '');
            if (/^mcp__/.test(toolName) || toolName==='Skill') {
              const allowed=!readOnly || /^mcp__window__(list_apps|list_windows|read_window|screenshot)$/.test(toolName);
              const win=activeWindow();
              const answer=ok=>{
                if(!settled&&!signal?.aborted&&child.stdin?.writable&&!child.stdin.destroyed){
                  const response=ok?{behavior:'allow',updatedInput:ev.request.input||{}}:{behavior:'deny',message:'未获得本机工具授权'};
                  child.stdin.write(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:ev.request_id,response}})+'\n');
                }
              };
              if(!allowed||!win||win.isDestroyed())answer(false);
              else approveGroupTool(win.webContents,'群聊请求使用工具',toolName+'\n工作区 '+workDir).then(answer,()=>answer(false));
              continue;
            }
            if (readOnly && !['Read','Glob','Grep','LS'].includes(toolName)) {
              resp = { subtype: 'success', request_id: ev.request_id, response: { behavior: 'deny', message: '当前为群聊讨论阶段（只读），请只做搜索、阅读和分析，不要修改文件。' } };
            } else {
              resp = { subtype: 'success', request_id: ev.request_id, response: { behavior: 'allow', updatedInput: ev.request.input || {} } };
            }
          } else if (ev.request.subtype === 'elicitation') {
            resp = { subtype: 'success', request_id: ev.request_id, response: { action: 'decline' } };
          } else {
            resp = { subtype: 'error', request_id: ev.request_id, error: '不支持的控制请求' };
          }
          try {
            if (child.stdin?.writable && !child.stdin.destroyed) {
              child.stdin.write(JSON.stringify({ type: 'control_response', response: resp }) + '\n');
            }
          } catch {}
          continue;
        }
        if (ev.type === 'assistant' && Array.isArray(ev.message?.content)) {
          const t = ev.message.content.filter((b) => b?.type === 'text' && b.text).map((b) => b.text).join('\n');
          if (t.trim()) finalText = t.trim();
        } else if (ev.type === 'result') {
          const resultText = typeof ev.result === 'string' ? ev.result.trim() : '';
          if (ev.is_error || (ev.subtype && ev.subtype !== 'success')) {
            terminalResult = {error:new Error(resultText || `Claude 未完成本轮任务（${ev.subtype || 'error'}）`)};
          } else if (!resultText && !finalText) {
            terminalResult = {error:new Error('Claude 未返回回复正文')};
          } else {
            terminalResult = {value:{text:resultText || finalText}};
          }
          if (child.exitCode == null && child.signalCode == null) stopChild();
          return;
        }
      }
    };
    child.stdout.on('data', readEvents);
    child.stderr.on('data', (d) => { stderr = (stderr + String(d)).slice(-8000); });
    child.on('error', (e) => { terminalResult = {error:e}; });
    child.on('close', (code) => {
      if (signal?.aborted) return done(Object.assign(new Error('群聊任务已取消'), { code: 'GROUP_ABORTED' }));
      if (buf.trim()) readEvents('\n');
      if (settled) return;
      if (terminalResult) return done(terminalResult.error, terminalResult.value);
      if (code === 0 && finalText) return done(null, { text: finalText });
      done(new Error(`Claude 未返回结果 (${code})：${stderr.trim().slice(0, 300)}`));
    });
    try {
      child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n');
    } catch (e) {
      terminalResult = {error:e};
      stopChild();
    }
  });
}
async function runGroupGenerateImage({ prompt, outputPath, model, cwd }, signal) {
  const workDir = ensureGroupWorkDir(cwd);
  const images = require('./group-chat/image-output');
  const rel=outputPath || ('assets/group-'+crypto.randomUUID()+'.png');
  const destination=images.target(workDir,rel);
  const absOut=destination.out;
  const h=helpersStore.loadHelpers();
  if ((!model || model === 'codex') && h.agents?.codex?.enabled) {
    const dir=fs.mkdtempSync(path.join(fs.realpathSync(workDir),'crab-image-'));
    const file=path.join(dir,'result.png');
    try{
      const task='用图片工具生成一张图片，只保存到：'+file+'\n画面要求：'+prompt;
      const r=await runGroupAgentTask({agent:'codex',prompt:task,cwd:workDir,readOnly:false,signal});
      signal?.throwIfAborted();
      if(fs.realpathSync(dir)!==dir)throw Error('图片暂存目录已变化');
      destination.save(images.readGenerated(file));
      return {text:'已通过 Codex 生图保存到 '+rel+'\n'+(r.text||''),artifacts:[{type:'image',path:absOut,relPath:rel}]};
    }finally{
      try{if(fs.realpathSync(dir)===dir){if(fs.existsSync(file))fs.unlinkSync(file);fs.rmdirSync(dir);}}catch{}
    }
  }
  const imgs = helpersStore.imageModels(h);
  const target = (model ? imgs.find((m) => m.id === model) : null) || imgs[0];
  if (!target) throw new Error('请先在协作中心启用 Codex 或图片生成模型');
  const prov = target.provider;
  const endpoint = String(prov.baseUrl || '').replace(/\/+$/, '') + '/images/generations';
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${prov.apiKey || ''}` },
    body: JSON.stringify({ model: target.id, prompt, n: 1, size: '1024x1024', response_format: 'b64_json' }),
    redirect:'error', signal,
  });
  if(!res.ok){await res.body?.cancel();throw Error('生图服务返回 HTTP '+res.status);}
  const bytes=await images.responseImage(res,signal);
  signal?.throwIfAborted();
  destination.save(bytes);
  return { text: `已通过 ${target.id} 生成图片并保存到 ${rel}`, artifacts: [{ type: 'image', path: absOut, relPath: rel }] };
}
async function runGroupWebSearch({ query, signal }) {
  try {
    const h = helpersStore.loadHelpers();
    const prov = (h.providers || []).find((p) => p && p.enabled !== false && p.apiKey && (p.id === 'zhipu-coding' || p.id === 'zhipu' || /bigmodel\.cn/i.test(p.baseUrl || '')));
    if (!prov) return [];
    const vendor = (prov.id === 'zhipu-coding' || /\/api\/coding/i.test(prov.baseUrl || '')) ? 'zhipu-coding' : 'zhipu';
    const search = createSearchRound({ vendor, key: prov.apiKey, timeoutMs: 6000, signal });
    return await search(query);
  } catch {
    return [];
  }
}
async function approveGroupTool(owner,message,detail){
  const win=BrowserWindow.fromWebContents(owner);
  if(!win || win.isDestroyed())return false;
  const result=await dialog.showMessageBox(win,{type:'question',buttons:['取消','允许一次'],cancelId:0,defaultId:0,message,detail,noLink:true});
  return result.response===1&&!owner.isDestroyed();
}
async function resolveDesk(groupId){
    const group=groupChatStore.getGroup(groupId);
    if(!group)throw Error('群聊已关闭');
    const env=await loadShellEnv(),cwd=group.cwd||DEFAULT_WORKSPACE;
    const helpers=helpersStore.loadHelpers();
    const servers=helpersStore.extensionServers(helpers,findNode(env),DATA_DIR);
    // A custom plugin cannot claim the built-in transport by reusing its name.
    delete servers.builtin_browser;
    const mode=config.browserControlMode||'both';
    if(mode==='builtin'||(mode!=='chrome' && helpers.extensions?.browser)){
      servers.builtin_browser={type:'builtin',handleRpc:builtinBrowserMcp.handleRpc};
    }
    return {servers,env,cwd:fs.existsSync(cwd)?cwd:DATA_DIR};
}
const toolDesk=require('./group-chat/tool-desk').createToolDesk({
  approve:approveGroupTool,record:personal.record,resolve:resolveDesk,
});
const remoteTools=require('./group-chat/remote-tools').createRemoteTools({
  resolve:resolveDesk,record:personal.record,
  resize:url=>{
    const image=require('electron').nativeImage.createFromDataURL(url);
    if(image.isEmpty())return;
    const {width,height}=image.getSize();
    const jpeg=image.resize({width:Math.max(1,Math.round(width*Math.min(1,1200/Math.max(width,height))))}).toJPEG(68);
    if(jpeg.length<360000)return 'data:image/jpeg;base64,'+jpeg.toString('base64');
  }
});
handle('group:desk-tool',(e,input)=>toolDesk.action(e.sender,input));
app.on('will-quit',()=>{toolDesk.dispose();remoteTools.reset();});
function memberEfforts(group){
  const models=group.members.some(m=>m.engineType==='agent'&&m.engineId==='codex')?helpersStore.AGENTS.codex.models:[];
  return personal.options(group,helpersStore.loadHelpers(),config.model,models);
}
const vpsSessions=new WeakMap();
handle('local:vps',(e,input)=>{
  if(!vpsSessions.has(e.sender))vpsSessions.set(e.sender,require('./vps-ipc').createVps({dialog}));
  return vpsSessions.get(e.sender)(input);
});
handle('guard:check',()=>require('./guard-check').inspect({
  home:os.homedir(),config,versions:cliVersionsDir(),BrowserWindow
}));
handle('personal:action',(_e,action,data)=>{
  if(action!=='efforts'&&action!=='effort')return personal.change(action,data);
  const group=data?.groupId && groupChatStore.getGroup(data.groupId);
  if(!group)throw Error('群聊不存在');
  return groupEfforts(group,action==='efforts'?null:data);
});
function groupEfforts(group,data){
  if(data && groupChatOrchestrator.isRunning(group.id))throw Error('群聊正在运行，请结束后再修改思考强度。');
  const rows=memberEfforts(group);
  if(!data)return rows;
  const row=rows.find(r=>r.id===data.memberId);
  if(!row||row.ref!==data.ref)throw Error('成员模型已变更，请重新选择。');
  return personal.effort(group,group.members.find(m=>m.id===row.id),row.allowed,data.value,row.ref);
}
function withPreferences(run){
  return async args=>{
    const {group,member}=args;
    if(!group||!member)return run(args);
    const hint=personal.prompt(true);
    const row=memberEfforts(group).find(r=>r.id===member.id);
    const target=member.engineType==='agent'?'prompt':'system';
    const reply=await run({...args,effortRef:row?.ref,effort:row?.current||'',[target]:[hint,args[target]].filter(Boolean).join('\n\n')});
    personal.record('群聊',member.engineLabel||member.engineId);
    return reply;
  };
}
const groupChatOrchestrator = createGroupChatOrchestrator({
  store: groupChatStore,
  loadHelpers: () => helpersStore.loadHelpers(),
  runChatModel: withPreferences(runGroupChatModel),
  runAgentTask: withPreferences(runGroupAgentTask),
  claudeAvailable:()=>localNetguard && config.claudePath===guardedLauncher && fs.existsSync(guardedLauncher),
  runClaudeTurn: withPreferences(runGroupClaudeTurn),
  generateImage: runGroupGenerateImage,
  webSearch: runGroupWebSearch,
  broadcast: (ev) => broadcast('group:event', ev),
  log: (code, info) => console.log(code, info || ''),
});
async function deleteManagedGroup(id){
  const group=groupChatStore.getGroup(id);
  const running=groupChatOrchestrator.isRunning(id);
  groupChatOrchestrator.stopGroup(id);
  const result=groupChatStore.deleteGroup(id);
  if(group?.checkout){
    const shared=()=>running||groupChatStore.listGroups().some(g=>g.cwd===group.cwd);
    let removed=false;
    try{removed=await require('./group-chat/worktree').retireCheckout(group,shared);}catch{}
    if(!removed)broadcast('app:toast','已保留可能含有工作成果的隔离目录：'+group.cwd);
  }
  return result;
}
function getRemoteGroupChat() {
  return remoteGroupChat ||= require('./remote-group-chat').createRemoteGroupChat({
  store: {...groupChatStore,deleteGroup:deleteManagedGroup}, runner: groupChatOrchestrator,
  tools:remoteTools,efforts:groupEfforts,
  resolveUpload: (proof,peer) => uploads.resolveGroupUpload(proof,peer),
  currentWorkspace: () => config.currentWorkspace,
  allowsUnattendedTools: () => config.remoteSafeMode === false && config.permissionMode === 'bypassPermissions',
  readOnlyAgent: id => Object.hasOwn(helpersStore.AGENTS, id) && helpersStore.AGENTS[id].readOnlySupported !== false,
  workspace: (value, existingGroup) => {
    const cwd = remoteFiles.validateGroupCwd(value, existingGroup);
    const allowed = remoteManagement.workspaces().some(w => {
      const root = remoteFiles.validateCwd(w.cwd);
      return cwd === root || cwd.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
    });
    if (!allowed) throw Error('群聊工作区不在远程允许范围内');
    return cwd;
  },
  makeRedactor: () => { const secrets = voiceSecrets(); return value => redactSecrets(value, secrets, 32000); },
  event: ev => broadcast('group:event', ev),
  confirm: async (operation, group, detail, signal) => {
    const win = activeWindow() || createWindow();
    if (win.isDestroyed()) return false;
    win.show(); win.focus();
    const result = await dialog.showMessageBox(win, { type:'warning', message:'远程群聊请求：' + operation,
      detail:group.name + '\n' + group.cwd + '\n\n' + detail.slice(0,1200) + '\n\n任务使用此电脑上该群助手的权限。请核对后再继续。',
      buttons:['取消','允许本次操作'], defaultId:0, cancelId:0, noLink:true, signal });
    return result.response === 1;
  },
  });
}
handle('group:attach', (_e,{id,paths}) => require('./group-chat/attachments').importGroupFiles(groupChatStore.getGroup(id),paths));
handle('group:delete-message', (_e,{groupId,messageId}) => {
  if (groupChatOrchestrator.isRunning(groupId)) throw Error('请等待本轮结束后删除消息');
  return publishGroupChange(groupId, groupChatStore.deleteMessage(groupId,messageId));
});
handle('group:engines', () => groupChatOrchestrator.listAvailableEngines());
handle('group:list', () => groupChatStore.listGroups());
handle('group:get', (_e, id) => groupChatStore.getGroup(id));
function publishGroupChange(id, result) {
  broadcast('group:event', {type:'groups-changed',groupId:id});
  return result;
}
handle('group:create', (_e, input) => {
  const group = groupChatStore.createGroup(input);
  return publishGroupChange(group.id,group);
});
handle('group:create-isolated', async (_e, input) => {
  const group = await require('./group-chat/worktree').createIsolatedGroup(input, groupChatStore.createGroup);
  return publishGroupChange(group.id,group);
});
handle('group:update', (_e, { id, patch }) => publishGroupChange(id, groupChatStore.updateGroup(id, patch)));
handle('group:delete', async (_e,id)=>publishGroupChange(id,await deleteManagedGroup(id)));
handle('group:messages', (_e, id, snapshot) => {
  const messages = groupChatStore.listMessages(id);
  return snapshot === true ? {messages, running: groupChatOrchestrator.isRunning(id)} : messages;
});
handle('group:send', (_e, payload) => groupChatOrchestrator.sendMessage(payload));
handle('group:execute-plan', (_e, payload) => groupChatOrchestrator.executePlan(payload));
handle('group:stop', (_e, id) => groupChatOrchestrator.stopGroup(id));
handle('group:clear', (_e, id) => { groupChatOrchestrator.stopGroup(id); return publishGroupChange(id, groupChatStore.clearMessages(id)); });
handle('group:roles:list', () => groupChatStore.listRoles());
handle('group:roles:save', (_e, role) => groupChatStore.saveRole(role));
handle('group:roles:delete', (_e, id) => groupChatStore.deleteRole(id));
handle('group:roles:reset', () => groupChatStore.resetRoles());
const installNoticeShown = new Map();
let watchingAgentInstalls = false;
function watchAgentInstallRequests() {
  if (watchingAgentInstalls) return;
  watchingAgentInstalls = true;
  setInterval(async () => {
    try {
      const file = path.join(DATA_DIR, 'agent-install-requests.json');
      const raw = await fsp.readFile(file, 'utf8');
      const list = JSON.parse(raw);
      const now = Date.now();
      for (const item of Array.isArray(list) ? list : []) {
        if (!item || typeof item.name !== 'string' || now - item.at > 60 * 1000) continue;
        const last = installNoticeShown.get(item.name) || 0;
        if (now - last < 10 * 60 * 1000) continue;
        installNoticeShown.set(item.name, now);
        const win = activeWindow();
        const r = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
          type: 'info', noLink: true, buttons: ['以后再说', '一键安装'].map(key=>nativeText(key)), defaultId: 1, cancelId: 0,
          message: nativeText('「{0}」还没有安装',{0:item.name}),
          detail: nativeText('刚才派活用到了它。要让软件现在安装吗？组件会放在应用的数据目录。'),
        });
        if (r.response !== 1) continue;
        const h = helpersStore.loadHelpers();
        const log = (line) => console.log('一键安装：' + String(line).slice(0, 200));
        // B5：按稳定的 agent id 查（dsh / custom-<uuid>），不按显示名猜。
        if (String(item.id || '').startsWith('custom-')) {
          const custom = (h.customAgents || []).find((c) => c && c.id === item.id);
          if (!custom || !custom.npmPackage) { console.log('一键安装：这个自定义助手没有填 npm 包名，无法自动安装：' + item.name); continue; }
          await setup.installNpmPackage(custom.npmPackage, log);
        } else {
          const key = Object.entries(setup.components).find(([key, c]) => key === item.id || c.name === item.name)?.[0];
          if (!key) { console.log('一键安装：没有找到对应的安装方式：' + item.name); continue; }
          const results=await setup.installKeys([key],{onLog:(_key,line)=>log(line),refreshEnv:()=>{shellEnv=null;}});
          if(!results[key]?.ok){broadcast('app:toast',nativeText(results[key].error));continue;}
        }
        broadcast('app:toast', item.name + ' 已安装完成，回协作中心点「重新检测」就能看到。');
      }
    } catch {}
  }, 10000).unref();
}
async function detectBuiltinAgents() {
  const env = await loadShellEnv();
  const out = {};
  for (const [k, def] of Object.entries(helpersStore.AGENTS)) {
    if (def.available) {
      out[k] = def.available() ? def.bin({}) : null;
      continue;
    }
    out[k] = env.PATH.split(':').map((d) => path.join(d, def.cmd)).find((p) => {
      try {
        fs.accessSync(p, fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    }) || null;
  }
  return out;
}
handle('helpers:detect-agents', () => detectBuiltinAgents());
// 编程助手可选的模型：尽量从助手自己那里读实时列表
async function getBuiltinAgentModels(k) {
  if(k==='claude-window')return claudeWindowModels().map(id=>({id}));
  const env = await assistantEnv(await loadShellEnv(),k,config.assistantsUseBuiltinProxy);
  const run = (cmd, args) => new Promise((r) => execFile(cmd, args, { env, cwd: os.homedir(), timeout: 30000, maxBuffer: 4 << 20 }, (err, out, errOut) => r(String(out || '') + String(errOut || ''))));
  const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '').replace(/[​-‍]/g, '');
  try {
    if (k === 'cursor') {
      const out = strip(await run('cursor-agent', ['models']));
      return out.split('\n').map((l) => l.match(/^\s*([\w.\-\[\]]+)\s+-\s+(.+?)\s*(\(.*\))?\s*$/)).filter(Boolean).map((m) => ({ id: m[1], label: m[2].replace(/\s+/g, ' ') }));
    }
    if (k === 'codebuddy') {
      const m = strip(await run('codebuddy', ['--help'])).match(/--model <model>[^\n]*?Currently supported: \(([^)]*)\)/);
      return m ? m[1].split(',').map((s) => ({ id: s.trim() })).filter((x) => x.id) : [];
    }
    if (k === 'codex') {
      const d = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.codex', 'models_cache.json'), 'utf8'));
      const list = Array.isArray(d) ? d : d.models || [];
      return list.map((x) => ({ id: x.slug || x.id, label: x.display_name || '' })).filter((x) => x.id);
    }
    if (k === 'agy') {
      const out = strip(await run('agy', ['models']));
      const parsed = out.split('\n').map((l) => l.match(/^\s*([\w.\-]+)\t+(.+?)\s*$/)).filter(Boolean).map((m) => ({ id: m[1], label: m[2] }));
      if (parsed.length) return parsed;
    }
  } catch {}
  const def = helpersStore.AGENTS[k];
  return (def && def.models ? def.models : []).map((m) => ({ id: m.id, label: m.note || '' }));
}
handle('helpers:agent-models', (_e, k) => getBuiltinAgentModels(k));
// 测试连接 / 获取模型列表
handle('helpers:list-models', async (_e, prov) => {
  if (['gemini','openai-responses','azure-openai'].includes(prov?.protocol)) return providerCatalog.testNativeProvider(prov);
  // B3：运行时同样拒绝公网 http（以前保存过的配置也一样）。
  if (prov && typeof prov.baseUrl === 'string' && !httpAllowed(prov.baseUrl))
    return { ok: false, error: '公网地址必须用 https，否则密钥会明文传输' };
  // 20.3：本地模型（本机/局域网）可以不填密钥——不发鉴权头。
  const hasKey = typeof prov?.apiKey === 'string' && prov.apiKey.length > 0;
  const native = prov.protocol === 'anthropic' ? providerCatalog.nativeClaudeEnv(prov,'') : null;
  const base = native ? native.ANTHROPIC_BASE_URL : prov.baseUrl.replace(/\/+$/, '');
  const headers = native ? { ...(hasKey ? (native.ANTHROPIC_API_KEY ? {'x-api-key':native.ANTHROPIC_API_KEY} : {Authorization:`Bearer ${native.ANTHROPIC_AUTH_TOKEN}`}) : {}), 'anthropic-version': '2023-06-01' } : (hasKey ? { Authorization: `Bearer ${prov.apiKey}` } : {});
  const url = prov.protocol === 'anthropic' ? base + '/v1/models' : base + '/models';
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20000);
  const fallbackToPreset = async (why) => {
    // A missing list endpoint can offer presets, but cannot prove authentication or connectivity.
    if (prov.protocol !== 'anthropic') return null;
    try {
      const meta = providerCatalog.resolveProvider(prov);
      if (!meta || !meta.presetId) return null;
      const preset = providerCatalog.getProviderPresets().find((p) => p.id === meta.presetId);
      const models = (preset?.models || []).filter((m) => m && m.id).map((m) => ({ id: m.id, kind: helpersStore.guessKind(m.id) }));
      if (!models.length) return null;
      return { ok: false, error: why, models, notice: '以下是官方推荐模型，尚未验证连接。' };
    } catch { return null; }
  };
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal, redirect:'error' });
    if (!res.ok) {
      await res.text().catch(() => '');
      const fallback = [404,405].includes(res.status) ? await fallbackToPreset(`模型列表接口返回 HTTP ${res.status}；`) : null;
      if (fallback) return fallback;
      return { ok: false, error: `模型列表接口返回 HTTP ${res.status}；部分厂商不提供模型列表，请按官方文档手动填写模型。` };
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { return { ok: false, error: '模型列表接口返回了无法解析的内容，请按官方文档手动填写模型。' }; }
    const ids = (data.data || data.models || []).map((m) => m.id || m.name).filter(Boolean);
    const result = { ok: true, models: ids.map((id) => ({ id, kind: helpersStore.guessKind(id) })) };
    // 20.3：无密钥的本地模型——「测试连接」额外发一个带一个工具的小请求，
    // 检查这家服务接不接受 tools（不支持工具调用的模型给 Claude 用会答非所问）。
    if (!hasKey && prov.protocol !== 'anthropic' && result.models.length) {
      try {
        const probe = await fetch(base + '/chat/completions', {
          method: 'POST', headers, signal: ctrl.signal,
          body: JSON.stringify({ model: result.models[0].id, max_tokens: 8,
            messages: [{ role: 'user', content: '直接回复 ok，不要调用工具。' }],
            tools: [{ type: 'function', function: { name: 'noop', description: '什么都不做', parameters: { type: 'object', properties: {} } } }] }),
        });
        await probe.text().catch(() => '');
        result.toolSupport = probe.ok;
      } catch { result.toolSupport = null; }
    }
    return result;
  } catch (e) {
    if (e.name === 'AbortError') return { ok: false, error: '连接超时' };
    return { ok: false, error: '无法获取模型列表，请按官方文档手动填写模型。' };
  } finally {
    clearTimeout(t);
    ctrl.abort();
  }
});

handle('claude:pick-binary', async (_e) => {
  const r = await dialog.showOpenDialog(winOf(_e), { title: nativeText('选择 claude 可执行文件'), properties: ['openFile', 'showHiddenFiles'] });
  return r.canceled ? null : r.filePaths[0];
});

nativeTheme.on('updated', () => broadcast('theme:updated', nativeTheme.shouldUseDarkColors));

// ---------- 全局快捷键：语音光球键优先，主窗口呼出键同键时让位并提示冲突 ----------
let voiceHotkey=null;
function ensureVoiceHotkey() {
  if(!voiceHotkey){
    voiceHotkey=createVoiceHotkey({globalShortcut,preferences:voicePreferences,
      // 开发者隔离：QA 启动绝不注册真实全局键（changeVoiceShortcut 会绕过 registerHotkey 的早退）。
      isDev:!!process.env.CD_DEV_SCRIPT,
      onVoiceHotkey:()=>{voiceSurface.hotkeyPressed().catch(()=>console.warn('语音光球快捷键处理失败'));},
      onAppHotkey:()=>{
        const w = activeWindow();
        if (w && w.isFocused() && w.isVisible()) { app.hide(); return; }
        const win = w || createWindow();
        if (win.isMinimized()) win.restore();
        win.show();
        app.focus({ steal: true });
        win.focus();
        win.webContents.send('app:focus-input');
      },
      getAppHotkey:()=>config.hotkey,log:s=>console.warn('快捷键：'+s)});
  }
  return voiceHotkey;
}
function registerHotkey() {
  if (process.env.CD_DEV_SCRIPT) return { ok: true, voice: { ok: true, accelerator: '' }, app: { ok: true, conflict: false } };
  // 分别注册（绝不 unregisterAll 清掉已注册的语音键）；注册成功只是当前系统接受，
  // 并不声称预知其他软件启动后的冲突。返回 {ok,conflict,error,voice,app}：
  // ok=主窗口键结果，voice 由 UI 单独展示（注册失败必须用户可见，不能只写日志）。
  const result=ensureVoiceHotkey().register();
  return {ok:result.app.ok,conflict:!!result.app.conflict,error:result.app.error,voice:result.voice,app:result.app};
}
handle('hotkey:set', (_e, hk) => {
  config.hotkey = hk;
  saveConfig();
  return registerHotkey();
});

// ---------- 菜单栏小图标 ----------
let tray = null;
let trayInterval=null,refreshTray=()=>{};
function createTray() {
  if (tray) return;
  const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'build', 'trayTemplate.png'));
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip(nativeText('小螃蟹'));
  const refresh = () => {
    if(!tray||quitting)return;
    const running = [...sessions.values()].filter((s) => s.busy).length;
    const wake=voiceWake?.getState();
    const wakeText=!wake?.settings.enabled?'贾维斯已关闭':({cooldown:'连续空唤醒，冷却30秒',standby:'等待唤醒',starting:'正在准备',error:'需要检查语音设置',paused:'暂停待命',engaged:'对话中',waking:'正在唤醒',sleeping:'准备待命'})[wake.phase]||'准备待命';
    tray.setToolTip(nativeText('小螃蟹')+' · '+nativeText(wakeText));
    const template=[
        { label: running ? `🦀 ${running} 个任务进行中` : '🦀 空闲中', enabled: false },
        { label: '贾维斯：'+wakeText, enabled: false },
        { id: 'tray:wake-toggle', label: '开启语音唤醒', type:'checkbox', checked:!!wake?.settings.enabled, click:item=>voiceWake?.setSettings({enabled:item.checked}).catch(()=>broadcast('app:toast','唤醒设置未能保存，请检查语音设置')) },
        { type: 'separator' },
        { id: 'tray:show-main', label: '打开 小螃蟹', click: () => { const w = activeWindow() || createWindow(); w.show(); w.focus(); } },
        { id: 'tray:new-window', label: '新窗口', click: () => createWindow() },
        { id: 'tray:schedules', label: '定时任务…', click: () => { const w = activeWindow() || createWindow(); w.show(); w.webContents.send('menu:schedules'); } },
        { type: 'separator' },
        { id: 'tray:quit', label: '退出 小螃蟹', click: () => { quitting = true; app.quit(); } },
      ];
    localizeMenu(template,config.language);
    if(config.language==='en'){template[0].label=running?nativeText('{count} 个任务进行中',{count:running}):nativeText('🦀 空闲中');template[1].label='Jarvis: '+nativeText(wakeText);}
    tray.setContextMenu(Menu.buildFromTemplate(template));
  };
  refresh();
  refreshTray=refresh;
  tray.on('mouse-enter', refresh);
  trayInterval=setInterval(refresh, 10000);
}

// ---------- 定时任务 ----------
// schedule: { id, name, prompt, cwd, repeat: 'daily'|'weekdays'|'weekly'|'hourly'|'once', time: 'HH:MM', weekday: 0-6, date: 'YYYY-MM-DD', model, enabled, lastRun, lastStatus: 'ok'|'error'|'interrupted', lastSummary, lastSessionId }

const runningSchedules = new Set();
const {classifyScheduleTerminal,applyScheduleOutcome}=require('./schedule-outcome');
async function runSchedule(task, manual = false, {remote:fromRemote=false,remoteEpoch,phoneGuard} = {}) {
  if(fromRemote)assertRemoteEpoch(remoteEpoch);
  if(phoneGuard)phoneGuard();
  if(quitting)return {ok:false,error:'应用正在退出，未启动定时任务'};
  if (process.env.CD_DEV_SCRIPT) return {ok:false,error:'开发自测模式已禁用真实定时任务'};
  if (runningSchedules.has(task.id)) return {ok:false,error:'任务正在运行'};
  runningSchedules.add(task.id);
  const convKey = `sched-${task.id}-${crypto.randomUUID()}`;
  let s, finished=false,endedOk=false,announced=false;
  const finish = (msg) => {
    if(finished) return;
    finished=true;
    runningSchedules.delete(task.id);
    if(phoneGuard&&!announced)return;
    const outcome=classifyScheduleTerminal(msg,{manual,quitting});
    endedOk=!outcome.failed&&!outcome.interrupted;
    const summary=outcome.summary;
    try {
      const t=(config.schedules || []).find(x=>x.id===task.id);
      if(t) {
        applyScheduleOutcome(t,outcome,{sessionId:s?.sessionId});
        saveConfig();broadcast('sched:updated',config.schedules);
      }
      if(outcome.notify&&s) notifyDone(s,{...msg,is_error:outcome.failed,result:summary},`⏰ 定时任务「${task.name}」${outcome.failed?'出错了':'完成了'}`);
    } catch(e) { console.error('保存定时任务结果失败：',e.message); }
    finally {
      setTimeout(()=>{if(s && !s.busy){s.kill();sessions.delete(convKey);}},5000);
    }
  };
  try {
    if(phoneGuard)phoneGuard();
    s=new ClaudeSession(convKey,{cwd:task.cwd || config.currentWorkspace || os.homedir(),model:task.model ?? config.model,effort:config.effortByModel?.[task.model ?? config.model] || '',permissionMode:(fromRemote||phoneGuard)&&config.remoteSafeMode?'default':task.permissionMode || config.permissionMode});
    s.onTerminal=finish;
    sessions.set(convKey,s);
    const recordStart=()=>{if(announced)return;announced=true;broadcast('sched:start',{convKey,title:'⏰ '+task.name,cwd:s.opts.cwd,prompt:task.prompt,model:s.opts.model,permissionMode:s.opts.permissionMode});
      const t=(config.schedules || []).find(x=>x.id===task.id);if(t){t.lastRun=Date.now();saveConfig();broadcast('sched:updated',config.schedules);}};
    if(!phoneGuard)recordStart();
    const prompt=`${task.prompt}\n\n（这是「${task.name}」定时任务自动发起的，现在是 ${new Date().toLocaleString('zh-CN')}。）`;
    await s.send([{type:'text',text:prompt}],{},undefined,fromRemote||phoneGuard?()=>{if(fromRemote)assertRemoteEpoch(remoteEpoch);if(phoneGuard)phoneGuard();}:undefined,phoneGuard?recordStart:undefined);
    return {ok:!finished||endedOk,convKey,...(finished&&!endedOk?{error:'任务在启动期间失败，请查看上次结果'}:{})};
  } catch(e) {
    finish({type:'app_error',message:e.message});
    if(s) {s.busy=false;s.kill();if(phoneGuard&&!announced&&sessions.get(convKey)===s)sessions.delete(convKey);}
    return {ok:false,error:e.message};
  }
}

function checkSchedules() {
  if(quitting)return;
  const now = new Date();
  for (const task of config.schedules || []) {
    if (!task.enabled || !task.prompt) continue;
    if (isDue(task,now)) runSchedule(task).catch(e=>console.error('定时任务启动失败：',e.message));
  }
}
handle('sched:list', () => config.schedules || []);
handle('sched:save', (_e, list) => {
  if(!validConfig({...config,schedules:list})) throw new Error('定时任务格式无效，未保存');
  config.schedules = list;
  saveConfig();
  if (list.some((t) => t.enabled)) createTray();
  return config.schedules;
});
handle('sched:run', async (_e,id)=>{const t=(config.schedules||[]).find(x=>x.id===id);if(!t)return {ok:false,error:'任务已不存在'};return runSchedule(t,true);});
handle('app:login-item', (_e, on) => {
  config.openAtLogin = !!on;
  saveConfig();
  app.setLoginItemSettings({ openAtLogin: !!on, openAsHidden: true });
  return true;
});
handle('window:new', () => {
  createWindow();
  return true;
});

// ---------- 语音输入（macOS 自带语音识别，优先离线） ----------
const {createVoiceManager}=require('./voice-manager');
const voices=createVoiceManager();
const microphoneLeases=new Map();
handle('voice:start',async e=>{
  if(quitting)return false;
  const contents=e.sender,epoch=rendererEpochs.get(contents);
  const lease={kind:'composer'};microphoneLeases.set(contents.id,lease);
  contents.send('voice-audio:event',{kind:'external-stop'});
  const owner='desktop:'+contents.id,wake=typeof voiceWake==='undefined'?null:voiceWake;
  const activityId=wake?crypto.randomUUID():null;
  if(wake&&!await wake.beginActivity(owner,activityId,'composer'))return false;
  let started=false;
  try{
  const cleaned=await closeVoiceAudioOwner(owner);
  if(cleaned.code||quitting||contents.isDestroyed()||rendererEpochs.get(contents)!==epoch||microphoneLeases.get(contents.id)!==lease)return false;
  if(wake)await voices.closeWindow(contents.id);
  if(cleaned.code||quitting||contents.isDestroyed()||rendererEpochs.get(contents)!==epoch||microphoneLeases.get(contents.id)!==lease)return false;
  const bin=path.join(__dirname,'..','build','speech-helper');
  if(!fs.existsSync(bin)){e.sender.send('voice:event',{type:'error',message:'缺少语音识别组件'});return false;}
  started=voices.start(e.sender,bin,config.voiceLocale || 'zh-CN',{onStopped:()=>wake?.endActivity(owner,activityId)});
  return started;
  }finally{if(!started&&wake)await wake.endActivity(owner,activityId);}
});
handle('voice:stop',e=>voices.stop(e.sender.id));

// Independent voice chat never sends text into an existing Claude conversation.
async function startVoicePlanSession(payload,win,assertOwner=()=>{}){
  const rendererEpoch=rendererEpochs.get(win.webContents);
  const assertCurrent=()=>{
    assertOwner();
    if(quitting || process.env.CD_DEV_SCRIPT || !windows.has(win) || win.isDestroyed() || win.webContents.isDestroyed())throw Error('执行窗口已关闭或应用正在退出');
    if(!Number.isSafeInteger(rendererEpoch)||rendererEpochs.get(win.webContents)!==rendererEpoch)throw Error('执行界面已重新加载，请检查方案状态');
    if(voiceWorkspace(payload.cwd)!==payload.cwd)throw Error('方案工作区已变化');
  };
  try{assertCurrent();if(sessions.has(payload.convKey))throw Error('方案对话编号已存在');}
  catch(error){
    if(!sessions.has(payload.convKey)&&windows.has(win)&&!win.isDestroyed()&&!win.webContents.isDestroyed()){
      win.webContents.send('claude:event',{convKey:payload.convKey,msg:{type:'app_error',message:'方案执行条件已变化，未启动 Claude。'}});
    }
    throw error;
  }
  const session=new ClaudeSession(payload.convKey,sessionOpts({cwd:payload.cwd,permissionMode:payload.permissionMode}));
  session.owner=win.webContents;session.displayTitle=payload.title;session.voicePlanTitle=payload.title;
  session.voiceFeedbackPending=typeof voiceExecutionFeedback!=='undefined'&&voiceExecutionFeedback.claim(payload.executionId,session);
  sessions.set(payload.convKey,session);publishTaskState();
  try{
    await session.send([{type:'text',text:payload.prompt}],{},payload.executionId,assertCurrent);
    publishTaskState();return session.sessionId?{sessionId:session.sessionId}:{};
  }catch{
    emitSessionEvent(session,{type:'app_error',message:'语音方案未能送达 Claude，请检查新对话；系统不会自动重复执行。'});
    try{await session.kill();}finally{if(sessions.get(payload.convKey)===session)sessions.delete(payload.convKey);publishTaskState();}
    throw Error('方案启动结果需要确认');
  }
}
// Voice chat services keep credentials in this process and records in private app storage.
const {createVoiceContext,redactSecrets}=require('./voice/safety');
const {createPlanStore}=require('./voice/plans');
const {createVoiceController,collectSecrets}=require('./voice/controller');
const {formatVoiceErrorLine}=require('./voice/error-report');
const {createPlanHandoff}=require('./voice/handoff');
const {createDesktopLauncher}=require('./voice/desktop-launch');
const {registerVoiceIpc}=require('./voice/ipc');
const voiceContext=createVoiceContext({home:os.homedir(),dataDir:DATA_DIR});
const voicePlans=createPlanStore({directory:path.join(DATA_DIR,'plans'),contextPolicy:voiceContext});
const voiceWorkspace=cwd=>voiceContext.resolveWorkspace(remoteFiles.validateCwd(cwd));
const voiceWindow=owner=>typeof owner==='string'?
  liveWindows().find(w=>'desktop:'+w.webContents.id===owner):BrowserWindow.fromWebContents(owner);
function voicePermissionMode(owner){
  if(typeof owner==='string'&&owner.startsWith('phone:')){
    remoteVoice.assertOwner(owner);
    return config.remoteSafeMode?'default':config.permissionMode;
  }
  return config.permissionMode;
}
// 语音任务的权限偏好（8.7）：桌面默认 exact acceptEdits；手机不套用该偏好，
// 由 execution-policy 的 owner floor 保留 force-ask 的 default/plan。
function voiceExecutionMode(owner){
  if(typeof owner==='string'&&owner.startsWith('phone:'))return 'acceptEdits';
  try{return voicePreferences.get().executionMode==='follow-global'?'follow-global':'acceptEdits';}catch{return 'acceptEdits';}
}
// 目的地选择：主进程真实 session / JSONL 元信息（标题/工作区/最后活动），最多 10 条，不带正文。
function voiceListDestinations({owner,epoch,planId}={}){
  const sender=voiceSender(owner);
  if(!sender||sender.isDestroyed())return Promise.resolve([]);
  if(Number.isSafeInteger(epoch)&&rendererEpochs.get(sender)!==epoch)return Promise.resolve([]);
  let cwdValue=config.currentWorkspace||'';
  if(planId){try{cwdValue=voiceChat.getPlan(owner,planId).cwd||cwdValue;}catch{}}
  if(!cwdValue)return Promise.resolve([]);
  // 只列出本进程仍打开、权限模式已知的对话：未打开的历史行不可选，必须先在主界面打开。
  return listSessions(cwdValue).then(rows=>{
    const items=[];
    for(const row of rows){
      if(items.length>=10)break;
      const live=[...sessions.values()].find(s=>s.sessionId===row.id&&s.opts.cwd===cwdValue);
      if(!live)continue;
      items.push({sessionId:row.id,title:row.title,cwd:cwdValue,updatedAt:Math.round(row.mtime),
        busy:live.busy===true||live.starting===true,permissionMode:live.opts.permissionMode||'default'});
    }
    return items;
  });
}
// 只认仍在本进程存活的对话；关闭的对话拿不到可靠权限，fail closed。
function voiceResolveDestination({sessionId}={}){
  if(typeof sessionId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(sessionId))return null;
  const live=[...sessions.values()].find(s=>s.sessionId===sessionId);
  if(!live)return null;
  return {sessionId,permissionMode:live.opts.permissionMode||'default',busy:live.busy===true||live.starting===true,cwd:live.opts.cwd};
}
function voiceSelectDestination({owner,epoch,id,destination,sessionId}={}){
  if(!voiceCommands)throw Error('语音口令服务尚未就绪');
  // 13A：走 command-main 受身份校验的委托（不再直摸未导出的 controller.select）。
  return voiceCommands.selectForOwner(owner,epoch,{id,destination,sessionId});
}
// 把方案作为一条新消息追加进仍在本进程的现有对话；不改它的权限，忙时拒绝。
async function startVoiceExistingSession(payload,assertOwner=()=>{}){
  assertOwner();
  if(quitting)throw Object.assign(Error('应用正在退出，不能启动方案'),{code:'VOICE_EXECUTION_QUITTING'});
  if(process.env.CD_DEV_SCRIPT)throw Object.assign(Error('当前运行模式不允许启动方案'),{code:'VOICE_EXECUTION_DISABLED'});
  const live=[...sessions.values()].find(s=>s.sessionId===payload.sessionId&&s.opts.cwd===payload.cwd);
  if(!live)throw Object.assign(Error('这个对话已经不可用，请重新选择'),{code:'VOICE_EXECUTION_FAILED'});
  if(live.busy===true||live.starting===true)throw Object.assign(Error('这个对话正在执行任务，请等它结束后再交给它'),{code:'VOICE_EXECUTION_BUSY'});
  // 入队前核对：实际 permissionMode 必须与确认时的策略完全一致，防 bypass 竞态。
  if((live.opts.permissionMode||'default')!==payload.permissionMode)throw Object.assign(Error('权限设置已变化，请重新确认'),{code:'VOICE_EXECUTION_FAILED'});
  // 捕获目标会话身份/模式/owner+epoch：消息在队列里等待时这些可能漂移，写入前后都要复核。
  const convKey=live.convKey,owner=live.owner,ownerEpoch=owner&&!owner.isDestroyed()?rendererEpochs.get(owner):undefined;
  const assertCurrent=()=>{
    assertOwner();
    if(quitting)throw Object.assign(Error('应用正在退出，不能启动方案'),{code:'VOICE_EXECUTION_QUITTING'});
    if(sessions.get(convKey)!==live)throw Object.assign(Error('这个对话状态已变化，请重新选择'),{code:'VOICE_EXECUTION_FAILED'});
    if((live.opts.permissionMode||'default')!==payload.permissionMode)throw Object.assign(Error('权限设置已变化，请重新确认'),{code:'VOICE_EXECUTION_FAILED'});
    if(owner&&(owner.isDestroyed()||live.owner!==owner||(Number.isSafeInteger(ownerEpoch)&&rendererEpochs.get(owner)!==ownerEpoch)))throw Object.assign(Error('对话窗口已变化，请重新确认'),{code:'VOICE_EXECUTION_FAILED'});
  };
  // 用户气泡：恰好一次、先于任何输出；发送失败以 app_error 收场，不重复气泡。
  emitSessionEvent(live,{type:'app_voice_user',text:payload.prompt,uuid:payload.executionId,sessionId:live.sessionId,cwd:live.opts.cwd});
  try{live.voiceFeedbackPending=typeof voiceExecutionFeedback!=='undefined'&&voiceExecutionFeedback.claim(payload.executionId,live);}catch{}
  try{
    await live.send([{type:'text',text:payload.prompt}],{requiredPermissionMode:payload.permissionMode},undefined,assertCurrent);
  }catch(error){
    emitSessionEvent(live,{type:'app_error',message:'语音方案未能送达这个对话，请检查对话状态；系统不会自动重复执行。'});
    throw Object.hasOwn(error||{},'code')?error:Object.assign(Error('方案启动结果需要确认'),{code:'VOICE_EXECUTION_FAILED'});
  }
  return {convKey:live.convKey,sessionId:live.sessionId};
}
const voiceLauncher=createDesktopLauncher({createWindow,getWindow:voiceWindow,isWindow:win=>windows.has(win)&&!win.isDestroyed(),
  validatePhoneOwner:(owner,{permissionMode})=>{if((voicePermissionMode(owner)||'default')!==permissionMode)throw Error('手机执行权限已变化');},
  startSession:startVoicePlanSession,startExistingSession:startVoiceExistingSession,
  // 交给已有对话的桌面来源窗口守卫：发起窗口必须仍是本应用的活窗口。
  assertSourceOwner:owner=>{const win=voiceWindow(owner);if(!win||win.isDestroyed()||!windows.has(win))throw Error('执行窗口已关闭或应用正在退出');return rendererEpochs.get(win.webContents);},
  isQuitting:()=>quitting,disabled:()=>!!process.env.CD_DEV_SCRIPT});
const {createSearchConfig}=require('./voice/search-config');
let voiceSearchConfig;
try{voiceSearchConfig=createSearchConfig({file:path.join(DATA_DIR,'voice-search.json')});}
catch{voiceSearchConfig={public:()=>({enabled:false,vendor:'zhipu-coding',hasKey:false,error:'联网搜索设置损坏，请检查设置文件。'}),private:()=>({enabled:false,apiKey:''}),set:()=>{throw Error('联网搜索设置不可用');}};}
function voiceSearchSettings(){
  const config=voiceSearchConfig.private();
  if(!config.apiKey&&config.vendor==='zhipu-coding'){
    const provider=(helpersStore.loadHelpers().providers||[]).find(item=>item.enabled!==false&&providerCatalog.resolveProvider(item).presetId==='zhipu-cn'&&typeof item.apiKey==='string'&&item.apiKey);
    if(provider)config.apiKey=provider.apiKey;
  }
  return config;
}
const {createSearchCue}=require('./voice/search-cue');
const voiceSearchCue=createSearchCue();
const voiceChat=createVoiceController({directory:path.join(DATA_DIR,'voice-chats'),getHelpers:()=>helpersStore.loadHelpers(),getSearch:voiceSearchSettings,
  onSearchCue:(owner,id,signal)=>voiceSearchCue.begin(owner,id,signal),
  context:voiceContext,planStore:voicePlans,authorizeWorkspace:voiceWorkspace,getPermissionMode:voicePermissionMode,
  voicePermissionMode:voiceExecutionMode,listDestinations:voiceListDestinations,resolveDestination:voiceResolveDestination,
  selectDestination:voiceSelectDestination,
  reportError:record=>{try{console.log(formatVoiceErrorLine(record));}catch{}},
  handoff:request=>voiceHandoff.execute(request),onState:(owner,state)=>{
    if(remoteVoice?.owns(owner)){remoteVoice.publish(owner,state);return;}
    voiceCommands?.refresh(owner);
    const win=voiceWindow(owner);if(win&&!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send('voice-chat:state',state);
  }});
const {createVoiceExecutionFeedback}=require('./voice/execution-feedback');
const voiceExecutionFeedback=createVoiceExecutionFeedback({getSender:owner=>voiceSender(owner),
  getIdentity:sender=>sender&&!sender.isDestroyed()&&liveWindows().some(w=>w.webContents===sender)?{owner:'desktop:'+sender.id,epoch:rendererEpochs.get(sender)}:null,
  onEvent:(sender,event)=>{if(!quitting)sender.send('voice-execution:event',event);},
  onNotify:(event,metadata)=>{
    if(quitting||!config.notify||!Notification.isSupported())return;
    const n=new Notification({title:metadata.title,body:event.text,silent:true});
    n.on('click',()=>{const session=sessions.get(event.convKey),win=session?.owner&&!session.owner.isDestroyed()?BrowserWindow.fromWebContents(session.owner):activeWindow();
      if(win){win.show();win.focus();win.webContents.send('app:focus-conv',{convKey:event.convKey,sessionId:event.sessionId,cwd:session?.opts.cwd});}});n.show();
  }});
const voiceHandoff=createPlanHandoff({directory:path.join(DATA_DIR,'voice-executions'),
  loadPlan:({owner,planId})=>voiceChat.getPlan(owner,planId),authorizeWorkspace:voiceWorkspace,resolveDestination:voiceResolveDestination,launch:async request=>{
    const sender=voiceSender(request.owner);if(sender)voiceExecutionFeedback.prepare(request,{ownerEpoch:rendererEpochs.get(sender)});
    try{return await voiceLauncher.launch(request);}finally{voiceExecutionFeedback.forget(request.executionId);}
  }});
const {createRemoteVoice}=require('./voice/remote');
remoteVoice=createRemoteVoice({controller:voiceChat,send:message=>remote?.send(message),authorizeWorkspace:voiceWorkspace,
  getContext:()=>{const value=operationLedger.context();assertRemoteEpoch(value.agentEpoch);return value;},isQuitting:()=>quitting,
  phoneActions:{intent:(...args)=>phoneActionGate?phoneActionGate.intent(...args):{kind:'denied',text:'请在电脑上确认'},
    confirm:(...args)=>phoneActionGate?phoneActionGate.confirm(...args):{kind:'denied',text:'请在电脑上确认'},close:owner=>phoneActionGate?.close(owner)},
  audio:{parseInput:(action,input)=>remoteAudio.parseInput(action,input),run:(...args)=>remoteAudio.run(...args),
    publicError:error=>remoteAudio.publicError(error),onClose:owner=>remoteAudio?.closeOwner(owner)}});
function voiceCommandHandle(name,fn){handle(name,(event,input)=>{
  if(['voice-chat:start','voice-chat:end','voice-chat:model','voice-chat:context','voice-chat:save-plan'].includes(name))voiceCommands?.closeOwner(event.sender,rendererEpochs.get(event.sender));
  return voiceCommands?voiceCommands.wrap(name,fn)(event,input):fn(event,input);
});}
registerVoiceIpc({handle:voiceCommandHandle,getOwner:e=>'desktop:'+e.sender.id,controller:voiceChat,isQuitting:()=>quitting});
handle('voice-chat:search-cue',(e,input)=>{
  if(!input||typeof input!=='object'||Object.keys(input).length!==1||typeof input.requestId!=='string')return false;
  return voiceSearchCue.ack('desktop:'+e.sender.id,input.requestId);
});
let voiceNoticesDelivered=false;
handle('voice-chat:renderer-ready',e=>{
  voiceWake?.rendererReady(e.sender);
  voiceSurface?.rendererReady(e.sender); // 解锁无主窗口快捷键的隐藏建窗等待
  // 一次性迁移提示：只发一次，发给第一个就绪的面板
  if(!voiceNoticesDelivered){voiceNoticesDelivered=true;
    for(const notice of voiceStartupNotices.splice(0))if(notice&&!e.sender.isDestroyed())try{e.sender.send('app:toast',notice);}catch{}}
  return voiceLauncher.ready(e.sender);
});
handle('voice-chat:execution-ack',(e,payload)=>voiceLauncher.ack(e.sender,payload));

// Audio stays in the desktop process; only bounded audio bytes and public state reach this renderer.
const {createVoicePreferences,onlinePreferencePatch}=require('./voice/preferences');
const {createVoiceAudioBridge}=require('./voice/audio-ipc');
const {createAudioLease}=require('./voice/audio-lease');
const {createOnlineAudio}=require('./voice/online-audio');
const {createRemoteAudio}=require('./voice/remote-audio');
const {registerOnlineVoiceIpc}=require('./voice/online-ipc');
const {createVoiceClones}=require('./voice/clones');
const {createQwenAudio}=require('./voice/providers/qwen');
const {createDoubaoAudio}=require('./voice/providers/doubao');
const {createOpenAiAudio}=require('./voice/providers/openai-compatible');
const {createMiniMaxAudio}=require('./voice/providers/minimax');
const {createTencentAudio}=require('./voice/providers/tencent');
const {createXfyunAudio}=require('./voice/providers/xfyun');
const {stripVoiceSecrets,preserveVoiceServices}=require('./voice/service-config');
const helpersRevision=require('./helpers/revision').createHelpersRevision({stripVoiceSecrets,preserveVoiceServices});
const {createNativeRealtime}=require('./voice/native-realtime');
const {createLocalAudio}=require('./voice/local-audio');
const {createModelDownload,WHISPER_MODEL}=require('./voice/model-download');
const {createWhisper}=require('./voice/whisper');
const voiceSender=owner=>voiceWindow(owner)?.webContents;
const voiceAudioLease=createAudioLease();
const voicePreferences=createVoicePreferences({file:path.join(DATA_DIR,'voice-preferences.json'),defaultShortcutEnabled:!gptWorkbench});

// ---------- 透明悬浮光球（浮窗只显示与转发；音频/聊天控制器始终是主窗口 voice-panel） ----------
const {createVoiceSurfaceDesktop,createVoiceErrorReporter,createVoiceHotkey,createPreferenceEffects}=require('./voice/surface-main');
function ensureHiddenMain(){
  if(quitting)return null;
  const win=createWindow({show:false}); // 不抢焦点：ready-to-show 不显示
  return {win,wc:win.webContents};
}
// 一次性迁移提示（7.1/8.8）：启动时捕获，等第一个语音面板就绪后各展示一次，不随窗口重复。
const voiceStartupNotices=[];
const voiceSurface=createVoiceSurfaceDesktop({
  BrowserWindow,screen,Menu,ipcMain,
  floatHtmlPath:path.join(__dirname,'renderer','voice-floating.html'),
  floatPreloadPath:path.join(__dirname,'voice','surface-preload.js'),
  stateFile:path.join(DATA_DIR,'voice-surface-state.json'),
  preferences:voicePreferences,
  isQuitting:()=>quitting,
  isMainSender:e=>isMainRenderer(e),
  identityOf:wc=>!wc||wc.isDestroyed()||!liveWindows().some(w=>w.webContents===wc)?null:{owner:'desktop:'+wc.id,epoch:rendererEpochs.get(wc)||0},
  getOwnerSender:owner=>voiceSender(owner),
  getMainSender:()=>activeWindow()?.webContents||null,
  createHiddenMain:ensureHiddenMain,
  onAction:(sender,action)=>{if(!quitting&&sender&&!sender.isDestroyed())sender.send('voice-surface:action',action);},
  presentSettings:()=>{const w=activeWindow()||createWindow();w.show();w.focus();},
  logError:message=>console.warn(message),
});
voiceSurface.register();
const voiceErrorReport=createVoiceErrorReporter({write:line=>console.log(line)});
handle('voice-error:report',(_e,input)=>voiceErrorReport(input));
handle('voice-prefs:migrate-legacy',(_e,patch)=>voicePreferences.migrateRenderer(patch)); // 旧 renderer localStorage 的一次性迁移，仅首次生效
handle('voice-surface:show',(e,input)=>voiceSurface.show(e,input));
handle('voice-surface:hide',e=>voiceSurface.hide(e));
handle('voice-surface:publish',(e,snapshot)=>voiceSurface.publish(e,snapshot));
handle('voice-surface:reset-position',e=>voiceSurface.resetPosition(e));
try{const warning=voicePreferences.getWarning();if(warning)voiceStartupNotices.push(warning);}catch{}

const voiceLocalAudio=createLocalAudio({directory:path.join(DATA_DIR,'voice-audio'),
  edgePath:appPaths.edgePath});
const voiceNative=createNativeRealtime({bin:nativeComponent('speech-helper'),getSender:voiceSender});
const voiceUnavailable=()=>Object.assign(new Error('本机识别组件或缓存盘不可用'),{code:'VOICE_WHISPER_UNAVAILABLE'});
let voiceAudio,voiceDownload={getState:()=>({phase:'error',bytes:0,total:WHISPER_MODEL.bytes}),start:async()=>{throw voiceUnavailable();},cancel:async()=>{}},
  voiceWhisper={transcribe:async()=>{throw voiceUnavailable();}},voiceWhisperAvailable=false;
try{
  voiceDownload=createModelDownload({directory:appPaths.modelDirectory,timeoutMs:10*60*1000,onProgress:state=>voiceAudio?.downloadProgress(state)});
  const bin=process.env.CD_WHISPER_BIN||bundledOrInstalled('whisper-cli');
  voiceWhisper=createWhisper({directory:path.join(DATA_DIR,'voice-audio'),bin,download:voiceDownload});
  voiceWhisperAvailable=fs.existsSync(bin);
}catch{console.warn('本机语音模型目录不可用，可继续使用 Mac 实时识别');}
const voiceProviders={qwen:createQwenAudio(),doubao:createDoubaoAudio(),'openai-compatible':createOpenAiAudio(),minimax:createMiniMaxAudio(),tencent:createTencentAudio(),xfyun:createXfyunAudio(),'local-whisper':{openRecognition:async()=>{throw voiceUnavailable();}}};
const voiceServices=()=>helpersStore.loadHelpers().voiceServices?.services||[];
const phoneWhisperReady=()=>voiceWhisperAvailable&&voiceDownload.getState().phase==='ready';
const voiceOnlineServices=()=>{const values=voiceServices();return phoneWhisperReady()&&!values.some(v=>v.id==='phone-whisper-local')?[{id:'phone-whisper-local',vendor:'local-whisper',enabled:true},...values]:values;};
const voiceSecrets=()=>[...new Set([...collectSecrets(helpersStore.loadHelpers()),voiceSearchSettings().apiKey,config.remote?.token].filter(Boolean))];
const voiceOnline=createOnlineAudio({getServices:voiceOnlineServices,getPreferences:owner=>owner.startsWith('phone:')?remoteAudio.getPreferences(owner):voicePreferences.get(),providers:voiceProviders,
  whisper:{transcribe:(...args)=>voiceWhisper.transcribe(...args)},localAudio:voiceLocalAudio,claim:voiceAudioLease.claim,getSecrets:voiceSecrets,
  onText:(owner,event)=>{if(owner.startsWith('phone:')){remoteAudio?.publish(owner,event);return;}const sender=voiceSender(owner);if(sender&&!sender.isDestroyed()&&!quitting)sender.send('voice-online:event',event);}});
const voiceClones=createVoiceClones({directory:path.join(DATA_DIR,'voice-clone-operations'),getServices:voiceServices,providers:voiceProviders,getSecrets:voiceSecrets,
  updateServices:transform=>{
    const helpers=helpersStore.loadHelpers(),services=transform(helpers.voiceServices?.services||[]);
    helpersStore.saveHelpers({...helpers,voiceServices:{version:1,services}});
  }});
const voiceOnlineIpc=registerOnlineVoiceIpc({handle:typeof voiceCommandHandle==='undefined'?handle:voiceCommandHandle,getOwner:e=>'desktop:'+e.sender.id,getHelpers:()=>helpersStore.loadHelpers(),searchConfig:voiceSearchConfig,
  saveHelpers:value=>helpersStore.saveHelpers(value),online:voiceOnline,clones:voiceClones,getSecrets:voiceSecrets,
  claim:voiceAudioLease.claim,isQuitting:()=>quitting,beforeListen:beforeVoiceListen,openLink:url=>openSafeExternal(url,{shell}),
  onCancelAudio:({ownerPrefix}={})=>ownerPrefix==='desktop:'?undefined:remoteAudio?.cancelAll(),
  onConfig:async(previous,next)=>{
    const patch=onlinePreferencePatch(previous,next,voicePreferences.get());
    try{if(Object.keys(patch).length)voicePreferences.set(patch);}
    finally{broadcast('voice-audio:event',{kind:'services-changed'});}
  }});
remoteAudio=createRemoteAudio({online:voiceOnline,getServices:voiceServices,getSecrets:voiceSecrets,localAsrAvailable:phoneWhisperReady,getDesktopPreferences:()=>voicePreferences.get(),
  authorize:message=>remoteVoice.authorize(message),getRoute:(owner,reqId)=>remoteVoice.route(owner,reqId),
  send:message=>remote?.send(message),sendBinary:(header,payload)=>remote?.sendBinary(header,payload)===true,
  assertStartAllowed:()=>voiceOnlineIpc.assertAudioStartAllowed()});
voiceAudio=createVoiceAudioBridge({handle:typeof voiceCommandHandle==='undefined'?handle:voiceCommandHandle,getOwner:e=>'desktop:'+e.sender.id,getSender:voiceSender,
  preferences:voicePreferences,localAudio:voiceLocalAudio,whisper:{transcribe:(...args)=>voiceWhisper.transcribe(...args)},download:voiceDownload,
  whisperAvailable:()=>voiceWhisperAvailable,getSecrets:voiceSecrets,isQuitting:()=>quitting,claim:voiceAudioLease.claim,
  beforeListen:beforeVoiceListen,
  onPreferences:createPreferenceEffects({
    registerHotkey:()=>registerHotkey(),
    changeVoiceShortcut:(next,write)=>ensureVoiceHotkey().changeVoiceShortcut(next,write),
    preferencesChanged:()=>voiceSurface.preferencesChanged(),
    cancelAudio:()=>voiceOnlineIpc.cancelAudio({ownerPrefix:'desktop:'}),
    broadcast}),
  startRealtime:(owner,emit)=>voiceNative.start(owner,emit),stopRealtime:(owner,options)=>voiceNative.stop(owner,options)});
async function beforeVoiceListen(owner){
  const sender=voiceSender(owner),id=Number(owner.slice(8)),lease=microphoneLeases.get(id),epoch=sender&&rendererEpochs.get(sender);
  const current=()=>!quitting&&sender&&!sender.isDestroyed()&&voiceSender(owner)===sender&&rendererEpochs.get(sender)===epoch&&microphoneLeases.get(id)===lease&&lease?.kind==='orb';
  if(!current())throw Object.assign(Error('已取消语音任务'),{code:'VOICE_AUDIO_CANCELLED'});
  await stopComposerVoice(owner);
  if(!current())throw Object.assign(Error('已取消语音任务'),{code:'VOICE_AUDIO_CANCELLED'});
}
async function closeVoiceAudioOwner(owner){
  const results=await Promise.allSettled([voiceAudio.closeOwner(owner),voiceOnlineIpc.closeOwner(owner),voiceNative.closeOwner(owner)]);
  return {closed:true,...(results.some(result=>result.status==='rejected'||result.value?.code)?{code:'VOICE_CLEANUP_FAILED'}:{})};
}
voiceCommandHandle('voice-audio:begin-listening',async e=>{
  if(quitting)return {error:'应用正在退出'};
  const contents=e.sender,epoch=rendererEpochs.get(contents),lease={kind:'orb'};
  microphoneLeases.set(contents.id,lease);
  await stopComposerVoice('desktop:'+contents.id);
  return {ready:!quitting&&!contents.isDestroyed()&&rendererEpochs.get(contents)===epoch&&microphoneLeases.get(contents.id)===lease};
});
async function stopComposerVoice(owner){
  const id=Number(owner.slice(8)),sender=voiceSender(owner),epoch=sender&&rendererEpochs.get(sender),lease=microphoneLeases.get(id);
  await voices.closeWindow(id);
  if(!quitting&&sender&&!sender.isDestroyed()&&voiceSender(owner)===sender&&rendererEpochs.get(sender)===epoch&&lease?.kind==='orb'&&microphoneLeases.get(id)===lease){
    sender.send('voice:event',{type:'end',interrupted:true});
  }
}
voiceDownload.inspect?.().catch(()=>console.warn('本机语音模型校验未完成'));

// ---------- 环境检测与安装 ----------
let installing = null;
handle('setup:check', () => setup.checkAll());
handle('setup:install', async (e, keys) => {
  if (process.env.CD_DEV_SCRIPT) return { error: '开发自测模式已禁用自动安装' };
  if (installing) return { busy: true };
  const wc = e.sender;
  const log = (key, line) => !wc.isDestroyed() && wc.send('setup:log', { key, line });
  installing = (async () => {
    const results=await setup.installKeys(keys,{onLog:log,refreshEnv:()=>{shellEnv=null;}});
    if(results.whisper?.ok&&!results.whisper.skipped){
      const bin=process.env.CD_WHISPER_BIN||bundledOrInstalled('whisper-cli');
      voiceWhisper=createWhisper({directory:path.join(DATA_DIR,'voice-audio'),bin,download:voiceDownload});
      voiceWhisperAvailable=fs.existsSync(bin);
    }
    if(results.whisperModel?.ok)await voiceDownload.inspect?.();
    return results;
  })();
  try {
    return await installing;
  } finally {
    installing = null;
  }
});
handle('setup:login', async (e, key) => {
  if (key === 'claude-test') {
    if (!gptWorkbench || app.isPackaged || !process.env.CD_DEV_SCRIPT) throw Error('此测试入口仅在候选版开发自测开放。');
    return require('./login-window-test').openLoginWindowTest(BrowserWindow.fromWebContents(e.sender));
  }
  if (key === 'claude' && (!process.env.CD_DEV_SCRIPT || claudeLoginTestBin)) {
    const pre = claudeLogin.ready();
    if (!pre.ok) throw Error(pre.error);
    const win = BrowserWindow.fromWebContents(e.sender);
    try {
      return await claudeLogin.login();
    } finally {
      if (win && !win.isDestroyed()) { win.show(); win.focus(); }
    }
  }
  if (process.env.CD_DEV_SCRIPT) return { error: '开发自测模式已禁用外部登录' };
  const c = setup.components[key];
  if (c && c.login) await c.login(() => helpersStore.ensureZcodeShim());
  return true;
});
handle('setup:login-cancel', () => claudeLogin.cancel());
app.on('will-quit', () => { try { claudeLogin.cancel(); } catch {} });

// 多开：再次打开 App 时新开一个窗口
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  const w = createWindow();
  w.focus();
});

let quitting = false;
const {createWakePreferences}=require('./voice/wake-preferences');
const {createWakeEngine}=require('./voice/wake-engine');
const {createWakeDesktop}=require('./voice/wake-main');
const wakeBuild=path.join(__dirname,'..','build');
voiceWake=createWakeDesktop({handle,powerMonitor,isQuitting:()=>quitting,
  preferences:createWakePreferences({file:path.join(DATA_DIR,'wake-preferences.json'),defaultEnabled:!gptWorkbench,
    onWarning:warning=>{try{voiceStartupNotices.push(warning);}catch{}}}),
  detector:createWakeEngine({runtimeDirectory:fs.existsSync(path.join(wakeBuild,'wake-runtime'))?path.join(wakeBuild,'wake-runtime'):path.join(DATA_DIR,'tools/wake/runtime'),captureBin:nativeComponent('wake-capture'),
    workerPath:path.join(wakeBuild,'voice-wake-worker.cjs'),modelDirectory:appPaths.wakeModelDirectory}),
  getIdentity:sender=>sender&&!sender.isDestroyed()&&liveWindows().some(w=>w.webContents===sender)?{owner:'desktop:'+sender.id,epoch:rendererEpochs.get(sender)}:null,
  getSender:voiceSender,
  // 8.1：唤醒呈现不抢焦点——已有窗口直接用，没有就隐藏建窗等 voiceRendererReady。
  presentWindow:()=>{const win=activeWindow()||createWindow({show:false});return win.webContents;},
  onState:state=>{broadcast('voice-wake:event',{type:'state',state});for(const win of liveWindows())voiceCommands?.refresh('desktop:'+win.webContents.id);if(app.isReady()&&!process.env.CD_DEV_SCRIPT&&state.settings.enabled)createTray();refreshTray();},
  stopInteraction:async owner=>{
    try{voiceChat.cancel(owner);}catch{}
    // 锁屏/休眠时随既有 stopInteraction 一起停掉口令监听（worker 进程组退出），不另设注册表。
    const [audio]=await Promise.all([closeVoiceAudioOwner(owner),voices.closeWindow(Number(owner.slice(8))),
      Promise.resolve(voiceInterrupt?.closeOwner?.(owner)).catch(()=>{})]);
    if(audio.code)throw Error('语音清理未完成');
  }});
// ---------- 13A 统一动作表：registry + 语音协调器 + renderer 桥 ----------
const {createAppActionWiring}=require('./app-actions/main-wiring');
const phoneWebManage=require('./app-actions/phone-web-manage').createPhoneWebManage({list:()=>webChats.list(),save:items=>webChats.save(items)});
const phoneAgentManage=require('./app-actions/phone-agent-manage').createPhoneAgentManage({load:()=>helpersStore.loadHelpers(),save:value=>helpersStore.saveHelpers(value),revision:value=>helpersRevision.revision(value),agents:helpersStore.AGENTS,onWrite:()=>{helpersVersion++;try{broadcast('helpers:changed');}catch{}}});
const {classifyHandoff}=require('./voice/handoff-intent');
// 动作专用的偏好效果实例：与 voice-audio 设置界面同一组钩子（静音取消在途
// 朗读、光球、热键），避免语音「静音」绕过效果链。
const appActionPrefEffects=createPreferenceEffects({
  registerHotkey:()=>registerHotkey(),
  changeVoiceShortcut:(next,write)=>ensureVoiceHotkey().changeVoiceShortcut(next,write),
  preferencesChanged:()=>voiceSurface.preferencesChanged(),
  cancelAudio:()=>voiceOnlineIpc.cancelAudio({ownerPrefix:'desktop:'}),
  broadcast});
const appActions=createAppActionWiring({
  handle,voiceSender,rendererEpochs,liveWindows,voiceWindow:owner=>voiceWindow(owner)?.webContents||null,
  phoneVoiceControl:require('./voice/phone-control').createPhoneVoiceControl({controller:voiceChat,assertOwner:owner=>remoteVoice.assertOwner(owner),createId:()=>crypto.randomUUID()}),
  phoneWebManage:(params,guard)=>phoneWebManage.execute(params,guard),
  phoneAgentManage:(params,guard)=>phoneAgentManage.execute(params,guard),
  activeWindow,createWindow,sessions,
  getConfig:()=>config,setConfig:next=>{config=next;},saveConfig,validConfig,nativeTheme,broadcast,dialog,BrowserWindow,
  voiceContext,dataDir:DATA_DIR,homeDir:os.homedir(),helpersStore,runSchedule,createTray,publishRemoteState,
  voicePreferences,voiceSurface,voiceWake,powerMonitor,isQuitting:()=>quitting,
  classifyHandoff,getVoiceChat:()=>voiceChat,getVoiceCommands:()=>voiceCommands,
  remote:{refresh:()=>remote?.refresh()},applyKeepAwake:()=>applyKeepAwake?.(),
  prefEffects:appActionPrefEffects,
  // 播报目标：优先唤醒引擎绑定的当前语音 owner，其次当前主窗口。
  getAnnounceOwner:()=>{try{const owner=voiceWake?.getState?.()?.owner;return typeof owner==='string'?owner:null;}catch{return null;}},
  // A4（18.5）：确认框必须挂在可见窗口上——语音窗/活动窗口不可见时先 show+focus
  // 主窗口。与 main-wiring 的默认实现保持同一份逻辑（此处是真实接线）。
  nativeConfirm:({owner,summary})=>{
    const candidates=[];
    const voiceWin=voiceWindow(owner);
    if(voiceWin&&!voiceWin.isDestroyed())candidates.push(BrowserWindow.fromWebContents(voiceWin));
    const active=activeWindow();
    if(active&&!active.isDestroyed())candidates.push(active);
    let win=candidates.find(item=>item&&!item.isDestroyed()&&item.isVisible())||null;
    if(!win){
      win=active&&!active.isDestroyed()?active:createWindow();
      if(!win.isDestroyed()){win.show();win.focus();}
    }
    return dialog.showMessageBox(win,{type:'warning',
      message:nativeText('语音请求确认'),detail:(summary||nativeText('这个操作'))+nativeText('\n\n确定要继续吗？'),
      buttons:['取消','确定'].map(key=>nativeText(key)),defaultId:0,cancelId:0,noLink:true}).then(r=>r.response===1);
  },
});
const {createPhoneActions}=require('./app-actions/phone');
phoneActionGate=createPhoneActions({registry:appActions.registry,plan:(text,ctx)=>appActions.planner.plan(text,ctx),resolve:appActions.resolveTarget,
  getActionSnapshot:(id,params)=>{if(id==='web.manage')return phoneWebManage.snapshot(params);if(id==='agent.manage')return phoneAgentManage.snapshot(params);if(id!=='schedule.run')return null;const matches=(config.schedules||[]).filter(t=>t.name===params.name||t.id===params.name);if(matches.length!==1)return null;const task=matches[0];
    return {task:{id:task.id,name:task.name,prompt:task.prompt,cwd:task.cwd,model:task.model,permissionMode:task.permissionMode},currentWorkspace:config.currentWorkspace,model:config.model,permissionMode:config.permissionMode,remoteSafeMode:config.remoteSafeMode};},
  validateNewTarget:(binding,key)=>{const context=appActions.contextStore.get(binding.owner,binding.epoch)?.context,ref=context?.activeConversation?.ref;
    return context?.cwd===binding.cwd&&['new:'+key,'c:'+key].includes(ref)&&context.conversations.some(c=>c.ref===ref&&c.cwd===binding.cwd);},
  getSessionMode:(binding,ref)=>{const session=sessions.get(ref.slice(2)),sender=voiceSender(binding.owner);return session?.owner===sender?session.opts.permissionMode||'default':null;},
  summarize:(id,params,binding,targetRef)=>{
    const context=appActions.contextStore.get(binding.owner,binding.epoch)?.context;
    const title=Array.from(context?.conversations?.find(c=>c.ref===targetRef)?.title||'当前对话').slice(0,60).join('');
    if(id==='conversation.send')return '向「'+title+'」发送：'+params.text;
    if(id==='conversation.retry')return '在「'+title+'」继续任务';
    if(id==='conversation.export')return '在电脑打开「'+title+'」的保存对话框';
    if(id==='agent.delegate')return '将「'+params.task+'」派给 '+params.agent+'，通过「'+title+'」发送';
    if(id==='schedule.run'){const task=(config.schedules||[]).find(t=>t.id===params.name);return task?'运行定时任务「'+task.name+'」':'';}
    if(id==='agent.manage')return (params.operation==='enable'?'启用':'停用')+'助手 '+params.name;
    if(id==='web.manage')return ({add:'添加',remove:'移除',up:'上移',down:'下移'}[params.operation]||'操作')+'站点 '+params.name+(params.url?' '+params.url:'');
    return '';
  },getSecrets:voiceSecrets,
  bind:(owner,mobileTargetKey)=>{
    remoteVoice.assertOwner(owner);const cwd=voiceChat.getState(owner).cwd;
    const matches=liveWindows().filter(win=>{const sender=win.webContents,epoch=rendererEpochs.get(sender);return appActions.contextStore.get('desktop:'+sender.id,epoch)?.context.cwd===cwd;});
    const focused=activeWindow(),win=matches.includes(focused)?focused:matches.length===1?matches[0]:null;if(!win)return null;
    const sender=win.webContents,epoch=rendererEpochs.get(sender),activeRef=appActions.contextStore.get('desktop:'+sender.id,epoch)?.context.activeConversation?.ref;
    const session=typeof activeRef==='string'&&activeRef.startsWith('c:')?sessions.get(activeRef.slice(2)):null;
    return {owner:'desktop:'+sender.id,epoch,cwd,permissionMode:config.remoteSafeMode?'default':'acceptEdits',activeRef:activeRef||null,mobileTargetKey:mobileTargetKey||null,
      runId:session?.owner===sender?runIdentity(session):null};
  },
  isCurrent:(owner,binding)=>{
    remoteVoice.assertOwner(owner);const sender=voiceSender(binding.owner);
    return !quitting&&!!sender&&!sender.isDestroyed()&&rendererEpochs.get(sender)===binding.epoch&&
      voiceChat.getState(owner).cwd===binding.cwd&&appActions.contextStore.get(binding.owner,binding.epoch)?.context.cwd===binding.cwd&&
      binding.permissionMode===(config.remoteSafeMode?'default':'acceptEdits');
  }});
ipcMain.on('app-action:invalidate',(event,proof,target)=>{
  let ok=false;
  try{if(isMainRenderer(event))ok=phoneActionGate.invalidateDesktop('desktop:'+event.sender.id,rendererEpochs.get(event.sender),proof,target);}catch{}
  event.returnValue=ok;
});
handle('phone:panel-read',async(event,input)=>{
  const owner='desktop:'+event.sender.id,epoch=rendererEpochs.get(event.sender);
  const info={owner,epoch,convKey:input?.convKey,cwd:input?.cwd,file:input?.file};
  const grant=phoneActionGate.claimPanel(input?.proof,info);
  try{
    const reader=require('./app-actions/phone-file').createPhoneFile({helper:path.join(__dirname,'..','build','phone-file-helper'),resolveWorkspace:cwd=>voiceContext.resolveWorkspace(cwd),allowed:file=>appActions.voicePathAllowed(file,owner,epoch)});
    const result=await reader({cwd:info.cwd,file:info.file,guard:()=>grant.assertCurrent()});grant.assertCurrent();return result;
  }catch(error){grant.release();throw error;}
});
ipcMain.on('app-action:panel-check',(event,input)=>{
  let ok=false;try{if(isMainRenderer(event))ok=phoneActionGate.validatePanel(input?.proof,{owner:'desktop:'+event.sender.id,epoch:rendererEpochs.get(event.sender),convKey:input?.convKey,cwd:input?.cwd,file:input?.file});}catch{}
  event.returnValue=ok;
});
const {createVoiceCommandDesktop}=require('./voice/command-main');
voiceCommands=createVoiceCommandDesktop({handle,powerMonitor,isQuitting:()=>quitting,actionService:appActions.service,
  getIdentity:sender=>sender&&!sender.isDestroyed()&&liveWindows().some(w=>w.webContents===sender)?{owner:'desktop:'+sender.id,epoch:rendererEpochs.get(sender)}:null,
  getSender:voiceSender,
  // 合并唤醒设置与统一语音偏好：voiceExecutionMode/destinationMode/globalPermissionMode
  // 让 core 在选择阶段就能算对 riskConfirm 与 defaultDestination，而不是等 controller 拒绝。
  getSettings:()=>{
    const wake=voiceWake.getState().settings;
    let mode='acceptEdits',dest='new-window';
    try{const vp=voicePreferences.get();
      if(vp.executionMode==='follow-global')mode='follow-global';
      if(vp.destinationMode==='ask')dest='ask';
    }catch{}
    return {...wake,voiceExecutionMode:mode,destinationMode:dest,globalPermissionMode:config.permissionMode};
  },
  getPlan:({owner,planId,revision})=>{const plan=voiceChat.getPlan(owner,planId);return plan.revision===revision?plan:null;},
  // 12.1：text/choice 只能由主进程 voice-commands 从可信 ASR final 传来；
  // 这里只做有界转发，渲染层没有任何传任务文本的通道。
  ensurePlan:({owner,epoch,requestId,text,choice})=>{const sender=voiceSender(owner);
    if(!sender||sender.isDestroyed()||!Number.isSafeInteger(epoch)||rendererEpochs.get(sender)!==epoch)throw Error('语音窗口已变化');
    const trusted=typeof text==='string'&&text.trim()?text.trim().slice(0,2000):null;
    // 可信任务必须带被认可的取舍；没有可信文本时保持原契约（复用旧卡或自动整理）。
    const picked=trusted&&['new','ask','reuse'].includes(choice)?choice:null;
    return voiceChat.ensurePlan(owner,{requestId,...(picked?{text:trusted,choice:picked}:{})});},
  listDestinations:voiceListDestinations,resolveDestination:voiceResolveDestination,
  classifyIntent:({owner,text})=>voiceChat.classifyHandoffIntent(owner,{text}),
  // 12.2：交接 trace 只写「哪一步」，走现有应用日志；异常绝不影响交接链路。
  trace:record=>{try{console.info('语音交接步骤：'+record.step+' at='+record.at);}catch{}},
  execute:async({owner,epoch,planId,revision,target,destination,sessionId,riskConfirmed})=>{
    const sender=voiceSender(owner);
    if(!sender||sender.isDestroyed()||!Number.isSafeInteger(epoch)||rendererEpochs.get(sender)!==epoch)throw Error('语音窗口已变化');
    // riskConfirmed 只说明确认来自按钮；bypass 仍需原生风险对话框里真正的鼠标
    // 选择，返回值才允许作为 controller.execute 的第三参数（口头确定永远拿不到）。
    let riskAcknowledged=false;
    if(riskConfirmed===true){
      if(typeof owner!=='string'||!owner.startsWith('desktop:'))throw Error('这个对话是全部放行，语音任务需要明确的鼠标确认，已取消执行');
      const win=BrowserWindow.fromWebContents(sender);
      const {response}=await dialog.showMessageBox(win,{type:'warning',
        message:nativeText('这个对话是「全部自动放行」权限'),
        detail:nativeText('语音任务会以「全部自动放行」发给这个对话：电视声音或听错的话加一句“确定”，就可能直接执行命令。确定要继续吗？'),
        buttons:['取消','仍然执行'].map(key=>nativeText(key)),defaultId:0,cancelId:0,noLink:true});
      if(response!==1)throw Object.assign(Error('已取消执行'),{code:'VOICE_COMMAND_EXECUTION'});
      riskAcknowledged=true;
    }
    return voiceChat.execute(owner,{planId,revision,target,...(destination?{destination}:{}),...(sessionId?{sessionId}:{})},{riskAcknowledged});
  }});

// ---------- 7.1 说话打断：本机停止口令 worker（barge 门面） ----------
// 模块缺失时必须显式报错并让 API 明确失败，绝不静默装作可用；也绝不联网假装本机转写。
let voiceInterrupt=null;
try{
  const {createInterruptMain}=require('./voice/interrupt-main');
  voiceInterrupt=createInterruptMain({
    handle:voiceCommandHandle,getOwner:e=>'desktop:'+e.sender.id,getSender:owner=>voiceSender(owner),
    getEpoch:sender=>rendererEpochs.get(sender),
    isQuitting:()=>quitting,executable:process.execPath,
    workerPath:path.join(wakeBuild,'voice-interrupt-worker.cjs'),
    runtimeDirectory:fs.existsSync(path.join(wakeBuild,'wake-runtime'))?path.join(wakeBuild,'wake-runtime'):path.join(DATA_DIR,'tools/wake/runtime'),
    modelDirectory:appPaths.wakeModelDirectory,
    transcribeBin:nativeComponent('voice-interrupt-mac-asr'),
    getWords:()=>{try{const word=voiceWake.getState().settings.word;return ['停一下','等一下','别说了','贾维斯',...(typeof word==='string'&&word?[word]:[])];}catch{return ['停一下','等一下','别说了'];}},
    getSecrets:voiceSecrets,
    whisper:{transcribe:(...args)=>voiceWhisper.transcribe(...args)}, // 仅本机缓存模型兜底，绝不联网
    onInterrupt:(owner,info)=>{try{console.log('语音停止口令命中 owner='+String(owner).split(':').pop());}catch{}}});
}catch(error){
  console.error('本机停止口令组件加载失败：'+(error&&error.message||error));
  // 明确失败而不是看似成功：四个通道全部返回显式错误。
  for(const name of ['start','stop','push','transcribe'])handle('voice-interrupt:'+name,()=>({error:'本机停止口令组件缺失，请更新应用',code:'VOICE_INTERRUPT_UNAVAILABLE'}));
}
const lastAlertShown = new Map();
function collectActiveSessionKeys() {
  const active = new Set();
  if (typeof appActions === 'undefined') return active;
  for (const w of liveWindows()) {
    const epoch = rendererEpochs.get(w.webContents);
    const conv = appActions.contextStore?.get('desktop:' + w.webContents.id, epoch)?.context?.activeConversation;
    if (!conv) continue;
    if (conv.sessionId) active.add(conv.sessionId);
    if (conv.ref) {
      active.add(conv.ref);
      if (String(conv.ref).startsWith('session:')) active.add(String(conv.ref).slice(8));
    }
  }
  return active;
}
function reapIdleSessions({ idleMs = 20 * 60 * 1000 } = {}) {
  if (quitting) return 0;
  const now = Date.now();
  const active = collectActiveSessionKeys();
  let reaped = 0;
  for (const [convKey, s] of [...sessions.entries()]) {
    if (!s || !s.proc || s.occupied || s.permissions?.size || s.delegated || !s.sessionId) continue;
    if (active.has(convKey) || active.has(s.sessionId)) continue;
    if (now - (s.lastActivityAt || 0) < idleMs) continue;
    s.kill().catch(() => {});
    if (sessions.get(convKey) === s) sessions.delete(convKey);
    reaped++;
    console.log('空闲会话自动回收：', convKey);
  }
  return reaped;
}
let scheduleInterval=null,scheduleStartupTimer=null,netguardTimer=null,sessionReapTimer=null;
function createRateLimitedRendererLogger({ windowMs = 60000 } = {}) {
  const logger = createRendererErrorLogger();
  const seenAt = new Map();
  return (event, ...args) => {
    if (!event || event.level !== 'error') return false;
    const src = typeof event.sourceId === 'string' ? event.sourceId : '';
    const isLocal = src.startsWith('file:');
    const key = (isLocal ? `${src}:${event.lineNumber || 0}` : (src || 'unknown').slice(0, 120));
    const now = Date.now();
    const entry = seenAt.get(key);
    const limitMs = isLocal ? 10000 : windowMs;
    if (entry && now - entry.at < limitMs && entry.count >= (isLocal ? 3 : 1)) return false;
    if (!entry || now - entry.at >= limitMs) seenAt.set(key, { at: now, count: 1 });
    else entry.count++;
    if (seenAt.size > 128) seenAt.delete(seenAt.keys().next().value);
    return logger(event, ...args);
  };
}
app.on('render-process-gone', (_e, _wc, d) => console.error('界面进程退出：', d.reason, d.exitCode));
app.on('child-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') console.error('子进程退出：', d.type, d.reason, d.exitCode); });
app.on('web-contents-created', (_e, wc) => wc.on('console-message', createRateLimitedRendererLogger()));
app.whenReady().then(async () => {
  await preparePanelBrowser();
  loadShellEnv();
  if(!process.env.CD_DEV_SCRIPT)ensureCliUpdates().catch(()=>console.warn('CLI_UPDATE_INIT_FAILED'));
  if(managedInstall)setTimeout(()=>appRelease.action('auto').then(s=>{
    if(s.message.startsWith('已准备 '))broadcast('app:toast',s.message);
  }).catch(()=>{}),10000).unref();
  pastedImageMaintenance.start();
  buildMenu();
  createWindow();
  if(configWarning) setTimeout(()=>broadcast('app:toast',configWarning),1500);
  if (!process.env.CD_DEV_SCRIPT) {
    const hk = registerHotkey();
    // 冲突（与语音键同键）与单纯注册失败分开提示；语音键失败也必须用户可见。
    if (hk.conflict) setTimeout(() => broadcast('app:toast', hk.error || '这个快捷键已用于呼出语音光球；如要保留原功能，请在语音设置里换一个键'), 4000);
    else if (!hk.ok) setTimeout(() => broadcast('app:toast', hk.error || `全局快捷键 ${config.hotkey} 当前被占用（系统或其他软件），请到「设置 → 快捷与启动」换一个`), 4000);
    if (hk.voice && hk.voice.accelerator && !hk.voice.ok) setTimeout(() => broadcast('app:toast', `语音光球快捷键 ${hk.voice.accelerator} 当前被占用，可在语音设置里更换或关闭`), 4500);
    if ((config.schedules || []).some((t) => t.enabled) || config.tray !== false || voiceWake.getState().settings.enabled) createTray();
    voiceCommands.start();voiceWake.start().catch(()=>console.warn('本机唤醒未能准备就绪'));
    scheduleInterval=setInterval(checkSchedules, 30 * 1000);
    scheduleStartupTimer=setTimeout(checkSchedules, 8000);
    startRemote();
    watchAgentInstallRequests();
    const activityTimer = setInterval(() => { pollAgentActivity(); }, 2000); activityTimer.unref();
    let lastNetguardJson = '';
    const pollNetguard = () => {
      if (!liveWindows().length) return;
      const snap = readNetguardStatus();
      const json = JSON.stringify(snap);
      if (json !== lastNetguardJson) {
        lastNetguardJson = json;
        broadcast('netguard:status', snap);
      }
    };
    netguardTimer = setInterval(pollNetguard, 3000); netguardTimer.unref();
    sessionReapTimer = setInterval(() => reapIdleSessions(), 60 * 1000); sessionReapTimer.unref();
  }
  app.on('activate', () => {
    if (!liveWindows().length) createWindow();
  });
});

// 定时任务或本机唤醒启用时，关掉窗口仍在菜单栏待命。
app.on('window-all-closed', () => {
  if (!process.env.CD_DEV_SCRIPT && ((config.schedules || []).some((t) => t.enabled)||voiceWake.getState().settings.enabled) && !quitting) return;
  app.quit();
});

let quitCleanupStarted=false,quitCleanupDone=false;
app.on('before-quit',e=>{
  if(quitCleanupDone)return;
  e.preventDefault();
  if(quitCleanupStarted)return;
  quitCleanupStarted=true;quitting=true;
  groupChatOrchestrator.shutdown();
  const groupCleanup=groupChildren.shutdown();
  const cliUpdateCleanup=cliUpdates?.stop();
  if(typeof voiceCommands!=='undefined')voiceCommands?.dispose();
  try{voiceSurface?.dispose();}catch{}
  const interruptCleanup=voiceInterrupt?.dispose?.(); // 退出时 await：杀掉口令 worker 进程组并清理转写
  try{voiceHotkey?.dispose();}catch{}
  clearInterval(scheduleInterval);clearTimeout(scheduleStartupTimer);if(typeof netguardTimer!=='undefined')clearInterval(netguardTimer);if(typeof sessionReapTimer!=='undefined')clearInterval(sessionReapTimer);
  if(typeof trayInterval!=='undefined')clearInterval(trayInterval);
  for (const ownerId of terminalJobs.keys()) stopWindowTerminals(ownerId);
  globalShortcut.unregisterAll();
  remoteBroker.dispose();remote?.stop();
  const remoteVoiceCleanup=typeof remoteVoice!=='undefined'?remoteVoice?.dispose():undefined;
  voiceLauncher.dispose();
  const delegationCleanup=typeof claudeWindowJobs!=='undefined'?claudeWindowJobs.dispose():undefined;
  const delegationBridgeCleanup=typeof claudeWindowBridge!=='undefined'?claudeWindowBridge.dispose():undefined;
  const browserBridgeCleanup=typeof browserMcpBridge!=='undefined'?browserMcpBridge.dispose():undefined;
  const builtinBrowserCleanup=typeof builtinBrowserMcp!=='undefined'?builtinBrowserMcp.dispose():undefined;
  const cleanup=[typeof chatgptAccount!=='undefined'?chatgptAccount.dispose?.():undefined,delegationCleanup,delegationBridgeCleanup,browserBridgeCleanup,builtinBrowserCleanup,cliUpdateCleanup,typeof voiceWake!=='undefined'?voiceWake?.dispose():undefined,remoteVoiceCleanup,interruptCleanup,pastedImageMaintenance.stop(),uploads?.reset(),downloads?.reset(),voices.stopAll(),voiceChat.dispose(),
    voiceAudio.dispose().then(result=>{if(result.code)console.warn('语音临时任务清理失败');}),voiceOnlineIpc.dispose().then(async()=>{if(typeof remoteAudio!=='undefined')await remoteAudio?.dispose();await voiceOnline.dispose();}),voiceNative.dispose(),groupCleanup,...[...sessions.values()].map(s=>Promise.resolve().then(()=>s.kill?.()))];
  Promise.allSettled(cleanup).then(()=>{if(managedInstall)appRelease.commit();quitCleanupDone=true;app.quit();});
});
