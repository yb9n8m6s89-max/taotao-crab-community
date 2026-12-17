'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const os=require('node:os'),fs=require('node:fs'),path=require('node:path');
const {once,EventEmitter}=require('node:events');
const {spawn}=require('node:child_process');
const {thirdPartyEnv}=require('../src/third-party-env');
const {createToolDesk}=require('../src/group-chat/tool-desk');
const {target,download,limited}=require('../src/group-chat/image-output');
function scratch(t){
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'group-safety-')));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;
}
test('第三方助手不能继承或重新注入私有配置路径，保留普通自定义变量',()=>{
 const secret={CLAUDE_CONFIG_DIR:'fixture',CD_HELPERS_FILE:'fixture',CD_DATA_DIR:'fixture',CLAUDE_CODE_OAUTH_TOKEN:'fixture',ANTHROPIC_CUSTOM:'fixture'};
 const env=thirdPartyEnv({...secret,PATH:'/bin'},{...secret,PATH:'override',MY_VAR:'ok'});
 assert.deepEqual(env,{PATH:'/bin',MY_VAR:'ok'});
});
test('图片只写新文件，拒绝链接、保留目录及无效格式，已有文件不变',t=>{
 const dir=scratch(t);
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lm5cAAAAASUVORK5CYII=','base64');
 const img=target(dir,'assets/a.png');img.save(png);
 assert.throws(()=>img.save(png));
 assert.throws(()=>target(dir,'assets/b.png').save(Buffer.from('invalid')));
 fs.symlinkSync(path.join(dir,'assets'),path.join(dir,'alias'));
 for(const rel of ['alias/b.png','.git/new.png','.env','../bad.png','assets/a.png'])assert.throws(()=>target(dir,rel));
 assert.deepEqual(fs.readFileSync(img.out),png);
});
test('图片地址与大小限制使用合成响应，不发送网络请求',async()=>{
 await assert.rejects(download('http://sample.invalid/a.png'),/地址/);
 await assert.rejects(download('https://sample.invalid/a.png',undefined,async()=>[{address:'127.0.0.1'}]),/地址/);
 await assert.rejects(limited([Buffer.alloc(4),Buffer.alloc(4)],6),/过大/);
});
test('退出回收实际的临时进程，重复关闭可安全返回',{timeout:5000},async t=>{
 const registry=require('../src/group-chat/children').createGroupChildren();
 const proc=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore',env:{PATH:'/usr/bin:/bin'}});
 t.after(()=>{if(proc.exitCode==null&&proc.signalCode==null)proc.kill();});
 const closed=once(proc,'close');registry.track(proc);
 await once(proc,'spawn');await Promise.all([registry.shutdown(),registry.shutdown(),closed]);
 assert(registry.closing);assert(proc.signalCode);
});
test('MCP 启动中关窗立即取消等待并终止子进程',{timeout:5000},async t=>{
 const dir=scratch(t),pidFile=path.join(dir,'child.pid');
 const owner=Object.assign(new EventEmitter(),{isDestroyed:()=>false});
 const desk=createToolDesk({approve:async()=>true,resolve:async()=>({env:{},cwd:dir,servers:{waiter:{
   type:'stdio',command:process.execPath,args:['-e',"require('fs').writeFileSync('child.pid',String(process.pid));setInterval(()=>{},1000)"]
 }}})});
 t.after(()=>desk.dispose());
 const req={groupId:'group',server:'waiter',id:'ticket'};
 const opened=desk.action(owner,{...req,op:'start'});
 for(let i=0;i<90&&!fs.existsSync(pidFile);i++)await new Promise(r=>setTimeout(r,25));
 const pid=Number(fs.readFileSync(pidFile,'utf8'));assert(pid>0);
 const failed=assert.rejects(opened);
 await desk.action(owner,{...req,op:'end'});await failed;
 for(let i=0;i<50;i++){try{process.kill(pid,0);}catch(e){assert.equal(e.code,'ESRCH');return;}await new Promise(r=>setTimeout(r,25));}
 assert.fail('MCP still running');
});

test('工作台只使用进程内的内置浏览器，拒绝冒名及自定义回环地址',async t=>{
 const cwd=scratch(t),owner=Object.assign(new EventEmitter(),{isDestroyed:()=>false});
 const {createBuiltinBrowserMcp}=require('../src/builtin-browser-mcp');
 const builtin=createBuiltinBrowserMcp({BrowserWindow:class{},screen:{}});
 const servers={builtin_browser:{type:'builtin',handleRpc:builtin.handleRpc}};
 const desk=createToolDesk({approve:async()=>true,resolve:async()=>({cwd,env:{},servers})});
 t.after(()=>desk.dispose());
 const start=server=>desk.action(owner,{groupId:'g',op:'start',server});
 const active=await start('builtin_browser');
 assert(active.tools.some(x=>x.name==='builtin_browser_tabs'));
 await desk.action(owner,{op:'end',groupId:'g',id:active.id});
 servers.builtin_browser={type:'http',url:'http://127.0.0.1:1'};
 await assert.rejects(start('builtin_browser'),/内置浏览器连接无效/);
 for(const url of ['http://127.0.0.1:1','http://[::1]','https://localhost','https://127.1']){
   servers.extra={type:'http',url};
   await assert.rejects(start('extra'),/MCP_ADDRESS/);
 }
});
