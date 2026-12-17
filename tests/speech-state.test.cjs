'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('C4 pure Swift speech state regression', { skip: process.platform !== 'darwin' }, async t => {
  const root = path.resolve(__dirname, '..');
  const cacheRoot = process.env.CD_SPEECH_TMPDIR || require('node:os').tmpdir();
  fs.mkdirSync(cacheRoot, { recursive: true });
  const work = fs.mkdtempSync(path.join(cacheRoot, 'speech-state-test-'));
  // Only the empty directory and symlink live on /tmp. Every compiler input,
  // cache and output lives on the external volume, through this ASCII alias.
  const aliasDir = fs.mkdtempSync('/tmp/taotao-speech-test-');
  try {
    const alias = path.join(aliasDir, 'work');
    fs.symlinkSync(work, alias, 'dir');
    fs.copyFileSync(path.join(root, 'scripts/SpeechSessionState.swift'), path.join(work, 'SpeechSessionState.swift'));
    fs.copyFileSync(path.join(__dirname, 'speech-state.test.swift'), path.join(work, 'SpeechStateTests.swift'));
    const cache = path.join(alias, 'module-cache');
    const env = { ...process.env, TMPDIR: alias, CLANG_MODULE_CACHE_PATH: cache, SWIFT_MODULECACHE_PATH: cache, XDG_CACHE_HOME: alias };
    const compiled = spawnSync('/usr/bin/swiftc', ['-module-cache-path', cache, path.join(alias,'SpeechSessionState.swift'), path.join(alias,'SpeechStateTests.swift'), '-o', path.join(alias,'speech-state-tests')], { cwd: aliasDir, env, encoding: 'utf8', timeout: 120000 });
    assert.equal(compiled.status, 0, JSON.stringify({status:compiled.status,signal:compiled.signal,error:compiled.error?.message,stderr:compiled.stderr,stdout:compiled.stdout}));
    const result = spawnSync(path.join(work, 'speech-state-tests'), [], { cwd: work, env, encoding: 'utf8', timeout: 10000 });
    assert.ok(result.status === 0 || result.status === 1, result.stderr || result.error?.message || String(result.signal));
    const rows = result.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.ok(rows.length >= 13, 'all scenario results must be present');
    for (const row of rows) await t.test(row.name, () => assert.deepEqual(row.errors, []));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(aliasDir, { recursive: true, force: true });
  }
});
