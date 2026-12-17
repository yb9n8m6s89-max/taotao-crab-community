'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadHelpers, saveHelpers, DEFAULT_HELPERS } = require('../src/helpers/store');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helpers-storage-'));
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, 'helpers.json'), warnings };
}
function configured() {
  const value = structuredClone(DEFAULT_HELPERS);
  value.enabled = false;
  value.extensions = { computer: false, mac: true, browser: false, glm: false };
  value.agents.codex = { enabled: true, model: 'fixture-model', note: 'preserved', timeoutMin: 7 };
  value.providers = [{ id: 'fixture', name: 'Fixture', protocol: 'openai', baseUrl: 'https://invalid.example/v1', apiKey: 'fixture-secret-never-log', models: [{ id: 'fixture-model', kind: 'chat', enabled: true }] }];
  value.customMcp = [{ id: 'fixture-mcp', type: 'stdio', command: '/fixture/tool', args: [], env: { FIXTURE: 'value' }, enabled: true }];
  return value;
}
function assertDisabled(value) {
  assert.equal(value.enabled, false);
  assert.ok(Object.values(value.extensions).every((enabled) => enabled === false));
  assert.ok(Object.values(value.agents).every((agent) => agent.enabled === false));
  assert.deepEqual(value.providers, []);
  assert.deepEqual(value.customMcp, []);
  assert.match(value.configWarning || '', /配置|损坏|关闭|恢复/);
}

test('B5 first install with no primary or backup preserves the original defaults', (t) => {
  const f = fixture(t);
  assert.deepEqual(loadHelpers(f.file), DEFAULT_HELPERS);
  assert.equal(f.warnings.length, 0);
  assert.deepEqual(fs.readdirSync(f.dir), []);
});

test('B5 normal helpers configuration preserves explicit settings and credentials', (t) => {
  const f = fixture(t), value = configured();
  fs.writeFileSync(f.file, JSON.stringify(value));
  assert.deepEqual(loadHelpers(f.file), value);
  assert.equal(f.warnings.length, 0);
});

test('B5 malformed JSON and valid JSON with invalid structure fail closed', async (t) => {
  for (const [label, value] of [
    ['truncated', '{'], ['null', 'null'], ['array', '[]'], ['string', '"hello"'], ['empty object', '{}'],
    ['enabled type', '{"enabled":"yes"}'], ['agent type', '{"agents":{"codex":true}}'],
    ['agent enabled type', '{"agents":{"codex":{"enabled":"yes"}}}'],
    ['extension type', '{"extensions":{"computer":"yes"}}'], ['providers type', '{"providers":{}}'],
    ['provider item', '{"providers":[null]}'], ['models type', '{"providers":[{"id":"p","models":{}}]}'],
    ['custom MCP args', '{"customMcp":[{"id":"m","args":"--bad"}]}'],
  ]) await t.test(label, (t) => {
    const f = fixture(t); fs.writeFileSync(f.file, value);
    assertDisabled(loadHelpers(f.file));
    assert.ok(f.warnings.length > 0);
    assert.equal(fs.readFileSync(f.file, 'utf8'), value);
  });
});

test('B5 valid backup is restored when primary is malformed without logging secrets', (t) => {
  const f = fixture(t), original = configured();
  fs.writeFileSync(f.file, '{');
  fs.writeFileSync(f.file + '.bak', JSON.stringify(original));
  const restored = loadHelpers(f.file);
  assert.deepEqual({ ...restored, configWarning: undefined }, { ...original, configWarning: undefined });
  assert.match(restored.configWarning || '', /备份|恢复/);
  assert.ok(f.warnings.length > 0);
  assert.doesNotMatch(f.warnings.join('\n'), /fixture-secret-never-log/);
});

test('B5 missing primary with damaged backup also disables every capability', (t) => {
  const f = fixture(t); fs.writeFileSync(f.file + '.bak', 'null');
  assertDisabled(loadHelpers(f.file));
  assert.ok(f.warnings.length > 0);
});

test('B5 both files with invalid schema disable every capability', (t) => {
  const f = fixture(t); fs.writeFileSync(f.file, '[]'); fs.writeFileSync(f.file + '.bak', '{"agents":null}');
  assertDisabled(loadHelpers(f.file));
  assert.ok(f.warnings.length > 0);
});

test('B5 save writes a private primary and a valid private backup', (t) => {
  const f = fixture(t), previous = configured(), next = configured();
  next.agents.codex.model = 'next-model';
  fs.writeFileSync(f.file, JSON.stringify(previous), { mode: 0o644 });
  saveHelpers(next, f.file);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file)), next);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file + '.bak')), previous);
  assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(f.file + '.bak').mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(f.dir).sort(), ['helpers.json', 'helpers.json.bak']);
});

test('B5 save rejects invalid settings before changing the primary or backup', (t) => {
  const f = fixture(t), value = JSON.stringify(configured());
  fs.writeFileSync(f.file, value); fs.writeFileSync(f.file + '.bak', value);
  for (const bad of [null, [], 'text', { enabled: true, extensions: { computer: 'yes' } }]) {
    assert.throws(() => saveHelpers(bad, f.file), /配置|格式|无效/);
    assert.equal(fs.readFileSync(f.file, 'utf8'), value);
    assert.equal(fs.readFileSync(f.file + '.bak', 'utf8'), value);
  }
});

test('B5 publication failure preserves the previous configuration and cleans temporary files', (t) => {
  const f = fixture(t), previous = configured();
  fs.writeFileSync(f.file, JSON.stringify(previous));
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (source, destination) => {
    if (destination === f.file) throw Object.assign(new Error('fixture publication failure'), { code: 'EIO' });
    return rename(source, destination);
  });
  assert.throws(() => saveHelpers({ ...previous, enabled: true }, f.file), /fixture publication failure/);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file)), previous);
  assert.deepEqual(fs.readdirSync(f.dir).sort(), ['helpers.json', 'helpers.json.bak']);
});

test('B5 saving after corrupt schema does not overwrite the last good backup', (t) => {
  const f = fixture(t), backup = configured();
  fs.writeFileSync(f.file, 'null');
  fs.writeFileSync(f.file + '.bak', JSON.stringify(backup));
  saveHelpers({ ...configured(), enabled: true }, f.file);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file + '.bak')), backup);
});

test('private voice service schema is validated before helpers primary or backup changes', t => {
  const f=fixture(t),value=configured();saveHelpers(value,f.file);const original=fs.readFileSync(f.file,'utf8');
  for(const voiceServices of [null,{version:1,services:[{id:'bad',url:'https://private.invalid'}]},{version:1,services:[],secret:'not-allowed'}]){
    assert.throws(()=>saveHelpers({...value,voiceServices},f.file),/配置|格式|无效/);
    assert.equal(fs.readFileSync(f.file,'utf8'),original);assert.equal(fs.existsSync(f.file+'.bak'),false);
  }
});
test('voice credentials survive private atomic helpers saves while malformed voice config restores a valid backup',t=>{
  const f=fixture(t),value=configured();value.voiceServices={version:1,services:[{id:'voice-fixture',vendor:'qwen',enabled:true,region:'cn-beijing',workspaceId:'fixture',auth:{mode:'api-key',apiKey:'SYNTHETIC-VOICE-KEY'},ttsModel:'qwen-audio-3.1-tts-flash',clonedVoices:[]}]};
  saveHelpers(value,f.file);saveHelpers({...value,enabled:true},f.file);assert.deepEqual(loadHelpers(f.file).voiceServices,value.voiceServices);
  assert.equal(fs.statSync(f.file).mode&0o777,0o600);assert.equal(fs.statSync(f.file+'.bak').mode&0o777,0o600);
  fs.writeFileSync(f.file,JSON.stringify({...value,voiceServices:{version:999,services:[]}}));
  assert.deepEqual(loadHelpers(f.file).voiceServices,value.voiceServices);assert.doesNotMatch(f.warnings.join('\n'),/SYNTHETIC-VOICE-KEY/);
});
