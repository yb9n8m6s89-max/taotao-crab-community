'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {readCodexUsage}=require('../src/codex-usage');
test('CLI quota uses the documented handshake and only publishes the Codex bucket',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'crab-quota-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const bin=path.join(dir,'codex');
  fs.writeFileSync(bin,'#!'+process.execPath+'\n'+`
const input=require('node:readline').createInterface({input:process.stdin});
let initialized=false;
input.on('line',line=>{
  const req=JSON.parse(line);
  if(req.method==='initialize')console.log(JSON.stringify({id:req.id,result:{}}));
  else if(req.method==='initialized')initialized=true;
  else if(initialized && req.method==='account/rateLimits/read')console.log(JSON.stringify({id:req.id,result:{
    rateLimits:{primary:{usedPercent:100}},rateLimitsByLimitId:{codex:{primary:{usedPercent:34,windowDurationMins:300,resetsAt:1800000000},secondary:{usedPercent:0,windowDurationMins:10080}}}
  }}));
});
`,{mode:0o700});
  const result=await readCodexUsage(bin,{HOME:dir},{cwd:dir,timeoutMs:2500});
  assert.deepEqual(result.windows,[{remaining:66,minutes:300,resetsAt:1800000000},{remaining:100,minutes:10080,resetsAt:null}]);
});
