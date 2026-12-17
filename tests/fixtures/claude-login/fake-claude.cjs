'use strict';

// Deterministic stand-in for the guarded Claude CLI, used only by the packaged-app
// UI acceptance (CD_DEV_SCRIPT + CD_CLAUDE_LOGIN_TEST_BIN). It mirrors the real
// command surface: --version, auth status, auth login with a loopback callback.
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');

const stateFile = process.env.FAKE_CLAUDE_STATE;
const mode = process.env.FAKE_LOGIN_MODE || 'success';
const read = () => {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); }
  catch { return { loggedIn: false, authMethod: 'none' }; }
};
const write = value => fs.writeFileSync(stateFile, JSON.stringify(value));
const argv = process.argv.slice(2);

if (argv.includes('--version')) {
  process.stdout.write('9.9.9 (Claude Code)\n');
  process.exit(0);
}
if (argv[0] === 'auth' && argv[1] === 'status') {
  process.stdout.write(JSON.stringify(read()));
  process.exit(0);
}
if (argv[0] !== 'auth' || argv[1] !== 'login') process.exit(64);

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/callback') { res.writeHead(404); res.end(); return; }
  if (url.searchParams.get('state') !== mode) { res.writeHead(400); res.end('bad state'); return; }
  if (mode === 'reject') {
    res.writeHead(400, { 'content-type': 'text/plain' });
    res.end('denied');
    setTimeout(() => process.exit(1), 40);
    return;
  }
  write(mode === 'token'
    ? { loggedIn: true, authMethod: 'oauth_token' }
    : { loggedIn: true, authMethod: 'claude.ai' });
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('ok');
  setTimeout(() => process.exit(0), 40);
});
server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  const target = 'https://claude.com/cai/oauth/authorize?state=' + encodeURIComponent(mode) +
    '&redirect_uri=' + encodeURIComponent('http://localhost:' + port + '/callback');
  spawn(process.env.BROWSER, [target], { stdio: 'ignore' }).on('error', () => process.exit(2));
});
