'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRemoteGuard}=require('../src/remote-guard');
const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
function fixture(){let epoch='first',enabled=true,calls=0;const handlers={},guard=createRemoteGuard({getEpoch:()=>epoch,isEnabled:()=>enabled});
  const session={sessionId:'chat',opts:{cwd:'/a'},permissions:new Map(),send:async()=>{calls++;},interrupt:async()=>{calls++;},respondPermission:async()=>{calls++;}};
  const remove=()=>{calls++;};remove.isDeleting=()=>false;
  const ctx={assertRemoteEpoch:guard.assertCurrent,handle:(name,fn)=>handlers[name]=fn,quitting:false,process:{env:{}},sessions:new Map([['chat',session]]),sessionOpts:x=>x,remoteFiles:{validateCwd:x=>x},config:{remote:{}},publishTaskState(){},deleteSessionFile:remove,remoteWindows:{sessionViewCount:()=>1},atomicWriteJson:()=>calls++,validConfig:()=>true,CONFIG_FILE:'fixture',nativeTheme:{}};
  vm.createContext(ctx);for(const name of ['claude:send','claude:interrupt','claude:permission','sessions:delete','config:set']){const start=source.indexOf("handle('"+name+"'");vm.runInContext(source.slice(start,source.indexOf('\n});',start)+4),ctx);}
  return {handlers,guard,get calls(){return calls;},change:()=>{epoch='second';},disable:()=>{enabled=false;}};
}
test('main final mutation IPC rejects old remote epochs after a renderer delay',async()=>{
  const f=fixture();f.change();const h=f.handlers;
  for(const invoke of [()=>h['claude:send']({sender:{}},{convKey:'chat',content:[],opts:{remote:true,remoteEpoch:'first',cwd:'/a'}}),()=>h['claude:interrupt'](null,'chat',undefined,'first'),()=>h['claude:permission'](null,{convKey:'chat',requestId:'permit',response:{},remoteEpoch:'first'}),()=>h['sessions:delete'](null,'/a','chat','first'),()=>h['config:set'](null,{model:'late'},'first')])await assert.rejects(async()=>invoke(),/身份已改变/);
  assert.equal(f.calls,0);
});
test('local sends and interrupts remain usable while remote control is disabled',async()=>{
  const f=fixture();f.disable();await f.handlers['claude:send']({sender:{}},{convKey:'chat',content:[],opts:{cwd:'/a'}});await f.handlers['claude:interrupt'](null,'chat');assert.equal(f.calls,2);
});
test('main stamping replaces a client-supplied epoch and contains no credential',()=>{
  const f=fixture(),command=f.guard.stamp({t:'new',_remoteEpoch:'spoof'});assert.equal(command._remoteEpoch,'first');assert.deepEqual(Object.keys(command).sort(),['_remoteEpoch','t']);f.disable();assert.throws(()=>f.guard.stamp({t:'new'}));
});
test('preload forwards epoch metadata to the final main IPC boundaries',async()=>{
  let api;const calls=[];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/preload.js'),'utf8'),{require:()=>({contextBridge:{exposeInMainWorld:(_name,value)=>api=value},ipcRenderer:{invoke:(...args)=>{calls.push(args);return Promise.resolve(true);},on(){},removeListener(){}},webUtils:{}})});
  await api.validateRemoteEpoch('epoch');await api.setConfig({model:'x'},'epoch');await api.deleteSession('/a','id','epoch');await api.interrupt('chat','run','epoch');
  assert.deepEqual(calls,[['remote:validate','epoch'],['config:set',{model:'x'},'epoch'],['sessions:delete','/a','id','epoch'],['claude:interrupt','chat','run','epoch']]);
});
test('13B preload forwards phone authorization while retaining the old desktop call format',async()=>{
 let api;const calls=[];vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/preload.js'),'utf8'),{require:()=>({contextBridge:{exposeInMainWorld:(_name,value)=>api=value},ipcRenderer:{invoke:(...args)=>{calls.push(args);return Promise.resolve(true);},on(){},removeListener(){}},webUtils:{}})});
 await api.interrupt('chat','run','epoch','proof');await api.close('chat');await api.close('chat','proof');await api.setConfig({model:'x'},undefined,{proof:'p',cwd:'/safe'});assert.deepEqual(calls,[['claude:interrupt','chat','run','epoch','proof'],['claude:close','chat'],['claude:close','chat','proof'],['config:set',{model:'x'},undefined,{proof:'p',cwd:'/safe'}]]);
});
