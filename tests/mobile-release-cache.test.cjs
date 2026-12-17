'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const scratchRoot=(process.env.CD_TEST_TMP || require('node:os').tmpdir());
if(!process.versions.electron){
  const test=require('node:test'),net=require('node:net'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
  test('D release loads one fresh asset set even while Chromium retains the previous unversioned assets',async t=>{
    const root=path.resolve(__dirname,'..'),web=path.join(root,'remote/web'),scratch=fs.mkdtempSync(path.join(scratchRoot,'mobile-release-'));
    const fixtureWeb=path.join(scratch,'web'),data=path.join(scratch,'relay');fs.mkdirSync(data);fs.cpSync(web,fixtureWeb,{recursive:true});
    const html=fs.readFileSync(path.join(web,'index.html'),'utf8');
    const assets=[...html.matchAll(/(?:src|href)="([^"?#]+\.(?:js|css)(?:[?#][^"]*)?)"/g)].map(m=>m[1]);
    assert.ok(assets.length>=15);const expected={};
    for(const asset of assets){const file=asset.split(/[?#]/)[0];expected[asset]=crypto.createHash('sha256').update(fs.readFileSync(path.join(web,file))).digest('hex');fs.writeFileSync(path.join(fixtureWeb,file),file.endsWith('.js')?'/* legacy-asset */ window.__legacyAssets=(window.__legacyAssets||0)+1;':'/* legacy-asset */ body{--legacy-cache:1}');}
    fs.writeFileSync(path.join(fixtureWeb,'prime.html'),'<!doctype html>'+assets.map(a=>a.split(/[?#]/)[0]).map(a=>a.endsWith('.js')?'<script src="'+a+'"></script>':'<link rel="stylesheet" href="'+a+'">').join(''));
    fs.writeFileSync(path.join(data,'config.json'),JSON.stringify({agentTokenHash:crypto.createHash('sha256').update('synthetic-release-test').digest('hex')}),{mode:0o600});fs.writeFileSync(path.join(data,'sessions.json'),'{}',{mode:0o600});
    const port=await new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const p=server.address().port;server.close(()=>resolve(p));});});
    const origin='http://127.0.0.1:'+port;
    const relay=spawn(process.execPath,[path.join(root,'remote/server/server.js')],{cwd:path.join(root,'remote/server'),env:{...process.env,TT_DATA_DIR:data,TT_WEB_DIR:fixtureWeb,TT_HOST:'127.0.0.1',TT_PORT:String(port),TT_ALLOWED_ORIGINS:origin},stdio:'ignore'});
    let browser;t.after(async()=>{for(const child of [browser,relay])if(child&&child.exitCode===null){const exit=new Promise(r=>child.once('exit',r));child.kill('SIGKILL');await exit;}fs.rmSync(scratch,{recursive:true,force:true});});
    let ready=false;for(let i=0;i<100;i++){try{ready=(await fetch(origin+'/tt/healthz')).ok;}catch{}if(ready)break;await new Promise(r=>setTimeout(r,25));}assert.ok(ready,'isolated relay must start');
    const env={...process.env,CD_RELEASE_TEST_DIR:scratch,CD_RELEASE_TEST_ORIGIN:origin};delete env.ELECTRON_RUN_AS_NODE;
    browser=spawn(require('electron'),[__filename],{env,stdio:['ignore','pipe','pipe','ipc']});let output='',report,stage='starting browser';
    browser.stdout.on('data',b=>output+=b);browser.stderr.on('data',b=>output+=b);
    browser.on('message',message=>{
      if(message.t==='stage')stage=message.value;
      if(message.t==='primed'){
        for(const asset of assets){const file=asset.split(/[?#]/)[0];fs.copyFileSync(path.join(web,file),path.join(fixtureWeb,file));}
        browser.send({t:'published',assets});
      }else if(message.t==='result')report=message;
    });
    const exit=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{browser.kill('SIGKILL');reject(Error('hidden cache fixture timed out at '+stage+'\n'+output));},60000);browser.once('error',reject);browser.once('exit',code=>{clearTimeout(timer);resolve(code);});});
    assert.equal(exit,0,output);assert.ok(report);assert.equal(report.staleRetained,true);assert.equal(report.demoReady,true);
    for(const asset of assets){assert.equal(report.hashes[asset],expected[asset],asset);assert.ok(report.requested.includes(new URL(asset,origin+'/tt/').href),asset);}
  });
}else{
  const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_RELEASE_TEST_DIR,origin=process.env.CD_RELEASE_TEST_ORIGIN;
  assert.ok(scratch?.startsWith(scratchRoot+path.sep));assert.match(origin||'',/^http:\/\/127\.0\.0\.1:\d+$/);
  for(const key of ['userData','sessionData','crashDumps'])app.setPath(key,path.join(scratch,key));
  app.whenReady().then(async()=>{
    const stage=value=>process.send({t:'stage',value});stage('priming old cache');
    const requested=[];session.defaultSession.webRequest.onBeforeRequest((details,done)=>{requested.push(details.url);done({cancel:!details.url.startsWith(origin+'/')&&!/^(data|blob):/.test(details.url)});});
    session.defaultSession.setPermissionRequestHandler((_wc,_permission,done)=>done(false));
    const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
    await win.loadURL(origin+'/tt/prime.html');assert.ok(await win.webContents.executeJavaScript('window.__legacyAssets>=13'));
    const publication=new Promise(resolve=>process.once('message',resolve));process.send({t:'primed'});const {assets}=await publication;stage('confirming retained cache');
    const staleRetained=await win.webContents.executeJavaScript("fetch('./app.js',{cache:'force-cache'}).then(r=>r.text()).then(t=>t.includes('legacy-asset'))");assert.equal(staleRetained,true,'the old URL must still be cached');
    requested.length=0;stage('loading new page');await win.loadURL(origin+'/tt/?demo=1');stage('checking new assets');
    const result=await win.webContents.executeJavaScript(`(async()=>{
      const assets=${JSON.stringify(assets)},hashes={};
      for(const asset of assets){const response=await fetch(asset);if(!response.ok)throw Error('Missing asset '+asset);const bytes=await response.arrayBuffer();hashes[asset]=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');}
      return {hashes,demoReady:!!window.TTTransport&&typeof window.createWorkspace==='function'&&!document.querySelector('#shell').hidden&&document.querySelector('#thread').children.length>0};
    })()`);
    assert.equal(result.demoReady,true,'the refreshed page must initialize using the new assets');
    const manifest=JSON.parse(fs.readFileSync(path.join(scratch,'web/release-versions.json'),'utf8'));
    for(const asset of assets){
      const url=new URL(asset,origin+'/tt/');
      const entry=manifest[url.pathname.slice('/tt/'.length)];
      assert.ok(entry?.version,asset+' must be registered');
      assert.equal(url.searchParams.get('v'),entry.version,asset);
      assert.equal(result.hashes[asset],entry.sha256,asset+' must serve the registered bytes');
    }
    process.send({t:'result',staleRetained,requested,...result},()=>app.exit(0));
  }).catch(error=>{console.error(error);app.exit(1);});
}
