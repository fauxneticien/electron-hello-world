// Serves the files in page/ as app://hello/… so the page isn't on file://,
// where it could read every file the user can.
const { net, protocol } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const ROOT = path.join(__dirname, 'page')
const HOST = 'hello'

const HEADERS = {
  // Scripts, styles and requests: only from app://hello. WASM may compile.
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'",
  // Together these make the page cross-origin isolated, which WASM threads need.
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  // Always show the files as they are now, also after an app update.
  'Cache-Control': 'no-store',
}

// Must run before the app is ready.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
])

const notFound = () => new Response('Not found', { status: 404 })

async function handle (request) {
  const url = new URL(request.url)
  if (url.host !== HOST) return notFound()

  let file
  try {
    file = path.join(ROOT, decodeURIComponent(url.pathname))
  } catch {
    return notFound() // malformed %-escape
  }
  // An encoded "../" survives URL parsing, so check where the path ended up.
  if (!file.startsWith(ROOT + path.sep)) return notFound()

  try {
    const response = await net.fetch(pathToFileURL(file).href)
    const headers = new Headers(response.headers)
    for (const [name, value] of Object.entries(HEADERS)) headers.set(name, value)
    return new Response(response.body, { status: response.status, headers })
  } catch {
    return notFound() // net.fetch rejects when the file doesn't exist
  }
}

// Call once the app is ready.
exports.serveApp = () => protocol.handle('app', handle)
exports.APP_URL = `app://${HOST}/index.html`
