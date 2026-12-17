'use strict';
// Only vendor-published endpoints/packages. Sources and account conditions live with each entry.
const crypto=require('node:crypto');
const GLM_DOC='https://docs.bigmodel.cn/cn/coding-plan/mcp/';
const MARKET_DOC='https://help.aliyun.com/zh/model-studio/rich-code-application-mcp';
const SERVICES=[
 {id:'glm-search',vendor:'glm',name:'智谱联网搜索',desc:'搜索网页、新闻、天气和公开商品信息。',url:'https://open.bigmodel.cn/api/mcp/web_search_prime/mcp',docs:GLM_DOC+'search-mcp-server',notice:'需要 GLM Coding Plan 专用 Key，消耗套餐工具额度。',legacy:true},
 {id:'glm-reader',vendor:'glm',name:'智谱网页读取',desc:'读取网页正文和结构化信息。',url:'https://open.bigmodel.cn/api/mcp/web_reader/mcp',docs:GLM_DOC+'reader-mcp-server',notice:'需要 GLM Coding Plan 专用 Key，消耗套餐工具额度。',legacy:true},
 {id:'glm-zread',vendor:'glm',name:'智谱开源仓库',desc:'检索 GitHub 文档、目录和源代码。',url:'https://open.bigmodel.cn/api/mcp/zread/mcp',docs:GLM_DOC+'zread-mcp-server',notice:'需要 GLM Coding Plan 专用 Key，消耗套餐工具额度。',legacy:true},
 {id:'glm-vision',vendor:'glm',name:'智谱视觉理解',desc:'理解图片、视频、界面截图和技术图表。',command:'npx',args:['-y','@z_ai/mcp-server'],keyEnv:'Z_AI_API_KEY',env:{Z_AI_MODE:'ZHIPU'},docs:GLM_DOC+'vision-mcp-server',notice:'需要编程套餐 Key 和 Node.js 18+；首次使用会下载官方 MCP 包。'},
 {id:'aliyun-search',vendor:'aliyun',name:'百炼联网搜索',desc:'检索中文网页、新闻和公开商品资料。',url:'https://dashscope.aliyuncs.com/api/v1/mcps/WebSearch/mcp',docs:'https://help.aliyun.com/zh/model-studio/mcp-external-calls/',notice:'使用国内 DashScope 按量 Key；按服务计费，可能需在 MCP 广场开通。'},
 {id:'aliyun-reader',vendor:'aliyun',name:'百炼网页解析',desc:'解析网页内容，提取可供模型阅读的信息。',url:'https://dashscope.aliyuncs.com/api/v1/mcps/WebParser/mcp',docs:'https://docs.bailian.console.aliyun.com/zh/model-studio/mcp',notice:'需要国内 DashScope 按量 Key，并先在百炼开通 WebParser；按服务计费。'},
 {id:'aliyun-market',vendor:'aliyun',name:'百炼 MCP 广场服务',desc:'从官方广场复制服务 mcpCode，接入更多查询工具。',code:true,docs:MARKET_DOC,notice:'One Key 服务按量收费；其他服务需先开通，部分还需在百炼配置第三方 Key。'},
 {id:'minimax-coding',vendor:'minimax',name:'MiniMax 编程工具',desc:'联网搜索和图片理解。',command:'uvx',args:['minimax-coding-plan-mcp','-y'],keyEnv:'MINIMAX_API_KEY',env:{MINIMAX_API_HOST:'https://api.minimaxi.com'},docs:'https://github.com/MiniMax-AI/MiniMax-Coding-Plan-MCP',notice:'需要国内 MiniMax 编程套餐 Key 和 uvx；首次使用会下载官方 MCP 包。'},
 {id:'minimax-media',vendor:'minimax',name:'MiniMax 多模态工具',desc:'生成语音、图片和视频，支持音色设计与克隆。',command:'uvx',args:['minimax-mcp','-y'],keyEnv:'MINIMAX_API_KEY',env:{MINIMAX_API_HOST:'https://api.minimaxi.com',MINIMAX_API_RESOURCE_MODE:'url'},docs:'https://github.com/MiniMax-AI/MiniMax-MCP',notice:'需要国内 MiniMax 按量 Key 和 uvx；生成按 API 计费，首次使用会下载官方 MCP 包。'},
 {id:'volc-search',vendor:'volc',name:'火山联网搜索',desc:'搜索网页、图片和实时公开信息。',command:'uvx',args:['--from','mcp-server-askecho-search-infinity>=0.2.0','mcp-server-askecho-search-infinity'],keyEnv:'ASK_ECHO_SEARCH_INFINITY_API_KEY',docs:'https://github.com/volcengine/mcp-server/tree/main/server/mcp_server_askecho_search_infinity',notice:'需要单独开通豆包搜索并填写搜索 API Key（不是方舟模型 Key）；需要 Python 3.12+ 和 uvx，按搜索服务计费。'},
 {id:'volc-aisearch',vendor:'volc',name:'火山 AI 搜索',desc:'检索自己的站内数据集和知识库，支持对话式搜索。',command:'uvx',args:['--from','git+https://github.com/volcengine/mcp-server#subdirectory=server/mcp_server_aisearch','mcp-server-aisearch'],keyEnv:'VOLCENGINE_SECRET_KEY',accessKey:true,docs:'https://github.com/volcengine/mcp-server/tree/main/server/mcp_server_aisearch',notice:'需要开通 AI 搜索、创建应用与数据集，并配置独立 AK/SK；需要 Python 3.13+ 和 uvx，费用按产品规则。'},
 {id:'volc-webscraper',vendor:'volc',name:'火山 Web Scraper',desc:'获取搜索引擎结果和结构化数据。',command:'uvx',args:['--from','git+https://github.com/volcengine/mcp-server#subdirectory=server/mcp_server_vortexip_webscraper','mcp-server-vortexip-webscraper'],keyEnv:'TOKEN',endpoint:true,docs:'https://github.com/volcengine/mcp-server/tree/main/server/mcp_server_vortexip_webscraper',notice:'官方文档标注邀测与柔佛地域限制；需创建实例并填写实例 HTTPS 地址及 Token，需要 Python 3.10+ 和 uvx，费用按产品规则。'}
];
function vendorOf(p){
 try{const u=new URL(p.baseUrl);if(u.protocol!=='https:'||u.username||u.password||u.port||u.search||u.hash)return '';
  if(u.hostname==='open.bigmodel.cn')return 'glm';
  if(['dashscope.aliyuncs.com','coding.dashscope.aliyuncs.com'].includes(u.hostname)||/^[a-z0-9-]+\.cn-beijing\.maas\.aliyuncs\.com$/.test(u.hostname))return 'aliyun';
  if(['api.minimaxi.com','api.minimax.chat'].includes(u.hostname))return 'minimax';
  if(u.hostname==='ark.cn-beijing.volces.com')return 'volc';
 }catch{}return '';
}
function binding(h,p,id){return (h.officialMcp||[]).find(b=>b.providerId===p.id&&b.serviceId===id)||{};}
function serviceOf(id){return SERVICES.find(s=>s.id===id||(s.code&&typeof id==='string'&&id.startsWith(s.id+':')&&/^[A-Za-z0-9_-]{1,120}$/.test(id.slice(s.id.length+1))));}
function canReuse(p,s){
 if(s.vendor==='volc')return false;
 if(s.vendor==='aliyun')return p.plan!=='subscription'&&!new URL(p.baseUrl).hostname.startsWith('coding.');
 if(s.vendor==='glm')return p.plan!=='payg';
 if(s.id==='minimax-media')return p.plan==='payg';
 if(s.id==='minimax-coding')return p.plan==='subscription';
 return true; // Legacy GLM entries predate explicit plan metadata; the UI states Coding Plan eligibility.
}
function usableProviders(h){return (h.providers||[]).filter(p=>p.enabled!==false&&vendorOf(p));}
function listOfficialMcp(h){
 const firstGlm=usableProviders(h).find(p=>vendorOf(p)==='glm');
 return usableProviders(h).flatMap(p=>[...SERVICES,...(h.officialMcp||[]).filter(b=>b.providerId===p.id&&b.serviceId.startsWith('aliyun-market:')).map(b=>({...SERVICES.find(s=>s.code),id:b.serviceId}))].filter(s=>s.vendor===vendorOf(p)).map(s=>{
  const b=binding(h,p,s.id),key=b.apiKey||(canReuse(p,s)?p.apiKey:'');
  const enabled=typeof b.enabled==='boolean'?b.enabled:!!(h.officialMcp===undefined&&s.legacy&&p===firstGlm&&h.extensions?.glm);
  return {providerId:p.id,providerName:p.name||p.id,serviceId:s.id,name:s.name,desc:s.desc,docs:s.docs,notice:s.notice,type:s.url||s.code?'http':'stdio',enabled,needsKey:!key,canReuseKey:canReuse(p,s),mcpCode:b.mcpCode||'',requiresCode:!!s.code,requiresAccessKey:!!s.accessKey,requiresEndpoint:!!s.endpoint,hasAccessKey:!!b.accessKeyId,endpoint:b.endpoint||'',hasSeparateKey:!!b.apiKey};
 }));
}
function resolveOfficialMcp(h,providerId,serviceId){
 const p=usableProviders(h).find(p=>p.id===providerId),s=serviceOf(serviceId);
 if(!p||!s||s.vendor!==vendorOf(p))throw Error('MCP_PROVIDER');
 const b=binding(h,p,serviceId),key=b.apiKey||(canReuse(p,s)?p.apiKey:'');
 if(typeof key!=='string'||!key.trim()||/[\r\n\x00]/.test(key)||key.includes('${'))throw Error('MCP_KEY');
 if(s.code&&!/^[A-Za-z0-9_-]{1,120}$/.test(b.mcpCode||''))throw Error('MCP_CODE');
 if(s.url||s.code)return {type:'http',url:s.url||`https://dashscope.aliyuncs.com/api/v1/mcps/${b.mcpCode}/mcp`,headers:{Authorization:'Bearer '+key}};
 if(s.accessKey&&(!b.accessKeyId||b.accessKeyId.includes('${')))throw Error('MCP_KEY');
 if(s.endpoint&&!validEndpoint(b.endpoint))throw Error('MCP_ADDRESS');
 return {type:'stdio',command:s.command,args:[...s.args],env:{...s.env,...(s.accessKey?{VOLCENGINE_ACCESS_KEY:b.accessKeyId}:{}),...(s.endpoint?{ENDPOINT:b.endpoint}:{}),[s.keyEnv]:key}};
}
function officialServers(h){
 const out={},firstGlm=usableProviders(h).find(p=>vendorOf(p)==='glm');
 for(const item of listOfficialMcp(h)){
  if(!item.enabled)continue;
  const id=item.providerId===firstGlm?.id?item.serviceId:'official-'+crypto.createHash('sha256').update(item.providerId).digest('hex').slice(0,12)+'-'+item.serviceId.replace(':','-');
  try{out[id]=resolveOfficialMcp(h,item.providerId,item.serviceId);}catch{} // Incomplete opt-ins stay visible for repair, never launch with another account's key.
 }
 return out;
}
function validEndpoint(value){try{const u=new URL(value);return typeof value==='string'&&!value.includes('${')&&u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash;}catch{return false;}}
function validOfficialMcp(value){return value===undefined||(Array.isArray(value)&&value.length<=100&&new Set(value.map(b=>b&&b.providerId+'\0'+b.serviceId)).size===value.length&&value.every(b=>b&&typeof b==='object'&&!Array.isArray(b)&&typeof b.providerId==='string'&&b.providerId.length>0&&b.providerId.length<=200&&serviceOf(b.serviceId)&&typeof b.enabled==='boolean'&&Object.keys(b).every(k=>['providerId','serviceId','enabled','apiKey','mcpCode','accessKeyId','endpoint'].includes(k))&&(b.apiKey===undefined||(typeof b.apiKey==='string'&&b.apiKey.length<=4096&&!/[\r\n\x00]/.test(b.apiKey)))&&(b.accessKeyId===undefined||(typeof b.accessKeyId==='string'&&b.accessKeyId.length<=4096&&!/[\r\n\x00]/.test(b.accessKeyId)))&&(b.endpoint===undefined||b.endpoint===''||validEndpoint(b.endpoint))&&(b.mcpCode===undefined||b.mcpCode===''||/^[A-Za-z0-9_-]{1,120}$/.test(b.mcpCode))));}
module.exports={SERVICES,listOfficialMcp,resolveOfficialMcp,officialServers,validOfficialMcp};
