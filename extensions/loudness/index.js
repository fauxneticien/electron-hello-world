// The length and average level of each recording, as CSV.
const STEP = 60 // seconds read at a time, so long recordings don't fill the memory

async function measure (app, id) {
  let sum = 0
  let count = 0
  let length
  for (let start = 0; length === undefined || start < length; start += STEP) {
    const { duration, channels } = await app.readAudio(id, { start, end: start + STEP })
    length = duration
    for (const samples of channels) {
      for (const sample of samples) sum += sample * sample
      count += samples.length
    }
  }
  // In dBFS: 0 is as loud as a recording can be, quieter is more negative.
  return { seconds: length, level: 10 * Math.log10(sum / count) }
}

const cell = (value) => (/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value)
const row = (values) => values.map((value) => cell(String(value))).join(',') + '\r\n'

export async function exportItems (items, app) {
  let text = '\ufeff' + row(['name', 'file', 'seconds', 'level (dBFS)', 'problem'])
  for (const item of items) {
    for (const { id, name } of item.media) {
      try {
        const { seconds, level } = await measure(app, id)
        text += row([item.name, name, seconds.toFixed(2), Number.isFinite(level) ? level.toFixed(1) : 'silent', ''])
      } catch (err) {
        text += row([item.name, name, '', '', err.message])
      }
    }
  }
  return text
}
