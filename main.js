const { app, BrowserWindow, dialog, ipcMain } = require('electron')
const { autoUpdater } = require('electron-updater')
const path = require('node:path')
const { APP_URL, serveApp } = require('./app-protocol')
const { openDatabase } = require('./database')
const { answer } = require('./ipc')
const media = require('./media')

app.whenReady().then(() => {
  let db
  try {
    db = openDatabase(path.join(app.getPath('userData'), 'hello.db'))
  } catch (err) {
    dialog.showErrorBox('The database could not be opened', err.message)
    app.quit()
    return
  }
  serveApp(async (id) => {
    const file = db.getMedia(id)
    return file && media.openLocal(file.path)
  })

  // What the page gets to know about a linked file: not its path.
  const describe = async (file) => ({
    id: file.id,
    kind: media.kindOf(file.path),
    status: await media.statusOf(file),
  })

  answer('items:list', async () => {
    const files = Map.groupBy(db.listMedia(), (file) => file.item)
    return Promise.all(db.listItems().map(async (item) => ({
      ...item,
      media: await Promise.all((files.get(item.id) ?? []).map(describe)),
    })))
  })
  answer('items:add', (name) => ({ ...db.addItem(name), media: [] }))

  // One new item per file. A file that can't be linked doesn't stop the others.
  const linkFiles = async (paths) => {
    const added = []
    const skipped = []
    for (const file of paths) {
      const { name, base } = path.parse(file)
      try {
        const saved = db.addMediaItem(name, await media.inspect(file))
        added.push({ ...saved.item, media: [await describe(saved.media)] })
      } catch (err) {
        // Messages from the system contain the path, so they stay in here.
        console.error('Could not link:', err)
        skipped.push({ name: base, reason: err.code === 'ETYPE' ? err.message : "The file can't be read." })
      }
    }
    return { added, skipped }
  }

  answer('media:link', linkFiles)
  answer('media:choose', async () => {
    const { filePaths } = await dialog.showOpenDialog(win, {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Audio and video', extensions: media.EXTENSIONS }],
    })
    return linkFiles(filePaths)
  })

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
