const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('wizard',{
  parse:text=>ipcRenderer.invoke('fresh','parse',text),
  action:(name,index)=>ipcRenderer.invoke('fresh',name,index),
  progress:callback=>ipcRenderer.on('progress',(_e,text)=>callback(text)),
});
