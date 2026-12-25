// Collects the samples, on the browser's audio thread. A busy or frozen page
// doesn't disturb it: what it posts waits in line.
const CLIPPED = 0.999
const WARM_UP = 0.2 // seconds to skip: sound can stutter while it starts

registerProcessor('collector', class extends AudioWorkletProcessor {
  constructor ({ processorOptions: { length } }) {
    super()
    this.length = length // samples per piece
    this.piece = new Float32Array(length)
    this.filled = 0
    this.count = 0 // samples so far
    this.missing = 0 // of those, how many came as nothing at all, once there had been sound
    this.clipped = 0
    this.port.onmessage = () => { this.stopped = true }
  }

  send (last) {
    this.port.postMessage({
      samples: this.piece.slice(0, this.filled),
      last,
      count: this.count,
      heard: this.heard,
      missing: this.missing,
      clipped: this.clipped,
      elapsed: (Date.now() - this.started) / 1000, // by the clock, to compare with the count
    })
    this.filled = 0
  }

  process ([[samples = new Float32Array(128)]]) {
    if (currentFrame < (this.ready ??= currentFrame + WARM_UP * sampleRate)) return true
    this.started ??= Date.now()
    if (this.stopped) {
      this.send(true)
      return false
    }
    // Even a quiet room isn't exactly zero, so this means sound was lost
    // (or that the microphone was switched off).
    if (samples.every((sample) => sample === 0)) {
      if (this.heard) this.missing += samples.length
    } else {
      this.heard = true
    }
    for (const sample of samples) {
      if (Math.abs(sample) >= CLIPPED) this.clipped++
      this.piece[this.filled++] = sample
      this.count++
      if (this.filled === this.length) this.send(false)
    }
    return true
  }
})
