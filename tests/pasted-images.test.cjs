'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createPastedImages}=require('../src/pasted-images');
test('B32 pasted images enforce input format, per-image limit and disk budget without deleting history',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pasted-images-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const save=createPastedImages({dir,maxImageBytes:6,maxTotalBytes:8});
  const old=path.join(dir,'existing-history.png');fs.writeFileSync(old,'keep');
  for(const payload of [{data:'YmFk',mediaType:'../../bad'},{data:'*invalid*',mediaType:'image/png'},{data:Buffer.alloc(7).toString('base64'),mediaType:'image/png'}])assert.throws(()=>save(payload));
  const p=save({data:'YWJj',mediaType:'image/png'});assert.equal(fs.readFileSync(p,'utf8'),'abc');assert.equal(fs.statSync(p).mode&0o777,0o600);
  assert.throws(()=>save({data:'YWJj',mediaType:'image/png'}),/容量|上限/);assert.equal(fs.readFileSync(old,'utf8'),'keep');assert.equal(fs.readdirSync(dir).length,2);
});
