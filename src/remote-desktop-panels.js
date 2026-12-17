'use strict';
const path = require('node:path');

const BUILTIN_AGENTS = [
  { id: 'claude-window', name: 'Claude 窗口', token: 'Claude窗口', desc: '新建真实 Claude 对话，由所选模型在同一工作区干活；固定自动编辑、命令先问，最多两个，结果回到主对话。', fallbackModels: [] },
  { id: 'zcode', name: 'ZCode', token: 'ZCode', desc: '智谱 GLM 编程套餐。GLM-5.3-Flash 便宜快速，GLM-5.3 更强更贵，Claude 按难度自动选。', fallbackModels: ['GLM-5.3-Flash', 'GLM-5.3'] },
  { id: 'codebuddy', name: 'CodeBuddy', token: 'CodeBuddy', desc: '腾讯 CodeBuddy，可选 gpt-5.6-luna、GLM、Kimi、DeepSeek 等模型。', fallbackModels: ['fast-model', 'gpt-5.6-luna', 'glm-5.3-flash', 'deepseek-v4.1-flash', 'kimi-k3'] },
  { id: 'codex', name: 'Codex', token: 'Codex', desc: 'OpenAI 的编程助手，用你的 ChatGPT 订阅（如 gpt-5.6-luna）。', fallbackModels: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-5.6-luna', 'gpt-5.4'] },
  { id: 'cursor', name: 'Cursor Agent', token: 'Cursor', desc: 'Cursor 的命令行助手，用你的 Cursor 账号。', fallbackModels: [] },
  { id: 'gemini', name: 'Gemini CLI', token: 'Gemini', desc: 'Google 的命令行助手。', fallbackModels: [] },
  { id: 'dsh', name: 'DeepSeek Harness（dsh）', token: 'DeepSeek', desc: 'DeepSeek 官方 dsh。注意：可写模式不会把写入限制在工作区里；只读派活安全。', fallbackModels: ['deepseek-flash'] },
  { id: 'agy', name: 'Antigravity CLI', token: 'Antigravity', desc: 'Google Antigravity 命令行助手（agy），支持 Gemini / Claude 多模型与自动执行。', fallbackModels: ['gemini-4-neon-high', 'gemini-4-carbon-medium', 'gemini-4-hydrogen-high', 'claude-sonnet-5-5-high', 'claude-opus-5-5-high'] },
];

const AGENT_IDS = new Set(BUILTIN_AGENTS.map((a) => a.id));
const BUILTIN_EXT_IDS = new Set(['window', 'computer', 'mac', 'browser']);
const ALLOWED_SETTINGS_KEYS = new Set([
  'officialSafeMode',
  'remoteSafeMode',
  'remoteAllowModelSwitch',
  'openingEnabled',
  'openingPrompt',
  'userName',
  'notify',
  'sidebarAllWorkspaces',
  'language',
  'delegationMode',
]);

function createRemoteDesktopPanels(deps) {
  const {
    helpersStore,
    providerUsable,
    officialMcp,
    expertLibrary,
    readAgentActivity,
    remoteManagement,
    webChats,
    getConfig,
    saveConfigPatch,
    detectAgents,
    getAgentModels,
    getChatgptSnapshot,
    getSnapshot,
    getNetguard,
    getCliVersion,
    getAppVersion,
    onHelpersChanged = () => {},
    onLibraryChanged = () => {},
    onConfigChanged = () => {},
    dataDir,
    now = () => Date.now(),
  } = deps;

  let cachedAgentsAt = 0;
  let cachedAgentPaths = null;
  const cachedAgentModels = new Map();
  const inflightModels = new Map();

  async function resolveAgentPaths(refresh = false) {
    if (!refresh && cachedAgentPaths && now() - cachedAgentsAt < 60000) return cachedAgentPaths;
    const detected = (await detectAgents?.()) || {};
    cachedAgentPaths = detected;
    cachedAgentsAt = now();
    return detected;
  }

  async function resolveModels(id, refresh = false) {
    const hit = cachedAgentModels.get(id);
    if (!refresh && hit && now() - hit.at < 300000) return hit.list;
    const fallback = (BUILTIN_AGENTS.find((a) => a.id === id)?.fallbackModels || []).map((mid) => ({ id: mid }));
    if (typeof getAgentModels !== 'function') return fallback;

    let fetchPromise = inflightModels.get(id);
    if (!fetchPromise) {
      fetchPromise = Promise.resolve()
        .then(() => getAgentModels(id))
        .then((list) => {
          if (Array.isArray(list)) {
            const clean = list
              .filter((m) => m && typeof m.id === 'string' && m.id)
              .map((m) => ({ id: m.id, ...(m.label ? { label: String(m.label) } : {}) }));
            cachedAgentModels.set(id, { at: now(), list: clean });
            return clean;
          }
          return null;
        })
        .catch(() => null)
        .finally(() => {
          if (inflightModels.get(id) === fetchPromise) inflightModels.delete(id);
        });
      inflightModels.set(id, fetchPromise);
    }

    let timer;
    try {
      const quick = await Promise.race([
        fetchPromise,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve('__timeout__'), refresh ? 3000 : 1200);
          timer.unref?.();
        }),
      ]);
      if (Array.isArray(quick) && quick.length) return quick;
    } finally {
      if (timer) clearTimeout(timer);
    }
    return hit?.list?.length ? hit.list : fallback;
  }

  function sanitizeCollab(h, cfg, agentPaths, modelsByAgent, chatgpt) {
    const agents = BUILTIN_AGENTS.map((meta) => {
      const entry = (h.agents && h.agents[meta.id]) || {};
      const installed = !!(agentPaths && agentPaths[meta.id]);
      const rawModels = modelsByAgent.get(meta.id) || [];
      const fallback = meta.fallbackModels.map((id) => ({ id }));
      return {
        id: meta.id,
        name: meta.name,
        token: meta.token,
        desc: meta.desc,
        enabled: entry.enabled === true,
        model: typeof entry.model === 'string' ? entry.model : '',
        installed,
        availableModels: rawModels.length ? rawModels : fallback,
      };
    });
    const customAgents = (h.customAgents || []).map((c) => ({
      id: c.id,
      name: c.name,
      token: String(c.name || '').replace(/\s+/g, ''),
      enabled: c.enabled !== false,
      commandBase: c.command ? path.basename(String(c.command)) : '',
      model: typeof c.model === 'string' ? c.model : '',
      models: Array.isArray(c.models) ? c.models.slice(0, 50) : [],
      output: c.output || 'text',
      timeoutMin: Number(c.timeoutMin) || 30,
    }));
    const providers = (h.providers || []).map((p) => ({
      id: p.id,
      name: p.name || p.id,
      enabled: p.enabled !== false,
      protocol: p.protocol || 'openai',
      usable: !!providerUsable(p),
      hasKey: typeof p.apiKey === 'string' && p.apiKey.length > 0,
      models: (p.models || []).map((m) => ({
        id: m.id,
        kind: m.kind || 'chat',
        note: typeof m.note === 'string' ? m.note : '',
        enabled: m.enabled !== false,
      })),
    }));
    const chatgptSafe = {
      connected: !!(chatgpt && (chatgpt.connected || (Array.isArray(chatgpt.models) && chatgpt.models.length))),
      models: Array.isArray(chatgpt?.models)
        ? chatgpt.models.map((m) => ({ id: m.id, name: m.name || m.id }))
        : [],
    };
    return {
      enabled: h.enabled !== false,
      delegationMode: cfg.delegationMode || 'eager',
      claudeWindowAllowOfficial: cfg.claudeWindowAllowOfficial !== false,
      agents,
      customAgents,
      providers,
      chatgpt: chatgptSafe,
    };
  }

  async function buildCollab(refresh = false) {
    const h = helpersStore.loadHelpers();
    const cfg = getConfig();
    const agentPaths = await resolveAgentPaths(refresh);
    const modelsByAgent = new Map();
    await Promise.all(
      BUILTIN_AGENTS.map(async (meta) => {
        const installed = !!(agentPaths && agentPaths[meta.id]);
        if (installed || meta.id === 'claude-window') {
          modelsByAgent.set(meta.id, await resolveModels(meta.id, refresh));
        } else {
          modelsByAgent.set(meta.id, meta.fallbackModels.map((id) => ({ id })));
        }
      })
    );
    const chatgpt = getChatgptSnapshot ? getChatgptSnapshot() : null;
    return sanitizeCollab(h, cfg, agentPaths, modelsByAgent, chatgpt);
  }

  function sanitizeExtensions(h) {
    const ext = h.extensions || {};
    const official = (officialMcp?.listOfficialMcp ? officialMcp.listOfficialMcp(h) : []).map((item) => ({
      providerId: item.providerId,
      providerName: item.providerName,
      serviceId: item.serviceId,
      name: item.name,
      desc: item.desc,
      notice: item.notice || '',
      type: item.type || 'http',
      enabled: item.enabled === true,
      needsKey: item.needsKey === true,
      requiresCode: item.requiresCode === true,
      mcpCode: item.mcpCode || '',
    }));
    const customMcp = (h.customMcp || []).map((c) => ({
      id: c.id,
      name: c.name || c.id,
      type: c.type || 'stdio',
      enabled: c.enabled !== false,
    }));
    return {
      extensions: {
        window: !!(ext.window ?? ext.computer),
        computer: !!ext.computer,
        mac: !!ext.mac,
        browser: !!ext.browser,
      },
      officialMcp: official,
      customMcp,
    };
  }

  function sanitizeSettings() {
    const cfg = getConfig() || {};
    const h = helpersStore.loadHelpers();
    return {
      officialSafeMode: cfg.officialSafeMode !== false,
      remoteSafeMode: !!cfg.remoteSafeMode,
      remoteAllowModelSwitch: cfg.remoteAllowModelSwitch !== false,
      openingEnabled: !!cfg.openingEnabled,
      openingPrompt: typeof cfg.openingPrompt === 'string' ? cfg.openingPrompt : '',
      userName: typeof cfg.userName === 'string' ? cfg.userName : '',
      notify: cfg.notify !== false,
      sidebarAllWorkspaces: !!cfg.sidebarAllWorkspaces,
      language: cfg.language === 'en' ? 'en' : 'zh',
      theme: cfg.theme || 'system',
      fontSize: Number(cfg.fontSize) || 14,
      delegationMode: cfg.delegationMode || 'eager',
      helpersEnabled: h.enabled !== false,
      cliVersion: (getCliVersion && getCliVersion()) || '',
      appVersion: (getAppVersion && getAppVersion()) || '',
      netguard: (getNetguard && getNetguard()) || null,
    };
  }

  async function handle(msg) {
    const action = msg && typeof msg.action === 'string' ? msg.action : '';
    const payload = msg && msg.payload && typeof msg.payload === 'object' && !Array.isArray(msg.payload) ? msg.payload : {};

    if (action === 'collab.get') {
      return buildCollab(payload.refresh === true);
    }

    if (action === 'collab.update') {
      const op = payload.op;
      if (op === 'setDelegationMode') {
        if (!['eager', 'balanced'].includes(payload.mode)) throw new Error('派活模式只能是积极或平衡');
        await saveConfigPatch({ delegationMode: payload.mode });
        onConfigChanged();
        return buildCollab(false);
      }

      const h = helpersStore.loadHelpers();
      const next = structuredClone(h);

      if (op === 'setEnabled') {
        if (typeof payload.enabled !== 'boolean') throw new Error('启用参数无效');
        next.enabled = payload.enabled;
      } else if (op === 'setAgent') {
        const id = String(payload.id || '');
        if (!AGENT_IDS.has(id)) throw new Error('未知内置助手：' + id);
        next.agents = next.agents || {};
        const cur = next.agents[id] || { enabled: false, model: '', note: '' };
        const updated = { ...cur };
        if (payload.enabled !== undefined) {
          if (typeof payload.enabled !== 'boolean') throw new Error('助手开关参数无效');
          updated.enabled = payload.enabled;
        }
        if (payload.model !== undefined) {
          if (typeof payload.model !== 'string' || payload.model.length > 120 || /[\r\n\0]/.test(payload.model)) {
            throw new Error('模型名称无效');
          }
          updated.model = payload.model.trim();
        }
        next.agents[id] = updated;
      } else if (op === 'setCustomAgent') {
        const id = String(payload.id || '');
        const idx = (next.customAgents || []).findIndex((a) => a && a.id === id);
        if (idx < 0) throw new Error('找不到该自定义助手');
        const cur = next.customAgents[idx];
        const updated = { ...cur };
        if (payload.enabled !== undefined) {
          if (typeof payload.enabled !== 'boolean') throw new Error('自定义助手开关无效');
          updated.enabled = payload.enabled;
        }
        if (payload.model !== undefined) {
          if (typeof payload.model !== 'string' || payload.model.length > 120 || /[\r\n\0]/.test(payload.model)) {
            throw new Error('模型名称无效');
          }
          updated.model = payload.model.trim();
        }
        next.customAgents[idx] = updated;
      } else if (op === 'setProvider') {
        const id = String(payload.id || '');
        const p = (next.providers || []).find((x) => x && x.id === id);
        if (!p) throw new Error('找不到该模型服务');
        if (typeof payload.enabled !== 'boolean') throw new Error('服务商开关无效');
        p.enabled = payload.enabled;
      } else if (op === 'setModel') {
        const providerId = String(payload.providerId || '');
        const modelId = String(payload.modelId || '');
        const p = (next.providers || []).find((x) => x && x.id === providerId);
        const m = p && (p.models || []).find((x) => x && x.id === modelId);
        if (!m) throw new Error('找不到该模型');
        if (typeof payload.enabled !== 'boolean') throw new Error('模型开关无效');
        m.enabled = payload.enabled;
      } else {
        throw new Error('不支持的协作中心操作');
      }

      helpersStore.saveHelpers(next);
      onHelpersChanged();
      return buildCollab(false);
    }

    if (action === 'extensions.get') {
      return sanitizeExtensions(helpersStore.loadHelpers());
    }

    if (action === 'extensions.set') {
      const kind = payload.kind;
      const enabled = payload.enabled;
      if (typeof enabled !== 'boolean') throw new Error('扩展开关参数无效');
      const h = helpersStore.loadHelpers();
      const next = structuredClone(h);

      if (kind === 'builtin') {
        const key = String(payload.key || '');
        if (!BUILTIN_EXT_IDS.has(key)) throw new Error('未知内置扩展：' + key);
        const prev = next.extensions || {};
        next.extensions = {
          ...prev,
          window: prev.window ?? !!prev.computer,
          [key]: enabled,
        };
      } else if (kind === 'officialMcp') {
        const providerId = String(payload.providerId || '');
        const serviceId = String(payload.serviceId || '');
        if (!providerId || !serviceId) throw new Error('官方 MCP 参数无效');
        const list = Array.isArray(next.officialMcp) ? next.officialMcp.slice() : [];
        const idx = list.findIndex((b) => b.providerId === providerId && b.serviceId === serviceId);
        if (idx >= 0) {
          list[idx] = { ...list[idx], enabled };
        } else {
          list.push({ providerId, serviceId, enabled });
        }
        next.officialMcp = list;
      } else if (kind === 'customMcp') {
        const id = String(payload.id || '');
        const item = (next.customMcp || []).find((c) => c && c.id === id);
        if (!item) throw new Error('找不到该自定义 MCP');
        item.enabled = enabled;
      } else {
        throw new Error('不支持的扩展类型');
      }

      helpersStore.saveHelpers(next);
      onHelpersChanged();
      return sanitizeExtensions(helpersStore.loadHelpers());
    }

    if (action === 'library.get') {
      const lib = await expertLibrary();
      return { items: lib.list() };
    }

    if (action === 'library.toggle') {
      const id = String(payload.id || '');
      const enabled = payload.enabled;
      if (!id || typeof enabled !== 'boolean') throw new Error('专家或技能参数无效');
      const lib = await expertLibrary();
      const items = lib.set(id, enabled);
      onLibraryChanged();
      return { items };
    }

    if (action === 'workstatus.get') {
      const snap = (getSnapshot && getSnapshot()) || { convs: [] };
      const jobs = (readAgentActivity ? readAgentActivity(dataDir) : []).slice(0, 20);
      const schedules = remoteManagement ? remoteManagement.schedules() : [];
      return {
        convs: Array.isArray(snap.convs) ? snap.convs : [],
        agentJobs: jobs,
        schedules: Array.isArray(schedules) ? schedules : [],
        netguard: (getNetguard && getNetguard()) || null,
      };
    }

    if (action === 'webchats.list') {
      const list = webChats ? webChats.list() : [];
      return {
        items: (Array.isArray(list) ? list : []).map((item) => ({
          id: item.id,
          name: item.name,
          url: item.url,
          region: item.region,
          logo: item.logo || '',
          note: item.note || '',
        })),
      };
    }

    if (action === 'settings.get') {
      return sanitizeSettings();
    }

    if (action === 'settings.set') {
      const patch = {};
      for (const [k, v] of Object.entries(payload)) {
        if (!ALLOWED_SETTINGS_KEYS.has(k)) continue;
        if (['officialSafeMode', 'remoteSafeMode', 'remoteAllowModelSwitch', 'openingEnabled', 'notify', 'sidebarAllWorkspaces'].includes(k)) {
          if (typeof v !== 'boolean') throw new Error(`设置 ${k} 需要布尔值`);
          patch[k] = v;
        } else if (k === 'openingPrompt') {
          if (typeof v !== 'string' || v.length > 2000) throw new Error('开场提示词过长');
          patch.openingPrompt = v;
        } else if (k === 'userName') {
          if (typeof v !== 'string' || v.length > 40 || /[\r\n\0]/.test(v)) throw new Error('称呼格式无效');
          patch.userName = v.trim();
        } else if (k === 'language') {
          if (!['zh', 'en'].includes(v)) throw new Error('不支持的界面语言');
          patch.language = v;
        } else if (k === 'delegationMode') {
          if (!['eager', 'balanced'].includes(v)) throw new Error('派活模式只能是积极或平衡');
          patch.delegationMode = v;
        }
      }
      if (Object.keys(patch).length) {
        await saveConfigPatch(patch);
        onConfigChanged(patch);
      }
      return sanitizeSettings();
    }

    throw new Error('未知桌面面板操作：' + action);
  }

  return { handle };
}

module.exports = { createRemoteDesktopPanels, BUILTIN_AGENTS };
