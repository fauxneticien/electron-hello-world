// Runs an extension without Node, files or network, and in its own process, so
// it can't freeze or crash the app.
//
// Each run gets a hidden window, and the extension runs in a web worker inside
// it. A page of its own would give it too much: in tests a page still got data
// out through DNS lookups and WebRTC, and could make macOS ask for the
// microphone. Workers don't have any of that.
const { app, BrowserWindow, net, session } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { respond } = require('./range')
require('./schemes')

const ORIGIN = 'extension://this'
const TIME_LIMIT = 30_000 // without asking the app for anything

const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; " +
    "worker-src 'self' blob:; connect-src 'self'",
  // Cross-origin isolated, for WASM threads.
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
}

// In the window: starts the worker, hands it the data and waits for its answer.
const inWindow = (job) => new Promise((resolve) => {
  const code = `onmessage = async ({ data: { main, name, data } }) => {
    onmessage = null
    try {
      const { app } = await import('${location.origin}/.app/api.js')
      const extension = await import(main)
      if (typeof extension[name] !== 'function') throw new Error('It has no ' + name + ' function.')
      postMessage({ value: await extension[name](data, app) })
    } catch (err) {
      postMessage({ error: String(err?.message ?? err) })
    }
  }`
  const worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })), { type: 'module' })
  worker.onmessage = ({ data }) => resolve(data)
  worker.postMessage(job)
})

const refuse = (status) => new Response(null, { status, headers: HEADERS })

// The app's own part of the address, which is how extensions ask it for things.
const APP_FILES = {
  'api.js': path.join(__dirname, 'extension-api.mjs'),
  'mediabunny.js': path.join(__dirname, 'node_modules/mediabunny/dist/bundles/mediabunny.min.mjs'),
}

// Asks the user for a recording. The time limit doesn't count meanwhile.
async function serveRecord (request, state) {
  const { prompt } = await request.json()
  const text = String(prompt ?? '').replace(/[^\P{C}\n]/gu, '').slice(0, 200)
  let answer
  state.waiting++
  try {
    const id = await state.record({ prompt: text, signal: state.signal })
    if (id) state.recorded.add(id)
    answer = { id }
  } catch (err) {
    answer = { error: err.message }
  } finally {
    state.waiting--
    state.touch?.()
  }
  return Response.json(answer, { headers: HEADERS })
}

async function serveApp (request, name, state) {
  const { extension, openMedia, recorded } = state
  if (Object.hasOwn(APP_FILES, name)) {
    return new Response(await fs.readFile(APP_FILES[name]), { headers: { ...HEADERS, 'Content-Type': 'text/javascript' } })
  }
  if (name === 'record' && request.method === 'POST') {
    return extension.permissions?.includes('record') && state.record ? serveRecord(request, state) : refuse(403)
  }
  // The same answer the page gets for /media/<id>: the bytes, never the path.
  const media = /^media\/([\w-]+)$/.exec(name)
  if (!media) return refuse(404)
  // It may always read what it just had recorded.
  if (!extension.permissions?.includes('media') && !recorded.has(media[1])) return refuse(403)
  const source = await openMedia?.(media[1])
  if (!source) return refuse(404)
  const response = respond(request, source)
  for (const [header, value] of Object.entries(HEADERS)) response.headers.set(header, value)
  return response
}

async function serve (request, root, state) {
  const { pathname } = new URL(request.url)
  if (pathname === '/') {
    return new Response('<!DOCTYPE html>', { headers: { ...HEADERS, 'Content-Type': 'text/html' } })
  }
  try {
    if (pathname.startsWith('/.app/')) {
      state.touch?.()
      return await serveApp(request, pathname.slice('/.app/'.length), state)
    }
    // The real path, because a link inside the folder could point out of it.
    const file = await fs.realpath(path.join(root, decodeURIComponent(pathname)))
    if (!file.startsWith(root + path.sep)) return refuse(404)
    const { body, headers } = await net.fetch(pathToFileURL(file).href)
    return new Response(body, { headers: { ...HEADERS, 'Content-Type': headers.get('content-type') } })
  } catch {
    return refuse(404)
  }
}

// By name: one session per extension, kept in memory, so nothing it stores
// outlives the app. And what serve() needs to know about the latest run.
const sessions = new Map()

async function sessionFor (extension) {
  const { id, dir } = extension
  const root = await fs.realpath(dir)
  if (sessions.has(id)) return sessions.get(id)
  const state = { extension }
  const ses = session.fromPartition(`extension:${id}`)
  ses.protocol.handle('extension', (request) => serve(request, root, state))
  // A second barrier behind the content security policy.
  ses.webRequest.onBeforeRequest(({ url }, callback) => {
    callback({ cancel: !url.startsWith(`${ORIGIN}/`) && !url.startsWith(`blob:${ORIGIN}/`) })
  })
  // Electron allows everything unless told otherwise.
  ses.setPermissionRequestHandler((contents, permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  state.ses = ses
  sessions.set(id, state)
  return state
}

// For when an extension is removed or replaced: another with the same name
// must not get its folder or what it stored.
exports.forgetSession = async (id) => {
  if (!sessions.has(id)) return
  const { ses } = sessions.get(id)
  sessions.delete(id)
  ses.protocol.unhandle('extension')
  await ses.clearStorageData()
}

const open = new Map() // window: name of the extension

// Hidden windows would otherwise keep the app from quitting.
exports.closeSandboxes = () => { for (const win of open.keys()) win.destroy() }
app.on('before-quit', exports.closeSandboxes)

exports.stop = (id) => {
  for (const [win, name] of open) if (name === id) win.destroy()
}

// Calls a function the extension exports, with plain data, and returns what it returns.
async function call (extension, name, data, { timeLimit = TIME_LIMIT, openMedia, record }) {
  const state = await sessionFor(extension)
  if ([...open.values()].includes(extension.id)) throw new Error('It is already running.')
  const ended = new AbortController()
  Object.assign(state, { openMedia, record, recorded: new Set(), waiting: 0, signal: ended.signal })
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      session: state.ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false, // hidden windows are slowed down otherwise
    },
  })
  open.set(win, extension.id)
  const contents = win.webContents
  contents.on('console-message', ({ message }) => console.log(`[${extension.id}] ${message}`))

  let timer
  const touch = () => timer.refresh()
  const stopped = new Promise((resolve, reject) => {
    const tooLong = () => {
      if (state.waiting) return touch() // for the user
      reject(new Error(`It did nothing for ${timeLimit / 1000} seconds.`))
    }
    timer = setTimeout(tooLong, timeLimit)
    // Asking the app for something shows it's not stuck.
    state.touch = touch
    contents.once('render-process-gone', () => reject(new Error('It crashed.')))
    win.once('closed', () => reject(new Error('It was stopped.')))
  })

  const run = async () => {
    await win.loadURL(`${ORIGIN}/`)
    // The app calls in; the extension gets no way to call out.
    const job = { main: new URL(extension.main, `${ORIGIN}/`).href, name, data }
    return contents.executeJavaScript(`(${inWindow})(${JSON.stringify(job)})`)
  }

  try {
    const running = run()
    running.catch(() => {}) // if it was stopped first, that's the error to report
    return await Promise.race([running, stopped])
  } finally {
    clearTimeout(timer)
    ended.abort() // closes the recorder, if it's open
    if (state.touch === touch) state.touch = null
    open.delete(win)
    if (!win.isDestroyed()) win.destroy()
  }
}

async function run (extension, name, items, options) {
  let reply
  try {
    reply = await call(extension, name, items, options)
  } catch (err) {
    reply = { error: err.message }
  }
  if (typeof reply?.value === 'string') return reply.value
  const reason = typeof reply?.error === 'string' ? reply.error.slice(0, 500) : `${name} must return text.`
  throw new Error(`The extension "${extension.label}" failed: ${reason}`)
}

// Options for both: `openMedia(id)` gives something to read a file from,
// `record({ prompt, signal })` asks the user for a recording and gives its ID.

// Asks an extension to turn items into the text of a file.
exports.runExport = (extension, items, options = {}) => run(extension, 'exportItems', items, options)

// Lets an extension do its thing. Returns a short text for the user.
exports.runAction = async (extension, items, options = {}) => (
  (await run(extension, 'run', items, options)).slice(0, 500))
