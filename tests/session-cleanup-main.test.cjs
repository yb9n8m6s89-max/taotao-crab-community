'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {createRequire}=require('node:module'),{atomicWriteJson}=require('../src/atomic-file'),{createTitleService}=require('../src/session-titles');
const main=path.resolve(__dirname,'../src/main.js'),source=fs.readFileSync(main,'utf8');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stage4-main-')),root=path.join(dir,'config'),project=path.join(root,'projects','proj'),data=path.join(dir,'data'),trash=path.join(dir,'trash');
 for(const p of [project,data,trash])fs.mkdirSync(p,{recursive:true});t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const CONFIG_FILE=path.join(data,'config.json'),config={titles:{chat:'delete',other:'keep',child:'child title'},pinned:['chat','other'],delegationArchives:[{sessionId:'chat',cwd:dir},{sessionId:'child',cwd:dir,parentSessionId:'chat',parentCwd:dir},{sessionId:'other',cwd:dir},{sessionId:'chat',cwd:'/different'}]};
 atomicWriteJson(CONFIG_FILE,config);atomicWriteJson(CONFIG_FILE+'.bak',config);fs.writeFileSync(path.join(project,'chat.jsonl'),'fixture');
 const TITLE_CACHE_FILE=path.join(data,'session-titles.json'),sessionTitles=createTitleService({readCache:()=>null,writeCache:value=>atomicWriteJson(TITLE_CACHE_FILE,value,{backup:false}),generate:async()=> '任务'}),moved=[],handlers={};
 const ctx={path,fs,require:createRequire(main),config,CONFIG_FILE,validConfig:()=>true,atomicWriteJson,sessionTitles,sessions:new Map(),loadShellEnv:async()=>({CLAUDE_CONFIG_DIR:root}),claudeConfigDir:env=>env.CLAUDE_CONFIG_DIR,projectDirFor:()=>project,uploads:{preflightSession:()=>{},trashSession:async()=>{}},shell:{trashItem:async p=>{moved.push(p);fs.renameSync(p,path.join(trash,String(moved.length)));}},remoteWindows:{broadcast(){},sessionViewCount:()=>1},handle:(n,fn)=>handlers[n]=fn,assertRemoteEpoch:()=>{}};
 vm.createContext(ctx);const a=source.indexOf('const deleteSessionFile='),b=source.indexOf("handle('sessions:set-title'",a);vm.runInContext(source.slice(a,b),ctx);
 return {dir,root,project,data,ctx,handlers,CONFIG_FILE,TITLE_CACHE_FILE,sessionTitles,moved};
}
test('stage4 real main delete clears config, backup, pinned, parent archives and title cache while preserving other chats',async t=>{
 const f=fixture(t);for(const id of ['chat','other'])await f.sessionTitles.afterFirstTurn({cwd:f.dir,id,isNew:true,firstTurnComplete:true,firstMessage:'任务'});
 await f.handlers['sessions:delete']({},f.dir,'chat');
 for(const file of [f.CONFIG_FILE,f.CONFIG_FILE+'.bak']){
  const c=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(Object.hasOwn(c.titles,'chat'),false);assert.equal(c.titles.other,'keep');assert.equal(c.titles.child,'child title');assert.deepEqual(c.pinned,['other']);assert.deepEqual(c.delegationArchives,[{sessionId:'other',cwd:f.dir},{sessionId:'chat',cwd:'/different'}]);
 }
 const cache=JSON.parse(fs.readFileSync(f.TITLE_CACHE_FILE,'utf8'));assert.equal(cache.entries.length,1);assert.equal(f.sessionTitles.snapshot().entries.length,1);
});
test('stage4 main never reports successful deletion when title-cache persistence fails',async t=>{
 const f=fixture(t);await f.sessionTitles.afterFirstTurn({cwd:f.dir,id:'chat',isNew:true,firstTurnComplete:true,firstMessage:'任务'});
 fs.renameSync(f.TITLE_CACHE_FILE,f.TITLE_CACHE_FILE+'.saved');fs.mkdirSync(f.TITLE_CACHE_FILE);
 await assert.rejects(f.handlers['sessions:delete']({},f.dir,'chat'));assert.equal(fs.existsSync(path.join(f.project,'chat.jsonl')),false,'main record must be trashed before metadata cleanup');
 assert.equal(f.ctx.config.titles.chat,'delete','failed metadata cleanup remains retryable');fs.rmdirSync(f.TITLE_CACHE_FILE);await f.handlers['sessions:delete']({},f.dir,'chat');assert.equal(f.ctx.config.titles.chat,undefined);assert.equal(f.moved.length,1);
});
test('stage4 main binds first-message upload files when the CLI supplies the new session id',async t=>{
 const {createUploads}=require('../src/remote-upload');const f=fixture(t),rootDir=path.join(f.dir,'uploads'),ownershipFile=path.join(f.data,'uploads.json'),sent=[];
 const uploads=createUploads({rootDir,tempDir:path.join(f.data,'parts'),ownershipFile,send:m=>sent.push(m)});t.after(()=>uploads.reset());
 uploads.handle({t:'upload',from:'phone',id:'first-upload',seq:0,name:'first.txt',size:1,data:'eA==',last:true});const file=sent.at(-1).path;
 const begin=source.indexOf('function bindSessionUploads('),end=source.indexOf('\nfunction startRemote()',begin);f.ctx.uploads=uploads;vm.runInContext(source.slice(begin,end),f.ctx);
 const session={sessionId:null,opts:{cwd:f.dir}};f.ctx.bindSessionUploads(session,[file]);assert.equal(session.pendingUploadPaths.size,1);
 session.sessionId='chat';f.ctx.bindSessionUploads(session);assert.equal(session.pendingUploadPaths.size,0);
 await uploads.trashSession(f.dir,'chat',f.ctx.shell.trashItem);assert.equal(fs.existsSync(file),false);
});
test('stage4 deletion flushes first-session pending attachment attribution and blocks on persistence failure',async t=>{
 const f=fixture(t);let fail=true,bound=0;const s={sessionId:'chat',opts:{cwd:f.dir},pendingUploadPaths:new Set(['/fixture/upload.txt']),kill:async()=>{}};
 f.ctx.sessions.set('chat',s);f.ctx.uploads={preflightSession:()=>{},bindSession:()=>{bound++;if(fail)throw Error('manifest unavailable');},trashSession:async()=>{assert.equal(s.pendingUploadPaths.size,0);}};
 const begin=source.indexOf('function bindSessionUploads('),end=source.indexOf('\nfunction startRemote()',begin);vm.runInContext(source.slice(begin,end),f.ctx);
 await assert.rejects(f.handlers['sessions:delete']({},f.dir,'chat'),/manifest unavailable/);assert.ok(fs.existsSync(path.join(f.project,'chat.jsonl')));
 fail=false;await f.handlers['sessions:delete']({},f.dir,'chat');assert.equal(bound,2);assert.equal(s.pendingUploadPaths.size,0);assert.equal(fs.existsSync(path.join(f.project,'chat.jsonl')),false);
});
