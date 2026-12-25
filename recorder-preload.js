const { contextBridge, ipcRenderer } = require('electron')

// These give { value } or { error }: see page/unwrap.js.
contextBridge.exposeInMainWorld('recorder', {
  details: () => ipcRenderer.invoke('recorder:details'),
  start: () => ipcRenderer.invoke('recorder:start'),
  write: (position, bytes) => ipcRenderer.invoke('recorder:write', position, bytes),
  finish: () => ipcRenderer.invoke('recorder:finish'),
  setAside: () => ipcRenderer.invoke('recorder:set-aside'),
  cancel: () => ipcRenderer.invoke('recorder:cancel'),
  keep: () => ipcRenderer.invoke('recorder:keep'),
})
