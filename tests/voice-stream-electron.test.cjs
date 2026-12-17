'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),tempRoot=(process.env.CD_TEST_TMP || require('node:os').tmpdir());
if(!process.versions.electron){
  const test=require('node:test'),{spawnSync}=require('node:child_process');
  test('Electron decodes continuous split MP3 through MSE before the final bytes arrive',()=>{
    const scratch=fs.mkdtempSync(path.join(tempRoot,'voice-mse-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),TMPDIR:scratch};delete env.ELECTRON_RUN_AS_NODE;
    const result=spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:25000});
    assert.equal(result.error,undefined,result.stderr);assert.equal(result.status,0,result.stdout+'\n'+result.stderr);assert.match(result.stdout,/VOICE_MSE_PASS/);
  });
}else{
  const {app,BrowserWindow,session}=require('electron');
  if(!process.env.CD_DATA_DIR?.startsWith(tempRoot+'/'))throw Error('isolated profile required');
  app.setPath('userData',process.env.CD_DATA_DIR);app.commandLine.appendSwitch('autoplay-policy','no-user-gesture-required');
  const timeout=setTimeout(()=>{console.error('MSE timed out');app.exit(1);},15000);
  app.whenReady().then(async()=>{
    session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!d.url.startsWith('data:')&&!d.url.startsWith('blob:')}));
    const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false,nodeIntegration:false,contextIsolation:true,sandbox:true}});
    await win.loadURL('data:text/html,<html><body>Muted synthetic tone stream verification</body></html>');
    for(const file of ['voice-stream-source.js','voice-media.js'])await win.webContents.executeJavaScript(fs.readFileSync(path.join(root,'src/renderer',file),'utf8'));
    // Generated 0.5s 440Hz mono tone, no human recording or vendor audio.
    const tone=fs.readFileSync(path.join(root,'tests/fixtures/voice-tone.mp3')).toString('base64');
    const result=await win.webContents.executeJavaScript(`(${run})(${JSON.stringify(tone)})`);
    assert.equal(result.supported,true);assert.equal(result.startedBeforeEnd,true);assert.equal(result.completed,true);assert.ok(result.levelEvents>0);
    clearTimeout(timeout);console.log('VOICE_MSE_PASS '+JSON.stringify(result));win.destroy();app.exit(0);
  }).catch(()=>{console.error('MSE integration failed');app.exit(1);});
}
async function run(encoded){
  const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));let started=false,endedInput=false,startedBeforeEnd=false,levelEvents=0;
  const media=VoiceMedia.create({onLevel:()=>levelEvents++});const supported=media.supportsStream();
  const stream=media.openStream({volume:0,onStart:()=>{started=true;startedBeforeEnd=!endedInput;}});
  try{
    await stream.ready;const split=Math.ceil(bytes.length/2);
    for(let i=0;i<split;i+=97)await stream.append(bytes.slice(i,Math.min(i+97,split)));
    const deadline=performance.now()+2000;while(!started&&performance.now()<deadline)await new Promise(r=>setTimeout(r,10));
    if(!started)throw Error('did not start before input completion');
    for(let i=split;i<bytes.length;i+=97)await stream.append(bytes.slice(i,i+97));
    endedInput=true;await stream.end();await stream.done;return {supported,startedBeforeEnd,completed:true,levelEvents};
  }finally{bytes.fill(0);media.dispose();}
}
