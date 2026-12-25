// Installs an extension from the files attached to a repo's latest release on
// GitHub: its package.json, the file named by "main", and any in "files".
const { net, shell } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const { checkManifest } = require('./extensions')

const GITHUB = 'https://github.com'
const SOURCE = '.source.json' // where an installed extension came from
const FILE_NAME = /^\w[\w.-]{0,99}$/ // these become paths, so no slashes and no dot in front
const MAX_MANIFEST = 64 * 1024
const MAX_TOTAL = 50 * 1024 * 1024
const MAX_FILES = 20
const TIME_LIMIT = 60_000

function parseRepo (url) {
  const match = /^(?:https:\/\/)?(?:www\.)?github\.com\/([\w-]+)\/([\w.-]+?)(?:\.git)?(?:[/?#].*)?$/i.exec(url.trim())
  if (!match || /^\.+$/.test(match[2])) throw new Error('Enter a link like https://github.com/someone/extension.')
  return `${match[1]}/${match[2]}`
}

// Finds the address of the latest release's files. All of them have to come from
// this one release, also if a newer one appears meanwhile.
const findRelease = (repo, github) => new Promise((resolve, reject) => {
  const request = net.request({ url: `${github}/${repo}/releases/latest/download/package.json`, redirect: 'manual' })
  const timer = setTimeout(() => { request.abort(); reject(new Error('GitHub took too long to answer.')) }, TIME_LIMIT)
  request.on('redirect', (status, method, url) => {
    // The repo's name can differ from what was asked for, if it has moved.
    const match = /^\/([\w-]+\/[\w.-]+)\/releases\/download\/[^/]+\//.exec(url.slice(github.length))
    if (!url.startsWith(`${github}/`) || !match) return request.followRedirect()
    clearTimeout(timer)
    request.abort()
    resolve({ repo: match[1], base: github + match[0] })
  })
  request.on('response', () => {
    clearTimeout(timer)
    request.abort()
    reject(new Error(`${repo} has no release with a package.json attached.`))
  })
  request.on('error', (err) => {
    clearTimeout(timer)
    reject(new Error(`GitHub can't be reached (${err.message}).`))
  })
  request.end()
})

async function download (url, limit) {
  const name = url.split('/').at(-1)
  const response = await net.fetch(url, { signal: AbortSignal.timeout(TIME_LIMIT) })
  if (!response.ok) throw new Error(`The release has no file called ${name}.`)
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) throw new Error(`${name} is too big.`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

// Reads only the package.json, so the user can decide before anything is installed.
exports.preview = async (url, { github = GITHUB } = {}) => {
  const release = await findRelease(parseRepo(url), github)
  const text = await download(`${release.base}package.json`, MAX_MANIFEST)
  let json
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('Its package.json is not valid JSON.')
  }
  const manifest = checkManifest(json)
  const files = [json.main].concat(json.files ?? []).map((file) => (typeof file === 'string' ? file.replace(/^\.\//, '') : ''))
  if (files.length > MAX_FILES) throw new Error('It has too many files.')
  for (const file of files) {
    if (!FILE_NAME.test(file) || file.toLowerCase() === 'package.json') {
      throw new Error(`"${file}" can't be used as a file name. Files can't be in folders.`)
    }
  }
  return { ...release, manifest, files: [...new Set(files)], text }
}

const readSource = async (dir) => {
  try {
    if ((await fs.lstat(dir)).isSymbolicLink()) return null
    return JSON.parse(await fs.readFile(path.join(dir, SOURCE), 'utf8'))
  } catch {
    return null
  }
}
exports.readSource = readSource

// `extensions` are the ones there are now, by name; `root` is where it goes.
exports.checkName = async ({ manifest, repo }, extensions, root) => {
  const dir = path.join(root, manifest.id)
  const current = extensions.get(manifest.id)
  const exists = await fs.lstat(dir).then(() => true, () => false)
  if (!current && !exists) return
  const source = await readSource(dir)
  if ((current && current.dir !== dir) || source?.repo.toLowerCase() !== repo.toLowerCase()) {
    throw new Error(`There is already an extension called "${manifest.id}". Remove it first.`)
  }
}

exports.install = async (found, root) => {
  const dir = path.join(root, found.manifest.id)
  // Names starting with a dot aren't seen as extensions, so a failed
  // download leaves everything as it was.
  const temporary = await fs.mkdtemp(path.join(root, '.installing-'))
  try {
    let left = MAX_TOTAL
    for (const file of found.files) {
      const content = await download(found.base + file, left)
      left -= content.length
      await fs.writeFile(path.join(temporary, file), content, { flag: 'wx' })
    }
    await fs.writeFile(path.join(temporary, 'package.json'), found.text)
    await fs.writeFile(path.join(temporary, SOURCE), JSON.stringify({ repo: found.repo, release: found.base }))
    await fs.rm(dir, { recursive: true, force: true }) // the version it replaces
    await fs.rename(temporary, dir)
  } finally {
    await fs.rm(temporary, { recursive: true, force: true })
  }
}

exports.remove = async ({ dir }, { trash = (file) => shell.trashItem(file) } = {}) => {
  // Only the link: the folder it points to belongs to whoever is writing it.
  if ((await fs.lstat(dir)).isSymbolicLink()) await fs.unlink(dir)
  else await trash(dir)
}
