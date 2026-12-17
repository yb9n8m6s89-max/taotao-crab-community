'use strict';
const path=require('node:path'),fs=require('node:fs');
// 只有已选择的缓存盘原生文件才走这里；其他布局继续使用调用方原环境。
function nativeLaunchContext(bin,env,cwd){
 const versions=path.dirname(bin),suffix=path.join('data','claude','versions');
 if(!/^\d+\.\d+\.\d+$/.test(path.basename(bin))||!versions.endsWith(path.sep+suffix))return{env,cwd};
 const storage=path.dirname(path.dirname(path.dirname(versions))),work=storage+'工作区';
 const next={...env,CLAUDE_CONFIG_DIR:path.join(storage,'config'),XDG_DATA_HOME:path.join(storage,'data'),XDG_CACHE_HOME:path.join(storage,'cache'),XDG_STATE_HOME:path.join(storage,'state'),CLAUDE_CODE_TMPDIR:path.join(storage,'tmp'),TMPDIR:path.join(storage,'tmp')+'/'};
 let home=false;try{const a=fs.statSync(cwd),b=fs.statSync(env.HOME);home=a.dev===b.dev&&a.ino===b.ino;}catch{}
 return{env:next,cwd:home?work:cwd};
}
module.exports={nativeLaunchContext};
