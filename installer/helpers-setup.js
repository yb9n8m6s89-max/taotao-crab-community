'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PROVIDER_PRESETS, testNativeProvider } = require('../src/helpers/providers');
const { installNode } = require('../src/node-installer');
const { runSetupCommand } = require('../src/setup-process');
const { resolveChromeClaudeBin } = require('../src/netguard-browser');

const PRESET_IDS_DOMESTIC = Object.freeze([
  'zhipu-cn',
  'deepseek',
  'moonshot-cn',
  'kimi-code-cn',
  'minimax-cn-subscription',
  'aliyun-coding-cn',
]);

const DOMESTIC_LABELS = Object.freeze({
  'zhipu-cn': {
    shortTitle: '智谱 GLM Coding Plan（推荐省额度）',
    badge: 'GLM-5.3-Flash / 包月省额度',
    keyPlaceholder: '填入智谱 API Key（控制台一键复制）',
  },
  deepseek: {
    shortTitle: 'DeepSeek 官方（超高性价比）',
    badge: 'deepseek-flash / 按量超便宜',
    keyPlaceholder: '填入 DeepSeek API Key（sk-...）',
  },
  'moonshot-cn': {
    shortTitle: 'Kimi 开放平台（长文本强）',
    badge: 'kimi-k3 / 国内直连',
    keyPlaceholder: '填入 Moonshot / Kimi API Key',
  },
  'kimi-code-cn': {
    shortTitle: 'Kimi Code 编程订阅',
    badge: 'k3.1-pro / Coding 订阅',
    keyPlaceholder: '填入 Kimi Code 专用 Key',
  },
  'minimax-cn-subscription': {
    shortTitle: 'MiniMax M Plan 编程订阅',
    badge: 'MiniMax-M3.1-Flash / 包月',
    keyPlaceholder: '填入 MiniMax 订阅 Key',
  },
  'aliyun-coding-cn': {
    shortTitle: '阿里云百炼 Coding Plan',
    badge: 'qwen3.7-plus / 包月编程',
    keyPlaceholder: '填入百炼 Coding Plan Key',
  },
});

const DOMESTIC_MODEL_PRESETS = Object.freeze(
  PRESET_IDS_DOMESTIC.map((id) => {
    const src = PROVIDER_PRESETS.find((p) => p.id === id);
    if (!src) throw new Error(`Missing domestic preset: ${id}`);
    const extra = DOMESTIC_LABELS[id] || {};
    return Object.freeze({
      id: src.id,
      vendorId: src.vendorId,
      vendorName: src.vendorName,
      name: extra.shortTitle || src.name,
      badge: extra.badge || '',
      keyPlaceholder: extra.keyPlaceholder || '填入 API Key',
      protocol: src.protocol,
      baseUrl: src.baseUrl,
      anthropicAuth: src.anthropicAuth || 'auth-token',
      quotaAdapter: src.quotaAdapter || 'unsupported',
      defaultModel: src.models?.[0]?.id || '',
      models: src.models ? src.models.map((m) => ({ ...m })) : [],
      consoleUrl: src.consoleUrl || '',
      navigationLinks: src.navigationLinks ? src.navigationLinks.map((l) => ({ ...l })) : [],
    });
  })
);

const CLI_HELPER_CATALOG = Object.freeze([
  {
    id: 'codebuddy',
    name: 'CodeBuddy CLI（腾讯编程助手）',
    desc: '内置 deepseek-v4.1-flash 等国产主力模型，专门帮 Claude 分担重活省额度',
    pkg: '@tencent-ai/codebuddy-code',
    defaultSelected: true,
    defaultModel: 'deepseek-v4.1-flash',
    loginCmd: 'codebuddy',
  },
  {
    id: 'mcp',
    name: '内置扩展（电脑控制 / Mac 自动化 / 浏览器控制）',
    desc: '包含 @playwright/mcp、电脑操控、Mac 自动化，装好即用',
    pkgs: ['computer-use-mcp@1.8.0', '@steipete/macos-automator-mcp@0.4.7', '@playwright/mcp@0.0.83'],
    defaultSelected: true,
  },
  {
    id: 'codex',
    name: 'Codex CLI（OpenAI 编程与绘图助手）',
    desc: '需要 ChatGPT 账号，安装后可全自动帮主窗口执行代码任务',
    pkg: '@openai/codex',
    defaultSelected: false,
    defaultModel: 'gpt-5.6-luna',
    loginCmd: 'codex login',
  },
  {
    id: 'zcode',
    name: 'ZCode（智谱 GLM 桌面协同助手）',
    desc: '搭配 ZCode 桌面版使用 GLM Coding 套餐',
    defaultSelected: false,
    defaultModel: 'GLM-5.3-Flash',
  },
]);

function buildHelpersConfig({ domesticEntries = [], enabledClis = ['codebuddy'] } = {}) {
  const providers = [];
  let firstChatModel = '';
  for (const entry of domesticEntries) {
    const apiKey = String(entry?.apiKey || '').trim();
    if (!apiKey) continue;
    const preset = DOMESTIC_MODEL_PRESETS.find((p) => p.id === entry.id);
    if (!preset) continue;
    const modelId = String(entry.model || preset.defaultModel || '').trim();
    if (!modelId) continue;
    if (!firstChatModel) firstChatModel = modelId;
    providers.push({
      id: `${preset.id}-${providers.length + 1}`,
      presetId: preset.id,
      vendorId: preset.vendorId,
      name: preset.vendorName,
      protocol: 'anthropic',
      baseUrl: preset.baseUrl,
      apiKey,
      anthropicAuth: preset.anthropicAuth,
      quotaAdapter: preset.quotaAdapter,
      region: 'cn',
      models: [{ id: modelId, kind: 'chat', enabled: true }],
    });
  }

  const cliSet = new Set(Array.isArray(enabledClis) ? enabledClis : []);
  return {
    enabled: true,
    providers,
    agents: {
      'claude-window': {
        enabled: providers.length > 0,
        model: firstChatModel,
        note: '',
      },
      zcode: { enabled: cliSet.has('zcode'), model: 'GLM-5.3-Flash', note: '' },
      codebuddy: { enabled: cliSet.has('codebuddy'), model: 'deepseek-v4.1-flash', note: '' },
      codex: { enabled: cliSet.has('codex'), model: 'gpt-5.6-luna', note: '' },
      cursor: { enabled: false, model: 'cursor-grok-4.6-high-fast', note: '' },
      gemini: { enabled: false, model: '', note: '' },
      dsh: { enabled: false, model: 'deepseek-flash', note: '' },
      agy: { enabled: false, model: '', note: '' },
    },
    customAgents: [],
    extensions: { computer: true, mac: true, browser: true, glm: true },
    officialMcp: [],
    customMcp: [],
  };
}

function buildDesktopConfig({ homeDir, remoteConfig = null } = {}) {
  const cfg = {
    theme: 'system',
    language: 'zh',
    model: '',
    effort: '',
    permissionMode: 'bypassPermissions',
    remoteSafeMode: false,
    claudePath: path.join(homeDir, '.config/claude-netguard/claude-taotao'),
    workspaces: [],
    currentWorkspace: homeDir,
    titles: {},
    pinned: [],
    notify: true,
    fontSize: 13,
    sidebarWidth: 266,
    sidebarAllWorkspaces: false,
    appendSystemPrompt: '',
    userName: '',
    openingEnabled: true,
    openingPrompt: '回答问题简短回答，用大白话回答我！只说重点，我如果追问了再详细告诉我。',
    delegationAutoOpen: true,
    delegationAutoArchive: false,
    delegationArchives: [],
    delegationMode: 'eager',
    hotkey: 'Alt+Space',
    schedules: [],
    openAtLogin: false,
    setupAutoInstalled: true,
    disableCliUpdates: true,
    officialSafeMode: true,
    claudeWindowAllowOfficial: false,
    remoteAllowModelSwitch: true,
    onboardingDone: true,
    sidebarMoreOpen: true,
  };
  if (remoteConfig && remoteConfig.enabled && remoteConfig.url && remoteConfig.token) {
    cfg.remote = {
      enabled: true,
      url: String(remoteConfig.url),
      token: String(remoteConfig.token),
    };
  }
  return cfg;
}

async function testDomesticProvider({ presetId, apiKey, model } = {}) {
  const preset = DOMESTIC_MODEL_PRESETS.find((p) => p.id === presetId);
  if (!preset) throw new Error('未找到该国产模型预设');
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('请先输入 API Key');
  const targetModel = String(model || preset.defaultModel || '').trim();
  return testNativeProvider({
    protocol: 'anthropic',
    baseUrl: preset.baseUrl,
    apiKey: key,
    model: targetModel,
    anthropicAuth: preset.anthropicAuth,
    kind: 'chat',
  });
}

function resolveAvailableNode(dataDir, homeDir) {
  const candidates = [
    path.join(dataDir, 'tools/node/bin/node'),
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
    path.join(homeDir, '.local/bin/node'),
  ];
  for (const bin of candidates) {
    if (fs.existsSync(bin)) {
      const binDir = path.dirname(bin);
      const npm = path.join(binDir, 'npm');
      if (fs.existsSync(npm)) return { node: bin, npm, binDir };
    }
  }
  return null;
}

async function installSelectedClis({ dataDir, homeDir, selectedClis = ['codebuddy', 'mcp'], onLog = () => {} } = {}) {
  const toolsDir = path.join(dataDir, 'tools');
  const npmPrefix = path.join(toolsDir, 'npm');
  const mcpDir = path.join(toolsDir, 'mcp-servers');
  fs.mkdirSync(npmPrefix, { recursive: true });
  fs.mkdirSync(mcpDir, { recursive: true });

  let nodeInfo = resolveAvailableNode(dataDir, homeDir);
  if (!nodeInfo) {
    onLog('正在安装内置 Node.js 运行环境…');
    await installNode({ toolsDir, onLog });
    nodeInfo = resolveAvailableNode(dataDir, homeDir);
  }
  if (!nodeInfo) {
    throw new Error('Node.js 安装后未找到 npm，无法继续安装 CLI 工具');
  }

  const baseEnv = {
    ...process.env,
    PATH: [path.join(npmPrefix, 'bin'), nodeInfo.binDir, '/opt/homebrew/bin', '/usr/local/bin', process.env.PATH || ''].join(':'),
    npm_config_cache: path.join(toolsDir, 'npm-cache'),
  };

  const results = {};
  const npmPkgs = [];
  if (selectedClis.includes('codebuddy')) npmPkgs.push('@tencent-ai/codebuddy-code');
  if (selectedClis.includes('codex')) npmPkgs.push('@openai/codex');

  for (const pkg of npmPkgs) {
    onLog(`正在安装 ${pkg}…`);
    const r = await runSetupCommand(nodeInfo.npm, ['install', '-g', '--prefix', npmPrefix, '--no-fund', '--no-audit', pkg], {
      env: baseEnv,
      onLog,
    });
    results[pkg] = r.code === 0 && !r.timedOut ? { ok: true } : { ok: false, error: r.timedOut ? '超时' : r.out };
  }

  if (selectedClis.includes('mcp')) {
    if (!fs.existsSync(path.join(mcpDir, 'package.json'))) {
      fs.writeFileSync(path.join(mcpDir, 'package.json'), '{"name":"claude-desktop-mcp","private":true}\n');
    }
    const mcpPkgs = ['computer-use-mcp@1.8.0', '@steipete/macos-automator-mcp@0.4.7', '@playwright/mcp@0.0.83'];
    onLog('正在安装扩展插件（浏览器控制 / Mac 自动化 / 电脑控制）…');
    const r = await runSetupCommand(nodeInfo.npm, ['install', '--no-fund', '--no-audit', ...mcpPkgs], {
      env: baseEnv,
      cwd: mcpDir,
      onLog,
    });
    results.mcp = r.code === 0 && !r.timedOut ? { ok: true } : { ok: false, error: r.timedOut ? '超时' : r.out };
  }

  // Symlink installed npm CLIs into ~/.local/bin so terminal also finds `codebuddy` / `codex`
  const localBinDir = path.join(homeDir, '.local/bin');
  fs.mkdirSync(localBinDir, { recursive: true });
  for (const cliName of ['codebuddy', 'codex']) {
    const src = path.join(npmPrefix, 'bin', cliName);
    const dst = path.join(localBinDir, cliName);
    if (fs.existsSync(src)) {
      try { fs.rmSync(dst, { force: true }); } catch {}
      fs.symlinkSync(src, dst);
    }
  }

  return { ok: true, results, chromeAvailable: Boolean(resolveChromeClaudeBin(homeDir)) };
}

module.exports = {
  DOMESTIC_MODEL_PRESETS,
  CLI_HELPER_CATALOG,
  buildHelpersConfig,
  buildDesktopConfig,
  testDomesticProvider,
  installSelectedClis,
};
