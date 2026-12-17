'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const target=path.join(__dirname,'../src/voice/wake-preferences.js');
function fixture(t){assert.ok(fs.existsSync(target),'wake preferences module exists');const api=require(target),dir=fs.mkdtempSync(path.join(os.tmpdir(),'wake-prefs-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return {...api,dir,file:path.join(dir,'wake.json')};}
test('only genuinely new preferences enable wake by default and saved off survives reload',t=>{const h=fixture(t),p=h.createWakePreferences({file:h.file});assert.deepEqual(p.get(),h.DEFAULT_WAKE_PREFERENCES);assert.equal(p.get().enabled,true);p.set({enabled:false});assert.equal(h.createWakePreferences({file:h.file}).get().enabled,false);assert.equal(fs.statSync(h.file).mode&0o777,0o600);});
test('invalid primary with no valid backup fails closed with fixed warning',t=>{const h=fixture(t);for(const bad of ['{bad','null',JSON.stringify({...h.DEFAULT_WAKE_PREFERENCES,enabled:'true'}),'x'.repeat(8193)]){fs.writeFileSync(h.file,bad);const p=h.createWakePreferences({file:h.file});assert.equal(p.get().enabled,false);assert.equal(typeof p.getWarning(),'string');assert.doesNotMatch(p.getWarning(),/bad|8193|wake\.json/);}});
test('valid backup restores settings without a malformed primary replacing it during save',t=>{const h=fixture(t),saved={...h.DEFAULT_WAKE_PREFERENCES,enabled:false,word:'小螃蟹'};fs.writeFileSync(h.file,'null');fs.writeFileSync(h.file+'.bak',JSON.stringify(saved));const p=h.createWakePreferences({file:h.file});assert.deepEqual(p.get(),saved);p.set({greeting:'你好。'});assert.deepEqual(JSON.parse(fs.readFileSync(h.file+'.bak','utf8')),saved);});
test('missing primary plus broken backup is corruption rather than a new enabled account',t=>{const h=fixture(t);fs.writeFileSync(h.file+'.bak','broken');assert.equal(h.createWakePreferences({file:h.file}).get().enabled,false);});
test('settings reject unknown keys, unsafe strings and invalid types without changing memory',t=>{const h=fixture(t),p=h.createWakePreferences({file:h.file});for(const patch of [{enabled:1},{word:''},{word:'bad\nword'},{word:'字'.repeat(41)},{sensitivity:.5},{greeting:'字'.repeat(201)},{voiceCommandsEnabled:'yes'},{url:'https://bad.invalid'},[]])assert.throws(()=>p.set(patch),{code:'VOICE_WAKE_SETTINGS_INVALID'});assert.deepEqual(p.get(),h.DEFAULT_WAKE_PREFERENCES);});
test('untrusted symbolic or external hard links are neither read nor overwritten',t=>{const h=fixture(t),outside=path.join(h.dir,'outside');fs.writeFileSync(outside,JSON.stringify({...h.DEFAULT_WAKE_PREFERENCES,word:'保留'}));for(const kind of ['symlink','hardlink']){if(kind==='symlink')fs.symlinkSync(outside,h.file);else fs.linkSync(outside,h.file);const p=h.createWakePreferences({file:h.file});assert.equal(p.get().enabled,false);assert.throws(()=>p.set({enabled:true}),{code:'VOICE_WAKE_SETTINGS_STORAGE'});assert.equal(JSON.parse(fs.readFileSync(outside)).word,'保留');fs.unlinkSync(h.file);}});
test('failed disk save leaves in-memory settings unchanged and public errors contain no path',t=>{const h=fixture(t),p=h.createWakePreferences({file:h.file});fs.mkdirSync(h.file);assert.throws(()=>p.set({enabled:false}),error=>error.code==='VOICE_WAKE_SETTINGS_STORAGE'&&!error.message.includes(h.file));assert.equal(p.get().enabled,true);});
test('saved wake words obey the same two to sixteen Chinese character contract as the local detector',t=>{const h=fixture(t),p=h.createWakePreferences({file:h.file});for(const word of ['a','贾','jarvis','贾'.repeat(17),'小 螃蟹'])assert.throws(()=>p.set({word}),{code:'VOICE_WAKE_SETTINGS_INVALID'});p.set({word:'小螃蟹'});assert.equal(p.get().word,'小螃蟹');});
test('legacy default word migrates once to 你好贾维斯; custom words and later change-backs persist',t=>{
  const h=fixture(t);
  // 旧默认「贾维斯」→ 一次性迁移并写回
  fs.writeFileSync(h.file,JSON.stringify({enabled:true,word:'贾维斯',sensitivity:'normal',greeting:'你好，需要什么帮忙？',voiceCommandsEnabled:true}));
  const notices=[];const p=h.createWakePreferences({file:h.file,onWarning:w=>notices.push(w)});
  assert.deepEqual(notices,['唤醒词已更新为「你好贾维斯」，可在语音设置里改回']);
  assert.equal(p.get().word,'你好贾维斯');assert.equal(p.get().version,2);
  assert.equal(JSON.parse(fs.readFileSync(h.file,'utf8')).word,'你好贾维斯'); // 已原子写回，保证只迁移一次
  assert.equal(JSON.parse(fs.readFileSync(h.file+'.bak','utf8')).word,'贾维斯'); // 备份保留旧值
  assert.equal(h.createWakePreferences({file:h.file}).get().word,'你好贾维斯'); // 重启不再迁移
  // 自定义词保留
  const f2=fixture(t);fs.writeFileSync(f2.file,JSON.stringify({enabled:true,word:'小螃蟹',sensitivity:'high',greeting:'',voiceCommandsEnabled:false}));
  const p2=f2.createWakePreferences({file:f2.file});
  assert.equal(p2.get().word,'小螃蟹');assert.equal(p2.get().sensitivity,'high');assert.equal(p2.get().enabled,true);
  // 用户改回旧词后持久保留，不再被迁移
  p.set({word:'贾维斯'});p.set({enabled:false});
  const reread=h.createWakePreferences({file:h.file});
  assert.equal(reread.get().word,'贾维斯');assert.equal(reread.get().enabled,false);
  // 损坏文件仍然按损坏处理（enabled false），不受迁移影响
  const f3=fixture(t);fs.writeFileSync(f3.file,'{broken');
  assert.equal(f3.createWakePreferences({file:f3.file}).get().enabled,false);
});
test('unknown keys make the file invalid, and legacy custom words persist their version marker on disk',t=>{
  const h=fixture(t);
  fs.writeFileSync(h.file,JSON.stringify({enabled:true,word:'小螃蟹',sensitivity:'normal',greeting:'',voiceCommandsEnabled:false,token:'synthetic'}));
  const p=h.createWakePreferences({file:h.file}); // 未知键 → 损坏处理，未知字段绝不进 get()
  assert.equal(p.get().enabled,false);assert.equal(JSON.stringify(p.get()).includes('synthetic'),false);
  // 旧自定义词也持久化 version，重启不再进入迁移路径
  const f2=fixture(t);fs.writeFileSync(f2.file,JSON.stringify({enabled:true,word:'小螃蟹',sensitivity:'normal',greeting:'',voiceCommandsEnabled:true}));
  f2.createWakePreferences({file:f2.file});
  const onDisk=JSON.parse(fs.readFileSync(f2.file,'utf8'));
  assert.equal(onDisk.version,2);assert.equal(onDisk.word,'小螃蟹');
  assert.equal(f2.createWakePreferences({file:f2.file}).get().word,'小螃蟹');
});
test('failed migration persistence is reported instead of silently claiming success',t=>{
  const h=fixture(t);
  fs.writeFileSync(h.file,JSON.stringify({enabled:true,word:'贾维斯',sensitivity:'normal',greeting:'你好，需要什么帮忙？',voiceCommandsEnabled:true}));
  fs.mkdirSync(h.file+'.bak'); // 备份位置被目录占位：迁移写回必然失败
  const notices=[];const p=h.createWakePreferences({file:h.file,onWarning:w=>notices.push(w)});
  assert.equal(p.get().word,'你好贾维斯'); // 内存已迁移可用
  assert.ok(notices.some(w=>w.includes('迁移未能保存')),JSON.stringify(notices)); // 失败必须可见
  assert.equal(JSON.parse(fs.readFileSync(h.file,'utf8')).word,'贾维斯'); // 磁盘未被假装修改
});
