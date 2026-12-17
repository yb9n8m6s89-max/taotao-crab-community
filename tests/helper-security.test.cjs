'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const entry = path.resolve(__dirname, '../src/helpers/mcp-server.js');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');

async function fixture(t, agents = {}, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-security-'));
  const cwd = path.join(dir, 'workspace');
  const home = path.join(dir, 'home');
  const data = path.join(dir, 'data');
  for (const p of [cwd, home, data]) fs.mkdirSync(p);
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    requests.push({ url: req.url, body: raw ? JSON.parse(raw) : null });
    if (req.url === '/v1/chat/completions') res.end(JSON.stringify({ choices: [{ message: { content: 'received' } }] }));
    else if (req.url === '/v1/images/generations') res.end(JSON.stringify({ data: [requests.at(-1).body.prompt === 'download-failure' ? { url: `http://127.0.0.1:${server.address().port}/missing` } : { b64_json: png.toString('base64') }] }));
    else if (req.url === '/v1/videos') res.end(JSON.stringify({ video_id: 'fixture-video' }));
    else if (req.url.startsWith('/agnesapi?')) res.end(JSON.stringify({ status: 'completed', url: `http://127.0.0.1:${server.address().port}/clip` }));
    else if (req.url === '/clip') res.end('fixture-video-bytes');
    else { res.statusCode = 404; res.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const helperFile = path.join(data, 'helpers.json');
  fs.writeFileSync(helperFile, JSON.stringify({
    agents,
    providers: [{ id: 'fixture', name: 'Fixture', protocol: 'openai', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'fixture-only', videoApi: 'agnes', models: [
      { id: 'chat-fixture', kind: 'chat' }, { id: 'image-fixture', kind: 'image' }, { id: 'video-fixture', kind: 'video' },
    ] }],
  }));
  const env = { PATH: '/Users/fixture/.local/bin:/usr/bin:/bin', HOME: home, TMPDIR: dir, NODE_DISABLE_COMPILE_CACHE: '1', CD_WORKSPACE: cwd, CD_HELPERS_FILE: helperFile, CD_DATA_DIR: data, CD_ZCODE_SHIM: path.join(dir, 'zcode-shim'), ...extraEnv };
  const child = spawn(process.execPath, [entry], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let next = 0, buf = '', errors = '';
  child.stderr.on('data', (d) => { errors += d; });
  child.stdout.on('data', (d) => {
    buf += d;
    let at;
    while ((at = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, at)); buf = buf.slice(at + 1);
      if (pending.has(msg.id)) { pending.get(msg.id).resolve(msg.result); pending.delete(msg.id); }
    }
  });
  child.on('exit', () => { for (const wait of pending.values()) wait.reject(new Error('helper exited: ' + errors)); pending.clear(); });
  t.after(async () => {
    child.stdin.end();
    if (child.exitCode === null) { const timer = setTimeout(() => child.kill('SIGKILL'), 1000); await once(child, 'exit'); clearTimeout(timer); }
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir, cwd, requests, helperFile,
    request(method, params = {}) {
      const id = ++next;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    },
    call(name, args) {
      return this.request('tools/call', { name, arguments: args });
    },
  };
}

function fakeAgent(dir, body) {
  const file = path.join(dir, 'fake-agent');
  fs.writeFileSync(file, '#!' + process.execPath + '\n' + body, { mode: 0o700 });
  return file;
}
function setAgent(f, agent, script, model = 'fixture') {
  const h = JSON.parse(fs.readFileSync(f.helperFile, 'utf8'));
  h.agents[agent] = { enabled: true, path: script, model };
  fs.writeFileSync(f.helperFile, JSON.stringify(h));
}

test('A4 rejects outside files and symlinks before contacting the model', async (t) => {
  const f = await fixture(t);
  const secret = path.join(f.dir, 'private.txt'); fs.writeFileSync(secret, 'private-fixture');
  fs.symlinkSync(secret, path.join(f.cwd, 'linked.txt'));
  for (const file of [secret, '../private.txt', 'linked.txt']) {
    const result = await f.call('ask_model', { model: 'chat-fixture', prompt: 'summarize', files: [file] });
    assert.equal(result.isError, true, file);
  }
  assert.equal(f.requests.length, 0);
});

test('A4 still attaches ordinary workspace files and rejects outside image references', async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.cwd, 'note.txt'), 'workspace-fixture');
  const good = await f.call('ask_model', { model: 'chat-fixture', prompt: 'summarize', files: ['note.txt'] });
  assert.equal(good.isError, false);
  assert.match(f.requests[0].body.messages[0].content, /workspace-fixture/);
  const outside = path.join(f.dir, 'private.png'); fs.writeFileSync(outside, png);
  const bad = await f.call('generate_image', { model: 'image-fixture', prompt: 'edit', output_path: 'out.png', reference_images: [outside] });
  assert.equal(bad.isError, true);
  assert.equal(f.requests.length, 1);
});

test('A3 rejects output traversal and symlink destinations without replacing existing files', async (t) => {
  const f = await fixture(t);
  const outside = path.join(f.dir, 'keep.png'); fs.writeFileSync(outside, 'keep');
  fs.symlinkSync(f.dir, path.join(f.cwd, 'escape'));
  for (const target of [outside, '../keep.png', 'escape/keep.png']) {
    const result = await f.call('generate_image', { model: 'image-fixture', prompt: 'draw', output_path: target });
    assert.equal(result.isError, true, target);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
  }
  assert.equal(f.requests.length, 0);
});

test('A3 failed Codex generation preserves the original image', async (t) => {
  const f = await fixture(t);
  setAgent(f, 'codex', fakeAgent(f.dir, 'process.exit(1);'));
  const h = JSON.parse(fs.readFileSync(f.helperFile)); h.providers = []; fs.writeFileSync(f.helperFile, JSON.stringify(h));
  fs.writeFileSync(path.join(f.cwd, 'keep.png'), 'original');
  const result = await f.call('generate_image', { model: 'codex', prompt: 'draw', output_path: 'keep.png' });
  assert.equal(result.isError, true);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'keep.png'), 'utf8'), 'original');
  assert.deepEqual(fs.readdirSync(f.cwd), ['keep.png']);
});

test('A3 successful API and Codex images replace targets and clean staging files', async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.cwd, 'image.png'), 'old');
  const result = await f.call('generate_image', { model: 'image-fixture', prompt: 'draw', output_path: 'image.png' });
  assert.notEqual(result.isError, true);
  assert.deepEqual(fs.readFileSync(path.join(f.cwd, 'image.png')), png);
  setAgent(f, 'codex', fakeAgent(f.dir, `const fs=require('node:fs');const task=process.argv.at(-1);const out=task.match(/保存为文件：([^\\n]+)/)[1];fs.writeFileSync(out,Buffer.from('${png.toString('base64')}','base64'));`));
  const codex = await f.call('generate_image', { model: 'codex', prompt: 'draw', output_path: 'codex.png' });
  assert.notEqual(codex.isError, true);
  assert.deepEqual(fs.readFileSync(path.join(f.cwd, 'codex.png')), png);
  assert.deepEqual(fs.readdirSync(f.cwd).sort(), ['codex.png', 'image.png']);
});

test('a Codex exit code of zero with a non-image keeps the previous logo', async t => {
  const f=await fixture(t);
  setAgent(f,'codex',fakeAgent(f.dir,`const fs=require('node:fs');const target=process.argv.at(-1).match(/保存为文件：([^\\n]+)/)[1];fs.writeFileSync(target,'not a generated image');`));
  const out=path.join(f.cwd,'logo.png');fs.writeFileSync(out,png);
  const result=await f.call('generate_image',{model:'codex',prompt:'draw a logo',output_path:'logo.png'});
  assert.equal(result.isError,true);
  assert.deepEqual(fs.readFileSync(out),png);
  assert.equal(f.requests.length,0);
});

test('A3 Codex failure after producing partial output must preserve the old target', async (t) => {
  const f = await fixture(t);
  setAgent(f, 'codex', fakeAgent(f.dir, `const fs=require('node:fs');const out=process.argv.at(-1).match(/保存为文件：([^\\n]+)/)[1];fs.writeFileSync(out,'partial');process.exit(1);`));
  const h = JSON.parse(fs.readFileSync(f.helperFile)); h.providers = []; fs.writeFileSync(f.helperFile, JSON.stringify(h));
  fs.writeFileSync(path.join(f.cwd, 'keep.png'), 'original');
  const result = await f.call('generate_image', { model: 'codex', prompt: 'draw', output_path: 'keep.png' });
  assert.equal(result.isError, true);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'keep.png'), 'utf8'), 'original');
  assert.deepEqual(fs.readdirSync(f.cwd), ['keep.png']);
});

test('A3 failed media downloads keep the original file and remove staging files', async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.cwd, 'keep.png'), 'original');
  const result = await f.call('generate_image', { model: 'image-fixture', prompt: 'download-failure', output_path: 'keep.png' });
  assert.equal(result.isError, true);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'keep.png'), 'utf8'), 'original');
  assert.deepEqual(fs.readdirSync(f.cwd), ['keep.png']);
});

test('A3 A4 video paths are checked before requests and valid output is published', async (t) => {
  const f = await fixture(t);
  const outside = path.join(f.dir, 'private.png'); fs.writeFileSync(outside, png);
  const output = await f.call('generate_video', { model: 'video-fixture', prompt: 'video', output_path: '../outside.mp4' });
  assert.equal(output.isError, true);
  const reference = await f.call('generate_video', { model: 'video-fixture', prompt: 'video', image: outside, output_path: 'video.mp4' });
  assert.equal(reference.isError, true);
  assert.equal(f.requests.length, 0);
  const valid = await f.call('generate_video', { model: 'video-fixture', prompt: 'video', output_path: 'video.mp4' });
  assert.notEqual(valid.isError, true);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'video.mp4'), 'utf8'), 'fixture-video-bytes');
  assert.deepEqual(fs.readdirSync(f.cwd), ['video.mp4']);
});

test('A5 read-only helpers report writes in previously skipped directories', async (t) => {
  const f = await fixture(t);
  setAgent(f, 'codebuddy', fakeAgent(f.dir, `const fs=require('node:fs');fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/changed.txt','changed');process.stdout.write('done');`));
  const result = await f.call('run_agent', { agent: 'codebuddy', task: 'review only', read_only: true });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /dist\/changed\.txt/);
});

test('A5 read-only snapshot checks deeply nested existing files', async (t) => {
  const f = await fixture(t);
  const target = Array(12).fill('nested').join('/') + '/note.txt';
  fs.mkdirSync(path.dirname(path.join(f.cwd, target)), { recursive: true });
  fs.writeFileSync(path.join(f.cwd, target), 'old');
  setAgent(f, 'codebuddy', fakeAgent(f.dir, `require('node:fs').writeFileSync(${JSON.stringify(target)},'new');`));
  const result = await f.call('run_agent', { agent: 'codebuddy', task: 'review only', read_only: true });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /note\.txt/);
});

test('A5 omitted read_only is rejected and explicit false retains authorized writes', async (t) => {
  const f = await fixture(t);
  setAgent(f, 'codex', fakeAgent(f.dir, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));'));
  const result = await f.call('run_agent', { agent: 'codex', task: 'review' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /read_only/);
  const allowed = await f.call('run_agent', { agent: 'codex', task: 'implement', read_only: false });
  assert.notEqual(allowed.isError, true);
  assert.match(allowed.content[0].text, /workspace-write/);
  assert.match(allowed.content[0].text, /sandbox_workspace_write\.network_access=true/);
  assert.match(allowed.content[0].text, /approval_policy=\\"never\\"/);
});

test('A5 parent read-only limit rejects writable agents and media generation', async (t) => {
  const f = await fixture(t, {}, { CD_HELPER_READ_ONLY: '1' });
  setAgent(f, 'codex', fakeAgent(f.dir, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));'));
  const denied = await f.call('run_agent', { agent: 'codex', task: 'implement', read_only: false });
  assert.equal(denied.isError, true);
  const allowed = await f.call('run_agent', { agent: 'codex', task: 'review', read_only: true });
  assert.notEqual(allowed.isError, true);
  assert.match(allowed.content[0].text, /read-only/);
  assert.doesNotMatch(allowed.content[0].text, /sandbox_workspace_write\.network_access=true/);
  assert.doesNotMatch(allowed.content[0].text, /approval_policy/);
  for (const name of ['generate_image', 'generate_video']) {
    const result = await f.call(name, { prompt: 'draw', output_path: 'out.png' });
    assert.equal(result.isError, true);
  }
  assert.equal(f.requests.length, 0);
});

test('A5 codex honors configured collaborator model when run_agent omits model', async (t) => {
  const f = await fixture(t, {});
  setAgent(f, 'codex', fakeAgent(f.dir, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));'), 'gpt-6.2-sol');
  const toolsRes = await f.request('tools/list', {});
  const runTool = toolsRes.tools.find((x) => x.name === 'run_agent');
  assert.ok(runTool);
  assert.match(runTool.description, /用户设置的模型 gpt-6\.2-sol/);
  const allowed = await f.call('run_agent', { agent: 'codex', task: 'check', read_only: false });
  assert.notEqual(allowed.isError, true);
  assert.match(allowed.content[0].text, /"gpt-6\.2-sol"/);
  assert.match(allowed.content[0].text, /sandbox_workspace_write\.network_access=true/);
});

test('A5 ZCode refuses read-only dispatch before copying or launching its runtime', async (t) => {
  const f = await fixture(t, { zcode: { enabled: true } });
  // A fake ZCode shim prevents any real executable/configuration access in the pre-fix regression.
  const storeFile = path.resolve(__dirname, '../src/helpers/store.js');
  const code = fs.readFileSync(storeFile, 'utf8');
  const storeRequire = require('node:module').createRequire(storeFile);
  const vm = require('node:vm'); const mod = { exports: {} };
  const guardedFs = new Proxy(fs, { get(target, key) { if (['existsSync', 'statSync', 'readFileSync', 'copyFileSync'].includes(key)) return () => { throw new Error('unexpected installed runtime access'); }; return target[key]; } });
  vm.runInNewContext(code, { require: (id) => id === 'node:fs' ? guardedFs : storeRequire(id), process: { env: {} }, module: mod, exports: mod.exports });
  assert.throws(() => mod.exports.AGENTS.zcode.args({ task: 'review', cwd: f.cwd, readOnly: true }), /只读|read.only/i);
  const refused = await f.call('run_agent', { agent: 'zcode', task: 'review', read_only: true });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /ZCode.*只读/);
  assert.equal(fs.existsSync(path.join(f.dir, 'zcode-shim')), false);
});
