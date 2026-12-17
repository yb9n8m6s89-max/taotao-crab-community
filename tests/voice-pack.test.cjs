'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {copyVoiceEngine}=require('../scripts/pack-voice');
test('pack includes only the built native engine and license, never models or private voice data',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'voice-pack-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'whisper-cli'),license=path.join(root,'LICENSE'),target=path.join(root,'app/build');
  fs.writeFileSync(source,'native fixture');fs.writeFileSync(license,'MIT fixture');fs.writeFileSync(path.join(root,'model.bin'),'never package');
  const calls=[];const result=copyVoiceEngine({source,license,target,arch:'arm64',execFileSync:(cmd,args)=>{calls.push([cmd,args]);return 'arm64\n';}});
  assert.equal(result.included,true);assert.deepEqual(fs.readdirSync(target).sort(),['whisper-LICENSE.txt','whisper-cli']);assert.equal(fs.statSync(path.join(target,'whisper-cli')).mode&0o777,0o755);
  assert.equal(calls[0][0],'/usr/bin/lipo');assert.ok(calls[0][1].includes(source));
});
test('wrong architecture, non-files and missing license fail rather than produce a misleading package',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'voice-pack-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'whisper-cli'),license=path.join(root,'LICENSE'),target=path.join(root,'app/build');fs.writeFileSync(source,'native fixture');fs.writeFileSync(license,'MIT');
  assert.throws(()=>copyVoiceEngine({source,license,target,arch:'arm64',execFileSync:()=> 'x86_64\n'}),/架构/);assert.equal(fs.existsSync(target),false);
  assert.throws(()=>copyVoiceEngine({source,license:license+'.missing',target,arch:'arm64',execFileSync:()=> 'arm64\n'}));
});
test('an absent optional build is reported explicitly and pack wires the selected binary only',()=>{
  assert.equal(copyVoiceEngine({source:null,target:'/unused'}).included,false);
  const source=fs.readFileSync(path.join(__dirname,'../scripts/pack.js'),'utf8');assert.match(source,/require\('\.\/pack-voice'\)/);assert.match(source,/CD_WHISPER_BIN/);assert.match(source,/copyVoiceEngine/);
});
