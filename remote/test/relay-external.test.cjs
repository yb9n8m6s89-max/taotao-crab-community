'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),{externalFixture,sleep}=require('./relay-fixture.cjs');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const port=()=>new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
test('D14 external probe uses hashed synthetic data, returns numbers and cleans up on SSH stdin EOF',async t=>{
 assert.ok(process.env.TMPDIR);const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'tt-relay-probe-'));
 const relayPort=await port(),metricsPort=await port(),agentToken=crypto.randomBytes(32).toString('base64url'),sessionTokens=Array.from({length:6},()=>crypto.randomBytes(32).toString('base64url'));
 const child=spawn(process.execPath,['--require',path.join(__dirname,'relay-external-probe.cjs'),path.join(__dirname,'../server/server.js')],{env:{...process.env},stdio:['pipe','pipe','pipe']});
 let text='',f;child.stdout.on('data',b=>{text+=b;});child.stderr.on('data',()=>{});
 t.after(async()=>{if(f)await f.close();if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGKILL');await done;}fs.rmSync(root,{recursive:true,force:true});});
 child.stdin.write(JSON.stringify({purpose:'tt-relay-synthetic-pressure-v1',tempRoot:root,port:relayPort,metricsPort,agentTokenHash:hash(agentToken),sessionHashes:sessionTokens.map(hash),runtimeMs:2700000})+'\n');
 for(let i=0;i<100&&!text.includes('TT_PRESSURE_READY ');i++){assert.equal(child.exitCode,null);await sleep(20);}
 assert.ok(text.includes('TT_PRESSURE_READY '));
 f=await externalFixture({origin:'http://127.0.0.1:'+relayPort,metricsOrigin:'http://127.0.0.1:'+metricsPort,agentToken,sessionTokens});
 const agent=await f.connect('agent'),phone=await f.connect('phone',{v2:true});phone.send({t:'client_hello',protocol:2,clientId:'a'.repeat(32)});await phone.next(m=>m.t==='client_ready');phone.send({t:'open',reqId:'external'});await agent.next(m=>m.reqId==='external');
 assert.equal(await f.contentUnchanged(),true);assert.ok(f.metrics.every(m=>typeof m.maxRSS==='number'&&typeof m.budget.rxBytes==='number'));
 const dirs=fs.readdirSync(root);assert.equal(dirs.length,1);const data=path.join(root,dirs[0]);
 for(const file of ['config.json','sessions.json']){const body=fs.readFileSync(path.join(data,file),'utf8');assert.ok(!body.includes(agentToken));assert.ok(sessionTokens.every(token=>!body.includes(token)));assert.equal(fs.statSync(path.join(data,file)).mode&0o777,0o600);}
 await f.close();f=null;
 const generator=spawn(process.execPath,[path.join(__dirname,'relay-pressure.cjs'),'--external','--megabytes=1','--clients=8'],{env:{...process.env},stdio:['pipe','pipe','pipe']});
 let report='',error='';generator.stdout.on('data',b=>report+=b);generator.stderr.on('data',b=>error+=b);
 generator.stdin.end(JSON.stringify({origin:'http://127.0.0.1:'+relayPort,metricsOrigin:'http://127.0.0.1:'+metricsPort,agentToken,sessionTokens}));
 const code=await new Promise(r=>generator.once('exit',r));assert.ok(code===0||code===2,error);
 const result=JSON.parse(report);assert.equal(result.externalRelay,true);assert.equal(result.transferredBytes,3*1024*1024);assert.equal(result.contentFilesUnchanged,true);assert.equal(result.finalReceiveBytes,0);assert.equal(result.finalSendBytes,0);
 const exited=new Promise(r=>child.once('exit',r));child.stdin.end();await exited;assert.equal(child.exitCode,0);assert.deepEqual(fs.readdirSync(root),[]);
});
test('D14 external pressure adapter refuses non-loopback endpoints before any request',async()=>{
 await assert.rejects(externalFixture({origin:'http://example.com',metricsOrigin:'http://127.0.0.1:1'}),/loopback/);
});
test('D14 external watchdog rejects an unbounded runtime before creating data or listening',async t=>{
 assert.ok(process.env.TMPDIR);const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'tt-relay-watchdog-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const config={purpose:'tt-relay-synthetic-pressure-v1',tempRoot:root,port:28766,metricsPort:28767,agentTokenHash:'a'.repeat(64),sessionHashes:Array.from({length:6},(_,i)=>String(i).repeat(64))};
 for(const runtimeMs of [599999,3600001,Infinity,null,600000.5]){
  const child=spawn(process.execPath,['--require',path.join(__dirname,'relay-external-probe.cjs'),path.join(__dirname,'../server/server.js')],{env:{...process.env},stdio:['pipe','ignore','ignore']});
  child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({...config,runtimeMs})+'\n');const code=await new Promise(r=>child.once('exit',r));assert.notEqual(code,0);assert.deepEqual(fs.readdirSync(root),[]);
 }
});
