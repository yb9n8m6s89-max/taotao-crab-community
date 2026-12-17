const {readUiText}=require('./ui-text-fixture.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Expose private functions only in this VM; production code and Electron stay untouched.
const source = fs.readFileSync(path.join(__dirname, '../src/renderer/panel.js'), 'utf8');
const marker = '  window.Panel = {';
assert.ok(source.includes(marker), 'Panel export is available for the test harness');
const instrumented = source.replace(marker, `
  window.panelTest = {
    searchFiles, bindInlinePaths, previewFile, showDirectory, backFile, quoteText,
    setAddTab(value) { addTab = value; },
    setHelpers(value) {
      host = value; h = value.h; I = {};
      // This harness tests navigation/data races. Electron QA exercises the actual controls.
      updateFileToolbar = drawTabs = select = toggle = () => {};
    }
  };
${marker}`);

function element(tag, attrs = {}, ...children) {
  const node = {
    tag, dataset: {}, children: [], parent: null, textContent: '', isConnected: true,
    attributes: {}, classList: { add() {}, remove() {}, toggle() {} },
    setAttribute(name, value) {
      this.attributes[name] = value;
      if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
    },
    addEventListener() {},
    append(...items) {
      for (let child of items.flat().map(readUiText).filter(Boolean)) { if(typeof child!=='object')child=element('#text',{text:String(child)});child.parent = this; this.children.push(child); }
    },
    replaceChildren(...items) { this.children = []; this.append(...items); },
    closest(selector) {
      for (let current = this; current; current = current.parent) {
        if (selector === '[data-panel-base]' && current.dataset.panelBase) return current;
        if (selector === 'a[href]' && current.tag === 'a' && current.attributes.href) return current;
      }
      return null;
    },
    querySelectorAll(selector) {
      const found = [];
      const walk = (parent) => {
        for (const child of parent.children) {
          if (selector === 'code:not(pre code)' && child.tag === 'code') found.push(child);
          if (selector.startsWith('.') && (child.attributes.class || '').split(' ').includes(selector.slice(1))) found.push(child);
          walk(child);
        }
      };
      walk(this);
      return found;
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
  };
  for (const [key, value] of Object.entries(attrs || {})) {
    if (key === 'text') node.textContent = readUiText(value);
    else if (!key.startsWith('on')) node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

function harness(api = {}) {
  const frames = [];
  const context = {
    window: { api }, URL,
    requestAnimationFrame: (fn) => frames.push(fn),
    setTimeout: () => 1,
  };
  vm.runInNewContext(instrumented, context, { filename: 'panel.js' });
  const helpers = {
    h: element, home: () => '/home/test', workspace: () => '/workspace',
    activeConv: () => null, conversationFor: () => null, fmtSize: String,
    highlightCode: (text) => text,
    renderMarkdown(el) {
      el.append(element('code', { text: 'nearby.js' }));
      context.window.Panel.enhance(el);
    },
  };
  context.window.panelTest.setHelpers(helpers);
  return { panel: context.window.Panel, internal: context.window.panelTest, frames };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function fileTab(cwd = '/A') {
  return { cwd, workspace: cwd, fileHistory: [], search: Object.assign(element('input'), { value: 'file' }), tree: element('div'), preview: element('div'), fileList: null };
}

test('late search from the previous workspace cannot overwrite the current cache or rows', async () => {
  const a = deferred(), b = deferred(), calls = [];
  const { internal } = harness({ listFiles(cwd) { calls.push(cwd); return cwd === '/A' ? a.promise : b.promise; } });
  const tab = fileTab();
  const oldSearch = internal.searchFiles(tab);
  // The same invalidation performed when conversationChanged switches workspaces.
  tab.cwd = '/B'; tab.fileList = null; tab.treeRequest++;
  const currentSearch = internal.searchFiles(tab);
  b.resolve(['b-file.js']); await currentSearch;
  a.resolve(['a-file.js']); await oldSearch;
  assert.deepEqual(calls, ['/A', '/B']);
  assert.deepEqual(tab.fileList, ['b-file.js']);
  assert.equal(tab.tree.children[0].dataset.path, '/B/b-file.js');
});

test('superseded search in one workspace cannot replace a newer result', async () => {
  const older = deferred(), newer = deferred();
  let calls = 0;
  const { internal } = harness({ listFiles: () => ++calls === 1 ? older.promise : newer.promise });
  const tab = fileTab();
  const first = internal.searchFiles(tab);
  tab.search.value = 'new';
  const second = internal.searchFiles(tab);
  newer.resolve(['new-file.js']); await second;
  older.resolve(['old-file.js']); await first;
  assert.deepEqual(tab.fileList, ['new-file.js']);
  assert.equal(tab.tree.children[0].dataset.path, '/A/new-file.js');
});

test('closing a file tab while search is pending does not populate its cache', async () => {
  const result = deferred();
  const { internal } = harness({ listFiles: () => result.promise });
  const tab = fileTab();
  const search = internal.searchFiles(tab);
  tab.disposed = true;
  result.resolve(['file.js']); await search;
  assert.equal(tab.fileList, null);
});

test('the last clicked file wins when file stat responses arrive in reverse order', async () => {
  const firstStat = deferred(), lastStat = deferred(), statCalls = [], readCalls = [];
  const { panel, internal } = harness({
    fsStat(value) {
      statCalls.push(value);
      return value === '/workspace/first.js' ? firstStat.promise : lastStat.promise;
    },
    async fsReadFile(value) { readCalls.push(value); return { text: value, size: value.length }; },
  });
  const tab = fileTab('/workspace');
  // Only UI controls are stubbed; openFile, fsStat ordering, and previewFile run unchanged.
  internal.setAddTab(() => tab);
  const firstClick = panel.openFile('/workspace/first.js');
  const lastClick = panel.openFile('/workspace/last.js');
  lastStat.resolve({ isDir: false }); await lastClick;
  firstStat.resolve({ isDir: false }); await firstClick;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(statCalls, ['/workspace/first.js', '/workspace/last.js']);
  assert.deepEqual(readCalls, ['/workspace/last.js']);
  assert.equal(tab.path, '/workspace/last.js');
});

test('a previously missing inline path becomes a link after the file is created', async () => {
  let present = false, calls = 0;
  const { internal } = harness({ fsStat: async () => { calls++; return present ? { isDir: false } : { error: '路径不存在' }; } });
  const code = element('code', { text: 'new.js' }), block = element('div', {}, code);
  await internal.bindInlinePaths(block, '/workspace');
  assert.equal(code.dataset.panelPath, undefined);
  present = true;
  await internal.bindInlinePaths(block, '/workspace');
  assert.equal(calls, 2);
  assert.equal(code.dataset.panelPath, '/workspace/new.js');
});

test('Markdown preview resolves inline paths once against its file directory', async () => {
  const stat = deferred(), calls = [];
  const { internal, frames } = harness({
    fsReadFile: async () => ({ text: '`nearby.js`', size: 11 }),
    fsStat(value) { calls.push(value); return stat.promise; },
  });
  const tab = fileTab('/workspace');
  await internal.previewFile(tab, '/workspace/docs/README.md');
  frames.splice(0).forEach((frame) => frame());
  stat.resolve({ isDir: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['/workspace/docs/nearby.js']);
  const code = tab.preview.querySelectorAll('code:not(pre code)')[0];
  assert.equal(code.dataset.panelPath, '/workspace/docs/nearby.js');
});

test('inline code inside an explicit Markdown link keeps its link destination', async () => {
  let calls = 0;
  const { internal } = harness({ fsStat: async () => { calls++; return { isDir: false }; } });
  const code = element('code', { text: 'README.md' });
  const block = element('div', {}, element('a', { href: 'https://example.com/readme' }, code));
  await internal.bindInlinePaths(block, '/workspace');
  assert.equal(calls, 0);
  assert.equal(code.dataset.panelPath, undefined);
});

test('a host with a port is navigable without an explicit protocol', () => {
  const { panel } = harness();
  assert.equal(panel.browserURL('app.local:3000/path'), 'http://app.local:3000/path');
  assert.equal(panel.browserURL('localhost:5173'), 'http://localhost:5173/');
  assert.equal(panel.browserURL('javascript:alert(1)'), null);
});

test('interrupted unconfirmed edits disappear from live review while confirmed edits remain', () => {
  const { panel } = harness();
  const turn = {};
  const card = (state, panelConfirmed) => ({ name: 'Write', input: { file_path: '/workspace/a.js', content: 'x' }, state, panelConfirmed, turn });
  const conv = { cwd: '/workspace', tools: new Map([['write', card('running', false)]]) };
  assert.equal(panel.getChanges(conv, turn, true).length, 1);
  conv.tools.set('write', card('done', false));
  assert.equal(panel.getChanges(conv, turn, true).length, 0);
  assert.equal(panel.getChanges(conv, turn).length, 0);
  conv.tools.set('write', card('done', true));
  assert.equal(panel.getChanges(conv, turn, true).length, 1);
  assert.equal(panel.getChanges(conv, turn).length, 1);
});

test('relative navigation stays in its file tab and back restores the file and scroll', async () => {
  const { panel, internal } = harness({
    fsStat: async () => ({ isDir: false }),
    fsReadFile: async (path) => ({ text: path, size: 20 }),
  });
  const tab = fileTab('/workspace');
  await panel.openFile('/workspace/README.md', { tab });
  tab.preview.querySelector('.panel-file-content').scrollTop = 120;
  await panel.openFile('/workspace/docs/next.md', { tab });
  assert.equal(tab.fileHistory.length, 1);
  assert.equal(tab.path, '/workspace/docs/next.md');
  await internal.backFile(tab);
  assert.equal(tab.path, '/workspace/README.md');
  assert.equal(tab.preview.querySelector('.panel-file-content').scrollTop, 120);
  assert.equal(tab.fileHistory.length, 0);
});

test('two file tabs finish reads independently', async () => {
  const a = deferred(), b = deferred();
  const { panel } = harness({ fsStat: async () => ({ isDir: false }), fsReadFile: (path) => path.endsWith('a.js') ? a.promise : b.promise });
  const first = fileTab('/workspace'), second = fileTab('/workspace');
  const readA = panel.openFile('/workspace/a.js', { tab: first });
  const readB = panel.openFile('/workspace/b.js', { tab: second });
  b.resolve({ text: 'second', size: 6 }); await readB;
  a.resolve({ text: 'first', size: 5 }); await readA;
  assert.equal(first.result.text, 'first');
  assert.equal(second.result.text, 'second');
});

test('a later relative navigation wins before stat finishes', async () => {
  const older = deferred(), newer = deferred();
  const { panel } = harness({
    fsStat: (path) => path.endsWith('old.js') ? older.promise : newer.promise,
    fsReadFile: async (path) => ({ text: path, size: 10 }),
  });
  const tab = fileTab('/workspace');
  const first = panel.openFile('/workspace/old.js', { tab });
  const last = panel.openFile('/workspace/new.js', { tab });
  newer.resolve({ isDir: false }); await last;
  older.resolve({ isDir: false }); await first;
  assert.equal(tab.path, '/workspace/new.js');
});

test('a directory visit cancels a pending file preview', async () => {
  const pending = deferred();
  const { internal } = harness({ fsReadFile: () => pending.promise, fsListDir: async () => [] });
  const tab = fileTab('/workspace');
  const preview = internal.previewFile(tab, '/workspace/slow.md');
  await internal.showDirectory(tab, '/workspace/docs');
  pending.resolve({ text: 'old content', size: 11 }); await preview;
  assert.equal(tab.path, '/workspace/docs');
  assert.equal(tab.isDir, true);
  assert.equal(tab.result, null);
});

test('closing a file tab prevents a pending preview from rendering', async () => {
  const pending = deferred();
  const { internal } = harness({ fsReadFile: () => pending.promise });
  const tab = fileTab('/workspace');
  const preview = internal.previewFile(tab, '/workspace/slow.md');
  tab.disposed = true;
  pending.resolve({ text: 'old content', size: 11 }); await preview;
  assert.equal(tab.result, null);
});

test('quotes include precise unique source lines and never invent ambiguous locations', () => {
  const { internal } = harness();
  assert.equal(internal.quoteText('first\nsecond', '/workspace/docs/a.md', 'header\nfirst\nsecond\nfooter', '/workspace'), '> first\n> second\n（来自 docs/a.md:2-3）\n');
  assert.equal(internal.quoteText('same', '/workspace/a.md', 'same\nsame', '/workspace'), '> same\n（来自 a.md）\n');
  assert.equal(internal.quoteText('a bold word', '/workspace/a.md', 'a **bold** word', '/workspace', '7'), '> a bold word\n（来自 a.md:7）\n');
  assert.equal(internal.quoteText('message', undefined, undefined, '/workspace'), '> message\n');
  assert.equal(internal.quoteText('x', '/other/a.md', 'x', '/workspace/docs'), '> x\n（来自 ../../other/a.md:1）\n');
});

test('B24 a rejected inline stat is evicted and retry can discover the file', async () => {
  let calls = 0;
  const { internal } = harness({ fsStat: async () => { if (++calls === 1) throw new Error('temporary IO failure'); return {isDir: false}; } });
  const code = element('code', {text: 'retry.js'}), block = element('div', {}, code);
  await internal.bindInlinePaths(block, '/workspace');
  assert.equal(code.dataset.panelPath, undefined);
  await internal.bindInlinePaths(block, '/workspace');
  assert.equal(calls, 2); assert.equal(code.dataset.panelPath, '/workspace/retry.js');
});

test('B31 rejected file reads replace loading text and allow retry', async () => {
  let calls = 0;
  const { internal } = harness({ fsReadFile: async () => { if (++calls === 1) throw new Error('读取失败，请重试'); return {text: 'recovered'}; } });
  const tab = fileTab('/workspace');
  await internal.previewFile(tab, '/workspace/test.js');
  assert.match(tab.preview.children[0].textContent, /读取失败/);
  await internal.previewFile(tab, '/workspace/test.js');
  assert.equal(tab.result.text, 'recovered');
});

test('B31 rejected search leaves a visible error and can be retried', async () => {
  let calls = 0;
  const {internal} = harness({listFiles: async () => { if (++calls === 1) throw new Error('搜索失败'); return ['file.js']; }});
  const tab = fileTab('/workspace');
  await internal.searchFiles(tab); assert.match(tab.tree.children[0].textContent, /搜索失败/); assert.equal(tab.fileList, null);
  await internal.searchFiles(tab); assert.equal(tab.tree.children[0].dataset.path, '/workspace/file.js');
});
