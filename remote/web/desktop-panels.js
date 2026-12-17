/* 桌面端同款功能弹窗（协作中心 / 专家技能 / 扩展 / 工作状态 / 网页聊天 / 设置） */
window.createDesktopPanels = function (host) {
  'use strict';
  const { $, h, icon, I, state, request, canSend, toast, applyTheme, applyLanguage, openSchedules, insertMention, selectConv, openConv, logout, mobileTools, demo, store } = host;
  const dialog = $('#desktop-modal');
  let modalSerial = 0;

  const tr = (key, params = {}) => {
    const k = String(key ?? '');
    return window.UII18n?.t(k, params) ?? k.replace(/\{(\w+)\}/g, (_m, p) => (Object.hasOwn(params, p) ? String(params[p]) : `{${p}}`));
  };

  function statusText(ng) {
    if (!ng) return tr('未读取到状态');
    if (ng.status !== 'OPEN') return ng.status || 'UNKNOWN';
    if (!ng.exitIp) return tr('出口地址未确认');
    const location = [ng.loc, ng.colo].filter(Boolean).join('/');
    return ng.exitIp + (location ? ' (' + location + ')' : '');
  }

  function rpc(action, payload = {}, cb) {
    if (demo) {
      setTimeout(() => cb(null, { data: demoData(action, payload) }), 60);
      return;
    }
    request('desktop_panel', { action, payload }, (error, packet) => {
      if (error) return cb(error);
      if (packet && packet.ok === false) return cb(packet.error || '操作失败');
      cb(null, packet);
    }, 20000);
  }

  // 本地演示数据，方便离线预览全套桌面面板
  let demoCollab = {
    enabled: true,
    delegationMode: 'eager',
    claudeWindowAllowOfficial: false,
    agents: [
      { id: 'claude-window', name: 'Claude 窗口', token: 'Claude窗口', desc: '当前设置仅允许使用第三方模型。', enabled: true, model: 'ext:deepseek/deepseek-chat', installed: true, availableModels: [{ id: 'ext:deepseek/deepseek-chat' }, { id: 'ext:zhipu/glm-5.3-flash' }] },
      { id: 'zcode', name: 'ZCode', token: 'ZCode', desc: '智谱 GLM 编程套餐。', enabled: true, model: 'GLM-5.3-Flash', installed: true, availableModels: [{ id: 'GLM-5.3-Flash' }, { id: 'GLM-5.3' }] },
      { id: 'codex', name: 'Codex', token: 'Codex', desc: 'OpenAI Codex CLI。', enabled: true, model: 'gpt-5.6-luna', installed: true, availableModels: [{ id: 'gpt-5.6-luna' }, { id: 'gpt-5.4' }] },
      { id: 'agy', name: 'Antigravity CLI', token: 'Antigravity', desc: 'Google Antigravity CLI (agy)。', enabled: true, model: 'gemini-4-neon-high', installed: true, availableModels: [{ id: 'gemini-4-neon-high' }, { id: 'claude-sonnet-5-5-high' }] },
      { id: 'dsh', name: 'DeepSeek Harness（dsh）', token: 'DeepSeek', desc: 'DeepSeek CLI 助手。', enabled: true, model: 'deepseek-flash', installed: true, availableModels: [{ id: 'deepseek-flash' }] },
      { id: 'cursor', name: 'Cursor Agent', token: 'Cursor', desc: 'Cursor CLI 助手。', enabled: false, model: 'cursor-grok-4.6-high-fast', installed: true, availableModels: [{ id: 'cursor-grok-4.6-high-fast' }] },
      { id: 'gemini', name: 'Gemini CLI', token: 'Gemini', desc: 'Google Gemini CLI。', enabled: false, model: '', installed: false, availableModels: [] },
    ],
    customAgents: [],
    providers: [
      { id: 'deepseek', name: 'DeepSeek', enabled: true, protocol: 'openai', usable: true, hasKey: true, models: [{ id: 'deepseek-v4-pro', kind: 'chat', enabled: true }] },
      { id: 'zhipu', name: '智谱 GLM', enabled: true, protocol: 'openai', usable: true, hasKey: true, models: [{ id: 'glm-5.3-flash', kind: 'chat', enabled: true }] },
    ],
    chatgpt: { connected: true, models: [{ id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' }] },
  };
  let demoExts = {
    extensions: { window: true, computer: true, mac: true, browser: true },
    officialMcp: [{ providerId: 'zhipu', providerName: '智谱 GLM', serviceId: 'glm-search', name: '智谱联网搜索', desc: '搜索网页与公开资料', type: 'http', enabled: true }],
    customMcp: [],
  };
  let demoLib = [
    { id: 'code-review', kind: 'skill', title: '代码审查', category: '开发', description: '检查改动和潜在风险', status: 'enabled' },
    { id: 'researcher', kind: 'expert', title: '架构顾问', category: '设计', description: '负责结构设计与方案评估', status: 'enabled' },
  ];
  let demoSettings = {
    officialSafeMode: true,
    remoteSafeMode: false,
    remoteAllowModelSwitch: true,
    openingEnabled: true,
    openingPrompt: '回答问题简短回答，用大白话回答我！只说重点，我如果追问了再详细告诉我。',
    userName: '桃桃',
    notify: true,
    sidebarAllWorkspaces: false,
    language: 'zh',
    theme: 'dark',
    fontSize: 14,
    delegationMode: 'eager',
    helpersEnabled: true,
    cliVersion: '2.1.330',
    appVersion: '0.1.0',
    netguard: { status: 'OPEN', exitIp: '203.0.113.42', colo: 'DEMO', loc: '', latencyMs: 142 },
  };

  function demoData(action, payload) {
    if (action === 'collab.get') return demoCollab;
    if (action === 'collab.update') {
      if (payload.op === 'setEnabled') demoCollab.enabled = payload.enabled;
      if (payload.op === 'setDelegationMode') demoCollab.delegationMode = payload.mode;
      if (payload.op === 'setAgent') {
        const a = demoCollab.agents.find((x) => x.id === payload.id);
        if (a) {
          if (payload.enabled !== undefined) a.enabled = payload.enabled;
          if (payload.model !== undefined) a.model = payload.model;
        }
      }
      if (payload.op === 'setProvider') {
        const p = demoCollab.providers.find((x) => x.id === payload.id);
        if (p) p.enabled = payload.enabled;
      }
      if (payload.op === 'setModel') {
        const p = demoCollab.providers.find((x) => x.id === payload.providerId);
        const m = p?.models.find((x) => x.id === payload.modelId);
        if (m) m.enabled = payload.enabled;
      }
      return demoCollab;
    }
    if (action === 'extensions.get') return demoExts;
    if (action === 'extensions.set') {
      if (payload.kind === 'builtin') demoExts.extensions[payload.key] = payload.enabled;
      if (payload.kind === 'officialMcp') {
        const o = demoExts.officialMcp.find((x) => x.providerId === payload.providerId && x.serviceId === payload.serviceId);
        if (o) o.enabled = payload.enabled;
      }
      return demoExts;
    }
    if (action === 'library.get') return { items: demoLib };
    if (action === 'library.toggle') {
      const it = demoLib.find((x) => x.id === payload.id);
      if (it) it.status = payload.enabled ? 'enabled' : 'disabled';
      return { items: demoLib };
    }
    if (action === 'workstatus.get') {
      return {
        convs: [...state.convs.values()].map((c) => ({ key: c.key, title: c.title, cwd: c.cwd, running: c.running, phase: c.phase, model: c.model })),
        agentJobs: state.agentJobs || [],
        schedules: [],
        netguard: state.netguard || demoSettings.netguard,
      };
    }
    if (action === 'webchats.list') {
      return {
        items: [
          { id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com', region: 'intl', logo: 'openai', note: 'OpenAI 官方网页端' },
          { id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com', region: 'intl', logo: 'gemini', note: 'Google Gemini' },
          { id: 'deepseek', name: 'DeepSeek', url: 'https://chat.deepseek.com', region: 'cn', logo: 'deepseek', note: '深度求索网页版' },
          { id: 'zhipu', name: '智谱清言', url: 'https://chatglm.cn', region: 'cn', logo: 'zhipu', note: '智谱 AI 网页端' },
        ],
      };
    }
    if (action === 'settings.get') return demoSettings;
    if (action === 'settings.set') {
      Object.assign(demoSettings, payload);
      return demoSettings;
    }
    return {};
  }

  function openModal(title, onRefresh) {
    const serial = ++modalSerial;
    dialog.replaceChildren();
    const headActions = h('div', { class: 'dp-head-actions' });
    if (onRefresh) {
      headActions.append(h('button', { type: 'button', class: 'dp-btn', onclick: onRefresh }, tr('刷新')));
    }
    headActions.append(h('button', { type: 'button', class: 'icon-btn', 'aria-label': () => tr('关闭'), onclick: () => dialog.close() }, icon('x')));
    const titleEl = h('h2', { text: () => tr(title) });
    const head = h('header', { class: 'dp-head' }, titleEl, headActions);
    const errorEl = h('p', { class: 'form-error dp-error', role: 'alert', hidden: true });
    const body = h('div', { class: 'dp-body' }, h('div', { class: 'dp-loading' }, h('span', { class: 'spinner' }), h('span', { text: () => tr('正在从电脑读取…') })));
    dialog.append(head, errorEl, body);
    dialog.setAttribute('tabindex', '-1');
    if (!dialog.open) dialog.showModal();
    dialog.focus({ preventScroll: true });
    return {
      serial,
      body,
      errorEl,
      alive: () => modalSerial === serial && dialog.open,
      setError: (msg) => {
        if (modalSerial !== serial) return;
        errorEl.hidden = !msg;
        errorEl.textContent = msg || '';
      },
      close: () => { if (dialog.open) dialog.close(); },
    };
  }

  function sw(on, onToggle, label = '') {
    const btn = h('button', {
      type: 'button',
      role: 'switch',
      'aria-checked': String(!!on),
      'aria-label': label || undefined,
      class: 'dp-switch' + (on ? ' on' : ''),
      onclick: () => {
        if (btn.disabled) return;
        const next = !btn.classList.contains('on');
        btn.disabled = true;
        onToggle(next, (ok) => {
          btn.disabled = false;
          if (ok) {
            btn.classList.toggle('on', next);
            btn.setAttribute('aria-checked', String(next));
          }
        });
      },
    });
    return btn;
  }

  function mentionBtn(token, label = '@Ta') {
    if (!token || !insertMention) return null;
    return h('button', {
      type: 'button',
      class: 'dp-btn subtle',
      title: `在输入框插入 @${token}`,
      onclick: () => {
        dialog.close();
        insertMention(token);
      },
    }, label);
  }

  function openCollab(forceRefresh = false) {
    const view = openModal('协作中心', () => openCollab(true));
    const paint = (data) => {
      if (!view.alive()) return;
      view.setError('');
      view.body.replaceChildren();

      const saveOp = (payload, done) => {
        view.setError('');
        rpc('collab.update', payload, (err, packet) => {
          if (err) {
            view.setError(err);
            done?.(false);
            return;
          }
          done?.(true);
          if (packet?.data) paint(packet.data);
          toast(tr('协作中心设置已同步到电脑'));
        });
      };

      // 总开关与派活策略
      const topCard = h('section', { class: 'dp-card' },
        h('div', { class: 'dp-row' },
          h('div', { class: 'dp-lbl' },
            h('b', {}, tr('启用协作中心')),
            h('span', {}, tr('允许 Claude 在需要时自动调度助手与其他模型。')),
          ),
          sw(data.enabled, (v, ok) => saveOp({ op: 'setEnabled', enabled: v }, ok), tr('启用协作中心')),
        ),
        h('div', { class: 'dp-row' },
          h('div', { class: 'dp-lbl' },
            h('b', {}, tr('自动派活积极度')),
            h('span', {}, tr('积极模式会主动拆分编程、测试和审查任务；平衡模式偏谨慎。')),
          ),
          (() => {
            const seg = h('div', { class: 'dp-seg' });
            for (const [id, lbl] of [['eager', '积极派活'], ['balanced', '平衡模式']]) {
              seg.append(h('button', {
                type: 'button',
                class: (data.delegationMode || 'eager') === id ? 'on' : '',
                onclick: () => saveOp({ op: 'setDelegationMode', mode: id }),
              }, tr(lbl)));
            }
            return seg;
          })(),
        ),
        data.claudeWindowAllowOfficial === false ? h('div', { class: 'dp-note-bar' }, icon('shield'), h('span', {}, '当前设置仅允许 Claude 窗口助手调用第三方模型。')) : null,
      );
      view.body.append(topCard);

      // 内置编程助手
      view.body.append(h('h3', { class: 'dp-sec-title' }, tr('内置 CLI 编程助手')));
      const agentsCard = h('section', { class: 'dp-card' });
      for (const ag of data.agents || []) {
        const sel = h('select', {
          class: 'dp-select',
          'aria-label': `${ag.name} 模型`,
          onchange: () => saveOp({ op: 'setAgent', id: ag.id, model: sel.value }),
        },
        h('option', { value: '', selected: !ag.model }, ag.id === 'claude-window' ? '默认（自动选择）' : '默认（助手自选）'));
        const list = Array.isArray(ag.availableModels) ? ag.availableModels.slice() : [];
        if (ag.model && !list.some((m) => m.id === ag.model)) list.unshift({ id: ag.model });
        for (const m of list) {
          sel.append(h('option', { value: m.id, selected: m.id === ag.model }, m.label && m.label !== m.id ? `${m.id} · ${m.label}` : m.id));
        }

        agentsCard.append(h('div', { class: 'dp-row' },
          h('div', { class: 'dp-lbl' },
            h('b', {},
              ag.name,
              h('span', { class: 'dp-tag ' + (ag.installed ? 'ok' : 'off') }, ag.installed ? tr('已安装') : tr('未安装')),
              ag.enabled ? h('span', { class: 'dp-tag accent' }, '@' + ag.token) : null,
            ),
            h('span', {}, ag.desc || ''),
          ),
          h('div', { class: 'dp-ctrl' },
            ag.enabled ? mentionBtn(ag.token, '@' + ag.token) : null,
            sel,
            sw(ag.enabled, (v, ok) => saveOp({ op: 'setAgent', id: ag.id, enabled: v }, ok), `启用 ${ag.name}`),
          ),
        ));
      }
      view.body.append(agentsCard);

      // 自定义 CLI 助手
      if (Array.isArray(data.customAgents) && data.customAgents.length) {
        view.body.append(h('h3', { class: 'dp-sec-title' }, tr('自定义 CLI 助手')));
        const customCard = h('section', { class: 'dp-card' });
        for (const ca of data.customAgents) {
          customCard.append(h('div', { class: 'dp-row' },
            h('div', { class: 'dp-lbl' },
              h('b', {}, ca.name, h('span', { class: 'dp-tag accent' }, '@' + ca.token)),
              h('span', {}, `${ca.commandBase || 'CLI'} · 超时 ${ca.timeoutMin} 分钟`),
            ),
            h('div', { class: 'dp-ctrl' },
              ca.enabled ? mentionBtn(ca.token, '@' + ca.token) : null,
              sw(ca.enabled, (v, ok) => saveOp({ op: 'setCustomAgent', id: ca.id, enabled: v }, ok), `启用 ${ca.name}`),
            ),
          ));
        }
        view.body.append(customCard);
      }

      // ChatGPT 会员与第三方模型服务
      view.body.append(h('h3', { class: 'dp-sec-title' }, tr('模型服务与模型（密钥仅保留在电脑本机）')));
      const provCard = h('section', { class: 'dp-card' });
      if (data.chatgpt?.connected) {
        provCard.append(h('div', { class: 'dp-row' },
          h('div', { class: 'dp-lbl' },
            h('b', {}, 'ChatGPT 会员账号', h('span', { class: 'dp-tag ok' }, '已授权')),
            h('span', {}, '可通过模型选择器直接切换为对话主模型或由 Codex 调用'),
          ),
          h('div', { class: 'dp-ctrl' },
            ...(data.chatgpt.models || []).slice(0, 4).map((m) => h('span', { class: 'dp-chip on' }, m.name || m.id)),
          ),
        ));
      }
      for (const p of data.providers || []) {
        const chips = h('div', { class: 'dp-chips' });
        for (const m of p.models || []) {
          chips.append(h('div', { class: 'dp-chip-group' },
            h('button', {
              type: 'button',
              class: 'dp-chip' + (m.enabled ? ' on' : ''),
              title: '点击启用/停用该模型',
              onclick: () => saveOp({ op: 'setModel', providerId: p.id, modelId: m.id, enabled: !m.enabled }),
            }, `${m.id} (${m.kind})`),
            m.enabled && p.enabled ? mentionBtn(m.id, '@') : null,
          ));
        }
        provCard.append(h('div', { class: 'dp-row dp-row-stack' },
          h('div', { class: 'dp-row-top' },
            h('div', { class: 'dp-lbl' },
              h('b', {}, p.name, h('span', { class: 'dp-tag ' + (p.usable ? 'ok' : 'off') }, p.usable ? '可用' : '未配置密钥')),
              h('span', {}, `${p.protocol || 'openai'} · ${(p.models || []).filter((x) => x.enabled).length} 个已启用模型`),
            ),
            sw(p.enabled, (v, ok) => saveOp({ op: 'setProvider', id: p.id, enabled: v }, ok), `启用 ${p.name}`),
          ),
          chips,
        ));
      }
      if (!(data.providers || []).length && !data.chatgpt?.connected) {
        provCard.append(h('div', { class: 'dp-empty' }, '尚未配置模型服务；请在电脑端协作中心添加密钥。'));
      }
      view.body.append(provCard);
    };

    rpc('collab.get', { refresh: forceRefresh }, (err, packet) => {
      if (!view.alive()) return;
      if (err) {
        view.setError(err);
        view.body.replaceChildren(h('div', { class: 'dp-empty' }, tr('未能加载协作中心')));
        return;
      }
      paint(packet.data || {});
    });
  }

  function openExtensions() {
    const view = openModal('插件与扩展', openExtensions);
    const BUILTIN = [
      { key: 'window', name: '后台窗口控制', token: '后台窗口控制', desc: '读取窗口控件、点击、填写与复查结果。' },
      { key: 'computer', name: '电脑控制', token: '电脑控制', desc: '截屏、移动点击鼠标、键盘输入（@电脑控制）。' },
      { key: 'mac', name: 'Mac 自动化', token: 'Mac自动化', desc: '通过 AppleScript 控制 Finder、Safari、备忘录、音乐等 App。' },
      { key: 'browser', name: '浏览器控制', token: '浏览器控制', desc: '打开独立 Chrome 浏览网页、填表与截图。' },
    ];
    const paint = (data) => {
      if (!view.alive()) return;
      view.setError('');
      view.body.replaceChildren();
      const saveExt = (payload, okCb) => {
        view.setError('');
        rpc('extensions.set', payload, (err, packet) => {
          if (err) { view.setError(err); okCb?.(false); return; }
          okCb?.(true);
          if (packet?.data) paint(packet.data);
          toast(tr('扩展开关已同步（新对话生效）'));
        });
      };

      view.body.append(h('h3', { class: 'dp-sec-title' }, tr('内置系统扩展')));
      const card = h('section', { class: 'dp-card' });
      for (const b of BUILTIN) {
        const on = !!data.extensions?.[b.key];
        card.append(h('div', { class: 'dp-row' },
          h('div', { class: 'dp-lbl' },
            h('b', {}, b.name, on ? h('span', { class: 'dp-tag accent' }, '@' + b.token) : null),
            h('span', {}, b.desc),
          ),
          h('div', { class: 'dp-ctrl' },
            on ? mentionBtn(b.token, '@' + b.token) : null,
            sw(on, (v, ok) => saveExt({ kind: 'builtin', key: b.key, enabled: v }, ok), b.name),
          ),
        ));
      }
      view.body.append(card);

      if (Array.isArray(data.officialMcp) && data.officialMcp.length) {
        view.body.append(h('h3', { class: 'dp-sec-title' }, tr('官方 MCP 扩展')));
        const mcpCard = h('section', { class: 'dp-card' });
        for (const item of data.officialMcp) {
          mcpCard.append(h('div', { class: 'dp-row' },
            h('div', { class: 'dp-lbl' },
              h('b', {}, item.name, h('span', { class: 'dp-tag ' + (item.needsKey ? 'off' : 'ok') }, item.needsKey ? '需密钥' : item.providerName)),
              h('span', {}, item.desc || ''),
            ),
            sw(item.enabled, (v, ok) => saveExt({ kind: 'officialMcp', providerId: item.providerId, serviceId: item.serviceId, enabled: v }, ok), item.name),
          ));
        }
        view.body.append(mcpCard);
      }

      if (Array.isArray(data.customMcp) && data.customMcp.length) {
        view.body.append(h('h3', { class: 'dp-sec-title' }, tr('自定义 MCP 服务')));
        const cCard = h('section', { class: 'dp-card' });
        for (const item of data.customMcp) {
          cCard.append(h('div', { class: 'dp-row' },
            h('div', { class: 'dp-lbl' },
              h('b', {}, item.name, h('span', { class: 'dp-tag' }, item.type)),
              h('span', {}, '@' + String(item.name || '').replace(/\s+/g, '')),
            ),
            sw(item.enabled, (v, ok) => saveExt({ kind: 'customMcp', id: item.id, enabled: v }, ok), item.name),
          ));
        }
        view.body.append(cCard);
      }
    };

    rpc('extensions.get', {}, (err, packet) => {
      if (!view.alive()) return;
      if (err) {
        view.setError(err);
        view.body.replaceChildren(h('div', { class: 'dp-empty' }, tr('未能读取扩展列表')));
        return;
      }
      paint(packet.data || {});
    });
  }

  function openLibrary() {
    const view = openModal('专家 · 技能', openLibrary);
    let filter = '';
    let latestItems = [];

    const drawList = () => {
      const container = $('.dp-lib-list', view.body);
      if (!container) return;
      container.replaceChildren();
      const q = filter.trim().toLowerCase();
      const filtered = latestItems.filter((it) => !q || String(it.title || it.id).toLowerCase().includes(q) || String(it.description || '').toLowerCase().includes(q) || String(it.category || '').toLowerCase().includes(q));
      if (!filtered.length) {
        container.append(h('div', { class: 'dp-empty' }, tr('没有匹配的专家或技能')));
        return;
      }
      for (const it of filtered) {
        const on = it.status === 'enabled';
        container.append(h('div', { class: 'dp-row' },
          h('div', { class: 'dp-lbl' },
            h('b', {}, it.title || it.id, h('span', { class: 'dp-tag' }, it.kind === 'expert' ? '专家' : '技能'), it.category ? h('span', { class: 'dp-tag' }, it.category) : null),
            h('span', {}, it.description || ''),
          ),
          h('div', { class: 'dp-ctrl' },
            on ? mentionBtn(String(it.title || it.id).replace(/\s+/g, ''), '@' + String(it.title || it.id).replace(/\s+/g, '')) : null,
            sw(on, (v, ok) => {
              view.setError('');
              rpc('library.toggle', { id: it.id, enabled: v }, (err, packet) => {
                if (err) { view.setError(err); ok(false); return; }
                ok(true);
                if (Array.isArray(packet?.data?.items)) {
                  latestItems = packet.data.items;
                  drawList();
                }
                toast(tr('已更新专家与技能状态'));
              });
            }, it.title || it.id),
          ),
        ));
      }
    };

    rpc('library.get', {}, (err, packet) => {
      if (!view.alive()) return;
      if (err) {
        view.setError(err);
        view.body.replaceChildren(h('div', { class: 'dp-empty' }, tr('未能加载专家与技能库')));
        return;
      }
      latestItems = Array.isArray(packet?.data?.items) ? packet.data.items : [];
      const searchInput = h('input', {
        type: 'search',
        class: 'text-input dp-search',
        placeholder: () => tr('搜索专家或技能名称、用途…'),
        oninput: () => { filter = searchInput.value; drawList(); },
      });
      view.body.replaceChildren(searchInput, h('section', { class: 'dp-card dp-lib-list' }));
      drawList();
    });
  }

  function openWorkStatus() {
    const view = openModal('工作状态总览', openWorkStatus);
    const ago = (ts) => {
      if (!ts) return '—';
      const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
      return s < 5 ? '刚刚' : s < 60 ? `${s} 秒前` : `${Math.floor(s / 60)} 分钟前`;
    };
    const paint = (data) => {
      if (!view.alive()) return;
      view.setError('');
      view.body.replaceChildren();

      const ng = data.netguard || state.netguard;
      view.body.append(h('section', { class: 'dp-card' },
        h('div', { class: 'dp-row' },
          h('div', { class: 'dp-lbl' },
            h('b', {}, tr('Claude 出口护栏状态')),
            h('span', {}, statusText(ng)),
          ),
          h('span', { class: 'dp-tag ' + (ng?.status === 'OPEN' && ng.exitIp ? 'ok' : 'off') }, ng?.status || 'UNKNOWN'),
        ),
      ));

      const convs = Array.isArray(data.convs) ? data.convs : [];
      view.body.append(h('h3', { class: 'dp-sec-title' }, `活跃对话 (${convs.length})`));
      const cCard = h('section', { class: 'dp-card' });
      if (!convs.length) cCard.append(h('div', { class: 'dp-empty' }, tr('当前没有活跃对话窗口')));
      for (const c of convs) {
        cCard.append(h('div', { class: 'dp-row' },
          h('div', { class: 'dp-lbl' },
            h('b', {}, c.title || '新对话', h('span', { class: 'dp-tag ' + (c.running ? 'ok' : '') }, c.running ? '运行中' : '空闲')),
            h('span', {}, `${c.cwd || ''} ${c.model ? '· ' + c.model : ''} ${c.phase ? '· ' + c.phase : ''}`),
          ),
          h('div', { class: 'dp-ctrl' },
            h('button', {
              type: 'button',
              class: 'dp-btn',
              onclick: () => {
                const match = [...state.convs.values()].find((x) => x.key === c.key);
                if (match) { selectConv(match); openConv(match); dialog.close(); }
              },
            }, tr('查看对话')),
          ),
        ));
      }
      view.body.append(cCard);

      const jobs = Array.isArray(data.agentJobs) ? data.agentJobs : [];
      view.body.append(h('h3', { class: 'dp-sec-title' }, `协作者派活记录 (${jobs.length})`));
      const jCard = h('section', { class: 'dp-card' });
      if (!jobs.length) jCard.append(h('div', { class: 'dp-empty' }, tr('近期还没有协作者派活记录')));
      for (const j of jobs) {
        const doneOk = j.running === false && !j.interrupted && !j.failed && j.exitCode === 0;
        const badgeCls = j.running ? 'ok' : j.interrupted ? '' : doneOk ? 'ok' : 'err';
        const badgeTxt = j.running ? '正在干活' : j.interrupted ? '已中断' : doneOk ? '完成' : '异常';
        const lines = Array.isArray(j.lines) ? j.lines.slice(-3).map((l) => l.text).join(' / ') : '';
        jCard.append(h('div', { class: 'dp-row' },
          h('div', { class: 'dp-lbl' },
            h('b', {}, j.name || j.agent || '助手', h('span', { class: 'dp-tag ' + badgeCls }, badgeTxt)),
            h('span', {}, `${j.running ? '最近动静 ' + ago(j.lastAt) : '用时 ' + (j.durationSec ?? '?') + ' 秒'}${j.changedCount != null ? ' · 改了 ' + j.changedCount + ' 个文件' : ''}`),
            lines ? h('span', { class: 'dp-subline' }, lines) : null,
          ),
        ));
      }
      view.body.append(jCard);

      const schedBtn = h('button', { type: 'button', class: 'dp-btn', onclick: () => { dialog.close(); openSchedules?.(); } }, tr('打开定时任务管理'));
      view.body.append(h('div', { class: 'dp-foot-actions' }, schedBtn));
    };

    rpc('workstatus.get', {}, (err, packet) => {
      if (!view.alive()) return;
      if (err) {
        view.setError(err);
        view.body.replaceChildren(h('div', { class: 'dp-empty' }, tr('未能读取工作状态')));
        return;
      }
      paint(packet.data || {});
    });
  }

  function openWebChats() {
    const view = openModal('网页聊天', openWebChats);
    rpc('webchats.list', {}, (err, packet) => {
      if (!view.alive()) return;
      if (err) {
        view.setError(err);
        view.body.replaceChildren(h('div', { class: 'dp-empty' }, tr('未能获取网页聊天导航')));
        return;
      }
      const items = Array.isArray(packet?.data?.items) ? packet.data.items : [];
      view.body.replaceChildren(h('p', { class: 'dp-intro' }, tr('点击任意卡片会在浏览器新标签页打开对应官网，方便随时参照对比。')));
      for (const [region, title] of [['intl', '国外服务'], ['cn', '国内服务']]) {
        const group = items.filter((x) => x.region === region);
        if (!group.length) continue;
        view.body.append(h('h3', { class: 'dp-sec-title' }, `${title} (${group.length})`));
        const grid = h('div', { class: 'dp-web-grid' });
        for (const it of group) {
          let hostName = '';
          try { hostName = new URL(it.url).hostname; } catch {}
          const brandSvg = it.logo && window.LOGOS?.[it.logo] ? window.LOGOS[it.logo] : '';
          grid.append(h('a', {
            class: 'dp-web-card',
            href: it.url,
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          h('span', { class: 'dp-web-logo', html: brandSvg || '', text: brandSvg ? undefined : String(it.name || '?')[0].toUpperCase() }),
          h('span', { class: 'dp-web-copy' }, h('b', {}, it.name), h('span', {}, it.note || hostName)),
          icon('external'),
          ));
        }
        view.body.append(grid);
      }
    });
  }

  function openSettings() {
    const view = openModal('设置', openSettings);
    const paint = (data, { localOnly = false } = {}) => {
      if (!view.alive()) return;
      view.setError('');
      view.body.replaceChildren();

      const savePatch = (patch, okCb) => {
        if (localOnly) { okCb?.(false); return; }
        view.setError('');
        rpc('settings.set', patch, (err, packet) => {
          if (err) { view.setError(err); okCb?.(false); return; }
          okCb?.(true);
          if (packet?.data) {
            state.officialSafeMode = packet.data.officialSafeMode !== false;
            toast(tr('设置已保存到电脑'));
          }
        });
      };

      // 权限与任务设置（仅在线已连接电脑时渲染远程设置项）
      if (!localOnly) {
        view.body.append(h('h3', { class: 'dp-sec-title' }, tr('安全与护栏')));
        const ng = data.netguard || state.netguard;
        view.body.append(h('section', { class: 'dp-card' },
          h('div', { class: 'dp-row' },
            h('div', { class: 'dp-lbl' },
              h('b', {}, tr('Claude 出口护栏状态')),
              h('span', {}, statusText(ng)),
            ),
            h('span', { class: 'dp-tag ' + (ng?.status === 'OPEN' && ng.exitIp ? 'ok' : 'off') }, ng?.status || 'UNKNOWN'),
          ),
          h('div', { class: 'dp-row' },
            h('div', { class: 'dp-lbl' },
              h('b', {}, tr('Claude 任务分配偏好')),
              h('span', {}, tr('使用 Claude 时，提示助手将部分重复任务交给已配置的其他模型。')),
            ),
            sw(data.officialSafeMode, (v, ok) => savePatch({ officialSafeMode: v }, ok), tr('任务分配偏好')),
          ),
          h('div', { class: 'dp-row' },
            h('div', { class: 'dp-lbl' },
              h('b', {}, tr('远程安全模式')),
              h('span', {}, tr('通过网页远程发送命令时，强制变为“每次询问”权限确认。')),
            ),
            sw(data.remoteSafeMode, (v, ok) => savePatch({ remoteSafeMode: v }, ok), tr('远程安全模式')),
          ),
          h('div', { class: 'dp-row' },
            h('div', { class: 'dp-lbl' },
              h('b', {}, tr('允许远程直接切换模型')),
              h('span', {}, tr('在网页或手机切换模型后直接发送，无需再到电脑端点确认。')),
            ),
            sw(data.remoteAllowModelSwitch !== false, (v, ok) => savePatch({ remoteAllowModelSwitch: v }, ok), tr('允许远程直接切换模型')),
          ),
        ));
      }

      // 外观与提醒（网页本地 + 同步）
      view.body.append(h('h3', { class: 'dp-sec-title' }, tr('外观与提醒')));
      const curTheme = store.get('theme', 'auto');
      const curLang = store.get('language', 'follow');
      const curFont = $('#font-size')?.value || '14';
      const themeSeg = h('div', { class: 'dp-seg' });
      for (const [m, lbl] of [['light', '浅色'], ['dark', '深色'], ['auto', '跟随系统']]) {
        themeSeg.append(h('button', {
          type: 'button',
          class: curTheme === m ? 'on' : '',
          onclick: () => {
            applyTheme(m);
            themeSeg.querySelectorAll('button').forEach((b, idx) => b.classList.toggle('on', ['light', 'dark', 'auto'][idx] === m));
          },
        }, tr(lbl)));
      }
      const langSel = h('select', {
        class: 'dp-select',
        onchange: () => {
          store.set('language', langSel.value);
          applyLanguage();
          openSettings();
        },
      },
      h('option', { value: 'follow', selected: curLang === 'follow' }, tr('跟随电脑')),
      h('option', { value: 'zh', selected: curLang === 'zh' }, '中文'),
      h('option', { value: 'en', selected: curLang === 'en' }, 'English'));

      const fontSel = h('select', {
        class: 'dp-select',
        onchange: () => {
          const el = $('#font-size');
          if (el) {
            el.value = fontSel.value;
            el.dispatchEvent(new Event('change'));
          }
        },
      },
      ...[['14', '标准 (14px)'], ['16', '较大 (16px)'], ['18', '大 (18px)'], ['20', '特大 (20px)']].map(([v, t]) => h('option', { value: v, selected: String(curFont) === v }, t)));

      view.body.append(h('section', { class: 'dp-card' },
        h('div', { class: 'dp-row' }, h('div', { class: 'dp-lbl' }, h('b', {}, tr('主题外观'))), themeSeg),
        h('div', { class: 'dp-row' }, h('div', { class: 'dp-lbl' }, h('b', {}, tr('界面语言'))), langSel),
        h('div', { class: 'dp-row' }, h('div', { class: 'dp-lbl' }, h('b', {}, tr('对话字号'))), fontSel),
        h('div', { class: 'dp-row' },
          h('div', { class: 'dp-lbl' }, h('b', {}, tr('提示音与语音提醒'))),
          sw(!mobileTools.muted, (v, ok) => {
            mobileTools.setMuted(!v);
            ok(true);
          }, tr('声音提醒')),
        ),
      ));

      // 开场提示词与用户称呼（仅在线时显示真实电脑配置）
      if (!localOnly) {
        view.body.append(h('h3', { class: 'dp-sec-title' }, tr('个性化与开场提示词')));
        const nameInput = h('input', { type: 'text', class: 'text-input', value: data.userName || '', maxlength: 40, placeholder: '怎么称呼你（可选）' });
        const promptInput = h('textarea', { class: 'dp-textarea', rows: 3 }, data.openingPrompt || '');
        view.body.append(h('section', { class: 'dp-card' },
          h('div', { class: 'dp-row' },
            h('div', { class: 'dp-lbl' }, h('b', {}, tr('启用开场提示词')), h('span', {}, tr('新对话首条消息自动附加简洁回答要求'))),
            sw(data.openingEnabled, (v, ok) => savePatch({ openingEnabled: v }, ok), tr('启用开场提示词')),
          ),
          h('div', { class: 'dp-row dp-row-stack' },
            h('div', { class: 'dp-lbl' }, h('b', {}, tr('用户称呼'))),
            nameInput,
          ),
          h('div', { class: 'dp-row dp-row-stack' },
            h('div', { class: 'dp-lbl' }, h('b', {}, tr('开场提示词内容'))),
            promptInput,
          ),
          h('div', { class: 'dp-foot-actions' },
            h('button', {
              type: 'button',
              class: 'dp-btn primary',
              onclick: () => savePatch({ userName: nameInput.value, openingPrompt: promptInput.value }),
            }, tr('保存称呼与提示词')),
          ),
        ));
      }

      // 账户与登出
      view.body.append(h('div', { class: 'dp-foot-actions dp-split' },
        h('span', { class: 'dp-meta' }, `${localOnly ? tr('本地网页设置') : `${tr('版本')} ${data.appVersion || '0.1.0'} · CLI ${data.cliVersion || state.cliVersion || '—'}`}`),
        h('button', {
          type: 'button',
          class: 'dp-btn danger',
          onclick: () => { dialog.close(); logout(); },
        }, tr('退出网页登录')),
      ));
    };

    if (!canSend() && !demo) {
      paint({}, { localOnly: true });
      view.setError(tr('电脑当前未在线，仅显示本地外观与退出选项'));
      return;
    }
    rpc('settings.get', {}, (err, packet) => {
      if (!view.alive()) return;
      if (err) {
        paint({}, { localOnly: true });
        view.setError(err);
        return;
      }
      paint(packet.data || {}, { localOnly: false });
    });
  }

  function open(panel) {
    if (panel === 'collab') return openCollab(false);
    if (panel === 'extensions') return openExtensions();
    if (panel === 'library') return openLibrary();
    if (panel === 'workstatus') return openWorkStatus();
    if (panel === 'webchats') return openWebChats();
    if (panel === 'settings') return openSettings();
    if (panel === 'schedules') return openSchedules?.();
  }

  return { open };
};
