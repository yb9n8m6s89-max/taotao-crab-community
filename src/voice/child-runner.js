'use strict';
const {spawn:spawnChild}=require('node:child_process');
const {stopProcess}=require('../process-tree');

function failure(code) {
  const messages={VOICE_INVALID_ARGUMENT:'语音命令参数无效',VOICE_COMMAND_FAILED:'语音组件运行失败',VOICE_OUTPUT_LIMIT:'语音组件输出超过上限',VOICE_TIMEOUT:'语音操作超时',ABORT_ERR:'语音操作已取消'};
  const error=new Error(messages[code]);error.code=code;if(code==='ABORT_ERR')error.name='AbortError';return error;
}
function groupExists(child){
  if(process.platform==='win32'||!Number.isInteger(child?.pid)||child.pid<=0)return false;
  try{process.kill(-child.pid,0);return true;}catch(error){return error.code!=='ESRCH';}
}
async function stopOwned(child,stopGraceMs){
  await stopProcess(child,{graceMs:stopGraceMs});
  // stopProcess sends the final SIGKILL before resolving. Wait briefly for the
  // OS to reap our descendants too; never return successful audio while alive.
  const deadline=Date.now()+1000;
  while(groupExists(child)){
    if(Date.now()>=deadline)throw failure('VOICE_COMMAND_FAILED');
    await new Promise(resolve=>setTimeout(resolve,10));
  }
}
async function runVoiceCommand(command,args,{signal,timeoutMs=30000,maxOutputBytes=1024*1024,stopGraceMs=2000,input,spawn=spawnChild}={}) {
  if(typeof command!=='string'||!command||command.length>4096||command.includes('\0')||!Array.isArray(args)||args.length>128||args.some(a=>typeof a!=='string'||a.includes('\0'))||
    args.reduce((n,a)=>n+a.length,0)>65536||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||!Number.isSafeInteger(maxOutputBytes)||maxOutputBytes<1||!Number.isSafeInteger(stopGraceMs)||stopGraceMs<0||stopGraceMs>2000||typeof spawn!=='function'||
    (signal&&typeof signal.addEventListener!=='function')||
    (input!==undefined&&typeof input!=='string'&&!Buffer.isBuffer(input)&&!(input instanceof Uint8Array)))throw failure('VOICE_INVALID_ARGUMENT');
  if(input!==undefined&&(typeof input==='string'?Buffer.byteLength(input):input.byteLength)>16*1024*1024)throw failure('VOICE_INVALID_ARGUMENT');
  if(signal?.aborted)throw failure('ABORT_ERR');
  return new Promise((resolve,reject)=>{
    let child,timer,settled=false,stopping=false,total=0,stdoutBytes=0,chunks=[];
    const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);};
    const finish=(error)=>{
      if(settled)return;settled=true;cleanup();
      if(signal?.aborted)error=failure('ABORT_ERR');
      if(error){chunks=[];reject(error);}else{const stdout=Buffer.concat(chunks,stdoutBytes);chunks=[];resolve({stdout});}
    };
    const fail=code=>{
      if(settled||stopping)return;stopping=true;cleanup();chunks=[];
      // A close event alone does not prove that the descendants have stopped.
      // Keep this promise pending until our process-group shutdown completes.
      Promise.resolve().then(()=>stopOwned(child,stopGraceMs)).then(()=>finish(failure(code)),()=>finish(failure(code)));
    };
    const abort=()=>fail('ABORT_ERR');
    const receive=(data,keep)=>{
      if(settled||stopping)return;
      const size=typeof data==='string'?Buffer.byteLength(data):data.byteLength;
      if(!Number.isSafeInteger(size)||(total+=size)>maxOutputBytes){fail('VOICE_OUTPUT_LIMIT');return;}
      if(keep){chunks.push(Buffer.from(data));stdoutBytes+=size;}
    };
    try{child=spawn(command,args,{detached:process.platform!=='win32',stdio:['pipe','pipe','pipe'],shell:false,windowsHide:true});}
    catch{finish(failure('VOICE_COMMAND_FAILED'));return;}
    child.on('error',()=>fail('VOICE_COMMAND_FAILED'));
    child.on('close',(code,termSignal)=>{
      if(stopping||settled)return;
      if(code!==0||termSignal){fail('VOICE_COMMAND_FAILED');return;}
      if(!groupExists(child)){finish();return;}
      stopping=true;cleanup();stopOwned(child,stopGraceMs).then(()=>finish(),()=>finish(failure('VOICE_COMMAND_FAILED')));
    });
    child.stdout.on('data',data=>receive(data,true));
    child.stderr.on('data',data=>receive(data,false));
    for(const stream of [child.stdin,child.stdout,child.stderr])stream.on('error',()=>fail('VOICE_COMMAND_FAILED'));
    signal?.addEventListener('abort',abort,{once:true});
    timer=setTimeout(()=>fail('VOICE_TIMEOUT'),timeoutMs);
    if(signal?.aborted){abort();return;}
    try{child.stdin.end(input);}catch{fail('VOICE_COMMAND_FAILED');}
  });
}
module.exports={runVoiceCommand};
