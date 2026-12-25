// Runs extensions, some of them hostile, in the real sandbox. Everything stays
// on this computer.
const { BrowserWindow, session } = require('electron')
const assert = require('node:assert/strict')
const dgram = require('node:dgram')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { findExtensions } = require('../../extensions')
const { openLocal } = require('../../media')
const { closeSandboxes, runExport, stop } = require('../../sandbox')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-'))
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

// A stereo WAV file at 8000 samples a second.
const wav = (seconds, samples) => {
  const length = seconds * 8000
  const data = Buffer.alloc(44 + length * 4)
  data.write('RIFF', 0)
  data.writeUInt32LE(36 + length * 4, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20) // PCM
  data.writeUInt16LE(2, 22)
  data.writeUInt32LE(8000, 24)
  data.writeUInt32LE(32000, 28)
  data.writeUInt16LE(4, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36)
  data.writeUInt32LE(length * 4, 40)
  for (let i = 0; i < length; i++) samples(i).forEach((sample, channel) => data.writeInt16LE(sample, 44 + i * 4 + channel * 2))
  const file = path.join(dir, `${++count}.wav`)
  fs.writeFileSync(file, data)
  return file
}

// Runs this as an extension that may read media. The only item is the file's ID.
const withMedia = (body, file, { id = 'file', ...changes } = {}, options) => runExport(
  { ...make('', `export async function exportItems (items, app) { ${body} }`), permissions: ['media'], ...changes },
  [id], { openMedia: async (asked) => asked === 'file' ? openLocal(file) : undefined, ...options })

module.exports = {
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
      fails(make('for (;;) {}'), "did nothing for 1 seconds", 1000),
      fails(make('await new Promise(() => {})'), "did nothing for 1 seconds", 1000),
      fails(make('close(); await new Promise(() => {})'), 'did nothing', 1000),
      // Used to show an alert from the main process.
      fails(make("setTimeout(() => { throw new Error('later') }); await new Promise(() => {})"), 'did nothing', 1000),
    ])
    assert.equal(BrowserWindow.getAllWindows().length, 0)
  },

  async 'the app keeps working, and can close them' () {
    const started = Date.now()
    const looping = run('for (;;) {}', { timeLimit: 20_000 })
    const result = assert.rejects(looping, /It was stopped/)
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

  async 'reads audio: the right samples, from any point' () {
    const code = `
      const id = items[0]
      const all = await app.readAudio(id)
      const part = await app.readAudio(id, { start: 1.25, end: 1.5 })
      const past = await app.readAudio(id, { start: 2.9, end: 99 })
      const none = await app.readAudio(id, { start: 50 })
      const at = 1.25 * 8000
      return JSON.stringify({
        rate: all.sampleRate, duration: all.duration, channels: all.channels.length, length: all.channels[0].length,
        left: [...part.channels[0].subarray(0, 3)].map((x) => Math.round(x * 32768)),
        right: [...part.channels[1].subarray(0, 3)].map((x) => Math.round(x * 32768)),
        same: part.channels[0].every((x, i) => x === all.channels[0][at + i]),
        lengths: [part, past, none].map((x) => x.channels[0]?.length ?? 0),
      })`
    // Every sample is its own number, on the right negative.
    assert.deepEqual(JSON.parse(await withMedia(code, wav(3, (i) => [i, -i]))), {
      rate: 8000, duration: 3, channels: 2, length: 24000,
      left: [10000, 10001, 10002], right: [-10000, -10001, -10002], same: true, lengths: [2000, 800, 0],
    })
  },

  async 'reads compressed audio at the right time' () {
    const level = await withMedia(`
      const loud = []
      for (let start = 0; start < 6; start += 0.5) {
        const { channels: [samples] } = await app.readAudio(items[0], { start: start + 0.05, end: start + 0.45 })
        loud.push(samples.some((x) => Math.abs(x) > 0.2) ? 1 : 0)
      }
      return loud.join('')`, path.join(__dirname, 'loud-from-2-to-3.mp3'))
    assert.equal(level, '000011000000')
  },

  async 'audio needs permission, and only gives linked files' () {
    const file = wav(1, () => [0, 0])
    const attempt = "return app.readAudio(items[0]).then(() => 'GOT IT', (err) => err.message)"
    assert.match(await withMedia(attempt, file, { permissions: [] }), /needs "permissions"|package.json needs/)
    assert.match(await withMedia(attempt, file, { permissions: undefined }), /package.json needs/)
    assert.match(await withMedia(attempt, file, { id: 'other' }), /can't be found/)
    assert.match(await withMedia(attempt, path.join(dir, 'gone.wav')), /can't be found/)
    const statuses = `const all = ['media/../../x', 'media/..%2fx', 'media/', 'x', 'media/a/b', '__proto__'].map((name) =>
      fetch(new URL('/.app/' + name, import.meta.url)).then((r) => r.status)); return (await Promise.all(all)).join()`
    assert.equal(await withMedia(statuses, file), '404,404,404,404,404,404')
    fs.writeFileSync(path.join(dir, 'fake.wav'), 'not audio')
    assert.notEqual(await withMedia(attempt, path.join(dir, 'fake.wav')), 'GOT IT')
  },

  async 'asking the app for something extends the time limit, and it can be stopped' () {
    const file = wav(1, () => [0, 0])
    const busy = `for (let i = 0; i < 8; i++) {
      await app.readAudio(items[0]); await fetch(new URL('/.app/media/file', import.meta.url))
      await new Promise((resolve) => setTimeout(resolve, 300))
    } return 'done'`
    assert.equal(await withMedia(busy, file, {}, { timeLimit: 1500 }), 'done')

    const extension = make('await new Promise(() => {})')
    const running = assert.rejects(runExport(extension, []), /It was stopped/)
    await new Promise((resolve) => setTimeout(resolve, 300))
    stop('something-else')
    assert.equal(BrowserWindow.getAllWindows().length, 1)
    stop(extension.id)
    await running
  },

  async 'Loudness: length and level, and problems' () {
    const { extensions } = await findExtensions([path.join(__dirname, '..', '..', 'extensions')])
    const files = {
      half: wav(61, (i) => [i % 2 ? 16384 : -16384, i % 2 ? 16384 : -16384]), // half of full scale: -6.0
      silence: wav(1, () => [0, 0]),
      gone: path.join(dir, 'gone.wav'),
    }
    const media = Object.keys(files).map((id) => ({ id, name: `${id}.wav`, kind: 'audio' }))
    const text = await runExport(extensions.get('loudness'), [{ ...ITEM, media }], { openMedia: (id) => openLocal(files[id]) })
    assert.equal(text, '\ufeffname,file,seconds,level (dBFS),problem\r\n' +
      'ŋá,half.wav,61.00,-6.0,\r\n' +
      'ŋá,silence.wav,1.00,silent,\r\n' +
      "ŋá,gone.wav,,,The file can't be found.\r\n")
  },

  after () {
    fs.rmSync(dir, { recursive: true, force: true })
  },
}
