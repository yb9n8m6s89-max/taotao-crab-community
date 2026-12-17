'use strict';
const {withUiText}=require('./ui-text-fixture.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../remote/web/app.js'), 'utf8');
// Run the actual small UI operations with only browser/network boundaries mocked.
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const usage = section('  function renderUsage()', '\n  // 以下工具名');
const push = section('  async function togglePush()', "  $('#push-toggle').addEventListener");
function node(tag, attrs = {}, ...children) { return {tag, ...attrs, children, style: {}, append(...items) {this.children.push(...items);}, replaceChildren() {this.children = [];}}; }
test('B27 reset times use Unix seconds', () => {
  const root = node('div');
  const context = {state: {usage: {five_hour: {pct: 10, resetsAt: 1793088000}}}, $: () => root, h: node, number: Number, currentProviderId: () => null};
  vm.runInNewContext(usage + ';renderUsage();', withUiText(context));
  assert.ok(root.children.some(row => row.title === '重置时间：' + new Date(1793088000 * 1000).toLocaleString('zh-CN')));
});
function pushHarness(response, local = true) {
  const button = {}, messages = []; let localCalls = 0;
  const existing = {endpoint: 'https://push.invalid/fixture', unsubscribe: async () => {localCalls++; return local;}};
  const context = {demo: false, pushSupported: () => true, $: () => button, toast: value => messages.push(value),
    pushRegistration: async () => ({pushManager: {getSubscription: async () => existing}}), navigator: {serviceWorker: {ready: Promise.resolve()}},
    api: async () => {if (response instanceof Error) throw response; return response;}, paintPush: async () => {},};
  vm.runInNewContext(push + ';this.toggle = togglePush;', withUiText(context));
  return {toggle: context.toggle, button, messages, localCalls: () => localCalls};
}
for (const response of [{ok: false, status: 500}, new Error('网络断开')]) test('B29 failed remote unsubscribe preserves local subscription: ' + String(response.status || response.message), async () => {
  const h = pushHarness(response); await h.toggle();
  assert.equal(h.localCalls(), 0); assert.equal(h.button.disabled, false);
  assert.ok(h.messages.some(x => x.includes('失败'))); assert.ok(h.messages.every(x => !x.includes('已关闭')));
});
test('B29 local unsubscribe refusal cannot report success', async () => {
  const h = pushHarness({ok: true}, false); await h.toggle();
  assert.equal(h.localCalls(), 1); assert.ok(h.messages.every(x => !x.includes('已关闭')));
});
test('B29 both unsubscribe steps must finish before reporting closed', async () => {
  const h = pushHarness({ok: true}); await h.toggle(); assert.equal(h.localCalls(), 1); assert.ok(h.messages.includes('手机提醒已关闭'));
});
