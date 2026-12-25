const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { findExtensions, runExport } = require('../extensions')

const BUILT_IN = path.join(__dirname, '..', 'extensions')
const ITEM = { id: 'a', name: 'ŋá', created: '2026-12-24T00:00:00.000Z', files: ['ŋá.wav'] }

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

test('CSV: quoting, line breaks, IPA', async () => {
  const { extensions, problems } = await findExtensions([BUILT_IN])
  assert.deepEqual(problems, [])
  const text = await runExport(extensions.get('csv-export'), [
    ITEM,
    { ...ITEM, name: 'say "hi", twice\nplease', files: [] },
  ])
  assert.equal(text, '\ufeffid,name,created,files\r\n' +
    'a,ŋá,2026-12-24T00:00:00.000Z,ŋá.wav\r\n' +
    'a,"say ""hi"", twice\nplease",2026-12-24T00:00:00.000Z,\r\n')
})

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
  assert.equal(extensions.get('csv-export').main, path.join(BUILT_IN, 'csv-export', 'index.js'))
  assert.deepEqual(problems.map((p) => p.folder), ['bad-type', 'broken-json', 'copy', 'empty', 'no-main'])
})

test('an extension that fails says so by name, and cannot change our items', async (t) => {
  const root = tempDir(t)
  write(root, 'throws', "export const exportItems = () => { throw new Error('oops') }")
  write(root, 'throws-null', 'export const exportItems = async () => { throw null }')
  write(root, 'syntax', 'export const = 1')
  write(root, 'missing')
  write(root, 'no-function', 'export default 1')
  write(root, 'not-text', 'export const exportItems = () => 1')
  write(root, 'changes', "export const exportItems = (items) => { items[0].name = 'x'; items.pop(); return '' }")

  const { extensions } = await findExtensions([root])
  assert.equal(extensions.size, 7)
  for (const [id, extension] of extensions) {
    const items = [{ ...ITEM }]
    if (id === 'changes') await runExport(extension, items)
    else await assert.rejects(runExport(extension, items), { message: new RegExp(`^The extension "${id}" failed: `) })
    assert.deepEqual(items, [ITEM])
  }
})
