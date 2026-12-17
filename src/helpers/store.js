// 协作中心配置：模型服务商、编程助手。主进程和 MCP 服务共用。
'use strict';
const {PROTOCOLS}=require('./model-protocol');
const {officialServers,validOfficialMcp,listOfficialMcp}=require('../official-mcp');
require('../helpers-isolation').assertHelpersIsolation(process.env);
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { atomicWriteJson, readJsonWithBackup } = require('../atomic-file');
const { validVoiceServices } = require('../voice/service-config');
const { providerUsable } = require('../renderer/provider-usable');

const DEFAULT_HELPERS = {
  enabled: true, // 允许 Claude 自动派活
  providers: [], // { id, name, protocol: 'openai'|'anthropic', baseUrl, apiKey, videoApi: 'agnes'|'ark', models: [{ id, kind: 'chat'|'image'|'video', note, enabled }] }
  agents: {
    'claude-window': { enabled: false, model: '', note: '' },
    zcode: { enabled: false, model: 'GLM-5.3-Flash', note: '' },
    codebuddy: { enabled: false, model: 'deepseek-v4.1-flash', note: '' },
    codex: { enabled: false, model: 'gpt-5.6-luna', note: '' },
    cursor: { enabled: false, model: 'cursor-grok-4.6-high-fast', note: '' },
    gemini: { enabled: false, model: '', note: '' },
    // 20.1：dsh 默认关闭，桃桃在协作中心手动打开。
    dsh: { enabled: false, model: 'deepseek-flash', note: '可写模式不会把写入限制在工作区里，与 ZCode 的完全放开一样' },
    agy: { enabled: false, model: '', note: '' },
  },
  // 20.2：自定义命令行助手（桃桃自己在协作中心添加，不改代码）。
  // { id:'custom-<uuid>', enabled, name, command, args:[], readOnlyArgs:[], models:[], timeoutMin, env:{}, output:'text'|'json-lines', npmPackage }
  customAgents: [],
  // 内置扩展（MCP 服务）开关 + 自定义 MCP 服务
  extensions: { computer: true, mac: true, browser: true, glm: true },
  officialMcp: [], // Provider-bound opt-ins; credentials remain in the private local helpers configuration.
  customMcp: [], // { id, name, type: 'stdio'|'http', command, args: [], env: {}, url, enabled }
};

// 内置扩展：安装在缓存盘上的 MCP 服务
const MCP_MODULES = process.env.CD_MCP_MODULES || path.join(require('../app-paths').resolveAppPaths().mcpDir,'node_modules');
const BUILTIN_EXTENSIONS = {
  computer: {
    name: '电脑控制',
    desc: '截屏、移动和点击鼠标、键盘输入、滚动——像人一样操作这台 Mac',
    entry: 'computer-use-mcp/dist/main.js',
    args: () => [],
  },
  mac: {
    name: 'Mac自动化',
    desc: '用 AppleScript / JXA 直接控制各种 App（备忘录、日历、Finder、Safari、音乐、系统设置…）',
    entry: '@steipete/macos-automator-mcp/dist/server.js',
    args: () => [],
  },
  browser: {
    name: '浏览器控制',
    desc: '打开你的 Chrome 浏览网页、点击、填表、截图（登录状态保存在应用数据目录的独立浏览器配置里）',
    entry: '@playwright/mcp/cli.js',
    args: (dataDir) => ['--executable-path',require('../app-paths').chromeExecutable(), '--user-data-dir', path.join(dataDir || os.tmpdir(), 'browser-profile')],
  },
};

function extensionServers(h, nodeBin, dataDir, readOnly = false) {
  const out = {};
  for (const [id, def] of Object.entries(BUILTIN_EXTENSIONS)) {
    if (readOnly || !nodeBin || !(h.extensions || {})[id]) continue;
    const entry = path.join(MCP_MODULES, def.entry);
    if (!fs.existsSync(entry)) continue;
    out[id] = { type: 'stdio', command: nodeBin, args: [entry, ...def.args(dataDir)] };
  }
  // Existing profiles inherit their computer-control preference until the user
  // explicitly changes the independent window-control switch.
  if (process.platform === 'darwin' && (h.extensions?.window ?? h.extensions?.computer)) {
    const native = path.join(__dirname, '../../build/crab-window-mcp');
    const flags = readOnly ? ['--read-only'] : [];
    out.window = fs.existsSync(native)
      ? { type: 'stdio', command: native, args: flags }
      : { type: 'stdio', command: '/usr/bin/swift', args: ['-swift-version', '5', path.join(__dirname, '../window-control/main.swift'), ...flags] };
  }
  if (readOnly) return out;
  Object.assign(out,officialServers(h));
  for (const c of h.customMcp || []) {
    if (c.enabled === false || !c.id || c.id === 'window') continue;
    if (c.type === 'http') out[c.id] = { type: 'http', url: c.url, ...(c.headers ? { headers: c.headers } : {}) };
    else out[c.id] = { type: 'stdio', command: c.command, args: c.args || [], env: c.env || {} };
  }
  return out;
}

// ---- ZCode：安装包里自带命令行（zcode.cjs），需要用 ZCode 自己的运行时启动，
// 并且它按入口文件位置找内置配置，所以在缓存盘上放一份入口副本（ZCode 升级后自动同步）
const ZCODE_APP = () => require('../app-paths').zcodeApp();
const ZCODE_GLM = () => path.join(ZCODE_APP(), 'Contents/Resources/glm');
const ZCODE_SHIM = require('../app-paths').resolveAppPaths().zcodeShim;
const ZCODE_PROVIDER_CONFIG = path.join(os.homedir(), '.zcode/v2/provider_config.json');

function zcodeAvailable() {
  return fs.existsSync(path.join(ZCODE_GLM(), 'zcode.cjs'));
}

function ensureZcodeShim() {
  if (!zcodeAvailable()) return null;
  const src = path.join(ZCODE_GLM(), 'zcode.cjs');
  const dst = path.join(ZCODE_SHIM, 'zcode.cjs');
  const st = fs.statSync(src);
  let same = false;
  try {
    const d = fs.statSync(dst);
    same = d.size === st.size && d.mtimeMs >= st.mtimeMs;
  } catch {}
  if (!same) {
    fs.mkdirSync(path.join(ZCODE_SHIM, 'provider'), { recursive: true });
    fs.copyFileSync(src, dst);
    fs.copyFileSync(path.join(ZCODE_APP(), 'Contents/Resources/config/provider/zcode-builtin.json'), path.join(ZCODE_SHIM, 'provider/zcode-builtin.json'));
    try { fs.unlinkSync(path.join(ZCODE_SHIM, 'packages')); } catch {}
    fs.symlinkSync(path.join(ZCODE_GLM(), 'packages'), path.join(ZCODE_SHIM, 'packages'));
  }
  return dst;
}

// 每次派活单独指定 ZCode 模型：复制一份 provider_config 并替换默认模型，通过环境变量传给 ZCode，不改动用户自己的设置
function zcodeModelConfig(model) {
  if (!model) return null;
  let d;
  try {
    d = JSON.parse(fs.readFileSync(ZCODE_PROVIDER_CONFIG, 'utf8'));
  } catch {
    return null;
  }
  const sel = d.config && d.config.defaultModelSelection;
  if (!sel) return null;
  d.config.defaultModelSelection = { ...sel, modelId: model };
  const file = path.join(ZCODE_SHIM, `provider_config.${model.replace(/[^\w.-]/g, '_')}.json`);
  fs.mkdirSync(ZCODE_SHIM, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(d, null, 2), { mode: 0o600 });
  return file;
}

// 编程助手：如何以无人值守方式运行
const AGENTS = {
  'claude-window': {name:'Claude 窗口',virtual:true,available:()=>true,bin:()=> 'claude-window',readOnlySupported:false,models:[]},
  zcode: {
    name: 'ZCode（智谱 GLM）',
    readOnlySupported: false,
    // GLM-5.3-Flash 额度用完时换 GLM-5.3
    fallbackModels: ['GLM-5.3'],
    models: [
      { id: 'GLM-5.3-Flash', note: '' },
      { id: 'GLM-5.3', note: '' },
    ],
    available: zcodeAvailable,
    bin: () => path.join(ZCODE_APP(), 'Contents/MacOS/ZCode'),
    env: (model) => {
      const env = { ELECTRON_RUN_AS_NODE: '1' };
      const conf = zcodeModelConfig(model);
      if (conf) env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = conf;
      return env;
    },
    args: ({ task, cwd, readOnly }) => {
      if (readOnly) throw new Error('ZCode 没有可靠的只读模式，请换用其他助手');
      return [ensureZcodeShim(), '-p', task, '--cwd', cwd, '--mode', 'yolo', '--no-color'];
    },
  },
  codebuddy: {
    name: 'CodeBuddy',
    cmd: 'codebuddy',
    // 默认模型用不了时依次换这些重试
    fallbackModels: ['fast-model', 'glm-5.3-flash'],
    models: [
      { id: 'deepseek-v4.1-flash', note: '' },
      { id: 'fast-model', note: '' },
      { id: 'gpt-5.6-luna', note: '' },
      { id: 'glm-5.3-flash', note: '' },
      { id: 'deepseek-v4.1-flash', note: '' },
      { id: 'kimi-k3', note: '' },
    ],
    bin: (c) => c.path || 'codebuddy',
    args: ({ task, model, readOnly }) => ['-p', task, '--output-format', 'stream-json', '--verbose', '-y', '--permission-mode', readOnly ? 'plan' : 'bypassPermissions', ...(model ? ['--model', model] : []), ...(model !== 'fast-model' ? ['--fallback-model', 'fast-model'] : [])],
  },
  codex: {
    name: 'Codex',
    cmd: 'codex',
    // 模型以用户在协作中心选的为准；列表实时读取 Codex 自己的 models_cache.json
    get models() {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.codex', 'models_cache.json'), 'utf8'));
        const list = (Array.isArray(d) ? d : d.models || []).map((x) => x && (x.slug || x.id)).filter((id) => typeof id === 'string' && /^[\w.\-]{1,80}$/.test(id) && id !== 'codex-auto-review');
        if (list.length) return list.map(id => {
          const model=(Array.isArray(d)?d:d.models).find(x=>(x?.slug||x?.id)===id);
          const supported=model?.supported_reasoning_levels;
          return {id,note:'',...(Array.isArray(supported)?{supported_reasoning_levels:supported.map(v=>v?.effort??v).filter(v=>typeof v==='string')}:{})};
        });
      } catch {}
      return [{ id: 'gpt-5.6-luna', note: '' }];
    },
    bin: (c) => c.path || 'codex',
    args: ({ task, model, cwd, readOnly, outFile }) => [
      'exec', '--skip-git-repo-check', '-C', cwd,
      '-s', readOnly ? 'read-only' : 'workspace-write',
      ...(readOnly ? [] : ['-c', 'sandbox_workspace_write.network_access=true', '-c', 'approval_policy="never"']),
      '-o', outFile,
      ...(model ? ['-m', model] : []),
      task,
    ],
  },
  cursor: {
    name: 'Cursor Agent',
    cmd: 'cursor-agent',
    bin: (c) => c.path || 'cursor-agent',
    args: ({ task, model, cwd, readOnly }) => [
      '-p', '--output-format', 'text', '--trust', '--workspace', cwd,
      ...(readOnly ? ['--plan'] : ['--force']),
      ...(model ? ['--model', model] : []),
      task,
    ],
  },
  gemini: {
    name: 'Gemini CLI',
    cmd: 'gemini',
    bin: (c) => c.path || 'gemini',
    args: ({ task, model, readOnly }) => ['-p', task, '--approval-mode', readOnly ? 'plan' : 'yolo', '-o', 'text', ...(model ? ['-m', model] : [])],
  },
  dsh: {
    // 20.1：DeepSeek 官方 DeepSeek Harness。无人值守：dsh --profile headless --json "<任务>"，
    // 工作目录取 spawn 的 cwd；--json 每行一个事件，最后一个 {"type":"final","text":...} 是结果。
    name: 'DeepSeek Harness（dsh）',
    cmd: 'dsh',
    bin: (c) => c.path || 'dsh',
    readOnlySupported: true,
    // 20.1：界面和 run_agent 说明都要写清楚：可写模式不限制写入范围。
    warningNote: '可写模式下 dsh 不会把写入限制在工作区里，和 ZCode 的完全放开一样',
    // 模型切换（DEEPSEEK_MODELS / --patch）未经真实 dsh 验证，不冒充支持：
    // 列表只作展示，运行时始终用 dsh 自己的默认模型。
    models: [{ id: 'deepseek-flash', note: 'dsh 默认模型' }, { id: 'deepseek-v4-pro', note: '未验证切换，暂不生效' }],
    args: ({ task }) => ['--profile', 'headless', '--json', task],
    // C2：--json 事件流只出类型与工具名（tool/status/tool_result/thinking/text/final）。
    jsonEvents: true,
    env: (model, readOnly) => {
      // 20.1：权限只有两档，绝不用 danger-full-access；遥测关闭。
      const env = {
        DSH_PERMISSION_MODE: readOnly ? 'read-only' : 'workspace-write',
        DSH_TELEMETRY_DISABLED: '1',
      };
      // 密钥：优先继承进程环境；没有就从协作中心启用中的 DeepSeek 服务取，
      // 只放进这个子进程的环境变量——不写日志、不回显、不进参数。
      if (!process.env.DEEPSEEK_API_KEY) {
        try {
          const prov = (loadHelpers().providers || []).find((p) => p.enabled !== false && p.apiKey &&
            /^https?:\/\/api\.deepseek\.com(\/|$)/i.test(p.baseUrl || ''));
          if (prov) env.DEEPSEEK_API_KEY = prov.apiKey;
        } catch {}
      }
      return env;
    },
    // 解析失败时退回整段 stdout（有上限，由 mcp-server 统一截断）。
    parse: (out) => {
      const lines = String(out || '').split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line.startsWith('{')) continue;
        try {
          const event = JSON.parse(line);
          if (event && event.type === 'final' && typeof event.text === 'string') return event.text;
        } catch {}
      }
      return String(out || '').slice(-30000);
    },
  },
  agy: {
    name: 'Antigravity CLI（agy）',
    cmd: 'agy',
    bin: (c) => c.path || 'agy',
    readOnlySupported: true,
    models: [
      { id: 'gemini-4-neon-high', note: 'Gemini 4 Neon High' },
      { id: 'gemini-4-carbon-medium', note: 'Gemini 4 Carbon Medium' },
      { id: 'gemini-4-hydrogen-high', note: 'Gemini 4 Hydrogen High' },
      { id: 'claude-sonnet-5-5-high', note: 'Claude Sonnet 5.5 High' },
      { id: 'claude-opus-5-5-high', note: 'Claude Opus 5.5 High' },
    ],
    args: ({ task, model, readOnly }) => [
      '--mode', readOnly ? 'plan' : 'auto',
      ...(readOnly ? [] : ['--dangerously-skip-permissions']),
      '--output-format', 'text',
      ...(model ? ['--model', model] : []),
      '-p', task,
    ],
  },
};

function helpersFile() {
  return process.env.CD_HELPERS_FILE || path.join(os.homedir(), '.claude-desktop-helpers.json');
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const optionalBoolean = (value) => value === undefined || typeof value === 'boolean';
const optionalStrings = (value, fields) => fields.every((key) => value[key] === undefined || typeof value[key] === 'string');
const stringMap = (value) => isRecord(value) && Object.values(value).every((item) => typeof item === 'string');

function validHelpers(h) {
  if (!isRecord(h) || !Object.keys(DEFAULT_HELPERS).some((key) => Object.hasOwn(h, key)) || !optionalBoolean(h.enabled)) return false;
  if (!validOfficialMcp(h.officialMcp)) return false;
  if (Object.hasOwn(h, 'voiceServices') && !validVoiceServices(h.voiceServices)) return false;
  if (h.extensions !== undefined && (!isRecord(h.extensions) || !Object.values(h.extensions).every((value) => typeof value === 'boolean'))) return false;
  if (h.agents !== undefined && (!isRecord(h.agents) || !Object.values(h.agents).every((a) =>
    isRecord(a) && optionalBoolean(a.enabled) && optionalStrings(a, ['model', 'note', 'path']) &&
    (a.timeoutMin === undefined || (typeof a.timeoutMin === 'number' && Number.isFinite(a.timeoutMin) && a.timeoutMin > 0))))) return false;
  // 20.2：自定义命令行助手。严格形状：id 固定 custom-<uuid>；参数数组；
  // 输出方式只有 text / json-lines；最多 20 个。
  if (h.customAgents !== undefined && (!Array.isArray(h.customAgents) || h.customAgents.length > 20 ||
    !h.customAgents.every((c) => isRecord(c) && customAgentProblems(c).length === 0 &&
      (c.env === undefined || Object.keys(c.env).every((key) => !CUSTOM_ENV_FORBIDDEN.test(key)))))) return false;
  if (h.providers !== undefined && (!Array.isArray(h.providers) || !h.providers.every((p) =>
    isRecord(p) && typeof p.id === 'string' && p.id.length > 0 && optionalBoolean(p.enabled) &&
    optionalStrings(p, ['name', 'baseUrl', 'apiKey', 'videoApi', 'source', 'quotaAdapter', 'quotaApiKey', 'consoleUrl', 'azureDeployment', 'apiVersion']) &&
    (p.region === undefined || ['cn','intl','global'].includes(p.region)) &&
    (p.plan === undefined || ['subscription','payg'].includes(p.plan)) &&
    (p.anthropicAuth === undefined || ['auth-token','api-key'].includes(p.anthropicAuth)) &&
    (p.balanceAuth === undefined || (isRecord(p.balanceAuth) && optionalStrings(p.balanceAuth,['accessKeyId','secretAccessKey']))) &&
    (p.protocol === undefined || PROTOCOLS.includes(p.protocol)) &&
    (p.models === undefined || (Array.isArray(p.models) && p.models.every((m) => isRecord(m) &&
      typeof m.id === 'string' && m.id.length > 0 && ['chat', 'image', 'video'].includes(m.kind) &&
      (m.effortLevels === undefined || Array.isArray(m.effortLevels) && m.effortLevels.length <= 7 && m.effortLevels.every(level=>require('../renderer/model-effort').levels.includes(level))) &&
      optionalBoolean(m.enabled) && optionalStrings(m, ['note']))))))) return false;
  if (h.customMcp !== undefined && (!Array.isArray(h.customMcp) || !h.customMcp.every((c) =>
    isRecord(c) && typeof c.id === 'string' && c.id.length > 0 && optionalBoolean(c.enabled) &&
    optionalStrings(c, ['name', 'command', 'url']) &&
    (c.type === undefined || ['stdio', 'http'].includes(c.type)) &&
    (c.type === 'http' ? typeof c.url === 'string' : typeof c.command === 'string') &&
    (c.args === undefined || (Array.isArray(c.args) && c.args.every((arg) => typeof arg === 'string'))) &&
    (c.env === undefined || stringMap(c.env)) && (c.headers === undefined || stringMap(c.headers))))) return false;
  return true;
}

function disabledHelpers() {
  const h = structuredClone(DEFAULT_HELPERS);
  h.enabled = false;
  for (const agent of Object.values(h.agents)) agent.enabled = false;
  for (const key of Object.keys(h.extensions)) h.extensions[key] = false;
  h.providers = [];
  h.customMcp = [];
  h.customAgents = [];
  return h;
}

// 20.2：自定义命令行助手的共享规则（主进程增删改校验、mcp-server 运行前防御共用）。
// 占位符只能单独占一个参数（{task}/{cwd}/{model}），绝不拼接——spawn 数组不经 shell，
// 任务文本里的分号/换行/$() 都只能作为一个参数原样传进去。
const CUSTOM_PLACEHOLDER = /^\{(task|cwd|model)\}$/;
const CUSTOM_PLACEHOLDER_ANY = /\{(?:task|cwd|model)\}/;
const CUSTOM_ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const CUSTOM_ENV_DENY = /(?:key|token|secret|password|auth)/i;
// B6：这些变量由宿主控制，自定义助手不允许覆盖。
const CUSTOM_ENV_FORBIDDEN = /^(?:PATH|HOME|NODE_OPTIONS|DYLD_[A-Z_]*|LD_[A-Z_]*)$/i;
const CUSTOM_NPM_NAME = /^(@[a-z0-9~][a-z0-9-._~]*\/)?[a-z0-9~][a-z0-9-._~]*(@[-a-zA-Z0-9._~]+)?$/;
function customAgentProblems(c) {
  const problems = [];
  if (!isRecord(c)) return ['条目不是对象'];
  if (typeof c.name !== 'string' || !c.name.trim() || c.name.length > 40) problems.push('名称需要 1–40 个字');
  if (typeof c.command !== 'string' || !c.command.trim() || c.command.length > 4096 || /[\r\n\0]/.test(c.command)) problems.push('命令不能为空，也不能带换行');
  if (typeof c.id !== 'string' || !/^custom-[0-9a-f-]{36}$/.test(c.id)) problems.push('编号无效');
  for (const key of ['args', 'readOnlyArgs']) {
    const list = c[key];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.some((a) => typeof a !== 'string' || a.length > 4096 || /[\r\n\0]/.test(a))) { problems.push(key + ' 必须是每行一个参数（不能带换行）'); continue; }
    const bad = list.find((a) => CUSTOM_PLACEHOLDER_ANY.test(a) && !CUSTOM_PLACEHOLDER.test(a));
    if (bad) problems.push(key + ' 里占位符只能单独占一整行，不能拼在别的文字里：' + bad);
  }
  if (c.env !== undefined) {
    if (!isRecord(c.env)) problems.push('环境变量必须是「名字=值」列表');
    else for (const [k, v] of Object.entries(c.env)) {
      if (!CUSTOM_ENV_KEY.test(k)) problems.push('环境变量名不合法：' + k);
      else if (CUSTOM_ENV_FORBIDDEN.test(k)) problems.push('环境变量 ' + k + ' 由软件自己管理，不允许覆盖');
      else if (CUSTOM_ENV_DENY.test(k)) problems.push('环境变量名带密钥字样（' + k + '）：密钥请写在终端配置里，或者用协作中心的服务');
      if (typeof v !== 'string') problems.push('环境变量值必须是文本：' + k);
    }
  }
  if (c.output !== undefined && !['text', 'json-lines'].includes(c.output)) problems.push('输出方式只支持 纯文本 或 每行 JSON');
  if (c.npmPackage !== undefined && c.npmPackage !== '' && !CUSTOM_NPM_NAME.test(c.npmPackage)) problems.push('npm 包名不合法（不支持网址、git 地址或本地路径）');
  if (c.timeoutMin !== undefined && !(typeof c.timeoutMin === 'number' && Number.isFinite(c.timeoutMin) && c.timeoutMin > 0 && c.timeoutMin <= 240)) problems.push('超时分钟数需要在 1–240 之间');
  if (c.models !== undefined && (!Array.isArray(c.models) || c.models.some((m) => typeof m !== 'string' || !m || m.length > 120))) problems.push('模型列表无效');
  return problems;
}

function loadHelpers(file = helpersFile()) {
  const primaryExists = fs.existsSync(file);
  const backupExists = fs.existsSync(file + '.bak');
  let invalid = false;
  let usedFallback = false;
  const h = readJsonWithBackup(file, {
    validate: validHelpers,
    onError: () => { invalid = true; },
    fallback: () => { usedFallback = true; return disabledHelpers(); },
  });
  if (usedFallback && !invalid && !primaryExists && !backupExists) return structuredClone(DEFAULT_HELPERS);
  const { configWarning: ignoredWarning, ...settings } = h;
  const defaults = structuredClone(DEFAULT_HELPERS);
  const result = { ...defaults, ...settings, agents: { ...defaults.agents, ...(settings.agents || {}) }, extensions: { ...defaults.extensions, ...(settings.extensions || {}) } };
  // Materialize the legacy owner before edits can remove/disable the first account.
  if (settings.officialMcp === undefined) result.officialMcp = listOfficialMcp({...result,officialMcp:undefined})
    .filter(item => ['glm-search','glm-reader','glm-zread'].includes(item.serviceId))
    .map(item => ({providerId:item.providerId,serviceId:item.serviceId,enabled:item.enabled}));
  if (invalid || (!primaryExists && backupExists)) {
    result.configWarning = usedFallback
      ? '协作中心配置及备份无法读取，已关闭助手、模型服务和扩展。请检查配置后重新保存。'
      : '协作中心配置无法读取，已恢复最后一份有效备份。请检查后重新保存。';
    console.warn(result.configWarning);
  }
  return result;
}

function saveHelpers(h, file = helpersFile()) {
  if (!validHelpers(h)) throw new Error('协作中心配置格式无效，未保存');
  const { configWarning: ignoredWarning, ...settings } = h;
  atomicWriteJson(file, settings, { validate: validHelpers });
}

function modelsOf(h, kind) {
  const out = [];
  for (const p of h.providers || []) {
    // 20.3：本机/局域网地址可以不填密钥（providerUsable 统一判断）。
    if (p.enabled === false || !p.baseUrl || !providerUsable(p)) continue;
    for (const m of p.models || []) {
      if (m.enabled === false || m.kind !== kind) continue;
      out.push({ ...m, provider: p, providerName: p.name });
    }
  }
  return out;
}
const chatModels = (h) => modelsOf(h, 'chat');
const imageModels = (h) => modelsOf(h, 'image');
const videoModels = (h) => modelsOf(h, 'video');
const findModel = (h, id, kind) => modelsOf(h, kind).find((m) => m.id === id) || null;

function guessKind(id) {
  if (/image|seedream|dall-?e|gpt-image|flux|imagen|midjourney|wanx|cogview/i.test(id)) return 'image';
  if (/video|seedance|veo|sora|kling|hailuo|vidu|cogvideo/i.test(id)) return 'video';
  return 'chat';
}

// 从本机已有配置导入（Codex 桥接服务的 LaunchAgent 里保存的 Agnes / 智谱密钥）
function detectLocalProviders() {
  const found = [];
  const la = path.join(os.homedir(), 'Library/LaunchAgents');
  let files = [];
  try {
    files = fs.readdirSync(la).filter((f) => f.endsWith('.plist'));
  } catch {}
  for (const f of files) {
    let env;
    try {
      env = JSON.parse(execFileSync('plutil', ['-extract', 'EnvironmentVariables', 'json', '-o', '-', path.join(la, f)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    } catch {
      continue;
    }
    const key = env.ZAI_API_KEY || env.OPENAI_API_KEY || env.API_KEY;
    const base = env.ZAI_BASE_URL || env.OPENAI_BASE_URL || env.BASE_URL;
    if (!key || !base) continue;
    if (found.some((p) => p.baseUrl === base)) continue;
    if (/agnes-ai\.com/.test(base)) {
      found.push({
        id: 'agnes', name: 'Agnes AI', protocol: 'openai', baseUrl: base, apiKey: key, videoApi: 'agnes', source: f,
        models: [
          { id: 'agnes-2.5-flash', kind: 'chat', note: '便宜快速，512K 上下文，适合批量杂活', enabled: true },
          { id: 'agnes-3.0-flash', kind: 'chat', note: '新一代 flash 模型', enabled: true },
          { id: 'agnes-image-2.1-flash', kind: 'image', note: '文生图 / 图片编辑', enabled: true },
          { id: 'agnes-video-2.5-flash', kind: 'video', note: '文生视频 / 图生视频', enabled: true },
        ],
      });
    } else if (/bigmodel\.cn|z\.ai/.test(base)) {
      found.push({
        id: 'zhipu', name: '智谱 GLM', protocol: 'openai', baseUrl: base, apiKey: key, source: f,
        models: [{ id: env.DEFAULT_MODEL || 'glm-5.3', kind: 'chat', note: '国产编程模型，中文好', enabled: true }],
      });
    } else {
      found.push({
        id: 'local-' + f.replace(/\W+/g, '-'), name: f.replace(/\.plist$/, ''), protocol: 'openai', baseUrl: base, apiKey: key, source: f,
        models: env.DEFAULT_MODEL ? [{ id: env.DEFAULT_MODEL, kind: guessKind(env.DEFAULT_MODEL), note: '', enabled: true }] : [],
      });
    }
  }
  return found;
}

module.exports = { DEFAULT_HELPERS, AGENTS, BUILTIN_EXTENSIONS, extensionServers, ensureZcodeShim, helpersFile, loadHelpers, saveHelpers, chatModels, imageModels, videoModels, findModel, guessKind, detectLocalProviders, customAgentProblems, CUSTOM_PLACEHOLDER, CUSTOM_NPM_NAME };
