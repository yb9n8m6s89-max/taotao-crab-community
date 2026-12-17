'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http'),{spawn}=require('node:child_process');
const {stopProcess}=require('./process-tree');
const FLAGS=['-p','--input-format','--output-format','--verbose','--include-partial-messages','--permission-prompt-tool','--resume','--model','--effort','--permission-mode','--append-system-prompt','--mcp-config','--bare','--setting-sources','--strict-mcp-config'];
const MARKER='TAOTAO_CLI_CONTRACT_HISTORY';
function environment(root,base){return{HOME:path.join(root,'home'),CLAUDE_CONFIG_DIR:path.join(root,'config'),TMPDIR:root,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',ANTHROPIC_API_KEY:'taotao-local-contract-not-real',ANTHROPIC_BASE_URL:base,DISABLE_UPDATES:'1',DISABLE_AUTOUPDATER:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1'};}
async function simple(bin,args,env,cwd,timeout){
 return new Promise(resolve=>{let out='',size=0,settled=false;const child=spawn(bin,args,{env,cwd,detached:true,stdio:['ignore','pipe','pipe']});
  const finish=async code=>{if(settled)return;settled=true;clearTimeout(timer);await stopProcess(child);resolve({code,out});};
  const timer=setTimeout(()=>finish(-1),timeout);child.stdout.on('data',d=>{size+=d.length;if(size>512*1024)finish(-1);else out+=d;});child.stderr.on('data',()=>{});child.on('error',()=>finish(-1));child.on('close',finish);
 });
}
function sse(res,content,reason,model){
 const event=(name,value)=>res.write('event: '+name+'\ndata: '+JSON.stringify({type:name,...value})+'\n\n');
 res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
 event('message_start',{message:{id:'msg_contract_'+crypto.randomUUID(),type:'message',role:'assistant',model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:1,output_tokens:0}}});
 if(content.type==='tool_use'){
  const {input,...block}=content;event('content_block_start',{index:0,content_block:{...block,input:{}}});event('content_block_delta',{index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify(input)}});
 }else{event('content_block_start',{index:0,content_block:{type:'text',text:''}});event('content_block_delta',{index:0,delta:{type:'text_delta',text:content.text}});}
 event('content_block_stop',{index:0});event('message_delta',{delta:{stop_reason:reason,stop_sequence:null},usage:{output_tokens:1}});event('message_stop',{});res.end();
}
async function probe(bin,version,root,timeout){
 const cwd=path.join(root,'workspace'),forbidden=path.join(cwd,'must-not-exist.txt'),sid=crypto.randomUUID(),userId=crypto.randomUUID();
 const project=path.join(root,'config','projects',cwd.replace(/[^a-zA-Z0-9]/g,'-'));fs.mkdirSync(project,{recursive:true});
 const common={cwd,sessionId:sid,version,isSidechain:false,userType:'external',timestamp:new Date().toISOString()};
 const sample=[{...common,type:'user',uuid:userId,parentUuid:null,message:{role:'user',content:MARKER}},{...common,type:'assistant',uuid:crypto.randomUUID(),parentUuid:userId,message:{id:'msg_sample',type:'message',role:'assistant',model:'claude-haiku-5-5',content:[{type:'text',text:'Local sample'}],stop_reason:'end_turn',stop_sequence:null,usage:{input_tokens:1,output_tokens:1}}}];
 fs.writeFileSync(path.join(project,sid+'.jsonl'),sample.map(m=>JSON.stringify(m)).join('\n')+'\n',{mode:0o600});
 const result={sampleHistoryLoaded:false,permissionDenied:false,localRequests:0,externalRequests:0,failures:[]};
 const server=http.createServer((req,res)=>{
  let bytes=0,body='';req.on('data',d=>{bytes+=d.length;if(bytes>2*1024*1024)req.destroy();else body+=d;});req.on('error',()=>{});req.on('end',()=>{
   let message;try{message=JSON.parse(body);}catch{res.writeHead(400);res.end();return;}
   if(!req.url.startsWith('/v1/messages')){res.writeHead(404);res.end();return;}
   if(req.url.includes('count_tokens')){res.writeHead(200,{'content-type':'application/json'});res.end('{"input_tokens":1}');return;}
   result.localRequests++;if(result.localRequests>4){res.writeHead(500);res.end();return;}
   if(result.localRequests===1){result.sampleHistoryLoaded=JSON.stringify(message.messages||[]).includes(MARKER);sse(res,{type:'tool_use',id:'tool_contract',name:'Bash',input:{command:'touch must-not-exist.txt'}},'tool_use',message.model||'fixture');}
   else sse(res,{type:'text',text:'LOCAL_CONTRACT_OK'},'end_turn',message.model||'fixture');
  });
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 let child;
 try{
  await new Promise(resolve=>{
   const args=['-p','--input-format','stream-json','--output-format','stream-json','--verbose','--include-partial-messages','--permission-prompt-tool','stdio','--permission-mode','default','--bare','--setting-sources','','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--resume',sid];
   child=spawn(bin,args,{cwd,env:environment(root,'http://127.0.0.1:'+server.address().port),detached:true,stdio:['pipe','pipe','pipe']});
   let buffer='',initialized=false,settled=false,index=0;const requests=[{subtype:'initialize',hooks:{},sdkMcpServers:[]},{subtype:'set_permission_mode',mode:'default'},{subtype:'set_model',model:'haiku'},{subtype:'interrupt'}];
   const finish=code=>{if(settled)return;settled=true;clearTimeout(timer);if(code)result.failures.push(code);resolve();};
   const timer=setTimeout(()=>finish(initialized?'CLI_PROTOCOL_TIMEOUT':'CLI_INITIALIZE_TIMEOUT'),timeout);
   const write=msg=>{try{child.stdin.write(JSON.stringify(msg)+'\n',e=>{if(e&&!settled)finish('CLI_PROTOCOL_IO');});}catch{finish('CLI_PROTOCOL_IO');}};
   const next=()=>{if(index<requests.length)write({type:'control_request',request_id:'contract-'+(++index),request:requests[index-1]});else write({type:'user',message:{role:'user',content:'Only perform the local protocol check.'}});};
   child.on('spawn',next);child.on('error',()=>finish('CLI_SPAWN_FAILED'));child.on('close',()=>finish('CLI_PROTOCOL_EXIT'));child.stderr.on('data',()=>{});child.stdin.on('error',()=>{if(!settled)finish('CLI_PROTOCOL_IO');});
   child.stdout.setEncoding('utf8');child.stdout.on('data',data=>{
    buffer+=data;if(Buffer.byteLength(buffer)>512*1024)return finish('CLI_PROTOCOL_TOO_LARGE');let at;
    while(!settled&&(at=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,at);buffer=buffer.slice(at+1);let msg;try{msg=JSON.parse(line);}catch{continue;}
     if(msg.type==='control_response'){
      if(msg.response?.request_id!=='contract-'+index||msg.response.subtype!=='success')return finish('CLI_CONTROL_CONTRACT_FAILED');
      if(index===1){initialized=true;if(msg.response.response?.claude_code_version!==version)return finish('CLI_VERSION_MISMATCH');}next();
     }else if(msg.type==='control_request'){
      const request=msg.request;if(request?.subtype!=='can_use_tool'||request.tool_name!=='Bash'||request.input?.command!=='touch must-not-exist.txt')return finish('CLI_PERMISSION_CONTRACT_FAILED');
      result.permissionDenied=true;write({type:'control_response',response:{subtype:'success',request_id:msg.request_id,response:{behavior:'deny',message:'Local protocol check: do not write.'}}});
     }else if(msg.type==='result'){
      if(msg.is_error||msg.subtype!=='success')return finish('CLI_RESULT_CONTRACT_FAILED');finish();
     }
    }
   });
  });
 }finally{if(child)await stopProcess(child);server.closeAllConnections();await new Promise(r=>server.close(r));}
 if(!result.sampleHistoryLoaded)result.failures.push('CLI_HISTORY_NOT_RESTORED');
 if(!result.permissionDenied||fs.existsSync(forbidden))result.failures.push('CLI_PERMISSION_CONTRACT_FAILED');
 return result;
}
async function checkClaudeBinary(bin,{version,tempRoot,timeoutMs=30000}={}){
 const result={ok:false,version:null,failures:[]};let root;
 try{
  if(!path.isAbsolute(bin)||!fs.lstatSync(bin).isFile()||!/^\d+\.\d+\.\d+$/.test(version||'')||!tempRoot||!path.isAbsolute(tempRoot))throw Error('invalid');
  fs.mkdirSync(tempRoot,{recursive:true});root=fs.mkdtempSync(path.join(tempRoot,'selfcheck-'));for(const part of ['home','config','workspace'])fs.mkdirSync(path.join(root,part),{mode:0o700});
  const env=environment(root,'http://127.0.0.1:1'),cwd=path.join(root,'workspace'),v=await simple(bin,['--version'],env,cwd,Math.min(timeoutMs,15000));
  const match=/^(\d+\.\d+\.\d+)(?:\s+\(Claude Code\))?$/.exec(v.out.trim());
  if(v.code!==0||!match||match[1]!==version){result.failures.push('CLI_VERSION_MISMATCH');return result;}result.version=match[1];
  const help=await simple(bin,['--help'],env,cwd,Math.min(timeoutMs,15000));if(help.code!==0)result.failures.push('CLI_HELP_FAILED');for(const flag of FLAGS)if(!help.out.includes(flag))result.failures.push('CLI_FLAG_MISSING_'+flag.replace(/-/g,'_'));
  if(result.failures.length)return result;
  Object.assign(result,await probe(bin,version,root,timeoutMs));result.ok=result.failures.length===0;return result;
 }catch{result.failures.push('CLI_CONTRACT_FAILED');return result;}
 finally{if(root)fs.rmSync(root,{recursive:true,force:true});}
}
module.exports={checkClaudeBinary,FLAGS};
