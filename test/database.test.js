// Run with `npm test`. Uses Electron's own Node, so it tests the SQLite the app ships with.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { openDatabase } = require('../database')

const tempFile = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hello-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true }))
  return path.join(dir, 'hello.db')
}

// Look at, or change, a database without going through the app's code.
const raw = (file, fn) => {
  const db = new DatabaseSync(file)
  try { return fn(db) } finally { db.close() }
}

const version = (file) => raw(file, (db) => db.prepare('PRAGMA user_version').get().user_version)

test('items are still there after reopening', (t) => {
  const file = tempFile(t)
  let db = openDatabase(file)
  const name = "ŋá ʔé '); DROP TABLE items;--"
  const added = db.addItem(`  ${name} `)
  db.close()

  db = openDatabase(file)
  assert.deepEqual(db.listItems().map((item) => ({ ...item })), [added])
  assert.equal(added.name, name)
  assert.match(added.id, /^[0-9a-f]{8}-[0-9a-f-]{27}$/)
  db.close()
})

test('an item needs a name', (t) => {
  const db = openDatabase(tempFile(t))
  for (const name of ['', '  ', null, 5]) {
    assert.throws(() => db.addItem(name), { code: 'EINVALID' })
  }
  assert.equal(db.listItems().length, 0)
  db.close()
})

test('a database from a newer app is refused and not changed', (t) => {
  const file = tempFile(t)
  openDatabase(file).close()
  raw(file, (db) => db.exec('PRAGMA user_version = 99'))
  assert.throws(() => openDatabase(file), { code: 'ENEWER' })
  assert.equal(version(file), 99)
})

const PARENTS = `
  CREATE TABLE parents (id INTEGER PRIMARY KEY, name TEXT);
  CREATE TABLE children (id INTEGER PRIMARY KEY,
    parent INTEGER NOT NULL REFERENCES parents ON DELETE CASCADE);
  INSERT INTO parents VALUES (1, 'a');
  INSERT INTO children VALUES (1, 1), (2, 1);`

const ITEMS = 'CREATE TABLE items (id TEXT PRIMARY KEY, name TEXT, created TEXT);'

test('upgrading a table keeps the rows that refer to it', (t) => {
  const file = tempFile(t)
  openDatabase(file, [ITEMS + PARENTS]).close()
  openDatabase(file, [ITEMS + PARENTS, `
    CREATE TABLE parents_new (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    INSERT INTO parents_new SELECT * FROM parents;
    DROP TABLE parents;
    ALTER TABLE parents_new RENAME TO parents;`]).close()

  assert.equal(version(file), 2)
  assert.equal(raw(file, (db) => db.prepare('SELECT count(*) AS n FROM children').get().n), 2)
})

test('an upgrade that breaks links is undone', (t) => {
  const file = tempFile(t)
  openDatabase(file, [ITEMS + PARENTS]).close()
  assert.throws(() => openDatabase(file, [ITEMS + PARENTS, 'DELETE FROM parents']), { code: 'EINTEGRITY' })
  assert.equal(version(file), 1)
  assert.equal(raw(file, (db) => db.prepare('SELECT count(*) AS n FROM parents').get().n), 1)
})

test('writing waits about a second for another program, then fails', (t) => {
  const file = tempFile(t)
  const db = openDatabase(file)
  raw(file, (other) => {
    other.exec('BEGIN IMMEDIATE')
    const start = Date.now()
    assert.throws(() => db.addItem('blocked'), /database is locked/)
    const waited = Date.now() - start
    assert.ok(waited >= 900 && waited < 3000, `waited ${waited} ms`)
  })
  assert.equal(db.addItem('after').name, 'after')
  db.close()
})
