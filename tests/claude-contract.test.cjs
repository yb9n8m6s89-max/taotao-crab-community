'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const base=process.env.CD_TEST_TMP || require('node:os').tmpdir();
function fixture(t,mode='ok'){
 fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'cli-contract-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const versions=path.join(root,'versions');fs.mkdirSync(versions);const bin=path.join(versions,'2.1.312');
 fs.writeFileSync(bin,'#!'+process.execPath+'\n'+`const fs=require('fs'),path=require('path'),http=require('http');const mode=${JSON.stringify(mode)};const args=process.argv.slice(2);const output=m=>console.log(JSON.stringify(m));
if(args.includes('--version')){console.log(mode==='version'?'2.1.999 (Claude Code)':'2.1.312 (Claude Code)');process.exit(0);}
if(args.includes('--help')){console.log(mode==='flags'?'--version':${JSON.stringify('-p --input-format --output-format --verbose --include-partial-messages --permission-prompt-tool --resume --model --effort --permission-mode --append-system-prompt --mcp-config --bare --setting-sources --strict-mcp-config')});process.exit(0);}
if(mode==='noinit'){process.stdin.resume();return;}
const history=path.join(process.env.CLAUDE_CONFIG_DIR,'projects',process.cwd().replace(/[^a-zA-Z0-9]/g,'-'));let lines='';try{lines=fs.readFileSync(path.join(history,args[args.indexOf('--resume')+1]+'.jsonl'),'utf8');}catch{}
const messages=lines.split('\\n').filter(Boolean).map(x=>JSON.parse(x).message).filter(Boolean);let buffer='',phase=0;
function model(){const body=JSON.stringify({model:'fixture',messages:mode==='history'?[]:messages});const req=http.request(process.env.ANTHROPIC_BASE_URL+'/v1/messages',{method:'POST',headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)}},res=>{let text='';res.on('data',d=>text+=d);res.on('end',()=>{if(phase++===0)output({type:'control_request',request_id:'permit',request:{subtype:'can_use_tool',tool_name:'Bash',input:{command:'touch must-not-exist.txt'}}});else output({type:'result',subtype:'success',is_error:false,result:'LOCAL_CONTRACT_OK'});});});req.end(body);}
process.stdin.on('data',d=>{buffer+=d;let at;while((at=buffer.indexOf('\\n'))>=0){const msg=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(msg.type==='control_request')output({type:'control_response',response:{subtype:'success',request_id:msg.request_id,response:msg.request.subtype==='initialize'?{claude_code_version:'2.1.312',commands:[],models:[]}: {}}});else if(msg.type==='user')model();else if(msg.type==='control_response'){if(mode==='write')fs.writeFileSync(path.join(process.cwd(),'must-not-exist.txt'),'bad');model();}}});
`,{mode:0o700});return{root,bin};
}
test('16.4 contract uses a native file, real initialize IDs, restored sample history and a denied tool without real model calls',async t=>{
 const {checkClaudeBinary}=require('../src/claude-contract'),f=fixture(t);const result=await checkClaudeBinary(f.bin,{version:'2.1.312',tempRoot:f.root});assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.version,'2.1.312');assert.equal(result.sampleHistoryLoaded,true);assert.equal(result.permissionDenied,true);assert.equal(result.localRequests,2);assert.equal(result.externalRequests,0);assert.equal(fs.readdirSync(f.root).filter(n=>n.startsWith('selfcheck-')).length,0);
});
test('16.4 mismatched version or missing application flags fails before chat probing',async t=>{
 const {checkClaudeBinary}=require('../src/claude-contract');for(const mode of ['version','flags']){const f=fixture(t,mode),r=await checkClaudeBinary(f.bin,{version:'2.1.312',tempRoot:f.root});assert.equal(r.ok,false);assert.ok(r.failures.some(x=>mode==='version'?x==='CLI_VERSION_MISMATCH':x.startsWith('CLI_FLAG_MISSING')));}
});
test('16.4 missing initialize never publishes success and the child is cleaned up',async t=>{
 const {checkClaudeBinary}=require('../src/claude-contract'),f=fixture(t,'noinit');const r=await checkClaudeBinary(f.bin,{version:'2.1.312',tempRoot:f.root,timeoutMs:1000});assert.equal(r.ok,false);assert.ok(r.failures.includes('CLI_INITIALIZE_TIMEOUT'));assert.equal(fs.readdirSync(f.root).filter(n=>n.startsWith('selfcheck-')).length,0);
});
test('16.4 skipped sample history and ignored tool denial both fail closed',async t=>{
 const {checkClaudeBinary}=require('../src/claude-contract');for(const mode of ['history','write']){const f=fixture(t,mode),r=await checkClaudeBinary(f.bin,{version:'2.1.312',tempRoot:f.root});assert.equal(r.ok,false);assert.ok(r.failures.includes(mode==='history'?'CLI_HISTORY_NOT_RESTORED':'CLI_PERMISSION_CONTRACT_FAILED'),JSON.stringify(r));}
});
