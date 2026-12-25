const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { findExtensions } = require('../extensions')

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
    name, type: 'module', main: 'index.js', hooks: { export: { fileExtension: 'txt' } }, ...manifest,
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
  assert.deepEqual([...extensions.keys()], ['csv-export', 'good', 'linked'])
  assert.equal(extensions.get('csv-export').dir, path.join(BUILT_IN, 'csv-export'))
  assert.deepEqual(problems.map((p) => p.folder), ['bad-type', 'broken-json', 'copy', 'empty', 'no-main'])
})
