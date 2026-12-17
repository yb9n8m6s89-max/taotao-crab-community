'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
const original=fs.readFileSync(path.join(__dirname,'fixtures/claude-launcher-original.zsh'),'utf8'),next=fs.readFileSync(path.join(__dirname,'../scripts/claude-launcher.next'),'utf8');
function fixture(t){
 const root=fs.mkdtempSync(path.join(process.env.CD_TEST_TMP||os.tmpdir(),'launcher-')),storage=path.join(root,'storage'),versions=path.join(storage,'data/claude/versions'),workspace=path.join(root,'Claude工作区'),home=path.join(root,'home');for(const d of [versions,workspace,home])fs.mkdirSync(d,{recursive:true});t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const rewrite=s=>s.replace(/\/Volumes\/缓存盘\/Claude(?:工作区)?/g,value=>value.endsWith('工作区')?workspace:storage);for(const [name,source]of[['original',original],['next',next]])fs.writeFileSync(path.join(root,name),rewrite(source));
 for(const v of ['2.1.9','2.1.100'])fs.writeFileSync(path.join(versions,v),'#!'+process.execPath+'\nconsole.log(JSON.stringify({version:'+JSON.stringify(v)+',args:process.argv.slice(2),cwd:process.cwd(),env:Object.fromEntries(["CLAUDE_CONFIG_DIR","XDG_DATA_HOME","XDG_CACHE_HOME","XDG_STATE_HOME","CLAUDE_CODE_TMPDIR","TMPDIR","CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]))}));\n',{mode:0o700});
 const run=(which='next',extra={},cwd=root)=>spawnSync('/bin/zsh',[path.join(root,which),'--probe','hello world'],{cwd,env:{PATH:'/usr/bin:/bin',HOME:home,...extra},encoding:'utf8'});return{root,storage,versions,workspace,home,run};
}
test('D5 candidate retains every original line in order and adds no traffic/config override',()=>{
 const old=original.trimEnd().split('\n'),candidate=next.trimEnd().split('\n');let at=0;for(const line of candidate)if(line===old[at])at++;assert.equal(at,old.length,'original lines must remain byte-identical and ordered');assert.doesNotMatch(next,/CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC|TAOTAO_CLAUDE_VERSIONS_DIR/);
});
test('D5 native child environment and HOME-to-workspace behavior are identical to original copy',t=>{
 const f=fixture(t);for(const cwd of [f.root,f.home]){const a=f.run('original',{},cwd),b=f.run('next',{},cwd);assert.equal(a.status,0,a.stderr);assert.equal(b.status,0,b.stderr);const old=JSON.parse(a.stdout),now=JSON.parse(b.stdout);assert.deepEqual(now,old);assert.equal(now.cwd,cwd===f.home?f.workspace:f.root);assert.deepEqual(now.env,{CLAUDE_CONFIG_DIR:path.join(f.storage,'config'),XDG_DATA_HOME:path.join(f.storage,'data'),XDG_CACHE_HOME:path.join(f.storage,'cache'),XDG_STATE_HOME:path.join(f.storage,'state'),CLAUDE_CODE_TMPDIR:path.join(f.storage,'tmp'),TMPDIR:path.join(f.storage,'tmp')+'/'});}
});
test('D5 missing cache disk and missing executable preserve original Chinese errors and exit status',t=>{
 const f=fixture(t);fs.rmSync(f.versions,{recursive:true});const a=f.run('original'),b=f.run('next');assert.equal(b.status,a.status);assert.equal(b.stderr,a.stderr);assert.match(b.stderr,/Claude 的缓存盘不可用/);fs.mkdirSync(f.versions,{recursive:true});const c=f.run('original'),d=f.run('next');assert.equal(d.status,c.status);assert.equal(d.stderr,c.stderr);assert.match(d.stderr,/缓存盘中没有可运行的 Claude CLI 版本/);
});
test('16.3 launcher copy selects env then pin then numeric newest and excludes links/staging/invalid versions',t=>{
 const f=fixture(t),read=extra=>{const r=f.run('next',extra);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};fs.mkdirSync(path.join(f.versions,'.staging'));fs.symlinkSync('/bin/sh',path.join(f.versions,'9.9.9'));assert.equal(read().version,'2.1.100');fs.writeFileSync(path.join(f.versions,'.pinned-version'),'2.1.9\n');assert.equal(read().version,'2.1.9');assert.equal(read({TAOTAO_CLAUDE_VERSION:'2.1.100'}).version,'2.1.100');assert.equal(read({TAOTAO_CLAUDE_VERSION:'../../bin/sh'}).version,'2.1.9');fs.writeFileSync(path.join(f.versions,'.pinned-version'),'9.9.9');assert.equal(read().version,'2.1.100');fs.chmodSync(path.join(f.versions,'2.1.100'),0o600);assert.equal(read().version,'2.1.9');
});
