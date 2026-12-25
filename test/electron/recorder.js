// The recorder, with a generated tone in place of the microphone. These tests
// must never ask for the real one: getUserMedia is replaced before Record is
// pressed, and `ask` before the window opens.
const { BrowserWindow, dialog, powerSaveBlocker } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { serveApp } = require('../../app-protocol')
const { openLocal } = require('../../media')
const { allowed, record } = require('../../recorder')
const { openRecordings } = require('../../recordings')
const { runAction, stop } = require('../../sandbox')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-'))
let count = 0
let serving
const RATE = 48000

const blockers = [] // what keeps the computer awake
const { start } = powerSaveBlocker
powerSaveBlocker.start = (type) => { blockers.push(start.call(powerSaveBlocker, type)); return blockers.at(-1) }

const until = async (check, what) => {
  for (const start = Date.now(); Date.now() - start < 8000;) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Waited too long for ${what}`)
}

// A page that hears this tone. `window.gain` changes its volume.
const HEAR = (level) => `
  const context = new AudioContext({ sampleRate: ${RATE} })
  const tone = new OscillatorNode(context, { frequency: 441 })
  window.gain = new GainNode(context, { gain: ${level} })
  const out = new MediaStreamAudioDestinationNode(context, { channelCount: 1, channelCountMode: 'explicit' })
  tone.connect(window.gain).connect(out)
  tone.start()
  navigator.mediaDevices.getUserMedia = async (options) => { window.asked = options; return out.stream.clone() }
  undefined`

const recorderWindow = () => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/recorder.html'))

// Opens a recorder in a folder of its own, and gives what drives it.
async function open (options = {}, level = 0.5) {
  const recordings = options.recordings ?? openRecordings(path.join(dir, String(++count)))
  if (!serving) serveApp(async (id) => openLocal(serving.fileOf(id)))
  serving = recordings
  const result = options.started ?? record({
    recordings, label: 'Test', prompt: 'ŋá', show: false, ask: async () => {}, save: (id) => `saved ${id}`, ...options,
  })
  result.catch(() => {})
  const win = await until(recorderWindow, 'the window')
  const run = (code) => win.webContents.executeJavaScript(code, true)
  const state = (name) => until(() => run(`document.body.dataset.state === '${name}'`), name)
  await state('ready')
  await run(`(() => { ${HEAR(level)} })()`)
  return {
    recordings,
    result,
    win,
    run,
    state,
    // Keep and Cancel can close the window before the answer is back.
    click: (id) => run(`document.getElementById('${id}').click()`).catch((err) => { if (!win.isDestroyed()) throw err }),
    text: (id) => run(`document.getElementById('${id}').textContent`),
    take: async () => (await run("document.getElementById('listen').src")).split('/').pop(),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }
}

// Reads a 24-bit mono file, and finds where it isn't a smooth 441 Hz tone.
function inspect (file) {
  const bytes = fs.readFileSync(file)
  const data = bytes.indexOf('data') + 8
  assert.equal(bytes.readUInt32LE(data - 4), bytes.length - data)
  assert.deepEqual([bytes.readUInt16LE(22), bytes.readUInt32LE(24), bytes.readUInt16LE(34)], [1, RATE, 24])
  const samples = Array.from({ length: (bytes.length - data) / 3 }, (_, i) => bytes.readIntLE(data + i * 3, 3) / 2 ** 23)
  const factor = 2 * Math.cos(2 * Math.PI * 441 / RATE)
  const first = samples.findIndex((sample) => Math.abs(sample) > 1e-4) + 3
  let breaks = 0
  for (let i = first; i < samples.length - 1; i++) {
    if (Math.abs(samples[i + 1] - factor * samples[i] + samples[i - 1]) > 1e-4) breaks++
  }
  return { seconds: samples.length / RATE, breaks, first }
}

module.exports = {
  async 'records without a gap, also while the page is frozen' () {
    const { recordings, result, win, run, state, click, text, take, wait } = await open()
    assert.equal(await text('prompt'), 'ŋá')
    await click('record')
    await state('recording')
    await wait(500)
    await run('for (const end = performance.now() + 1500; performance.now() < end;);')
    await wait(500)
    assert.match(await text('time'), /^0:0[23]$/)
    assert.ok(powerSaveBlocker.isStarted(blockers.at(-1)), 'the computer stays awake')
    await click('stop')
    await state('review')
    assert.ok(!powerSaveBlocker.isStarted(blockers.at(-1)))
    assert.equal(await text('warnings'), '')
    assert.deepEqual(await run('window.asked.audio'),
      { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false })

    const id = await take()
    const { seconds, breaks, first } = inspect(recordings.fileOf(id))
    assert.equal(breaks, 0)
    assert.ok(first < RATE / 5, `starts after ${first} samples`)
    assert.ok(seconds > 3 && seconds < 4.5, `${seconds} s`) // with the half second after Stop
    const played = await until(() => run("document.getElementById('listen').duration"), 'the player')
    assert.ok(Math.abs(played - seconds) < 0.01)

    await click('keep')
    assert.equal(await result, `saved ${id}`)
    assert.ok(win.isDestroyed())
  },

  async 'warns about distorted, missing and silent sound' () {
    const { recordings, run, state, click, text, take, wait, win } = await open({}, 1.5)
    const again = async (code) => {
      await click('record')
      await state('recording')
      await wait(300)
      if (code) await run(code)
      await wait(300)
      await click('stop')
      await state('review')
      return text('warnings')
    }
    assert.match(await again(), /^It was too loud/)
    const first = await take()

    await run('window.gain.gain.value = 0.5; undefined')
    await wait(100)
    assert.match(await again(`(async () => {
      window.gain.gain.value = 0; await new Promise((resolve) => setTimeout(resolve, 400)); window.gain.gain.value = 0.5
    })()`), /^About 0\.[345] s of sound seems to be missing\.$/)
    assert.ok(!fs.existsSync(recordings.fileOf(first)), 'recording again replaces it')

    await run('window.gain.gain.value = 0; undefined')
    await wait(100)
    assert.match(await again(), /^It is completely silent/)
    win.destroy()
  },

  async 'closing without a recording, a refused microphone, and one at a time' () {
    const { result, click, run, text } = await open({ show: false, ask: async () => { throw new Error('not allowed') } })
    await assert.rejects(record({ recordings: serving, show: false, ask: async () => {} }), /Another recording is open/)
    await click('record')
    await until(async () => await text('status') === 'not allowed', 'the message')
    assert.equal(await run('document.body.dataset.state'), 'ready')
    assert.equal(await run('window.asked'), undefined)
    await click('cancel')
    assert.equal(await result, null)
  },

  async 'closing it while it opens is cancelling too' () {
    const recordings = openRecordings(path.join(dir, 'quick'))
    for (const end of ['close', 'destroy']) {
      for (const delay of [0, 5, 20, 50, 100]) {
        const result = record({ recordings, label: 'Test', prompt: '', show: false, ask: async () => {} })
        await new Promise((resolve) => setTimeout(resolve, delay))
        BrowserWindow.getAllWindows().forEach((win) => win[end]())
        assert.equal(await result, null, `${end} after ${delay} ms`)
      }
    }
  },

  async 'closing with a recording asks first' () {
    const { recordings, result, click, state, take, win, wait } = await open()
    await click('record')
    await state('recording')
    await wait(300)
    await click('stop')
    await state('review')
    const file = recordings.fileOf(await take())
    const original = dialog.showMessageBox
    const answers = [1, 0]
    try {
      dialog.showMessageBox = async () => ({ response: answers.shift() })
      await click('cancel')
      await until(() => answers.length === 1, 'the question')
      await wait(100)
      assert.ok(!win.isDestroyed() && fs.existsSync(file), 'Go Back changes nothing')
      await click('cancel')
      assert.equal(await result, null)
      assert.ok(!fs.existsSync(file))
    } finally {
      dialog.showMessageBox = original
    }
  },

  async 'a crash or closing from outside keeps what was recorded' () {
    for (const end of ['crash', 'abort']) {
      const controller = new AbortController()
      const { recordings, result, click, state, win, wait } = await open({ signal: controller.signal })
      await click('record')
      await state('recording')
      await wait(1000)
      if (end === 'crash') {
        win.webContents.forcefullyCrashRenderer()
        await assert.rejects(result, /crashed/)
      } else {
        controller.abort()
        assert.equal(await result, null)
      }
      const [found, ...others] = await until(async () => {
        const list = await recordings.listUnfinished()
        return list.length && list
      }, 'the unfinished recording')
      assert.equal(others.length, 0)
      assert.ok(!powerSaveBlocker.isStarted(blockers.at(-1)))
      const { seconds, breaks } = inspect(recordings.fileOf(found.id))
      assert.ok(seconds > 0.7, `${end}: only ${seconds} s left`)
      assert.equal(breaks, 0)
    }
  },

  async 'only the recorder may use the microphone, and nothing the camera' () {
    const other = new BrowserWindow({ show: false })
    const { win } = await open()
    assert.equal(allowed(win.webContents, 'media', ['audio']), true)
    assert.equal(allowed(win.webContents, 'media', ['audio', 'video']), false)
    assert.equal(allowed(win.webContents, 'media', []), false)
    assert.equal(allowed(win.webContents, 'geolocation', []), false)
    assert.equal(allowed(other.webContents, 'media', ['audio']), false)
    assert.equal(allowed(null, 'media', ['audio']), false)
    win.destroy()
    assert.equal(allowed(other.webContents, 'media', ['audio']), false)
    other.destroy()
  },

  async 'an extension asks, waits longer than its time limit, and reads the result' () {
    const folder = path.join(dir, 'extension')
    fs.mkdirSync(folder)
    fs.writeFileSync(path.join(folder, 'index.js'), `export async function run (items, app) {
      const other = await app.readAudio('other').catch((err) => err.message)
      const id = await app.recordAudio({ prompt: 'a\\u202e\\u0007b' })
      const { duration, sampleRate } = await app.readAudio(id)
      return JSON.stringify({ other, duration, sampleRate, next: await app.recordAudio() })
    }`)
    const extension = { id: 'asks', label: 'Asks', dir: folder, main: 'index.js', permissions: ['record'] }
    const recordings = openRecordings(path.join(dir, 'asked'))
    const services = {
      timeLimit: 1000,
      openMedia: (id) => openLocal(recordings.fileOf(id)),
      record: ({ prompt, signal }) => record({
        recordings, label: 'Asks', prompt, signal, show: false, ask: async () => {}, save: (id) => id,
      }),
    }
    const started = runAction(extension, [], services)
    const { click, state, text, wait, win } = await open({ recordings, started })
    assert.equal(await text('prompt'), 'ab')
    await click('record')
    await state('recording')
    await wait(1500)
    await click('stop')
    await state('review')
    await click('keep')
    await until(() => win.isDestroyed(), 'the first to close')
    const second = await until(recorderWindow, 'the second window')
    second.close()
    const { other, duration, sampleRate, next } = JSON.parse(await started)
    assert.match(other, /package.json needs/)
    assert.ok(duration > 2 && duration < 3.5, `${duration} s`)
    assert.equal(sampleRate, RATE)
    assert.equal(next, null)

    await assert.rejects(runAction({ ...extension, id: 'may-not', permissions: [] }, [], services), /package.json needs/)

    const stopped = assert.rejects(runAction(extension, [], services), /It was stopped/)
    await until(recorderWindow, 'the third window')
    stop('asks')
    await stopped
    await until(() => !recorderWindow(), 'the recorder to close too')
  },

  after () {
    BrowserWindow.getAllWindows().forEach((win) => win.destroy())
    fs.rmSync(dir, { recursive: true, force: true })
  },
}
