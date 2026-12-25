// Finds extensions: folders with a package.json that says what they can do.
// Their code only runs when it's used, in sandbox.js.
const fs = require('node:fs/promises')
const path = require('node:path')

// What extensions are given and how they're called. Goes up when a change would break them.
const API = 1

const ID = /^[a-z0-9][a-z0-9-]{0,49}$/ // also a folder name, on disks that ignore case
const TEXT = /^[^\p{C}]{1,40}$/u // shown to the user: one short line

// A missing value would otherwise be tested as the word "undefined", and pass.
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value)

// What an extension can ask for, beyond the list of items.
const PERMISSIONS = ['media', 'record']

// Takes the contents of a package.json and returns what the app needs from it.
exports.checkManifest = ({ name, version, label = name, api, main, permissions = [], hooks = {} }) => {
  if (!matches(ID, name)) throw new Error('package.json needs a "name" of small letters, digits and hyphens.')
  if (!main || typeof main !== 'string') throw new Error('package.json needs a "main".')
  if (!Number.isInteger(api)) throw new Error(`package.json needs "api": ${API}.`)
  if (api > API) throw new Error('It needs a newer version of this app.')
  if (api < API) throw new Error('It was made for an older version of this app.')
  for (const text of [label, version ?? '0']) {
    if (!matches(TEXT, text)) throw new Error('"label" and "version" must be short texts.')
  }
  if (!Array.isArray(permissions)) throw new Error('"permissions" must be a list.')
  if (!permissions.every((one) => PERMISSIONS.includes(one))) throw new Error('It needs a newer version of this app.')
  if (hooks.export && !matches(/^[a-z0-9]{1,10}$/i, hooks.export.fileExtension)) {
    throw new Error('hooks.export needs a "fileExtension", such as "csv".')
  }
  return { id: name, version, label, main, permissions, hooks }
}

const readManifest = async (dir) => ({
  ...exports.checkManifest(JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'))), dir,
})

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
        const extension = { ...await readManifest(path.join(root, entry.name)), root }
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
