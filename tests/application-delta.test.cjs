'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),z=require('node:zlib');
const {makeDelta,applyDelta,selectDelta}=require('../src/application-delta');
test('分包只用于同大版本且原包签名匹配，强制整包、跨大版本、缺补丁不套用',()=>{
 const base='1'.repeat(40),d={from:'1.1.0',file:'update.delta',bytes:100,base,sha256:'2'.repeat(64)},m={version:'1.3.0',bytes:500,deltas:[d]};
 assert.equal(selectDelta(m,d.from,base),d);
 assert.equal(selectDelta(m,d.from,base,true),null);
 assert.equal(selectDelta(m,d.from,'3'.repeat(40)),null);
 assert.equal(selectDelta(m,'1.1.1',base),null);
 assert.equal(selectDelta({...m,version:'2.0.0'},d.from,base),null);
 d.file='../update.delta';assert.throws(()=>selectDelta(m,d.from,base));
});
test('增量在副本新增、删除、改写和还原权限，阻止越界及符号链接',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'delta-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const a=root+'/a',b=root+'/b';
 for(const p of [a,b])fs.mkdirSync(p+'/Contents',{recursive:true});
 fs.writeFileSync(a+'/Contents/old','obsolete');fs.writeFileSync(a+'/Contents/run','a');
 fs.writeFileSync(b+'/Contents/run','b');fs.chmodSync(b+'/Contents/run',0o755);
 fs.writeFileSync(b+'/Contents/new','new');
 const bytes=makeDelta(a,b);applyDelta(a,bytes);assert.equal(makeDelta(a,b),null);
 assert.equal(fs.statSync(a+'/Contents/run').mode&511,0o755);
 fs.symlinkSync(root,a+'/Contents/link');assert.equal(makeDelta(a,b),null);
 const op=JSON.parse(z.gunzipSync(bytes)).find(x=>x.data);
 for(const entry of [{...op,name:'Contents/../../oops'},{...op,name:'Contents/link/oops'},{...op,hash:'bad'}])
   assert.throws(()=>applyDelta(a,z.gzipSync(JSON.stringify([entry]))));
 assert.equal(fs.existsSync(root+'/oops'),false);
});
test('新候选包名保留独立更新标识',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
 assert.match(source,/local\.taotao\.crab\.gpt/);
 assert.match(source,/'小螃蟹.app','小螃蟹 GPT.app'/);
 assert.match(fs.readFileSync(path.join(__dirname,'../src/application-release.js'),'utf8'),/'小螃蟹.app'/);
});
