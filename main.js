const { app, BrowserWindow, dialog, session } = require('electron')
const { autoUpdater } = require('electron-updater')
const fs = require('node:fs')
const path = require('node:path')
const { APP_URL, serveApp } = require('./app-protocol')
const { answer } = require('./ipc')
const { findExtensions } = require('./extensions')
const install = require('./install')
const media = require('./media')
const { createProject, isProject, nameOf, openProject } = require('./project')
const recorder = require('./recorder')
const { closeSandboxes, forgetSession, runAction, runExport, stop } = require('./sandbox')
const { openState } = require('./state')

// The project a command line asks for, if any.
const projectIn = (args, folder) => {
  const file = args.find((arg) => !arg.startsWith('-') && isProject(arg))
  return file && path.resolve(folder, file)
}

// Finder says which file was double-clicked, on a fresh start before the app
// is ready. `openFile` is replaced by the real thing once it is.
let asked = projectIn(process.argv.slice(1), process.cwd())
let openFile = (file) => { asked = file }
app.on('open-file', (event, file) => {
  event.preventDefault()
  openFile(file)
})

// Two copies of the app would get in each other's way, so a second one hands
// its file to the first and quits.
if (app.requestSingleInstanceLock()) {
  app.whenReady().then(start).catch((err) => {
    dialog.showErrorBox('Hello could not start', err.message)
    app.quit()
  })
} else {
  app.quit()
}

async function start () {
  const state = openState(app.getPath('userData'))

  // From before there were projects. It's opened where it is.
  const EARLIER = path.join(fs.realpathSync(app.getPath('userData')), 'hello.db')
  if (state.isNew && fs.existsSync(EARLIER)) state.opened(EARLIER)
  const labelOf = (file) => file === EARLIER ? 'Earlier items' : nameOf(file)

  let current // the open project
  let problem // why there's none, if it should have been opened at the start
  const project = () => {
    if (!current) throw new Error('Open a project first, or make a new one.')
    return current
  }

  // Opens the new one first, so if that fails the old one stays.
  const switchTo = async (file) => {
    if (recorder.isOpen()) throw new Error('Finish or cancel the recording first.')
    const next = await openProject(file)
    closeSandboxes()
    current?.close()
    current = next
    problem = undefined
    state.opened(next.file)
    app.addRecentDocument(next.file)
  }
  const first = asked ?? state.recent()[0]
  asked = undefined
  if (first) await switchTo(first).catch((err) => { problem = `${labelOf(first)}: ${err.message}` })

  const openMedia = async (id) => {
    const file = current?.getMedia(id)
    return file && media.openLocal(file.path)
  }
  // The pages can also play recordings that aren't kept yet. Extensions can't.
  serveApp(async (id) => await openMedia(id) ?? media.openLocal(project().recordings.fileOf(id)))
  recorder.limitPermissions(session.defaultSession)

  // What the page gets to know about a linked file: not its path.
  const describe = async (file) => ({
    id: file.id,
    kind: media.kindOf(file.path),
    status: await media.statusOf(file),
  })

  answer('items:list', async () => {
    if (!current) return []
    const files = Map.groupBy(current.listMedia(), (file) => file.item)
    return Promise.all(current.listItems().map(async (item) => ({
      ...item,
      media: await Promise.all((files.get(item.id) ?? []).map(describe)),
    })))
  })
  answer('items:add', (name) => ({ ...project().addItem(name), media: [] }))

  // One new item per file. A file that can't be linked doesn't stop the others.
  const linkFiles = async (paths) => {
    const into = project()
    const added = []
    const skipped = []
    for (const file of paths) {
      const { name, base } = path.parse(file)
      try {
        const saved = await into.link(name, file)
        added.push({ ...saved.item, media: [await describe(saved.media)] })
      } catch (err) {
        // Messages from the system contain the path, so they stay in here.
        console.error('Could not link:', err)
        skipped.push({ name: base, reason: ['ETYPE', 'EMOVED', 'EREADONLY'].includes(err.code) ? err.message : "The file can't be read." })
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

  answer('recordings:unfinished', () => current?.recordings.listUnfinished() ?? [])
  answer('recordings:keep', async (id) => { await project().keepRecording(id, '') })
  answer('recordings:remove', (id) => project().recordings.remove(id))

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
  const itemsForExtension = ({ listItems, listMedia }) => {
    // File names, not paths: folder names can say more than the user wants to share.
    const files = Map.groupBy(listMedia(), (file) => file.item)
    return listItems().map(({ id, name, created }) => ({
      id,
      name,
      created,
      files: (files.get(id) ?? []).map((file) => path.basename(file.path)),
      media: (files.get(id) ?? []).map((file) => (
        { id: file.id, name: path.basename(file.path), kind: media.kindOf(file.path) })),
    }))
  }

  // What extensions can ask for while they run.
  const services = ({ label }, into) => ({
    openMedia,
    record: async ({ prompt, signal }) => {
      await into.checkInPlace()
      return recorder.record({
        recordings: into.recordings, label, prompt, signal, parent: win, save: (id) => into.keepRecording(id, prompt),
      })
    },
  })

  // Returns what the extension says about how it went.
  answer('extensions:run', async (id) => {
    const extension = (await found).extensions.get(id)
    if (!extension?.hooks.action) throw new Error('There is no such action.')
    return runAction(extension, itemsForExtension(project()), services(extension, project()))
  })

  // Returns the name of the saved file, or null if the user cancelled.
  answer('extensions:export', async (id) => {
    const extension = (await found).extensions.get(id)
    if (!extension?.hooks.export) throw new Error('There is no such export.')
    const text = await runExport(extension, itemsForExtension(project()), services(extension, project()))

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
  // The page starts afresh with each project.
  const show = () => {
    win.setRepresentedFilename(current?.file ?? '')
    win.loadURL(APP_URL)
  }
  show()

  answer('project:state', () => ({
    open: current && { name: labelOf(current.file), folder: path.dirname(current.file) },
    problem,
    recent: state.recent().filter((file) => file !== current?.file).map((file) => (
      { file, name: labelOf(file), folder: path.dirname(file), missing: !fs.existsSync(file) })),
  }))
  answer('project:new', async () => {
    const { filePath } = await dialog.showSaveDialog(win, {
      title: 'New project',
      message: 'This makes a folder for the project.',
      buttonLabel: 'Create',
      nameFieldLabel: 'Project name:',
    })
    if (!filePath) return
    if (recorder.isOpen()) throw new Error('Finish or cancel the recording first.')
    await switchTo(await createProject(filePath))
    show()
  })
  answer('project:choose', async () => {
    const { filePaths: [file] } = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'Projects', extensions: ['hello'] }],
    })
    if (!file) return
    await switchTo(file)
    show()
  })
  // Only from the list, so the page can't open whatever it likes.
  answer('project:recent', async (file) => {
    if (!state.recent().includes(file)) throw new Error('That is not a recent project.')
    await switchTo(file)
    show()
  })
  answer('project:forget', (file) => state.forget(file))

  // From Finder, or from a second copy of the app.
  openFile = async (file) => {
    if (win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.focus()
    try {
      await switchTo(file)
      show()
    } catch (err) {
      dialog.showMessageBox(win, { type: 'warning', message: `"${labelOf(file)}" can't be opened`, detail: err.message })
    }
  }
  if (asked) openFile(asked) // arrived while starting
  app.on('second-instance', (event, args, folder) => {
    const file = projectIn(args.slice(1), folder)
    if (file) openFile(file)
    else if (!win.isDestroyed()) win.focus()
  })
  win.on('closed', closeSandboxes)

  // A project can stay open for days, so look more than once. An update that
  // has downloaded is also installed when the app quits.
  let updateReady = false
  answer('updater:ready', () => updateReady)
  answer('updater:install', () => {
    // Installing closes every window, whatever the recorder's question says.
    if (recorder.isOpen()) throw new Error('Finish or cancel the recording first, then update.')
    autoUpdater.quitAndInstall()
  })
  const lookForUpdate = () => {
    if (!updateReady) autoUpdater.checkForUpdates()?.catch(() => {}) // logged by the updater, such as when offline
  }
  autoUpdater.on('error', () => {}) // without this, an error event would be thrown
  autoUpdater.on('update-downloaded', () => {
    updateReady = true
    if (!win.isDestroyed()) win.webContents.send('update-downloaded')
  })
  lookForUpdate()
  setInterval(lookForUpdate, 90 * 60 * 1000)
}

// Pages can't open windows of their own.
app.on('web-contents-created', (event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
})

app.on('window-all-closed', () => app.quit())
