'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createVoiceContext,redactSecrets,prepareSpeech,acceptTranscript}=require('../src/voice/safety');
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'voice-safety-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const cwd=path.join(root,'project'),home=path.join(root,'home'),dataDir=path.join(root,'appdata');
  for(const p of [cwd,home,dataDir])fs.mkdirSync(p);
  const write=(name,text)=>{const p=path.join(cwd,name);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,text);return p;};
  return {root,cwd,home,dataDir,write,policy:createVoiceContext({home,dataDir})};
}
test('voice context sends filenames by default and only explicitly selected document content',t=>{
  const h=fixture(t);h.write('README.md','a private document');h.write('src/app.js','code');
  const out=h.policy.read({cwd:h.cwd});assert.equal(out.documents.length,0);assert.ok(out.tree.includes('README.md'));assert.ok(out.tree.includes('src/app.js'));assert.doesNotMatch(JSON.stringify(out),/private document/);
  assert.deepEqual(h.policy.read({cwd:h.cwd,selectedPaths:['README.md']}).documents,[{path:'README.md',text:'a private document'}]);
});
test('voice context rejects sensitive basenames, parent folders and aliases in both directions',t=>{
  const h=fixture(t);h.write('safe.md','safe');
  for(const name of ['.env','.env.production','cert.PEM','secret.key','helpers.json','config.json','id_rsa.pub','node_modules/x.md','.ssh/notes.md','.claude/notes.md','.codex/notes.md','.aws/notes.md','.gnupg/notes.md','.git/config','Library/Keychains/notes.md']){
    h.write(name,'must not send');assert.throws(()=>h.policy.read({cwd:h.cwd,selectedPaths:[name]}));
  }
  fs.symlinkSync(path.join(h.cwd,'.env'),path.join(h.cwd,'normal.md'));
  assert.throws(()=>h.policy.read({cwd:h.cwd,selectedPaths:['normal.md']}));
  fs.symlinkSync(path.join(h.cwd,'safe.md'),path.join(h.cwd,'private.key'));
  assert.throws(()=>h.policy.read({cwd:h.cwd,selectedPaths:['private.key']}));
  const all=JSON.stringify(h.policy.read({cwd:h.cwd}));assert.doesNotMatch(all,/must not send|normal.md|private.key|node_modules|helpers.json/);
});
test('voice context denies outside workspace, data directories, home credentials and special files',t=>{
  const h=fixture(t);const outside=path.join(h.root,'outside.md');fs.writeFileSync(outside,'no');
  assert.throws(()=>h.policy.read({cwd:h.cwd,selectedPaths:[outside]}));
  fs.writeFileSync(path.join(h.dataDir,'notes.md'),'no');fs.symlinkSync(h.dataDir,path.join(h.cwd,'data'));
  assert.throws(()=>h.policy.read({cwd:h.cwd,selectedPaths:['data/notes.md']}));
  assert.throws(()=>h.policy.read({cwd:h.dataDir}));
  const keychain=path.join(h.home,'Library/Keychains');fs.mkdirSync(keychain,{recursive:true});fs.writeFileSync(path.join(keychain,'notes.md'),'no');
  assert.throws(()=>h.policy.read({cwd:keychain}));
  const pipe=path.join(h.cwd,'pipe.md');assert.equal(spawnSync('mkfifo',[pipe]).status,0);
  assert.throws(()=>h.policy.read({cwd:h.cwd,selectedPaths:['pipe.md']}));
  h.write('hard.md','no');fs.linkSync(path.join(h.cwd,'hard.md'),path.join(h.cwd,'alias.md'));
  assert.throws(()=>h.policy.read({cwd:h.cwd,selectedPaths:['alias.md']}));
});
test('voice context is bounded and rejects an entire selection for oversize or non-text content',t=>{
  const h=fixture(t);h.write('good.md','yes');h.write('big.md','x'.repeat(128*1024+1));h.write('binary.md',Buffer.from([255,0,3]));
  assert.throws(()=>h.policy.read({cwd:h.cwd,selectedPaths:['good.md','big.md']}));
  assert.throws(()=>h.policy.read({cwd:h.cwd,selectedPaths:['binary.md']}));
  assert.throws(()=>h.policy.read({cwd:h.cwd,selectedPaths:Array(21).fill('good.md')}));
  for(let i=0;i<5;i++)h.write('doc'+i+'.md','x'.repeat(128*1024));
  assert.throws(()=>h.policy.read({cwd:h.cwd,selectedPaths:Array.from({length:5},(_,i)=>'doc'+i+'.md')}));
  for(let i=0;i<510;i++)h.write('file'+i+'.txt','');
  const out=h.policy.read({cwd:h.cwd});assert.equal(out.tree.length,500);assert.equal(out.truncated,true);
});
test('known secrets are removed before clipping and from selected content and filenames',t=>{
  const h=fixture(t),secret='synthetic-private-value-42';h.write(secret+'.md','API_KEY='+secret+'\nnormal');
  const out=h.policy.read({cwd:h.cwd,selectedPaths:[secret+'.md'],secrets:[secret]});assert.doesNotMatch(JSON.stringify(out),/synthetic-private-value/);assert.match(out.documents[0].text,/normal/);
  const text='a'.repeat(490)+secret+' tail';assert.doesNotMatch(redactSecrets(text,[secret],500),/synthetic-private/);
  assert.doesNotMatch(redactSecrets('password=fixture-password api_key: fixture-key token="fixture-token"'),/fixture-/);
});
test('speech omits code, tables, paths and links but preserves readable sentences and bounds long replies',()=>{
  const input='结论是可以。\n```js\nconsole.log("do not read")\n```\n| 文件 | 状态 |\n| ---- | ---- |\n| private | yes |\n路径 /Users/example/secret.txt\n[查看文档](https://example.invalid)\n`danger()`\n下一步请确认。';
  const sentences=prepareSpeech(input);assert.deepEqual(sentences,['结论是可以。','下一步请确认。']);
  assert.ok(prepareSpeech('这是一段很长的回复。'.repeat(200)).join('').length<=600);
  assert.deepEqual(prepareSpeech('C:\\Users\\example\\file.txt\nhttps://example.invalid/a'),[]);
});
test('transcript filtering rejects noise without rejecting useful short Chinese replies',()=>{
  for(const text of ['','啊','嗯嗯','嗯，啊。','a','！！'])assert.equal(acceptTranscript(text,{rms:0.2}),null);
  assert.equal(acceptTranscript('开始',{rms:0.001}),null);
  assert.equal(acceptTranscript('  开始。 ',{rms:0.02}),'开始。');
  assert.equal(acceptTranscript('你好，桃桃',{rms:0.03}),'你好，桃桃');
  assert.equal(acceptTranscript('继续',{rms:NaN}),null);
});
test('speech skips file-list lines and unclosed inline code but retains other prose',()=>{
  assert.deepEqual(prepareSpeech('可以开始。\n文件：src/main.js\n读取 README.md 和 config.json\n下一步请确认。`unfinished command'),['可以开始。','下一步请确认。']);
});
test('quoted JSON/YAML credential fields are redacted from an otherwise allowed document',t=>{
  const h=fixture(t);h.write('credentials.json','{"api_key":"fixture-json-value","password": "fixture-password-value", "normal": "text"}');
  const text=h.policy.read({cwd:h.cwd,selectedPaths:['credentials.json']}).documents[0].text;
  assert.doesNotMatch(text,/fixture-/);assert.match(text,/normal/);
  assert.doesNotMatch(redactSecrets("'access_token': 'fixture-token-value'"),/fixture-/);
});
test('speech omits paths following Chinese punctuation and indented markdown code',()=>{
  assert.deepEqual(prepareSpeech('结论可行。\n请看：/Users/demo/private\n    console.log("fixture command");\n\tconst secret = 1;\n下一步确认。'),['结论可行。','下一步确认。']);
});
test('overlapping secrets are replaced once and cannot expand the redaction marker recursively',()=>{
  assert.equal(redactSecrets('fixture-value',['fixture-value','已','隐','藏']),'[已隐藏]');
  assert.equal(redactSecrets('prefix-key-more',['prefix-key','prefix-key-more']),'[已隐藏]');
});
