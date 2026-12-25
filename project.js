// A project: a normal folder with a database, <name>.hello, and the
// recordings made in it. Its name is that of the file, so it can be renamed.
const fs = require('node:fs/promises')
const path = require('node:path')
const { openDatabase } = require('./database')
const media = require('./media')
const { openRecordings } = require('./recordings')

const EXTENSION = '.hello'
const RECORDINGS = 'recordings'

const fail = (code, message) => Object.assign(new Error(message), { code })
const moved = () => fail('EMOVED', 'The project was moved, renamed or deleted while it was open. Open it again from where it is now.')

exports.EXTENSION = EXTENSION
exports.isProject = (file) => path.extname(file).toLowerCase() === EXTENSION
exports.nameOf = (file) => path.basename(file, path.extname(file))

// Files in the project's folder are saved relative to it, so they're still
// found when the folder moves. Always with "/", also on Windows.
const toStored = async (folder, file) => {
  // The folder may be reached through a link, but a linked file stays itself.
  const real = path.join(await fs.realpath(path.dirname(file)), path.basename(file))
  const relative = path.relative(folder, real)
  const outside = relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
  return outside ? file : relative.split(path.sep).join('/')
}
const fromStored = (folder, stored) => path.isAbsolute(stored) ? stored : path.resolve(folder, stored)

// SQLite notices when its file isn't where it was, and refuses to write.
const inWords = (err) => {
  if (err.errcode === 1032) return moved()
  if ((err.errcode & 0xff) === 8) return fail('EREADONLY', 'This project can\'t be changed: its file or folder is read-only.')
  return err
}
const write = (action) => {
  try {
    return action()
  } catch (err) {
    throw inWords(err)
  }
}

// Makes the folder, and an empty project in it. Returns the project's file.
exports.createProject = async (chosen) => {
  const folder = exports.isProject(chosen) ? chosen.slice(0, -EXTENSION.length) : chosen
  await fs.mkdir(folder).catch((err) => {
    throw err.code === 'EEXIST' ? fail('EEXIST', `There is already something called "${path.basename(folder)}" there.`) : err
  })
  const file = path.join(folder, path.basename(folder) + EXTENSION)
  openDatabase(file).close()
  return file
}

exports.openProject = async (chosen) => {
  const stat = await fs.stat(chosen).catch(() => null)
  if (!stat) throw fail('ENOENT', 'The project can\'t be found. It may have been moved, renamed or deleted.')
  if (!stat.isFile() || !stat.size) throw fail('ENOTPROJECT', 'This is not a project.')
  const file = await fs.realpath(chosen)
  const folder = path.dirname(file)
  let db
  try {
    db = openDatabase(file)
  } catch (err) {
    throw err.errcode === 26 ? fail('ENOTPROJECT', 'This is not a project, or it is damaged.') : inWords(err)
  }
  const recordings = openRecordings(path.join(folder, RECORDINGS))
  const located = (row) => row && { ...row, path: fromStored(folder, row.path) }

  const project = {
    file,
    id: db.projectId,
    name: exports.nameOf(file),
    recordings,
    listItems: db.listItems,
    addItem: (name) => write(() => db.addItem(name)),
    listMedia: () => db.listMedia().map(located),
    getMedia: (id) => located(db.getMedia(id)),
    // A new item for a file, which stays where it is.
    link: async (name, linked) => {
      const facts = await media.inspect(linked)
      const stored = await toStored(folder, linked)
      const saved = write(() => db.addMediaItem(name, { ...facts, path: stored }))
      return { item: saved.item, media: located(saved.media) }
    },
    // Without this, recording in a moved project would make its old folder again.
    checkInPlace: async () => {
      const now = await fs.stat(file).catch(() => null)
      if (now?.ino !== stat.ino) throw moved()
    },
    // Makes a recording an item like any other. Gives the ID of its media file.
    keepRecording: async (id, name) => {
      await project.checkInPlace()
      const kept = await recordings.keep(id, name)
      try {
        return (await project.link(name.trim() || path.parse(kept).name, kept)).media.id
      } catch (err) {
        await recordings.putBack(id, kept)
        throw err
      }
    },
    close: db.close,
  }
  return project
}
