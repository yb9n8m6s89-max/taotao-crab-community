'use strict';
// Test-only preload. Initial JSON is one line; keep stdin open for the SSH lifetime.
// Run: node --require ./remote/test/relay-external-probe.cjs ./remote/server/server.js
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const byte=Buffer.alloc(1),line=[];
while(line.length<8192){if(fs.readSync(0,byte,0,1,null)!==1)throw Error('Synthetic fixture input ended');if(byte[0]===10)break;line.push(byte[0]);}
if(line.length>=8192)throw Error('Synthetic fixture input too large');
const input=JSON.parse(Buffer.from(line).toString('utf8'));
const port=n=>Number.isInteger(n)&&n>1024&&n<65536;
const runtimeMs=input.runtimeMs===undefined?600000:input.runtimeMs;
if(input.purpose!=='tt-relay-synthetic-pressure-v1'||!port(input.port)||!port(input.metricsPort)||input.port===input.metricsPort||
 !Number.isInteger(runtimeMs)||runtimeMs<600000||runtimeMs>3600000||
 typeof input.tempRoot!=='string'||!path.isAbsolute(input.tempRoot)||!path.basename(input.tempRoot).startsWith('tt-relay-')||
 !/^[a-f0-9]{64}$/.test(input.agentTokenHash)||!Array.isArray(input.sessionHashes)||input.sessionHashes.length!==6||
 input.sessionHashes.some(s=>typeof s!=='string'||!/^[a-f0-9]{64}$/.test(s))||new Set(input.sessionHashes).size!==6)throw Error('Invalid synthetic fixture input');
const root=fs.realpathSync(input.tempRoot),dir=fs.mkdtempSync(path.join(root,'relay-external-'));
fs.chmodSync(dir,0o700);
fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify({agentTokenHash:input.agentTokenHash}),{mode:0o600});
fs.writeFileSync(path.join(dir,'sessions.json'),JSON.stringify(Object.fromEntries(input.sessionHashes.map(s=>[s,Date.now()]))),{mode:0o600});
Object.assign(process.env,{TT_DATA_DIR:dir,TT_PORT:String(input.port),TT_HOST:'127.0.0.1',TT_ALLOWED_ORIGINS:'http://127.0.0.1',TT_WEB_DIR:path.join(__dirname,'../web')});
const serverPath=require.resolve('../server/server');
const snapshot=()=>Object.fromEntries(fs.readdirSync(dir).sort().map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync(path.join(dir,name))).digest('hex')]));
let initial,sequence=0,latest=null;
function measure(){
 const module=require.cache[serverPath],budget=module?.exports.transportStats?.();
 if(!budget)return;
 if(!initial)initial=snapshot();
 latest={at:Date.now(),sequence:++sequence,memory:process.memoryUsage(),maxRSS:process.resourceUsage().maxRSS,budget};
}
const timer=setInterval(measure,20);timer.unref();
const metrics=http.createServer((req,res)=>{
 if(req.method!=='GET'||!['/metrics','/result'].includes(req.url)){res.writeHead(404);return res.end();}
 measure();if(!latest){res.writeHead(503);return res.end('{}');}
 const value=req.url==='/result'?{...latest,contentFilesUnchanged:JSON.stringify(snapshot())===JSON.stringify(initial)}:latest;
 const data=JSON.stringify(value);res.writeHead(200,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data),'Cache-Control':'no-store'});res.end(data);
});
metrics.requestTimeout=1000;metrics.headersTimeout=1000;metrics.maxConnections=2;
metrics.on('error',()=>process.kill(process.pid,'SIGTERM'));
metrics.listen(input.metricsPort,'127.0.0.1',()=>console.log('TT_PRESSURE_READY '+JSON.stringify({pid:process.pid,relayPort:input.port,metricsPort:input.metricsPort,testDir:dir})));
let stopping=false;
function stop(){if(stopping)return;stopping=true;process.kill(process.pid,'SIGTERM');}
process.stdin.on('end',stop);process.stdin.on('error',stop);process.stdin.resume();
setTimeout(stop,runtimeMs).unref();
process.once('exit',()=>{clearInterval(timer);try{fs.rmSync(dir,{recursive:true,force:true});}catch{}});
