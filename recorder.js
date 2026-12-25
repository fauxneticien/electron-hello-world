// The window that records. It's the app's own, because extensions can't use
// the microphone: they ask for a recording and get it once the user keeps it.
const { app, BrowserWindow, dialog, powerSaveBlocker, systemPreferences } = require('electron')
const path = require('node:path')
const { answer } = require('./ipc')

let current // the open recorder's window: there's one at a time
let quitting = false
app.on('before-quit', () => { quitting = true })

exports.isOpen = () => Boolean(current)

// Electron allows pages everything unless told otherwise. Only the recorder
// gets the microphone, nothing gets the camera, and videos may fill the screen.
const isRecorder = (contents) => Boolean(contents && current && contents === current.webContents)
exports.allowed = (contents, permission, types) => {
  if (permission === 'fullscreen') return true
  return permission === 'media' && isRecorder(contents) && types.length > 0 && types.every((type) => type === 'audio')
}
exports.limitPermissions = (session) => {
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(exports.allowed(contents, permission, details.mediaTypes ?? []))
  })
  session.setPermissionCheckHandler((contents, permission, origin, details) => (
    exports.allowed(contents, permission, [details.mediaType])))
}

// macOS asks the user once, and then remembers. Without this check a refusal
// could look like a silent recording.
async function askMicrophone () {
  if (process.platform !== 'darwin') return
  const status = systemPreferences.getMediaAccessStatus('microphone')
  if (status === 'granted') return
  if (status === 'not-determined' && await systemPreferences.askForMediaAccess('microphone')) return
  throw new Error('macOS doesn\'t let this app use the microphone. You can change that in ' +
    'System Settings, under Privacy & Security > Microphone. Then restart the app.')
}

// Opens the recorder. Gives what `save(id)` returns, or null if the user
// closed it without keeping anything. `signal` closes it from outside, which
// leaves what was recorded in the list of unfinished recordings.
exports.record = async ({ recordings, label, prompt, save, signal, parent, ask = askMicrophone, show = true }) => {
  if (current) throw new Error('Another recording is open.')
  signal?.throwIfAborted()

  const win = new BrowserWindow({
    parent,
    show, // tests don't
    width: 520,
    height: 420,
    title: 'Record',
    webPreferences: {
      preload: path.join(__dirname, 'recorder-preload.js'),
      backgroundThrottling: false, // keep recording at full speed behind other windows
    },
  })
  current = win

  let take // the recording on screen: { id, handle, done }
  let writing = false
  let awake // keeps the computer from sleeping; the screen may still go dark
  const finish = async () => {
    if (!writing) return
    writing = false
    powerSaveBlocker.stop(awake)
    await take.done()
  }
  const discard = async () => {
    if (!take) return
    await finish()
    await recordings.remove(take.id)
    take = undefined
  }

  // Only this window can call these.
  const { ipc } = win.webContents
  answer('recorder:details', () => ({ label, prompt }), ipc)
  answer('recorder:start', async () => {
    await ask()
    await discard()
    take = await recordings.start()
    writing = true
    awake = powerSaveBlocker.start('prevent-app-suspension')
  }, ipc)
  answer('recorder:write', async (position, bytes) => {
    if (!writing) throw new Error('Nothing is being recorded.')
    if (!Number.isSafeInteger(position) || position < 0) throw new Error('That is not a place in the file.')
    await take.handle.write(bytes, 0, bytes.length, position)
  }, ipc)
  // If something goes wrong: keeps the file, as an unfinished recording.
  answer('recorder:set-aside', async () => { await finish(); take = undefined }, ipc)
  answer('recorder:finish', async () => { await finish(); return take.id }, ipc)

  const { promise, resolve, reject } = Promise.withResolvers()
  answer('recorder:keep', async () => {
    if (!take || writing) throw new Error('There is no finished recording.')
    resolve(await save(take.id))
    take = undefined
    win.destroy()
  }, ipc)

  // The page can't do this itself: its window.close() skips the question below.
  answer('recorder:cancel', () => win.close(), ipc)

  // Closing asks first if that would lose something, except when quitting:
  // then the recording stays, and is offered again next time.
  let asking = false
  win.on('close', async (event) => {
    if (!take || quitting) return
    event.preventDefault()
    if (asking) return
    asking = true
    const { response } = await dialog.showMessageBox(win, {
      message: 'Discard this recording?',
      buttons: ['Discard', 'Go Back'],
      defaultId: 1,
      cancelId: 1,
    })
    asking = false
    if (response !== 0 || win.isDestroyed()) return
    await discard()
    win.destroy()
  })
  win.webContents.once('render-process-gone', () => {
    reject(new Error('The recorder crashed. What was recorded is under "Unfinished recordings".'))
    win.destroy()
  })
  const abort = () => win.destroy()
  signal?.addEventListener('abort', abort)
  win.once('closed', async () => {
    signal?.removeEventListener('abort', abort)
    current = undefined
    await finish().catch((err) => console.error('Could not close the recording:', err))
    resolve(null)
  })

  win.loadURL('app://hello/recorder.html').catch((err) => setImmediate(() => {
    // Closing it while it loads also ends up here, and that's just cancelling.
    if (win.isDestroyed()) return
    reject(err)
    win.destroy()
  }))
  return promise
}
