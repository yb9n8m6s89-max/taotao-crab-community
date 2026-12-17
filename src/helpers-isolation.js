'use strict';
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
function assertHelpersIsolation(env=process.env,{testing=false}={}){
 if(!testing&&!env.CD_DATA_DIR&&!env.CD_DEV_SCRIPT&&!env.NODE_TEST_CONTEXT)return;
 if(!env.CD_HELPERS_FILE)return;
 const roots=[path.join(os.userInfo().homedir,'Library/Application Support/TaotaoCrab-Community'),'/Volumes/缓存盘/Claude/desktop-app',path.join(os.userInfo().homedir,'Library/Application Support/Claude-CLI-Desktop')];
 const input=path.resolve(env.CD_HELPERS_FILE);
 const protectedPath=p=>roots.some(root=>p===root||p.startsWith(root+path.sep));
 if(protectedPath(input))throw Error('CD_HELPERS_FILE 指向真实数据目录，拒绝隔离运行。请 env -u CD_HELPERS_FILE 或指定临时 helpers.json。');
 // Resolve aliases only after rejecting the known production path, without opening helpers.json.
 let parent=path.dirname(input);while(!fs.existsSync(parent)&&path.dirname(parent)!==parent)parent=path.dirname(parent);
 if(protectedPath(fs.realpathSync(parent)))throw Error('CD_HELPERS_FILE 通过链接指向真实数据目录，拒绝隔离运行。请 env -u CD_HELPERS_FILE。');
}
module.exports={assertHelpersIsolation};
