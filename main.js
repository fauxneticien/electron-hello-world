const { app, BrowserWindow, ipcMain } = require('electron')
const { autoUpdater } = require('electron-updater')
const path = require('node:path')
const { APP_URL, serveApp } = require('./app-protocol')

app.whenReady().then(() => {
  serveApp()

  const win = new BrowserWindow({
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  })
  win.loadURL(APP_URL)

  autoUpdater.on('update-downloaded', () => win.webContents.send('update-downloaded'))
  autoUpdater.checkForUpdates()
})

ipcMain.on('install-update', () => autoUpdater.quitAndInstall())

app.on('window-all-closed', () => app.quit())
