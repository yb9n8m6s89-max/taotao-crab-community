'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const base=process.env.CD_TEST_TMP || require('node:os').tmpdir();
function fixture(t,{checksum,version='2.1.312',signatureFails=false}={}){
 fs.mkdirSync(base,{recursive:true});const dir=fs.mkdtempSync(path.join(base,'release-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const bytes=Buffer.from('fake native executable'),calls=[],verified=[];
 const manifest={version,platforms:{'darwin-arm64':{binary:'claude',size:bytes.length,checksum:checksum||crypto.createHash('sha256').update(bytes).digest('hex')}}};
 const fetchImpl=async(url,options)=>{calls.push({url,options});return new Response(url.endsWith('manifest.json')?JSON.stringify(manifest):bytes,{status:200});};
 const verify=async file=>{assert.deepEqual(fs.readFileSync(file),bytes);assert.equal(fs.statSync(file).mode&0o777,0o600);verified.push(file);if(signatureFails)throw Error('bad signature');};
 return{dir,bytes,calls,verified,fetchImpl,verify,destination:path.join(dir,'native')};
}
test('16.1 native release verifies exact size and SHA before platform signature and executable permission',async t=>{
 const {downloadRelease}=require('../src/claude-release'),f=fixture(t);const result=await downloadRelease({...f,version:'2.1.312',platform:'darwin-arm64'});assert.equal(result.version,'2.1.312');assert.equal(f.verified.length,1);assert.equal(fs.statSync(f.destination).mode&0o777,0o700);assert.equal(fs.statSync(f.destination).isFile(),true);
 assert.deepEqual(f.calls.map(c=>c.url),['https://downloads.claude.ai/claude-code-releases/2.1.312/manifest.json','https://downloads.claude.ai/claude-code-releases/2.1.312/darwin-arm64/claude']);assert.ok(f.calls.every(c=>c.options.redirect==='error'&&!c.options.headers?.authorization));
});
test('16.1 bad checksum never reaches signature checking and leaves no executable',async t=>{
 const {downloadRelease}=require('../src/claude-release'),f=fixture(t,{checksum:'0'.repeat(64)});await assert.rejects(downloadRelease({...f,version:'2.1.312',platform:'darwin-arm64'}),{code:'CLI_CHECKSUM_MISMATCH'});assert.equal(f.verified.length,0);assert.equal(fs.existsSync(f.destination),false);
});
test('16.1 rejects version traversal and unexpected platform before any request',async t=>{
 const {downloadRelease}=require('../src/claude-release'),f=fixture(t);for(const args of [{version:'../outside',platform:'darwin-arm64'},{version:'2.1.312',platform:'../../bad'}])await assert.rejects(downloadRelease({...f,...args}));assert.equal(f.calls.length,0);
});
test('16.1 manifest version mismatch and oversized manifest fail before payload download',async t=>{
 const {downloadRelease}=require('../src/claude-release'),f=fixture(t,{version:'2.1.999'});await assert.rejects(downloadRelease({...f,version:'2.1.312',platform:'darwin-arm64'}));assert.equal(f.calls.length,1);
 await assert.rejects(downloadRelease({...f,version:'2.1.312',platform:'darwin-arm64',fetchImpl:async()=>new Response('x'.repeat(70000))}),{code:'CLI_DOWNLOAD_TOO_LARGE'});
});
test('16.1 invalid platform signature removes the download and fails closed',async t=>{
 const {downloadRelease}=require('../src/claude-release'),f=fixture(t,{signatureFails:true});await assert.rejects(downloadRelease({...f,version:'2.1.312',platform:'darwin-arm64'}),{code:'CLI_SIGNATURE_INVALID'});assert.equal(f.verified.length,1);assert.equal(fs.existsSync(f.destination),false);
});
test('16.1 an existing destination is never overwritten or removed by failure cleanup',async t=>{
 const {downloadRelease}=require('../src/claude-release'),f=fixture(t);fs.writeFileSync(f.destination,'keep existing');await assert.rejects(downloadRelease({...f,version:'2.1.312',platform:'darwin-arm64'}));assert.equal(fs.readFileSync(f.destination,'utf8'),'keep existing');
});
test('16.1 cancellation before download sends no request or executable',async t=>{
 const {downloadRelease}=require('../src/claude-release'),f=fixture(t),abort=new AbortController();abort.abort();await assert.rejects(downloadRelease({...f,version:'2.1.312',platform:'darwin-arm64',signal:abort.signal}),{code:'CLI_DOWNLOAD_CANCELLED'});assert.equal(f.calls.length,0);assert.equal(fs.existsSync(f.destination),false);
});
