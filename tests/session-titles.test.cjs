'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { projectName, formatTitle, resolveTitle, createTitleService } = require('../src/session-titles');
const tempRoot = (process.env.CD_TEST_TMP || require('node:os').tmpdir());
const input = (id = 'session-a', extra = {}) => ({ id, cwd: '/synthetic/workspace', project: '桃桃的螃蟹', firstMessage: '全面检查这个项目并修复问题', isNew: true, firstTurnComplete: true, ...extra });
const deferred = () => { let resolve, reject; const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; }); return { promise, resolve, reject }; };
function fixture(t, name = '123456') {
  fs.mkdirSync(tempRoot, { recursive: true });
  const dir = fs.mkdtempSync(path.join(tempRoot, 'session-titles-'));
  const cwd = path.join(dir, name); fs.mkdirSync(cwd);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, cwd, put: (name, text) => fs.writeFileSync(path.join(cwd, name), text) };
}

test('C5 task titles contain at most 12 Unicode code points and no repeated project prefix', () => {
  assert.equal(formatTitle('桃桃的螃蟹', '桃桃的螃蟹 · 全面代码审查'), '桃桃的螃蟹 · 全面代码审查');
  assert.equal(formatTitle('桃桃的螃蟹', '  第一行\n第二行  '), '桃桃的螃蟹 · 第一行 第二行');
  const task = '😀'.repeat(13);
  assert.equal(formatTitle('项目', task), '项目 · ' + '😀'.repeat(11) + '…');
  assert.equal(formatTitle('项目', '😀'.repeat(12)), '项目 · ' + '😀'.repeat(12));
  assert.equal(formatTitle('', ''), '项目 · 新对话');
});
test('C5 custom config and CLI titles remain exact and outrank every automatic source', () => {
  const values = input('a', { configTitle: '  手动标题，故意很长也必须原样保留  ', customTitle: 'CLI 自定义', aiTitle: 'CLI 自动', generatedTask: '生成任务' });
  assert.equal(resolveTitle(values), values.configTitle);
  delete values.configTitle; assert.equal(resolveTitle(values), 'CLI 自定义');
  delete values.customTitle; assert.equal(resolveTitle(values), '桃桃的螃蟹 · CLI 自动');
  delete values.aiTitle; assert.equal(resolveTitle(values), '桃桃的螃蟹 · 生成任务');
  delete values.generatedTask; assert.equal(resolveTitle(values), '桃桃的螃蟹 · 全面检查这个项目并修复…');
});
test('C5 readable workspace folder names take precedence over package metadata', t => {
  const f = fixture(t, '我的工作室'); f.put('package.json', JSON.stringify({ productName: '不应覆盖文件夹名' }));
  assert.equal(projectName(f.cwd), '我的工作室');
  assert.equal(projectName(''), '项目');
});
test('C5 technical kebab and underscore folder names prefer productName, README, package name, then original folder', t => {
  for (const name of ['claude-desktop', 'crab_desktop']) {
    const f = fixture(t, name); f.put('package.json', JSON.stringify({ productName: '桃桃的螃蟹', name: 'crab-package' }));
    f.put('README.md', '# 螃蟹工作室'); assert.equal(projectName(f.cwd), '桃桃的螃蟹');
    f.put('package.json', JSON.stringify({ name: 'crab-package' })); assert.equal(projectName(f.cwd), '螃蟹工作室');
    fs.unlinkSync(path.join(f.cwd, 'README.md')); assert.equal(projectName(f.cwd), 'crab-package');
    f.put('package.json', '{}'); assert.equal(projectName(f.cwd), name);
  }
});
test('C5 numeric, UUID and opaque folder names use package productName then name', t => {
  for (const name of ['20261027', '019a1234-5678-7abc-8def-123456789abc', 'repo-8a71f3b46e1d9270ac34']) {
    const f = fixture(t, name); f.put('package.json', JSON.stringify({ productName: '桃桃的螃蟹', name: 'crab-desktop' }));
    assert.equal(projectName(f.cwd), '桃桃的螃蟹');
    f.put('package.json', JSON.stringify({ productName: '', name: '@studio/crab' }));
    assert.equal(projectName(f.cwd), '@studio/crab');
  }
});
test('C5 README first heading is a bounded fallback, including a large document and malformed package', t => {
  const f = fixture(t); f.put('package.json', '{bad');
  f.put('README.md', '\n说明\n\n# **图片工作室**\n' + 'x'.repeat(100000));
  assert.equal(projectName(f.cwd), '图片工作室');
  f.put('README.md', '图片工作室\n===========\n'); assert.equal(projectName(f.cwd), '图片工作室');
  f.put('README.md', 'x'.repeat(20000) + '\n# 太迟的标题\n'); assert.equal(projectName(f.cwd), '123456');
});
test('C5 project metadata rejects links outside the workspace and non-regular files', t => {
  const f = fixture(t), external = path.join(f.dir, 'outside.json');
  fs.writeFileSync(external, JSON.stringify({ productName: '不应读取' }));
  fs.symlinkSync(external, path.join(f.cwd, 'package.json'));
  fs.mkdirSync(path.join(f.cwd, 'README.md')); assert.equal(projectName(f.cwd), '123456');
  fs.unlinkSync(path.join(f.cwd, 'package.json'));
  f.put('inside.json', JSON.stringify({ productName: '允许的工作区内文件' }));
  fs.symlinkSync(path.join(f.cwd, 'inside.json'), path.join(f.cwd, 'package.json'));
  assert.equal(projectName(f.cwd), '允许的工作区内文件');
});
test('C5 oversized package JSON is skipped before parsing', t => {
  const f = fixture(t); f.put('package.json', JSON.stringify({ padding: 'x'.repeat(70000), productName: '不应读取' }));
  f.put('README.md', '# 安全备用标题'); assert.equal(projectName(f.cwd), '安全备用标题');
});
test('C5 generation is eligible only after the first turn of a new non-custom conversation', async () => {
  let calls = 0; const service = createTitleService({ generate: async () => { calls++; return '任务'; } });
  for (const extra of [{isNew:false}, {firstTurnComplete:false}, {configTitle:'手改'}, {customTitle:'CLI 手改'}, {aiTitle:'CLI 自动'}, {firstMessage:''}]) {
    await service.afterFirstTurn(input(JSON.stringify(extra), extra));
  }
  assert.equal(calls, 0);
  await service.afterFirstTurn(input('eligible')); assert.equal(calls, 1);
});
test('C5 concurrent generation deduplicates and only receives the first 500 raw Unicode code points', async () => {
  const d = deferred(), seen = [], firstMessage = '\n ' + '😀'.repeat(600);
  const service = createTitleService({ generate: message => { seen.push(message); return d.promise; } });
  const a = service.afterFirstTurn(input('a', {firstMessage})), b = service.afterFirstTurn(input('a', {firstMessage}));
  await Promise.resolve(); assert.equal(seen.length, 1); assert.equal(seen[0], '\n ' + '😀'.repeat(498));
  assert.equal(typeof seen[0], 'string');
  d.resolve('全面代码审查');
  assert.equal(await a, '桃桃的螃蟹 · 全面代码审查'); assert.equal(await b, await a);
  assert.equal(service.get(input('a')), await a);
  await service.afterFirstTurn(input('a')); assert.equal(seen.length, 1);
});
test('C5 failed or invalid model output falls back without repeated requests', async () => {
  for (const generate of [() => { throw new Error('private upstream detail'); }, async () => '', async () => ({title:'wrong schema'})]) {
    let calls = 0;
    const service = createTitleService({ generate: text => { calls++; return generate(text); } });
    const value = await service.afterFirstTurn(input());
    assert.equal(value, service.get(input())); assert.doesNotMatch(value, /private|wrong schema/);
    await service.afterFirstTurn(input()); assert.equal(calls, 1);
  }
});
test('C5 persisted cache records attempts before generation and never stores original messages', async () => {
  const writes = [], d = deferred(); let sawAttempt = false;
  const service = createTitleService({ now:()=>1234, writeCache: value => writes.push(value), generate: () => { sawAttempt = writes.at(-1).entries[0].attempted; return d.promise; } });
  const pending = service.afterFirstTurn(input('a', {firstMessage:'PRIVATE_MESSAGE_SENTINEL'}));
  await Promise.resolve(); assert.equal(sawAttempt, true);
  assert.doesNotMatch(JSON.stringify(writes), /PRIVATE_MESSAGE_SENTINEL|synthetic|session-a/);
  d.resolve('代码审查'); await pending;
  const saved = service.snapshot(); assert.equal(saved.version, 1); assert.equal(saved.entries[0].updatedAt, 1234);
  let calls = 0;
  const restored = createTitleService({ readCache:()=>saved, generate:()=>{ calls++; return '不应生成'; } });
  assert.equal(restored.get(input('a')), '桃桃的螃蟹 · 代码审查');
  await restored.afterFirstTurn(input('a')); assert.equal(calls, 0);
});
test('C5 write failures preserve the in-memory attempt and cannot produce unhandled rejections', async () => {
  for (const writeCache of [()=>{throw new Error('disk full');},()=>Promise.reject(new Error('async write failed'))]) {
    let calls = 0;
    const service = createTitleService({ writeCache, generate:async()=>{calls++;return '审查';} });
    await service.afterFirstTurn(input()); await service.afterFirstTurn(input());
    assert.equal(calls, 1); assert.equal(service.get(input()), '桃桃的螃蟹 · 审查');
  }
  await new Promise(resolve=>setImmediate(resolve));
});
test('C5 late generation cannot restore a deleted cache entry or overwrite a new manual title', async () => {
  const d = deferred(); let current = true;
  const service = createTitleService({generate:()=>d.promise});
  const pending = service.afterFirstTurn(input(), {isCurrent:()=>current});
  await Promise.resolve();
  current = false; d.resolve('过期标题'); assert.equal(await pending, null);
  assert.equal(service.get(input('session-a',{configTitle:'用户的新名字'})), '用户的新名字');
  assert.doesNotMatch(JSON.stringify(service.snapshot()), /过期标题/);
  const e = deferred(), other = createTitleService({generate:()=>e.promise});
  const deleted = other.afterFirstTurn(input()); await Promise.resolve(); other.invalidate('/synthetic/workspace','session-a');
  e.resolve('被删除的对话'); assert.equal(await deleted,null); assert.equal(other.snapshot().entries.length,0);
});
test('C5 invalidation or a manual rename before dispatch prevents the model request itself', async () => {
  let calls = 0, current = true;
  const service = createTitleService({generate:async()=>{calls++;return '任务';}});
  const removed = service.afterFirstTurn(input('removed')); service.invalidate('/synthetic/workspace','removed');
  assert.equal(await removed,null); assert.equal(calls,0);
  const renamed = service.afterFirstTurn(input('renamed'),{isCurrent:()=>current}); current=false;
  assert.equal(await renamed,null); assert.equal(calls,0);
});
test('C5 custom titles are detected without truncating their leading whitespace', async () => {
  let calls=0; const service=createTitleService({generate:async()=>{calls++;return '任务';}});
  const customTitle=' '.repeat(5000)+'手改';
  assert.equal(await service.afterFirstTurn(input('custom',{customTitle})),customTitle);
  assert.equal(calls,0);
});
test('C5 bounded cache eviction never displaces an in-flight entry and pending requests stay bounded', async () => {
  const d = deferred(); let calls = 0;
  const service = createTitleService({maxEntries:2,maxPending:1,generate:()=>{calls++;return d.promise;}});
  const pending = service.afterFirstTurn(input('pinned'));
  for (let i=0;i<12;i++) await service.afterFirstTurn(input('other-'+i));
  assert.equal(calls,1); assert.ok(service.snapshot().entries.length<=2);
  const duplicate = service.afterFirstTurn(input('pinned')); assert.equal(calls,1);
  d.resolve('保留的生成结果'); assert.equal(await pending,'桃桃的螃蟹 · 保留的生成结果'); assert.equal(await duplicate,await pending);
  assert.equal(service.get(input('pinned')),await pending);
});
test('C5 workspace identity separates equal session IDs and corrupt caches fail safely', async () => {
  const service = createTitleService({readCache:()=>({version:1,entries:[{key:'wrong',attempted:true,task:'bad',updatedAt:0}]}), generate:async text=>text});
  await service.afterFirstTurn(input('same',{cwd:'/one',firstMessage:'甲任务'}));
  await service.afterFirstTurn(input('same',{cwd:'/two',firstMessage:'乙任务'}));
  assert.equal(service.get(input('same',{cwd:'/one'})), '桃桃的螃蟹 · 甲任务');
  assert.equal(service.get(input('same',{cwd:'/two'})), '桃桃的螃蟹 · 乙任务');
  const bad = createTitleService({readCache:()=>{throw new Error('bad cache');}});
  assert.equal(await bad.afterFirstTurn(input()),bad.get(input()));
});
test('C5 cache snapshots are detached and reloaded cache size stays bounded', async () => {
  const service=createTitleService({generate:async()=> '任务'});
  for(let i=0;i<5;i++)await service.afterFirstTurn(input(String(i)));
  const snapshot=service.snapshot();snapshot.entries[0].task='外部改写';
  assert.equal(service.get(input('0')),'桃桃的螃蟹 · 任务');
  const bounded=createTitleService({maxEntries:2,readCache:()=>service.snapshot()});
  assert.equal(bounded.snapshot().entries.length,2);
});
test('stage4 strict invalidation surfaces persistence failures and retries clearing the entry',async()=>{
 let broken=false;const service=createTitleService({writeCache:()=>{if(broken)throw Error('disk full');},generate:async()=> '任务'});
 await service.afterFirstTurn(input('chat'));broken=true;assert.throws(()=>service.invalidate('/synthetic/workspace','chat',{strict:true}),/disk full/);broken=false;service.invalidate('/synthetic/workspace','chat',{strict:true});assert.equal(service.snapshot().entries.length,0);
});
