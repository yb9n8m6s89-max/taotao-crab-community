'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const base=process.env.CD_TEST_TMP || require('node:os').tmpdir();fs.mkdirSync(base,{recursive:true});
function temp(t){const d=fs.mkdtempSync(path.join(base,'setup-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;}
test('stage2 every shipped external component has official manual instructions and serializable metadata',()=>{
 const {INSTALL_SOURCES}=require('../src/setup-sources');
 for(const k of ['node','claude','mcp','codex','codebuddy','cursor','gemini','zcode','dsh','chrome','python','edge','whisper','whisperModel','wake','native','cmake','developer']){const c=INSTALL_SOURCES[k];assert.ok(c,k);assert.match(c.url,/^https:\/\//);assert.ok(c.steps.length,k);assert.ok(c.source.length,k);}
 assert.deepEqual(structuredClone(INSTALL_SOURCES),INSTALL_SOURCES);
});
test('stage2 installation errors explain network, timeout, permission, disk and keep secrets out of diagnostics',()=>{
 const {installFailure,redact}=require('../src/setup-process');
 for(const [message,word]of [['getaddrinfo ENOTFOUND','网络'],['ETIMEDOUT','超时'],['EACCES permission denied','权限'],['ENOSPC no space left','空间'],['exit 1','手动']])assert.match(installFailure(Error(message)).error,new RegExp(word));
 assert.ok(!redact('Authorization: Bearer fixture-secret https://a.invalid/?token=fixture-secret',{API_KEY:'fixture-secret'}).includes('fixture-secret'));
});
test('stage2 fake commands settle on success, failure, spawn error and SIGTERM-resistant timeout',async()=>{
 const {runSetupCommand}=require('../src/setup-process');
 assert.equal((await runSetupCommand(process.execPath,['-e','process.stdout.write("done")'],{env:process.env,timeout:5000})).code,0);
 assert.equal((await runSetupCommand(process.execPath,['-e','process.exit(3)'],{env:process.env})).code,3);
 assert.equal((await runSetupCommand('/nonexistent-stage2',[],{env:process.env})).code,-1);
 const start=Date.now(),r=await runSetupCommand(process.execPath,['-e','process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'],{env:process.env,timeout:150,graceMs:50});assert.equal(r.timedOut,true);assert.ok(Date.now()-start<2000);
});
test('stage2 installing a dependent component installs Node first, skips installed components, verifies and returns manual fallback',async t=>{
 const {createSetup}=require('../src/setup'),dataDir=temp(t),calls=[];let hasNode=false,hasCodex=false;
 const s=createSetup({dataDir,getEnv:async()=>({PATH:'/fake'}),findBin:()=>null});
 s.components.node.check=async()=>({installed:hasNode});s.components.node.install=async()=>{calls.push('node');hasNode=true;};
 s.components.codex.check=async()=>({installed:hasCodex});s.components.codex.install=async()=>{calls.push('codex');hasCodex=true;};
 let r=await s.installKeys(['codex']);assert.equal(r.codex.ok,true);assert.deepEqual(calls,['node','codex']);await s.installKeys(['codex']);assert.equal(calls.length,2);
 hasCodex=false;s.components.codex.install=async()=>{throw Error('EACCES');};r=await s.installKeys(['codex']);assert.equal(r.codex.ok,false);assert.match(r.codex.error,/权限/);assert.match(r.codex.manual.url,/openai|chatgpt/);
 s.components.codex.install=async()=>{};r=await s.installKeys(['codex']);assert.equal(r.codex.ok,false,'exit zero without installed binary must fail');
});
test('stage2 no cache volume resolves all writable runtime paths inside a new HOME and never adopts author paths',t=>{
 const {resolveAppPaths}=require('../src/app-paths'),home=temp(t),appData=path.join(home,'Library/Application Support');
 const p=resolveAppPaths({env:{HOME:home},home,appData,exists:()=>false});assert.equal(p.dataDir,path.join(appData,'TaotaoCrab-Community'));
 for(const key of ['modelDirectory','edgePath','wakeModelDirectory','mcpDir','zcodeShim']){assert.ok(p[key].startsWith(p.dataDir+path.sep),key);assert.ok(!p[key].slice(home.length).includes('/Volumes/'));}
 const isolated=resolveAppPaths({env:{CD_DATA_DIR:path.join(home,'isolated')},home,appData,exists:()=>true});assert.ok(isolated.mcpDir.startsWith(isolated.dataDir));assert.ok(isolated.modelDirectory.startsWith(isolated.dataDir));
});
test('stage2 inherited real helpers is rejected before test runners or isolated App can touch data',()=>{
 const {assertHelpersIsolation}=require('../src/helpers-isolation');
 for(const filename of ['/Volumes/缓存盘/Claude/desktop-app/helpers.json','/Volumes/缓存盘/Claude/desktop-app/../desktop-app/helpers.json'])assert.throws(()=>assertHelpersIsolation({CD_DATA_DIR:'/tmp/fixture',CD_HELPERS_FILE:filename}),/CD_HELPERS_FILE/);
 assert.doesNotThrow(()=>assertHelpersIsolation({CD_DATA_DIR:'/tmp/fixture',CD_HELPERS_FILE:'/tmp/fixture/helpers.json'}));
 const source=fs.readFileSync(path.join(__dirname,'../scripts/check-all.cjs'),'utf8');assert.ok(source.indexOf('assertHelpersIsolation(process.env')<source.indexOf('fs.mkdirSync(tempRoot'));
});
test('stage2 fake npm installation rechecks binary presence and handles timeout, permissions and disk failures without real installation',async t=>{
 const {createSetup}=require('../src/setup');
 for(const failure of [null,'ETIMEDOUT','EACCES permission denied','ENOSPC no space left']){
  const dataDir=temp(t),commands=[];let codex=false;
  const setup=createSetup({dataDir,home:dataDir,getEnv:async()=>({PATH:'/fake',HOME:dataDir}),findBin:(_env,k)=>k==='npm'?'/fake/npm':null,
   run:async(bin,args)=>{commands.push([bin,args]);if(!failure)codex=true;return {code:failure?1:0,out:failure||'',timedOut:failure==='ETIMEDOUT'};}});
  setup.components.node.check=async()=>({installed:true});setup.components.codex.check=async()=>({installed:codex});
  const result=await setup.installKeys(['codex']);assert.equal(commands.length,1);assert.equal(commands[0][0],'/fake/npm');assert.ok(commands[0][1].includes(path.join(dataDir,'tools/npm')));
  assert.equal(result.codex.ok,!failure);if(failure){assert.ok(result.codex.error);assert.ok(result.codex.manual.url);}
 }
});
test('stage2 check DTO contains no functions, and a selected optional component does not install unrelated tools',async t=>{
 const {createSetup}=require('../src/setup'),dataDir=temp(t);let installed=false;
 const setup=createSetup({dataDir,home:dataDir,getEnv:async()=>({PATH:'/fake',HOME:dataDir}),findBin:()=>null,execFile:(_bin,_args,_opts,cb)=>cb(Error('fixture missing'),'','')});
 const status=await setup.checkAll();assert.deepEqual(structuredClone(status),status);assert.ok(status.whisperModel.manual.directory.startsWith(dataDir));
 for(const c of Object.values(setup.components))c.install=async()=>assert.fail('unexpected unrelated installer');
 setup.components.dsh.check=async()=>({installed});setup.components.node.check=async()=>({installed:true});setup.components.dsh.install=async()=>{installed=true;};
 assert.equal((await setup.installKeys(['dsh'])).dsh.ok,true);
});
test('stage2 signed desktop downloads use a disposable HOME, official source and private staging; existing Apps survive',async t=>{
 const {createExtraInstallers}=require('../src/setup-extra'),home=temp(t),toolsDir=path.join(home,'tools'),calls=[];
 const extra=createExtraInstallers({home,toolsDir,paths:{},buildDir:path.join(home,'build'),getEnv:async()=>({HOME:home}),findBin:()=>null,
  fetchImpl:async url=>{assert.equal(new URL(url).hostname,'cdn-zcode.z.ai');return new Response('fake dmg');},
  run:async(bin,args)=>{calls.push([bin,args]);if(bin.endsWith('hdiutil')&&args[0]==='attach')fs.mkdirSync(path.join(args[4],'ZCode.app'),{recursive:true});if(bin.endsWith('ditto'))fs.cpSync(args[0],args[1],{recursive:true});return {code:0,out:''};}});
 await extra.appDmg('zcode','ZCode.app');assert.ok(fs.existsSync(path.join(home,'Applications/ZCode.app')));assert.ok(calls.some(([bin])=>bin.endsWith('spctl')));assert.ok(calls.some(([bin,args])=>bin.endsWith('hdiutil')&&args[0]==='detach'));
 await assert.rejects(extra.appDmg('zcode','ZCode.app'),/已存在/);assert.ok(fs.existsSync(path.join(home,'Applications/ZCode.app')));
});
test('stage2 credential split across command output chunks is never emitted in installation diagnostics',async()=>{
 const {runSetupCommand}=require('../src/setup-process'),lines=[];
 const result=await runSetupCommand(process.execPath,['-e',`process.stdout.write('fixture-');setTimeout(()=>process.stdout.end('split-secret\\n'),20)`],{env:{...process.env,API_KEY:'fixture-split-secret'},onLog:line=>lines.push(line)});
 assert.equal(result.code,0);assert.ok(!result.out.includes('fixture-split-secret'));assert.ok(!lines.join('').includes('fixture-split-secret'));
});
test('stage2 native recovery uses ASCII compiler paths with a Chinese data folder and never runs a real compiler',async t=>{
 const {createExtraInstallers}=require('../src/setup-extra'),root=path.join(temp(t),'中文数据'),toolsDir=path.join(root,'tools'),outputs=[];
 const extra=createExtraInstallers({toolsDir,paths:{},buildDir:path.join(root,'build'),getEnv:async()=>({}),findBin:()=>null,
  run:async(bin,args,options)=>{if(bin.endsWith('xcrun')){assert.ok(args.filter(x=>x.endsWith('.swift')).every(x=>/^\/tmp\/taotao-native-/.test(x)));assert.match(options.env.SWIFT_MODULECACHE_PATH,/^\/tmp\/taotao-native-/);const output=args.at(-1);fs.writeFileSync(output,'fake binary');outputs.push(output);}return {code:0,out:'/fake/xcode'};}});
 await extra.native();assert.equal(outputs.length,3);for(const file of outputs)assert.equal(fs.existsSync(file),false);for(const name of ['speech-helper','wake-capture','voice-interrupt-mac-asr'])assert.ok(fs.existsSync(path.join(toolsDir,'native',name)));
});
test('stage2 newly installed user Applications are detected by helpers without an App restart',t=>{
 const home=temp(t),data=path.join(home,'data');fs.mkdirSync(data);
 const code=`const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');const store=require(${JSON.stringify(path.resolve(__dirname,'../src/helpers/store'))});const app=path.join(process.env.HOME,'Applications/ZCode.app');assert.equal(store.AGENTS.zcode.available(),false);fs.mkdirSync(path.join(app,'Contents/Resources/glm'),{recursive:true});fs.writeFileSync(path.join(app,'Contents/Resources/glm/zcode.cjs'),'fixture');assert.equal(store.AGENTS.zcode.available(),true);assert.equal(store.AGENTS.zcode.bin({}),path.join(app,'Contents/MacOS/ZCode'));`;
 // Hide a system ZCode during detection so this test models a clean Mac regardless of the host.
 const prefix=`const f=require('node:fs'),exists=f.existsSync;f.existsSync=p=>String(p).startsWith('/Applications/ZCode.app')?false:exists(p);`;
 const r=require('node:child_process').spawnSync(process.execPath,['-e',prefix+code],{env:{PATH:'/usr/bin:/bin',HOME:home,CD_DATA_DIR:data,CD_HELPERS_FILE:path.join(data,'helpers.json')},encoding:'utf8'});assert.equal(r.status,0,r.stderr);
});
test('stage2 setup shares the main model downloader instead of creating competing writers',async t=>{
 const {createSetup}=require('../src/setup'),dataDir=temp(t);let ready=false,started=0;
 const download={inspect:async()=>({phase:ready?'ready':'idle'}),start:async()=>{started++;ready=true;}};
 const s=createSetup({dataDir,home:dataDir,getEnv:async()=>({}),findBin:()=>null,getModelDownload:()=>download});
 assert.equal((await s.installKeys(['whisperModel'])).whisperModel.ok,true);assert.equal(started,1);assert.ok(!fs.existsSync(path.join(dataDir,'voice-models')));
});
