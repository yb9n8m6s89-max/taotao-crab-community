const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const context = { window: {}, URL };
const file = require('node:path').join(__dirname, '../src/renderer/panel.js');
if (fs.existsSync(file)) vm.runInNewContext(fs.readFileSync(file, 'utf8'), context);
const panel = context.window.Panel;

test('面板提供可独立验证的改动汇总', () => assert.equal(typeof panel?.getChanges, 'function'));
test('按工具 ID 去重、按回合筛选、排除失败和未完成操作', () => {
  assert.ok(panel);
  const turn = {};
  const card = (name, input, state = 'done', t = turn) => ({ name, input, state, turn: t });
  const conv = { cwd: '/workspace', tools: new Map([
    ['a', card('Edit', { file_path: '/workspace/a.js', old_string: 'old\n', new_string: 'new\nmore\n' })],
    ['b', card('MultiEdit', { file_path: '/workspace/a.js', edits: [{ old_string: 'a', new_string: '' }, { old_string: '', new_string: 'b' }] })],
    ['c', card('Write', { file_path: '/workspace/b.md', content: '' })],
    ['d', card('Write', { file_path: '/workspace/failed', content: 'bad' }, 'error')],
    ['e', card('Write', { file_path: '/workspace/pending', content: 'pending' }, 'running')],
    ['f', card('NotebookEdit', { notebook_path: '/workspace/n.ipynb', new_source: 'print(1)\n' }, 'done', {})],
  ]) };
  const rows = panel.getChanges(conv, turn);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].count, 2);
  assert.equal(rows[0].add, 3);
  assert.equal(rows[0].del, 2);
  assert.equal(rows[1].add, 0);
  assert.equal(panel.getChanges(conv).length, 3);
  assert.equal(panel.getChanges(conv, null, true).length, 4);
});
test('地址栏区分网址、搜索词和不允许的协议', () => {
  assert.ok(panel);
  assert.equal(panel.browserURL('app.local:3000'), 'http://app.local:3000/');
  assert.equal(panel.browserURL('example.com'), 'https://example.com/');
  assert.equal(panel.browserURL('localhost:3000/test'), 'http://localhost:3000/test');
  assert.equal(panel.browserURL('桃桃 螃蟹'), 'https://www.google.com/search?q=' + encodeURIComponent('桃桃 螃蟹'));
  assert.equal(panel.browserURL('javascript:alert(1)'), null);
  assert.equal(panel.browserURL('data:text/html,test'), null);
  assert.equal(panel.browserURL('file:///tmp/a.txt'), 'file:///tmp/a.txt');
});
