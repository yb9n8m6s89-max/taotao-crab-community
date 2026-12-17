'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
// Keep the community build independent even when an older installation is mounted.
function resolveAppPaths({env=process.env,home=os.homedir(),appData=path.join(home,'Library/Application Support')}={}){
 const dataDir=env.CD_DATA_DIR||path.join(appData,'TaotaoCrab-Community');
 return {dataDir,modelDirectory:path.join(dataDir,'voice-models'),
  edgePath:env.CD_EDGE_TTS_BIN||path.join(dataDir,'tools/tts-venv/bin/edge-tts'),
  wakeModelDirectory:env.CD_WAKE_MODEL_DIR||path.join(dataDir,'tools/wake-model'),
  mcpDir:path.join(dataDir,'tools/mcp-servers'),
  zcodeShim:env.CD_ZCODE_SHIM||path.join(dataDir,'tools/zcode-cli')};
}
function zcodeApp(home=os.homedir()){
 const local=path.join(home,'Applications/ZCode.app');return fs.existsSync(local)?local:'/Applications/ZCode.app';
}
function chromeExecutable(home=os.homedir()){const local=path.join(home,'Applications/Google Chrome.app/Contents/MacOS/Google Chrome');return fs.existsSync(local)?local:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';}
module.exports={resolveAppPaths,zcodeApp,chromeExecutable};
