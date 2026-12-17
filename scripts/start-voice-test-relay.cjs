'use strict';
const fs=require('node:fs'),path=require('node:path');
const invalid=()=>Error('测试聊天连接配置无效');

// Development-only: reuse the already configured credentials in memory.
function loadSettings(args){
  try{
    if(args.length!==6)throw invalid();
    const [tempFile,sourceFile,tempId,sourceId,ledgerPath,allowance]=args;
    if((allowance!=='unlimited'&&(!/^\d+$/.test(allowance)||Number(allowance)>100))||![tempFile,sourceFile,ledgerPath].every(path.isAbsolute))throw invalid();
    if([tempFile,sourceFile].includes(ledgerPath)||tempFile===sourceFile)throw invalid();
    const read=(file,id)=>{
      const config=JSON.parse(fs.readFileSync(file,'utf8'));
      const provider=config.enabled===true&&config.providers?.find(item=>item.id===id&&item.enabled===true);
      if(!provider||provider.protocol!=='anthropic'||typeof provider.apiKey!=='string'||!provider.apiKey.trim())throw invalid();
      return provider;
    };
    const local=read(tempFile,tempId),source=read(sourceFile,sourceId),localUrl=new URL(local.baseUrl),sourceUrl=new URL(source.baseUrl);
    if(local.anthropicAuth!=='api-key'||localUrl.protocol!=='http:'||localUrl.hostname!=='127.0.0.1'||!localUrl.port||localUrl.pathname!=='/'||localUrl.username||localUrl.password||localUrl.search||localUrl.hash)throw invalid();
    if(sourceUrl.href.replace(/\/$/,'')!=='https://open.bigmodel.cn/api/anthropic')throw invalid();
    const chatIds=provider=>provider.models.filter(item=>item.kind==='chat'&&item.enabled===true&&typeof item.id==='string').map(item=>item.id);
    const available=new Set(chatIds(source)),models=chatIds(local).filter(id=>available.has(id));if(!models.length)throw invalid();
    return {port:Number(localUrl.port),routePath:'/v1/messages',upstreamUrl:'https://open.bigmodel.cn/api/anthropic/v1/messages',localToken:local.apiKey,upstreamToken:source.apiKey,models,ledgerPath,limit:allowance==='unlimited'?null:Number(allowance)};
  }catch{throw invalid();}
}

if(require.main===module){
  try{
    const {createRelay}=require('./voice-test-relay.cjs'),settings=loadSettings(process.argv.slice(2)),server=createRelay(settings);
    server.on('error',()=>{console.error('测试聊天连接未启动，请检查端口和计数文件');process.exitCode=1;});
    server.listen(settings.port,'127.0.0.1',()=>console.log('测试聊天连接已就绪'));
    const stop=()=>{server.close();server.closeAllConnections();};process.once('SIGTERM',stop);process.once('SIGINT',stop);
  }catch{console.error('测试聊天连接配置或计数无效，未发出请求');process.exitCode=1;}
}
module.exports={loadSettings};
