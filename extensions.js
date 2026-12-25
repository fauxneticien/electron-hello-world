// Finds extensions: folders with a package.json that says what they can do.
// Their code only runs when it's used, in sandbox.js.
const fs = require('node:fs/promises')
const path = require('node:path')

async function readManifest (dir) {
  const { name, version, label, main, hooks } = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'))
  if (!name || !main) throw new Error('package.json needs a "name" and a "main".')
  const fileExtension = hooks?.export?.fileExtension
  if (hooks?.export && !/^[a-z0-9]+$/i.test(fileExtension)) {
    throw new Error('hooks.export needs a "fileExtension", such as "csv".')
  }
  return { id: name, version, label: label || name, dir, main, hooks: hooks ?? {} }
}

// Looks in each folder in turn. Returns what was found, and what's wrong with the rest.
exports.findExtensions = async (roots) => {
  const extensions = new Map()
  const problems = []
  for (const root of roots) {
    const entries = await fs.readdir(root, { withFileTypes: true }).catch((err) => {
      if (err.code !== 'ENOENT') problems.push({ folder: path.basename(root), message: err.message })
      return []
    })
    for (const entry of entries) {
      // Links are followed, so an author can link to the folder they work in.
      if (entry.name.startsWith('.') || entry.isFile()) continue
      try {
        const extension = await readManifest(path.join(root, entry.name))
        if (extensions.has(extension.id)) throw new Error(`There is already an extension called "${extension.id}".`)
        extensions.set(extension.id, extension)
      } catch (err) {
        problems.push({
          folder: entry.name,
          message: err.code === 'ENOENT' ? 'It has no package.json.' : err.message,
        })
      }
    }
  }
  return { extensions, problems }
}
