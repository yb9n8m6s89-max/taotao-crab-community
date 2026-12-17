'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createGroupChatStore } = require('../src/group-chat/store');
const { createGroupChatOrchestrator } = require('../src/group-chat/orchestrator');

function fixture(t, runChatModel) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'group-run-ownership-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const store = createGroupChatStore(cwd);
  const group = store.createGroup({ cwd, executionMode: 'auto', members: [
    { id: 'writer', engineType: 'model', engineId: 'fixture/writer', isLeader: true },
  ] });
  const events = [];
  const runner = createGroupChatOrchestrator({ store, runChatModel, broadcast: event => events.push(event) });
  return { runner, groupId: group.id, store, idleCount: () => events.filter(e => e.type === 'idle').length };
}

const plan = {
  tasks: [{ memberId: 'writer', title: '写草案', kind: 'text', prompt: '提交草案' }],
};

test('automatic plan execution stays busy after the discussion hands off', async t => {
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  let call = 0;
  const { runner, groupId, idleCount } = fixture(t, async () => {
    call++;
    if (call === 1) return { text: ['方案', '```group-plan-json', JSON.stringify(plan), '```'].join('\n') };
    if (call === 2) { started.resolve(); return pending.promise; }
    return { text: '已交付草案。' };
  });

  const run = runner.sendMessage({ groupId, text: '开始项目' });
  await started.promise;
  assert.equal(runner.isRunning(groupId), true);
  assert.equal(idleCount(), 0);
  await assert.rejects(runner.sendMessage({ groupId, text: '另一个任务' }), /正在/);
  pending.resolve({ text: '草案内容' });
  assert.equal((await run).ok, true);
  assert.equal(runner.isRunning(groupId), false);
  assert.equal(idleCount(), 1);
});

for (const oldType of ['discussion', 'execution']) {
  test('finishing a stopped ' + oldType + ' cannot clear a replacement discussion', async t => {
    const oldResult = Promise.withResolvers();
    const newResult = Promise.withResolvers();
    let call = 0;
    const { runner, groupId, store, idleCount } = fixture(t, () => (++call === 1 ? oldResult.promise : newResult.promise));
    const send = () => runner.sendMessage({ groupId, text: '请回复', mentionIds: ['writer'] });
    const startPlan = () => {
      const msg = store.appendMessage(groupId, { role: 'leader', kind: 'plan', plan: { ...plan, status: 'ready' } });
      return runner.executePlan({ groupId, messageId: msg.id });
    };
    const oldRun = oldType === 'execution' ? startPlan() : send();
    assert.equal(call, 1);
    assert.equal(runner.stopGroup(groupId), true);
    const nextRun = send();
    assert.equal(call, 2);

    oldResult.resolve({ text: '迟到的结果' });
    assert.equal((await oldRun).aborted, true);
    assert.equal(runner.isRunning(groupId), true);
    assert.equal(idleCount(), 1);
    newResult.resolve({ text: '新讨论结果' });
    assert.equal((await nextRun).ok, true);
    assert.equal(runner.isRunning(groupId), false);
    assert.equal(idleCount(), 2);
  });
}

test('late cancellation cannot overwrite the status of a retried plan', async t => {
  const previous = Promise.withResolvers();
  const retry = Promise.withResolvers();
  let call = 0;
  const { runner, store, groupId } = fixture(t, () => [previous.promise, retry.promise, { text: '交付总结' }][call++]);
  const msg = store.appendMessage(groupId, { role: 'leader', kind: 'plan', plan: { ...plan, status: 'ready' } });
  const run = () => runner.executePlan({ groupId, messageId: msg.id });
  const status = () => store.listMessages(groupId).find(m => m.id === msg.id).plan.status;

  const first = run();
  runner.stopGroup(groupId);
  const second = run();
  previous.resolve({ text: '旧版结果' });
  assert.equal((await first).aborted, true);
  assert.equal(status(), 'running');
  retry.resolve({ text: '新版结果' });
  assert.equal((await second).ok, true);
  assert.equal(status(), 'done');
});
