const { app, BrowserWindow, dialog, ipcMain } = require('electron')
const { autoUpdater } = require('electron-updater')
const path = require('node:path')
const { APP_URL, serveApp } = require('./app-protocol')
const { openDatabase } = require('./database')
const { answer } = require('./ipc')

app.whenReady().then(() => {
  serveApp()

  let db
  try {
    db = openDatabase(path.join(app.getPath('userData'), 'hello.db'))
  } catch (err) {
    dialog.showErrorBox('The database could not be opened', err.message)
    app.quit()
    return
  }
  answer('items:list', () => db.listItems())
  answer('items:add', (name) => db.addItem(name))

  const win = new BrowserWindow({
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  })
  win.loadURL(APP_URL)

  autoUpdater.on('update-downloaded', () => win.webContents.send('update-downloaded'))
  autoUpdater.checkForUpdates()
})

// Pages can't open windows of their own.
app.on('web-contents-created', (event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
})

ipcMain.on('install-update', () => autoUpdater.quitAndInstall())

app.on('window-all-closed', () => app.quit())
