// What extensions get as `app`. Runs inside the sandbox, next to the extension,
// so it can do nothing the extension couldn't do itself: main decides what
// /.app/… answers (see sandbox.js).
const MEDIA = new URL('/.app/media/', import.meta.url)
const MAX_SECONDS = 600

async function open (id) {
  const url = new URL(encodeURIComponent(id), MEDIA)
  const { status } = await fetch(url, { headers: { range: 'bytes=0-0' } })
  if (status === 403) throw new Error('To read audio, package.json needs "permissions": ["media"].')
  if (status === 404) throw new Error("The file can't be found.")

  const { ALL_FORMATS, AudioSampleSink, Input, UrlSource } = await import('/.app/mediabunny.js')
  const input = new Input({ source: new UrlSource(url, { getRetryDelay: () => null }), formats: ALL_FORMATS })
  const track = await input.getPrimaryAudioTrack()
  if (!track) throw new Error('The file has no sound.')
  if (!await track.canDecode()) throw new Error("The file's sound can't be decoded.")
  return { sink: new AudioSampleSink(track), sampleRate: track.sampleRate, duration: await track.computeDuration() }
}

const opened = new Map()

// Part of a recording, in seconds, as samples from -1 to 1 for each channel.
async function readAudio (id, { start = 0, end = Infinity } = {}) {
  if (!opened.has(id)) opened.set(id, open(id))
  const { sink, sampleRate, duration } = await opened.get(id)

  start = Math.max(0, start)
  end = Math.min(end, duration)
  if (end - start > MAX_SECONDS) throw new Error(`Read at most ${MAX_SECONDS} seconds at a time.`)
  const length = Math.max(0, Math.round((end - start) * sampleRate))
  const channels = []
  if (length) {
    for await (const sample of sink.samples(start, end)) {
      // Samples come in blocks that can begin before `start` and finish after `end`.
      const block = new Float32Array(sample.numberOfFrames)
      const at = Math.round((sample.timestamp - start) * sampleRate)
      for (let channel = 0; channel < sample.numberOfChannels; channel++) {
        channels[channel] ??= new Float32Array(length)
        sample.copyTo(block, { planeIndex: channel, format: 'f32-planar' })
        const part = block.subarray(Math.max(0, -at), Math.max(0, length - at))
        if (part.length) channels[channel].set(part, Math.max(0, at))
      }
      sample.close()
    }
  }
  return { sampleRate, duration, channels }
}

// Opens the app's recorder and waits until the user is done. Gives the ID of
// the recording, which readAudio takes, or null if they cancelled.
async function recordAudio ({ prompt = '' } = {}) {
  const response = await fetch(new URL('/.app/record', import.meta.url), { method: 'POST', body: JSON.stringify({ prompt }) })
  if (response.status === 403) throw new Error('To record, package.json needs "permissions": ["record"].')
  const { id, error } = await response.json()
  if (error) throw new Error(error)
  return id
}

export const app = Object.freeze({ readAudio, recordAudio })
