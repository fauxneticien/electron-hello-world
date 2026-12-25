const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { openRecordings } = require('../recordings')

const setUp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recordings-'))
  t.after(() => fs.rmSync(dir, { recursive: true }))
  return { dir, recordings: openRecordings(dir) }
}

// A 24-bit WAV file as it looks while recording: the sizes are still 0.
const header = () => {
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(3, 32)
  head.writeUInt16LE(24, 34)
  head.write('data', 36)
  return head
}

const make = async (recordings, bytes, { done = true } = {}) => {
  const take = await recordings.start()
  await take.handle.write(bytes)
  if (done) await take.done()
  return take
}

test('an interrupted recording is repaired and offered again', async (t) => {
  const { recordings } = setUp(t)
  assert.deepEqual(await recordings.listUnfinished(), [])
  const { id } = await make(recordings, Buffer.concat([header(), Buffer.alloc(3001, 7)])) // ends inside a sample
  const busy = await make(recordings, header(), { done: false })
  const empty = await make(recordings, header())

  assert.deepEqual((await recordings.listUnfinished()).map((one) => one.id), [id])
  const file = fs.readFileSync(recordings.fileOf(id))
  assert.equal(file.length, 3044)
  assert.equal(file.readUInt32LE(40), 3000)
  assert.equal(file.readUInt32LE(4), 3036)
  assert.ok(!fs.existsSync(recordings.fileOf(empty.id)), 'without sound there is nothing to keep')
  assert.ok(fs.existsSync(recordings.fileOf(busy.id)), 'one being made is left alone')
  await busy.done()
})

test('a finished recording is not changed', async (t) => {
  const { recordings } = setUp(t)
  const bytes = Buffer.concat([header(), Buffer.alloc(300, 7)])
  bytes.writeUInt32LE(300, 40)
  bytes.writeUInt32LE(336, 4)
  const { id } = await make(recordings, bytes)
  assert.equal((await recordings.listUnfinished()).length, 1)
  assert.deepEqual(fs.readFileSync(recordings.fileOf(id)), bytes)
})

test('keeping: safe names, and never over another file', async (t) => {
  const { dir, recordings } = setUp(t)
  const now = new Date(2026, 11, 24, 22, 30, 5)
  const keep = async (name) => path.relative(dir, await recordings.keep((await make(recordings, header())).id, name, now))
  assert.equal(await keep('ŋá'), '2026-12-24 22.30.05 ŋá.wav')
  assert.equal(await keep('ŋá'), '2026-12-24 22.30.05 ŋá 2.wav')
  assert.equal(await keep(''), '2026-12-24 22.30.05.wav')
  assert.equal(await keep('../../a\n:b\\'), '2026-12-24 22.30.05 .. .. a b.wav')
  assert.equal(await keep('x'.repeat(500)), `2026-12-24 22.30.05 ${'x'.repeat(60)}.wav`)
})

test('only takes IDs, not paths', async (t) => {
  const { recordings } = setUp(t)
  for (const id of ['../x', '', undefined, null, '/etc/hosts', 'a.wav']) {
    assert.throws(() => recordings.fileOf(id), /no such recording/)
  }
})
