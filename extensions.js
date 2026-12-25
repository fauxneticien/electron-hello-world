// Extensions: a folder with a package.json that says what it can do, and code
// that's only loaded when it's first used.
//
// They run in the main process with full access to the computer. Giving them
// only plain data is a habit that lets us isolate them later, not protection.
const fs = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

async function readManifest (dir) {
  const { name, version, label, main, hooks } = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'))
  if (!name || !main) throw new Error('package.json needs a "name" and a "main".')
  const fileExtension = hooks?.export?.fileExtension
  if (hooks?.export && !/^[a-z0-9]+$/i.test(fileExtension)) {
    throw new Error('hooks.export needs a "fileExtension", such as "csv".')
  }
  return { id: name, version, label: label || name, main: path.join(dir, main), hooks: hooks ?? {} }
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

// Asks an extension to turn items into the text of a file.
exports.runExport = async (extension, items) => {
  try {
    // Node remembers what it imported, so changed code needs a restart.
    const { exportItems } = await import(pathToFileURL(extension.main))
    if (typeof exportItems !== 'function') throw new Error('It has no exportItems function.')
    // A copy, so that it can't change ours.
    const text = await exportItems(structuredClone(items))
    if (typeof text !== 'string') throw new Error('exportItems must return text.')
    return text
  } catch (err) {
    throw new Error(`The extension "${extension.label}" failed: ${err?.message ?? err}`, { cause: err })
  }
}
