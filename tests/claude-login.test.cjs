'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createClaudeLogin } = require('../src/claude-login');

function writeScript(file, body) {
  fs.writeFileSync(file, body, { mode: 0o700 });
  fs.chmodSync(file, 0o700);
}

// A disposable stand-in for the guarded CLI. It speaks only the two commands this
// module uses, writes the authorization URL through $BROWSER, and serves the same
// loopback callback shape as the real CLI.
function makeFixture(t, { mode = 'success', gate = 'OPEN', netguard = true, timeoutMs } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crab-claude-login-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const netguardDir = path.join(home, '.config/claude-netguard');
  if (netguard) {
    fs.mkdirSync(path.join(netguardDir, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(netguardDir, 'logs', 'state.json'), JSON.stringify({ status: gate, ts:new Date().toISOString() }));
  }
  const dataDir = path.join(root, 'data');
  const authState = path.join(root, 'auth-state.json');
  fs.writeFileSync(authState, JSON.stringify({ loggedIn: false, authMethod: 'none' }));
  const chromeRan = path.join(root, 'chrome-ran');
  const inner = path.join(root, 'fake-claude.cjs');
  const chromeInner = path.join(root, 'fake-chrome.cjs');

  writeScript(inner, `
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');
const stateFile = ${JSON.stringify(authState)};
const mode = ${JSON.stringify(mode)};
const read = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return { loggedIn: false, authMethod: 'none' }; } };
const write = value => fs.writeFileSync(stateFile, JSON.stringify(value));
const argv = process.argv.slice(2);
if (argv[0] === 'auth' && argv[1] === 'status') {
  const current = read();
  if (mode === 'slowstatus' && current.loggedIn) {
    setTimeout(() => { process.stdout.write(JSON.stringify(current)); process.exit(0); }, 4000);
  } else {
    process.stdout.write(JSON.stringify(current));
    process.exit(0);
  }
}
if (argv[0] !== 'auth' || (argv[1] !== 'status' && argv[1] !== 'login')) process.exit(64);
if (argv[0] === 'auth' && argv[1] === 'login') {
if (mode === 'invalid') {
  const child = spawn(process.env.BROWSER, ['http://evil.example/authorize'], { stdio: 'ignore' });
  child.on('error', () => process.exit(2));
} else {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/callback') { res.writeHead(404); res.end(); return; }
    if (url.searchParams.get('state') !== 'teststate') { res.writeHead(400); res.end('bad state'); return; }
    write(mode === 'token' ? { loggedIn: true, authMethod: 'oauth_token' } : { loggedIn: true, authMethod: 'claude.ai' });
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
    setTimeout(() => process.exit(0), 40);
  });
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    const target = 'https://claude.com/cai/oauth/authorize?state=teststate&redirect_uri=' + encodeURIComponent('http://localhost:' + port + '/callback');
    spawn(process.env.BROWSER, [target], { stdio: 'ignore' }).on('error', () => process.exit(2));
  });
}
}
`);
  writeScript(chromeInner, `
const fs = require('node:fs');
const args = process.argv.slice(2);
const url = new URL(args[args.length - 1]);
fs.writeFileSync(${JSON.stringify(chromeRan)}, url.href);
fs.writeFileSync(${JSON.stringify(chromeRan)}+'.zone', process.env.TZ||'');
const mode = ${JSON.stringify(mode)};
if (mode !== 'success' && mode !== 'token' && mode !== 'slowstatus') process.exit(0);
const callback = url.searchParams.get('redirect_uri');
const state = url.searchParams.get('state');
fetch(callback + '?code=fake&state=' + encodeURIComponent(state))
  .then(reply => process.exit(reply.ok ? 0 : 3))
  .catch(() => process.exit(4));
`);

  const claude = path.join(root, 'fake-claude.sh');
  writeScript(claude, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(inner)} "$@"\n`);
  const chrome = path.join(root, 'fake-chrome.sh');
  writeScript(chrome, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(chromeInner)} "$@"\n`);

  const login = createClaudeLogin({
    guardedClaudePath: claude, dataDir, home, chromePath: chrome, netguardDir,
    timeoutMs: timeoutMs ?? (mode === 'drop' ? 1200 : 6000), pollMs: 30,
  });
  return { login, authState, dataDir, chromeRan, home };
}

test('success: CLI writes the URL, isolated Chrome returns the callback, CLI confirms', async t => {
  const { login, authState, dataDir, home, chromeRan } = makeFixture(t);
  fs.writeFileSync(path.join(home,'.config/claude-netguard/netguard.env'),'NODE_TZ="Australia/Melbourne"');
  assert.deepEqual(login.ready(), { ok: true });
  const result = await login.login();
  assert.equal(result.status, 'complete');
  assert.equal(fs.readFileSync(chromeRan+'.zone','utf8'),'Australia/Melbourne');
  assert.equal(JSON.parse(fs.readFileSync(authState, 'utf8')).authMethod, 'claude.ai');
  assert.deepEqual(fs.readdirSync(dataDir), [], 'authorization scratch files are removed');
});

test('cancel: killing the waiting CLI never reports a login', async t => {
  const { login, authState } = makeFixture(t, { mode: 'cancel' });
  const pending = login.login();
  await delay(400);
  assert.deepEqual(login.cancel(), { status: 'cancelling' });
  const result = await pending;
  assert.equal(result.status, 'cancelled');
  assert.equal(JSON.parse(fs.readFileSync(authState, 'utf8')).loggedIn, false);
});

test('browser closed without approving: no success, no account change', async t => {
  const { login, authState } = makeFixture(t, { mode: 'drop' });
  const result = await login.login();
  assert.equal(result.status, 'failed');
  assert.match(result.message, /超时|没有完成/);
  assert.equal(JSON.parse(fs.readFileSync(authState, 'utf8')).loggedIn, false);
});

test('status confirmation is not cut off by the waiting timeout', async t => {
  const { login } = makeFixture(t, { mode: 'slowstatus', timeoutMs: 3000 });
  const result = await login.login();
  assert.equal(result.status, 'complete', result.message);
});

test('a non-claude.ai credential is not accepted as success', async t => {
  const { login } = makeFixture(t, { mode: 'token' });
  const result = await login.login();
  assert.equal(result.status, 'failed');
  assert.match(result.message, /没有确认登录状态/);
});

test('an invalid authorization URL fails closed before opening a browser', async t => {
  const { login, chromeRan } = makeFixture(t, { mode: 'invalid' });
  const result = await login.login();
  assert.equal(result.status, 'failed');
  assert.match(result.message, /授权链接无效/);
  assert.equal(fs.existsSync(chromeRan), false);
});

test('missing netguard or a closed gate refuses before spawning anything', async t => {
  const noGuard = makeFixture(t, { netguard: false });
  assert.equal(noGuard.login.ready().ok, false);
  assert.match(noGuard.login.ready().error, /网络护栏没有安装/);
  await assert.rejects(() => noGuard.login.login(), /网络护栏没有安装/);
  assert.equal(fs.existsSync(noGuard.chromeRan), false);

  const closed = makeFixture(t, { gate: 'CLOSED' });
  assert.equal(closed.login.ready().ok, false);
  assert.match(closed.login.ready().error, /网络护栏没有开启/);
  await assert.rejects(() => closed.login.login(), /网络护栏没有开启/);
  assert.equal(fs.existsSync(closed.chromeRan), false);
});

test('stale, future, missing and invalid protection timestamps stop before opening', async t => {
  const {login,home,chromeRan}=makeFixture(t);
  const file=path.join(home,'.config/claude-netguard/logs/state.json');
  for(const ts of [undefined,'bad',new Date(Date.now()-300000).toISOString(),new Date(Date.now()+60000).toISOString()]){
    fs.writeFileSync(file,JSON.stringify({status:'OPEN',ts}));
    assert.equal(login.ready().ok,false);
    await assert.rejects(login.login(),/网络护栏/);
    assert.equal(fs.existsSync(chromeRan),false);
  }
});
test('loss of protection while waiting for approval aborts the CLI and removes scratch files',async t=>{
  const {login,home,chromeRan,dataDir,authState}=makeFixture(t,{mode:'cancel'});
  const pending=login.login();
  for(let i=0;i<100 && !fs.existsSync(chromeRan);i++)await delay(30);
  assert.ok(fs.existsSync(chromeRan));
  fs.unlinkSync(path.join(home,'.config/claude-netguard/logs/state.json'));
  const result=await pending;
  assert.equal(result.status,'failed');
  assert.match(result.message,/保护已失效/);
  assert.equal(JSON.parse(fs.readFileSync(authState)).loggedIn,false);
  assert.deepEqual(fs.readdirSync(dataDir),[]);
});
test('candidate boot ignores inherited production and garbled paths, retaining isolated fixture support', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'crab-launch-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const work=require('../src/gpt-workbench');
  for(const dev of [false,true]){
    const env={CRAB_GPT_WORKBENCH:'1', CD_HELPERS_FILE:'/Volumes/ç¼/Claude/desktop-app/helpers.json',
      CD_DATA_DIR:dev?path.join(dir,'dev'):'/Volumes/缓存盘/Claude/desktop-app', CD_DEV_SCRIPT:dev?'fixture':''};
    work.configureWorkbench({getPath:()=>dir},env);
    require('../src/helpers-isolation').assertHelpersIsolation(env);
    assert.equal(env.CD_HELPERS_FILE,path.join(dir,dev?'dev':'TaotaoCrab-GPT','helpers.json'));
    work.initialHelpers(require('../src/helpers/store'),env.CD_HELPERS_FILE);
    assert.ok(fs.existsSync(env.CD_HELPERS_FILE));
  }
});
require('node:test')('隔离语言合并保留其他设置',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'locale-check-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.mkdirSync(path.join(dir,'Default'));const f=path.join(dir,'Default/Preferences');
 fs.writeFileSync(f,'{"intl":{"keep":true}}');
 require('../src/claude-login').preparePreferences(dir);
 assert.deepEqual(JSON.parse(fs.readFileSync(f)).intl,{keep:true,accept_languages:'en-US,en',selected_languages:'en-US,en'});
});
