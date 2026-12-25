// A project's SQLite database. Runs in the main process, where every call
// blocks all windows until it's done: fine while queries are quick.
const { DatabaseSync } = require('node:sqlite')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')

// Marks a file as ours, so another program's database isn't changed by mistake.
const APPLICATION_ID = 1212501068 // "HELL", as in hello

// Each entry upgrades the database by one version. Only ever add to the end:
// existing databases have already run the earlier ones.
const MIGRATIONS = [
  `CREATE TABLE items (
     id      TEXT NOT NULL PRIMARY KEY, -- random UUID, never reused or changed
     name    TEXT NOT NULL CHECK (name != ''),
     created TEXT NOT NULL
   ) STRICT`,

  // Links to files; the files themselves are never copied, changed or deleted.
  `CREATE TABLE media_files (
     id       TEXT NOT NULL PRIMARY KEY, -- random UUID, stays when the file moves
     item     TEXT NOT NULL REFERENCES items ON DELETE CASCADE,
     path     TEXT NOT NULL,    -- exactly as the system gave it: only valid on this computer
     size     INTEGER NOT NULL, -- size and modified time when it was linked
     modified REAL NOT NULL     -- in milliseconds
   ) STRICT;
   CREATE INDEX media_files_item ON media_files (item)`,

  // A project of its own: one row, with an ID (a random UUID) that stays when
  // the file is moved or renamed. From here on, media_files.path can also be
  // relative to the project's folder.
  `PRAGMA application_id = ${APPLICATION_ID};
   CREATE TABLE project (
     only_one INTEGER NOT NULL PRIMARY KEY CHECK (only_one = 1),
     id       TEXT NOT NULL,
     created  TEXT NOT NULL
   ) STRICT;
   INSERT INTO project VALUES (1,
     lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
       substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
     strftime('%Y-%m-%dT%H:%M:%fZ'))`,
]

const fail = (code, message) => Object.assign(new Error(message), { code })

// Our own databases from before projects have tables, but no mark yet.
function checkOurs (db) {
  const { application_id: mark } = db.prepare('PRAGMA application_id').get()
  if (mark === APPLICATION_ID) return
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(({ name }) => name)
  if (mark !== 0 || (tables.length && !tables.includes('items'))) {
    throw fail('ENOTPROJECT', 'This file belongs to another program.')
  }
}

// Before an upgrade, a copy as it was goes next to the file.
function backUp (db, file) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get()
  if (version === 0 || version >= MIGRATIONS.length) return
  const copy = `${file}.version-${version}.backup`
  if (!fs.existsSync(copy)) db.prepare('VACUUM INTO ?').run(copy)
}

function migrate (db, migrations) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get()
  if (version > migrations.length) {
    throw fail('ENEWER', `This database was made by a newer version of the app (${version}, expected ${migrations.length} or lower).`)
  }

  // SQLite changes a table by copying it and dropping the original. With
  // foreign keys on, the drop would also delete the rows that refer to it.
  // This has no effect inside a transaction, so it's done out here.
  db.exec('PRAGMA foreign_keys = OFF')
  try {
    for (let i = version; i < migrations.length; i++) {
      // All or nothing: a failed upgrade leaves the database as it was.
      db.exec('BEGIN IMMEDIATE')
      try {
        db.exec(migrations[i])
        const broken = db.prepare('PRAGMA foreign_key_check').all()
        if (broken.length) {
          throw fail('EINTEGRITY', `Upgrade ${i + 1} would break ${broken.length} link(s), first in table "${broken[0].table}".`)
        }
        db.exec(`PRAGMA user_version = ${i + 1}`)
        db.exec('COMMIT')
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
  }
}

exports.migrate = migrate

exports.openDatabase = (file) => {
  // If another program is writing, wait up to a second before giving up.
  // Not longer, because the window is frozen while waiting.
  const db = new DatabaseSync(file, { timeout: 1000 })
  try {
    checkOurs(db)
    backUp(db, file)
    migrate(db, MIGRATIONS)
  } catch (err) {
    db.close()
    throw err
  }

  const list = db.prepare('SELECT id, name, created FROM items ORDER BY created, rowid')
  const insert = db.prepare('INSERT INTO items (id, name, created) VALUES (?, ?, ?)')

  const listMedia = db.prepare('SELECT id, item, path, size, modified FROM media_files ORDER BY rowid')
  const getMedia = db.prepare('SELECT id, item, path, size, modified FROM media_files WHERE id = ?')
  const insertMedia = db.prepare('INSERT INTO media_files (id, item, path, size, modified) VALUES (?, ?, ?, ?, ?)')

  const api = {
    projectId: db.prepare('SELECT id FROM project').get().id,
    listItems: () => list.all(),
    listMedia: () => listMedia.all(),
    getMedia: (id) => getMedia.get(id),
    // A new item with one linked file: both are saved, or neither.
    addMediaItem: (name, { path, size, modified }) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const item = api.addItem(name)
        const media = { id: randomUUID(), item: item.id, path, size, modified }
        insertMedia.run(media.id, media.item, path, size, modified)
        db.exec('COMMIT')
        return { item, media }
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
    },
    addItem: (name) => {
      if (typeof name !== 'string' || !name.trim()) throw fail('EINVALID', 'An item needs a name.')
      const item = { id: randomUUID(), name: name.trim(), created: new Date().toISOString() }
      insert.run(item.id, item.name, item.created)
      return item
    },
    close: () => db.close(),
  }
  return api
}
