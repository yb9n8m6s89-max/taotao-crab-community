'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
test('B32 saved and selected screenshot paths are protected from daily cleanup',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pasted-main-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let maintenance,cleanupOptions;const handlers={};
  const context={fs,path,os,DATA_DIR:dir,process:{env:{}},console,quitting:false,sessions:new Map(),loadShellEnv:async()=>({}),claudeConfigDir:()=>path.join(dir,'claude'),
    shell:{trashItem:async()=>{}},handle:(name,fn)=>handlers[name]=fn,require:name=>{
      if(name==='./pasted-images')return require('../src/pasted-images');
      if(name==='./pasted-image-maintenance')return {createPastedImageMaintenance:options=>(maintenance=require('../src/pasted-image-maintenance').createPastedImageMaintenance({...options,createCleanup:o=>({run:async()=>{cleanupOptions=o;return {status:'complete',trashed:[]};}})}))};
      throw Error('unexpected module');
    }};
  const code=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
  vm.runInNewContext(code.slice(code.indexOf('const IMAGE_TYPES ='),code.indexOf("\npanelHandle('shell:open'")),context);
  const saved=handlers['files:save-temp-image'](null,{data:'YWJj',mediaType:'image/png'});
  const selected=path.join(dir,'pasted-images','paste-selected.png');fs.writeFileSync(selected,'selected');handlers['files:describe'](null,[selected]);
  const original=path.join(dir,'pasted-images','paste-alias.png'),alias=path.join(dir,'renamed-photo.png');
  fs.writeFileSync(original,'alias image');fs.symlinkSync(original,alias);
  const [described]=handlers['files:describe'](null,[alias]);
  assert.equal(described.path,fs.realpathSync(original),'persist the real screenshot path so a later history scan can retain it');
  assert.equal(described.name,'renamed-photo.png','keep the user-facing attachment name');
  assert.ok(maintenance,'main process must own screenshot maintenance');await maintenance.run();
  assert.equal(cleanupOptions.isProtected(saved),true);assert.equal(cleanupOptions.isProtected(selected),true);
  assert.equal(cleanupOptions.isProtected(original),true,'an unsent attachment selected through a renamed symlink stays protected');
  assert.deepEqual(Array.from(cleanupOptions.projectsDir),[path.join(os.homedir(),'.claude/projects'),path.join(dir,'claude/projects')]);await maintenance.stop();
});
