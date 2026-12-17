'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRemoteDesktopPanels } = require('../src/remote-desktop-panels');

function makeFixture() {
  let helpers = {
    enabled: true,
    agents: {
      'claude-window': { enabled: true, model: 'ext:deepseek/deepseek-chat', note: '' },
      zcode: { enabled: true, model: 'GLM-5.3-Flash', note: '' },
      codebuddy: { enabled: false, model: '', note: '' },
      codex: { enabled: true, model: 'gpt-5.6-luna', note: '' },
      cursor: { enabled: false, model: 'cursor-grok-4.6-high-fast', note: '' },
      gemini: { enabled: false, model: '', note: '' },
      dsh: { enabled: true, model: 'deepseek-flash', note: '' },
      agy: { enabled: true, model: 'gemini-4-neon-high', note: '' },
    },
    customAgents: [
      {
        id: 'custom-11111111-2222-3333-4444-555555555555',
        enabled: true,
        name: 'MyCLI',
        command: '/usr/local/bin/my-cli',
        args: ['{task}'],
        timeoutMin: 20,
        env: { SECRET_HEADER_SHOULD_STAY_LOCAL: 'super-secret-env-value' },
        models: ['m1'],
      },
    ],
    providers: [
      {
        id: 'deepseek',
        name: 'DeepSeek',
        enabled: true,
        protocol: 'openai',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-SECRET-DEEPSEEK-KEY-12345',
        quotaApiKey: 'sk-SECRET-QUOTA-67890',
        balanceAuth: 'Bearer-SECRET-BALANCE',
        headers: { Authorization: 'Bearer-SECRET-HEADER' },
        models: [
          { id: 'deepseek-v4-pro', kind: 'chat', note: 'Pro', enabled: true },
          { id: 'deepseek-chat', kind: 'chat', note: 'Chat', enabled: false },
        ],
      },
    ],
    extensions: { window: true, computer: true, mac: true, browser: false },
    officialMcp: [{ providerId: 'deepseek', serviceId: 'glm-search', enabled: true, apiKey: 'sk-OFFICIAL-MCP-SECRET' }],
    customMcp: [{ id: 'custom_mcp_1', name: 'Local Docs', type: 'stdio', command: 'node', args: ['s.js'], env: { API_TOKEN: 'mcp-secret' }, enabled: true }],
  };
  let config = {
    officialSafeMode: true,
    remoteSafeMode: false,
    openingEnabled: true,
    openingPrompt: '简短回答',
    userName: '桃桃',
    notify: true,
    sidebarAllWorkspaces: false,
    language: 'zh',
    theme: 'dark',
    fontSize: 14,
    delegationMode: 'eager',
    claudeWindowAllowOfficial: false,
    remote: { enabled: true, token: 'SUPER-SECRET-REMOTE-TOKEN', url: 'wss://example/ws' },
  };
  let libItems = [
    { id: 'skill-1', kind: 'skill', title: '代码审查', category: '开发', description: '检查 bug', status: 'enabled' },
  ];
  let helpersChangedCount = 0;
  let libraryChangedCount = 0;
  let configChangedCount = 0;

  const panels = createRemoteDesktopPanels({
    helpersStore: {
      loadHelpers: () => helpers,
      saveHelpers: (next) => { helpers = structuredClone(next); },
    },
    providerUsable: (p) => !!(p && p.baseUrl && p.apiKey),
    officialMcp: {
      listOfficialMcp: (h) => (h.officialMcp || []).map((b) => ({
        providerId: b.providerId,
        providerName: 'DeepSeek',
        serviceId: b.serviceId,
        name: '联网搜索',
        desc: '搜索',
        type: 'http',
        enabled: !!b.enabled,
        needsKey: false,
      })),
    },
    expertLibrary: async () => ({
      list: () => libItems,
      set: (id, enabled) => {
        libItems = libItems.map((it) => (it.id === id ? { ...it, status: enabled ? 'enabled' : 'disabled' } : it));
        return libItems;
      },
    }),
    readAgentActivity: () => [{ key: 'j1', name: 'Codex', agent: 'codex', running: false, exitCode: 0, lastAt: 1000, durationSec: 12 }],
    remoteManagement: { schedules: () => [{ id: 's1', name: '晨报', enabled: true }] },
    webChats: { list: () => [{ id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com', region: 'intl', logo: 'openai', note: 'ChatGPT' }] },
    getConfig: () => config,
    saveConfigPatch: async (patch) => { config = { ...config, ...patch }; return config; },
    detectAgents: async () => ({ agy: '/Users/fixture/.local/bin/agy', codex: '/usr/local/bin/codex', dsh: '/Users/fixture/.local/bin/dsh', zcode: '/app/zcode', 'claude-window': '/app/claude' }),
    getAgentModels: async (id) => (id === 'agy' ? [{ id: 'gemini-4-neon-high', label: 'Neon' }] : []),
    getChatgptSnapshot: () => ({ connected: true, models: [{ id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' }] }),
    getSnapshot: () => ({ convs: [{ key: 'c1', title: '当前对话', cwd: '/ws', running: false }] }),
    getNetguard: () => ({ status: 'OPEN', exitIp: '192.0.2.9', colo: 'LAX', loc: 'US' }),
    getCliVersion: () => '2.1.330',
    getAppVersion: () => '0.1.0',
    onHelpersChanged: () => { helpersChangedCount++; },
    onLibraryChanged: () => { libraryChangedCount++; },
    onConfigChanged: () => { configChangedCount++; },
    dataDir: '/tmp',
  });

  return {
    panels,
    getHelpers: () => helpers,
    getConfig: () => config,
    counts: () => ({ helpersChangedCount, libraryChangedCount, configChangedCount }),
  };
}

test('collab.get returns all agents including agy and NEVER leaks secrets', async () => {
  const fx = makeFixture();
  const res = await fx.panels.handle({ action: 'collab.get', payload: {} });
  const serialized = JSON.stringify(res);
  assert.ok(!serialized.includes('sk-SECRET'));
  assert.ok(!serialized.includes('Bearer-SECRET'));
  assert.ok(!serialized.includes('super-secret-env-value'));
  assert.ok(!serialized.includes('SUPER-SECRET-REMOTE-TOKEN'));
  assert.ok(res.agents.some((a) => a.id === 'agy' && a.installed === true && a.enabled === true));
  assert.equal(res.customAgents[0].commandBase, 'my-cli');
  assert.equal(res.customAgents[0].env, undefined);
  assert.equal(res.providers[0].apiKey, undefined);
});

test('collab.update mutates flags & models without clobbering disk secrets', async () => {
  const fx = makeFixture();
  await fx.panels.handle({ action: 'collab.update', payload: { op: 'setAgent', id: 'agy', model: 'claude-sonnet-5-5-high', enabled: false } });
  assert.equal(fx.getHelpers().agents.agy.model, 'claude-sonnet-5-5-high');
  assert.equal(fx.getHelpers().agents.agy.enabled, false);
  assert.equal(fx.getHelpers().providers[0].apiKey, 'sk-SECRET-DEEPSEEK-KEY-12345');
  assert.equal(fx.counts().helpersChangedCount, 1);

  await fx.panels.handle({ action: 'collab.update', payload: { op: 'setDelegationMode', mode: 'balanced' } });
  assert.equal(fx.getConfig().delegationMode, 'balanced');
  assert.equal(fx.counts().configChangedCount, 1);
});

test('extensions.get/set and library.get/toggle work and omit secrets', async () => {
  const fx = makeFixture();
  const ext = await fx.panels.handle({ action: 'extensions.set', payload: { kind: 'builtin', key: 'browser', enabled: true } });
  assert.equal(ext.extensions.browser, true);
  assert.ok(!JSON.stringify(ext).includes('sk-OFFICIAL-MCP-SECRET'));
  assert.ok(!JSON.stringify(ext).includes('mcp-secret'));

  const lib = await fx.panels.handle({ action: 'library.toggle', payload: { id: 'skill-1', enabled: false } });
  assert.equal(lib.items[0].status, 'disabled');
  assert.equal(fx.counts().libraryChangedCount, 1);
});

test('workstatus.get, webchats.list, and settings.get/set honor strict allowlists', async () => {
  const fx = makeFixture();
  const ws = await fx.panels.handle({ action: 'workstatus.get', payload: {} });
  assert.equal(ws.convs.length, 1);
  assert.equal(ws.agentJobs.length, 1);
  assert.equal(ws.schedules.length, 1);
  assert.equal(ws.netguard.exitIp, '192.0.2.9');

  const wc = await fx.panels.handle({ action: 'webchats.list', payload: {} });
  assert.equal(wc.items[0].name, 'ChatGPT');

  const st = await fx.panels.handle({
    action: 'settings.set',
    payload: { officialSafeMode: false, userName: '小桃', remote: { token: 'HACKED' }, claudePath: '/tmp/evil' },
  });
  assert.equal(st.officialSafeMode, false);
  assert.equal(st.userName, '小桃');
  assert.equal(fx.getConfig().remote.token, 'SUPER-SECRET-REMOTE-TOKEN');
  assert.equal(fx.getConfig().claudePath, undefined);
  assert.ok(!JSON.stringify(st).includes('SUPER-SECRET-REMOTE-TOKEN'));
});
