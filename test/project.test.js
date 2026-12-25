const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { createProject, openProject } = require('../project')
const { openState } = require('../state')

const tempDir = (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'project-')))
  t.after(() => fs.rmSync(dir, { recursive: true }))
  return dir
}
const sound = (file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'sound'); return file }
const raw = (file, sql) => {
  const db = new DatabaseSync(file)
  try { return db.prepare(sql).all().map((row) => Object.values(row)[0]) } finally { db.close() }
}
// A recording as the recorder leaves it.
const record = async (project) => {
  const take = await project.recordings.start()
  await take.handle.write('sound')
  await take.done()
  return take.id
}

test('a project moves with its recordings', async (t) => {
  const dir = tempDir(t)
  const file = await createProject(path.join(dir, 'Gumatj ŋá'))
  assert.equal(file, path.join(dir, 'Gumatj ŋá', 'Gumatj ŋá.hello'))
  await assert.rejects(createProject(path.join(dir, 'Gumatj ŋá')), { code: 'EEXIST' })

  let project = await openProject(file)
  const { id, name } = project
  assert.equal(name, 'Gumatj ŋá')
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  const outside = sound(path.join(dir, 'elsewhere', 'á.wav'))
  await project.link('inside', sound(path.join(dir, 'Gumatj ŋá', 'more', 'b.wav')))
  await project.link('outside', outside)
  // Its name starts with "..", but it's inside.
  await project.link('dots', sound(path.join(dir, 'Gumatj ŋá', '..c.wav')))
  const recorded = await project.keepRecording(await record(project), 'ŋá')
  project.close()
  const stored = raw(file, 'SELECT path FROM media_files ORDER BY rowid')
  assert.deepEqual(stored.slice(0, 3), ['more/b.wav', outside, '..c.wav'])
  assert.match(stored[3], /^recordings\/.* ŋá\.wav$/)

  fs.mkdirSync(path.join(dir, 'new'))
  fs.renameSync(path.join(dir, 'Gumatj ŋá'), path.join(dir, 'new', 'Renamed'))
  fs.renameSync(path.join(dir, 'new', 'Renamed', 'Gumatj ŋá.hello'), path.join(dir, 'new', 'Renamed', 'Other.hello'))
  project = await openProject(path.join(dir, 'new', 'Renamed', 'Other.hello'))
  assert.equal(project.id, id)
  assert.equal(project.name, 'Other')
  assert.ok(project.listMedia().every((one) => fs.existsSync(one.path)))
  assert.ok(project.getMedia(recorded).path.startsWith(path.join(dir, 'new', 'Renamed', 'recordings')))
  assert.equal(project.getMedia('nope'), undefined)
  project.close()
})

test('reached through a link, files inside are still inside', async (t) => {
  const dir = tempDir(t)
  const file = await createProject(path.join(dir, 'P'))
  fs.symlinkSync(path.join(dir, 'P'), path.join(dir, 'link'))
  const project = await openProject(path.join(dir, 'link', 'P.hello'))
  sound(path.join(dir, 'P', 'a.wav'))
  await project.link('a', path.join(dir, 'link', 'a.wav'))
  project.close()
  assert.deepEqual(raw(file, 'SELECT path FROM media_files'), ['a.wav'])
})

test('moved while open: nothing is saved in the wrong place', async (t) => {
  const dir = tempDir(t)
  const file = await createProject(path.join(dir, 'P'))
  const project = await openProject(file)
  project.addItem('before')
  const kept = sound(path.join(dir, 'a.wav'))
  const take = await record(project)
  fs.renameSync(path.join(dir, 'P'), path.join(dir, 'Q'))

  assert.throws(() => project.addItem('after'), { code: 'EMOVED' })
  await assert.rejects(project.link('after', kept), { code: 'EMOVED' })
  await assert.rejects(project.checkInPlace(), { code: 'EMOVED' })
  await assert.rejects(project.keepRecording(take, ''), { code: 'EMOVED' })
  assert.deepEqual(project.listItems().map((item) => item.name), ['before'])
  project.close()
  assert.ok(!fs.existsSync(path.join(dir, 'P')))

  const again = await openProject(path.join(dir, 'Q', 'P.hello'))
  again.addItem('after')
  assert.deepEqual(again.listItems().map((item) => item.name), ['before', 'after'])
  assert.ok(fs.existsSync(again.recordings.fileOf(take)))
  again.close()
})

test('a read-only project can be looked at', async (t) => {
  const dir = tempDir(t)
  const file = await createProject(path.join(dir, 'P'))
  let project = await openProject(file)
  project.addItem('a')
  project.close()
  fs.chmodSync(file, 0o444)
  project = await openProject(file)
  assert.equal(project.listItems().length, 1)
  assert.throws(() => project.addItem('b'), { code: 'EREADONLY' })
  project.close()
})

test('refuses what is not a project, and leaves it alone', async (t) => {
  const dir = tempDir(t)
  const make = (name, fill) => { const file = path.join(dir, name); fill(file); return file }
  const sql = (code) => (file) => { const db = new DatabaseSync(file); db.exec(code); db.close() }
  for (const [file, code] of [
    [make('text.hello', (one) => fs.writeFileSync(one, 'hello '.repeat(300))), 'ENOTPROJECT'],
    [make('empty.hello', (one) => fs.writeFileSync(one, '')), 'ENOTPROJECT'],
    [make('folder.hello', (one) => fs.mkdirSync(one)), 'ENOTPROJECT'],
    [make('other.hello', sql('CREATE TABLE notes (x)')), 'ENOTPROJECT'],
    [make('marked.hello', sql('PRAGMA application_id = 5; CREATE TABLE items (x)')), 'ENOTPROJECT'],
    [path.join(dir, 'gone.hello'), 'ENOENT'],
  ]) {
    const before = fs.existsSync(file) && fs.statSync(file).isFile() && fs.readFileSync(file)
    await assert.rejects(openProject(file), { code }, file)
    if (before) assert.deepEqual(fs.readFileSync(file), before)
  }
  assert.ok(!fs.existsSync(path.join(dir, 'gone.hello')))
})

test('items from before projects: copied first, then opened where they are', async (t) => {
  const dir = tempDir(t)
  const file = path.join(dir, 'hello.db')
  const wav = sound(path.join(dir, 'recordings', 'a.wav'))
  // As the version before projects left it.
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE items (id TEXT NOT NULL PRIMARY KEY, name TEXT NOT NULL CHECK (name != ''), created TEXT NOT NULL) STRICT;
    CREATE TABLE media_files (id TEXT NOT NULL PRIMARY KEY, item TEXT NOT NULL REFERENCES items ON DELETE CASCADE,
      path TEXT NOT NULL, size INTEGER NOT NULL, modified REAL NOT NULL) STRICT;
    CREATE INDEX media_files_item ON media_files (item);
    INSERT INTO items VALUES ('i', 'old', '2026-01-01'); PRAGMA user_version = 2`)
  db.prepare("INSERT INTO media_files VALUES ('m', 'i', ?, 5, 1)").run(wav)
  db.close()

  const project = await openProject(file)
  assert.equal(project.listItems()[0].name, 'old')
  assert.equal(project.getMedia('m').path, wav)
  assert.ok(project.id)
  project.close()
  const backup = `${file}.version-2.backup`
  assert.deepEqual(raw(backup, 'PRAGMA user_version'), [2])
  assert.deepEqual(raw(backup, 'SELECT name FROM items'), ['old'])
  ;(await openProject(file)).close()
  assert.equal(fs.readdirSync(dir).filter((name) => name.endsWith('.backup')).length, 1)
})

test('recent projects: latest first, at most ten, and a broken list is no disaster', (t) => {
  const dir = tempDir(t)
  let state = openState(dir)
  assert.ok(state.isNew)
  for (let i = 0; i < 12; i++) state.opened(`/p${i}`)
  state.opened('/p5')
  state.forget('/p11')
  state = openState(dir)
  assert.ok(!state.isNew)
  assert.deepEqual(state.recent().slice(0, 3), ['/p5', '/p10', '/p9'])
  assert.equal(state.recent().length, 9)
  for (const broken of ['{', '{}', '[]', '{"recent":[1,null,"/a"]}']) {
    fs.writeFileSync(path.join(dir, 'state.json'), broken)
    assert.deepEqual(openState(dir).recent(), broken.includes('/a') ? ['/a'] : [])
  }
})
