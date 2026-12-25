const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('updater', {
  onDownloaded: (callback) => ipcRenderer.on('update-downloaded', callback),
  ready: () => ipcRenderer.invoke('updater:ready'),
  install: () => ipcRenderer.invoke('updater:install'),
})

// These give { value } or { error }: see page/unwrap.js.
contextBridge.exposeInMainWorld('items', {
  list: () => ipcRenderer.invoke('items:list'),
  add: (name) => ipcRenderer.invoke('items:add', name),
})

contextBridge.exposeInMainWorld('media', {
  choose: () => ipcRenderer.invoke('media:choose'),
  // Takes the File objects of a drop, not paths: the page can't name a file
  // the user didn't give it. A File that isn't on disk has no path.
  drop: (files) => ipcRenderer.invoke('media:link',
    files.map((file) => webUtils.getPathForFile(file)).filter(Boolean)),
})

contextBridge.exposeInMainWorld('project', {
  state: () => ipcRenderer.invoke('project:state'),
  create: () => ipcRenderer.invoke('project:new'),
  choose: () => ipcRenderer.invoke('project:choose'),
  openRecent: (file) => ipcRenderer.invoke('project:recent', file),
  forget: (file) => ipcRenderer.invoke('project:forget', file),
})

contextBridge.exposeInMainWorld('recordings', {
  unfinished: () => ipcRenderer.invoke('recordings:unfinished'),
  keep: (id) => ipcRenderer.invoke('recordings:keep', id),
  remove: (id) => ipcRenderer.invoke('recordings:remove', id),
})

contextBridge.exposeInMainWorld('extensions', {
  list: () => ipcRenderer.invoke('extensions:list'),
  install: (url) => ipcRenderer.invoke('extensions:install', url),
  remove: (id) => ipcRenderer.invoke('extensions:remove', id),
  stop: (id) => ipcRenderer.invoke('extensions:stop', id),
  run: (id) => ipcRenderer.invoke('extensions:run', id),
  exportItems: (id) => ipcRenderer.invoke('extensions:export', id),
})

contextBridge.exposeInMainWorld('versions', {
  electron: process.versions.electron,
  chrome: process.versions.chrome,
})
