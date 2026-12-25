// Linked media files: what may be linked, whether a file is still there, and reading it.
const fs = require('node:fs')
const path = require('node:path')
const { Readable } = require('node:stream')

// Only audio and video. Never add HTML or SVG: they're served from the
// page's own origin, so their scripts could act as the page.
const TYPES = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
}

const typeOf = (file) => TYPES[path.extname(file).slice(1).toLowerCase()]

const fail = (code, message) => Object.assign(new Error(message), { code })

exports.EXTENSIONS = Object.keys(TYPES)

exports.kindOf = (file) => typeOf(file)?.split('/')[0]

// Facts about a file, to save when linking it.
exports.inspect = async (file) => {
  if (!typeOf(file)) throw fail('ETYPE', 'Not an audio or video file this app can play.')
  const stat = await fs.promises.stat(file)
  if (!stat.isFile()) throw fail('ETYPE', 'Not a file.')
  return { path: file, size: stat.size, modified: stat.mtimeMs }
}

// Compares a linked file with what was saved: 'ok', 'changed' or 'missing'.
exports.statusOf = async ({ path: file, size, modified }) => {
  try {
    const stat = await fs.promises.stat(file)
    return stat.size === size && stat.mtimeMs === modified ? 'ok' : 'changed'
  } catch {
    return 'missing'
  }
}

// Something bytes can be read from. Files that aren't on this computer could
// later get their own version of this, with the same three parts.
exports.openLocal = async (file) => {
  const { size } = await fs.promises.stat(file)
  return {
    size,
    type: typeOf(file),
    // Both ends included, as in an HTTP range.
    read: (start, end) => Readable.toWeb(fs.createReadStream(file, { start, end })),
  }
}
