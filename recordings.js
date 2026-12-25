// The files of recordings. While one is being made it's in unfinished/, named
// after its ID. Only keeping it moves it out, and only the user can delete it,
// so a crash or quitting loses nothing that was already saved.
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const ID = /^[0-9a-f-]{36}$/

const exists = (file) => fs.access(file).then(() => true, () => false)

// The sizes in a WAV file's header are only filled in at the end. This does it
// for a file that never got that far. Says whether there's any sound in it.
async function repair (file) {
  const handle = await fs.open(file, 'r+')
  try {
    const { size } = await handle.stat()
    const head = Buffer.alloc(Math.min(size, 4096))
    await handle.read(head, 0, head.length, 0)
    if (head.toString('latin1', 0, 4) !== 'RIFF') return false
    let at = 12
    let block = 1 // bytes for one sample of every channel
    while (at + 8 <= head.length && head.toString('latin1', at, at + 4) !== 'data') {
      if (head.toString('latin1', at, at + 4) === 'fmt ') block = head.readUInt16LE(at + 20)
      const length = head.readUInt32LE(at + 4)
      at += 8 + length + length % 2
    }
    if (at + 8 > head.length) return false
    const start = at + 8
    const length = Math.floor((size - start) / block) * block
    if (length <= 0) return false
    if (head.readUInt32LE(at + 4) !== length) {
      const number = (value) => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes }
      await handle.truncate(start + length)
      await handle.write(number(length), 0, 4, at + 4)
      await handle.write(number(start + length - 8), 0, 4, 4)
    }
    return true
  } finally {
    await handle.close()
  }
}

exports.openRecordings = (folder) => {
  const unfinished = path.join(folder, 'unfinished')
  const making = new Set() // IDs of those being made right now
  const fileOf = (id) => {
    if (!ID.test(id)) throw new Error('There is no such recording.')
    return path.join(unfinished, `${id}.wav`)
  }

  return {
    fileOf,
    // Where to write a new recording. Call done() when nothing more is written.
    start: async () => {
      await fs.mkdir(unfinished, { recursive: true })
      const id = randomUUID()
      const handle = await fs.open(fileOf(id), 'wx')
      making.add(id)
      return { id, handle, done: async () => { making.delete(id); await handle.close() } }
    },
    // Those a crash or quitting left behind.
    listUnfinished: async () => {
      const names = await fs.readdir(unfinished).catch(() => [])
      const found = []
      for (const name of names) {
        const id = path.basename(name, '.wav')
        if (!ID.test(id) || making.has(id)) continue
        const { mtime, size } = await fs.stat(fileOf(id))
        if (await repair(fileOf(id))) found.push({ id, saved: mtime.toISOString() })
        else if (size < 200) await fs.rm(fileOf(id)) // it never got to any sound
      }
      return found.sort((a, b) => a.saved.localeCompare(b.saved))
    },
    // Gives it its final name and returns the path.
    keep: async (id, name, now = new Date()) => {
      const time = now.toLocaleString('sv').replaceAll(':', '.') // 2026-12-24 22.30.05
      const text = name.replace(/[/\\:\p{C}]+/gu, ' ').trim().slice(0, 60)
      const base = path.join(folder, [time, text].filter(Boolean).join(' '))
      let file = `${base}.wav`
      for (let i = 2; await exists(file); i++) file = `${base} ${i}.wav`
      await fs.rename(fileOf(id), file)
      return file
    },
    // For when keeping it went wrong after all.
    putBack: (id, file) => fs.rename(file, fileOf(id)),
    remove: (id) => fs.rm(fileOf(id), { force: true }),
  }
}
