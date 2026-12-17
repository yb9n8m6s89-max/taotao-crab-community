'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createSearchConfig}=require('../src/voice/search-config');
test('search preferences keep credentials private, preserve them on ordinary edits and save with mode 600',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'search-config-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const settings=createSearchConfig({file:path.join(dir,'search.json')});
  assert.equal(settings.public().vendor,'zhipu-coding');assert.equal(settings.public().hasKey,false);
  settings.set({enabled:true,vendor:'tavily',apiKey:'fixture-credential'});
  assert.equal(settings.private().apiKey,'fixture-credential');assert.doesNotMatch(JSON.stringify(settings.public()),/fixture-credential/);
  assert.equal(fs.statSync(path.join(dir,'search.json')).mode&0o777,0o600);
  settings.set({enabled:false});assert.equal(settings.private().apiKey,'fixture-credential');
  assert.throws(()=>settings.set({apiKey:'x\ny'}));assert.equal(settings.private().apiKey,'fixture-credential');
});
test('switching vendor cannot send the previous credential to the new vendor',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'search-config-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const settings=createSearchConfig({file:path.join(dir,'search.json')});
  settings.set({vendor:'tavily',apiKey:'fixture-credential'});settings.set({vendor:'zhipu'});
  assert.equal(settings.private().apiKey,'');assert.equal(settings.public().hasKey,false);
});
