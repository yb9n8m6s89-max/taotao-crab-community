'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
// iOS 主屏幕网页从后台切回时，可能报一个偏小的可见高度；没有输入焦点时必须按整屏排版。
test('a stale small visual viewport without a focused input never leaves the phone page half drawn', () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '..', 'remote', 'web', 'app.js'), 'utf8');
  const start = source.indexOf('  function viewport() {'), end = source.indexOf('\n  }\n', start) + 4;
  const props = new Map(), classes = new Set();
  let active = null;
  const ctx = { window: { visualViewport: { height: 400, offsetTop: 0, scale: 1 } }, innerHeight: 844,
    document: { get activeElement() { return active; }, documentElement: { style: { setProperty: (k, v) => props.set(k, v) } }, body: { classList: { toggle: (c, on) => on ? classes.add(c) : classes.delete(c) } } },
    autoHeight() {}, positionPopups() {}, scrollBottom() {} };
  vm.createContext(ctx); vm.runInContext(source.slice(start, end) + ';this.viewport=viewport;', ctx);
  ctx.viewport();
  assert.equal(props.get('--viewport-height'), '844px'); assert.equal(classes.has('keyboard-open'), false);
  active = { matches: () => true }; ctx.viewport();
  assert.equal(props.get('--viewport-height'), '400px'); assert.equal(classes.has('keyboard-open'), true);
});
