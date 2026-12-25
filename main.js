const { app, BrowserWindow, dialog, ipcMain, session } = require('electron')
const { autoUpdater } = require('electron-updater')
const fs = require('node:fs')
const path = require('node:path')
const { APP_URL, serveApp } = require('./app-protocol')
const { openDatabase } = require('./database')
const { answer } = require('./ipc')
const { findExtensions } = require('./extensions')
const install = require('./install')
const media = require('./media')
const { limitPermissions, record } = require('./recorder')
const { openRecordings } = require('./recordings')
const { closeSandboxes, forgetSession, runAction, runExport, stop } = require('./sandbox')

app.whenReady().then(() => {
  let db
  try {
    db = openDatabase(path.join(app.getPath('userData'), 'hello.db'))
  } catch (err) {
    dialog.showErrorBox('The database could not be opened', err.message)
    app.quit()
    return
  }
  const openMedia = async (id) => {
    const file = db.getMedia(id)
    return file && media.openLocal(file.path)
  }
  const recordings = openRecordings(path.join(app.getPath('userData'), 'recordings'))
  // The pages can also play recordings that aren't kept yet. Extensions can't.
  serveApp(async (id) => await openMedia(id) ?? media.openLocal(recordings.fileOf(id)))
  limitPermissions(session.defaultSession)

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

  // Makes a recording an item like any other. Gives the ID of its media file.
  const keepRecording = async (id, name) => {
    const file = await recordings.keep(id, name)
    try {
      return db.addMediaItem(name.trim() || path.parse(file).name, await media.inspect(file)).media.id
    } catch (err) {
      await recordings.putBack(id, file)
      throw err
    }
  }
  answer('recordings:unfinished', () => recordings.listUnfinished())
  answer('recordings:keep', async (id) => { await keepRecording(id, '') })
  answer('recordings:remove', (id) => recordings.remove(id))

  // Installed extensions live outside the app, which every update replaces.
  const userExtensions = path.join(app.getPath('userData'), 'extensions')
  fs.mkdirSync(userExtensions, { recursive: true })
  let found
  const findAgain = () => { found = findExtensions([path.join(__dirname, 'extensions'), userExtensions]) }
  findAgain()

  answer('extensions:list', async () => {
    const { extensions, problems } = await found
    const exporters = [...extensions.values()]
      .filter(({ hooks }) => hooks.export)
      .map(({ id, label }) => ({ id, label }))
    const installed = await Promise.all([...extensions.values()]
      .filter(({ root }) => root === userExtensions)
      .map(async ({ id, label, version, dir }) => (
        { id, label, version, repo: (await install.readSource(dir))?.repo })))
    const actions = [...extensions.values()]
      .filter(({ hooks }) => hooks.action)
      .map(({ id, label }) => ({ id, label }))
    return { actions, exporters, installed, problems }
  })

  // Returns what was installed, or null if the user said no.
  answer('extensions:install', async (url) => {
    const preview = await install.preview(String(url))
    const { id, label, version, permissions } = preview.manifest
    await install.checkName(preview, (await found).extensions, userExtensions)
    // Asked from here, not by the page.
    const { response } = await dialog.showMessageBox(win, {
      message: `Install "${label}" ${version ?? ''}?`,
      detail: `From github.com/${preview.repo}\n\nWhen you use it, it gets the names, dates and ` +
        `file names of all your items${permissions.includes('media') ? ', and can read all your linked audio and video' : ''}. ` +
        (permissions.includes('record') ? 'It can ask you to make recordings, and gets the ones you keep. ' : '') +
        'It can\'t read other files or use the network.',
      buttons: ['Install', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    })
    if (response !== 0) return null
    await install.install(preview, userExtensions)
    await forgetSession(id)
    findAgain()
    return label
  })

  answer('extensions:remove', async (id) => {
    const extension = (await found).extensions.get(id)
    if (extension?.root !== userExtensions) throw new Error('Only installed extensions can be removed.')
    await install.remove(extension)
    await forgetSession(id)
    findAgain()
  })

  answer('extensions:stop', (id) => stop(id))

  // What extensions get to know about the items.
  const itemsForExtension = () => {
    // File names, not paths: folder names can say more than the user wants to share.
    const files = Map.groupBy(db.listMedia(), (file) => file.item)
    return db.listItems().map(({ id, name, created }) => ({
      id,
      name,
      created,
      files: (files.get(id) ?? []).map((file) => path.basename(file.path)),
      media: (files.get(id) ?? []).map((file) => (
        { id: file.id, name: path.basename(file.path), kind: media.kindOf(file.path) })),
    }))
  }

  // What extensions can ask for while they run.
  const services = ({ label }) => ({
    openMedia,
    record: ({ prompt, signal }) => record({
      recordings, label, prompt, signal, parent: win, save: (id) => keepRecording(id, prompt),
    }),
  })

  // Returns what the extension says about how it went.
  answer('extensions:run', async (id) => {
    const extension = (await found).extensions.get(id)
    if (!extension?.hooks.action) throw new Error('There is no such action.')
    return runAction(extension, itemsForExtension(), services(extension))
  })

  // Returns the name of the saved file, or null if the user cancelled.
  answer('extensions:export', async (id) => {
    const extension = (await found).extensions.get(id)
    if (!extension?.hooks.export) throw new Error('There is no such export.')
    const text = await runExport(extension, itemsForExtension(), services(extension))

    const { fileExtension } = extension.hooks.export
    const { filePath } = await dialog.showSaveDialog(win, {
      defaultPath: `items.${fileExtension}`,
      filters: [{ name: extension.label, extensions: [fileExtension] }],
    })
    if (!filePath) return null
    await fs.promises.writeFile(filePath, text)
    return path.basename(filePath)
  })

  const win = new BrowserWindow({
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  })
  win.loadURL(APP_URL)
  win.on('closed', closeSandboxes)

  autoUpdater.on('update-downloaded', () => win.webContents.send('update-downloaded'))
  autoUpdater.checkForUpdates()
})

// Pages can't open windows of their own.
app.on('web-contents-created', (event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
})

ipcMain.on('install-update', () => autoUpdater.quitAndInstall())

app.on('window-all-closed', () => app.quit())
