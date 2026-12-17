'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto'),{spawn}=require('node:child_process'),{once}=require('node:events');
const base=process.env.CD_TEST_TMP || require('node:os').tmpdir();
function scratch(t){fs.mkdirSync(base,{recursive:true});const dir=fs.mkdtempSync(path.join(base,'activity-store-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
const wait=async fn=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,30));}assert.ok(fn(),'activity state not ready');};
test('C12 merger expires dead/interrupted files, prunes completed jobs, and does not revive stale reused PIDs',t=>{
 const {readAgentActivity}=require('../src/helpers/agent-activity');const dir=scratch(t),store=path.join(dir,'helpers-activity');fs.mkdirSync(store);const now=2000000;
 const put=(pid,at,jobs)=>fs.writeFileSync(path.join(store,pid+'.json'),JSON.stringify({pid,at,jobs}));
 put(10,now-1000,[{key:'dead',running:true,lastAt:now-1500,startAt:now-2000}]);put(11,now-610000,[{key:'expired',running:true,lastAt:now-620000}]);
 put(12,now-1000,[{key:'done',running:false,endedAt:now-610000,lastAt:now-620000}]);put(13,now-610000,[{key:'reused',running:true,lastAt:now-620000}]);
 const opts={now:()=>now,alive:pid=>pid===12||pid===13};const jobs=readAgentActivity(dir,opts);assert.deepEqual(jobs.map(j=>j.key),['dead']);assert.equal(jobs[0].running,false);assert.equal(jobs[0].interrupted,true);assert.equal(fs.existsSync(path.join(store,'11.json')),false);assert.equal(fs.existsSync(path.join(store,'13.json')),false);
 assert.deepEqual(readAgentActivity(dir,{...opts,now:()=>now+610000}),[]);assert.equal(fs.existsSync(path.join(store,'10.json')),false);
});
test('C12 writeMcpConfig resolves CD_HELPER_DATA_DIR without CD_DATA_DIR for activity and install notices; clean shutdown removes its PID file',async t=>{
 const dir=scratch(t),data=path.join(dir,'data'),cwd=path.join(dir,'workspace');fs.mkdirSync(data);fs.mkdirSync(cwd);const cli=path.join(dir,'fake-cli');fs.writeFileSync(cli,'#!'+process.execPath+'\nconsole.log("检查文件");setTimeout(()=>process.exit(0),250);\n',{mode:0o700});
 const helpers=path.join(dir,'helpers.json');fs.writeFileSync(helpers,JSON.stringify({enabled:true,providers:[],extensions:{},agents:{codebuddy:{enabled:true,path:cli},cursor:{enabled:true,path:'/no-fixture-agent-here'}}}));
 const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8'),a=source.indexOf('function writeMcpConfig('),b=source.indexOf('\nfunction loadConfig(',a),env={PATH:'/usr/bin:/bin',HOME:dir,TMPDIR:dir};
 const ctx={fs,path,crypto,DATA_DIR:data,MCP_SERVER:path.resolve(__dirname,'../src/helpers/mcp-server.js'),process:{execPath:process.execPath,env:{CD_HELPERS_FILE:helpers}},findNode:()=>null,helpersStore:{loadHelpers:()=>({}),extensionServers:()=>({})},writePrivateMcp:require('../src/mcp-config').writePrivateMcp};vm.createContext(ctx);vm.runInContext(source.slice(a,b),ctx);
 const file=ctx.writeMcpConfig('fixture',cwd,env,true),server=JSON.parse(fs.readFileSync(file)).mcpServers.helpers;
 const expanded=Object.fromEntries(Object.entries(server.env).map(([k,v])=>[k,typeof v==='string'&&/^\$\{[^}]+\}$/.test(v)?env[v.slice(2,-1)]:v]));assert.equal(expanded.CD_HELPER_DATA_DIR,data);assert.equal(expanded.CD_DATA_DIR,undefined);
 const child=spawn(server.command,server.args,{cwd,env:{...env,...expanded},stdio:['pipe','pipe','pipe']});let buffer='',counter=0;const replies=new Map();child.stdout.on('data',d=>{buffer+=d;let at;while((at=buffer.indexOf('\n'))>=0){const message=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(message.id)replies.set(message.id,message);}});child.stdin.on('error',()=>{});
 t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await once(child,'exit');}});
 const call=async agent=>{const id=++counter;child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name:'run_agent',arguments:{agent,task:'只检查空目录',read_only:true}}})+'\n');await wait(()=>replies.has(id));return replies.get(id);};
 await call('codebuddy');const activity=path.join(data,'helpers-activity',child.pid+'.json');const record=JSON.parse(fs.readFileSync(activity));assert.ok(record.jobs.some(j=>j.lines.some(line=>line.text==='检查文件')));
 await call('cursor');assert.equal(JSON.parse(fs.readFileSync(path.join(data,'agent-install-requests.json'))).at(-1).id,'cursor');
 const ended=once(child,'exit');child.stdin.end();await ended;assert.equal(fs.existsSync(activity),false);
});
