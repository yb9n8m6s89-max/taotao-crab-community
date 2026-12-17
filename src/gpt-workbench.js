'use strict';
const fs=require('node:fs');
const path=require('node:path');

// Candidate builds keep their own settings and Claude sessions. Respect a caller's
// isolated test directory and never edit a launcher or an installed CLI version.
function configureWorkbench(app,env){
  const manifest=require('../package.json');
  if(!manifest.crabWorkbench && env.CRAB_GPT_WORKBENCH!=='1')return false;
  // A launcher can inherit production paths, even with a mis-encoded volume name.
  // Only a developer fixture can supply its own disposable data directory.
  if (!env.CD_DEV_SCRIPT || !env.CD_DATA_DIR) env.CD_DATA_DIR = path.join(app.getPath('appData'),'TaotaoCrab-GPT');
  env.CD_HELPERS_FILE = path.join(env.CD_DATA_DIR,'helpers.json');
  env.CLAUDE_CONFIG_DIR=path.join(env.CD_DATA_DIR,'claude-config');
  fs.mkdirSync(env.CLAUDE_CONFIG_DIR,{recursive:true,mode:0o700});
  return true;
}

function workbenchClaude(bin){
  if(!path.isAbsolute(bin))return bin;
  const real=fs.realpathSync(bin);
  // The local cache launcher replaces CLAUDE_CONFIG_DIR. Use the same release
  // binary directly so the candidate can keep its history in its own directory.
  if(real!=='/Volumes/缓存盘/Claude/bin/claude-launcher')return bin;
  const directory=path.join(path.dirname(real),'../data/claude/versions');
  const versions=fs.readdirSync(directory,{withFileTypes:true})
    .filter(entry=>entry.isFile() && /^\d+\.\d+\.\d+$/.test(entry.name))
    .map(entry=>entry.name).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}));
  const pin=path.join(directory,'.pinned-version');
  const pinned=fs.existsSync(pin)?fs.readFileSync(pin,'utf8').trim():'';
  const selected=versions.includes(pinned)?pinned:versions[0];
  if(!selected)throw new Error('找不到可用的 Claude CLI');
  return path.join(directory,selected);
}
function initialHelpers(store,file) {
  if(fs.existsSync(file) || fs.existsSync(file+'.bak'))return;
  const settings=structuredClone(store.DEFAULT_HELPERS);
  const paths=[path.join(require('node:os').homedir(),'.local/bin'),'/opt/homebrew/bin','/usr/local/bin',...(process.env.PATH||'').split(path.delimiter).filter(Boolean)];
  for(const name of ['codex','codebuddy']){
    const binary=paths.map(dir=>path.join(dir,name)).find(bin=>{try{fs.accessSync(bin,fs.constants.X_OK);return fs.statSync(bin).isFile();}catch{return false;}});
    if(binary)settings.agents[name]={...settings.agents[name],enabled:true,path:binary};
  }
  settings.extensions={...settings.extensions,window:true,computer:false,mac:false};
  store.saveHelpers(settings,file);
}
module.exports={configureWorkbench,workbenchClaude,initialHelpers};
