// What the app remembers itself, in state.json: the projects opened lately.
const fs = require('node:fs')
const path = require('node:path')

const MOST = 10

exports.openState = (folder) => {
  const file = path.join(folder, 'state.json')
  let recent = []
  const isNew = !fs.existsSync(file)
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')).recent
    recent = saved.filter((one) => typeof one === 'string')
  } catch (err) {
    // Losing this list isn't worth stopping for.
    if (!isNew) console.error('Could not read state.json:', err.message)
  }
  const save = () => {
    // Not written in place, so a crash can't leave half a file.
    fs.writeFileSync(`${file}.new`, JSON.stringify({ recent }, null, 2))
    fs.renameSync(`${file}.new`, file)
  }
  return {
    isNew,
    recent: () => [...recent],
    opened: (project) => { recent = [project, ...recent.filter((one) => one !== project)].slice(0, MOST); save() },
    forget: (project) => { recent = recent.filter((one) => one !== project); save() },
  }
}
