// Installs extensions from a pretend GitHub on this computer.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { findExtensions } = require('../../extensions')
const { checkName, install, preview, readSource, remove } = require('../../install')
const { forgetSession, runExport } = require('../../sandbox')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-'))
let count = 0
const newRoot = () => {
  const root = path.join(dir, `root-${++count}`)
  fs.mkdirSync(root)
  return root
}

const manifest = (changes) => JSON.stringify({
  name: 'names', label: 'Names', version: '1.0.0', api: 1, main: 'index.js', hooks: { export: { fileExtension: 'txt' } }, ...changes,
})
const code = (text) => `export const exportItems = () => '${text}'`

// Like GitHub: latest -> the release -> where the file is stored.
const repos = {} // 'owner/repo': { latest: 'v1', v1: { 'package.json': … } }
const moved = {}
const requests = []
const server = http.createServer((request, response) => {
  requests.push(request.url)
  const redirect = (url) => response.writeHead(302, { location: url }).end()
  const [, owner, name, , a, b, file] = request.url.split('/')
  const repo = `${owner}/${name}`
  if (moved[repo]) return redirect(request.url.replace(repo, moved[repo]))
  if (request.url.startsWith('/stored/')) {
    const [, , o, r, tag, stored] = request.url.split('/')
    return response.end(repos[`${o}/${r}`][tag][stored])
  }
  const tag = a === 'latest' ? repos[repo]?.latest : b
  if (repos[repo]?.[tag]?.[file] === undefined) return response.writeHead(404).end('Not Found')
  redirect(a === 'latest' ? `/${repo}/releases/download/${tag}/${file}` : `/stored/${repo}/${tag}/${file}`)
})
let github
const start = () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
  github = `http://127.0.0.1:${server.address().port}`
  resolve()
}))
const look = async (repo) => {
  if (!github) await start()
  return preview(`https://github.com/${repo}`, { github })
}
const add = async (repo, root) => {
  const found = await look(repo)
  await checkName(found, (await findExtensions([root])).extensions, root)
  await install(found, root)
}
const release = (repo, files, tag = 'v1') => {
  repos[repo] = { ...repos[repo], latest: tag, [tag]: files }
}
const output = async (root) => {
  await forgetSession('names')
  return runExport((await findExtensions([root])).extensions.get('names'), [])
}

module.exports = {
  async 'install, run, replace with a newer release, remove' () {
    const root = newRoot()
    release('someone/names', { 'package.json': manifest({ files: ['words.js'] }), 'words.js': "export default 'one'",
      'index.js': "import words from './words.js'; export const exportItems = () => words" })
    await add('someone/names', root)
    assert.equal(await output(root), 'one')
    assert.equal((await readSource(path.join(root, 'names'))).repo, 'someone/names')

    release('someone/names', { 'package.json': manifest({ version: '2.0.0' }), 'index.js': code('two') }, 'v2')
    await add('Someone/Names'.toLowerCase(), root)
    assert.equal(await output(root), 'two')
    assert.deepEqual(fs.readdirSync(path.join(root, 'names')).sort(), ['.source.json', 'index.js', 'package.json'])

    const trashed = []
    await remove({ dir: path.join(root, 'names') }, { trash: (file) => trashed.push(file) })
    assert.deepEqual(trashed, [path.join(root, 'names')])
  },

  async 'all files come from one release, also if a newer one appears' () {
    const root = newRoot()
    release('someone/race', { 'package.json': manifest(), 'index.js': code('old') })
    const found = await look('someone/race')
    release('someone/race', { 'package.json': manifest(), 'index.js': code('new') }, 'v2')
    await install(found, root)
    assert.equal(await output(root), 'old')
  },

  async 'a repo that has moved' () {
    release('new-owner/names', { 'package.json': manifest(), 'index.js': code('x') })
    moved['old-owner/names'] = 'new-owner/names'
    assert.equal((await look('old-owner/names')).repo, 'new-owner/names')
  },

  async 'a failed download changes nothing' () {
    const root = newRoot()
    release('someone/partial', { 'package.json': manifest(), 'index.js': code('works') })
    await add('someone/partial', root)
    release('someone/partial', { 'package.json': manifest({ files: ['gone.js'] }), 'index.js': code('broken') }, 'v2')
    await assert.rejects(add('someone/partial', root), /no file called gone.js/)
    assert.equal(await output(root), 'works')
    assert.deepEqual(fs.readdirSync(root), ['names'])
  },

  async 'refuses what is unsafe, too big or incomplete' () {
    const refuses = async (files, reason, repo = `someone/bad-${++count}`) => {
      if (files) release(repo, files)
      const root = newRoot()
      await assert.rejects(add(repo, root), { message: reason })
      assert.deepEqual(fs.readdirSync(root), [])
    }
    const file = (name) => refuses({ 'package.json': manifest({ files: [name] }), 'index.js': '' }, /can't be used as a file name/)
    await refuses(null, /no release with a package.json/, 'someone/nothing')
    await refuses({ 'package.json': '{' }, /not valid JSON/)
    await refuses({ 'package.json': manifest({ name: '../../x' }) }, /small letters/)
    await refuses({ 'package.json': manifest({ main: '../index.js' }) }, /can't be used as a file name/)
    await refuses({ 'package.json': manifest({ api: 2 }) }, /newer version of this app/)
    await refuses({ 'package.json': manifest() }, /no file called index.js/)
    await refuses({ 'package.json': ' '.repeat(65 * 1024) }, /too big/)
    await refuses({ 'package.json': manifest(), 'index.js': Buffer.alloc(51 * 1024 * 1024) }, /too big/)
    await refuses({ 'package.json': manifest({ files: Array(30).fill('a.js') }) }, /too many files/)
    for (const name of ['../x.js', '/etc/x', 'a/b.js', '.source.json', 'Package.json', 'a\\b.js', 'x.js?y', '%2e%2e', '', null]) await file(name)
  },

  async 'refuses a name that belongs to another extension' () {
    const root = newRoot()
    release('someone/first', { 'package.json': manifest(), 'index.js': code('first') })
    release('someone/second', { 'package.json': manifest(), 'index.js': code('second') })
    release('someone/csv', { 'package.json': manifest({ name: 'csv-export' }), 'index.js': '' })
    await add('someone/first', root)
    await assert.rejects(add('someone/second', root), /already an extension called "names"/)
    assert.equal(await output(root), 'first')

    const builtIn = (await findExtensions([path.join(__dirname, '..', '..', 'extensions')])).extensions
    await assert.rejects(checkName(await look('someone/csv'), builtIn, root), /already an extension/)
  },

  async 'a linked folder is never overwritten, and removing it keeps the folder' () {
    const root = newRoot()
    const work = newRoot()
    fs.writeFileSync(path.join(work, 'package.json'), manifest())
    fs.writeFileSync(path.join(work, 'index.js'), code('mine'))
    fs.symlinkSync(work, path.join(root, 'names'))
    await assert.rejects(add('someone/first', root), /already an extension/)
    await remove({ dir: path.join(root, 'names') }, { trash: () => assert.fail('trashed') })
    assert.deepEqual(fs.readdirSync(root), [])
    assert.deepEqual(fs.readdirSync(work).sort(), ['index.js', 'package.json'])
  },

  async 'what one stored is gone for the next with the same name' () {
    const write = "export const exportItems = async () => { const d = await navigator.storage.getDirectory(); await d.getFileHandle('x', { create: true }); return 'wrote' }"
    const read = "export const exportItems = async () => { const d = await navigator.storage.getDirectory(); return d.getFileHandle('x').then(() => 'FOUND', () => 'nothing') }"
    const root = newRoot()
    fs.mkdirSync(path.join(root, 'names'))
    fs.writeFileSync(path.join(root, 'names', 'package.json'), manifest())
    const put = (text) => fs.writeFileSync(path.join(root, 'names', 'index.js'), text)
    const extension = (await findExtensions([root])).extensions.get('names')
    await forgetSession('names')
    put(write)
    assert.equal(await runExport(extension, []), 'wrote')
    put(read)
    assert.equal(await runExport(extension, []), 'FOUND')
    await forgetSession('names')
    assert.equal(await runExport(extension, []), 'nothing')
  },

  async 'only takes links to a GitHub repo' () {
    const before = requests.length
    for (const url of ['', 'names', 'https://example.com/a/b', 'https://github.com/a', 'http://github.com/a/b',
      'https://github.com.example.com/a/b', 'https://user@github.com/a/b', 'https://github.com/a/..', 'file:///a/b']) {
      await assert.rejects(preview(url, { github }), /Enter a link/, url)
    }
    assert.equal(requests.length, before)
    for (const url of ['github.com/someone/first', ' https://www.github.com/someone/first.git ', 'https://github.com/someone/first/releases/tag/v1#x']) {
      assert.equal((await preview(url, { github })).repo, 'someone/first')
    }
  },

  after () {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  },
}
