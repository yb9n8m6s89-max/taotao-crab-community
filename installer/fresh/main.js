'use strict';
const {app,BrowserWindow,dialog,ipcMain,shell}=require('electron');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {readNodes,Notice,need}=require('./import');
const {install,locations,clean}=require('./install');
const sys=require('./system');
const home=os.homedir();
let disks=[];
let rows=[],busy=false,win,installed;
app.setName('小螃蟹安装助手');
if(!app.requestSingleInstanceLock()){app.quit();return;}
const hashes=require('../../hashes.json');
app.on('second-instance',()=>win?.focus());
app.on('before-quit',e=>{if(busy)e.preventDefault();});
app.on('window-all-closed',()=>app.quit());
app.whenReady().then(()=>{
  win=new BrowserWindow({width:790,height:820,minWidth:660,minHeight:690,backgroundColor:'#faf8f4',
    webPreferences:{preload:path.join(__dirname,'preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false}});
  win.once('closed',()=>{rows=[];});
  win.on('close',e=>{if(busy)e.preventDefault();});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>e.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_w,_p,cb)=>cb(false));
  win.loadFile(path.join(__dirname,'index.html'));
});
ipcMain.handle('fresh',async(event,cmd,index)=>{
  if(busy || event.sender!==win.webContents || event.senderFrame!==win.webContents.mainFrame)return {error:'请等待当前步骤完成。'};
  busy=true;
  try {
    if(cmd==='check'){
      const result=await sys.inspect(home);
      const diskList=await require('./storage').destinations(home,sys.run);
      disks=diskList.disks;
      result.volumes=disks.map(d=>(d.root===home?'系统盘 · 个人应用程序':path.basename(d.root)+' · Applications')+' · 可用 '+(d.free/1024**3).toFixed(1)+' GB');
      result.selected=diskList.selected;
      try{clean(locations(home,home,hashes.cliVersion));}catch{result.fresh=false;}
      return result;
    }
    if(cmd==='tools'){
      await sys.run('/usr/bin/xcode-select',['--install']).catch(()=>{throw new Notice('请在系统设置中检查命令行工具更新，完成后重新检查。');});
      return {};
    }
    if(cmd==='chrome'){await shell.openExternal('https://www.google.cn/chrome/');return {};}
    if(cmd==='clear'){rows=[];return {};}
    if(cmd==='parse'){
      rows=[];rows=readNodes(index);
      return {items:rows.map(r=>({label:r.label,ok:!!r.node}))};
    }
    if(cmd==='file'){
      const choice=await dialog.showOpenDialog(win,{properties:['openFile'],filters:[{name:'小火箭 JSON',extensions:['json']}]});
      if(choice.canceled)return {cancelled:true};
      rows=[];
      const file=choice.filePaths[0],st=fs.lstatSync(file);
      need(st.isFile()&&st.size<=1024*1024,'请选择小于 1 MB 的普通 JSON 文件。');
      rows=readNodes(fs.readFileSync(file,'utf8'));
      return {items:rows.map(r=>({label:r.label,ok:!!r.node}))};
    }
    if(cmd==='install'){
      const disk=disks[index?.volume];index=index?.node;
      need(disk && !installed && Number.isInteger(index) && rows[index]?.node,'请重新选择有效节点。');
      installed=await install({home,disk,payload:path.join(process.resourcesPath,'payload'),
        hashes,node:rows[index].node,progress:step=>win.webContents.send('progress',step)});
      rows=[];return {done:true,ready:installed.ready};
    }
    if(cmd==='open' && installed){
      const err=await shell.openPath(installed.app);
      need(!err,'请在个人应用程序目录打开小螃蟹。');return {};
    }
    return {error:'操作无效。'};
  } catch(e){return {error:e instanceof Notice?e.message:'未能完成操作，请检查文件与本机权限。'};}
  finally{busy=false;}
});
