'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createDesktopTasks}=require('../src/desktop-tasks');
function fixture(){
  const sent=[],sessions=new Map(),states=[];let owner=null;
  const wc={id:1,isDestroyed:()=>false,send:(channel,payload)=>sent.push({channel,payload})};
  const window={webContents:wc,isDestroyed:()=>false,isMinimized:()=>false,show(){sent.push('show');},focus(){sent.push('focus');}};
  const api=createDesktopTasks({snapshot:()=>({convs:states}),getSession:key=>sessions.get(key),owner:()=>owner,windowFor:sender=>sender===wc?window:null,validateCwd:cwd=>{if(cwd!=='/allowed')throw Error('工作区未授权');return cwd;},broadcast:(channel,payload)=>sent.push({channel,payload})});
  return {api,sent,sessions,states,wc,window,setOwner:w=>{owner=w;}};
}
test('C3 task metadata omits arbitrary renderer payload and disallowed workspaces',()=>{
  const f=fixture();f.states.push({key:'ok',cwd:'/allowed',title:'task',running:true,content:'SECRET',apiKey:'SECRET'},{key:'bad',cwd:'/forbidden',running:true});
  assert.deepEqual(f.api.list().map(x=>x.key),['ok']);assert.ok(!JSON.stringify(f.api.list()).includes('SECRET'));
  assert.throws(()=>f.api.focus(f.wc,'bad'),/工作区|不存在/);
});
test('C3 task focus prefers original window and does not change process owner',()=>{
  const f=fixture();f.states.push({key:'task',cwd:'/allowed',title:'task',running:true});f.setOwner(f.window);
  const s={owner:f.wc,opts:{cwd:'/allowed'},busy:true};f.sessions.set('task',s);
  assert.equal(f.api.focus(f.wc,'task'),true);assert.equal(s.owner,f.wc);assert.equal(f.sent.filter(x=>x.channel==='app:focus-conv').length,1);assert.equal(f.sent.find(x=>x.channel==='app:focus-conv').payload.restore,false);
});
test('C3 orphan task keeps original convKey and restores permission events after metadata',()=>{
  const f=fixture();f.states.push({key:'original-key',cwd:'/allowed',title:'task',running:true,sessionId:'sid'});
  const request={subtype:'can_use_tool',tool_name:'Bash',input:{command:'example'}};
  const s={owner:{isDestroyed:()=>true},opts:{cwd:'/allowed',model:'ext:p/m',permissionMode:'default'},busy:true,sessionId:'sid',currentStreamId:'message-id',permissions:new Map([['permit',request]])};f.sessions.set('original-key',s);
  f.api.focus(f.wc,'original-key');assert.equal(s.owner,f.wc);
  const messages=f.sent.filter(x=>x.channel);assert.equal(messages[0].channel,'app:focus-conv');assert.equal(messages[0].payload.convKey,'original-key');assert.equal(messages[0].payload.restore,true);assert.equal(messages[0].payload.streamId,'message-id');assert.ok(!JSON.stringify(messages[0]).includes('command'));
  assert.equal(messages[1].channel,'claude:event');assert.equal(messages[1].payload.msg.request_id,'permit');
});
test('C3 unknown and abandoned tasks never focus a fallback window',()=>{
  const f=fixture();assert.throws(()=>f.api.focus(f.wc,'missing'),/不存在/);f.states.push({key:'stale',cwd:'/allowed'});assert.throws(()=>f.api.focus(f.wc,'stale'),/窗口|结束/);assert.equal(f.sent.length,0);
});
test('C3 publication suppresses metadata feedback loops and includes status changes',()=>{
  const f=fixture();f.states.push({key:'task',cwd:'/allowed',running:true});f.api.publish();f.api.publish();assert.equal(f.sent.length,1);f.states[0].running=false;f.api.publish();assert.equal(f.sent.length,2);
});
test('C3 real task IPC registrations reject foreign frames and non-workspace metadata',()=>{
  const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{pathToFileURL}=require('node:url');
  const src=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8'),handlers=new Map();
  const wc={id:1,mainFrame:{},isDestroyed:()=>false,getURL:()=> 'file:///mock/renderer/index.html',send(){}},win={webContents:wc,isDestroyed:()=>false,show(){},focus(){}};
  const ctx={path,pathToFileURL,__dirname:'/mock',windows:new Set([win]),winOf:e=>e.sender===wc?win:null,ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},require:()=>({createDesktopTasks}),remoteWindows:{snapshot:()=>({convs:[{key:'ok',cwd:'/allowed',title:'task'},{key:'upload',cwd:'/uploads',title:'not a workspace'}]}),owner:()=>win},sessions:new Map(),BrowserWindow:{fromWebContents:()=>win},remoteFiles:{validateCwd:value=>value},config:{workspaces:['/allowed'],currentWorkspace:'/allowed'},fs:{realpathSync:value=>value},broadcast(){},setTimeout,clearTimeout};
  vm.createContext(ctx);vm.runInContext(src.slice(src.indexOf('function isMainRenderer('),src.indexOf('function panelHandle(')),ctx);
  vm.runInContext(src.slice(src.indexOf("const {createDesktopTasks}=require('./desktop-tasks');"),src.indexOf('// 开着远程控制时')),ctx);
  const event={sender:wc,senderFrame:wc.mainFrame};assert.equal(handlers.get('tasks:list')(event).length,1);
  for(const channel of ['tasks:list','tasks:focus'])assert.throws(()=>handlers.get(channel)({...event,senderFrame:{}},'ok'),/权限/);
  assert.throws(()=>handlers.get('tasks:focus')(event,'upload'),/工作区/);wc.getURL=()=> 'file:///tmp/hostile.html';assert.throws(()=>handlers.get('tasks:list')(event),/权限/);
});
