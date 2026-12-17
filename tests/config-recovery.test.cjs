const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {loadAppConfig,validConfig}=require('../src/app-config');
const {atomicWriteJson}=require('../src/atomic-file');
const defaults={permissionMode:'acceptEdits',workspaces:[],schedules:[],pinned:[],titles:{},currentWorkspace:''};
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'config-recovery-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return path.join(dir,'config.json');}
test('B5 normal configuration preserves explicit permission, while corrupt primary recovers last good backup',t=>{
  const file=fixture(t),warnings=[];
  atomicWriteJson(file,{permissionMode:'bypassPermissions',workspaces:['/fixture']});
  assert.equal(loadAppConfig(file,defaults,()=>{}).permissionMode,'bypassPermissions');
  atomicWriteJson(file,{permissionMode:'default'});
  fs.writeFileSync(file,'{broken');
  const c=loadAppConfig(file,defaults,x=>warnings.push(x));
  assert.equal(c.permissionMode,'bypassPermissions');assert.deepEqual(c.workspaces,['/fixture']);assert.ok(warnings.length);
});
test('B5 corrupt JSON or schema fails closed, including a missing primary with broken backup',t=>{
  const file=fixture(t);
  for(const text of ['{','null','[]','"text"','{"workspaces":"wrong"}','{"schedules":[{"time":1}]}','{"schedules":[{"date":1}]}']) {
    fs.writeFileSync(file,text);fs.writeFileSync(file+'.bak','broken');
    const c=loadAppConfig(file,defaults,()=>{});
    assert.equal(c.permissionMode,'default');assert.equal(c.remote.enabled,false);assert.deepEqual(c.schedules,[]);
  }
  fs.unlinkSync(file);assert.equal(loadAppConfig(file,defaults,()=>{}).permissionMode,'default');
});
test('B5 malformed schedule fields restore a good backup and cannot break scheduling',t=>{
  const file=fixture(t),backup={schedules:[{id:'ok',enabled:true,prompt:'fixture',repeat:'daily',time:'09:00'}]};
  fs.writeFileSync(file+'.bak',JSON.stringify(backup));
  fs.writeFileSync(file,JSON.stringify({schedules:[{id:'bad',enabled:true,prompt:'fixture',repeat:'daily',time:1}]}));
  assert.deepEqual(loadAppConfig(file,defaults,()=>{}).schedules,backup.schedules);
  assert.equal(require('../src/schedule-time').isDue({time:1}),false);
});
test('B5 fresh installs use safe default and repair saves never overwrite a valid backup with bad schema',t=>{
  const file=fixture(t);assert.equal(loadAppConfig(file,defaults,()=>{}).permissionMode,'acceptEdits');
  fs.writeFileSync(file+'.bak',JSON.stringify({permissionMode:'default'}));fs.writeFileSync(file,'null');
  atomicWriteJson(file,{permissionMode:'acceptEdits'},{validate:validConfig});
  assert.equal(JSON.parse(fs.readFileSync(file+'.bak')).permissionMode,'default');
  assert.throws(()=>atomicWriteJson(file,null,{validate:validConfig}));
});
test('D5/D11 failed settings writes do not change the live model or permission configuration',()=>{
  const vm=require('node:vm'),source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8'),start=source.indexOf("handle('config:set'");let handler;
  const config={model:'sonnet',permissionMode:'default'},ctx={modelEffort:require('../src/renderer/model-effort'),effortLevelsFor:model=>require('../src/renderer/model-effort').supported(null,model),broadcast(){}, config,CONFIG_FILE:'/fixture/config',validConfig:()=>true,remote:null,
    saveConfig:()=>{throw Error('disk full');},atomicWriteJson:()=>{throw Error('disk full');},handle:(_name,fn)=>handler=fn};
  vm.runInNewContext(source.slice(start,source.indexOf('\n});',start)+4),ctx);
  assert.throws(()=>handler(null,{model:'haiku',permissionMode:'bypassPermissions'}),/disk full/);
  assert.equal(ctx.config,config);assert.equal(ctx.config.permissionMode,'default');assert.equal(ctx.config.model,'sonnet');
});
test('13B generic configuration writes cannot bypass web navigation concurrency checks',()=>{
  const vm=require('node:vm'),source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8'),start=source.indexOf("handle('config:set'");let handler,writes=0;
  const ctx={config:{},validConfig:()=>true,atomicWriteJson:()=>writes++,handle:(_name,fn)=>handler=fn};vm.runInNewContext(source.slice(start,source.indexOf('\n});',start)+4),ctx);
  assert.throws(()=>handler(null,{webChats:[]}),/网页导航/);assert.equal(writes,0);
});
