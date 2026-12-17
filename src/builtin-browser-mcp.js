'use strict';

const { prepareGuardedSession } = require('./browser-session-guard');

const PROTOCOL_VERSION = '2025-03-26';
const DEFAULT_HOME_URL = 'https://www.baidu.com';

function isAllowedNavigationUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return false;
  if (parsed.username || parsed.password) return false;
  return true;
}

const BUILTIN_BROWSER_TOOLS = Object.freeze([
  {
    name: 'builtin_browser_navigate',
    description: '在内置浏览器当前标签页打开指定 http/https 网址（无需启动外部 Chrome）。',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: '目标 http 或 https 网址' } },
      required: ['url'],
    },
  },
  {
    name: 'builtin_browser_snapshot',
    description: '读取内置浏览器当前页面标题、网址、可见文字摘要和可交互元素编号（[e1]、[e2]…），供后续点击和输入使用。',
    inputSchema: {
      type: 'object',
      properties: {
        maxElements: { type: 'number', description: '最多返回的可交互元素数量，默认 80' },
        maxTextChars: { type: 'number', description: '正文摘要最大字符数，默认 6000' },
      },
    },
  },
  {
    name: 'builtin_browser_click',
    description: '点击内置浏览器页面元素（可传 snapshot 返回的 ref 如 e1、CSS 选择器或按钮文字）。',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: '元素编号，例如 e1' },
        selector: { type: 'string', description: 'CSS 选择器' },
        text: { type: 'string', description: '可见按钮/链接文字匹配' },
      },
    },
  },
  {
    name: 'builtin_browser_type',
    description: '在内置浏览器输入框中输入文字（支持清空和回车提交）。',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: '输入框编号，例如 e3' },
        selector: { type: 'string', description: 'CSS 选择器' },
        text: { type: 'string', description: '要输入的文字内容' },
        clear: { type: 'boolean', description: '输入前是否清空原有内容，默认 true' },
        submit: { type: 'boolean', description: '输入后是否触发回车提交，默认 false' },
      },
      required: ['text'],
    },
  },
  {
    name: 'builtin_browser_scroll',
    description: '在内置浏览器中滚动页面或指定容器。',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom'], description: '滚动方向，默认 down' },
        amount: { type: 'number', description: '滚动像素，默认 600' },
        selector: { type: 'string', description: '可选：特定滚动容器的 CSS 选择器' },
      },
    },
  },
  {
    name: 'builtin_browser_screenshot',
    description: '截取内置浏览器当前页面画面，直接返回 PNG 图片和页面信息。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'builtin_browser_eval',
    description: '在内置浏览器当前页面执行一段 JavaScript 并返回 JSON 序列化结果。',
    inputSchema: {
      type: 'object',
      properties: { script: { type: 'string', description: '要执行的 JS 代码或表达式' } },
      required: ['script'],
    },
  },
  {
    name: 'builtin_browser_tabs',
    description: '管理内置浏览器标签页窗口（list 查看、new 新建、switch 切换、close 关闭）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'new', 'switch', 'close'], description: '标签页操作类型' },
        index: { type: 'number', description: '目标标签页序号（从 0 开始）' },
        url: { type: 'string', description: 'action=new 时可选初始网址' },
      },
      required: ['action'],
    },
  },
  {
    name: 'builtin_browser_wait',
    description: '等待页面延迟、指定选择器元素出现或指定文字出现。',
    inputSchema: {
      type: 'object',
      properties: {
        ms: { type: 'number', description: '固定等待毫秒数' },
        selector: { type: 'string', description: '等待出现的元素 CSS 选择器' },
        text: { type: 'string', description: '等待页面包含的文字' },
        timeoutMs: { type: 'number', description: '超时毫秒数，默认 10000' },
      },
    },
  },
  {
    name: 'builtin_browser_back',
    description: '控制内置浏览器后退一页。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'builtin_browser_reload',
    description: '刷新内置浏览器当前页面。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'builtin_browser_close',
    description: '关闭内置浏览器当前标签页或全部内置浏览器窗口。',
    inputSchema: {
      type: 'object',
      properties: { all: { type: 'boolean', description: '是否关闭全部标签页，默认 false' } },
    },
  },
]);

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text: String(text || '') }], ...(isError ? { isError: true } : {}) };
}

function createBuiltinBrowserMcp({ BrowserWindow, screen, guardedSession, isBlockedUrl = () => false, log = () => {} } = {}) {
  let tabs = [];
  let activeIndex = 0;
  let disposed = false;

  let browserSession;
  function prepareBrowser() {
    if (!guardedSession) return;
    const next=guardedSession();
    if(next!==browserSession){
      next.setPermissionRequestHandler?.((_wc,_perm,reply)=>reply(false));
      next.setPermissionCheckHandler?.(()=>false);
      next.on?.('will-download',event=>event.preventDefault());
    }
    browserSession = next;
    return prepareGuardedSession(browserSession, isBlockedUrl);
  }

  const liveTabs = () => {
    tabs = tabs.filter((w) => w && !w.isDestroyed());
    if (activeIndex >= tabs.length) activeIndex = Math.max(0, tabs.length - 1);
    return tabs;
  };

  function assertAllowedUrl(rawUrl) {
    if (!isAllowedNavigationUrl(rawUrl)) {
      throw new Error('仅允许打开不含账号密码的 http 或 https 网址');
    }
    if (isBlockedUrl(rawUrl)) {
      throw new Error('为遵守网络护栏，Claude / Anthropic 官网必须使用「Claude 隔离浏览器（chrome-claude）」打开，不能用内置浏览器访问');
    }
    return rawUrl.trim();
  }

  function assertCurrentPageAllowed(win) {
    const curUrl = String(win?.webContents?.getURL?.() || '');
    if (curUrl && isBlockedUrl(curUrl)) {
      throw new Error('为遵守网络护栏，当前页面命中受保护域名（Claude / Anthropic），已禁止在内置浏览器继续读取或操作');
    }
  }

  function createTabWindow(initialUrl = '') {
    if (disposed) throw new Error('BUILTIN_BROWSER_DISPOSED');
    if (liveTabs().length>=12) throw Error('最多打开 12 个标签页，请先关闭部分页面');
    if (typeof BrowserWindow !== 'function') throw new Error('BrowserWindow 不可用');
    const wa = screen?.getPrimaryDisplay?.().workAreaSize || { width: 1280, height: 820 };
    const win = new BrowserWindow({
      width: Math.min(1260, wa.width - 80),
      height: Math.min(860, wa.height - 60),
      title: '小螃蟹 · 内置浏览器',
      webPreferences: {
        ...(browserSession ? {session: browserSession} : {partition: 'persist:builtin-browser'}),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    const wc = win.webContents;
    win.localeReady=browserSession?require('./browser-session-guard').localize(wc):Promise.resolve();
    win.localeReady.catch(()=>win.destroy());
    if (browserSession) wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    const blockIfUnsafe = (ev, targetUrl, kind) => {
      if (!isAllowedNavigationUrl(targetUrl) || isBlockedUrl(targetUrl)) {
        ev?.preventDefault?.();
        log(kind);
      }
    };
    wc.on('will-navigate', (ev, targetUrl) => blockIfUnsafe(ev, targetUrl, 'BUILTIN_BROWSER_BLOCKED_NAV'));
    wc.on('will-redirect', (ev, targetUrl) => blockIfUnsafe(ev, targetUrl, 'BUILTIN_BROWSER_BLOCKED_REDIRECT'));
    wc.on('did-navigate', (_ev, targetUrl) => {
      if (targetUrl && targetUrl!=='data:text/html,ready' && isBlockedUrl(targetUrl)) {
        log('BUILTIN_BROWSER_BLOCKED_POSTNAV');
        win.loadURL('about:blank').catch(() => {});
      }
    });
    wc.setWindowOpenHandler(({ url }) => {
      if (isAllowedNavigationUrl(url) && !isBlockedUrl(url)) {
        setImmediate(() => {
          if (!disposed && liveTabs().length<12) {
            const next = createTabWindow(url);
            next.show?.();
          }
        });
      }
      return { action: 'deny' };
    });
    win.on('closed', () => {
      const idx = tabs.indexOf(win);
      if (idx >= 0) tabs.splice(idx, 1);
      if (activeIndex >= tabs.length) activeIndex = Math.max(0, tabs.length - 1);
    });
    tabs.push(win);
    activeIndex = tabs.length - 1;
    if (initialUrl) win.localeReady.then(()=>win.loadURL(assertAllowedUrl(initialUrl))).catch(() => log('BUILTIN_BROWSER_LOAD_FAILED'));
    return win;
  }

  function ensureActiveTab({ show = true } = {}) {
    liveTabs();
    let win = tabs[activeIndex];
    if (!win) win = createTabWindow('');
    if (show) {
      if (win.isMinimized?.()) win.restore?.();
      win.show?.();
      win.focus?.();
    }
    return win;
  }

  async function navigateTab(win, url) {
    const cleanUrl = assertAllowedUrl(url);
    await win.localeReady;
    await win.loadURL(cleanUrl);
    return { url: win.webContents.getURL(), title: win.webContents.getTitle() };
  }

  async function openWindow(rawUrl) {
    await prepareBrowser();
    const win = ensureActiveTab({ show: true });
    if (typeof rawUrl === 'string' && rawUrl.trim()) {
      return navigateTab(win, rawUrl);
    }
    await win.localeReady;
    const current = win.webContents.getURL();
    if (!current || current === 'about:blank' || current === 'data:text/html,ready') {
      await win.loadURL(DEFAULT_HOME_URL);
    }
    return { url: win.webContents.getURL(), title: win.webContents.getTitle() };
  }

  async function runInPage(win, fnBody) {
    return win.webContents.executeJavaScript(fnBody, true);
  }

  async function callTool(name, args = {}) {
    if (disposed) throw new Error('BUILTIN_BROWSER_DISPOSED');
    await prepareBrowser();
    switch (name) {
      case 'builtin_browser_navigate': {
        const win = ensureActiveTab({ show: true });
        const info = await navigateTab(win, args.url);
        return textResult(`已打开：${info.title || '(无标题)'}\n网址：${info.url}`);
      }
      case 'builtin_browser_snapshot': {
        const win = ensureActiveTab({ show: false });
        assertCurrentPageAllowed(win);
        const maxElements = Math.max(10, Math.min(200, Number(args.maxElements) || 80));
        const maxTextChars = Math.max(500, Math.min(20000, Number(args.maxTextChars) || 6000));
        const snap = await runInPage(win, `(() => {
          const refs = Object.create(null);
          const list = [];
          const selector = 'a[href],button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[contenteditable="true"]';
          const nodes = Array.from(document.querySelectorAll(selector));
          let idx = 1;
          for (const el of nodes) {
            if (list.length >= ${maxElements}) break;
            const st = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            if (st.display === 'none' || st.visibility === 'hidden' || r.width < 2 || r.height < 2) continue;
            const id = 'e' + (idx++);
            refs[id] = el;
            const tag = el.tagName.toLowerCase();
            const type = el.getAttribute('type') || '';
            const label = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
            const href = tag === 'a' ? (el.getAttribute('href') || '').slice(0, 120) : '';
            list.push('[' + id + '] <' + tag + (type ? ' type=' + type : '') + '>' + (label ? ' ' + label : '') + (href ? ' -> ' + href : ''));
          }
          window.__crabRefs = refs;
          const text = (document.body?.innerText || '').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, ${maxTextChars});
          return { title: document.title || '', url: location.href || '', elements: list, text };
        })()`);
        return textResult(
          `标题：${snap.title}\n网址：${snap.url}\n\n可交互元素 (${snap.elements.length})：\n${snap.elements.join('\n') || '(无)'}\n\n页面正文节选：\n${snap.text}`
        );
      }
      case 'builtin_browser_click': {
        const win = ensureActiveTab({ show: true });
        assertCurrentPageAllowed(win);
        const res = await runInPage(win, `((opts) => {
          let el = null;
          if (opts.ref && window.__crabRefs && window.__crabRefs[opts.ref]) el = window.__crabRefs[opts.ref];
          if (!el && opts.selector) el = document.querySelector(opts.selector);
          if (!el && opts.text) {
            const want = String(opts.text).trim();
            el = Array.from(document.querySelectorAll('a,button,[role="button"],input[type="submit"],input[type="button"]'))
              .find((n) => (n.innerText || n.value || n.getAttribute('aria-label') || '').includes(want)) || null;
          }
          if (!el) return { ok: false, error: '未找到目标元素' };
          el.scrollIntoView({ block: 'center', inline: 'center' });
          el.click();
          return { ok: true, tag: el.tagName.toLowerCase(), text: (el.innerText || el.value || '').trim().slice(0, 60) };
        })(${JSON.stringify({ ref: args.ref || '', selector: args.selector || '', text: args.text || '' })})`);
        if (!res?.ok) return textResult(res?.error || '点击失败', true);
        return textResult(`已点击 <${res.tag}> ${res.text}`);
      }
      case 'builtin_browser_type': {
        const win = ensureActiveTab({ show: true });
        assertCurrentPageAllowed(win);
        const payload = {
          ref: args.ref || '',
          selector: args.selector || '',
          text: String(args.text ?? ''),
          clear: args.clear !== false,
          submit: args.submit === true,
        };
        const res = await runInPage(win, `((opts) => {
          let el = null;
          if (opts.ref && window.__crabRefs && window.__crabRefs[opts.ref]) el = window.__crabRefs[opts.ref];
          if (!el && opts.selector) el = document.querySelector(opts.selector);
          if (!el) return { ok: false, error: '未找到输入框元素' };
          el.scrollIntoView({ block: 'center' });
          el.focus();
          if (el.isContentEditable) {
            if (opts.clear) el.textContent = '';
            el.textContent = (opts.clear ? '' : el.textContent) + opts.text;
            el.dispatchEvent(new InputEvent('input', { bubbles: true, data: opts.text }));
          } else {
            const next = opts.clear ? opts.text : (String(el.value || '') + opts.text);
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(el, next);
            else el.value = next;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          }
          if (opts.submit) {
            el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
            el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
            if (el.form && typeof el.form.requestSubmit === 'function') el.form.requestSubmit();
          }
          return { ok: true };
        })(${JSON.stringify(payload)})`);
        if (!res?.ok) return textResult(res?.error || '输入失败', true);
        return textResult('已在内置浏览器中输入完成');
      }
      case 'builtin_browser_scroll': {
        const win = ensureActiveTab({ show: false });
        const dir = ['up', 'down', 'top', 'bottom'].includes(args.direction) ? args.direction : 'down';
        const amount = Math.max(50, Math.min(5000, Number(args.amount) || 600));
        await runInPage(win, `((opts) => {
          const target = opts.selector ? document.querySelector(opts.selector) : null;
          const scroller = target || window;
          if (opts.dir === 'top') scroller.scrollTo(0, 0);
          else if (opts.dir === 'bottom') scroller.scrollTo(0, target ? target.scrollHeight : document.documentElement.scrollHeight);
          else if (opts.dir === 'up') scroller.scrollBy(0, -opts.amount);
          else scroller.scrollBy(0, opts.amount);
        })(${JSON.stringify({ dir, amount, selector: args.selector || '' })})`);
        return textResult(`已向 ${dir} 滚动`);
      }
      case 'builtin_browser_screenshot': {
        const win = ensureActiveTab({ show: true });
        assertCurrentPageAllowed(win);
        const image = await win.webContents.capturePage();
        const b64 = image.toPNG().toString('base64');
        const url = win.webContents.getURL();
        const title = win.webContents.getTitle();
        return {
          content: [
            { type: 'image', data: b64, mimeType: 'image/png' },
            { type: 'text', text: `内置浏览器截图完成：${title || '(无标题)'} (${url})` },
          ],
        };
      }
      case 'builtin_browser_eval': {
        const win = ensureActiveTab({ show: false });
        assertCurrentPageAllowed(win);
        const raw = await win.webContents.executeJavaScript(String(args.script || ''), true);
        let text;
        try {
          text = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2);
        } catch {
          text = String(raw);
        }
        return textResult(String(text ?? '').slice(0, 16000));
      }
      case 'builtin_browser_tabs': {
        const list = liveTabs();
        const action = args.action;
        if (action === 'list') {
          const rows = list.map((w, i) => `${i === activeIndex ? '*' : ' '} [${i}] ${w.webContents.getTitle() || '(无标题)'} · ${w.webContents.getURL()}`);
          return textResult(rows.join('\n') || '(当前还没有打开内置浏览器标签页)');
        }
        if (action === 'new') {
          const win = createTabWindow(args.url ? args.url : '');
          win.show?.();
          return textResult(`已新建第 ${activeIndex} 号标签页`);
        }
        if (action === 'switch') {
          const idx = Number(args.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) {
            return textResult('标签页序号不存在', true);
          }
          activeIndex = idx;
          ensureActiveTab({ show: true });
          return textResult(`已切换到标签页 [${idx}] ${list[idx].webContents.getURL()}`);
        }
        if (action === 'close') {
          const idx = args.index !== undefined ? Number(args.index) : activeIndex;
          if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) {
            return textResult('标签页序号不存在', true);
          }
          list[idx].close();
          return textResult(`已关闭标签页 [${idx}]`);
        }
        return textResult('不支持的标签页操作', true);
      }
      case 'builtin_browser_wait': {
        const ms = Number(args.ms);
        if (Number.isFinite(ms) && ms > 0 && !args.selector && !args.text) {
          await new Promise((r) => setTimeout(r, Math.min(30000, ms)));
          return textResult(`已等待 ${Math.min(30000, ms)}ms`);
        }
        const win = ensureActiveTab({ show: false });
        const timeoutMs = Math.max(500, Math.min(30000, Number(args.timeoutMs) || 10000));
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const matched = await runInPage(win, `((opts) => {
            if (opts.selector && document.querySelector(opts.selector)) return true;
            if (opts.text && (document.body?.innerText || '').includes(opts.text)) return true;
            return !opts.selector && !opts.text;
          })(${JSON.stringify({ selector: args.selector || '', text: args.text || '' })})`);
          if (matched) return textResult('等待条件已满足');
          await new Promise((r) => setTimeout(r, 250));
        }
        return textResult('等待超时：页面未出现目标元素或文字', true);
      }
      case 'builtin_browser_back': {
        const win = ensureActiveTab({ show: false });
        const nav = win.webContents.navigationHistory;
        if (nav?.canGoBack?.()) {
          nav.goBack();
          return textResult('已后退');
        }
        if (win.webContents.canGoBack?.()) {
          win.webContents.goBack();
          return textResult('已后退');
        }
        return textResult('当前已经在第一页，无法后退');
      }
      case 'builtin_browser_reload': {
        const win = ensureActiveTab({ show: false });
        win.webContents.reload();
        return textResult('已刷新当前页面');
      }
      case 'builtin_browser_close': {
        const list = liveTabs();
        if (args.all) {
          for (const w of [...list]) w.close();
          tabs = [];
          activeIndex = 0;
          return textResult('已关闭全部内置浏览器窗口');
        }
        const win = list[activeIndex];
        if (win) win.close();
        return textResult('已关闭当前内置浏览器标签页');
      }
      default:
        throw new Error(`未知内置浏览器工具: ${name}`);
    }
  }

  async function handleRpc(msg) {
    if (!msg || typeof msg !== 'object') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const { id, method, params } = msg;
    const hasId = id !== undefined && id !== null;
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return hasId ? { jsonrpc: '2.0', id, result: {} } : null;
    }
    try {
      if (method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: 'crab-builtin-browser', version: '1.0.0' },
          },
        };
      }
      if (method === 'ping') return hasId ? { jsonrpc: '2.0', id, result: {} } : null;
      if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: BUILTIN_BROWSER_TOOLS } };
      if (method === 'tools/call') {
        const result = await callTool(params?.name, params?.arguments || {});
        return { jsonrpc: '2.0', id, result };
      }
      if (!hasId) return null;
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    } catch (e) {
      if (!hasId) return null;
      return {
        jsonrpc: '2.0',
        id,
        result: textResult(String(e?.message || e), true),
      };
    }
  }

  function proxy(req, res) {
    if (req.method === 'DELETE' || req.method === 'GET') {
      res.writeHead(req.method === 'DELETE' ? 200 : 405, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(req.method === 'DELETE' ? '{"ok":true}' : '{"error":"Method Not Allowed"}');
      req.resume();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'content-type': 'application/json' });
      res.end('{"error":"Method Not Allowed"}');
      req.resume();
      return;
    }
    let body = '';
    let bytes = 0;
    let aborted = false;
    req.setEncoding('utf8');
    const cancel=()=>{aborted=true;};
    const stopped=()=>aborted||res.headersSent||res.writableEnded||res.destroyed;
    req.setTimeout?.(30000,()=>{
      if(stopped())return;
      cancel();
      res.writeHead(408,{'content-type':'application/json'});
      res.end('{"error":"Request Timeout"}');
      req.destroy();
    });
    req.once?.('aborted',cancel);
    req.once?.('error',cancel);
    req.on('data', (chunk) => {
      if (aborted || res.headersSent || res.writableEnded || res.destroyed) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > 2 * 1024 * 1024) {
        aborted = true;
        res.writeHead(413, { 'content-type': 'application/json' });
        res.end('{"error":"Payload Too Large"}');
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on('end', async () => {
      if (aborted || res.headersSent || res.writableEnded || res.destroyed) return;
      req.setTimeout?.(0);
      let parsed;
      try {
        parsed = JSON.parse(body || '{}');
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
        return;
      }
      if (Array.isArray(parsed)) {
        const replies = [];
        for (const item of parsed) {
          if(stopped())return;
          const r = await handleRpc(item);
          if (r) replies.push(r);
        }
        if(stopped())return;
        res.writeHead(replies.length ? 200 : 202, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(replies.length ? JSON.stringify(replies) : '');
        return;
      }
      const reply = await handleRpc(parsed);
      if(stopped())return;
      if (!reply) {
        res.writeHead(202, { 'cache-control': 'no-store' });
        res.end('');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(reply));
    });
  }

  async function dispose() {
    disposed = true;
    for (const w of liveTabs()) {
      try { w.destroy(); } catch {}
    }
    tabs = [];
    activeIndex = 0;
  }

  return { proxy, handleRpc, openWindow, dispose };
}

module.exports = {
  createBuiltinBrowserMcp,
  isAllowedNavigationUrl,
  BUILTIN_BROWSER_TOOLS,
};
