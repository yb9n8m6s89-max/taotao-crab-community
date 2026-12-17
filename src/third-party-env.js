'use strict';
// Paths in the parent environment are private even when they contain no tokens.
const reserved=/^(?:CLAUDE(?:_|CODE|$)|ANTHROPIC_|CD_|CRAB_|ELECTRON_)/i;
const unsafeOverride=/^(?:PATH|HOME|NODE_OPTIONS|NODE_PATH|DYLD_.*|LD_.*|NODE_USE_ENV_PROXY)$/i;
function thirdPartyEnv(base, extra = {}) {
  const env = {};
  for (const [k,v] of Object.entries(base || {})) {
    if (reserved.test(k) || k==='__proto__' || typeof v!=='string') continue;
    env[k]=v;
  }
  for(const [k,v] of Object.entries(extra || {})) {
    if(!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) || reserved.test(k) ||
      unsafeOverride.test(k) || k==='__proto__' || typeof v!=='string' || v.includes('\0'))continue;
    env[k]=v;
  }
  return env;
}
module.exports={thirdPartyEnv};

const overseas = new Set(['codex','agy','gemini','cursor']);
const proxy = 'http://127.0.0.1:17891';
const proxyVars = Object.freeze({HTTP_PROXY:proxy, HTTPS_PROXY:proxy, ALL_PROXY:proxy, NO_PROXY:'127.0.0.1,localhost'});
function localProxyReady(){
  return new Promise(resolve=>{
    const socket=require('node:net').createConnection({host:'127.0.0.1',port:17891});
    const finish=ok=>{ socket.destroy(); resolve(ok); };
    socket.once('error',()=>finish(false));
    socket.setTimeout(600,()=>finish(false));
    socket.once('connect',()=>finish(true));
  });
}
async function assistantEnv(base,name,enabled,probe=localProxyReady){
  const env=thirdPartyEnv(base);
  for(const [k,v] of Object.entries(env)){
    if(/^(?:(?:npm_config_)?(?:https?_|all_|no_)?proxy|NODE_USE_ENV_PROXY|BROWSER|CHROME_USER_DATA_DIR|BASH_ENV|ENV|ZDOTDIR)$/i.test(k) ||
       /Chrome-Claude-Isolated|claude-taotao|chrome-claude\b/i.test(v))delete env[k];
  }
  if(enabled===true && overseas.has(name) && await probe().catch(()=>false))Object.assign(env,proxyVars);
  return env;
}
function assistantLaunchEnv(env,agent){
  const safe=thirdPartyEnv(env);
  // Only the bundled ZCode shim needs Electron to run as a Node interpreter.
  if(agent==='zcode')safe.ELECTRON_RUN_AS_NODE='1';
  return safe;
}
function assertAssistantCommand(bin,argv){
  const forbidden=/(?:^|[\/\s=])(?:claude(?:-taotao)?|chrome-claude)(?:$|[\s/])|Chrome-Claude-Isolated/i;
  let resolved=bin;
  try{resolved=require('node:fs').realpathSync(bin);}catch{}
  if(forbidden.test(bin)||forbidden.test(resolved)||argv.some(a=>/Chrome-Claude-Isolated|(?:^|\/)claude-taotao$/i.test(a)))
    throw Error('助手不能使用 Claude 的专用入口或浏览器目录');
}
Object.assign(module.exports,{assistantEnv,assistantLaunchEnv,localProxyReady,proxyVars,assertAssistantCommand});
