'use strict';

// 从签名候选 App 的真实按钮验收首次登录的窗口行为。
// 只在本机用隔离数据目录、假 CLI 和假浏览器驱动界面；不接触真实账号、OAuth
// 或 Claude 凭证。真实 CLI 的行为由 tests/claude-login.test.cjs 与手工探测覆盖。
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const appPath = process.argv[2];
const outputDir = process.argv[3];
if (!appPath || !outputDir) {
  console.error('usage: node packaged-acceptance.cjs <app> <output-dir>');
  process.exit(2);
}
const appBin = path.join(appPath, 'Contents/MacOS/TaotaoCrab');
const fixtureDir = __dirname;
fs.mkdirSync(outputDir, { recursive: true });

function wrapper(file, script) {
  fs.writeFileSync(file, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`, { mode: 0o700 });
  fs.chmodSync(file, 0o700);
}

const modeSetup = `
  const input = document.querySelector('#input');
  input.value = '帮我看看这个半句话';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const draftBefore = input.value;
  const convBefore = document.querySelector('#conv-title').textContent;
  const groupHiddenBefore = document.querySelector('#group-chat-view').hidden;
  `;
function script({ mode, place, group }) {
  return `(async () => {
  const errors = [];
  const conversationIdentity = () => window.__panelDev?.activeConv()?.key || null;
  const groupIdentity = () => document.querySelector('#group-chat-view')?.dataset.groupId || null;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  ${group ? `
  document.querySelector('#btn-group-chat').click();
  await wait(900);
  const groupInput = document.querySelector('.gc-input-box textarea');
  if (!groupInput) errors.push('group textarea missing');
  else {
    groupInput.value = '群聊里打了半句话';
    groupInput.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const draftBefore = groupInput ? groupInput.value : '';
  const convBefore = document.querySelector('#conv-title').textContent;
  const groupHiddenBefore = document.querySelector('#group-chat-view').hidden;
  ` : modeSetup}
  const keyBefore = conversationIdentity();
  const groupBefore = groupIdentity();
  let clicked = null;
  if (${JSON.stringify(place)} === 'settings') {
    document.querySelector('#btn-settings').click();
    let envRow = null;
    for (let i = 0; i < 24 && !envRow; i++) {
      await wait(250);
      envRow = [...document.querySelectorAll('.set-row')].find(node => (node.querySelector('b') || {}).textContent === '环境与登录');
    }
    const open = envRow && [...envRow.querySelectorAll('button')].find(node => node.textContent.trim() === '打开');
    if (!open) errors.push('environment login row missing');
    else open.click();
    let button = null;
    for (let i = 0; i < 60 && !button; i++) {
      await wait(250);
      button = document.querySelector('[data-claude-login]');
    }
    if (!button) errors.push('settings login button missing');
    else { clicked = button.textContent; button.click(); }
  } else {
    let chip = document.querySelector('#pill-login');
    for (let i = 0; i < 40 && (!chip || chip.classList.contains('hidden')); i++) {
      await wait(250);
      chip = document.querySelector('#pill-login');
    }
    if (!chip || chip.classList.contains('hidden')) errors.push('composer login chip missing');
    else { clicked = chip.textContent; chip.click(); }
  }
  await wait(700);
  const modalDuring = document.querySelectorAll('.modal-mask').length;
  let toastsSeen = [];
  ${mode === 'cancel' ? `
  await wait(400);
  const cancel = [...document.querySelectorAll('.modal-mask button')].find(node => node.textContent.includes('取消登录'));
  if (!cancel) errors.push('cancel button missing');
  else cancel.click();
  await wait(1200);
  toastsSeen = [...document.querySelectorAll('.toast')].map(node => node.textContent);
  ` : `
  for (let i = 0; i < 24 && !toastsSeen.length; i++) {
    await wait(250);
    toastsSeen = [...document.querySelectorAll('.toast')].map(node => node.textContent);
  }
  if (${JSON.stringify(mode)} === 'success') {
    for (let i = 0; i < 40 && !(window.crabClaudeAuth && window.crabClaudeAuth.loggedIn === true); i++) await wait(250);
  }
  await wait(400);
  `}
  const groupInputAfter = document.querySelector('.gc-input-box textarea');
  const toasts = [...document.querySelectorAll('.toast')].map(node => node.textContent);
  return {
    errors, clicked, modalDuring, toastsSeen,
    keyBefore, keyAfter: conversationIdentity(), groupBefore, groupAfter: groupIdentity(),
    groupFocused: !!document.activeElement?.matches('.gc-input-box textarea'),
    windowFocused: document.hasFocus(),
    convBefore, convAfter: document.querySelector('#conv-title').textContent,
    draftBefore, draftAfter: ${group ? "(groupInputAfter ? groupInputAfter.value : '')" : "document.querySelector('#input').value"},
    groupHiddenBefore, groupHiddenAfter: document.querySelector('#group-chat-view').hidden,
    focus: document.activeElement && document.activeElement.id,
    modals: document.querySelectorAll('.modal-mask').length,
    chipVisible: !!document.querySelector('#pill-login') && !document.querySelector('#pill-login').classList.contains('hidden'),
    auth: window.crabClaudeAuth || null,
    loginStatus: (document.querySelector('[data-claude-login-status]') || {}).textContent || '',
    setupCard: (document.querySelector('[data-setup-key="claude"]') || {}).textContent || '',
    loginButtons: (() => {
      const card = document.querySelector('[data-setup-key="claude"]');
      return card ? [...card.querySelectorAll('button')].map(node => ({ text: node.textContent, attrs: [...node.attributes].map(a => a.name) })) : [];
    })(),
    toasts,
  };
})()`;
}

const groupSeed = {
  groups: [{
    id: 'grp-acceptance1', name: '登录验收群', topic: '', cwd: '', executionMode: 'auto', rounds: 1,
    members: [{
      id: 'm-acceptance1', name: 'Claude', engineType: 'claude', engineId: 'claude', engineLabel: 'Claude',
      roleId: 'ceo-pm', roleName: 'CEO', color: '#8a8f98', customPrompt: '',
      isLeader: true, canWrite: true,
    }],
    createdAt: 1, updatedAt: 1,
  }],
  customRoles: [],
};

function runScenario({ name, mode, place, group = false }) {

  const root = path.join(outputDir, 'work', name);
  fs.rmSync(root, { recursive: true, force: true });
  const home=path.resolve(root,'home');
  const gate=path.join(home,'.config/claude-netguard/logs/state.json');
  fs.mkdirSync(path.dirname(gate),{recursive:true});
  const gateStatus=mode==='closed'?'CLOSED':'OPEN';
  fs.writeFileSync(gate,JSON.stringify({status:gateStatus,ts:new Date(Date.now()-(mode==='stale'?300000:0)).toISOString()}));
  const data = path.join(root, 'data');
  const state = path.join(root, 'state.json');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(state, JSON.stringify({ loggedIn: false, authMethod: 'none' }));
  if (group) fs.writeFileSync(path.join(data, 'group-chats.json'), JSON.stringify(groupSeed));
  const claude = path.join(root, 'fake-claude.sh');
  const chrome = path.join(root, 'fake-chrome.sh');
  wrapper(claude, path.join(fixtureDir, 'fake-claude.cjs'));
  wrapper(chrome, path.join(fixtureDir, 'fake-chrome.cjs'));
  const steps = path.join(root, 'steps.json');
  fs.writeFileSync(steps, JSON.stringify([{ wait: 3500, js: script({ mode, place, group }) }]));
  const logFile = path.join(outputDir, `${name}.log`);
  const out = fs.createWriteStream(logFile);
  const env = {
    HOME: home,
    CD_HELPERS_FILE:path.join(root,'inherited-bad-path','helpers.json'),
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR,
    USER: process.env.USER,
    LOGNAME: process.env.LOGNAME,
    CD_DEV_SCRIPT: steps,
    CD_CLAUDE_LOGIN_TEST_BIN: claude,
    CD_CLAUDE_LOGIN_TEST_CHROME: chrome,
    FAKE_CLAUDE_STATE: state,
    FAKE_LOGIN_MODE: mode,
    CD_DATA_DIR: data,
    CRAB_GPT_WORKBENCH: '1',
  };
  return new Promise((resolve) => {
    const child = spawn(appBin, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; out.write(chunk); });
    child.stderr.on('data', (chunk) => { stderr += chunk; out.write(chunk); });
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, 60000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      out.end();
      const results = stdout.split('\n').filter((line) => line.startsWith('[dev] ')).map((line) => {
        try { return JSON.parse(line.slice(6)); } catch { return { raw: line.slice(6) }; }
      }).filter((value) => value && typeof value === 'object' && 'modals' in value);
      resolve({ name, mode, place, group, exit: code, result: results[results.length - 1] || null, stderr: stderr.slice(-2000) });
    });
  });
}

(async () => {
  const scenarios = [
    { name: '保护关闭', mode: 'closed', place: 'composer' },
    { name: '状态过期', mode: 'stale', place: 'composer' },
    { name: '普通对话-输入区成功', mode: 'success', place: 'composer' },
    { name: '普通对话-输入区取消', mode: 'cancel', place: 'composer' },
    { name: '普通对话-输入区未完成', mode: 'reject', place: 'composer' },
    { name: '普通对话-设置入口成功', mode: 'success', place: 'settings' },
    { name: '群聊-设置入口成功', mode: 'success', place: 'settings', group: true },
    { name: '群聊-设置入口取消', mode: 'cancel', place: 'settings', group: true },
    { name: '群聊-设置入口拒绝', mode: 'reject', place: 'settings', group: true },
    { name: '普通对话-设置入口取消', mode: 'cancel', place: 'settings' },
  ];
  const only = process.env.ACCEPTANCE_ONLY || '';
  const chosen = only ? scenarios.filter(item => item.name.includes(only)) : scenarios;
  if (!chosen.length) throw Error('没有匹配的测试');
  const results = [];
  for (const scenario of chosen) results.push(await runScenario(scenario));
  fs.writeFileSync(path.join(outputDir, '验收记录.json'), JSON.stringify({
    app: appPath,
    scope: '签名候选 App 实际按钮；隔离数据目录；假 CLI 与假浏览器，仅模拟授权窗口与回环回调，不含真实 OAuth、真实账号或模型任务。',
    results,
  }, null, 2));
  for (const item of results) {
    const r=item.result;
    const ok=item.exit===0 && r && !r.errors.length && r.clicked==='登录 Claude' &&
      r.keyBefore && r.keyBefore===r.keyAfter && r.draftBefore && r.draftAfter===r.draftBefore &&
      r.groupHiddenBefore===r.groupHiddenAfter && r.groupBefore===r.groupAfter &&
      (!item.group || r.groupAfter==='grp-acceptance1') &&
      (item.mode==='success' ? r.auth?.loggedIn && r.modals===0 && (item.group?r.groupFocused:r.focus==='input')
        : !r.auth?.loggedIn && r.toastsSeen.some(msg=>msg.includes(({cancel:'已取消',reject:'没有完成',closed:'网络护栏',stale:'网络护栏'})[item.mode]))) &&
      !fs.existsSync(path.join(outputDir,'work',item.name,'inherited-bad-path'));
    console.log(item.name, ok?'PASS':'FAIL',r?.toastsSeen,r?.focus,r?.groupFocused);
    if (!ok) process.exitCode=1;
  }
})();
