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
require('./schemes')

const ORIGIN = 'extension://this'
const TIME_LIMIT = 30_000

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
      const extension = await import(main)
      if (typeof extension[name] !== 'function') throw new Error('It has no ' + name + ' function.')
      postMessage({ value: await extension[name](data) })
    } catch (err) {
      postMessage({ error: String(err?.message ?? err) })
    }
  }`
  const worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })), { type: 'module' })
  worker.onmessage = ({ data }) => resolve(data)
  worker.postMessage(job)
})

const notFound = () => new Response('Not found', { status: 404, headers: HEADERS })

async function serve (request, root) {
  const { pathname } = new URL(request.url)
  if (pathname === '/') {
    return new Response('<!DOCTYPE html>', { headers: { ...HEADERS, 'Content-Type': 'text/html' } })
  }
  try {
    // The real path, because a link inside the folder could point out of it.
    const file = await fs.realpath(path.join(root, decodeURIComponent(pathname)))
    if (!file.startsWith(root + path.sep)) return notFound()
    const { body, headers } = await net.fetch(pathToFileURL(file).href)
    return new Response(body, { headers: { ...HEADERS, 'Content-Type': headers.get('content-type') } })
  } catch {
    return notFound()
  }
}

// One session per extension, kept in memory: nothing it stores outlives the app.
const sessions = new Map()

async function sessionFor ({ id, dir }) {
  if (sessions.has(id)) return sessions.get(id)
  const root = await fs.realpath(dir)
  const ses = session.fromPartition(`extension:${id}`)
  if (!ses.protocol.isProtocolHandled('extension')) {
    ses.protocol.handle('extension', (request) => serve(request, root))
  }
  // A second barrier behind the content security policy.
  ses.webRequest.onBeforeRequest(({ url }, callback) => {
    callback({ cancel: !url.startsWith(`${ORIGIN}/`) && !url.startsWith(`blob:${ORIGIN}/`) })
  })
  // Electron allows everything unless told otherwise.
  ses.setPermissionRequestHandler((contents, permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  sessions.set(id, ses)
  return ses
}

// For when an extension is removed or replaced: another with the same name
// must not get its folder or what it stored.
exports.forgetSession = async (id) => {
  const ses = sessions.get(id)
  if (!ses) return
  sessions.delete(id)
  ses.protocol.unhandle('extension')
  await ses.clearStorageData()
}

const open = new Set()

// Hidden windows would otherwise keep the app from quitting.
exports.closeSandboxes = () => open.forEach((win) => win.destroy())
app.on('before-quit', exports.closeSandboxes)

// Calls a function the extension exports, with plain data, and returns what it returns.
async function call (extension, name, data, timeLimit) {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      session: await sessionFor(extension),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false, // hidden windows are slowed down otherwise
    },
  })
  open.add(win)
  const contents = win.webContents
  contents.on('console-message', ({ message }) => console.log(`[${extension.id}] ${message}`))

  let timer
  const stopped = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`It didn't finish within ${timeLimit / 1000} seconds.`)), timeLimit)
    contents.once('render-process-gone', () => reject(new Error('It crashed.')))
    win.once('closed', () => reject(new Error('It was closed.')))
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
    open.delete(win)
    if (!win.isDestroyed()) win.destroy()
  }
}

// Asks an extension to turn items into the text of a file.
exports.runExport = async (extension, items, { timeLimit = TIME_LIMIT } = {}) => {
  let reply
  try {
    reply = await call(extension, 'exportItems', items, timeLimit)
  } catch (err) {
    reply = { error: err.message }
  }
  if (typeof reply?.value === 'string') return reply.value
  const reason = typeof reply?.error === 'string' ? reply.error.slice(0, 500) : 'exportItems must return text.'
  throw new Error(`The extension "${extension.label}" failed: ${reason}`)
}
