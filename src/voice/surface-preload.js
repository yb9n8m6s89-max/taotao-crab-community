'use strict';
// 透明悬浮光球专用 preload：只暴露 window.voiceSurface 的最小合同，不给任何系统能力。
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel, fn) => {
  const h = (_e, ...args) => fn(...args);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};

contextBridge.exposeInMainWorld('voiceSurface', {
  ready: () => ipcRenderer.invoke('voice-surface-float:ready'),
  onState: (fn) => on('voice-surface:state', fn),
  action: (payload) => ipcRenderer.invoke('voice-surface-float:action', payload),
  pointer: (payload) => ipcRenderer.invoke('voice-surface-float:pointer', payload),
  drag: (payload) => ipcRenderer.invoke('voice-surface-float:drag', payload),
});
