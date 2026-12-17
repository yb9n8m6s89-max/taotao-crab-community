// Native acceptance on a logged-in Mac with Accessibility and Screen Recording
// granted to the caller. Example: node scripts/verify-window-control.cjs
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {once} = require('node:events');

async function verify() {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crab-ax-'));
  const appDir = path.join(dir, 'CrabWindowFixture.app', 'Contents');
  const bundle = 'local.crab.test.window' + process.pid;
  const helper = process.argv[2] || path.join(dir, 'crab-window-mcp');
  const children = [];
  const timeout = setTimeout(() => { for (const p of children) p.kill('SIGKILL'); }, 45000);
  try {
    fs.mkdirSync(path.join(appDir, 'MacOS'), {recursive: true});
    fs.writeFileSync(path.join(appDir, 'Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>fixture</string><key>CFBundleIdentifier</key><string>${bundle}</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>`);
    const fixtureBin = path.join(appDir, 'MacOS/fixture');
    execFileSync('xcrun', ['swiftc', path.join(root, 'tests/fixtures/window-control/main.swift'), '-o', fixtureBin]);
    if (!process.argv[2]) execFileSync('xcrun', ['swiftc', '-O', '-swift-version', '5', path.join(root, 'src/window-control/main.swift'), '-o', helper]);
    const fixture = spawn(fixtureBin, ['--bubbles'], {stdio: ['ignore','pipe','inherit']});
    children.push(fixture);
    assert.match(String((await once(fixture.stdout, 'data'))[0]), /READY/);
    // A direct caller can still send a hidden tool name. Test the server's
    // enforcement separately from discovery, even without valid window handles.
    const readOnlyInput = [
      {id:1,method:'tools/list'},
      ...['launch_app','press','set_text','press_many'].map((name,i)=>({id:i+2,method:'tools/call',params:{name,arguments:{window:'any',element:'any',text:'denied'}}}))
    ].map(row=>JSON.stringify({jsonrpc:'2.0',...row})).join('\n')+'\n';
    const replies = execFileSync(helper,['--read-only'],{input:readOnlyInput,encoding:'utf8',timeout:5000}).trim().split('\n').map(row=>JSON.parse(row).result);
    assert.deepEqual(replies[0].tools.map(t=>t.name),['list_apps','list_windows','read_window','screenshot']);
    for(const result of replies.slice(1)){
      assert.equal(result.isError,true);
      assert.match(result.content[0].text,/read-only/);
    }
    const child = spawn(helper, [], {stdio: ['pipe','pipe','inherit']});
    children.push(child);
    const lines = createInterface({input: child.stdout, crlfDelay: Infinity})[Symbol.asyncIterator]();
    let seq = 0;
    async function rpc(method, params) {
      const id = ++seq;
      child.stdin.write(JSON.stringify({jsonrpc: '2.0', method, params, id}) + '\n');
      const {done, value} = await lines.next();
      assert.equal(done, false, 'MCP closed before replying to ' + method);
      const msg = JSON.parse(value);
      assert.equal(msg.id, id);
      assert.ok(msg.result, JSON.stringify(msg.error));
      return msg.result;
    }
    const call = (name, args) => rpc('tools/call', {name, arguments: args});
    const data = async (name, args) => {
      const result = await call(name, args);
      assert.ok(!result.isError, result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    assert.equal((await rpc('initialize', {protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}})).protocolVersion, '2025-06-18');
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', method:'notifications/initialized'}) + '\n');
    assert.deepEqual((await rpc('tools/list')).tools.map(t => t.name), ['list_apps','launch_app','list_windows','read_window','press_many','press','set_text','screenshot']);
    assert.ok((await call('launch_app', {bundle_id:'invalid.crab.missing.fixture'})).isError);
    const wins = await data('list_windows', {bundle_id: bundle});
    assert.equal(wins.length, 2);
    const a = wins.find(w => w.title.endsWith('0')).window;
    const b = wins.find(w => w.title.endsWith('1')).window;
    const read = async window => (await data('read_window', {window})).elements;
    const rows = await read(a);
    const field = rows.find(e => e.editable).element;
    const save = rows.find(e => e.title === 'Save' && e.pressable).element;
    assert.equal((await call('set_text', {window:b, element:field, text:'wrong'})).isError, true);
    await data('set_text', {window:a, element:field, text:'fixture ✓'});
    await data('press', {window:a, element:save});
    let updated;
    for (let i = 0; i < 25; i++) {
      updated = await read(a);
      if (updated.some(e => e.value === 'Saved: fixture ✓')) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(updated.some(e => e.value === 'Saved: fixture ✓'), 'The target did not publish the expected label');
    assert.equal((await call('press', {window:a, element:save})).isError, true, 'Old snapshot must be invalidated');
    assert.ok((await read(b)).some(e => e.value === 'Initial 1'));
    const start = Date.now();
    const compact = await data('read_window', {window:a, compact:true});
    const group = compact.button_groups.find(g => g.count === 120);
    assert.ok(group?.group);
    assert.equal(compact.truncated, false);
    const args = {window:a, group:group.group, expected_count:120};
    assert.ok((await call('press_many', {...args, expected_count:119})).isError);
    assert.ok((await call('press_many', {...args, window:b})).isError);
    assert.equal((await data('press_many', args)).accepted, 120);
    assert.ok((await read(a)).some(e => e.value === 'Popped 120/120'));
    console.log('PASS 120 background buttons, compact read + batch press + result read, zero screenshots, elapsed ' + (Date.now() - start) + ' ms including two rejected requests');
    assert.ok((await call('press_many', args)).isError, 'single-use group');
    const other = await data('read_window', {window:b, compact:true});
    const partial = other.button_groups.find(g => g.count === 120);
    assert.ok(partial?.group, 'second window still has 120 enabled buttons');
    const fresh = await data('read_window', {window:b, compact:true});
    assert.ok((await call('press_many', {window:b, group:partial.group, expected_count:120})).isError, 'group expires on refresh');
    assert.ok(fresh.button_groups.some(g => g.count === 120));
    const shot = await call('screenshot', {window:a});
    assert.ok(!shot.isError, shot.content[0].text);
    const image = shot.content[0];
    assert.equal(image.mimeType, 'image/jpeg');
    const ocr = JSON.parse(shot.content.find(block => block.type === 'text').text);
    assert.equal(ocr.source, 'window_ocr');
    assert.ok(ocr.recognized_regions > 0);
    assert.match(ocr.lines.join(' '), /120\s*\/\s*120/);
    assert.ok(!ocr.lines.some(line => line.includes('Initial 1')), 'only selected window text');
    const jpeg = Buffer.from(image.data, 'base64');
    assert.equal(jpeg.readUInt16BE(0), 0xffd8);
    assert.ok(jpeg.length > 1000);
    console.log('PASS read-only tool discovery and raw mutation refusal, MCP initialize/list, two background windows, cross-window rejection, AX set/press, verified label, stale handle rejection, second window intact, JPEG bytes=' + jpeg.length);
  } finally {
    clearTimeout(timeout);
    for (const p of children) p.kill('SIGKILL');
    fs.rmSync(dir, {recursive:true,force:true});
  }
}
verify().catch(error => { console.error(error.message); process.exitCode = 1; });
