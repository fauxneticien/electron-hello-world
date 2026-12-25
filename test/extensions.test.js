const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { checkManifest, findExtensions } = require('../extensions')

const BUILT_IN = path.join(__dirname, '..', 'extensions')

const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extensions-'))
  t.after(() => fs.rmSync(dir, { recursive: true }))
  return dir
}

const write = (root, name, code, manifest = {}) => {
  const dir = path.join(root, name)
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'package.json'), typeof manifest === 'string' ? manifest : JSON.stringify({
    name, api: 1, type: 'module', main: 'index.js', hooks: { export: { fileExtension: 'txt' } }, ...manifest,
  }))
  if (code) fs.writeFileSync(path.join(dir, 'index.js'), code)
}

test('finds extensions in both folders and skips broken ones', async (t) => {
  const user = tempDir(t)
  const elsewhere = tempDir(t)
  write(user, 'good', '')
  write(user, 'broken-json', '', '{')
  write(user, 'no-main', '', { main: undefined })
  write(user, 'bad-type', '', { hooks: { export: { fileExtension: '../x' } } })
  write(user, 'copy', '', { name: 'csv-export' })
  write(elsewhere, 'linked', '')
  fs.symlinkSync(path.join(elsewhere, 'linked'), path.join(user, 'linked'))
  fs.mkdirSync(path.join(user, 'empty'))
  fs.writeFileSync(path.join(user, '.DS_Store'), '')

  const { extensions, problems } = await findExtensions([BUILT_IN, user, path.join(user, 'nope')])
  assert.deepEqual([...extensions.keys()], ['csv-export', 'loudness', 'word-list', 'good', 'linked'])
  assert.equal(extensions.get('csv-export').dir, path.join(BUILT_IN, 'csv-export'))
  assert.deepEqual(problems.map((p) => p.folder), ['bad-type', 'broken-json', 'copy', 'empty', 'no-main'])
})

test('a manifest has to be safe to use and to show', () => {
  const good = { name: 'a-1', api: 1, main: 'index.js', version: '1.0.0', label: 'Näme' }
  assert.equal(checkManifest(good).label, 'Näme')
  assert.equal(checkManifest({ ...good, label: undefined }).label, 'a-1')
  for (const [change, reason] of [
    [{ name: '../x' }, /small letters/], [{ name: 'A' }, /small letters/], [{ name: '.x' }, /small letters/],
    [{ name: undefined }, /small letters/],
    [{ api: undefined }, /"api": 1/], [{ api: 2 }, /newer version/], [{ api: 0 }, /older version/],
    [{ permissions: ['media', 'camera'] }, /newer version/], [{ permissions: 'media' }, /must be a list/],
    [{ hooks: { export: {} } }, /fileExtension/],
    [{ label: 'two\nlines' }, /short/], [{ label: 'x'.repeat(41) }, /short/], [{ version: 1 }, /short/],
    [{ label: 'reversed \u202e' }, /short/],
  ]) {
    assert.throws(() => checkManifest({ ...good, ...change }), { message: reason }, JSON.stringify(change))
  }
})
