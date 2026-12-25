const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('updater', {
  onDownloaded: (callback) => ipcRenderer.on('update-downloaded', callback),
  install: () => ipcRenderer.send('install-update'),
})

// These give { value } or { error }: see page/unwrap.js.
contextBridge.exposeInMainWorld('items', {
  list: () => ipcRenderer.invoke('items:list'),
  add: (name) => ipcRenderer.invoke('items:add', name),
})

contextBridge.exposeInMainWorld('versions', {
  electron: process.versions.electron,
  chrome: process.versions.chrome,
})
