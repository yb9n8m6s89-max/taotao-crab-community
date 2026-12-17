'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {saveHelpers,loadHelpers}=require('../src/helpers/store');
test('额度：optional config is private and backwards compatible without changing a legacy file on read',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'quota-storage-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'helpers.json');
  const old={providers:[{id:'legacy',baseUrl:'https://example.invalid/v1',apiKey:'example-api',models:[]}]};
  fs.writeFileSync(file,JSON.stringify(old));const before=fs.readFileSync(file);const value=loadHelpers(file);assert.deepEqual(fs.readFileSync(file),before);
  const p=value.providers[0];Object.assign(p,{region:'cn',plan:'payg',quotaAdapter:'aliyun-cn',anthropicAuth:'api-key',consoleUrl:'https://example.invalid/console',quotaApiKey:'example-quota',balanceAuth:{accessKeyId:'example-id',secretAccessKey:'example-secret'}});
  saveHelpers(value,file);assert.deepEqual(loadHelpers(file).providers[0],p);assert.equal(fs.statSync(file).mode&0o777,0o600);
  for(const change of [{region:'wrong'},{plan:'wrong'},{anthropicAuth:'wrong'},{balanceAuth:[]},{balanceAuth:{accessKeyId:123,secretAccessKey:'x'}},{quotaApiKey:{secret:'wrong'}}])assert.throws(()=>saveHelpers({providers:[{...p,...change}]},file),/格式/);
});
