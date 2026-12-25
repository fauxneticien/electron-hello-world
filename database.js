// The app's SQLite database. Runs in the main process, where every call
// blocks all windows until it's done: fine while queries are quick.
const { DatabaseSync } = require('node:sqlite')
const { randomUUID } = require('node:crypto')

// Each entry upgrades the database by one version. Only ever add to the end:
// existing databases have already run the earlier ones.
const MIGRATIONS = [
  `CREATE TABLE items (
     id      TEXT NOT NULL PRIMARY KEY, -- random UUID, never reused or changed
     name    TEXT NOT NULL CHECK (name != ''),
     created TEXT NOT NULL
   ) STRICT`,
]

const fail = (code, message) => Object.assign(new Error(message), { code })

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

// `migrations` is only for tests.
exports.openDatabase = (file, migrations = MIGRATIONS) => {
  // If another program is writing, wait up to a second before giving up.
  // Not longer, because the window is frozen while waiting.
  const db = new DatabaseSync(file, { timeout: 1000 })
  try {
    migrate(db, migrations)
  } catch (err) {
    db.close()
    throw err
  }

  const list = db.prepare('SELECT id, name, created FROM items ORDER BY created, rowid')
  const insert = db.prepare('INSERT INTO items (id, name, created) VALUES (?, ?, ?)')

  return {
    listItems: () => list.all(),
    addItem: (name) => {
      if (typeof name !== 'string' || !name.trim()) throw fail('EINVALID', 'An item needs a name.')
      const item = { id: randomUUID(), name: name.trim(), created: new Date().toISOString() }
      insert.run(item.id, item.name, item.created)
      return item
    },
    close: () => db.close(),
  }
}
