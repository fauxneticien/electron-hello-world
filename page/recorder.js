// The recorder: microphone -> collector.js -> Mediabunny, which makes a WAV
// file -> the main process, which saves it piece by piece (see recorder.js there).
import { AudioSample, AudioSampleSource, Output, StreamTarget, WavOutputFormat } from '/mediabunny.js'

const PIECE = 0.1 // seconds between saves
const TAIL = 500 // ms to keep recording after Stop, so the end isn't cut off

const element = (id) => document.getElementById(id)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const say = (text) => { element('status').textContent = text }

const { label, prompt } = await unwrap(window.recorder.details())
element('who').textContent = `The extension “${label}” asks you to record:`
element('prompt').textContent = prompt

// Off, because these change the recording. Browsers switch them on for calls.
const PROCESSING = {
  echoCancellation: 'echo cancellation',
  noiseSuppression: 'noise suppression',
  autoGainControl: 'automatic volume',
}

async function begin (onPiece) {
  await unwrap(window.recorder.start())
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, ...Object.fromEntries(Object.keys(PROCESSING).map((name) => [name, false])) },
  })
  const [track] = stream.getAudioTracks()
  const settings = track.getSettings()
  const context = new AudioContext(settings.sampleRate ? { sampleRate: settings.sampleRate } : {})
  const { sampleRate } = context

  // Everything after this has to let go of the microphone if it fails.
  try {
    const source = new AudioSampleSource({ codec: 'pcm-s24' })
    const output = new Output({
      format: new WavOutputFormat(),
      target: new StreamTarget(new WritableStream({
        write: ({ position, data }) => unwrap(window.recorder.write(position, data)),
      })),
    })
    output.addAudioTrack(source)
    await output.start()

    await context.audioWorklet.addModule('/collector.js')
    const collector = new AudioWorkletNode(context, 'collector', {
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: 'explicit',
      processorOptions: { length: Math.round(sampleRate * PIECE) },
    })

    const { promise: ended, resolve: end, reject: fail } = Promise.withResolvers()
    ended.catch(() => {}) // reported when stopping, or by onFailure
    const { promise: arrived, resolve: arrive } = Promise.withResolvers()
    let saving = Promise.resolve()
    let written = 0
    collector.port.onmessage = ({ data: { samples, last, ...facts } }) => {
      arrive()
      onPiece({ samples, sampleRate, ...facts })
      saving = saving.then(async () => {
        if (samples.length) {
          const sample = new AudioSample({
            data: samples, format: 'f32', numberOfChannels: 1, sampleRate, timestamp: written / sampleRate,
          })
          written += samples.length
          await source.add(sample)
          sample.close()
        }
        if (last) end(facts)
      })
      saving.catch(fail)
    }
    context.createMediaStreamSource(stream).connect(collector)
    await context.resume()
    await arrived // only now can the user be told to speak

    const release = async () => {
      track.stop()
      await context.close()
    }
    return {
      name: track.label,
      kept: Object.keys(PROCESSING).filter((name) => settings[name] === true),
      failed: ended,
      lost: new Promise((resolve) => { track.onended = resolve }), // unplugged
      stop: async () => {
        try {
          if (track.readyState === 'live') await wait(TAIL)
          collector.port.postMessage('stop')
          const facts = await ended
          await output.finalize()
          return { ...facts, sampleRate }
        } finally {
          await release()
          await unwrap(window.recorder.finish())
        }
      },
    }
  } catch (err) {
    track.stop()
    await context.close()
    throw err
  }
}

const seconds = (value) => `${value.toFixed(1)} s`

// As on a clock: 0:05, 50:00, 1:02:03.
function clock (value) {
  const [h, m, s] = [value / 3600, value / 60 % 60, value % 60].map(Math.floor)
  const two = (number) => String(number).padStart(2, '0')
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`
}

// What could be wrong with a recording, in words.
function problems ({ count, heard, missing, clipped, elapsed, sampleRate }, kept) {
  const found = []
  // Clocks differ a little, so allow for that in long recordings.
  const behind = elapsed - count / sampleRate
  const lost = missing / sampleRate + (behind > 0.1 + elapsed / 2000 ? behind : 0)
  if (!heard) found.push('It is completely silent. Is the microphone switched on?')
  else if (lost > 0) found.push(`About ${lost < 0.1 ? 'a moment' : seconds(lost)} of sound seems to be missing.`)
  if (clipped) found.push('It was too loud in places and is distorted there. Try again further from the microphone.')
  if (kept.length) found.push(`The system changed the sound: ${kept.map((name) => PROCESSING[name]).join(', ')}.`)
  return found
}

function showPiece ({ samples, sampleRate, count, clipped }) {
  let peak = 0
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
  element('level').value = Math.max(-60, 20 * Math.log10(peak))
  element('time').textContent = clock(count / sampleRate)
  if (clipped) element('warnings').textContent = 'Too loud'
}

const show = (state) => {
  element('record').hidden = state === 'recording'
  element('record').disabled = state === 'busy'
  element('record').textContent = state === 'review' ? 'Record again' : 'Record'
  element('stop').hidden = state !== 'recording'
  element('stop').disabled = false
  element('keep').disabled = state !== 'review'
  element('listen').hidden = state !== 'review'
  document.body.dataset.state = state
}

let recording

async function stop () {
  if (!recording) return
  const { stop: finish, kept } = recording
  recording = undefined
  element('stop').disabled = true
  say('Finishing…')
  try {
    const facts = await finish()
    element('warnings').textContent = problems(facts, kept).join(' ')
    // The take's address; it's a new one each time, so nothing old is played.
    element('listen').src = `/media/${await unwrap(window.recorder.finish())}`
    say('Listen back, then keep it or record again.')
    show('review')
  } catch (err) {
    await window.recorder.setAside()
    say(`Something went wrong: ${err.message} What was recorded is under “Unfinished recordings” in the main window.`)
    show('ready')
  }
}

element('record').onclick = async () => {
  show('busy')
  element('listen').removeAttribute('src')
  element('listen').load()
  element('warnings').textContent = ''
  element('time').textContent = ''
  say('Starting…')
  try {
    recording = await begin(showPiece)
  } catch (err) {
    await window.recorder.setAside()
    say(err.name === 'NotFoundError' ? 'No microphone was found.' : err.message)
    show('ready')
    return
  }
  say(`Recording with ${recording.name || 'the microphone'}`)
  show('recording')
  recording.failed.catch(stop)
  recording.lost.then(stop)
}
element('stop').onclick = stop
element('keep').onclick = async () => {
  element('keep').disabled = true
  try {
    await unwrap(window.recorder.keep()) // closes the window
  } catch (err) {
    say(err.message)
    element('keep').disabled = false
  }
}
element('cancel').onclick = () => window.recorder.cancel()
show('ready')
