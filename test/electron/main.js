// Tests that need Electron itself, so they can't use node --test.
const { app } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const fail = (err) => { console.error(err); app.exit(1) } // not Electron's alert
process.on('uncaughtException', fail)
process.on('unhandledRejection', fail)
app.on('window-all-closed', () => {})

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'electron-tests-'))
app.setPath('userData', data)

// Before the app is ready: they register its kinds of address.
// All, or those named after the folder: electron test/electron recorder
const named = process.argv.slice(2).filter((name) => ['sandbox', 'install', 'recorder'].includes(name))
const suites = (named.length ? named : ['sandbox', 'install', 'recorder']).map((name) => require(`./${name}`))

app.whenReady().then(async () => {
  let failed = 0
  for (const { after, ...tests } of suites) {
    for (const [name, test] of Object.entries(tests)) {
      try {
        await test()
        console.log(`✔ ${name}`)
      } catch (err) {
        failed++
        console.log(`✖ ${name}\n`, err)
      }
    }
    after()
  }
  fs.rmSync(data, { recursive: true, force: true })
  app.exit(failed ? 1 : 0)
})
