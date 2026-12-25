// Runs extensions, some of them hostile, in the real sandbox. Needs Electron's
// windows, so it can't use node --test. Everything stays on this computer.
const { app, BrowserWindow, session } = require('electron')
const assert = require('node:assert/strict')
const dgram = require('node:dgram')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { findExtensions } = require('../../extensions')
const { closeSandboxes, runExport } = require('../../sandbox')

const fail = (err) => { console.error(err); app.exit(1) } // not Electron's alert
process.on('uncaughtException', fail)
process.on('unhandledRejection', fail)
app.on('window-all-closed', () => {})

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-'))
app.setPath('userData', path.join(dir, 'data'))
const ITEM = { id: 'a', name: 'ŋá', created: '2026-12-24T00:00:00.000Z', files: ['ŋá.wav'] }

let count = 0
// An extension whose exportItems has this body, or with this code as its whole file.
const make = (body, code = `export async function exportItems (items) { ${body} }`) => {
  const id = `test-${++count}`
  const folder = path.join(dir, id)
  fs.mkdirSync(folder)
  fs.writeFileSync(path.join(folder, 'index.js'), code)
  return { id, label: id, dir: folder, main: 'index.js' }
}
const run = (body, options) => runExport(make(body), [ITEM], { timeLimit: 5000, ...options })
const refused = (body) => run(`try { return 'GOT ' + (await (${body})) } catch (err) { return 'refused' }`)

const tests = {
  async 'CSV: quoting, line breaks, IPA' () {
    const { extensions } = await findExtensions([path.join(__dirname, '..', '..', 'extensions')])
    const text = await runExport(extensions.get('csv-export'), [
      ITEM,
      { ...ITEM, name: 'say "hi", twice\nplease', files: [] },
    ])
    assert.equal(text, '\ufeffid,name,created,files\r\n' +
      'a,ŋá,2026-12-24T00:00:00.000Z,ŋá.wav\r\n' +
      'a,"say ""hi"", twice\nplease",2026-12-24T00:00:00.000Z,\r\n')
  },

  async 'failures are reported by name' () {
    const fails = (extension, reason, timeLimit = 10_000) => assert.rejects(
      runExport(extension, [ITEM], { timeLimit }),
      { message: new RegExp(`^The extension "${extension.id}" failed: .*${reason}`) })
    await Promise.all([
      fails(make("throw new Error('oops')"), 'oops'),
      fails(make('throw null'), 'null'),
      fails(make('return 1'), 'must return text'),
      fails(make('return { error: {} }'), 'must return text'),
      fails(make('', 'export const = 1'), ''),
      fails(make('', 'export default 1'), 'no exportItems'),
      fails({ ...make(''), main: 'nope.js' }, ''),
      fails(make('for (;;) {}'), "didn't finish within 1 seconds", 1000),
      fails(make('await new Promise(() => {})'), "didn't finish within 1 seconds", 1000),
      fails(make('close(); await new Promise(() => {})'), "didn't finish", 1000),
      // Used to show an alert from the main process.
      fails(make("setTimeout(() => { throw new Error('later') }); await new Promise(() => {})"), "didn't finish", 1000),
    ])
    assert.equal(BrowserWindow.getAllWindows().length, 0)
  },

  async 'the app keeps working, and can close them' () {
    const started = Date.now()
    const looping = run('for (;;) {}', { timeLimit: 20_000 })
    const result = assert.rejects(looping, /It was closed/)
    await new Promise((resolve) => setTimeout(resolve, 800))
    assert.equal(await run("return 'fine'"), 'fine')
    closeSandboxes()
    await result
    assert.ok(Date.now() - started < 5000)
  },

  async 'no Node, no files, nothing of the app or other extensions' () {
    fs.writeFileSync(path.join(dir, 'secret.txt'), 'secret')
    const linked = make("return String((await fetch(new URL('link.txt', import.meta.url))).status)")
    fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(linked.dir, 'link.txt'))
    assert.equal(await runExport(linked, [ITEM]), '404')

    assert.equal(await run('return [typeof require, typeof process, typeof module].join()'),
      'undefined,undefined,undefined')
    assert.equal(await run("return String((await fetch(new URL('/..%2fsecret.txt', import.meta.url))).status)"), '404')
    assert.deepEqual(await Promise.all([
      refused("import('node:fs')"),
      refused("fetch('file:///etc/hosts')"),
      refused("fetch('app://hello/index.html')"),
      refused("fetch('extension://other/index.js')"),
      refused("eval('1')"),
    ]), Array(5).fill('refused'))
    // Its own files are fine.
    assert.equal(await run("return String((await fetch(import.meta.url)).status)"), '200')
  },

  async 'has no page, and nothing that could ask the user' () {
    assert.equal(await run(`return ['window', 'document', 'alert', 'open', 'RTCPeerConnection', 'Image', 'localStorage']
      .filter((name) => name in globalThis).concat(['mediaDevices', 'clipboard', 'geolocation', 'sendBeacon', 'bluetooth']
      .filter((name) => name in navigator)).join()`), '')
    assert.equal(await run('return Notification.permission'), 'denied')
  },

  async 'nothing gets out to the network' () {
    // Each attempt gets its own servers, so they can run at the same time.
    const attempts = {
      nothing: () => '',
      fetch: (web) => `fetch('http://${web}/').catch(() => {})`,
      name: () => "fetch('http://leak-fetch.invalid/').catch(() => {})",
      noCors: (web) => `fetch('http://${web}/', { mode: 'no-cors', method: 'POST', body: 'x', keepalive: true }).catch(() => {})`,
      xhr: (web) => `const x = new XMLHttpRequest(); x.open('GET', 'http://${web}/'); x.send()`,
      websocket: (web) => `new WebSocket('ws://${web}')`,
      websocketName: () => "new WebSocket('ws://leak-ws.invalid')",
      websocketStream: (web) => `new WebSocketStream('ws://${web}').opened.catch(() => {})`,
      webtransport: (web, udp) => `new WebTransport('https://${udp}/').ready.catch(() => {})`,
      eventSource: (web) => `new EventSource('http://${web}/')`,
      import: (web) => `import('http://${web}/x.js').catch(() => {})`,
      worker: (web) => `new Worker('http://${web}/x.js')`,
      nested: (web) => `new Worker(URL.createObjectURL(new Blob(["fetch('http://${web}/'); importScripts('http://${web}/x.js')"])))`,
    }
    const leaks = {}
    await Promise.all(Object.entries(attempts).map(async ([name, code]) => {
      const reached = []
      const server = net.createServer((socket) => { reached.push('tcp'); socket.destroy() })
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      const udp = dgram.createSocket('udp4').on('message', () => reached.push('udp'))
      await new Promise((resolve) => udp.bind(0, '127.0.0.1', resolve))

      const extension = make(`try { ${code(`127.0.0.1:${server.address().port}`, `127.0.0.1:${udp.address().port}`)} } catch {}
        await new Promise((resolve) => setTimeout(resolve, 1500))
        return 'done'`)
      // Chromium's own log of this session, which includes DNS lookups.
      const log = path.join(dir, `${name}.json`)
      const { netLog } = session.fromPartition(`extension:${extension.id}`)
      await netLog.startLogging(log)
      assert.equal(await runExport(extension, [ITEM], { timeLimit: 10_000 }), 'done')
      await netLog.stopLogging()
      const lookup = /leak-\w+\.invalid/.exec(fs.readFileSync(log, 'utf8'))
      if (lookup) reached.push(`looked up ${lookup[0]}`)
      if (reached.length) leaks[name] = reached
      server.close()
      udp.close()
    }))
    assert.deepEqual(leaks, {})
  },

  async 'still has what models need' () {
    assert.equal(await run(`
      const memory = new WebAssembly.Memory({ initial: 1, maximum: 2, shared: true })
      const worker = new Worker(URL.createObjectURL(new Blob(['postMessage(1)'])))
      await new Promise((resolve) => { worker.onmessage = resolve })
      const adapter = await navigator.gpu.requestAdapter()
      return [memory.buffer instanceof SharedArrayBuffer, !!adapter, typeof AudioDecoder].join()`), 'true,true,function')
  },
}

app.whenReady().then(async () => {
  let failed = 0
  for (const [name, test] of Object.entries(tests)) {
    try {
      await test()
      console.log(`✔ ${name}`)
    } catch (err) {
      failed++
      console.log(`✖ ${name}\n`, err)
    }
  }
  fs.rmSync(dir, { recursive: true, force: true })
  app.exit(failed ? 1 : 0)
})
