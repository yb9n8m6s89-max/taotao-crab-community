'use strict';
// Offline acceptance. Pass the release directory containing 小螃蟹 GPT.app and 更新包.
// The signed application is extracted and verified, never launched.
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const {createRelease,verify}=require('../../src/application-release');

async function check(root,dist){
  const dir=path.join(root,'data');
  const bundle=path.join(root,'Applications','小螃蟹 GPT.app');
  const files=path.join(dist,'更新包');
  const sentinels=['config.json','group-chats.json','personal-workbench.json'];
  fs.mkdirSync(dir);
  fs.mkdirSync(bundle,{recursive:true});
  for(const name of sentinels)fs.writeFileSync(path.join(dir,name),'{"id":"test-data"}');
  fs.writeFileSync(path.join(bundle,'old.txt'),'before');
  const key=fs.readFileSync(path.join(dist,'小螃蟹 GPT.app/Contents/Resources/app/build/release.pub'));
  const seen=[];
  const fetcher=async(url,opts)=>{
    const u=new URL(url);
    assert.equal(u.host,'updates.example.test');
    assert.equal(opts.redirect,'error');
    const file=path.basename(u.pathname);
    seen.push(file);
    return new Response(fs.readFileSync(path.join(files,file)));
  };
  const rel=createRelease({dir,bundle,version:'1.1.0',key,fetcher});
  await rel.action('save',{url:'https://updates.example.test/release.json',enabled:false});
  await rel.action('auto');
  assert.equal(seen.length,0);
  const result=await rel.action('full');
  assert.match(result.message,/已准备 /);
  assert.equal(fs.readFileSync(path.join(bundle,'old.txt'),'utf8'),'before');
  rel.commit();
  const backup=fs.readdirSync(path.dirname(bundle)).find(f=>f.includes('备份'));
  assert.ok(backup);
  assert.equal(fs.readFileSync(path.join(path.dirname(bundle),backup,'old.txt'),'utf8'),'before');
  const manifest=JSON.parse(JSON.parse(fs.readFileSync(path.join(files,'release.json'))).body);
  assert.deepEqual(seen,['release.json',manifest.file]);
  verify(bundle,manifest);
  assert.throws(()=>verify(bundle,{...manifest,cdhash:'0'.repeat(40)}),/发布信息不符/);
  for(const name of sentinels)assert.equal(fs.readFileSync(path.join(dir,name),'utf8'),'{"id":"test-data"}');
  console.log('PASS verified signed app, bad CDHash refused, backup and data intact');
}
const root=fs.mkdtempSync(path.join(os.tmpdir(),'crab-update-check-'));
check(root,process.argv[2]).catch(error=>{console.error(error);process.exitCode=1;})
  .finally(()=>fs.rmSync(root,{recursive:true,force:true}));
