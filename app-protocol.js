// Serves the files in page/ as app://hello/… so the page isn't on file://,
// where it could read every file the user can.
const { net, protocol } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { respond } = require('./range')
require('./schemes')

const ROOT = path.join(__dirname, 'page')
const HOST = 'hello'
// The one file from elsewhere: the recorder page makes WAV files with it.
const MEDIABUNNY = path.join(__dirname, 'node_modules/mediabunny/dist/bundles/mediabunny.min.mjs')

const HEADERS = {
  // Scripts, styles and requests: only from app://hello. WASM may compile.
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'",
  // Together these make the page cross-origin isolated, which WASM threads need.
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  // Always show the files as they are now, also after an app update.
  'Cache-Control': 'no-store',
  // Trust the type we send; don't guess that a file is really a script or page.
  'X-Content-Type-Options': 'nosniff',
}

const notFound = () => new Response('Not found', { status: 404 })

// /media/<id>: a linked file. `openMedia` turns the ID into something to read
// from, so the page never sees a path and can only reach linked files.
async function handleMedia (request, id, openMedia) {
  try {
    const source = await openMedia(id)
    return source ? withHeaders(respond(request, source)) : notFound()
  } catch {
    return notFound() // the file was moved or can't be read
  }
}

function withHeaders (response) {
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries(HEADERS)) headers.set(name, value)
  return new Response(response.body, { status: response.status, headers })
}

async function handle (request, openMedia) {
  const url = new URL(request.url)
  if (url.host !== HOST) return notFound()

  const media = /^\/media\/([\w-]+)$/.exec(url.pathname)
  if (media) return handleMedia(request, media[1], openMedia)

  let file
  try {
    file = path.join(ROOT, decodeURIComponent(url.pathname))
    if (url.pathname === '/mediabunny.js') return withHeaders(await net.fetch(pathToFileURL(MEDIABUNNY).href))
  } catch {
    return notFound() // malformed %-escape
  }
  // An encoded "../" survives URL parsing, so check where the path ended up.
  if (!file.startsWith(ROOT + path.sep)) return notFound()

  try {
    return withHeaders(await net.fetch(pathToFileURL(file).href))
  } catch {
    return notFound() // net.fetch rejects when the file doesn't exist
  }
}

// Call once the app is ready.
exports.serveApp = (openMedia) => protocol.handle('app', (request) => handle(request, openMedia))
exports.APP_URL = `app://${HOST}/index.html`
